import type { FormPurpose } from '../../askdare/src/protocol/forms';
import type { HandoffState } from '../../askdare/src/protocol/handoff';
import { parseEvent } from '../../askdare/src/protocol/validate';

/** What `ChatClient.post` resolves to. */
export interface PostReply {
  readonly status: number;
  readonly body?: unknown;
  readonly error?: string;
}

/** A form's values sent, still open with what to fix, or past its time. */
export type FormReply =
  | { readonly state: 'sent'; readonly handoff?: HandoffState }
  | {
      readonly state: 'open';
      /** A text key per field. */
      readonly errors?: Readonly<Record<string, string>>;
      /** What to show, in the visitor's language. */
      readonly error?: string;
    }
  | { readonly state: 'expired' };

/** The form a handoff asks for first. */
export interface HandoffForm {
  readonly callId: string;
  readonly name: string;
  readonly handle: string;
  readonly purpose: FormPurpose;
  readonly state: 'open';
}

/** A handoff's state with the form to fill in first, or the error to show. */
export type HandoffReply =
  | { readonly state: HandoffState; readonly form?: HandoffForm }
  | { readonly error: string };

/**
 * Reads `POST /forms` as the widget's store does: `409` was sent before, `404` is a handle the
 * server no longer takes. `unavailable` is the text for a reply that says nothing usable.
 */
export function readFormReply(reply: PostReply, unavailable: string): FormReply {
  const body = reply.body as
    | { state?: unknown; handoff?: unknown; error?: { fields?: unknown } }
    | undefined;
  if (!reply.error && body?.state === 'sent') {
    const handoff = parseEvent({ type: 'handoff', messageId: 'form', state: body.handoff });
    return handoff?.type === 'handoff'
      ? { state: 'sent', handoff: handoff.state }
      : { state: 'sent' };
  }
  if (reply.status === 409) return { state: 'sent' };
  if (reply.status === 404) return { state: 'expired' };
  const fields = body?.error?.fields;
  return typeof fields === 'object' && fields !== null
    ? { state: 'open', errors: fields as Readonly<Record<string, string>> }
    : { state: 'open', error: reply.error ?? unavailable };
}

/**
 * Reads `POST /handoff`, checked as the stream's own events would be. The form has no call, so it
 * takes `callId`, an id of the caller's own.
 */
export function readHandoffReply(
  reply: PostReply,
  callId: string,
  unavailable: string,
): HandoffReply {
  if (reply.error) return { error: reply.error };
  const body = reply.body as { state?: unknown; form?: object } | undefined;
  const final = parseEvent({ type: 'handoff', messageId: 'handoff', state: body?.state });
  const form =
    body?.form && parseEvent({ ...body.form, type: 'form', messageId: 'handoff', callId });
  if (final?.type !== 'handoff' || (body?.form && form?.type !== 'form')) {
    return { error: unavailable };
  }
  return form?.type === 'form'
    ? {
        state: final.state,
        form: {
          callId: form.callId,
          name: form.name,
          handle: form.handle,
          purpose: form.purpose,
          state: 'open',
        },
      }
    : { state: final.state };
}
