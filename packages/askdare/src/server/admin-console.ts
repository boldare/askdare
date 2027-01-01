/**
 * The stage 1 admin console (ADR-0016, ADR-0032 decisions 7 and 8): a page, its inlined app, and a
 * JSON API behind an admin token. Off unless `admin.console` is set. Every request is checked
 * here, whatever the app's own sign-in does, and no answer carries a raw conversation ID.
 */
import { z } from 'zod';
import { dayOf } from '../admin/bounds';
import type { AdminDashboard } from '../admin/dashboard';
import type {
  AdminConversationSummary,
  AdminLiveChat,
  AdminLiveSettingsChange,
  AdminLiveSettingsPut,
  AdminLiveSettingsRecord,
  AdminStore,
} from '../admin/port';
import { type Bot, offersForms } from '../bot/define-bot';
import { checksOutput } from '../bot/guardrails';
import { hasVersion, instructionsFor, versionNames } from '../bot/versions';
import { itemHistory } from '../conversations/history';
import type { ConversationInfo, ConversationStoreCheck } from '../conversations/port';
import {
  type HistoryPage,
  type HistoryPosition,
  historyReader,
} from '../conversations/provider-history';
import { AskdareError, clientLeft, toAskdareError } from '../errors';
import type { EvalCase } from '../eval/format';
import { personName } from '../handoff/live';
import type { ChatHandoffReport } from '../handoff/report';
import { callOutputTokens } from '../limits/call-output-tokens';
import type { DoctorCheck, DoctorReport } from '../protocol/doctor';
import { EVAL_PROTOCOL } from '../protocol/eval';
import type { HistoryMessage } from '../protocol/history';
import type { AdminGrant } from '../security/tokens';
import { type ResolvedTimes, resolveTimes } from '../times/options';
import { transcriptModels } from './admin-models';
import type { AdminWriter } from './admin-records';
import {
  type AdminAccess,
  type AdminAllow,
  type AdminRole,
  actionRole,
  hasRole,
  inScope,
  LIVE_ACTIONS,
  LIVE_SETTINGS_ACTIONS,
  readAllow,
  SECRET_ACCESS,
  scopedReads,
} from './admin-roles';
import {
  type ChatConsoleAction,
  type ChatConsoleLiveSetting,
  type ConsoleLive,
  LIVE_SETTINGS,
} from './console-live';
import { createEvalRoute, type EvalRoute, resolveEvalOptions } from './eval';
import { explain } from './explain';
import type { HandlerConfig } from './handler';
import type { Handoffs, HandoffVisitor } from './handoff';
import { assertSameOrigin, bearerToken, errorResponse, jsonResponse, readJson } from './http';
import { isActive } from './live';
import {
  allowedPlaces,
  type ConsoleLiveSettings,
  codeLiveSettings,
  liveSettingProblem,
  readLiveSettings,
} from './live-settings';
import { hookError, STREAM_HEADERS, streamTurn } from './stream-turn';

/** The handle of a playground's approval card, which only the chat can answer (ADR-0038). */
const PLAYGROUND_APPROVAL_HANDLE = 'console';

const DAY_MS = 86_400_000;
/** An identity token for the console lives at most 10 minutes (ADR-0032, decision 8). */
const ADMIN_IDENTITY_MAX_SECONDS = 10 * 60;
/** A colon can't be in a bot ID, so no bot's identity token can open the console. */
const ADMIN_IDENTITY_AUDIENCE = 'askdare:admin';
const ACTION = /^[a-z0-9-]{1,48}$/;

/** The console's built app, from its generated module (loaded only when the console is on). */
export interface ConsoleAssets {
  readonly ADMIN_JS: string;
  readonly ADMIN_CSS: string;
  readonly ADMIN_JS_FILE: string;
  readonly ADMIN_CSS_FILE: string;
  /**
   * The script's chunks by published name: Preact and the console's common parts, which it
   * imports at once, and the Markdown renderer, the Tests view and the draft, loaded on use.
   */
  readonly ADMIN_CHUNKS: Readonly<Record<string, string>>;
  /** The chunks the script imports at once, preloaded beside it. */
  readonly ADMIN_PRELOAD_FILES: readonly string[];
}

export interface AdminConsoleConfig {
  /**
   * Who may sign in with an identity token (ADR-0009, audience `askdare:admin`), by `sub`, and
   * with which role and bots (ADR-0034). Read on the console's first request.
   */
  readonly allow?: AdminAllow | undefined;
  readonly dashboard?: AdminDashboard | undefined;
  /** `ADMIN_SECRET`, checked; undefined when the secret sign-in is off. Throws for a weak one. */
  readonly secret: () => string | undefined;
  /** Imports the generated module, so apps without the console never evaluate it. */
  readonly assets: () => Promise<ConsoleAssets>;
  /** `admin.console.times` (ADR-0058), checked. Without it, the defaults with `show: 'all'`. */
  readonly times?: ResolvedTimes | undefined;
}

export interface AdminHandlerConfig {
  /** Writes records, and is what deletes and sweeps reach (ADR-0032, decision 3). */
  readonly writer?: AdminWriter | undefined;
  readonly retentionDays: number;
  readonly console?: AdminConsoleConfig | undefined;
}

/**
 * Headers of the page and every API answer (ADR-0032, decision 8). `font-src 'self'` lets the page
 * use the brand font the chat route already serves from `<basePath>/assets/`, as the chat's own
 * page does; nothing else may load.
 */
export const CONSOLE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex',
};

/** askdare's orb (the site's icon) as the tab's icon: a data URL, which the CSP's img-src allows. */
const CONSOLE_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><radialGradient id="o" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#f3dcff"/><stop offset=".5" stop-color="#b8a1f6"/><stop offset="1" stop-color="#6b52e0"/></radialGradient></defs><path d="M16 2a13 13 0 1 1-6.9 24.02L3.6 29.2a.6.6 0 0 1-.86-.7l1.8-5.6A13 13 0 0 1 16 2z" fill="url(#o)"/><ellipse cx="11.5" cy="9.5" rx="4.6" ry="3" fill="#fff" opacity=".7"/></svg>',
)}`;

const signInBody = z.union([
  z.object({ secret: z.string().min(1).max(512) }).strict(),
  z.object({ identity: z.string().min(1).max(4096) }).strict(),
]);
const messageBody = z.object({
  botId: z.string().max(64),
  text: z.string(),
  conversation: z.string().min(1).max(4096).optional(),
  locale: z.string().max(35).optional(),
  /** The prompt version to run (ADR-0039, decision 5): the owner picks it, the server checks it. */
  version: z.string().max(32).optional(),
});
const referenceBody = z.object({ conversation: z.string().min(1).max(4096) });
const conversationsBody = z.object({
  bot: z.string().min(1).max(64).optional(),
  order: z.enum(['latest', 'tokens']).default('latest'),
  rated: z.literal('down').optional(),
  source: z.enum(['chat', 'console', 'all']).optional(),
  cursor: z.string().min(1).max(1024).optional(),
});
const casesBody = z.object({ bot: z.string().min(1).max(64) });
const runCaseBody = z.object({
  bot: z.string().min(1).max(64),
  /** The case's place in the bot's list, with its ID: a list from before a deploy runs nothing. */
  index: z.number().int().min(0).max(100_000),
  id: z.string().min(1).max(128),
  /** The prompt version to run (ADR-0039, "How this fits askdare eval"); the eval path checks it. */
  version: z.string().max(32).optional(),
});
const anyBody = z.unknown();
/** Pages of 👎 ratings a review reads to find its conversation's (ADR-0035, decision 2). */
const RATING_PAGES = 5;
const doctorBody = z.object({ stream: z.boolean().optional() });
/** A live chat in the console (ADR-0055): its conversation's reference and its target. */
const liveReference = z.string().min(1).max(4096);
const liveTarget = z.string().min(1).max(128);
const liveBody = z.object({
  chat: z
    .object({
      reference: liveReference,
      target: liveTarget,
      after: z.string().min(1).max(256).optional(),
    })
    .optional(),
});
const livePageBody = z.object({ reference: liveReference, cursor: z.string().min(1).max(4096) });
const liveChatBody = z.object({ reference: liveReference, target: liveTarget });
const liveReplyBody = liveChatBody.extend({
  id: z.string().min(16).max(64),
  // `reply` in live.ts checks the 4,000 characters after cleaning the text.
  text: z.string().max(16_000),
});
/** The first message of a chat joined from a review (ADR-0055, decision 8), as a reply's. */
const liveJoinBody = z
  .object({
    reference: liveReference,
    id: z.string().min(16).max(64),
    // `join` in live.ts checks the 4,000 characters after cleaning the text.
    text: z.string().max(16_000),
  })
  .strict();
const liveAttendBody = z.object({ taking: z.boolean() });
const renewBody = z.object({});
const liveSettingsBody = z.object({}).strict();
/** A setting's new value, before the field's own check, or `null` for the code's value. */
const liveSettingValue = z.union([
  z.null(),
  z.boolean(),
  z.number(),
  z.string().max(4_000),
  // A message per language, as `handoff.unavailable.message` takes it: up to 20 languages.
  z
    .record(z.string().min(1).max(64), z.string().max(4_000))
    .refine((languages) => Object.keys(languages).length <= 20),
]);
const liveSettingsSaveBody = z
  .object({
    bot: z.string().min(1).max(64),
    // Zod's `int()` takes safe integers only, so a version past them is refused too.
    version: z.number().int().min(0),
    changes: z.record(z.string().regex(/^[A-Za-z]{1,32}$/), liveSettingValue).refine((changes) => {
      const count = Object.keys(changes).length;
      return count >= 1 && count <= 16;
    }),
  })
  .strict();
/** A poll's reads, and each write of a live action, end after this. */
const LIVE_DEADLINE_MS = 10_000;
/** `overdue` reads again what is past its timeout within this, so a poll still answers in time. */
const OVERDUE_DEADLINE_MS = 5_000;
/** The page marks that someone takes chats once a minute, and a mark lapses after three. */
const ATTEND_MS = 180_000;
/** The live list's entries one read gives at most. */
const LIVE_LIST_LIMIT = 100;
/** A review offers Join chat for a conversation active this recently (ADR-0055, decision 8). */
const JOIN_WITHIN_MS = 10 * 60_000;

/** What the console's doctor streams while it runs: the shared store checks, then each bot's own. */
export type DoctorProgress =
  | { readonly type: 'stores'; readonly checks: readonly DoctorCheck[] }
  | { readonly type: 'bot'; readonly id: string; readonly checks: readonly DoctorCheck[] };

/**
 * What the playground shows in place of a handoff's delivery (ADR-0032, "As built"): the report
 * `onHandoff` would have got, without its IDs, the visitor's pseudonym or the conversation's ID,
 * and with the transcript as a count and the contact as field names.
 */
export interface ConsoleHandoffFrame {
  readonly type: 'console.handoff';
  readonly trigger: ChatHandoffReport['trigger'];
  readonly reason: ChatHandoffReport['reason'];
  readonly available: boolean;
  readonly contact?: readonly string[] | undefined;
  readonly summary?: string | undefined;
  readonly transcript?: number | undefined;
}

export function consoleHandoffFrame(report: ChatHandoffReport): ConsoleHandoffFrame {
  return {
    type: 'console.handoff',
    trigger: report.trigger,
    reason: report.reason,
    available: report.available,
    ...(report.contact ? { contact: Object.keys(report.contact) } : {}),
    ...(report.summary ? { summary: report.summary } : {}),
    ...(report.transcript ? { transcript: report.transcript.length } : {}),
  };
}

/**
 * Where a handoff or a form happened under an answer, without the handles that would act on it,
 * and who wrote a message in a live chat: a person, or the visitor to a person.
 */
function reviewMarkers(
  message: HistoryMessage,
  toPerson: ReadonlySet<string> | undefined,
): Record<string, unknown> {
  return {
    ...(message.author ? { author: message.author } : {}),
    ...(toPerson?.has(message.id) ? { author: 'visitor' } : {}),
    ...(message.author && message.name ? { name: message.name } : {}),
    ...(message.handoff ? { handoff: message.handoff.state } : {}),
    ...(message.forms?.length
      ? { forms: message.forms.map(({ name, purpose, state }) => ({ name, purpose, state })) }
      : {}),
  };
}

/**
 * The 👎 ratings of one conversation, by the rated answer's item ID, with the visitor's comment.
 * The admin store lists ratings by day and bot, not by conversation, so this reads the days the
 * conversation was active and the day after, newest first, a few pages at most: a rating given
 * later, or past those pages on a very busy bot, isn't found, and the review shows no draft for it.
 */
export async function conversationRatings(
  store: AdminStore,
  conversation: {
    readonly id: string;
    readonly bot: string;
    readonly firstAt: number;
    readonly lastAt: number;
  },
  signal: AbortSignal,
  now: number = Date.now(),
): Promise<ReadonlyMap<string, { readonly comment?: string | undefined }>> {
  const found = new Map<string, { readonly comment?: string | undefined }>();
  // Within the 400 days a store answers, and never past today.
  const to = Math.min(now, conversation.lastAt + DAY_MS);
  const from = Math.max(conversation.firstAt, to - 399 * DAY_MS);
  let cursor: string | undefined;
  for (let page = 0; page < RATING_PAGES; page += 1) {
    const result = await store.ratings(
      {
        from: dayOf(from),
        to: dayOf(to),
        bot: conversation.bot,
        source: 'all',
        rating: 'down',
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    for (const rating of result.items) {
      if (rating.conversationId === conversation.id && !found.has(rating.itemId)) {
        found.set(rating.itemId, rating.comment ? { comment: rating.comment } : {});
      }
    }
    cursor = result.cursor;
    if (!cursor) break;
  }
  return found;
}

/** Compares two strings in constant time for their length, through their SHA-256 digests. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

/**
 * What the console shows of a bot: a fixed allowlist of resolved fields (ADR-0032, decision 7).
 * A field added to `defineBot` stays hidden until it is listed here. Never hooks, keys, verifiers
 * or anything read from the environment.
 */
export function consoleBotView(bot: Bot): Record<string, unknown> {
  const locale = bot.widget.locale === 'auto' ? 'en' : bot.widget.locale;
  const resolve = (version: string): string => {
    try {
      return instructionsFor(bot, version)({ locale });
    } catch {
      return '(the instructions function threw for an anonymous visitor)';
    }
  };
  const instructions = resolve(bot.version);
  const shares = new Map(bot.experiment?.split);
  const tools = bot.tools.map((tool) => tool.name);
  const { widget, limits, knowledge, attachments, voice, guardrails } = bot;
  return {
    id: bot.id,
    model: bot.model,
    // ADR-0036: what every model call of the bot sends. Unset is not `null`, which the console
    // shows as "None" and would read like the effort `none`.
    modelSettings: {
      reasoningEffort: bot.modelSettings.reasoningEffort ?? 'model default',
      verbosity: bot.modelSettings.verbosity ?? 'model default',
    },
    instructions,
    instructionsLocale: locale,
    // ADR-0039: every version's instructions, the bot's own first, and its share of new
    // conversations; `null` shares without an experiment.
    version: bot.version,
    versions: versionNames(bot).map((name) => ({
      name,
      share: bot.experiment ? (shares.get(name) ?? 0) : null,
      instructions: name === bot.version ? instructions : resolve(name),
    })),
    experiment: bot.experiment?.name ?? null,
    tools,
    replies: widget.replies,
    pageContext: bot.pageContext,
    knowledge: knowledge
      ? knowledge.index
        ? { kind: 'index', maxResults: knowledge.maxResults }
        : {
            kind: 'vector-store',
            vectorStoreId: knowledge.vectorStoreId,
            maxResults: knowledge.maxResults,
          }
      : null,
    limits: { ...limits },
    attachments: attachments ? { ...attachments } : null,
    voice: voice ? { model: voice.model, maxSeconds: voice.maxSeconds } : null,
    // ADR-0045: whether answers carry the AI mark, and whether the bot is told to say it is an AI.
    transparency: { ...bot.transparency },
    guardrails: {
      moderation: guardrails.moderation
        ? {
            model: guardrails.moderation.model,
            input: guardrails.moderation.input,
            output: guardrails.moderation.output,
          }
        : null,
      onInput: guardrails.onInput !== undefined,
      onOutput: guardrails.onOutput !== undefined,
      toolResults: guardrails.toolResults,
    },
    security: {
      allowedOrigins: [...bot.security.allowedOrigins],
      humanCheck: bot.security.humanVerifier !== undefined,
    },
    // ADR-0030: the settings only; whether an availability check is set, never the function.
    handoff: bot.handoff
      ? {
          model: bot.handoff.model,
          button: bot.handoff.button,
          form: bot.handoff.form?.name ?? null,
          availabilityCheck: bot.handoff.available !== undefined,
          content: bot.handoff.content,
          limits: { ...bot.handoff.limits },
        }
      : null,
    // ADR-0031: each form's name, whether the model may show it, and its fields' types and
    // `toModel`; labels and texts are in the widget, and values never reach the console.
    // Keyed by name, like `limits`, so the console shows them as nested sections.
    forms:
      bot.forms.length > 0
        ? Object.fromEntries(
            bot.forms.map((form) => [
              form.name,
              {
                model: form.model,
                fields: Object.fromEntries(
                  form.fields.map((field) => [
                    field.name,
                    { type: field.type, required: field.required, toModel: field.toModel },
                  ]),
                ),
              },
            ]),
          )
        : null,
    embedPath: bot.embedPath ?? null,
    widget: {
      locale: widget.locale,
      title: widget.title,
      subtitle: widget.subtitle,
      greeting: widget.greeting,
      placeholder: widget.placeholder,
      launcherLabel: widget.launcherLabel,
      // ADR-0033: the delay, or null when the greeting is off.
      launcherGreeting: widget.launcherGreeting ? { ...widget.launcherGreeting } : null,
      starters: [...widget.starters],
      feedback: widget.feedback,
      disclosure: widget.disclosure !== false,
      colorScheme: widget.theme.colorScheme,
      // The looks' names only (ADR-0041, decision 6); `default` is the bot's own.
      looks: Object.keys(widget.looks),
      texts: { ...widget.texts },
      textsByLocale: { ...widget.textsByLocale },
    },
  };
}

/**
 * The admin store's own checks, and a warning when records older than the retention remain
 * (ADR-0032, decision 4): found with a fixed, bounded query, so every store can answer it.
 */
export async function adminStoreChecks(
  writer: AdminWriter,
  retentionDays: number,
  signal: AbortSignal,
  now: number = Date.now(),
): Promise<ConversationStoreCheck[]> {
  const { store } = writer;
  const checks: ConversationStoreCheck[] = [];
  try {
    if (store.diagnose) checks.push(...(await store.diagnose(signal)));
    const newest = retentionDays + 1;
    if (newest < 400) {
      const old = await store.conversations(
        {
          from: dayOf(now - 399 * DAY_MS),
          to: dayOf(now - newest * DAY_MS),
          source: 'all',
          order: 'latest',
          limit: 1,
        },
        signal,
      );
      checks.push(
        old.items.length > 0
          ? {
              status: 'warn',
              title: `The admin store "${store.name}" holds records older than admin.retentionDays (${retentionDays}).`,
              fix: 'Call sweep() from the handlers on a schedule, such as a daily cron route.',
            }
          : { status: 'ok', title: `The admin store "${store.name}" keeps its retention.` },
      );
    }
  } catch {
    checks.push({ status: 'fail', title: `The admin store "${store.name}" could not be checked.` });
  }
  return checks;
}

export interface AdminConsoleDependencies {
  readonly config: HandlerConfig;
  readonly admin: AdminHandlerConfig;
  readonly console: AdminConsoleConfig;
  readonly findBot: (botId: string) => Bot;
  readonly report: (error: AskdareError) => void;
  /** The shared store checks, then each bot's own, of the bots `only` keeps (every bot without). */
  readonly doctor: (
    onProgress?: (event: DoctorProgress) => void,
    only?: (botId: string) => boolean,
  ) => Promise<DoctorReport>;
  /** Deletes a conversation the caller checked: admin records, the conversation, then its files. */
  readonly deleteConversation: (conversationId: string, signal: AbortSignal) => Promise<void>;
  /**
   * The handoff steps for playground turns: the chat's, with `preview` in place of the app's
   * `onHandoff` (when it has one) and no `onLead`, counted as the console's.
   */
  readonly playgroundHandoffs: (preview: (report: ChatHandoffReport) => void) => Handoffs;
  /** Live chat answered from the console (ADR-0055), only with `admin.console.live`. */
  readonly live?: ConsoleLive | undefined;
  /** Each bot's live chat settings (ADR-0057), only with `admin.console.live.settings`. */
  readonly liveSettings?: ConsoleLiveSettings | undefined;
}

type Session = AdminGrant & { readonly expiresAt: number };

/**
 * A dashboard handler's failure, by its `code`: `invalid_input` and `not_found` answer as such,
 * anything else as `internal_error`, reported by class name (the add-on can't import
 * `AskdareError`, so it throws an `Error` with a `code`).
 */
function dashboardError(error: unknown): AskdareError {
  if (error instanceof AskdareError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'invalid_input' || code === 'not_found') return new AskdareError(code);
  return new AskdareError('internal_error', {
    message: `A dashboard handler failed: ${hookError(error)}.`,
  });
}

/** The console's handler for `<basePath>/admin…`; `path` is what follows `/admin`. */
export function createAdminConsole(
  dependencies: AdminConsoleDependencies,
): (request: Request, path: string, method: string) => Promise<Response> {
  const { config, admin, report, findBot } = dependencies;
  const consoleConfig = dependencies.console;
  const times = consoleConfig.times ?? resolveTimes(undefined, 'admin.console.times', 'all');
  const writer = admin.writer;
  const dashboard = consoleConfig.dashboard;
  /** `allow` read once, on the console's first request (ADR-0034, decision 4). */
  let users: ReadonlyMap<string, AdminAccess> | undefined;
  let assets: Promise<ConsoleAssets> | undefined;
  const loadAssets = (): Promise<ConsoleAssets> => {
    assets ??= consoleConfig.assets().catch((error: unknown) => {
      assets = undefined;
      throw error;
    });
    return assets;
  };
  const hash = async (content: string): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
    return Array.from(new Uint8Array(digest).slice(0, 6), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  };
  const dashboardFiles = dashboard
    ? Promise.all([hash(dashboard.script), hash(dashboard.style)]).then(([js, css]) => ({
        script: `dashboard.${js}.js`,
        style: `dashboard.${css}.css`,
      }))
    : undefined;

  const json = (body: unknown, status = 200): Response =>
    jsonResponse(body, status, CONSOLE_HEADERS);

  /**
   * The console's setup, checked on every request rather than at startup, so `next build` never
   * needs its secrets: without ADMIN_SECRET and `allow`, nobody can sign in, so it answers a setup
   * error; `allow` without IDENTITY_SECRET is said once, since no identity sign-in can work.
   */
  let warnedIdentity = false;
  const checkSetup = (): ReadonlyMap<string, AdminAccess> => {
    if (users === undefined) {
      let read: ReturnType<typeof readAllow>;
      try {
        read = readAllow(
          consoleConfig.allow,
          config.bots.map((bot) => bot.id),
        );
      } catch (error) {
        // An unknown role or `bots: []` is a mistake: nobody signs in until it is fixed.
        throw new AskdareError('bot_unavailable', { cause: error });
      }
      users = read.users;
      if (read.unknownBots.length > 0) {
        console.warn(
          `[askdare] admin.console.allow names bots no bot has: ${read.unknownBots.join(', ')}. Their users see only the records stored under those IDs.`,
        );
      }
    }
    const allow = users;
    const secret = consoleConfig.secret();
    if (secret === undefined && allow.size === 0) {
      throw new AskdareError('bot_unavailable', {
        cause: new TypeError(
          '[askdare] admin.console needs ADMIN_SECRET in the environment or an admin.console.allow list.',
        ),
      });
    }
    if (allow.size > 0 && !config.identity?.()) {
      if (secret === undefined) {
        throw new AskdareError('bot_unavailable', {
          cause: new TypeError(
            '[askdare] admin.console.allow needs IDENTITY_SECRET to verify identity sign-ins, and ADMIN_SECRET is not set either.',
          ),
        });
      }
      if (!warnedIdentity) {
        warnedIdentity = true;
        console.warn(
          '[askdare] admin.console.allow is set but IDENTITY_SECRET is not: identity sign-ins are refused until it is. ADMIN_SECRET still signs in.',
        );
      }
    }
    return allow;
  };

  /**
   * A pseudonym of `ADMIN_SECRET`, or of a user with their role and bots (ADR-0034, decision 5):
   * rotating the secret, or changing a user's role or bots, changes it.
   */
  const fingerprint = async (
    who: { readonly secret: string } | { readonly user: string; readonly access: AdminAccess },
  ): Promise<string> => {
    const tokens = await config.tokens();
    return tokens.pseudonym(
      'secret' in who
        ? `askdare-admin-secret:${who.secret}`
        : `askdare-admin-user:${JSON.stringify([who.user, who.access.role, who.access.bots ?? null])}`,
    );
  };

  /** The access a subject has under the current configuration; undefined once it has none. */
  const currentAccess = async (
    allow: ReadonlyMap<string, AdminAccess>,
    subject: string,
  ): Promise<{ readonly access: AdminAccess; readonly fingerprint: string } | undefined> => {
    if (subject === 'secret') {
      const secret = consoleConfig.secret();
      return secret === undefined
        ? undefined
        : { access: SECRET_ACCESS, fingerprint: await fingerprint({ secret }) };
    }
    if (!subject.startsWith('user:') || !config.identity?.()) return undefined;
    const user = subject.slice('user:'.length);
    const access = allow.get(user);
    return access && { access, fingerprint: await fingerprint({ user, access }) };
  };

  const sameScope = (a: AdminAccess, b: AdminAccess): boolean =>
    a.role === b.role && JSON.stringify(a.bots ?? null) === JSON.stringify(b.bots ?? null);

  const live = dependencies.live;
  const liveSettings = live ? dependencies.liveSettings : undefined;

  /**
   * The bots whose live chats a session may answer (ADR-0055, decision 4): those of its scope with
   * `handoff.live`, when its role is at least `admin.console.live.role`. None for anyone else.
   */
  const liveBotsOf = (access: AdminAccess): readonly string[] =>
    live && hasRole(access.role, live.options.role)
      ? live.bots.filter((id) => inScope(access, id))
      : [];

  /**
   * When the session ends, in Unix seconds, from the current options: `sessionHours` after its
   * start for a session that may answer and renew, else when its token ends.
   */
  const sessionEnd = (session: Session): number => {
    const hours = live?.options.sessionHours;
    return hours === undefined || hours === false || liveBotsOf(session).length === 0
      ? session.expiresAt
      : session.startedAt + hours * 3600;
  };

  /**
   * The session behind the request's Bearer token, still valid for the current configuration: a
   * rotated secret, or a user removed from `allow` or given another role or bots, ends it here.
   */
  const authorize = async (
    request: Request,
    allow: ReadonlyMap<string, AdminAccess>,
  ): Promise<Session> => {
    config.limits.checkAdmin();
    assertSameOrigin(request);
    const tokens = await config.tokens();
    const session = await tokens.verifyAdmin(bearerToken(request));
    const current = await currentAccess(allow, session.subject);
    if (
      current === undefined ||
      current.fingerprint !== session.fingerprint ||
      !sameScope(current.access, session)
    ) {
      throw new AskdareError('unauthorized');
    }
    // A token renewed under a higher `sessionHours` still ends with the session.
    if (Math.floor(Date.now() / 1000) >= sessionEnd(session)) {
      throw new AskdareError('session_expired');
    }
    return session;
  };

  /**
   * Signs in, and answers with what the page needs to draw itself for the role (ADR-0034,
   * decision 2): the bots in scope, the admin store and whether there is a dashboard. A `viewer`
   * then never asks for `config`.
   */
  const signIn = async (
    request: Request,
    allow: ReadonlyMap<string, AdminAccess>,
  ): Promise<Response> => {
    assertSameOrigin(request);
    await config.limits.checkAdminSignIn(config.clientIp(request));
    const body = await readJson(request, signInBody);
    const tokens = await config.tokens();
    let subject: string | undefined;
    let name: string | undefined;
    if ('secret' in body) {
      const secret = consoleConfig.secret();
      if (secret !== undefined && (await sameSecret(body.secret, secret))) subject = 'secret';
    } else {
      const verifier = config.identity?.();
      const result = verifier
        ? await verifier.verify(body.identity, ADMIN_IDENTITY_AUDIENCE, ADMIN_IDENTITY_MAX_SECONDS)
        : undefined;
      if (result?.ok && allow.has(result.verified.identity.id)) {
        subject = `user:${result.verified.identity.id}`;
        // Only live chat shows it, to colleagues and maybe to the visitor (ADR-0055, decision 4).
        if (live) name = personName(result.verified.identity.name);
      }
    }
    const current = subject === undefined ? undefined : await currentAccess(allow, subject);
    if (subject === undefined || current === undefined) {
      await config.limits.countFailedAdminSignIn();
      throw new AskdareError('unauthorized');
    }
    const { access } = current;
    const issued = await tokens.issueAdmin({
      subject,
      fingerprint: current.fingerprint,
      role: access.role,
      ...(access.bots === undefined ? {} : { bots: access.bots }),
      ...(name === undefined ? {} : { name }),
    });
    const session: Session = { ...issued.grant, expiresAt: issued.expiresAt };
    const liveBots = liveBotsOf(session);
    return json({
      token: issued.token,
      expiresAt: issued.expiresAt,
      role: access.role,
      // A scope lists its bots, configured or not: records of a removed bot stay reachable. The
      // configured ones come first, in their order, so the page starts on a bot that exists.
      bots: access.bots
        ? [
            ...config.bots.map((bot) => bot.id).filter((id) => access.bots?.includes(id)),
            ...access.bots.filter((id) => !config.bots.some((bot) => bot.id === id)),
          ]
        : config.bots.map((bot) => bot.id),
      scoped: access.bots !== undefined,
      store: writer ? { name: writer.store.name, transcripts: writer.transcripts } : null,
      retentionDays: admin.retentionDays,
      dashboard: dashboard !== undefined && writer !== undefined,
      times: {
        show: times.show,
        messages: times.messages,
        days: times.days,
        groupMinutes: times.groupMinutes,
        clock: times.clock,
      },
      ...(live && liveBots.length > 0
        ? {
            live: {
              bots: liveBots,
              checkSeconds: live.options.checkSeconds,
              ...(live.options.sessionHours === false ? {} : { endsAt: sessionEnd(session) }),
              ...(name === undefined ? {} : { name }),
              ...(liveSettings ? { settings: true } : {}),
            },
          }
        : {}),
    });
  };

  /** The playground's pseudonymous visitor and owner for this admin (ADR-0032, decision 7). */
  const playgroundOwner = async (
    session: Session,
  ): Promise<{ readonly visitorId: string; readonly owner: string }> => {
    const tokens = await config.tokens();
    const mac = await tokens.pseudonym(`admin:${session.subject}`);
    return { visitorId: `v_${mac.slice(0, 32)}`, owner: `admin:${mac}` };
  };

  /** The conversation behind a reference, with the prompt version a playground one runs. */
  const openSealed = async (
    session: Session,
    reference: string,
  ): Promise<{ readonly conversationId: string; readonly version?: string }> => {
    const tokens = await config.tokens();
    const opened = await tokens.openAdminReference(reference, session.session);
    if (opened === undefined) throw new AskdareError('not_found');
    return opened;
  };
  const openReference = async (session: Session, reference: string): Promise<string> =>
    (await openSealed(session, reference)).conversationId;
  const seal = async (
    session: Session,
    conversationId: string,
    version?: string,
  ): Promise<string> =>
    (await config.tokens()).sealAdminReference(
      conversationId,
      session.session,
      sessionEnd(session),
      version,
    );

  /** The configured bots in scope; the page's other needs came with the sign-in answer. */
  const configView = (session: Session): Response =>
    json({
      bots: config.bots.filter((bot) => inScope(session, bot.id)).map(consoleBotView),
    });

  /** A playground turn: the normal turn path, with the bot's limits, marked `console`. */
  const sendMessage = async (request: Request, session: Session): Promise<Response> => {
    const body = await readJson(request, messageBody);
    const bot = findBot(body.botId);
    // A bot outside the scope answers as an unknown one does.
    if (!inScope(session, bot.id)) throw new AskdareError('not_found');
    const tokens = await config.tokens();
    const { visitorId, owner } = await playgroundOwner(session);
    // The owner picks the version (ADR-0039, decision 5), one of the bot's; a conversation keeps
    // the one it started with, sealed in its reference.
    if (body.version !== undefined && !hasVersion(bot, body.version)) {
      throw new AskdareError('invalid_input', {
        message: `Unknown version. This bot has: ${versionNames(bot).join(', ')}.`,
      });
    }
    const opened =
      body.conversation === undefined ? undefined : await openSealed(session, body.conversation);
    const conversationId = opened?.conversationId;
    const version = opened ? (opened.version ?? bot.version) : (body.version ?? bot.version);
    const text = body.text.trim();
    if (text.length === 0 || text.length > bot.limits.maxInputChars) {
      throw new AskdareError('invalid_input', {
        message: `Messages must be between 1 and ${bot.limits.maxInputChars} characters.`,
      });
    }
    const context = {
      locale: body.locale ?? (bot.widget.locale === 'auto' ? 'en' : bot.widget.locale),
    };
    const gateway = await config.gateway(bot);
    // The same reserved tools as the chat (ADR-0030, ADR-0031). A handoff reaches the playground's
    // preview instead of `onHandoff`; forms can't be sent from here, so no lead reaches `onLead`.
    let writeFrame: ((frame: ConsoleHandoffFrame) => void) | undefined;
    const handoffs =
      bot.handoff?.model || offersForms(bot)
        ? dependencies.playgroundHandoffs((report) => writeFrame?.(consoleHandoffFrame(report)))
        : undefined;
    const reservation = await config.limits.beginTurn(bot, {
      clientIp: config.clientIp(request),
      visitorId,
      conversationId,
      inputChars: text.length + instructionsFor(bot, version)(context).length,
      attachmentTokens: 0,
      maxOutputTokens: callOutputTokens(bot, gateway.defaultMaxOutputTokens, 1),
    });
    // The playground moves to the fallback model like the chat (ADR-0047, decision 10).
    const { fallback } = config;
    const stream = streamTurn({
      gateway,
      fallback: fallback && (() => fallback(bot)),
      conversations: config.conversations,
      owner,
      owns: conversationId
        ? (info) => info !== undefined && info.botId === bot.id && info.owner === owner
        : undefined,
      pseudonym: (value) => tokens.pseudonym(value),
      bot,
      source: 'console',
      text,
      attachments: [],
      context,
      version,
      visitorId,
      conversationId,
      signal: request.signal,
      // The browser holds sealed references, never the conversation's ID or a resume token.
      issueResumeToken: (id) => seal(session, id, version),
      settle: (usage, id, history) => {
        reservation
          .settle(usage, id, history)
          .catch((error: unknown) => report(toAskdareError(error)));
      },
      report: config.onUsage,
      transcript: config.onTranscript,
      record: writer ? (turn) => writer.turn(bot, 'console', turn) : undefined,
      recordText: writer?.transcripts,
      consoleFrames: (write) => {
        writeFrame = write;
      },
      actions:
        handoffs || bot.tools.some((tool) => tool.approval)
          ? async (id) => {
              // The admin's playground visitor: form handles are bound to it and the conversation.
              const visitor: HandoffVisitor = {
                visitorId,
                key: undefined,
                identity: undefined,
                locale: context.locale,
                clientIp: config.clientIp(request),
                version,
              };
              return {
                handoff: await handoffs?.forTurn(tokens, bot, visitor, id),
                showForm:
                  handoffs && offersForms(bot)
                    ? (name, callId) => handoffs.showForm(tokens, bot, visitor, id, name, callId)
                    : undefined,
                // The playground can't approve: the turn ends at the card, and nothing runs.
                requestApproval: async () => PLAYGROUND_APPROVAL_HANDLE,
              };
            }
          : undefined,
      reserveCall: (maxOutputTokens) => reservation.extend(maxOutputTokens),
      // The playground's searches cost the bot's daily searches like a visitor's (ADR-0038).
      webSearch: bot.webSearch
        ? config.limits.webSearches(bot, { subject: visitorId, clientIp: config.clientIp(request) })
        : undefined,
      reserveCompaction: (inputTokens) => reservation.compaction(inputTokens),
      // The playground's calls reach the same servers, so they count as a visitor's do.
      takeRemoteCall: () =>
        config.limits.takeRemoteCall(bot, {
          subject: visitorId,
          clientIp: config.clientIp(request),
        }),
      lockConversation: checksOutput(bot.guardrails)
        ? (id) => config.limits.lockConversation(bot, id)
        : undefined,
      onError: report,
      // Owners see what is wrong with the setup, as developers do in `next dev`.
      explain,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
      waitUntil: config.waitUntil,
    });
    return new Response(stream, {
      headers: { ...STREAM_HEADERS, ...CONSOLE_HEADERS, 'Cache-Control': 'no-store, no-transform' },
    });
  };

  /** Deletes a playground conversation of this admin (best effort when the page closes). */
  const deletePlayground = async (request: Request, session: Session): Promise<Response> => {
    const body = await readJson(request, referenceBody);
    const id = await openReference(session, body.conversation);
    const { owner } = await playgroundOwner(session);
    const signal = AbortSignal.timeout(60_000);
    const info = await config.conversations.info(id, signal);
    if (info?.owner === owner && inScope(session, info.botId)) {
      await dependencies.deleteConversation(id, signal);
    }
    return new Response(null, { status: 204, headers: CONSOLE_HEADERS });
  };

  const requireStore = (): AdminWriter => {
    if (!writer) throw new AskdareError('not_found');
    return writer;
  };

  /**
   * Deletes any conversation of a bot in scope, for a deletion request (ADR-0034, decision 2:
   * `owner` only): its admin records, the conversation, then its files, as a visitor's own delete
   * does. The bot is checked again from every place that names it, the transcript records and the
   * conversation store, rather than trusted from the list the reference came from. A scoped owner
   * can't delete a conversation whose bot nothing names any more; retention removes its records.
   */
  const deleteAny = async (request: Request, session: Session): Promise<Response> => {
    const { store } = requireStore();
    const body = await readJson(request, referenceBody);
    const id = await openReference(session, body.conversation);
    // Not the request's signal: an owner who leaves right after confirming still gets it deleted.
    const signal = AbortSignal.timeout(60_000);
    // Every bot is in an unscoped owner's scope: nothing to look up.
    if (session.bots !== undefined) {
      const [records, info] = await Promise.all([
        store.transcript(id, signal),
        config.conversations.info(id, signal),
      ]);
      const bots = [...records.map((record) => record.bot), ...(info ? [info.botId] : [])];
      if (bots.length === 0 || !bots.every((bot) => inScope(session, bot))) {
        throw new AskdareError('not_found');
      }
    }
    await dependencies.deleteConversation(id, signal);
    return new Response(null, { status: 204, headers: CONSOLE_HEADERS });
  };

  /** The eval path, for the Tests view: only with `eval` set (ADR-0035, decision 6). */
  const evalRoute: EvalRoute | undefined = config.eval
    ? createEvalRoute({
        config,
        options: config.eval,
        report,
        deleteConversation: dependencies.deleteConversation,
      })
    : undefined;
  let evalFiles: ReturnType<typeof resolveEvalOptions>['cases'] | undefined;
  /**
   * One bot's cases from `eval.cases`, in the order of the files and their cases, each with the
   * language it runs in. Checked on the first request that needs them, as secrets are.
   */
  const casesOf = (
    botId: string,
  ): readonly { readonly language: string; readonly case: EvalCase }[] => {
    if (!config.eval) return [];
    if (!evalFiles) {
      try {
        evalFiles = resolveEvalOptions(config.eval).cases;
      } catch (error) {
        // An invalid case file is the app's mistake: the logs name it, the page says to look.
        throw new AskdareError('bot_unavailable', { cause: error });
      }
    }
    return evalFiles.flatMap((file) =>
      file.cases
        .filter((item) => (item.bot ?? file.bot) === botId)
        .map((item) => ({ language: item.language ?? file.language, case: item })),
    );
  };

  /** A bot's eval cases for the Tests view (`developer`, the bot in scope). */
  const listCases = async (request: Request, session: Session): Promise<Response> => {
    const body = await readJson(request, casesBody);
    const bot = findBot(body.bot);
    if (!inScope(session, bot.id)) throw new AskdareError('not_found');
    return json({
      cases: casesOf(bot.id).map((found) => ({ ...found.case, language: found.language })),
    });
  };

  /**
   * One run of one case, through the eval path (ADR-0035, decision 6), with the answer. Its turns
   * count against the playground's limits for this admin and the bot's budgets, and reach
   * `onUsage` with `source: 'eval'`; the result stays in the page (ADR-0016).
   */
  const runCase = async (request: Request, session: Session): Promise<Response> => {
    const body = await readJson(request, runCaseBody);
    const bot = findBot(body.bot);
    if (!evalRoute || !inScope(session, bot.id)) throw new AskdareError('not_found');
    const found = casesOf(bot.id)[body.index];
    if (!found || found.case.id !== body.id) throw new AskdareError('not_found');
    const { visitorId } = await playgroundOwner(session);
    const clientIp = config.clientIp(request);
    const response = await evalRoute.run(
      request,
      bot,
      {
        protocol: EVAL_PROTOCOL,
        bot: bot.id,
        language: found.language,
        case: found.case,
        // The owner picks it, as in the playground; an unknown name is `invalid_input`, naming the
        // bot's versions. Without it, the bot's own.
        ...(body.version === undefined ? {} : { version: body.version }),
        answer: true,
      },
      (target, keys) =>
        config.limits.beginTurn(target, {
          clientIp,
          visitorId,
          conversationId: keys.conversationId,
          inputChars: keys.inputChars,
          attachmentTokens: 0,
          maxOutputTokens: keys.maxOutputTokens,
        }),
    );
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) {
      response.headers.set(name, value);
    }
    return response;
  };

  /**
   * The admin store's conversations of the last `retentionDays`, with sealed references: of the
   * scope's bots only, and with a scope of several, of the one the page names.
   */
  const listConversations = async (request: Request, session: Session): Promise<Response> => {
    const store = scopedReads(requireStore().store, session);
    const body = await readJson(request, conversationsBody);
    const now = Date.now();
    const days = Math.min(admin.retentionDays, 400);
    const page = await store.conversations(
      {
        from: dayOf(now - (days - 1) * DAY_MS),
        to: dayOf(now),
        order: body.order,
        limit: 25,
        ...(body.bot ? { bot: body.bot } : {}),
        ...(body.rated ? { rated: body.rated } : {}),
        ...(body.source ? { source: body.source } : {}),
        ...(body.cursor ? { cursor: body.cursor } : {}),
      },
      request.signal,
    );
    const items = await Promise.all(
      page.items.map(async ({ conversationId, ...summary }: AdminConversationSummary) => ({
        ...summary,
        reference: await seal(session, conversationId),
      })),
    );
    return json(page.cursor ? { items, cursor: page.cursor } : { items });
  };

  /**
   * The conversation store's latest history page, the visitor's messages to a person on it,
   * whether the playground made the conversation (its owner is an admin), and the store's answer
   * about it. Undefined for an unknown conversation.
   */
  const readHistory = async (
    id: string,
    signal: AbortSignal,
    /** The conversation store's answer, when the caller already asked it. */
    known?: { readonly info: ConversationInfo | undefined },
  ): Promise<
    | {
        readonly messages: readonly HistoryMessage[];
        readonly toPerson: ReadonlySet<string> | undefined;
        readonly console: boolean;
        readonly info: ConversationInfo;
      }
    | undefined
  > => {
    const info = known ? known.info : await config.conversations.info(id, signal);
    const bot = info ? config.bots.find((candidate) => candidate.id === info.botId) : undefined;
    if (!info || !bot) return undefined;
    const read = historyReader(config.conversations) ?? itemHistory(config.conversations);
    const history = await read(id, {
      signal,
      checked: checksOutput(bot.guardrails),
      knowledge: bot.knowledge?.index,
      // A reviewer sees the names kept, which only a bot with `handoff.live.names` keeps.
      names: true,
      toPerson: true,
    });
    return {
      messages: history.messages,
      toPerson: history.toPerson,
      console: info.owner?.startsWith('admin:') === true,
      info,
    };
  };

  /**
   * Whether a review offers Join chat (ADR-0055, decision 8): for one of the session's live bots
   * that can join, a visitor's conversation whose last activity is less than 10 minutes old, with
   * no chat that waits, goes on or is out of reach. It reads only for a bot that can join. Best
   * effort: a read that fails offers nothing.
   */
  const joinable = async (
    session: Session,
    id: string,
    botId: string | undefined,
    known: ConversationInfo | undefined,
    activity: number,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const bot = config.bots.find((candidate) => candidate.id === botId);
    if (!live || !bot || !liveBotsOf(session).includes(bot.id) || !live.canJoin(bot)) return false;
    try {
      const info = known ?? (await config.conversations.info(id, signal));
      if (!info || info.botId !== bot.id) return false;
      if (info.owner.startsWith('admin:') || info.owner.startsWith('eval:')) return false;
      if (Date.now() - Math.max(info.updatedAt, activity) >= JOIN_WITHIN_MS) return false;
      const { record, unknown } = await live.status(bot, id, signal);
      return !unknown && !(record && isActive(record.state));
    } catch (error) {
      if (signal.aborted) throw error;
      return false;
    }
  };

  /** The newest time among messages and records, 0 without one. */
  const newest = (items: readonly { readonly at?: number | undefined }[]): number =>
    items.reduce((latest, item) => Math.max(latest, item.at ?? 0), 0);

  /**
   * One conversation's review (ADR-0032, decision 5): its transcript records, or without them the
   * conversation store's history. Either way, answers say where a handoff or a form happened, as
   * far as the store's history still holds them.
   */
  const readConversation = async (request: Request, session: Session): Promise<Response> => {
    const { store } = requireStore();
    const body = await readJson(request, referenceBody);
    const id = await openReference(session, body.conversation);
    const records = await store.transcript(id, request.signal);
    // The conversation's bot must be in scope (ADR-0034, decision 3), checked here rather than
    // trusting the list the reference came from: from its records, else the conversation store.
    const info =
      records.length > 0 ? undefined : await config.conversations.info(id, request.signal);
    if (!inScope(session, records[0]?.bot ?? info?.botId)) throw new AskdareError('not_found');
    if (records.some((record) => !inScope(session, record.bot))) {
      throw new AskdareError('not_found');
    }
    // The history gives the transcript records their markers, or without records is the review
    // itself. With records, it is read only for a bot that can hand off or show forms, so other
    // bots' reviews cost no extra store request.
    const recordBot = records[0]
      ? config.bots.find((candidate) => candidate.id === records[0]?.bot)
      : undefined;
    const marks = recordBot !== undefined && (recordBot.handoff || recordBot.forms.length > 0);
    const read: {
      readonly history?: Awaited<ReturnType<typeof readHistory>>;
      readonly error?: unknown;
    } =
      records.length > 0 && !marks
        ? {}
        : await readHistory(id, request.signal, records.length > 0 ? undefined : { info }).then(
            (history) => ({ history }),
            (error: unknown) => ({ error }),
          );
    if (records.length > 0) {
      // Best effort: a review without the markers is still a review.
      const toPerson = read.history?.toPerson;
      const marked = new Map(
        (read.history?.messages ?? []).map(
          (message) => [message.id, reviewMarkers(message, toPerson)] as const,
        ),
      );
      // A live chat's messages, a person's and the visitor's to them, have no record: each goes
      // after the recorded answer before it.
      type LiveMessage = (
        | { readonly author: 'person'; readonly text: string; readonly name?: string }
        | { readonly author: 'visitor'; readonly text: string }
      ) & { readonly at?: number };
      const liveAfter = new Map<string, LiveMessage[]>();
      const recorded = new Set(records.flatMap((record) => (record.itemId ? [record.itemId] : [])));
      let after: string | undefined;
      for (const message of read.history?.messages ?? []) {
        if (recorded.has(message.id)) {
          after = message.id;
          continue;
        }
        const at = message.at === undefined ? {} : { at: message.at };
        const entry: LiveMessage | undefined =
          message.author === 'person'
            ? {
                author: 'person',
                text: message.text,
                ...(message.name ? { name: message.name } : {}),
                ...at,
              }
            : toPerson?.has(message.id)
              ? { author: 'visitor', text: message.text, ...at }
              : undefined;
        if (entry && after !== undefined) {
          const list = liveAfter.get(after) ?? [];
          list.push(entry);
          liveAfter.set(after, list);
        }
      }
      const modelOf = await transcriptModels(store, records, request.signal);
      const models = records.map(modelOf);
      const first = records[0];
      const rated = await ratedAnswers(store, id, request.signal, {
        bot: first?.bot ?? '',
        firstAt: first?.at ?? 0,
        lastAt: records.at(-1)?.at ?? 0,
      });
      const join = await joinable(
        session,
        id,
        first?.bot,
        read.history?.info,
        Math.max(newest(records), newest(read.history?.messages ?? [])),
        request.signal,
      );
      return json({
        // The playground's conversations: their handoffs were previews, never delivered.
        source: first?.source ?? 'chat',
        bot: first?.bot,
        transcript: records.map(({ conversationId: _id, visitor: _visitor, ...record }, index) => ({
          ...record,
          ...(models[index] === undefined ? {} : { model: models[index] }),
          ...(record.itemId ? marked.get(record.itemId) : {}),
          ...(record.itemId ? rated.marks.get(record.itemId) : {}),
          ...(record.itemId && liveAfter.has(record.itemId)
            ? { live: liveAfter.get(record.itemId) }
            : {}),
        })),
        ...(rated.signedIn ? { signedIn: true } : {}),
        ...(join ? { join: true } : {}),
      });
    }
    if ('error' in read) throw read.error;
    const history = read.history;
    if (!history || !info) return json({ transcript: [] });
    const rated = await ratedAnswers(store, id, request.signal, {
      bot: info.botId,
      firstAt: info.createdAt,
      lastAt: info.updatedAt,
      info,
    });
    const join = await joinable(
      session,
      id,
      info.botId,
      info,
      newest(history.messages),
      request.signal,
    );
    return json({
      source: history.console ? 'console' : 'chat',
      bot: info.botId,
      messages: history.messages.map((message) => ({
        role: message.role,
        text: message.text,
        attachments: message.attachments,
        citations: message.citations,
        ...reviewMarkers(message, history.toPerson),
        ...(message.role === 'assistant' && !message.author ? rated.marks.get(message.id) : {}),
        ...(message.at === undefined ? {} : { at: message.at }),
      })),
      ...(rated.signedIn ? { signedIn: true } : {}),
      ...(join ? { join: true } : {}),
    });
  };

  /**
   * The review's 👎 answers, marked with the visitor's comment, so a reviewer can draft a test case
   * from one (ADR-0035, decision 2); and, when there are any, whether the visitor was signed in,
   * since askdare keeps no identity with a conversation and the draft can't scrub it. Best effort:
   * a review without the marks is still a review.
   */
  const ratedAnswers = async (
    store: AdminStore,
    id: string,
    signal: AbortSignal,
    conversation: {
      readonly bot: string;
      readonly firstAt: number;
      readonly lastAt: number;
      readonly info?: ConversationInfo | undefined;
    },
  ): Promise<{
    readonly marks: ReadonlyMap<string, { readonly rated: 'down'; readonly comment?: string }>;
    readonly signedIn: boolean;
  }> => {
    try {
      const ratings = await conversationRatings(store, { id, ...conversation }, signal);
      if (ratings.size === 0) return { marks: new Map(), signedIn: false };
      const info = conversation.info ?? (await config.conversations.info(id, signal));
      return {
        marks: new Map(
          [...ratings].map(([itemId, { comment }]) => [
            itemId,
            { rated: 'down' as const, ...(comment ? { comment } : {}) },
          ]),
        ),
        signedIn: info?.owner.startsWith('user:') === true,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      return { marks: new Map(), signedIn: false };
    }
  };

  /** Live chat for a session that may answer, with its live bots. Anyone else gets `404`. */
  const answering = (
    session: Session,
  ): { readonly live: ConsoleLive; readonly bots: readonly string[] } => {
    const bots = liveBotsOf(session);
    if (!live || bots.length === 0) throw new AskdareError('not_found');
    return { live, bots };
  };

  /** One deadline for every read of a live request, so a poll answers within 10 seconds. */
  const readSignal = (request: Request): AbortSignal =>
    AbortSignal.any([request.signal, AbortSignal.timeout(LIVE_DEADLINE_MS)]);
  /** A write's own deadline, not the request's: a page that leaves still gets it done. */
  const writeSignal = (): AbortSignal => AbortSignal.timeout(LIVE_DEADLINE_MS);

  /**
   * The conversation behind a live action's reference, with its bot read from the conversation
   * store, never from a list entry: `404` unless it is one of the session's live bots. Without
   * `bot` when the store no longer has the conversation.
   */
  const liveConversation = async (
    session: Session,
    bots: readonly string[],
    reference: string,
    signal: AbortSignal,
  ): Promise<{ readonly id: string; readonly bot?: Bot }> => {
    const id = await openReference(session, reference);
    const info = await config.conversations.info(id, signal);
    if (!info) return { id };
    const bot = findBot(info.botId);
    if (!bots.includes(bot.id)) throw new AskdareError('not_found');
    return { id, bot };
  };

  /** The list's entry of a chat, among the entries of `bots`. */
  const listed = async (
    chats: ConsoleLive['chats'],
    bots: readonly string[],
    id: string,
    target: string,
    signal: AbortSignal,
  ): Promise<AdminLiveChat | undefined> =>
    (await chats.list({ bots, limit: LIVE_LIST_LIMIT }, signal)).find(
      (entry) => entry.conversationId === id && entry.target === target,
    );

  /**
   * Takes a chat whose conversation the store no longer has off the session's list. Only a missed
   * entry would otherwise stay there until the retention ends.
   */
  const forget = async (
    chats: ConsoleLive['chats'],
    bots: readonly string[],
    id: string,
    target: string,
    signal: AbortSignal,
  ): Promise<void> => {
    if (await listed(chats, bots, id, target, signal)) {
      await chats.remove(id, target, writeSignal());
    }
  };

  /**
   * Tells `onAction` of an action on a live chat, never with its text, and never awaited by the
   * answer: neither a throw nor a rejection reaches it, and `report` hears the error's class name.
   */
  const announce = (
    action: 'join' | 'reply' | 'end' | 'done',
    session: Session,
    bot: string,
    conversationId: string,
  ): void => {
    tell({ action, ...subjectOf(session), bot, conversationId, at: Date.now() });
  };

  /** The user's `sub` for `onAction`: none for a sign-in with `ADMIN_SECRET`. */
  const subjectOf = (session: Session): { readonly subject?: string } =>
    session.subject.startsWith('user:') ? { subject: session.subject.slice('user:'.length) } : {};

  /** Sends `onAction` an event as `announce` does: never awaited, never with a value. */
  const tell = (event: ChatConsoleAction): void => {
    const onAction = live?.options.onAction;
    if (!onAction) return;
    const work = Promise.resolve()
      .then(() => onAction(event))
      .catch((error: unknown) => {
        report(
          new AskdareError('internal_error', {
            message: `admin.console.live.onAction failed: ${hookError(error)}.`,
          }),
        );
      });
    config.waitUntil?.(work);
  };

  /**
   * One message of a live chat's thread: what the review shows of it, its live notices, and the
   * model's reason and summary under the answer that asked for a person. No handles, options,
   * cards or avatars.
   */
  const threadMessage = (message: HistoryMessage, page: HistoryPage): Record<string, unknown> => {
    const asked = page.asked?.get(message.id);
    return {
      id: message.id,
      role: message.role,
      text: message.text,
      attachments: message.attachments,
      citations: message.citations,
      ...reviewMarkers(message, page.toPerson),
      ...(message.notices?.length ? { notices: message.notices } : {}),
      ...(message.at === undefined ? {} : { at: message.at }),
      ...(asked
        ? { asked: { reason: asked.reason, ...(asked.summary ? { summary: asked.summary } : {}) } }
        : {}),
    };
  };

  /** A page of a live chat's thread, as the review reads it, and the cursor of the older one. */
  const threadPage = async (
    bot: Bot,
    id: string,
    signal: AbortSignal,
    before?: HistoryPosition,
  ): Promise<{ readonly page: HistoryPage; readonly before?: string }> => {
    const read = historyReader(config.conversations) ?? itemHistory(config.conversations);
    const page = await read(id, {
      signal,
      before,
      checked: checksOutput(bot.guardrails),
      knowledge: bot.knowledge?.index,
      names: true,
      toPerson: true,
    });
    if (!page.next) return { page };
    const tokens = await config.tokens();
    const cursor = await tokens.issueHistoryCursor(bot.id, { conversationId: id, ...page.next });
    return { page, before: cursor.token };
  };

  /**
   * The console's poll (ADR-0055, decision 7): the live chats of the session's bots, corrected
   * where past their timeouts, and, for the open chat, what is new on its latest page. Sealed
   * references stand for conversations: no conversation ID is in the answer.
   */
  const pollLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveBody);
    const reads = readSignal(request);
    const listing = (async () =>
      live.overdue(
        await live.chats.list({ bots, limit: LIVE_LIST_LIMIT }, reads),
        AbortSignal.any([reads, AbortSignal.timeout(OVERDUE_DEADLINE_MS)]),
      ))();
    const open = body.chat
      ? (async (chat) => {
          const { id, bot } = await liveConversation(session, bots, chat.reference, reads);
          return { id, read: bot && (await threadPage(bot, id, reads)) };
        })(body.chat)
      : undefined;
    const [entries, opened] = await Promise.all([listing, open]);
    const chats = await Promise.all(
      entries.map(async (entry) => ({
        reference: await seal(session, entry.conversationId),
        target: entry.target,
        bot: entry.bot,
        state: entry.state,
        openedAt: entry.openedAt,
        activityAt: entry.activityAt,
        ...(entry.by ? { by: entry.by } : {}),
      })),
    );
    if (!body.chat || !opened) return json({ chats });
    if (!opened.read) return json({ chats, chat: { state: 'deleted', messages: [] } });
    const { target, after } = body.chat;
    const { page, before } = opened.read;
    const state =
      entries.find((entry) => entry.conversationId === opened.id && entry.target === target)
        ?.state ?? 'ended';
    const from = after === undefined ? -1 : page.messages.findIndex(({ id }) => id === after);
    // From `after` on, that message included: a notice added to it reaches the page.
    const chat =
      from === -1
        ? {
            state,
            messages: page.messages.map((message) => threadMessage(message, page)),
            reset: true,
            ...(before ? { before } : {}),
          }
        : {
            state,
            messages: page.messages.slice(from).map((message) => threadMessage(message, page)),
          };
    return json({ chats, chat });
  };

  /** An older page of a live chat's thread, from the cursor of the newer one. */
  const pageLive = async (request: Request, session: Session): Promise<Response> => {
    const { bots } = answering(session);
    const body = await readJson(request, livePageBody);
    const reads = readSignal(request);
    const { id, bot } = await liveConversation(session, bots, body.reference, reads);
    if (!bot) throw new AskdareError('not_found');
    const tokens = await config.tokens();
    const cursor = await tokens.verifyHistoryCursor(body.cursor, bot.id);
    // Bound to the reference's conversation, as `POST /history` binds it to the visitor's.
    if (cursor.conversationId !== id) {
      throw new AskdareError('invalid_input', {
        message: 'The history cursor is invalid. Load the history again.',
      });
    }
    const { page, before } = await threadPage(bot, id, reads, {
      before: cursor.before,
      skip: cursor.skip,
    });
    return json({
      messages: page.messages.map((message) => threadMessage(message, page)),
      ...(before ? { before } : {}),
    });
  };

  /** A reply from the console, stored with the session's name and subject. */
  const replyLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveReplyBody);
    const reads = readSignal(request);
    const { id, bot } = await liveConversation(session, bots, body.reference, reads);
    if (!bot) {
      await forget(live.chats, bots, id, body.target, reads);
      return json({ outcome: 'deleted' });
    }
    // The entry before the reply says whether it joins the chat. Two people replying at once may
    // both be reported as joining.
    let joins = false;
    try {
      joins = (await listed(live.chats, [bot.id], id, body.target, reads))?.state === 'waiting';
    } catch (error) {
      report(
        new AskdareError('internal_error', {
          message: `The list of live chats could not be read before a reply: ${hookError(error)}.`,
        }),
      );
    }
    const outcome = await live.reply(bot, id, {
      id: body.id,
      target: body.target,
      text: body.text,
      name: session.name,
      subject: session.subject,
    });
    if (outcome === 'stored') {
      if (joins) announce('join', session, bot.id, id);
      announce('reply', session, bot.id, id);
    }
    return json({ outcome });
  };

  /**
   * The first message of a chat nobody asked for, from the conversation's review (ADR-0055,
   * decision 8). A first `stored` answers the chat as the Live view lists it, a resend `stored`
   * alone. `onAction` hears `join` and `reply` after every `stored`, a resend's too, as it hears a
   * resent reply.
   */
  const joinLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveJoinBody);
    const reads = readSignal(request);
    const { id, bot } = await liveConversation(session, bots, body.reference, reads);
    if (!bot) return json({ outcome: 'deleted' });
    if (!live.canJoin(bot)) throw new AskdareError('not_found');
    const outcome = await live.join(bot, id, {
      id: body.id,
      text: body.text,
      name: session.name,
      subject: session.subject,
    });
    if (outcome.kind !== 'stored') return json({ outcome: outcome.kind });
    announce('join', session, bot.id, id);
    announce('reply', session, bot.id, id);
    const { chat } = outcome;
    if (!chat) return json({ outcome: 'stored' });
    return json({
      outcome: 'stored',
      chat: {
        reference: body.reference,
        target: chat.target,
        bot: bot.id,
        state: 'live',
        openedAt: chat.at,
        activityAt: chat.at,
        ...(session.name ? { by: session.name } : {}),
      },
    });
  };

  /** Ends a live chat from the console. */
  const endLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveChatBody);
    const reads = readSignal(request);
    const { id, bot } = await liveConversation(session, bots, body.reference, reads);
    if (!bot) {
      await forget(live.chats, bots, id, body.target, reads);
      return json({ outcome: 'deleted' });
    }
    const outcome = await live.end(bot, id, { target: body.target });
    // Also for a chat that had just ended, which `end` answers alike.
    if (outcome === 'ended') announce('end', session, bot.id, id);
    return json({ outcome });
  };

  /** Takes a missed chat off the list. A waiting or live one stays, `open`. */
  const doneLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveChatBody);
    const reads = readSignal(request);
    const { id, bot } = await liveConversation(session, bots, body.reference, reads);
    if (!bot) {
      await forget(live.chats, bots, id, body.target, reads);
      return json({ outcome: 'gone' });
    }
    const entry = await listed(live.chats, [bot.id], id, body.target, reads);
    if (!entry) return json({ outcome: 'gone' });
    if (entry.state !== 'missed') return json({ outcome: 'open' });
    await live.chats.remove(id, body.target, writeSignal());
    announce('done', session, bot.id, id);
    return json({ outcome: 'done' });
  };

  /**
   * Says that the session takes chats for its live bots (ADR-0055, decision 6). The page marks it
   * once a minute, so a mark lapses after three. `taking: false` ends it at once.
   */
  const attendLive = async (request: Request, session: Session): Promise<Response> => {
    const { live, bots } = answering(session);
    const body = await readJson(request, liveAttendBody);
    const tokens = await config.tokens();
    // Per session: two tabs, or two people with ADMIN_SECRET, count apart.
    const who = await tokens.pseudonym(`console-attend:${session.session}`);
    const until = body.taking ? Date.now() + ATTEND_MS : Date.now();
    await live.chats.attend(who, bots, until, writeSignal());
    return json(body.taking ? { taking: true, until } : { taking: false });
  };

  /**
   * The next token of a session that may answer (ADR-0055, decision 4), up to its end. `authorize`
   * has run every check of a sign-in but the credential, so the sign-in limits don't count it.
   */
  const renewSession = async (request: Request, session: Session): Promise<Response> => {
    answering(session);
    await readJson(request, renewBody);
    const tokens = await config.tokens();
    const issued = await tokens.renewAdmin(session, sessionEnd(session));
    return json({ token: issued.token, expiresAt: issued.expiresAt });
  };

  /** Live chat settings for a session that may answer, with its live bots. Anyone else gets `404`. */
  const settingsAccess = (
    session: Session,
  ): { readonly settings: ConsoleLiveSettings; readonly bots: readonly string[] } => {
    const bots = liveBotsOf(session);
    if (!liveSettings || bots.length === 0) throw new AskdareError('not_found');
    return { settings: liveSettings, bots };
  };

  /** A store failure of the settings, by the error's class name only. */
  const settingsFailure = (error: unknown): AskdareError =>
    new AskdareError('internal_error', {
      message: `The admin store could not read or save the live chat settings: ${hookError(error)}.`,
    });

  /**
   * The stored records of `bots`, read from the store, never from this instance's last read, in
   * calls of at most 100 bots.
   */
  const storedSettings = async (
    settings: ConsoleLiveSettings,
    bots: readonly string[],
    request: Request,
  ): Promise<ReadonlyMap<string, AdminLiveSettingsRecord>> => {
    try {
      const records = await readLiveSettings(settings.store, bots, readSignal(request));
      return new Map(records.map((record) => [record.bot, record]));
    } catch (error) {
      // A page that left is no failure of the store.
      if (clientLeft(request, error)) throw error;
      throw settingsFailure(error);
    }
  };

  /**
   * A bot's live chat settings as the console shows them (ADR-0057): per field the code's value,
   * the stored one, whether it is ignored because it no longer passes its check, and who changed
   * it last and when. `message` only for a bot with `handoff.unavailable`, and a function in the
   * code is flagged, never called.
   */
  const settingsView = (
    bot: Bot,
    record: AdminLiveSettingsRecord | undefined,
    settings: ConsoleLiveSettings,
  ): Record<string, unknown> => {
    const code = codeLiveSettings(bot);
    const fields: Record<string, unknown> = {};
    for (const field of LIVE_SETTINGS) {
      if (field === 'message' && !bot.handoff?.unavailable) continue;
      const entry =
        record && Object.hasOwn(record.fields, field) ? record.fields[field] : undefined;
      const codeValue = code[field];
      fields[field] = {
        ...(typeof codeValue === 'function' ? { codeFunction: true } : { code: codeValue ?? null }),
        ...(entry && Object.hasOwn(entry, 'value')
          ? {
              value: entry.value,
              ignored: liveSettingProblem(bot, field, entry.value, settings.setup) !== undefined,
            }
          : {}),
        ...(entry?.by ? { by: entry.by } : {}),
        ...(entry ? { at: entry.at } : {}),
        ...(field === 'answerIn' ? { allowed: allowedPlaces(bot, settings.setup) } : {}),
      };
    }
    return { bot: bot.id, version: record?.version ?? 0, fields };
  };

  /** Whether the session may save: the higher of the two roles (ADR-0057). */
  const mayEdit = (session: Session): boolean => {
    const least = actionRole('live-settings-save', live?.options.role, liveSettings?.options.role);
    return least !== undefined && hasRole(session.role, least);
  };

  /** Each live bot's settings in the session's scope, read from the store within 10 seconds. */
  const readSettings = async (request: Request, session: Session): Promise<Response> => {
    const { settings, bots } = settingsAccess(session);
    await readJson(request, liveSettingsBody);
    const records = await storedSettings(settings, bots, request);
    return json({
      fields: settings.options.fields,
      canEdit: mayEdit(session),
      bots: bots.map((id) => settingsView(findBot(id), records.get(id), settings)),
    });
  };

  /**
   * Saves changes to one bot's settings, over the version the page read. Every name, value, role
   * and the scope are checked here, and nothing is written when one fails. A save since the read
   * is a conflict, answered with the bot's settings as they are now.
   */
  const saveSettings = async (request: Request, session: Session): Promise<Response> => {
    const { settings, bots } = settingsAccess(session);
    const body = await readJson(request, liveSettingsSaveBody);
    if (!bots.includes(body.bot)) throw new AskdareError('not_found');
    const bot = findBot(body.bot);
    const changes = Object.entries(body.changes);
    const names: ChatConsoleLiveSetting[] = [];
    for (const [name] of changes) {
      const field = settings.options.fields.find((each) => each === name);
      if (!field) {
        throw new AskdareError('invalid_input', {
          message: `${name} is not a live chat setting the console may change.`,
        });
      }
      names.push(field);
    }
    for (const [index, [, value]] of changes.entries()) {
      const field = names[index];
      if (field === undefined || value === null) continue;
      const problem = liveSettingProblem(bot, field, value, settings.setup);
      if (problem !== undefined) {
        throw new AskdareError('invalid_input', { message: `${field} ${problem}.` });
      }
    }
    const current = (await storedSettings(settings, [bot.id], request)).get(bot.id);
    if ((current?.version ?? 0) !== body.version) {
      return json({ outcome: 'conflict', settings: settingsView(bot, current, settings) });
    }
    const at = Date.now();
    const by = session.name === undefined ? {} : { by: session.name };
    // Unknown fields, from a newer version, stay as stored.
    const fields: Record<string, AdminLiveSettingsChange> = { ...current?.fields };
    for (const [index, [, value]] of changes.entries()) {
      const field = names[index];
      if (field === undefined) continue;
      fields[field] = value === null ? { ...by, at } : { value, ...by, at };
    }
    let put: AdminLiveSettingsPut;
    try {
      put = await settings.store.put(bot.id, fields, body.version, writeSignal());
    } catch (error) {
      throw settingsFailure(error);
    }
    if (!put.written) {
      return json({ outcome: 'conflict', settings: settingsView(bot, put.record, settings) });
    }
    settings.apply(put.record);
    tell({ action: 'settings', ...subjectOf(session), bot: bot.id, fields: names, at });
    return json({ outcome: 'saved', settings: settingsView(bot, put.record, settings) });
  };

  /**
   * Doctor from the page. With `stream`, an SSE stream of each finished part (`stores`, then a
   * `bot` per bot), then `done`, or an `error`: seven bots take about 40 seconds, one at a time.
   */
  const runDoctor = async (request: Request, session: Session): Promise<Response> => {
    const body = await readJson(request, doctorBody);
    // The shared store checks name the stores and hold no bot's data; bots run in scope only.
    const only = session.bots === undefined ? undefined : (id: string) => inScope(session, id);
    if (!body.stream) return json(await dependencies.doctor(undefined, only));
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown): void => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            // The page left; the run finishes, as a JSON one would.
          }
        };
        try {
          await dependencies.doctor(send, only);
          send({ type: 'done' });
        } catch (error) {
          const failure = toAskdareError(error);
          if (failure.status >= 500) report(failure);
          send({
            type: 'error',
            code: failure.code,
            message: failure.message,
            ...(failure.retryAfterMs ? { retryAfterMs: failure.retryAfterMs } : {}),
          });
        }
        try {
          controller.close();
        } catch {
          // Already cancelled by the page.
        }
      },
    });
    return new Response(stream, {
      headers: { ...STREAM_HEADERS, ...CONSOLE_HEADERS, 'Cache-Control': 'no-store, no-transform' },
    });
  };

  /** The least role of a dashboard action: as the dashboard declares it, else `owner`. */
  const dashboardRole = (action: string): AdminRole =>
    (dashboard?.roles && Object.hasOwn(dashboard.roles, action)
      ? dashboard.roles[action]
      : undefined) ?? 'owner';

  /** A dashboard handler, with the admin store's reads limited to the session's scope. */
  const runDashboard = async (
    request: Request,
    session: Session,
    action: string,
  ): Promise<Response> => {
    const handler =
      dashboard && Object.hasOwn(dashboard.handlers, action)
        ? dashboard.handlers[action]
        : undefined;
    if (!handler) throw new AskdareError('not_found');
    const store = scopedReads(requireStore().store, session);
    const input = await readJson(request, anyBody);
    const tokens = await config.tokens();
    let result: unknown;
    try {
      result = await handler({
        store,
        input,
        seal: (conversationId) => seal(session, conversationId),
        open: async (reference) =>
          (await tokens.openAdminReference(reference, session.session))?.conversationId,
        signal: request.signal,
      });
    } catch (error) {
      throw dashboardError(error);
    }
    return json(result ?? null);
  };

  const serveFile = async (file: string): Promise<Response> => {
    const built = await loadAssets();
    const files = await dashboardFiles;
    const body =
      file === built.ADMIN_JS_FILE
        ? { content: built.ADMIN_JS, type: 'text/javascript; charset=utf-8' }
        : file === built.ADMIN_CSS_FILE
          ? { content: built.ADMIN_CSS, type: 'text/css; charset=utf-8' }
          : Object.hasOwn(built.ADMIN_CHUNKS, file)
            ? { content: built.ADMIN_CHUNKS[file] ?? '', type: 'text/javascript; charset=utf-8' }
            : dashboard && files && file === files.script
              ? { content: dashboard.script, type: 'text/javascript; charset=utf-8' }
              : dashboard && files && file === files.style
                ? { content: dashboard.style, type: 'text/css; charset=utf-8' }
                : undefined;
    if (!body) throw new AskdareError('not_found');
    // The same for every install and holding no configuration, so they may be cached.
    return new Response(body.content, {
      headers: {
        ...CONSOLE_HEADERS,
        'Content-Type': body.type,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  };

  const servePage = async (): Promise<Response> => {
    config.limits.checkAdmin();
    const built = await loadAssets();
    const base = `${config.basePath}/admin`;
    const files = await dashboardFiles;
    const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>askdare console</title>
<link rel="icon" href="${CONSOLE_ICON}">
<link rel="stylesheet" href="${base}/${built.ADMIN_CSS_FILE}">
${built.ADMIN_PRELOAD_FILES.map((file) => `<link rel="modulepreload" href="${base}/${file}">`).join('\n')}
<script type="module" src="${base}/${built.ADMIN_JS_FILE}"></script>
</head>
<body>
<div id="askdare-console" data-dashboard="${files ? `${files.script} ${files.style}` : ''}"><noscript>The askdare console needs JavaScript.</noscript></div>
</body>
</html>
`;
    return new Response(page, {
      headers: { ...CONSOLE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
    });
  };

  /** The console's actions. `actionRole` says who may run each. */
  const actions: Readonly<
    Record<string, (request: Request, session: Session) => Promise<Response> | Response>
  > = {
    config: (_request, session) => configView(session),
    doctor: runDoctor,
    message: sendMessage,
    delete: deletePlayground,
    conversations: listConversations,
    conversation: readConversation,
    'delete-conversation': deleteAny,
    cases: listCases,
    'run-case': runCase,
    live: pollLive,
    'live-page': pageLive,
    'live-reply': replyLive,
    'live-end': endLive,
    'live-done': doneLive,
    'live-attend': attendLive,
    renew: renewSession,
    'live-join': joinLive,
    'live-settings': readSettings,
    'live-settings-save': saveSettings,
  };

  /**
   * A live action, or one of live chat settings, needs a live bot in the scope, and `renew` a
   * `sessionHours` too.
   */
  const mayRun = (action: string, session: Session): boolean => {
    if (LIVE_SETTINGS_ACTIONS.includes(action)) return liveBotsOf(session).length > 0;
    return (
      !LIVE_ACTIONS.includes(action) ||
      (liveBotsOf(session).length > 0 &&
        (action !== 'renew' || live?.options.sessionHours !== false))
    );
  };

  const route = async (request: Request, path: string, method: string): Promise<Response> => {
    const allow = checkSetup();
    if (method === 'GET') {
      if (path === '') return servePage();
      const file = /^\/([a-z]+\.[0-9a-f]{6,16}\.(?:js|css))$/.exec(path);
      if (file?.[1]) return serveFile(file[1]);
    } else if (method === 'POST') {
      if (path === '/api/session') return signIn(request, allow);
      const api = /^\/api\/([a-z-]+)(?:\/([^/]+))?$/.exec(path);
      if (api?.[1]) {
        const session = await authorize(request, allow);
        const [, action, sub] = api;
        // The permission table (ADR-0034, decision 2) and live chat's role (ADR-0055), checked
        // before an action reads its body. A role too low answers as an action that doesn't exist.
        if (sub !== undefined) {
          if (
            action === 'dashboard' &&
            ACTION.test(sub) &&
            hasRole(session.role, dashboardRole(sub))
          ) {
            return runDashboard(request, session, sub);
          }
        } else if (Object.hasOwn(actions, action)) {
          const least = actionRole(action, live?.options.role, liveSettings?.options.role);
          const run = actions[action];
          if (least && run && hasRole(session.role, least) && mayRun(action, session)) {
            return run(request, session);
          }
        }
      }
    }
    throw new AskdareError('not_found');
  };

  return async (request, path, method) => {
    try {
      return await route(request, path, method);
    } catch (error) {
      const failure = toAskdareError(error);
      if (failure.status >= 500 && !clientLeft(request, error)) report(failure);
      const response = errorResponse(failure);
      for (const [name, value] of Object.entries(CONSOLE_HEADERS)) {
        response.headers.set(name, value);
      }
      return response;
    }
  };
}
