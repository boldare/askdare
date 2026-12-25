import { HubSpotHandoffError } from './error';
import { errorDetails } from './error-details';

export const HUBSPOT_API: string = 'https://api.hubapi.com';
export const HUBSPOT_API_VERSION: string = '2026-09';

/** Under the ten seconds core gives a handoff, so core's deadline never cuts a request off. */
const BUDGET_MS = 9000;
const REQUEST_TIMEOUT_MS = 4000;
const MIN_REQUEST_MS = 1000;
const RETRY_DELAY_MS = 1000;

export type HubSpotStep = 'contact' | 'ticket' | 'property' | 'pipeline' | 'owner';

export interface HubSpotRequest {
  readonly token: string;
  readonly step: HubSpotStep;
  /** The path after the API's origin, with the dated version in it. */
  readonly path: string;
  /** Sent as JSON with a `POST`. Without it, the request is a `GET`. */
  readonly body?: unknown;
  /** When the handoff's call started, from `Date.now()`. Every request shares its budget. */
  readonly startedAt: number;
  /** Parse a 2xx answer's body as JSON. Otherwise it is cancelled unread. */
  readonly readResult: boolean;
}

export type HubSpotAnswer =
  | { readonly ok: true; readonly status: number; readonly result: unknown }
  | { readonly ok: false; readonly status: number; readonly body: string };

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const timedOut = (step: HubSpotStep, ms: number): HubSpotHandoffError =>
  new HubSpotHandoffError(`HubSpot did not answer within ${ms} ms (${step}).`);

/** A refusal as an error: the status, and HubSpot's category and correlation ID when they look right. */
export function statusError(step: HubSpotStep, status: number, body: string): HubSpotHandoffError {
  const { category, correlationId } = errorDetails(body);
  return new HubSpotHandoffError(
    `HubSpot answered ${status} (${step})` +
      (category ? `, category ${category}` : '') +
      (correlationId ? `, correlation ID ${correlationId}` : '') +
      '.',
  );
}

async function send(request: HubSpotRequest, ms: number): Promise<HubSpotAnswer> {
  const { step } = request;
  const signal = AbortSignal.timeout(ms);
  let response: Response;
  try {
    response = await fetch(`${HUBSPOT_API}${request.path}`, {
      headers: {
        authorization: `Bearer ${request.token}`,
        accept: 'application/json',
        ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(request.body === undefined ? {} : { method: 'POST', body: JSON.stringify(request.body) }),
      redirect: 'manual',
      signal,
    });
  } catch (cause) {
    if (signal.aborted) throw timedOut(step, ms);
    throw new HubSpotHandoffError(`HubSpot could not be reached (${step}).`, { cause });
  }
  const { status } = response;
  if (status >= 300 && status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new HubSpotHandoffError(
      `HubSpot answered with a redirect (${status}), which is not followed (${step}).`,
    );
  }
  if (response.ok && !request.readResult) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: true, status, result: undefined };
  }
  // The fetch's signal bounds the body too.
  let text = '';
  try {
    text = await response.text();
  } catch (cause) {
    // A refusal's status stands without its body.
    if (response.ok) {
      throw signal.aborted
        ? timedOut(step, ms)
        : new HubSpotHandoffError(`HubSpot's answer was cut off (${step}).`, { cause });
    }
  }
  if (!response.ok) return { ok: false, status, body: text };
  try {
    return { ok: true, status, result: JSON.parse(text) };
  } catch {
    return { ok: true, status, result: undefined };
  }
}

/**
 * Sends one request to HubSpot within the call's budget. Only a `429` is retried, once, after a
 * second, when the budget still has room for it. A redirect, a network error, a timeout before
 * the status, and a 2xx answer that can't be read in full all throw. Refusals come back for the
 * caller to judge, with an empty body when theirs didn't arrive in time.
 */
export async function hubspotRequest(request: HubSpotRequest): Promise<HubSpotAnswer> {
  const left = (): number => BUDGET_MS - (Date.now() - request.startedAt);
  for (let attempt = 1; ; attempt += 1) {
    if (left() < MIN_REQUEST_MS) {
      throw new HubSpotHandoffError(
        `Too little of the handoff's time was left to call HubSpot (${request.step}).`,
      );
    }
    const answer = await send(request, Math.min(REQUEST_TIMEOUT_MS, left()));
    if (answer.ok || answer.status !== 429 || attempt > 1) return answer;
    if (left() - RETRY_DELAY_MS < MIN_REQUEST_MS) return answer;
    await wait(RETRY_DELAY_MS);
  }
}
