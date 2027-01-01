// The .js suffix: Next.js has no exports map, so plain Node ESM can't resolve `next/server`.
import { after } from 'next/server.js';
import type { AdminDashboard, AdminRole } from '../admin/dashboard';
import type { AdminStore } from '../admin/port';
import { isBasePath } from '../base-path';
import { type BotHandle, botOf, compactionWarnings } from '../bot/define-bot';
import type { BotModel } from '../bot/model-settings';
import { checkHostedTools } from '../bot/web-search';
import type { ConversationStore } from '../conversations/port';
import { historyReader } from '../conversations/provider-history';
import { AskdareError, forLog } from '../errors';
import { FILE_RETENTION_DAYS } from '../files/attachments';
import type { FileStore } from '../files/port';
import type { ChatLeadReport } from '../forms/lead-report';
import {
  FONT_FILES,
  FONTS_CSS,
  FONTS_CSS_FILE,
  LOADER_JS,
  SKIN_CSS,
  SKIN_CSS_FILE,
  WIDGET_CSS,
  WIDGET_CSS_FILE,
  WIDGET_JS,
  WIDGET_JS_FILE,
} from '../generated/assets';
import type { LiveChannel } from '../handoff/live';
import type { HandoffTransport } from '../handoff/report';
import { getClientIp, type TrustProxy } from '../limits/client-ip';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import { checkBotOnAdapter } from '../model/adapter-checks';
import type { ModelProvider } from '../model/model-provider';
import { openaiConversations } from '../openai/conversations';
import { resolveHandle } from '../openai/profiles/model-provider';
import {
  checkBotOnProvider,
  type ProviderSetup,
  unconfiguredModels,
} from '../openai/profiles/startup';
import type { ErrorCode } from '../protocol/events';
import { memoryTurnLog } from '../resume/memory-turn-log';
import type { TurnEventLog } from '../resume/turn-log';
import { createIdentityVerifier, type IdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { type AdminWriter, adminWriter } from '../server/admin-records';
import {
  type ChatHandlerAdminConsoleLiveOptions,
  resolveConsoleLive,
} from '../server/console-live';
import { type EvalOptions, resolveEvalOptions } from '../server/eval';
import { explain, TROUBLESHOOTING } from '../server/explain';
import type { ChatFeedbackReport } from '../server/feedback-report';
import { createRequestHandler } from '../server/handler';
import { hookError } from '../server/stream-turn';
import { type ChatSweepOptions, type ChatSweepResult, createSweep } from '../server/sweep';
import type { ChatTranscriptReport } from '../server/transcript-report';
import type { ChatUsageReport } from '../server/usage-report';
import { type MessageTimes, resolveTimes } from '../times/options';
import { botGateways } from './bot-gateways';
import { checkServices } from './services';

/** OpenAI's limit on the files of one request, together (ADR-0037). */
const MAX_REQUEST_FILE_BYTES = 50_000_000;

export interface ChatHandlerOptions {
  readonly bots: readonly BotHandle[];
  /** Path of the catch-all route. Default `/api/chat` (route file `app/api/chat/[...path]/route.ts`). */
  readonly basePath?: string;
  /** Default `process.env.OPENAI_API_KEY`. */
  readonly openaiApiKey?: string;
  /**
   * The model provider the bots run on (ADR-0042, ADR-0047): one for all, such as `openRouter()`,
   * `openai({ apiKey })` or `modelProvider(adapter)` from `@boldare/askdare` for an adapter of your
   * own (experimental), or a function that picks one for each bot from its ID. OpenAI with
   * `OPENAI_API_KEY` when unset. A function runs for every operation that needs a model, and the
   * bot answers `bot_unavailable` when it returns no provider, throws or takes longer than 10 s.
   * A provider needs a `conversations` store that keeps items, and bots that use what it lacks are
   * refused at startup, or with a function when they first get that provider: see
   * docs/providers.md. Not together with `openaiApiKey`.
   */
  readonly provider?:
    | ModelProvider
    | ((context: { readonly botId: string }) => ModelProvider | Promise<ModelProvider>);
  /**
   * Who transcribes dictations and who moderates texts (ADR-0047, decision 6), such as
   * `{ transcription: openai({ apiKey }), moderation: openai({ apiKey }) }`, so that bots on a
   * provider without them, such as `openRouter()`, keep `voice` and `moderation`. An entry serves
   * every bot that uses it, bots on OpenAI included. Never implied: without an entry, a bot's own
   * provider serves, and one that has no such service is refused. See docs/providers.md.
   */
  readonly services?: ChatHandlerServicesOptions;
  /**
   * Another model for a bot, which answers the rest of a turn when the bot's own model fails for a
   * while (ADR-0047, decision 10). Off unless set. It gets `{ botId }` only, and returns `{
   * provider, model }`, or undefined for a bot without one. It applies only when the bot's provider
   * calls the failure of the turn's first model call temporary, such as a rate limit, a server
   * error, an overload, a timeout or a lost connection, before anything reached the visitor and
   * before any tool ran. It lasts for that turn: the next one tries the bot's own model first. It
   * needs a `conversations` store that keeps items, and `files` for bots with attachments. The
   * conversation goes to that provider. See docs/providers.md.
   */
  readonly fallback?: (context: {
    readonly botId: string;
  }) => ChatHandlerFallback | undefined | Promise<ChatHandlerFallback | undefined>;
  /** Token secret, at least 32 characters. Default `process.env.CHAT_SECRET`. */
  readonly secret?: string;
  /** Former secrets still accepted during rotation. Default: comma-separated `process.env.CHAT_SECRET_PREVIOUS`. */
  readonly previousSecrets?: readonly string[];
  /**
   * Secret the site's backend signs identity tokens with, for `askdare('identify')` (ADR-0009).
   * At least 32 random characters, different from `secret`. Default `process.env.IDENTITY_SECRET`;
   * without one, identity is off.
   */
  readonly identitySecret?: string;
  readonly limits?: ChatHandlerLimitsOptions;
  /**
   * Where conversations are stored (ADR-0024). Default `openaiConversations()`: OpenAI keeps them,
   * with no database of yours. Chosen on the server only; the widget never picks it.
   */
  readonly conversations?: ConversationStore;
  /**
   * Visitors' attachments in your own storage (ADR-0037), such as `s3Files()` from
   * `@boldare/askdare-s3`: each turn reads them back and sends them inline, so nothing is kept at
   * OpenAI Files. Needs a `conversations` store that keeps items, such as `postgresConversations()`;
   * refused with `openaiConversations()`. Without it, attachments go to OpenAI Files.
   */
  readonly files?: ChatHandlerFilesOptions;
  /**
   * Resuming an answer after a dropped connection (ADR-0027): each turn writes its events to a
   * log for a few minutes, and a client that lost its stream continues it from there.
   */
  readonly resume?: ChatHandlerResumeOptions;
  /**
   * Called for every server error (status 500 and up), for an error that ends a streamed answer,
   * once a day when a bot-wide or the global budget runs out, and when `onTranscript` throws, for
   * your monitoring, such as Sentry. Defaults to one `console.error` line with a pointer to the
   * troubleshooting guide. Never receives message contents or API keys. May be async; nothing it
   * throws reaches the request.
   */
  readonly onError?: (report: ChatErrorReport) => void | Promise<void>;
  /**
   * Called once per chat turn, after its answer has streamed, including turns that failed: the
   * tokens it used, how long it took, which tools it called. For cost tracking and tracing, e.g.
   * with `@boldare/askdare-otel`. Counters and pseudonyms only, never message text. May be async;
   * nothing it throws reaches the chat.
   */
  readonly onUsage?: (report: ChatUsageReport) => void | Promise<void>;
  /**
   * Called when a visitor rates an answer 👍 or 👎, with an optional comment, or takes a rating
   * back. Without it, answers can't be rated; a bot can opt out with `widget.feedback: false`.
   * askdare stores no ratings: keep them here. May be async; nothing it throws reaches the chat.
   */
  readonly onFeedback?: (report: ChatFeedbackReport) => void | Promise<void>;
  /**
   * Called once per chat turn whose answer finished, after it has streamed, with what the visitor
   * sent (after `onInput`) and the answer they saw (after output checks), to keep your own
   * transcripts. The only hook that receives message content: treat it as personal data. Off
   * unless set. May be async; nothing it throws reaches the chat, and `onError` gets its error's
   * name, never its message.
   */
  readonly onTranscript?: (report: ChatTranscriptReport) => void | Promise<void>;
  /**
   * Receives each request for a person (ADR-0030), such as `webhookHandoff()` or `emailHandoff()`.
   * Awaited, with a 10-second deadline: what it does decides what the visitor sees, and a throw or
   * the deadline means the request failed (`onError` gets the error's name only). Required when a
   * bot turns `handoff` on, unless `liveChannel` takes its requests, or `admin.console.live`
   * answers a bot with `handoff.live`. It is also the notice of `admin.console.live`, unless
   * `notify` says otherwise, for a bot whose live chats the `liveChannel` doesn't answer: without
   * one, or with `handoff.live.answerIn: 'console'`. As that notice, a throw or the deadline fails
   * the request only while nobody takes chats in the console, and the chat opens otherwise. The
   * report carries contact details: treat it as personal data.
   */
  readonly onHandoff?: HandoffTransport;
  /**
   * Where live chats happen (ADR-0044), such as `slackLiveChannel()` from `@boldare/askdare-slack`.
   * A bot with `handoff.live` needs it or `admin.console.live`, and a bot with
   * `handoff.live.answerIn: 'channel'` needs it. Its vendor calls `POST <basePath>/handoff/<name>`,
   * which only the channel's `receive` authenticates. Bots without `live` use `onHandoff` when it
   * is set, and this channel's one-way post otherwise.
   */
  readonly liveChannel?: LiveChannel;
  /**
   * Receives each sent form (ADR-0031) after the response, with the visitor's validated values.
   * askdare stores none of them: keep them here. Required when a bot offers forms to the model. A
   * throw goes to `onError` by the error's name only. Treat the report as personal data.
   */
  readonly onLead?: (report: ChatLeadReport) => void | Promise<void>;
  /**
   * Serves the state gallery: `/embed/<bot>?gallery=<state>&preset=<preset>&scheme=<scheme>`
   * renders fixture states without calling the model. For development and visual tests; leave
   * it off in production.
   */
  readonly gallery?: boolean;
  /**
   * The admin store and console (ADR-0016, ADR-0032). With `store`, askdare writes each turn's
   * counters, ratings and, with `transcripts`, transcripts there itself, and deleting or sweeping a
   * conversation deletes its records too. `console` turns on the owners' console at
   * `<basePath>/admin`.
   */
  readonly admin?: ChatHandlerAdminOptions;
  /**
   * Turns on `POST <basePath>/eval` for `npx @boldare/askdare eval` (ADR-0035), even as `eval: {}`:
   * regression tests of the bots' answers, run against this app by a caller that knows
   * `CHAT_SECRET`. Eval turns count toward each bot's `dailyTokens` and reach `onUsage` with
   * `source: 'eval'`; they never reach `onTranscript`, `onFeedback`, `onHandoff`, `onLead` or the
   * admin store. Off unless set. With `cases`, the console's Tests view runs those case files too,
   * for a `developer`. See docs/eval.md.
   */
  readonly eval?: EvalOptions;
}

export interface ChatHandlerFilesOptions {
  /** Where the files live, such as `s3Files()` from `@boldare/askdare-s3`, or `memoryFiles()`. */
  readonly store: FileStore;
  /**
   * Days a file is kept, once the app calls `sweep()` on a schedule: older files are deleted even
   * while their conversation lives on, and the model then gets a placeholder. Default 30, at most 400.
   */
  readonly retentionDays?: number;
}

/**
 * The providers of transcription and moderation (ADR-0047, decision 6). Only `openai()` serves
 * them. A function gets `{ botId }` and returns one, with the rules of a `provider` function: it
 * runs for each operation that needs the service, which answers `bot_unavailable` when it returns
 * nothing or another provider, throws or takes longer than 10 s. See docs/providers.md.
 */
export interface ChatHandlerServicesOptions {
  /** Transcribes the dictations of every bot with `voice`, whatever its provider. */
  readonly transcription?:
    | ModelProvider
    | ((context: { readonly botId: string }) => ModelProvider | Promise<ModelProvider>)
    | undefined;
  /** Moderates the texts of every bot with `moderation`, whatever its provider. */
  readonly moderation?:
    | ModelProvider
    | ((context: { readonly botId: string }) => ModelProvider | Promise<ModelProvider>)
    | undefined;
}

/** The model a bot's turn moves to when the bot's own model fails for a while (ADR-0047, decision 10). */
export interface ChatHandlerFallback {
  /** Where it runs: openai(), openRouter() or modelProvider(). */
  readonly provider: ModelProvider;
  /** An ID, or an ID with its settings, as defineBot's `model` takes it. */
  readonly model: string | BotModel;
}

export interface ChatHandlerAdminOptions {
  /** Where admin records live, such as `postgresAdminStore()` from `@boldare/askdare-postgres`. */
  readonly store?: AdminStore;
  /**
   * Also keep each turn's text (the visitor's message and the answer they saw) in the store.
   * Personal data: off by default; needs `store`.
   */
  readonly transcripts?: boolean;
  /** Days records are kept, once the app calls `sweep()` on a schedule. Default 30, at most 400. */
  readonly retentionDays?: number;
  /** The console at `<basePath>/admin`, off unless set. */
  readonly console?: ChatHandlerAdminConsoleOptions;
}

/** A console user's role and, optionally, the bots they may see (ADR-0034). */
export interface ChatHandlerAdminUser {
  readonly role: AdminRole;
  /** The bot IDs the user sees records and configuration of: at least one. Without it, every bot. */
  readonly bots?: readonly [string, ...string[]];
}

export interface ChatHandlerAdminConsoleOptions {
  /**
   * Users who may sign in with an identity token: the `sub` of a JWT signed with
   * `IDENTITY_SECRET`, audience `askdare:admin`, at most 10 minutes long, passed to the console
   * as `<basePath>/admin#identity=<jwt>`. Without it, only `ADMIN_SECRET` signs in, as an `owner`;
   * one of the two is required.
   *
   * A map gives each user a role (`viewer`, `reviewer`, `developer` or `owner`) and, with
   * `{ role, bots }`, limits them to some bots. A list gives each user `developer` on every bot.
   * Checked on the console's first request: an unknown role or `bots: []` is a setup error. A
   * change of a user's role or bots ends their sessions at their next request.
   */
  readonly allow?: readonly string[] | Readonly<Record<string, AdminRole | ChatHandlerAdminUser>>;
  /** The stage 2 dashboard, such as `adminDashboard()` from `@boldare/askdare-admin`. Needs `store`. */
  readonly dashboard?: AdminDashboard;
  /**
   * Live chat answered from the console (ADR-0055), off unless set: `true` for every default, or
   * an object of options. It lets console users write to visitors, for the bots with
   * `handoff.live` unless their `answerIn` is `'channel'`. Needs `store` with `liveChats`. A value
   * out of range or an unknown key stops the route from loading.
   */
  readonly live?: boolean | ChatHandlerAdminConsoleLiveOptions;
  /**
   * Where and how the console shows message times (ADR-0058): `show: 'all'` by default, the other
   * fields as for the chat. A bad value stops the route from loading.
   */
  readonly times?: boolean | 'live' | 'all' | MessageTimes;
}

/** One server error, as `onError` receives it. */
export interface ChatErrorReport {
  /** The stable code the widget also receives, such as `bot_unavailable` or `upstream_error`. */
  readonly code: ErrorCode;
  /** What went wrong, for you: a missing key, a model the project can't use. Never shown to visitors. */
  readonly message: string;
  /** The underlying error, with any API key cut down to its prefix. */
  readonly cause?: unknown;
}

export interface ChatHandlerLimitsOptions {
  /**
   * Counter storage for rate limits and budgets. Defaults to per-process memory, which is weak when
   * several instances serve traffic; use `@boldare/askdare-upstash` there.
   */
  readonly store?: RateLimitStore;
  /** How to read the client IP behind your proxy. Default `auto` (Vercel, otherwise one proxy). */
  readonly trustProxy?: TrustProxy;
  /**
   * Input plus output tokens per UTC day across all bots, with input read from the prompt cache
   * counted as a tenth of a token. Unlimited by default.
   */
  readonly globalDailyTokens?: number;
  /**
   * Refuse to start without a shared `store`, instead of warning in production that limits are
   * per instance (ADR-0019). For example `process.env.NODE_ENV === 'production'`, so development
   * keeps the in-memory store. Default `false`.
   */
  readonly requireSharedStore?: boolean;
}

export interface ChatHandlerResumeOptions {
  /**
   * Where turns keep their events, for the turn timeout plus a minute after the last one. Defaults
   * to `memoryTurnLog()`, per instance: a reconnect that reaches another instance reloads the
   * history instead. With several instances, use a shared log such as `upstashTurnLog()` from
   * `@boldare/askdare-upstash`.
   */
  readonly log?: TurnEventLog;
}

export type RouteHandler = (request: Request) => Promise<Response>;

export interface ChatHandlers {
  readonly GET: RouteHandler;
  readonly POST: RouteHandler;
  readonly DELETE: RouteHandler;
  /**
   * Deletes conversations idle for `idleDays` (with a store that can list them, not OpenAI's),
   * with their files and admin records, then admin records older than `admin.retentionDays`. Call
   * it from your own scheduled route, behind its own secret; askdare schedules nothing.
   */
  readonly sweep: (options?: ChatSweepOptions) => Promise<ChatSweepResult>;
}

export type { ChatSweepOptions, ChatSweepResult };

/** Keeps async work alive after the response on serverless hosts, where there is a request scope. */
function keepAlive(work: Promise<unknown>): void {
  try {
    after(work);
  } catch {
    // No request scope or no platform waitUntil: the work still runs while the process lives.
  }
}

/** Wraps an app's hook so it can't break a request: anything it throws is logged by name only. */
function guard<T>(
  name: string,
  hook: ((value: T) => void | Promise<void>) | undefined,
): ((value: T) => Promise<void>) | undefined {
  if (!hook) return undefined;
  return async (value) => {
    try {
      await hook(value);
    } catch (error) {
      console.error(`[askdare] the ${name} hook failed: ${hookError(error)}`);
    }
  };
}

function required(value: string | undefined, name: string): string {
  if (!value) {
    throw new AskdareError('bot_unavailable', { cause: `${name} is not configured.` });
  }
  return value;
}

/**
 * Creates the Next.js route handlers for askdare. Mount them in a catch-all route:
 *
 * ```ts
 * // app/api/chat/[...path]/route.ts
 * export const maxDuration = 300;
 * export const { GET, POST, DELETE } = createChatHandler({ bots });
 * ```
 *
 * Secrets are read on the first request, so importing the route (for example during
 * `next build`) never requires them.
 */
export function createChatHandler(options: ChatHandlerOptions): ChatHandlers {
  const basePath = options.basePath ?? '/api/chat';
  if (!isBasePath(basePath)) {
    throw new TypeError(`[askdare] basePath must look like /api/chat, got "${basePath}".`);
  }
  const ids = options.bots.map((bot) => bot.id);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate) throw new TypeError(`[askdare] Duplicate bot id "${duplicate}".`);
  if (ids.length === 0) throw new TypeError('[askdare] Define at least one bot.');

  /** null: no IDENTITY_SECRET, so identity is off. */
  let identity: IdentityVerifier | null | undefined;
  let tokens: Promise<TokenService> | undefined;
  const store = options.limits?.store ?? memoryStore();
  if (!store.shared && options.limits?.requireSharedStore === true) {
    throw new TypeError(
      '[askdare] limits.requireSharedStore is on, but limits.store is not shared across instances. Pass a shared store such as @boldare/askdare-upstash.',
    );
  }
  if (!store.shared && process.env['NODE_ENV'] === 'production') {
    console.warn(
      '[askdare] Rate limits are kept in memory, per instance. With more than one instance, use a shared store such as @boldare/askdare-upstash.',
    );
  }
  const turnLog = options.resume?.log ?? memoryTurnLog();
  const conversations =
    options.conversations ??
    openaiConversations(options.openaiApiKey === undefined ? {} : { apiKey: options.openaiApiKey });
  const bots = options.bots.map(botOf);
  const option = options.provider;
  const resolver = typeof option === 'function' ? option : undefined;
  const provider =
    option === undefined || typeof option === 'function' ? undefined : resolveHandle(option);
  const services = checkServices(options.services);
  const setup = (): ProviderSetup => ({
    conversations: options.conversations,
    files: options.files !== undefined,
    eval: options.eval && resolveEvalOptions(options.eval),
    services: {
      transcription: services.transcription !== undefined,
      moderation: services.moderation !== undefined,
    },
  });
  if (resolver || provider) {
    if (options.openaiApiKey !== undefined) {
      throw new TypeError(
        `[askdare] openaiApiKey and provider can't be set together: ${
          resolver
            ? "the provider function picks each bot's provider and key"
            : provider?.kind === 'openai'
              ? 'the bots run on openai(), which has its own apiKey option'
              : `the bots run on ${provider?.label}`
        }, so the OpenAI key would be unused. Remove one of them.`,
      );
    }
  }
  if (resolver || provider?.kind === 'openai') {
    // openaiConversations() keeps conversations with OPENAI_API_KEY, or its own apiKey.
    const who = resolver ? 'A provider function' : 'provider: openai()';
    if (options.conversations === undefined || historyReader(options.conversations) !== undefined) {
      throw new TypeError(
        `[askdare] ${who} needs a conversation store that keeps items, such as postgresConversations() from @boldare/askdare-postgres. openaiConversations() is tied to one key, not to the provider's.`,
      );
    }
    // sweep() deletes files without knowing their bot, so it couldn't pick a key for OpenAI Files.
    const attaching = options.files ? undefined : bots.find((bot) => bot.attachments);
    if (attaching) {
      throw new TypeError(
        `[askdare] Bot "${attaching.id}" turns attachments on, which with ${resolver ? 'a provider function' : 'provider: openai()'} need files in createChatHandler, such as s3Files() from @boldare/askdare-s3: askdare can't delete OpenAI Files with the provider's key.`,
      );
    }
  }
  if (provider?.kind === 'profile') {
    const known = setup();
    for (const bot of bots) checkBotOnProvider(bot, provider.profile, known);
    const unconfigured = unconfiguredModels(bots, provider.profile);
    if (unconfigured !== undefined) console.warn(`[askdare] ${unconfigured}`);
  } else if (provider?.kind === 'adapter') {
    const known = setup();
    for (const bot of bots) checkBotOnAdapter(bot, provider.adapter, known);
  } else if (!resolver) {
    // OpenAI hosts web search in its Responses API (ADR-0038, decision 3).
    checkHostedTools(bots, { webSearch: true });
  }
  const { fallback } = options;
  if (fallback !== undefined) {
    if (typeof fallback !== 'function') {
      throw new TypeError(
        '[askdare] fallback must be a function that gets { botId } and returns { provider, model }, or undefined for a bot without a fallback.',
      );
    }
    if (options.conversations === undefined || historyReader(options.conversations) !== undefined) {
      throw new TypeError(
        "[askdare] fallback needs a conversation store that keeps items, such as postgresConversations() from @boldare/askdare-postgres. A conversation kept at OpenAI can't continue on another model.",
      );
    }
    const attaching = options.files ? undefined : bots.find((bot) => bot.attachments);
    if (attaching) {
      throw new TypeError(
        `[askdare] Bot "${attaching.id}" turns attachments on, which with fallback need files in createChatHandler, such as s3Files() from @boldare/askdare-s3: files kept at OpenAI Files belong to one key.`,
      );
    }
  }
  // Each bot's provider, from a resolver, is checked when the bot first gets it, and so is its
  // fallback's.
  const gateways = botGateways({
    provider: resolver ?? provider,
    openaiApiKey: options.openaiApiKey,
    setup,
    services,
    fallback,
  });
  for (const warning of compactionWarnings(bots, historyReader(conversations) !== undefined)) {
    console.warn(`[askdare] ${warning}`);
  }
  const fileOptions = options.files;
  const fileRetentionDays = fileOptions?.retentionDays ?? FILE_RETENTION_DAYS;
  if (fileOptions) {
    if (!Number.isInteger(fileRetentionDays) || fileRetentionDays < 1 || fileRetentionDays > 400) {
      throw new TypeError(
        '[askdare] files.retentionDays must be a whole number of days, 1 to 400.',
      );
    }
    // An OpenAI conversation would store the inline bytes at OpenAI, which isn't eligible for Zero
    // Data Retention either, while the app believes they are in its bucket (ADR-0037, decision 3).
    if (historyReader(conversations) !== undefined) {
      throw new TypeError(
        '[askdare] files needs a conversation store that keeps items, such as postgresConversations() from @boldare/askdare-postgres. With openaiConversations(), each turn would store the files inline in the OpenAI conversation, which is kept at OpenAI and not eligible for Zero Data Retention.',
      );
    }
    if (!fileOptions.store.sweep) {
      console.warn(
        '[askdare] The file store has no sweep(), so files.retentionDays deletes nothing: add a lifecycle rule to its bucket that deletes files after that many days.',
      );
    }
    for (const bot of bots) {
      const allowed = bot.attachments;
      if (allowed && allowed.maxPerConversation < allowed.maxPerMessage) {
        throw new TypeError(
          `[askdare] Bot "${bot.id}": attachments.maxPerConversation (${allowed.maxPerConversation}) must be at least maxPerMessage (${allowed.maxPerMessage}).`,
        );
      }
      // Every turn replays every file, and OpenAI takes at most 50 MB of files per request. It holds
      // on every provider: a provider function's choice isn't known here.
      if (
        allowed &&
        allowed.maxPerConversation * Math.ceil(allowed.maxBytes / 3) * 4 > MAX_REQUEST_FILE_BYTES
      ) {
        throw new TypeError(
          `[askdare] Bot "${bot.id}": attachments.maxPerConversation × maxBytes, Base64-encoded, must stay under 50 MB, the most files OpenAI takes per request. It holds for every provider. Lower one of them.`,
        );
      }
    }
  }
  const adminOptions = options.admin;
  const retentionDays = adminOptions?.retentionDays ?? 30;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 400) {
    throw new TypeError('[askdare] admin.retentionDays must be a whole number of days, 1 to 400.');
  }
  if (adminOptions?.transcripts === true && !adminOptions.store) {
    throw new TypeError('[askdare] admin.transcripts needs admin.store.');
  }
  const consoleOptions = adminOptions?.console;
  if (consoleOptions?.dashboard && !adminOptions?.store) {
    throw new TypeError('[askdare] admin.console.dashboard needs admin.store.');
  }
  // The handler checks what it needs of the stores, the channel and the bots.
  const consoleLive = resolveConsoleLive(consoleOptions?.live, {
    onHandoff: options.onHandoff,
    liveChannel: options.liveChannel !== undefined,
  });
  const consoleTimes = consoleOptions
    ? resolveTimes(consoleOptions.times, 'admin.console.times', 'all')
    : undefined;
  // Whether ADMIN_SECRET or `allow` is set, and `allow` itself, are checked by the console on its
  // first request, like the other secrets, so `next build` never needs them.
  const trustProxy = options.limits?.trustProxy ?? 'auto';
  const development = process.env['NODE_ENV'] === 'development';
  const onError = guard('onError', options.onError);
  const report = (error: AskdareError): void => {
    const explanation = explain(error);
    if (onError) {
      keepAlive(
        onError({
          code: error.code,
          message: explanation ?? error.message,
          cause: error.cause,
        }),
      );
      return;
    }
    const line = `[askdare] ${error.code}: ${explanation ?? error.message} (see ${TROUBLESHOOTING})`;
    if (error.cause === undefined) console.error(line);
    else console.error(line, forLog(error.cause));
  };
  /** A setup mistake (a weak secret) is the operator's to fix, not an internal error. */
  const setupError = (error: unknown): unknown =>
    error instanceof TypeError ? new AskdareError('bot_unavailable', { cause: error }) : error;

  const writer: AdminWriter | undefined = adminOptions?.store
    ? adminWriter(adminOptions.store, {
        transcripts: adminOptions.transcripts === true,
        retentionDays,
        onError: report,
      })
    : undefined;
  /** ADMIN_SECRET, checked on first use like the other secrets (ADR-0032, decision 8). */
  const adminSecret = (): string | undefined => {
    const secret = process.env['ADMIN_SECRET'];
    if (!secret) return undefined;
    if (secret.length < 32 || new Set(secret).size < 12) {
      throw setupError(
        new TypeError(
          `[askdare] ADMIN_SECRET must be at least 32 random characters. Generate one with: node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`,
        ),
      );
    }
    const others = [
      options.secret ?? process.env['CHAT_SECRET'],
      options.identitySecret ?? process.env['IDENTITY_SECRET'],
    ];
    if (others.includes(secret)) {
      throw setupError(
        new TypeError('[askdare] ADMIN_SECRET must differ from CHAT_SECRET and IDENTITY_SECRET.'),
      );
    }
    return secret;
  };
  const handle = createRequestHandler({
    bots,
    basePath,
    // A turn outlives a visitor who disconnects; on serverless hosts this keeps the function alive.
    waitUntil: keepAlive,
    onUsage: guard('onUsage', options.onUsage),
    onFeedback: guard('onFeedback', options.onFeedback),
    // Not guarded: a failure goes to onError, by its error's name, from inside the turn.
    onTranscript: options.onTranscript,
    // Neither: a failure is a state the visitor sees, and goes to onError by name.
    onHandoff: options.onHandoff,
    liveChannel: options.liveChannel,
    // `onAction` can't break the console's request: a throw is logged by its name only.
    consoleLive: consoleLive && {
      ...consoleLive,
      onAction: guard('admin.console.live.onAction', consoleLive.onAction),
    },
    onLead: options.onLead,
    assets: {
      loaderJs: LOADER_JS,
      widgetJs: WIDGET_JS,
      widgetCss: WIDGET_CSS,
      widgetJsFile: WIDGET_JS_FILE,
      widgetCssFile: WIDGET_CSS_FILE,
      fontsCss: FONTS_CSS,
      fontsCssFile: FONTS_CSS_FILE,
      fontFiles: FONT_FILES,
      skinCss: SKIN_CSS,
      skinCssFile: SKIN_CSS_FILE,
    },
    gallery: options.gallery,
    development,
    onError: report,
    // In development the chat says what is wrong with the setup; in production, never.
    explain: development ? explain : undefined,
    sharedLimits: store.shared,
    conversations,
    files: fileOptions?.store,
    resume: turnLog,
    gateway: gateways.gatewayFor,
    openaiFiles: gateways.openaiFiles,
    ...(fallback ? { fallback: gateways.fallbackFor } : {}),
    eval: options.eval,
    admin: adminOptions
      ? {
          writer,
          retentionDays,
          console: consoleOptions
            ? {
                allow: consoleOptions.allow,
                dashboard: consoleOptions.dashboard,
                secret: adminSecret,
                // Only when the console is on, so other apps never evaluate its assets.
                assets: () => import('../generated/admin-console'),
                times: consoleTimes,
              }
            : undefined,
        }
      : undefined,
    tokens: () => {
      tokens ??= createTokenService({
        secret: required(options.secret ?? process.env['CHAT_SECRET'], 'CHAT_SECRET'),
        previousSecrets:
          options.previousSecrets ??
          (process.env['CHAT_SECRET_PREVIOUS'] ?? '')
            .split(',')
            .map((secret) => secret.trim())
            .filter(Boolean),
      }).catch((error: unknown) => {
        tokens = undefined; // retry on the next request instead of failing forever
        throw setupError(error);
      });
      return tokens;
    },
    identity: () => {
      if (identity === undefined) {
        const secret = options.identitySecret ?? process.env['IDENTITY_SECRET'];
        try {
          identity = secret
            ? createIdentityVerifier({
                secret,
                chatSecret: options.secret ?? process.env['CHAT_SECRET'],
              })
            : null;
        } catch (error) {
          throw setupError(error);
        }
      }
      return identity ?? undefined;
    },
    limits: createLimits({
      store,
      globalDailyTokens: options.limits?.globalDailyTokens,
      disabled: () => process.env['ASKDARE_DISABLED'] === 'true',
      // The chat stops answering until midnight UTC: the operator should hear about it.
      onExhausted: (message) => report(new AskdareError('budget_exceeded', { message })),
    }),
    clientIp: (request) => getClientIp(request, trustProxy),
  });

  const sweep = createSweep({
    conversations,
    gateway: gateways.openaiFiles,
    files: fileOptions ? { store: fileOptions.store, retentionDays: fileRetentionDays } : undefined,
    admin: writer ? { writer, retentionDays } : undefined,
    onError: report,
  });

  return { GET: handle, POST: handle, DELETE: handle, sweep };
}
