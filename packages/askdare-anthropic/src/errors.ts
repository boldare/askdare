/*
 * The adapter's own errors, for `classify`. Their messages are fixed: none quotes a key, a URL or
 * the conversation.
 */

/** No key to send: none given, an empty one, or no `ANTHROPIC_API_KEY`. No request was made. */
export class MissingKeyError extends Error {
  override readonly name: 'MissingKeyError' = 'MissingKeyError';
  /** Whether the app passed `apiKey` to `anthropic()`, so the variable was never read. */
  readonly given: boolean;

  constructor(given: boolean) {
    super(given ? 'The apiKey given to anthropic() is empty.' : 'ANTHROPIC_API_KEY is not set.');
    this.given = given;
  }
}

/** A request to another origin than `baseURL`'s, refused before it left. */
export class ForeignOriginError extends Error {
  override readonly name: 'ForeignOriginError' = 'ForeignOriginError';

  constructor() {
    super('A request to another address than the baseURL of anthropic() was refused.');
  }
}

/** Claude stopped for a reason that gives the visitor no answer askdare can use. */
export class UnexpectedStopError extends Error {
  override readonly name: 'UnexpectedStopError' = 'UnexpectedStopError';
  /** One of the stop reasons the adapter knows, or `unknown`. */
  readonly stop: string;

  constructor(stop: string) {
    super(`Claude stopped with ${stop}.`);
    this.stop = stop;
  }
}

/** A stream that ended without `message_stop`. */
export class CutStreamError extends Error {
  override readonly name: 'CutStreamError' = 'CutStreamError';

  constructor() {
    super('The stream ended before the message did.');
  }
}
