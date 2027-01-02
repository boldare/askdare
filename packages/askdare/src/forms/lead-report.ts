import type { VisitorIdentity } from '../security/identity';
import type { ChatConsentRecord } from '../server/consent-record';

/**
 * One sent form, as `onLead` receives it (ADR-0031). `values` are what the visitor typed, validated
 * and normalized: treat the report as personal data. askdare keeps none of it.
 */
export interface ChatLeadReport {
  /** A random ID for this submission: drop duplicates by it. */
  readonly id: string;
  readonly bot: string;
  /** The conversation's prompt version (ADR-0039), as `onUsage` reports it. */
  readonly version: string;
  /** The form's name. */
  readonly form: string;
  readonly locale: string;
  /** When the form was sent, in epoch milliseconds. */
  readonly createdAt: number;
  /** Every field of the form by name: text, or `true`/`false` for `consent`; `''` when left empty. */
  readonly values: Readonly<Record<string, string | boolean>>;
  /** The same pseudonym (HMAC) `onUsage`, `onFeedback` and `onHandoff` report. */
  readonly visitor: string;
  /** The signed-in user, verified (ADR-0009); absent for anonymous visitors. */
  readonly identity?: VisitorIdentity | undefined;
  /** The conversation in your conversation store. Never sent to the browser. */
  readonly conversationId: string;
  /**
   * `model` for a form the model showed; `handoff` for a message left through a handoff's form,
   * because nobody was available, the request could not be delivered, or nobody joined its live
   * chat.
   */
  readonly source:
    | { readonly kind: 'model' }
    | {
        readonly kind: 'handoff';
        readonly reason: 'visitor_asked' | 'cannot_help' | 'complaint' | 'sensitive' | 'sales';
        readonly trigger: 'model' | 'visitor';
        readonly delivered: false;
        /** `missed` for a message left after a live chat that nobody joined. */
        readonly why: 'unavailable' | 'failed' | 'missed';
        /**
         * With `why: 'missed'` only: the `id` of the request nobody joined, as its
         * `ChatHandoffReport` had it, so the team can put the two together.
         */
        readonly missedId?: string | undefined;
      };
  /**
   * The visitor's acceptance that covers this form, for a bot with `consent` and `record`
   * (ADR-0050). Absent otherwise.
   */
  readonly consent?: ChatConsentRecord | undefined;
}
