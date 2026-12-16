import type { ErrorCode } from '@boldare/askdare';

/**
 * Why a request or an answer failed: `useChat`'s `error`, or what a method rejects with. The
 * message is in the visitor's language when the dictionary has a text for `key`.
 */
export class AskdareError extends Error {
  override readonly name: string = 'AskdareError';
  readonly code: ErrorCode;
  // Declared only, so an error without them has no such property at all, not one set to undefined.
  /** The dictionary key of the message, with its placeholders. */
  declare readonly key?: string;
  declare readonly params?: Readonly<Record<string, string | number>>;
  /** How long to wait before trying again, for `rate_limited`. */
  declare readonly retryAfterMs?: number;

  constructor(error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly key?: string | undefined;
    readonly params?: Readonly<Record<string, string | number>> | undefined;
    readonly retryAfterMs?: number | undefined;
  }) {
    super(error.message);
    this.code = error.code;
    if (error.key !== undefined) this.key = error.key;
    if (error.params !== undefined) this.params = error.params;
    if (error.retryAfterMs !== undefined) this.retryAfterMs = error.retryAfterMs;
  }
}
