import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { itemHistory } from '../conversations/history';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import type { CitedSource, ModelGateway, SearchedSource, TurnRequest } from '../gateway';
import { knowledgeDocument } from '../knowledge/document';
import { fakeEmbedder } from '../knowledge/fake-embedder';
import { memoryKnowledgeIndex, memoryKnowledgeStore } from '../knowledge/memory-index';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import { createOpenAIGateway } from './gateway';
import { testConversations } from './testing/conversations';
import { type FixtureEvent, OPENAI_TEST_BASE_URL, sseStream, textTurnEvents } from './testing/msw';

/**
 * A turn that searches the knowledge and calls another tool (an MCP tool, say) in one step, then
 * answers in the next. Found live on the site's docs bot with DeepWiki (PR #299): OpenAI annotates
 * only an answer written in the response that ran `file_search`, so such answers came without
 * citations. askdare keeps the sources of every step of a turn: the answer step's annotations
 * become citations, and an answer step without any shows the files the earlier searches returned
 * (0.8.x-p5), live and after a reload.
 */
const server = setupServer();
let gateway: ModelGateway;
let bodies: Record<string, unknown>[] = [];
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
  bodies = [];
});
afterAll(() => server.close());

/** Answers each `POST /responses` with the next stream, in order, and records the bodies. */
function serve(...responses: (readonly FixtureEvent[])[]): void {
  const queue = [...responses];
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      const next = queue.shift();
      if (next === undefined) throw new Error('No response left to serve.');
      return new HttpResponse(sseStream(next), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }),
  );
}

/** A tool standing in for DeepWiki's `ask_wiki_question` (it runs in askdare, as `mcpTools` do). */
const askCode = defineTool({
  name: 'ask_code',
  description: "Answers a question about the library's source.",
  input: z.object({ question: z.string() }),
  execute: () => ({ answer: 'The handbook is synced by a script.' }),
});

type Mode = 'conversation' | 'stateless';
interface Where {
  readonly conversationId: string;
  readonly conversations: ConversationStore;
}

async function where(mode: Mode): Promise<Where> {
  if (mode === 'conversation') {
    return { conversationId: 'conv_recorded', conversations: conversations.store };
  }
  const store = memoryConversations();
  const conversationId = await store.create({ botId: 'docs', owner: 'visitor:test' });
  return { conversationId, conversations: store };
}

async function turn(bot: ReturnType<typeof createBot>, at: Where, extra?: Partial<TurnRequest>) {
  const events: ProtocolEvent[] = [];
  await gateway.runTurn({
    bot,
    ...at,
    text: 'What is the office dog called, and how is the handbook synced?',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    ...extra,
  });
  return {
    text: events.flatMap((event) => (event.type === 'text.delta' ? [event.delta] : [])).join(''),
    citations: events.flatMap((event) =>
      event.type === 'citation' ? [{ index: event.index, title: event.title, url: event.url }] : [],
    ),
  };
}

describe('file_search, then another tool, then the answer', () => {
  /** The `file_search` turn recorded in spike S1, as `data:` objects in order. */
  const recorded = readFileSync(
    new URL('./testing/fixtures/file-search.sse', import.meta.url),
    'utf8',
  )
    .split('\n\n')
    .filter((block) => block.includes('data: '))
    .map((block) => {
      const data = JSON.parse(block.slice(block.indexOf('data: ') + 'data: '.length)) as Record<
        string,
        unknown
      >;
      delete data['sequence_number'];
      return data as FixtureEvent;
    });
  const searchDone = recorded.findIndex(
    (event) =>
      event.type === 'response.output_item.done' &&
      (event['item'] as { type: string }).type === 'file_search_call',
  );
  const completed = recorded.at(-1) as FixtureEvent & { response: Record<string, unknown> };
  const output = completed.response['output'] as Record<string, unknown>[];
  /** The recorded search, with the attributes `askdare kb sync` stores. */
  const search = {
    ...(output[0] as { results: Record<string, unknown>[] }),
    results: (output[0] as { results: Record<string, unknown>[] }).results.map((result) => ({
      ...result,
      attributes: { title: 'Team handbook', url: 'https://example.test/handbook' },
    })),
  };
  const call = {
    id: 'fc_code',
    type: 'function_call',
    status: 'completed',
    call_id: 'call_code',
    name: 'ask_code',
    arguments: JSON.stringify({ question: 'How is the handbook synced?' }),
  };

  /** Step 1: the recorded search, then a call of the other tool in the same response. */
  const searchAndCall: FixtureEvent[] = [
    ...recorded.slice(0, searchDone),
    { ...recorded[searchDone], item: search } as FixtureEvent,
    { type: 'response.output_item.done', output_index: 1, item: call },
    { ...completed, response: { ...completed.response, output: [search, call] } },
  ];

  /** Step 2: the recorded answer, with its file citation, or without, as OpenAI sent it live. */
  const answer = (annotated: boolean): FixtureEvent[] => {
    const strip = (item: Record<string, unknown>): Record<string, unknown> =>
      annotated
        ? item
        : {
            ...item,
            content: (item['content'] as Record<string, unknown>[]).map((part) => ({
              ...part,
              annotations: [],
            })),
          };
    return [
      ...recorded.slice(0, 2),
      ...recorded
        .slice(searchDone + 1, -1)
        .filter((event) => annotated || event.type !== 'response.output_text.annotation.added')
        .map((event) => {
          const moved = { ...event, ...('output_index' in event ? { output_index: 0 } : {}) };
          return event.type === 'response.output_item.done' ||
            event.type === 'response.output_item.added'
            ? { ...moved, item: strip(event['item'] as Record<string, unknown>) }
            : moved;
        }),
      { ...completed, response: { ...completed.response, output: [strip(output[1] ?? {})] } },
    ];
  };

  const docsBot = createBot({
    id: 'docs',
    model: 'gpt-6.1-terra',
    instructions: 'Search the docs first and cite them.',
    knowledge: { vectorStoreId: 'vs_docs' },
    tools: [askCode],
  });

  describe.each<Mode>(['conversation', 'stateless'])('%s', (mode) => {
    it("cites the earlier step's search when the answer step carries the annotation", async () => {
      serve(searchAndCall, answer(true));
      const { text, citations } = await turn(docsBot, await where(mode));

      expect(bodies).toHaveLength(2);
      expect(text).toContain('Pixel');
      // The title and link come from step 1's results: askdare keeps them for the whole turn.
      expect(citations).toEqual([
        { index: 1, title: 'Team handbook', url: 'https://example.test/handbook' },
      ]);
    });

    it("shows the earlier step's files under an answer step without annotations", async () => {
      // What the docs bot got live: the step that searched called a tool, and the answer step's
      // text came with `annotations: []`. The files the search returned are what it read.
      serve(searchAndCall, answer(false));
      const { text, citations } = await turn(docsBot, await where(mode));

      expect(text).toContain('Pixel');
      expect(citations).toEqual([
        { index: 1, title: 'Team handbook', url: 'https://example.test/handbook' },
      ]);
    });

    it('never tells the eval observer that the answer cited the files it only read', async () => {
      const searched: SearchedSource[] = [];
      const cited: CitedSource[] = [];
      serve(searchAndCall, answer(false));
      await turn(docsBot, await where(mode), {
        observe: {
          searched: (source) => searched.push(source),
          cited: (citation) => cited.push(citation),
          dropped: () => undefined,
        },
      });

      expect(searched).toHaveLength(1);
      expect(cited).toEqual([]);
    });

    it('adds nothing to an answer whose own step searched', async () => {
      // There, missing annotations mean the model cited nothing.
      // The recorded turn: one response that searched and answered, without its annotation.
      const strip = (item: Record<string, unknown>): Record<string, unknown> =>
        item['type'] === 'message'
          ? {
              ...item,
              content: (item['content'] as Record<string, unknown>[]).map((part) => ({
                ...part,
                annotations: [],
              })),
            }
          : item;
      serve(
        recorded
          .filter((event) => event.type !== 'response.output_text.annotation.added')
          .map((event) =>
            event === completed
              ? { ...completed, response: { ...completed.response, output: output.map(strip) } }
              : 'item' in event
                ? { ...event, item: strip(event['item'] as Record<string, unknown>) }
                : event,
          ),
      );
      const { text, citations } = await turn(docsBot, await where(mode));

      expect(bodies).toHaveLength(1);
      expect(text).toContain('Pixel');
      expect(citations).toEqual([]);
    });
  });

  it('item store: stores the files with the answer, and history shows the same sources', async () => {
    const at = await where('stateless');
    serve(searchAndCall, answer(false));
    const live = await turn(docsBot, at);

    const { items } = await at.conversations.page(at.conversationId);
    const stored = items.at(-1) as Extract<StoredItem, { type: 'message' }>;
    expect(stored.parts).toEqual([
      expect.objectContaining({
        type: 'text',
        citations: [{ title: 'Team handbook', url: 'https://example.test/handbook' }],
      }),
    ]);
    const { messages } = await itemHistory(at.conversations)(at.conversationId, {});
    expect(messages.at(-1)?.citations).toEqual(live.citations);
  });

  it('OpenAI conversations: history rebuilds the sources from the stored search', async () => {
    serve(searchAndCall, answer(false));
    const live = await turn(docsBot, await where('conversation'));
    const message = output[1] as { id: string; content: Record<string, unknown>[] };
    const oldestFirst = [
      {
        id: 'msg_visitor',
        type: 'message',
        role: 'user',
        status: 'completed',
        content: [{ type: 'input_text', text: 'What is the office dog called?' }],
      },
      search,
      call,
      { id: 'fco_code', type: 'function_call_output', call_id: 'call_code', output: '{}' },
      { ...message, content: message.content.map((part) => ({ ...part, annotations: [] })) },
    ];
    server.use(
      http.get(`${OPENAI_TEST_BASE_URL}/conversations/conv_recorded/items`, () =>
        HttpResponse.json({
          object: 'list',
          data: oldestFirst.toReversed(),
          first_id: message.id,
          last_id: 'msg_visitor',
          has_more: false,
        }),
      ),
    );
    const messages = await conversations.listMessages('conv_recorded');

    expect(messages.at(-1)?.citations).toEqual(live.citations);
    expect(messages.at(-1)?.citations).toEqual([
      { index: 1, title: 'Team handbook', url: 'https://example.test/handbook' },
    ]);
  });
});

describe('search_knowledge, then another tool, then the answer', () => {
  const text = '# Office\n\nThe office dog is called Pixel. Pixel visits on Fridays.';
  const handbook = knowledgeDocument({
    path: 'handbook.md',
    sha256: createHash('sha256').update(text).digest('hex'),
    title: 'Team handbook',
    url: 'https://example.test/handbook',
    text,
  });
  const PIXEL = handbook.chunks[0]?.sourceId ?? '';

  async function ownIndexBot(): Promise<ReturnType<typeof createBot>> {
    const index = memoryKnowledgeIndex({
      embedder: fakeEmbedder(),
      indexId: 'docs',
      store: memoryKnowledgeStore(),
    });
    await index.sync([handbook]);
    return createBot({
      id: 'docs',
      model: 'gpt-6.1-terra',
      instructions: 'Search the docs first and cite them.',
      knowledge: { index },
      tools: [askCode],
    } as BotDefinition);
  }

  const calls = (...items: { name: string; callId: string; arguments: unknown }[]) => [
    { type: 'response.created', response: { id: 'resp_calls', status: 'in_progress' } },
    ...items.map((item, index) => ({
      type: 'response.output_item.done',
      output_index: index,
      item: {
        id: `fc_${item.callId}`,
        type: 'function_call',
        status: 'completed',
        call_id: item.callId,
        name: item.name,
        arguments: JSON.stringify(item.arguments),
      },
    })),
    {
      type: 'response.completed',
      response: {
        id: 'resp_calls',
        object: 'response',
        status: 'completed',
        output: [],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  ];
  const searchCall = { name: SEARCH_KNOWLEDGE, callId: 'call_search', arguments: { query: 'dog' } };
  const codeCall = {
    name: 'ask_code',
    callId: 'call_code',
    arguments: { question: 'How is the handbook synced?' },
  };

  describe.each<Mode>(['conversation', 'stateless'])('%s', (mode) => {
    it('cites a passage searched in the same step as the other call', async () => {
      serve(calls(searchCall, codeCall), textTurnEvents([`The dog is Pixel [${PIXEL}].`]));
      const { text: answer, citations } = await turn(await ownIndexBot(), await where(mode));

      expect(answer).toBe('The dog is Pixel [1].');
      expect(citations).toEqual([
        { index: 1, title: 'Team handbook', url: 'https://example.test/handbook' },
      ]);
    });

    it('cites a passage searched two steps before the answer', async () => {
      serve(calls(searchCall), calls(codeCall), textTurnEvents([`Pixel [${PIXEL}].`]));
      const { text: answer, citations } = await turn(await ownIndexBot(), await where(mode));

      expect(bodies).toHaveLength(3);
      expect(answer).toBe('Pixel [1].');
      expect(citations).toEqual([
        { index: 1, title: 'Team handbook', url: 'https://example.test/handbook' },
      ]);
    });
  });
});
