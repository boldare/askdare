import Anthropic from '@anthropic-ai/sdk';
import { guardedFetch } from './guarded-fetch';

/**
 * An SDK client that honours none of the SDK's environment variables (ADR-0047, decision 7): each
 * option a variable could set is given here. A non-null `apiKey` is the client's only credential,
 * so the SDK's credential chain never runs.
 */
export function anthropicClient(key: string, baseURL: string): Anthropic {
  const client = new Anthropic({
    apiKey: key,
    authToken: null,
    webhookKey: null,
    baseURL,
    logLevel: 'off',
    // `false` turns off the spans only: trace headers would still go out.
    openTelemetry: { traces: false, propagation: false },
    maxRetries: 2,
    timeout: 60_000,
    fetch: guardedFetch(new URL(baseURL).origin, key),
  });
  // The SDK merges ANTHROPIC_CUSTOM_HEADERS into its default headers whatever the options say,
  // over its own headers of the same names. askdare sets no default headers, so it keeps none.
  (client as unknown as { _options: { defaultHeaders?: unknown } })._options.defaultHeaders =
    undefined;
  return client;
}
