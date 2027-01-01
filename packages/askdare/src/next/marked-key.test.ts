/*
 * ADR-0047, decision 7: a marked key goes through every failure of a provider and its function,
 * and must show up in no log line, hook report, HTTP response or doctor report.
 */
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BotDefinition, defineBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import { openai } from '../openai/openai-provider';
import type { ModelProvider } from '../openai/profiles/model-provider';
import { openRouter } from '../openai/profiles/open-router';
import { dictation, doctor, message, pending, SECRET, settle } from './chat-test-kit';
import {
  type ChatHandlerOptions,
  type ChatHandlerServicesOptions,
  createChatHandler,
  type RouteHandler,
} from './create-chat-handler';

vi.mock('next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

const MARKER = 'Mk7Qz2Wx9Lp4Rt6Yv8Bn3Hd5Jf0Gs1Ka';
const OPENAI_KEY = `sk-proj-${MARKER}`;
const OR_KEY = `sk-or-v1-${MARKER}`;
const MODEL = 'vendor/model';

const definition = (id: string, extra: Partial<BotDefinition> = {}) =>
  defineBot({ id, model: MODEL, instructions: 'Be brief.', ...extra } as BotDefinition);

/** Upstream answers that quote the key they were sent, as some error messages do. */
type Upstream = (authorization: string) => Response;

const quoting =
  (status: number): Upstream =>
  (authorization) =>
    Response.json(
      {
        error: {
          message: `Incorrect API key provided: ${authorization}.`,
          type: 'invalid_request_error',
          code: null,
        },
      },
      { status, headers: { 'retry-after-ms': '1' } },
    );

const redirecting: Upstream = (authorization) =>
  new Response(`Moved for ${authorization}`, {
    status: 307,
    headers: { location: `https://elsewhere.example.com/?key=${authorization}` },
  });

/** OpenRouter's key down for a while, and every other key answered with `other`. */
const routerDown =
  (other: number): Upstream =>
  (authorization) =>
    quoting(authorization.includes(OR_KEY) ? 503 : other)(authorization);

/** What a scenario sends, and which part of the app it reaches. */
interface Scenario {
  readonly bots: readonly ReturnType<typeof definition>[];
  readonly provider: NonNullable<ChatHandlerOptions['provider']>;
  readonly services?: ChatHandlerServicesOptions;
  readonly fallback?: ChatHandlerOptions['fallback'];
  readonly upstream?: Upstream | 'unreachable';
  readonly action: 'message' | 'dictation' | 'doctor';
}

const thrown = (): never => {
  const error = new Error(`The lookup failed for ${MARKER}.`);
  error.name = `Lookup${MARKER}`;
  throw Object.assign(error, { key: MARKER, apiKey: OPENAI_KEY });
};

const support = definition('support');
const moderated = definition('support', { moderation: { model: 'omni-moderation' } });
const voiced = definition('support', { voice: { model: 'gpt-transcribe', maxSeconds: 10 } });
const models = { [MODEL]: {} };
const servedBoth = {
  voice: { model: 'gpt-transcribe', maxSeconds: 10 },
  moderation: { model: 'omni-moderation' },
};

const statuses = [401, 402, 429, 500];
const upstreams: [string, Upstream | 'unreachable'][] = [
  ...statuses.map((status): [string, Upstream] => [`${status}`, quoting(status)]),
  ['a redirect', redirecting],
  ['a connection error', 'unreachable'],
];
const providers: [string, () => ModelProvider][] = [
  ['openai({ apiKey })', () => openai({ apiKey: OPENAI_KEY })],
  ['openRouter({ apiKey })', () => openRouter({ apiKey: OR_KEY, models })],
];

const scenarios: [string, Scenario][] = [
  ['a function that throws', { bots: [support], provider: thrown, action: 'message' }],
  [
    'a function that rejects',
    { bots: [support], provider: async () => thrown(), action: 'message' },
  ],
  [
    'a function that returns undefined',
    {
      bots: [support],
      provider: (() => undefined) as unknown as Scenario['provider'],
      action: 'message',
    },
  ],
  [
    'a function that returns the key',
    {
      bots: [support],
      provider: (() => OPENAI_KEY) as unknown as Scenario['provider'],
      action: 'message',
    },
  ],
  [
    'a provider the bot fails its check on',
    { bots: [moderated], provider: () => openRouter({ apiKey: OR_KEY }), action: 'message' },
  ],
  [
    "openai({ apiKey: '' })",
    { bots: [support], provider: openai({ apiKey: '' }), action: 'message' },
  ],
  ...providers.flatMap(([name, provider]) =>
    upstreams.map(([answer, upstream]): [string, Scenario] => [
      `${name} answered with ${answer}`,
      { bots: [support], provider: provider(), upstream, action: 'message' },
    ]),
  ),
  [
    'a transcription on openai({ apiKey }) answered 401',
    {
      bots: [voiced],
      provider: openai({ apiKey: OPENAI_KEY }),
      upstream: quoting(401),
      action: 'dictation',
    },
  ],
  // A rejected key (401) ends OpenRouter's checks early. Other statuses reach the later ones.
  ...[401, 400, 403, 404, 429, 500].map((status): [string, Scenario] => [
    `the doctor over all of them, answered with ${status}`,
    {
      bots: [
        definition('throws'),
        definition('nothing'),
        definition('key'),
        definition('checked', { moderation: { model: 'omni-moderation' } }),
        definition('empty'),
        definition('openai'),
        definition('openrouter'),
      ],
      provider: ({ botId }) => {
        switch (botId) {
          case 'throws':
            return thrown();
          case 'nothing':
            return undefined as unknown as ModelProvider;
          case 'key':
            return OPENAI_KEY as unknown as ModelProvider;
          case 'checked':
            return openRouter({ apiKey: OR_KEY, models });
          case 'empty':
            return openai({ apiKey: '' });
          case 'openai':
            return openai({ apiKey: OPENAI_KEY });
          default:
            return openRouter({ apiKey: OR_KEY, models });
        }
      },
      upstream: quoting(status),
      action: 'doctor',
    },
  ]),
  [
    'a services.transcription function that throws',
    {
      bots: [voiced],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: { transcription: thrown },
      action: 'dictation',
    },
  ],
  [
    'a services.moderation function that throws',
    {
      bots: [moderated],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: { moderation: async () => thrown() },
      action: 'message',
    },
  ],
  [
    'a services function that returns the key',
    {
      bots: [moderated],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: { moderation: (() => OPENAI_KEY) as unknown as ModelProvider },
      action: 'message',
    },
  ],
  [
    'openai({ apiKey }) as services.transcription answered 401',
    {
      bots: [voiced],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: { transcription: openai({ apiKey: OPENAI_KEY }) },
      upstream: quoting(401),
      action: 'dictation',
    },
  ],
  [
    'openai({ apiKey }) as services.moderation answered 401',
    {
      bots: [moderated],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: { moderation: openai({ apiKey: OPENAI_KEY }) },
      upstream: quoting(401),
      action: 'message',
    },
  ],
  [
    'a fallback function that throws',
    {
      bots: [support],
      provider: openRouter({ apiKey: OR_KEY, models }),
      fallback: thrown,
      upstream: routerDown(500),
      action: 'message',
    },
  ],
  [
    'a fallback function that rejects',
    {
      bots: [support],
      provider: openRouter({ apiKey: OR_KEY, models }),
      fallback: async () => thrown(),
      upstream: routerDown(500),
      action: 'message',
    },
  ],
  [
    'a fallback function that returns the key',
    {
      bots: [support],
      provider: openRouter({ apiKey: OR_KEY, models }),
      fallback: () => ({ provider: OPENAI_KEY as unknown as ModelProvider, model: MODEL }),
      upstream: routerDown(500),
      action: 'message',
    },
  ],
  ...[401, 429, 500].map((status): [string, Scenario] => {
    const backup = openai({ apiKey: OPENAI_KEY });
    return [
      `a fallback openai({ apiKey }) answered with ${status}`,
      {
        bots: [support],
        provider: openRouter({ apiKey: OR_KEY, models }),
        fallback: () => ({ provider: backup, model: MODEL }),
        upstream: routerDown(status),
        action: 'message',
      },
    ];
  }),
  [
    'the doctor over fallbacks',
    {
      bots: [definition('throws'), definition('openai'), definition('key')],
      provider: openRouter({ apiKey: OR_KEY, models }),
      fallback: ({ botId }) => {
        if (botId === 'throws') return thrown();
        if (botId === 'key')
          return { provider: OPENAI_KEY as unknown as ModelProvider, model: MODEL };
        return { provider: openai({ apiKey: OPENAI_KEY }), model: MODEL };
      },
      upstream: quoting(401),
      action: 'doctor',
    },
  ],
  [
    'the doctor over both services',
    {
      bots: [
        definition('served', servedBoth),
        definition('transcriber', servedBoth),
        definition('moderator', servedBoth),
        definition('key', servedBoth),
      ],
      provider: openRouter({ apiKey: OR_KEY, models }),
      services: {
        transcription: ({ botId }) =>
          botId === 'transcriber' ? thrown() : openai({ apiKey: OPENAI_KEY }),
        moderation: ({ botId }) => {
          if (botId === 'moderator') return thrown();
          if (botId === 'key') return OPENAI_KEY as unknown as ModelProvider;
          return openai({ apiKey: OPENAI_KEY });
        },
      },
      upstream: quoting(401),
      action: 'doctor',
    },
  ],
];

/** Everything a scenario left where someone could read it. */
let seen: string[];
const show = (value: unknown): string => inspect(value, { depth: Number.POSITIVE_INFINITY });

async function record(response: Response): Promise<void> {
  seen.push(String(response.status), show([...response.headers.entries()]));
  seen.push(await response.text());
}

beforeEach(() => {
  seen = [];
  pending.length = 0;
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      seen.push(show(args));
    });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function run(scenario: Scenario, hooks: boolean): Promise<void> {
  const { upstream } = scenario;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const authorization = new Headers(init?.headers).get('authorization') ?? '';
    if (upstream === 'unreachable') throw new TypeError(`fetch failed: ${authorization}`);
    return upstream ? upstream(authorization) : Response.json({}, { status: 500 });
  });
  const handle: RouteHandler = createChatHandler({
    bots: scenario.bots,
    conversations: memoryConversations(),
    provider: scenario.provider,
    ...(scenario.services ? { services: scenario.services } : {}),
    ...(scenario.fallback ? { fallback: scenario.fallback } : {}),
    ...(hooks
      ? {
          onError: (report) => void seen.push(show(report)),
          onUsage: (report) => void seen.push(show(report)),
        }
      : {}),
  }).POST;
  if (scenario.action === 'doctor') {
    await record(await doctor(handle));
  } else {
    const send = scenario.action === 'message' ? message : dictation;
    await record(await send(handle, 'support'));
    await record(await send(handle, 'support'));
  }
  await settle();
}

describe.each(['production', 'development'])('with NODE_ENV=%s', (environment) => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', environment);
  });

  it.each(scenarios)(
    'shows the key nowhere: %s',
    async (_, scenario) => {
      for (const hooks of [true, false]) await run(scenario, hooks);
      expect(seen.length).toBeGreaterThan(0);
      const everything = seen.join('\n');
      expect(everything).not.toContain(MARKER);
    },
    30_000,
  );
});

it('moves to the fallback’s key in its scenarios, so they test its failures', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const backup = openai({ apiKey: OPENAI_KEY });
  await run(
    {
      bots: [support],
      provider: openRouter({ apiKey: OR_KEY, models }),
      fallback: () => ({ provider: backup, model: MODEL }),
      upstream: routerDown(500),
      action: 'message',
    },
    true,
  );
  const keys = vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization') ?? '');
  expect(keys.some((key) => key.includes(OR_KEY))).toBe(true);
  expect(keys.some((key) => key.includes(OPENAI_KEY))).toBe(true);
});

it('records the marked responses it checks', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  await run(
    {
      bots: [support],
      provider: openai({ apiKey: OPENAI_KEY }),
      upstream: quoting(401),
      action: 'message',
    },
    true,
  );
  const everything = seen.join('\n');
  expect(everything).toContain('bot_unavailable');
  expect(everything).toContain('sk-…');
});
