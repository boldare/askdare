/**
 * Live chat on the server (ADR-0044): the live state read from the conversation's notes, its
 * timeouts, the visitor's messages to the person, the live channel's inbound events, and the
 * replies, ends and joins of the admin console (ADR-0055). Nothing here logs a message's text, a
 * person's name or a target: failures are reported by their error's class name only, since a
 * channel's error may quote what it was sending.
 */
import type { Bot } from '../bot/define-bot';
import {
  isFormValues,
  type LiveRequestFacts,
  type LiveState,
  liveStateNote,
  personItems,
  storedLiveNote,
  visitorItems,
} from '../conversations/handoff-notes';
import {
  type ConversationInfo,
  type ConversationStore,
  type PositionedItem,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import {
  checkedLiveEvent,
  cleanLiveText,
  LIVE_TARGET,
  type LiveChannel,
  type LiveEndReason,
  type LiveEvent,
  MAX_LIVE_EVENTS,
  personName,
} from '../handoff/live';
import { type ChatHandoffReport, HANDOFF_DEADLINE_MS } from '../handoff/report';
import type { Limits } from '../limits/limits';
import { type HistoryMessage, isInstant } from '../protocol/history';
import { MAX_LIVE_TEXT } from '../protocol/live';
import type { TokenService } from '../security/tokens';
import {
  CONSOLE_TARGET_PREFIX,
  consoleTarget,
  type LiveConsole,
  type LivePlaces,
  livePlaces,
} from './console-live';
import type { EarlierMessages } from './earlier-conversation';
import { readBytes } from './http';
import { codeLiveSettings, type EffectiveLiveSettings } from './live-settings';
import { missedOfferItems } from './missed-offer';
import { hookError } from './stream-turn';

/** The largest inbound request a live channel's route reads (ADR-0044, decision 5). */
const INBOUND_MAX_BYTES = 64 * 1024;
/**
 * How long an inbound event keeps trying to reach a busy conversation. A reply to a chat the
 * model's turn opened keeps trying until that turn can have noted it: see `apply`.
 */
const INBOUND_RETRY_MS = 20_000;
/** How long past a turn's deadline a chat opened in it may still be unnoted. */
const NOTE_GRACE_MS = 60_000;
/** How long the visitor's message keeps trying to be stored after it reached the person. */
const VISITOR_RETRY_MS = 5_000;
/** How long a channel's `receive` has. */
const RECEIVE_TIMEOUT_MS = 10_000;
/** Items the first read takes: a poll usually needs only the newest few. */
const FIRST_PAGE = 50;
const NEXT_PAGE = 100;
/**
 * Items a scan reads at most, back to the live chat's latest state note. Writes copy that note
 * forward once it is `REFRESH_DEPTH` items back, so a chat's state stays within reach however long
 * it runs; a scan that reads this many without finding it fails closed (`LiveScan.capped`).
 */
const MAX_SCAN = 1_000;
/** How far back the state note may be before a write copies it forward. */
const REFRESH_DEPTH = 200;
/**
 * How far past the newest state note (or past the bot's items after a chat) a read looks for an
 * `after` cursor it hasn't met: the `MAX_MESSAGES` replies one answer holds, with their notes, and
 * room for the visitor's messages and state notes between them. An unknown cursor costs no more.
 */
const CURSOR_REACH = 250;
/** How often `status` and `read` scan again when a timeout's note met a newer write. */
const SETTLE_ATTEMPTS = 3;
/** A person's messages one answer returns at most. */
const MAX_MESSAGES = 100;
/**
 * How long the earlier messages may take from the start of their background work, reading
 * included. At 4,000 characters a post and one post a second, 400,000 characters post in about
 * 105 s. A chat the model opened starts by 120 s (the default `turnTimeoutMs`), so with the grace
 * below it ends by 280 s, within the route's documented `maxDuration` of 300 s.
 */
const EARLIER_DEADLINE_MS = 150_000;
/** How long past that deadline askdare waits for a channel that ignores its signal. */
const EARLIER_GRACE_MS = HANDOFF_DEADLINE_MS;
/** Conversations whose live state an instance remembers, newest first. */
const MAX_KNOWN = 5_000;
/** A reply's ID from the admin console's page, claimed once so that a resend stores it once. */
const REPLY_ID = /^[A-Za-z0-9_-]{16,64}$/;
/** How long a channel's `post` of a reply from the admin console may take. */
const POST_DEADLINE_MS = 10_000;

/** What a reply from the admin console came to (ADR-0055, decision 1). */
export type ConsoleReplyOutcome = 'stored' | 'ended' | 'deleted' | 'busy';
/** What ending a chat from the admin console came to. */
export type ConsoleEndOutcome = 'ended' | 'deleted' | 'busy';

interface Known {
  readonly record: LiveRecord;
  readonly activity: number;
  /** The newest item when it was read. */
  readonly upTo: string;
  /** Items newer than the state note, counted from `upTo`. */
  readonly depth: number;
}

/** The states in which a person is asked or writing and the bot is silent. */
export function isActive(state: LiveState | undefined): state is 'waiting' | 'live' {
  return state === 'waiting' || state === 'live';
}

/** The visitor's message came after the chat ended: the client reads the state and asks the bot. */
export function liveChatEnded(): AskdareError {
  return new AskdareError('live_chat', { message: 'This chat with the team has ended.' });
}

/** A live chat's latest state, from its newest state note. */
export interface LiveRecord {
  readonly state: LiveState;
  /** When it changed, in epoch milliseconds. */
  readonly at: number;
  /** The live channel's target; absent only in a note written without one. */
  readonly target?: string | undefined;
  /**
   * A `waiting` chat's request, for a bot with `handoff.unavailable.afterMissed` (ADR-0056,
   * decision 4). Absent for a chat opened before the option was on: then nothing is offered.
   */
  readonly facts?: LiveRequestFacts | undefined;
  /**
   * The chat opened with `handoff.live.answerIn: 'channel'` (ADR-0057): the console's list never
   * holds it, and the console can't reply to it or end it. Every later state note keeps it.
   */
  readonly channelOnly?: true | undefined;
}

/** What one read of the conversation's newest items found. */
export interface LiveScan {
  /** The newest state note, when the read reached one before anything the bot wrote. */
  readonly record?: LiveRecord | undefined;
  /** The newest time of any live note since that state note: the chat's latest activity. */
  readonly activity: number;
  /** The person's messages after the cursor, or since the live chat's latest state note. */
  readonly messages: readonly PersonMessage[];
  /** The newest item's ID, as the `after` cursor. */
  readonly newest?: string | undefined;
  /** Items newer than the record's note: a write copies the note forward past `REFRESH_DEPTH`. */
  readonly depth: number;
  /**
   * True when the scan read `MAX_SCAN` items of a live chat without reaching its state note or
   * anything the bot wrote: a chat may be going on, so the bot stays silent (fail closed).
   */
  readonly capped: boolean;
}

export interface PersonMessage {
  readonly id: string;
  readonly text: string;
  readonly name?: string | undefined;
  /** The person's picture, an `https:` URL from the live channel's `avatarOrigins`. */
  readonly avatar?: string | undefined;
  /** When the store wrote it, as in the history (ADR-0058). */
  readonly at?: number | undefined;
}

/** Where the live chat stands once its timeouts were applied. */
export interface LiveStatus {
  readonly record: LiveRecord | undefined;
  /** True when this read moved it to `ended` or `missed` and told the channel. */
  readonly expired: boolean;
  /**
   * True when the scan was capped (`LiveScan.capped`): no record, but a chat may be going on. The
   * bot stays silent and the button opens no other chat, until a person's message notes the chat
   * again or `idleMinutes` pass without a live message.
   */
  readonly unknown: boolean;
  /** As `LiveScan.depth`. */
  readonly depth: number;
}

export interface LiveConfig {
  /** Absent when only the admin console answers (ADR-0055). */
  readonly channel?: LiveChannel | undefined;
  /**
   * `admin.console.live` (ADR-0055): a target that starts with `console:` is the console's, no
   * channel hears of it, and the list of the live chats the console answers is kept up to date.
   */
  readonly console?: LiveConsole | undefined;
  /**
   * Where each bot's new live chats open (ADR-0057), for a chat whose notes don't say. Default:
   * wherever the app has set something up, for every bot.
   */
  readonly place?: LivePlaces | undefined;
  /**
   * A bot's effective live chat settings (ADR-0057), read when a timeout, a name or the words of a
   * missed chat are needed. Default: the code's.
   */
  readonly settings?: ((bot: Bot) => EffectiveLiveSettings) | undefined;
  readonly conversations: ConversationStore;
  readonly limits: Limits;
  readonly tokens: () => Promise<TokenService>;
  readonly bots: ReadonlyMap<string, Bot>;
  readonly onError: (error: AskdareError) => void;
  readonly waitUntil?: ((work: Promise<unknown>) => void) | undefined;
  /** Clock in ms, for tests. */
  readonly now?: (() => number) | undefined;
  /** Waits between retries, for tests. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}

export interface LiveChats {
  /** Absent when only the admin console answers. */
  readonly channel?: LiveChannel | undefined;
  /** Reads the newest items back to the live chat's latest state note. */
  scan(
    conversationId: string,
    options?: {
      readonly after?: string | undefined;
      /** False when only the state is needed. */
      readonly messages?: boolean | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<LiveScan>;
  /**
   * Applies the timeouts to a scan (ADR-0044, decision 1): a `waiting` chat past `waitMinutes`
   * is `missed`, a `live` one quiet for `idleMinutes` is `ended`; the note is appended and the
   * channel told, once across requests. With `expect`, the version the scan read: a write that
   * landed since makes the note throw `VersionConflictError`, so a person who just joined isn't
   * ended by a stale read. OpenAI's store keeps no versions, so there the race stays open.
   */
  settle(
    bot: Bot,
    conversationId: string,
    scan: LiveScan,
    options?: { readonly expect?: number | undefined },
  ): Promise<LiveStatus>;
  /** `read` without the person's messages: the live state as every endpoint reads it. */
  status(bot: Bot, conversationId: string, signal?: AbortSignal): Promise<LiveStatus>;
  /**
   * The store's version, `scan` and `settle` against that version, again on a conflict: the
   * person's messages after `after` and the state the timeouts leave.
   */
  read(
    bot: Bot,
    conversationId: string,
    options?: {
      readonly after?: string | undefined;
      readonly messages?: boolean | undefined;
      readonly signal?: AbortSignal | undefined;
      /**
       * The visitor's `POST /live` with `admin.console.live`: a chat going on that the console
       * answers gets its list entry written once per instance, which restores one that a crash
       * after the note left out.
       */
      readonly repair?: boolean | undefined;
      /**
       * The conversation as the caller just read it, for the first attempt only (ADR-0054,
       * decision 5). Every attempt after a conflict reads it again.
       */
      readonly info?: ConversationInfo | undefined;
    },
  ): Promise<{ readonly found: LiveScan; readonly status: LiveStatus }>;
  /**
   * Opens a live chat for a handoff in the live channel: the sealed reference, then the channel's
   * `open()` within ADR-0030's ten seconds. Undefined when it failed, which `onError` hears by the
   * error's name, and without a channel.
   */
  open(
    bot: Bot,
    report: ChatHandoffReport,
  ): Promise<{ readonly target: string; readonly at: number } | undefined>;
  /**
   * The channel's one-way post, for a bot without live chat and an app without `onHandoff`.
   * Throws without a channel.
   */
  post(report: ChatHandoffReport): Promise<void>;
  /**
   * The conversation before the request, to the chat's `target` through the channel's
   * `earlier()`, for a bot with `handoff.live.wholeConversation`. `collect` reads the messages
   * with the signal, which aborts at `EARLIER_DEADLINE_MS`. Never throws and never writes:
   * `onError` hears each failure by its error's name. Nothing for a chat only the console answers.
   */
  earlier(
    bot: Bot,
    conversationId: string,
    target: string,
    report: ChatHandoffReport,
    collect: (signal: AbortSignal) => Promise<EarlierMessages>,
  ): Promise<void>;
  /**
   * The visitor's message to the person: limits, then the bot's checks, then `send()`, then the
   * conversation. A chat only the console answers has no `send()`. `check` resolves to the text to
   * send and store, or throws what the visitor sees. It runs once a message. Absent for a bot
   * without input checks.
   */
  write(
    bot: Bot,
    conversationId: string,
    status: LiveStatus & { readonly record: LiveRecord },
    message: {
      readonly text: string;
      readonly subject: string;
      readonly clientIp: string;
      readonly check?: ((text: string) => Promise<string>) | undefined;
    },
  ): Promise<void>;
  /** `POST <basePath>/handoff/<name>`: verified by the channel, applied after the response. */
  inbound(request: Request, clientIp: string): Promise<Response>;
  /**
   * A reply written in the admin console (ADR-0055, decision 1), stored as a person's message by
   * the steps of an inbound event: its ID claimed once, the state read with its timeouts, the
   * append against the version read, retried for 10 seconds, the text counted. Then the list's
   * entry, and the channel's `post` in the background. Throws `bot_unavailable` while the kill
   * switch is on, `invalid_input` for a malformed reply, `not_found` for a bot without live chat
   * or a chat the console doesn't answer (ADR-0057), and `rate_limited` past 60 replies a minute
   * from one subject.
   */
  reply(
    bot: Bot,
    conversationId: string,
    message: {
      /** The page's random ID, `^[A-Za-z0-9_-]{16,64}$`, claimed once for 10 minutes. */
      readonly id: string;
      /** The chat's target, as its list entry has it. Another chat's target answers `ended`. */
      readonly target: string;
      readonly text: string;
      /** The colleague's name. */
      readonly name?: string | undefined;
      /** Who replies, for the limit of 60 replies a minute. */
      readonly subject: string;
    },
  ): Promise<ConsoleReplyOutcome>;
  /**
   * Ends the chat at `target` from the admin console, within 10 seconds: the `ended` note, the
   * channel's `close(target, 'person')` for a target that isn't the console's, and the entry off
   * the list. Throws `bot_unavailable` while the kill switch is on, and `not_found` for a chat the
   * console doesn't answer (ADR-0057).
   */
  endChat(
    bot: Bot,
    conversationId: string,
    chat: { readonly target: string },
  ): Promise<ConsoleEndOutcome>;
  /**
   * Whether a colleague may join the bot's conversations from the console's review (ADR-0055,
   * decision 8): the bot has `handoff.live.join`, its effective place includes the console and its
   * live chat is enabled.
   */
  canJoin(bot: Bot): boolean;
  /**
   * A colleague's first message in a conversation nobody asked about, which opens a live chat
   * (ADR-0055, decision 8). It runs the steps of `reply` under the conversation's hold, so an answer
   * that is streaming finishes first: `busy` while a turn holds it. `open` for a chat that waits,
   * goes on or is out of reach, which it leaves as it is. `deleted` for a conversation the store
   * no longer has, or another bot's. Throws as `reply` does, and `not_found` while `canJoin` is
   * false and for the playground's and eval's conversations. A join counts no handoff and tells
   * neither `onHandoff` nor a notice.
   */
  join(
    bot: Bot,
    conversationId: string,
    message: {
      /** The page's random ID, `^[A-Za-z0-9_-]{16,64}$`, claimed once for 10 minutes. */
      readonly id: string;
      readonly text: string;
      /** The colleague's name. */
      readonly name?: string | undefined;
      /** Who joins, for the limit of 60 replies a minute. */
      readonly subject: string;
    },
  ): Promise<ConsoleJoinOutcome>;
}

/**
 * What joining a chat from the admin console came to (ADR-0055, decision 8). A first `stored` has
 * the chat's target and when it opened. A resend of a stored ID has neither.
 */
export type ConsoleJoinOutcome =
  | {
      readonly kind: 'stored';
      readonly chat?: { readonly target: string; readonly at: number } | undefined;
    }
  | { readonly kind: 'busy' | 'open' | 'deleted' };

/** Runs `work` with a signal that aborts after `ms`; rejects then even if `work` ignores it. */
async function withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException('The live channel took too long.', 'TimeoutError');
      controller.abort(reason);
      reject(reason);
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** `work`, or the signal's reason once it aborts, whichever comes first. */
function bounded<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

/** Retries `work` while it fails for a reason that may pass, until `deadline` (epoch ms). */
async function retrying<T>(
  work: () => Promise<T>,
  deadline: number,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  for (let wait = 250; ; wait = Math.min(wait * 2, 4_000)) {
    try {
      return await work();
    } catch (error) {
      if (!retryable(error) || now() + wait > deadline) throw error;
    }
    await sleep(wait);
  }
}

/**
 * Failures that may pass: another writer came first (an item store's version), or the provider
 * refused the append for now, as OpenAI does while a response holds the conversation (a `400`,
 * which askdare reports as `upstream_error`), or a timeout or rate limit on the way.
 */
function retryable(error: unknown): boolean {
  if (error instanceof VersionConflictError || error instanceof NotNoted) return true;
  return (
    error instanceof AskdareError &&
    (error.code === 'upstream_error' || error.code === 'timeout' || error.code === 'rate_limited')
  );
}

/** The conversation doesn't note the event's live chat yet: its turn may still be running. */
class NotNoted extends Error {
  override readonly name = 'NotNoted';
}

const textOf = (item: StoredItem): string => {
  if (item.type !== 'message') return '';
  let text = '';
  for (const part of item.parts) if (part.type === 'text') text += part.text;
  return text;
};

const isMessage = (item: StoredItem, role: 'user' | 'assistant'): boolean =>
  item.type === 'message' && item.role === role;

export function createLiveChats(config: LiveConfig): LiveChats {
  const { channel, conversations, limits } = config;
  const admin = config.console;
  const now = config.now ?? Date.now;
  const sleep =
    config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const settingsOf = config.settings ?? codeLiveSettings;
  const liveBots = [...config.bots.values()].filter((bot) => bot.handoff?.live).map((b) => b.id);
  const avatarOrigins = channel?.avatarOrigins ?? [];
  for (const bot of config.bots.values()) {
    if (!bot.handoff?.live?.wholeConversation) continue;
    if (!channel) {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff.live.wholeConversation on, which needs a liveChannel with earlier().`,
      );
    }
    if (typeof channel.earlier !== 'function') {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff.live.wholeConversation on, but the live channel "${channel.name}" has no earlier() method.`,
      );
    }
  }

  const report = (what: string, error: unknown): void => {
    config.onError(
      new AskdareError('internal_error', {
        message: `The live channel "${channel?.name}" failed to ${what}: ${hookError(error)}.`,
      }),
    );
  };

  /**
   * Whether only the admin console answers the chat at `target`. No channel hears of it, and no
   * sealed reference was made for it, so no vendor's event can reach it.
   */
  const forConsole = (target: string): boolean =>
    admin !== undefined && target.startsWith(CONSOLE_TARGET_PREFIX);
  /** The channel that takes a chat's posts: none for the console's chats, or without a channel. */
  const channelOf = (target: string): LiveChannel | undefined =>
    forConsole(target) ? undefined : channel;
  /** Where each bot's new live chats open (ADR-0057), the same rule as the handler's. */
  const placeOf: LivePlaces =
    config.place ??
    livePlaces({ liveChannel: channel !== undefined, consoleLive: admin !== undefined });
  /**
   * Whether the console answers the chat at `target`, so its list holds it (ADR-0057): always
   * for a console target, never for a chat whose notes say it opened in the channel only, and
   * without a note, as the bot's place says now.
   */
  const consoleAnswers = (bot: Bot, target: string, record: LiveRecord | undefined): boolean =>
    forConsole(target) || (record ? record.channelOnly !== true : placeOf(bot)?.console === true);
  /**
   * Whether the console may reply to the chat at `target` or end it. Only the request names the
   * target, so a console target is no proof against a note that says the channel only, nor for a
   * chat whose state is out of reach, where the bot's place decides.
   */
  const consoleActs = (bot: Bot, target: string, { record, capped }: LiveScan): boolean => {
    if (record) return record.channelOnly !== true;
    return capped ? placeOf(bot)?.console === true : consoleAnswers(bot, target, undefined);
  };
  const canJoin = (bot: Bot): boolean =>
    admin !== undefined &&
    bot.handoff?.live?.join !== undefined &&
    placeOf(bot)?.console === true &&
    settingsOf(bot).enabled;
  /**
   * The target of a chat a colleague joins from the console. A conversation with a thread of its
   * own in the channel (ADR-0054's `mirror`) would keep that thread's target here.
   */
  const joinTarget = (_bot: Bot, _conversationId: string): string => consoleTarget();
  /** A list write that never delays the visitor: it never rejects. */
  const background = (work: Promise<void> | undefined): void => {
    if (work) config.waitUntil?.(work);
  };
  const whole = (time: number): number => Math.max(0, Math.floor(time));
  /**
   * A chat's entry while it goes on: the visitor's activity, or who answered and when. `record` is
   * the chat's, undefined when out of reach.
   */
  const listActive = (
    bot: Bot,
    conversationId: string,
    target: string,
    record: LiveRecord | undefined,
    state: 'waiting' | 'live',
    openedAt: number,
    activityAt: number,
    by?: string,
  ): Promise<void> | undefined =>
    consoleAnswers(bot, target, record)
      ? admin?.list.putLiveChat({
          bot: bot.id,
          conversationId,
          target,
          state,
          openedAt: whole(openedAt),
          activityAt: whole(activityAt),
          ...(by ? { by } : {}),
        })
      : undefined;
  /**
   * A chat that is over: off the list once it ended, `missed` when nobody joined, for a chat the
   * console answers. `record` is the chat's.
   */
  const listOver = (
    bot: Bot,
    conversationId: string,
    target: string,
    state: 'ended' | 'missed',
    openedAt: number,
    record?: LiveRecord,
  ): Promise<void> | undefined => {
    if (!admin) return undefined;
    if (state === 'ended') return admin.list.removeLiveChat(conversationId, target);
    if (!consoleAnswers(bot, target, record)) return undefined;
    return admin.list.putLiveChat({
      bot: bot.id,
      conversationId,
      target,
      state: 'missed',
      openedAt: whole(openedAt),
      activityAt: whole(now()),
    });
  };
  /** The entry of a chat a console action found over, as the notes have it now. */
  const listFound = (
    bot: Bot,
    conversationId: string,
    target: string,
    record: LiveRecord | undefined,
  ): Promise<void> | undefined =>
    record?.state === 'missed' && record.target === target
      ? listOver(bot, conversationId, target, 'missed', record.at, record)
      : listOver(bot, conversationId, target, 'ended', 0);

  /**
   * What this instance last learned of each conversation: its newest state note, and the newest
   * item read then. A later scan that reaches that item without a newer state note knows the
   * state without reading further back, so a long chat costs a poll one page, not a deep read.
   * The store stays the truth: a newer state note, from any instance, is met first.
   */
  const known = new Map<string, Known>();
  const remember = (conversationId: string, entry: Known): void => {
    known.delete(conversationId);
    known.set(conversationId, entry);
    if (known.size > MAX_KNOWN) {
      const oldest = known.keys().next().value;
      if (oldest !== undefined) known.delete(oldest);
    }
  };

  const scan: LiveChats['scan'] = async (conversationId, options = {}) => {
    const { after, signal } = options;
    // Without a cursor and with messages, they are read back to the chat's state note itself.
    const cached =
      after !== undefined || options.messages === false ? known.get(conversationId) : undefined;
    let record: LiveRecord | undefined;
    let activity = 0;
    let newest: string | undefined;
    // Newest first, as they were read.
    const found: PersonMessage[] = [];
    let collecting = true;
    let cursorFound = after === undefined;
    // A message seen before the note older than it, which says whose it is.
    let held: PositionedItem | undefined;
    let before: string | undefined;
    let read = 0;
    let done = false;
    // How many items were considered when the bot's newest one was met before any state note: no
    // chat is going on. The read goes on only for a cursor, whose chat came before that item.
    let over: number | undefined;
    // Whether the read reached the conversation's first item.
    let exhausted = false;
    // Items considered, newest first, and how many were newer than the record's note.
    let considered = 0;
    let depth = 0;
    /** An item of the bot's turns, not of a live chat. */
    const outside = (): void => {
      if (record === undefined) over ??= considered;
      if (cursorFound) done = true;
    };
    const consider = (item: PositionedItem): void => {
      considered += 1;
      const note = storedLiveNote(item);
      const owner = held;
      held = undefined;
      if (owner) {
        const theirs =
          (note?.kind === 'person' && isMessage(owner, 'assistant')) ||
          (note?.kind === 'visitor' && isMessage(owner, 'user'));
        if (!theirs) {
          outside();
          if (done) return;
        }
        if (note?.kind === 'person' && collecting && found.length < MAX_MESSAGES) {
          const text = textOf(owner);
          if (text !== '') {
            found.push({
              id: owner.id,
              text,
              ...(note.name ? { name: note.name } : {}),
              ...(note.avatar ? { avatar: note.avatar } : {}),
              ...(isInstant(owner.at) ? { at: owner.at } : {}),
            });
          }
        }
      }
      if (item.id === after) {
        cursorFound = true;
        collecting = false;
      }
      if (record === undefined && over === undefined && cached && item.id === cached.upTo) {
        // Nothing changed the state since this instance last read it.
        record = cached.record;
        activity = Math.max(activity, cached.activity);
        depth = considered - 1 + cached.depth;
        if (cursorFound) {
          done = true;
          return;
        }
      }
      if (note) {
        if (record === undefined && over === undefined) {
          activity = Math.max(activity, note.at);
          if (note.kind === 'state') {
            record = {
              state: note.state,
              at: note.at,
              target: note.target,
              ...(note.facts ? { facts: note.facts } : {}),
              ...(note.channelOnly ? { channelOnly: note.channelOnly } : {}),
            };
            depth = considered - 1;
            // Without a cursor, the person's messages of this chat are the ones after its state.
            if (after === undefined) collecting = false;
          }
        }
        if ((record !== undefined || over !== undefined) && cursorFound) done = true;
        return;
      }
      // Other notes, and a form's values after its note (a form sent during the chat), say nothing.
      if (item.type === 'message' && item.role === 'developer') return;
      if (isFormValues(item)) return;
      if (isMessage(item, 'user') || isMessage(item, 'assistant')) {
        // Whose it is shows in the next, older item.
        if (item.id === after) return;
        held = item;
        return;
      }
      // A tool call, its output or provider state: a turn ran here.
      outside();
    };
    /**
     * Whether a cursor not met by now is too old, or unknown. Counted in items, not in state notes:
     * `ended`, a long chat's copied note and another chat's notes may all be newer than replies the
     * visitor hasn't seen.
     */
    const pastReach = (): boolean => {
      const from = record ? depth + 1 : over;
      return !cursorFound && from !== undefined && considered - from >= CURSOR_REACH;
    };
    while (!done && !pastReach() && read < MAX_SCAN) {
      const limit = read === 0 ? FIRST_PAGE : NEXT_PAGE;
      const page = await conversations.page(conversationId, { before, limit, signal });
      const items = page.items.toReversed();
      if (read === 0) newest = items[0]?.id;
      read += items.length;
      for (const item of items) {
        consider(item);
        if (done) break;
      }
      if (page.before === undefined || items.length === 0) {
        exhausted = true;
        break;
      }
      before = page.before;
    }
    const latest = record ? Math.max(activity, record.at) : activity;
    if (record && newest) {
      remember(conversationId, { record, activity: latest, upTo: newest, depth });
    } else {
      known.delete(conversationId);
    }
    return {
      ...(record ? { record } : {}),
      activity: latest,
      messages: found.toReversed(),
      ...(newest ? { newest } : {}),
      depth: record ? depth : considered,
      capped: record === undefined && over === undefined && !exhausted,
    };
  };

  /** The state in the newest note that names this target; undefined for a chat never noted. */
  const noted = async (
    conversationId: string,
    target: string,
  ): Promise<LiveRecord['state'] | undefined> => {
    let before: string | undefined;
    for (let read = 0; read < MAX_SCAN; ) {
      const page = await conversations.page(conversationId, { before, limit: NEXT_PAGE });
      for (const item of page.items.toReversed()) {
        const note = storedLiveNote(item);
        if (note?.kind === 'state' && note.target === target) return note.state;
      }
      read += page.items.length;
      if (page.before === undefined || page.items.length === 0) return undefined;
      before = page.before;
    }
    return undefined;
  };

  /** Tells the channel a chat ended; a failure is reported, never thrown. */
  const close = async (target: string, reason: LiveEndReason): Promise<void> => {
    const to = channelOf(target);
    if (!to) return;
    try {
      await withDeadline(HANDOFF_DEADLINE_MS, (signal) => to.close(target, reason, signal));
    } catch (error) {
      report('close a live chat', error);
    }
  };

  /** Tells the channel once that a chat is over for the visitor: deleted, or ended before. */
  const gone = async (target: string): Promise<void> => {
    const to = channelOf(target);
    if (!to) return;
    const claim = await limits.claimLiveEnd(
      await (await config.tokens()).pseudonym(`live-gone:${to.name}:${target}`),
    );
    if (claim) await close(target, 'gone');
  };

  /**
   * Appends a chat's end and tells the channel, once across requests, then the list follows in the
   * background. `list: false` leaves the list to the caller. A `missed` note of a chat whose
   * request has facts comes with the offer of a bot with `handoff.unavailable.afterMissed`, in the
   * same append (ADR-0056, decision 4). Its words are resolved only once the claim is taken.
   */
  const end = async (
    bot: Bot,
    conversationId: string,
    record: LiveRecord,
    state: 'ended' | 'missed',
    reason: LiveEndReason,
    options: { readonly expect?: number | undefined; readonly list?: boolean | undefined } = {},
  ): Promise<boolean> => {
    const target = record.target;
    const tokens = await config.tokens();
    const key = await tokens.pseudonym(`live-end:${conversationId}:${target ?? ''}:${record.at}`);
    const claim = await limits.claimLiveEnd(key);
    // Another request is ending it right now: the chat is over all the same.
    if (!claim) return false;
    let offer: StoredItem[];
    try {
      offer =
        state === 'missed' && record.facts
          ? await missedOfferItems(
              bot,
              { conversationId, target: target ?? '', at: record.at, facts: record.facts },
              tokens,
              config.onError,
              settingsOf(bot).message,
            )
          : [];
      await conversations.append(
        conversationId,
        [liveStateNote(state, now(), target ?? '', undefined, record.channelOnly), ...offer],
        options.expect === undefined ? {} : { expect: options.expect },
      );
    } catch (error) {
      await claim.release().catch(() => undefined);
      throw error;
    }
    // The next turn's model reads the offer's words.
    if (offer.length > 0) await count(conversationId, offer);
    if (target) await close(target, reason);
    if (target && options.list !== false) {
      background(listOver(bot, conversationId, target, state, record.at, record));
    }
    return true;
  };

  const settle: LiveChats['settle'] = async (bot, conversationId, found, options = {}) => {
    const { record, depth } = found;
    const live = bot.handoff?.live;
    const unknown = record === undefined && found.capped && live !== undefined;
    const as = (next: LiveRecord | undefined, expired: boolean): LiveStatus => ({
      record: next,
      expired,
      unknown: unknown && next === undefined,
      depth,
    });
    const time = now();
    // The values in effect now, so an open chat follows the console's new ones (ADR-0057).
    const { waitMinutes, idleMinutes } = settingsOf(bot);
    if (unknown) {
      // No state within reach, so no target to tell: quiet for `idleMinutes`, it is over.
      if (time - found.activity < idleMinutes * 60_000) return as(undefined, false);
      const lost: LiveRecord = { state: 'live', at: found.activity };
      await end(bot, conversationId, lost, 'ended', 'idle', options);
      return as({ state: 'ended', at: time }, true);
    }
    if (!record || !live || !isActive(record.state)) return as(record, false);
    if (record.state === 'waiting' && time - record.at >= waitMinutes * 60_000) {
      await end(bot, conversationId, record, 'missed', 'missed', options);
      return as({ ...record, state: 'missed', at: time }, true);
    }
    if (record.state === 'live' && time - found.activity >= idleMinutes * 60_000) {
      await end(bot, conversationId, record, 'ended', 'idle', options);
      return as({ ...record, state: 'ended', at: time }, true);
    }
    return as(record, false);
  };

  /** Chats whose entry this instance wrote on a visitor's read, newest last: once each. */
  const repaired = new Set<string>();
  const repair = (bot: Bot, conversationId: string, found: LiveScan, status: LiveStatus): void => {
    const record = status.record;
    if (!admin || !record?.target || !isActive(record.state)) return;
    const key = `${conversationId} ${record.target}`;
    if (repaired.has(key)) return;
    repaired.add(key);
    if (repaired.size > MAX_KNOWN) {
      const oldest = repaired.values().next().value;
      if (oldest !== undefined) repaired.delete(oldest);
    }
    background(
      listActive(
        bot,
        conversationId,
        record.target,
        record,
        record.state,
        record.at,
        found.activity,
      ),
    );
  };

  const read: LiveChats['read'] = async (bot, conversationId, options = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      const info =
        attempt === 1 && options.info
          ? options.info
          : await conversations.info(conversationId, options.signal);
      const found = await scan(conversationId, options);
      try {
        const status = await settle(bot, conversationId, found, { expect: info?.version });
        if (options.repair) repair(bot, conversationId, found, status);
        return { found, status };
      } catch (error) {
        // Something landed between the read and the timeout's note: read it again.
        if (!(error instanceof VersionConflictError) || attempt >= SETTLE_ATTEMPTS) throw error;
      }
    }
  };

  const status: LiveChats['status'] = async (bot, conversationId, signal) =>
    (await read(bot, conversationId, { messages: false, signal })).status;

  /**
   * Stores what the visitor wrote to `target`. In a long chat its state note comes forward with it
   * (see `MAX_SCAN`), as it stands now: the chat may have ended, or a person joined, while the
   * channel took the message. OpenAI's store keeps no versions, so there a change between this read
   * and the append can still be overwritten.
   */
  const store = async (
    conversationId: string,
    target: string,
    items: readonly StoredItem[],
    long: boolean,
  ): Promise<void> => {
    const append = async (): Promise<void> => {
      if (!long) {
        await conversations.append(conversationId, items);
        return;
      }
      const info = await conversations.info(conversationId);
      const { record } = await scan(conversationId, { messages: false });
      const current = record && isActive(record.state) && record.target === target;
      await conversations.append(
        conversationId,
        current
          ? [
              liveStateNote(record.state, record.at, target, record.facts, record.channelOnly),
              ...items,
            ]
          : items,
        { expect: info?.version },
      );
    };
    await retrying(append, now() + VISITOR_RETRY_MS, now, sleep);
  };

  /**
   * Counts stored live messages, their notes included, toward the next turn's reservation. A
   * failure is reported, never thrown: the message is stored and sent, and a retry would double it.
   */
  const count = async (conversationId: string, items: readonly StoredItem[]): Promise<void> => {
    const chars = items.reduce((sum, item) => sum + textOf(item).length, 0);
    try {
      await limits.countLiveText(conversationId, chars);
    } catch (error) {
      config.onError(
        new AskdareError('internal_error', {
          message: `A live message could not be counted for the token budgets: ${hookError(error)}.`,
        }),
      );
    }
  };

  /** Applies one inbound event, retrying while the conversation is busy or not noted yet. */
  const apply = async (event: LiveEvent, source: LiveChannel): Promise<void> => {
    const tokens = await config.tokens();
    const claim = await limits.claimLiveEvent(
      await tokens.pseudonym(`live-event:${source.name}:${event.id}`),
    );
    if (!claim) return;
    const reference = await tokens.openLiveReference(event.ref, liveBots);
    const bot = reference && config.bots.get(reference.botId);
    if (!reference || !bot?.handoff?.live) {
      await gone(event.target);
      return;
    }
    // Who the person is, name and picture, is kept only for a bot that shows it.
    const { names } = settingsOf(bot);
    const identity = (event: LiveEvent): [name: string | undefined, avatar: string | undefined] =>
      names && event.kind === 'message' ? [event.name, event.avatar] : [undefined, undefined];
    const { conversationId } = reference;
    // A reply to a chat the model opened can arrive before its turn ends and notes the chat; the
    // turn may run up to `turnTimeoutMs`, so the event waits that long (`young` below).
    const noteBy = (reference.issuedAt ?? 0) + bot.limits.turnTimeoutMs + NOTE_GRACE_MS;
    const deadline = Math.max(now() + INBOUND_RETRY_MS, noteBy);
    try {
      await retrying(
        async () => {
          const info = await conversations.info(conversationId);
          if (!info || info.botId !== bot.id) throw new Gone();
          const found = await scan(conversationId, { messages: false });
          const { record, expired, unknown } = await settle(bot, conversationId, found, {
            expect: info.version,
          });
          if (expired) return;
          const time = now();
          if (unknown) {
            // A long chat whose state is out of reach: the sealed reference is this
            // conversation's, so the person's event notes the chat again, with its target. The
            // note that held its place is out of reach too, so the bot's place now decides it.
            const restated = liveStateNote(
              event.kind === 'end' ? 'ended' : 'live',
              time,
              event.target,
              undefined,
              placeOf(bot)?.console !== true,
            );
            const items =
              event.kind === 'end'
                ? [restated]
                : [restated, ...personItems(event.text, time, ...identity(event))];
            await conversations.append(conversationId, items, { expect: info.version });
            if (event.kind === 'end') {
              await close(event.target, 'person');
              background(listOver(bot, conversationId, event.target, 'ended', time));
            } else {
              await count(conversationId, items);
              // `by` keeps the colleague's name for the team, whatever `names` says.
              background(
                listActive(
                  bot,
                  conversationId,
                  event.target,
                  undefined,
                  'live',
                  time,
                  time,
                  event.name,
                ),
              );
            }
            return;
          }
          if (record === undefined || record.target !== event.target) {
            // Another chat is going on here, or none: this one is over, unless it was opened
            // moments ago by a model's call in a turn that hasn't noted it yet.
            if (record && isActive(record.state)) throw new Gone();
            if (now() >= noteBy) throw new Gone();
            // An active note means that the turn noted the chat after the read above: read again.
            const state = await noted(conversationId, event.target);
            if (state !== undefined && !isActive(state)) throw new Gone();
            throw new NotNoted();
          }
          if (!isActive(record.state)) {
            if (event.kind === 'message') throw new Gone();
            return;
          }
          if (event.kind === 'end') {
            await end(bot, conversationId, record, 'ended', 'person', { expect: info.version });
            return;
          }
          // The first message of a person moves `waiting` to `live`, in the same append; in a
          // long chat, the state note comes forward with it, so it stays within a scan's reach.
          const items = [
            ...(record.state === 'waiting'
              ? [liveStateNote('live', time, event.target, undefined, record.channelOnly)]
              : found.depth >= REFRESH_DEPTH
                ? [
                    liveStateNote(
                      record.state,
                      record.at,
                      event.target,
                      undefined,
                      record.channelOnly,
                    ),
                  ]
                : []),
            ...personItems(event.text, time, ...identity(event)),
          ];
          await conversations.append(conversationId, items, { expect: info.version });
          await count(conversationId, items);
          background(
            listActive(
              bot,
              conversationId,
              event.target,
              record,
              'live',
              record.at,
              time,
              event.name,
            ),
          );
        },
        deadline,
        now,
        sleep,
      );
    } catch (error) {
      if (error instanceof Gone || error instanceof NotNoted) {
        await gone(event.target);
        return;
      }
      if (error instanceof AskdareError && error.code === 'not_found') {
        await gone(event.target);
        return;
      }
      // Not applied: the vendor's retry of this event may try again.
      await claim.release().catch(() => undefined);
      report('apply an inbound event', error);
    }
  };

  return {
    channel,
    scan,
    settle,
    status,
    read,

    async open(bot, report_) {
      if (!channel) return undefined;
      const tokens = await config.tokens();
      const ref = await tokens.sealLiveReference({
        botId: bot.id,
        conversationId: report_.conversationId,
        handoffId: report_.id,
      });
      try {
        const target = await withDeadline(HANDOFF_DEADLINE_MS, (signal) =>
          channel.open(report_, { ref, signal }),
        );
        if (typeof target !== 'string' || !LIVE_TARGET.test(target)) {
          throw new TypeError('open() resolved to a target outside [A-Za-z0-9._:-]{1,128}');
        }
        if (forConsole(target)) {
          throw new TypeError('open() resolved to a target that only the admin console may have');
        }
        return { target, at: now() };
      } catch (error) {
        report('open a live chat', error);
        return undefined;
      }
    },

    async post(report_) {
      if (!channel) throw new TypeError('There is no live channel to post the request to.');
      await withDeadline(HANDOFF_DEADLINE_MS, () => channel.open(report_));
    },

    async earlier(bot, conversationId, target, report_, collect) {
      if (!channel || forConsole(target)) return;
      const what = 'post the earlier conversation';
      const controller = new AbortController();
      const { signal } = controller;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () =>
            controller.abort(
              new DOMException('The earlier messages took too long.', 'TimeoutError'),
            ),
          EARLIER_DEADLINE_MS,
        );
        grace = setTimeout(
          () => reject(new DOMException('The live channel took too long.', 'TimeoutError')),
          EARLIER_DEADLINE_MS + EARLIER_GRACE_MS,
        );
      });
      // Only raced: once the work has settled, nobody waits for it.
      late.catch(() => undefined);
      // Reads only: no timeout's note, no word to the channel, and a failed read throws.
      const active = async (): Promise<boolean> => {
        const info = await conversations.info(conversationId, signal);
        if (!info || info.botId !== bot.id) return false;
        // A capped scan has no record, so a chat whose state is out of reach counts as over.
        const { record } = await scan(conversationId, { messages: false, signal });
        return record?.target === target && isActive(record.state);
      };
      try {
        const found = await Promise.race([collect(signal), late]);
        if (found.failure !== undefined) report(what, found.failure);
        // Out of time while reading: the channel isn't called.
        if (signal.aborted) {
          if (found.failure === undefined) report(what, signal.reason);
          return;
        }
        const earlier = channel.earlier;
        if (typeof earlier !== 'function') return;
        await Promise.race([
          earlier.call(
            channel,
            target,
            { report: report_, messages: found.messages, omitted: found.omitted, active },
            signal,
          ),
          late,
        ]);
      } catch (error) {
        report(what, error);
      } finally {
        clearTimeout(deadline);
        clearTimeout(grace);
      }
    },

    async write(bot, conversationId, before, message) {
      await limits.takeLiveMessage(bot, {
        subject: message.subject,
        clientIp: message.clientIp,
        conversationId,
      });
      let { text } = message;
      let current: LiveStatus = before;
      if (message.check) {
        text = await message.check(text);
        // A check may take as long as a turn: the chat may have ended meanwhile.
        current = await status(bot, conversationId);
      }
      const { record } = current;
      if (!record || !isActive(record.state)) throw liveChatEnded();
      const { state, target } = record;
      if (!target) throw new AskdareError('internal_error');
      const at = now();
      const to = channelOf(target);
      if (to) {
        try {
          await withDeadline(HANDOFF_DEADLINE_MS, (signal) =>
            to.send(target, { text, at }, signal),
          );
        } catch (error) {
          report('send a visitor’s message', error);
          throw new AskdareError('upstream_error', {
            message: 'Your message could not reach the team. Please try again.',
          });
        }
      }
      const items = visitorItems(text, at);
      await store(conversationId, target, items, current.depth >= REFRESH_DEPTH);
      await count(conversationId, items);
      background(
        listActive(
          bot,
          conversationId,
          target,
          record,
          state === 'live' ? 'live' : 'waiting',
          record.at,
          at,
        ),
      );
    },

    async inbound(request, clientIp) {
      if (!channel) throw new AskdareError('not_found');
      await limits.checkInbound(clientIp);
      const bytes = await readBytes(request, INBOUND_MAX_BYTES, {
        message: 'Request body is too large.',
      });
      const copy = new Request(request.url, {
        method: 'POST',
        headers: request.headers,
        body: bytes,
      });
      let receipt: Awaited<ReturnType<LiveChannel['receive']>>;
      try {
        receipt = await withDeadline(RECEIVE_TIMEOUT_MS, () => channel.receive(copy));
      } catch {
        // Not the vendor's, or not readable: nothing is applied, and nothing says why.
        throw new AskdareError('unauthorized');
      }
      if (!(receipt?.response instanceof Response)) throw new AskdareError('unauthorized');
      const events = (Array.isArray(receipt.events) ? receipt.events : [])
        .slice(0, MAX_LIVE_EVENTS)
        .flatMap((event) => checkedLiveEvent(event, avatarOrigins) ?? [])
        .filter((event) => !forConsole(event.target));
      if (events.length > 0) {
        // After the response, within the vendor's deadline; one by one, in the vendor's order.
        const work = (async () => {
          for (const event of events) {
            await apply(event, channel).catch((error: unknown) =>
              report('apply an inbound event', error),
            );
          }
        })();
        config.waitUntil?.(work);
      }
      return receipt.response;
    },

    async reply(bot, conversationId, message) {
      limits.checkAdmin();
      const { id, target } = message;
      if (!REPLY_ID.test(id) || !LIVE_TARGET.test(target)) {
        throw new AskdareError('invalid_input', {
          message: 'The reply has a malformed ID or target.',
        });
      }
      // Measured before any cut: a reply too long is refused, never shortened without a word.
      const text = typeof message.text === 'string' ? cleanLiveText(message.text) : '';
      if (text === '' || text.length > MAX_LIVE_TEXT) {
        throw new AskdareError('invalid_input', {
          message: `A reply must be between 1 and ${MAX_LIVE_TEXT} characters.`,
        });
      }
      const name = personName(message.name);
      const live = bot.handoff?.live;
      if (!live) throw new AskdareError('not_found');
      const tokens = await config.tokens();
      const key = await tokens.pseudonym(`console-reply:${conversationId}:${id}`);
      const claim = await limits.claimConsoleReply(key);
      // The same reply again: stored already, or still on its way.
      if (!claim) return (await limits.consoleReplyStored(key)) ? 'stored' : 'busy';
      try {
        await limits.takeConsoleReply(await tokens.pseudonym(`console-replier:${message.subject}`));
      } catch (error) {
        await claim.release().catch(() => undefined);
        throw error;
      }
      // The visitor sees a name only with `names`, whichever place answers.
      const shown = settingsOf(bot).names ? name : undefined;
      type Attempt =
        | {
            readonly kind: 'stored';
            readonly items: readonly StoredItem[];
            readonly at: number;
            readonly openedAt: number;
            readonly record: LiveRecord | undefined;
          }
        | { readonly kind: 'ended'; readonly record: LiveRecord | undefined }
        /** `gone`: the store has no such conversation. Otherwise it is another bot's. */
        | { readonly kind: 'deleted'; readonly gone: boolean }
        /** A chat the console doesn't answer (ADR-0057). */
        | { readonly kind: 'refused' };
      const controller = new AbortController();
      const { signal } = controller;
      const timer = setTimeout(
        () => controller.abort(new DOMException('The reply took too long.', 'TimeoutError')),
        HANDOFF_DEADLINE_MS,
      );
      let result: Attempt;
      try {
        result = await retrying(
          async (): Promise<Attempt> => {
            const info = await bounded(signal, conversations.info(conversationId, signal));
            if (!info || info.botId !== bot.id) return { kind: 'deleted', gone: !info };
            const found = await bounded(signal, scan(conversationId, { messages: false, signal }));
            if (!consoleActs(bot, target, found)) return { kind: 'refused' };
            const { record, expired, unknown } = await bounded(
              signal,
              settle(bot, conversationId, found, { expect: info.version }),
            );
            if (expired) return { kind: 'ended', record };
            const time = now();
            let items: StoredItem[];
            if (unknown) {
              // A long chat whose state is out of reach: the reply notes it again with its target.
              items = [liveStateNote('live', time, target), ...personItems(text, time, shown)];
            } else {
              if (!record || !isActive(record.state) || record.target !== target) {
                return { kind: 'ended', record };
              }
              items = [
                ...(record.state === 'waiting'
                  ? [liveStateNote('live', time, target)]
                  : found.depth >= REFRESH_DEPTH
                    ? [liveStateNote(record.state, record.at, target)]
                    : []),
                ...personItems(text, time, shown),
              ];
            }
            await bounded(
              signal,
              conversations.append(conversationId, items, { expect: info.version, signal }),
            );
            return { kind: 'stored', items, at: time, openedAt: record?.at ?? time, record };
          },
          now() + HANDOFF_DEADLINE_MS,
          now,
          sleep,
        );
      } catch (error) {
        await claim.release().catch(() => undefined);
        if (retryable(error) || signal.aborted) return 'busy';
        config.onError(
          new AskdareError('internal_error', {
            message: `A reply from the admin console could not be stored: ${hookError(error)}.`,
          }),
        );
        throw new AskdareError('internal_error', { message: 'The reply could not be stored.' });
      } finally {
        clearTimeout(timer);
      }
      if (result.kind === 'refused') {
        await claim.release().catch(() => undefined);
        throw new AskdareError('not_found');
      }
      if (result.kind !== 'stored') {
        await claim.release().catch(() => undefined);
        // Every entry is written for its conversation's own bot, so another bot's conversation has
        // no entry of this one to correct.
        await (result.kind === 'deleted'
          ? result.gone
            ? listOver(bot, conversationId, target, 'ended', 0)
            : undefined
          : listFound(bot, conversationId, target, result.record));
        return result.kind;
      }
      const at = result.at;
      await limits.markConsoleReply(key).catch((error: unknown) => {
        config.onError(
          new AskdareError('internal_error', {
            message: `A stored reply from the admin console could not be marked: ${hookError(error)}.`,
          }),
        );
      });
      await count(conversationId, result.items);
      await listActive(
        bot,
        conversationId,
        target,
        result.record,
        'live',
        result.openedAt,
        at,
        name,
      );
      const to = channelOf(target);
      const post = to?.post;
      if (to && post) {
        // After the append and in the background: the thread's copy never changes the answer.
        const work = withDeadline(POST_DEADLINE_MS, (postSignal) =>
          post.call(to, target, { text, ...(shown ? { name: shown } : {}), at }, postSignal),
        ).catch((error: unknown) => report('post a reply from the admin console', error));
        config.waitUntil?.(work);
      }
      return 'stored';
    },

    async endChat(bot, conversationId, chat) {
      limits.checkAdmin();
      const { target } = chat;
      if (!LIVE_TARGET.test(target)) {
        throw new AskdareError('invalid_input', { message: 'The chat has a malformed target.' });
      }
      if (!bot.handoff?.live) throw new AskdareError('not_found');
      type Attempt =
        | { readonly kind: 'ended' }
        | { readonly kind: 'over'; readonly record: LiveRecord | undefined }
        /** `gone`: the store has no such conversation. Otherwise it is another bot's. */
        | { readonly kind: 'deleted'; readonly gone: boolean }
        /** A chat the console doesn't answer (ADR-0057). */
        | { readonly kind: 'refused' };
      const controller = new AbortController();
      const { signal } = controller;
      const timer = setTimeout(
        () => controller.abort(new DOMException('Ending the chat took too long.', 'TimeoutError')),
        HANDOFF_DEADLINE_MS,
      );
      let result: Attempt;
      try {
        result = await retrying(
          async (): Promise<Attempt> => {
            const info = await bounded(signal, conversations.info(conversationId, signal));
            if (!info || info.botId !== bot.id) return { kind: 'deleted', gone: !info };
            const found = await bounded(signal, scan(conversationId, { messages: false, signal }));
            if (!consoleActs(bot, target, found)) return { kind: 'refused' };
            const { record, expired, unknown } = await bounded(
              signal,
              settle(bot, conversationId, found, { expect: info.version }),
            );
            if (expired) return { kind: 'over', record };
            if (unknown) {
              // Out of reach, the entry's target says which chat it is, as a person's end event does.
              await bounded(
                signal,
                conversations.append(conversationId, [liveStateNote('ended', now(), target)], {
                  expect: info.version,
                  signal,
                }),
              );
              await close(target, 'person');
              return { kind: 'over', record: undefined };
            }
            if (!record || !isActive(record.state) || record.target !== target) {
              return { kind: 'over', record };
            }
            const ended = await bounded(
              signal,
              end(bot, conversationId, record, 'ended', 'person', {
                expect: info.version,
                list: false,
              }),
            );
            // Another request is ending it right now: the chat is over all the same.
            return ended ? { kind: 'ended' } : { kind: 'over', record: undefined };
          },
          now() + HANDOFF_DEADLINE_MS,
          now,
          sleep,
        );
      } catch (error) {
        if (retryable(error) || signal.aborted) return 'busy';
        config.onError(
          new AskdareError('internal_error', {
            message: `A live chat could not be ended from the admin console: ${hookError(error)}.`,
          }),
        );
        throw new AskdareError('internal_error', { message: 'The chat could not be ended.' });
      } finally {
        clearTimeout(timer);
      }
      if (result.kind === 'refused') throw new AskdareError('not_found');
      if (result.kind === 'over') {
        await listFound(bot, conversationId, target, result.record);
        return 'ended';
      }
      // As in `reply`: another bot's conversation has no entry of this one.
      if (result.kind === 'ended' || result.gone) {
        await listOver(bot, conversationId, target, 'ended', 0);
      }
      return result.kind;
    },

    canJoin,

    async join(bot, conversationId, message) {
      limits.checkAdmin();
      const { id } = message;
      if (!REPLY_ID.test(id)) {
        throw new AskdareError('invalid_input', { message: 'The message has a malformed ID.' });
      }
      // Measured before any cut, as a reply is.
      const text = typeof message.text === 'string' ? cleanLiveText(message.text) : '';
      if (text === '' || text.length > MAX_LIVE_TEXT) {
        throw new AskdareError('invalid_input', {
          message: `A message must be between 1 and ${MAX_LIVE_TEXT} characters.`,
        });
      }
      if (!canJoin(bot)) throw new AskdareError('not_found');
      const name = personName(message.name);
      const tokens = await config.tokens();
      // The reply's key: the page sends a resend of either under the same ID.
      const key = await tokens.pseudonym(`console-reply:${conversationId}:${id}`);
      const claim = await limits.claimConsoleReply(key);
      if (!claim) return { kind: (await limits.consoleReplyStored(key)) ? 'stored' : 'busy' };
      try {
        await limits.takeConsoleReply(await tokens.pseudonym(`console-replier:${message.subject}`));
      } catch (error) {
        await claim.release().catch(() => undefined);
        throw error;
      }
      // A turn's hold (ADR-0054, decision 4): an answer that is streaming finishes first, and its
      // writes never meet the person's note halfway.
      let release: () => Promise<void>;
      try {
        release = await limits.lockConversation(bot, conversationId);
      } catch (error) {
        await claim.release().catch(() => undefined);
        if (error instanceof AskdareError && error.code === 'rate_limited') return { kind: 'busy' };
        throw error;
      }
      const shown = settingsOf(bot).names ? name : undefined;
      type Attempt =
        | {
            readonly kind: 'stored';
            readonly items: readonly StoredItem[];
            readonly target: string;
            readonly at: number;
          }
        | { readonly kind: 'open' | 'deleted' }
        /** The playground's or eval's conversation: nobody there is told or can be helped. */
        | { readonly kind: 'refused' };
      const controller = new AbortController();
      const { signal } = controller;
      const timer = setTimeout(
        () => controller.abort(new DOMException('The join took too long.', 'TimeoutError')),
        HANDOFF_DEADLINE_MS,
      );
      let result: Attempt;
      try {
        result = await retrying(
          async (): Promise<Attempt> => {
            const info = await bounded(signal, conversations.info(conversationId, signal));
            if (!info || info.botId !== bot.id) return { kind: 'deleted' };
            if (info.owner.startsWith('admin:') || info.owner.startsWith('eval:')) {
              return { kind: 'refused' };
            }
            const found = await bounded(signal, scan(conversationId, { messages: false, signal }));
            const { record, unknown } = await bounded(
              signal,
              settle(bot, conversationId, found, { expect: info.version }),
            );
            if (unknown || (record && isActive(record.state))) return { kind: 'open' };
            const time = now();
            const target = joinTarget(bot, conversationId);
            const items = [liveStateNote('live', time, target), ...personItems(text, time, shown)];
            await bounded(
              signal,
              conversations.append(conversationId, items, { expect: info.version, signal }),
            );
            return { kind: 'stored', items, target, at: time };
          },
          now() + HANDOFF_DEADLINE_MS,
          now,
          sleep,
        );
      } catch (error) {
        await claim.release().catch(() => undefined);
        if (retryable(error) || signal.aborted) return { kind: 'busy' };
        config.onError(
          new AskdareError('internal_error', {
            message: `A message that joins a chat from the admin console could not be stored: ${hookError(error)}.`,
          }),
        );
        throw new AskdareError('internal_error', { message: 'The message could not be stored.' });
      } finally {
        clearTimeout(timer);
        await release().catch((error: unknown) => {
          config.onError(
            new AskdareError('internal_error', {
              message: `A conversation could not be released after a join: ${hookError(error)}.`,
            }),
          );
        });
      }
      if (result.kind !== 'stored') {
        await claim.release().catch(() => undefined);
        if (result.kind === 'refused') throw new AskdareError('not_found');
        return { kind: result.kind };
      }
      const { target, at } = result;
      await limits.markConsoleReply(key).catch((error: unknown) => {
        config.onError(
          new AskdareError('internal_error', {
            message: `A stored message that joins a chat could not be marked: ${hookError(error)}.`,
          }),
        );
      });
      await count(conversationId, result.items);
      // `by` keeps the colleague's name for the team, whatever `names` says.
      await listActive(bot, conversationId, target, undefined, 'live', at, at, name);
      const to = channelOf(target);
      const post = to?.post;
      if (to && post) {
        const work = withDeadline(POST_DEADLINE_MS, (postSignal) =>
          post.call(to, target, { text, ...(shown ? { name: shown } : {}), at }, postSignal),
        ).catch((error: unknown) => report('post a message that joins a chat', error));
        config.waitUntil?.(work);
      }
      return { kind: 'stored', chat: { target, at } };
    },
  };
}

class Gone extends Error {
  override readonly name = 'Gone';
}

/** A person's message as `POST /live` and the history return it. */
export function personMessage(message: PersonMessage, names: boolean): HistoryMessage {
  return {
    id: message.id,
    role: 'assistant',
    text: message.text,
    citations: [],
    attachments: 0,
    author: 'person',
    ...(names && message.name ? { name: message.name } : {}),
    ...(names && message.avatar ? { avatar: message.avatar } : {}),
    ...(message.at === undefined ? {} : { at: message.at }),
  };
}
