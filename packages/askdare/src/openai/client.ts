import OpenAI from 'openai';

export interface OpenAIClientOptions {
  readonly apiKey: string;
  /** Override for tests or proxies. */
  readonly baseURL?: string;
  /** Per-request timeout for the SDK. Default 60 s; the turn deadline is enforced separately. */
  readonly timeoutMs?: number;
  /** SDK retries for failed requests before streaming starts. Default 2. */
  readonly maxRetries?: number;
  /** Custom fetch, for example to route through a proxy. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /**
   * The key was given to `openai()`, so it is the only setting taken: no organization, project,
   * base URL or custom headers come from the environment.
   */
  readonly givenKey?: boolean;
  /** Answers a redirect instead of following it, which would send the request somewhere else. */
  readonly refuseRedirects?: boolean;
}

/** OpenAI's address, for a client that must not read `OPENAI_BASE_URL`. */
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** The names in `OPENAI_CUSTOM_HEADERS`, which the SDK adds to every client's requests. */
function customHeaderNames(): string[] {
  return (process.env['OPENAI_CUSTOM_HEADERS'] ?? '').split('\n').flatMap((line) => {
    const colon = line.indexOf(':');
    return colon > 0 ? [line.slice(0, colon).trim()] : [];
  });
}

/**
 * Client options that take nothing from the environment but `OPENAI_LOG`: not the organization or
 * project, nor the admin key or webhook secret, nor `OPENAI_CUSTOM_HEADERS`. The caller sets the
 * base URL, since the SDK would read `OPENAI_BASE_URL` otherwise.
 */
export function isolatedOptions(apiKey: string): {
  readonly apiKey: string;
  readonly adminAPIKey: null;
  readonly organization: null;
  readonly project: null;
  readonly webhookSecret: null;
  readonly defaultHeaders: Readonly<Record<string, string | null>>;
} {
  return {
    apiKey,
    adminAPIKey: null,
    organization: null,
    project: null,
    webhookSecret: null,
    defaultHeaders: {
      ...Object.fromEntries(customHeaderNames().map((name) => [name, null])),
      // Again here, since a custom `Authorization` header set to null would remove the SDK's own.
      Authorization: `Bearer ${apiKey}`,
    },
  };
}

/** `fetch` that answers a redirect with the 3xx itself, so the SDK fails instead of following it. */
export function refusingRedirects(send: typeof fetch): typeof fetch {
  return (input, init) => send(input, { ...init, redirect: 'manual' });
}

/** The SDK client with askdare's explicit timeout and retries. */
export function createOpenAIClient(options: OpenAIClientOptions): OpenAI {
  const send = options.refuseRedirects ? refusingRedirects(options.fetch ?? fetch) : options.fetch;
  const baseURL = options.baseURL ?? (options.givenKey ? OPENAI_BASE_URL : undefined);
  return new OpenAI({
    ...(options.givenKey ? isolatedOptions(options.apiKey) : { apiKey: options.apiKey }),
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(send === undefined ? {} : { fetch: send }),
    timeout: options.timeoutMs ?? 60_000,
    maxRetries: options.maxRetries ?? 2,
  });
}
