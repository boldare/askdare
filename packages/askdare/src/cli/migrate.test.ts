import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import type { AdminConversationQuery, AdminConversationSummary } from '../admin/port';
import { importOnReturn } from '../conversations/import-on-return';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStoreCheck, ImportedConversation } from '../conversations/port';
import type { Embedder, KnowledgeIndex } from '../knowledge/port';
import { openaiConversations } from '../openai/conversations';
import { type PgvectorIndexOptions, POSTGRES_PACKAGE } from './kb-index';
import {
  MIGRATE_SUBJECT,
  MIGRATE_USAGE,
  type MigrateDependencies,
  migrateConversations,
} from './migrate';
import { UsageError } from './usage';

const SOURCE = 'https://old-project.openai.test/v1';
const SOURCE_KEY = 'sk-source-project-0123456789';
const NEW_KEY = 'sk-new-project-9876543210';
const OWNER = 'visitor:v_secret_owner';
const TEXT = 'my private order 4711';
const NOW = Date.UTC(2026, 11, 26, 12);
const CREATED = 1_760_000_000;

type Item = Readonly<Record<string, unknown>>;
interface Source {
  metadata: Record<string, string>;
  items: Item[];
  /** Answers this many retrieves with this status first. */
  failures?: { count: number; status: number; retryAfterMs?: number };
  /** Right after the items are listed: deleted, as by a visitor, or OpenAI stops answering. */
  afterList?: 'deleted' | 'unreachable';
  /** The `nth` retrieve answers once `until` settles, with the conversation as it is then. */
  hold?: { readonly nth: number; readonly until: Promise<void> };
  retrieves?: number;
}

const message = (id: string, role: string, text: string): Item => ({
  id,
  type: 'message',
  role,
  status: 'completed',
  content: [
    role === 'assistant'
      ? { type: 'output_text', text, annotations: [], logprobs: [] }
      : { type: 'input_text', text },
  ],
});
const askdare = { askdare_bot: 'support', askdare_owner: OWNER };
const conversationAt = (n: string): Source => ({
  metadata: askdare,
  items: [message(`msg_q_${n}`, 'user', TEXT), message(`msg_a_${n}`, 'assistant', 'Shipped.')],
});

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());

let sources: Map<string, Source>;
let calls: string[];
let folder: string;
let out: string[];
let err: string[];
let waits: number[];
let questions: string[];
let adminQueries: AdminConversationQuery[];
let admin: AdminConversationSummary[] | 'missing';
let checks: ConversationStoreCheck[];
let opened: PgvectorIndexOptions[];
let embeds: MockInstance<Embedder['embed']>[];
let target: ReturnType<typeof targetStore>;

/** The Postgres store as the CLI sees it, in memory, with `imported()` over what it imported. */
function targetStore() {
  const memory = memoryConversations();
  const importedIds: string[] = [];
  const imports: ImportedConversation[] = [];
  return {
    ...memory,
    imports,
    diagnose: async () => checks,
    import: async (conversation: ImportedConversation, signal?: AbortSignal) => {
      const stored = (await memory.import?.(conversation, signal)) ?? false;
      if (stored) {
        importedIds.push(conversation.id);
        imports.push(conversation);
      }
      return stored;
    },
    imported: async (options: { after?: string; limit?: number } = {}) => {
      const start = options.after === undefined ? 0 : Number(options.after);
      const limit = options.limit ?? 100;
      const ids = importedIds.slice(start, start + limit);
      return start + limit < importedIds.length ? { ids, next: String(start + limit) } : { ids };
    },
  };
}

const summary = (conversationId: string, lastAt: number): AdminConversationSummary => ({
  conversationId,
  bot: 'support',
  visitor: 'pseudonym',
  firstAt: lastAt - 1_000,
  lastAt,
  turns: 1,
  usage: {
    inputTokens: 1,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
    reasoningTokens: 0,
  },
  up: 0,
  down: 0,
  transcript: false,
});

function dependencies(extra: Partial<MigrateDependencies> = {}): MigrateDependencies {
  return {
    root: folder,
    shell: {
      ASKDARE_SOURCE_OPENAI_API_KEY: SOURCE_KEY,
      ASKDARE_SOURCE_OPENAI_BASE_URL: SOURCE,
      OPENAI_API_KEY: NEW_KEY,
      DATABASE_URL: 'postgres://localhost/askdare',
    },
    now: () => NOW,
    sleep: async (ms) => {
      waits.push(ms);
    },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    load: async (specifier) => {
      expect(specifier).toBe(POSTGRES_PACKAGE);
      return {
        postgresConversations: ({ url }: { url: string }) => {
          expect(url).toBe('postgres://localhost/askdare');
          return target;
        },
        postgresAdminStore: () => ({
          conversations: async (query: AdminConversationQuery) => {
            adminQueries.push(query);
            if (admin === 'missing') {
              throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
            }
            const start = query.cursor === undefined ? 0 : Number(query.cursor);
            const items = admin.slice(start, start + 2);
            return start + 2 < admin.length ? { items, cursor: String(start + 2) } : { items };
          },
        }),
        pgvectorIndex: (options: PgvectorIndexOptions): KnowledgeIndex => {
          opened.push(options);
          embeds.push(vi.spyOn(options.embedder, 'embed'));
          const unused = () => Promise.reject(new Error('not used'));
          return {
            sync: unused,
            search: unused,
            clear: unused,
            diagnose: unused,
            passage: async () => undefined,
          };
        },
      };
    },
    ...extra,
  };
}

const run = (args: readonly string[], extra: Partial<MigrateDependencies> = {}) =>
  migrateConversations(args, dependencies(extra));

let lists = 0;
async function idsFile(...lines: string[]): Promise<string> {
  lists += 1;
  const file = join(folder, `ids-${lists}.txt`);
  await writeFile(file, lines.join('\n'));
  return file;
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'askdare-migrate-'));
  sources = new Map([
    ['conv_a', conversationAt('a')],
    ['conv_b', conversationAt('b')],
    ['conv_other', { metadata: { app: 'another app' }, items: [] }],
    [
      'conv_compacted',
      {
        metadata: askdare,
        items: [{ id: 'cmp_1', type: 'compaction', encrypted_content: 'gAAAA' }],
      },
    ],
  ]);
  calls = [];
  out = [];
  err = [];
  waits = [];
  questions = [];
  adminQueries = [];
  admin = [];
  checks = [{ status: 'ok', title: 'Postgres conversation store: schema version 3.' }];
  opened = [];
  embeds = [];
  target = targetStore();
  server.use(...serveSources(SOURCE, SOURCE_KEY));
});

/** `sources` as the Conversations API at `base` serves them, to requests that carry `key`. */
function serveSources(base: string, key: string) {
  const gone = () =>
    HttpResponse.json(
      { error: { message: 'Conversation not found.', type: 'invalid_request_error' } },
      { status: 404 },
    );
  return [
    http.all(`${base}/*`, ({ request }) => {
      const url = new URL(request.url);
      calls.push(
        `${request.method} ${url.origin === new URL(SOURCE).origin ? '' : url.origin}${url.pathname}`,
      );
      expect(request.headers.get('authorization')).toBe(`Bearer ${key}`);
      return undefined;
    }),
    http.get(`${base}/conversations/:id`, async ({ params }) => {
      const asked = sources.get(String(params['id']));
      if (asked) {
        asked.retrieves = (asked.retrieves ?? 0) + 1;
        if (asked.retrieves === asked.hold?.nth) await asked.hold.until;
      }
      const source = sources.get(String(params['id']));
      if (!source) return gone();
      const { failures } = source;
      if (failures && failures.count > 0) {
        failures.count -= 1;
        return HttpResponse.json(
          { error: { message: 'Slow down.', type: 'rate_limit_exceeded' } },
          {
            status: failures.status,
            headers: {
              'x-should-retry': 'false',
              ...(failures.retryAfterMs ? { 'retry-after-ms': String(failures.retryAfterMs) } : {}),
            },
          },
        );
      }
      return HttpResponse.json({
        id: params['id'],
        object: 'conversation',
        created_at: CREATED,
        metadata: source.metadata,
      });
    }),
    http.get(`${base}/conversations/:id/items`, ({ params }) => {
      const id = String(params['id']);
      const source = sources.get(id);
      if (!source) return gone();
      // What happens at OpenAI once the export has read the items.
      if (source.afterList === 'deleted') sources.delete(id);
      if (source.afterList === 'unreachable') source.failures = { count: 99, status: 503 };
      return HttpResponse.json({
        object: 'list',
        data: source.items.toReversed(),
        has_more: false,
      });
    }),
    http.delete(`${base}/conversations/:id`, ({ params }) => {
      sources.delete(String(params['id']));
      return HttpResponse.json({ id: params['id'], deleted: true });
    }),
  ];
}

afterEach(async () => {
  server.resetHandlers();
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

const output = (): string => [...out, ...err].join('\n');

describe('askdare migrate conversations (ADR-0051)', () => {
  it('names the command that creates the schema, and prints its help', async () => {
    expect(MIGRATE_SUBJECT).toContain('npx askdare-postgres migrate');
    expect(MIGRATE_USAGE).toContain('npx askdare-postgres migrate');
    expect(MIGRATE_USAGE).not.toMatch(/--api-key|--key\b/);
    expect(await run(['--help'])).toBe(0);
    expect(out.join('\n')).toContain('--delete-source');
  });

  it('checks its options before reading anything', async () => {
    const file = await idsFile('conv_a');
    for (const args of [
      [],
      ['--from-admin-store', '--ids', file],
      ['--ids', file, '--concurrency', '0'],
      ['--ids', file, '--concurrency', '17'],
      ['--ids', file, '--concurrency', 'four'],
      ['--ids', file, '--idle-since', 'never'],
      ['--ids', file, '--index', '../escape'],
    ]) {
      await expect(run(args)).rejects.toBeInstanceOf(UsageError);
    }
    await expect(
      run(['--ids', await idsFile('conv_a', '', 'not an id', 'conv_b')]),
    ).rejects.toThrow('line 3');
    expect(calls).toEqual([]);
    expect(await run(['--ids', file, '--concurrency', '16'])).toBe(0);
  });

  it('skips blank and repeated lines of the list', async () => {
    const file = await idsFile('', 'conv_a', '  conv_b  ', 'conv_a', '\r', 'conv_b');
    expect(await run(['--ids', file])).toBe(0);
    expect(target.imports.map((conversation) => conversation.id).sort()).toEqual([
      'conv_a',
      'conv_b',
    ]);
    for (const id of ['conv_a', 'conv_b']) {
      expect(calls.filter((call) => call === `GET /v1/conversations/${id}/items`)).toHaveLength(1);
    }
  });

  it('stops with a usage error, before any import, without a key, a database or the add-on', async () => {
    const file = await idsFile('conv_a');
    await expect(run(['--ids', file], { shell: { DATABASE_URL: 'postgres://x' } })).rejects.toThrow(
      'ASKDARE_SOURCE_OPENAI_API_KEY',
    );
    await expect(
      run(['--ids', file], { shell: { ASKDARE_SOURCE_OPENAI_API_KEY: SOURCE_KEY } }),
    ).rejects.toThrow('DATABASE_URL');
    await expect(
      run(['--ids', file], {
        load: async () => {
          throw Object.assign(new Error(`Cannot find package '${POSTGRES_PACKAGE}'`), {
            code: 'ERR_MODULE_NOT_FOUND',
          });
        },
      }),
    ).rejects.toThrow(`npm install ${POSTGRES_PACKAGE}`);
    expect(target.imports).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('never sends the new project’s key to the old address', async () => {
    await expect(
      run(['--ids', await idsFile('conv_a')], {
        shell: {
          OPENAI_API_KEY: NEW_KEY,
          ASKDARE_SOURCE_OPENAI_BASE_URL: SOURCE,
          DATABASE_URL: 'postgres://localhost/askdare',
        },
      }),
    ).rejects.toThrow('ASKDARE_SOURCE_OPENAI_API_KEY');
    expect(calls).toEqual([]);
  });

  it('sends the old project’s key to OpenAI’s own address without its own, never to OPENAI_BASE_URL', async () => {
    const newProject: string[] = [];
    server.use(
      http.all('https://new-project.openai.test/v1/*', ({ request }) => {
        newProject.push(`${request.method} ${new URL(request.url).pathname}`);
        return HttpResponse.json({ error: { message: 'Wrong project.' } }, { status: 401 });
      }),
      ...serveSources('https://api.openai.com/v1', SOURCE_KEY),
    );
    const shell = {
      ASKDARE_SOURCE_OPENAI_API_KEY: SOURCE_KEY,
      OPENAI_API_KEY: NEW_KEY,
      OPENAI_BASE_URL: 'https://new-project.openai.test/v1',
      DATABASE_URL: 'postgres://localhost/askdare',
    };
    expect(await run(['--ids', await idsFile('conv_a')], { shell })).toBe(0);
    expect(newProject).toEqual([]);
    expect(calls).toContain('GET https://api.openai.com/v1/conversations/conv_a');
    expect(target.imports.map((conversation) => conversation.id)).toEqual(['conv_a']);
  });

  it('reads OPENAI_API_KEY with OPENAI_BASE_URL as one pair when the source has no key of its own', async () => {
    server.use(...serveSources('https://same-project.openai.test/v1', NEW_KEY));
    const shell = {
      OPENAI_API_KEY: NEW_KEY,
      OPENAI_BASE_URL: 'https://same-project.openai.test/v1',
      DATABASE_URL: 'postgres://localhost/askdare',
    };
    expect(await run(['--ids', await idsFile('conv_a')], { shell })).toBe(0);
    expect(calls).toContain('GET https://same-project.openai.test/v1/conversations/conv_a');
    expect(target.imports.map((conversation) => conversation.id)).toEqual(['conv_a']);
  });

  it("sends the app's organization, project and headers only with its own key", async () => {
    vi.stubEnv('OPENAI_ORG_ID', 'org-new');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj_new');
    vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Proxy-Token: of-the-new-one');
    try {
      const sent: (string | null)[][] = [];
      const record = http.get('https://*/v1/conversations/:id', ({ request }) => {
        const names = ['openai-organization', 'openai-project', 'x-proxy-token'];
        sent.push(names.map((name) => request.headers.get(name)));
        return HttpResponse.json({ error: { message: 'No.' } }, { status: 404 });
      });
      server.use(record);
      const file = await idsFile('conv_a');
      await run(['--ids', file, '--dry-run']);
      const shell = { OPENAI_API_KEY: NEW_KEY, DATABASE_URL: 'postgres://localhost/askdare' };
      await run(['--ids', file, '--dry-run'], { shell });
      expect(sent).toEqual([
        [null, null, null],
        ['org-new', 'proj_new', 'of-the-new-one'],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a source address that would expose the key', async () => {
    await expect(
      run(['--ids', await idsFile('conv_a')], {
        shell: {
          ASKDARE_SOURCE_OPENAI_API_KEY: SOURCE_KEY,
          ASKDARE_SOURCE_OPENAI_BASE_URL: 'http://old-project.example.com/v1',
          DATABASE_URL: 'postgres://localhost/askdare',
        },
      }),
    ).rejects.toThrow('ASKDARE_SOURCE_OPENAI_BASE_URL');
    expect(calls).toEqual([]);
  });

  it('deletes the copy of a conversation deleted while it was copied, and keeps one OpenAI can’t confirm', async () => {
    const deleted = sources.get('conv_a');
    if (deleted) deleted.afterList = 'deleted';
    const unconfirmed = sources.get('conv_b');
    if (unconfirmed) unconfirmed.afterList = 'unreachable';
    const report = join(folder, 'report.jsonl');
    const file = await idsFile('conv_a', 'conv_b');
    expect(await run(['--ids', file, '--report', report, '--concurrency', '1'])).toBe(0);
    expect(await target.info('conv_a')).toBeUndefined();
    expect(await target.info('conv_b')).toMatchObject({ id: 'conv_b', owner: OWNER });
    expect(
      (await readFile(report, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { id: 'conv_a', outcome: 'not_found' },
      { id: 'conv_b', outcome: 'imported' },
    ]);
    // The export's retrieve, then the check once the copy is stored.
    expect(calls.filter((call) => call === 'GET /v1/conversations/conv_a')).toHaveLength(2);
    expect(out.join('\n')).toContain('Imported: 1, already there: 0, not found: 1,');
  });

  it('asks for the original once after the import, so a copy is never removed on a later answer', async () => {
    const source = sources.get('conv_a');
    if (source) source.afterList = 'unreachable';
    expect(await run(['--ids', await idsFile('conv_a')])).toBe(0);
    expect(calls.filter((call) => call === 'GET /v1/conversations/conv_a')).toHaveLength(2);
    expect(waits).toEqual([]);
    expect(await target.info('conv_a')).toMatchObject({ id: 'conv_a' });
  });

  it('names the copy of a deleted conversation that it can’t delete, and fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const remove = vi.spyOn(target, 'delete').mockRejectedValue(new Error('private words'));
    try {
      const source = sources.get('conv_a');
      if (source) source.afterList = 'deleted';
      expect(await run(['--ids', await idsFile('conv_a')])).toBe(1);
      expect(remove).toHaveBeenCalledTimes(4);
      const logged = error.mock.calls.flat().join(' ');
      expect(logged).toContain('conversation conv_a');
      expect(logged).not.toContain('private words');
    } finally {
      remove.mockRestore();
      error.mockRestore();
    }
  });

  it('stops before any import when the schema is behind, with its fix', async () => {
    checks = [
      {
        status: 'fail',
        title: 'Postgres conversation store: the schema is at version 2.',
        fix: 'Run `npx askdare-postgres migrate` before this code serves requests.',
      },
    ];
    expect(await run(['--ids', await idsFile('conv_a')])).toBe(1);
    expect(err.join('\n')).toContain('npx askdare-postgres migrate');
    expect(target.imports).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("pages the admin store's list and copies only OpenAI's conversations, with their last activity", async () => {
    const lastAt = NOW - 3 * 24 * 60 * 60 * 1000;
    // A conversation the item store created: it has no original at OpenAI.
    const created = await target.create({ botId: 'support', owner: OWNER });
    admin = [summary('conv_a', lastAt), summary(created, lastAt), summary('conv_b', lastAt + 1)];
    const report = join(folder, 'report.jsonl');
    expect(await run(['--from-admin-store', '--report', report, '--concurrency', '1'])).toBe(0);
    expect(
      (await readFile(report, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { id: 'conv_a', outcome: 'imported' },
      { id: 'conv_b', outcome: 'imported' },
    ]);
    expect(out.join('\n')).toContain('Imported: 2, already there: 0, not found: 0,');
    expect(out.join('\n')).toContain('2 copies may still have an original at OpenAI');
    expect(adminQueries).toEqual([
      { from: '2025-11-22', to: '2026-12-26', order: 'latest', source: 'all', limit: 100 },
      {
        from: '2025-11-22',
        to: '2026-12-26',
        order: 'latest',
        source: 'all',
        limit: 100,
        cursor: '2',
      },
    ]);
    expect(target.imports.map(({ id, updatedAt }) => [id, updatedAt])).toEqual([
      ['conv_a', lastAt],
      ['conv_b', lastAt + 1],
    ]);
    expect(await target.info('conv_a')).toMatchObject({
      botId: 'support',
      owner: OWNER,
      createdAt: CREATED * 1000,
      version: 2,
    });
  });

  it('writes nothing in a dry run', async () => {
    const report = join(folder, 'report.jsonl');
    expect(
      await run(['--ids', await idsFile('conv_a', 'conv_b'), '--dry-run', '--report', report]),
    ).toBe(0);
    expect(target.imports).toEqual([]);
    expect(await target.info('conv_a')).toBeUndefined();
    expect(out.join('\n')).toContain('Dry run, nothing was written. Would import: 2');
    expect(await readFile(report, 'utf8')).toContain('"outcome":"would_import"');
  });

  it('resumes when it runs again, and reports every outcome with its exit code', async () => {
    const file = await idsFile(
      'conv_a',
      'conv_b',
      'conv_gone',
      'conv_other',
      'conv_compacted',
      'itm_x',
    );
    const report = join(folder, 'report.jsonl');
    expect(await run(['--ids', file, '--report', report, '--concurrency', '2'])).toBe(0);
    expect(out.join('\n')).toContain(
      "Imported: 2, already there: 0, not found: 2, not askdare's: 1, refused: 1, failed: 0.",
    );
    expect(out.join('\n')).toContain('2 copies may still have an original at OpenAI');
    expect(out.join('\n')).toContain('--delete-source');

    sources.set('conv_down', { ...conversationAt('d'), failures: { count: 99, status: 500 } });
    out = [];
    expect(
      await run([
        '--ids',
        await idsFile('conv_a', 'conv_b', 'conv_down'),
        '--report',
        report,
        '--concurrency',
        '1',
      ]),
    ).toBe(1);
    expect(out.join('\n')).toContain('Imported: 0, already there: 2,');
    expect(out.join('\n')).toContain('failed: 1.');
    expect(
      (await readFile(report, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { id: 'conv_a', outcome: 'already_there' },
      { id: 'conv_b', outcome: 'already_there' },
      { id: 'conv_down', outcome: 'failed', error: 'upstream_error' },
    ]);
  });

  it('counts retention from the creation with --idle-since created, and from the copy without admin records', async () => {
    expect(await run(['--ids', await idsFile('conv_a'), '--idle-since', 'created'])).toBe(0);
    expect(target.imports[0]?.updatedAt).toBe(CREATED * 1000);
    expect(adminQueries).toEqual([]);

    target = targetStore();
    admin = 'missing';
    const before = Date.now();
    expect(await run(['--ids', await idsFile('conv_a', 'conv_b')])).toBe(0);
    expect(target.imports[0]?.updatedAt).toBeGreaterThanOrEqual(before);
    expect(out.filter((line) => line.includes("admin store's tables")).length).toBe(1);
  });

  it('waits as OpenAI asks after a 429, and gives up on a conversation after 3 retries', async () => {
    const limited = sources.get('conv_a');
    if (limited) limited.failures = { count: 2, status: 429, retryAfterMs: 7_000 };
    expect(await run(['--ids', await idsFile('conv_a')])).toBe(0);
    expect(waits).toEqual([7_000, 7_000]);
    expect(target.imports.map((conversation) => conversation.id)).toEqual(['conv_a']);

    waits = [];
    const failing = sources.get('conv_b');
    if (failing) failing.failures = { count: 99, status: 503 };
    expect(await run(['--ids', await idsFile('conv_b', 'conv_a')])).toBe(1);
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(calls.filter((call) => call === 'GET /v1/conversations/conv_b')).toHaveLength(4);
    expect(err).toContain('Failed: conv_b (upstream_error)');
  });

  it('reports a failure by its code only, and a code that could quote content as internal_error', async () => {
    const info = target.info;
    target.info = async (id, signal) => {
      if (id === 'conv_a') throw Object.assign(new Error(`about ${TEXT}`), { code: TEXT });
      if (id === 'conv_b') throw Object.assign(new Error(`about ${TEXT}`), { code: '57P01' });
      return info(id, signal);
    };
    const report = join(folder, 'report.jsonl');
    expect(
      await run([
        '--ids',
        await idsFile('conv_a', 'conv_b'),
        '--report',
        report,
        '--concurrency',
        '1',
      ]),
    ).toBe(1);
    const written = await readFile(report, 'utf8');
    expect(
      written
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { id: 'conv_a', outcome: 'failed', error: 'internal_error' },
      { id: 'conv_b', outcome: 'failed', error: '57P01' },
    ]);
    expect(err).toEqual(['Failed: conv_a (internal_error)', 'Failed: conv_b (57P01)']);
    expect(`${output()}\n${written}`).not.toContain(TEXT);
  });

  it('prints and reports no message text, owner or key', async () => {
    const report = join(folder, 'report.jsonl');
    sources.set('conv_down', { ...conversationAt('d'), failures: { count: 99, status: 500 } });
    await run([
      '--ids',
      await idsFile('conv_a', 'conv_down'),
      '--report',
      report,
      '--delete-source',
      '--yes',
    ]);
    const written = `${output()}\n${await readFile(report, 'utf8')}`;
    for (const secret of [
      TEXT,
      'Shipped.',
      OWNER,
      'v_secret_owner',
      SOURCE_KEY,
      NEW_KEY,
      'Slow down',
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  it('opens the index for lookups only, and never embeds', async () => {
    expect(await run(['--ids', await idsFile('conv_a'), '--index', 'support'])).toBe(0);
    const [options] = opened;
    expect(options).toMatchObject({ url: 'postgres://localhost/askdare', indexId: 'support' });
    expect(options?.embedder.dimensions).toBe(1);
    expect(embeds[0]).not.toHaveBeenCalled();
    await expect(options?.embedder.embed(['x']) ?? Promise.resolve()).rejects.toThrow();
  });

  describe('--delete-source (decision 11)', () => {
    /** A run once copies made by an earlier one have settled: they carry the real export time. */
    const later = { now: () => Date.now() + 6 * 60 * 1000 };

    it('deletes the originals whose copies are complete, and no file', async () => {
      // Copies this run made, which carry this moment: it checked them itself.
      const now = { now: () => Date.now() };
      expect(
        await run(['--ids', await idsFile('conv_a', 'conv_b'), '--delete-source', '--yes'], now),
      ).toBe(0);
      expect(calls.filter((call) => call.startsWith('DELETE')).sort()).toEqual([
        'DELETE /v1/conversations/conv_a',
        'DELETE /v1/conversations/conv_b',
      ]);
      expect(out.join('\n')).toContain('2 conversations deleted at OpenAI.');
      expect(out.join('\n')).toContain('stay readable');
    });

    it('goes through every imported conversation without a list, and skips a copy with an item missing', async () => {
      await run(['--ids', await idsFile('conv_a', 'conv_b')]);
      // A turn written at OpenAI after the copy, by an instance that still ran the old store.
      sources.get('conv_b')?.items.push(message('msg_late', 'user', 'One more thing'));
      out = [];
      calls = [];
      const report = join(folder, 'report.jsonl');
      expect(await run(['--delete-source', '--yes', '--report', report], later)).toBe(0);
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([
        'DELETE /v1/conversations/conv_a',
      ]);
      expect(calls.some((call) => call.includes('/files'))).toBe(false);
      expect(out.join('\n')).toContain('1 conversation deleted at OpenAI.');
      expect(out.join('\n')).toContain('Incomplete: conv_b');
      expect(await readFile(report, 'utf8')).toContain('{"id":"conv_b","outcome":"incomplete"}');
      expect(sources.has('conv_b')).toBe(true);
    });

    it('never takes the original of a copy that an import on return may still be checking', async () => {
      let release: () => void = () => {};
      const held = sources.get('conv_a');
      if (held) {
        held.hold = {
          nth: 2,
          until: new Promise<void>((resolve) => {
            release = resolve;
          }),
        };
      }
      const wrapper = importOnReturn({
        from: openaiConversations({ apiKey: SOURCE_KEY, baseURL: SOURCE }),
        to: target,
      });
      // A returning visitor's first read: the export, the import, then the check, held here.
      const reading = wrapper.page('conv_a');
      await vi.waitFor(() => expect(sources.get('conv_a')?.retrieves).toBe(2));
      const now = { now: () => Date.now() };
      expect(await run(['--ids', await idsFile('conv_a'), '--delete-source', '--yes'], now)).toBe(
        0,
      );
      expect(out.join('\n')).toContain('already there: 1');
      expect(out.join('\n')).toContain('Recent: conv_a');
      expect(out.join('\n')).toContain('0 conversations deleted at OpenAI.');
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);

      release();
      expect((await reading).items.map((item) => item.id)).toEqual(['msg_q_a', 'msg_a_a']);
      expect(await target.info('conv_a')).toMatchObject({ id: 'conv_a', owner: OWNER });
      expect(sources.has('conv_a')).toBe(true);

      // Once it has settled, a later run takes the original.
      out = [];
      expect(await run(['--delete-source', '--yes'], later)).toBe(0);
      expect(out.join('\n')).toContain('1 conversation deleted at OpenAI.');
      expect(await target.info('conv_a')).toMatchObject({ id: 'conv_a' });
    });

    it('leaves for a later run the original of a copy that changed in the last 5 minutes', async () => {
      const copied = (id: string, minutesAgo: number): ImportedConversation => ({
        id,
        botId: 'support',
        owner: OWNER,
        createdAt: CREATED * 1000,
        updatedAt: NOW - minutesAgo * 60 * 1000,
        items: (sources.get(id)?.items ?? []).map((item) => ({
          id: String(item['id']),
          type: 'message',
          role: 'user',
          parts: [{ type: 'text', text: 'copied' }],
        })),
      });
      await target.import(copied('conv_a', 2));
      await target.import(copied('conv_b', 6));
      const report = join(folder, 'report.jsonl');
      expect(
        await run(['--delete-source', '--yes', '--report', report, '--concurrency', '1']),
      ).toBe(0);
      expect(
        (await readFile(report, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      ).toEqual([
        { id: 'conv_a', outcome: 'recent' },
        { id: 'conv_b', outcome: 'deleted' },
      ]);
      expect(out.join('\n')).toContain('1 original stays at OpenAI, each listed above.');
    });

    it('leaves an original whose copy is gone', async () => {
      await run(['--ids', await idsFile('conv_a')]);
      await target.delete('conv_a');
      const report = join(folder, 'report.jsonl');
      expect(await run(['--delete-source', '--yes', '--report', report], later)).toBe(0);
      expect(await readFile(report, 'utf8')).toBe('{"id":"conv_a","outcome":"incomplete"}\n');
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
      expect(sources.has('conv_a')).toBe(true);
    });

    it("leaves an original without askdare's metadata, and says so", async () => {
      await run(['--ids', await idsFile('conv_a')]);
      const original = sources.get('conv_a');
      if (original) original.metadata = {};
      out = [];
      calls = [];
      const report = join(folder, 'report.jsonl');
      expect(await run(['--delete-source', '--yes', '--report', report], later)).toBe(0);
      expect(await readFile(report, 'utf8')).toBe('{"id":"conv_a","outcome":"not_askdare"}\n');
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
      expect(out.join('\n')).toContain("Not askdare's: conv_a");
      expect(out.join('\n')).not.toContain('Incomplete');
      expect(out.join('\n')).toContain('1 original stays at OpenAI, each listed above.');
    });

    it('asks OpenAI only about IDs it issued', async () => {
      const started = 'itm_started_in_the_new_store';
      const own: ImportedConversation = {
        id: started,
        botId: 'support',
        owner: OWNER,
        createdAt: NOW,
        updatedAt: NOW,
        items: [],
      };
      const report = join(folder, 'report.jsonl');
      expect(await run(['--ids', await idsFile(started), '--report', report])).toBe(0);
      expect(await readFile(report, 'utf8')).toBe(`{"id":"${started}","outcome":"not_found"}\n`);
      // Stored by an import of the app's own, so the store lists it.
      await target.import(own);
      expect(await run(['--delete-source', '--yes'], later)).toBe(0);
      expect(calls).toEqual([]);
    });

    it('counts an original that is refused now among those that stay', async () => {
      await run(['--ids', await idsFile('conv_a')]);
      sources
        .get('conv_a')
        ?.items.push({ id: 'cmp_1', type: 'compaction', encrypted_content: 'gAAAA' });
      out = [];
      calls = [];
      const report = join(folder, 'report.jsonl');
      expect(await run(['--delete-source', '--yes', '--report', report], later)).toBe(0);
      expect(await readFile(report, 'utf8')).toBe('{"id":"conv_a","outcome":"refused"}\n');
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
      expect(out.join('\n')).toContain('Refused: conv_a');
      expect(out.join('\n')).toContain('1 original stays at OpenAI, each listed above.');
    });

    it('takes, with a list, only the originals of the conversations on it', async () => {
      // A settled copy from before, which neither list names.
      await target.import({
        id: 'conv_b',
        botId: 'support',
        owner: OWNER,
        createdAt: CREATED * 1000,
        updatedAt: NOW - 10 * 60 * 1000,
        items: ['msg_q_b', 'msg_a_b'].map((id) => ({
          id,
          type: 'message',
          role: 'user',
          parts: [{ type: 'text', text: 'copied' }],
        })),
      });
      expect(await run(['--ids', await idsFile('conv_a'), '--delete-source', '--yes'])).toBe(0);
      sources.set('conv_c', conversationAt('c'));
      admin = [summary('conv_c', NOW - 60 * 60 * 1000)];
      expect(await run(['--from-admin-store', '--delete-source', '--yes'])).toBe(0);
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([
        'DELETE /v1/conversations/conv_a',
        'DELETE /v1/conversations/conv_c',
      ]);
      expect(sources.has('conv_b')).toBe(true);
    });

    it('deletes nothing in a dry run', async () => {
      await run(['--ids', await idsFile('conv_a')]);
      calls = [];
      out = [];
      expect(await run(['--delete-source', '--dry-run'], later)).toBe(0);
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
      expect(out.join('\n')).toContain('Would delete 1 conversation at OpenAI.');
    });

    it("needs --yes when it can't ask: without a terminal, and with the list on standard input", async () => {
      await expect(run(['--delete-source'])).rejects.toThrow('--yes');
      const confirm = async (question: string) => {
        questions.push(question);
        return true;
      };
      await expect(
        run(['--ids', '-', '--delete-source'], { confirm, stdin: async () => 'conv_a\n' }),
      ).rejects.toThrow('--yes');
      expect(questions).toEqual([]);
      expect(
        await run(['--ids', '-', '--delete-source', '--yes'], { stdin: async () => 'conv_a\n' }),
      ).toBe(0);
      expect(out.join('\n')).toContain('1 conversation deleted at OpenAI.');
    });

    it('asks once, saying the messages stay readable by their ID, and deletes nothing on no', async () => {
      const file = await idsFile('conv_a', 'conv_b');
      const confirm = async (question: string) => {
        questions.push(question);
        return false;
      };
      expect(await run(['--ids', file, '--delete-source'], { confirm })).toBe(0);
      expect(questions).toHaveLength(1);
      expect(questions[0]).toContain('stay readable by their ID');
      expect(questions[0]).not.toMatch(/\b(permanent|purge|wipe)/i);
      expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
      expect(out.join('\n')).toContain('Nothing was deleted at OpenAI.');
    });
  });
});
