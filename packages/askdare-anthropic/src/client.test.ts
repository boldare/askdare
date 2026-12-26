import { describe, expect, it } from 'vitest';
import { anthropicClient } from './client';
import { FAKE_BASE_URL } from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { KEY } from './test-kit';

/*
 * ADR-0047, decision 7: the SDK's client gets every option a variable could set. The guard on its
 * `fetch` hides some of them on the wire, such as a key from the environment, so they are read here.
 */

useHostileEnvironment();

describe("the SDK's client", () => {
  it('takes the given key as its only credential, and no other from the environment', () => {
    const client = anthropicClient(KEY, FAKE_BASE_URL);
    expect(client.apiKey).toBe(KEY);
    expect(client.authToken).toBeNull();
    expect(client.webhookKey).toBeNull();
    expect(client.credentials).toBeNull();
  });

  it('sends to the given address, and logs nothing', () => {
    const client = anthropicClient(KEY, FAKE_BASE_URL);
    expect(client.baseURL).toBe(FAKE_BASE_URL);
    expect(client.logLevel).toBe('off');
  });

  it('turns off spans and trace context, which the variables turn on with conversations in spans', () => {
    expect(anthropicClient(KEY, FAKE_BASE_URL).openTelemetry).toMatchObject({
      propagation: false,
      traces: { enabled: false, contentMode: 'metadata_only' },
    });
  });

  it('retries twice and waits a minute at most for a response', () => {
    const client = anthropicClient(KEY, FAKE_BASE_URL);
    expect(client.maxRetries).toBe(2);
    expect(client.timeout).toBe(60_000);
  });
});
