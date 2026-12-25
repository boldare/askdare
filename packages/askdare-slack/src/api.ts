import { SlackChannelError } from './slack-error';

/** Slack's Web API. Requests go here and nowhere else. */
export const SLACK_API = 'https://slack.com/api/';

/** The methods the adapter calls, and nothing else (ADR-0044, decision 8). */
export type SlackMethod =
  | 'chat.postMessage'
  | 'conversations.history'
  | 'conversations.replies'
  | 'users.info'
  | 'users.getPresence'
  | 'dnd.info';

/** Read methods take form fields; `chat.postMessage` takes JSON, which carries `metadata` as is. */
const FORM_METHODS: ReadonlySet<SlackMethod> = new Set([
  'conversations.history',
  'conversations.replies',
  'users.info',
  'users.getPresence',
  'dnd.info',
]);
const ERROR_CODE = /^[a-z0-9_]{1,64}$/;
/** What to check, for the refusals a setup mistake causes. */
const HINTS: Readonly<Record<string, string>> = {
  not_authed: 'Check the bot token.',
  invalid_auth: 'Check the bot token.',
  token_revoked: 'Check the bot token: it was revoked.',
  token_expired: 'Check the bot token: it expired.',
  account_inactive: 'Check the bot token: its app or workspace is inactive.',
  missing_scope: "Add the scope to the app's manifest and reinstall it (see the README).",
  not_in_channel: 'Invite the app to the channel.',
  channel_not_found: 'Check the channel ID, and invite the app to the channel.',
  is_archived: 'The channel is archived.',
  invalid_metadata_format: 'Slack refused the message metadata.',
  invalid_metadata_schema: 'Slack refused the message metadata.',
};

export interface CallContext {
  readonly token: string;
  /** The caller's signal, such as core's ten seconds. */
  readonly signal?: AbortSignal | undefined;
  /** When everything, a retry included, must be done, in epoch ms. */
  readonly deadline: number;
  /** One request at most. */
  readonly timeoutMs: number;
  /** A `429` gets one retry after its `Retry-After`, if that fits before the deadline. */
  readonly retry: boolean;
  /** The time a retry needs after its wait, at least. */
  readonly minRetryMs: number;
}

/** Waits `ms`, or less when the signal aborts. */
function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Slack's answers can quote what was posted: drop them unread. */
async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** `Retry-After` in whole seconds, as Slack sends it with a `429`; a second when it's missing. */
function retryAfterMs(response: Response): number {
  const value = response.headers.get('retry-after')?.trim() ?? '';
  return /^\d{1,6}$/.test(value) ? Number(value) * 1000 : 1000;
}

function encode(
  method: SlackMethod,
  params: Readonly<Record<string, unknown>>,
): {
  readonly type: string;
  readonly body: string;
} {
  if (!FORM_METHODS.has(method)) {
    return { type: 'application/json; charset=utf-8', body: JSON.stringify(params) };
  }
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) form.set(key, String(value));
  }
  return { type: 'application/x-www-form-urlencoded', body: form.toString() };
}

async function attempt(
  method: SlackMethod,
  request: { readonly type: string; readonly body: string },
  context: CallContext,
): Promise<Response> {
  const left = context.deadline - Date.now();
  if (left <= 0 || context.signal?.aborted) {
    throw new SlackChannelError(`Slack did not answer ${method} in time.`, { transient: true });
  }
  const ms = Math.min(context.timeoutMs, left);
  const signals = [AbortSignal.timeout(ms), ...(context.signal ? [context.signal] : [])];
  try {
    return await fetch(`${SLACK_API}${method}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${context.token}`,
        'content-type': request.type,
        accept: 'application/json',
      },
      body: request.body,
      redirect: 'manual',
      signal: AbortSignal.any(signals),
    });
  } catch (cause) {
    const timedOut =
      cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
    throw new SlackChannelError(
      timedOut
        ? `Slack did not answer ${method} within ${ms} ms.`
        : `Slack could not be reached for ${method}.`,
      { transient: true },
    );
  }
}

/**
 * One call of Slack's Web API with the bot token in the `Authorization` header, never in a URL.
 * Resolves with Slack's answer when it says `ok: true`; throws a {@link SlackChannelError}
 * otherwise, naming the method, the status and at most Slack's error code.
 */
export async function slackCall(
  method: SlackMethod,
  params: Readonly<Record<string, unknown>>,
  context: CallContext,
): Promise<Readonly<Record<string, unknown>>> {
  const request = encode(method, params);
  let retried = false;
  for (;;) {
    const response = await attempt(method, request, context);
    const { status } = response;
    if (status === 429) {
      await discard(response);
      const pause = retryAfterMs(response);
      const fits = context.deadline - Date.now() >= pause + context.minRetryMs;
      if (context.retry && !retried && fits && !context.signal?.aborted) {
        retried = true;
        await wait(pause, context.signal);
        continue;
      }
      throw new SlackChannelError(`Slack limited ${method} (429).`, { transient: true });
    }
    if (status >= 300 && status < 400) {
      await discard(response);
      throw new SlackChannelError(
        `Slack answered ${method} with a redirect (${status}), which is not followed.`,
      );
    }
    if (!response.ok) {
      await discard(response);
      throw new SlackChannelError(`Slack answered ${status} to ${method}.`, {
        transient: status >= 500,
      });
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new SlackChannelError(`Slack's answer to ${method} wasn't JSON.`, { transient: true });
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new SlackChannelError(`Slack's answer to ${method} wasn't an object.`);
    }
    const answer = parsed as Readonly<Record<string, unknown>>;
    if (answer['ok'] === true) return answer;
    const code =
      typeof answer['error'] === 'string' && ERROR_CODE.test(answer['error'])
        ? answer['error']
        : undefined;
    const hint = code !== undefined && Object.hasOwn(HINTS, code) ? HINTS[code] : undefined;
    throw new SlackChannelError(
      `Slack refused ${method}${code === undefined ? '' : ` (${code})`}.${hint ? ` ${hint}` : ''}`,
      {
        transient: code === 'ratelimited' || code === 'internal_error' || code === 'fatal_error',
        code,
      },
    );
  }
}
