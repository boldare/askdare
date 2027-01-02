import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHECK_DEADLINE_MS } from '../checks/bounds';
import { runCheck } from '../checks/run-check';
import {
  CHECK_SCHEMA,
  checkRequest,
  MARKER,
  runRequest,
  VERDICT,
} from '../checks/testing/check-kit';
import { TurnAbortedError } from '../errors';
import type { CheckRequest, ModelGateway } from '../gateway';
import { createOpenAIGateway } from './gateway';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

/*
 * A check call on OpenAI (ADR-0052, decision 4): the grader's code, with the check's schema, cache
 * key and bounds, and no service tier.
 */

type Body = Record<string, unknown>;
const fixtures = JSON.parse(
  readFileSync(new URL('./testing/fixtures/check.json', import.meta.url), 'utf8'),
) as Record<'ok' | 'refusal' | 'truncated' | 'malformed' | 'unsupportedFormat', Body>;

const server = setupServer();
let gateway: ModelGateway;
const bodies: Body[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({ apiKey: 'sk-test', baseURL: OPENAI_TEST_BASE_URL });
});
afterEach(() => {
  server.resetHandlers();
  bodies.length = 0;
  vi.useRealTimers();
});
afterAll(() => server.close());

function answer(body: Body, status = 200): void {
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      return HttpResponse.json(body, { status });
    }),
  );
}

/** Holds every request until it is aborted. */
function hang(): void {
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
      bodies.push((await request.json()) as Body);
      await new Promise((resolve) => request.signal.addEventListener('abort', resolve));
      return HttpResponse.json(fixtures.ok);
    }),
  );
}

const check = (overrides?: Partial<CheckRequest>) => {
  if (!gateway.check) throw new Error('The OpenAI gateway checks.');
  return gateway.check(checkRequest(overrides));
};

describe('the request', () => {
  it('sends one strict Structured Outputs call with store false and the check’s own fields', async () => {
    answer(fixtures.ok);
    await check();
    expect(bodies).toHaveLength(1);
    const [body] = bodies;
    expect(body).toEqual({
      model: 'vendor/strict',
      instructions: 'Check the answer.',
      input: checkRequest().input,
      store: false,
      max_output_tokens: 1000,
      reasoning: { effort: 'low' },
      text: {
        verbosity: 'low',
        format: { type: 'json_schema', name: 'commitments', strict: true, schema: CHECK_SCHEMA },
      },
      safety_identifier: 'pseudonym',
      prompt_cache_key: 'askdare:check:commitments',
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

  it('sends no reasoning or verbosity the check’s model doesn’t set, and a cache key per check', async () => {
    answer(fixtures.ok);
    await check({ name: 'scope', modelSettings: {} });
    expect(bodies[0]).not.toHaveProperty('reasoning');
    expect(bodies[0]?.['text']).toEqual({
      format: expect.objectContaining({ type: 'json_schema', name: 'scope' }),
    });
    expect(bodies[0]?.['prompt_cache_key']).toBe('askdare:check:scope');
  });

  it('tries a failed attempt once more, and no more', async () => {
    server.use(
      http.post(`${OPENAI_TEST_BASE_URL}/responses`, async ({ request }) => {
        bodies.push((await request.json()) as Body);
        return HttpResponse.json(
          { error: { message: `Overloaded ${MARKER}`, type: 'server_error' } },
          { status: 500, headers: { 'retry-after-ms': '1' } },
        );
      }),
    );
    await expect(check()).rejects.toMatchObject({ code: 'upstream_error' });
    expect(bodies).toHaveLength(2);
  });
});

describe('the outcomes', () => {
  it('reads the output as JSON, with the model and usage', async () => {
    answer(fixtures.ok);
    expect(await check()).toEqual({
      outcome: 'ok',
      output: VERDICT,
      model: 'check-model-2026-12-01',
      usage: {
        inputTokens: 2000,
        cachedInputTokens: 1000,
        cacheWriteTokens: 0,
        outputTokens: 200,
        reasoningTokens: 120,
      },
    });
  });

  it.each([
    ['refusal', 'refused', 12],
    ['truncated', 'incomplete', 1000],
    ['malformed', 'malformed', 9],
  ] as const)('reports %s as %s, with its usage and no output', async (name, outcome, output) => {
    answer(fixtures[name]);
    const result = await check();
    expect(result).toMatchObject({ outcome, usage: { outputTokens: output } });
    expect(result).not.toHaveProperty('output');
  });

  it('throws TurnAbortedError when the signal aborts', async () => {
    hang();
    const controller = new AbortController();
    const pending = check({ signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toBeInstanceOf(TurnAbortedError);
  });
});

describe('through runCheck', () => {
  it('ends ok with the verdict, and settles what the call used', async () => {
    answer(fixtures.ok);
    const request = runRequest(gateway);
    const run = await runCheck(request);
    expect(run).toMatchObject({ outcome: 'ok', verdict: VERDICT, called: true });
    expect(request.settled).toEqual([run.usage]);
    expect(request.errors).toEqual([]);
  });

  it('ends failed (error) on a 400 for the format, with an error that holds no OpenAI message', async () => {
    answer(fixtures.unsupportedFormat, 400);
    const request = runRequest(gateway);
    const run = await runCheck(request);
    expect(run).toMatchObject({ outcome: 'failed', reason: 'error', called: true });
    expect(request.settled).toEqual([]);
    expect(request.errors).toHaveLength(1);
    const [error] = request.errors;
    expect(error).toMatchObject({
      code: 'upstream_error',
      message: 'The commitments check failed (AskdareError).',
    });
    expect(error?.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(MARKER);
    expect(String(error?.message)).not.toContain('json_schema');
  });

  it('ends failed (timeout) at the 5 s deadline, and not a millisecond before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    hang();
    const request = runRequest(gateway);
    let done = false;
    const pending = runCheck(request).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'failed', reason: 'timeout', called: true });
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code, message }) => [code, message])).toEqual([
      ['timeout', 'The commitments check failed (TimeoutError).'],
    ]);
  });
});
