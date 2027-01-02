import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskdareError, TurnAbortedError } from '../errors';
import type { CheckRequest, CheckResult } from '../gateway';
import { CHECK_DEADLINE_MS, CHECK_MAX_OUTPUT_TOKENS } from './bounds';
import { runCheck } from './run-check';
import { CHECK_SCHEMA, runRequest, VERDICT } from './testing/check-kit';
import { CHECK_USAGE, checkGateway, checkResult } from './testing/fake-gateway';
import { untrustedInput } from './untrusted';

/*
 * The runner every check shares (ADR-0052, decision 4): reserve, call within the deadline, settle,
 * read. It never throws, and a failure reaches `onError` by names only.
 */

afterEach(() => {
  vi.useRealTimers();
});

/** A gateway whose check answers `result`, with every request it got and what happened when. */
function answering(result: CheckResult | (() => Promise<CheckResult>)) {
  const steps: string[] = [];
  const requests: CheckRequest[] = [];
  const gateway = checkGateway(async (request) => {
    steps.push('check');
    requests.push(request);
    return typeof result === 'function' ? result() : result;
  });
  return { gateway, steps, requests };
}

/** A run of the test check that records its steps, as the budget and the gateway see them. */
function recorded(gateway: ReturnType<typeof answering>) {
  const request = runRequest(gateway.gateway);
  return {
    ...request,
    reserve: async (keys: Parameters<typeof request.reserve>[0]) => {
      gateway.steps.push('reserve');
      const held = await request.reserve(keys);
      return (
        held && {
          settle: async (usage: Parameters<typeof held.settle>[0]) => {
            gateway.steps.push('settle');
            await held.settle(usage);
          },
        }
      );
    },
  };
}

describe('a check that runs', () => {
  it('reserves, calls, settles and reads, in that order', async () => {
    const gateway = answering(checkResult({ output: VERDICT, costUsd: 0.0002 }));
    const request = recorded(gateway);
    expect(await runCheck(request)).toEqual({
      outcome: 'ok',
      verdict: VERDICT,
      called: true,
      model: 'vendor/strict-2026',
      usage: CHECK_USAGE,
      costUsd: 0.0002,
      durationMs: expect.any(Number),
    });
    expect(gateway.steps).toEqual(['reserve', 'check', 'settle']);
    expect(request.settled).toEqual([CHECK_USAGE]);
    expect(request.errors).toEqual([]);
  });

  it('sends the fields and the cut sources in the wrapper, with 1,000 output tokens', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    const request = runRequest(gateway.gateway, {
      fields: { visitor: 'Is it 5 €?', answer: 'Yes.' },
      sources: [
        { text: 'a'.repeat(39_990), cited: true, marker: '[1]', path: 'a.md' },
        { text: 'Price list.', cited: false },
        { text: 'Dropped.', cited: false, path: 'c.md' },
      ],
    });
    await runCheck(request);
    const input = untrustedInput({
      visitor: 'Is it 5 €?',
      answer: 'Yes.',
      sources: [{ marker: '[1]', path: 'a.md', text: 'a'.repeat(39_990) }, { text: 'Price list' }],
    });
    expect(gateway.requests).toEqual([
      {
        name: 'commitments',
        model: 'vendor/strict',
        modelSettings: { reasoningEffort: 'low' },
        instructions: request.instructions,
        input,
        schema: CHECK_SCHEMA,
        maxOutputTokens: CHECK_MAX_OUTPUT_TOKENS,
        safetyIdentifier: 'pseudonym',
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(request.reserved).toEqual([
      { inputChars: request.instructions.length + input.length, maxOutputTokens: 1_000 },
    ]);
  });

  it('sends no sources key when there are none', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    await runCheck(runRequest(gateway.gateway, { fields: { answer: 'Hi.' }, sources: [] }));
    expect(gateway.requests[0]?.input).toBe('{"untrusted_tool_result":{"answer":"Hi."}}');
  });

  it.each(['refused', 'incomplete', 'malformed'] as const)(
    'passes %s through, and settles what it used',
    async (outcome) => {
      const request = runRequest(answering(checkResult({ outcome })).gateway);
      expect(await runCheck(request)).toMatchObject({ outcome, called: true, usage: CHECK_USAGE });
      expect(request.settled).toEqual([CHECK_USAGE]);
    },
  );

  it('keeps the estimate when the usage is missing', async () => {
    const gateway = answering(checkResult({ output: VERDICT, usageMissing: true }));
    const request = runRequest(gateway.gateway);
    expect(await runCheck(request)).toMatchObject({ outcome: 'ok', usage: undefined });
    expect(request.settled).toEqual([]);
  });

  it('makes an output that read can’t use malformed, whether read returns nothing or throws', async () => {
    const returns = runRequest(answering(checkResult({ output: { price: 1 } })).gateway);
    expect(await runCheck(returns)).toMatchObject({ outcome: 'malformed', called: true });
    const throws = runRequest(answering(checkResult({ output: VERDICT })).gateway, {
      read: () => {
        throw new Error('Unreadable.');
      },
    });
    expect(await runCheck(throws)).toMatchObject({ outcome: 'malformed' });
    expect(throws.errors).toEqual([]);
    expect(throws.settled).toEqual([CHECK_USAGE]);
  });

  it('keeps the result when settle throws, and tells onError', async () => {
    const request = runRequest(answering(checkResult({ output: VERDICT })).gateway, {
      reserve: async () => ({
        settle: async () => {
          throw new AskdareError('internal_error', { cause: new Error('Store down.') });
        },
      }),
    });
    expect(await runCheck(request)).toMatchObject({ outcome: 'ok', verdict: VERDICT });
    expect(request.errors.map(({ code, message, cause }) => [code, message, cause])).toEqual([
      [
        'internal_error',
        'The commitments check could not settle its budget (AskdareError).',
        undefined,
      ],
    ]);
  });

  it('never throws when onError does', async () => {
    const request = runRequest(
      checkGateway(async () => Promise.reject(new Error('Broken.'))),
      {
        onError: () => {
          throw new Error('The hook broke.');
        },
      },
    );
    expect(await runCheck(request)).toMatchObject({ outcome: 'failed', reason: 'error' });
  });
});

describe('a check that fails', () => {
  it('is unsupported without gateway.check, and reserves nothing', async () => {
    const request = runRequest(checkGateway());
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'unsupported',
      called: false,
      model: undefined,
      usage: undefined,
    });
    expect(request.reserved).toEqual([]);
    expect(request.errors).toEqual([]);
  });

  it('is aborted when the caller aborted first, and reserves nothing', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    const controller = new AbortController();
    controller.abort();
    const request = runRequest(gateway.gateway, { signal: controller.signal });
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'aborted',
      called: false,
    });
    expect(request.reserved).toEqual([]);
    expect(gateway.requests).toEqual([]);
  });

  it('is aborted when the caller aborts while the budget is held, and makes no call', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    const controller = new AbortController();
    const request = runRequest(gateway.gateway, {
      signal: controller.signal,
      reserve: async () => {
        controller.abort();
        return { settle: async () => {} };
      },
    });
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'aborted',
      called: false,
    });
    expect(gateway.requests).toEqual([]);
  });

  it('is budget without room, and makes no call', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    const request = runRequest(gateway.gateway, { reserve: async () => undefined });
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'budget',
      called: false,
    });
    expect(gateway.requests).toEqual([]);
    expect(request.errors).toEqual([]);
  });

  it('is error when reserve throws, makes no call, and tells onError', async () => {
    const gateway = answering(checkResult({ output: VERDICT }));
    const request = runRequest(gateway.gateway, {
      reserve: async () => {
        throw new Error('Store down.');
      },
    });
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'error',
      called: false,
    });
    expect(gateway.requests).toEqual([]);
    expect(request.errors.map(({ code, message }) => [code, message])).toEqual([
      ['internal_error', 'The commitments check failed (Error).'],
    ]);
  });

  it.each<[string, unknown, string, string]>([
    ['an AskdareError', new AskdareError('upstream_error'), 'upstream_error', 'AskdareError'],
    ['any other error', new TypeError('Bad.'), 'internal_error', 'TypeError'],
    ['a value that is no error', 'Bad.', 'internal_error', 'unknown error'],
  ])(
    'is error when the call throws %s, with its code and name only',
    async (_, thrown, code, name) => {
      const request = runRequest(checkGateway(async () => Promise.reject(thrown)));
      expect(await runCheck(request)).toMatchObject({
        outcome: 'failed',
        reason: 'error',
        called: true,
        usage: undefined,
      });
      expect(request.settled).toEqual([]);
      expect(request.errors).toHaveLength(1);
      const [error] = request.errors;
      expect(error).toBeInstanceOf(AskdareError);
      expect([error?.code, error?.message, error?.cause]).toEqual([
        code,
        `The commitments check failed (${name}).`,
        undefined,
      ]);
    },
  );

  it('is aborted when the caller aborts during the call, settles nothing and tells nobody', async () => {
    const controller = new AbortController();
    const gateway = checkGateway(
      (request) =>
        new Promise((_, reject) => {
          request.signal.addEventListener('abort', () =>
            reject(new TurnAbortedError('Aborted.', { cause: request.signal.reason })),
          );
          setTimeout(() => controller.abort(), 10);
        }),
    );
    const request = runRequest(gateway, { signal: controller.signal });
    expect(await runCheck(request)).toMatchObject({
      outcome: 'failed',
      reason: 'aborted',
      called: true,
    });
    expect(request.settled).toEqual([]);
    expect(request.errors).toEqual([]);
  });

  it.each([
    ['a gateway that stops at the signal', true],
    ['a gateway that ignores the signal', false],
  ])('is timeout at 5,000 ms and not at 4,999, for %s', async (_, stops) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const signals: AbortSignal[] = [];
    const gateway = checkGateway(
      (request) =>
        new Promise((_, reject) => {
          signals.push(request.signal);
          if (stops) {
            request.signal.addEventListener('abort', () =>
              reject(new TurnAbortedError('Aborted.', { cause: request.signal.reason })),
            );
          }
        }),
    );
    const request = runRequest(gateway);
    let done = false;
    const pending = runCheck(request).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(done).toBe(false);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'failed', reason: 'timeout', called: true });
    expect(signals[0]?.aborted).toBe(true);
    expect(request.settled).toEqual([]);
    expect(request.errors.map(({ code, message, cause }) => [code, message, cause])).toEqual([
      ['timeout', 'The commitments check failed (TimeoutError).', undefined],
    ]);
  });

  it('clears its deadline when the call ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await runCheck(runRequest(answering(checkResult({ output: VERDICT })).gateway));
    expect(vi.getTimerCount()).toBe(0);
  });
});
