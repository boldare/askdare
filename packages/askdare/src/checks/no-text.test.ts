import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AskdareError } from '../errors';
import type { ModelGateway } from '../gateway';
import { adapterGateway } from '../model/adapter-gateway';
import { scriptedAdapter } from '../model/fake-adapter';
import { adapterOf, modelProvider } from '../model/model-provider';
import { createOpenAIGateway } from '../openai/gateway';
import { OPENAI_TEST_BASE_URL } from '../openai/testing/msw';
import { CHECK_DEADLINE_MS } from './bounds';
import { checkReportFields } from './check-report';
import { type CheckRun, type CheckRunRequest, runCheck } from './run-check';
import { MARKER, runRequest, type TestVerdict, VERDICT } from './testing/check-kit';
import { checkGateway, checkResult } from './testing/fake-gateway';

/*
 * No text of the turn reaches a report or a log (ADR-0052, decision 10, and ADR-0004): every
 * outcome runs with a marker in the visitor's text, the answer, a source, the model's output and a
 * provider's error, and the marker is in no report, no error for `onError` and no console call.
 */

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const;

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
beforeEach(() => {
  for (const method of CONSOLE) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const secret = new Error(`Upstream said: ${MARKER}`);

const answering = (result: Parameters<typeof checkResult>[0]): ModelGateway =>
  checkGateway(async () => checkResult(result));

const failing = (thrown: unknown): ModelGateway => checkGateway(async () => Promise.reject(thrown));

const hanging = (): ModelGateway => checkGateway(() => new Promise(() => {}));

function adapterThatThrows(): ModelGateway {
  const adapter = scriptedAdapter([[{ type: 'throw', error: secret }]], {
    model: () => ({ replies: 'after', structuredOutputs: true }),
  });
  const checked = adapterOf(modelProvider(adapter));
  if (!checked) throw new Error('modelProvider() refused the adapter.');
  return adapterGateway(checked);
}

function openAIThatRefuses(): ModelGateway {
  server.use(
    http.post(`${OPENAI_TEST_BASE_URL}/responses`, () =>
      HttpResponse.json(
        { error: { message: `Invalid input: ${MARKER}`, type: 'invalid_request_error' } },
        { status: 400 },
      ),
    ),
  );
  return createOpenAIGateway({ apiKey: 'sk-test', baseURL: OPENAI_TEST_BASE_URL, maxRetries: 0 });
}

const aborted = (): AbortSignal => {
  const controller = new AbortController();
  controller.abort(new Error(MARKER));
  return controller.signal;
};

type Scenario = [
  string,
  () => ModelGateway,
  Partial<CheckRunRequest<TestVerdict>>,
  CheckRun<TestVerdict>['outcome'],
];

const scenarios: Scenario[] = [
  ['ok', () => answering({ output: { ...VERDICT, reason: MARKER } }), {}, 'ok'],
  ['refused', () => answering({ outcome: 'refused' }), {}, 'refused'],
  ['incomplete', () => answering({ outcome: 'incomplete' }), {}, 'incomplete'],
  ['malformed', () => answering({ outcome: 'malformed' }), {}, 'malformed'],
  ['an output read rejects', () => answering({ output: { price: MARKER } }), {}, 'malformed'],
  [
    'a read that throws with the output',
    () => answering({ output: VERDICT }),
    {
      read: (output) => {
        throw new Error(`${JSON.stringify(output)} ${MARKER}`);
      },
    },
    'malformed',
  ],
  ['no check on the gateway', () => checkGateway(), {}, 'failed'],
  ['no budget', () => answering({ output: VERDICT }), { reserve: async () => undefined }, 'failed'],
  [
    'an abort before the call',
    () => answering({ output: VERDICT }),
    { signal: aborted() },
    'failed',
  ],
  [
    'a reserve that throws',
    () => answering({ output: VERDICT }),
    {
      reserve: async () => {
        throw secret;
      },
    },
    'failed',
  ],
  [
    'a settle that throws',
    () => answering({ output: VERDICT }),
    {
      reserve: async () => ({
        settle: async () => {
          throw secret;
        },
      }),
    },
    'ok',
  ],
  ['an error', () => failing(secret), {}, 'failed'],
  [
    'an AskdareError with a cause',
    () => failing(new AskdareError('upstream_error', { cause: secret })),
    {},
    'failed',
  ],
  [
    'an AskdareError with a message',
    () => failing(new AskdareError('upstream_error', { message: MARKER })),
    {},
    'failed',
  ],
  ['a thrown string', () => failing(MARKER), {}, 'failed'],
  ['an adapter that throws', adapterThatThrows, {}, 'failed'],
  ['OpenAI answering 400', openAIThatRefuses, {}, 'failed'],
];

function expectNoText(run: CheckRun<TestVerdict>, errors: readonly AskdareError[]): void {
  expect(JSON.stringify(checkReportFields(run, 'vendor/strict'))).not.toContain(MARKER);
  for (const error of errors) {
    expect(error.message).not.toContain(MARKER);
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(MARKER);
    expect(String(error.stack)).not.toContain(MARKER);
  }
  for (const method of CONSOLE) {
    const calls = vi.mocked(console[method]).mock.calls;
    for (const args of calls) {
      for (const arg of args) {
        const text =
          arg instanceof Error ? `${arg.name} ${arg.message} ${String(arg.cause)}` : String(arg);
        expect(text).not.toContain(MARKER);
        expect(JSON.stringify(arg) ?? '').not.toContain(MARKER);
      }
    }
  }
}

describe('what a check reports and logs', () => {
  it.each(scenarios)('holds no text for %s', async (_, gateway, overrides, outcome) => {
    const request = runRequest(gateway(), overrides);
    const run = await runCheck(request);
    expect(run.outcome).toBe(outcome);
    expectNoText(run, request.errors);
  });

  it('holds no text for a timeout, or for an abort during the call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = runRequest(hanging());
    const pending = runCheck(late);
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS);
    const timedOut = await pending;
    expect(timedOut).toMatchObject({ outcome: 'failed', reason: 'timeout' });
    expectNoText(timedOut, late.errors);

    const controller = new AbortController();
    const leavingGateway = checkGateway(() => {
      controller.abort(new Error(MARKER));
      return new Promise(() => {});
    });
    const left = runRequest(leavingGateway, { signal: controller.signal });
    const abortedRun = await runCheck(left);
    expect(abortedRun).toMatchObject({ outcome: 'failed', reason: 'aborted' });
    expectNoText(abortedRun, left.errors);
  });
});
