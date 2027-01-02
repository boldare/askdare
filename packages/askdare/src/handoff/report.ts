import type { VisitorIdentity } from '../security/identity';
import type { ChatConsentRecord } from '../server/consent-record';

/** The reasons the `handoff` tool's schema allows (ADR-0030); a visitor's button is `visitor_asked`. */
export const HANDOFF_REASONS: readonly ChatHandoffReport['reason'][] = [
  'visitor_asked',
  'cannot_help',
  'complaint',
  'sensitive',
  'sales',
];

/**
 * How long `onHandoff` has, in milliseconds, before the handoff counts as failed (ADR-0030). As the
 * notice of a live chat in the admin console, a late one fails it only while nobody takes chats
 * there (ADR-0055).
 */
export const HANDOFF_DEADLINE_MS = 10_000;

/** One visible message of the conversation, in a report with `content: 'transcript'`. */
export interface ChatHandoffMessage {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

/**
 * One request for a person, as `onHandoff` receives it (ADR-0030). Contact details are always
 * included; conversation content only as the bot's `content` option allows. Treat it as
 * personal data.
 */
export interface ChatHandoffReport {
  /** A random ID for this handoff, the same on every retry: drop duplicates by it. */
  readonly id: string;
  readonly bot: string;
  /** The conversation's prompt version (ADR-0039), as `onUsage` reports it. */
  readonly version: string;
  readonly locale: string;
  /** When the handoff was accepted, in epoch milliseconds. */
  readonly createdAt: number;
  /** `model` when the bot called the `handoff` tool, `visitor` for the "Talk to a person" button. */
  readonly trigger: 'model' | 'visitor';
  /** Why: the `handoff` tool's enum. A visitor's button is always `visitor_asked`. */
  readonly reason: 'visitor_asked' | 'cannot_help' | 'complaint' | 'sensitive' | 'sales';
  /**
   * A pseudonym (HMAC) of the signed-in user's ID, or of the visitor's: the same value
   * `onUsage`, `onFeedback` and `onTranscript` report.
   */
  readonly visitor: string;
  /** The signed-in user, verified (ADR-0009); absent for anonymous visitors. */
  readonly identity?: VisitorIdentity | undefined;
  /** The conversation in your conversation store, as `onFeedback` gets it. Never sent to the browser. */
  readonly conversationId: string;
  /**
   * `false` for a message left while nobody was available, which reaches `onHandoff` only when
   * the app set no `onLead`.
   */
  readonly available: boolean;
  /**
   * The validated values of the bot's handoff form, or `{ email }` from a signed-in visitor's
   * identity. Absent when there was neither.
   */
  readonly contact?: Readonly<Record<string, string | boolean>> | undefined;
  /** The model's short note for the person, with `content: 'summary'` or `'transcript'`. */
  readonly summary?: string | undefined;
  /**
   * The visible messages of the conversation's latest history page, oldest first, with
   * `content: 'transcript'` only.
   */
  readonly transcript?: readonly ChatHandoffMessage[] | undefined;
  /**
   * Set when the request is opening a live chat in an app with `admin.console.live` (ADR-0055):
   * the visitor is waiting now, unless the chat then fails to open. `url` is the page where the
   * team answers, from that option.
   */
  readonly live?: { readonly url?: string | undefined } | undefined;
  /**
   * Set only on a message left after a live chat that nobody joined (ADR-0056): the `id` of that
   * chat's request. The message's own `id` differs.
   */
  readonly missedId?: string | undefined;
  /**
   * The visitor's acceptance that covers this request, for a bot with `consent` and `record`
   * (ADR-0050). Absent otherwise.
   */
  readonly consent?: ChatConsentRecord | undefined;
}

/** One finding of a handoff transport's `diagnose()`, shown by `askdare doctor`. Never contains secrets. */
export interface HandoffCheck {
  readonly status: 'ok' | 'warn' | 'fail';
  readonly title: string;
  /** What to do about a warning or failure. */
  readonly fix?: string | undefined;
}

/**
 * What `onHandoff` takes: a function that delivers one request for a person, such as
 * `webhookHandoff()` or an add-on's. Any function of a report will do.
 */
export interface HandoffTransport {
  (report: ChatHandoffReport): void | Promise<void>;
  /**
   * Optional: small live checks for `askdare doctor`, such as whether the vendor takes the key.
   * They deliver nothing. At most three findings are shown.
   */
  diagnose?(options?: {
    readonly signal?: AbortSignal | undefined;
  }): Promise<readonly HandoffCheck[]>;
}
