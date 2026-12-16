import type { Interrupt } from '@ag-ui/client';

/** How long the server takes an answer to a card (ADR-0038). The wire doesn't say when it ends. */
const APPROVAL_LIFETIME_MS = 10 * 60_000;

/** What an interrupt's answer carries: `{ approved: boolean }`, as a JSON Schema. */
const RESPONSE_SCHEMA = {
  type: 'object',
  properties: { approved: { type: 'boolean' } },
  required: ['approved'],
};

/** An approval card that waits for the visitor's answer. */
export interface PendingCard {
  readonly handle: string;
  readonly callId: string;
  readonly summary: string;
  /** When the card arrived, in ms. Unknown for a card the history restored. */
  readonly issuedAt?: number;
}

/** The card's tool result once it can't run: declined by the visitor, or past its time. */
export const DECLINED: string = JSON.stringify({ status: 'declined' });
export const EXPIRED: string = JSON.stringify({ status: 'expired' });

/** The ID of the tool message holding a call's result, the same live and in the history. */
export const resultId = (callId: string): string => `${callId}:result`;

/** The card as AG-UI's interrupt: answered with `{ approved }`, or cancelled to decline. */
export function cardInterrupt(card: PendingCard): Interrupt {
  return {
    id: card.handle,
    reason: 'tool_call',
    toolCallId: card.callId,
    message: card.summary,
    responseSchema: RESPONSE_SCHEMA,
    ...(card.issuedAt === undefined
      ? {}
      : { expiresAt: new Date(card.issuedAt + APPROVAL_LIFETIME_MS).toISOString() }),
  };
}
