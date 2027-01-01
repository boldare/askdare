import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { z } from 'zod';
import { type BotDefinition, defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { memoryFiles } from '../files/memory';
import {
  FAKE_USAGE,
  type FakeAdapterOptions,
  type FakeStep,
  scriptedAdapter,
} from '../model/fake-adapter';
import { modelProvider } from '../model/model-provider';
import type { ModelAdapter } from '../model/port';
import { openaiConversations } from '../openai/conversations';
import { pageContextPart } from '../openai/page-context';
import { EVAL_PROTOCOL } from '../protocol/eval';
import type { ProtocolEvent } from '../protocol/events';
import type { ChatUsageReport } from '../server/usage-report';
import { defineTool } from '../tools/define-tool';
import { LAST_STEP_RULE } from '../turn/step-offer';
import {
  accessToken,
  doctor,
  events,
  message,
  pending,
  post,
  SECRET,
  settle,
  tokens,
} from './chat-test-kit';
import {
  type ChatErrorReport,
  type ChatHandlerOptions,
  createChatHandler,
} from './create-chat-handler';

vi.mock('next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

/*
 * A bot on an adapter of its own (ADR-0047, decision 1), through createChatHandler: what is
 * refused at startup, and a turn as a visitor sees it.
 */

const MODEL = 'acme-model';
const MARKER = 'Vt6Hn2Rk8Lw4Qz';

const definition = (id: string, extra: Partial<BotDefinition> = {}) =>
  defineBot({ id, model: MODEL, instructions: 'Be brief.', ...extra } as BotDefinition);

const support = definition('support');

let reports: ChatErrorReport[];
let fetched: MockInstance<typeof fetch>;

beforeEach(() => {
  pending.length = 0;
  reports = [];
  fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No request leaves the test.');
  });
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const acme = (script: readonly FakeStep[] = [], options: FakeAdapterOptions = {}) =>
  scriptedAdapter(script, { id: 'acme', label: 'Acme', ...options });

type Loose = { readonly [K in keyof ChatHandlerOptions]?: ChatHandlerOptions[K] | undefined };

interface Refusal {
  readonly bot?: Partial<BotDefinition>;
  readonly options?: Loose;
  readonly adapter?: FakeAdapterOptions;
  readonly error: RegExp;
}

const refusals: [string, Refusal][] = [
  [
    'knowledge.vectorStoreId',
    { bot: { knowledge: { vectorStoreId: 'vs_1' } }, error: /knowledge\.vectorStoreId/ },
  ],
  ['webSearch', { bot: { webSearch: { when: 'always' } }, error: /webSearch/ }],
  ['moderation', { bot: { moderation: { model: 'omni-moderation' } }, error: /moderation/ }],
  ['voice', { bot: { voice: { model: 'gpt-transcribe' } }, error: /voice/ }],
  [
    'attachments on an adapter that reads no files',
    {
      bot: { attachments: {} },
      options: { files: { store: memoryFiles() } },
      adapter: { inlineFiles: false },
      error: /attachments/,
    },
  ],
  ['limits.compactAt', { bot: { limits: { compactAt: 50_000 } }, error: /limits\.compactAt/ }],
  [
    'a model setting the adapter does not list',
    {
      bot: { model: { id: MODEL, verbosity: 'low' } },
      adapter: { modelSettings: ['model.reasoning.effort'] },
      error: /model\.verbosity/,
    },
  ],
  [
    'a reasoning effort the adapter does not list',
    {
      bot: { model: { id: MODEL, reasoning: { effort: 'minimal' } } },
      adapter: { reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      error: /model\.reasoning\.effort 'minimal'.*'low', 'medium', 'high', 'xhigh' or 'max'/s,
    },
  ],
  ['eval.serviceTier', { options: { eval: { serviceTier: 'flex' } }, error: /eval\.serviceTier/ }],
  [
    'eval.grader on a model without structuredOutputs',
    { options: { eval: { grader: { model: 'acme-grader' } } }, error: /structuredOutputs/ },
  ],
  [
    'eval.grader with a setting the adapter does not list',
    {
      options: { eval: { grader: { model: { id: 'acme-grader', verbosity: 'low' } } } },
      adapter: {
        modelSettings: ['model.reasoning.effort'],
        model: () => ({ replies: 'after', structuredOutputs: true }),
      },
      error: /model\.verbosity/,
    },
  ],
  [
    'a model whose capabilities.model() throws',
    {
      adapter: {
        model: () => {
          throw new Error(`No such model ${MARKER}.`);
        },
      },
      error: /capabilities\.model\(\)/,
    },
  ],
  [
    'a model with no valid replies',
    {
      adapter: { model: () => ({ replies: 'sometimes' }) as never },
      error: /capabilities\.model\(\)/,
    },
  ],
];

/** Refusals that a provider function meets at startup already, as with openai(). */
const startupOnly: [string, Refusal][] = [
  ['no conversations', { options: { conversations: undefined }, error: /conversation store/ }],
  [
    'openaiConversations()',
    { options: { conversations: openaiConversations() }, error: /conversations/ },
  ],
  ['attachments without files', { bot: { attachments: {} }, error: /Bot "support".*attachments/s }],
];

describe('a bot on a single adapter (ADR-0042, decision 4)', () => {
  it.each([...startupOnly, ...refusals])('is refused at startup with %s', (_, refusal) => {
    const create = () =>
      createChatHandler({
        bots: [definition('support', refusal.bot)],
        conversations: memoryConversations(),
        provider: modelProvider(acme([], refusal.adapter)),
        ...refusal.options,
      } as ChatHandlerOptions);
    expect(create).toThrow(TypeError);
    expect(create).toThrow(/Bot "support"/);
    expect(create).toThrow(refusal.error);
    try {
      create();
    } catch (error) {
      expect(String(error)).not.toContain(MARKER);
    }
  });

  it('refuses openaiApiKey beside it', () => {
    expect(() =>
      createChatHandler({
        bots: [support],
        conversations: memoryConversations(),
        provider: modelProvider(acme()),
        openaiApiKey: 'sk-proj-x',
      }),
    ).toThrow(/openaiApiKey and provider/);
  });

  it("grades a case on a model marked structuredOutputs, from the adapter's JSON", async () => {
    const verdict = { id: 'answerLanguage', reasoning: 'It is in English.', pass: true };
    const grades = JSON.stringify({ answerLanguage: verdict });
    const said = (text: string): FakeStep => [
      { type: 'text', delta: text },
      {
        type: 'done',
        stop: 'end',
        items: [{ id: 'm_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text }] }],
        usage: FAKE_USAGE,
        model: `${MODEL}-2026`,
      },
    ];
    const adapter = acme([said('Hello! How can I help?'), said(grades)], {
      model: () => ({ replies: 'after', structuredOutputs: true }),
    });
    const { POST } = createChatHandler({
      bots: [support],
      conversations: memoryConversations(),
      provider: modelProvider(adapter),
      eval: { grader: { model: { id: 'acme-grader', reasoning: { effort: 'low' } } } },
    });
    const token = (await (await tokens()).issueEval()).token;
    const response = await POST(
      post(
        '/eval',
        {
          protocol: EVAL_PROTOCOL,
          bot: 'support',
          language: 'en',
          case: { id: 'greeting/hello', turns: ['Hello'], expect: { answerLanguage: true } },
        },
        { authorization: `Bearer ${token}` },
      ),
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      checks: unknown[];
      grading: { model: string; usage: unknown };
    };
    expect(result.checks).toContainEqual({ check: 'answerLanguage', verdict: 'pass' });
    expect(result.grading).toEqual({ model: `${MODEL}-2026`, usage: FAKE_USAGE });
    const [turn, graded] = adapter.calls;
    expect(turn?.outputSchema).toBeUndefined();
    expect(graded).toMatchObject({
      model: 'acme-grader',
      settings: { reasoningEffort: 'low' },
      tools: [],
      toolChoice: 'none',
      outputSchema: { name: 'grades' },
    });
    expect(graded?.items).toHaveLength(1);
    expect(JSON.stringify(graded?.items)).toContain('Hello! How can I help?');
  });
});

describe('a bot that gets an adapter from a provider function', () => {
  it.each(startupOnly)('is refused at startup with %s, as with openai()', (_, refusal) => {
    expect(() =>
      createChatHandler({
        bots: [definition('support', refusal.bot)],
        conversations: memoryConversations(),
        provider: () => modelProvider(acme([], refusal.adapter)),
        ...refusal.options,
      } as ChatHandlerOptions),
    ).toThrow(TypeError);
  });

  it.each(refusals)(
    'answers bot_unavailable with %s, from its first message',
    async (_, refusal) => {
      const adapter = acme([[{ type: 'text', delta: 'Hi' }]], refusal.adapter);
      const handle = modelProvider(adapter);
      const { POST } = createChatHandler({
        bots: [definition('support', refusal.bot)],
        conversations: memoryConversations(),
        provider: () => handle,
        onError: (report) => void reports.push(report),
        ...refusal.options,
      } as ChatHandlerOptions);
      for (const _turn of [1, 2]) {
        const response = await message(POST, 'support');
        expect(response.status).toBe(503);
      }
      await settle();
      expect(adapter.calls).toHaveLength(0);
      expect(reports).toHaveLength(2);
      for (const report of reports) {
        expect(report.code).toBe('bot_unavailable');
        expect(report.message).toContain('Bot "support"');
        expect(report.message).toMatch(refusal.error);
        expect(report.message).not.toContain(MARKER);
      }
    },
  );
});

it('answers bot_unavailable for a conversation store that keeps conversations at the provider', async () => {
  const items = memoryConversations();
  const store: ConversationStore = {
    ...items,
    name: 'provider-kept',
    create: (owner, signal) => items.create(owner, signal),
    context: async () => ({ kind: 'provider', provider: 'acme-store', ref: 'conv_1', version: 0 }),
  };
  const adapter = acme([[{ type: 'text', delta: 'Hi' }]]);
  const { POST } = createChatHandler({
    bots: [support],
    conversations: store,
    provider: modelProvider(adapter),
    onError: (report) => void reports.push(report),
  });
  const streamed = await events(await message(POST, 'support'));
  await settle();
  expect(streamed).toContainEqual(
    expect.objectContaining({ type: 'error', code: 'bot_unavailable' }),
  );
  expect(reports[0]?.code).toBe('bot_unavailable');
  expect(adapter.calls).toHaveLength(0);
});

describe('a turn on an adapter', () => {
  const execute = vi.fn(({ city }: { city: string }) => ({ city, tempC: 12 }));
  const weather = defineTool({
    name: 'get_weather',
    description: 'Current weather for a city.',
    input: z.object({ city: z.string() }),
    execute,
  });
  const bot = definition('support', {
    tools: [weather],
    widget: { replies: 'suggest' },
    limits: { maxSteps: 2 },
    pageContext: true,
  });
  const script: FakeStep[] = [
    [
      { type: 'reasoning', delta: `Thinking about ${MARKER}.` },
      { type: 'call', callId: 'call_1', name: 'get_weather' },
      {
        type: 'done',
        stop: 'tool_calls',
        items: [
          {
            id: 'c_1',
            type: 'call',
            callId: 'call_1',
            name: 'get_weather',
            arguments: '{"city":"Oslo"}',
          },
          {
            id: 'c_2',
            type: 'call',
            callId: 'call_2',
            name: 'get_weather',
            arguments: '{"city":5}',
          },
          {
            id: 'n_1',
            type: 'native',
            provider: 'acme',
            family: MODEL,
            covers: ['c_1', 'c_2'],
            data: { turn: 1 },
          },
        ],
        usage: FAKE_USAGE,
        model: `${MODEL}-2026`,
      },
    ],
    [
      { type: 'text', delta: 'It is 12 °C ' },
      { type: 'text', delta: 'in Oslo.' },
      {
        type: 'done',
        stop: 'end',
        items: [
          {
            id: 'm_1',
            type: 'message',
            role: 'assistant',
            parts: [{ type: 'text', text: 'It is 12 °C in Oslo.' }],
          },
          {
            id: 'n_2',
            type: 'native',
            provider: 'acme',
            family: MODEL,
            covers: ['m_1'],
            data: { turn: 2 },
          },
        ],
        usage: FAKE_USAGE,
        model: `${MODEL}-2026`,
      },
    ],
  ];

  async function run() {
    execute.mockClear();
    const store = memoryConversations();
    const created = vi.spyOn(store, 'create');
    const usage: ChatUsageReport[] = [];
    const adapter = acme(script);
    const { POST } = createChatHandler({
      bots: [bot],
      conversations: store,
      provider: modelProvider(adapter),
      onUsage: (report) => void usage.push(report),
    });
    const token = await accessToken(POST, 'support');
    const response = await POST(
      post(
        '/messages',
        { botId: 'support', text: 'Weather in Oslo?', context: 'Weather page' },
        { authorization: `Bearer ${token}` },
      ),
    );
    const streamed: ProtocolEvent[] = await events(response);
    await settle();
    const conversationId = await created.mock.results[0]?.value;
    const items: readonly StoredItem[] = (await store.page(String(conversationId))).items;
    return { adapter, streamed, items, usage };
  }

  it('streams the text and only the state of reasoning', async () => {
    const { streamed } = await run();
    expect(streamed.map((event) => (event.type === 'text.delta' ? event.delta : '')).join('')).toBe(
      'It is 12 °C in Oslo.',
    );
    expect(
      streamed.filter((event) => event.type === 'reasoning').map((event) => event.state),
    ).toEqual(['started', 'done']);
    expect(JSON.stringify(streamed)).not.toContain(MARKER);
  });

  it('runs the call whose arguments Zod accepts, and sends its output on the next call', async () => {
    const { adapter } = await run();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toEqual({ city: 'Oslo' });
    const outputs = adapter.calls[1]?.items.filter((item) => item.type === 'call_output');
    expect(outputs?.map((item) => item.type === 'call_output' && item.callId)).toEqual([
      'call_1',
      'call_2',
    ]);
    expect(outputs?.[0]).toMatchObject({ output: expect.stringContaining('12') });
  });

  it('sends every tool on every call, and toolChoice none with the rule only on the last', async () => {
    const { adapter } = await run();
    expect(adapter.calls.map((sent) => sent.tools.map((tool) => tool.name))).toEqual([
      ['get_weather', 'suggest_replies'],
      ['get_weather', 'suggest_replies'],
    ]);
    expect(adapter.calls.map((sent) => [sent.toolChoice, sent.note])).toEqual([
      ['auto', undefined],
      ['none', LAST_STEP_RULE],
    ]);
  });

  it("sends the turn's pseudonym, never the visitor's ID, and the page as OpenAI gets it", async () => {
    const { adapter, usage } = await run();
    const endUsers = adapter.calls.map((sent) => sent.endUser);
    expect(endUsers).toEqual([usage[0]?.visitor, usage[0]?.visitor]);
    expect(endUsers[0]).not.toMatch(/^v_/);
    const page = (pageContextPart('Weather page') as { text: string }).text;
    expect(JSON.stringify(adapter.calls[0]?.items)).toContain(JSON.stringify(page).slice(1, -1));
  });

  it('stores the messages, calls and outputs, with each native item covering its stored items', async () => {
    const { items } = await run();
    expect(items.map((item) => item.type)).toEqual([
      'message',
      'call',
      'call',
      'native',
      'call_output',
      'call_output',
      'message',
      'native',
    ]);
    const [, first, second, callsNative, , , answer, answerNative] = items;
    expect(callsNative).toMatchObject({
      provider: 'acme',
      covers: [first?.id, second?.id],
      data: { turn: 1 },
    });
    expect(answerNative).toMatchObject({
      provider: 'acme',
      covers: [answer?.id],
      data: { turn: 2 },
    });
    expect(answer).toMatchObject({
      role: 'assistant',
      parts: [{ type: 'text', text: 'It is 12 °C in Oslo.' }],
    });
  });

  it("reports the adapter's ID as the provider, with each step", async () => {
    const { usage } = await run();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      provider: 'acme',
      steps: 2,
      model: `${MODEL}-2026`,
      outcome: 'completed',
    });
  });
});

describe('a turn whose call an adapter ran on two models', () => {
  const execute = vi.fn(({ city }: { city: string }) => ({ city, tempC: 12 }));
  const bot = definition('support', {
    tools: [
      defineTool({
        name: 'get_weather',
        description: 'Current weather for a city.',
        input: z.object({ city: z.string() }),
        execute,
      }),
    ],
  });
  const used = (n: number) => ({
    inputTokens: 10 * n,
    cachedInputTokens: n,
    cacheWriteTokens: n,
    outputTokens: 2 * n,
    reasoningTokens: n,
  });
  const answer = (said: string, extra: Record<string, unknown>): FakeStep => [
    { type: 'text', delta: said },
    {
      type: 'done',
      stop: 'end',
      items: [
        { id: 'm_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text: said }] },
      ],
      usage: used(4),
      model: 'acme-answered',
      ...extra,
    },
  ];

  async function usageOf(script: readonly FakeStep[]): Promise<readonly ChatUsageReport[]> {
    execute.mockClear();
    const usage: ChatUsageReport[] = [];
    const { POST } = createChatHandler({
      bots: [bot],
      conversations: memoryConversations(),
      provider: modelProvider(acme(script)),
      onUsage: (report) => void usage.push(report),
    });
    const token = await accessToken(POST, 'support');
    await events(
      await POST(
        post(
          '/messages',
          { botId: 'support', text: 'Weather in Oslo?' },
          { authorization: `Bearer ${token}` },
        ),
      ),
    );
    await settle();
    return usage;
  }

  it("reports each model's part when the first step handed over and the second went to the model that answered", async () => {
    const usage = await usageOf([
      [
        { type: 'call', callId: 'call_1', name: 'get_weather' },
        {
          type: 'done',
          stop: 'tool_calls',
          items: [
            {
              id: 'c_1',
              type: 'call',
              callId: 'call_1',
              name: 'get_weather',
              arguments: '{"city":"Oslo"}',
            },
          ],
          usage: FAKE_USAGE,
          model: 'acme-answered',
          attempts: [
            { model: 'acme-declined', usage: used(1) },
            { model: 'acme-answered', usage: used(2) },
          ],
        },
      ],
      answer('It is 12 °C in Oslo.', {}),
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      model: 'acme-answered',
      steps: 2,
      usage: used(7),
      usageByModel: [
        { model: 'acme-declined', usage: used(1) },
        { model: 'acme-answered', usage: used(6) },
      ],
    });
  });

  it('reports no split for a turn without attempts', async () => {
    const usage = await usageOf([answer('It is 12 °C in Oslo.', {})]);
    expect(usage[0]).toMatchObject({ model: 'acme-answered', usage: used(4) });
    expect(usage[0]).not.toHaveProperty('usageByModel');
  });
});

describe('an adapter that renames itself after modelProvider()', () => {
  /** What the conversation held before the turn: native items of OpenAI and of the adapter. */
  const history: StoredItem[] = [
    { id: 'h_u', type: 'message', role: 'user', parts: [{ type: 'text', text: 'Earlier.' }] },
    { id: 'h_a', type: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Noted.' }] },
    { id: 'h_openai', type: 'native', provider: 'openai', family: MODEL, data: { by: 'openai' } },
    { id: 'h_first', type: 'native', provider: 'acme', family: MODEL, data: { by: 'acme' } },
  ];
  const script: FakeStep[] = [
    [
      { type: 'text', delta: 'Hello ' },
      { type: 'text', delta: 'again!' },
      {
        type: 'done',
        stop: 'end',
        items: [
          {
            id: 'm_1',
            type: 'message',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Hello again!' }],
          },
          {
            id: 'n_first',
            type: 'native',
            provider: 'acme',
            covers: ['m_1'],
            data: { by: 'acme' },
          },
          {
            id: 'n_taken',
            type: 'native',
            provider: 'openai',
            covers: ['m_1'],
            data: { by: 'openai' },
          },
        ],
        usage: FAKE_USAGE,
        model: `${MODEL}-2026`,
      },
    ],
  ];

  it.each(['a single handle', 'a provider function'])(
    'keeps its first ID in what it gets, stores and reports, through %s',
    async (how) => {
      const items = memoryConversations();
      const created: string[] = [];
      const store: ConversationStore = {
        ...items,
        create: async (owner, signal) => {
          const id = await items.create(owner, signal);
          await items.append(id, history);
          created.push(id);
          return id;
        },
      };
      const adapter = acme(script);
      const handle = modelProvider(adapter);
      Object.assign(adapter, { id: 'openai', label: 'OpenAI' });
      const usage: ChatUsageReport[] = [];
      const { POST } = createChatHandler({
        bots: [support],
        conversations: store,
        provider: how === 'a single handle' ? handle : () => handle,
        onUsage: (report) => void usage.push(report),
      });

      await events(await message(POST, 'support'));
      await settle();

      const sent = adapter.calls[0]?.items.map((item) => item.id) ?? [];
      expect(sent).toContain('h_first');
      expect(sent).not.toContain('h_openai');
      const stored = (await items.page(String(created[0]))).items;
      const appended = stored.filter((item) => !history.some((each) => each.id === item.id));
      expect(appended.flatMap((item) => (item.type === 'native' ? [item.provider] : []))).toEqual([
        'acme',
      ]);
      expect(usage).toHaveLength(1);
      expect(usage[0]).toMatchObject({ provider: 'acme' });
    },
  );
});

describe("an adapter's error messages", () => {
  const show = (value: unknown): string => inspect(value, { depth: Number.POSITIVE_INFINITY });
  const failing = (): ModelAdapter =>
    acme(
      [
        [
          { type: 'text', delta: 'Hel' },
          { type: 'throw', error: new Error(`Upstream said ${MARKER}.`) },
        ],
      ],
      {
        // What a provider's error body may hold, quoting the conversation, in fields that are logged.
        classify: () => ({
          kind: 'temporary',
          status: 500,
          code: `api error for ${MARKER}`,
          requestId: `req ${MARKER}`,
        }),
        diagnose: async () => {
          throw new Error(`The key ${MARKER} is wrong.`);
        },
      },
    );

  it.each(['production', 'development'])(
    'show up nowhere with NODE_ENV=%s',
    async (environment) => {
      vi.stubEnv('NODE_ENV', environment);
      const seen: string[] = [];
      for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
        vi.spyOn(console, level).mockImplementation(
          (...args: unknown[]) => void seen.push(show(args)),
        );
      }
      for (const hooks of [true, false]) {
        for (const provider of [modelProvider(failing()), () => modelProvider(failing())]) {
          const { POST } = createChatHandler({
            bots: [support],
            conversations: memoryConversations(),
            provider,
            ...(hooks
              ? {
                  onError: (report) => void seen.push(show(report)),
                  onUsage: (report) => void seen.push(show(report)),
                }
              : {}),
          });
          for (const response of [await message(POST, 'support'), await doctor(POST)]) {
            seen.push(
              String(response.status),
              show([...response.headers.entries()]),
              await response.text(),
            );
          }
          await settle();
        }
      }
      const everything = seen.join('\n');
      expect(everything).toContain('upstream_error');
      expect(everything).toContain('Acme failed the request (HTTP 500).');
      expect(everything).toContain("Could not run Acme's checks (Error).");
      expect(everything).not.toContain(MARKER);
    },
  );
});

describe('the doctor on an adapter', () => {
  it("shows the adapter's checks after the provider function's pick", async () => {
    const { POST } = createChatHandler({
      bots: [support],
      conversations: memoryConversations(),
      provider: () =>
        modelProvider(
          acme([], { diagnose: async () => [{ status: 'ok', title: 'Acme has acme-model.' }] }),
        ),
    });
    const report = (await (await doctor(POST)).json()) as {
      bots: { checks: { title: string }[] }[];
    };
    const titles = report.bots[0]?.checks.map((check) => check.title) ?? [];
    const picked = titles.indexOf('The provider resolver picks Acme for this bot.');
    expect(picked).toBeGreaterThanOrEqual(0);
    expect(titles[picked + 1]).toBe('Acme has acme-model.');
    expect(fetched).not.toHaveBeenCalled();
  });

  describe('instructions that change (ADR-0047, decision 4)', () => {
    const CHANGED = 'The instructions changed between two reads at least a second apart.';
    const acmeChecks = async () => [{ status: 'ok' as const, title: 'Acme has acme-model.' }];

    const changing = (text = 'Be brief.') => {
      let reads = 0;
      return definition('support', { instructions: () => `${text} Read ${++reads}.` });
    };

    async function checksOf(options: Loose) {
      const response = await doctor(createChatHandler(options as ChatHandlerOptions).POST);
      const body = await response.text();
      const report = JSON.parse(body) as {
        bots: { checks: { status: string; title: string; fix?: string }[] }[];
      };
      return { body, checks: report.bots[0]?.checks ?? [] };
    }

    it("warns after the adapter's checks, with one handle", async () => {
      const { checks } = await checksOf({
        bots: [changing()],
        conversations: memoryConversations(),
        provider: modelProvider(acme([], { appendOnly: true, diagnose: acmeChecks })),
      });
      const titles = checks.map((check) => check.title);
      const own = titles.indexOf('Acme has acme-model.');
      expect(own).toBeGreaterThanOrEqual(0);
      expect(titles[own + 1]).toBe(CHANGED);
      expect(checks.filter((check) => check.title === CHANGED)).toEqual([
        { status: 'warn', title: CHANGED, fix: expect.stringContaining('On Acme,') },
      ]);
      expect(checks[own + 1]?.fix).toContain('in a tool.');
    });

    it("warns after the resolver's pick and the adapter's checks", async () => {
      const { checks } = await checksOf({
        bots: [changing()],
        conversations: memoryConversations(),
        provider: () => modelProvider(acme([], { appendOnly: true, diagnose: acmeChecks })),
      });
      const titles = checks.map((check) => check.title);
      const picked = titles.indexOf('The provider resolver picks Acme for this bot.');
      expect(picked).toBeGreaterThanOrEqual(0);
      expect(titles.slice(picked, picked + 3)).toEqual([
        'The provider resolver picks Acme for this bot.',
        'Acme has acme-model.',
        CHANGED,
      ]);
    });

    it('warns in production too', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      const { checks } = await checksOf({
        bots: [changing()],
        conversations: memoryConversations(),
        provider: modelProvider(acme([], { appendOnly: true })),
      });
      expect(checks.filter((check) => check.title === CHANGED)).toHaveLength(1);
    });

    it.each([
      ['one handle', (adapter: ModelAdapter) => modelProvider(adapter)],
      ['a resolver', (adapter: ModelAdapter) => () => modelProvider(adapter)],
    ])('says nothing on an adapter that is not append-only, with %s', async (_case, provider) => {
      const { checks } = await checksOf({
        bots: [changing()],
        conversations: memoryConversations(),
        provider: provider(acme([], { appendOnly: false, diagnose: acmeChecks })),
      });
      expect(checks.map((check) => check.title)).toContain('Acme has acme-model.');
      expect(checks.map((check) => check.title).join('\n')).not.toContain('two reads');
    });

    it('leaves instructions that throw on every read to the version check', async () => {
      const { checks, body } = await checksOf({
        bots: [
          definition('support', {
            instructions: () => {
              throw new TypeError(`No stock for ${MARKER}.`);
            },
          }),
        ],
        conversations: memoryConversations(),
        provider: modelProvider(acme([], { appendOnly: true })),
      });
      expect(checks.filter((check) => check.title.includes('TypeError'))).toEqual([
        expect.objectContaining({
          status: 'fail',
          title: 'The instructions threw TypeError for an anonymous visitor in en.',
        }),
      ]);
      expect(body).not.toContain(MARKER);
    });

    it.each([
      ['changed', () => changing(MARKER)],
      [
        'threw',
        () => {
          let reads = 0;
          return definition('support', {
            instructions: () => {
              if (++reads === 2) throw new Error(`Lookup failed for ${MARKER}.`);
              return 'Be brief.';
            },
          });
        },
      ],
      ['unchanged', () => definition('support', { instructions: () => `Be brief. ${MARKER}` })],
    ])('quotes neither the instructions nor an error: %s', async (_case, bot) => {
      const logs = (['warn', 'error', 'log', 'info'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );
      const { body } = await checksOf({
        bots: [bot()],
        conversations: memoryConversations(),
        provider: modelProvider(acme([], { appendOnly: true })),
      });
      expect(body).not.toContain(MARKER);
      for (const log of logs) expect(inspect(log.mock.calls)).not.toContain(MARKER);
    });
  });
});
