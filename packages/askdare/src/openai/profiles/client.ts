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
 * name, a refused field's name and whether a content check listed its findings are taken from there. Undefined when the body isn't such an error.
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
      content_blocked: Array.isArray(meta['patterns']) || undefined,
    },
  };
}

/**
 * `fetch` that rewrites error answers with {@link flattenError}; everything else passes as is. It
 * follows no redirect: a 307 or 308 would send the whole conversation to whatever address the
 * answer names, over plain http too. The classifier explains the 3xx instead.
 */
function profileFetch(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await send(input, { ...init, redirect: 'manual' });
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
