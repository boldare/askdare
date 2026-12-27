import type { HandoffState } from './handoff';
import type { HistoryMessage } from './history';

/*
 * Live chat after a handoff (ADR-0044) on the wire: `POST /live`, which the chat reads while a
 * handoff is `waiting` or `live`, and through which the visitor writes to the person.
 */

/** The longest text of a person's message, in UTF-16 code units (`length`). */
export const MAX_LIVE_TEXT = 4000;
/** The longest display name of a person (`handoff.live.names`), in characters. */
export const MAX_PERSON_NAME = 64;
/** The longest `after` cursor, in the request and in the answer. */
export const LIVE_CURSOR_MAX = 256;

/** The body of `POST /live`. Nothing in it chooses where the message goes. */
export interface LiveRequest {
  readonly botId: string;
  readonly resumeToken: string;
  /** The `after` of the previous answer: only the person's messages written since are returned. */
  readonly after?: string | undefined;
  /** The visitor's message to the person; refused with `409` unless the state is active. */
  readonly text?: string | undefined;
  /** The language the visitor chats in, for the bot's `onInput`, as `POST /messages` sends it. */
  readonly locale?: string | undefined;
}

/** The answer of `POST /live`. */
export interface LiveResponse {
  /**
   * The conversation's live state: `waiting` or `live` while a person is asked or writing, then
   * `ended` or `missed`. A conversation without a live chat answers `ended`.
   */
  readonly state: HandoffState;
  /**
   * The person's messages after `after`, oldest first, as history messages with
   * `author: 'person'`. Without `after`, those of the current live chat. The visitor's own
   * messages aren't echoed back.
   */
  readonly messages: readonly HistoryMessage[];
  /** Send back as `after`. Opaque. Absent while the conversation is empty. */
  readonly after?: string | undefined;
  /** The site's own words after a chat nobody joined (ADR-0056), by `POST /handoff`'s rules. */
  readonly message?: string | undefined;
  /** Where else the visitor can go after a chat nobody joined (ADR-0056). */
  readonly link?: { readonly url: string; readonly label: string } | undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NOT_IN_NAME = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A person's display name as the server sends it: plain text on one line, 1 to 64 characters. */
export function isPersonName(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() !== value || value === '') return false;
  return [...value].length <= MAX_PERSON_NAME && !NOT_IN_NAME.test(value);
}

/**
 * A person's picture as the server stores and sends it: an `https:` URL of at most 512 characters,
 * a lowercase host and a path in the characters a URL needs: no spaces, quotes or angle brackets,
 * since it goes into a developer note's first line.
 */
export const isAvatarUrl = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^https:\/\/[a-z0-9.-]+\/[\w\-.~/%?=&+:]*$/.test(value);
