/**
 * Live chat on the server (ADR-0044): the live state read from the conversation's notes, its
 * timeouts, the visitor's messages to the person, and the live channel's inbound events. Nothing
 * here logs a message's text, a person's name or a target: failures are reported by their error's
 * class name only, since a channel's error may quote what it was sending.
 */
import type { Bot } from '../bot/define-bot';
import {
  isFormValues,
  type LiveState,
  liveStateNote,
  personItems,
  storedLiveNote,
  visitorItems,
} from '../conversations/handoff-notes';
import {
  type ConversationStore,
  type PositionedItem,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import {
  checkedLiveEvent,
  LIVE_TARGET,
  type LiveChannel,
  type LiveEndReason,
  type LiveEvent,
  MAX_LIVE_EVENTS,
} from '../handoff/live';
import { type ChatHandoffReport, HANDOFF_DEADLINE_MS } from '../handoff/report';
import type { Limits } from '../limits/limits';
import type { HistoryMessage } from '../protocol/history';
import type { TokenService } from '../security/tokens';
import type { EarlierMessages } from './earlier-conversation';
import { readBytes } from './http';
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
  readonly channel: LiveChannel;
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
  readonly channel: LiveChannel;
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
    },
  ): Promise<{ readonly found: LiveScan; readonly status: LiveStatus }>;
  /**
   * Opens a live chat for a handoff: the sealed reference, then the channel's `open()` within
   * ADR-0030's ten seconds. Undefined when it failed; `onError` hears the error's name.
   */
  open(
    bot: Bot,
    report: ChatHandoffReport,
  ): Promise<{ readonly target: string; readonly at: number } | undefined>;
  /** The channel's one-way post, for a bot without live chat and an app without `onHandoff`. */
  post(report: ChatHandoffReport): Promise<void>;
  /**
   * The conversation before the request, to the chat's `target` through the channel's
   * `earlier()`, for a bot with `handoff.live.wholeConversation`. `collect` reads the messages
   * with the signal, which aborts at `EARLIER_DEADLINE_MS`. Never throws and never writes:
   * `onError` hears each failure by its error's name.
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
   * conversation. `check` resolves to the text to send and store, or throws what the visitor sees;
   * it runs once a message. Absent for a bot without input checks.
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
}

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
  const now = config.now ?? Date.now;
  const sleep =
    config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const liveBots = [...config.bots.values()].filter((bot) => bot.handoff?.live).map((b) => b.id);
  const avatarOrigins = channel.avatarOrigins ?? [];
  for (const bot of config.bots.values()) {
    if (bot.handoff?.live?.wholeConversation && typeof channel.earlier !== 'function') {
      throw new TypeError(
        `[askdare] Bot "${bot.id}" turns handoff.live.wholeConversation on, but the live channel "${channel.name}" has no earlier() method.`,
      );
    }
  }

  const report = (what: string, error: unknown): void => {
    config.onError(
      new AskdareError('internal_error', {
        message: `The live channel "${channel.name}" failed to ${what}: ${hookError(error)}.`,
      }),
    );
  };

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
            record = { state: note.state, at: note.at, target: note.target };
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
    try {
      await withDeadline(HANDOFF_DEADLINE_MS, (signal) => channel.close(target, reason, signal));
    } catch (error) {
      report('close a live chat', error);
    }
  };

  /** Tells the channel once that a chat is over for the visitor: deleted, or ended before. */
  const gone = async (target: string): Promise<void> => {
    const claim = await limits.claimLiveEnd(
      await (await config.tokens()).pseudonym(`live-gone:${channel.name}:${target}`),
    );
    if (claim) await close(target, 'gone');
  };

  /** Appends a chat's end and tells the channel, once across requests. */
  const end = async (
    conversationId: string,
    record: LiveRecord,
    state: 'ended' | 'missed',
    reason: LiveEndReason,
    options: { readonly expect?: number | undefined } = {},
  ): Promise<boolean> => {
    const target = record.target;
    const key = await (await config.tokens()).pseudonym(
      `live-end:${conversationId}:${target ?? ''}:${record.at}`,
    );
    const claim = await limits.claimLiveEnd(key);
    // Another request is ending it right now: the chat is over all the same.
    if (!claim) return false;
    try {
      await conversations.append(
        conversationId,
        [liveStateNote(state, now(), target ?? '')],
        options.expect === undefined ? {} : { expect: options.expect },
      );
    } catch (error) {
      await claim.release().catch(() => undefined);
      throw error;
    }
    if (target) await close(target, reason);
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
    if (unknown) {
      // No state within reach, so no target to tell: quiet for `idleMinutes`, it is over.
      if (time - found.activity < live.idleMinutes * 60_000) return as(undefined, false);
      const lost: LiveRecord = { state: 'live', at: found.activity };
      await end(conversationId, lost, 'ended', 'idle', options);
      return as({ state: 'ended', at: time }, true);
    }
    if (!record || !live || !isActive(record.state)) return as(record, false);
    if (record.state === 'waiting' && time - record.at >= live.waitMinutes * 60_000) {
      await end(conversationId, record, 'missed', 'missed', options);
      return as({ ...record, state: 'missed', at: time }, true);
    }
    if (record.state === 'live' && time - found.activity >= live.idleMinutes * 60_000) {
      await end(conversationId, record, 'ended', 'idle', options);
      return as({ ...record, state: 'ended', at: time }, true);
    }
    return as(record, false);
  };

  const read: LiveChats['read'] = async (bot, conversationId, options = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      const info = await conversations.info(conversationId, options.signal);
      const found = await scan(conversationId, options);
      try {
        return {
          found,
          status: await settle(bot, conversationId, found, { expect: info?.version }),
        };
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
        current ? [liveStateNote(record.state, record.at, target), ...items] : items,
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
  const apply = async (event: LiveEvent): Promise<void> => {
    const tokens = await config.tokens();
    const claim = await limits.claimLiveEvent(
      await tokens.pseudonym(`live-event:${channel.name}:${event.id}`),
    );
    if (!claim) return;
    const reference = await tokens.openLiveReference(event.ref, liveBots);
    const bot = reference && config.bots.get(reference.botId);
    if (!reference || !bot?.handoff?.live) {
      await gone(event.target);
      return;
    }
    const live = bot.handoff.live;
    // Who the person is, name and picture, is kept only for a bot that shows it.
    const identity = (event: LiveEvent): [name: string | undefined, avatar: string | undefined] =>
      live.names && event.kind === 'message' ? [event.name, event.avatar] : [undefined, undefined];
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
            // conversation's, so the person's event notes the chat again, with its target.
            const restated = liveStateNote(
              event.kind === 'end' ? 'ended' : 'live',
              time,
              event.target,
            );
            const items =
              event.kind === 'end'
                ? [restated]
                : [restated, ...personItems(event.text, time, ...identity(event))];
            await conversations.append(conversationId, items, { expect: info.version });
            if (event.kind === 'end') await close(event.target, 'person');
            else await count(conversationId, items);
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
            await end(conversationId, record, 'ended', 'person', { expect: info.version });
            return;
          }
          // The first message of a person moves `waiting` to `live`, in the same append; in a
          // long chat, the state note comes forward with it, so it stays within a scan's reach.
          const items = [
            ...(record.state === 'waiting'
              ? [liveStateNote('live', time, event.target)]
              : found.depth >= REFRESH_DEPTH
                ? [liveStateNote(record.state, record.at, event.target)]
                : []),
            ...personItems(event.text, time, ...identity(event)),
          ];
          await conversations.append(conversationId, items, { expect: info.version });
          await count(conversationId, items);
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
        return { target, at: now() };
      } catch (error) {
        report('open a live chat', error);
        return undefined;
      }
    },

    async post(report_) {
      await withDeadline(HANDOFF_DEADLINE_MS, () => channel.open(report_));
    },

    async earlier(bot, conversationId, target, report_, collect) {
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
      const target = record.target;
      if (!target) throw new AskdareError('internal_error');
      const at = now();
      try {
        await withDeadline(HANDOFF_DEADLINE_MS, (signal) =>
          channel.send(target, { text, at }, signal),
        );
      } catch (error) {
        report('send a visitor’s message', error);
        throw new AskdareError('upstream_error', {
          message: 'Your message could not reach the team. Please try again.',
        });
      }
      const items = visitorItems(text, at);
      await store(conversationId, target, items, current.depth >= REFRESH_DEPTH);
      await count(conversationId, items);
    },

    async inbound(request, clientIp) {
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
        .flatMap((event) => checkedLiveEvent(event, avatarOrigins) ?? []);
      if (events.length > 0) {
        // After the response, within the vendor's deadline; one by one, in the vendor's order.
        const work = (async () => {
          for (const event of events) {
            await apply(event).catch((error: unknown) => report('apply an inbound event', error));
          }
        })();
        config.waitUntil?.(work);
      }
      return receipt.response;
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
  };
}
