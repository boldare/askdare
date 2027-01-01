import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import type { ConversationItem } from 'openai/resources/conversations/items';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { historyMessage, historyPageFromItems } from '../conversations/history';
import { historyReader } from '../conversations/provider-history';
import { defineTool, readToolReplies, readToolUi } from '../tools/define-tool';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import { fromConversationItem } from './items';
import { testConversations } from './testing/conversations';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

const server = setupServer();
const conversations = testConversations();
let query: URLSearchParams | undefined;
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// Newest first, as the API returns them by default (verified in spike S1).
const ITEMS = [
  {
    id: 'msg_4',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [
      {
        type: 'output_text',
        text: 'Pixel, see the handbook.',
        annotations: [
          { type: 'file_citation', file_id: 'file_1', filename: 'handbook.md', index: 5 },
          {
            type: 'url_citation',
            url: 'javascript:alert(1)',
            title: 'bad',
            start_index: 0,
            end_index: 1,
          },
          {
            type: 'url_citation',
            url: 'https://example.com/a',
            title: 'A',
            start_index: 0,
            end_index: 1,
          },
        ],
        logprobs: [],
      },
    ],
  },
  { id: 'fs_1', type: 'file_search_call', status: 'completed', queries: ['dog'], results: null },
  { id: 'rs_1', type: 'reasoning', summary: [] },
  {
    id: 'msg_3',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'Let me check…', annotations: [], logprobs: [] }],
  },
  {
    id: 'msg_2',
    type: 'message',
    role: 'user',
    status: 'completed',
    content: [
      { type: 'input_text', text: '[askdare:page-context]\nThe website describes the page…' },
      { type: 'input_text', text: 'What is the dog called?' },
      { type: 'input_image', file_id: 'file_img', detail: 'low' },
    ],
  },
  {
    id: 'fc_1',
    type: 'function_call',
    call_id: 'c1',
    name: 'get_weather',
    arguments: '{}',
    status: 'completed',
  },
  { id: 'future_1', type: 'something_new', payload: 1 },
  {
    id: 'msg_1',
    type: 'message',
    role: 'developer',
    status: 'completed',
    content: [{ type: 'input_text', text: 'secret' }],
  },
];

describe('listMessages', () => {
  it('returns only visible user and assistant messages, oldest first', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_1/items`, ({ request }) => {
        query = new URL(request.url).searchParams;
        return HttpResponse.json({
          object: 'list',
          data: ITEMS,
          first_id: 'msg_4',
          last_id: 'msg_1',
          has_more: false,
        });
      }),
    );
    const messages = await conversations.listMessages('conv_1');
    expect(query?.get('order')).toBe('desc');
    expect(query?.getAll('include[]')).toEqual(['file_search_call.results']);
    expect(messages).toEqual([
      { id: 'msg_2', role: 'user', text: 'What is the dog called?', citations: [], attachments: 1 },
      {
        id: 'msg_4',
        role: 'assistant',
        text: 'Pixel, see the handbook.',
        citations: [
          { index: 1, title: 'handbook.md', url: undefined },
          { index: 2, title: 'A', url: 'https://example.com/a' },
        ],
        attachments: 0,
      },
    ]);
    // The store doesn't know when OpenAI wrote them (ADR-0058).
    for (const message of messages) expect(message).not.toHaveProperty('at');
  });

  it('shows commentary as the answer when no answer followed it, as before reply options', async () => {
    const say = (id: string, text: string, phase?: 'commentary') => ({
      id,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      ...(phase ? { phase } : {}),
      content: [{ type: 'output_text', text, annotations: [], logprobs: [] }],
    });
    const ask = (id: string, text: string) => ({
      id,
      type: 'message',
      role: 'user',
      status: 'completed',
      content: [{ type: 'input_text', text }],
    });
    const newestFirst = [
      say('a2', 'Answer two.'),
      say('n2', 'Let me check.', 'commentary'),
      ask('u2', 'Second?'),
      say('a1', 'Answer one.', 'commentary'),
      ask('u1', 'First?'),
    ];
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_1/items`, () =>
        HttpResponse.json({ object: 'list', data: newestFirst, has_more: false }),
      ),
    );
    const messages = await conversations.listMessages('conv_1');
    expect(messages.map((message) => message.text)).toEqual([
      'First?',
      'Answer one.',
      'Second?',
      'Answer two.',
    ]);
  });

  it('links file citations to the title and URL stored with the searched file', async () => {
    const result = (fileId: string, title: string, url: string) => ({
      file_id: fileId,
      filename: `${fileId}.md`,
      score: 0.9,
      text: 'chunk',
      attributes: { path: `${fileId}.md`, sha256: 'x', title, url },
    });
    const citation = (fileId: string) => ({
      type: 'file_citation',
      file_id: fileId,
      filename: `${fileId}.md`,
      index: 1,
    });
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_kb/items`, () =>
        HttpResponse.json({
          object: 'list',
          data: [
            {
              id: 'msg_2',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [
                {
                  type: 'output_text',
                  text: 'Plans start at 10 EUR.',
                  annotations: [citation('file_a'), citation('file_b'), citation('file_c')],
                  logprobs: [],
                },
              ],
            },
            {
              id: 'fs_1',
              type: 'file_search_call',
              status: 'completed',
              queries: ['pricing'],
              results: [
                result('file_a', 'Pricing', 'https://example.com/pricing'),
                result('file_b', 'Pricing FAQ', 'https://example.com/pricing'),
                result('file_c', 'Notes', 'javascript:alert(1)'),
              ],
            },
            {
              id: 'fs_0',
              type: 'file_search_call',
              status: 'completed',
              queries: ['older search, before a retag'],
              results: [result('file_a', 'Old pricing', 'https://example.com/old-pricing')],
            },
          ],
          first_id: 'msg_2',
          last_id: 'fs_0',
          has_more: false,
        }),
      ),
    );
    const [message] = await conversations.listMessages('conv_kb');
    expect(message?.citations).toEqual([
      { index: 1, title: 'Pricing', url: 'https://example.com/pricing' },
      { index: 2, title: 'Notes', url: undefined },
    ]);
  });

  describe('reply options of the latest answer (ADR-0015)', () => {
    const message = (id: string, role: 'user' | 'assistant', text: string) => ({
      id,
      type: 'message',
      role,
      status: 'completed',
      content: [
        role === 'user'
          ? { type: 'input_text', text }
          : { type: 'output_text', text, annotations: [], logprobs: [] },
      ],
    });
    const call = (id: string, name: string, args: string) => ({
      id,
      type: 'function_call',
      call_id: `call_${id}`,
      name,
      arguments: args,
      status: 'completed',
    });
    const output = (id: string, text: string) => ({
      id: `out_${id}`,
      type: 'function_call_output',
      call_id: `call_${id}`,
      output: text,
      status: 'completed',
    });
    const serve = (conversation: string, data: readonly unknown[]) =>
      server.use(
        http.get(`${OPENAI_TEST_BASE_URL}/conversations/${conversation}/items`, () =>
          HttpResponse.json({
            object: 'list',
            data,
            first_id: null,
            last_id: null,
            has_more: false,
          }),
        ),
      );
    // Newest first: the latest turn called a tool and suggested replies; an older one did too.
    const TURNS = [
      call('fc_4', 'suggest', '{"items":["Later"]}'),
      message('msg_4', 'assistant', 'Two slots are free.'),
      output('fc_3', '{"slots":["9:00","11:00"]}'),
      call('fc_3', 'find_slots', '{}'),
      message('msg_3', 'user', 'Book a call'),
      call('fc_2', 'suggest', '{"items":["Old"]}'),
      message('msg_2', 'assistant', 'Hi!'),
      message('msg_1', 'user', 'Hello'),
    ];

    it("hands the reader only the latest turn's calls, oldest first, with their outputs", async () => {
      serve('conv_r', TURNS);
      const reader = vi.fn(() => [' Book 9:00 ', 'Book 9:00', 'Book 11:00', 'See www.example.com']);
      const messages = await conversations.listMessages('conv_r', undefined, reader);
      expect(reader).toHaveBeenCalledOnce();
      expect(reader).toHaveBeenCalledWith([
        {
          callId: 'call_fc_3',
          name: 'find_slots',
          arguments: '{}',
          output: '{"slots":["9:00","11:00"]}',
        },
        {
          callId: 'call_fc_4',
          name: 'suggest',
          arguments: '{"items":["Later"]}',
          output: undefined,
        },
      ]);
      expect(messages.map((item) => item.replies)).toEqual([
        undefined,
        undefined,
        undefined,
        ['Book 9:00', 'Book 11:00'],
      ]);
    });

    it('offers nothing once the visitor has replied, without a reader, or when it fails', async () => {
      serve('conv_replied', [message('msg_5', 'user', 'Thanks'), ...TURNS]);
      const reader = vi.fn(() => ['Yes']);
      const replied = await conversations.listMessages('conv_replied', undefined, reader);
      expect(reader).not.toHaveBeenCalled();
      expect(replied.some((item) => item.replies)).toBe(false);

      serve('conv_r', TURNS);
      expect((await conversations.listMessages('conv_r')).some((item) => item.replies)).toBe(false);
      const failing = await conversations.listMessages('conv_r', undefined, () => {
        throw new Error('bad arguments');
      });
      expect(failing.at(-1)?.text).toBe('Two slots are free.');
      expect(failing.some((item) => item.replies)).toBe(false);
      const empty = await conversations.listMessages('conv_r', undefined, () => [
        'https://x.example',
      ]);
      expect(empty.some((item) => item.replies)).toBe(false);
    });

    describe('defined by tools', () => {
      const slots = defineTool({
        name: 'find_slots',
        description: 'd',
        input: z.object({ day: z.string() }),
        execute: () => ({ slots: ['9:00'] }),
        replies: (result) => result.slots.map((slot) => `Book ${slot}`),
      });
      const fallback = defineTool({
        name: 'fallback',
        description: 'd',
        input: z.object({}),
        execute: () => null,
        replies: () => ['Talk to a person'],
      });
      const reader = (calls: Parameters<typeof readToolReplies>[1]) =>
        readToolReplies([slots, fallback], calls);
      const turn = (...calls: readonly unknown[]) => [
        message('msg_9', 'assistant', 'Here you go.'),
        ...calls,
        message('msg_8', 'user', 'Book a call'),
      ];
      const latestReplies = async (conversation: string, items: readonly unknown[]) => {
        serve(conversation, items);
        return (await conversations.listMessages(conversation, undefined, reader)).at(-1)?.replies;
      };

      it("rebuilds the options from the tool's stored output, as the live turn did", async () => {
        const items = turn(
          output('fc_7', '{"slots":["9:00","11:00"]}'),
          call('fc_7', 'find_slots', '{"day":"mon"}'),
        );
        expect(await latestReplies('conv_t', items)).toEqual(['Book 9:00', 'Book 11:00']);
      });

      it('takes the last call that defined any', async () => {
        const items = turn(
          output('fc_c', '{"slots":[]}'),
          output('fc_b', '{"slots":["9:00"]}'),
          output('fc_a', 'null'),
          call('fc_c', 'find_slots', '{"day":"mon"}'),
          call('fc_b', 'find_slots', '{"day":"tue"}'),
          call('fc_a', 'fallback', '{}'),
        );
        expect(await latestReplies('conv_last', items)).toEqual(['Book 9:00']);
      });

      it('offers nothing for failed, unanswered or unknown calls', async () => {
        const failures = [
          '{"error":"The tool failed."}',
          '{"error":"The tool timed out."}',
          '{"error":"The tool returned too much data."}',
        ];
        for (const [index, failure] of failures.entries()) {
          const items = turn(output('fc_f', failure), call('fc_f', 'fallback', '{}'));
          expect(await latestReplies(`conv_f${index}`, items)).toBeUndefined();
        }
        // Arguments the schema refused never reached the tool, whatever the output says.
        for (const [index, args] of ['{"day":3}', 'not json'].entries()) {
          const items = turn(
            output('fc_a', '{"slots":["9:00"]}'),
            call('fc_a', 'find_slots', args),
          );
          expect(await latestReplies(`conv_a${index}`, items)).toBeUndefined();
        }
        expect(await latestReplies('conv_u', turn(call('fc_u', 'fallback', '{}')))).toBeUndefined();
        const unknown = turn(output('fc_x', 'null'), call('fc_x', 'removed_tool', '{}'));
        expect(await latestReplies('conv_x', unknown)).toBeUndefined();
      });

      it('still offers options for a result that only looks like an error', async () => {
        for (const [index, result] of [
          '{"error":"No such order."}',
          '{"error":"Invalid arguments: the order number has 7 digits"}',
        ].entries()) {
          const items = turn(output('fc_e', result), call('fc_e', 'fallback', '{}'));
          expect(await latestReplies(`conv_e${index}`, items)).toEqual(['Talk to a person']);
        }
      });
    });

    // The same stored calls give every answer its cards back (ADR-0017).
    describe('UI payloads of every answer (ADR-0017)', () => {
      const slots = defineTool({
        name: 'find_slots',
        description: 'd',
        input: z.object({ day: z.string() }),
        execute: () => ({ slots: ['9:00'], cost: 7 }),
        ui: (result) => ({ slots: result.slots }),
      });
      const broken = defineTool({
        name: 'broken',
        description: 'd',
        input: z.object({}),
        execute: () => null,
        ui: () => {
          throw new Error('no card');
        },
      });
      const reader = (calls: Parameters<typeof readToolUi>[1]) =>
        readToolUi([slots, broken], calls);
      // Newest first: two turns with cards, the latest also with a call that fails to render.
      const ITEMS = [
        message('msg_4', 'assistant', 'Tuesday too.'),
        output('fc_4', 'null'),
        output('fc_3', '{"slots":["10:00"],"cost":1}'),
        call('fc_4', 'broken', '{}'),
        call('fc_3', 'find_slots', '{"day":"tue"}'),
        message('msg_3', 'user', 'And Tuesday?'),
        message('msg_2b', 'assistant', 'Monday has 9:00.'),
        message('msg_2a', 'assistant', 'Let me look.'),
        output('fc_1', '{"slots":["9:00"],"cost":7}'),
        call('fc_1', 'find_slots', '{"day":"mon"}'),
        message('msg_1', 'user', 'Book Monday'),
      ];

      it("gives each answer its turn's cards, on the turn's last answer", async () => {
        serve('conv_ui', ITEMS);
        const messages = await conversations.listMessages('conv_ui', undefined, undefined, reader);
        expect(messages.map((item) => [item.id, item.ui])).toEqual([
          ['msg_1', undefined],
          ['msg_2a', undefined],
          ['msg_2b', [{ callId: 'call_fc_1', name: 'find_slots', data: { slots: ['9:00'] } }]],
          ['msg_3', undefined],
          ['msg_4', [{ callId: 'call_fc_3', name: 'find_slots', data: { slots: ['10:00'] } }]],
        ]);
      });

      it('shows at most four per answer and nothing when the reader fails', async () => {
        const many = [1, 2, 3, 4, 5].flatMap((n) => [
          output(`fc_${n}`, '{"slots":["9:00"],"cost":1}'),
          call(`fc_${n}`, 'find_slots', '{"day":"mon"}'),
        ]);
        serve('conv_many', [
          message('msg_9', 'assistant', 'Five.'),
          ...many,
          message('msg_8', 'user', 'All'),
        ]);
        const messages = await conversations.listMessages(
          'conv_many',
          undefined,
          undefined,
          reader,
        );
        expect(messages.at(-1)?.ui?.map((item) => item.callId)).toEqual([
          'call_fc_5',
          'call_fc_4',
          'call_fc_3',
          'call_fc_2',
        ]);

        serve('conv_ui', ITEMS);
        const failing = await conversations.listMessages('conv_ui', undefined, undefined, () => {
          throw new Error('bad');
        });
        expect(failing.map((item) => item.text)).toHaveLength(5);
        expect(failing.some((item) => item.ui)).toBe(false);
      });
    });
  });

  it('reports a deleted conversation as not_found', async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_gone/items`, () =>
        HttpResponse.json(
          {
            error: {
              message: "Conversation with id 'conv_gone' not found.",
              type: 'invalid_request_error',
              param: null,
              code: null,
            },
          },
          { status: 404 },
        ),
      ),
    );
    await expect(conversations.listMessages('conv_gone')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('historyMessage of a conversation item', () => {
  it('merges repeated citation markers as the streamed answer did', () => {
    const item = fromConversationItem({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [
        {
          type: 'output_text',
          text: 'Plans start at 10 EUR. [1] [1][1] Use grid[2][2].',
          annotations: [
            { type: 'file_citation', file_id: 'file_a', filename: 'pricing.md', index: 23 },
          ],
          logprobs: [],
        },
      ],
    } as unknown as ConversationItem);
    const message = item.type === 'message' ? historyMessage(item) : undefined;
    expect(message?.text).toBe('Plans start at 10 EUR. [1] Use grid[2][2].');
    expect(message?.citations).toEqual([{ index: 1, title: 'pricing.md', url: undefined }]);
  });
});

describe('the internal fields of a history page of OpenAI items (ADR-0055)', () => {
  const AT = Date.UTC(2026, 11, 28, 10);
  const say = (id: string, role: 'user' | 'assistant' | 'developer', text: string) => ({
    id,
    type: 'message',
    role,
    status: 'completed',
    content: [
      role === 'assistant'
        ? { type: 'output_text', text, annotations: [], logprobs: [] }
        : { type: 'input_text', text },
    ],
  });
  const OLDEST_FIRST = [
    say('msg_u', 'user', 'I want a person'),
    {
      id: 'fc_h',
      type: 'function_call',
      call_id: 'call_h',
      name: HANDOFF,
      arguments: JSON.stringify({ reason: 'complaint', summary: 'Wants a refund.' }),
      status: 'completed',
    },
    {
      id: 'fco_h',
      type: 'function_call_output',
      call_id: 'call_h',
      output: handoffOutput('waiting'),
    },
    say('msg_a', 'assistant', 'Someone from the team will join.'),
    say('msg_n1', 'developer', `[askdare:live] waiting ${AT} console:${'a'.repeat(32)}`),
    say('msg_n2', 'developer', `[askdare:live] visitor ${AT + 1_000}`),
    say('msg_v', 'user', 'Are you there?'),
    say('msg_n3', 'developer', `[askdare:live] live ${AT + 2_000} console:${'a'.repeat(32)}`),
    say('msg_n4', 'developer', `[askdare:live] person ${AT + 2_000} Anna`),
    say('msg_p', 'assistant', 'Hello, Anna here.'),
    say('msg_later', 'user', 'A question for the bot'),
    say('msg_b', 'assistant', 'An answer.'),
  ];

  it("reads the model's reason and summary, and the visitor's messages to a person", () => {
    const page = historyPageFromItems(
      OLDEST_FIRST.map((item) => fromConversationItem(item as unknown as ConversationItem)),
      { names: true },
    );
    expect(page.asked).toEqual(
      new Map([['msg_a', { reason: 'complaint', summary: 'Wants a refund.' }]]),
    );
    expect(page.toPerson).toEqual(new Set(['msg_v']));
    expect(page.messages.find((message) => message.id === 'msg_p')).toMatchObject({
      author: 'person',
      name: 'Anna',
    });
    expect(page.messages.find((message) => message.id === 'msg_v')).not.toHaveProperty('author');
  });

  it("comes through OpenAI's history reader as it is", async () => {
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_live/items`, () =>
        HttpResponse.json({
          object: 'list',
          data: OLDEST_FIRST.toReversed(),
          first_id: 'msg_b',
          last_id: 'msg_u',
          has_more: false,
        }),
      ),
    );
    const read = historyReader(conversations.store);
    const page = await read?.('conv_live', { names: true });
    expect(page?.asked?.get('msg_a')).toEqual({ reason: 'complaint', summary: 'Wants a refund.' });
    expect(page?.toPerson).toEqual(new Set(['msg_v']));
    // OpenAI's items have no time, and none is made up (ADR-0058).
    expect(page?.messages.length).toBeGreaterThan(0);
    for (const message of page?.messages ?? []) expect(message).not.toHaveProperty('at');
  });
});
