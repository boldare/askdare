// Frozen copy of protocol/approval.ts as released in @boldare/askdare 0.9.1, for protocol-0.10.test.ts. Never edit.
/*
 * Approving a tool call in the chat (ADR-0038, decision 4) on the wire: the card's states, the
 * `tool.approval` event's limits, and the `approval` field of `POST /messages`.
 */

/**
 * Where a card stands: `pending` until the visitor answers it, then `approved` (the tool ran, or
 * was run and failed), `declined`, or `expired` (its 10 minutes passed, or the visitor wrote a
 * message instead).
 */
export const APPROVAL_STATES = ['pending', 'approved', 'declined', 'expired'] as const;

export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** The longest summary, in characters (code points): plain text, one line. */
export const MAX_APPROVAL_SUMMARY = 200;

/**
 * Whether a summary is what the protocol carries: 1 to 200 characters of one line, without
 * control or format characters, and no space at either end.
 */
export const isApprovalSummary = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  value.trim() === value &&
  [...value].length <= MAX_APPROVAL_SUMMARY &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

/** The longest approval handle. */
export const MAX_APPROVAL_HANDLE = 4096;

/** A card under an answer in the history, as `POST /history` returns it. */
export interface HistoryApproval {
  /** The call that waits. Opaque. */
  readonly callId: string;
  /** The tool's name. */
  readonly name: string;
  /** What the visitor approves, written by the tool's `approval.summary`. Plain text. */
  readonly summary: string;
  readonly state: ApprovalState;
  /** While `pending`: what `POST /messages` takes as `approval.handle`, valid for the rest of the 10 minutes. */
  readonly handle?: string | undefined;
}

/** The `approval` of `POST /messages`, in place of `text`: the visitor's answer to a card. */
export interface ApprovalAnswer {
  /** The card's handle, from `tool.approval` or the history. */
  readonly handle: string;
  readonly approve: boolean;
}
