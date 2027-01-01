import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { type BotDefinition, defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import { memoryStore } from '../limits/store';
import { scriptedAdapter } from '../model/fake-adapter';
import { modelProvider } from '../model/model-provider';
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
  events,
  message,
  pending,
  SECRET,
  settle,
  today,
  upstreamCalls,
} from './chat-test-kit';
import {
  type ChatErrorReport,
  type ChatHandlerOptions,
  type ChatHandlerServicesOptions,
  createChatHandler,
} from './create-chat-handler';
import type { ServiceName } from './services';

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
const KEY_S = 'sk-proj-keyOfTheServicesSSSSSSSSSSSSSSSSSSSSSS';
const OR_KEY = 'sk-or-v1-keyOfOpenRouterCCCCCCCCCCCCCCCCCCCCCC';
const MODEL = 'vendor/model';
const models = { [MODEL]: {} };

const definition = (id: string, extra: Partial<BotDefinition> = {}) =>
  defineBot({ id, model: MODEL, instructions: 'Be brief.', ...extra } as BotDefinition);

const voice = { model: 'gpt-transcribe', maxSeconds: 10 };
const moderation = { model: 'omni-moderation' };
const voiced = definition('support', { voice });
const moderated = definition('support', { moderation });
const both = definition('support', { voice, moderation });

const rejected = () =>
  Response.json(
    { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error' } },
    { status: 401 },
  );
const moderations = (flagged: boolean) =>
  Response.json({
    id: 'modr_1',
    model: 'omni-moderation',
    results: [{ flagged, categories: { harassment: flagged }, category_scores: {} }],
  });

/** OpenAI's services answer, everything else rejects the key. */
const serving = (url: string): Response => {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/audio/transcriptions')) {
    return Response.json({ text: 'Hello', usage: { type: 'duration', seconds: 1 } });
  }
  if (pathname.endsWith('/moderations')) return moderations(false);
  return rejected();
};

let fetched: MockInstance<typeof fetch>;
let upstream: (url: string) => Response;
let errorLog: MockInstance<typeof console.error>;
let reports: ChatErrorReport[];
let store: ReturnType<typeof memoryStore>;

function handler(options: Partial<ChatHandlerOptions>) {
  return createChatHandler({
    bots: [both],
    conversations: memoryConversations(),
    provider: openRouter({ apiKey: OR_KEY, models }),
    onError: (report) => void reports.push(report),
    limits: { store },
    ...options,
  });
}

const calls = () => upstreamCalls(fetched.mock.calls);
const keysTo = (path: string) =>
  calls()
    .filter((call) => new URL(call.url).pathname.endsWith(path))
    .map((call) => call.authorization);
const reachedOpenRouter = () =>
  calls().some((call) => new URL(call.url).hostname === 'openrouter.ai');

async function reserved(key: string): Promise<number> {
  return (await store.hit(key, 86_400_000, 0)).count;
}

beforeEach(() => {
  pending.length = 0;
  reports = [];
  store = memoryStore();
  upstream = serving;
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
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a bot on a provider without the service (ADR-0047, decision 6)', () => {
  it.each([
    ['voice', voiced, /Bot "support".*services\.transcription/s],
    ['moderation', moderated, /Bot "support".*services\.moderation/s],
  ])('is refused with %s on openRouter(), even with OPENAI_API_KEY set', (_, bot, option) => {
    const create = () => handler({ bots: [bot] });
    expect(create).toThrow(TypeError);
    expect(create).toThrow(option);
  });

  it('starts once the app names the services', () => {
    const speech = openai({ apiKey: KEY_S });
    expect(() =>
      handler({ bots: [both], services: { transcription: speech, moderation: speech } }),
    ).not.toThrow();
  });

  it.each([
    ['voice', voiced, /services\.transcription/],
    ['moderation', moderated, /services\.moderation/],
  ])(
    'answers bot_unavailable on every message with %s and a provider function',
    async (_, bot, option) => {
      const handle = openRouter({ apiKey: OR_KEY, models });
      const { POST } = handler({ bots: [bot], provider: () => handle });
      for (const _turn of [1, 2]) {
        expect((await message(POST, 'support')).status).toBe(503);
      }
      await settle();
      expect(fetched).not.toHaveBeenCalled();
      expect(reports).toHaveLength(2);
      for (const report of reports) {
        expect(report.code).toBe('bot_unavailable');
        expect(report.message).toMatch(option);
      }
    },
  );
});

describe('the services option, checked when the route loads', () => {
  const start = (services: unknown) => () =>
    createChatHandler({
      bots: [definition('support')],
      conversations: memoryConversations(),
      services,
    } as ChatHandlerOptions);

  it('refuses another provider as an entry', () => {
    const create = start({ transcription: openRouter({ apiKey: OR_KEY, models }) });
    expect(create).toThrow(TypeError);
    expect(create).toThrow(
      '[askdare] services.transcription must be openai() from @boldare/askdare/next: OpenRouter has no transcription.',
    );
  });

  it('refuses a value that is not a provider, without quoting it', () => {
    const create = start({ moderation: KEY_S });
    expect(create).toThrow(TypeError);
    expect(create).toThrow('[askdare] services.moderation must be openai(), or a function');
    expect(create).not.toThrow(KEY_S);
  });

  it.each(['webSearch', 'embeddings'])('refuses %s, which is not a service', (key) => {
    const create = start({ [key]: openai({ apiKey: KEY_S }) });
    expect(create).toThrow(TypeError);
    expect(create).toThrow(`"${key}"`);
    expect(create).toThrow(/transcription and moderation/);
  });

  it.each<[string, () => unknown]>([
    ['a provider', () => openai({ apiKey: KEY_S })],
    ['a function', () => () => openai({ apiKey: KEY_S })],
    ['null', () => null],
    ['a list', () => [openai({ apiKey: KEY_S })]],
  ])('refuses services given as %s', (_, services) => {
    expect(start(services())).toThrow(TypeError);
    expect(start(services())).toThrow(/^\[askdare\] services /);
  });

  it('counts an entry given as undefined as absent', async () => {
    const speech = openai({ apiKey: KEY_S });
    expect(() =>
      handler({ bots: [both], services: { transcription: undefined, moderation: speech } }),
    ).toThrow(/services\.transcription/);
    const { POST } = createChatHandler({
      bots: [definition('support', { model: 'gpt-test', voice })],
      conversations: memoryConversations(),
      limits: { store },
      services: { transcription: undefined, moderation: undefined },
    });
    expect((await dictation(POST, 'support')).status).toBe(200);
    expect(keysTo('/audio/transcriptions')).toEqual(['Bearer sk-proj-fromTheEnvironment']);
  });
});

describe('a named service', () => {
  it('transcribes a dictation with its own key, and nothing reaches OpenRouter', async () => {
    const { POST } = handler({
      bots: [voiced],
      services: { transcription: openai({ apiKey: KEY_S }) },
    });
    const response = await dictation(POST, 'support');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: 'Hello' });
    // Before an upload, the SDK fetches `data:,` to learn a custom fetch's Response class.
    expect(calls().filter((call) => !call.url.startsWith('data:'))).toEqual([
      expect.objectContaining({
        url: expect.stringMatching(/^https:\/\/api\.openai\.com\/v1\/audio\/transcriptions/),
        authorization: `Bearer ${KEY_S}`,
        redirect: 'manual',
      }),
    ]);
    expect(reachedOpenRouter()).toBe(false);
  });

  it('moderates a message with its own key before the model gets it', async () => {
    const { POST } = handler({
      bots: [moderated],
      services: { moderation: openai({ apiKey: KEY_S }) },
    });
    await message(POST, 'support');
    await settle();
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/responses')).toEqual([`Bearer ${OR_KEY}`]);
  });

  it('blocks a flagged message, which never reaches OpenRouter', async () => {
    upstream = (url) =>
      new URL(url).pathname.endsWith('/moderations') ? moderations(true) : rejected();
    const { POST } = handler({
      bots: [moderated],
      services: { moderation: openai({ apiKey: KEY_S }) },
    });
    const sent = await events(await message(POST, 'support'));
    await settle();
    expect(sent).toContainEqual(
      expect.objectContaining({ type: 'error', code: 'content_blocked' }),
    );
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
    expect(reachedOpenRouter()).toBe(false);
  });

  it('moderates an eval case with its own key', async () => {
    const { POST } = handler({
      bots: [moderated],
      services: { moderation: openai({ apiKey: KEY_S }) },
      eval: {},
    });
    await evalCase(POST, 'support');
    await settle();
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
  });

  it('serves a bot on OpenAI too, which answers with its own key', async () => {
    const speech = openai({ apiKey: KEY_S });
    const { POST } = handler({
      bots: [definition('support', { model: 'gpt-test', voice, moderation })],
      provider: openai({ apiKey: KEY_A }),
      services: { transcription: speech, moderation: speech },
    });
    await message(POST, 'support');
    await settle();
    expect((await dictation(POST, 'support')).status).toBe(200);
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/audio/transcriptions')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/responses')).toEqual([`Bearer ${KEY_A}`]);
  });

  it('lets a message pass when moderation fails upstream, and logs the code only', async () => {
    upstream = (url) =>
      new URL(url).pathname.endsWith('/moderations')
        ? Response.json(
            { error: { message: `The server had an error with ${KEY_S}.`, type: 'server_error' } },
            { status: 500, headers: { 'retry-after-ms': '1' } },
          )
        : rejected();
    const { POST } = handler({
      bots: [moderated],
      services: { moderation: openai({ apiKey: KEY_S }) },
    });
    await message(POST, 'support');
    await settle();
    expect(keysTo('/moderations').length).toBeGreaterThan(0);
    expect(reachedOpenRouter()).toBe(true);
    const lines = errorLog.mock.calls.filter((call) =>
      String(call[0]).includes('moderation failed'),
    );
    expect(lines).toEqual([
      [expect.stringMatching(/^\[askdare\] moderation failed, so the message passed: [a-z_]+$/)],
    ]);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('server had an error');
  });
});

describe('a services function', () => {
  const speech = openai({ apiKey: KEY_S });

  it('gets the ID of a registered bot and nothing else', async () => {
    const transcriber = vi.fn((_context: { readonly botId: string }) => speech);
    const moderator = vi.fn((_context: { readonly botId: string }) => speech);
    const { POST } = handler({ services: { transcription: transcriber, moderation: moderator } });
    expect((await dictation(POST, 'support')).status).toBe(200);
    for (const service of [transcriber, moderator]) {
      const [context] = service.mock.calls[0] ?? [];
      expect(Object.keys(context ?? {})).toEqual(['botId']);
      expect(context).toEqual({ botId: 'support' });
      expect(Object.isFrozen(context)).toBe(true);
    }
  });

  it('runs for every operation that needs it, never cached by askdare', async () => {
    const transcriber = vi.fn(() => speech);
    const moderator = vi.fn(() => speech);
    const { POST } = handler({
      bots: [voiced, definition('moderated', { moderation })],
      services: { transcription: transcriber, moderation: moderator },
    });
    await dictation(POST, 'support');
    await dictation(POST, 'support');
    await message(POST, 'moderated');
    await message(POST, 'moderated');
    await settle();
    expect(transcriber).toHaveBeenCalledTimes(2);
    expect(moderator).toHaveBeenCalledTimes(2);
    expect(keysTo('/audio/transcriptions')).toEqual([`Bearer ${KEY_S}`, `Bearer ${KEY_S}`]);
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`, `Bearer ${KEY_S}`]);
  });

  it('builds one client for one handle, whichever service returns it', async () => {
    const { POST } = handler({
      services: { transcription: () => speech, moderation: () => speech },
    });
    await message(POST, 'support');
    await dictation(POST, 'support');
    await message(POST, 'support');
    await settle();
    expect(createOpenAIGateway).toHaveBeenCalledOnce();
  });

  it('never runs the transcription function for a text message', async () => {
    const transcriber = vi.fn(() => speech);
    const { POST } = handler({ bots: [voiced], services: { transcription: transcriber } });
    await message(POST, 'support');
    await settle();
    expect(transcriber).not.toHaveBeenCalled();
  });
});

describe.each<ServiceName>(['transcription', 'moderation'])(
  'a services.%s function that fails',
  (service) => {
    const bot = service === 'transcription' ? voiced : moderated;
    const send = service === 'transcription' ? dictation : message;
    const reservation = () =>
      `${service === 'transcription' ? 'ask:vs' : 'ask:t'}:support:${today()}`;
    const services = (entry: unknown): ChatHandlerServicesOptions => ({
      [service]: entry as ChatHandlerServicesOptions[ServiceName],
    });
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
        () => ({ apiKey: KEY_S }),
        'returned something other than a provider for bot "support"',
      ],
      [
        'returns openRouter()',
        () => openRouter({ apiKey: OR_KEY, models }),
        `returned OpenRouter for bot "support", which has no ${service}`,
      ],
    ])('answers bot_unavailable when it %s', async (_, resolver, said) => {
      const { POST } = handler({ bots: [bot], services: services(resolver) });
      const response = await send(POST, 'support');
      await settle();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: 'bot_unavailable' } });
      expect(fetched).not.toHaveBeenCalled();
      expect(await reserved(reservation())).toBe(0);
      expect(reports).toEqual([
        expect.objectContaining({
          code: 'bot_unavailable',
          message: expect.stringContaining(`The services.${service} resolver ${said}`),
        }),
      ]);
      expect(JSON.stringify(reports)).not.toMatch(/lookup failed|sk-/);
    });

    it('answers bot_unavailable when it takes longer than 10 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const resolver = vi.fn(() => never);
      const { POST } = handler({ bots: [bot], services: services(resolver) });
      const answer = send(POST, 'support');
      await vi.waitFor(() => expect(resolver).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(RESOLVER_TIMEOUT_MS);
      const response = await answer;
      await settle();
      expect(response.status).toBe(503);
      expect(fetched).not.toHaveBeenCalled();
      expect(await reserved(reservation())).toBe(0);
      expect(reports[0]?.message).toContain(
        `The services.${service} resolver took longer than 10 s for bot "support"`,
      );
    });

    it.each<[string, () => ModelProvider, string, string]>([
      // The variable is set: a given key never falls back to it.
      [
        "openai({ apiKey: '' })",
        () => openai({ apiKey: '' }),
        'sk-proj-fromTheEnvironment',
        `openai() in services.${service}`,
      ],
      [
        'openai() without OPENAI_API_KEY',
        () => openai(),
        '',
        `services.${service} is openai() without an apiKey`,
      ],
    ])('answers bot_unavailable for %s, naming the option', async (_, entry, variable, said) => {
      vi.stubEnv('OPENAI_API_KEY', variable);
      const { POST } = handler({ bots: [bot], services: services(entry()) });
      const response = await send(POST, 'support');
      await settle();
      expect(response.status).toBe(503);
      expect(fetched).not.toHaveBeenCalled();
      expect(await reserved(reservation())).toBe(0);
      expect(reports[0]?.code).toBe('bot_unavailable');
      expect(reports[0]?.message).toContain(said);
    });
  },
);

describe("a provider function's own words, with services", () => {
  it.each<[string, () => unknown, string]>([
    [
      'returns undefined',
      () => undefined,
      'The provider resolver returned no provider for bot "support".',
    ],
    [
      'throws',
      () => {
        throw new Error('lookup failed');
      },
      'The provider resolver failed for bot "support".',
    ],
    [
      'returns something else',
      () => ({}),
      'The provider resolver returned something other than a provider for bot "support".',
    ],
  ])('stay as docs/providers.md quotes them when it %s', async (_, resolver, said) => {
    const speech = openai({ apiKey: KEY_S });
    const { POST } = handler({
      provider: resolver as NonNullable<ChatHandlerOptions['provider']>,
      services: { transcription: speech, moderation: speech },
    });
    await message(POST, 'support');
    await settle();
    expect(reports.map((report) => report.message)).toEqual([said]);
  });

  it('stay as docs/providers.md quotes them when it takes longer than 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const resolver = vi.fn(() => new Promise<ModelProvider>(() => {}));
    const speech = openai({ apiKey: KEY_S });
    const { POST } = handler({
      provider: resolver,
      services: { transcription: speech, moderation: speech },
    });
    const answer = message(POST, 'support');
    await vi.waitFor(() => expect(resolver).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(RESOLVER_TIMEOUT_MS);
    await answer;
    await settle();
    expect(reports.map((report) => report.message)).toEqual([
      'The provider resolver took longer than 10 s for bot "support".',
    ]);
  });
});

describe('the doctor with services', () => {
  const doctorUpstream = (url: string): Response => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'openrouter.ai') {
      return pathname.endsWith('/key')
        ? Response.json({ data: { limit: null } })
        : Response.json({ data: [] });
    }
    const model = /\/models\/([^/]+)$/.exec(pathname)?.[1];
    if (model !== undefined) {
      return Response.json({ id: model, object: 'model', created: 0, owned_by: 'openai' });
    }
    if (pathname.endsWith('/audio/transcriptions')) return Response.json({ text: '' });
    if (pathname.endsWith('/moderations')) return moderations(false);
    return rejected();
  };
  const TRANSCRIBED =
    "This bot's recordings go to OpenAI for transcription (services.transcription).";

  beforeEach(() => {
    upstream = doctorUpstream;
  });

  it("checks each service with its own key, after a line that says where the bot's data goes", async () => {
    const speech = openai({ apiKey: KEY_S });
    const { POST } = handler({ services: { transcription: speech, moderation: speech } });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    const titles = (report.bots[0]?.checks ?? []).map((check) => check.title);
    const transcribed = titles.indexOf(TRANSCRIBED);
    expect(transcribed).toBeGreaterThan(0);
    expect(titles.slice(transcribed, transcribed + 3)).toEqual([
      TRANSCRIBED,
      'Model gpt-transcribe is available.',
      'The key can transcribe speech.',
    ]);
    const moderatedLine = "This bot's messages go to OpenAI for moderation (services.moderation).";
    const checked = titles.indexOf(moderatedLine);
    expect(titles.slice(checked, checked + 2)).toEqual([
      moderatedLine,
      'The key can moderate text with omni-moderation.',
    ]);
    expect(keysTo('/models/gpt-transcribe')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/audio/transcriptions')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
  });

  it("never asks a bot's own OpenAI key to transcribe", async () => {
    const { POST } = handler({
      bots: [definition('support', { model: 'gpt-test', voice })],
      provider: openai({ apiKey: KEY_A }),
      services: { transcription: openai({ apiKey: KEY_S }) },
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    expect(keysTo('/models/gpt-test')).toEqual([`Bearer ${KEY_A}`]);
    expect(keysTo('/models/gpt-transcribe')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/audio/transcriptions')).toEqual([`Bearer ${KEY_S}`]);
    const titles = (report.bots[0]?.checks ?? []).map((check) => check.title);
    expect(titles.filter((title) => title === 'The key can transcribe speech.')).toHaveLength(1);
    expect(titles.indexOf(TRANSCRIBED)).toBeLessThan(
      titles.indexOf('The key can transcribe speech.'),
    );
  });

  it.each([
    ['output', 'answers'],
    ['both', 'messages and answers'],
  ] as const)('says what moderation checks with check: %s', async (check, what) => {
    const { POST } = handler({
      bots: [definition('support', { moderation: { ...moderation, check } })],
      services: { moderation: openai({ apiKey: KEY_S }) },
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    expect(report.bots[0]?.checks).toContainEqual({
      status: 'ok',
      title: `This bot's ${what} go to OpenAI for moderation (services.moderation).`,
    });
  });

  it('gives a transcription function that fails one failed check in place of its own', async () => {
    const { POST } = handler({
      services: {
        transcription: () => {
          throw new Error('lookup failed');
        },
        moderation: openai({ apiKey: KEY_S }),
      },
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    const checks = report.bots[0]?.checks ?? [];
    expect(checks).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        title: 'The services.transcription resolver failed for this bot.',
        fix: expect.stringContaining('services.transcription'),
      }),
    );
    expect(checks.map((check) => check.title)).not.toContain(TRANSCRIBED);
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
    expect(keysTo('/audio/transcriptions')).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('lookup failed');
  });

  it("gives a moderation function that fails one failed check in place of the bot's", async () => {
    const { POST } = handler({
      services: {
        transcription: openai({ apiKey: KEY_S }),
        moderation: () => {
          throw new Error('lookup failed');
        },
      },
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    const failed = (report.bots[0]?.checks ?? []).filter((check) => check.status === 'fail');
    expect(failed).toEqual([
      expect.objectContaining({ title: 'The services.moderation resolver failed for this bot.' }),
    ]);
    expect(keysTo('/audio/transcriptions')).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('lookup failed');
  });

  it("warns about instructions that change before the services' lines, on an append-only adapter", async () => {
    let reads = 0;
    const { POST } = handler({
      bots: [definition('support', { moderation, instructions: () => `Read ${++reads}.` })],
      provider: modelProvider(scriptedAdapter([], { id: 'acme', label: 'Acme', appendOnly: true })),
      services: { moderation: openai({ apiKey: KEY_S }) },
    });
    const report = doctorReportSchema.parse(await (await doctor(POST)).json());
    const checks = report.bots[0]?.checks ?? [];
    const titles = checks.map((check) => check.title);
    const changed = titles.indexOf(
      'The instructions changed between two reads at least a second apart.',
    );
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(checks[changed]).toMatchObject({ status: 'warn', fix: expect.stringContaining('Acme') });
    expect(changed).toBeLessThan(
      titles.indexOf("This bot's messages go to OpenAI for moderation (services.moderation)."),
    );
    expect(keysTo('/moderations')).toEqual([`Bearer ${KEY_S}`]);
  });
});
