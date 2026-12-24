import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, createBot } from '../bot/define-bot';
import { checkHostedTools, WEB_SEARCH } from '../bot/web-search';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import type {
  ModelGateway,
  StepRecord,
  ToolCallRecord,
  TurnRequest,
  TurnWebSearch,
} from '../gateway';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import type { ProtocolEvent } from '../protocol/events';
import { defineTool } from '../tools/define-tool';
import { WEB_FALLBACK_RULE, WEB_SEARCH_RULE } from '../turn/instructions';
import { webSearchCheck } from './diagnose';
import { createOpenAIGateway } from './gateway';
import { type FixtureEvent, OPENAI_TEST_BASE_URL, sseStream, textTurnEvents } from './testing/msw';

/**
 * Web search (ADR-0038, decision 3): off by default; with `when: 'fallback'` offered only after the
 * bot's own index found nothing, with the tool list the same on every step; bounded per response,
 * per turn and per day; its citations shown as links, its queries kept on the server.
 */
const server = setupServer();
let gateway: ModelGateway;
let bodies: Record<string, unknown>[];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({
    apiKey: 'sk-test',
    baseURL: OPENAI_TEST_BASE_URL,
    maxRetries: 0,
  });
});
beforeEach(() => {
  bodies = [];
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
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

const QUERY = 'is the A4 motorway closed today near Katowice';
const PAGE = 'https://roads.example.gov.pl/a4?utm_source=openai';

const completed = (id: string, searches: number, output: unknown[] = []): FixtureEvent => ({
  type: 'response.completed',
  response: {
    id,
    object: 'response',
    status: 'completed',
    output,
    usage: { input_tokens: 9_000, output_tokens: 40 },
    tool_usage: { web_search: { num_requests: searches } },
  },
});

/** A web search call item, as the API streams it (web search guide, "Output and citations"). */
const searchItem = (id: string, status: string): Record<string, unknown> => ({
  id,
  type: 'web_search_call',
  status,
  action: { type: 'search', query: QUERY, queries: [QUERY] },
});

/** A step in which the model searches the web once and answers with a `url_citation`. */
function webStep(text = 'The A4 is closed between exits 3 and 4.', url = PAGE): FixtureEvent[] {
  const annotation = {
    type: 'url_citation',
    start_index: 0,
    end_index: text.length,
    url,
    title: 'Road works on the A4',
  };
  const message = {
    id: 'msg_web',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [annotation], logprobs: [] }],
  };
  return [
    { type: 'response.created', response: { id: 'resp_web', status: 'in_progress' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: searchItem('ws_1', 'in_progress'),
    },
    { type: 'response.web_search_call.searching', output_index: 0, item_id: 'ws_1' },
    { type: 'response.output_item.done', output_index: 0, item: searchItem('ws_1', 'completed') },
    {
      type: 'response.output_item.added',
      output_index: 1,
      item: { ...message, status: 'in_progress', content: [] },
    },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_web',
      output_index: 1,
      content_index: 0,
      delta: text,
      logprobs: [],
    },
    {
      type: 'response.output_text.annotation.added',
      item_id: 'msg_web',
      output_index: 1,
      content_index: 0,
      annotation_index: 0,
      annotation,
    },
    { type: 'response.output_item.done', output_index: 1, item: message },
    completed('resp_web', 1, [searchItem('ws_1', 'completed'), message]),
  ];
}

/** A step in which the model only calls `search_knowledge`. */
function knowledgeStep(callId = 'call_kb'): FixtureEvent[] {
  return [
    { type: 'response.created', response: { id: 'resp_kb', status: 'in_progress' } },
    {
      type: 'response.output_item.done',
      output_index: 0,
      item: {
        id: 'fc_kb',
        type: 'function_call',
        status: 'completed',
        call_id: callId,
        name: SEARCH_KNOWLEDGE,
        arguments: JSON.stringify({ query: 'A4 closed' }),
      },
    },
    completed('resp_kb', 0),
  ];
}

/** An own index that finds the given passages for every query. */
function indexOf(passages: readonly Passage[] = []): KnowledgeIndex {
  return {
    search: async () => [...passages],
    passage: async () => undefined,
    diagnose: async () => [],
  } as unknown as KnowledgeIndex;
}

const LOOKUP = defineTool({
  name: 'lookup',
  description: 'Looks something up.',
  input: z.object({}),
  execute: async () => ({ ok: true }),
});

const PASSAGE = {
  sourceId: 'k0123456789ab',
  path: 'roads.md',
  title: 'Roads',
  section: undefined,
  text: 'The A4 is open.',
  url: undefined,
} as unknown as Passage;

function makeBot(definition: Partial<BotDefinition>) {
  return createBot({
    id: 'support',
    model: 'gpt-6.1-terra',
    instructions: 'Be brief.',
    ...definition,
  } as BotDefinition);
}

async function turn(overrides: Partial<TurnRequest> & Pick<TurnRequest, 'bot'>) {
  const store: ConversationStore = memoryConversations();
  const conversationId = await store.create({ botId: 'support', owner: 'visitor:test' });
  const events: ProtocolEvent[] = [];
  const steps: StepRecord[] = [];
  const tools: ToolCallRecord[] = [];
  const result = await gateway.runTurn({
    conversationId,
    conversations: store,
    text: 'Is the A4 closed today?',
    context: { locale: 'en' },
    safetyIdentifier: 'a'.repeat(64),
    visitorId: `v_${'0f'.repeat(16)}`,
    messageId: 'msg_r',
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    onStep: (step) => steps.push(step),
    onToolCall: (call) => tools.push(call),
    ...overrides,
  });
  return { result, events, steps, tools, store, conversationId };
}

/** The tool types and names a request allows, or `auto`/`none`. */
function allowed(body: Record<string, unknown> | undefined): unknown {
  const choice = body?.['tool_choice'];
  if (typeof choice === 'string') return choice;
  return (choice as { tools: { type: string; name?: string }[] }).tools.map(
    (tool) => tool.name ?? tool.type,
  );
}

/** Daily counters that allow `left` searches and record what is counted. */
function counters(left: number): TurnWebSearch & { counted: number[] } {
  const counted: number[] = [];
  return {
    counted,
    left: async () => left - counted.reduce((sum, count) => sum + count, 0),
    count: async (searches) => {
      counted.push(searches);
    },
  };
}

describe('web search', () => {
  it('is off by default: no tool, no rule, no max_tool_calls', async () => {
    serve(textTurnEvents(['Hello.']));
    await turn({ bot: makeBot({ knowledge: { index: indexOf() } }) });
    const tools = bodies[0]?.['tools'] as { type: string }[];
    expect(tools.map((tool) => tool.type)).not.toContain(WEB_SEARCH);
    expect(bodies[0]).not.toHaveProperty('max_tool_calls');
    expect(String(bodies[0]?.['instructions'])).not.toContain(WEB_SEARCH_RULE);
  });

  it('sends the hosted tool with the bot settings, never web_search_preview', async () => {
    serve(textTurnEvents(['Hello.']));
    const bot = makeBot({
      webSearch: {
        when: 'always',
        allowedDomains: ['GOV.pl', 'example.com'],
        contextSize: 'low',
        liveAccess: false,
        country: 'pl',
      },
    });
    await turn({ bot });
    expect(bodies[0]?.['tools']).toEqual([
      {
        type: 'web_search',
        filters: { allowed_domains: ['gov.pl', 'example.com'] },
        search_context_size: 'low',
        user_location: { type: 'approximate', country: 'PL' },
        external_web_access: false,
      },
    ]);
    expect(JSON.stringify(bodies[0])).not.toContain('web_search_preview');
    expect(bodies[0]?.['tool_choice']).toBe('auto');
    expect(bodies[0]?.['max_tool_calls']).toBe(2);
    const instructions = String(bodies[0]?.['instructions']);
    expect(instructions).toContain(WEB_SEARCH_RULE);
    expect(instructions).not.toContain(WEB_FALLBACK_RULE);
  });

  it('with an own index, offers web_search only after search_knowledge found nothing', async () => {
    serve(knowledgeStep(), webStep());
    const bot = makeBot({ knowledge: { index: indexOf() }, webSearch: {} });
    const { events, steps, tools } = await turn({ bot });

    expect(bodies).toHaveLength(2);
    // The same tool list on every step, so the prompt cache holds.
    expect(bodies[1]?.['tools']).toEqual(bodies[0]?.['tools']);
    expect(bodies[1]?.['instructions']).toBe(bodies[0]?.['instructions']);
    expect(allowed(bodies[0])).toEqual([SEARCH_KNOWLEDGE]);
    expect(bodies[0]).not.toHaveProperty('max_tool_calls');
    // Everything is allowed now, which is `auto`.
    expect(allowed(bodies[1])).toBe('auto');
    expect(bodies[1]?.['max_tool_calls']).toBe(2);
    expect(String(bodies[0]?.['instructions'])).toContain(WEB_FALLBACK_RULE);

    expect(events.filter((event) => event.type === 'citation')).toEqual([
      { type: 'citation', messageId: 'msg_r', index: 1, title: 'Road works on the A4', url: PAGE },
    ]);
    expect(
      events.flatMap((event) =>
        event.type === 'tool.status' ? [[event.name, event.callId, event.state]] : [],
      ),
    ).toEqual([
      [SEARCH_KNOWLEDGE, 'call_kb', 'running'],
      [SEARCH_KNOWLEDGE, 'call_kb', 'done'],
      [WEB_SEARCH, 'ws_1', 'running'],
      [WEB_SEARCH, 'ws_1', 'done'],
    ]);
    // The queries stay on the server.
    expect(JSON.stringify(events)).not.toContain('Katowice');
    expect(steps.map((step) => step.webSearchCalls ?? 0)).toEqual([0, 1]);
    // The usage report's tools name the search and its outcome, never its query (ADR-0038).
    expect(tools.map(({ name, kind, outcome }) => ({ name, kind, outcome }))).toEqual([
      { name: SEARCH_KNOWLEDGE, kind: 'function', outcome: 'ok' },
      { name: WEB_SEARCH, kind: 'web_search', outcome: 'ok' },
    ]);
    expect(JSON.stringify(tools)).not.toContain('Katowice');
  });

  it('with an own index, never offers web_search when the documents found something', async () => {
    serve(knowledgeStep(), textTurnEvents(['The A4 is open [k0123456789ab].']));
    const bot = makeBot({ knowledge: { index: indexOf([PASSAGE]) }, webSearch: {} });
    await turn({ bot });
    expect(allowed(bodies[1])).toEqual([SEARCH_KNOWLEDGE]);
    expect(bodies[1]).not.toHaveProperty('max_tool_calls');
  });

  it('with a vector store, offers web_search on every step with the rule, plus one call for file_search', async () => {
    serve(webStep());
    const bot = makeBot({
      knowledge: { vectorStoreId: 'vs_test' },
      webSearch: { limits: { perTurn: 3 } },
    });
    await turn({ bot });
    const tools = bodies[0]?.['tools'] as { type: string }[];
    expect(tools.map((tool) => tool.type)).toEqual(['file_search', 'web_search']);
    expect(bodies[0]?.['tool_choice']).toBe('auto');
    expect(bodies[0]?.['max_tool_calls']).toBe(4);
    expect(String(bodies[0]?.['instructions'])).toContain(WEB_FALLBACK_RULE);
  });

  it('keeps web_search on the last step, where only function calls are off', async () => {
    serve(knowledgeStep(), webStep());
    const bot = makeBot({
      knowledge: { index: indexOf() },
      webSearch: {},
      limits: { maxSteps: 2 },
    });
    await turn({ bot });
    expect(allowed(bodies[1])).toEqual([WEB_SEARCH]);
  });

  it('counts each search as it starts, and stops offering it once perTurn is used', async () => {
    const search = counters(10);
    // Each step searches and calls a function, so the turn takes three steps.
    const step = (id: string): FixtureEvent[] => [
      { type: 'response.created', response: { id: `resp_${id}`, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item: searchItem(id, 'in_progress') },
      { type: 'response.output_item.done', output_index: 0, item: searchItem(id, 'completed') },
      {
        type: 'response.output_item.done',
        output_index: 1,
        item: {
          id: `fc_${id}`,
          type: 'function_call',
          status: 'completed',
          call_id: `call_${id}`,
          name: 'lookup',
          arguments: '{}',
        },
      },
      completed(`resp_${id}`, 1),
    ];
    serve(step('a'), step('b'), textTurnEvents(['Done.']));
    const bot = makeBot({ webSearch: { when: 'always' }, tools: [LOOKUP] });
    await turn({ bot, webSearch: search });
    expect(search.counted).toEqual([1, 1]);
    expect(bodies[0]?.['max_tool_calls']).toBe(2);
    expect(bodies[1]?.['max_tool_calls']).toBe(1);
    expect(allowed(bodies[2])).toEqual(['lookup']);
    expect(bodies[2]).not.toHaveProperty('max_tool_calls');
  });

  it('takes web_search out while the daily counters are used up, and fails closed when they fail', async () => {
    serve(textTurnEvents(['No search today.']), textTurnEvents(['Still none.']));
    const bot = makeBot({ webSearch: { when: 'always' } });
    await turn({ bot, webSearch: counters(0) });
    expect(bodies[0]?.['tool_choice']).toBe('none');
    expect(bodies[0]).not.toHaveProperty('max_tool_calls');
    await turn({
      bot,
      webSearch: { left: () => Promise.reject(new Error('store down')), count: async () => {} },
    });
    expect(bodies[1]?.['tool_choice']).toBe('none');
  });

  it('bounds a step by the day: max_tool_calls is what the counters still allow', async () => {
    serve(textTurnEvents(['Hi.']));
    await turn({ bot: makeBot({ webSearch: { when: 'always' } }), webSearch: counters(1) });
    expect(bodies[0]?.['max_tool_calls']).toBe(1);
  });

  it('drops a citation whose link is not http(s)', async () => {
    serve(knowledgeStep(), webStep('Closed.', 'javascript:alert(1)'));
    const bot = makeBot({ knowledge: { index: indexOf() }, webSearch: {} });
    const { events } = await turn({ bot });
    expect(events.filter((event) => event.type === 'citation')).toEqual([]);
  });

  it('stores the search natively in an item store, so a replay sends it back', async () => {
    serve(knowledgeStep(), webStep(), textTurnEvents(['Again.']));
    const bot = makeBot({ knowledge: { index: indexOf() }, webSearch: {} });
    const { store, conversationId } = await turn({ bot });
    const context = await store.context(conversationId, {
      model: { provider: 'openai', family: 'gpt-6.1' },
    });
    const items = context.kind === 'items' ? context.items : [];
    expect(
      items.some((item) => item.type === 'native' && JSON.stringify(item.data).includes('ws_1')),
    ).toBe(true);
    const message = items.find((item) => item.type === 'message' && item.role === 'assistant');
    expect(JSON.stringify(message)).toContain(PAGE);
  });
});

describe('web search setup', () => {
  it('refuses a bot with webSearch on a provider without hosted web search', () => {
    const bot = makeBot({ webSearch: { when: 'always' } });
    expect(() => checkHostedTools([bot], { webSearch: false })).toThrow(
      /Bot "support" turns webSearch on/,
    );
    expect(() => checkHostedTools([bot], { webSearch: true })).not.toThrow();
  });

  it('doctor fails a regional endpoint without hosted tools', () => {
    expect(webSearchCheck('https://jp.api.openai.com/v1')).toMatchObject({ status: 'fail' });
    expect(webSearchCheck('https://AU.api.openai.com/v1')?.title).toContain('Australia');
    expect(webSearchCheck('https://in.api.openai.com/v1')).toBeDefined();
    expect(webSearchCheck('https://eu.api.openai.com/v1')).toBeUndefined();
    expect(webSearchCheck('https://api.openai.com/v1')).toBeUndefined();
    expect(webSearchCheck('not a url')).toBeUndefined();
  });
});
