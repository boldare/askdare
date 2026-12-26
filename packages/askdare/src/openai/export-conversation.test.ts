import { readFile } from 'node:fs/promises';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { toResponseInputItem } from 'openai/lib/responses/ResponseInputItems';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { declinedNote } from '../conversations/declined-notes';
import { type ConversationExport, conversationExporter } from '../conversations/export';
import { blockedNote, settledAnswerItems } from '../conversations/guard-notes';
import {
  formSentNote,
  formShownNote,
  formValuesItem,
  handoffNote,
  liveStateNote,
  personItems,
  visitorItems,
} from '../conversations/handoff-notes';
import type { ImportedConversation, StoredItem } from '../conversations/port';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import { knowledgeOutput } from '../knowledge/tool';
import { INTERRUPTED_OUTPUT } from './export-conversation';
import { testConversations } from './testing/conversations';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

// The SDK's own conversion, which a test makes refuse some items as it may for new variants.
vi.mock('openai/lib/responses/ResponseInputItems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openai/lib/responses/ResponseInputItems')>();
  return { ...actual, toResponseInputItem: vi.fn(actual.toResponseInputItem) };
});

const server = setupServer();
const { store } = testConversations();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const OWNED = { askdare_bot: 'support', askdare_owner: 'visitor:v_owner' } as const;
const CREATED = 1_700_000_000;

type Item = Readonly<Record<string, unknown>>;

const exporter = conversationExporter(store);

async function exported(
  id: string,
  options?: { readonly index?: KnowledgeIndex },
): Promise<ConversationExport> {
  if (!exporter) throw new Error('openaiConversations() has no exporter.');
  return exporter(id, options);
}

/** The conversation of a `found` export, else a failed test. */
async function found(
  id: string,
  options?: { readonly index?: KnowledgeIndex },
): Promise<{ readonly conversation: ImportedConversation; readonly leftOut: number }> {
  const result = await exported(id, options);
  if (result.outcome !== 'found') throw new Error(`expected found, got ${result.outcome}`);
  return result;
}

/**
 * Serves a conversation as the Conversations API does: its metadata, and its items newest first,
 * `pageSize` at a time after the item ID `after`. Records the requests made.
 */
function serve(
  id: string,
  items: readonly Item[],
  { metadata = OWNED, pageSize = 100 }: { metadata?: object; pageSize?: number } = {},
): string[] {
  const requests: string[] = [];
  const newestFirst = items.toReversed();
  server.use(
    http.get(`${OPENAI_TEST_BASE_URL}/conversations/${id}`, () => {
      requests.push('retrieve');
      return HttpResponse.json({ id, object: 'conversation', created_at: CREATED, metadata });
    }),
    http.get(`${OPENAI_TEST_BASE_URL}/conversations/${id}/items`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get('order')).toBe('desc');
      expect(query.getAll('include[]')).toEqual(['file_search_call.results']);
      const limit = Math.min(Number(query.get('limit')), pageSize);
      const after = query.get('after');
      requests.push(`list after=${after ?? ''}`);
      const start = after ? newestFirst.findIndex((item) => item['id'] === after) + 1 : 0;
      const data = newestFirst.slice(start, start + limit);
      return HttpResponse.json({
        object: 'list',
        data,
        first_id: data[0]?.['id'] ?? null,
        last_id: data.at(-1)?.['id'] ?? null,
        has_more: start + limit < newestFirst.length,
      });
    }),
  );
  return requests;
}

const message = (id: string, role: string, text: string, annotations: unknown[] = []): Item => ({
  id,
  type: 'message',
  role,
  status: 'completed',
  content: [
    role === 'assistant'
      ? { type: 'output_text', text, annotations, logprobs: [] }
      : { type: 'input_text', text },
  ],
});
const call = (id: string, callId: string, name = 'lookup_order', args = '{}'): Item => ({
  id,
  type: 'function_call',
  call_id: callId,
  name,
  arguments: args,
  status: 'completed',
});
const output = (id: string, callId: string, value: unknown): Item => ({
  id,
  type: 'function_call_output',
  call_id: callId,
  output: value,
  status: 'completed',
});
const fileSearch = (id: string): Item => ({
  id,
  type: 'file_search_call',
  status: 'completed',
  queries: ['price'],
  results: [
    {
      file_id: 'file-kb',
      filename: 'pricing.md',
      score: 0.9,
      text: 'Pro costs 10 USD a month.',
      attributes: { title: 'Pricing', url: 'https://example.com/pricing' },
    },
  ],
});
const reasoning = (id: string): Item => ({
  id,
  type: 'reasoning',
  summary: [],
  encrypted_content: 'gAAAA-encrypted',
});

/** A stored item as the Conversations API lists it after askdare appended it. */
function listed(item: StoredItem): Item {
  if (item.type !== 'message') throw new Error(`no ${item.type} items here`);
  const [part] = item.parts;
  return message(item.id, item.role, part?.type === 'text' ? part.text : '');
}

describe('exporting an OpenAI conversation (ADR-0051)', () => {
  it('cites sources that a search on an earlier page returned', async () => {
    serve(
      'conv_pages',
      [
        message('msg_q1', 'user', 'What does Pro cost?'),
        fileSearch('fs_1'),
        message('msg_a1', 'assistant', 'Pro costs 10 USD a month.', [
          { type: 'file_citation', file_id: 'file-kb', filename: 'pricing.md', index: 25 },
        ]),
        message('msg_q2', 'user', 'And my order?'),
        fileSearch('fs_2'),
        call('fc_1', 'call_1'),
        output('fco_1', 'call_1', '{"status":"shipped"}'),
        message('msg_a2', 'assistant', 'It shipped.'),
      ],
      { pageSize: 1 },
    );
    const { conversation } = await found('conv_pages');
    const byId = new Map(conversation.items.map((item) => [item.id, item]));
    const pricing = { title: 'Pricing', url: 'https://example.com/pricing' };
    // The annotation's file, titled from the search one page older.
    expect(byId.get('msg_a1')).toMatchObject({
      parts: [{ type: 'text', text: 'Pro costs 10 USD a month.', citations: [pricing] }],
    });
    // The answer after a tool call, which read the turn's earlier search.
    expect(byId.get('msg_a2')).toMatchObject({
      parts: [{ type: 'text', text: 'It shipped.', citations: [pricing] }],
    });
  });

  describe("citations of the bot's own index", () => {
    const cited = 'k0123456789ab';
    const indexOnly = 'k111111111111';
    const nowhere = 'k999999999999';
    const items = (searchOutput: unknown): Item[] => [
      message('msg_q', 'user', 'What does Pro cost?'),
      call('fc_search', 'call_search', 'search_knowledge', '{"query":"pro price"}'),
      output('fco_search', 'call_search', searchOutput),
      message(
        'msg_a',
        'assistant',
        `Pro costs 10 USD [${cited}]. Yearly saves 20% [${indexOnly}]. Made up [${nowhere}].`,
      ),
    ];
    const stored = knowledgeOutput([
      {
        sourceId: cited,
        path: 'pricing.md',
        title: 'Pricing (as searched)',
        url: undefined,
        section: 'Plans',
        text: 'Pro costs 10 USD a month.',
      },
    ]).output;
    const passage = (sourceId: string, title: string, url: string): Passage => ({
      sourceId,
      path: 'pricing.md',
      title,
      url,
      section: undefined,
      text: 'The passage now.',
    });
    const unused = (): Promise<never> => Promise.reject(new Error('not used'));
    const index = (passages: readonly Passage[], asked: string[] = []): KnowledgeIndex => ({
      sync: unused,
      search: unused,
      clear: unused,
      diagnose: unused,
      passage: async (sourceId) => {
        asked.push(sourceId);
        return passages.find((each) => each.sourceId === sourceId);
      },
    });
    const answer = (conversation: ImportedConversation): StoredItem | undefined =>
      conversation.items.find((item) => item.id === 'msg_a');

    it('takes the title from the stored search output and the link from the index', async () => {
      serve('conv_index', items(stored));
      const asked: string[] = [];
      const { conversation } = await found('conv_index', {
        index: index(
          [
            passage(cited, 'Pricing (renamed since)', 'https://example.com/pricing'),
            passage(indexOnly, 'Billing', 'https://example.com/billing'),
          ],
          asked,
        ),
      });
      expect(answer(conversation)).toMatchObject({
        parts: [
          {
            type: 'text',
            // The markers stay in the text, as a live turn stores them.
            text: expect.stringContaining(`[${cited}]`),
            citations: [
              {
                title: 'Pricing (as searched)',
                url: 'https://example.com/pricing',
                sourceId: cited,
              },
              { title: 'Billing', url: 'https://example.com/billing', sourceId: indexOnly },
            ],
          },
        ],
      });
      expect([...asked].sort()).toEqual([cited, indexOnly, nowhere].sort());
    });

    it('keeps a title and the source ID, with no link, without an index', async () => {
      serve('conv_no_index', items(stored));
      const { conversation } = await found('conv_no_index');
      const part = answer(conversation);
      expect(part?.type === 'message' && part.parts).toEqual([
        {
          type: 'text',
          text: expect.stringContaining(`[${nowhere}]`),
          citations: [{ title: 'Pricing (as searched)', sourceId: cited }],
        },
      ]);
    });

    it('ignores search output that is not the JSON it should be', async () => {
      for (const malformed of [
        '{"untrusted_tool_result":',
        '{"untrusted_tool_result":"x"}',
        '[1]',
      ]) {
        serve('conv_malformed', items(malformed));
        const { conversation, leftOut } = await found('conv_malformed');
        const part = answer(conversation);
        expect(part?.type === 'message' && part.parts[0]).toEqual({
          type: 'text',
          text: expect.stringContaining(`[${cited}]`),
        });
        // The output itself is copied as it was.
        expect(conversation.items.find((item) => item.id === 'fco_search')).toMatchObject({
          type: 'call_output',
          output: malformed,
        });
        expect(leftOut).toBe(0);
      }
    });
  });

  it('copies every note askdare writes, byte for byte and in order', async () => {
    const at = Date.UTC(2026, 11, 20, 10, 30);
    const notes: StoredItem[] = [
      {
        id: 'msg_hi',
        type: 'message',
        role: 'user',
        parts: [{ type: 'text', text: 'Hi' }],
      },
      ...settledAnswerItems({ action: 'allowed' }),
      ...settledAnswerItems({ action: 'withheld' }),
      ...settledAnswerItems({ action: 'replaced', text: 'A safer answer: "quoted" — ✓' }),
      blockedNote(),
      declinedNote(false),
      declinedNote(true),
      handoffNote('requested', 'call_form'),
      handoffNote('sent'),
      liveStateNote('waiting', at, 'C0123:1700000000.000100'),
      liveStateNote('live', at + 1, 'C0123:1700000000.000100'),
      ...personItems('Hello, Anna here.', at + 2, 'Anna', 'https://example.com/anna.png'),
      ...visitorItems('Thanks!\nSecond line.', at + 3),
      liveStateNote('ended', at + 4, 'C0123:1700000000.000100'),
      formShownNote('contact', 'call_form', 'handoff', 'pt-BR'),
      formSentNote('contact', 'call_form'),
      formValuesItem([
        ['Email', 'visitor@example.com'],
        ['Note', 'Ünïcode, tabs\tand "quotes"'],
      ]),
    ];
    serve('conv_notes', notes.map(listed), { pageSize: 4 });
    const { conversation, leftOut } = await found('conv_notes');
    expect(conversation.items).toEqual(notes);
    expect(leftOut).toBe(0);
  });

  it('keeps the bot and owner, and gives a conversation from 0.5 the owner its visitor had', async () => {
    serve('conv_old', [message('msg_q', 'user', 'Hi')], {
      metadata: { askdare_bot: 'support', askdare_visitor: 'v_0123' },
    });
    const before = Date.now();
    const { conversation } = await found('conv_old');
    expect(conversation).toMatchObject({
      id: 'conv_old',
      botId: 'support',
      owner: 'visitor:v_0123',
      createdAt: CREATED * 1000,
    });
    // OpenAI reports no last activity: the time of the export, which callers may replace.
    expect(conversation.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it('answers not_found for a conversation that is gone, whether retrieved or listed', async () => {
    const gone = () =>
      HttpResponse.json(
        {
          error: {
            message: "Conversation with id 'conv_gone' not found.",
            type: 'invalid_request_error',
          },
        },
        { status: 404 },
      );
    server.use(http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_gone`, gone));
    expect(await exported('conv_gone')).toEqual({ outcome: 'not_found' });

    serve('conv_deleted_meanwhile', [message('msg_q', 'user', 'Hi')]);
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_deleted_meanwhile/items`, gone),
    );
    expect(await exported('conv_deleted_meanwhile')).toEqual({ outcome: 'not_found' });
  });

  it("answers not_askdare for a conversation without askdare's bot, and reads no items", async () => {
    const requests = serve('conv_other_app', [message('msg_q', 'user', 'Hi')], {
      metadata: { askdare_owner: 'visitor:v_x', app: 'something else' },
    });
    expect(await exported('conv_other_app')).toEqual({ outcome: 'not_askdare' });
    expect(requests).toEqual(['retrieve']);
  });

  it('leaves out reasoning without counting it', async () => {
    serve('conv_reasoning', [
      message('msg_q', 'user', 'Hi'),
      reasoning('rs_1'),
      message('msg_a', 'assistant', 'Hello!'),
    ]);
    const { conversation, leftOut } = await found('conv_reasoning');
    expect(conversation.items.map((item) => item.id)).toEqual(['msg_q', 'msg_a']);
    expect(leftOut).toBe(0);
  });

  it('refuses a conversation with a compaction item', async () => {
    serve('conv_compacted', [
      message('msg_q', 'user', 'Hi'),
      { id: 'cmp_1', type: 'compaction', encrypted_content: 'gAAAA-summary' },
      message('msg_a', 'assistant', 'Hello!'),
    ]);
    expect(await exported('conv_compacted')).toEqual({ outcome: 'refused' });
  });

  it('closes a call left without output, under the same ID on every export', async () => {
    serve('conv_open', [
      message('msg_q', 'user', 'Where is my order?'),
      call('fc_open', 'call_open'),
      message('msg_q2', 'user', 'Hello?'),
      call('fc_done', 'call_done'),
      output('fco_done', 'call_done', '"shipped"'),
    ]);
    const first = await found('conv_open');
    const second = await found('conv_open');
    expect(first.conversation.items).toEqual([
      expect.objectContaining({ id: 'msg_q' }),
      expect.objectContaining({ id: 'fc_open', type: 'call', callId: 'call_open' }),
      {
        id: 'fc_open_interrupted',
        type: 'call_output',
        callId: 'call_open',
        output: JSON.stringify({ error: 'The previous request was interrupted.' }),
      },
      expect.objectContaining({ id: 'msg_q2' }),
      expect.objectContaining({ id: 'fc_done' }),
      { id: 'fco_done', type: 'call_output', callId: 'call_done', output: '"shipped"' },
    ]);
    expect(second.conversation.items).toEqual(first.conversation.items);
  });

  it('leaves out and counts unknown items, other roles, outputs that are not text and items without an ID', async () => {
    serve('conv_unknown', [
      message('msg_q', 'user', 'Draw a cat'),
      { id: 'ig_1', type: 'image_generation_call', status: 'completed', result: 'iVBOR' },
      { id: 'new_1', type: 'a_type_from_a_later_sdk', payload: 1 },
      message('msg_sys', 'system', 'An old system message.'),
      call('fc_1', 'call_1'),
      output('fco_1', 'call_1', [{ type: 'input_text', text: 'not a string' }]),
      {
        type: 'message',
        role: 'user',
        status: 'completed',
        content: [{ type: 'input_text', text: 'no ID' }],
      },
      message('msg_a', 'assistant', 'Here it is.'),
    ]);
    const { conversation, leftOut } = await found('conv_unknown');
    expect(leftOut).toBe(5);
    expect(conversation.items.map((item) => item.id)).toEqual([
      'msg_q',
      'fc_1',
      // The output that couldn't be copied leaves the call open, so it is closed.
      'fc_1_interrupted',
      'msg_a',
    ]);
  });

  it("leaves out and counts a search call the SDK can't replay", async () => {
    const replay = vi.mocked(toResponseInputItem);
    const real = replay.getMockImplementation();
    replay.mockImplementation((item) => {
      const { id } = item as { readonly id?: string };
      if (id === 'fs_null') return null;
      if (id === 'ws_throws') throw new TypeError('Unsupported item.');
      if (id === 'ws_undefined') return undefined as unknown as null;
      return real ? real(item) : null;
    });
    try {
      serve('conv_unreplayable', [
        message('msg_q', 'user', 'Search for me'),
        fileSearch('fs_null'),
        {
          id: 'ws_throws',
          type: 'web_search_call',
          status: 'completed',
          action: { type: 'search', query: 'x' },
        },
        {
          id: 'ws_undefined',
          type: 'web_search_call',
          status: 'completed',
          action: { type: 'search', query: 'y' },
        },
        fileSearch('fs_kept'),
        message('msg_a', 'assistant', 'Found it.'),
      ]);
      const { conversation, leftOut } = await found('conv_unreplayable');
      expect(leftOut).toBe(3);
      expect(conversation.items.map((item) => item.id)).toEqual(['msg_q', 'fs_kept', 'msg_a']);
    } finally {
      if (real) replay.mockImplementation(real);
    }
  });

  it('keeps search calls as native OpenAI items, as live turns store them', async () => {
    const webSearch: Item = {
      id: 'ws_1',
      type: 'web_search_call',
      status: 'completed',
      action: { type: 'search', query: 'askdare' },
    };
    serve('conv_searches', [
      message('msg_q', 'user', 'Search for me'),
      fileSearch('fs_1'),
      webSearch,
      message('msg_a', 'assistant', 'Found it.'),
    ]);
    const { conversation, leftOut } = await found('conv_searches');
    expect(leftOut).toBe(0);
    expect(conversation.items[1]).toEqual({
      id: 'fs_1',
      type: 'native',
      provider: 'openai',
      data: expect.objectContaining({ type: 'file_search_call', id: 'fs_1', queries: ['price'] }),
    });
    expect(conversation.items[2]).toEqual({
      id: 'ws_1',
      type: 'native',
      provider: 'openai',
      data: expect.objectContaining({ type: 'web_search_call', id: 'ws_1' }),
    });
  });

  it('closes open calls with the text the turn loop writes for an interrupted request', async () => {
    const source = await readFile(new URL('./turn-port.ts', import.meta.url), 'utf8');
    const expression = "JSON.stringify({ error: 'The previous request was interrupted.' })";
    expect(source).toContain(expression);
    expect(INTERRUPTED_OUTPUT).toBe(
      JSON.stringify({ error: 'The previous request was interrupted.' }),
    );
  });
});
