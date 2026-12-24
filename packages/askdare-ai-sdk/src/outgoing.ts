import type { FileUIPart, UIMessage } from 'ai';

/** What one request sends: the visitor's newest message, or their answer to an approval card. */
export type Outgoing =
  | { readonly kind: 'message'; readonly text: string; readonly files: readonly FileUIPart[] }
  | {
      readonly kind: 'approval';
      readonly handle: string;
      readonly approve: boolean;
      readonly toolCallId: string;
      /** The card's summary, to ask again when the answer never reaches the server. */
      readonly summary: string | undefined;
    };

/** A tool part whose approval the visitor answered, not yet sent. */
interface AnsweredPart {
  readonly type: string;
  readonly toolCallId: string;
  readonly state: 'approval-responded';
  readonly approval: {
    readonly id: string;
    readonly approved: boolean;
    readonly requestReason?: string;
  };
}

const isAnswered = (
  part: UIMessage['parts'][number],
): part is UIMessage['parts'][number] & AnsweredPart =>
  (part.type.startsWith('tool-') || part.type === 'dynamic-tool') &&
  'state' in part &&
  part.state === 'approval-responded';

/**
 * Picks what leaves the browser (ADR-0043, decision 1): the last message when it is the visitor's
 * new one, or the approval answered in the last assistant message. Earlier messages, system
 * messages and everything else `useChat` passes stay here. Undefined for anything else: a
 * regeneration, an edit of a sent message, or an assistant message with nothing to send.
 */
export function pickOutgoing(
  trigger: 'submit-message' | 'regenerate-message',
  messageId: string | undefined,
  messages: readonly UIMessage[],
): Outgoing | undefined {
  const last = messages.at(-1);
  if (trigger !== 'submit-message' || !last) return undefined;
  if (last.role === 'user') {
    // A `messageId` names a message already sent: `sendMessage` edits it.
    if (messageId !== undefined) return undefined;
    return {
      kind: 'message',
      text: last.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
      files: last.parts.filter((part): part is FileUIPart => part.type === 'file'),
    };
  }
  if (last.role !== 'assistant' || (messageId !== undefined && messageId !== last.id)) {
    return undefined;
  }
  const answered = last.parts.findLast(isAnswered);
  return answered
    ? {
        kind: 'approval',
        handle: answered.approval.id,
        approve: answered.approval.approved,
        toolCallId: answered.toolCallId,
        summary: answered.approval.requestReason,
      }
    : undefined;
}
