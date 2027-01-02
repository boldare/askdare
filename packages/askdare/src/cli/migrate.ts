/**
 * `askdare migrate conversations` (ADR-0051, decisions 1 and 8 to 11): copies conversations from
 * OpenAI's Conversations API into the Postgres store, and on request deletes the originals there.
 * Running it again resumes. Nothing it prints or reports holds content, owners or keys.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { AdminConversationQuery, AdminConversationSummary, AdminPage } from '../admin/port';
import { type ConversationExporter, conversationExporter } from '../conversations/export';
import { IMPORT_TIMEOUT_MS } from '../conversations/import-on-return';
import type { ConversationStore, ConversationStoreCheck } from '../conversations/port';
import { removeCopy } from '../conversations/remove-copy';
import { AskdareError } from '../errors';
import type { Embedder, KnowledgeIndex } from '../knowledge/port';
import { OPENAI_BASE_URL } from '../openai/client';
import { conversationsAt } from '../openai/conversations';
import {
  loadFromProject,
  type ModuleLoader,
  type PgvectorIndexOptions,
  POSTGRES_PACKAGE,
} from './kb-index';
import { readEnv } from './project';
import { UsageError } from './usage';

export const MIGRATE_USAGE: string = `Usage: npx @boldare/askdare migrate conversations [options]

Copies conversations from OpenAI's Conversations API into your own Postgres
(@boldare/askdare-postgres), under their conv_… IDs, so handles issued before the move
keep working. Running it again resumes. Run one at a time. Create the schema first with:
  npx askdare-postgres migrate

Which conversations (one of the two):
  --from-admin-store    The conv_… conversations the admin store in DATABASE_URL lists,
                        started in the last 400 days
  --ids <file|->        One conversation ID per line, from a file or standard input

Options:
  --dry-run             Read OpenAI and the store and report what would happen.
                        Writes and deletes nothing
  --report <file>       Write the outcome of each conversation as JSON Lines
  --concurrency <n>     Conversations read at a time, 1 to 16 (default: 4)
  --idle-since <from>   What retention counts from: activity (the last activity the
                        admin store knows, else the time of the copy) or created
                        (default: activity)
  --index <id>          Your own knowledge index, so copied answers keep the links
                        of their sources
  --delete-source       Then delete, at OpenAI, each original whose copy is complete.
                        Alone: every conversation copied so far. An original whose
                        copy changed in the last 5 minutes waits for a later run,
                        unless this run made the copy
  --yes                 Delete without asking (needed without a terminal, and with --ids -)
  --env-file <path>     Read the variables from this file (default: .env.development.local,
                        .env.local, .env.development and .env)
  -h, --help            Show this help

Variables (never options):
  ASKDARE_SOURCE_OPENAI_API_KEY   The key of the OpenAI project the conversations are in
  ASKDARE_SOURCE_OPENAI_BASE_URL  Its address (default: ${OPENAI_BASE_URL})
  OPENAI_API_KEY, OPENAI_BASE_URL Read as the pair instead when ASKDARE_SOURCE_OPENAI_API_KEY
                                  isn't set
  DATABASE_URL                    The Postgres to copy into

Deleting a conversation at OpenAI doesn't erase its messages: they stay readable by
their ID to anyone with a key of that project. See docs/privacy.md.
`;

/** What `askdare migrate` alone says, with the usage. */
export const MIGRATE_SUBJECT =
  'askdare migrate needs a subject: migrate conversations. The Postgres schema is created by npx askdare-postgres migrate.';

/** As the resume token checks a conversation ID. */
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** As `pgvectorIndex` checks it. */
const INDEX_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The admin store answers ranges of at most 400 days. */
const ADMIN_DAYS = 399;
/** Waits before the 1st, 2nd and 3rd retry when OpenAI names none. */
const BACKOFF_MS = [1_000, 2_000, 4_000] as const;
const RETRIED: ReadonlySet<string> = new Set(['rate_limited', 'upstream_error', 'timeout']);
/**
 * How recently a copy another process stored may have changed for `--delete-source` to leave its
 * original. An import on return asks for the original once it has stored its copy, and deletes
 * the copy when the original is gone. That check ends within IMPORT_TIMEOUT_MS of the export time
 * the copy carries as `updatedAt`. The rest is a margin for the clocks of the app and this machine.
 */
const RECENT_MS = IMPORT_TIMEOUT_MS + 4 * 60_000;

/** What the CLI uses of `@boldare/askdare-postgres`, typed here since core can't depend on it. */
type PostgresTarget = ConversationStore &
  Required<Pick<ConversationStore, 'import' | 'diagnose'>> & {
    imported(options?: {
      readonly after?: string | undefined;
      readonly limit?: number | undefined;
      readonly signal?: AbortSignal | undefined;
    }): Promise<{ readonly ids: readonly string[]; readonly next?: string | undefined }>;
  };
interface PostgresAddOn {
  readonly postgresConversations: (options: { readonly url: string }) => PostgresTarget;
  readonly postgresAdminStore: (options: { readonly url: string }) => {
    conversations(
      query: AdminConversationQuery,
      signal?: AbortSignal,
    ): Promise<AdminPage<AdminConversationSummary>>;
  };
  readonly pgvectorIndex: (options: PgvectorIndexOptions) => KnowledgeIndex;
}

/** What `migrateConversations` reaches outside the process through, replaced in tests. */
export interface MigrateDependencies {
  readonly root?: string | undefined;
  readonly load?: ModuleLoader | undefined;
  readonly shell?: NodeJS.ProcessEnv | undefined;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  /** Asks a yes/no question. Absent when nobody can answer, as without a terminal. */
  readonly confirm?: ((question: string) => Promise<boolean>) | undefined;
  /** Standard input, for `--ids -`. */
  readonly stdin?: (() => Promise<string>) | undefined;
  readonly print?: ((line: string) => void) | undefined;
  readonly printError?: ((line: string) => void) | undefined;
  /** Ctrl-C: no further conversation starts, and what finished is reported. */
  readonly signal?: AbortSignal | undefined;
}

type Outcome =
  | 'imported'
  | 'would_import'
  | 'already_there'
  | 'not_found'
  | 'not_askdare'
  | 'refused'
  | 'failed'
  | 'deleted'
  | 'would_delete'
  | 'incomplete'
  | 'recent';

interface Result {
  readonly id: string;
  readonly outcome: Outcome;
  readonly leftOut?: number | undefined;
  /** For `failed`: the error's code, never its message. */
  readonly error?: string | undefined;
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** An error's code for the report: a stable name, never a message, which can quote content. */
function errorCode(error: unknown): string {
  if (error instanceof AskdareError) return error.code;
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : 'internal_error';
}

const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/** The IDs of `--ids`, each once, in order. A line that isn't an ID is named by its number. */
function parseIds(text: string): string[] {
  const ids = new Set<string>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '') continue;
    if (!CONVERSATION_ID.test(line)) {
      throw new UsageError(`--ids: line ${index + 1} is not a conversation ID.`);
    }
    ids.add(line);
  }
  return [...ids];
}

async function loadAddOn(load: ModuleLoader, needsIndex: boolean): Promise<PostgresAddOn> {
  let module: unknown;
  try {
    module = await load(POSTGRES_PACKAGE);
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    if (
      (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') &&
      String((error as Error).message).includes(POSTGRES_PACKAGE)
    ) {
      throw new UsageError(
        `migrate conversations needs ${POSTGRES_PACKAGE} in this project: npm install ${POSTGRES_PACKAGE}`,
      );
    }
    throw error;
  }
  const addOn = (module ?? {}) as Partial<Record<keyof PostgresAddOn, unknown>>;
  const missing = (['postgresConversations', 'postgresAdminStore'] as const).some(
    (name) => typeof addOn[name] !== 'function',
  );
  if (missing || (needsIndex && typeof addOn.pgvectorIndex !== 'function')) {
    throw new UsageError(
      `The installed ${POSTGRES_PACKAGE} can't import conversations: update it to the version that matches @boldare/askdare.`,
    );
  }
  return addOn as PostgresAddOn;
}

/** The source's key and address, as one pair: the old project's key never goes to the new one's address. */
function sourcePair(env: Readonly<Record<string, string | undefined>>): {
  readonly apiKey: string;
  readonly baseURL: string;
  readonly variable: string;
} {
  const sourceKey = env['ASKDARE_SOURCE_OPENAI_API_KEY'];
  const sourceAddress = env['ASKDARE_SOURCE_OPENAI_BASE_URL'];
  if (sourceKey) {
    return {
      apiKey: sourceKey,
      baseURL: sourceAddress || OPENAI_BASE_URL,
      variable: 'ASKDARE_SOURCE_OPENAI_BASE_URL',
    };
  }
  if (sourceAddress) {
    throw new UsageError(
      'ASKDARE_SOURCE_OPENAI_BASE_URL is set without ASKDARE_SOURCE_OPENAI_API_KEY: set the key of that project too.',
    );
  }
  const key = env['OPENAI_API_KEY'];
  if (!key) {
    throw new UsageError(
      'Set ASKDARE_SOURCE_OPENAI_API_KEY, the key of the OpenAI project the conversations are in (or OPENAI_API_KEY).',
    );
  }
  return {
    apiKey: key,
    baseURL: env['OPENAI_BASE_URL'] || OPENAI_BASE_URL,
    variable: 'OPENAI_BASE_URL',
  };
}

/** An index for `passage()` only: copying never embeds anything. */
const LOOKUP_ONLY: Embedder = {
  id: 'askdare-migrate:lookup-only:1',
  dimensions: 1,
  embed: () => Promise.reject(new Error('askdare migrate only looks passages up.')),
};

export async function migrateConversations(
  args: readonly string[],
  dependencies: MigrateDependencies = {},
): Promise<number> {
  const print = dependencies.print ?? ((line: string) => console.log(line));
  const printError = dependencies.printError ?? ((line: string) => console.error(line));
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? defaultSleep;
  const { signal } = dependencies;
  const { values } = parseArgs({
    args: [...args],
    options: {
      'from-admin-store': { type: 'boolean', default: false },
      ids: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      report: { type: 'string' },
      concurrency: { type: 'string', default: '4' },
      'idle-since': { type: 'string', default: 'activity' },
      index: { type: 'string' },
      'delete-source': { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      'env-file': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    print(MIGRATE_USAGE);
    return 0;
  }
  const fromAdmin = values['from-admin-store'];
  const deleteSource = values['delete-source'];
  const dryRun = values['dry-run'];
  if (fromAdmin && values.ids !== undefined) {
    throw new UsageError('Pass one of --from-admin-store and --ids, not both.');
  }
  if (!fromAdmin && values.ids === undefined && !deleteSource) {
    throw new UsageError('Pass --from-admin-store or --ids <file|->, or --delete-source alone.');
  }
  const concurrency = Number(values.concurrency);
  if (!/^[0-9]{1,2}$/.test(values.concurrency) || concurrency < 1 || concurrency > 16) {
    throw new UsageError('--concurrency must be a whole number from 1 to 16.');
  }
  const idleSince = values['idle-since'];
  if (idleSince !== 'activity' && idleSince !== 'created') {
    throw new UsageError('--idle-since must be activity or created.');
  }
  if (values.index !== undefined && !INDEX_ID.test(values.index)) {
    throw new UsageError(
      'The index ID must be 1 to 128 letters, digits, ".", "_", ":" or "-", starting with a letter or digit.',
    );
  }
  const confirm = dependencies.confirm;
  if (deleteSource && !dryRun && !values.yes && (!confirm || values.ids === '-')) {
    throw new UsageError(
      "--delete-source asks before it deletes, and it can't ask here: pass --yes to delete without asking.",
    );
  }
  let listed: string[] | undefined;
  if (values.ids !== undefined) {
    const text =
      values.ids === '-'
        ? await (
            dependencies.stdin ?? (() => Promise.reject(new UsageError('No standard input.')))
          )()
        : await readFile(values.ids, 'utf8').catch(() => {
            throw new UsageError(`--ids: ${values.ids} can't be read.`);
          });
    listed = parseIds(text);
  }

  const root = dependencies.root ?? process.cwd();
  const { env } = await readEnv(root, values['env-file'], dependencies.shell ?? process.env);
  const pair = sourcePair(env);
  const url = env['DATABASE_URL'];
  if (!url) throw new UsageError('Set DATABASE_URL, the Postgres to copy the conversations into.');
  let source: ConversationStore;
  try {
    // The app's own pair keeps the organization, project and headers set beside it.
    const otherProject = pair.variable === 'ASKDARE_SOURCE_OPENAI_BASE_URL';
    source = conversationsAt({ apiKey: pair.apiKey, baseURL: pair.baseURL }, otherProject);
  } catch {
    throw new UsageError(`${pair.variable} must be an https URL such as ${OPENAI_BASE_URL}.`);
  }
  const exporter: ConversationExporter | undefined = conversationExporter(source);
  if (!exporter) throw new Error('The OpenAI store has no exporter.');
  const addOn = await loadAddOn(
    dependencies.load ?? loadFromProject(root),
    values.index !== undefined,
  );
  const target = addOn.postgresConversations({ url });
  const index =
    values.index === undefined
      ? undefined
      : addOn.pgvectorIndex({ url, indexId: values.index, embedder: LOOKUP_ONLY });

  const checks: readonly ConversationStoreCheck[] = await target.diagnose(signal);
  const failing = checks.find((check) => check.status === 'fail');
  if (failing) {
    printError(failing.title);
    if (failing.fix) printError(failing.fix);
    printError('Nothing was imported.');
    return 1;
  }

  // The last activity the admin store knows, by conversation ID (decision 8).
  const lastAt = new Map<string, number>();
  let adminMissing = false;
  const readAdmin = async (): Promise<void> => {
    const admin = addOn.postgresAdminStore({ url });
    const today = new Date(now());
    const day = (date: Date): string => date.toISOString().slice(0, 10);
    let cursor: string | undefined;
    try {
      do {
        const page = await admin.conversations(
          {
            from: day(new Date(today.getTime() - ADMIN_DAYS * DAY_MS)),
            to: day(today),
            order: 'latest',
            source: 'all',
            limit: 100,
            ...(cursor === undefined ? {} : { cursor }),
          },
          signal,
        );
        for (const conversation of page.items) {
          lastAt.set(conversation.conversationId, conversation.lastAt);
        }
        cursor = page.cursor;
      } while (cursor !== undefined && !aborted(signal));
    } catch (error) {
      if (errorCode(error) !== '42P01') throw error;
      adminMissing = true;
    }
  };

  let ids: string[] = [];
  if (fromAdmin) {
    await readAdmin();
    if (adminMissing) {
      printError(
        "The admin store's tables aren't in DATABASE_URL: run npx askdare-postgres migrate, or pass --ids.",
      );
      return 1;
    }
    // The others were created by an item store, not by OpenAI.
    ids = [...lastAt.keys()].filter((id) => id.startsWith('conv_'));
  } else if (listed !== undefined) {
    ids = listed;
    if (idleSince === 'activity') await readAdmin();
  }
  if (adminMissing && idleSince === 'activity') {
    print("The admin store's tables aren't there: retention of the copies counts from the copy.");
  }

  /** Runs `work`, trying a temporary failure of OpenAI up to 3 more times (decision 10). */
  const retrying = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        const wait = BACKOFF_MS[attempt];
        if (wait === undefined || !RETRIED.has(errorCode(error)) || aborted(signal)) throw error;
        await sleep(error instanceof AskdareError ? (error.retryAfterMs ?? wait) : wait, signal);
      }
    }
  };

  /**
   * Whether the original is gone. Unknown counts as there, so a copy is never removed on a guess.
   * Asked once, right after the import: by a later answer, another run with `--delete-source` may
   * have deleted the original because this copy is there, and the copy would be the only one.
   */
  const sourceGone = async (id: string): Promise<boolean> => {
    try {
      return (await source.info(id, signal)) === undefined;
    } catch {
      return false;
    }
  };

  const copy = async (id: string): Promise<Result> => {
    if ((await target.info(id, signal)) !== undefined) return { id, outcome: 'already_there' };
    if (!id.startsWith('conv_')) return { id, outcome: 'not_found' };
    const exported = await exporter(id, { index, signal });
    switch (exported.outcome) {
      case 'not_found':
        return { id, outcome: 'not_found' };
      case 'not_askdare':
        return { id, outcome: 'not_askdare' };
      case 'refused':
        return { id, outcome: 'refused' };
      case 'found': {
        const { conversation, leftOut } = exported;
        const updatedAt =
          idleSince === 'created'
            ? conversation.createdAt
            : (lastAt.get(id) ?? conversation.updatedAt);
        if (dryRun) return { id, outcome: 'would_import', leftOut };
        const stored = await target.import({ ...conversation, updatedAt }, signal);
        if (!stored) return { id, outcome: 'already_there' };
        // As in importOnReturn: a visitor's delete that ran during the export deleted the original
        // and found no copy to delete.
        if (await sourceGone(id)) {
          await removeCopy(target, id, signal);
          return { id, outcome: 'not_found' };
        }
        return { id, outcome: 'imported', leftOut };
      }
    }
  };

  /** Deletes the original once every item it has is in the copy (decision 11). */
  const removeSource = async (id: string, ownCopy: boolean): Promise<Result> => {
    const stored = await target.info(id, signal);
    if (stored && !ownCopy && stored.updatedAt > now() - RECENT_MS)
      return { id, outcome: 'recent' };
    const exported = await exporter(id, { signal });
    if (exported.outcome !== 'found') return { id, outcome: exported.outcome };
    if (!stored) return { id, outcome: 'incomplete' };
    const copied = new Set<string>();
    let before: string | undefined;
    do {
      const page = await target.page(id, {
        limit: 1_000,
        signal,
        ...(before === undefined ? {} : { before }),
      });
      for (const item of page.items) copied.add(item.id);
      before = page.before;
    } while (before !== undefined);
    if (!exported.conversation.items.every((item) => copied.has(item.id))) {
      return { id, outcome: 'incomplete' };
    }
    if (dryRun) return { id, outcome: 'would_delete' };
    // The conversation only: its files and items stay, and so do its messages (see the usage).
    await source.delete(id, signal);
    return { id, outcome: 'deleted' };
  };

  /** Runs `work` over `list`, `concurrency` at a time, until Ctrl-C. Unfinished ones aren't listed. */
  const each = async (list: readonly string[], work: (id: string) => Promise<Result>) => {
    const results: Result[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < list.length && !aborted(signal)) {
        const id = list[next] ?? '';
        next += 1;
        try {
          results.push(await retrying(() => work(id)));
        } catch (error) {
          if (aborted(signal)) return;
          results.push({ id, outcome: 'failed', error: errorCode(error) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
    return results;
  };

  const copies = await each(ids, copy);

  let deletions: Result[] = [];
  if (deleteSource && !aborted(signal)) {
    let candidates: string[];
    if (listed === undefined && !fromAdmin) {
      candidates = [];
      let after: string | undefined;
      do {
        const page = await target.imported({ limit: 1_000, signal, ...(after ? { after } : {}) });
        candidates.push(...page.ids);
        after = page.next;
      } while (after !== undefined && !aborted(signal));
    } else {
      candidates = copies.flatMap((result) =>
        result.outcome === 'imported' || result.outcome === 'already_there' ? [result.id] : [],
      );
    }
    candidates = candidates.filter((id) => id.startsWith('conv_'));
    const asked =
      candidates.length === 0 || dryRun || values.yes
        ? true
        : await (confirm ?? (async () => false))(
            `Delete ${plural(candidates.length, 'conversation')} at OpenAI whose copy is complete? ` +
              "OpenAI keeps their messages: they stay readable by their ID to anyone with a key of that project, and askdare can't erase them. [y/N]",
          );
    // This run checked its own copies against their originals already, so they needn't settle.
    const own = new Set(
      copies.flatMap((result) => (result.outcome === 'imported' ? [result.id] : [])),
    );
    if (asked) deletions = await each(candidates, (id) => removeSource(id, own.has(id)));
    else print('Nothing was deleted at OpenAI.');
  }

  const all = [...copies, ...deletions];
  if (values.report !== undefined) {
    const lines = all.map((result) =>
      JSON.stringify({
        id: result.id,
        outcome: result.outcome,
        ...(result.leftOut ? { leftOut: result.leftOut } : {}),
        ...(result.error ? { error: result.error } : {}),
      }),
    );
    await writeFile(values.report, lines.length > 0 ? `${lines.join('\n')}\n` : '');
  }

  const count = (results: readonly Result[], outcome: Outcome): number =>
    results.filter((result) => result.outcome === outcome).length;
  for (const result of deletions) {
    if (result.outcome === 'not_askdare') {
      print(`Not askdare's: ${result.id} has lost askdare's metadata, so it stays at OpenAI.`);
    }
  }
  for (const result of all) {
    if (result.outcome === 'failed') printError(`Failed: ${result.id} (${result.error})`);
    if (result.outcome === 'refused') print(`Refused: ${result.id} has items askdare can't copy.`);
    if (result.outcome === 'incomplete') {
      print(`Incomplete: ${result.id} has items its copy lacks, so it stays at OpenAI.`);
    }
    if (result.outcome === 'recent') {
      print(`Recent: ${result.id} changed in the last 5 minutes, so it stays at OpenAI for now.`);
    }
  }
  if (aborted(signal)) {
    printError(`Stopped. ${plural(all.length, 'result')} finished before that.`);
  }
  const imported = count(copies, dryRun ? 'would_import' : 'imported');
  const leftOut = copies.reduce((sum, result) => sum + (result.leftOut ?? 0), 0);
  print(
    `${dryRun ? 'Dry run, nothing was written. Would import' : 'Imported'}: ${imported}, ` +
      `already there: ${count(copies, 'already_there')}, not found: ${count(copies, 'not_found')}, ` +
      `not askdare's: ${count(copies, 'not_askdare')}, refused: ${count(copies, 'refused')}, ` +
      `failed: ${count(copies, 'failed')}. Items left out: ${leftOut}.`,
  );
  if (deleteSource) {
    const deleted = count(deletions, dryRun ? 'would_delete' : 'deleted');
    const noun = deleted === 1 ? 'conversation' : 'conversations';
    print(
      dryRun
        ? `Would delete ${deleted} ${noun} at OpenAI.`
        : `${deleted} ${noun} deleted at OpenAI. Their messages stay readable there by their ID.`,
    );
    const kept = (['incomplete', 'recent', 'refused', 'not_askdare', 'failed'] as const).reduce(
      (sum, outcome) => sum + count(deletions, outcome),
      0,
    );
    if (kept > 0) {
      print(
        `${plural(kept, 'original')} ${kept === 1 ? 'stays' : 'stay'} at OpenAI, each listed above.`,
      );
    }
  } else {
    const originals = imported + count(copies, 'already_there');
    if (originals > 0) {
      print(
        `${plural(originals, 'copy', 'copies')} may still have an original at OpenAI. ` +
          'The move isn’t finished until --delete-source deletes them.',
      );
    }
  }
  const failed = count(all, 'failed') > 0;
  return failed || aborted(signal) ? 1 : 0;
}
