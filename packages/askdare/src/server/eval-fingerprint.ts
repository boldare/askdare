import type { Bot } from '../bot/define-bot';
import { versionNames } from '../bot/versions';
import { AskdareError } from '../errors';
import { canonicalJson } from '../eval/canonical-json';
import type { ModelGateway, VectorStoreFile } from '../gateway';
import { canonicalLocale } from '../i18n/texts';
import { PACKAGE_VERSION } from '../package-version';
import { EVAL_GRADER_VERSION, type EvalFingerprint, UNKNOWN_FINGERPRINT } from '../protocol/eval';
import { HTTP_TEMPLATE, isHttpTool } from '../tools/http-tool';
import { loadTurnTools } from '../tools/load';
import type { ResolvedEvalOptions } from './eval';

/*
 * The fingerprints of `askdare eval` (ADR-0035, as built in 0.9-e1): per bot, prompt version and
 * language, a hash of what a case's run depends on besides the case. A case whose hash and
 * fingerprint match its baseline entry is reported from the baseline. Hashes only leave the server:
 * never instructions or document text.
 */

/** How long a vector store listing or an index's `revision()` may take before its bot's cases run. */
export const KNOWLEDGE_TIMEOUT_MS = 30_000;

/** What `evalFingerprints` needs: the bots and languages the CLI named, and the app's setup. */
export interface EvalFingerprintRequest {
  /**
   * Bots the app has, each with the languages of its selected cases, as the CLI sent them, and
   * the gateway of its own provider.
   */
  readonly bots: readonly {
    readonly bot: Bot;
    readonly languages: readonly string[];
    readonly gateway: ModelGateway;
  }[];
  readonly grader: ResolvedEvalOptions['grader'];
  /** The request's: a CLI that went away stops the listings. */
  readonly signal: AbortSignal;
  /** Where a tool's own load failure goes, as a turn reports it. */
  readonly report: (error: AskdareError) => void;
}

/** The knowledge part of a bot's fingerprint, or `undefined` when it can't be known. */
type KnowledgePart = Readonly<Record<string, unknown>> | null | undefined;

const encoder = new TextEncoder();

async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(canonicalJson(value)));
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/**
 * An error's class only, never its message: a listing's error may quote a URL. The provider's
 * class when the gateway wrapped it.
 */
function errorClass(error: unknown): string {
  if (error instanceof AskdareError) {
    const cause = error.cause;
    return cause instanceof Error && cause.name !== 'Error' ? cause.name : error.code;
  }
  return error instanceof Error ? error.name : typeof error;
}

function logFailure(bot: Bot, what: string, error?: unknown): void {
  const kind = error === undefined ? '' : ` (${errorClass(error)})`;
  console.error(
    `[askdare] eval fingerprint of bot "${bot.id}": ${what}${kind}. Its cases will run.`,
  );
}

/** `work` with the request's signal and a deadline, also when `work` ignores its signal. */
function bounded<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(KNOWLEDGE_TIMEOUT_MS)]);
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(deadline.reason);
    if (deadline.aborted) {
      stop();
      return;
    }
    deadline.addEventListener('abort', stop, { once: true });
    work(deadline).then(
      (value) => {
        deadline.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        deadline.removeEventListener('abort', stop);
        reject(error);
      },
    );
  });
}

/** A vector store's files as the fingerprint keeps them: by `kb sync`'s attributes where set. */
function storeFiles(files: readonly VectorStoreFile[]): readonly (readonly (string | null)[])[] {
  return files
    .map((file) =>
      file.path !== undefined && file.sha256 !== undefined
        ? [file.path, file.sha256, file.title ?? null, file.url ?? null, file.status]
        : [file.fileId, file.status],
    )
    .sort((a, b) => {
      const left = JSON.stringify(a);
      const right = JSON.stringify(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
}

/**
 * `value` with every string equal to `id` replaced: the provider's tools name the vector store,
 * and a store synced from the same folder in CI must fingerprint the same.
 */
function withoutStoreId(value: unknown, id: string): unknown {
  if (value === id) return '<vector store>';
  if (Array.isArray(value)) return value.map((item) => withoutStoreId(item, id));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withoutStoreId(item, id)]),
    );
  }
  return value;
}

/**
 * Each bot's fingerprints, for every version and every language it was asked for: `fingerprint`
 * without the grader, `graded` with it. `unknown` where the server can't tell: the gateway has no
 * `evalInputs`, the instructions throw for a language, a language isn't a BCP 47 tag, or, for all
 * of a bot's values, a tool with `load` sat out or its knowledge listing or revision is
 * unavailable. The tools' loading and the knowledge are read once per bot, and a vector store's
 * listing once per store.
 */
export async function evalFingerprints(
  request: EvalFingerprintRequest,
): Promise<ReadonlyMap<string, readonly EvalFingerprint[]>> {
  const { grader, signal } = request;
  // A tool's own report: its message names no URL, header or remote text (`ToolLoadContext`).
  const reportTool = (error: Error): void => {
    request.report(new AskdareError('internal_error', { message: error.message.slice(0, 300) }));
  };
  // Per gateway: a vector store belongs to the project of one key.
  const listings = new Map<ModelGateway, Map<string, Promise<readonly VectorStoreFile[]>>>();
  const listing = (
    gateway: ModelGateway,
    vectorStoreId: string,
    list: NonNullable<ModelGateway['vectorStoreFiles']>,
  ): Promise<readonly VectorStoreFile[]> => {
    let stores = listings.get(gateway);
    if (stores === undefined) {
      stores = new Map();
      listings.set(gateway, stores);
    }
    let files = stores.get(vectorStoreId);
    if (files === undefined) {
      files = bounded(signal, (deadline) => list({ vectorStoreId, signal: deadline }));
      stores.set(vectorStoreId, files);
    }
    return files;
  };

  const knowledgePart = async (bot: Bot, gateway: ModelGateway): Promise<KnowledgePart> => {
    const { knowledge } = bot;
    if (knowledge === undefined) return null;
    try {
      if (knowledge.vectorStoreId !== undefined) {
        const list = gateway.vectorStoreFiles?.bind(gateway);
        if (list === undefined) {
          logFailure(bot, 'this provider path can’t list its vector store');
          return undefined;
        }
        const files = await listing(gateway, knowledge.vectorStoreId, list);
        return { maxResults: knowledge.maxResults, files: storeFiles(files) };
      }
      const { index } = knowledge;
      if (index.revision === undefined) {
        logFailure(bot, 'its knowledge index has no revision()');
        return undefined;
      }
      const revision = await bounded(signal, (deadline) =>
        Promise.resolve(index.revision?.({ signal: deadline })),
      );
      if (typeof revision !== 'string') {
        logFailure(bot, 'its knowledge index has no revision yet');
        return undefined;
      }
      return { maxResults: knowledge.maxResults, revision };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      logFailure(
        bot,
        knowledge.vectorStoreId === undefined
          ? 'the knowledge revision failed'
          : 'the knowledge listing failed',
        error,
      );
      return undefined;
    }
  };

  const ofBot = async (
    bot: Bot,
    languages: readonly string[],
    gateway: ModelGateway,
  ): Promise<EvalFingerprint[]> => {
    const [turnBot, knowledge] = await Promise.all([
      loadTurnTools(bot, { signal, report: reportTool }),
      knowledgePart(bot, gateway),
    ]);
    // A tool that sat out changes what the model is offered, so nothing about the bot is known.
    const known = knowledge !== undefined && turnBot.tools.length >= bot.tools.length;
    const storeId = bot.knowledge?.vectorStoreId;
    const shared = {
      askdare: PACKAGE_VERSION,
      limits: {
        maxSteps: bot.limits.maxSteps,
        remoteCallsPerTurn: bot.limits.remoteCalls.perTurn,
      },
      knowledge,
      webSearch: bot.webSearch ?? null,
      guardrails: {
        moderation: bot.guardrails.moderation ?? null,
        toolResults: bot.guardrails.toolResults,
      },
      httpTools: bot.tools
        .flatMap((tool) => (isHttpTool(tool) ? [{ name: tool.name, ...tool[HTTP_TEMPLATE] }] : []))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    };
    const gradedBy =
      grader === undefined
        ? null
        : { model: grader.model, settings: grader.settings, version: EVAL_GRADER_VERSION };
    const values: EvalFingerprint[] = [];
    for (const version of versionNames(bot)) {
      for (const language of languages) {
        const unknown = {
          version,
          language,
          fingerprint: UNKNOWN_FINGERPRINT,
          graded: UNKNOWN_FINGERPRINT,
        };
        const locale = canonicalLocale(language);
        if (!known || locale === undefined || gateway.evalInputs === undefined) {
          values.push(unknown);
          continue;
        }
        let provider: unknown;
        try {
          provider = gateway.evalInputs({ bot: turnBot, version, context: { locale } });
        } catch (error) {
          logFailure(
            bot,
            `the instructions of version "${version}" threw for language "${locale}"`,
            error,
          );
          values.push(unknown);
          continue;
        }
        const inputs = {
          ...shared,
          provider: storeId === undefined ? provider : withoutStoreId(provider, storeId),
        };
        values.push({
          version,
          language,
          fingerprint: await hash(inputs),
          graded: await hash({ ...inputs, grader: gradedBy }),
        });
      }
    }
    return values;
  };

  const entries = await Promise.all(
    request.bots.map(
      async ({ bot, languages, gateway }) =>
        [bot.id, await ofBot(bot, [...new Set(languages)], gateway)] as const,
    ),
  );
  return new Map(entries);
}
