import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { type BotDefinition, defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import { memoryFiles } from '../files/memory';
import { memoryStore } from '../limits/store';
import { openaiConversations } from '../openai/conversations';
import { createOpenAIGateway } from '../openai/gateway';
import { openai } from '../openai/openai-provider';
import type { ModelProvider } from '../openai/profiles/model-provider';
import { openRouter } from '../openai/profiles/open-router';
import { doctorReportSchema } from '../protocol/doctor';
import { RESOLVER_TIMEOUT_MS } from './bot-gateways';
import {
  dictation,
  doctor,
  evalCase,
  message,
  pending,
  post,
  SECRET,
  settle,
  today,
  tokens,
  upstreamCalls,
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

// The real factory, counted: one client per handle.
vi.mock('../openai/gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../openai/gateway')>();
  return { ...actual, createOpenAIGateway: vi.fn(actual.createOpenAIGateway) };
});

const KEY_A = 'sk-proj-keyOfTheSupportBotAAAAAAAAAAAAAAAAAAAA';
const KEY_B = 'sk-proj-keyOfTheSalesBotBBBBBBBBBBBBBBBBBBBBBB';
const OR_KEY = 'sk-or-v1-keyOfOpenRouterCCCCCCCCCCCCCCCCCCCCCC';

const definition = (id: string, extra: Partial<BotDefinition> = {}) =>
  defineBot({ id, model: 'gpt-test', instructions: 'Be brief.', ...extra } as BotDefinition);

const support = definition('support');
const sales = definition('sales');

const rejected = () =>
  Response.json(
    { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error' } },
    { status: 401 },
  );

let fetched: MockInstance<typeof fetch>;
let upstream: (url: string) => Response;
let errorLog: MockInstance<typeof console.error>;
let warnLog: MockInstance<typeof console.warn>;
let reports: ChatErrorReport[];
let store: ReturnType<typeof memoryStore>;

function handler(options: Partial<ChatHandlerOptions>) {
  return createChatHandler({
    bots: [support, sales],
    conversations: memoryConversations(),
    onError: (report) => void reports.push(report),
    limits: { store },
    ...options,
  });
}

const calls = () => upstreamCalls(fetched.mock.calls);

type Provider = NonNullable<ChatHandlerOptions['provider']>;
/** Options as a test case names them, `undefined` standing for one left out. */
type Loose = { readonly [K in keyof ChatHandlerOptions]?: ChatHandlerOptions[K] | undefined };

async function reserved(key: string): Promise<number> {
  return (await store.hit(key, 86_400_000, 0)).count;
}

beforeEach(() => {
  pending.length = 0;
  reports = [];
  store = memoryStore();
  upstream = rejected;
  fetched = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input) =>
      upstream(input instanceof Request ? input.url : String(input)),
    );
  vi.mocked(createOpenAIGateway).mockClear();
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-proj-fromTheEnvironment');
  vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-v1-fromTheEnvironment');
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a provider function (ADR-0047, decision 5)', () => {
  it('gets the ID of a registered bot and nothing else', async () => {
    const a = openai({ apiKey: KEY_A });
    const resolver = vi.fn((_context: { readonly botId: string }) => a);
    const { POST } = handler({ provider: resolver });
    await message(POST, 'support');
    await settle();
    expect(resolver).toHaveBeenCalledOnce();
    const [context] = resolver.mock.calls[0] ?? [];
    expect(Object.keys(context ?? {})).toEqual(['botId']);
    expect(context).toEqual({ botId: 'support' });
    expect(Object.isFrozen(context)).toBe(true);
  });

  it('is never called for a bot the app has not registered', async () => {
    const resolver = vi.fn(() => openai({ apiKey: KEY_A }));
    const { POST } = handler({ provider: resolver });
    const token = (await (await tokens()).issueAccess('nobody', `v_${'a7'.repeat(16)}`)).token;
    const response = await POST(
      post('/messages', { botId: 'nobody', text: 'Hi' }, { authorization: `Bearer ${token}` }),
    );
    expect(response.status).toBe(404);
    expect(resolver).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('runs for every operation, never cached by askdare', async () => {
    const a = openai({ apiKey: KEY_A });
    const resolver = vi.fn(() => a);
    const { POST } = handler({ provider: resolver });
    await message(POST, 'support');
    await message(POST, 'support');
    await settle();
    expect(resolver).toHaveBeenCalledTimes(2);
  });

  it('sends the next message with the key of the handle it returns now', async () => {
    let current = openai({ apiKey: KEY_A });
    const { POST } = handler({ provider: () => current });
    await message(POST, 'support');
    await settle();
    current = openai({ apiKey: KEY_B });
    await message(POST, 'support');
    await settle();
    const keys = calls().map((call) => call.authorization);
    expect(keys[0]).toBe(`Bearer ${KEY_A}`);
    expect(keys.at(-1)).toBe(`Bearer ${KEY_B}`);
  });

  it('builds one client for one handle, and one more for a new handle', async () => {
    const a = openai({ apiKey: KEY_A });
    let current = a;
    const { POST } = handler({ provider: () => current });
    await message(POST, 'support');
    await message(POST, 'sales');
    await settle();
    expect(createOpenAIGateway).toHaveBeenCalledOnce();
    current = openai({ apiKey: KEY_A });
    await message(POST, 'support');
    await settle();
    expect(createOpenAIGateway).toHaveBeenCalledTimes(2);
  });

  it('sends every request of an openai() handle without following redirects', async () => {
    const { POST } = handler({ provider: () => openai({ apiKey: KEY_A }) });
    await message(POST, 'support');
    await settle();
    expect(calls().length).toBeGreaterThan(0);
    expect(calls().every((call) => call.redirect === 'manual')).toBe(true);
  });
});

describe('a provider function that fails', () => {
  const never = new Promise<ModelProvider>(() => {});
  it.each<[string, () => unknown, string]>([
    ['returns undefined', () => undefined, 'returned no provider for bot "support"'],
    [
      'throws',
      () => {
        throw new Error('lookup failed');
      },
      'failed for bot "support"',
    ],
    ['rejects', () => Promise.reject(new Error('lookup failed')), 'failed for bot "support"'],
    [
      'returns something else',
      () => ({ apiKey: KEY_A }),
      'returned something other than a provider for bot "support"',
    ],
    ['returns the key itself', () => KEY_A, 'returned something other than a provider'],
  ])('answers bot_unavailable when it %s', async (_, resolver, said) => {
    const { POST } = handler({ provider: resolver as Provider });
    const response = await message(POST, 'support');
    await settle();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'bot_unavailable' } });
    expect(fetched).not.toHaveBeenCalled();
    expect(await reserved(`ask:t:support:${today()}`)).toBe(0);
    expect(reports).toEqual([
      expect.objectContaining({ code: 'bot_unavailable', message: expect.stringContaining(said) }),
    ]);
  });

  it('answers bot_unavailable when it takes longer than 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const resolver = vi.fn(() => never);
    const { POST } = handler({ provider: resolver });
    const answer = message(POST, 'support');
    await vi.waitFor(() => expect(resolver).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(RESOLVER_TIMEOUT_MS);
    const response = await answer;
    await settle();
    expect(response.status).toBe(503);
    expect(fetched).not.toHaveBeenCalled();
    expect(await reserved(`ask:t:support:${today()}`)).toBe(0);
    expect(reports[0]?.message).toContain('took longer than 10 s for bot "support"');
  });

  it('leaves no unhandled rejection when it rejects after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', listen);
    try {
      const resolver = vi.fn(
        () =>
          new Promise<ModelProvider>((_, reject) => {
            setTimeout(() => reject(new Error('too late')), RESOLVER_TIMEOUT_MS + 1_000);
          }),
      );
      const { POST } = handler({ provider: resolver });
      const answer = message(POST, 'support');
      await vi.waitFor(() => expect(resolver).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(RESOLVER_TIMEOUT_MS);
      expect((await answer).status).toBe(503);
      await vi.advanceTimersByTimeAsync(2_000);
      vi.useRealTimers();
      await new Promise((done) => setTimeout(done, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listen);
    }
  });

  it('leaves no seconds reserved when a transcription fails on it', async () => {
    const voice = definition('voice', { voice: { model: 'gpt-transcribe', maxSeconds: 10 } });
    const { POST } = handler({
      bots: [voice],
      provider: () => {
        throw new Error('lookup failed');
      },
    });
    const response = await dictation(POST, 'voice');
    expect(response.status).toBe(503);
    expect(fetched).not.toHaveBeenCalled();
    expect(await reserved(`ask:vs:voice:${today()}`)).toBe(0);
  });
});

describe('each bot checked on the provider it gets', () => {
  const models = { 'vendor/model': {} };
  it.each<[string, Partial<BotDefinition>, RegExp]>([
    ['moderation', { moderation: { model: 'omni-moderation' } }, /moderation/],
    ['voice', { voice: { model: 'gpt-transcribe' } }, /voice/],
    ['webSearch', { webSearch: { when: 'always' } }, /webSearch/],
  ])('refuses a bot with %s on openRouter(), on every message', async (_, extra, option) => {
    const bot = definition('support', { model: 'vendor/model', ...extra });
    const handle = openRouter({ apiKey: OR_KEY, models });
    const { POST } = handler({ bots: [bot], provider: () => handle });
    for (const _turn of [1, 2]) {
      const response = await message(POST, 'support');
      expect(response.status).toBe(503);
    }
    await settle();
    expect(fetched).not.toHaveBeenCalled();
    expect(reports).toHaveLength(2);
    for (const report of reports) {
      expect(report.code).toBe('bot_unavailable');
      expect(report.message).toContain('Bot "support"');
      expect(report.message).toMatch(option);
    }
  });

  it('warns once per handle about a model the provider does not configure', async () => {
    const bot = definition('support', { model: 'vendor/model' });
    let current = openRouter({ apiKey: OR_KEY });
    const { POST } = handler({ bots: [bot], provider: () => current });
    const unconfigured = () =>
      warnLog.mock.calls.filter((call) =>
        String(call[0]).includes("isn't in the provider's models"),
      );
    expect(unconfigured()).toHaveLength(0);
    await message(POST, 'support');
    await message(POST, 'support');
    await settle();
    expect(unconfigured()).toHaveLength(1);
    current = openRouter({ apiKey: OR_KEY });
    await message(POST, 'support');
    await settle();
    expect(unconfigured()).toHaveLength(2);
  });
});

describe('createChatHandler with a provider function or openai()', () => {
  const items = memoryConversations();
  const resolver = () => openai({ apiKey: KEY_A });
  const attaching = definition('support', { attachments: {} });

  it.each<[string, Loose, RegExp]>([
    ['no conversations', { conversations: undefined }, /postgresConversations\(\).*one key/s],
    ['openaiConversations()', { conversations: openaiConversations() }, /tied to one key/],
    ['openaiApiKey', { openaiApiKey: 'sk-proj-x' }, /openaiApiKey and provider/],
    ['a bot with attachments and no files', { bots: [attaching] }, /Bot "support".*files/s],
  ])('refuses a function with %s', (_, options, error) => {
    const create = () =>
      createChatHandler({
        bots: [support],
        conversations: items,
        provider: resolver,
        ...options,
      } as ChatHandlerOptions);
    expect(create).toThrow(TypeError);
    expect(create).toThrow(error);
  });

  it.each<[string, Loose, RegExp]>([
    ['no conversations', { conversations: undefined }, /postgresConversations\(\)/],
    ['openaiConversations()', { conversations: openaiConversations() }, /tied to one key/],
    ['openaiApiKey', { openaiApiKey: 'sk-proj-x' }, /openaiApiKey and provider/],
    ['a bot with attachments and no files', { bots: [attaching] }, /Bot "support".*files/s],
  ])('refuses openai() with %s', (_, options, error) => {
    const create = () =>
      createChatHandler({
        bots: [support],
        conversations: items,
        provider: openai({ apiKey: KEY_A }),
        ...options,
      } as ChatHandlerOptions);
    expect(create).toThrow(TypeError);
    expect(create).toThrow(error);
  });

  it("accepts on openai() what runs on OpenAI's own services", () => {
    const everything = definition('support', {
      webSearch: { when: 'always' },
      moderation: { model: 'omni-moderation' },
      voice: { model: 'gpt-transcribe' },
      knowledge: { vectorStoreId: 'vs_1' },
      limits: { compactAt: 50_000 },
      attachments: {},
    });
    expect(() =>
      createChatHandler({
        bots: [everything],
        conversations: items,
        files: { store: memoryFiles() },
        provider: openai({ apiKey: KEY_A }),
      }),
    ).not.toThrow();
  });

  it('runs no per-bot provider check at startup with a function', () => {
    const resolverOnly = vi.fn(resolver);
    expect(() =>
      createChatHandler({
        bots: [definition('support', { webSearch: { when: 'always' } })],
        conversations: items,
        provider: resolverOnly,
      }),
    ).not.toThrow();
    expect(resolverOnly).not.toHaveBeenCalled();
  });
});

describe('a key given to a factory never falls back (ADR-0047, decision 5)', () => {
  it.each<[string, () => ModelProvider]>([
    ["openai({ apiKey: '' })", () => openai({ apiKey: '' })],
    ['openai({ apiKey: undefined })', () => openai({ apiKey: undefined })],
    ["openRouter({ apiKey: '' })", () => openRouter({ apiKey: '', models: { 'gpt-test': {} } })],
    [
      'openRouter({ apiKey: undefined })',
      () => openRouter({ apiKey: undefined, models: { 'gpt-test': {} } }),
    ],
  ])('answers bot_unavailable for %s with the variables set', async (_, provider) => {
    const { POST } = handler({ provider: provider() });
    const response = await message(POST, 'support');
    await settle();
    expect(response.status).toBe(503);
    expect(fetched).not.toHaveBeenCalled();
    expect(reports[0]?.message).toContain('Bot "support": the apiKey given to');
    expect(reports[0]?.message).not.toMatch(/_API_KEY|is not set/);
  });

  it('reads OPENAI_API_KEY for openai() without a key, on the next message once it is set', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const { POST } = handler({ provider: openai() });
    expect((await message(POST, 'support')).status).toBe(503);
    expect(fetched).not.toHaveBeenCalled();
    expect(reports[0]?.message).toContain('OPENAI_API_KEY is not set');
    vi.stubEnv('OPENAI_API_KEY', 'sk-proj-setLater');
    await message(POST, 'support');
    await settle();
    expect(calls()[0]?.authorization).toBe('Bearer sk-proj-setLater');
  });
});

describe('two bots, two keys', () => {
  const voiced = { voice: { model: 'gpt-transcribe', maxSeconds: 10 } };
  const known = { knowledge: { vectorStoreId: 'vs_1' } };
  const first = definition('support', { ...voiced, ...known });
  const second = definition('sales', { ...voiced, ...known });
  const a = openai({ apiKey: KEY_A });
  const b = openai({ apiKey: KEY_B });
  const resolver = vi.fn(({ botId }: { readonly botId: string }) => (botId === 'support' ? a : b));
  const keyed = () => ({
    bots: [first, second],
    provider: resolver,
    eval: {},
  });
  const keysTo = (path: string) =>
    calls()
      .filter((call) => new URL(call.url).pathname.endsWith(path))
      .map((call) => call.authorization);

  beforeEach(() => {
    resolver.mockClear();
  });

  it('sends a message with each bot’s key', async () => {
    const { POST } = handler(keyed());
    await message(POST, 'support');
    await message(POST, 'sales');
    await settle();
    expect(keysTo('/responses')).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
  });

  it('transcribes with each bot’s key', async () => {
    upstream = () => Response.json({ text: 'Hello', usage: { type: 'duration', seconds: 1 } });
    const { POST } = handler(keyed());
    expect((await dictation(POST, 'support')).status).toBe(200);
    expect((await dictation(POST, 'sales')).status).toBe(200);
    expect(keysTo('/audio/transcriptions')).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
  });

  it('runs an eval case with each bot’s key', async () => {
    const { POST } = handler(keyed());
    await evalCase(POST, 'support');
    await evalCase(POST, 'sales');
    await settle();
    expect(keysTo('/responses')).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
  });

  it('reads each bot’s eval fingerprint through its own gateway', async () => {
    const { POST } = handler(keyed());
    const token = (await (await tokens()).issueEval()).token;
    const response = await POST(
      post(
        '/eval',
        {
          protocol: 1,
          kind: 'versions',
          bots: ['support', 'sales'],
          languages: [
            { bot: 'support', languages: ['en'] },
            { bot: 'sales', languages: ['en'] },
          ],
        },
        { authorization: `Bearer ${token}` },
      ),
    );
    expect(response.status).toBe(200);
    const listed = keysTo('/vector_stores/vs_1/files');
    expect(listed).toHaveLength(2);
    expect(new Set(listed)).toEqual(new Set([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]));
  });

  it('checks each bot with its own key in the doctor', async () => {
    const { POST } = handler(keyed());
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    expect(resolver.mock.calls.map(([context]) => context.botId)).toEqual(['support', 'sales']);
    expect(keysTo('/models/gpt-test')).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_B}`]);
    for (const bot of report.bots) {
      expect(bot.checks[0]).toEqual({
        status: 'ok',
        title: 'The provider resolver picks OpenAI for this bot.',
      });
      expect(bot.checks[1]).toMatchObject({
        status: 'fail',
        title: 'OpenAI rejected the apiKey given to openai().',
      });
      expect(JSON.stringify(bot.checks)).not.toContain('OPENAI_API_KEY');
    }
  });

  it('deletes and sweeps conversations with OpenAI Files without the function', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const conversations = memoryConversations();
    const { DELETE, sweep } = handler({ ...keyed(), conversations });
    const service = await tokens();
    const visitorId = `v_${'b8'.repeat(16)}`;
    // Conversations from before the move to a provider function, with a file at OpenAI Files.
    const withFile = async (fileId: string): Promise<string> => {
      const id = await conversations.create({ botId: 'support', owner: `visitor:${visitorId}` });
      await conversations.append(id, [
        {
          id: `itm_${fileId}`,
          type: 'message',
          role: 'user',
          parts: [{ type: 'file', fileId, kind: 'image' }],
        },
      ]);
      return id;
    };
    const id = await withFile('file-deletedByTheVisitor');
    await withFile('file-sweptAsIdle');
    vi.setSystemTime(Date.now() + 60_000);
    const access = (await service.issueAccess('support', visitorId)).token;
    const resume = (await service.issueResume('support', { visitorId, conversationId: id })).token;
    const deleted = await DELETE(
      post(
        '/conversation',
        { botId: 'support', resumeToken: resume },
        { authorization: `Bearer ${access}` },
        'DELETE',
      ),
    );
    expect(deleted.status).toBe(204);
    expect(await conversations.info(id)).toBeUndefined();
    expect(await sweep({ idleDays: 0 })).toMatchObject({ conversations: 1, files: 1 });
    expect(resolver).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('the doctor with a provider function', () => {
  it('checks every bot, and gives one that cannot have its gateway one failed check', async () => {
    const or = openRouter({ apiKey: OR_KEY, models: { 'vendor/model': {} } });
    const moderated = definition('moderated', {
      model: 'vendor/model',
      moderation: { model: 'omni-moderation' },
    });
    const resolver = vi.fn(({ botId }: { readonly botId: string }) => {
      if (botId === 'broken') throw new Error('lookup failed');
      if (botId === 'moderated') return or;
      return openai({ apiKey: KEY_A });
    });
    const { POST } = handler({
      bots: [support, definition('broken'), moderated],
      provider: resolver,
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    expect(resolver.mock.calls.map(([context]) => context.botId)).toEqual([
      'support',
      'broken',
      'moderated',
    ]);
    const checks = (id: string) => report.bots.find((bot) => bot.id === id)?.checks ?? [];
    expect(checks('support')[0]?.title).toBe('The provider resolver picks OpenAI for this bot.');
    const broken = checks('broken').filter((check) => check.status === 'fail');
    expect(broken).toEqual([
      expect.objectContaining({ title: 'The provider resolver failed for this bot.' }),
    ]);
    expect(checks('broken').some((check) => check.title.includes('Instructions'))).toBe(
      checks('support').some((check) => check.title.includes('Instructions')),
    );
    expect(checks('moderated')[0]).toMatchObject({
      status: 'fail',
      title: "This bot can't run on OpenRouter.",
      fix: expect.stringContaining('moderation'),
    });
    expect(JSON.stringify(report)).not.toContain('lookup failed');
  });

  it('still names OPENAI_API_KEY when it is missing', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const { POST } = handler({ provider: () => openai() });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    expect(report.bots[0]?.checks[0]).toEqual({
      status: 'fail',
      title: 'OPENAI_API_KEY is not set where the app runs.',
      fix: "Add the key of the bot's OpenAI project to the app's environment.",
    });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("doesn't name OPENROUTER_API_KEY for a key given to openRouter()", async () => {
    upstream = (url) =>
      url.endsWith('/key') ? Response.json({ data: { limit: null } }) : Response.json({ data: [] });
    const handle = openRouter({ apiKey: OR_KEY, models: { 'vendor/model': {} } });
    const { POST } = handler({
      bots: [definition('support', { model: 'vendor/model' })],
      provider: () => handle,
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    const checks = report.bots[0]?.checks ?? [];
    expect(checks[1]?.title).toBe(
      'The apiKey given to openRouter() is valid, but it has no credit limit.',
    );
    expect(JSON.stringify(checks)).not.toContain('OPENROUTER_API_KEY');
  });
});

it('never logs what a failing function threw', async () => {
  const { POST } = createChatHandler({
    bots: [support],
    conversations: memoryConversations(),
    provider: () => {
      throw new Error('lookup failed');
    },
  });
  await message(POST, 'support');
  await settle();
  expect(errorLog).toHaveBeenCalled();
  expect(JSON.stringify(errorLog.mock.calls)).not.toContain('lookup failed');
});
