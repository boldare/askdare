import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProtocolEvent } from '../protocol/events';
import { encodeComment, encodeEvent } from '../protocol/sse';
import { ChatClient, SessionRefused } from './chat-client';
import { memoryStorage, type SafeStorage } from './storage';

const encoder = new TextEncoder();

function sse(
  events: readonly ProtocolEvent[],
  options: { hang?: boolean } = {},
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(encodeComment('ok')));
      for (const event of events) controller.enqueue(encoder.encode(encodeEvent(event)));
      if (!options.hang) controller.close();
    },
  });
}

interface Call {
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly auth: string | null;
}

function fakeFetch(handlers: {
  session?: () => Response;
  messages: (call: Call, attempt: number) => Response;
}): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  let messageAttempts = 0;
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const call: Call = {
      url,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      auth: new Headers(init?.headers).get('authorization'),
    };
    calls.push(call);
    if (url.endsWith('/session')) {
      return (
        handlers.session?.() ??
        Response.json({
          accessToken: `token-${calls.length}`,
          expiresAt: Date.now() / 1000 + 900,
          resumable: false,
        })
      );
    }
    messageAttempts += 1;
    return handlers.messages(call, messageAttempts);
  };
  return { fetch: impl as typeof fetch, calls };
}

const streamHeaders = { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' };

function client(
  fetchImpl: typeof fetch,
  storage: SafeStorage = memoryStorage(),
  watchdogMs?: number,
): ChatClient {
  return new ChatClient({
    basePath: '/api/chat',
    botId: 'support',
    locale: 'pl',
    storage,
    fetch: fetchImpl,
    ...(watchdogMs ? { watchdogMs } : {}),
  });
}

describe('ChatClient.upload', () => {
  function uploadFetch(respond: () => Response): {
    fetch: typeof fetch;
    requests: { url: string; headers: Headers; body: unknown }[];
  } {
    const requests: { url: string; headers: Headers; body: unknown }[] = [];
    const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/session')) {
        return Response.json({ accessToken: 'tok', expiresAt: Date.now() / 1000 + 900 });
      }
      requests.push({ url, headers: new Headers(init?.headers), body: init?.body });
      return respond();
    };
    return { fetch: impl as typeof fetch, requests };
  }

  it('sends the raw file with the bot and the encoded name in headers', async () => {
    const { fetch, requests } = uploadFetch(() =>
      Response.json({ attachment: { id: 'handle', kind: 'image', name: 'Zdjęcie.jpg', size: 3 } }),
    );
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const result = await client(fetch).upload(blob, 'Zdjęcie.jpg');
    expect(result).toEqual({
      ok: true,
      file: { id: 'handle', kind: 'image', name: 'Zdjęcie.jpg' },
    });
    const [sent] = requests;
    expect(sent?.url).toBe('/api/chat/attachments');
    expect(sent?.body).toBe(blob);
    expect(sent?.headers.get('content-type')).toBe('application/octet-stream');
    expect(sent?.headers.get('authorization')).toBe('Bearer tok');
    expect(sent?.headers.get('x-askdare-bot')).toBe('support');
    expect(sent?.headers.get('x-askdare-filename')).toBe(encodeURIComponent('Zdjęcie.jpg'));
  });

  it('opens one session for parallel uploads and renews it as the same visitor', async () => {
    const sessions: Record<string, unknown>[] = [];
    const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(input).endsWith('/session')) {
        sessions.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        await new Promise((resolve) => setTimeout(resolve, 5));
        // The first session is about to expire, so the next request renews it.
        const lifetime = sessions.length === 1 ? 10 : 900;
        return Response.json({
          accessToken: `tok-${sessions.length}`,
          expiresAt: Date.now() / 1000 + lifetime,
          resumable: false,
        });
      }
      return Response.json({ attachment: { id: 'h', kind: 'pdf', name: 'a.pdf' } });
    };
    const chat = client(impl as typeof fetch);
    await Promise.all([
      chat.upload(new Blob(['a']), 'a.pdf'),
      chat.upload(new Blob(['b']), 'b.pdf'),
    ]);
    expect(sessions).toHaveLength(1);
    await chat.upload(new Blob(['c']), 'c.pdf');
    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toMatchObject({ accessToken: 'tok-1' });
  });

  it('sends a dictation with the language hints and returns the text', async () => {
    const { fetch, requests } = uploadFetch(() => Response.json({ text: 'Dzień dobry' }));
    const audio = new Blob([new Uint8Array([1])], { type: 'audio/webm' });
    await expect(client(fetch).transcribe(audio, ['pl-PL', 'en'])).resolves.toEqual({
      ok: true,
      text: 'Dzień dobry',
    });
    const [sent] = requests;
    expect(sent?.url).toBe('/api/chat/transcriptions');
    expect(sent?.body).toBe(audio);
    expect(sent?.headers.get('x-askdare-languages')).toBe('pl-PL,en');
  });

  it("reports the server's message when a file is refused", async () => {
    const { fetch } = uploadFetch(() =>
      Response.json(
        { error: { code: 'invalid_input', message: 'Files can be up to 4 MB.' } },
        { status: 400 },
      ),
    );
    await expect(client(fetch).upload(new Blob(['x']), 'big.pdf')).resolves.toEqual({
      ok: false,
      message: 'Files can be up to 4 MB.',
    });
  });

  it('sends the page context only when it changes within a conversation', async () => {
    const { fetch, calls } = fakeFetch({
      messages: () =>
        new Response(
          sse([
            { type: 'message.start', messageId: 'm' },
            { type: 'message.end', messageId: 'm', reason: 'completed' },
          ]),
          { headers: streamHeaders },
        ),
    });
    const chat = client(fetch);
    await chat.send({ text: 'a', context: 'Pricing' }, () => {});
    await chat.send({ text: 'b', context: 'Pricing' }, () => {});
    await chat.send({ text: 'c', context: 'Support' }, () => {});
    chat.reset();
    await chat.send({ text: 'd', context: 'Support' }, () => {});
    const sent = calls.filter((call) => call.url.endsWith('/messages'));
    expect(sent.map((call) => call.body['context'])).toEqual([
      'Pricing',
      undefined,
      'Support',
      'Support',
    ]);
  });

  it('sends attachment handles with the message', async () => {
    const { fetch, calls } = fakeFetch({
      messages: () => new Response(sse([]), { headers: streamHeaders }),
    });
    await client(fetch).send({ text: '', attachments: ['h1', 'h2'] }, () => {});
    expect(calls.at(-1)?.body).toMatchObject({ text: '', attachments: ['h1', 'h2'] });
  });
});

describe('ChatClient', () => {
  it('opens a session, streams events and stores the resume token', async () => {
    const storage = memoryStorage();
    const { fetch, calls } = fakeFetch({
      messages: () =>
        new Response(
          sse([
            { type: 'conversation.created', resumeToken: 'resume-1' },
            { type: 'message.start', messageId: 'm1' },
            { type: 'text.delta', messageId: 'm1', delta: 'Hej' },
            { type: 'message.end', messageId: 'm1', reason: 'completed' },
          ]),
          { headers: streamHeaders },
        ),
    });
    const events: ProtocolEvent[] = [];
    await client(fetch, storage).send({ text: 'Hello' }, (event) => events.push(event));

    expect(calls.map((call) => call.url)).toEqual(['/api/chat/session', '/api/chat/messages']);
    expect(calls[1]?.auth).toBe('Bearer token-1');
    expect(calls[1]?.body).toEqual({ botId: 'support', text: 'Hello', locale: 'pl' });
    expect(events.map((event) => event.type)).toEqual([
      'conversation.created',
      'message.start',
      'text.delta',
      'message.end',
    ]);
    expect(storage.get('askdare:support:resume')).toBe('resume-1');
  });

  it('replaces the stored resume token with the fresh one a turn ends with', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'old');
    const { fetch } = fakeFetch({
      messages: () =>
        new Response(
          sse([
            { type: 'message.start', messageId: 'm1' },
            { type: 'message.end', messageId: 'm1', reason: 'completed', resumeToken: 'fresh' },
          ]),
          { headers: streamHeaders },
        ),
    });
    await client(fetch, storage).send({ text: 'Hi' }, () => {});
    expect(storage.get('askdare:support:resume')).toBe('fresh');
  });

  it('sends the stored resume token with later messages', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const { fetch, calls } = fakeFetch({
      session: () =>
        Response.json({ accessToken: 't', expiresAt: Date.now() / 1000 + 900, resumable: true }),
      messages: () => new Response(sse([]), { headers: streamHeaders }),
    });
    await client(fetch, storage).send({ text: 'Again' }, () => {});
    expect(calls[0]?.body).toMatchObject({ resumeToken: 'resume-1' });
    expect(calls[1]?.body).toMatchObject({ resumeToken: 'resume-1' });
  });

  it('renews the session once when the access token is rejected', async () => {
    const { fetch, calls } = fakeFetch({
      messages: (_call, attempt) =>
        attempt === 1
          ? Response.json(
              { error: { code: 'session_expired', message: 'Expired.' } },
              { status: 401 },
            )
          : new Response(sse([]), { headers: streamHeaders }),
    });
    const events: ProtocolEvent[] = [];
    await client(fetch).send({ text: 'Hi' }, (event) => events.push(event));
    expect(calls.map((call) => call.url.split('/').at(-1))).toEqual([
      'session',
      'messages',
      'session',
      'messages',
    ]);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('turns API errors into error events and forgets a conversation that no longer exists', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'stale');
    const { fetch } = fakeFetch({
      session: () =>
        Response.json({ accessToken: 't', expiresAt: Date.now() / 1000 + 900, resumable: true }),
      messages: () =>
        Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 }),
    });
    const events: ProtocolEvent[] = [];
    await client(fetch, storage).send({ text: 'Hi' }, (event) => events.push(event));
    expect(events).toEqual([{ type: 'error', code: 'not_found', message: 'Not found.' }]);
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });

  it('asks for a reload when the server speaks another protocol version', async () => {
    const { fetch } = fakeFetch({
      messages: () =>
        new Response(sse([]), { headers: { ...streamHeaders, 'x-askdare-protocol': '2' } }),
    });
    const events: ProtocolEvent[] = [];
    await client(fetch).send({ text: 'Hi' }, (event) => events.push(event));
    expect(events).toMatchObject([{ type: 'error', code: 'bot_unavailable' }]);
  });

  it('gives up on a stalled stream before the answer started', async () => {
    const { fetch, calls } = fakeFetch({
      messages: () => new Response(sse([], { hang: true }), { headers: streamHeaders }),
    });
    const events: ProtocolEvent[] = [];
    const lost = await client(fetch, memoryStorage(), 30).send({ text: 'Hi' }, (event) =>
      events.push(event),
    );
    expect(lost).toMatchObject({ type: 'error', code: 'timeout', key: 'error.stalled' });
    expect(events).toEqual([]);
    // Without the answer's ID there is nothing to resume.
    expect(calls.some((call) => call.url.endsWith('/resume'))).toBe(false);
  });

  it("shows the server's reason when it refuses a session, not a connection problem", async () => {
    const explained = 'CHAT_SECRET is not set. Add it to .env.local and restart the app.';
    const { fetch, calls } = fakeFetch({
      session: () =>
        Response.json({ error: { code: 'bot_unavailable', message: explained } }, { status: 503 }),
      messages: () => {
        throw new Error('no message without a session');
      },
    });
    const events: ProtocolEvent[] = [];
    await client(fetch).send({ text: 'Hi' }, (event) => events.push(event));
    expect(events).toEqual([{ type: 'error', code: 'bot_unavailable', message: explained }]);
    expect(calls.map((call) => call.url)).toEqual(['/api/chat/session']);
  });

  it('rejects a history load with the reason when the session is refused', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'kept');
    const explained = 'CHAT_SECRET must be at least 32 random characters.';
    const { fetch } = fakeFetch({
      session: () =>
        Response.json({ error: { code: 'bot_unavailable', message: explained } }, { status: 503 }),
      messages: () => {
        throw new Error('no request without a session');
      },
    });
    const loading = client(fetch, storage).loadHistory();
    await expect(loading).rejects.toBeInstanceOf(SessionRefused);
    await expect(loading).rejects.toThrow(explained);
    // A refused session says nothing about the conversation: it stays for the next try.
    expect(storage.get('askdare:support:resume')).toBe('kept');
  });

  it('reports network failures without throwing', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const events: ProtocolEvent[] = [];
    const lost = await client(failing).send({ text: 'Hi' }, (event) => events.push(event));
    expect(lost).toMatchObject({ type: 'error', code: 'upstream_error', key: 'error.connection' });
    expect(events).toEqual([]);
  });
});

/** A turn's events numbered from `first`; the stream drops after them unless one ends the answer. */
function numbered(
  events: readonly ProtocolEvent[],
  first: number,
  options: { fail?: boolean } = {},
): Response {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    // Pulled again once the events were read: a network error then comes after them.
    pull(controller) {
      if (sent) {
        if (options.fail) controller.error(new TypeError('network error'));
        else controller.close();
        return;
      }
      sent = true;
      controller.enqueue(encoder.encode(encodeComment('ok')));
      events.forEach((event, index) => {
        controller.enqueue(encoder.encode(encodeEvent(event, first + index)));
      });
    },
  });
  return new Response(body, { headers: streamHeaders });
}

describe('resuming a dropped answer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs the timers (the backoff between attempts) until the send settles. */
  async function settle<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    void promise.finally(() => {
      done = true;
    });
    while (!done) await vi.advanceTimersByTimeAsync(250);
    return promise;
  }

  const start: readonly ProtocolEvent[] = [
    { type: 'conversation.created', resumeToken: 'resume-1' },
    { type: 'user.ack', messageId: 'u1' },
    { type: 'message.start', messageId: 'm1' },
    { type: 'text.delta', messageId: 'm1', delta: 'Hel' },
  ];
  const end: ProtocolEvent = { type: 'message.end', messageId: 'm1', reason: 'completed' };

  function turn(resume: (call: Call, attempt: number) => Response): {
    fetch: typeof fetch;
    calls: Call[];
  } {
    let resumes = 0;
    return fakeFetch({
      messages: (call) =>
        call.url.endsWith('/resume') ? resume(call, ++resumes) : numbered(start, 1),
    });
  }

  const resumes = (calls: readonly Call[]): Call[] =>
    calls.filter((call) => call.url.endsWith('/resume'));

  it('continues the answer after its last event, without duplicates', async () => {
    const { fetch, calls } = turn(() =>
      // The server sends each event once; a repeated one must still be ignored.
      numbered(
        [
          { type: 'text.delta', messageId: 'm1', delta: 'Hel' },
          { type: 'text.delta', messageId: 'm1', delta: 'lo' },
          end,
        ],
        4,
      ),
    );
    const events: ProtocolEvent[] = [];
    const onRetry = vi.fn();
    const lost = await settle(
      client(fetch).send({ text: 'Hi' }, (event) => events.push(event), undefined, onRetry),
    );
    expect(lost).toBeUndefined();
    // Reconnecting, then answered.
    expect(onRetry.mock.calls).toEqual([[true], [false]]);
    expect(resumes(calls).map((call) => call.body)).toEqual([
      { botId: 'support', resumeToken: 'resume-1', messageId: 'm1', after: 4 },
    ]);
    expect(resumes(calls)[0]?.auth).toBe('Bearer token-1');
    const text = events.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : []));
    expect(text.join('')).toBe('Hello');
    expect(events.at(-1)).toEqual(end);
  });

  it('resumes after a network error in the middle of the stream', async () => {
    const { fetch } = fakeFetch({
      messages: (call) =>
        call.url.endsWith('/resume') ? numbered([end], 5) : numbered(start, 1, { fail: true }),
    });
    const events: ProtocolEvent[] = [];
    const lost = await settle(client(fetch).send({ text: 'Hi' }, (event) => events.push(event)));
    expect(lost).toBeUndefined();
    expect(events.map((event) => event.type).slice(-2)).toEqual(['text.delta', 'message.end']);
  });

  it('resumes a stream the watchdog gave up on', async () => {
    const { fetch, calls } = fakeFetch({
      messages: (call) =>
        call.url.endsWith('/resume')
          ? numbered([end], 5)
          : new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  start.forEach((event, index) => {
                    controller.enqueue(encoder.encode(encodeEvent(event, index + 1)));
                  });
                },
              }),
              { headers: streamHeaders },
            ),
    });
    const lost = await settle(client(fetch, memoryStorage(), 1_000).send({ text: 'Hi' }, () => {}));
    expect(lost).toBeUndefined();
    expect(resumes(calls)).toHaveLength(1);
  });

  it('gives up at once when the server no longer has the answer, and keeps the conversation', async () => {
    const storage = memoryStorage();
    const { fetch, calls } = turn(() =>
      Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 }),
    );
    const events: ProtocolEvent[] = [];
    const lost = await settle(
      client(fetch, storage).send({ text: 'Hi' }, (event) => events.push(event)),
    );
    expect(lost).toMatchObject({ code: 'upstream_error', key: 'error.connection' });
    expect(resumes(calls)).toHaveLength(1);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    // The answer's events are gone, not the conversation: the history still has it.
    expect(storage.get('askdare:support:resume')).toBe('resume-1');
  });

  it('gives up at once when resumes are rate-limited', async () => {
    const { fetch, calls } = turn(() =>
      Response.json({ error: { code: 'rate_limited', message: 'Slow down.' } }, { status: 429 }),
    );
    expect(await settle(client(fetch).send({ text: 'Hi' }, () => {}))).toBeDefined();
    expect(resumes(calls)).toHaveLength(1);
  });

  it('tries three times in a row with backoff, also while offline, then gives up', async () => {
    const at: number[] = [];
    const begun = Date.now();
    const { fetch, calls } = turn((_call, attempt) => {
      at.push(Date.now() - begun);
      if (attempt === 1) throw new TypeError('fetch failed');
      return numbered([], 5);
    });
    const onRetry = vi.fn();
    const lost = await settle(client(fetch).send({ text: 'Hi' }, () => {}, undefined, onRetry));
    expect(lost).toMatchObject({ key: 'error.connection' });
    expect(resumes(calls)).toHaveLength(3);
    // The offline try is never answered; the two empty ones are, and bring nothing.
    expect(onRetry.mock.calls).toEqual([[true], [true], [false], [true], [false]]);
    // Waits of half a second, 2 s and 8 s.
    const [first = 0, second = 0, third = 0] = at;
    expect(second - first).toBeGreaterThanOrEqual(2_000);
    expect(third - second).toBeGreaterThanOrEqual(8_000);
  });

  it('keeps resuming while each attempt brings more of the answer, up to ten', async () => {
    const { fetch, calls } = turn((_call, attempt) =>
      numbered([{ type: 'text.delta', messageId: 'm1', delta: '.' }], 4 + attempt),
    );
    const events: ProtocolEvent[] = [];
    const lost = await settle(client(fetch).send({ text: 'Hi' }, (event) => events.push(event)));
    expect(lost).toBeDefined();
    expect(resumes(calls)).toHaveLength(10);
    expect(resumes(calls).at(-1)?.body).toMatchObject({ after: 13 });
    expect(events.filter((event) => event.type === 'text.delta')).toHaveLength(11);
  });

  it('never resumes an answer that ended with an error', async () => {
    const { fetch, calls } = fakeFetch({
      messages: () =>
        numbered(
          [...start, { type: 'error', code: 'upstream_error', message: 'Upstream failed.' }],
          1,
        ),
    });
    const events: ProtocolEvent[] = [];
    expect(
      await settle(client(fetch).send({ text: 'Hi' }, (event) => events.push(event))),
    ).toBeUndefined();
    expect(resumes(calls)).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: 'error' });
  });

  it('stops waiting to resume when the chat stops', async () => {
    const { fetch, calls } = turn(() => numbered([end], 5));
    const controller = new AbortController();
    const sending = client(fetch).send(
      { text: 'Hi' },
      () => {},
      controller.signal,
      // While it waits before the attempt; no timer runs, so only the abort can end the wait.
      () => queueMicrotask(() => controller.abort()),
    );
    expect(await sending).toBeUndefined();
    expect(resumes(calls)).toHaveLength(0);
  });
});

describe('conversation history', () => {
  const session = () =>
    Response.json({ accessToken: 't', expiresAt: Date.now() / 1000 + 900, resumable: true });

  function routedFetch(routes: Record<string, (init: RequestInit | undefined) => Response>): {
    fetch: typeof fetch;
    calls: string[];
  } {
    const calls: string[] = [];
    const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const key = `${init?.method ?? 'GET'} ${String(input).replace('/api/chat', '')}`;
      calls.push(key);
      const route = routes[key];
      if (!route) throw new Error(`unexpected ${key}`);
      return route(init);
    };
    return { fetch: impl as typeof fetch, calls };
  }

  it('loads nothing when this browser has no conversation', async () => {
    const { fetch, calls } = routedFetch({});
    expect(await client(fetch).loadHistory()).toEqual({ messages: [] });
    expect(calls).toEqual([]);
  });

  it('loads and validates the stored conversation', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const { fetch } = routedFetch({
      'POST /session': session,
      'POST /history': (init) => {
        expect(JSON.parse(String(init?.body))).toEqual({
          botId: 'support',
          resumeToken: 'resume-1',
        });
        return Response.json({
          messages: [
            { id: 'a', role: 'user', text: 'Hi', citations: [], attachments: 0 },
            { id: 'b', role: 'assistant', text: 'Hello', citations: [], attachments: 0 },
          ],
        });
      },
    });
    const history = await client(fetch, storage).loadHistory();
    expect(history.messages.map((message) => message.text)).toEqual(['Hi', 'Hello']);
    expect(history.before).toBeUndefined();
  });

  it('pages back with the cursor of the page before', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const bodies: unknown[] = [];
    const { fetch } = routedFetch({
      'POST /session': session,
      'POST /history': (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({
          messages: [{ id: 'a', role: 'user', text: 'Older', citations: [], attachments: 0 }],
          before: 'cursor-2',
        });
      },
    });
    const page = await client(fetch, storage).loadHistory(undefined, 'cursor-1');
    expect(page).toMatchObject({ before: 'cursor-2', messages: [{ text: 'Older' }] });
    expect(bodies).toEqual([{ botId: 'support', resumeToken: 'resume-1', before: 'cursor-1' }]);
  });

  it('throws for an older page of a conversation that is gone, and forgets it', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const { fetch } = routedFetch({
      'POST /session': session,
      'POST /history': () => Response.json({ error: { code: 'not_found' } }, { status: 404 }),
    });
    await expect(client(fetch, storage).loadHistory(undefined, 'c1')).rejects.toMatchObject({
      cause: 404,
    });
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });

  it('throws with the status when the server refuses the cursor', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const { fetch } = routedFetch({
      'POST /session': session,
      'POST /history': () =>
        Response.json({ error: { code: 'invalid_input', key: 'error.history' } }, { status: 400 }),
    });
    const loading = client(fetch, storage).loadHistory(undefined, 'expired');
    await expect(loading).rejects.toMatchObject({ cause: 400 });
    // A refused cursor says nothing about the conversation: it stays.
    expect(storage.get('askdare:support:resume')).toBe('resume-1');
  });

  it('forgets a conversation the server no longer has', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'stale');
    const { fetch } = routedFetch({
      'POST /session': session,
      'POST /history': () => Response.json({ error: { code: 'not_found' } }, { status: 404 }),
    });
    expect(await client(fetch, storage).loadHistory()).toEqual({ messages: [] });
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });

  it('deletes the conversation on the server and locally', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const { fetch, calls } = routedFetch({
      'POST /session': session,
      'DELETE /conversation': () => new Response(null, { status: 204 }),
    });
    const chat = client(fetch, storage);
    await chat.deleteConversation();
    expect(calls).toContain('DELETE /conversation');
    expect(chat.hasConversation()).toBe(false);
  });
});

describe('ChatClient.identify', () => {
  const session = (fields: Record<string, unknown> = {}) =>
    Response.json({
      accessToken: `access-${Math.random()}`,
      expiresAt: Date.now() / 1000 + 900,
      resumable: true,
      identified: false,
      ...fields,
    });
  const ok = () => new Response(sse([]), { headers: streamHeaders });

  it('sends the identity with every session request, and only a change costs one', async () => {
    let renewals = 0;
    const { fetch, calls } = fakeFetch({
      session: () => session({ identified: true, identityKey: 'k-ada' }),
      // The first message finds the session expired: the renewal carries the identity again.
      messages: () => (renewals++ === 0 ? new Response(null, { status: 401 }) : ok()),
    });
    const chat = client(fetch);
    await chat.identify('ada.jwt.token');
    expect(await chat.identify('ada.jwt.token')).toBe(false);
    await chat.send({ text: 'Hi' }, () => {});
    const sessions = calls.filter((call) => call.url.endsWith('/session'));
    expect(sessions.map((call) => call.body['identityToken'])).toEqual([
      'ada.jwt.token',
      'ada.jwt.token',
    ]);
  });

  it("keeps each user's conversation in its own place, and adopts an anonymous one on sign-in", async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-anonymous');
    let signedIn = true;
    const { fetch } = fakeFetch({
      session: () =>
        signedIn
          ? session({ identified: true, identityKey: 'k-ada', resumeToken: 'resume-adopted' })
          : session(),
      messages: ok,
    });
    const chat = client(fetch, storage);
    expect(await chat.identify('ada.jwt.token')).toBe(true);
    expect(storage.get('askdare:support:resume:k-ada')).toBe('resume-adopted');
    expect(storage.get('askdare:support:resume')).toBeUndefined();

    signedIn = false;
    expect(await chat.identify(null)).toBe(true);
    expect(chat.hasConversation()).toBe(false);
    // Still there for Ada, and only for her.
    expect(storage.get('askdare:support:resume:k-ada')).toBe('resume-adopted');
  });

  /** A stream that sends `first`, then `rest` once `release` is called. */
  function heldStream(
    first: readonly ProtocolEvent[],
    rest: readonly ProtocolEvent[],
  ): { body: ReadableStream<Uint8Array>; release: () => void } {
    let release = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(encodeComment('ok')));
        for (const event of first) controller.enqueue(encoder.encode(encodeEvent(event)));
        release = () => {
          for (const event of rest) controller.enqueue(encoder.encode(encodeEvent(event)));
          controller.close();
        };
      },
    });
    return { body, release: () => release() };
  }

  it('keeps the token the sign-in gave, not the anonymous one the live stream ends with', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-anonymous');
    let signedIn = false;
    const stream = heldStream(
      [{ type: 'message.start', messageId: 'm1' }],
      [{ type: 'message.end', messageId: 'm1', reason: 'completed', resumeToken: 'resume-turn' }],
    );
    const { fetch } = fakeFetch({
      session: () =>
        signedIn
          ? session({ identified: true, identityKey: 'k-ada', resumeToken: 'resume-adopted' })
          : session(),
      messages: () => new Response(stream.body, { headers: streamHeaders }),
    });
    const chat = client(fetch, storage);
    let start = (): void => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const sent = chat.send({ text: 'Hi' }, (event) => {
      if (event.type === 'message.start') start();
    });
    await started;
    signedIn = true;
    await chat.identify('ada.jwt.token');
    stream.release();
    await sent;
    expect(storage.get('askdare:support:resume:k-ada')).toBe('resume-adopted');
    // Nor in the anonymous place, which the adopted conversation left.
    expect(storage.get('askdare:support:resume')).toBeUndefined();
  });

  it('keeps no anonymous conversation the live stream creates after the sign-in', async () => {
    const storage = memoryStorage();
    let signedIn = false;
    const stream = heldStream(
      [{ type: 'user.ack', messageId: 'u1' }],
      [
        { type: 'conversation.created', resumeToken: 'resume-turn' },
        { type: 'message.start', messageId: 'm1' },
        { type: 'message.end', messageId: 'm1', reason: 'completed', resumeToken: 'resume-turn' },
      ],
    );
    const { fetch } = fakeFetch({
      session: () => (signedIn ? session({ identified: true, identityKey: 'k-ada' }) : session()),
      messages: () => new Response(stream.body, { headers: streamHeaders }),
    });
    const chat = client(fetch, storage);
    let start = (): void => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const sent = chat.send({ text: 'Hi' }, () => start());
    await started;
    signedIn = true;
    await chat.identify('ada.jwt.token');
    stream.release();
    await sent;
    expect(storage.get('askdare:support:resume:k-ada')).toBeUndefined();
    expect(chat.hasConversation()).toBe(false);
  });

  it("never sends a request with the previous user's session once they sign out", async () => {
    let failSignOut = false;
    let access = 'access-ada';
    const { fetch, calls } = fakeFetch({
      session: () =>
        failSignOut ? new Response(null, { status: 503 }) : session({ accessToken: access }),
      messages: ok,
    });
    const chat = client(fetch);
    await chat.identify('ada.jwt.token');
    failSignOut = true;
    await chat.identify(null);
    failSignOut = false;
    access = 'access-anonymous';
    await chat.send({ text: 'Hi' }, () => {});
    const message = calls.find((call) => call.url.endsWith('/messages'));
    expect(message?.auth).toBe('Bearer access-anonymous');
    expect(calls.filter((call) => call.url.endsWith('/session')).at(-1)?.body).toMatchObject({
      identityToken: null,
    });
  });
});

describe('ChatClient with a human check', () => {
  /** A /session that wants `humanToken: 'human'` unless it renews an access token it still knows. */
  function guardedFetch(): {
    fetch: typeof fetch;
    sessions: Record<string, unknown>[];
    live: Set<string>;
  } {
    const sessions: Record<string, unknown>[] = [];
    const live = new Set<string>();
    const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (!String(input).endsWith('/session')) {
        return new Response(sse([]), { headers: streamHeaders });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sessions.push(body);
      const renewing = typeof body['accessToken'] === 'string' && live.has(body['accessToken']);
      if (!renewing && body['humanToken'] !== 'human') {
        return Response.json(
          { error: { code: 'unauthorized', message: 'Not human.', key: 'error.humanCheck' } },
          { status: 401 },
        );
      }
      const accessToken = `token-${sessions.length}`;
      live.add(accessToken);
      // Already expired, so every message renews it.
      return Response.json({ accessToken, expiresAt: Date.now() / 1000 - 1, resumable: false });
    };
    return { fetch: impl as typeof fetch, sessions, live };
  }

  function guardedClient(
    fetchImpl: typeof fetch,
    humanToken: () => Promise<string>,
    translate?: (key: string) => string | undefined,
  ): ChatClient {
    return new ChatClient({
      basePath: '/api/chat',
      botId: 'support',
      locale: 'en',
      storage: memoryStorage(),
      fetch: fetchImpl,
      humanToken,
      ...(translate ? { translate } : {}),
    });
  }

  it('asks for a token for a new session only, and renews without one', async () => {
    const { fetch, sessions } = guardedFetch();
    let asked = 0;
    const chat = guardedClient(fetch, async () => {
      asked += 1;
      return 'human';
    });
    const events: ProtocolEvent[] = [];
    await chat.send({ text: 'Hi' }, (event) => events.push(event));
    await chat.send({ text: 'Again' }, (event) => events.push(event));
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(asked).toBe(1);
    expect(sessions[0]).toMatchObject({ humanToken: 'human' });
    expect(sessions[1]).toMatchObject({ accessToken: 'token-1' });
    expect(sessions[1]).not.toHaveProperty('humanToken');
  });

  it('starts afresh with a new check when the session is too old to renew', async () => {
    const { fetch, sessions, live } = guardedFetch();
    let asked = 0;
    const chat = guardedClient(fetch, async () => {
      asked += 1;
      return 'human';
    });
    await chat.send({ text: 'Hi' }, () => {});
    live.clear(); // past the renewal grace
    const events: ProtocolEvent[] = [];
    await chat.send({ text: 'Again' }, (event) => events.push(event));
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(asked).toBe(2);
    // The check goes with the refused token, so the server can keep the visitor.
    expect(sessions.slice(1)).toEqual([
      { botId: 'support', accessToken: 'token-1' },
      { botId: 'support', accessToken: 'token-1', humanToken: 'human' },
    ]);
  });

  it('drops a refused renewal at once, so a failed check costs no second request later', async () => {
    const { fetch, sessions, live } = guardedFetch();
    let pass = true;
    const chat = guardedClient(fetch, async () => {
      if (pass) return 'human';
      throw new Error('failed');
    });
    await chat.send({ text: 'Hi' }, () => {});
    live.clear();
    pass = false;
    await chat.send({ text: 'Again' }, () => {});
    pass = true;
    await chat.send({ text: 'Once more' }, () => {});
    expect(sessions.slice(1)).toEqual([
      // Refused as a renewal; the check then fails before any request.
      { botId: 'support', accessToken: 'token-1' },
      // The next attempt goes straight to a new check, without the stale token.
      { botId: 'support', humanToken: 'human' },
    ]);
  });

  it('signs out without opening a session, so the check waits for the first action', async () => {
    const { fetch, sessions } = guardedFetch();
    let asked = 0;
    const chat = guardedClient(fetch, async () => {
      asked += 1;
      return 'human';
    });
    await expect(chat.identify(null)).resolves.toBe(false);
    expect(sessions).toHaveLength(0);
    expect(asked).toBe(0);
    await chat.send({ text: 'Hi' }, () => {});
    expect(sessions[0]).toEqual({ botId: 'support', identityToken: null, humanToken: 'human' });
  });

  it('shows a localized error when the visitor fails the check, and sends nothing', async () => {
    const { fetch, sessions } = guardedFetch();
    const chat = guardedClient(
      fetch,
      async () => {
        throw new Error('failed');
      },
      (key) => (key === 'error.humanCheck' ? 'Not confirmed.' : undefined),
    );
    const events: ProtocolEvent[] = [];
    await chat.send({ text: 'Hi' }, (event) => events.push(event));
    expect(events).toEqual([
      { type: 'error', code: 'unauthorized', key: 'error.humanCheck', message: 'Not confirmed.' },
    ]);
    expect(sessions).toHaveLength(0);
  });

  it('never asks without the option, as in 0.4', async () => {
    const { fetch, calls } = fakeFetch({
      messages: () => new Response(sse([]), { headers: streamHeaders }),
    });
    await client(fetch).send({ text: 'Hi' }, () => {});
    expect(calls[0]?.body).toEqual({ botId: 'support' });
  });
});

describe('ChatClient.post after a consent note (ADR-0050)', () => {
  const KEY = 'askdare:support:resume';

  it('keeps the resume token a form or a handoff returns, while the conversation shows', async () => {
    const storage = memoryStorage();
    storage.set(KEY, 'resume-old');
    const { fetch } = fakeFetch({
      messages: (call) =>
        call.url.endsWith('/forms')
          ? Response.json({ state: 'sent', resumeToken: 'resume-form' })
          : call.url.endsWith('/handoff')
            ? Response.json({ state: 'sent', resumeToken: 'resume-handoff' })
            : Response.json({ state: 'live', messages: [], resumeToken: 'resume-live' }),
    });
    const chat = client(fetch, storage);
    expect((await chat.post('/forms', { form: 'f', values: {} })).status).toBe(200);
    expect(storage.get(KEY)).toBe('resume-form');
    expect(chat.place).toEqual({ key: KEY, token: 'resume-form' });
    await chat.post('/handoff');
    expect(chat.place).toEqual({ key: KEY, token: 'resume-handoff' });
    // Only those two routes hand one out.
    await chat.post('/live');
    expect(storage.get(KEY)).toBe('resume-handoff');
  });

  it('ignores it once someone else is signed in, and in a refused answer', async () => {
    const storage = memoryStorage();
    storage.set(KEY, 'resume-old');
    let signedIn = false;
    let refuse = false;
    let chat: ChatClient | undefined;
    const impl = async (input: RequestInfo | URL): Promise<Response> => {
      if (String(input).endsWith('/session')) {
        return Response.json({
          accessToken: 'token',
          expiresAt: Date.now() / 1000 + 900,
          resumable: true,
          ...(signedIn ? { identified: true, identityKey: 'ada' } : {}),
        });
      }
      if (refuse) {
        return Response.json(
          { error: { code: 'rate_limited', message: 'Wait.' }, resumeToken: 'resume-refused' },
          { status: 429 },
        );
      }
      // The page signs someone in while the form is on its way.
      signedIn = true;
      await chat?.identify('ada.jwt.token');
      return Response.json({ state: 'sent', resumeToken: 'resume-noted' });
    };
    chat = client(impl as typeof fetch, storage);
    const place = chat.place;
    expect((await chat.post('/forms', { form: 'f', values: {} }, undefined, place)).status).toBe(
      200,
    );
    expect(storage.get(KEY)).toBe('resume-old');
    expect(storage.get(`${KEY}:ada`)).toBeUndefined();

    refuse = true;
    expect((await chat.post('/forms', { form: 'f', values: {} })).status).toBe(429);
    expect(storage.get(`${KEY}:ada`)).toBeUndefined();
  });
});
