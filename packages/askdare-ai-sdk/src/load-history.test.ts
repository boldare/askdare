import type { HistoryMessage, HistoryResponse } from '@boldare/askdare-client';
import { fakeServer } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { setup } from './test-support';

const SUMMARY = 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com';

const message = (fields: Partial<HistoryMessage> & Pick<HistoryMessage, 'id' | 'role'>) => ({
  text: '',
  citations: [],
  attachments: 0,
  ...fields,
});

const LATEST: HistoryResponse = {
  messages: [
    message({ id: 'q2', role: 'user', text: 'Book us a call [book]' }),
    message({
      id: 'a2',
      role: 'assistant',
      text: 'I can book that call for you. Please approve it below.',
      approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'approved' },
    }),
    message({
      id: 'a3',
      role: 'assistant',
      text: 'Booked: see you on Tuesday at 10:00.',
      ui: [{ callId: 'call_1', name: 'book_call', data: { booked: true } }],
      feedback: { handle: 'feedback-3', key: 'a3a3a3a3a3a3a3a3' },
      replies: ['Thanks'],
      ai: true,
    }),
  ],
  before: 'cursor-1',
};

const OLDER: HistoryResponse = {
  messages: [
    message({ id: 'q1', role: 'user', text: 'What time is it? [card]', attachments: 2 }),
    message({
      id: 'a1',
      role: 'assistant',
      text: 'It is ten [1] [2].',
      citations: [
        { index: 1, title: 'Brightloop pricing', url: 'https://example.com/pricing' },
        { index: 2, title: 'plans-guide.md' },
      ],
      ui: [{ callId: 'call_0', name: 'get_current_time', data: { now: 'ten' } }],
      handoff: { state: 'sent' },
      forms: [
        { callId: 'call_f', name: 'contact', purpose: 'lead', state: 'open', handle: 'form-9' },
        // Only an open form's handle is any use: a sent one's never goes to the app.
        { callId: 'call_g', name: 'contact', purpose: 'lead', state: 'sent', handle: 'form-stale' },
      ],
      feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' },
    }),
    message({ id: 'q0', role: 'user', text: 'Book another [book]' }),
    message({
      id: 'a0',
      role: 'assistant',
      text: 'Please approve it below.',
      approval: { callId: 'call_9', name: 'book_call', summary: SUMMARY, state: 'expired' },
    }),
  ],
};

/** A page after a live chat (ADR-0044): what the team wrote, around the bot's own answers. */
const LIVE: HistoryResponse = {
  messages: [
    message({ id: 'q1', role: 'user', text: 'Book us a call' }),
    message({
      id: 'a1',
      role: 'assistant',
      text: 'Please approve it below.',
      approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'expired' },
      feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' },
    }),
    message({
      id: 'p1',
      role: 'assistant',
      text: 'Hi, Anna here.',
      author: 'person',
      name: 'Anna',
    }),
    message({ id: 'p2', role: 'assistant', text: 'Still there?', author: 'person' }),
    message({ id: 'q2', role: 'user', text: 'Yes, thanks.' }),
    message({ id: 'a2', role: 'assistant', text: 'Anything else?' }),
  ],
};

describe('loadHistory', () => {
  it("marks a team member's messages, each its own message, after a live chat", async () => {
    const { transport, storage } = setup(fakeServer({ historyPage: () => LIVE }));
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await transport.loadHistory();
    expect(messages.map((item) => [item.id, item.role, item.metadata])).toEqual([
      ['q1', 'user', undefined],
      // The card's message keeps its own handle and none of the person's words.
      [
        'a1',
        'assistant',
        { askdare: { feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' } } },
      ],
      ['p1', 'assistant', { askdare: { author: 'person', name: 'Anna' } }],
      ['p2', 'assistant', { askdare: { author: 'person' } }],
      ['q2', 'user', undefined],
      ['a2', 'assistant', undefined],
    ]);
    expect(messages[2]?.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Hi, Anna here.', state: 'done' },
    ]);
  });

  it('rebuilds the latest page and an older one (before), with an approval’s answer in its card’s message', async () => {
    const { transport, server, storage } = setup(
      fakeServer({ historyPage: (before) => (before === 'cursor-1' ? OLDER : LATEST) }),
    );
    storage.set('askdare:support:resume', 'resume-1');

    const latest = await transport.loadHistory();
    expect(latest.before).toBe('cursor-1');
    expect(latest.messages.map((item) => [item.id, item.role])).toEqual([
      ['q2', 'user'],
      ['a2', 'assistant'],
    ]);
    expect(latest.messages[1]?.parts).toEqual([
      { type: 'step-start' },
      {
        type: 'text',
        text: 'I can book that call for you. Please approve it below.',
        state: 'done',
      },
      {
        type: 'tool-book_call',
        toolCallId: 'call_1',
        input: {},
        providerExecuted: true,
        state: 'output-available',
        output: { booked: true },
        approval: { id: 'call_1', approved: true, requestReason: SUMMARY },
      },
      { type: 'text', text: 'Booked: see you on Tuesday at 10:00.', state: 'done' },
      { type: 'data-askdare-replies', id: 'a3:replies', data: { items: ['Thanks'] } },
    ]);
    expect(latest.messages[1]?.metadata).toEqual({
      askdare: { ai: true, feedback: { handle: 'feedback-3', key: 'a3a3a3a3a3a3a3a3' } },
    });

    const older = await transport.loadHistory({ before: 'cursor-1' });
    expect(older.before).toBeUndefined();
    expect(server.requests.filter((request) => request.path === '/history').at(-1)?.body).toEqual({
      botId: 'support',
      resumeToken: 'resume-1',
      before: 'cursor-1',
    });
    const [question, answer, , expired] = older.messages;
    expect(question).toEqual({
      id: 'q1',
      role: 'user',
      parts: [{ type: 'text', text: 'What time is it? [card]', state: 'done' }],
      metadata: { askdare: { attachments: 2 } },
    });
    expect(answer?.parts.map((part) => part.type)).toEqual([
      'step-start',
      'tool-get_current_time',
      'text',
      'source-url',
      'source-document',
      'data-askdare-handoff',
      'data-askdare-form',
      'data-askdare-form',
    ]);
    expect(answer?.parts.slice(2, 5)).toEqual([
      { type: 'text', text: 'It is ten [1] [2].', state: 'done' },
      {
        type: 'source-url',
        sourceId: '1',
        url: 'https://example.com/pricing',
        title: 'Brightloop pricing',
      },
      {
        type: 'source-document',
        sourceId: '2',
        mediaType: 'application/octet-stream',
        title: 'plans-guide.md',
      },
    ]);
    expect(answer?.parts[1]).toEqual({
      type: 'tool-get_current_time',
      toolCallId: 'call_0',
      state: 'output-available',
      input: {},
      output: { now: 'ten' },
      providerExecuted: true,
    });
    expect(answer?.parts.slice(5)).toEqual([
      { type: 'data-askdare-handoff', id: 'a1:handoff', data: { state: 'sent' } },
      {
        type: 'data-askdare-form',
        id: 'call_f',
        data: {
          callId: 'call_f',
          name: 'contact',
          purpose: 'lead',
          state: 'open',
          handle: 'form-9',
        },
      },
      {
        type: 'data-askdare-form',
        id: 'call_g',
        data: { callId: 'call_g', name: 'contact', purpose: 'lead', state: 'sent' },
      },
    ]);
    expect(expired?.parts.at(-1)).toMatchObject({
      type: 'tool-book_call',
      state: 'output-error',
      errorText: 'This request expired. Ask again if you still want it.',
    });
  });

  it('keeps a pending card answerable, with its fresh handle', async () => {
    const { transport, storage } = setup(
      fakeServer({
        history: [
          message({ id: 'q', role: 'user', text: 'Book [book]' }),
          message({
            id: 'a',
            role: 'assistant',
            approval: {
              callId: 'call_1',
              name: 'book_call',
              summary: SUMMARY,
              state: 'pending',
              handle: 'approval-9',
            },
          }),
        ],
      }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await transport.loadHistory();
    expect(messages[1]?.parts.at(-1)).toMatchObject({
      state: 'approval-requested',
      approval: { id: 'approval-9', requestReason: SUMMARY },
    });
  });

  it('shows a declined card as denied, and an approved card’s run in the same answer as its output', async () => {
    const { transport, storage } = setup(
      fakeServer({
        history: [
          message({ id: 'q1', role: 'user', text: 'Book [book]' }),
          message({
            id: 'a1',
            role: 'assistant',
            approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'declined' },
          }),
          message({
            id: 'a2',
            role: 'assistant',
            text: 'All right, I didn’t book the call.',
            // Data for a declined call never changes its part.
            ui: [{ callId: 'call_1', name: 'book_call', data: { booked: false } }],
          }),
          message({ id: 'q2', role: 'user', text: 'Book again [book]' }),
          message({
            id: 'a3',
            role: 'assistant',
            approval: { callId: 'call_2', name: 'book_call', summary: SUMMARY, state: 'approved' },
            ui: [{ callId: 'call_2', name: 'book_call', data: { booked: true } }],
          }),
          message({ id: 'q3', role: 'user', text: 'And one more [book]' }),
          message({
            id: 'a4',
            role: 'assistant',
            approval: { callId: 'call_3', name: 'book_call', summary: SUMMARY, state: 'approved' },
          }),
        ],
      }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await transport.loadHistory();
    expect(messages.map((item) => item.id)).toEqual(['q1', 'a1', 'q2', 'a3', 'q3', 'a4']);
    // A tool without a card ran: its output is null, as live.
    expect(messages[5]?.parts.at(-1)).toMatchObject({ state: 'output-available', output: null });
    expect(messages[1]?.parts.slice(1)).toEqual([
      {
        type: 'tool-book_call',
        toolCallId: 'call_1',
        input: {},
        providerExecuted: true,
        state: 'output-denied',
        approval: { id: 'call_1', approved: false, requestReason: SUMMARY },
      },
      { type: 'text', text: 'All right, I didn’t book the call.', state: 'done' },
    ]);
    expect(messages[3]?.parts.filter((part) => part.type === 'tool-book_call')).toEqual([
      expect.objectContaining({ state: 'output-available', output: { booked: true } }),
    ]);
  });

  it('rejects with the refused session’s error, and a connection error, as AskdareError', async () => {
    const refused = fakeServer();
    const limited = setup({
      ...refused,
      fetch: (async (input, init) =>
        String(input).endsWith('/session')
          ? Response.json(
              {
                error: {
                  code: 'rate_limited',
                  message: 'Too many sessions.',
                  key: 'error.rate_limited',
                  retryAfterMs: 1000,
                },
              },
              { status: 429 },
            )
          : refused.fetch(input, init)) as typeof fetch,
    });
    limited.storage.set('askdare:support:resume', 'resume-1');
    await expect(limited.transport.loadHistory()).rejects.toMatchObject({
      name: 'AskdareError',
      code: 'rate_limited',
      key: 'error.rate_limited',
      message: 'Too many messages. Please wait a moment.',
      retryAfterMs: 1000,
    });

    const offline = fakeServer();
    const lost = setup({
      ...offline,
      fetch: (async (input, init) => {
        if (String(input).endsWith('/history')) throw new TypeError('Failed to fetch');
        return offline.fetch(input, init);
      }) as typeof fetch,
    });
    lost.storage.set('askdare:support:resume', 'resume-1');
    await expect(lost.transport.loadHistory()).rejects.toMatchObject({
      name: 'AskdareError',
      code: 'upstream_error',
      key: 'error.history',
      message: 'Could not load the previous conversation.',
    });
  });

  it('passes its signal to the request, so an unmounted page stops it', async () => {
    const { transport, server, calls, storage } = setup(fakeServer({ history: [] }));
    storage.set('askdare:support:resume', 'resume-1');
    const controller = new AbortController();
    await transport.loadHistory({ signal: controller.signal });
    const history = calls.filter((call) => call.url.endsWith('/history'));
    expect(history.map((call) => call.signal?.aborted)).toEqual([false]);
    controller.abort();
    expect(history.map((call) => call.signal?.aborted)).toEqual([true]);
    // Aborted first: the request never reaches the server.
    await expect(transport.loadHistory({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AskdareError',
    });
    expect(server.requests.filter((request) => request.path === '/history')).toHaveLength(1);
  });

  it('is empty without a stored conversation, and rejects with AskdareError when the server refuses', async () => {
    const none = setup(fakeServer());
    expect(await none.transport.loadHistory()).toEqual({ messages: [] });
    expect(none.server.requests).toEqual([]);

    const { transport, storage } = setup(
      fakeServer({
        historyPage: (before) =>
          Response.json({ error: { code: 'not_found' } }, { status: before ? 404 : 400 }),
      }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    await expect(transport.loadHistory()).rejects.toMatchObject({
      name: 'AskdareError',
      code: 'invalid_input',
      key: 'error.history',
    });
    await expect(transport.loadHistory({ before: 'cursor-1' })).rejects.toMatchObject({
      code: 'not_found',
      key: 'error.conversationGone',
      message: 'This conversation is no longer available.',
    });
  });

  it('keeps each message apart unless an answer follows its card, and the visitor’s as sent', async () => {
    const { transport, storage } = setup(
      fakeServer({
        history: [
          message({ id: 'q1', role: 'user', text: 'Hi' }),
          message({ id: 'a1', role: 'assistant', text: 'Hello.' }),
          message({ id: 'a2', role: 'assistant', text: 'Anything else?' }),
          message({ id: 'q2', role: 'user', attachments: 2 }),
          message({
            id: 'a3',
            role: 'assistant',
            text: 'Please approve it below.',
            approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'expired' },
          }),
          // A message written instead of an answer: the card expired, and what follows is apart.
          message({ id: 'q3', role: 'user', text: 'Never mind.' }),
          message({ id: 'a4', role: 'assistant', text: 'All right.' }),
        ],
      }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await transport.loadHistory();
    expect(messages.map((item) => item.id)).toEqual(['q1', 'a1', 'a2', 'q2', 'a3', 'q3', 'a4']);
    expect(messages[0]).toStrictEqual({
      id: 'q1',
      role: 'user',
      parts: [{ type: 'text', text: 'Hi', state: 'done' }],
    });
    expect(messages[3]).toStrictEqual({
      id: 'q2',
      role: 'user',
      parts: [],
      metadata: { askdare: { attachments: 2 } },
    });
    expect(messages[2]?.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Anything else?', state: 'done' },
    ]);
    expect(messages[6]?.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'All right.', state: 'done' },
    ]);
  });
});
