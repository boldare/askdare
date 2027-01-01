import { createHash } from 'node:crypto';
import {
  type BotDefinition,
  defineBot,
  defineTool,
  memoryAdminStore,
  memoryConversations,
  memoryFiles,
  type StoredItem,
} from '@boldare/askdare';
import {
  type ChatHandlerOptions,
  type ChatUsageReport,
  createChatHandler,
  type ModelProvider,
} from '@boldare/askdare/next';
import { fakeEmbedder, knowledgeDocument } from '@boldare/askdare/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { memoryKnowledgeIndex } from '../../askdare/src/knowledge/memory-index';
import {
  APP,
  accessToken,
  BASE,
  events,
  message,
  pending,
  post,
  SECRET,
  settle,
  tokens,
} from '../../askdare/src/next/chat-test-kit';
import { EVAL_PROTOCOL } from '../../askdare/src/protocol/eval';
import { anthropic } from './anthropic';
import {
  ANSWERING_MODEL,
  answered,
  DECLINING_MODEL,
  handoverPartway,
  messageEnd,
  messageEndWithAttempts,
  messageStart,
  parallelCalls,
  refusedAfterText,
  toolUse,
} from './built-events';
import { FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
import { SERVER_SIDE_FALLBACK_BETA } from './fallback';
import { useHostileEnvironment } from './hostile-environment';
import { KEY, useFakeAnthropic } from './test-kit';

// Core imports `next/server.js` from its own dependencies, so the mock names that path.
vi.mock('../../askdare/node_modules/next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

/*
 * A bot on Claude through `createChatHandler`, as an app runs it: the turn loop, the checks and
 * the store are core's, the model is the fake API.
 */

useHostileEnvironment();
const fake = useFakeAnthropic();

beforeEach(() => {
  pending.length = 0;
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
  vi.restoreAllMocks();
});

const weatherRun = vi.fn(({ city }: { city: string }) => ({ city, tempC: 12, sky: 'cloudy' }));
const timeRun = vi.fn(({ city }: { city: string }) => ({ city, time: '14:05' }));

const tools = [
  defineTool({
    name: 'get_weather',
    description: 'The weather in a city.',
    input: z.object({ city: z.string() }),
    execute: weatherRun,
  }),
  defineTool({
    name: 'get_time',
    description: 'The local time in a city.',
    input: z.object({ city: z.string() }),
    execute: timeRun,
  }),
];

const definition = (extra: Partial<BotDefinition> = {}) =>
  defineBot({
    id: 'support',
    model: FAKE_MODEL,
    instructions: 'You answer questions about cities. Be brief.',
    ...extra,
  } as BotDefinition);

const provider = (options = {}): ModelProvider =>
  anthropic({ apiKey: KEY, baseURL: FAKE_BASE_URL, ...options });

/** A visitor's conversation with one bot, message after message. */
async function conversation(
  bot = definition({ tools }),
  handle: NonNullable<ChatHandlerOptions['provider']> = provider(),
  options: Partial<ChatHandlerOptions> = {},
) {
  weatherRun.mockClear();
  timeRun.mockClear();
  const store = memoryConversations();
  const created = vi.spyOn(store, 'create');
  const { POST } = createChatHandler({
    bots: [bot],
    conversations: store,
    provider: handle,
    ...options,
  });
  const token = await accessToken(POST, 'support');
  let resumeToken: string | undefined;
  return {
    /** Uploads a file as the widget does, and gives the attachment's ID. */
    async upload(bytes: Uint8Array, filename: string): Promise<string> {
      const response = await POST(
        new Request(`${BASE}/attachments`, {
          method: 'POST',
          headers: {
            origin: APP,
            host: 'app.example.com',
            authorization: `Bearer ${token}`,
            'content-type': 'application/octet-stream',
            'x-askdare-bot': 'support',
            'x-askdare-filename': filename,
          },
          body: bytes,
        }),
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { attachment: { id: string } }).attachment.id;
    },
    async send(text: string, attachments: readonly string[] = []) {
      const response = await POST(
        post(
          '/messages',
          {
            botId: 'support',
            text,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(resumeToken ? { resumeToken } : {}),
          },
          { authorization: `Bearer ${token}` },
        ),
      );
      const streamed = await events(response);
      await settle();
      for (const event of streamed) {
        if (event.type === 'conversation.created') resumeToken = event.resumeToken;
      }
      return streamed;
    },
    async items(): Promise<readonly StoredItem[]> {
      const id = await created.mock.results[0]?.value;
      return (await store.page(String(id))).items;
    },
  };
}

type Event = Awaited<ReturnType<typeof events>>[number];

const textOf = (streamed: readonly Event[]): string =>
  streamed.map((event) => (event.type === 'text.delta' ? event.delta : '')).join('');
const endOf = (streamed: readonly Event[]) =>
  streamed.flatMap((event) => (event.type === 'message.end' ? [event.reason] : []));

type Body = {
  readonly tools?: readonly { readonly name: string; readonly description: string }[];
  readonly max_tokens: number;
  readonly messages: readonly {
    readonly role: string;
    readonly content: readonly Record<string, unknown>[];
  }[];
};
const bodies = (): Body[] => fake().messages() as unknown as Body[];

describe('a turn on Claude through createChatHandler', () => {
  it('runs two tools Claude calls at once, then streams its answer', async () => {
    fake().script(
      'messages',
      { events: parallelCalls('get_weather', 'get_time') },
      { events: answered('It is 12 °C ', 'and 14:05 in Oslo.') },
    );
    const chat = await conversation();
    const streamed = await chat.send('Weather and time in Oslo?');
    expect(textOf(streamed)).toBe('It is 12 °C and 14:05 in Oslo.');
    expect(endOf(streamed)).toEqual(['completed']);
    expect(weatherRun).toHaveBeenCalledTimes(1);
    expect(weatherRun.mock.calls[0]?.[0]).toEqual({ city: 'Oslo' });
    expect(timeRun).toHaveBeenCalledTimes(1);
    const [first, second] = bodies();
    expect(first?.max_tokens).toBe(4_096);
    expect(second?.max_tokens).toBe(4_096);
    const results = second?.messages.at(-1);
    expect(results?.role).toBe('user');
    expect(results?.content.map((block) => block['type'])).toEqual(['tool_result', 'tool_result']);
    const items = await chat.items();
    const calls = items.filter((item) => item.type === 'call');
    expect(calls).toHaveLength(2);
    expect(items.filter((item) => item.type === 'call_output')).toHaveLength(2);
    expect(items.filter((item) => item.type === 'native')).toHaveLength(2);
  });

  it("sends askdare's 1,024 on the last step, and the bot's own limit on every step", async () => {
    fake().script(
      'messages',
      { events: parallelCalls('get_weather', 'get_time') },
      { events: answered('It is cloudy.') },
    );
    const chat = await conversation(definition({ tools, limits: { maxSteps: 2 } }));
    await chat.send('Weather and time in Oslo?');
    expect(bodies().map((body) => body.max_tokens)).toEqual([4_096, 1_024]);
    fake().script(
      'messages',
      { events: parallelCalls('get_weather', 'get_time') },
      { events: answered('It is cloudy.') },
    );
    const own = await conversation(
      definition({ tools, limits: { maxSteps: 2, maxOutputTokens: 700 } }),
    );
    await own.send('Weather and time in Oslo?');
    expect(
      bodies()
        .slice(2)
        .map((body) => body.max_tokens),
    ).toEqual([700, 700]);
  });

  it('asks for reply options before the answer', async () => {
    fake().script(
      'messages',
      {
        events: [
          messageStart(),
          ...toolUse(0, 'suggest_replies', { items: ['Weather tomorrow?', 'Time in Paris?'] }),
          ...messageEnd('tool_use'),
        ],
      },
      { events: answered('It is 12 °C in Oslo.') },
    );
    const chat = await conversation(definition({ tools, widget: { replies: 'suggest' } }));
    const streamed = await chat.send('Weather in Oslo?');
    const offered = bodies()[0]?.tools?.find((tool) => tool.name === 'suggest_replies');
    expect(offered?.description).toMatch(/before/i);
    expect(streamed).toContainEqual(
      expect.objectContaining({ type: 'replies', items: ['Weather tomorrow?', 'Time in Paris?'] }),
    );
    expect(textOf(streamed)).toBe('It is 12 °C in Oslo.');
  });

  it("offers no reply options on a model set to replies: 'off'", async () => {
    fake().script('messages', { events: answered('It is 12 °C in Oslo.') });
    const chat = await conversation(
      definition({ tools, widget: { replies: 'suggest' } }),
      provider({ models: { [FAKE_MODEL]: { replies: 'off' } } }),
    );
    const streamed = await chat.send('Weather in Oslo?');
    expect(bodies()[0]?.tools?.map((tool) => tool.name)).toEqual(['get_weather', 'get_time']);
    expect(streamed.some((event) => event.type === 'replies')).toBe(false);
  });

  it('ends a declined turn with content_filter, runs none of its calls, and leaves it out after', async () => {
    fake().script('messages', { events: refusedAfterText('get_weather') });
    const chat = await conversation();
    const declined = await chat.send('A question Claude declines.');
    expect(endOf(declined)).toEqual(['content_filter']);
    expect(weatherRun).not.toHaveBeenCalled();
    fake().script('messages', { events: answered('Happy to help with something else.') });
    await chat.send('Something else, then?');
    const next = JSON.stringify(bodies()[1]?.messages);
    expect(next).not.toContain('A question Claude declines.');
    expect(next).not.toContain('I can look that up');
    expect(next).toContain('Something else, then?');
    expect(bodies()[1]?.messages.map((message) => message.role)).toEqual(['user', 'system']);
  });

  it('answers an empty answer with upstream_error', async () => {
    fake().script('messages', { fixture: 'opus-end_turn-empty' });
    const chat = await conversation(definition());
    const streamed = await chat.send('Hello?');
    expect(streamed).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'upstream_error' }),
    );
  });

  it('runs a bot that gets the handle from a provider function', async () => {
    const handle = provider();
    const resolve = vi.fn(({ botId }: { readonly botId: string }) => {
      expect(botId).toBe('support');
      return handle;
    });
    fake().script('messages', { events: answered('Hello from Claude.') });
    const chat = await conversation(definition(), resolve);
    expect(textOf(await chat.send('Hello?'))).toBe('Hello from Claude.');
    expect(resolve).toHaveBeenCalled();
  });
});

describe('the budget a turn on Claude reserves (ADR-0004, ADR-0047 decision 4)', () => {
  /** A visitor's first message, answered by the handler itself: a 429 comes as JSON. */
  async function first(bot: ReturnType<typeof definition>, options: Partial<ChatHandlerOptions>) {
    const { POST } = createChatHandler({
      bots: [bot],
      conversations: memoryConversations(),
      provider: provider(),
      ...options,
    });
    const token = await accessToken(POST, 'support');
    return POST(
      post('/messages', { botId: 'support', text: 'Hi' }, { authorization: `Bearer ${token}` }),
    );
  }

  // The first call can write 4,096 tokens, more than the 3,000 an address has for the day.
  const ownless = () => definition({ limits: { dailyTokensPerIp: 3_000 } });

  it.each<[string, Partial<ChatHandlerOptions>]>([
    ['with a provider handle', {}],
    [
      'with a provider function and a fallback',
      {
        provider: async () => provider(),
        fallback: () => ({ provider: provider(), model: FAKE_MODEL }),
      },
    ],
  ])('refuses a bot without its own limit %s before any request', async (_, options) => {
    const response = await first(ownless(), options);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: 'budget_exceeded' } });
    expect(bodies()).toHaveLength(0);
  });

  it('answers the same bot with limits.maxOutputTokens 1,024', async () => {
    fake().script('messages', { events: answered('Hello!') });
    const response = await first(
      definition({ limits: { dailyTokensPerIp: 3_000, maxOutputTokens: 1_024 } }),
      {},
    );
    expect(response.status).toBe(200);
    const streamed = await events(response);
    await settle();
    expect(textOf(streamed)).toBe('Hello!');
    expect(bodies().map((body) => body.max_tokens)).toEqual([1_024]);
  });
});

describe('a bot whose model has refusalFallback (ADR-0047, decision 4)', () => {
  const withFallback = () => provider({ models: { [FAKE_MODEL]: { refusalFallback: true } } });
  const sentWith = () =>
    fake()
      .requests.filter((each) => each.endpoint === 'messages')
      .map((each) => [each.body?.['fallbacks'], each.headers['anthropic-beta']]);
  const DECLINED = {
    inputTokens: 40,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 8,
    reasoningTokens: 0,
  };
  const ANSWERED = {
    inputTokens: 67,
    cachedInputTokens: 10,
    cacheWriteTokens: 5,
    outputTokens: 30,
    reasoningTokens: 12,
  };

  it('sends fallbacks and the beta with every request of a turn', async () => {
    fake().script(
      'messages',
      {
        events: [
          messageStart(),
          ...toolUse(0, 'suggest_replies', { items: ['Weather tomorrow?', 'Time in Paris?'] }),
          ...messageEnd('tool_use'),
        ],
      },
      { events: answered('It is 12 °C in Oslo.') },
    );
    const replies = await conversation(
      definition({ tools, widget: { replies: 'suggest' } }),
      withFallback(),
    );
    await replies.send('Weather in Oslo?');
    fake().script(
      'messages',
      { events: parallelCalls('get_weather', 'get_time') },
      { events: answered('It is cloudy.') },
    );
    const last = await conversation(definition({ tools, limits: { maxSteps: 2 } }), withFallback());
    await last.send('Weather and time in Oslo?');
    const sent = fake().messages();
    // The reply options, the answer, a step with calls and the forced last step.
    expect(sent.map((body) => (body['tools'] as { name: string }[]).length)).toEqual([3, 3, 2, 2]);
    expect(sent[3]?.['tool_choice']).toEqual({ type: 'none' });
    expect(sentWith()).toEqual(Array(4).fill(['default', SERVER_SIDE_FALLBACK_BETA]));
  });

  it("never runs a call the declining model began, and runs the other model's once", async () => {
    fake().script(
      'messages',
      {
        events: [
          ...handoverPartway(
            (index) => toolUse(index, 'get_time', { city: 'Oslo' }),
            (index) => toolUse(index, 'get_weather', { city: 'Oslo' }),
          ),
          ...messageEndWithAttempts('tool_use'),
        ],
      },
      { events: answered('It is 14:05 in Oslo.') },
    );
    const chat = await conversation(definition({ tools }), withFallback());
    const streamed = await chat.send('Time in Oslo?');
    expect(textOf(streamed)).toContain('I can look that');
    expect(textOf(streamed)).toContain('It is 14:05 in Oslo.');
    expect(endOf(streamed)).toEqual(['completed']);
    expect(weatherRun).not.toHaveBeenCalled();
    expect(timeRun).toHaveBeenCalledTimes(1);
    const items = await chat.items();
    expect(items.flatMap((item) => (item.type === 'call' ? [item.name] : []))).toEqual([
      'get_time',
    ]);
    expect(sentWith()).toEqual(Array(2).fill(['default', SERVER_SIDE_FALLBACK_BETA]));
  });

  it("reports the model that answered, every attempt and each model's part", async () => {
    fake().script('messages', {
      events: [...handoverPartway(), ...messageEndWithAttempts('end_turn')],
    });
    const reports: ChatUsageReport[] = [];
    const store = memoryAdminStore();
    const chat = await conversation(definition(), withFallback(), {
      onUsage: (report) => void reports.push(report),
      admin: { store },
    });
    await chat.send('Can you look that up?');
    expect(reports).toHaveLength(1);
    const [report] = reports;
    expect(report).toMatchObject({
      model: ANSWERING_MODEL,
      usage: {
        inputTokens: 107,
        cachedInputTokens: 10,
        cacheWriteTokens: 5,
        outputTokens: 38,
        reasoningTokens: 12,
      },
      usageByModel: [
        { model: DECLINING_MODEL, usage: DECLINED },
        { model: ANSWERING_MODEL, usage: ANSWERED },
      ],
    });
    const day = new Date(report?.startedAt ?? 0).toISOString().slice(0, 10);
    const { turns } = await store.days({ from: day, to: day });
    // One row per model, and the turn counted once, in the row of the model that answered.
    expect(turns.map((row) => [row.model, row.turns, row.usage])).toEqual([
      [ANSWERING_MODEL, 1, ANSWERED],
      [DECLINING_MODEL, 0, DECLINED],
    ]);
  });

  it('ends a turn the other model declines too with content_filter, and logs no category', async () => {
    const logged = (['log', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    fake().script('messages', {
      events: [
        ...handoverPartway((index) => toolUse(index, 'get_time', { city: 'Oslo' })),
        {
          type: 'message_delta',
          delta: {
            stop_reason: 'refusal',
            stop_sequence: null,
            stop_details: { type: 'refusal', category: 'bio', explanation: 'A secret reason.' },
          },
          usage: { output_tokens: 8, iterations: [] },
        },
        { type: 'message_stop' },
      ],
    });
    const chat = await conversation(definition({ tools }), withFallback());
    const declined = await chat.send('A question both models decline.');
    expect(endOf(declined)).toEqual(['content_filter']);
    expect(timeRun).not.toHaveBeenCalled();
    expect(weatherRun).not.toHaveBeenCalled();
    fake().script('messages', { events: answered('Happy to help with something else.') });
    await chat.send('Something else, then?');
    const next = JSON.stringify(bodies()[1]?.messages);
    expect(next).not.toContain('A question both models decline.');
    expect(next).not.toContain('I can look that');
    expect(next).not.toContain('"fallback"');
    expect(bodies()[1]?.messages.map((message) => message.role)).toEqual(['user', 'system']);
    const printed = JSON.stringify(
      [vi.mocked(console.error), vi.mocked(console.warn), ...logged].flatMap(
        (spy) => spy.mock.calls,
      ),
    );
    expect(printed).not.toMatch(/cyber|bio|secret reason/i);
  });
});

describe('what a bot on Claude may not use, refused at startup', () => {
  type Loose = { readonly [K in keyof ChatHandlerOptions]?: ChatHandlerOptions[K] | undefined };
  const refused: [string, Partial<BotDefinition>, Loose, RegExp][] = [
    [
      'without a conversation store of its own',
      {},
      { conversations: undefined },
      /conversation store/,
    ],
    ['with limits.compactAt', { limits: { compactAt: 50_000 } }, {}, /limits\.compactAt/],
    ['with webSearch', { webSearch: { when: 'always' } }, {}, /webSearch/],
    [
      'with model.verbosity',
      { model: { id: FAKE_MODEL, verbosity: 'low' } },
      {},
      /model\.verbosity/,
    ],
    [
      "with an effort Claude doesn't take",
      { model: { id: FAKE_MODEL, reasoning: { effort: 'minimal' } } },
      {},
      /model\.reasoning\.effort 'minimal'.*'low', 'medium', 'high', 'xhigh' or 'max'/s,
    ],
    ['with attachments but no files', { attachments: {} }, {}, /files/],
    [
      'with knowledge.vectorStoreId',
      { knowledge: { vectorStoreId: 'vs_1' } },
      {},
      /knowledge\.vectorStoreId/,
    ],
    [
      'with eval.grader on a model without structuredOutputs',
      {},
      { eval: { grader: { model: FAKE_MODEL } } },
      /eval\.grader's model "claude-sonnet-5-6" isn't marked structuredOutputs: true/,
    ],
  ];

  it.each(refused)('refuses a bot %s', (_, bot, options, error) => {
    const create = () =>
      createChatHandler({
        bots: [definition(bot)],
        conversations: memoryConversations(),
        provider: provider(),
        ...options,
      } as ChatHandlerOptions);
    expect(create).toThrow(TypeError);
    expect(create).toThrow(/^\[askdare\] Bot "support" /);
    expect(create).toThrow(error);
  });

  it('starts a bot with attachments and files', () => {
    expect(() =>
      createChatHandler({
        bots: [definition({ attachments: {} })],
        conversations: memoryConversations(),
        provider: provider(),
        files: { store: memoryFiles() },
      }),
    ).not.toThrow();
  });
});

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF');
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

type Block = Record<string, unknown>;

describe('attachments on Claude (ADR-0047, decision 4)', () => {
  const withFiles = () => definition({ attachments: {} });
  const files = () => ({ files: { store: memoryFiles() } });

  it('sends an image and a PDF inline from the file store, in stored order, the same next turn', async () => {
    fake().script(
      'messages',
      { events: answered('A chart ', 'and an offer.') },
      { events: answered('Yes, ', '8 € a month.') },
    );
    const chat = await conversation(withFiles(), provider(), files());
    const png = await chat.upload(PNG, 'chart.png');
    const pdf = await chat.upload(PDF, 'offer.pdf');
    expect(endOf(await chat.send('What are these?', [png, pdf]))).toEqual(['completed']);
    expect(endOf(await chat.send('Is there a price in the offer?'))).toEqual(['completed']);

    const stored = (await chat.items()).find(
      (item) => item.type === 'message' && item.role === 'user',
    );
    const order =
      stored?.type === 'message'
        ? stored.parts.flatMap((part) =>
            part.type === 'file' ? [part.kind === 'pdf' ? 'document' : 'image'] : [],
          )
        : [];
    expect(order).toEqual(['image', 'document']);
    const fileBlocks = (body: Body | undefined): readonly Block[] =>
      body?.messages[0]?.content.filter((block) => block['type'] !== 'text') ?? [];
    const expected = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(PNG) } },
      {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: base64(PDF) },
        title: 'offer.pdf',
      },
    ];
    const [first, second] = bodies();
    expect(fileBlocks(first)).toEqual(expected);
    expect(fileBlocks(second)).toEqual(expected);
    // The first answer's thinking went back, and the fake's prefix check took it.
    const answer = second?.messages.find((each) => each.role === 'assistant');
    expect(answer?.content.some((block) => block['type'] === 'thinking')).toBe(true);
  });

  it("answers content_blocked for a file Claude can't read, and leaves that message out after", async () => {
    fake().script(
      'messages',
      {
        status: 400,
        error: {
          type: 'invalid_request_error',
          message: 'messages.0.content.1: Could not process image',
          details: { error_code: 'media_processing_failed', paths: ['messages.0.content.1'] },
        },
      },
      { events: answered('Happy to help ', 'with something else.') },
    );
    const chat = await conversation(withFiles(), provider(), files());
    const png = await chat.upload(PNG, 'broken.png');
    const blocked = await chat.send('What is on this photo?', [png]);
    expect(blocked).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'content_blocked' }),
    );
    const next = await chat.send('Something else, then?');
    expect(textOf(next)).toBe('Happy to help with something else.');
    const sent = JSON.stringify(bodies()[1]?.messages);
    expect(sent).toContain('Something else, then?');
    expect(sent).not.toContain('What is on this photo?');
    expect(sent).not.toContain('"image"');
    expect(sent).not.toContain(base64(PNG));
  });
});

describe('knowledge on Claude (ADR-0047, decision 4)', () => {
  it("searches the bot's own index, and cites with askdare's markers, also after a reload", async () => {
    const text = 'Support answers within one business day.';
    const document = knowledgeDocument({
      path: 'support.txt',
      sha256: createHash('sha256').update(text).digest('hex'),
      title: 'Support',
      url: 'https://example.test/support',
      text,
    });
    const index = memoryKnowledgeIndex({ embedder: fakeEmbedder() });
    await index.sync([document]);
    const search = vi.spyOn(index, 'search');
    const sourceId = document.chunks[0]?.sourceId ?? '';
    expect(sourceId).toMatch(/^k/);
    fake().script(
      'messages',
      {
        events: [
          messageStart(),
          ...toolUse(0, 'search_knowledge', { query: 'support answer time' }),
          ...messageEnd('tool_use'),
        ],
      },
      { events: answered('Within one business day ', `[${sourceId}].`) },
      { events: answered('You are welcome.') },
    );
    const chat = await conversation(definition({ knowledge: { index } }));
    const streamed = await chat.send('How fast does support answer?');

    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toBe('support answer time');
    expect(JSON.stringify(bodies()[1]?.messages.at(-1))).toContain(sourceId);
    expect(textOf(streamed)).toBe('Within one business day [1].');
    expect(streamed).toContainEqual(
      expect.objectContaining({
        type: 'citation',
        index: 1,
        title: 'Support',
        url: 'https://example.test/support',
      }),
    );
    const answer = (await chat.items()).findLast(
      (item) => item.type === 'message' && item.role === 'assistant',
    );
    expect(answer).toMatchObject({
      parts: [
        {
          type: 'text',
          text: `Within one business day [${sourceId}].`,
          citations: [{ title: 'Support', url: 'https://example.test/support' }],
        },
      ],
    });

    expect(textOf(await chat.send('Thanks!'))).toBe('You are welcome.');
    expect(JSON.stringify(bodies()[2]?.messages)).toContain(`[${sourceId}]`);
  });
});

describe('the eval grader on Claude (ADR-0042, decision 8)', () => {
  const GRADER = { grader: { model: { id: FAKE_MODEL, reasoning: { effort: 'low' as const } } } };

  async function evalCase(POST: ReturnType<typeof createChatHandler>['POST']) {
    const token = (await (await tokens()).issueEval()).token;
    return POST(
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
  }

  it('answers bot_unavailable on a model without structuredOutputs, through a provider function', async () => {
    const handle = provider();
    const { POST } = createChatHandler({
      bots: [definition()],
      conversations: memoryConversations(),
      provider: () => handle,
      eval: GRADER,
    });
    const response = await message(POST, 'support');
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('bot_unavailable');
    expect(fake().messages()).toHaveLength(0);
  });

  it('grades a case on a model marked structuredOutputs, with the JSON schema format', async () => {
    const grades = JSON.stringify({
      answerLanguage: { id: 'answerLanguage', reasoning: 'It is in English.', pass: true },
    });
    fake().script(
      'messages',
      { events: answered('Hello! ', 'How can I help?') },
      { events: answered(grades.slice(0, 12), grades.slice(12)) },
    );
    const { POST } = createChatHandler({
      bots: [definition()],
      conversations: memoryConversations(),
      provider: provider({ models: { [FAKE_MODEL]: { structuredOutputs: true } } }),
      eval: GRADER,
    });
    const response = await evalCase(POST);
    expect(response.status).toBe(200);
    const result = (await response.json()) as { checks: unknown[] };
    expect(result.checks).toContainEqual({ check: 'answerLanguage', verdict: 'pass' });

    const [turn, graded] = fake().messages();
    expect(turn).not.toHaveProperty('output_config');
    expect(graded?.['output_config']).toEqual({
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: expect.objectContaining({ required: ['answerLanguage'] }),
      },
    });
    expect(graded).not.toHaveProperty('tools');
    expect(JSON.stringify(graded?.['messages'])).toContain('Hello! How can I help?');
  });
});
