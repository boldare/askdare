/**
 * Slack didn't take a post, or a request isn't Slack's. The message names the Web API method, the
 * HTTP status and at most Slack's error code. It never quotes the report, the visitor's or the
 * person's text, the bot token or the signing secret.
 */
export class SlackChannelError extends Error {
  override readonly name: 'SlackChannelError' = 'SlackChannelError';
  /** True when a later attempt may succeed: a network error, a timeout, a `429` or a `5xx`. */
  readonly transient: boolean;
  /** Slack's error code, such as `missing_scope`, when Slack answered `ok: false` with one. */
  readonly code: string | undefined;

  constructor(
    message: string,
    options: {
      readonly transient?: boolean;
      readonly code?: string | undefined;
      readonly cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.transient = options.transient ?? false;
    this.code = options.code;
  }
}
