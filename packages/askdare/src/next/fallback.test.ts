import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore, AdminTurnRecord } from '../admin/port';
import { type BotDefinition, defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { StoredItem } from '../conversations/port';
import {
  FAKE_USAGE,
  type FakeAdapterOptions,
  type FakeStep,
  type ScriptedAdapter,
  scriptedAdapter,
} from '../model/fake-adapter';
import type { ModelProvider } from '../model/model-provider';
import { modelProvider } from '../model/model-provider';
import { openaiConversations } from '../openai/conversations';
import { openai } from '../openai/openai-provider';
import { doctorReportSchema } from '../protocol/doctor';
import type { ProtocolEvent } from '../protocol/events';
import type { ChatUsageReport } from '../server/usage-report';
import { defineTool } from '../tools/define-tool';
import { RESOLVER_TIMEOUT_MS } from './bot-gateways';
import {
  accessToken,
  doctor,
  evalCase,
  events,
  message,
  pending,
  post,
  SECRET,
  settle,
  today,
} from './chat-test-kit';
import {
  type ChatErrorReport,
  type ChatHandlerFallback,
  type ChatHandlerOptions,
  createChatHandler,
  type RouteHandler,
} from './create-chat-handler';

vi.mock('next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

/*
 * A fallback model (ADR-0047, decision 10) through createChatHandler, with an adapter for the bot
 * and another for its fallback: when a turn moves, what it reports, when it never moves, a
 * fallback that can't be had, the checks at startup and in doctor.
 */

const definition = (id: string, extra: Partial<BotDefinition> = {}) =>
  defineBot({ id, model: 'acme-model', instructions: 'Be brief.', ...extra } as BotDefinition);

const support = definition('support', { model: { id: 'acme-model', verbosity: 'low' } });

/** The bot's provider down for a while: the fake adapters classify it `temporary`. */
const down: FakeStep = [{ type: 'throw', error: new Error('503 Service Unavailable') }];

/** An answer, with a native copy of the adapter that wrote it. */
const said =
  (text: string, provider: string): FakeStep =>
  (call) => [
    { type: 'text', delta: text },
    {
      type: 'done',
      stop: 'end',
      items: [
        { id: 'm_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text }] },
        {
          id: 'n_1',
          type: 'native',
          provider,
          family: call.model,
          covers: ['m_1'],
          data: { said: text },
        },
      ],
      usage: FAKE_USAGE,
      model: `${call.model}-2026`,
    },
  ];

const acme = (script: readonly FakeStep[], options: FakeAdapterOptions = {}) =>
  scriptedAdapter(script, { id: 'acme', label: 'Acme', ...options });
const backup = (
  script: readonly FakeStep[] = [said('Hello from the fallback.', 'backup')],
  options: FakeAdapterOptions = {},
) =>
  scriptedAdapter(script, {
    id: 'backup',
    label: 'Backup',
    diagnose: async (request) => [{ status: 'ok', title: `Backup answers ${request.model}.` }],
    ...options,
  });

let reports: ChatErrorReport[];
let usage: ChatUsageReport[];

beforeEach(() => {
  pending.length = 0;
  reports = [];
  usage = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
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
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Fallback = NonNullable<ChatHandlerOptions['fallback']>;

function handler(
  bot: ScriptedAdapter,
  fallback: Fallback,
  options: Partial<ChatHandlerOptions> = {},
) {
  return createChatHandler({
    bots: [support],
    conversations: memoryConversations(),
    provider: modelProvider(bot),
    fallback,
    onError: (report) => void reports.push(report),
    onUsage: (report) => void usage.push(report),
    ...options,
  }).POST;
}

/** A visitor's turns in one conversation, each after the one before it. */
async function conversation(handle: RouteHandler, texts: readonly string[]) {
  const token = await accessToken(handle, 'support');
  let resumeToken: string | undefined;
  const turns: ProtocolEvent[][] = [];
  for (const text of texts) {
    const response = await handle(
      post(
        '/messages',
        { botId: 'support', text, ...(resumeToken ? { resumeToken } : {}) },
        { authorization: `Bearer ${token}` },
      ),
    );
    const seen = await events(response);
    const created = seen.find((event) => event.type === 'conversation.created');
    if (created?.type === 'conversation.created') resumeToken = created.resumeToken;
    turns.push(seen);
    await settle();
  }
  return turns;
}

const answered = (seen: readonly ProtocolEvent[]): string =>
  seen.map((event) => (event.type === 'text.delta' ? event.delta : '')).join('');
const errorOf = (seen: readonly ProtocolEvent[]) => seen.find((event) => event.type === 'error');

describe('a turn whose first call fails for a while', () => {
  it('moves to the fallback, with its own model and settings, and stores the message once', async () => {
    const bot = acme([down]);
    const spare = backup();
    const provider = modelProvider(spare);
    const fallback = vi.fn(
      (_context: { readonly botId: string }): ChatHandlerFallback => ({
        provider,
        model: { id: 'backup-model', reasoning: { effort: 'low' } },
      }),
    );
    const store = memoryConversations();
    const admin = memoryAdminStore();
    const recorded: AdminTurnRecord[] = [];
    const record: AdminStore = {
      ...admin,
      recordTurn: (turn, options) => {
        recorded.push(turn);
        return admin.recordTurn(turn, options);
      },
    };
    const handle = handler(bot, fallback, { conversations: store, admin: { store: record } });

    const [seen = []] = await conversation(handle, ['Hello?']);

    expect(answered(seen)).toBe('Hello from the fallback.');
    expect(errorOf(seen)).toBeUndefined();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0]?.[0]).toEqual({ botId: 'support' });
    expect(Object.isFrozen(fallback.mock.calls[0]?.[0])).toBe(true);
    expect(bot.calls).toHaveLength(1);
    expect(spare.calls).toHaveLength(1);
    expect(spare.calls[0]?.model).toBe('backup-model');
    expect(spare.calls[0]?.settings).toEqual({ reasoningEffort: 'low' });
    expect(bot.calls[0]?.settings).toEqual({ verbosity: 'low' });

    const conversationId = recorded[0]?.conversationId ?? '';
    const items = (await store.page(conversationId)).items;
    const visitor = items.filter((item) => item.type === 'message' && item.role === 'user');
    expect(visitor).toHaveLength(1);

    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      model: 'backup-model-2026',
      fallbackFrom: { model: 'acme-model', provider: 'acme' },
      provider: 'backup',
      outcome: 'completed',
    });
    expect(reports.map((report) => report.code)).toEqual(['upstream_error']);
    expect(recorded).toEqual([
      expect.objectContaining({ model: 'backup-model-2026', fallback: true }),
    ]);
    const { turns } = await admin.days({ from: today(), to: today() });
    expect(turns.map((row) => [row.model, row.turns, row.fallbackTurns])).toEqual([
      ['backup-model-2026', 1, 1],
    ]);
  });

  it('sends the fallback no native item of the bot’s adapter, and tries the bot’s model first again', async () => {
    const bot = acme([said('Hi from Acme.', 'acme'), down, said('Acme again.', 'acme')]);
    const spare = backup();
    const provider = modelProvider(spare);
    const handle = handler(bot, () => ({ provider, model: 'backup-model' }));

    const [first = [], moved = [], third = []] = await conversation(handle, [
      'Hello?',
      'Still there?',
      'And now?',
    ]);

    expect([answered(first), answered(moved), answered(third)]).toEqual([
      'Hi from Acme.',
      'Hello from the fallback.',
      'Acme again.',
    ]);
    expect(bot.calls).toHaveLength(3);
    expect(spare.calls).toHaveLength(1);
    const natives = (items: readonly StoredItem[] | undefined) =>
      (items ?? []).filter((item) => item.type === 'native').map((item) => item.provider);
    expect(natives(bot.calls[1]?.items)).toEqual(['acme']);
    expect(natives(spare.calls[0]?.items)).toEqual([]);
    // What was said reaches the fallback as text.
    expect(JSON.stringify(spare.calls[0]?.items)).toContain('Hi from Acme.');
    expect(usage.map((report) => report.fallbackFrom)).toEqual([
      undefined,
      { model: 'acme-model', provider: 'acme' },
      undefined,
    ]);
  });

  it('runs a tool round on the fallback, and ends with its own error when it fails there', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const weather = defineTool({
      name: 'get_weather',
      description: 'Current weather for a city.',
      input: z.object({ city: z.string() }),
      execute,
    });
    const bot = acme([down]);
    const calling: FakeStep = [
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
        model: 'backup-model-2026',
      },
    ];
    const spare = backup([calling, said('It is 12 °C.', 'backup')]);
    const provider = modelProvider(spare);
    const handle = handler(bot, () => ({ provider, model: 'backup-model' }), {
      bots: [definition('support', { tools: [weather], limits: { maxSteps: 3 } })],
    });
    const [seen = []] = await conversation(handle, ['Weather?']);
    expect(answered(seen)).toBe('It is 12 °C.');
    expect(execute).toHaveBeenCalledTimes(1);
    expect([bot.calls.length, spare.calls.length]).toEqual([1, 2]);

    const failing = backup([calling, down], {
      classify: () => ({ kind: 'configuration', advice: 'Check the backup key.' }),
    });
    const failingProvider = modelProvider(failing);
    const fallback = vi.fn(() => ({ provider: failingProvider, model: 'backup-model' }));
    const second = handler(acme([down]), fallback, {
      bots: [definition('support', { tools: [weather], limits: { maxSteps: 3 } })],
    });
    reports = [];
    const [ended = []] = await conversation(second, ['Weather?']);
    expect(errorOf(ended)).toMatchObject({ code: 'bot_unavailable' });
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(failing.calls).toHaveLength(2);
  });

  it('moves a playground turn like the chat’s, reported as the console’s', async () => {
    const adminSecret = 'cGxheWdyb3VuZC1hZG1pbi1zZWNyZXQtZm9yLXRlc3RzLTk4NzY1';
    vi.stubEnv('ADMIN_SECRET', adminSecret);
    const spare = backup();
    const provider = modelProvider(spare);
    const handle = handler(acme([down]), () => ({ provider, model: 'backup-model' }), {
      admin: { store: memoryAdminStore(), console: {} },
    });
    const session = await handle(post('/admin/api/session', { secret: adminSecret }));
    expect(session.status).toBe(200);
    const { token } = (await session.json()) as { token: string };
    const seen = await events(
      await handle(
        post(
          '/admin/api/message',
          { botId: 'support', text: 'Hi' },
          { authorization: `Bearer ${token}` },
        ),
      ),
    );
    await settle();
    expect(answered(seen)).toBe('Hello from the fallback.');
    expect(errorOf(seen)).toBeUndefined();
    expect(usage[0]).toMatchObject({
      source: 'console',
      model: 'backup-model-2026',
      fallbackFrom: { model: 'acme-model', provider: 'acme' },
    });
  });

  it('runs the function on every turn that needs it, never cached', async () => {
    const spare = backup([down]);
    const provider = modelProvider(spare);
    const fallback = vi.fn(() => ({ provider, model: 'backup-model' }));
    const handle = handler(acme([down]), fallback);
    await message(handle, 'support');
    await message(handle, 'support');
    await settle();
    expect(fallback).toHaveBeenCalledTimes(2);
    expect(spare.calls).toHaveLength(2);
  });
});

describe('a turn that stays on the bot’s model and ends with its error', () => {
  const tryOnce = async (bot: ScriptedAdapter, options: Partial<ChatHandlerOptions> = {}) => {
    const spare = backup();
    const provider = modelProvider(spare);
    const fallback = vi.fn(() => ({ provider, model: 'backup-model' }));
    const handle = handler(bot, fallback, options);
    const [seen = []] = await conversation(handle, ['Hello?']);
    expect(spare.calls).toHaveLength(0);
    expect(usage.every((report) => report.fallbackFrom === undefined)).toBe(true);
    return { seen, fallback };
  };
  const failingAs = (kind: string): FakeAdapterOptions => ({
    classify: () =>
      ({ kind, advice: 'Check the setup.' }) as ReturnType<ScriptedAdapter['classify']>,
  });

  it.each<[string, string, string]>([
    ['blocked', 'blocked', 'content_blocked'],
    ['configuration, such as a spend limit', 'configuration', 'bot_unavailable'],
    ['too_long', 'too_long', 'invalid_input'],
  ])('when the adapter classifies the failure %s', async (_, kind, code) => {
    const { seen, fallback } = await tryOnce(acme([down], failingAs(kind)));
    expect(errorOf(seen)).toMatchObject({ code });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('when the model declines the turn', async () => {
    const declined: FakeStep = [
      { type: 'text', delta: 'I can’t help with that.' },
      {
        type: 'done',
        stop: 'refusal',
        items: [
          {
            id: 'm_1',
            type: 'message',
            role: 'assistant',
            parts: [{ type: 'refusal', text: 'I can’t help with that.' }],
          },
        ],
        usage: FAKE_USAGE,
        model: 'acme-model-2026',
      },
    ];
    const { seen, fallback } = await tryOnce(acme([declined]));
    expect(seen.find((event) => event.type === 'message.end')).toMatchObject({
      reason: 'content_filter',
    });
    expect(fallback).not.toHaveBeenCalled();
  });

  it.each<[string, FakeStep]>([
    ['text', [{ type: 'text', delta: 'Hel' }, ...(down as readonly never[])]],
    ['reasoning', [{ type: 'reasoning', delta: 'Thinking.' }, ...(down as readonly never[])]],
  ])('when the call failed after %s reached the visitor', async (_, step) => {
    const { seen, fallback } = await tryOnce(acme([step]));
    expect(errorOf(seen)).toMatchObject({ code: 'upstream_error' });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('when the call failed on step 2, after a tool ran', async () => {
    const execute = vi.fn(() => ({ tempC: 12 }));
    const weather = defineTool({
      name: 'get_weather',
      description: 'Current weather for a city.',
      input: z.object({ city: z.string() }),
      execute,
    });
    const calling: FakeStep = [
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
        model: 'acme-model-2026',
      },
    ];
    const { seen, fallback } = await tryOnce(acme([calling, down]), {
      bots: [definition('support', { tools: [weather] })],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(errorOf(seen)).toMatchObject({ code: 'upstream_error' });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('in an eval turn', async () => {
    const spare = backup();
    const provider = modelProvider(spare);
    const fallback = vi.fn(() => ({ provider, model: 'backup-model' }));
    const handle = handler(acme([down]), fallback, { eval: {} });
    const response = await evalCase(handle, 'support');
    // The bot's own failure, as for a bot without a fallback.
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).toContain('upstream_error');
    expect(fallback).not.toHaveBeenCalled();
    expect(spare.calls).toHaveLength(0);
  });
});

describe('a fallback that can’t be had', () => {
  const spare = backup();
  const provider = modelProvider(spare);
  const refusing = backup([], {
    model: (id) => (id === 'backup-model' ? { replies: 'after' } : (undefined as never)),
  });
  const refusingProvider = modelProvider(refusing);

  it('leaves the turn with the bot’s own error when the function returns undefined', async () => {
    const handle = handler(acme([down]), () => undefined);
    const [seen = []] = await conversation(handle, ['Hello?']);
    expect(errorOf(seen)).toMatchObject({ code: 'upstream_error' });
    expect(reports.map((report) => report.code)).toEqual(['upstream_error']);
  });

  it.each<[string, () => unknown, string]>([
    [
      'throws',
      () => {
        throw new Error('lookup failed');
      },
      'The fallback resolver failed for bot "support".',
    ],
    [
      'rejects',
      () => Promise.reject(new Error('lookup failed')),
      'The fallback resolver failed for bot "support".',
    ],
    [
      'returns no provider',
      () => ({ model: 'backup-model' }),
      'The fallback resolver returned something other than { provider, model } for bot "support".',
    ],
    [
      'returns a provider without a model around it',
      () => provider,
      'The fallback resolver returned something other than { provider, model } for bot "support".',
    ],
    [
      'returns a key',
      () => ({ provider: 'sk-proj-lookupResult', model: 'backup-model' }),
      'The fallback resolver returned something other than { provider, model } for bot "support".',
    ],
    [
      'returns no model',
      () => ({ provider }),
      'The fallback resolver returned an invalid model for bot "support".',
    ],
    [
      'returns a model with a setting defineBot refuses',
      () => ({ provider, model: { id: 'backup-model', verbosity: 'loud' } }),
      'The fallback resolver returned an invalid model for bot "support".',
    ],
    [
      'returns a model its provider doesn’t describe',
      () => ({ provider: refusingProvider, model: 'unknown-model' }),
      'The fallback model of bot "support" can\'t run on Backup.',
    ],
    [
      'returns openai() with an empty key',
      () => ({ provider: openai({ apiKey: '' }), model: 'backup-model' }),
      'Bot "support": the apiKey given to openai() in fallback is empty.',
    ],
    [
      'returns openai(), whose variable isn’t set',
      () => ({ provider: openai(), model: 'backup-model' }),
      'Bot "support": fallback is openai() without an apiKey, and OPENAI_API_KEY is not set.',
    ],
  ])('ends with the bot’s own error when the function %s, and reports why', async (_, fn, why) => {
    const handle = handler(acme([down]), fn as Fallback);
    const [seen = []] = await conversation(handle, ['Hello?']);
    expect(errorOf(seen)).toMatchObject({ code: 'upstream_error' });
    expect(reports.map((report) => report.code)).toEqual(['bot_unavailable', 'upstream_error']);
    expect(reports[0]?.message).toContain(why);
    expect(JSON.stringify(reports)).not.toContain('lookup failed');
    expect(JSON.stringify(reports)).not.toContain('sk-proj');
    expect(spare.calls).toHaveLength(0);
    expect(refusing.calls).toHaveLength(0);
  });

  it('checks the bot once per handle and model, and keeps a failure', async () => {
    const model = vi.fn((id: string) =>
      id === 'backup-model' ? { replies: 'after' as const } : (undefined as never),
    );
    const checked = modelProvider(backup([], { model }));
    const handle = handler(acme([down]), () => ({ provider: checked, model: 'unknown-model' }));
    await conversation(handle, ['Hello?']);
    await conversation(handle, ['Hello again?']);
    expect(model.mock.calls.filter(([id]) => id === 'unknown-model')).toHaveLength(1);
    expect(reports.filter((report) => report.code === 'bot_unavailable')).toHaveLength(2);
  });

  it('ends with the bot’s own error when the function takes longer than 10 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fallback = vi.fn(() => new Promise<ChatHandlerFallback>(() => {}));
    const handle = handler(acme([down]), fallback);
    const answer = message(handle, 'support').then(events);
    await vi.waitFor(() => expect(fallback).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(RESOLVER_TIMEOUT_MS);
    const seen = await answer;
    vi.useRealTimers();
    await settle();
    expect(errorOf(seen)).toMatchObject({ code: 'upstream_error' });
    expect(reports[0]?.message).toContain(
      'The fallback resolver took longer than 10 s for bot "support".',
    );
  });
});

describe('createChatHandler with fallback', () => {
  const provider: ModelProvider = modelProvider(backup());
  const fallback: Fallback = () => ({ provider, model: 'backup-model' });

  /** Options as a case names them, `undefined` standing for one left out. */
  type Loose = { readonly [K in keyof ChatHandlerOptions]?: ChatHandlerOptions[K] | undefined };

  it.each<[string, Loose, RegExp]>([
    [
      'a fallback that isn’t a function',
      { fallback: { provider, model: 'backup-model' } as unknown as Fallback },
      /fallback must be a function/,
    ],
    [
      'no conversations',
      { conversations: undefined },
      /fallback needs a conversation store that keeps items/,
    ],
    [
      'openaiConversations()',
      { conversations: openaiConversations() },
      /A conversation kept at OpenAI can't continue on another model/,
    ],
    [
      'a bot with attachments and no files',
      { bots: [definition('support', { attachments: {} })] },
      /Bot "support" turns attachments on, which with fallback need files.*OpenAI Files belong to one key/s,
    ],
  ])('refuses %s when the route loads', (_, options, error) => {
    const create = () =>
      createChatHandler({
        bots: [support],
        conversations: memoryConversations(),
        fallback,
        ...options,
      } as ChatHandlerOptions);
    expect(create).toThrow(TypeError);
    expect(create).toThrow(error);
  });

  it('accepts a bot without a provider of its own, on OpenAI', () => {
    expect(() =>
      createChatHandler({ bots: [support], conversations: memoryConversations(), fallback }),
    ).not.toThrow();
  });
});

describe('the doctor with fallback', () => {
  it('leaves voice, moderation and eval to the bot’s own provider', async () => {
    // OpenAI has all three, the fallback's adapter none.
    const bot = definition('support', {
      voice: { model: 'test-transcribe' },
      moderation: { model: 'test-moderation' },
    });
    const handle = createChatHandler({
      bots: [bot],
      conversations: memoryConversations(),
      provider: openai({ apiKey: 'sk-test' }),
      fallback: () => ({ provider: modelProvider(backup()), model: 'backup-model' }),
      eval: { serviceTier: 'flex' },
    }).POST;
    const report = doctorReportSchema.parse(await (await doctor(handle)).json());
    const titles = report.bots[0]?.checks.map((check) => check.title);
    expect(titles).toContain('Backup answers backup-model.');
    expect(titles).not.toContain("This bot's fallback model can't run on Backup.");
  });

  it('says where a bot’s conversation goes, then checks the fallback with its model', async () => {
    const provider = modelProvider(backup());
    const bots = [support, definition('broken'), definition('refused'), definition('none')];
    const refusing = modelProvider(
      backup([], {
        model: (id) => (id === 'backup-model' ? { replies: 'after' } : (undefined as never)),
      }),
    );
    const handle = handler(
      acme([]),
      ({ botId }) => {
        if (botId === 'broken') throw new Error('lookup failed');
        if (botId === 'refused') return { provider: refusing, model: 'unknown-model' };
        if (botId === 'none') return undefined;
        return { provider, model: { id: 'backup-model', reasoning: { effort: 'low' } } };
      },
      { bots },
    );
    const report = doctorReportSchema.parse(await (await doctor(handle)).json());
    const checks = (id: string) => report.bots.find((bot) => bot.id === id)?.checks ?? [];
    const titles = checks('support').map((check) => check.title);
    const line = titles.indexOf(
      "When acme-model fails for a while, this bot's conversation goes to backup-model on Backup (fallback).",
    );
    expect(line).toBeGreaterThan(0);
    expect(titles[line - 1]).toBe('The fake provider answers.');
    expect(titles[line + 1]).toBe('Backup answers backup-model.');
    expect(checks('broken')).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        title: 'The fallback resolver failed for this bot.',
      }),
    );
    expect(checks('refused')).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        title: "This bot's fallback model can't run on Backup.",
        fix: expect.stringContaining('unknown-model'),
      }),
    );
    expect(checks('none').some((check) => check.title.includes('fallback'))).toBe(false);
    expect(JSON.stringify(report)).not.toContain('lookup failed');
  });
});
