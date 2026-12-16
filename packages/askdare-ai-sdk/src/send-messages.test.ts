import { formatText, type ProtocolEvent } from '@boldare/askdare-client';
import {
  cutStream,
  fakeServer,
  recordedEvents,
  recordedServer,
  streamResponse,
  testConfig,
} from '@boldare/askdare-client/testing';
import { lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessageChunk } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { build, collect, pause, send, setup, user } from './test-support';
import type { AskdareUIMessage } from './types';

/** What a request may carry, by path: the protocol's fields and nothing from `useChat`. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  '/session': ['botId', 'resumeToken', 'accessToken', 'identityToken', 'humanToken'],
  '/messages': ['botId', 'text', 'locale', 'resumeToken', 'attachments', 'approval'],
  '/attachments': [],
};
const HEADERS = ['content-type', 'authorization', 'x-askdare-bot', 'x-askdare-filename'];

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');
const dataUrl = (bytes: Buffer): string =>
  `data:application/pdf;base64,${bytes.toString('base64')}`;
const PDF = dataUrl(PDF_BYTES);
const ATTACHMENTS = { images: true, pdf: true, maxBytes: 4096, maxPerMessage: 3, maxPdfPages: 10 };
const REFUSED = { name: 'AskdareError', code: 'invalid_input', key: 'error.invalid_input' };

const paths = (requests: readonly { readonly path: string }[]): string[] =>
  requests.map((request) => request.path);

/** A card's part once the visitor answered it, as `addToolApprovalResponse` leaves it. */
const answered = (callId: string, id: string, approved: boolean) =>
  ({
    type: 'tool-book_call',
    toolCallId: callId,
    state: 'approval-responded',
    input: {},
    providerExecuted: true,
    approval: { id, approved },
  }) as const;

/**
 * An answer under way that holds its connection open. Never released: the transport cancels the
 * body, and the fake server can't close a cancelled one.
 */
const holding = () =>
  fakeServer({ answer: () => recordedEvents('text').slice(0, 5), holdAnswer: true });

describe('sendMessages (ADR-0043, decision 1)', () => {
  it('only the newest message leaves the browser', async () => {
    const { transport, server, calls } = setup(recordedServer('text'));
    const messages: AskdareUIMessage[] = [
      { id: 'system-1', role: 'system', parts: [{ type: 'text', text: 'SYSTEM-PROMPT' }] },
      user('EARLIER-QUESTION', 'user-1'),
      { id: 'answer-1', role: 'assistant', parts: [{ type: 'text', text: 'EARLIER-ANSWER' }] },
      { ...user('Newest question', 'user-2'), metadata: { askdare: { attachments: 7 } } },
    ];
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'CHAT-ID',
      messageId: undefined,
      messages,
      abortSignal: undefined,
      headers: { 'x-custom': 'HEADER-VALUE' },
      body: { extra: 'BODY-VALUE' },
      metadata: { note: 'METADATA-VALUE' },
    });
    expect((await collect(stream)).error).toBeUndefined();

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
      'EARLIER',
      'CHAT-ID',
      'user-2',
      'BODY-VALUE',
      'METADATA-VALUE',
      'HEADER-VALUE',
    ]) {
      expect(sent).not.toContain(secret);
    }
    for (const call of calls) {
      expect([...call.headers.keys()].filter((name) => !HEADERS.includes(name))).toEqual([]);
    }
  });

  it('rejects regenerate-message, an edit and an assistant message without an answered approval with invalid_input, before any request', async () => {
    const { transport, server } = setup(recordedServer('text'));
    const question = user('Question', 'user-1');
    const answer: AskdareUIMessage = {
      id: 'answer-1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Answer' }],
    };
    const regenerate = (messages: AskdareUIMessage[], messageId?: string) =>
      transport.sendMessages({
        trigger: 'regenerate-message',
        chatId: 'chat-1',
        messageId,
        messages,
        abortSignal: undefined,
      });
    // `regenerate()` drops the answer and sends what is left: the question would go out again.
    await expect(regenerate([question])).rejects.toMatchObject(REFUSED);
    await expect(regenerate([question], 'answer-1')).rejects.toMatchObject(REFUSED);
    // `sendMessage({ text, messageId })` replaces a sent message and sends it as the last one.
    await expect(send(transport, [question], 'user-1')).rejects.toMatchObject(REFUSED);
    await expect(send(transport, [question, answer])).rejects.toMatchObject(REFUSED);
    // An answered card, but `messageId` names an earlier message.
    const card: AskdareUIMessage = {
      id: 'answer-2',
      role: 'assistant',
      parts: [answered('call_1', 'approval-1', true)],
    };
    await expect(send(transport, [question, answer, card], 'answer-1')).rejects.toMatchObject(
      REFUSED,
    );
    // Only an assistant message answers a card.
    const system: AskdareUIMessage = { ...card, id: 'system-1', role: 'system' };
    await expect(send(transport, [question, system])).rejects.toMatchObject(REFUSED);
    // A card the visitor hasn't answered yet.
    const pending: AskdareUIMessage = {
      id: 'answer-3',
      role: 'assistant',
      parts: [
        {
          type: 'tool-book_call',
          toolCallId: 'call_1',
          state: 'approval-requested',
          input: {},
          approval: { id: 'approval-1' },
        },
      ],
    };
    await expect(send(transport, [question, pending])).rejects.toMatchObject(REFUSED);
    await expect(send(transport, [])).rejects.toMatchObject(REFUSED);
    expect(server.requests).toEqual([]);
  });

  it('shows a refusal’s key when the bot’s texts have none for it', async () => {
    const { widget } = testConfig();
    const { transport } = setup(recordedServer('text'), { widget: { ...widget, texts: {} } });
    await expect(send(transport, [])).rejects.toMatchObject({
      ...REFUSED,
      message: 'error.invalid_input',
    });
  });

  it('sends the text parts of the newest message joined', async () => {
    const { transport, server } = setup(recordedServer('text'));
    const message: AskdareUIMessage = {
      id: 'user-1',
      role: 'user',
      parts: [
        { type: 'text', text: 'First line. ' },
        { type: 'text', text: 'Second line.' },
      ],
    };
    await collect(await send(transport, [message]));
    expect(server.requests.at(-1)?.body).toMatchObject({ text: 'First line. Second line.' });
  });

  it.each([
    [true, 'approval-approved', 'Booked: see you on Tuesday at 10:00.'],
    [false, 'approval-declined', 'All right, I didn’t book the call.'],
  ] as const)(
    'answers an approval card (approve: %s): the card’s message goes on, and its part settles in place',
    async (approve, stream, reply) => {
      const { transport, server } = setup(recordedServer(['approval', stream]));
      const question = user('Book us a call on Tuesday at 10:00 [book]');
      const card = await build((await collect(await send(transport, [question]))).chunks);
      // What `addToolApprovalResponse` does to the card's part.
      const responded: AskdareUIMessage = {
        ...card,
        parts: card.parts.map((part) =>
          part.type === 'tool-book_call' && part.state === 'approval-requested'
            ? {
                ...part,
                state: 'approval-responded',
                approval: { ...part.approval, approved: approve },
              }
            : part,
        ),
      };
      // `sendAutomaticallyWhen` sends with the assistant message's id.
      const { chunks, error } = await collect(
        await send(transport, [question, responded], responded.id),
      );
      expect(error).toBeUndefined();

      expect(server.requests.at(-1)?.body).toEqual({
        botId: 'support',
        text: '',
        locale: 'en',
        resumeToken: 'resume-1',
        approval: { handle: 'approval-1', approve },
      });
      expect(chunks.some((chunk) => chunk.type === 'start-step')).toBe(false);
      expect(chunks.some((chunk) => chunk.type === 'finish-step')).toBe(false);
      // The card's part exists: the server's status for its call adds no second one.
      expect(chunks.some((chunk) => chunk.type === 'tool-input-available')).toBe(false);
      expect(chunks.find((chunk) => chunk.type === 'start')).toEqual({ type: 'start' });
      expect(chunks[0]).toEqual(
        approve ? { type: 'start' } : { type: 'tool-output-denied', toolCallId: 'call_1' },
      );

      const settled = await build(chunks, responded);
      expect(settled.id).toBe(card.id);
      const tools = settled.parts.filter((part) => part.type === 'tool-book_call');
      expect(tools).toEqual([
        expect.objectContaining({
          toolCallId: 'call_1',
          state: approve ? 'output-available' : 'output-denied',
          approval: expect.objectContaining({ id: 'approval-1', approved: approve }),
        }),
      ]);
      expect(settled.parts.at(-1)).toMatchObject({ type: 'text', text: reply });
    },
  );

  /** A card the visitor approved, and what its message becomes when the server answers `response`. */
  const refusedApproval = async (response: () => Promise<Response>) => {
    const server = recordedServer('text');
    const refusing = {
      ...server,
      fetch: ((input, init) =>
        String(input).endsWith('/messages')
          ? response()
          : server.fetch(input, init)) as typeof fetch,
    };
    const { transport } = setup(refusing);
    const part = answered('call_1', 'approval-1', true);
    const card: AskdareUIMessage = {
      id: 'answer-1',
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        { ...part, approval: { ...part.approval, requestReason: 'Book a call' } },
      ],
    };
    const { chunks, error } = await collect(
      await send(transport, [user('Book it'), card], card.id),
    );
    return { chunks, error, part: (await build(chunks, card)).parts[1] };
  };
  const refusal = (code: string, key: string, status: number) => async () =>
    Response.json({ error: { code, message: 'No.', key } }, { status });

  it.each([
    ['a limit', refusal('rate_limited', 'error.rate_limited', 429), 'rate_limited'],
    ['a lost connection', () => Promise.reject(new TypeError('Failed to fetch')), 'upstream_error'],
  ])('asks again when an approval’s answer never started: %s', async (_, response, code) => {
    const { error, part } = await refusedApproval(response);
    expect(error).toMatchObject({ name: 'AskdareError', code });
    expect(part).toMatchObject({
      toolCallId: 'call_1',
      state: 'approval-requested',
      approval: { id: 'approval-1', requestReason: 'Book a call' },
    });
    expect((part as { approval?: object }).approval).not.toHaveProperty('approved');
  });

  it('shows a card the server no longer knows as expired, and keeps one answered before', async () => {
    const gone = await refusedApproval(refusal('not_found', 'error.not_found', 404));
    expect(gone.error).toMatchObject({ code: 'not_found' });
    expect(gone.part).toMatchObject({
      state: 'output-error',
      errorText: testConfig().widget.texts['approval.expired'],
    });
    const before = await refusedApproval(refusal('invalid_input', 'error.approvalAnswered', 409));
    expect(before.error).toMatchObject({ key: 'error.approvalAnswered' });
    expect(before.chunks).toEqual([]);
  });

  it('keeps an approved card answered when its answer fails after it started', async () => {
    const { transport } = setup(
      fakeServer({
        answer: () => [
          { type: 'message.start', messageId: 'msg-2' },
          { type: 'error', code: 'upstream_error', message: 'No.' },
        ],
      }),
    );
    const card: AskdareUIMessage = {
      id: 'answer-1',
      role: 'assistant',
      parts: [answered('call_1', 'approval-1', true)],
    };
    const { chunks, error } = await collect(await send(transport, [card], card.id));
    expect(error).toMatchObject({ code: 'upstream_error' });
    expect(chunks).toEqual([{ type: 'start' }]);
  });

  it('settles an approved card whose call never reported back, so it isn’t sent again', async () => {
    const { transport } = setup(recordedServer('end-timeout'));
    const card: AskdareUIMessage = {
      id: 'answer-1',
      role: 'assistant',
      parts: [{ type: 'step-start' }, answered('call_1', 'approval-1', true)],
    };
    expect(lastAssistantMessageIsCompleteWithApprovalResponses({ messages: [card] })).toBe(true);
    const { chunks } = await collect(await send(transport, [card], card.id));
    const settled = await build(chunks, card);
    expect(settled.parts[1]).toMatchObject({ state: 'output-available', output: null });
    expect(lastAssistantMessageIsCompleteWithApprovalResponses({ messages: [settled] })).toBe(
      false,
    );
  });

  it('sends the newest answered approval, without a messageId too, and a dynamic tool’s', async () => {
    const { transport, server } = setup(recordedServer('text'));
    const question = user('Book it [book]');
    const two: AskdareUIMessage = {
      id: 'answer-1',
      role: 'assistant',
      parts: [
        answered('call_1', 'approval-1', false),
        { type: 'text', text: 'And another one.' },
        answered('call_2', 'approval-2', true),
      ],
    };
    await collect(await send(transport, [question, two]));
    expect(server.requests.at(-1)?.body).toMatchObject({
      text: '',
      approval: { handle: 'approval-2', approve: true },
    });
    const dynamic: AskdareUIMessage = {
      id: 'answer-2',
      role: 'assistant',
      parts: [
        {
          type: 'dynamic-tool',
          toolName: 'book_call',
          toolCallId: 'call_3',
          state: 'approval-responded',
          input: {},
          approval: { id: 'approval-3', approved: false },
        },
      ],
    };
    await collect(await send(transport, [question, dynamic], 'answer-2'));
    expect(server.requests.at(-1)?.body).toMatchObject({
      approval: { handle: 'approval-3', approve: false },
    });
  });

  it('resumes a stream cut mid-answer through /resume without repeating text, and reconnectToStream is null', async () => {
    const events = recordedEvents('text');
    const { transport, server } = setup(
      fakeServer({
        answer: () => streamResponse(cutStream('text', 6)),
        resume: (body) => events.slice(Number(body['after'])),
      }),
    );
    const { chunks, error } = await collect(await send(transport, [user('Hi')]));
    expect(error).toBeUndefined();
    const message = await build(chunks);
    expect(message.parts.filter((part) => part.type === 'text')).toEqual([
      expect.objectContaining({ text: 'You said: Hello from the recorder (in conv_1)' }),
    ]);
    expect(paths(server.requests)).toEqual(['/session', '/messages', '/resume']);
    expect(server.requests[2]?.body).toMatchObject({ messageId: 'msg-2', after: 6 });
    expect(await transport.reconnectToStream({ chatId: 'chat-1' })).toBeNull();
    expect(transport.resumeStreamIsReplay).toBe(false);
  });

  it('fails at the first error and leaves what follows it, so nothing resumes', async () => {
    const events: ProtocolEvent[] = [
      ...recordedEvents('text').slice(0, 4),
      { type: 'error', code: 'upstream_error', message: 'Broken.' },
      { type: 'text.delta', messageId: 'msg-2', delta: 'more' },
      { type: 'message.end', messageId: 'msg-2', reason: 'completed' },
    ];
    const { transport, server } = setup(fakeServer({ answer: () => events }));
    const { chunks, error } = await collect(await send(transport, [user('Hi')]));
    expect(error).toMatchObject({ name: 'AskdareError', code: 'upstream_error' });
    expect(chunks.map((chunk) => chunk.type)).toEqual([
      'start',
      'start-step',
      'text-start',
      'text-delta',
    ]);
    await pause(700);
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });
});

describe('stopping an answer', () => {
  it('cancelling the stream aborts the request, and nothing resumes', async () => {
    const server = holding();
    const { transport, calls } = setup(server);
    const reader = (await send(transport, [user('Hi')])).getReader();
    expect((await reader.read()).value).toMatchObject({ type: 'start' });
    const request = calls.find((call) => call.url.endsWith('/messages'));
    expect(request?.signal?.aborted).toBe(false);
    await reader.cancel();
    expect(request?.signal?.aborted).toBe(true);
    // A resume would come after half a second.
    await pause(700);
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });

  it('useChat’s abortSignal aborts the request and ends the stream without an error', async () => {
    const server = holding();
    const { transport, calls } = setup(server);
    const controller = new AbortController();
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'chat-1',
      messageId: undefined,
      messages: [user('Hi')],
      abortSignal: controller.signal,
    });
    const reader = stream.getReader();
    expect((await reader.read()).value).toMatchObject({ type: 'start' });
    controller.abort();
    expect(calls.find((call) => call.url.endsWith('/messages'))?.signal?.aborted).toBe(true);
    const rest: UIMessageChunk[] = [];
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      rest.push(read.value);
    }
    expect(rest.some((chunk) => chunk.type === 'finish')).toBe(false);
    await pause(700);
    expect(paths(server.requests)).toEqual(['/session', '/messages']);
  });

  it('an already aborted signal sends nothing, and the stream ends empty', async () => {
    const server = recordedServer('text');
    const { transport } = setup(server);
    const controller = new AbortController();
    controller.abort();
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'chat-1',
      messageId: undefined,
      messages: [user('Hi')],
      abortSignal: controller.signal,
    });
    expect(await collect(stream)).toEqual({ chunks: [], error: undefined });
    expect(paths(server.requests)).toEqual(['/session']);
  });
});

describe('attachments', () => {
  it('uploads files from data: URLs before the message, up to the bot’s limits exactly, with useChat’s signal', async () => {
    const limits = { ...ATTACHMENTS, maxBytes: PDF_BYTES.length, maxPerMessage: 2 };
    const { transport, server, calls } = setup(recordedServer('text'), { attachments: limits });
    const message: AskdareUIMessage = {
      id: 'user-1',
      role: 'user',
      parts: [
        { type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url: PDF },
        // No name: the upload calls it "file", and its media type says it is a PDF.
        { type: 'file', mediaType: 'application/pdf', url: PDF },
        { type: 'text', text: 'What is this?' },
      ],
    };
    const controller = new AbortController();
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'chat-1',
      messageId: undefined,
      messages: [message],
      abortSignal: controller.signal,
    });
    expect((await collect(stream)).error).toBeUndefined();
    expect(paths(server.requests)).toEqual([
      '/session',
      '/attachments',
      '/attachments',
      '/messages',
    ]);
    expect(server.requests[3]?.body).toMatchObject({
      text: 'What is this?',
      attachments: ['file-handle', 'file-handle'],
    });
    const uploads = calls.filter((call) => call.url.endsWith('/attachments'));
    expect(uploads.map((call) => call.headers.get('x-askdare-filename'))).toEqual([
      'offer.pdf',
      'file',
    ]);
    expect(uploads.map((call) => call.signal?.aborted)).toEqual([false, false]);
    controller.abort();
    expect(uploads.map((call) => call.signal?.aborted)).toEqual([true, true]);
  });

  it('refuses a file too large, too many files, a bot without attachments and a URL elsewhere, before any upload', async () => {
    const message: AskdareUIMessage = {
      id: 'user-1',
      role: 'user',
      parts: [
        { type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url: PDF },
        { type: 'text', text: 'What is this?' },
      ],
    };
    const large = Buffer.concat([PDF_BYTES, Buffer.alloc(150_001 - PDF_BYTES.length, 0x20)]);
    const small = setup(recordedServer('text'), {
      attachments: { ...ATTACHMENTS, maxBytes: 150_000 },
    });
    await expect(
      send(small.transport, [
        {
          ...message,
          parts: [{ type: 'file', mediaType: 'application/pdf', url: dataUrl(large) }],
        },
      ]),
    ).rejects.toMatchObject({
      code: 'invalid_input',
      key: 'attachment.tooLarge',
      params: { size: '0.1 MB' },
      message: 'Too large (max 0.1 MB).',
    });
    const none = setup(recordedServer('text'));
    await expect(send(none.transport, [message])).rejects.toMatchObject({
      key: 'attachment.unsupported',
    });
    const many = setup(recordedServer('text'), {
      attachments: { ...ATTACHMENTS, maxPerMessage: 1 },
    });
    await expect(
      send(many.transport, [{ ...message, parts: [...message.parts, ...message.parts] }]),
    ).rejects.toMatchObject({
      key: 'attachment.tooMany',
      params: { count: 1 },
      message: formatText(testConfig().widget.texts['attachment.tooMany'] ?? '', { count: 1 }),
    });
    const three = setup(recordedServer('text'), { attachments: ATTACHMENTS });
    const four = Array.from({ length: 4 }, () => message.parts[0] as (typeof message.parts)[0]);
    await expect(send(three.transport, [{ ...message, parts: four }])).rejects.toMatchObject({
      params: { count: 3 },
      message: formatText(testConfig().widget.texts['attachment.tooMany'] ?? '', { count: 3 }),
    });
    // A URL the page doesn't hold itself is never fetched, even when it would answer with a PDF.
    const elsewhere = setup(recordedServer('text'), { attachments: ATTACHMENTS });
    const download = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } }),
      );
    await expect(
      send(elsewhere.transport, [
        {
          ...message,
          parts: [
            {
              type: 'file',
              mediaType: 'application/pdf',
              filename: 'offer.pdf',
              url: 'https://files.example.com/data:offer.pdf',
            },
          ],
        },
      ]),
    ).rejects.toMatchObject({ code: 'invalid_input', key: 'attachment.unsupported' });
    expect(download).not.toHaveBeenCalled();
    download.mockRestore();
    for (const refused of [small, none, many, elsewhere]) {
      expect(paths(refused.server.requests)).toEqual([]);
    }
  });

  it('rejects with the upload’s own error when the server refuses a file, before the message', async () => {
    const server = recordedServer('text');
    const refusing = {
      ...server,
      fetch: (async (input, init) =>
        String(input).endsWith('/attachments')
          ? Response.json(
              {
                error: {
                  code: 'invalid_input',
                  message: 'Files can be up to 4 MB.',
                  key: 'error.fileTooLarge',
                  params: { size: '4 MB' },
                },
              },
              { status: 413 },
            )
          : server.fetch(input, init)) as typeof fetch,
    };
    const { transport, calls } = setup(refusing, { attachments: ATTACHMENTS });
    await expect(
      send(transport, [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url: PDF }],
        },
      ]),
    ).rejects.toMatchObject({
      name: 'AskdareError',
      code: 'upstream_error',
      message: 'Files can be up to 4 MB.',
    });
    expect(calls).toHaveLength(2);
    expect(paths(server.requests)).toEqual(['/session']);
  });

  it('refuses a file type the bot doesn’t allow, before any upload', async () => {
    const imagesOnly = setup(recordedServer('text'), {
      attachments: { ...ATTACHMENTS, pdf: false },
    });
    await expect(
      send(imagesOnly.transport, [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url: PDF }],
        },
      ]),
    ).rejects.toMatchObject({ code: 'invalid_input', key: 'attachment.unsupported' });
    expect(imagesOnly.calls).toEqual([]);
  });

  it('decodes data: URLs itself, so a page’s connect-src needs no data:', async () => {
    const bodies: Blob[] = [];
    const server = recordedServer('text');
    const reading = {
      ...server,
      fetch: ((input, init) => {
        if (String(input).endsWith('/attachments')) bodies.push(init?.body as Blob);
        return server.fetch(input, init);
      }) as typeof fetch,
    };
    const { transport } = setup(reading, { attachments: ATTACHMENTS });
    const download = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Blocked'));
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x0a]);
    const file = (url: string) =>
      ({ type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url }) as const;
    try {
      const parts = [file(dataUrl(bytes)), file('data:application/pdf,%25PDF-1.4%0Aa,b')];
      await collect(await send(transport, [{ id: 'user-1', role: 'user', parts }]));
      expect(download).not.toHaveBeenCalled();
    } finally {
      download.mockRestore();
    }
    expect(Buffer.from((await bodies[0]?.arrayBuffer()) ?? new ArrayBuffer())).toEqual(bytes);
    expect(await bodies[1]?.text()).toBe('%PDF-1.4\na,b');
    for (const url of ['data:application/pdf;base64', 'data:application/pdf;base64,***']) {
      await expect(
        send(transport, [{ id: 'user-1', role: 'user', parts: [file(url)] }]),
      ).rejects.toMatchObject({ key: 'attachment.unsupported' });
    }
  });

  it('uploads a file from a blob: URL and sends its handle with the message', async () => {
    const url = URL.createObjectURL(new Blob([PDF_BYTES], { type: 'application/pdf' }));
    try {
      const { transport, server } = setup(recordedServer('text'), { attachments: ATTACHMENTS });
      await collect(
        await send(transport, [
          {
            id: 'user-1',
            role: 'user',
            parts: [
              { type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url },
              { type: 'text', text: 'And this?' },
            ],
          },
        ]),
      );
      expect(paths(server.requests)).toEqual(['/session', '/attachments', '/messages']);
      expect(server.requests[2]?.body).toMatchObject({
        text: 'And this?',
        attachments: ['file-handle'],
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  it('ends as an abort when useChat stops during an upload, and sends no message', async () => {
    const server = recordedServer('text');
    let started = (): void => {};
    const uploading = new Promise<void>((resolve) => {
      started = resolve;
    });
    // An upload that answers only by failing when its request is aborted, as a browser's would.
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
    const { transport } = setup(slow, { attachments: ATTACHMENTS });
    const controller = new AbortController();
    const sending = transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'chat-1',
      messageId: undefined,
      messages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'file', mediaType: 'application/pdf', filename: 'offer.pdf', url: PDF }],
        },
      ],
      abortSignal: controller.signal,
    });
    await uploading;
    controller.abort();
    const stopped = await sending.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(stopped).toBeInstanceOf(DOMException);
    expect(stopped).toMatchObject({ name: 'AbortError' });
    expect(paths(server.requests)).toEqual(['/session']);
  });
});
