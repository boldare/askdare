import OpenAI from 'openai';
import type { OpenAIClientOptions } from '../client';
import type { ProviderProfile } from './profile';

/** The names in `OPENAI_CUSTOM_HEADERS`, which the SDK adds to every client's requests. */
function customHeaderNames(): string[] {
  return (process.env['OPENAI_CUSTOM_HEADERS'] ?? '').split('\n').flatMap((line) => {
    const colon = line.indexOf(':');
    return colon > 0 ? [line.slice(0, colon).trim()] : [];
  });
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * The request field a validation error names, from its `metadata.raw`: a list of issues with a
 * `path`. Only a field askdare sent: an issue inside `input` is about the conversation, and the
 * rest of `raw` may quote it.
 */
function refusedField(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const issues = JSON.parse(raw) as unknown;
    if (!Array.isArray(issues)) return undefined;
    const fields = issues.map((issue: { path?: unknown } | null) =>
      Array.isArray(issue?.path) ? (issue.path[0] as unknown) : undefined,
    );
    return fields.find(
      (field): field is string =>
        typeof field === 'string' && field !== 'input' && /^[a-z_]{1,40}$/.test(field),
    );
  } catch {
    return undefined;
  }
}

/**
 * An error body as the SDK can keep it. The SDK reads only `error`, and OpenRouter puts its
 * canonical `error_type` beside it; its `metadata` can hold the flagged input, so only the limit's
 * name, a refused field's name and whether a content check listed its findings are taken from
 * there. Undefined when the body isn't such an error.
 */
export function flattenError(body: unknown): { readonly error: object } | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { error, error_type: outer, metadata: beside } = body as Record<string, unknown>;
  if (typeof error !== 'object' || error === null) return undefined;
  const {
    code,
    message,
    param,
    type,
    error_type: inner,
    metadata,
  } = error as Record<string, unknown>;
  const meta = { ...(beside as object | null), ...(metadata as object | null) } as Record<
    string,
    unknown
  >;
  return {
    error: {
      code,
      message,
      param: text(param) ?? refusedField(meta['raw']),
      type,
      error_type: text(outer) ?? text(inner) ?? text(meta['error_type']),
      limit_source: text(meta['limit_source']),
      // A guardrail's findings, or a moderation's: what was found stays out.
      content_blocked:
        Array.isArray(meta['patterns']) || Array.isArray(meta['reasons']) || undefined,
    },
  };
}

/** Where a request carries its {@link watchAttempts}: the SDK copies `fetchOptions` to its `fetch`. */
const ATTEMPTS = Symbol('askdare.attempts');

interface Attempts {
  /** An attempt got no answer, or only part of one. */
  lost: boolean;
  /** The last attempt went out and wasn't answered with an error. */
  open: boolean;
}

/** Gateways and proxies that gave up waiting: what they passed on may have run to its end. */
const GAVE_UP: ReadonlySet<number> = new Set([408, 504, 522, 524]);

/**
 * Watches one call for attempts that got no answer. The SDK tries again after a lost connection or
 * `timeoutMs` without headers, and the server may have run and billed the attempt it gave up on,
 * while the answer reports only its own charge. An attempt answered with an error isn't billed.
 */
export function watchAttempts(): {
  readonly options: { readonly fetchOptions: object };
  lost(): boolean;
  /** Whether any attempt may have been billed: false when each was answered with an error. */
  mayBeBilled(): boolean;
} {
  const attempts: Attempts = { lost: false, open: false };
  return {
    options: { fetchOptions: { [ATTEMPTS]: attempts } },
    lost: () => attempts.lost,
    mayBeBilled: () => attempts.lost || attempts.open,
  };
}

/**
 * `fetch` that rewrites error answers with {@link flattenError}; everything else passes as is. It
 * follows no redirect: a 307 or 308 would send the whole conversation to whatever address the
 * answer names, over plain http too. The classifier explains the 3xx instead.
 */
function profileFetch(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const { [ATTEMPTS]: attempts, ...rest } = (init ?? {}) as RequestInit & {
      [ATTEMPTS]?: Attempts;
    };
    // Tried again although the last attempt answered: its body took longer than the timeout.
    if (attempts?.open) attempts.lost = true;
    let response: Response;
    try {
      response = await send(input, { ...rest, redirect: 'manual' });
    } catch (error) {
      if (attempts) attempts.lost = true;
      throw error;
    }
    if (attempts) {
      attempts.open = response.ok;
      if (GAVE_UP.has(response.status)) attempts.lost = true;
    }
    if (response.ok || !/\bjson\b/.test(response.headers.get('content-type') ?? '')) {
      return response;
    }
    const body = await response.text();
    let flat: string | undefined;
    try {
      const error = flattenError(JSON.parse(body));
      flat = error && JSON.stringify(error);
    } catch {
      // Not JSON after all: the SDK gets the text.
    }
    const headers = new Headers(response.headers);
    // Of the body as it came, compressed perhaps.
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(flat ?? body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/**
 * The SDK client for a provider profile. Nothing of the app's OpenAI setup goes to the other
 * company: not the organization or project, nor the admin key, nor `OPENAI_CUSTOM_HEADERS`.
 */
export function createProfileClient(
  profile: ProviderProfile,
  options: Omit<OpenAIClientOptions, 'baseURL'>,
): OpenAI {
  return new OpenAI({
    apiKey: options.apiKey,
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    baseURL: profile.baseURL,
    defaultHeaders: {
      ...Object.fromEntries(customHeaderNames().map((name) => [name, null])),
      // Again here, since a custom `Authorization` header set to null would remove the SDK's own.
      Authorization: `Bearer ${options.apiKey}`,
      ...profile.headers,
    },
    fetch: profileFetch(options.fetch ?? fetch),
    timeout: options.timeoutMs ?? 60_000,
    maxRetries: options.maxRetries ?? 2,
  });
}
