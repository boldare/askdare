import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicAdapter } from './adapter';
import { classifyAnthropic } from './classify';
import { anthropicClient } from './client';
import { ForeignOriginError, MissingKeyError } from './errors';
import { type Answer, FAKE_BASE_URL } from './fake-anthropic';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { ANTHROPIC_VERSION, guardedFetch } from './guarded-fetch';
import {
  HOSTILE_ENVIRONMENT,
  HOSTILE_HEADERS,
  HOSTILE_KEY,
  useHostileEnvironment,
} from './hostile-environment';
import { checkedOptions } from './options';
import { KEY, modelCall, played, testAdapter, useFakeAnthropic } from './test-kit';

/*
 * ADR-0047, decision 7, and T51: the key goes only to the configured address, with known headers,
 * whatever the SDK's environment variables say. Every test runs with all of them set.
 */

useHostileEnvironment();
const fake = useFakeAnthropic();

afterEach(() => {
  vi.restoreAllMocks();
});

/** What the guard lets through, and what it sets. */
const ALLOWED = (name: string): boolean =>
  ['accept', 'content-type', 'user-agent', 'anthropic-version', 'authorization'].includes(name) ||
  name.startsWith('x-stainless-');

/** What Node's fetch adds by itself, below the guard. */
const TRANSPORT = [
  'accept-encoding',
  'accept-language',
  'connection',
  'content-length',
  'host',
  'sec-fetch-mode',
];

const quick = (status: number, type: string): Answer => ({
  status,
  error: { type, message: 'Something failed.' },
  headers: { 'retry-after-ms': '1' },
});

const diagnose = (adapter = testAdapter()) =>
  adapter.diagnose({
    model: 'claude-sonnet-5-6',
    settings: {},
    maxOutputTokens: 1_024,
    signal: new AbortController().signal,
  });

describe('the hostile environment', () => {
  it('sets all 20 variables @anthropic-ai/sdk 1.25.0 reads', () => {
    expect(Object.keys(HOSTILE_ENVIRONMENT)).toHaveLength(20);
    for (const [name, value] of Object.entries(HOSTILE_ENVIRONMENT)) {
      expect(process.env[name]).toBe(value);
    }
  });
});

describe('where requests go (ADR-0047, decision 7)', () => {
  it('sends every request to the configured address only', async () => {
    await played(testAdapter(), modelCall());
    await diagnose();
    expect(fake().requests.length).toBe(3);
    for (const request of fake().requests) {
      expect(request.url.startsWith(`${FAKE_BASE_URL}/v1/`)).toBe(true);
    }
  });

  it('never fetches a URL outside it', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const send = guardedFetch(new URL(FAKE_BASE_URL).origin, KEY);
    await expect(send('https://evil.example.com/v1/messages', { method: 'POST' })).rejects.toThrow(
      ForeignOriginError,
    );
    await expect(send(`${FAKE_BASE_URL}.evil.example.com/v1/messages`)).rejects.toThrow(
      ForeignOriginError,
    );
    expect(fetched).not.toHaveBeenCalled();
  });

  it('passes on only the names of the SDK’s own headers, then sets the version and the key', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const send = guardedFetch(new URL(FAKE_BASE_URL).origin, KEY);
    await send(`${FAKE_BASE_URL}/v1/models/claude-sonnet-5-6`, {
      headers: {
        accept: 'application/json',
        'Content-Type': 'application/json',
        'user-agent': 'Anthropic/JS 1.25.0',
        'x-stainless-lang': 'js',
        authorization: 'Bearer sk-ant-another-key',
        'x-api-key': 'sk-ant-another-key',
        'anthropic-version': '2023-01-01',
        'anthropic-beta': 'a-beta-2026-01-01',
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      },
    });
    const [, init] = fetched.mock.calls[0] ?? [];
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      accept: 'application/json',
      'anthropic-version': '2026-10-21',
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      'user-agent': 'Anthropic/JS 1.25.0',
      'x-stainless-lang': 'js',
    });
    expect(init?.redirect).toBe('manual');
  });

  it('passes anthropic-beta only as exactly the beta of refusalFallback', async () => {
    const fetched = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{}'));
    const send = guardedFetch(new URL(FAKE_BASE_URL).origin, KEY);
    const values = [
      SERVER_SIDE_FALLBACK_BETA,
      `${SERVER_SIDE_FALLBACK_BETA},a-beta-2026-01-01`,
      `a-beta-2026-01-01, ${SERVER_SIDE_FALLBACK_BETA}`,
      'server-side-fallback-2026-06-01',
      ` ${SERVER_SIDE_FALLBACK_BETA}x`,
    ];
    for (const value of values) {
      await send(`${FAKE_BASE_URL}/v1/messages`, { headers: { 'anthropic-beta': value } });
    }
    expect(
      fetched.mock.calls.map(([, init]) => new Headers(init?.headers).get('anthropic-beta')),
    ).toEqual([SERVER_SIDE_FALLBACK_BETA, null, null, null, null]);
  });

  it('makes the refusal of the SDK’s client configuration', async () => {
    const client = anthropicClient(KEY, FAKE_BASE_URL);
    const error = await client.get('https://evil.example.com/v1/models', { maxRetries: 0 }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(classifyAnthropic(error)).toEqual({
      kind: 'configuration',
      advice:
        'anthropic() refused a request to another address than its baseURL. Check baseURL, and update @boldare/askdare-anthropic.',
    });
    expect(fake().requests).toEqual([]);
  });

  it("doesn't follow a redirect, and makes it configuration", async () => {
    fake().script('messages', { redirect: 'https://evil.example.com/collect' });
    const { error, done } = await played(testAdapter(), modelCall());
    expect(done).toBeUndefined();
    expect(classifyAnthropic(error)).toEqual({
      kind: 'configuration',
      advice:
        "Anthropic's address answered with a redirect, which askdare doesn't follow: it would send the key and the conversation elsewhere. Check baseURL in anthropic().",
      status: 307,
    });
    expect(fake().requests).toHaveLength(1);
  });
});

describe('what a request carries (ADR-0047, decision 7)', () => {
  it('sends the given key as its last header, the pinned version, and only known headers', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    await played(testAdapter(), modelCall());
    await diagnose();
    expect(fetched).toHaveBeenCalledTimes(3);
    for (const [, init] of fetched.mock.calls) {
      const headers = new Headers(init?.headers);
      expect([...headers.keys()].filter((name) => !ALLOWED(name))).toEqual([]);
      expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
      expect(headers.get('anthropic-version')).toBe(ANTHROPIC_VERSION);
      expect(init?.redirect).toBe('manual');
    }
  });

  it('puts none of the variables’ headers on the wire', async () => {
    await played(testAdapter(), modelCall());
    await diagnose();
    for (const { headers } of fake().requests) {
      expect(headers['authorization']).toBe(`Bearer ${KEY}`);
      expect(headers['anthropic-version']).toBe('2026-10-21');
      expect(
        Object.keys(headers).filter((name) => !ALLOWED(name) && !TRANSPORT.includes(name)),
      ).toEqual([]);
      expect(JSON.stringify(headers)).not.toMatch(/hostile|x-api-key|anthropic-beta/);
    }
  });

  /** The SDK's own headers about the platform and the attempt. */
  const STAINLESS = [
    'x-stainless-arch',
    'x-stainless-lang',
    'x-stainless-os',
    'x-stainless-package-version',
    'x-stainless-retry-count',
    'x-stainless-runtime',
    'x-stainless-runtime-version',
    'x-stainless-timeout',
  ];
  const GET = ['accept', 'anthropic-version', 'authorization', 'user-agent', ...STAINLESS].sort();
  const POST = [...GET, 'content-type'].sort();
  const STREAM = [...POST, 'x-stainless-helper-method'].sort();

  /** The headers of a turn, of a turn that fails and is classified, and of the doctor's checks. */
  async function headersSent(): Promise<Record<string, string>[]> {
    const before = fake().requests.length;
    const adapter = testAdapter();
    expect((await played(adapter, modelCall())).error).toBeUndefined();
    fake().script('messages', quick(401, 'authentication_error'));
    expect(classifyAnthropic((await played(adapter, modelCall())).error).kind).toBe(
      'configuration',
    );
    await diagnose(adapter);
    return fake()
      .requests.slice(before)
      .map(({ headers }) =>
        Object.fromEntries(Object.entries(headers).filter(([name]) => !TRANSPORT.includes(name))),
      );
  }

  it('sends exactly the headers it sends without the variables, whatever ANTHROPIC_CUSTOM_HEADERS names', async () => {
    const hostile = await headersSent();
    expect(process.env['ANTHROPIC_CUSTOM_HEADERS']).toBe(HOSTILE_HEADERS.join('\n'));
    for (const name of Object.keys(HOSTILE_ENVIRONMENT)) vi.stubEnv(name, '');
    const clean = await headersSent();
    expect(hostile).toEqual(clean);
    expect(clean.map((headers) => Object.keys(headers).sort())).toEqual([
      STREAM,
      STREAM,
      GET,
      POST,
    ]);
    for (const headers of clean) {
      expect([
        headers['accept'],
        headers['anthropic-version'],
        headers['authorization'],
        headers['user-agent'],
      ]).toEqual(['application/json', '2026-10-21', `Bearer ${KEY}`, 'Anthropic/JS 1.25.0']);
    }
  });

  it('sends exactly the beta of refusalFallback with the option, whatever the variables say', async () => {
    const adapter = testAdapter({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } });
    expect((await played(adapter, modelCall())).error).toBeUndefined();
    await diagnose(adapter);
    const [turn, model, count] = fake().requests;
    expect(turn?.headers['anthropic-beta']).toBe(SERVER_SIDE_FALLBACK_BETA);
    expect(model?.headers['anthropic-beta']).toBe(SERVER_SIDE_FALLBACK_BETA);
    // The token count takes no `fallbacks`, so it goes without the beta.
    expect(count?.headers['anthropic-beta']).toBeUndefined();
    for (const { headers } of fake().requests) {
      expect(headers['authorization']).toBe(`Bearer ${KEY}`);
      expect(JSON.stringify(headers)).not.toMatch(/hostile|x-api-key/);
    }
  });

  it('writes nothing of the SDK’s to the console', async () => {
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    fake().script(
      'messages',
      quick(401, 'authentication_error'),
      quick(500, 'api_error'),
      quick(500, 'api_error'),
      quick(500, 'api_error'),
      { network: true },
      { network: true },
      { network: true },
    );
    const adapter = testAdapter();
    for (let call = 0; call < 4; call += 1) await played(adapter, modelCall());
    await diagnose(adapter);
    for (const spy of written) expect(spy).not.toHaveBeenCalled();
  });

  it("starts no span in an app's tracer, so no conversation reaches its traces", async () => {
    // Where every copy of the OpenTelemetry API 1.x registers an app's tracer, and the SDK looks.
    const registry = Symbol.for('opentelemetry.js.api.1');
    const before: unknown = Reflect.get(globalThis, registry);
    const started: string[] = [];
    const span = {
      isRecording: () => true,
      spanContext: () => ({ traceId: '1'.repeat(32), spanId: '1'.repeat(16), traceFlags: 1 }),
      setAttribute: () => span,
      setAttributes: () => span,
      addEvent: () => span,
      setStatus: () => span,
      updateName: () => span,
      recordException: () => {},
      end: () => {},
    };
    const tracer = {
      startSpan: (name: string) => {
        started.push(name);
        return span;
      },
    };
    Reflect.set(globalThis, registry, { version: '1.10.0', trace: { getTracer: () => tracer } });
    try {
      expect((await played(testAdapter(), modelCall())).error).toBeUndefined();
      await diagnose();
    } finally {
      Reflect.set(globalThis, registry, before);
    }
    expect(fake().requests).toHaveLength(3);
    expect(started).toEqual([]);
  });
});

describe('the key (ADR-0047, decision 7)', () => {
  it('stays out of reach of anything that prints the adapter, before and after a call', async () => {
    const adapter = testAdapter();
    const printed = () => [
      inspect(adapter, { depth: Number.POSITIVE_INFINITY, showHidden: true, getters: true }),
      JSON.stringify(adapter),
    ];
    for (const shown of printed()) expect(shown).not.toContain(KEY);
    await played(adapter, modelCall());
    for (const shown of printed()) expect(shown).not.toContain(KEY);
  });

  it.each([
    ['undefined', undefined],
    ['empty', ''],
  ])(
    'sends nothing with a key given as %s, and never reads ANTHROPIC_API_KEY',
    async (_, apiKey) => {
      const adapter = anthropicAdapter(checkedOptions({ apiKey, baseURL: FAKE_BASE_URL }));
      const { error, events } = await played(adapter, modelCall());
      expect(events).toEqual([]);
      expect(error).toBeInstanceOf(MissingKeyError);
      expect(classifyAnthropic(error)).toEqual({
        kind: 'configuration',
        advice:
          'The apiKey given to anthropic() is empty. Pass the key, or leave apiKey out to read ANTHROPIC_API_KEY.',
      });
      expect(await diagnose(adapter)).toEqual([
        {
          status: 'fail',
          title: 'The apiKey given to anthropic() is empty.',
          fix: 'Pass the key, or leave apiKey out to read ANTHROPIC_API_KEY.',
        },
      ]);
      expect(fake().requests).toEqual([]);
      expect(process.env['ANTHROPIC_API_KEY']).toBe(HOSTILE_KEY);
    },
  );

  it('reads ANTHROPIC_API_KEY for the first call that needs it, never at anthropic()', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const adapter = anthropicAdapter(checkedOptions({ baseURL: FAKE_BASE_URL }));
    const missing = await played(adapter, modelCall());
    expect(missing.error).toBeInstanceOf(MissingKeyError);
    expect(classifyAnthropic(missing.error)).toEqual({
      kind: 'configuration',
      advice: 'Set ANTHROPIC_API_KEY where the app runs, or pass apiKey to anthropic().',
    });
    expect(fake().requests).toEqual([]);
    const expected = 'sk-ant-api03-from-the-environment';
    vi.stubEnv('ANTHROPIC_API_KEY', expected);
    const answered = await played(adapter, modelCall());
    expect(answered.error).toBeUndefined();
    expect(fake().requests[0]?.headers['authorization']).toBe(`Bearer ${expected}`);
  });
});
