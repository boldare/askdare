import { type ContentPart, EventType, type Message } from '@ag-ui/client';
import {
  cutStream,
  fakeServer,
  recordedEvents,
  recordedServer,
  streamResponse,
} from '@boldare/askdare-client/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pause, run, say, setup, types, user } from './test-support';

/** What a request may carry, by path: the protocol's fields and nothing from AG-UI's input. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  '/session': ['botId', 'resumeToken', 'accessToken', 'identityToken', 'humanToken'],
  '/messages': ['botId', 'text', 'locale', 'resumeToken', 'attachments', 'approval'],
  '/attachments': [],
};
const HEADERS = ['content-type', 'authorization', 'x-askdare-bot', 'x-askdare-filename'];

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');
const PDF_BASE64 = PDF_BYTES.toString('base64');
const ATTACHMENTS = { images: true, pdf: true, maxBytes: 4096, maxPerMessage: 3, maxPdfPages: 10 };
const REFUSED = {
  type: EventType.RUN_ERROR,
  code: 'invalid_input',
  message: 'The request was invalid.',
  metadata: { askdare: { key: 'error.invalid_input' } },
};

const paths = (requests: readonly { readonly path: string }[]): string[] =>
  requests.map((request) => request.path);

/** An answer that holds its connection open, as one still streaming does. */
const holding = () =>
  fakeServer({ answer: () => recordedEvents('text').slice(0, 5), holdAnswer: true });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what a run sends (ADR-0043, decision 1)', () => {
  it('only the newest message leaves the browser: no system message, earlier messages, tools, context, state, forwardedProps or threadId', async () => {
    const { agent, server, calls } = setup(
      recordedServer('text'),
      {},
      {
        threadId: 'THREAD-SENTINEL',
        initialState: { secret: 'STATE-VALUE' },
      },
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const messages: Message[] = [
      { id: 'system-1', role: 'system', content: 'SYSTEM-PROMPT' },
      { id: 'developer-1', role: 'developer', content: 'DEVELOPER-PROMPT' },
      user('EARLIER-QUESTION', 'user-0'),
      { id: 'answer-0', role: 'assistant', content: 'EARLIER-ANSWER' },
      user('Newest question', 'USER-ID-SENTINEL'),
    ];
    agent.setMessages(messages);
    const ran = await run(agent, {
      runId: 'RUN-SENTINEL',
      tools: [{ name: 'TOOL-SENTINEL', description: 'TOOL-DESCRIPTION', parameters: {} }],
      context: [{ description: 'CONTEXT-DESCRIPTION', value: 'CONTEXT-VALUE' }],
      forwardedProps: { extra: 'FORWARDED-VALUE' },
    });
    expect(ran.error).toBeUndefined();
    expect(ran.events.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      threadId: 'THREAD-SENTINEL',
      runId: 'RUN-SENTINEL',
    });

    expect(paths(server.requests)).toEqual(['/session', '/messages']);
    for (const request of server.requests) {
      const allowed = ALLOWED[request.path] ?? [];
      expect(Object.keys(request.body).filter((key) => !allowed.includes(key))).toEqual([]);
    }
    expect(server.requests[1]?.body).toEqual({
      botId: 'support',
      text: 'Newest question',
      locale: 'en',
    });
    const sent = JSON.stringify(server.requests);
    for (const secret of [
      'SYSTEM-PROMPT',
      'DEVELOPER-PROMPT',
      'EARLIER',
      'THREAD-SENTINEL',
      'RUN-SENTINEL',
      'USER-ID-SENTINEL',
      'TOOL-',
      'CONTEXT-',
      'STATE-VALUE',
      'FORWARDED-VALUE',
    ]) {
      expect(sent).not.toContain(secret);
    }
    for (const call of calls) {
      expect([...call.headers.keys()].filter((name) => !HEADERS.includes(name))).toEqual([]);
      const values = [...call.headers.values()].join(' ');
      expect(values).not.toMatch(/SENTINEL|PROMPT|EARLIER|CONTEXT|STATE|FORWARDED/);
      expect(call.url).not.toMatch(/SENTINEL/);
    }
  });

  it('refuses a run with nothing new to send with invalid_input, before any request', async () => {
    const { agent, server } = setup(recordedServer('text'));
    const refused = async (messages: Message[]) => {
      agent.setMessages(messages);
      const ran = await run(agent);
      expect(ran.error).toBeUndefined();
      expect(types(ran.events)).toEqual(['RUN_STARTED', 'RUN_ERROR']);
      expect(ran.events[1]).toEqual(REFUSED);
    };
    await refused([]);
    await refused([user('Question'), { id: 'answer-1', role: 'assistant', content: 'Answer' }]);
    await refused([{ id: 'system-1', role: 'system', content: 'Be brief.' }]);
    await refused([
      user('Question'),
      { id: 'answer-1', role: 'assistant', content: '', toolCalls: [] },
      { id: 'tool-1', role: 'tool', toolCallId: 'call_1', content: '{}' },
    ]);
    await refused([user('')]);
    expect(server.requests).toEqual([]);
  });

  it('refuses a message ID it already sent: a retry or a regeneration, which the conversation doesn’t have', async () => {
    const { agent, server } = setup(recordedServer('text'));
    expect((await say(agent, 'Hi', 'user-1')).error).toBeUndefined();
    // assistant-ui's reload: the answer goes, and the same question runs again.
    agent.setMessages([user('Hi', 'user-1')]);
    const again = await run(agent);
    expect(again.events.at(-1)).toEqual(REFUSED);
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });

  it('sends the text parts of the newest message joined', async () => {
    const { agent, server } = setup(recordedServer('text'));
    agent.addMessage({
      id: 'user-1',
      role: 'user',
      content: [
        { type: 'text', text: 'First line. ' },
        { type: 'text', text: 'Second line.' },
      ],
    });
    await run(agent);
    expect(server.requests.at(-1)?.body).toMatchObject({ text: 'First line. Second line.' });
  });

  it('warns once per agent, in development, when the client sends tools, and still runs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { agent } = setup(recordedServer('text'));
    const tools = [{ name: 'copilotkitSuggest', description: 'Suggest', parameters: {} }];
    expect((await say(agent, 'One', 'user-1', { tools })).events.at(-1)?.type).toBe(
      EventType.RUN_FINISHED,
    );
    await say(agent, 'Two', 'user-2', { tools });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('[askdare]');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const quiet = setup(recordedServer('text'));
      await say(quiet.agent, 'One', 'user-1', { tools });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('resumes a stream cut mid-answer inside the run, without repeating text', async () => {
    const events = recordedEvents('text');
    const { agent, server } = setup(
      fakeServer({
        answer: () => streamResponse(cutStream('text', 6)),
        resume: (body) => events.slice(Number(body['after'])),
      }),
    );
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.error).toBeUndefined();
    expect(agent.messages.at(-1)?.content).toBe('You said: Hello from the recorder (in conv_1)');
    expect(paths(server.requests)).toEqual(['/session', '/messages', '/resume']);
    expect(server.requests[2]?.body).toMatchObject({ messageId: 'msg-2', after: 6 });
    expect(types(ran.events).filter((type) => type === 'TEXT_MESSAGE_START')).toHaveLength(1);
  });

  it('fails at the first error and ignores what follows it', async () => {
    const { agent } = setup(
      fakeServer({
        answer: () => [
          ...recordedEvents('text').slice(0, 4),
          { type: 'error', code: 'upstream_error', message: 'Broken.' },
          { type: 'text.delta', messageId: 'msg-2', delta: 'more' },
          { type: 'message.end', messageId: 'msg-2', reason: 'completed' },
        ],
      }),
    );
    const ran = await say(agent, 'Hi', 'user-1');
    expect(types(ran.events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'RUN_ERROR',
    ]);
    expect(ran.events.at(-1)).toMatchObject({ code: 'upstream_error', message: 'Broken.' });
  });
});

describe('the thread (settled question 6)', () => {
  it('the first threadId keeps the stored conversation, another starts a new one, and going back starts another', async () => {
    const { agent, server, storage } = setup(recordedServer('text'), {}, { threadId: 'fresh-1' });
    storage.set('askdare:support:resume', 'resume-0');
    await say(agent, 'One', 'user-1');
    expect(server.requests.at(-1)?.body).toMatchObject({ resumeToken: 'resume-0' });
    agent.threadId = 'second';
    agent.setMessages([]);
    await say(agent, 'Two', 'user-2');
    // A new conversation: no resume token, and the server answers with a new one.
    expect(server.requests.at(-1)?.body).not.toHaveProperty('resumeToken');
    agent.setMessages([]);
    await say(agent, 'Three', 'user-3');
    expect(server.requests.at(-1)?.body).toMatchObject({ resumeToken: 'resume-1' });
    agent.threadId = 'fresh-1';
    agent.setMessages([]);
    await say(agent, 'Four', 'user-4');
    expect(server.requests.at(-1)?.body).not.toHaveProperty('resumeToken');
  });
});

describe('stopping a run', () => {
  it('abortRun aborts the request, the run completes with no further event, and nothing resumes', async () => {
    const server = holding();
    const { agent, calls } = setup(server);
    agent.addMessage(user('Hi'));
    const events: string[] = [];
    let started = (): void => {};
    const streaming = new Promise<void>((resolve) => {
      started = resolve;
    });
    const running = agent.runAgent(
      {},
      {
        onEvent: ({ event }) => {
          events.push(event.type);
          if (event.type === EventType.TEXT_MESSAGE_CONTENT) started();
        },
      },
    );
    await streaming;
    const request = calls.find((call) => call.url.endsWith('/messages'));
    expect(request?.signal?.aborted).toBe(false);
    agent.abortRun();
    expect(request?.signal?.aborted).toBe(true);
    await expect(running).resolves.toBeDefined();
    const count = events.length;
    await pause(700);
    expect(events).toHaveLength(count);
    expect(events).not.toContain('RUN_FINISHED');
    expect(events).not.toContain('RUN_ERROR');
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });

  it('unsubscribing from run() aborts the request', async () => {
    const server = holding();
    const { agent, calls } = setup(server);
    const seen: string[] = [];
    const subscription = agent
      .run({
        threadId: 'thread-1',
        runId: 'run-1',
        messages: [user('Hi')],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      })
      .subscribe((event) => {
        seen.push(event.type);
      });
    while (!calls.some((call) => call.url.endsWith('/messages'))) await pause(5);
    await pause(20);
    subscription.unsubscribe();
    expect(calls.find((call) => call.url.endsWith('/messages'))?.signal?.aborted).toBe(true);
    const count = seen.length;
    await pause(700);
    expect(seen).toHaveLength(count);
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });
});

describe('attachments', () => {
  it('uploads image and document parts from inline data and data: or blob: URLs before the message', async () => {
    const url = URL.createObjectURL(new Blob([PDF_BYTES], { type: 'application/pdf' }));
    try {
      const { agent, server, calls } = setup(recordedServer('text'), {
        attachments: ATTACHMENTS,
      });
      agent.addMessage({
        id: 'user-1',
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'data', value: PDF_BASE64, mimeType: 'application/pdf' },
            metadata: { filename: 'offer.pdf' },
          },
          {
            type: 'document',
            source: { type: 'url', value: `data:application/pdf;base64,${PDF_BASE64}` },
          },
          { type: 'document', source: { type: 'url', value: url, mimeType: 'application/pdf' } },
          { type: 'text', text: 'What is this?' },
        ],
      });
      const ran = await run(agent);
      expect(ran.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      expect(paths(server.requests)).toEqual([
        '/session',
        '/attachments',
        '/attachments',
        '/attachments',
        '/messages',
      ]);
      expect(server.requests.at(-1)?.body).toMatchObject({
        text: 'What is this?',
        attachments: ['file-handle', 'file-handle', 'file-handle'],
      });
      expect(
        calls
          .filter((call) => call.url.endsWith('/attachments'))
          .map((call) => call.headers.get('x-askdare-filename')),
      ).toEqual(['offer.pdf', 'document', 'document']);
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it('refuses a provider’s file ID, another URL, audio, video, too many files and a bot without attachments, before any request', async () => {
    const document = (source: object): ContentPart => ({ type: 'document', source }) as ContentPart;
    const cases: [object, string][] = [
      [
        document({ type: 'file', value: 'file-abc123', mimeType: 'application/pdf' }),
        'attachment.unsupported',
      ],
      [
        document({ type: 'url', value: 'https://files.example.com/offer.pdf' }),
        'attachment.unsupported',
      ],
      [
        { type: 'audio', source: { type: 'data', value: 'AAAA', mimeType: 'audio/wav' } },
        'attachment.unsupported',
      ],
      [
        { type: 'video', source: { type: 'data', value: 'AAAA', mimeType: 'video/mp4' } },
        'attachment.unsupported',
      ],
      // A PDF in an image part isn't an image.
      [
        { type: 'image', source: { type: 'data', value: PDF_BASE64, mimeType: 'application/pdf' } },
        'attachment.unsupported',
      ],
    ];
    const download = vi.spyOn(globalThis, 'fetch');
    for (const [part, key] of cases) {
      const { agent, server } = setup(recordedServer('text'), { attachments: ATTACHMENTS });
      agent.addMessage({
        id: 'user-1',
        role: 'user',
        content: [part as never, { type: 'text', text: 'Hi' }],
      });
      const ran = await run(agent);
      expect(ran.events.at(-1), JSON.stringify(part)).toMatchObject({
        type: EventType.RUN_ERROR,
        code: 'invalid_input',
        metadata: { askdare: { key } },
      });
      expect(server.requests).toEqual([]);
    }
    expect(download).not.toHaveBeenCalledWith(expect.stringMatching(/^https:/));
    const pdf = document({ type: 'data', value: PDF_BASE64, mimeType: 'application/pdf' });
    const many = setup(recordedServer('text'), {
      attachments: { ...ATTACHMENTS, maxPerMessage: 1 },
    });
    many.agent.addMessage({ id: 'user-1', role: 'user', content: [pdf, pdf] });
    expect((await run(many.agent)).events.at(-1)).toMatchObject({
      metadata: { askdare: { key: 'attachment.tooMany', params: { count: 1 } } },
      message: 'You can attach up to 1 files per message.',
    });
    const none = setup(recordedServer('text'));
    none.agent.addMessage({ id: 'user-1', role: 'user', content: [pdf] });
    expect((await run(none.agent)).events.at(-1)).toMatchObject({
      metadata: { askdare: { key: 'attachment.unsupported' } },
    });
    expect([...many.server.requests, ...none.server.requests]).toEqual([]);
  });

  it('sends no message when the run stops during an upload', async () => {
    const server = recordedServer('text');
    let started = (): void => {};
    const uploading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = {
      ...server,
      fetch: ((input, init) => {
        if (!String(input).endsWith('/attachments')) return server.fetch(input, init);
        started();
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      }) as typeof fetch,
    };
    const { agent, calls } = setup(slow, { attachments: ATTACHMENTS });
    agent.addMessage({
      id: 'user-1',
      role: 'user',
      content: [
        {
          type: 'document',
          source: { type: 'data', value: PDF_BASE64, mimeType: 'application/pdf' },
        },
      ],
    });
    const running = run(agent);
    await uploading;
    agent.abortRun();
    const ran = await running;
    expect(ran.error).toBeUndefined();
    expect(types(ran.events)).toEqual(['RUN_STARTED']);
    expect(calls.find((call) => call.url.endsWith('/attachments'))?.signal?.aborted).toBe(true);
    await pause(50);
    expect(paths(server.requests)).toEqual(['/session']);
  });
});
