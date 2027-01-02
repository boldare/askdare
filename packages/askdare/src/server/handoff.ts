/**
 * Handoff to a person (ADR-0030) and forms with leads (ADR-0031) on the server: the steps of a
 * handoff for both triggers, the form handles, and a form's submission. Values pass from the
 * request to `onLead` or `onHandoff` and are gone; nothing here logs them, and a hook's failure is
 * reported by its error's class name only, since its message may quote them.
 */
import type { AdminHandoffState, AdminSource } from '../admin/port';
import type { Bot } from '../bot/define-bot';
import { consentNote } from '../conversations/consent-notes';
import {
  formSentNote,
  formShownNote,
  formValuesItem,
  handoffNote,
  liveStateNote,
} from '../conversations/handoff-notes';
import type { FormOrigin } from '../conversations/history';
import type { ConversationStore, StoredItem } from '../conversations/port';
import type { HistoryPage, HistoryPosition } from '../conversations/provider-history';
import { AskdareError } from '../errors';
import type { FormFieldSpec } from '../forms/define-form';
import { resolveFormText } from '../forms/form-text';
import type { ChatLeadReport } from '../forms/lead-report';
import { validateForm } from '../forms/validate';
import type { TurnHandoff } from '../gateway';
import type { LiveEarlierMessage } from '../handoff/live';
import {
  type ChatHandoffReport,
  HANDOFF_DEADLINE_MS,
  type HandoffTransport,
} from '../handoff/report';
import type { Limits } from '../limits/limits';
import type { FormPurpose } from '../protocol/forms';
import {
  type HandoffForm,
  type HandoffState,
  type HandoffWords,
  handoffWordsOf,
} from '../protocol/handoff';
import type { VisitorIdentity } from '../security/identity';
import type { FormGrant, ResumeConsent, TokenService } from '../security/tokens';
import { handoffArguments } from '../tools/handoff';
import type { AdminWriter } from './admin-records';
import {
  AVAILABILITY_TIMEOUT_MS,
  type Availability,
  type AvailabilityCheck,
  createAvailability,
  settleWithin,
} from './availability';
import { consentRecord } from './consent';
import {
  consoleLiveFor,
  consoleTarget,
  type LiveConsole,
  type LivePlaces,
  livePlaces,
} from './console-live';
import { earlierConversation, type OpenRead, type TranscriptPage } from './earlier-conversation';
import { handoffWords } from './handoff-words';
import { isActive, type LiveChats } from './live';
import { codeLiveSettings, type EffectiveLiveSettings } from './live-settings';
import { hookError } from './stream-turn';

/** What a transcript in a handoff report holds at most (ADR-0030, decision 4). */
const TRANSCRIPT_MESSAGES = 50;
const TRANSCRIPT_BYTES = 64 * 1024;

type FinalState = Exclude<HandoffState, 'requested'>;
type Reason = ChatHandoffReport['reason'];

/** Who a handoff or a form is for: the session's visitor, as the handler verified them. */
export interface HandoffVisitor {
  readonly visitorId: string;
  /** The signed-in user's key (ADR-0009), which the conversation may be bound to. */
  readonly key: string | undefined;
  readonly identity: VisitorIdentity | undefined;
  readonly locale: string;
  readonly clientIp: string;
  /**
   * The conversation's prompt version (ADR-0039), from its grant: sealed into the forms shown in
   * it, and named by the handoff and lead reports and counts.
   */
  readonly version: string;
  /**
   * The request's acceptance and whether its note is stored, for a bot with `consent` (ADR-0050).
   * A form and the visitor's handoff store the note first when it is due. The reports carry it.
   */
  readonly consent?: ResumeConsent | undefined;
}

export interface HandoffsConfig {
  readonly limits: Limits;
  readonly conversations: ConversationStore;
  readonly onHandoff?: ((report: ChatHandoffReport) => void | Promise<void>) | undefined;
  readonly onLead?: ((report: ChatLeadReport) => void | Promise<void>) | undefined;
  readonly onError: (error: AskdareError) => void;
  readonly waitUntil?: ((work: Promise<unknown>) => void) | undefined;
  readonly admin?: AdminWriter | undefined;
  /** Where the admin store's counts say they came from: `console` for the playground's. */
  readonly source?: AdminSource | undefined;
  /**
   * Live chats (ADR-0044) for bots with `handoff.live`, and the live channel's one-way post for
   * other bots when there is no `onHandoff`.
   */
  readonly live?: LiveChats | undefined;
  /**
   * `admin.console.live` (ADR-0055). A bot whose place has the console is then console-served:
   * the report of a request that opens a chat carries `live`, the notice hears of the chat, a chat
   * opens for the console when no channel can take it and someone is there, and the list gets its
   * entry.
   */
  readonly console?: LiveConsole | undefined;
  /**
   * Where each bot's new live chats open (ADR-0057). Default: wherever the app has set something
   * up, for every bot.
   */
  readonly place?: LivePlaces | undefined;
  /**
   * A bot's effective live chat settings (ADR-0057): the words while nobody is available, and
   * whether its live chat is on. Default: the code's.
   */
  readonly settings?: ((bot: Bot) => EffectiveLiveSettings) | undefined;
  /**
   * The bot's input checks for a text the visitor sent in a form (ADR-0022, amended): what the
   * model may read instead, or a throw when they blocked it. Reports its own failures.
   */
  readonly checkInput: (bot: Bot, visitor: HandoffVisitor, text: string) => Promise<string>;
  /**
   * The visible messages of the conversation's latest history page, or of the page older than
   * `before`, for `content: 'transcript'` and `handoff.live.wholeConversation`.
   */
  readonly transcript: (
    bot: Bot,
    conversationId: string,
    options?: {
      readonly before?: HistoryPosition | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ) => Promise<TranscriptPage>;
  /**
   * Whether a person is available (ADR-0056): the one function that asks `handoff.available`.
   * Default: one of `createAvailability` that reports to `onError`.
   */
  readonly availability?: Availability | undefined;
  /**
   * The conversation's latest history page, as `POST /history` reads it, where the visitor's
   * button looks for a handoff form still open (ADR-0056, decision 2). Without it, the button
   * always takes the steps of a handoff. `signal` is the request's.
   */
  readonly latestPage?:
    | ((bot: Bot, conversationId: string, signal?: AbortSignal) => Promise<HistoryPage>)
    | undefined;
}

/**
 * The answer of a form's submission, before it becomes a response. `consentNoted` says that it
 * stored the note of the visitor's acceptance (ADR-0050).
 */
export type FormSubmission =
  | {
      readonly kind: 'sent';
      readonly handoff?: FinalState | undefined;
      readonly consentNoted?: true | undefined;
    }
  | { readonly kind: 'invalid'; readonly fields: Readonly<Record<string, string>> }
  | { readonly kind: 'already_sent' }
  | { readonly kind: 'gone' };

interface Start {
  readonly trigger: 'model' | 'visitor';
  readonly reason: Reason;
  readonly summary?: string | undefined;
  readonly callId: string;
}

/** Runs `work` with a deadline; false when it threw or ran out of time. */
async function within(
  deadlineMs: number,
  work: () => unknown,
  onFailure: (error: unknown) => void,
): Promise<boolean> {
  const result = await settleWithin(deadlineMs, work);
  if (!result.ok) onFailure(result.error);
  return result.ok;
}

/**
 * The last messages that fit the report's caps, oldest first. The oldest are cut first. Authors
 * stay for a live chat's earlier messages and never reach the report.
 */
export function capTranscript(messages: readonly LiveEarlierMessage[]): LiveEarlierMessage[] {
  const kept: LiveEarlierMessage[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const message of messages.toReversed()) {
    if (kept.length >= TRANSCRIPT_MESSAGES) break;
    bytes += encoder.encode(message.text).byteLength;
    if (bytes > TRANSCRIPT_BYTES) break;
    kept.push({
      role: message.role,
      text: message.text,
      ...(message.author === 'person' ? { author: message.author } : {}),
    });
  }
  return kept.reverse();
}

/** A form's `toModel` values as `label: value` lines, in the visitor's language. */
function toModelLines(
  fields: readonly FormFieldSpec[],
  values: Readonly<Record<string, string | boolean>>,
  locale: string,
): [string, string][] {
  return fields.flatMap((field): [string, string][] => {
    const value = values[field.name];
    if (!field.toModel || value === undefined || value === '') return [];
    const text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : value;
    return [[resolveFormText(field.label, locale), text]];
  });
}

/**
 * A live chat opened (ADR-0044): its target and when, for the `waiting` note, and its report with
 * what the report's read kept, for the earlier messages. `email` says whether the request carried
 * an email, for what follows a missed chat (ADR-0056, decision 4). `channelOnly` says that it
 * opened with `handoff.live.answerIn: 'channel'` (ADR-0057).
 */
interface OpenedChat {
  readonly target: string;
  readonly at: number;
  readonly report: ChatHandoffReport;
  readonly read: OpenRead | undefined;
  readonly email: boolean;
  readonly channelOnly: boolean;
}

/**
 * With the request's facts for a bot with `handoff.unavailable.afterMissed`, and only then. With
 * the place line only for a chat of `'channel'`, so the notes of other chats stay as they were.
 */
const waitingNote = (bot: Bot, chat: OpenedChat): StoredItem =>
  liveStateNote(
    'waiting',
    chat.at,
    chat.target,
    bot.handoff?.unavailable?.afterMissed
      ? {
          id: chat.report.id,
          locale: chat.report.locale,
          reason: chat.report.reason,
          trigger: chat.report.trigger,
          email: chat.email,
        }
      : undefined,
    chat.channelOnly,
  );

/** Whether a sent form holds an email: a field of type `email` that isn't empty. */
const formEmail = (
  fields: readonly FormFieldSpec[],
  values: Readonly<Record<string, string | boolean>>,
): boolean =>
  fields.some((field) => {
    const value = values[field.name];
    return field.type === 'email' && typeof value === 'string' && value !== '';
  });

/** With the site's words when nobody was available (ADR-0056). */
type HandoffResult = {
  readonly state: HandoffState;
  readonly form?: HandoffForm | undefined;
  readonly live?: OpenedChat | undefined;
} & HandoffWords;

/** A handoff's report, and what its single read of the latest history page kept. */
interface MadeReport {
  readonly report: ChatHandoffReport;
  readonly read: OpenRead | undefined;
}

/** A turn's handoff, and what to note once the turn's own items are stored. */
export type TurnHandoffWithNotes = TurnHandoff & {
  /**
   * Appends a live chat's `waiting` note after the turn (ADR-0044): during it, the note would land
   * between the model's call and its output, or while OpenAI holds the conversation.
   */
  readonly afterTurn: () => Promise<void>;
};

export interface Handoffs {
  /**
   * What a turn needs to run the model's `handoff` calls; undefined when the model can't. With
   * `check`, the one beside the turn, a bot with `handoff.unavailable.hide: true` hides the tool
   * once it says nobody is available (ADR-0056).
   */
  forTurn(
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    check?: AvailabilityCheck,
  ): Promise<TurnHandoffWithNotes | undefined>;
  /** Issues the handle of a form the model showed. */
  showForm(
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    name: string,
    callId: string,
  ): Promise<{ readonly handle: string }>;
  /**
   * The visitor's "Talk to a person" (`POST /handoff`): the same steps with `visitor_asked`,
   * recorded in the conversation as notes, since no model call holds them. A handoff form still
   * open and unsent on the latest history page is answered instead, with a fresh handle: nothing
   * is asked, counted or noted (ADR-0056, decision 2). `signal`, the request's, stops that read
   * once the visitor is gone. `consentNoted` says that it stored the note of the visitor's
   * acceptance first (ADR-0050).
   */
  fromVisitor(
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    signal?: AbortSignal,
  ): Promise<HandoffResult & { readonly consentNoted?: true | undefined }>;
  /** A fresh handle for a form that is still open after a reload; undefined when it can't be. */
  reissue(
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    form: { readonly callId: string; readonly name: string; readonly purpose: FormPurpose },
    origin: FormOrigin['handoff'],
  ): Promise<string | undefined>;
  /**
   * A form's submission (ADR-0031, decision 4), after the handler checked the session, the
   * handle and the limits: validation, the one-time claim, then `onLead` or the handoff.
   */
  submit(
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    grant: FormGrant,
    values: unknown,
  ): Promise<FormSubmission>;
}

export function createHandoffs(config: HandoffsConfig): Handoffs {
  const reportHook = (name: string, error: unknown): void => {
    // The class name only: a transport's or a CRM's message can quote what it was sending.
    config.onError(
      new AskdareError('internal_error', {
        message: `The ${name} hook failed: ${hookError(error)}.`,
      }),
    );
  };

  const countSource = config.source ?? 'chat';

  /**
   * The live chat's state while a person is asked or writing; undefined otherwise. A chat whose
   * state is out of a scan's reach may be going on, so it counts as `live` (fail closed).
   */
  const liveState = async (
    bot: Bot,
    conversationId: string,
  ): Promise<'waiting' | 'live' | undefined> => {
    if (!bot.handoff?.live || !config.live) return undefined;
    const { record, unknown } = await config.live.status(bot, conversationId);
    if (unknown) return 'live';
    return record && isActive(record.state) ? record.state : undefined;
  };

  /** Whether `holding` holds the conversation for this bot. */
  const holds = (bot: Bot): boolean => bot.handoff?.live !== undefined && config.live !== undefined;

  /**
   * Runs `work` holding the conversation, as a turn of a bot with live chat does (ADR-0044): a
   * chat the button or the form opens is noted before any turn can append, and none opens while
   * a turn runs. Throws `rate_limited` while a turn holds it; the visitor asks again after it.
   */
  const holding = async <T>(bot: Bot, conversationId: string, work: () => Promise<T>) => {
    if (!holds(bot)) return work();
    const release = await config.limits.lockConversation(bot, conversationId);
    try {
      return await work();
    } finally {
      await release().catch((error: unknown) => {
        console.error(`[askdare] could not release the conversation: ${hookError(error)}`);
      });
    }
  };

  const subjectOf = (visitor: HandoffVisitor): string =>
    visitor.identity ? `user:${visitor.identity.id}` : visitor.visitorId;

  /**
   * The `toModel` lines the model may read: text the visitor typed goes through the bot's input
   * checks first, and a value they block, or can't check in time, is left out. The form itself
   * still arrives, whole.
   */
  const checkedLines = async (
    bot: Bot,
    visitor: HandoffVisitor,
    fields: readonly FormFieldSpec[],
    values: Readonly<Record<string, string | boolean>>,
  ): Promise<[string, string][]> => {
    const { onInput, moderation } = bot.guardrails;
    const lines = await Promise.all(
      fields.map(async (field): Promise<[string, string][]> => {
        const [line] = toModelLines([field], values, visitor.locale);
        if (!line) return [];
        // The bot's author wrote a choice's values and the "yes" of a box.
        const typed = typeof values[field.name] === 'string' && field.type !== 'select';
        if (!typed || !(onInput || moderation?.input)) return [line];
        try {
          return [[line[0], await config.checkInput(bot, visitor, line[1])]];
        } catch {
          return [];
        }
      }),
    );
    return lines.flat();
  };

  /** The handoff's ID: the same for every retry of one handoff, from the call it came from. */
  const handoffId = async (tokens: TokenService, conversationId: string, callId: string) =>
    `ho_${(await tokens.pseudonym(`handoff:${conversationId}:${callId}`)).slice(0, 32)}`;

  const count = (bot: Bot, visitor: HandoffVisitor, final: FinalState): void => {
    const writer = config.admin;
    // A live chat counts once, as delivered, when it reaches `waiting` (ADR-0044, decision 11).
    const state: AdminHandoffState | undefined =
      final === 'waiting'
        ? 'sent'
        : final === 'live' || final === 'ended' || final === 'missed'
          ? undefined
          : final;
    if (!writer || !state) return;
    const work = writer.count({
      kind: 'handoff',
      bot: bot.id,
      version: visitor.version,
      at: Date.now(),
      source: countSource,
      state,
    });
    config.waitUntil?.(work);
  };

  /** Best effort: a note that fails loses the state after a reload, never the handoff. */
  const note = async (conversationId: string, items: readonly StoredItem[]): Promise<void> => {
    try {
      await config.conversations.append(conversationId, items);
    } catch (error) {
      console.error(
        `[askdare] could not note the handoff or form in the conversation: ${hookError(error)}`,
      );
    }
  };

  /** Notes that must land, in 4 attempts: whether they did. `what` names them in the log. */
  const appendRetried = async (
    conversationId: string,
    items: readonly StoredItem[],
    what: string,
  ): Promise<boolean> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await config.conversations.append(conversationId, items);
        return true;
      } catch (error) {
        if (attempt >= 3) {
          console.error(`[askdare] could not note ${what}: ${hookError(error)}`);
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
      }
    }
  };

  /** A live chat's first note: without it, nobody's replies reach the visitor. Whether it landed. */
  const noteLive = (conversationId: string, items: readonly StoredItem[]): Promise<boolean> =>
    appendRetried(conversationId, items, 'the live chat');

  /**
   * Stores the note of the visitor's acceptance when it is due (ADR-0050, decision 4): for a bot
   * that records, and an acceptance not noted yet. Whether it stored one. Unlike the notes above,
   * it lands before anything else is stored or delivered, or the request fails. Retried as a live
   * chat's note is, while the conversation is held: by the caller when `held`, here otherwise.
   * Throws `rate_limited` while a turn holds the conversation, and `upstream_error` when the note
   * can't be stored.
   */
  const noteConsent = async (
    bot: Bot,
    conversationId: string,
    visitor: HandoffVisitor,
    held: boolean,
  ): Promise<boolean> => {
    const grant = visitor.consent;
    if (!bot.consent?.record || !grant || grant.noted) return false;
    const store = async (): Promise<void> => {
      if (!(await appendRetried(conversationId, [consentNote(grant)], "the visitor's consent"))) {
        throw new AskdareError('upstream_error');
      }
    };
    if (held) {
      await store();
      return true;
    }
    const release = await config.limits.lockConversation(bot, conversationId);
    try {
      await store();
    } finally {
      await release().catch((error: unknown) => {
        console.error(`[askdare] could not release the conversation: ${hookError(error)}`);
      });
    }
    return true;
  };

  /**
   * The conversation before the request, to a noted chat's thread (ADR-0044, as built in 0.10-l2):
   * in the background, after the `waiting` note, so it never delays the chat. It only reads.
   */
  const postEarlier = (bot: Bot, conversationId: string, chat: OpenedChat): void => {
    const limits = bot.handoff?.live?.wholeConversation;
    const live = config.live;
    const read = chat.read;
    if (!limits || !live || !read || read.reported.length === 0) return;
    const work = live.earlier(bot, conversationId, chat.target, chat.report, (signal) =>
      earlierConversation(
        (options) => config.transcript(bot, conversationId, options),
        read,
        limits,
        signal,
      ),
    );
    config.waitUntil?.(work);
  };

  const available = config.availability ?? createAvailability({ onError: config.onError });
  const settingsOf = config.settings ?? codeLiveSettings;

  /** Where each bot's new live chats open (ADR-0057), the same rule as the handler's. */
  const placeOf: LivePlaces =
    config.place ??
    livePlaces({
      liveChannel: config.live?.channel !== undefined,
      consoleLive: config.console !== undefined,
    });

  /** `admin.console.live` for a bot whose new live chats the console answers (ADR-0055). */
  const consoleOf = (bot: Bot): LiveConsole | undefined =>
    placeOf(bot)?.console ? config.console : undefined;

  /** Who hears of a console-served bot's new chat: the notice for its place (ADR-0057). */
  const noticeOf = (bot: Bot, served: LiveConsole): HandoffTransport | undefined => {
    const place = placeOf(bot);
    return place ? consoleLiveFor(served.options, place, config.onHandoff).notice : undefined;
  };

  /** The hook's name in `onError`'s report: `onHandoff` is the notice unless `notify` is set. */
  const noticeName = (notice: HandoffTransport): string =>
    notice === config.onHandoff ? 'onHandoff' : 'admin.console.live.notify';

  /**
   * Hands the report to `onHandoff` within its deadline, or without one to the live channel's
   * one-way post: whether it arrived. For a console-served bot, `notify` takes it when neither is
   * there. A missing channel is never called, nor one that doesn't answer the bot's live chats.
   */
  const deliver = async (bot: Bot, report: ChatHandoffReport): Promise<boolean> => {
    const live = config.live;
    const place = placeOf(bot);
    const served = consoleOf(bot);
    const channel = place ? (place.channel ? live?.channel : undefined) : live;
    const notice = served ? noticeOf(bot, served) : undefined;
    const hook =
      config.onHandoff ??
      (channel && live ? (each: ChatHandoffReport) => live.post(each) : undefined) ??
      notice;
    if (!hook) return false;
    return within(
      HANDOFF_DEADLINE_MS,
      () => hook(report),
      (error) => reportHook(notice && hook === notice ? noticeName(notice) : 'onHandoff', error),
    );
  };

  /**
   * Opens a live chat. For a console-served bot (ADR-0055, decisions 1 and 5): where the channel
   * answers too, its `open()` with the notice beside it, and the console's target when the channel
   * fails and someone takes chats. Otherwise the notice first, then the console's target, unless
   * the notice failed and nobody takes chats. Undefined when the chat didn't open.
   */
  const openLive = async (
    bot: Bot,
    live: LiveChats,
    report: ChatHandoffReport,
  ): Promise<{ readonly target: string; readonly at: number } | undefined> => {
    const served = consoleOf(bot);
    if (!served) return live.open(bot, report);
    const notice = noticeOf(bot, served);
    const tell = async (): Promise<boolean> =>
      notice
        ? within(
            HANDOFF_DEADLINE_MS,
            () => notice(report),
            (error) => reportHook(noticeName(notice), error),
          )
        : true;
    const forConsole = () => ({ target: consoleTarget(), at: Date.now() });
    if (live.channel && placeOf(bot)?.channel) {
      const [opened] = await Promise.all([live.open(bot, report), tell()]);
      if (opened) return opened;
      return (await served.attended(bot)) ? forConsole() : undefined;
    }
    // Nobody would hear of a chat whose notice failed, unless someone has the console open.
    if (!(await tell()) && !(await served.attended(bot))) return undefined;
    return forConsole();
  };

  /** A noted chat's entry on the console's list, after its `waiting` note, never before it. */
  const listWaiting = (bot: Bot, conversationId: string, chat: OpenedChat): void => {
    const served = consoleOf(bot);
    if (!served) return;
    const at = Math.floor(chat.at);
    const work = served.list.putLiveChat({
      bot: bot.id,
      conversationId,
      target: chat.target,
      state: 'waiting',
      openedAt: at,
      activityAt: at,
    });
    config.waitUntil?.(work);
  };

  /** Hands a lead to `onLead`; `await` decides whether its outcome is waited for. */
  const lead = async (report: ChatLeadReport): Promise<boolean> => {
    const hook = config.onLead;
    if (!hook) return false;
    return within(
      HANDOFF_DEADLINE_MS,
      () => hook(report),
      (error) => reportHook('onLead', error),
    );
  };

  const handoffReport = async (
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    handoff: {
      readonly id: string;
      readonly trigger: 'model' | 'visitor';
      readonly reason: Reason;
      readonly summary?: string | undefined;
    },
    extra: {
      readonly available: boolean;
      readonly contact?: Readonly<Record<string, string | boolean>> | undefined;
      /** `admin.console.live` when the request opens a live chat for a console-served bot. */
      readonly live?: LiveConsole | undefined;
      /** The `id` of the request nobody joined, for a message left after it. */
      readonly missedId?: string | undefined;
    },
  ): Promise<MadeReport> => {
    const content = bot.handoff?.content ?? 'none';
    const summary = content !== 'none' ? handoff.summary : undefined;
    let read: OpenRead | undefined;
    if (content === 'transcript') {
      try {
        const page = await config.transcript(bot, conversationId);
        const reported = capTranscript(page.messages);
        read = {
          reported,
          older: page.messages.slice(0, page.messages.length - reported.length),
          ...(page.next ? { next: page.next } : {}),
        };
      } catch (error) {
        console.error(`[askdare] could not read the transcript for a handoff: ${hookError(error)}`);
      }
    }
    // Exactly role and text: an author never reaches the report.
    const transcript = read?.reported.map(({ role, text }) => ({ role, text }));
    const url = extra.live?.options.url;
    const consent = consentRecord(bot, visitor.consent);
    const report: ChatHandoffReport = {
      id: handoff.id,
      bot: bot.id,
      version: visitor.version,
      locale: visitor.locale,
      createdAt: Date.now(),
      trigger: handoff.trigger,
      reason: handoff.reason,
      visitor: await tokens.pseudonym(subjectOf(visitor)),
      ...(visitor.identity ? { identity: visitor.identity } : {}),
      conversationId,
      available: extra.available,
      ...(extra.contact ? { contact: extra.contact } : {}),
      ...(summary ? { summary } : {}),
      ...(transcript ? { transcript } : {}),
      // Only with `admin.console.live`: without it, the report stays as it was.
      ...(extra.live ? { live: url ? { url } : {} } : {}),
      ...(extra.missedId === undefined ? {} : { missedId: extra.missedId }),
      ...(consent ? { consent } : {}),
    };
    return { report, read };
  };

  /** A form's handle for this visitor and conversation. */
  const formHandle = async (
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    grant: Pick<FormGrant, 'callId' | 'form' | 'purpose' | 'handoff'>,
  ): Promise<string> =>
    (
      await tokens.issueForm(bot.id, {
        visitorId: visitor.visitorId,
        ...(visitor.key ? { identityKey: visitor.key } : {}),
        conversationId,
        locale: visitor.locale,
        version: visitor.version,
        ...grant,
      })
    ).token;

  /**
   * The steps of a handoff for both triggers (ADR-0030, decision 3): limits, availability, the
   * contact form, delivery. Resolves to the final state, or `requested` with the form to fill in.
   * While nobody is available, a bot with `handoff.unavailable` gets its own form, words and link
   * (ADR-0056). Never throws for the hook's sake: a failure is a state.
   */
  const start = async (
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    request: Start,
  ): Promise<HandoffResult> => {
    const handoff = bot.handoff;
    const finish = (state: FinalState, words: HandoffWords = {}) => {
      count(bot, visitor, state);
      return { state, ...words };
    };
    if (!handoff) return { state: 'unavailable' };
    const taken = await config.limits.takeHandoff(bot, {
      conversationId,
      subject: visitor.key ?? visitor.visitorId,
      clientIp: visitor.clientIp,
    });
    if (!taken) return finish('limited');
    const asked = Date.now();
    const open = await available(bot, visitor);
    // The words share what is left of `available`'s two seconds.
    const words =
      !open && handoff.unavailable
        ? await handoffWords(
            { ...handoff.unavailable, message: settingsOf(bot).message },
            { bot: bot.id, locale: visitor.locale, identity: visitor.identity },
            asked + AVAILABILITY_TIMEOUT_MS - Date.now(),
            config.onError,
          )
        : {};
    const id = await handoffId(tokens, conversationId, request.callId);
    const email = visitor.identity?.email;
    // While nobody is available, the form for a message, also for a visitor with an email.
    const messageForm = handoff.unavailable ? handoff.unavailable.form || undefined : handoff.form;
    const form = open ? (email ? undefined : handoff.form) : messageForm;
    if (form) {
      const purpose: Extract<FormPurpose, 'handoff' | 'message'> = open ? 'handoff' : 'message';
      const handle = await formHandle(tokens, bot, visitor, conversationId, {
        callId: request.callId,
        form: form.name,
        purpose,
        handoff: {
          id,
          reason: request.reason,
          trigger: request.trigger,
          ...(request.summary ? { summary: request.summary } : {}),
        },
      });
      return { state: 'requested', form: { name: form.name, handle, purpose }, ...words };
    }
    if (!open) {
      // Nobody was asked, so the visitor may ask again once someone is there. A store that fails
      // here leaves the count as it is.
      await taken.giveBack().catch((error: unknown) => reportHook('handoff', error));
      return finish('unavailable', words);
    }
    const { report, read } = await handoffReport(
      tokens,
      bot,
      visitor,
      conversationId,
      { id, ...request },
      {
        available: true,
        ...(email ? { contact: { email } } : {}),
        live: consoleOf(bot),
      },
    );
    if (handoff.live && config.live) {
      const opened = await openLive(bot, config.live, report);
      if (!opened) return finish('failed');
      count(bot, visitor, 'waiting');
      return {
        state: 'waiting',
        live: {
          ...opened,
          report,
          read,
          email: email !== undefined && email !== '',
          channelOnly: placeOf(bot)?.answerIn === 'channel',
        },
      };
    }
    return finish((await deliver(bot, report)) ? 'sent' : 'failed');
  };

  /** A form's fresh handle after a reload, or for the button while it is still open. */
  const reissue: Handoffs['reissue'] = async (
    tokens,
    bot,
    visitor,
    conversationId,
    form,
    origin,
  ) => {
    if (!bot.forms.some((each) => each.name === form.name)) return undefined;
    if (form.purpose === 'lead') {
      return formHandle(tokens, bot, visitor, conversationId, {
        callId: form.callId,
        form: form.name,
        purpose: 'lead',
      });
    }
    if (!origin || !bot.handoff) return undefined;
    return formHandle(tokens, bot, visitor, conversationId, {
      callId: form.callId,
      form: form.name,
      purpose: form.purpose,
      handoff: { id: await handoffId(tokens, conversationId, form.callId), ...origin },
    });
  };

  /**
   * The newest handoff form on the latest history page that is open and unsent (ADR-0056,
   * decision 2), with a fresh handle in the language it was shown in, and the words stored with
   * its handoff. Undefined when there is none, when no handle can be issued for it, or when the
   * page can't be read, which is reported by the error's class name. Throws when `signal` ended
   * the read: the visitor is gone, so nobody is asked for them.
   */
  const openForm = async (
    tokens: TokenService,
    bot: Bot,
    visitor: HandoffVisitor,
    conversationId: string,
    signal: AbortSignal | undefined,
  ): Promise<HandoffResult | undefined> => {
    // A handoff's form is one of the bot's forms, and is issued again only while it is one.
    if (!config.latestPage || bot.forms.length === 0) return undefined;
    // A form a handoff showed keeps its count, so without one there is nothing to read for.
    const taken = await config.limits.handoffTaken(conversationId).catch(() => true);
    if (!taken) return undefined;
    let page: HistoryPage;
    try {
      page = await config.latestPage(bot, conversationId, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      config.onError(
        new AskdareError('internal_error', {
          message: `The history could not be read for a request for a person: ${hookError(error)}.`,
        }),
      );
      return undefined;
    }
    for (const message of page.messages.toReversed()) {
      const form = message.forms?.findLast(
        (each) =>
          each.state === 'open' && (each.purpose === 'handoff' || each.purpose === 'message'),
      );
      if (!form || form.purpose === 'lead') continue;
      const origin = page.origins?.get(form.callId);
      const handle = await reissue(
        tokens,
        bot,
        origin?.locale ? { ...visitor, locale: origin.locale } : visitor,
        conversationId,
        form,
        origin?.handoff,
      );
      if (!handle) return undefined;
      return {
        state: 'requested',
        form: { name: form.name, handle, purpose: form.purpose },
        ...handoffWordsOf(message.handoff),
      };
    }
    return undefined;
  };

  return {
    async forTurn(tokens, bot, visitor, conversationId, check) {
      if (!bot.handoff?.model) return undefined;
      const offered = await config.limits.handoffsLeft(bot, conversationId);
      let opened: HandoffResult['live'];
      const hides = check !== undefined && bot.handoff.unavailable?.hide === true;
      return {
        offered,
        ...(hides ? { hidden: () => check.settled() === false } : {}),
        run: async (call) => {
          const args = handoffArguments(call.arguments);
          try {
            const result = await start(tokens, bot, visitor, conversationId, {
              trigger: 'model',
              reason: args.reason,
              summary: args.summary,
              callId: call.callId,
            });
            opened = result.live ?? opened;
            return {
              state: result.state,
              ...(result.form ? { form: result.form } : {}),
              ...handoffWordsOf(result),
            };
          } catch (error) {
            // A limit store or token failure: the turn goes on, and the model hears it failed.
            reportHook('handoff', error);
            return { state: 'failed' };
          }
        },
        afterTurn: async () => {
          const chat = opened;
          opened = undefined;
          // Retried for a while: the note is the live chat, and an append may meet a busy store.
          if (chat && (await noteLive(conversationId, [waitingNote(bot, chat)]))) {
            postEarlier(bot, conversationId, chat);
            listWaiting(bot, conversationId, chat);
          }
        },
      };
    },

    async showForm(tokens, bot, visitor, conversationId, name, callId) {
      return {
        handle: await formHandle(tokens, bot, visitor, conversationId, {
          callId,
          form: name,
          purpose: 'lead',
        }),
      };
    },

    fromVisitor: (tokens, bot, visitor, conversationId, signal) =>
      holding(bot, conversationId, async () => {
        // Before anything is asked, stored or delivered (ADR-0050, decision 4).
        const noted = (await noteConsent(bot, conversationId, visitor, holds(bot)))
          ? { consentNoted: true as const }
          : {};
        // A person is already asked or writing: the button asks nobody else (ADR-0044).
        const current = await liveState(bot, conversationId);
        if (current) return { state: current, ...noted };
        const shown = await openForm(tokens, bot, visitor, conversationId, signal);
        if (shown) return { ...shown, ...noted };
        const callId = `hv_${crypto.randomUUID().replaceAll('-', '')}`;
        const result = await start(tokens, bot, visitor, conversationId, {
          trigger: 'visitor',
          reason: 'visitor_asked',
          callId,
        });
        const words = handoffWordsOf(result);
        if (result.live) {
          if (await noteLive(conversationId, [waitingNote(bot, result.live)])) {
            postEarlier(bot, conversationId, result.live);
            listWaiting(bot, conversationId, result.live);
          }
        } else {
          await note(
            conversationId,
            result.form
              ? [
                  formShownNote(result.form.name, callId, result.form.purpose, visitor.locale),
                  handoffNote('requested', callId, words),
                ]
              : [handoffNote(result.state, undefined, words)],
          );
          // Nobody was asked, so the press counts toward no handoff limit, but the next turn's model
          // reads the words of each one.
          const chars = (words.message?.length ?? 0) + JSON.stringify(words.link ?? '').length;
          if (words.message !== undefined || words.link !== undefined) {
            await config.limits
              .countLiveText(conversationId, chars)
              .catch((error: unknown) => reportHook('handoff', error));
          }
        }
        return {
          state: result.state,
          ...(result.form ? { form: result.form } : {}),
          ...words,
          ...noted,
        };
      }),

    reissue,

    async submit(tokens, bot, visitor, grant, values) {
      const form = bot.forms.find((each) => each.name === grant.form);
      const handoff = grant.purpose === 'lead' ? undefined : grant.handoff;
      if (!form || (grant.purpose !== 'lead' && (!handoff || !bot.handoff)))
        return { kind: 'gone' };
      const checked = validateForm(form, values);
      if (!checked.ok) return { kind: 'invalid', fields: checked.fields };
      const claim = await config.limits.claimForm(
        await tokens.pseudonym(`form:${grant.conversationId}:${grant.callId}`),
      );
      if (!claim) return { kind: 'already_sent' };
      const { conversationId, callId, locale } = grant;
      const reporter = { ...visitor, locale };
      try {
        // The acceptance's note before anything is stored or delivered (ADR-0050, decision 4):
        // here, unless the handoff below holds the conversation, so it is taken once.
        const heldLater = handoff !== undefined && holds(bot);
        const notedFirst = !heldLater && (await noteConsent(bot, conversationId, visitor, false));
        const consent = consentRecord(bot, visitor.consent);
        const leadReport = async (source: ChatLeadReport['source']): Promise<ChatLeadReport> => ({
          id: `ld_${crypto.randomUUID().replaceAll('-', '')}`,
          bot: bot.id,
          version: visitor.version,
          form: form.name,
          locale,
          createdAt: Date.now(),
          values: checked.values,
          visitor: await tokens.pseudonym(subjectOf(visitor)),
          ...(visitor.identity ? { identity: visitor.identity } : {}),
          conversationId,
          source,
          ...(consent ? { consent } : {}),
        });
        const sent: StoredItem[] = [formSentNote(form.name, callId)];
        // Checked while the form is delivered, never before it: a slow check costs no lead.
        const checkedValues = checkedLines(bot, reporter, form.fields, checked.values).then(
          (lines) => (lines.length > 0 ? [formValuesItem(lines)] : []),
        );
        if (!handoff) {
          // After the response, like `onFeedback`: a slow CRM doesn't delay the visitor's "done".
          const work = (async () => {
            if (await lead(await leadReport({ kind: 'model' }))) {
              await config.admin?.count({
                kind: 'lead',
                bot: bot.id,
                version: visitor.version,
                at: Date.now(),
                source: countSource,
              });
            }
          })().catch((error: unknown) => reportHook('onLead', error));
          config.waitUntil?.(work);
          await note(conversationId, [...sent, ...(await checkedValues)]);
          return notedFirst ? { kind: 'sent', consentNoted: true } : { kind: 'sent' };
        }
        const served = consoleOf(bot);
        // A message left after a live chat nobody joined (ADR-0056, decision 4): a message
        // whoever is available now and whatever chat goes on, and not counted again, since its
        // request counted once when it reached `waiting`.
        const missed = handoff.missed;
        let state: FinalState;
        let opened: HandoffResult['live'];
        return await holding(bot, conversationId, async (): Promise<FormSubmission> => {
          const notedHere = heldLater && (await noteConsent(bot, conversationId, visitor, true));
          const noted = notedFirst || notedHere ? { consentNoted: true as const } : {};
          // A person is already asked or writing: the form's details are noted, nobody else asked.
          const current = missed === undefined ? await liveState(bot, conversationId) : undefined;
          if (current) {
            await note(conversationId, [...sent, ...(await checkedValues)]);
            return { kind: 'sent', handoff: current, ...noted };
          }
          // A console-served bot asks again, since the form can come long after it was shown:
          // with nobody there now, it is kept as a message (ADR-0055, decision 6). The form after a
          // missed chat is always kept, and nobody is asked again (ADR-0056, decision 4). While the
          // console has paused the bot's live chat, the form is kept as a message too (ADR-0057).
          const unavailable =
            missed !== undefined ||
            grant.purpose === 'message' ||
            !settingsOf(bot).enabled ||
            (served !== undefined && !(await available(bot, reporter)));
          const saved = async (why: 'unavailable' | 'failed' | 'missed'): Promise<boolean> =>
            lead(
              await leadReport({
                kind: 'handoff',
                reason: handoff.reason,
                trigger: handoff.trigger,
                delivered: false,
                why,
                ...(why === 'missed' && missed !== undefined ? { missedId: missed } : {}),
              }),
            );
          const made = (availableNow: boolean) =>
            handoffReport(tokens, bot, reporter, conversationId, handoff, {
              available: availableNow,
              contact: checked.values,
              live: availableNow ? served : undefined,
              missedId: missed,
            });
          const report = async (availableNow: boolean) => (await made(availableNow)).report;
          const live = bot.handoff?.live ? config.live : undefined;
          if (!unavailable && live) {
            const { report: liveReport, read } = await made(true);
            const chat = await openLive(bot, live, liveReport);
            opened = chat && {
              ...chat,
              report: liveReport,
              read,
              email: Boolean(reporter.identity?.email) || formEmail(form.fields, checked.values),
              channelOnly: placeOf(bot)?.answerIn === 'channel',
            };
            state = opened
              ? 'waiting'
              : config.onLead && (await saved('failed'))
                ? 'saved'
                : 'failed';
          } else if (!unavailable) {
            state = (await deliver(bot, await report(true)))
              ? 'sent'
              : config.onLead && (await saved('failed'))
                ? 'saved'
                : 'failed';
          } else if (config.onLead) {
            state = (await saved(missed === undefined ? 'unavailable' : 'missed'))
              ? 'saved'
              : 'failed';
          } else {
            state = (await deliver(bot, await report(false))) ? 'saved' : 'failed';
          }
          if (missed === undefined) count(bot, visitor, state);
          // The values right after the sent note, which is where the history looks for them.
          const items = [...sent, ...(await checkedValues), handoffNote(state, callId)];
          // An opened chat's note is retried: without it, nobody's replies reach the visitor.
          if (opened) {
            if (await noteLive(conversationId, [...items, waitingNote(bot, opened)])) {
              postEarlier(bot, conversationId, opened);
              listWaiting(bot, conversationId, opened);
            }
          } else {
            await note(conversationId, items);
          }
          return { kind: 'sent', handoff: state, ...noted };
        });
      } catch (error) {
        await claim.release().catch(() => undefined);
        throw error;
      }
    },
  };
}
