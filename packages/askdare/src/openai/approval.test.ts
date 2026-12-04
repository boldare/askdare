import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { handoffNote } from '../conversations/handoff-notes';
import { historyPageFromItems } from '../conversations/history';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import type { ModelGateway, TurnRequest, TurnResult } from '../gateway';
import type { ProtocolEvent } from '../protocol/events';
import { approvalReader } from '../server/approvals';
import { defineTool, readToolUi } from '../tools/define-tool';
import { loadTurnTools } from '../tools/load';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import { createOpenAIGateway } from './gateway';
import { testConversations } from './testing/conversations';
import { type FixtureEvent, OPENAI_TEST_BASE_URL, sseStream, textTurnEvents } from './testing/msw';
import { APPROVAL_SENTENCE } from './tools';

// Approving a call in the chat (ADR-0038, decision 4): the turn that asks, and the turn that
// answers, against recorded-shape streams.
const server = setupServer();
let gateway: ModelGateway;
const conversations = testConversations();
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({
    apiKey: 'sk-test',
    baseURL: OPENAI_TEST_BASE_URL,
    maxRetries: 0,
  });
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const booked: { day: string; email: string }[] = [];
const bookCall = defineTool({
  name: 'book_call',
  description: 'Books a call.',
  input: z.object({ day: z.string(), email: z.string() }),
  approval: { summary: ({ day, email }) => `Book a call on ${day} for ${email}` },
  execute: (input) => {
    booked.push(input);
    return { booked: true, day: input.day };
  },
  ui: (result) => ({ day: result.day }),
  replies: () => ['Thanks'],
});
const echo = defineTool({
  name: 'echo',
  description: 'Echoes a word.',
  input: z.object({ word: z.string() }),
  execute: ({ word }) => word,
});

const bot = (definition: Partial<BotDefinition> = {}): Bot =>
  createBot({
    id: 'support',
    model: 'm',
    instructions: 'Help.',
    tools: [bookCall, echo],
    ...definition,
  });

const ARGS = JSON.stringify({ day: 'Tuesday', email: 'ana@example.com' });

const functionCall = (id: string, name: string, args: string, index = 1): FixtureEvent => ({
  type: 'response.output_item.done',
  output_index: index,
  item: {
    type: 'function_call',
    id: `fc_${id}`,
    call_id: id,
    name,
    arguments: args,
    status: 'completed',
  },
});

/** A step with a sentence, then the given calls. */
const askStep = (...calls: FixtureEvent[]): FixtureEvent[] => {
  const [created, ...rest] = textTurnEvents(['Please approve it below.']);
  const terminal = rest.at(-1) as FixtureEvent;
  return [created as FixtureEvent, ...rest.slice(0, -1), ...calls, terminal];
};

interface Served {
  readonly bodies: Record<string, unknown>[];
  readonly stored: { items: unknown[] }[];
}

function serve(responses: readonly FixtureEvent[][]): Served {
  const served: Served = { bodies: [], stored: [] };
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
      served.bodies.push((await request.json()) as Record<string, unknown>);
      const next = responses[Math.min(served.bodies.length, responses.length) - 1];
      return new HttpResponse(sseStream(next ?? []), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }),
    http.post(`${OPENAI_TEST_BASE_URL}/conversations/conv_1/items`, async ({ request }) => {
      served.stored.push((await request.json()) as { items: unknown[] });
      return HttpResponse.json({ object: 'list', data: [] });
    }),
  );
  return served;
}

async function run(
  subject: Bot,
  overrides: Partial<TurnRequest> = {},
): Promise<{ result: TurnResult; events: ProtocolEvent[] }> {
  const events: ProtocolEvent[] = [];
  const result = await gateway.runTurn({
    bot: subject,
    conversationId: 'conv_1',
    conversations: conversations.store,
    text: 'Book me a call on Tuesday.',
    context: { locale: 'en' },
    safetyIdentifier: 'h'.repeat(64),
    visitorId: `v_${'ab'.repeat(16)}`,
    messageId: 'msg_t',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    requestApproval: async (call) => `handle:${call.callId}`,
    ...overrides,
  });
  return { result, events };
}

const outputs = (body: Record<string, unknown> | undefined) =>
  ((body?.['input'] ?? []) as { type: string; call_id?: string; output?: string }[]).filter(
    (item) => item.type === 'function_call_output',
  );

describe('a turn that asks for approval', () => {
  it('tells the model the visitor approves the call, in the description only', async () => {
    const served = serve([textTurnEvents(['Hi.'])]);
    await run(bot());
    const tools = served.bodies[0]?.['tools'] as { name: string; description: string }[];
    expect(tools.find((tool) => tool.name === 'book_call')?.description).toBe(
      `Books a call. ${APPROVAL_SENTENCE}`,
    );
    expect(tools.find((tool) => tool.name === 'echo')?.description).toBe('Echoes a word.');
  });

  it('runs the step’s other calls, stores them, and ends at the card without running the tool', async () => {
    booked.length = 0;
    const served = serve([
      askStep(
        functionCall('call_book', 'book_call', ARGS, 1),
        functionCall('call_echo', 'echo', '{"word":"hi"}', 2),
      ),
    ]);
    const requested: unknown[] = [];
    const { result, events } = await run(bot(), {
      requestApproval: async (call) => {
        requested.push(call);
        return 'handle.1';
      },
    });
    expect(served.bodies).toHaveLength(1);
    expect(booked).toEqual([]);
    expect(requested).toEqual([{ callId: 'call_book', name: 'book_call', arguments: ARGS }]);
    // The echo ran and its output went into the conversation; the card's call has none.
    expect(served.stored).toEqual([
      { items: [{ type: 'function_call_output', call_id: 'call_echo', output: '"hi"' }] },
    ]);
    const card = events.filter((event) => event.type === 'tool.approval');
    expect(card).toEqual([
      {
        type: 'tool.approval',
        messageId: 'msg_t',
        callId: 'call_book',
        name: 'book_call',
        summary: 'Book a call on Tuesday for ana@example.com',
        handle: 'handle.1',
      },
    ]);
    // The card comes last, after the step's statuses; the waiting call shows none.
    expect(events.at(-1)?.type).toBe('tool.approval');
    expect(
      events.some((event) => event.type === 'tool.status' && event.callId === 'call_book'),
    ).toBe(false);
    // A question, not an answer: nothing to rate, no options.
    expect(result.answerItemId).toBeUndefined();
    expect(result.replies).toBeUndefined();
    expect(result.reason).toBe('completed');
  });

  it('shows one card a turn: a second call is answered one at a time', async () => {
    const served = serve([
      askStep(
        functionCall('call_a', 'book_call', ARGS, 1),
        functionCall(
          'call_b',
          'book_call',
          JSON.stringify({ day: 'Friday', email: 'b@example.com' }),
          2,
        ),
      ),
    ]);
    const { events } = await run(bot());
    expect(
      events
        .filter((event) => event.type === 'tool.approval')
        .map((event) => 'callId' in event && event.callId),
    ).toEqual(['call_a']);
    expect(served.stored).toEqual([
      {
        items: [
          { type: 'function_call_output', call_id: 'call_b', output: APPROVAL_OUTPUTS.oneAtATime },
        ],
      },
    ]);
  });

  it('answers a call with invalid arguments, a broken summary or no handle, and goes on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const long = defineTool({
      name: 'long_summary',
      description: 'Too long a summary.',
      input: z.object({ day: z.string() }),
      approval: { summary: () => 'x'.repeat(201) },
      execute: () => 'never',
    });
    const served = serve([
      askStep(
        functionCall('call_bad', 'book_call', '{"day":3}', 1),
        functionCall('call_long', 'long_summary', '{"day":"Monday"}', 2),
      ),
      textTurnEvents(['Sorry, I couldn’t.']),
    ]);
    const { events } = await run(bot({ tools: [bookCall, echo, long] }));
    expect(events.some((event) => event.type === 'tool.approval')).toBe(false);
    const answered = outputs(served.bodies[1]);
    expect(answered[0]).toMatchObject({ call_id: 'call_bad' });
    expect(answered[0]?.output).toMatch(/^\{"error":"Invalid arguments/);
    expect(answered[1]).toEqual({
      type: 'function_call_output',
      call_id: 'call_long',
      output: JSON.stringify({ error: 'The tool failed.' }),
    });
    // Named by its tool, never with the summary or the arguments.
    expect(error).toHaveBeenCalledWith(
      '[askdare] approval summary of tool "long_summary" was refused: the approval summary is not plain text of 1 to 200 characters.',
    );

    // A card whose handle can't be issued still takes the turn's one card, as the history reads it.
    const failed = serve([
      askStep(
        functionCall('call_x', 'book_call', ARGS, 1),
        functionCall('call_y', 'book_call', ARGS, 2),
      ),
      textTurnEvents(['No.']),
    ]);
    const without = await run(bot(), { requestApproval: undefined });
    expect(without.events.some((event) => event.type === 'tool.approval')).toBe(false);
    expect(outputs(failed.bodies[1]).map((item) => item.output)).toEqual([
      APPROVAL_OUTPUTS.unavailable,
      APPROVAL_OUTPUTS.oneAtATime,
    ]);
  });

  it('reads a summary as one line of plain text', async () => {
    serve([
      askStep(
        functionCall('call_1', 'book_call', JSON.stringify({ day: ' Tue\nsday‮ ', email: 'a@b.c' })),
      ),
    ]);
    const { events } = await run(bot());
    expect(events.find((event) => event.type === 'tool.approval')).toMatchObject({
      summary: 'Book a call on Tue sday for a@b.c',
    });
  });
});

describe('the turn that answers a card', () => {
  const approval = (approve: boolean, args = ARGS) => ({
    callId: 'call_book',
    name: 'book_call',
    arguments: args,
    approve,
  });

  it('runs the tool with the stored arguments when approved, then the model goes on', async () => {
    booked.length = 0;
    const served = serve([textTurnEvents(['Booked.'])]);
    const answering = vi.fn();
    const { result, events } = await run(bot(), {
      text: '',
      approval: { ...approval(true), answering },
    });
    expect(answering).toHaveBeenCalledOnce();
    expect(booked).toEqual([{ day: 'Tuesday', email: 'ana@example.com' }]);
    expect(served.bodies[0]?.['input']).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_book',
        output: JSON.stringify({ booked: true, day: 'Tuesday' }),
      },
    ]);
    // What the tool defines goes under the new answer.
    expect(events).toContainEqual({
      type: 'tool.ui',
      messageId: 'msg_t',
      callId: 'call_book',
      name: 'book_call',
      data: { day: 'Tuesday' },
    });
    expect(result.replies).toEqual(['Thanks']);
  });

  it('answers declined without running the tool', async () => {
    booked.length = 0;
    const served = serve([textTurnEvents(['All right.'])]);
    const { events } = await run(bot(), { text: '', approval: approval(false) });
    expect(booked).toEqual([]);
    expect(served.bodies[0]?.['input']).toEqual([
      { type: 'function_call_output', call_id: 'call_book', output: APPROVAL_OUTPUTS.declined },
    ]);
    expect(events.some((event) => event.type === 'tool.status')).toBe(false);
  });

  it('answers a waiting call not_approved when the visitor writes instead', async () => {
    const served: Record<string, unknown>[] = [];
    server.use(
      http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
        served.push((await request.json()) as Record<string, unknown>);
        if (served.length === 1) {
          return HttpResponse.json(
            {
              error: {
                message: 'No tool output found for function call call_book.',
                type: 'invalid_request_error',
                code: null,
              },
            },
            { status: 400 },
          );
        }
        return new HttpResponse(sseStream(textTurnEvents(['Sure.'])), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }),
      // The conversation's latest items, where the repair finds the call's tool.
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_1/items`, () =>
        HttpResponse.json({
          object: 'list',
          data: [
            {
              id: 'fc_1',
              type: 'function_call',
              call_id: 'call_book',
              name: 'book_call',
              arguments: ARGS,
              status: 'completed',
            },
          ],
          has_more: false,
        }),
      ),
    );
    await run(bot(), { text: 'Never mind, what are your prices?' });
    expect(outputs(served[1])).toEqual([
      { type: 'function_call_output', call_id: 'call_book', output: APPROVAL_OUTPUTS.notApproved },
    ]);
  });
});

describe('approval in an item store', () => {
  /** A conversation whose last turn left `book_call` waiting. */
  async function waiting(): Promise<{ store: ConversationStore; id: string }> {
    const store = memoryConversations();
    const id = await store.create({ botId: 'support', owner: `visitor:v_${'ab'.repeat(16)}` });
    await store.append(id, [
      { id: 'u1', type: 'message', role: 'user', parts: [{ type: 'text', text: 'Book it.' }] },
      { id: 'a1', type: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Approve?' }] },
      { id: 'c1', type: 'call', callId: 'call_book', name: 'book_call', arguments: ARGS },
    ]);
    return { store, id };
  }
  const run2 = (store: ConversationStore, id: string, overrides: Partial<TurnRequest>) =>
    run(bot(), { conversations: store, conversationId: id, ...overrides });
  const stored = async (store: ConversationStore, id: string): Promise<StoredItem[]> =>
    (await store.page(id)).items.map(({ seq: _seq, at: _at, ...item }) => item as StoredItem);

  it('opens the answer’s turn with the call’s output, before the model reads it', async () => {
    booked.length = 0;
    const { store, id } = await waiting();
    const served = serve([textTurnEvents(['Booked.'])]);
    await run2(store, id, {
      text: '',
      approval: { callId: 'call_book', name: 'book_call', arguments: ARGS, approve: true },
    });
    const items = await stored(store, id);
    expect(items[3]).toMatchObject({ type: 'call_output', callId: 'call_book' });
    expect(
      items.some((item) => item.type === 'message' && item.role === 'user' && item !== items[0]),
    ).toBe(false);
    expect(outputs(served.bodies[0])).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_book',
        output: JSON.stringify({ booked: true, day: 'Tuesday' }),
      },
    ]);
    expect(booked).toHaveLength(1);
  });

  it('answers the waiting call not_approved before a typed message', async () => {
    const { store, id } = await waiting();
    const served = serve([textTurnEvents(['Sure.'])]);
    await run2(store, id, { text: 'What about prices?' });
    const items = await stored(store, id);
    expect(items[3]).toMatchObject({
      type: 'call_output',
      callId: 'call_book',
      output: APPROVAL_OUTPUTS.notApproved,
    });
    expect(items[4]).toMatchObject({ type: 'message', role: 'user' });
    const input = served.bodies[0]?.['input'] as { type?: string; role?: string }[];
    expect(input.findIndex((item) => item.type === 'function_call_output')).toBeLessThan(
      input.findLastIndex((item) => item.role === 'user'),
    );
  });

  it('stays busy when a note lands before the call’s output, which may not follow it', async () => {
    const { store: memory, id } = await waiting();
    const store: ConversationStore = {
      ...memory,
      async context(conversationId, options) {
        const context = await memory.context(conversationId, options);
        await memory.append(conversationId, [handoffNote('sent')]);
        return context;
      },
    };
    serve([textTurnEvents(['Sure.'])]);
    await expect(run2(store, id, { text: 'What about prices?' })).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect((await stored(memory, id)).map((item) => item.id).slice(0, 3)).toEqual([
      'u1',
      'a1',
      'c1',
    ]);
    expect(await stored(memory, id)).toHaveLength(4);
  });

  it('answers it not_approved also when its tool sat the turn out (an MCP server down)', async () => {
    const { store, id } = await waiting();
    serve([textTurnEvents(['Sure.'])]);
    const unlisted = defineTool({
      name: 'book_call',
      description: 'Books a call.',
      input: z.looseObject({}),
      approval: { summary: () => 'Book a call' },
      execute: () => 'never',
      kind: 'mcp',
      load: async () => undefined,
    });
    const configured = bot({ tools: [unlisted, echo] });
    const turn = await loadTurnTools(configured, {
      signal: new AbortController().signal,
      report: () => {},
    });
    expect(turn.tools.map((tool) => tool.name)).toEqual(['echo']);
    await run(turn, { conversations: store, conversationId: id, text: 'What about prices?' });
    expect((await stored(store, id))[3]).toMatchObject({
      type: 'call_output',
      callId: 'call_book',
      output: APPROVAL_OUTPUTS.notApproved,
    });
  });

  it('stores the asking step with its other calls’ outputs, never the waiting call’s', async () => {
    const store = memoryConversations();
    const id = await store.create({ botId: 'support', owner: `visitor:v_${'ab'.repeat(16)}` });
    serve([
      askStep(
        functionCall('call_book', 'book_call', ARGS, 1),
        functionCall('call_echo', 'echo', '{"word":"x"}', 2),
      ),
    ]);
    await run2(store, id, {});
    const items = await stored(store, id);
    expect(
      items
        .filter((item) => item.type === 'call')
        .map((item) => item.type === 'call' && item.callId),
    ).toEqual(['call_book', 'call_echo']);
    expect(
      items
        .filter((item) => item.type === 'call_output')
        .map((item) => item.type === 'call_output' && item.callId),
    ).toEqual(['call_echo']);
  });
});

describe('cards in the history', () => {
  const read = approvalReader(bot());
  const ui = (calls: Parameters<typeof readToolUi>[1]) => readToolUi(bot().tools, calls);
  const user = (id: string, text: string): StoredItem => ({
    id,
    type: 'message',
    role: 'user',
    parts: [{ type: 'text', text }],
  });
  const answer = (id: string, text: string): StoredItem => ({
    id,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text }],
  });
  const call = (callId: string, args = ARGS): StoredItem => ({
    id: `fc_${callId}`,
    type: 'call',
    callId,
    name: 'book_call',
    arguments: args,
  });
  const output = (callId: string, value: string): StoredItem => ({
    id: `out_${callId}`,
    type: 'call_output',
    callId,
    output: value,
  });

  it('rebuilds each state, under the answer that asked, and the approved call’s card under the next', () => {
    const page = historyPageFromItems(
      [
        user('u1', 'Book Tuesday.'),
        answer('a1', 'Approve?'),
        call('c1'),
        output('c1', JSON.stringify({ booked: true, day: 'Tuesday' })),
        answer('a2', 'Booked.'),
        user('u2', 'And Friday?'),
        answer('a3', 'Approve?'),
        call('c2'),
        output('c2', APPROVAL_OUTPUTS.declined),
        answer('a4', 'All right.'),
        user('u3', 'Monday then.'),
        call('c3'),
        output('c3', APPROVAL_OUTPUTS.notApproved),
        user('u4', 'Wednesday?'),
        answer('a5', 'Approve?'),
        call('c4'),
        call('c5'),
        output('c5', APPROVAL_OUTPUTS.oneAtATime),
      ],
      { approval: read, ui },
    );
    const cards = page.messages.map((message) => [
      message.id,
      message.approval?.state,
      message.ui?.length ?? 0,
    ]);
    expect(cards).toEqual([
      ['u1', undefined, 0],
      ['a1', 'approved', 0],
      ['a2', undefined, 1],
      ['u2', undefined, 0],
      ['a3', 'declined', 0],
      ['a4', undefined, 0],
      ['u3', undefined, 0],
      // A card without text before it gets an answer of its own.
      ['fc_c3', 'expired', 0],
      ['u4', undefined, 0],
      ['a5', 'pending', 0],
    ]);
    expect(page.messages.find((message) => message.id === 'a1')?.approval).toEqual({
      callId: 'c1',
      name: 'book_call',
      summary: 'Book a call on Tuesday for ana@example.com',
      state: 'approved',
    });
    // Only the waiting card's arguments, for its fresh handle; never in a message.
    expect(page.waiting).toEqual(new Map([['c4', ARGS]]));
    // A card is a question: not rated.
    expect(page.rated).toEqual(['a2', 'a4']);
  });

  it('shows no card where the live turn couldn’t show one, nor for a call after it', () => {
    const page = historyPageFromItems(
      [
        user('u1', 'Book.'),
        answer('a1', 'Approve?'),
        call('c1'),
        call('c2'),
        output('c1', APPROVAL_OUTPUTS.unavailable),
        output('c2', APPROVAL_OUTPUTS.oneAtATime),
        answer('a2', 'Sorry, I can’t book it now.'),
      ],
      { approval: read },
    );
    expect(page.messages.map((message) => [message.id, message.approval?.state])).toEqual([
      ['u1', undefined],
      ['a1', undefined],
      ['a2', undefined],
    ]);
  });

  it('shows no card for a bot that no longer asks, or for arguments that no longer fit', () => {
    const items = [user('u1', 'Book.'), answer('a1', 'Approve?'), call('c1', '{"day":1}')];
    expect(historyPageFromItems(items, { approval: read }).messages[1]?.approval).toBeUndefined();
    expect(
      historyPageFromItems([user('u1', 'Book.'), answer('a1', 'Approve?'), call('c1')], {})
        .messages[1]?.approval,
    ).toBeUndefined();
  });
});
