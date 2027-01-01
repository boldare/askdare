/**
 * The whole conversation for the person who joins a live chat (ADR-0044, as built in 0.10-l2): its
 * visible messages, collected newest first back from the request's own, within the bot's limits.
 */
import type { HistoryPosition } from '../conversations/provider-history';
import type { LiveEarlierConversation, LiveEarlierMessage } from '../handoff/live';

/** History pages the reading takes at most, the open's own read included. */
export const MAX_EARLIER_PAGES = 50;

/** One page of the conversation's visible messages, oldest first, as `POST /history` shows them. */
export interface TranscriptPage {
  readonly messages: readonly LiveEarlierMessage[];
  /** Where the next older page ends. Absent on the conversation's first page. */
  readonly next?: HistoryPosition | undefined;
}

/** Reads the latest history page, or the one older than `before`. */
export type TranscriptReader = (options: {
  readonly before?: HistoryPosition | undefined;
  readonly signal?: AbortSignal | undefined;
}) => Promise<TranscriptPage>;

/** What the open kept from its single read of the latest page. */
export interface OpenRead {
  /** The report's transcript, with each message's author. */
  readonly reported: readonly LiveEarlierMessage[];
  /** The page's messages older than `reported`, oldest first. */
  readonly older: readonly LiveEarlierMessage[];
  /** Where the next older page ends. */
  readonly next?: HistoryPosition | undefined;
}

export interface EarlierLimits {
  readonly maxMessages: number;
  readonly maxCharacters: number;
}

export type EarlierMessages = Pick<LiveEarlierConversation, 'omitted'> & {
  /** Oldest first, ending with the newest message the report carries. */
  readonly messages: readonly LiveEarlierMessage[];
  /** Why the reading stopped early: a failed read or the aborted signal, for the caller to report. */
  readonly failure?: unknown;
};

/**
 * The conversation's visible messages, newest first from the report's own back to its first
 * message, kept until one would pass a limit: that one and every older one are left out, as
 * `capTranscript` does. The reading goes on only to count them, for at most `MAX_EARLIER_PAGES`
 * pages. Never throws: a failed read or an aborted signal returns what was kept, as inexact.
 */
export async function earlierConversation(
  read: TranscriptReader,
  opened: OpenRead,
  limits: EarlierLimits,
  signal: AbortSignal,
): Promise<EarlierMessages> {
  const kept: LiveEarlierMessage[] = [];
  let characters = 0;
  let full = false;
  let omitted = 0;
  const take = (page: readonly LiveEarlierMessage[]): void => {
    for (const message of page.toReversed()) {
      full ||=
        kept.length >= limits.maxMessages ||
        characters + message.text.length > limits.maxCharacters;
      if (full) {
        omitted += 1;
        continue;
      }
      kept.push(message);
      characters += message.text.length;
    }
  };
  take(opened.reported);
  take(opened.older);
  let next = opened.next;
  let failure: unknown;
  for (let pages = 1; next !== undefined && pages < MAX_EARLIER_PAGES; pages += 1) {
    if (signal.aborted) {
      failure = signal.reason;
      break;
    }
    try {
      const page = await read({ before: next, signal });
      take(page.messages);
      next = page.next;
    } catch (error) {
      failure = error;
      break;
    }
  }
  return {
    messages: kept.reverse().map(({ role, author, text }) => ({
      role,
      ...(author === 'person' ? { author } : {}),
      text,
    })),
    omitted: { messages: omitted, exact: next === undefined },
    ...(failure === undefined ? {} : { failure }),
  };
}
