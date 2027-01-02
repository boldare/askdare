import type { FormPurpose } from './forms';

/*
 * Handoff to a human (ADR-0030) on the wire: the states the chat shows, and `POST /handoff`.
 */

/**
 * Where a handoff stands. `requested` while it runs or while its form waits; the next six are
 * final: `sent` (delivered), `saved` (the form's values went to `onLead` instead), `unavailable`
 * (nobody was available and there was no form), `failed` (the delivery failed and nothing saved
 * it) and `limited` (a handoff limit refused it).
 *
 * A live chat (ADR-0044) goes on from `requested`: `waiting` (the request reached the live channel
 * and nobody has joined yet), `live` (a person has written), then `ended` (the person ended it, or
 * nobody wrote for a while) or `missed` (nobody joined in time). The bot is silent from `waiting`
 * until `ended` or `missed`.
 */
export const HANDOFF_STATES = [
  'requested',
  'sent',
  'saved',
  'unavailable',
  'failed',
  'limited',
  'waiting',
  'live',
  'ended',
  'missed',
] as const;

export type HandoffState = (typeof HANDOFF_STATES)[number];

/** A live chat's state (ADR-0044). */
export type LiveHandoffState = 'waiting' | 'live' | 'ended' | 'missed';

/** Whether a state is a live chat's (ADR-0044): the last four of `HANDOFF_STATES`. */
export function isLiveHandoff(state: HandoffState): state is LiveHandoffState {
  return HANDOFF_STATES.indexOf(state) > 5;
}

/** The body of `POST /handoff`: the visitor's button. Nothing in it chooses what happens. */
export interface HandoffRequest {
  readonly botId: string;
  readonly resumeToken: string;
  /**
   * The language the visitor chats in, as `POST /messages` sends it: for the site's check of who
   * is available, its words and the form. Without it, the bot's own language.
   */
  readonly locale?: string | undefined;
}

/** A form the visitor fills in before the handoff goes on (ADR-0031). */
export interface HandoffForm {
  /** Picks the form's description from the bot's public configuration. */
  readonly name: string;
  /** Opaque; sent back to `POST /forms` as `form`. */
  readonly handle: string;
  /** `handoff` for contact details, `message` for a message left while nobody is available. */
  readonly purpose: Extract<FormPurpose, 'handoff' | 'message'>;
}

/** The answer of `POST /handoff`. */
export interface HandoffResponse {
  /** The final state, or `requested` with `form` when the visitor has to fill one in first. */
  readonly state: HandoffState;
  /** Only with `requested`. */
  readonly form?: HandoffForm | undefined;
  /**
   * The site's own words while nobody is available (ADR-0056), in place of the default text or
   * the form's title: plain text, 1 to 500 characters, with line feeds.
   */
  readonly message?: string | undefined;
  /** Where else the visitor can go while nobody is available (ADR-0056). */
  readonly link?: { readonly url: string; readonly label: string } | undefined;
  /**
   * A fresh resume token, when the request stored the note of the visitor's consent first
   * (ADR-0050). The chat keeps it as it keeps a stream's.
   */
  readonly resumeToken?: string | undefined;
}

/*
 * The site's words while nobody is available (ADR-0056). The same rules check them when a bot is
 * defined, when a function returns them, on the wire and when they are read back from a
 * conversation. They come from the site's code, never from the model. Lengths count UTF-16 code
 * units, as `length` does.
 */

/** The longest `message`. */
export const MAX_HANDOFF_MESSAGE = 500;
/** The longest label of a `link`. */
export const MAX_HANDOFF_LINK_LABEL = 120;
/** The longest URL of a `link`. */
export const MAX_HANDOFF_LINK_URL = 2048;

/** What a handoff's outcome may carry: the site's words, already in one language. */
export interface HandoffWords {
  readonly message?: string | undefined;
  readonly link?: { readonly url: string; readonly label: string } | undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NOT_IN_MESSAGE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NOT_IN_LABEL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const NOT_IN_URL = /[\s\u0000-\u001f\u007f-\u009f]/;
/** How a link starts: an `https:` URL names its host. */
const LINK_START = /^(?:https:\/\/|mailto:|tel:)/;

/** A message as it is sent: trimmed plain text, with line feeds but no other control character. */
export function isHandoffMessage(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.trim() === value &&
    value.length <= MAX_HANDOFF_MESSAGE &&
    !NOT_IN_MESSAGE.test(value)
  );
}

/** A link's label as it is sent: trimmed plain text on one line. */
export function isHandoffLinkLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.trim() === value &&
    value.length <= MAX_HANDOFF_LINK_LABEL &&
    !NOT_IN_LABEL.test(value)
  );
}

/**
 * A link's URL: `https:` with a host, `mailto:` or `tel:`, with no user name or password. At most
 * 2,048 characters, with no whitespace or control character, and `URL` must parse it.
 */
export function isHandoffLinkUrl(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_HANDOFF_LINK_URL ||
    !LINK_START.test(value) ||
    NOT_IN_URL.test(value)
  ) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // The start already fixed the scheme, and `URL` refuses an `https:` URL without a host.
  return url.username === '' && url.password === '';
}

/** A link as it is sent: `{ url, label }` by the rules above. */
export function isHandoffLink(value: unknown): value is { url: string; label: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { url, label } = value as Record<string, unknown>;
  return isHandoffLinkUrl(url) && isHandoffLinkLabel(label);
}

/** The words in `value` that pass these rules, as a fresh object. The others are dropped. */
export function handoffWordsOf(value: unknown): HandoffWords {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const { message, link } = value as Record<string, unknown>;
  return {
    ...(isHandoffMessage(message) ? { message } : {}),
    ...(isHandoffLink(link) ? { link: { url: link.url, label: link.label } } : {}),
  };
}
