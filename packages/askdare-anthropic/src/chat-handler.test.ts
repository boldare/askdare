import {
  type BotDefinition,
  defineBot,
  defineTool,
  memoryConversations,
  memoryFiles,
  type StoredItem,
} from '@boldare/askdare';
import {
  type ChatHandlerOptions,
  createChatHandler,
  type ModelProvider,
} from '@boldare/askdare/next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  accessToken,
  events,
  pending,
  post,
  SECRET,
  settle,
} from '../../askdare/src/next/chat-test-kit';
import { anthropic } from './anthropic';
import {
  answered,
  messageEnd,
  messageStart,
  parallelCalls,
  refusedAfterText,
  toolUse,
} from './built-events';
import { FAKE_BASE_URL, FAKE_MODEL } from './fake-anthropic';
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
) {
  weatherRun.mockClear();
  timeRun.mockClear();
  const store = memoryConversations();
  const created = vi.spyOn(store, 'create');
  const { POST } = createChatHandler({ bots: [bot], conversations: store, provider: handle });
  const token = await accessToken(POST, 'support');
  let resumeToken: string | undefined;
  return {
    async send(text: string) {
      const response = await POST(
        post(
          '/messages',
          { botId: 'support', text, ...(resumeToken ? { resumeToken } : {}) },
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
    ['with attachments', { attachments: {} }, { files: { store: memoryFiles() } }, /attachments/],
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
});
