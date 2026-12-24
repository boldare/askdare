import { ZendeskHandoffError } from './zendesk-error';

/** A request that failed, and how long to wait before the handoff's one retry, if any helps. */
export interface Failure {
  readonly error: ZendeskHandoffError;
  readonly retryAfterMs?: number | undefined;
}

const ERROR_CODE = /^[A-Za-z_]{1,64}$/;

export const isFailure = (value: unknown): value is Failure =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  value.error instanceof ZendeskHandoffError;

/**
 * One `POST` to Zendesk with JSON, no redirects and a timeout. Resolves with the answer, whatever
 * its status, or with a retryable failure when there was none.
 */
export async function postJson(
  url: string,
  headers: Readonly<Record<string, string>>,
  body: string,
  ms: number,
  what: string,
  retryDelayMs: number,
): Promise<Response | Failure> {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(ms),
    });
  } catch (cause) {
    const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
    return {
      error: new ZendeskHandoffError(
        timedOut
          ? `Zendesk did not answer ${what} within ${ms} ms.`
          : `Zendesk could not be reached for ${what}.`,
        { cause },
      ),
      retryAfterMs: retryDelayMs,
    };
  }
}

/** Zendesk's answers can quote the ticket and the visitor's details: drop them unread. */
export async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/**
 * The `error` field of a `4xx` answer, when it is a plain code such as `invalid_client` or
 * `RecordInvalid`. Nothing else of the body is read, since it may quote what was sent.
 */
export async function errorCode(response: Response): Promise<string | undefined> {
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return undefined;
  }
  const code =
    typeof parsed === 'object' && parsed !== null && 'error' in parsed ? parsed.error : undefined;
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : undefined;
}

/** `Retry-After` in whole seconds, as Zendesk sends it with a `429`. */
export function retryAfterMs(response: Response, fallbackMs: number): number {
  const value = response.headers.get('retry-after')?.trim() ?? '';
  return /^\d{1,6}$/.test(value) ? Number(value) * 1000 : fallbackMs;
}

/** The status and, when there is one, Zendesk's error code, as `(401 invalid_client)`. */
export const statusText = (status: number, code: string | undefined): string =>
  code === undefined ? `(${status})` : `(${status} ${code})`;

/**
 * What every request does with a redirect, a `429` and a `5xx`. Returns `undefined` for the
 * other statuses, which the caller handles.
 */
export async function commonFailure(
  response: Response,
  what: string,
  retryDelayMs: number,
): Promise<Failure | undefined> {
  const { status } = response;
  if (status >= 300 && status < 400) {
    await discard(response);
    return {
      error: new ZendeskHandoffError(
        `Zendesk answered ${what} with a redirect (${status}), which is not followed.`,
      ),
    };
  }
  if (status === 429) {
    await discard(response);
    return {
      error: new ZendeskHandoffError(`Zendesk limited ${what} (429).`),
      retryAfterMs: retryAfterMs(response, retryDelayMs),
    };
  }
  if (status >= 500) {
    await discard(response);
    return {
      error: new ZendeskHandoffError(`Zendesk answered ${status} to ${what}.`),
      retryAfterMs: retryDelayMs,
    };
  }
  return undefined;
}
