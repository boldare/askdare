import { commonFailure, errorCode, type Failure, isFailure, postJson, statusText } from './request';
import { ZendeskHandoffError } from './zendesk-error';

/** The one scope the transport asks for: creating tickets. The README quotes it. */
export const ZENDESK_SCOPE = 'tickets:write';
/** Sent on every exchange, so a client created before 2026-04-30 gets no token that never expires. */
export const TOKEN_LIFETIME_S = 1800;
/** A token is replaced this long before it expires, so none expires during a request. */
const REFRESH_EARLY_MS = 60_000;
const WHAT = 'the token request';

export interface AccessToken {
  readonly value: string;
  /** `true` when an earlier handoff exchanged it: a `401` then means it went stale. */
  readonly cached: boolean;
}

export interface TokenCache {
  /** A valid token, from the cache or a new exchange that handoffs at the same time share. */
  readonly get: (ms: number) => Promise<AccessToken | Failure>;
  /** A new exchange, whatever the cache holds: whether Zendesk still takes the credentials. */
  readonly renew: (ms: number) => Promise<AccessToken | Failure>;
  /** Forgets the token if it is still the cached one. */
  readonly drop: (value: string) => void;
}

interface Issued {
  readonly value: string;
  readonly refreshAt: number;
}

function parseToken(answer: unknown): Issued | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { access_token: value, expires_in: expiresIn } = answer as Record<string, unknown>;
  if (typeof value !== 'string' || value === '') return undefined;
  const lifetime = expiresIn ?? TOKEN_LIFETIME_S;
  if (typeof lifetime !== 'number' || !Number.isFinite(lifetime) || lifetime <= 0) {
    return undefined;
  }
  return { value, refreshAt: Date.now() + lifetime * 1000 - REFRESH_EARLY_MS };
}

async function refusal(response: Response): Promise<ZendeskHandoffError> {
  const code = await errorCode(response);
  const status = statusText(response.status, code);
  if (response.status === 401) {
    return new ZendeskHandoffError(
      `Zendesk refused the OAuth client ${status}. Check clientId and clientSecret.`,
    );
  }
  if (code === 'invalid_scope') {
    return new ZendeskHandoffError(
      `Zendesk refused the scope ${ZENDESK_SCOPE} ${status}. Allow it on the OAuth client.`,
    );
  }
  if (response.status === 404) {
    return new ZendeskHandoffError(`Zendesk answered 404 to ${WHAT}. Check subdomain.`);
  }
  return new ZendeskHandoffError(
    `Zendesk refused ${WHAT} ${status}. Check that the OAuth client is confidential and that its agent is active.`,
  );
}

/**
 * Exchanges the OAuth client's credentials for an access token and keeps it in this closure
 * until shortly before it expires. A failed exchange is not kept.
 */
export function tokenCache(
  origin: string,
  clientId: string,
  clientSecret: string,
  retryDelayMs: number,
): TokenCache {
  const body = JSON.stringify({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: ZENDESK_SCOPE,
    expires_in: TOKEN_LIFETIME_S,
  });
  let cached: Issued | undefined;
  let inFlight: Promise<Issued | Failure> | undefined;

  async function exchange(ms: number): Promise<Issued | Failure> {
    const response = await postJson(`${origin}/oauth/tokens`, {}, body, ms, WHAT, retryDelayMs);
    if (isFailure(response)) return response;
    const common = await commonFailure(response, WHAT, retryDelayMs);
    if (common) return common;
    if (!response.ok) return { error: await refusal(response) };
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      answer = undefined;
    }
    const issued = parseToken(answer);
    if (!issued) {
      return { error: new ZendeskHandoffError(`Zendesk answered ${WHAT} with no usable token.`) };
    }
    cached = issued;
    return issued;
  }

  async function renew(ms: number): Promise<AccessToken | Failure> {
    inFlight ??= exchange(ms).finally(() => {
      inFlight = undefined;
    });
    const issued = await inFlight;
    return isFailure(issued) ? issued : { value: issued.value, cached: false };
  }

  return {
    async get(ms) {
      if (cached && Date.now() < cached.refreshAt) return { value: cached.value, cached: true };
      return renew(ms);
    },
    renew,
    drop(value) {
      if (cached?.value === value) cached = undefined;
    },
  };
}
