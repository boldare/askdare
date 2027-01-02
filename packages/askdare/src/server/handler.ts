import { z } from 'zod';
import type { AdminLiveSettingsRecord } from '../admin/port';
import {
  attachmentName,
  countPdfPages,
  detectFile,
  IMAGE_TOKENS,
  PDF_PAGE_TOKENS,
} from '../attachments/files';
import { isInside } from '../base-path';
import {
  type Bot,
  type BotContext,
  DEFAULT_LOOK_NAME,
  offersForms,
  widgetTexts,
} from '../bot/define-bot';
import { checksInput, checksOutput } from '../bot/guardrails';
import { assignVersion, instructionsFor } from '../bot/versions';
import { type FormOrigin, itemHistory } from '../conversations/history';
import { conversationGone, ownerOf, ownsConversation } from '../conversations/owner';
import type { ConversationStore } from '../conversations/port';
import { type HistoryPosition, historyReader } from '../conversations/provider-history';
import { AskdareError, clientLeft, forLog, toAskdareError } from '../errors';
import { deleteAttachmentFiles, putAttachment, turnFiles } from '../files/attachments';
import type { FileStore } from '../files/port';
import type { ChatLeadReport } from '../forms/lead-report';
import type {
  ApprovalCall,
  FallbackTarget,
  ModelGateway,
  RepliesReader,
  TurnAttachment,
  TurnFiles,
  UiReader,
} from '../gateway';
import { AVATAR_ORIGIN, LIVE_CHANNEL_NAME, type LiveChannel } from '../handoff/live';
import type { HandoffTransport } from '../handoff/report';
import { canonicalLocale } from '../i18n/texts';
import { callOutputTokens } from '../limits/call-output-tokens';
import type { Limits } from '../limits/limits';
import type { DoctorCheck, DoctorReport } from '../protocol/doctor';
import type { FeedbackHandle } from '../protocol/events';
import type { HistoryForm } from '../protocol/forms';
import { handoffWordsOf } from '../protocol/handoff';
import type { HistoryMessage } from '../protocol/history';
import { HISTORY_CURSOR_MAX } from '../protocol/history';
import {
  approvalAnswerSchema,
  formRequestSchema,
  handoffRequestSchema,
  liveRequestSchema,
} from '../protocol/schemas';
import { turnKey } from '../resume/turn-key';
import type { TurnEventLog } from '../resume/turn-log';
import { HUMAN_TOKEN_MAX_LENGTH } from '../security/human-verifier';
import type { IdentityFailure, IdentityVerifier, VerifiedIdentity } from '../security/identity';
import {
  type AccessConsent,
  type AccessGrant,
  ANSWER_ITEM_ID,
  newVisitorId,
  type ResumeConsent,
  type ResumeGrant,
  type TokenService,
} from '../security/tokens';
import { PRESET_NAMES, type PresetName } from '../theme/presets';
import { type ColorScheme, type ResolvedTheme, resolveTheme } from '../theme/theme';
import { needsApproval, readToolReplies, readToolUi } from '../tools/define-tool';
import { DOCTOR_BOT_CHECKS, toolChecks } from '../tools/load';
import { readSuggestedReplies } from '../tools/suggest-replies';
import { detectAudio, languageHints, maxAudioBytes, worstCaseSeconds } from '../voice/audio';
import {
  type AdminHandlerConfig,
  adminStoreChecks,
  createAdminConsole,
  type DoctorProgress,
} from './admin-console';
import {
  approvalKey,
  approvalReader,
  argumentsHash,
  issueApproval,
  storedCall,
  withApprovalHandles,
} from './approvals';
import { createAvailability, hidesOffer, settleWithin, watchAvailability } from './availability';
import { consentGiven, requestAcceptance, requireConsent, sessionAcceptance } from './consent';
import { consentLocale, consentTextHash } from './consent-text';
import {
  type ConsoleLive,
  consoleLiveFor,
  consoleLiveWarnings,
  type LiveConsole,
  type LivePlaces,
  liveConsole,
  livePlaces,
  overdueChats,
  type PlaceSetup,
  placeProblem,
  type ResolvedConsoleLive,
} from './console-live';
import {
  documentLanguage,
  type EmbedAssets,
  type EmbedView,
  embedContentSecurityPolicy,
  embedPermissionsPolicy,
  GALLERY_STATES,
  type GalleryState,
  lookAsset,
  lookOf,
  renderEmbedPage,
  themeAsset,
} from './embed-page';
import { createEvalRoute, type EvalOptions } from './eval';
import type { ChatFeedbackReport } from './feedback-report';
import { GatewayUnavailableError } from './gateway-unavailable';
import { guardInput } from './guardrails';
import { createHandoffs, type HandoffsConfig, type HandoffVisitor } from './handoff';
import {
  assertSameOrigin,
  bearerToken,
  errorResponse,
  jsonResponse,
  NO_STORE,
  readBytes,
  readJson,
} from './http';
import { loaderWithLook } from './launcher';
import {
  createLiveChats,
  isActive,
  type LiveChats,
  type LiveStatus,
  liveChatEnded,
  personMessage,
} from './live';
import {
  codeLiveSettings,
  createLiveSettings,
  type EffectiveLiveSettings,
  overlayLiveSettings,
  readLiveSettings,
} from './live-settings';
import { publicConfig } from './public-config';
import { resumeStream } from './resume-stream';
import { hookError, STREAM_HEADERS, streamTurn } from './stream-turn';
import type { ChatTranscriptReport } from './transcript-report';
import type { ChatUsageReport } from './usage-report';
import { versionChecks } from './version-checks';

export interface HandlerConfig {
  readonly bots: readonly Bot[];
  /** Path of the catch-all route, without a trailing slash, e.g. `/api/chat`. */
  readonly basePath: string;
  readonly assets: EmbedAssets;
  /**
   * The bot's gateway, resolved on use, so importing the route never needs secrets (e.g. during
   * build). A failure is the bot's: a `GatewayUnavailableError` carries its doctor check. It
   * carries the transcription and moderation of `services` (ADR-0047, decision 6), so every caller
   * that moderates or transcribes must take its gateway from here.
   */
  readonly gateway: (bot: Bot) => ModelGateway | Promise<ModelGateway>;
  /**
   * The bot's fallback model (ADR-0047, decision 10), for the chat's and the playground's turns,
   * never eval's. A `GatewayUnavailableError` says why it can't be had.
   */
  readonly fallback?: ((bot: Bot) => Promise<FallbackTarget | undefined>) | undefined;
  /**
   * Deletes attachments kept at OpenAI Files, for every bot at once: deleting never picks a bot's
   * provider (ADR-0047, decision 5).
   */
  readonly openaiFiles: () => Pick<ModelGateway, 'deleteFiles'>;
  /** Where conversations live (ADR-0024). */
  readonly conversations: ConversationStore;
  /**
   * The app's file store for attachments (ADR-0037); without it, they go to OpenAI Files. Only
   * with a conversation store that keeps items, which `createChatHandler` checks.
   */
  readonly files?: FileStore | undefined;
  readonly tokens: () => Promise<TokenService>;
  readonly limits: Limits;
  /** Best-effort client IP for rate-limit keys. */
  readonly clientIp: (request: Request) => string;
  readonly onError?: ((error: AskdareError) => void) | undefined;
  /** Receives each turn's report once its stream has ended (ADR-0012). */
  readonly onUsage?: ((report: ChatUsageReport) => void | Promise<void>) | undefined;
  /** Receives visitors' ratings of answers; without it, answers can't be rated (ADR-0012). */
  readonly onFeedback?: ((report: ChatFeedbackReport) => void | Promise<void>) | undefined;
  /**
   * Receives each finished turn's text and answer once its stream has ended (ADR-0016). Not
   * wrapped: a failure goes to `onError` by name, from inside the turn.
   */
  readonly onTranscript?: ((report: ChatTranscriptReport) => void | Promise<void>) | undefined;
  /**
   * Receives requests for a person (ADR-0030), awaited with a 10-second deadline. A throw is a
   * failed delivery. As the notice of `consoleLive`, its failure still opens the chat while someone
   * takes chats in the console. Required when a bot turns handoff on, unless `liveChannel` takes
   * its requests, or `consoleLive` answers a bot with `handoff.live`. It is also the notice of
   * `consoleLive` by default for a bot whose live chats the `liveChannel` doesn't answer: without
   * one, or with `handoff.live.answerIn: 'console'`.
   */
  readonly onHandoff?: HandoffTransport | undefined;
  /**
   * Where live chats happen (ADR-0044): a bot with `handoff.live` needs it or `consoleLive`, and a
   * bot with `handoff.live.answerIn: 'channel'` needs it. Bots without live chat use `onHandoff`
   * when it is set, and the channel's one-way post otherwise.
   */
  readonly liveChannel?: LiveChannel | undefined;
  /**
   * Live chat answered from the admin console (ADR-0055), resolved from `admin.console.live`.
   * Needs `admin.writer` with a store that has `liveChats`.
   */
  readonly consoleLive?: ResolvedConsoleLive | undefined;
  /**
   * Receives sent forms (ADR-0031), after the response; a throw goes to `onError` by name.
   * Required when a bot offers forms to the model.
   */
  readonly onLead?: ((report: ChatLeadReport) => void | Promise<void>) | undefined;
  /**
   * Development only: a description of a setup error to show in the chat instead of the generic
   * message, such as a missing OPENAI_API_KEY. Never given in production.
   */
  readonly explain?: ((error: AskdareError) => string | undefined) | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  /**
   * Development and visual tests only: lets `/embed/:bot?gallery=<state>&preset=&scheme=` render
   * fixture states with any preset, without calling the model.
   */
  readonly gallery?: boolean | undefined;
  /** `next dev`: browsers revalidate the loader, so a changed launcher shows on the next reload. */
  readonly development?: boolean | undefined;
  /**
   * Checks identity tokens from the site's backend (IDENTITY_SECRET); undefined turns identity off.
   * Resolved lazily, like the token service.
   */
  readonly identity?: (() => IdentityVerifier | undefined) | undefined;
  /** Whether the limits store is shared across instances; reported by `askdare doctor`. */
  readonly sharedLimits?: boolean | undefined;
  /** Keeps a turn running after its response ends, e.g. Next.js `after`; see `streamTurn`. */
  readonly waitUntil?: ((work: Promise<unknown>) => void) | undefined;
  /**
   * Where turns log their events for `POST /resume` (ADR-0027). Without one, every resume answers
   * `404` and clients reload history.
   */
  readonly resume?: TurnEventLog | undefined;
  /** The admin store and console (ADR-0032); without it, `<basePath>/admin…` answers 404. */
  readonly admin?: AdminHandlerConfig | undefined;
  /** `POST <basePath>/eval` for `askdare eval` (ADR-0035); without it, `/eval` answers 404. */
  readonly eval?: EvalOptions | undefined;
}

export type RequestHandler = (request: Request) => Promise<Response>;

/** Upload metadata travels in headers because the body is the raw file. */
const BOT_HEADER = 'x-askdare-bot';
const FILENAME_HEADER = 'x-askdare-filename';
/** The visitor's likely languages (browser and page), as transcription hints. */
const LANGUAGES_HEADER = 'x-askdare-languages';
/** Transcription is short; this only bounds a stuck upstream call. */
const TRANSCRIPTION_TIMEOUT_MS = 60_000;
/** Bounds a human check with its provider, such as Cloudflare's siteverify. */
const HUMAN_CHECK_TIMEOUT_MS = 10_000;
/** Bounds deleting a conversation, which outlives the request that asked for it. */
const DELETE_TIMEOUT_MS = 60_000;
/** How long the input checks may take on a form's values: the visitor waits for the form meanwhile. */
const FORM_CHECK_TIMEOUT_MS = 5_000;
/** Bounds the conversation store's own checks in `askdare doctor`. */
const DOCTOR_STORE_TIMEOUT_MS = 10_000;
/** The loader, the chat's files and its themes: what the route serves without the settings. */
const STATIC_PATH = /^\/(?:widget\.js$|assets\/|theme\/)/;
/** What the doctor reports for a gateway that failed without saying why. */
const MISSING_OPENAI_KEY: DoctorCheck = {
  status: 'fail',
  title: 'OPENAI_API_KEY is not set where the app runs.',
  fix: "Add the key of the bot's OpenAI project to the app's environment.",
};
/** The findings of a handoff transport that `askdare doctor` shows. */
const MAX_HANDOFF_CHECKS = 3;
/**
 * How long one passed human check lets a visitor renew sessions (ADR-0023). After it, or for a
 * session that never passed one, the bot asks again.
 */
const HUMAN_CHECK_MAX_AGE_SECONDS = 24 * 60 * 60;

const sessionBody = z.object({
  botId: z.string().max(64),
  resumeToken: z.string().max(4096).optional(),
  /** The previous access token, so a renewal keeps the visitor before they have a conversation. */
  accessToken: z.string().max(8192).optional(),
  /**
   * askdare('identify') from the page: a JWT signed by the site's backend, or null to sign out.
   * Absent: a renewal keeps the identity the previous access token had.
   */
  identityToken: z.string().max(4096).nullable().optional(),
  /** The challenge's token, for a bot with a human check; needed unless this renews a session. */
  humanToken: z.string().max(HUMAN_TOKEN_MAX_LENGTH).optional(),
  /** The language of the chat's texts, for a bot with `consent` (ADR-0050); as `messageBody`'s. */
  locale: z
    .string()
    .max(35)
    .refine((value) => canonicalLocale(value) !== undefined)
    .optional(),
  /**
   * For a bot with `consent`: `{ text }`, the hash of the text the chat showed, to agree; null to
   * withdraw. Other bots ignore it.
   */
  consent: z
    .object({ text: z.string().max(64) })
    .strict()
    .nullable()
    .optional(),
});

const feedbackBody = z.object({
  botId: z.string().max(64),
  feedback: z.string().min(1).max(4096),
  rating: z.enum(['up', 'down']).nullable(),
  comment: z.string().max(500).optional(),
});

const conversationBody = z.object({
  botId: z.string().max(64),
  resumeToken: z.string().min(1).max(4096),
});

const historyBody = conversationBody.extend({
  /** The `before` of the previous answer, for the next older page; the latest page when absent. */
  before: z.string().min(1).max(HISTORY_CURSOR_MAX).optional(),
});

const resumeBody = conversationBody.extend({
  /** The answer's ID, from its `message.start`. */
  messageId: z.string().min(1).max(128),
  /** The sequence number (the SSE `id:`) of the last event the client received; 0 for none. */
  after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

const messageBody = z.object({
  botId: z.string().max(64),
  /** Empty with `approval`. */
  text: z.string(),
  /** The visitor's answer to an approval card, in place of a message (ADR-0038). */
  approval: approvalAnswerSchema.optional(),
  /** Handles from POST /attachments; raw OpenAI file IDs fail verification. */
  attachments: z.array(z.string().min(1).max(4096)).max(10).optional(),
  /** askdare('configure', { context }) from the host page: untrusted, like the message itself. */
  context: z.string().max(1000).optional(),
  resumeToken: z.string().max(4096).optional(),
  // The same rule as defineBot's widget.locale: any tag Intl accepts, so letters, digits and dashes.
  locale: z
    .string()
    .max(35)
    .refine((value) => canonicalLocale(value) !== undefined)
    .optional(),
});

/** A card answered before, or one whose call has an output: like a form sent twice (ADR-0038). */
const approvalAnswered = (): Response =>
  jsonResponse(
    {
      error: {
        code: 'invalid_input',
        message: 'This request was already answered.',
        key: 'error.approvalAnswered',
      },
    },
    409,
  );

/**
 * Whether the current session may use a conversation: anonymous conversations stay open to their
 * visitor, signed-in ones only to the same user (ADR-0009).
 */
function sameOwner(
  grant: Pick<ResumeGrant, 'visitorId' | 'identityKey'>,
  visitorId: string,
  key: string | undefined,
): boolean {
  // A signed-in user's conversation follows them, even when the visitor ID changed (an expired
  // session on a laptop that slept); an anonymous one stays with its visitor.
  return grant.identityKey === undefined
    ? grant.visitorId === visitorId
    : grant.identityKey === key;
}

/** Turns attachment handles into files, rejecting foreign, expired and duplicate handles. */
async function verifyAttachments(
  bot: Bot,
  tokens: TokenService,
  visitorId: string,
  handles: readonly string[],
  fileStore: boolean,
): Promise<{ attachments: TurnAttachment[]; attachmentTokens: number }> {
  const unique = [...new Set(handles)];
  if (unique.length === 0) return { attachments: [], attachmentTokens: 0 };
  if (!bot.attachments) {
    throw new AskdareError('invalid_input', {
      message: 'This assistant does not accept files.',
      key: 'error.filesNotAccepted',
    });
  }
  if (unique.length > bot.attachments.maxPerMessage) {
    throw new AskdareError('invalid_input', {
      message: `Attach up to ${bot.attachments.maxPerMessage} files per message.`,
      key: 'error.tooManyFiles',
      params: { count: bot.attachments.maxPerMessage },
    });
  }
  const files = new Map<string, TurnAttachment>();
  let attachmentTokens = 0;
  for (const handle of unique) {
    const grant = await tokens.verifyAttachment(handle, bot.id);
    // A file store's handle after the store was taken out of the config names nothing to send.
    if (grant.visitorId !== visitorId || (grant.location === 'file-store' && !fileStore)) {
      throw new AskdareError('invalid_input', {
        message: 'An attachment expired or is invalid. Please attach it again.',
        key: 'error.attachmentExpired',
      });
    }
    if (files.has(grant.fileId)) continue;
    files.set(
      grant.fileId,
      grant.location
        ? { fileId: grant.fileId, kind: grant.kind, location: grant.location }
        : { fileId: grant.fileId, kind: grant.kind },
    );
    attachmentTokens += grant.tokens;
  }
  return { attachments: [...files.values()], attachmentTokens };
}

/** The file store's own checks for `askdare doctor` (ADR-0037, decision 9), never its errors. */
async function fileStoreChecks(files: FileStore): Promise<DoctorCheck[]> {
  if (!files.diagnose) {
    return [{ status: 'ok', title: "Attachments go to the app's file store." }];
  }
  return [
    ...(await files
      .diagnose({ signal: AbortSignal.timeout(DOCTOR_STORE_TIMEOUT_MS) })
      .catch((): DoctorCheck[] => [
        {
          status: 'fail',
          title: 'The file store could not be checked.',
          fix: 'Check its bucket, endpoint and credentials.',
        },
      ])),
  ];
}

/** The handoff transport's own checks for `askdare doctor` (ADR-0044), never its errors. */
async function handoffChecks(transport: HandoffTransport | undefined): Promise<DoctorCheck[]> {
  if (!transport?.diagnose) return [];
  try {
    const checks = await transport.diagnose({
      signal: AbortSignal.timeout(DOCTOR_STORE_TIMEOUT_MS),
    });
    return checks.slice(0, MAX_HANDOFF_CHECKS);
  } catch {
    return [
      {
        status: 'fail',
        title: 'The handoff transport could not be checked.',
        fix: 'Check its key and its settings.',
      },
    ];
  }
}

/**
 * `askdare doctor`'s warning for a form that takes a message while nobody is available (ADR-0056,
 * decision 2) but has no required way to answer it. Only with `handoff.unavailable`.
 */
function messageFormChecks(bot: Bot): DoctorCheck[] {
  const form = bot.handoff?.unavailable?.form;
  if (!form) return [];
  const answerable = form.fields.some(
    (field) => (field.type === 'email' || field.type === 'phone') && field.required === true,
  );
  if (answerable) return [];
  return [
    {
      status: 'warn',
      title: `The form "${form.name}" that takes a message while nobody is available has no required email or phone field, so nobody could answer the message.`,
      fix: `Add a field of type email or phone with required: true to the form "${form.name}", or set handoff.unavailable.form to another form or to false.`,
    },
  ];
}

/**
 * `askdare doctor`'s warnings for a bot with `consent` (ADR-0050, decision 1): a built-in text
 * that names no controller, and a question without a privacy link.
 */
function consentChecks(bot: Bot): DoctorCheck[] {
  const consent = bot.consent;
  if (!consent) return [];
  const { locale } = bot.widget;
  // The site's own text for every language, or for the one language a fixed locale shows.
  const ownText =
    bot.widget.texts['consent.text'] !== undefined ||
    (locale !== 'auto' && widgetTexts(bot.widget, locale)['consent.text'] !== undefined);
  return [
    ...(consent.controller === undefined && !ownText
      ? [
          {
            status: 'warn' as const,
            title:
              'The consent question names no controller: its text says "The operator of this website", which identifies nobody.',
            fix: 'Set consent.controller to whoever processes what visitors write, such as your company, or write your own consent.text.',
          },
        ]
      : []),
    ...(consent.privacyUrl === undefined
      ? [
          {
            status: 'warn' as const,
            title: 'The consent question links no privacy policy.',
            fix: 'Set consent.privacyUrl, or widget.disclosure.privacyUrl while the AI notice is on.',
          },
        ]
      : []),
  ];
}

/**
 * Reads the latest answer's options back from its turn's calls: those a tool defined win over
 * those the model suggested, as in a live turn (ADR-0015). None for a bot that has neither.
 */
function repliesReader(bot: Bot): RepliesReader | undefined {
  const defined = bot.tools.some((tool) => tool.replies);
  const suggested = bot.widget.replies === 'suggest';
  if (!defined && !suggested) return undefined;
  return (calls) =>
    (defined ? readToolReplies(bot.tools, calls) : undefined) ??
    (suggested ? readSuggestedReplies(calls) : undefined);
}

/** Reads each answer's UI payloads back from its turn's calls (ADR-0017); none without `ui`. */
function uiReader(bot: Bot): UiReader | undefined {
  if (!bot.tools.some((tool) => tool.ui)) return undefined;
  return (calls) =>
    readToolUi(bot.tools, calls, (tool) =>
      console.error(`[askdare] ui of tool "${tool.name}" failed while reading the history.`),
    );
}

/** What an endpoint about one stored conversation knows once the visitor proved it is theirs. */
interface OwnedConversation<Body> {
  readonly body: Body;
  readonly bot: Bot;
  readonly conversationId: string;
  readonly grant: ResumeGrant;
  readonly tokens: TokenService;
  readonly owner: { readonly visitorId: string; readonly key: string | undefined };
  /** The signed-in user, verified, while identity is on. */
  readonly identity: VerifiedIdentity | undefined;
  /** The access token's acceptance, for a bot with `consent` (ADR-0050). */
  readonly accepted: AccessConsent | undefined;
}

/**
 * Framework-agnostic request handler behind `createChatHandler`. Serves the loader, the iframe
 * document and its assets, and the JSON/SSE API used by the iframe app (same-origin, no CORS).
 */
export function createRequestHandler(config: HandlerConfig): RequestHandler {
  const bots = new Map(config.bots.map((bot) => [bot.id, bot]));
  for (const bot of config.bots) {
    // The iframe would be sent back into the route, or to one of its own answers.
    if (bot.embedPath !== undefined && isInside(bot.embedPath, config.basePath)) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}": embedPath must be a page outside ${config.basePath}, got "${bot.embedPath}".`,
      );
    }
  }
  const consoleLive = config.consoleLive;
  const adminStore = config.admin?.writer?.store;
  if (consoleLive) {
    // The list of live chats lives in the admin store (ADR-0055, decision 2).
    if (!adminStore) {
      throw new TypeError(
        '[askdare] admin.console.live needs admin.store, which keeps the list of live chats.',
      );
    }
    if (!adminStore.liveChats) {
      throw new TypeError(
        `[askdare] admin.console.live needs an admin store with liveChats, and the admin store "${adminStore.name}" has none. Update its package, or use one that has it, such as postgresAdminStore().`,
      );
    }
    if (config.liveChannel?.name === 'console') {
      throw new TypeError(
        '[askdare] liveChannel.name can\'t be "console" with admin.console.live: the targets of the chats only the console answers start with console:.',
      );
    }
    // Each bot's live chat settings live in the admin store too (ADR-0057, decision 3).
    if (consoleLive.settings && !adminStore.liveSettings) {
      throw new TypeError(
        `[askdare] admin.console.live.settings needs an admin store with liveSettings, and the admin store "${adminStore.name}" has none. Update its package, or use one that has it, such as postgresAdminStore().`,
      );
    }
  }
  // What a bot's place needs of the app: the startup checks below, and the console's settings.
  const placeSetup: PlaceSetup = {
    liveChannel: config.liveChannel !== undefined,
    consoleLive,
    onHandoff: config.onHandoff,
    onLead: config.onLead !== undefined,
  };
  // The code's places, which the startup checks and the warnings follow.
  const codePlaces = livePlaces({
    liveChannel: config.liveChannel !== undefined,
    consoleLive: consoleLive !== undefined,
  });
  for (const bot of config.bots) {
    const liveChat = bot.handoff?.live;
    const problem = liveChat
      ? placeProblem(bot, liveChat.answerIn ?? 'both', placeSetup)
      : undefined;
    if (problem) throw new TypeError(problem);
    // Colleagues join from the console's review (ADR-0055, decision 8). The console's stored
    // `answerIn` is never refused for it: while it leaves the console out, Join chat isn't offered.
    if (liveChat?.join && !consoleLive) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff.live.join on, which needs admin.console.live: colleagues join from the console. Set admin.console.live, or leave handoff.live.join out.`,
      );
    }
    if (liveChat?.join && liveChat.answerIn === 'channel') {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff.live.join on, but handoff.live.answerIn is 'channel', so the admin console can't answer its chats. Set handoff.live.answerIn to 'both' or 'console', or leave handoff.live.join out.`,
      );
    }
    // A live chat nobody can join would leave the bot silent until it is missed (ADR-0044).
    if (liveChat && !config.liveChannel && !consoleLive) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns live chat on (handoff.live), but createChatHandler has neither a liveChannel nor admin.console.live. Pass a liveChannel, such as slackLiveChannel(), or set admin.console.live.`,
      );
    }
    // A request nobody receives would tell the visitor it was sent (ADR-0030, ADR-0031).
    if (bot.handoff && !config.onHandoff && !config.liveChannel && !(liveChat && consoleLive)) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff on, but createChatHandler has no onHandoff. Pass one, such as webhookHandoff() or emailHandoff().`,
      );
    }
    if (offersForms(bot) && !config.onLead) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" offers forms to the model, but createChatHandler has no onLead to receive them.`,
      );
    }
  }
  const report =
    config.onError ??
    ((error: AskdareError) => console.error(`[askdare] ${error.code}`, forLog(error.cause)));
  // Each bot's live chat settings, the console's laid over the code's (ADR-0057). Without
  // `admin.console.live.settings`, the code's, and the store is never read for them.
  const settingsOptions = consoleLive?.settings;
  const liveSettings = createLiveSettings({
    bots: config.bots,
    store: settingsOptions ? adminStore?.liveSettings : undefined,
    options: settingsOptions,
    setup: placeSetup,
    onError: report,
  });
  const settingsOf = (bot: Bot): EffectiveLiveSettings => liveSettings.of(bot);
  // Where each bot's new live chats open (ADR-0057): every caller below asks this.
  const places = livePlaces(
    { liveChannel: config.liveChannel !== undefined, consoleLive: consoleLive !== undefined },
    (bot) => settingsOf(bot).answerIn,
  );
  if (config.liveChannel && !LIVE_CHANNEL_NAME.test(config.liveChannel.name)) {
    throw new TypeError(
      `[askdare] liveChannel.name must match [a-z0-9-]{1,32}: it is the route segment of ${config.basePath}/handoff/<name>.`,
    );
  }
  // They go into the iframe's Content Security Policy as they are (ADR-0044).
  for (const origin of config.liveChannel?.avatarOrigins ?? []) {
    if (!AVATAR_ORIGIN.test(origin)) {
      throw new TypeError(
        `[askdare] liveChannel.avatarOrigins: "${origin}" must be https:// and a lowercase host, or https://*. and a domain.`,
      );
    }
  }
  const consoleChats = consoleLive ? adminStore?.liveChats : undefined;
  const seat: LiveConsole | undefined =
    consoleLive && consoleChats && config.admin?.writer
      ? liveConsole(consoleLive, config.admin.writer, consoleChats, report)
      : undefined;
  // Said once here, and by `askdare doctor` on every run.
  const consoleWarnings = consoleLive
    ? consoleLiveWarnings(config.bots, config.admin?.console?.allow, consoleLive.role, codePlaces)
    : [];
  for (const warning of consoleWarnings) {
    console.warn(`[askdare] ${warning.title} ${warning.fix ?? ''}`.trimEnd());
  }
  const live: LiveChats | undefined =
    config.liveChannel || seat
      ? createLiveChats({
          channel: config.liveChannel,
          console: seat,
          place: places,
          settings: settingsOf,
          conversations: config.conversations,
          limits: config.limits,
          tokens: config.tokens,
          bots,
          onError: report,
          waitUntil: config.waitUntil,
        })
      : undefined;
  /** The live state of a conversation of a bot with live chat, timeouts applied (ADR-0044). */
  const liveStatus = async (bot: Bot, conversationId: string, signal?: AbortSignal) =>
    bot.handoff?.live && live ? live.status(bot, conversationId, signal) : undefined;
  /** Whether the bot must stay silent: a person is asked or writing, or may be (`unknown`). */
  const liveSilent = (status: LiveStatus | undefined): boolean =>
    status !== undefined && (isActive(status.record?.state) || status.unknown);
  /**
   * A turn's hold on its conversation. For a bot with live chat, every turn takes it, as the
   * button and the handoff form do while they open a chat, so a chat can't open while a turn
   * runs; once held, the live state is read again, since a chat may have opened since the check
   * before the stream (ADR-0044).
   */
  const lockTurn = async (bot: Bot, conversationId: string, existing: boolean) => {
    const release = await config.limits.lockConversation(bot, conversationId);
    if (!existing || !bot.handoff?.live || !live) return release;
    try {
      if (liveSilent(await live.status(bot, conversationId))) throw new AskdareError('live_chat');
    } catch (error) {
      await release().catch(() => undefined);
      throw error;
    }
    return release;
  };

  /** Each bot's view of the file store, with its own cap (ADR-0037). */
  const filesOf = new Map<string, TurnFiles>();
  const turnFilesOf = (bot: Bot): TurnFiles | undefined => {
    if (!config.files) return undefined;
    let files = filesOf.get(bot.id);
    if (!files) {
      files = turnFiles(config.files, bot);
      filesOf.set(bot.id, files);
    }
    return files;
  };

  const findBot = (botId: string): Bot => {
    const bot = bots.get(botId);
    if (!bot) throw new AskdareError('not_found');
    return bot;
  };

  /** One loader per bot, with only that bot's launcher look (`widget.js?bot=<id>`). */
  const loaders = new Map<string, string>();
  const serveLoader = (query: URLSearchParams): Response => {
    const bot = bots.get(query.get('bot') ?? '');
    const key = bot?.id ?? '';
    let loaderJs = loaders.get(key);
    if (loaderJs === undefined) {
      loaderJs = loaderWithLook(config.assets.loaderJs, bot);
      loaders.set(key, loaderJs);
    }
    return new Response(loaderJs, {
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': config.development
          ? 'no-cache'
          : 'public, max-age=300, stale-while-revalidate=86400',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  /**
   * The visitor's language for a bot set to `auto`: their page's `lang` (sent by the loader),
   * else their browser's first language, else English.
   */
  const localeFor = (bot: Bot, query: URLSearchParams, request: Request): string => {
    if (bot.widget.locale !== 'auto') return bot.widget.locale;
    const candidates = [
      query.get('lang'),
      (request.headers.get('accept-language') ?? '').split(',')[0]?.split(';')[0]?.trim(),
    ];
    for (const tag of candidates) {
      const canonical = tag ? canonicalLocale(tag) : undefined;
      if (canonical) return canonical;
    }
    return 'en';
  };

  /**
   * The look a page asked for (`?theme=`, ADR-0041): one the bot lists, else undefined. Only
   * names from the bot's code go further, into a URL, an attribute or a selector.
   */
  const requestedLook = (bot: Bot, query: URLSearchParams): string | undefined => {
    const name = query.get('theme');
    return name !== null && lookOf(bot, name) ? name : undefined;
  };

  /** `?scheme=`, when it is one of the three. */
  const requestedScheme = (query: URLSearchParams): ColorScheme | undefined => {
    const scheme = query.get('scheme');
    return (['auto', 'light', 'dark'] as const).find((value) => value === scheme);
  };

  /**
   * The look and color scheme asked for in the query (ADR-0041); an unknown look shows the
   * default one. In gallery mode, `preset` also renders any built-in preset.
   */
  const viewFor = (bot: Bot, query: URLSearchParams, request: Request): EmbedView => {
    const name = requestedLook(bot, query) ?? DEFAULT_LOOK_NAME;
    const look = lookOf(bot, name) ?? { theme: bot.widget.theme, css: bot.widget.css };
    const colorScheme = requestedScheme(query) ?? look.theme.colorScheme;
    let theme: ResolvedTheme =
      colorScheme === look.theme.colorScheme ? look.theme : { ...look.theme, colorScheme };
    let gallery: GalleryState | undefined;
    const href = new URLSearchParams();
    if (name !== DEFAULT_LOOK_NAME) href.set('theme', name);
    if (config.gallery) {
      const state = query.get('gallery');
      if (GALLERY_STATES.includes(state as GalleryState)) gallery = state as GalleryState;
      const preset = query.get('preset');
      if (PRESET_NAMES.includes(preset as PresetName)) {
        theme = resolveTheme(preset as PresetName, colorScheme);
        href.set('preset', preset as string);
      }
    }
    // The stylesheet carries both schemes: the scheme is the document's attribute alone.
    href.set('v', themeAsset(theme, look.css).hash);
    return {
      locale: localeFor(bot, query, request),
      theme,
      gallery,
      themeHref: `${config.basePath}/theme/${bot.id}.css?${href}`,
      feedback: feedbackOn(bot),
    };
  };

  const serveTheme = (botId: string, query: URLSearchParams, request: Request): Response => {
    const bot = findBot(botId);
    const name = query.get('theme') ?? DEFAULT_LOOK_NAME;
    const look = lookOf(bot, name);
    if (!look) throw new AskdareError('not_found');
    // `scope=inline`: the look for a chat inside a page (ADR-0011).
    const { css, hash } =
      query.get('scope') === 'inline'
        ? lookAsset(bot, name, look, 'inline')
        : themeAsset(viewFor(bot, query, request).theme, look.css);
    return new Response(css, {
      headers: {
        'Content-Type': 'text/css; charset=utf-8',
        // The URL carries the content hash; a stale or missing one gets a short cache.
        'Cache-Control':
          query.get('v') === hash ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  /**
   * The bot's public configuration in one language (ADR-0014, step 2), so a chat can switch its
   * language without reloading. Built by `publicConfig`, like the iframe's, so it carries no
   * secrets. A fixed locale ignores `lang`; an invalid `lang` is refused.
   */
  const serveConfig = (botId: string, query: URLSearchParams, request: Request): Response => {
    const bot = findBot(botId);
    const lang = query.get('lang');
    if (lang !== null && canonicalLocale(lang) === undefined) {
      throw new AskdareError('invalid_input', { message: 'lang must be a BCP 47 tag.' });
    }
    const locale = localeFor(bot, query, request);
    const body = publicConfig(bot, config.basePath, { locale, feedback: feedbackOn(bot) });
    // Without `lang`, a bot set to auto answers in the browser's language.
    const byBrowser = bot.widget.locale === 'auto' && lang === null;
    return jsonResponse(body, 200, {
      // The language the texts are written in, for the chat document's `lang`.
      'Content-Language': documentLanguage(bot, locale),
      'Cache-Control': config.development ? 'no-cache' : 'public, max-age=300',
      ...(byBrowser ? { Vary: 'Accept-Language' } : {}),
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
  };

  const serveEmbed = (botId: string, query: URLSearchParams, request: Request): Response => {
    const bot = findBot(botId);
    // The site's own page (ADR-0018), with the visitor's language, the mode, the look and the
    // color scheme, nothing else. The gallery keeps askdare's page, whose fixtures it renders.
    if (bot.embedPath !== undefined && !(config.gallery && query.has('gallery'))) {
      const forward = new URLSearchParams();
      if (bot.widget.locale === 'auto') forward.set('lang', localeFor(bot, query, request));
      if (query.get('mode') === 'inline') forward.set('mode', 'inline');
      // The look and scheme the loader asked for (ADR-0041), only as the bot lists them.
      const look = requestedLook(bot, query);
      if (look !== undefined && look !== DEFAULT_LOOK_NAME) forward.set('theme', look);
      const scheme = requestedScheme(query);
      if (scheme !== undefined) forward.set('scheme', scheme);
      const search = forward.toString();
      return new Response(null, {
        status: 302,
        headers: {
          Location: search ? `${bot.embedPath}?${search}` : bot.embedPath,
          'Referrer-Policy': 'strict-origin',
          ...NO_STORE,
        },
      });
    }
    const page = renderEmbedPage(bot, config.basePath, config.assets, viewFor(bot, query, request));
    return new Response(page, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': embedContentSecurityPolicy(
          bot,
          config.liveChannel?.avatarOrigins,
          settingsOf(bot).names,
        ),
        'Permissions-Policy': embedPermissionsPolicy(bot),
        'Referrer-Policy': 'strict-origin',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        ...NO_STORE,
      },
    });
  };

  const fonts = new Map<string, Uint8Array>();
  const fontFile = (file: string): Uint8Array | undefined => {
    const encoded = Object.hasOwn(config.assets.fontFiles, file)
      ? config.assets.fontFiles[file]
      : undefined;
    if (encoded === undefined) return undefined;
    let bytes = fonts.get(file);
    if (!bytes) {
      bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
      fonts.set(file, bytes);
    }
    return bytes;
  };

  const serveAsset = (file: string): Response => {
    const { assets } = config;
    const font = fontFile(file);
    const body: { content: string | Uint8Array; type: string } | undefined = font
      ? { content: font, type: 'font/woff2' }
      : file === assets.widgetJsFile
        ? { content: assets.widgetJs, type: 'text/javascript; charset=utf-8' }
        : file === assets.widgetCssFile
          ? { content: assets.widgetCss, type: 'text/css; charset=utf-8' }
          : file === assets.fontsCssFile
            ? { content: assets.fontsCss, type: 'text/css; charset=utf-8' }
            : file === assets.skinCssFile
              ? { content: assets.skinCss, type: 'text/css; charset=utf-8' }
              : undefined;
    if (!body) throw new AskdareError('not_found');
    return new Response(body.content, {
      headers: {
        'Content-Type': body.type,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  /** Whether visitors may rate this bot's answers. */
  const adminWriter = config.admin?.writer;
  const feedbackOn = (bot: Bot): boolean =>
    (config.onFeedback !== undefined || adminWriter !== undefined) && bot.widget.feedback;

  /**
   * A conversation's latest history page, or the one older than `before`, for history and a
   * handoff's transcript.
   */
  const latestHistory = (
    bot: Bot,
    conversationId: string,
    signal?: AbortSignal,
    before?: HistoryPosition,
  ) => {
    const read = historyReader(config.conversations) ?? itemHistory(config.conversations);
    return read(conversationId, {
      signal,
      before,
      replies: repliesReader(bot),
      ui: uiReader(bot),
      checked: checksOutput(bot.guardrails),
      knowledge: bot.knowledge?.index,
    });
  };

  /**
   * The bot's input checks for a text that starts no turn (ADR-0022, amended): `onInput`, then
   * moderation, as a turn runs them, with a turn's failures and, by default, its deadline.
   */
  const checkInput = async (
    bot: Bot,
    context: BotContext,
    text: string,
    timeoutMs = bot.limits.turnTimeoutMs,
  ): Promise<string> => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      return await guardInput(text, undefined, {
        bot,
        gateway: await config.gateway(bot),
        context,
        signal,
      });
    } catch (error) {
      throw signal.aborted ? new AskdareError('timeout', { cause: error }) : toAskdareError(error);
    }
  };

  /** What `POST /history` reads a page with, but the cursor and the live state. */
  const historyOptions = (bot: Bot) => ({
    replies: repliesReader(bot),
    ui: uiReader(bot),
    checked: checksOutput(bot.guardrails),
    knowledge: bot.knowledge?.index,
    approval: approvalReader(bot),
    names: settingsOf(bot).names,
    // Otherwise "load earlier" could answer an empty page: a note alone before its turn (ADR-0050).
    consentNotes: bot.consent !== undefined,
  });

  // The one function that asks `handoff.available` (ADR-0056), for every path that needs it, and
  // the console's desk for the bots it answers (ADR-0055, decision 6), each with its own `offer`.
  // A bot whose live chat the console paused has nobody, and asks neither (ADR-0057).
  const availability = createAvailability({
    onError: report,
    off: (bot) => !settingsOf(bot).enabled,
    console:
      seat && consoleChats
        ? {
            serves: (bot) => places(bot)?.console === true,
            offer: (bot) => {
              const place = places(bot);
              return place
                ? consoleLiveFor(seat.options, place, config.onHandoff).offer
                : seat.options.offer;
            },
            desk: (bot, signal) => consoleChats.desk(bot, signal),
          }
        : undefined,
  });

  const handoffSetup: HandoffsConfig = {
    limits: config.limits,
    conversations: config.conversations,
    onHandoff: config.onHandoff,
    live,
    console: seat,
    place: places,
    settings: settingsOf,
    onLead: config.onLead,
    onError: report,
    waitUntil: config.waitUntil,
    admin: adminWriter,
    availability,
    latestPage: (bot, conversationId, signal) => {
      const read = historyReader(config.conversations) ?? itemHistory(config.conversations);
      const timeout = AbortSignal.timeout(DELETE_TIMEOUT_MS);
      return read(conversationId, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...historyOptions(bot),
      });
    },
    checkInput: (bot, { locale, identity }, text) =>
      checkInput(
        bot,
        { locale, identity },
        text,
        Math.min(FORM_CHECK_TIMEOUT_MS, bot.limits.turnTimeoutMs),
      ).catch((error: unknown) => {
        report(toAskdareError(error));
        throw error;
      }),
    transcript: async (bot, conversationId, options = {}) => {
      const timeout = AbortSignal.timeout(DELETE_TIMEOUT_MS);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const page = await latestHistory(bot, conversationId, signal, options.before);
      return {
        messages: page.messages.map(({ role, text, author }) => ({
          role,
          text,
          ...(author === 'person' ? { author } : {}),
        })),
        ...(page.next ? { next: page.next } : {}),
      };
    },
  };
  const handoffs = createHandoffs(handoffSetup);

  /** The bot's own language, for requests that don't carry the visitor's. */
  const botLocale = (bot: Bot): string => (bot.widget.locale === 'auto' ? 'en' : bot.widget.locale);

  /** The rating handle of one answer, bound to the session that may rate it. */
  const feedbackHandle = async (
    tokens: TokenService,
    bot: Bot,
    owner: { readonly visitorId: string; readonly key: string | undefined },
    conversationId: string,
    itemId: string,
    version: string,
  ): Promise<FeedbackHandle> => ({
    handle: (
      await tokens.issueFeedback(bot.id, {
        visitorId: owner.visitorId,
        conversationId,
        itemId,
        identityKey: owner.key,
        version,
      })
    ).token,
    // Stable across reloads, so the widget can show the visitor's own rating again.
    key: (await tokens.pseudonym(`answer:${itemId}`)).slice(0, 32),
  });

  /** With identity off (no IDENTITY_SECRET), identities in older access tokens no longer count. */
  const keyed = <Grant extends { identity?: VerifiedIdentity | undefined }>(grant: Grant): Grant =>
    config.identity?.() ? grant : { ...grant, identity: undefined };
  const keyOf = (bot: Bot, identity: VerifiedIdentity): Promise<string | undefined> =>
    config.identity?.()?.key(bot.id, identity.identity) ?? Promise.resolve(undefined);

  /** `requireConsent` for a route that needs the identity key for nothing else (ADR-0050). */
  const checkConsent = async (bot: Bot, grant: AccessGrant): Promise<void> => {
    if (!bot.consent) return;
    const { identity, consent } = keyed(grant);
    requireConsent(bot, consent, identity ? await keyOf(bot, identity) : undefined);
  };

  /**
   * A request's acceptance for a bot with `consent` (ADR-0050, decision 8). The access token's
   * counts only while the session may use it.
   */
  const acceptanceOf = (
    bot: Bot,
    resumed: ResumeConsent | undefined,
    accepted: AccessConsent | undefined,
    key: string | undefined,
  ): ResumeConsent | undefined =>
    bot.consent
      ? requestAcceptance(resumed, consentGiven(bot, accepted, key) ? accepted : undefined)
      : undefined;

  /** The resume grant as it was, with the acceptance whose note a form or handoff just stored. */
  const notedResumeToken = async (
    tokens: TokenService,
    bot: Bot,
    grant: ResumeGrant,
    acceptance: ResumeConsent,
  ): Promise<string> =>
    (await tokens.issueResume(bot.id, { ...grant, consent: { ...acceptance, noted: true } })).token;

  /** Throws unless the token passes the bot's human check (ADR-0019); fails closed. */
  const checkHuman = async (
    bot: Bot,
    token: string | undefined,
    signal: AbortSignal,
  ): Promise<void> => {
    const verifier = bot.security.humanVerifier;
    if (!verifier) return;
    let passed = false;
    if (token) {
      try {
        passed = await verifier.verify(token, {
          botId: bot.id,
          signal: AbortSignal.any([signal, AbortSignal.timeout(HUMAN_CHECK_TIMEOUT_MS)]),
        });
      } catch (error) {
        throw error instanceof AskdareError
          ? error
          : new AskdareError('upstream_error', { cause: error });
      }
    }
    if (passed !== true) {
      throw new AskdareError('unauthorized', {
        message: 'We couldn’t confirm you’re human. Please try again.',
        key: 'error.humanCheck',
      });
    }
  };

  const createSession = async (request: Request): Promise<Response> => {
    assertSameOrigin(request);
    const body = await readJson(request, sessionBody);
    const bot = findBot(body.botId);
    const tokens = await config.tokens();
    let returningVisitorId: string | undefined;
    let resume: ResumeGrant | undefined;
    if (body.resumeToken) {
      try {
        resume = await tokens.verifyResume(body.resumeToken, bot.id);
        returningVisitorId = resume.visitorId;
      } catch {
        // A stale or forged handle just starts a fresh visitor.
      }
    }
    let identity: VerifiedIdentity | undefined;
    /** When the session being renewed passed the human check, for a bot with one. */
    let humanCheckedAt: number | undefined;
    /** The acceptance of the session being renewed, when it is the same visitor's. */
    let renewed: AccessConsent | undefined;
    if (body.accessToken) {
      try {
        const renewal = await tokens.verifyRenewal(body.accessToken, bot.id);
        humanCheckedAt = renewal.humanCheckedAt;
        returningVisitorId ??= renewal.visitorId;
        if (renewal.visitorId === returningVisitorId) {
          identity = renewal.identity;
          renewed = renewal.consent;
        }
      } catch {
        // Too old or forged: start a fresh visitor.
      }
    }
    // identify(): a new identity replaces the old one; null signs out.
    let identityProblem: IdentityFailure | 'disabled' | undefined;
    if (body.identityToken !== undefined) {
      identity = undefined;
      if (body.identityToken !== null) {
        const verifier = config.identity?.();
        const result = verifier
          ? await verifier.verify(body.identityToken, bot.id)
          : ({ ok: false, reason: 'disabled' } as const);
        if (result.ok) identity = result.verified;
        else identityProblem = result.reason;
      }
    }
    if (!config.identity?.()) identity = undefined;
    const key = identity ? await keyOf(bot, identity) : undefined;
    // A conversation started while signed in belongs to that user (ADR-0009).
    const resumable = resume !== undefined && sameOwner(resume, resume.visitorId, key);
    // Renewals by returning visitors count per visitor, so people behind one NAT don't lock each other out.
    await config.limits.checkSession(bot, {
      clientIp: config.clientIp(request),
      returningVisitorId,
    });
    // After the limits, so a flood of sessions doesn't become a flood of checks upstream. A renewal
    // skips it only while the check it carries is recent; a token without one (issued before the
    // bot turned the check on) counts as unchecked.
    if (bot.security.humanVerifier) {
      const now = Math.floor(Date.now() / 1000);
      const recent =
        humanCheckedAt !== undefined &&
        humanCheckedAt <= now + 60 &&
        now - humanCheckedAt <= HUMAN_CHECK_MAX_AGE_SECONDS;
      if (!recent) {
        await checkHuman(bot, body.humanToken, request.signal);
        humanCheckedAt = now;
      }
    } else {
      humanCheckedAt = undefined; // bots without a check issue the same tokens as before
    }
    const visitorId = returningVisitorId ?? newVisitorId();
    // What a bot with `consent` seals in the session (ADR-0050, decisions 3 and 7), compared per
    // language, since the text differs by language.
    const locale = consentLocale(bot, body.locale);
    const hash = bot.consent ? consentTextHash(bot, locale) : undefined;
    const accepted =
      hash === undefined
        ? undefined
        : sessionAcceptance(bot, {
            resumed:
              resume?.consent && resumable
                ? { consent: resume.consent, identityKey: resume.identityKey }
                : undefined,
            renewed,
            key,
            now: Math.floor(Date.now() / 1000),
            given: body.consent,
            locale,
            hash,
          });
    const access = await tokens.issueAccess(bot.id, visitorId, identity, humanCheckedAt, accepted);
    // Signing in during an anonymous conversation adopts it: from now on only this user may resume
    // it, so it doesn't stay readable on the browser after sign-out. Withdrawing replaces the
    // handle with one without the acceptance, so a deletion that fails can't bring it back.
    const withdrawn = hash !== undefined && body.consent === null;
    const adopting = key !== undefined && resume?.identityKey === undefined;
    const reissued =
      resume && resumable && (adopting || withdrawn)
        ? (
            await tokens.issueResume(bot.id, {
              visitorId: resume.visitorId,
              conversationId: resume.conversationId,
              identityKey: resume.identityKey ?? key,
              version: resume.version,
              consent:
                hash === undefined || withdrawn
                  ? undefined
                  : requestAcceptance(resume.consent, accepted),
            })
          ).token
        : undefined;
    return jsonResponse({
      accessToken: access.token,
      expiresAt: access.expiresAt,
      resumable,
      ...(reissued ? { resumeToken: reissued } : {}),
      identified: identity !== undefined,
      // Which user's conversation this browser should show: an HMAC, it says nothing about them.
      ...(key ? { identityKey: key } : {}),
      // Why identify() was refused, for the site's developers (never set otherwise).
      ...(identityProblem ? { identityProblem } : {}),
      ...(hash === undefined
        ? {}
        : {
            consent: {
              state: consentGiven(bot, accepted, key) ? 'given' : 'needed',
              text: hash,
            },
          }),
    });
  };

  const sendMessage = async (request: Request): Promise<Response> => {
    assertSameOrigin(request);
    const body = await readJson(request, messageBody);
    const bot = findBot(body.botId);
    const tokens = await config.tokens();
    const {
      visitorId,
      identity,
      consent: accepted,
    } = keyed(await tokens.verifyAccess(bearerToken(request), bot.id));
    const key = identity ? await keyOf(bot, identity) : undefined;
    let grant: ResumeGrant | undefined;
    if (body.resumeToken) {
      grant = await tokens.verifyResume(body.resumeToken, bot.id);
      if (!sameOwner(grant, visitorId, key)) {
        throw new AskdareError('not_found');
      }
    }
    const conversationId = grant?.conversationId;
    // While a person is asked or writing, the bot is silent: the message goes through POST /live
    // (ADR-0044, decision 6). Limited like those reads, since this one costs a store read too.
    if (grant && bot.handoff?.live && live) {
      await config.limits.checkLive(bot, { visitorId, clientIp: config.clientIp(request) });
      const info = await config.conversations.info(grant.conversationId, request.signal);
      if (!ownsConversation(info, bot.id, grant)) throw conversationGone();
      if (liveSilent(await liveStatus(bot, grant.conversationId, request.signal))) {
        throw new AskdareError('live_chat');
      }
    }
    // After the live check, so a tab that doesn't know of a live chat still hears of it. An answer
    // to a card acts on a call already made, and is never refused (ADR-0050, decision 2).
    if (!body.approval) requireConsent(bot, accepted, key);
    // An answer to a card (ADR-0038, decision 4) acts on the call the conversation stored, which
    // the sealed handle names with the hash of its arguments; nothing else comes from the request.
    let approval: { readonly call: ApprovalCall; readonly approve: boolean } | undefined;
    if (body.approval) {
      if (!grant || body.text.trim() !== '' || (body.attachments?.length ?? 0) > 0) {
        throw new AskdareError('invalid_input', {
          message: 'An answer to a request for approval goes without a message or files.',
        });
      }
      const card = await tokens.verifyApproval(body.approval.handle, bot.id);
      if (card.conversationId !== grant.conversationId || !sameOwner(card, visitorId, key)) {
        throw new AskdareError('not_found');
      }
      if (!needsApproval(bot.tools.find((tool) => tool.name === card.name))) {
        throw new AskdareError('not_found');
      }
      // Reading the conversation costs upstream calls: limited like a history read, before it,
      // since a refused answer never reaches the turn's own limits.
      await config.limits.checkConversationAccess(bot, visitorId);
      const [info, stored] = await Promise.all([
        config.conversations.info(grant.conversationId, request.signal),
        storedCall(config.conversations, grant.conversationId, card.callId, request.signal),
      ]);
      if (!ownsConversation(info, bot.id, grant)) throw conversationGone();
      if (stored.kind === 'answered') return approvalAnswered();
      if (
        stored.kind !== 'waiting' ||
        stored.call.name !== card.name ||
        (await argumentsHash(stored.call.arguments)) !== card.hash
      ) {
        throw new AskdareError('not_found');
      }
      approval = { call: stored.call, approve: body.approval.approve };
    }
    const { attachments, attachmentTokens } = await verifyAttachments(
      bot,
      tokens,
      visitorId,
      body.attachments ?? [],
      config.files !== undefined,
    );
    const text = body.text.trim();
    if (
      !approval &&
      ((text.length === 0 && attachments.length === 0) || text.length > bot.limits.maxInputChars)
    ) {
      throw new AskdareError('invalid_input', {
        message: `Messages must be between 1 and ${bot.limits.maxInputChars} characters.`,
        key: 'error.messageLength',
        params: { max: bot.limits.maxInputChars },
      });
    }
    const context = {
      locale: body.locale ?? (bot.widget.locale === 'auto' ? 'en' : bot.widget.locale),
      identity: identity?.identity,
    };
    // ADR-0039: a conversation keeps the version sealed in its grant; a new one gets it here, by
    // the pseudonym `onUsage` reports, so the visitor can neither choose nor see it.
    const version = grant
      ? (grant.version ?? bot.version)
      : bot.experiment
        ? await assignVersion(
            bot,
            await tokens.pseudonym(identity ? `user:${identity.identity.id}` : visitorId),
          )
        : bot.version;
    // Only for bots that opted in; others never pass it on.
    const pageContext = bot.pageContext ? body.context?.trim() || undefined : undefined;
    // Before reserving: a missing key must not leave a reservation behind on every attempt.
    const gateway = await config.gateway(bot);
    // A card is answered once: a second answer, while the first runs, is refused like a reused one.
    const claim =
      approval && conversationId
        ? await config.limits.claimApproval(
            await approvalKey(tokens, conversationId, approval.call.callId),
          )
        : undefined;
    if (approval && !claim) return approvalAnswered();
    let reservation: Awaited<ReturnType<Limits['beginTurn']>>;
    try {
      // An answer is a turn like a message: the same limits and budgets.
      reservation = await config.limits.beginTurn(bot, {
        clientIp: config.clientIp(request),
        visitorId,
        conversationId,
        inputChars:
          text.length + instructionsFor(bot, version)(context).length + (pageContext?.length ?? 0),
        attachmentTokens,
        maxOutputTokens: callOutputTokens(bot, gateway.defaultMaxOutputTokens, 1),
      });
    } catch (error) {
      await claim?.release().catch(() => undefined);
      throw error;
    }
    const resumed = grant;
    const acceptance = acceptanceOf(bot, grant?.consent, accepted, key);
    // Beside the turn, once it passed every check (ADR-0056): whether a person is offered under
    // its answer, and for `hide: true` whether the model keeps the tool. Never rejects.
    const check = hidesOffer(bot) ? watchAvailability(availability(bot, context)) : undefined;
    const { fallback } = config;
    const stream = streamTurn({
      gateway,
      fallback: fallback && (() => fallback(bot)),
      conversations: config.conversations,
      owner: ownerOf(visitorId, key),
      // The store's record must agree with the token (ADR-0024): checked when the turn starts.
      owns: resumed ? (info) => ownsConversation(info, bot.id, resumed) : undefined,
      pseudonym: (value) => tokens.pseudonym(value),
      bot,
      source: 'chat',
      text,
      ...(approval
        ? {
            approval: { ...approval.call, approve: approval.approve },
            releaseApproval: claim?.release,
          }
        : {}),
      attachments,
      files: turnFilesOf(bot),
      pageContext,
      context,
      version,
      visitorId,
      conversationId,
      signal: request.signal,
      issueResumeToken: async (id, noted = false) =>
        (
          await tokens.issueResume(bot.id, {
            visitorId,
            conversationId: id,
            identityKey: key,
            version,
            consent: acceptance && { ...acceptance, noted },
          })
        ).token,
      consent: bot.consent ? { grant: acceptance, noted: acceptance?.noted ?? false } : undefined,
      settle: (usage, id, history) => {
        reservation
          .settle(usage, id, history)
          .catch((error: unknown) => report(toAskdareError(error)));
      },
      report: config.onUsage,
      transcript: config.onTranscript,
      record: adminWriter ? (turn) => adminWriter.turn(bot, 'chat', turn) : undefined,
      recordText: adminWriter?.transcripts,
      issueFeedback: feedbackOn(bot)
        ? (id, itemId) => feedbackHandle(tokens, bot, { visitorId, key }, id, itemId, version)
        : undefined,
      actions:
        bot.handoff?.model || offersForms(bot) || approvalReader(bot)
          ? async (id) => {
              const visitor: HandoffVisitor = {
                visitorId,
                key,
                identity: identity?.identity,
                locale: context.locale,
                clientIp: config.clientIp(request),
                version,
                consent: acceptance,
              };
              const handoff = await handoffs.forTurn(tokens, bot, visitor, id, check);
              return {
                handoff,
                afterTurn: handoff?.afterTurn,
                showForm: offersForms(bot)
                  ? (name, callId) => handoffs.showForm(tokens, bot, visitor, id, name, callId)
                  : undefined,
                requestApproval: (call) =>
                  issueApproval(tokens, config.limits, bot, { visitorId, key }, id, call),
              };
            }
          : undefined,
      offered: check?.answer,
      reserveCall: (maxOutputTokens) => reservation.extend(maxOutputTokens),
      // Counted like handoffs: per bot, per visitor or user and per IP (ADR-0038).
      webSearch: bot.webSearch
        ? config.limits.webSearches(bot, {
            subject: key ?? visitorId,
            clientIp: config.clientIp(request),
          })
        : undefined,
      reserveCompaction: (inputTokens) => reservation.compaction(inputTokens),
      takeRemoteCall: () =>
        config.limits.takeRemoteCall(bot, {
          subject: key ?? visitorId,
          clientIp: config.clientIp(request),
        }),
      // One turn at a time: with output checks, so turns can't settle each other's answers
      // (ADR-0022); with approval tools, so a message can't close a call that an answer is running
      // (ADR-0038).
      // With live chat (ADR-0044), so a chat can't open while a turn runs, nor a turn start in one.
      // With consent (ADR-0050), so a form or handoff storing a note can tell that an answer runs.
      lockConversation:
        checksOutput(bot.guardrails) ||
        approvalReader(bot) ||
        (bot.handoff?.live && live) ||
        bot.consent
          ? (id) => lockTurn(bot, id, conversationId !== undefined)
          : undefined,
      onError: report,
      explain: config.explain,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
      waitUntil: config.waitUntil,
      resume: config.resume,
    });
    return new Response(stream, { headers: STREAM_HEADERS });
  };

  /**
   * Stores one file for the visitor's next message, in the app's file store when there is one
   * (ADR-0037), in OpenAI Files otherwise. The body is the raw file; its type is detected from its
   * bytes. Returns an encrypted handle, so the client never learns the file's ID.
   */
  const uploadAttachment = async (request: Request): Promise<Response> => {
    assertSameOrigin(request);
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('application/octet-stream')) {
      throw new AskdareError('invalid_input', {
        message: 'Expected an application/octet-stream body.',
      });
    }
    const bot = findBot(request.headers.get(BOT_HEADER) ?? '');
    const allowed = bot.attachments;
    if (!allowed) {
      throw new AskdareError('invalid_input', {
        message: 'This assistant does not accept files.',
        key: 'error.filesNotAccepted',
      });
    }
    const tokens = await config.tokens();
    const access = await tokens.verifyAccess(bearerToken(request), bot.id);
    const { visitorId } = access;
    // Before the limits: the file would go to the provider (ADR-0050, decision 2).
    await checkConsent(bot, access);
    await config.limits.checkUpload(bot, { clientIp: config.clientIp(request), visitorId });
    const megabytes = Math.floor((allowed.maxBytes / 1_000_000) * 10) / 10;
    const bytes = await readBytes(request, allowed.maxBytes, {
      message: `Files can be up to ${megabytes} MB.`,
      key: 'error.fileTooLarge',
      params: { size: `${megabytes} MB` },
    });
    const file = detectFile(bytes);
    if (
      !file ||
      (file.kind === 'image' && !allowed.images) ||
      (file.kind === 'pdf' && !allowed.pdf)
    ) {
      const types = [
        allowed.images ? 'images (PNG, JPEG, WebP, GIF)' : '',
        allowed.pdf ? 'PDF' : '',
      ]
        .filter(Boolean)
        .join(' or ');
      throw new AskdareError('invalid_input', {
        message: `Only ${types} files are supported.`,
        key:
          allowed.images && allowed.pdf
            ? 'error.fileType.both'
            : allowed.images
              ? 'error.fileType.images'
              : 'error.fileType.pdf',
      });
    }
    let cost = IMAGE_TOKENS;
    if (file.kind === 'pdf') {
      const pages = await countPdfPages(bytes);
      if (pages !== undefined && pages > allowed.maxPdfPages) {
        throw new AskdareError('invalid_input', {
          message: `PDFs can have up to ${allowed.maxPdfPages} pages.`,
          key: 'error.pdfPages',
          params: { max: allowed.maxPdfPages },
        });
      }
      // A PDF that hides its structure is charged as if it had the most pages allowed.
      cost = (pages ?? allowed.maxPdfPages) * PDF_PAGE_TOKENS;
    }
    const name = attachmentName(request.headers.get(FILENAME_HEADER), file);
    const fileId = config.files
      ? await putAttachment(config.files, { bytes, mime: file.mime, name }, request.signal)
      : await (await config.gateway(bot)).uploadFile({
          bytes,
          filename: name,
          mime: file.mime,
          signal: request.signal,
        });
    const handle = await tokens.issueAttachment(bot.id, {
      visitorId,
      fileId,
      kind: file.kind,
      tokens: cost,
      ...(config.files ? { location: 'file-store' as const } : {}),
    });
    return jsonResponse({
      attachment: { id: handle.token, kind: file.kind, name, size: bytes.byteLength },
    });
  };

  /**
   * Transcribes one dictation into text for the visitor to check and send. The body is the raw
   * recording. Speech is billed by duration, so seconds are reserved first and settled with what
   * OpenAI reports; the call is not tied to the visitor's connection, so it always settles.
   */
  const transcribe = async (request: Request): Promise<Response> => {
    assertSameOrigin(request);
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('application/octet-stream')) {
      throw new AskdareError('invalid_input', {
        message: 'Expected an application/octet-stream body.',
      });
    }
    const bot = findBot(request.headers.get(BOT_HEADER) ?? '');
    const { voice } = bot;
    if (!voice) {
      throw new AskdareError('invalid_input', {
        message: 'This assistant does not accept voice input.',
        key: 'error.voiceNotAccepted',
      });
    }
    const tokens = await config.tokens();
    const access = await tokens.verifyAccess(bearerToken(request), bot.id);
    const { visitorId } = access;
    // Before the reservation: the recording would go to the provider (ADR-0050, decision 2).
    await checkConsent(bot, access);
    const reservation = await config.limits.beginTranscription(bot, {
      clientIp: config.clientIp(request),
      visitorId,
    });
    let bytes: Uint8Array;
    let audio: ReturnType<typeof detectAudio>;
    try {
      bytes = await readBytes(request, maxAudioBytes(voice.maxSeconds), {
        message: 'This recording is too long.',
        key: 'error.recordingTooLong',
      });
      audio = detectAudio(bytes);
      if (!audio) {
        throw new AskdareError('invalid_input', {
          message: 'This recording format is not supported.',
          key: 'error.recordingFormat',
        });
      }
    } catch (error) {
      // Refused before reaching OpenAI: nothing was billed.
      await reservation.settle(0).catch((settleError: unknown) => {
        report(toAskdareError(settleError));
      });
      throw error;
    }
    // Without a billed duration (token-billed models, or a timeout OpenAI may still bill), charge
    // the longest audio the file could hold rather than the length the client meant to send.
    const worstCase = worstCaseSeconds(bytes.byteLength, voice.maxSeconds);
    // An error answer from OpenAI is not billed; a timeout leaves the outcome unknown.
    let billed = 0;
    try {
      const gateway = await config.gateway(bot);
      const result = await gateway.transcribe({
        bytes,
        filename: `speech.${audio.extension}`,
        mime: audio.mime,
        model: voice.model,
        languages: languageHints(request.headers.get(LANGUAGES_HEADER)),
        signal: AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS),
      });
      billed = result.seconds ?? worstCase;
      return jsonResponse({ text: result.text.trim() });
    } catch (error) {
      if (toAskdareError(error).code === 'timeout') billed = worstCase;
      throw error;
    } finally {
      await reservation.settle(billed).catch((error: unknown) => report(toAskdareError(error)));
    }
  };

  /**
   * Authenticates the visitor and proves they own the conversation behind the resume token, then
   * applies the endpoint's rate limit (history reads and deletions by default). With `consent`,
   * for a route that takes something new from the visitor, a bot with `consent` refuses a session
   * without an acceptance first (ADR-0050, decision 2).
   */
  const ownedConversation = async <Body extends z.infer<typeof conversationBody>>(
    request: Request,
    schema: z.ZodType<Body>,
    limit: (bot: Bot, visitorId: string) => Promise<void> = (bot, visitorId) =>
      config.limits.checkConversationAccess(bot, visitorId),
    consent = false,
  ): Promise<OwnedConversation<Body>> => {
    assertSameOrigin(request);
    const body = await readJson(request, schema);
    const bot = findBot(body.botId);
    const tokens = await config.tokens();
    const {
      visitorId,
      identity,
      consent: accepted,
    } = keyed(await tokens.verifyAccess(bearerToken(request), bot.id));
    const grant = await tokens.verifyResume(body.resumeToken, bot.id);
    const key = identity ? await keyOf(bot, identity) : undefined;
    if (!sameOwner(grant, visitorId, key)) {
      throw new AskdareError('not_found');
    }
    if (consent) requireConsent(bot, accepted, key);
    await limit(bot, visitorId);
    return {
      body,
      bot,
      conversationId: grant.conversationId,
      grant,
      tokens,
      owner: { visitorId, key },
      identity,
      accepted,
    };
  };

  const readHistory = async (request: Request): Promise<Response> => {
    const { body, bot, conversationId, grant, tokens, owner, identity } = await ownedConversation(
      request,
      historyBody,
    );
    // The cursor names a place in this conversation only: one from another conversation, even
    // the same visitor's, is refused before anything is read.
    let before: HistoryPosition | undefined;
    if (body.before !== undefined) {
      const cursor = await tokens.verifyHistoryCursor(body.before, bot.id);
      if (cursor.conversationId !== conversationId) {
        throw new AskdareError('invalid_input', {
          message: 'The history cursor is invalid. Load the history again.',
          key: 'error.history',
        });
      }
      before = { before: cursor.before, skip: cursor.skip };
    }
    // A live chat's timeouts first, so the page shows the state they leave (ADR-0044): only once
    // the store's record says the conversation is this visitor's, since they may append.
    const liveBot = bot.handoff?.live !== undefined && live !== undefined;
    const owned = liveBot
      ? await config.conversations.info(conversationId, request.signal)
      : undefined;
    if (liveBot && !ownsConversation(owned, bot.id, grant)) throw conversationGone();
    const current = liveBot ? await liveStatus(bot, conversationId, request.signal) : undefined;
    // A provider store reads its own items; an item store's are read as stored.
    const read = historyReader(config.conversations) ?? itemHistory(config.conversations);
    // Side by side: the store's record decides whether the history read is returned at all.
    // Whether a person is offered now (ADR-0056), beside the read: on the latest page only, which
    // is where the chat shows the button. Never rejects.
    const offered =
      before === undefined && hidesOffer(bot)
        ? availability(bot, { locale: botLocale(bot), identity: identity?.identity })
        : undefined;
    const [info, history] = await Promise.all([
      owned ?? config.conversations.info(conversationId, request.signal),
      read(conversationId, {
        signal: request.signal,
        before,
        ...historyOptions(bot),
        // The chat's state as read: an older page's chat that shows as going on takes it, or
        // `ended` when no chat is going on. Only out of reach (`unknown`) do the page's notes decide.
        live: current?.record?.state ?? (current && !current.unknown ? 'ended' : undefined),
      }),
    ]);
    if (!ownsConversation(info, bot.id, grant)) throw conversationGone();
    const version = grant.version ?? bot.version;
    let messages = await withFormHandles(
      tokens,
      bot,
      visitorOf(owner, request, botLocale(bot), version),
      conversationId,
      history.messages,
      history.origins,
    );
    messages = await withApprovalHandles(
      tokens,
      config.limits,
      bot,
      owner,
      conversationId,
      messages,
      history.waiting,
    );
    if (bot.transparency.marking) {
      // The same answers as the stream marked (ADR-0045).
      const generated = new Set(history.generated);
      messages = messages.map((message) =>
        generated.has(message.id) ? { ...message, ai: true } : message,
      );
    }
    if (feedbackOn(bot)) {
      // The same answers as the stream rated: never one a guardrail replaced (ADR-0022).
      const rated = new Set(history.rated);
      messages = await Promise.all(
        messages.map(async (message) =>
          message.role === 'assistant' && rated.has(message.id) && ANSWER_ITEM_ID.test(message.id)
            ? {
                ...message,
                feedback: await feedbackHandle(
                  tokens,
                  bot,
                  owner,
                  conversationId,
                  message.id,
                  version,
                ),
              }
            : message,
        ),
      );
    }
    const next =
      history.next &&
      (await tokens.issueHistoryCursor(bot.id, { conversationId, ...history.next })).token;
    return jsonResponse({
      messages,
      ...(next ? { before: next } : {}),
      ...(offered ? { handoff: { offered: await offered } } : {}),
    });
  };

  /**
   * The rest of an answer whose stream dropped (ADR-0027): the events after `after`, then the live
   * ones. The turn is found from the conversation in the resume token, never from the request
   * alone, so a visitor reaches only their own answers. An unknown, expired or foreign turn, and a
   * conversation the store no longer has for them, all answer `404` alike: the client reloads
   * history.
   */
  const resumeAnswer = async (request: Request): Promise<Response> => {
    const { body, bot, conversationId, grant, tokens, owner, accepted } = await ownedConversation(
      request,
      resumeBody,
      (owner, visitorId) => config.limits.checkResume(owner, visitorId),
    );
    const log = config.resume;
    if (!log) throw new AskdareError('not_found');
    const turnId = await turnKey(
      (value) => tokens.pseudonym(value),
      bot.id,
      conversationId,
      body.messageId,
    );
    // From the event the client saw last, to tell whether it already had the end.
    const [info, known] = await Promise.all([
      config.conversations.info(conversationId, request.signal),
      log.read(turnId, Math.max(0, body.after - 1), request.signal).catch((error: unknown) => {
        // The name only: a log's error may quote what it holds, which is answer text.
        throw new AskdareError('internal_error', {
          message: 'The turn log could not be read.',
          cause: hookError(error),
        });
      }),
    ]);
    if (!ownsConversation(info, bot.id, grant) || known === undefined) {
      throw new AskdareError('not_found');
    }
    // The handles the turn logged name whoever started it: a visitor who signed in since gets
    // their own, as `sendMessage` would issue it now.
    const { token: resumeToken } = await tokens.issueResume(bot.id, {
      visitorId: owner.visitorId,
      conversationId,
      identityKey: owner.key,
      version: grant.version,
      // Never noted here: this token goes on the logged `message.end`, and whether that turn
      // stored the note is the turn's to say (ADR-0050, decision 4).
      consent: acceptanceOf(bot, grant.consent, accepted, owner.key),
    });
    const stream = resumeStream({
      log,
      turnId,
      after: body.after,
      known,
      resumeToken,
      maxDurationMs: bot.limits.turnTimeoutMs,
      signal: request.signal,
      heartbeatIntervalMs: config.heartbeatIntervalMs,
    });
    return new Response(stream, { headers: STREAM_HEADERS });
  };

  /**
   * A visitor's rating of one answer, handed to `onFeedback` after the response. The handle must
   * belong to the same visitor, or the same signed-in user, as the session.
   */
  const submitFeedback = async (request: Request): Promise<Response> => {
    assertSameOrigin(request);
    const body = await readJson(request, feedbackBody);
    const bot = findBot(body.botId);
    const onFeedback = config.onFeedback;
    if (!feedbackOn(bot)) throw new AskdareError('not_found');
    const tokens = await config.tokens();
    const {
      visitorId,
      identity,
      consent: accepted,
    } = keyed(await tokens.verifyAccess(bearerToken(request), bot.id));
    const key = identity ? await keyOf(bot, identity) : undefined;
    // A rating needs the acceptance, and writes no note (ADR-0050, decision 4).
    requireConsent(bot, accepted, key);
    const grant = await tokens.verifyFeedback(body.feedback, bot.id);
    if (!sameOwner(grant, visitorId, key)) throw new AskdareError('not_found');
    await config.limits.checkFeedback(bot, visitorId);
    const comment = body.comment?.trim();
    const at = Date.now();
    const work = (async () => {
      const visitor = await tokens.pseudonym(identity ? `user:${identity.identity.id}` : visitorId);
      const withComment = comment && body.rating !== null ? { comment } : {};
      // The version that wrote the answer, sealed in its handle (ADR-0039).
      const version = grant.version ?? bot.version;
      await Promise.all([
        onFeedback?.({
          bot: bot.id,
          version,
          rating: body.rating,
          ...withComment,
          visitor,
          ...(identity ? { identity: identity.identity } : {}),
          conversationId: grant.conversationId,
          itemId: grant.itemId,
        }),
        adminWriter?.rating({
          bot: bot.id,
          version,
          conversationId: grant.conversationId,
          visitor,
          at,
          source: 'chat',
          itemId: grant.itemId,
          rating: body.rating,
          ...withComment,
        }),
      ]);
    })().catch((error: unknown) => {
      console.error(`[askdare] the onFeedback hook failed: ${hookError(error)}`);
    });
    config.waitUntil?.(work);
    return new Response(null, { status: 204, headers: NO_STORE });
  };

  /** The session's visitor, as the handoff and form code needs them. */
  const visitorOf = (
    owner: { readonly visitorId: string; readonly key: string | undefined },
    request: Request,
    locale: string,
    version: string,
    identity?: VerifiedIdentity,
    consent?: ResumeConsent,
  ): HandoffVisitor => ({
    visitorId: owner.visitorId,
    key: owner.key,
    identity: identity?.identity,
    locale,
    clientIp: config.clientIp(request),
    version,
    consent,
  });

  /**
   * Gives each open form in the history a fresh handle (ADR-0031, decision 3). A form whose handle
   * can't be issued any more (its form was removed from the bot) shows as expired.
   */
  const withFormHandles = async (
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    messages: readonly HistoryMessage[],
    origins: ReadonlyMap<string, FormOrigin> | undefined,
  ): Promise<HistoryMessage[]> =>
    Promise.all(
      messages.map(async (message) => {
        if (!message.forms) return message;
        const forms = await Promise.all(
          message.forms.map(async (form): Promise<HistoryForm> => {
            if (form.state !== 'open') return form;
            const origin = origins?.get(form.callId);
            // In the visitor's language when it was shown, so the reports and labels keep it.
            const handle = await handoffs.reissue(
              tokens,
              bot,
              origin?.locale ? { ...visitor, locale: origin.locale } : visitor,
              conversationId,
              form,
              origin?.handoff,
            );
            return handle ? { ...form, handle } : { ...form, state: 'expired' };
          }),
        );
        return { ...message, forms };
      }),
    );

  /**
   * The bot's input checks for one live message (ADR-0044, amended). A blocked message is reported
   * as a blocked turn is.
   */
  const liveCheck = async (
    request: Request,
    bot: Bot,
    tokens: TokenService,
    locale: string | undefined,
  ): Promise<(text: string) => Promise<string>> => {
    const { identity } = keyed(await tokens.verifyAccess(bearerToken(request), bot.id));
    const context = { locale: locale ?? botLocale(bot), identity: identity?.identity };
    return async (text) => {
      try {
        return await checkInput(bot, context, text);
      } catch (error) {
        const failure = toAskdareError(error);
        // The route reports the others.
        if (failure.status < 500) report(failure);
        throw failure;
      }
    };
  };

  /** Sends the visitor's message, if any, and answers with the state and the replies. */
  const answerLive = async (
    request: Request,
    owned: OwnedConversation<z.infer<typeof liveRequestSchema>>,
    signal: AbortSignal | undefined,
  ): Promise<Response> => {
    const { body, bot, conversationId, grant, tokens, owner } = owned;
    if (!live) throw new AskdareError('not_found');
    const info = await config.conversations.info(conversationId, signal);
    if (!ownsConversation(info, bot.id, grant)) throw conversationGone();
    const names = settingsOf(bot).names;
    if (body.text !== undefined) {
      const current = await live.status(bot, conversationId, signal);
      const { record } = current;
      if (current.unknown) {
        // A chat whose state is out of reach has no target to send to, until the person writes.
        throw new AskdareError('upstream_error', {
          message: 'Your message could not reach the team. Please try again.',
        });
      }
      if (!record || !isActive(record.state)) {
        throw liveChatEnded();
      }
      const text = body.text.trim();
      if (text.length === 0 || text.length > bot.limits.maxInputChars) {
        throw new AskdareError('invalid_input', {
          message: `Messages must be between 1 and ${bot.limits.maxInputChars} characters.`,
          key: 'error.messageLength',
          params: { max: bot.limits.maxInputChars },
        });
      }
      await live.write(
        bot,
        conversationId,
        { ...current, record },
        {
          text,
          subject: owner.key ?? owner.visitorId,
          clientIp: config.clientIp(request),
          check: checksInput(bot.guardrails)
            ? await liveCheck(request, bot, tokens, body.locale)
            : undefined,
        },
      );
    }
    // A read reuses the conversation read above (ADR-0054, decision 5). A message changed it.
    const { found, status } = await live.read(bot, conversationId, {
      after: body.after,
      signal,
      repair: true,
      ...(body.text === undefined ? { info } : {}),
    });
    return jsonResponse({
      // Out of reach, the chat is taken as going on: the bot is silent meanwhile.
      state: status.record?.state ?? (status.unknown ? 'live' : 'ended'),
      messages: found.messages.map((message) => personMessage(message, names)),
      ...(found.newest ? { after: found.newest } : {}),
    });
  };

  /**
   * `POST /live` (ADR-0044, decisions 4 and 6): the live state and the person's messages after
   * the cursor, and the visitor's message to the person. Only the resume token's conversation;
   * the target comes from the conversation's own notes, never from the request.
   */
  const readLive = async (request: Request): Promise<Response> => {
    const owned = await ownedConversation(request, liveRequestSchema, async (bot, visitorId) => {
      if (!bot.handoff?.live || !live) throw new AskdareError('not_found');
      await config.limits.checkLive(bot, { visitorId, clientIp: config.clientIp(request) });
    });
    // The server has the whole message: a visitor who left the page meanwhile, by a link say,
    // expects it to arrive, so nothing below stops with their request.
    const work = answerLive(
      request,
      owned,
      owned.body.text === undefined ? request.signal : undefined,
    );
    if (owned.body.text !== undefined) config.waitUntil?.(work.catch(() => undefined));
    return work;
  };

  /** `POST <basePath>/handoff/<name>`: the live channel's vendor, verified by `receive` only. */
  const receiveLive = async (request: Request): Promise<Response> => {
    if (!live?.channel) throw new AskdareError('not_found');
    return live.inbound(request, config.clientIp(request));
  };

  /**
   * "Talk to a person" (ADR-0030, decision 2): the steps of a handoff without a model call. A
   * handoff limit is a state the chat shows; only this endpoint's own burst limit answers 429.
   */
  const requestHandoff = async (request: Request): Promise<Response> => {
    const { body, bot, conversationId, grant, tokens, owner, identity, accepted } =
      await ownedConversation(
        request,
        handoffRequestSchema,
        async (bot, visitorId) => {
          if (!bot.handoff?.button) throw new AskdareError('not_found');
          await config.limits.checkHandoffRequest(bot, visitorId);
        },
        true,
      );
    const info = await config.conversations.info(conversationId, request.signal);
    if (!ownsConversation(info, bot.id, grant)) throw new AskdareError('not_found');
    // The visitor's language when the chat sends it (ADR-0056): for the check, the words, the
    // form and the report.
    const locale = body.locale ?? botLocale(bot);
    const acceptance = acceptanceOf(bot, grant.consent, accepted, owner.key);
    const result = await handoffs.fromVisitor(
      tokens,
      bot,
      visitorOf(owner, request, locale, grant.version ?? bot.version, identity, acceptance),
      conversationId,
      request.signal,
    );
    const resumeToken =
      result.consentNoted && acceptance
        ? await notedResumeToken(tokens, bot, grant, acceptance)
        : undefined;
    return jsonResponse({
      state: result.state,
      ...(result.form ? { form: result.form } : {}),
      ...handoffWordsOf(result),
      ...(resumeToken ? { resumeToken } : {}),
    });
  };

  /**
   * A form's submission (ADR-0031, decision 4). The handle names the form and the conversation;
   * it must belong to this session and to the conversation of the resume token. A refused value
   * is named by its field and an error key, never echoed.
   */
  const submitForm = async (request: Request): Promise<Response> => {
    const { body, bot, conversationId, tokens, owner, grant, accepted } = await ownedConversation(
      request,
      formRequestSchema,
      (bot, visitorId) =>
        config.limits.checkFormSubmission(bot, { visitorId, clientIp: config.clientIp(request) }),
      true,
    );
    const form = await tokens.verifyForm(body.form, bot.id);
    if (form.conversationId !== conversationId || !sameOwner(form, owner.visitorId, owner.key)) {
      throw new AskdareError('not_found');
    }
    const identity = keyed(await tokens.verifyAccess(bearerToken(request), bot.id)).identity;
    const info = await config.conversations.info(conversationId, request.signal);
    if (!ownsConversation(info, bot.id, grant)) throw new AskdareError('not_found');
    const acceptance = acceptanceOf(bot, grant.consent, accepted, owner.key);
    const result = await handoffs.submit(
      tokens,
      bot,
      // The version sealed when the form was shown, which is the conversation's.
      visitorOf(
        owner,
        request,
        form.locale,
        form.version ?? grant.version ?? bot.version,
        identity,
        acceptance,
      ),
      form,
      body.values,
    );
    switch (result.kind) {
      case 'sent': {
        const resumeToken =
          result.consentNoted && acceptance
            ? await notedResumeToken(tokens, bot, grant, acceptance)
            : undefined;
        return jsonResponse({
          state: 'sent',
          ...(result.handoff ? { handoff: result.handoff } : {}),
          ...(resumeToken ? { resumeToken } : {}),
        });
      }
      case 'invalid':
        return jsonResponse(
          {
            error: {
              code: 'invalid_input',
              message: 'Some fields need another look.',
              fields: result.fields,
            },
          },
          400,
        );
      case 'already_sent':
        return jsonResponse(
          {
            error: {
              code: 'invalid_input',
              message: 'This form was already sent.',
              key: 'error.form.sent',
            },
          },
          409,
        );
      case 'gone':
        throw new AskdareError('not_found');
    }
  };

  /**
   * Deletes a conversation whose ownership was checked: its admin records first, so a failure
   * leaves the conversation for a retry to find (ADR-0032, decision 4), then the conversation, then
   * its files, each where it lives (ADR-0037, decision 6).
   */
  const deleteOwned = async (conversationId: string, signal: AbortSignal): Promise<void> => {
    await adminWriter?.store.deleteConversation(conversationId, signal);
    const { fileIds } = await config.conversations.delete(conversationId, signal);
    await deleteAttachmentFiles(
      fileIds,
      { gateway: config.openaiFiles, files: config.files, onError: report },
      signal,
    );
  };

  const deleteConversation = async (request: Request): Promise<Response> => {
    const { bot, conversationId, grant } = await ownedConversation(request, conversationBody);
    // Not the request's signal: a visitor who leaves right after asking still gets it deleted.
    const signal = AbortSignal.timeout(DELETE_TIMEOUT_MS);
    // Someone else's conversation is answered like one already deleted, and left alone.
    if (ownsConversation(await config.conversations.info(conversationId, signal), bot.id, grant)) {
      await deleteOwned(conversationId, signal);
    }
    return new Response(null, { status: 204, headers: NO_STORE });
  };

  /**
   * `askdare doctor`: live checks of every bot with this server's key and config. Only for
   * callers that know CHAT_SECRET; one run at a time, since each makes a few OpenAI requests.
   */
  let doctorRunning = false;

  /** `askdare doctor`'s checks of `admin.console.live` (ADR-0055), shown with every bot's. */
  const consoleChecks = (placesNow: LivePlaces): DoctorCheck[] => {
    const channel = config.liveChannel;
    // Only a chat both places answer has a thread for the console's replies.
    const both = config.bots.some((bot) => {
      const place = placesNow(bot);
      return place?.channel === true && place.console;
    });
    return [
      ...(channel && both && typeof channel.post !== 'function'
        ? [
            {
              status: 'warn' as const,
              title: `The live channel "${channel.name}" has no post(), so its threads won't show the console's replies.`,
              fix: "Update the channel's package, or answer each bot's chats in one place with handoff.live.answerIn.",
            },
          ]
        : []),
      ...consoleWarnings,
      // The list and who takes chats would differ from one instance to the next.
      ...(!config.development && adminStore?.name === 'memory'
        ? [
            {
              status: 'fail' as const,
              title:
                'admin.console.live keeps its list of live chats, and who takes them, in the memory admin store, and every instance has its own.',
              fix: 'Use postgresAdminStore() from @boldare/askdare-postgres, or upstashAdminStore() from @boldare/askdare-upstash.',
            },
          ]
        : []),
    ];
  };

  const runDoctor = async (request: Request): Promise<Response> => {
    await (await config.tokens()).verifyDoctor(bearerToken(request));
    return jsonResponse(await doctorReport(), 200, NO_STORE);
  };

  const settingsStore = settingsOptions ? adminStore?.liveSettings : undefined;
  /**
   * `askdare doctor`'s own read of the console's settings (ADR-0057), once per run, for the bots
   * it checks: the records, or the class name of the error that stopped the read.
   */
  const doctorSettings = async (
    only: ((botId: string) => boolean) | undefined,
  ): Promise<
    | {
        readonly records: ReadonlyMap<string, AdminLiveSettingsRecord>;
        readonly error?: string;
      }
    | undefined
  > => {
    if (!settingsStore) return undefined;
    const ids = config.bots
      .filter((bot) => bot.handoff?.live && (only?.(bot.id) ?? true))
      .map((bot) => bot.id);
    const controller = new AbortController();
    const answer = await settleWithin(DOCTOR_STORE_TIMEOUT_MS, () =>
      readLiveSettings(settingsStore, ids, controller.signal),
    );
    controller.abort();
    if (!answer.ok) return { records: new Map(), error: hookError(answer.error) };
    return { records: new Map(answer.value.map((record) => [record.bot, record])) };
  };

  /** Doctor's checks of a bot's live chat settings in the console (ADR-0057): names only. */
  const settingsChecks = (bot: Bot, record: AdminLiveSettingsRecord | undefined): DoctorCheck[] => {
    if (!settingsOptions || !bot.handoff?.live) return [];
    const invalid: string[] = [];
    overlayLiveSettings(bot, record, settingsOptions.fields, placeSetup, (field) =>
      invalid.push(field),
    );
    const overridden = settingsOptions.fields.filter(
      (field) =>
        record !== undefined &&
        Object.hasOwn(record.fields, field) &&
        Object.hasOwn(record.fields[field] ?? {}, 'value') &&
        !invalid.includes(field),
    );
    return [
      {
        status: 'ok',
        title:
          overridden.length > 0
            ? `The admin console overrides these live chat settings of the bot: ${overridden.join(', ')}.`
            : "The admin console overrides none of the bot's live chat settings.",
      },
      ...invalid.map(
        (field): DoctorCheck => ({
          status: 'warn',
          title: `The live chat setting "${field}" that the admin console saved for the bot no longer passes its check, so the code's value applies.`,
          fix: `Save a new value for "${field}" in the admin console, or use the code's value there.`,
        }),
      ),
    ];
  };

  /**
   * Doctor's checks of `handoff.live.join` (ADR-0055, decision 8), by the options' names. `offered`
   * says whether the console answers the bot's live chats now and they are on.
   */
  const joinChecks = (bot: Bot, offered: boolean): DoctorCheck[] => {
    const join = bot.handoff?.live?.join;
    if (!join) return [];
    const where =
      "Colleagues who may answer the bot's live chats can join its conversations from the admin console's review (handoff.live.join).";
    const looks =
      join.checkSeconds === false
        ? " The visitor's chat never looks for a person who joined (checkSeconds: false): it learns of them with the visitor's next message or a reload."
        : ` The visitor's chat looks for a person who joined every ${join.checkSeconds} seconds, for 10 minutes after the last message.`;
    return [
      offered
        ? { status: 'ok', title: `${where}${looks}` }
        : {
            status: 'warn',
            title:
              "handoff.live.join is on, but the admin console doesn't answer the bot's live chats now, or they are off, so its review offers no Join chat.",
            fix: "In the admin console's live chat settings, turn live chat on for the bot and let the console answer it. Or remove handoff.live.join.",
          },
      ...(join.notice
        ? []
        : [
            {
              status: 'warn' as const,
              title:
                "handoff.live.join.notice is false, so the AI notice doesn't tell visitors that people from the team can read the chat and join it.",
              fix: 'Tell visitors in your own words, before they write, that people from your team can read the chat and join it.',
            },
          ]),
      ...(join.notice && bot.widget.disclosure === false
        ? [
            {
              status: 'warn' as const,
              title:
                'handoff.live.join.notice is on, but widget.disclosure is false, so the sentence that the team can read the chat and join it has no place to show.',
              fix: 'Turn widget.disclosure on, or tell visitors in your own words and set handoff.live.join.notice to false.',
            },
          ]
        : []),
    ];
  };

  /**
   * The checks behind `askdare doctor` and the console's doctor. `onProgress` hears the store
   * checks, then each bot's own checks as they finish, so the console can show them while it runs.
   * `only` keeps the bots of a console user's scope (ADR-0034, decision 3).
   */
  const doctorReport = async (
    onProgress?: (event: DoctorProgress) => void,
    only?: (botId: string) => boolean,
  ): Promise<DoctorReport> => {
    // The kill switch stops it too, and the shared store bounds runs across instances.
    await config.limits.checkDoctor();
    if (doctorRunning) throw new AskdareError('rate_limited', { retryAfterMs: 5_000 });
    doctorRunning = true;
    try {
      // The conversation store is shared by every bot, so its checks run once.
      const storeChecks: DoctorCheck[] = config.conversations.diagnose
        ? [
            ...(await config.conversations
              .diagnose(AbortSignal.timeout(DOCTOR_STORE_TIMEOUT_MS))
              .catch((): DoctorCheck[] => [
                {
                  status: 'fail',
                  title: `The conversation store "${config.conversations.name}" could not be checked.`,
                },
              ])),
          ]
        : [];
      // So is the admin store, with the retention it should keep (ADR-0032, decision 4).
      if (adminWriter && config.admin) {
        storeChecks.push(
          ...(await adminStoreChecks(
            adminWriter,
            config.admin.retentionDays,
            AbortSignal.timeout(DOCTOR_STORE_TIMEOUT_MS),
          )),
        );
      }
      // The console's live chat settings, read once for this run (ADR-0057). Without a read, the
      // values this instance has.
      const stored = await doctorSettings(only);
      if (stored?.error !== undefined) {
        storeChecks.push({
          status: 'warn',
          title: `The admin store could not read the live chat settings of the console (${stored.error}), so the bots follow the values read before, or the code's.`,
          fix: 'Check the admin store, and that its schema is up to date.',
        });
      }
      const settingsNow = (bot: Bot): EffectiveLiveSettings =>
        stored && stored.error === undefined && settingsOptions
          ? overlayLiveSettings(bot, stored.records.get(bot.id), settingsOptions.fields, placeSetup)
          : settingsOf(bot);
      const placesNow = livePlaces(
        { liveChannel: config.liveChannel !== undefined, consoleLive: consoleLive !== undefined },
        (bot) => settingsNow(bot).answerIn,
      );
      // And what live chat from the admin console needs of them (ADR-0055).
      if (consoleLive) storeChecks.push(...consoleChecks(placesNow));
      // And the file store: its checks, and no test upload to OpenAI (ADR-0037, decision 9).
      if (config.files) storeChecks.push(...(await fileStoreChecks(config.files)));
      // Every bot can resume, so the turn log's warning goes with the stores' (ADR-0027).
      if (!config.development && config.resume && !config.resume.shared) {
        storeChecks.push({
          status: 'warn',
          title: 'Resuming an answer works only on the instance that streamed it.',
          fix: 'Set resume.log, such as upstashTurnLog() from @boldare/askdare-upstash.',
        });
      }
      onProgress?.({ type: 'stores', checks: storeChecks });
      // The transport is shared too, but it is only the bots' whose requests it gets.
      const usesTransport = (bot: Bot): boolean =>
        bot.handoff !== undefined && !bot.handoff.live && (only?.(bot.id) ?? true);
      const transportChecks = config.bots.some(usesTransport)
        ? await handoffChecks(config.onHandoff)
        : [];
      // So is the notice of the bots the console answers, often the same transport: each bot's
      // notice follows its place (ADR-0057), and each transport is checked once.
      const servedByConsole = (bot: Bot): boolean =>
        consoleLive !== undefined && placesNow(bot)?.console === true && (only?.(bot.id) ?? true);
      const noticeOf = (bot: Bot): HandoffTransport | undefined => {
        const place = placesNow(bot);
        return consoleLive && place
          ? consoleLiveFor(consoleLive, place, config.onHandoff).notice
          : undefined;
      };
      const noticeChecks = new Map<HandoffTransport, DoctorCheck[]>();
      for (const bot of config.bots) {
        const notice = noticeOf(bot);
        if (!servedByConsole(bot) || !notice || noticeChecks.has(notice)) continue;
        noticeChecks.set(
          notice,
          notice === config.onHandoff && config.bots.some(usesTransport)
            ? transportChecks
            : await handoffChecks(notice),
        );
      }
      const checksOfNotice = (bot: Bot): DoctorCheck[] => {
        const notice = servedByConsole(bot) ? noticeOf(bot) : undefined;
        return notice ? (noticeChecks.get(notice) ?? []) : [];
      };
      /** Where the bot's live chats are answered, as `doctor` says it. */
      const liveTitle = (bot: Bot): string => {
        const place = placesNow(bot);
        const channel = config.liveChannel?.name;
        // Where to change it: the console's saved value wins over the code's (ADR-0057).
        const saved = settingsNow(bot).answerIn !== codeLiveSettings(bot).answerIn;
        const option = saved
          ? 'the setting "answerIn" saved in the admin console'
          : 'handoff.live.answerIn';
        if (place?.channel && place.console) {
          return `Live chat is on, answered through the live channel "${channel}" and the admin console.`;
        }
        if (place?.console) {
          return config.liveChannel
            ? `Live chat is on, answered from the admin console only: ${option} is 'console', so nothing reaches the live channel "${channel}".`
            : 'Live chat is on, answered from the admin console.';
        }
        return consoleLive
          ? `Live chat is on, through the live channel "${channel}" only: ${option} is 'channel', so the admin console doesn't list or answer its chats.`
          : `Live chat is on, through the live channel "${channel}".`;
      };
      const bots: DoctorReport['bots'][number][] = [];
      for (const bot of config.bots) {
        if (only && !only(bot.id)) continue;
        // One bot at a time: each may get its own provider and key.
        let gateway: ModelGateway | undefined;
        let unavailable: DoctorCheck = MISSING_OPENAI_KEY;
        try {
          gateway = await config.gateway(bot);
        } catch (error) {
          if (error instanceof GatewayUnavailableError) unavailable = error.check;
        }
        const checks = gateway
          ? await gateway.diagnose({
              model: bot.model,
              modelSettings: bot.modelSettings,
              maxOutputTokens: bot.limits.maxOutputTokens,
              vectorStoreId: bot.knowledge?.vectorStoreId,
              knowledgeIndex: bot.knowledge?.index,
              transcriptionModel: bot.voice?.model,
              attachments: bot.attachments !== undefined && !config.files,
              webSearch: bot.webSearch !== undefined,
            })
          : [unavailable];
        // The handler refuses to start without them, so these only confirm the setup.
        const setupChecks: DoctorCheck[] = [
          ...(bot.attachments && config.files
            ? [
                {
                  status: 'ok' as const,
                  title: `Attachments go to your file store, up to ${bot.attachments.maxPerConversation} per conversation; nothing is kept at OpenAI Files.`,
                },
              ]
            : []),
          ...(bot.handoff
            ? [
                {
                  status: 'ok' as const,
                  title: bot.handoff.live
                    ? liveTitle(bot)
                    : config.onHandoff
                      ? 'Handoff is on, and onHandoff receives the requests.'
                      : `Handoff is on, and the live channel "${config.liveChannel?.name}" receives the requests.`,
                },
              ]
            : []),
          ...(stored && stored.error === undefined
            ? settingsChecks(bot, stored.records.get(bot.id))
            : []),
          ...joinChecks(bot, placesNow(bot)?.console === true && settingsNow(bot).enabled),
          ...messageFormChecks(bot),
          ...consentChecks(bot),
          ...(usesTransport(bot) ? transportChecks : []),
          ...checksOfNotice(bot),
          ...(offersForms(bot)
            ? [
                {
                  status: 'ok' as const,
                  title: 'Forms are offered to the model, and onLead receives them.',
                },
              ]
            : []),
        ];
        // Every version's instructions, resolved here, where the functions are (ADR-0039).
        const versions = versionChecks(bot);
        // The tools' own checks, such as an MCP server's (ADR-0038, decision 1).
        const room =
          DOCTOR_BOT_CHECKS -
          checks.length -
          versions.length -
          setupChecks.length -
          storeChecks.length;
        const tools = await toolChecks(bot, AbortSignal.timeout(DOCTOR_STORE_TIMEOUT_MS), room);
        onProgress?.({
          type: 'bot',
          id: bot.id,
          checks: [...checks, ...versions, ...setupChecks, ...tools],
        });
        bots.push({
          id: bot.id,
          checks: [...checks, ...versions, ...setupChecks, ...tools, ...storeChecks],
          turnTimeoutMs: bot.limits.turnTimeoutMs,
          disclosure: bot.widget.disclosure !== false,
          marking: bot.transparency.marking,
          selfDisclosure: bot.transparency.selfDisclosure,
          ...(bot.consent ? { consentRecord: bot.consent.record } : {}),
          ...(bot.embedPath === undefined
            ? {}
            : {
                embed: {
                  path: bot.embedPath,
                  allowedOrigins: bot.security.allowedOrigins,
                  voice: bot.voice !== undefined,
                },
              }),
        });
      }
      return {
        development: config.development === true,
        sharedLimits: config.sharedLimits === true,
        gallery: config.gallery === true,
        bots,
      };
    } finally {
      doctorRunning = false;
    }
  };

  // What the console's API answers live chats with (ADR-0055), only with `admin.console.live`.
  const consoleLiveApi: ConsoleLive | undefined =
    seat && live && consoleChats
      ? {
          options: seat.options,
          chats: consoleChats,
          // Also the bots with `answerIn: 'channel'`, so a console chat opened before a change
          // stays answerable. `live.ts` refuses the chats that opened in the channel only.
          bots: config.bots.filter((bot) => bot.handoff?.live).map((bot) => bot.id),
          reply: live.reply,
          end: live.endChat,
          join: live.join,
          canJoin: live.canJoin,
          status: live.status,
          overdue: overdueChats({
            live,
            conversations: config.conversations,
            bots,
            list: seat.list,
            onError: report,
            timeouts: settingsOf,
          }),
        }
      : undefined;
  // The playground opens no chat, so it asks the bot's own `available` only, never the desk.
  const playgroundAvailability = createAvailability({ onError: report });

  // Off by default: without `admin.console`, its paths answer 404 like any unknown path.
  const consoleOptions = config.admin?.console;
  const adminConsole =
    config.admin && consoleOptions
      ? createAdminConsole({
          config,
          admin: config.admin,
          console: consoleOptions,
          findBot,
          report,
          doctor: doctorReport,
          deleteConversation: deleteOwned,
          live: consoleLiveApi,
          liveSettings:
            consoleLiveApi && settingsOptions && settingsStore
              ? {
                  options: settingsOptions,
                  store: settingsStore,
                  setup: placeSetup,
                  apply: (record) => liveSettings.apply(record),
                }
              : undefined,
          // The playground's handoffs reach a preview instead of the app's hooks, and count as
          // the console's (ADR-0032, "As built").
          playgroundHandoffs: (preview) =>
            createHandoffs({
              ...handoffSetup,
              // Never a live chat: the playground's requests reach the preview only.
              onHandoff:
                config.onHandoff || config.liveChannel || consoleLive ? preview : undefined,
              live: undefined,
              console: undefined,
              // The code's words and availability: the console's live chat settings don't apply.
              settings: undefined,
              availability: playgroundAvailability,
              onLead: undefined,
              source: 'console',
            }),
        })
      : undefined;

  // Off by default, like the console: without `eval`, `/eval` answers 404 (ADR-0035).
  const evalRoute = config.eval
    ? createEvalRoute({ config, options: config.eval, report, deleteConversation: deleteOwned })
    : undefined;

  const route = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(`${config.basePath}/`)) throw new AskdareError('not_found');
    const path = pathname.slice(config.basePath.length);
    const method = request.method.toUpperCase();
    // The console's settings, at most 30 seconds old (ADR-0057). Files read none of them.
    if (!(method === 'GET' && STATIC_PATH.test(path))) await liveSettings.refresh();
    if (adminConsole && (path === '/admin' || path.startsWith('/admin/'))) {
      return adminConsole(request, path.slice('/admin'.length), method);
    }

    if (method === 'GET') {
      const query = new URL(request.url).searchParams;
      if (path === '/widget.js') return serveLoader(query);
      const embed = /^\/embed\/([a-z0-9-]{1,48})$/.exec(path);
      if (embed?.[1]) return serveEmbed(embed[1], query, request);
      const botConfig = /^\/config\/([a-z0-9-]{1,48})$/.exec(path);
      if (botConfig?.[1]) return serveConfig(botConfig[1], query, request);
      const theme = /^\/theme\/([a-z0-9-]{1,48})\.css$/.exec(path);
      if (theme?.[1]) return serveTheme(theme[1], query, request);
      const asset = /^\/assets\/([a-zA-Z0-9.-]{1,80})$/.exec(path);
      if (asset?.[1]) return serveAsset(asset[1]);
    } else if (method === 'POST') {
      if (path === '/session') return createSession(request);
      if (path === '/messages') return sendMessage(request);
      if (path === '/history') return readHistory(request);
      if (path === '/resume') return resumeAnswer(request);
      if (path === '/feedback') return submitFeedback(request);
      if (path === '/handoff') return requestHandoff(request);
      if (path === '/live') return readLive(request);
      if (live?.channel && path === `/handoff/${live.channel.name}`) return receiveLive(request);
      if (path === '/forms') return submitForm(request);
      if (path === '/attachments') return uploadAttachment(request);
      if (path === '/transcriptions') return transcribe(request);
      if (path === '/doctor') return runDoctor(request);
      if (path === '/eval' && evalRoute) return evalRoute(request, (id) => bots.get(id));
    } else if (method === 'DELETE') {
      if (path === '/conversation') return deleteConversation(request);
    }
    throw new AskdareError('not_found');
  };

  return async (request) => {
    try {
      return await route(request);
    } catch (error) {
      const failure = toAskdareError(error);
      if (failure.status >= 500 && !clientLeft(request, error)) report(failure);
      return errorResponse(failure, config.explain?.(failure));
    }
  };
}
