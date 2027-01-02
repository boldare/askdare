import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBot } from '../../bot/define-bot';
import { CHECK_DEADLINE_MS } from '../../checks/bounds';
import { runCheck } from '../../checks/run-check';
import {
  CHECK_SCHEMA,
  checkRequest,
  MARKER,
  runRequest,
  VERDICT,
} from '../../checks/testing/check-kit';
import { memoryConversations } from '../../conversations/memory';
import type { CheckRequest, ModelGateway } from '../../gateway';
import type { CheckModel } from '../../model/provider-checks';
import { requestProblems } from '../testing/openrouter';
import { createProfileGateway } from './gateway';
import { resolveProvider } from './model-provider';
import { openRouter } from './open-router';
import { checkBotOnProvider } from './startup';

/*
 * A check call on OpenRouter (ADR-0052, decision 4, and ADR-0042, decision 8): the grader's
 * request, with `provider.require_parameters: true`, so only upstreams that take the schema serve
 * it, and the provider's charge in `costUsd`.
 */

const BASE_URL = 'https://openrouter.test/api/v1';
const KEY = 'sk-or-v1-0123456789abcdef';
const STRICT = 'vendor/strict';

type Body = Record<string, unknown>;

const server = setupServer();
const bodies: Body[] = [];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  bodies.length = 0;
});
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  // Every request of every test here, since OpenRouter refuses what its schema doesn't have.
  expect(bodies.map((body) => requestProblems(body))).toEqual(bodies.map(() => []));
});
afterAll(() => server.close());

const profile = () =>
  resolveProvider(
    openRouter({ baseURL: BASE_URL, models: { [STRICT]: { structuredOutputs: true } } }),
  ).profile;

const gatewayFor = (): ModelGateway =>
  createProfileGateway({ profile: profile(), apiKey: KEY, maxRetries: 0 });

function answer(body: Body, status = 200): void {
  server.use(
    http.post(`${BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      return HttpResponse.json(body, { status });
    }),
  );
}

/** Holds every request until it is aborted. */
function hang(): void {
  server.use(
    http.post(`${BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      await new Promise((resolve) => request.signal.addEventListener('abort', resolve));
      return HttpResponse.json(generation());
    }),
  );
}

const message = (content: readonly Body[]) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content,
});

/** A generation as OpenRouter answers it, with its own `cost` in the usage. */
const generation = (body: Body = {}): Body => ({
  id: 'gen-1',
  object: 'response',
  model: STRICT,
  status: 'completed',
  output: [message([{ type: 'output_text', text: JSON.stringify(VERDICT), annotations: [] }])],
  usage: { input_tokens: 2000, output_tokens: 200, cost: 0.0004 },
  ...body,
});

const check = (overrides?: Partial<CheckRequest>) => {
  const gateway = gatewayFor();
  if (!gateway.check) throw new Error('The profile gateway checks.');
  return gateway.check(checkRequest({ modelSettings: { reasoningEffort: 'low' }, ...overrides }));
};

describe('the request', () => {
  it('is the OpenAI request, with require_parameters and nothing OpenRouter refuses', async () => {
    answer(generation());
    await check();
    expect(bodies).toHaveLength(1);
    const [body] = bodies;
    expect(body).toEqual({
      model: STRICT,
      instructions: 'Check the answer.',
      input: checkRequest().input,
      store: false,
      max_output_tokens: 1000,
      reasoning: { effort: 'low' },
      text: {
        format: { type: 'json_schema', name: 'commitments', strict: true, schema: CHECK_SCHEMA },
      },
      safety_identifier: 'pseudonym',
      prompt_cache_key: 'askdare:check:commitments',
      provider: { zdr: true, data_collection: 'deny', require_parameters: true },
    });
    for (const field of [
      'service_tier',
      'tools',
      'tool_choice',
      'conversation',
      'previous_response_id',
      'include',
      'temperature',
    ]) {
      expect(body).not.toHaveProperty(field);
    }
  });
});

describe('the outcomes', () => {
  it('reads the output as JSON, with the charge in costUsd', async () => {
    answer(generation());
    expect(await check()).toEqual({
      outcome: 'ok',
      output: VERDICT,
      model: STRICT,
      usage: {
        inputTokens: 2000,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 200,
        reasoningTokens: 0,
      },
      costUsd: 0.0004,
    });
  });

  it.each<[string, Body, string]>([
    ['a refusal', { output: [message([{ type: 'refusal', refusal: 'No.' }])] }, 'refused'],
    [
      'output cut off',
      { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      'incomplete',
    ],
    [
      'text that is no JSON',
      { output: [message([{ type: 'output_text', text: 'Fine.', annotations: [] }])] },
      'malformed',
    ],
    ['no message', { output: [] }, 'malformed'],
  ])('reports %s as %s, with the charge', async (_, body, outcome) => {
    answer(generation(body));
    const result = await check();
    expect(result).toMatchObject({ outcome, costUsd: 0.0004 });
    expect(result).not.toHaveProperty('output');
  });

  it('reports missing usage as usageMissing', async () => {
    answer(generation({ usage: null }));
    expect(await check()).toMatchObject({ outcome: 'ok', usageMissing: true });
  });
});

describe('through runCheck', () => {
  it('ends ok, settles the usage and keeps the charge', async () => {
    answer(generation());
    const request = runRequest(gatewayFor());
    const run = await runCheck(request);
    expect(run).toMatchObject({ outcome: 'ok', verdict: VERDICT, costUsd: 0.0004 });
    expect(request.settled).toEqual([run.usage]);
  });

  it('ends failed (error) for a generation that failed behind a 200, and settles nothing', async () => {
    answer(
      generation({ status: 'failed', error: { code: 'server_error', message: `Died ${MARKER}` } }),
    );
    const request = runRequest(gatewayFor());
    expect(await runCheck(request)).toMatchObject({ outcome: 'failed', reason: 'error' });
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code, message }) => [code, message])).toEqual([
      ['upstream_error', 'The commitments check failed (AskdareError).'],
    ]);
    expect(request.errors[0]?.cause).toBeUndefined();
  });

  it('ends failed (error) for a 400, with an error that holds no provider message', async () => {
    answer(
      {
        error: {
          code: 400,
          message: `Provider returned error: ${MARKER}`,
          metadata: { raw: MARKER, provider_name: 'Upstream' },
        },
      },
      400,
    );
    const request = runRequest(gatewayFor());
    expect(await runCheck(request)).toMatchObject({ outcome: 'failed', reason: 'error' });
    expect(request.errors).toHaveLength(1);
    expect(JSON.stringify(request.errors)).not.toContain(MARKER);
    expect(String(request.errors[0]?.message)).not.toContain(MARKER);
    expect(request.errors[0]?.cause).toBeUndefined();
  });

  it('ends failed (timeout) at the 5 s deadline, and not a millisecond before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    hang();
    const request = runRequest(gatewayFor());
    let done = false;
    const pending = runCheck(request).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'failed', reason: 'timeout', called: true });
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code }) => code)).toEqual(['timeout']);
  });
});

describe('at startup (checkBotOnProvider)', () => {
  const bot = createBot({ id: 'support', model: 'vendor/model', instructions: 'Be brief.' });
  const setup = { conversations: memoryConversations(), files: false, eval: undefined };
  const startup = (checks: readonly CheckModel[]) => () =>
    checkBotOnProvider(bot, profile(), setup, checks);
  const SETTING = 'guardrails.commitments.model';

  it('refuses a check model without structuredOutputs: true, naming the setting', () => {
    const refused = startup([{ setting: SETTING, model: 'vendor/model', settings: {} }]);
    expect(refused).toThrow(TypeError);
    expect(refused).toThrow(
      `[askdare] Bot "support" runs on OpenRouter, but ${SETTING}'s model "vendor/model" isn't marked structuredOutputs: true in the provider's models. Pick a model with structured outputs, copy its entry from the docs, or remove ${SETTING}.`,
    );
  });

  it('refuses a setting the provider doesn’t take, for the check’s model', () => {
    const refused = startup([{ setting: SETTING, model: STRICT, settings: { verbosity: 'low' } }]);
    expect(refused).toThrow(/model\.verbosity.*Remove it from guardrails\.commitments\.model\./s);
  });

  it('accepts a check model with the flag, and no check models at all', () => {
    expect(startup([{ setting: SETTING, model: STRICT, settings: {} }])).not.toThrow();
    expect(startup([])).not.toThrow();
  });
});
