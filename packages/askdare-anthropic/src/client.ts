import Anthropic from '@anthropic-ai/sdk';
import { guardedFetch } from './guarded-fetch';

/**
 * An SDK client that honours none of the SDK's environment variables (ADR-0047, decision 7): each
 * option a variable could set is given here. The SDK still reads `ANTHROPIC_CUSTOM_HEADERS` in
 * every case, so the guarded `fetch` passes on only the header names the SDK sets itself, then the
 * version and the key. A non-null `apiKey` is the client's only credential, so the SDK's
 * credential chain never runs.
 */
export function anthropicClient(key: string, baseURL: string): Anthropic {
  return new Anthropic({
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
}
