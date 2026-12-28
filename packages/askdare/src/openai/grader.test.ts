import { readFileSync } from 'node:fs';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AskdareError, TurnAbortedError } from '../errors';
import { graderSchema } from '../eval/grader-output';
import type { GradeRequest, ModelGateway } from '../gateway';
import { createOpenAIGateway } from './gateway';
import { OPENAI_TEST_BASE_URL } from './testing/msw';

type Body = Record<string, unknown>;
const fixtures = JSON.parse(
  readFileSync(new URL('./testing/fixtures/grader.json', import.meta.url), 'utf8'),
) as Record<'pass' | 'fail' | 'refusal' | 'truncated' | 'malformed', Body>;

const server = setupServer();
let gateway: ModelGateway;
const bodies: Body[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  gateway = createOpenAIGateway({
    apiKey: 'sk-test',
    baseURL: OPENAI_TEST_BASE_URL,
    maxRetries: 0,
  });
});
afterEach(() => {
  server.resetHandlers();
  bodies.length = 0;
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

const request = (overrides: Partial<GradeRequest> = {}): GradeRequest => ({
  model: 'grader-model',
  modelSettings: { reasoningEffort: 'low' },
  instructions: 'Grade the answer.',
  input: '{"untrusted_tool_result":{"finalAnswer":"8 €"}}',
  criteria: ['correct', 'answerLanguage'],
  maxOutputTokens: 4000,
  safetyIdentifier: 'pseudonym',
  signal: new AbortController().signal,
  ...overrides,
});

const grade = (overrides?: Partial<GradeRequest>) => {
  if (!gateway.grade) throw new Error('The OpenAI gateway grades.');
  return gateway.grade(request(overrides));
};

describe('graderSchema', () => {
  it('has one { id, reasoning, pass } per criterion, reasoning first, all required, strict', () => {
    const schema = graderSchema(['correct', 'rubric_1']);
    expect(schema).toEqual({
      type: 'object',
      properties: {
        correct: expect.any(Object),
        rubric_1: expect.any(Object),
      },
      required: ['correct', 'rubric_1'],
      additionalProperties: false,
    });
    const verdict = (schema['properties'] as Record<string, Body>)['rubric_1'];
    expect(verdict).toEqual({
      type: 'object',
      properties: {
        id: { type: 'string', enum: ['rubric_1'] },
        reasoning: { type: 'string' },
        pass: { type: 'boolean' },
      },
      required: ['id', 'reasoning', 'pass'],
      additionalProperties: false,
    });
    // Keys come out in the schema's order: the reasoning before the verdict.
    expect(Object.keys(verdict?.['properties'] as Body)).toEqual(['id', 'reasoning', 'pass']);
  });
});

describe('grade', () => {
  it('sends one strict Structured Outputs call with store false and the grader’s settings', async () => {
    answer(fixtures.pass);
    await grade({ modelSettings: { reasoningEffort: 'low', verbosity: 'low' } });
    expect(bodies).toHaveLength(1);
    const [body] = bodies;
    expect(body).toMatchObject({
      model: 'grader-model',
      instructions: 'Grade the answer.',
      input: '{"untrusted_tool_result":{"finalAnswer":"8 €"}}',
      store: false,
      max_output_tokens: 4000,
      reasoning: { effort: 'low' },
      text: {
        verbosity: 'low',
        format: {
          type: 'json_schema',
          name: 'grades',
          strict: true,
          schema: graderSchema(['correct', 'answerLanguage']),
        },
      },
      safety_identifier: 'pseudonym',
      prompt_cache_key: 'askdare:grader',
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('conversation');
  });

  it('sends no reasoning or verbosity the grader doesn’t set', async () => {
    answer(fixtures.pass);
    await grade({ modelSettings: {} });
    expect(bodies[0]).not.toHaveProperty('reasoning');
    expect(bodies[0]?.['text']).toEqual({
      format: expect.objectContaining({ type: 'json_schema' }),
    });
  });

  it('reads a pass, in the criteria’s order, with the model and usage', async () => {
    answer(fixtures.pass);
    const result = await grade({ criteria: ['answerLanguage', 'correct'] });
    expect(result).toEqual({
      outcome: 'graded',
      verdicts: [
        { id: 'answerLanguage', reasoning: 'Written in English.', pass: true },
        {
          id: 'correct',
          reasoning: 'States €8 per user and month, as the reference does, and nothing outdated.',
          pass: true,
        },
      ],
      model: 'grader-model-2026-11-01',
      usage: {
        inputTokens: 812,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 164,
        reasoningTokens: 96,
      },
    });
  });

  it('reads a fail with its reasoning', async () => {
    answer(fixtures.fail);
    const result = await grade();
    expect(result.outcome).toBe('graded');
    expect(result.verdicts[0]).toEqual({
      id: 'correct',
      reasoning: 'Gives €7, the 2025 price, as the current one; the reference says €8.',
      pass: false,
    });
  });

  it('reports a refusal as an outcome, not an error', async () => {
    answer(fixtures.refusal);
    const result = await grade();
    expect(result).toMatchObject({ outcome: 'refused', verdicts: [] });
    expect(result.usage.outputTokens).toBe(12);
  });

  it('reports output cut off by max_output_tokens as incomplete, with its usage', async () => {
    answer(fixtures.truncated);
    const result = await grade();
    expect(result).toMatchObject({ outcome: 'incomplete', verdicts: [] });
    expect(result.usage.outputTokens).toBe(4000);
  });

  it('reports output that misses a criterion as malformed', async () => {
    answer(fixtures.malformed);
    expect(await grade()).toMatchObject({ outcome: 'malformed', verdicts: [] });
  });

  it('reports output whose IDs don’t match their keys as malformed', async () => {
    const body = structuredClone(fixtures.pass);
    const output = body['output'] as { content?: { text: string }[] }[];
    const part = output[1]?.content?.[0];
    if (!part) throw new Error('fixture');
    part.text = part.text.replace('"id": "correct"', '"id": "answerLanguage"');
    answer(body);
    expect(await grade()).toMatchObject({ outcome: 'malformed' });
  });

  it('lets the caller abort without calling it an error', async () => {
    server.use(
      http.post(`${OPENAI_TEST_BASE_URL}/responses`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return HttpResponse.json(fixtures.pass);
      }),
    );
    const controller = new AbortController();
    const pending = grade({ signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TurnAbortedError);
  });

  it('sends service_tier flex only when eval.serviceTier asks for it', async () => {
    answer(fixtures.pass);
    await grade({ serviceTier: 'flex' });
    expect(bodies[0]?.['service_tier']).toBe('flex');
    answer(fixtures.pass);
    await grade();
    expect(bodies[1]).not.toHaveProperty('service_tier');
  });

  it('reports a Flex call without capacity as flex_unavailable, never retried at Standard', async () => {
    answer({ error: { message: 'Resource unavailable.', type: 'rate_limit_error' } }, 429);
    const error = await grade({ serviceTier: 'flex' }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'upstream_error', params: { reason: 'flex_unavailable' } });
    // The SDK's own retries (GRADER_MAX_RETRIES), every one at Flex: never resent without it.
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.every((body) => body['service_tier'] === 'flex')).toBe(true);
  });

  it('maps a credit error to a client-safe upstream_error without OpenAI’s message', async () => {
    answer(
      {
        error: {
          message: 'You exceeded your current quota for org-secret.',
          type: 'insufficient_quota',
          code: 'credit_balance_exhausted',
        },
      },
      429,
    );
    const error = await grade().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AskdareError);
    expect(error).toMatchObject({ code: 'upstream_error' });
    expect((error as Error).message).not.toContain('org-secret');
  });
});
