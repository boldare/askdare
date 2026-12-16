import { memoryStorage } from '@boldare/askdare-client';
import { recordedServer, testConfig } from '@boldare/askdare-client/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collect, send, setup, user } from './test-support';
import { askdareTransport } from './transport';

const humanCheck = { provider: 'turnstile', siteKey: 'site-key' } as const;

describe('askdareTransport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws without humanToken for a bot with a human check, and for a basePath that isn’t a path', () => {
    expect(() =>
      askdareTransport({ config: testConfig({ humanCheck }), storage: memoryStorage() }),
    ).toThrow(TypeError);
    expect(() =>
      askdareTransport({
        config: testConfig({ humanCheck }),
        storage: memoryStorage(),
        humanToken: async () => 'token',
      }),
    ).not.toThrow();
    for (const basePath of ['https://other.example/api/chat', 'api/chat', '//other.example']) {
      expect(() =>
        askdareTransport({ config: testConfig({ basePath }), storage: memoryStorage() }),
      ).toThrow(TypeError);
    }
  });

  it('touches no browser global until it is used', () => {
    // Node has no window: the default storage must wait for a request.
    expect(() => askdareTransport({ config: testConfig() })).not.toThrow();
  });

  it('asks humanToken for a new session of a bot with a human check, and sends its token', async () => {
    const server = recordedServer('text');
    const humanToken = vi.fn(async () => 'turnstile-token');
    const { transport } = setup(server, { humanCheck }, { humanToken });
    await collect(await send(transport, [user('Hi')]));
    expect(humanToken).toHaveBeenCalledOnce();
    expect(server.requests[0]).toMatchObject({
      path: '/session',
      body: { botId: 'support', humanToken: 'turnstile-token' },
    });
  });

  it('sends the visitor’s language from the config, and the bot’s own route and id', async () => {
    const { widget } = testConfig();
    const server = recordedServer('text');
    // The fake route answers under /api/chat only.
    const elsewhere = {
      ...server,
      fetch: ((input, init) =>
        server.fetch(String(input).replace('/api/helpdesk', '/api/chat'), init)) as typeof fetch,
    };
    const { transport, calls } = setup(elsewhere, {
      basePath: '/api/helpdesk',
      botId: 'helper',
      widget: { ...widget, locale: 'pl' },
    });
    await collect(await send(transport, [user('Cześć')]));
    expect(calls.map((call) => call.url)).toEqual([
      '/api/helpdesk/session',
      '/api/helpdesk/messages',
    ]);
    expect(server.requests.map((request) => request.body['botId'])).toEqual(['helper', 'helper']);
    expect(server.requests.at(-1)).toMatchObject({
      path: '/messages',
      body: { botId: 'helper', text: 'Cześć', locale: 'pl' },
    });
  });

  it('keeps the conversation in the page’s localStorage under askdare’s own keys by default', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => void entries.set(key, value),
        removeItem: (key: string) => void entries.delete(key),
      },
    });
    const server = recordedServer('text');
    const transport = askdareTransport({ config: testConfig(), fetch: server.fetch });
    await collect(await send(transport, [user('Hi')]));
    expect(Object.fromEntries(entries)).toEqual({ 'askdare:support:resume': 'resume-1' });
  });
});
