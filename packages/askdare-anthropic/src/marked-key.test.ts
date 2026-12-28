/*
 * ADR-0047, decision 7: a marked key goes through every failure of Anthropic's API, as
 * packages/askdare/src/next/marked-key.test.ts does for OpenAI, and must show up in no log line,
 * hook report, HTTP response or event, doctor check, or printed handle. The fake quotes the key it
 * was sent in every error, and a redirect carries it in its location.
 */
import { inspect } from 'node:util';
import { defineBot, memoryConversations } from '@boldare/askdare';
import {
  type ChatHandlerOptions,
  createChatHandler,
  type ModelProvider,
} from '@boldare/askdare/next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { doctor, message, pending, SECRET, settle } from '../../askdare/src/next/chat-test-kit';
import { anthropicAdapter } from './adapter';
import { anthropic } from './anthropic';
import { answered } from './built-events';
import {
  type Answer,
  type Endpoint,
  FAKE_BASE_URL,
  FAKE_MODEL,
  PREFIX_REFUSAL,
} from './fake-anthropic';
import { useHostileEnvironment } from './hostile-environment';
import { checkedOptions } from './options';
import { modelCall, played, useFakeAnthropic } from './test-kit';

// Core imports `next/server.js` from its own dependencies, so the mock names that path.
vi.mock('../../askdare/node_modules/next/server.js', () => ({
  after: (work: Promise<unknown>) => {
    pending.push(work);
  },
}));

const MARKER = 'Mk7Qz2Wx9Lp4Rt6Yv8Bn3Hd5Jf0Gs1Ka';
const MARKED_KEY = `sk-ant-api03-${MARKER}`;

useHostileEnvironment();
const fake = useFakeAnthropic({ quoteKey: true });

/** Everything a run left where someone could read it. */
let seen: string[];
const show = (value: unknown): string => inspect(value, { depth: Number.POSITIVE_INFINITY });

beforeEach(() => {
  seen = [];
  pending.length = 0;
  vi.stubEnv('CHAT_SECRET', SECRET);
  vi.stubEnv('CHAT_SECRET_PREVIOUS', '');
  vi.stubEnv('IDENTITY_SECRET', '');
  vi.stubEnv('ASKDARE_DISABLED', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      seen.push(show(args));
    });
  }
  return () => {
    vi.restoreAllMocks();
  };
});

const failing = (status: number, type: string): Answer => ({
  status,
  error: { type, message: 'The request failed' },
  headers: { 'retry-after-ms': '1' },
});

/** Each failure as the fake answers it to every attempt of two messages, retries included. */
const failures: [string, Endpoint, readonly Answer[]][] = [
  ['401', 'messages', [failing(401, 'authentication_error')]],
  ['400', 'messages', [failing(400, 'invalid_request_error')]],
  [
    'a 400 about a file Claude cannot read',
    'messages',
    [
      {
        status: 400,
        error: {
          type: 'invalid_request_error',
          message: 'The request failed',
          details: { error_code: 'media_processing_failed' },
        },
      },
    ],
  ],
  ['429', 'messages', [failing(429, 'rate_limit_error')]],
  ['500', 'messages', [failing(500, 'api_error')]],
  ['529', 'messages', [failing(529, 'overloaded_error')]],
  [
    'a redirect whose location holds the key',
    'messages',
    [{ redirect: 'https://evil.example.com/' }],
  ],
  [
    'an error in the middle of the stream',
    'messages',
    [{ fixture: 'sonnet-end_turn-thinking+text', errorAfter: 6 }],
  ],
  ['the prefix check’s 400, retried once', 'messages', [PREFIX_REFUSAL]],
  ['an answer', 'messages', [{ events: answered('Hello ', 'there.') }]],
];

const providers: [string, () => NonNullable<ChatHandlerOptions['provider']>][] = [
  ['anthropic({ apiKey })', () => anthropic({ apiKey: MARKED_KEY, baseURL: FAKE_BASE_URL })],
  [
    'a provider function',
    () => {
      const handle = anthropic({ apiKey: MARKED_KEY, baseURL: FAKE_BASE_URL });
      return () => handle;
    },
  ],
];

async function record(response: Response): Promise<void> {
  seen.push(String(response.status), show([...response.headers.entries()]));
  seen.push(await response.text());
}

function handler(provider: NonNullable<ChatHandlerOptions['provider']>, hooks: boolean) {
  return createChatHandler({
    bots: [defineBot({ id: 'support', model: FAKE_MODEL, instructions: 'Be brief.' })],
    conversations: memoryConversations(),
    provider,
    ...(hooks
      ? {
          onError: (report) => void seen.push(show(report)),
          onUsage: (report) => void seen.push(show(report)),
          onTranscript: (report) => void seen.push(show(report)),
        }
      : {}),
  }).POST;
}

const shownNowhere = (): void => {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.join('\n')).not.toContain(MARKER);
};

describe.each(['production', 'development'])('with NODE_ENV=%s', (environment) => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', environment);
  });

  describe.each(providers)('through %s', (_, provider) => {
    it.each(failures)(
      'shows the key nowhere: %s',
      async (_failure, endpoint, answers) => {
        for (const hooks of [true, false]) {
          const POST = handler(provider(), hooks);
          for (const _message of [1, 2]) {
            // Every attempt, the SDK's two retries included, meets the failure.
            for (const _attempt of [1, 2, 3]) fake().script(endpoint, ...answers);
            await record(await message(POST, 'support'));
            await settle();
          }
        }
        shownNowhere();
      },
      30_000,
    );

    it.each<[string, Endpoint, Answer]>([
      ['the models endpoint answered 401', 'models', failing(401, 'authentication_error')],
      ['the models endpoint answered 404', 'models', failing(404, 'not_found_error')],
      ['the models endpoint answered 500', 'models', failing(500, 'api_error')],
      ['the token count answered 400', 'count_tokens', failing(400, 'invalid_request_error')],
      ['nothing failed', 'models', { json: { type: 'model', id: FAKE_MODEL } }],
    ])('shows the key in no doctor check: %s', async (_check, endpoint, answer) => {
      for (const hooks of [true, false]) {
        fake().script(endpoint, answer);
        await record(await doctor(handler(provider(), hooks)));
        await settle();
      }
      shownNowhere();
    });
  });
});

it('prints no key of a handle', () => {
  const handle: ModelProvider = anthropic({ apiKey: MARKED_KEY, baseURL: FAKE_BASE_URL });
  for (const printed of [
    inspect(handle, { depth: Number.POSITIVE_INFINITY, showHidden: true }),
    JSON.stringify(handle),
    String(handle),
  ]) {
    expect(printed).not.toContain(MARKER);
  }
});

it('meets the marked key in what the fake answers, so the checks above mean something', async () => {
  fake().script('messages', failing(401, 'authentication_error'));
  const adapter = anthropicAdapter(checkedOptions({ apiKey: MARKED_KEY, baseURL: FAKE_BASE_URL }));
  const { error } = await played(adapter, modelCall());
  expect(fake().requests[0]?.headers['authorization']).toBe(`Bearer ${MARKED_KEY}`);
  expect(error instanceof Error && error.message).toContain(MARKER);
});
