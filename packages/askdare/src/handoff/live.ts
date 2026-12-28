import { isAvatarUrl, isPersonName, MAX_LIVE_TEXT, MAX_PERSON_NAME } from '../protocol/live';
import type { ChatHandoffReport } from './report';

/*
 * The live channel port (ADR-0044, decision 5): where a live chat with a person happens, such as a
 * Slack thread. A one-way adapter stays a plain `onHandoff` function (ADR-0030); a live channel
 * also hears back from its vendor, through `POST <basePath>/handoff/<name>`.
 */

/** Why a live chat ended, as the channel is told: so the person learns it in their own tool. */
export type LiveEndReason =
  /** The person ended it in the channel. */
  | 'person'
  /** Nobody wrote for `idleMinutes`. */
  | 'idle'
  /** Nobody joined within `waitMinutes`. */
  | 'missed'
  /** The conversation was deleted, or its live chat is over, so the visitor can't read it. */
  | 'gone';

/**
 * One inbound event, as `receive` parsed it from the vendor's verified request. Nothing in it is
 * trusted beyond what `receive` verified: the conversation is found only through `ref`.
 */
export type LiveEvent =
  | {
      readonly kind: 'message';
      /** The sealed reference `open()` got, handed back. Opaque. */
      readonly ref: string;
      /** The vendor's own event ID, claimed once for 10 minutes so a retry is applied once. */
      readonly id: string;
      /** The channel's target the event came from, as `open()` returned it (Slack: the thread). */
      readonly target: string;
      /**
       * Plain Markdown: the adapter turns its vendor's markup into it. Cut at 4,000 UTF-16 code
       * units (`length`).
       */
      readonly text: string;
      /** The person's display name; shown only when the bot sets `handoff.live.names`. */
      readonly name?: string | undefined;
      /**
       * The person's picture: an `https:` URL on one of the channel's `avatarOrigins`, at most
       * 512 characters. Dropped otherwise. Shown, as the name is, only for a bot with
       * `handoff.live.names`; loading it tells the image's host the visitor's IP address.
       */
      readonly avatar?: string | undefined;
    }
  | {
      readonly kind: 'end';
      readonly ref: string;
      readonly id: string;
      readonly target: string;
    };

/** One earlier message of the conversation, as `POST /history` shows it after the output checks. */
export interface LiveEarlierMessage {
  readonly role: 'user' | 'assistant';
  /** `person` on a message from an earlier live chat: the team's, not the bot's. */
  readonly author?: 'person' | undefined;
  readonly text: string;
}

/** What `earlier()` posts: the conversation before the request, for a bot with `wholeConversation`. */
export interface LiveEarlierConversation {
  /**
   * The same report `open()` got. `messages` ends with its transcript, so the channel can tell
   * which messages its request showed.
   */
  readonly report: ChatHandoffReport;
  /** Oldest first, ending with the newest message of the report's transcript, within the bot's limits. */
  readonly messages: readonly LiveEarlierMessage[];
  /** Older visible messages the limits left out. `exact` is false when the reading stopped early. */
  readonly omitted: { readonly messages: number; readonly exact: boolean };
  /**
   * Ask before each post. False once the chat is over or the conversation is gone. Throws when the
   * store can't be read.
   */
  active(): Promise<boolean>;
}

/**
 * Where live chats happen (ADR-0044, decision 5), passed as `createChatHandler({ liveChannel })`.
 * One per handler; the adapter routes bots to its own places, such as a Slack channel per bot.
 * `open`, `send`, `close` and `post` may be given at most 10 seconds through their `signal`, and
 * `earlier` 150 seconds.
 */
export interface LiveChannel {
  /** The route segment: `POST <basePath>/handoff/<name>`. `[a-z0-9-]{1,32}`. */
  readonly name: string;
  /**
   * Where people's pictures (`LiveEvent.avatar`) come from: `https://host`, or `https://*.domain`
   * for its subdomains. A picture from anywhere else is dropped. The chat's iframe allows them in
   * its `img-src`, for a bot with `handoff.live.names` only. Omit it for a channel without
   * pictures.
   */
  readonly avatarOrigins?: readonly string[] | undefined;
  /**
   * Posts the request. With `live`, it opens a live chat and must carry `live.ref` so that every
   * inbound event about it hands it back. Without it, a one-way post, for a bot without live chat
   * and without `onHandoff`. Resolves to the channel's own target for later `send` and `close`
   * calls (Slack: channel and thread), `[A-Za-z0-9._:-]{1,128}`. Throws on failure.
   */
  open(
    report: ChatHandoffReport,
    live?: { readonly ref: string; readonly signal: AbortSignal },
  ): Promise<string>;
  /**
   * Posts the visitor's message to the target. Throws on failure, and the visitor can resend.
   *
   * `text` is the visitor's raw text, trimmed, after the bot's input checks (`onInput`, moderation)
   * if it has any, and nothing more: askdare doesn't know the vendor's markup. The adapter must
   * escape it before posting, so the visitor can't mention, link or format as the vendor reads it
   * (Slack: `&`, `<` and `>` as `&amp;`, `&lt;` and `&gt;`, which defuses `<!channel>`, `<@U123>`
   * and `<https://example.com|label>`). The same goes for the report's texts in `open`. Show it so
   * that the team can tell it from the channel's own sentences (`close`) whatever the visitor
   * types, such as in a quote.
   */
  send(
    target: string,
    message: { readonly text: string; readonly at: number },
    signal: AbortSignal,
  ): Promise<void>;
  /** Tells the person the live chat ended, and why. */
  close(target: string, reason: LiveEndReason, signal: AbortSignal): Promise<void>;
  /**
   * Posts the conversation before the request to the target, for a bot with
   * `handoff.live.wholeConversation`, which needs this method. askdare calls it once, in the
   * background, after the chat opened. The rules:
   * - Post only the messages your request didn't show.
   * - Escape and mark every text as `send` requires, and never start a post with text the visitor
   *   could have typed.
   * - Call `conversation.active()` before each post, and stop quietly when it is false.
   * - When a post fails, `active()` throws or `signal` aborts, say once in the thread that earlier
   *   messages are missing if the vendor still takes a post, then throw.
   * - `signal` aborts after 150 seconds.
   */
  earlier?(
    target: string,
    conversation: LiveEarlierConversation,
    signal: AbortSignal,
  ): Promise<void>;
  /**
   * Posts a reply written in the admin console (ADR-0055) to the target, so the thread shows it.
   * askdare calls it after the reply is stored, within 10 seconds. `name` is the colleague's, only
   * for a bot with `handoff.live.names`. Escape `text` and `name` as `send` requires, and never
   * present the post as the visitor's. A throw reaches `onError` by its class name, and the reply
   * stays stored. Without it, the thread doesn't show the console's replies.
   */
  post?(
    target: string,
    message: { readonly text: string; readonly name?: string | undefined; readonly at: number },
    signal: AbortSignal,
  ): Promise<void>;
  /**
   * Verifies an inbound request (the vendor's signature and timestamp) and parses it. Throws when
   * the request isn't the vendor's: the route then answers `401` and applies nothing.
   */
  receive(request: Request): Promise<{
    /** Sent back as it is, within the vendor's deadline (Slack: an acknowledgement or a challenge). */
    readonly response: Response;
    /** Applied after the response, in this order; at most 20. */
    readonly events: readonly LiveEvent[];
  }>;
}

/** A channel's name, as the route matches it. */
export const LIVE_CHANNEL_NAME: RegExp = /^[a-z0-9-]{1,32}$/;
/** A channel's target, as `open()` returns it and events carry it. It goes into stored notes. */
export const LIVE_TARGET: RegExp = /^[A-Za-z0-9._:-]{1,128}$/;
/** An event's ID from the vendor. */
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** An `avatarOrigins` entry: `https://` and a lowercase host, maybe `*.` before a domain. */
export const AVATAR_ORIGIN: RegExp = /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** A sealed reference: a compact JWE, which is base64url parts and dots. */
const REFERENCE = /^[A-Za-z0-9_.-]{1,4096}$/;
/** The most events one inbound request applies. */
export const MAX_LIVE_EVENTS = 20;

/** Characters a display name keeps: letters, marks, digits, spaces and a few separators. */
const NAME_CHARACTERS = /[^\p{L}\p{M}\p{N} .'’-]/gu;

/**
 * A person's display name as it is stored and shown: letters, digits, spaces and `.'’-` only, on
 * one line, at most 64 characters. It goes into a developer note's first line, so nothing in it
 * can start a new line or look like markup. Undefined when nothing is left.
 */
export function personName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = [...value.normalize('NFC').replace(NAME_CHARACTERS, ' ').replace(/\s+/g, ' ')]
    .slice(0, MAX_PERSON_NAME)
    .join('')
    .trim();
  return isPersonName(cleaned) ? cleaned : undefined;
}

/**
 * A person's text with no NUL or other control characters but newlines and tabs, line endings made
 * `\n`, and trimmed. Never cut: `liveText` cuts it, and a reply from the admin console that is too
 * long is refused instead.
 */
export function cleanLiveText(value: string): string {
  return (
    value
      .replace(/\r\n?/g, '\n')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it drops
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .trim()
  );
}

/**
 * A person's message text as it is stored: cleaned as `cleanLiveText` does, and cut at 4,000 UTF-16
 * code units (JavaScript's `length`, as the protocol's schemas count), never inside a surrogate
 * pair. The chat renders it through the answers' Markdown sanitizer (ADR-0044, decision 7).
 * Undefined when nothing is left.
 */
export function liveText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = cleanLiveText(value);
  let end = Math.min(cleaned.length, MAX_LIVE_TEXT);
  // A high surrogate at the cut would leave half a character.
  const last = cleaned.charCodeAt(end - 1);
  if (end < cleaned.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
  const cut = cleaned.slice(0, end).trim();
  return cut === '' ? undefined : cut;
}

/**
 * A person's picture when it is an `https:` URL as `isAvatarUrl` reads it, on a host that one of
 * `origins` names (`*.domain` for any of its subdomains). Undefined otherwise.
 */
export function avatarUrl(value: unknown, origins: readonly string[]): string | undefined {
  if (!isAvatarUrl(value)) return undefined;
  const host = value.slice(8, value.indexOf('/', 8));
  return origins.some((origin) =>
    origin.startsWith('https://*.')
      ? host.endsWith(origin.slice(9)) && host.length > origin.length - 9
      : origin === `https://${host}`,
  )
    ? value
    : undefined;
}

/** An event from `receive`, checked again: one that breaks the port's shape is dropped. */
export function checkedLiveEvent(
  value: unknown,
  /** The channel's `avatarOrigins`: a picture from anywhere else is dropped. */
  origins: readonly string[] = [],
): LiveEvent | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const event = value as Record<string, unknown>;
  const { kind, ref, id, target } = event;
  if (
    typeof ref !== 'string' ||
    !REFERENCE.test(ref) ||
    typeof id !== 'string' ||
    !EVENT_ID.test(id) ||
    typeof target !== 'string' ||
    !LIVE_TARGET.test(target)
  ) {
    return undefined;
  }
  if (kind === 'end') return { kind, ref, id, target };
  if (kind !== 'message') return undefined;
  const text = liveText(event['text']);
  if (text === undefined) return undefined;
  const name = personName(event['name']);
  const avatar = avatarUrl(event['avatar'], origins);
  return {
    kind,
    ref,
    id,
    target,
    text,
    ...(name === undefined ? {} : { name }),
    ...(avatar === undefined ? {} : { avatar }),
  };
}
