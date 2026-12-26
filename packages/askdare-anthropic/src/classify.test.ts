import { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import type { ModelFailure } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import { classifyAnthropic } from './classify';
import { ForeignOriginError, MissingKeyError, UnexpectedStopError } from './errors';
import { useHostileEnvironment } from './hostile-environment';

/* ADR-0047, decision 4, and ADR-0042, decision 5: what an error of a call means for the bot. */

useHostileEnvironment();

/** A message no advice may repeat. */
const QUOTED = 'Request quoted: my account 4711 and sk-ant-api03-quoted';

function apiError(
  status: number,
  type: string,
  options: {
    readonly message?: string;
    readonly code?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): APIError {
  return APIError.generate(
    status,
    {
      type: 'error',
      error: {
        type,
        message: options.message ?? QUOTED,
        ...(options.code ? { details: { error_code: options.code } } : {}),
      },
      request_id: 'req_011',
    },
    undefined,
    new Headers({ 'request-id': 'req_011', ...options.headers }),
  );
}

const rows: [string, unknown, Partial<ModelFailure>][] = [
  ['401', apiError(401, 'authentication_error'), { kind: 'configuration', status: 401 }],
  ['402', apiError(402, 'billing_error'), { kind: 'configuration', status: 402 }],
  ['403', apiError(403, 'permission_error'), { kind: 'configuration', status: 403 }],
  ['404', apiError(404, 'not_found_error'), { kind: 'configuration', status: 404 }],
  [
    'a 400 for an account without credits',
    apiError(400, 'invalid_request_error', {
      message:
        'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.',
    }),
    { kind: 'configuration', status: 400, advice: expect.stringMatching(/Add credits/) },
  ],
  ['another 400', apiError(400, 'invalid_request_error'), { kind: 'configuration', status: 400 }],
  [
    'a 429 of a spend limit',
    apiError(429, 'rate_limit_error', { code: 'enforced_spend_limit_reached' }),
    { kind: 'configuration', status: 429, code: 'enforced_spend_limit_reached' },
  ],
  [
    'another 429',
    apiError(429, 'rate_limit_error', { headers: { 'retry-after-ms': '1500' } }),
    { kind: 'temporary', status: 429, retryAfterMs: 1_500 },
  ],
  ['a 500', apiError(500, 'api_error'), { kind: 'temporary', status: 500 }],
  ['a 503', apiError(503, 'api_error'), { kind: 'temporary', status: 503 }],
  ['a 529', apiError(529, 'overloaded_error'), { kind: 'temporary', status: 529 }],
  [
    'a 400 for a prompt that is too long',
    apiError(400, 'invalid_request_error', {
      message: 'prompt is too long: 1050000 tokens > 1000000 maximum',
    }),
    { kind: 'too_long', status: 400 },
  ],
  ['a 413', apiError(413, 'request_too_large'), { kind: 'too_long', status: 413 }],
  [
    'a context window that ran out',
    new UnexpectedStopError('model_context_window_exceeded'),
    { kind: 'too_long' },
  ],
  ['a 307', apiError(307, 'redirect'), { kind: 'configuration', status: 307 }],
  ['no key', new MissingKeyError(false), { kind: 'configuration' }],
  ['an empty key', new MissingKeyError(true), { kind: 'configuration' }],
  ["the guard's refusal", new ForeignOriginError(), { kind: 'configuration' }],
  [
    "the guard's refusal inside the SDK's connection error",
    new APIConnectionError({ message: 'Connection failed', cause: new ForeignOriginError() }),
    { kind: 'configuration' },
  ],
  [
    'a connection error',
    new APIConnectionError({ cause: new TypeError('fetch failed') }),
    { kind: 'temporary' },
  ],
  ['a timeout', new APIConnectionTimeoutError(), { kind: 'temporary' }],
  [
    'an error event without a status',
    new APIError(
      undefined,
      { type: 'error', error: { type: 'api_error', message: QUOTED } },
      undefined,
      new Headers(),
    ),
    { kind: 'temporary', code: 'api_error' },
  ],
  [
    'an unexpected stop',
    new UnexpectedStopError('pause_turn'),
    { kind: 'temporary', code: 'pause_turn' },
  ],
  ['an unknown error', new TypeError(QUOTED), { kind: 'temporary' }],
  ['no error at all', undefined, { kind: 'temporary' }],
];

describe('classify (ADR-0047, decision 4)', () => {
  it.each(rows)('makes %s what it means', (_, error, failure) => {
    expect(classifyAnthropic(error)).toMatchObject(failure);
  });

  it.each(rows)("never repeats the API's message in its advice: %s", (_, error) => {
    const failure = classifyAnthropic(error);
    const advice = 'advice' in failure ? String(failure.advice) : '';
    expect(advice).not.toContain('4711');
    expect(advice).not.toContain('sk-ant');
    expect(JSON.stringify(failure)).not.toContain('quoted');
  });

  it("reports the status, the code and the request ID of the API's error", () => {
    expect(classifyAnthropic(apiError(529, 'overloaded_error'))).toEqual({
      kind: 'temporary',
      status: 529,
      code: 'overloaded_error',
      requestId: 'req_011',
    });
  });

  it('reads the code before the status', () => {
    expect(
      classifyAnthropic(
        apiError(400, 'invalid_request_error', { code: 'workspace_spend_limit_reached' }),
      ),
    ).toMatchObject({ kind: 'configuration', advice: expect.stringMatching(/spend limit/) });
  });

  const waitOf = (failure: ModelFailure): number | undefined =>
    failure.kind === 'temporary' ? failure.retryAfterMs : undefined;

  it.each([
    ['retry-after-ms', { 'retry-after-ms': '250' }, 250],
    ['retry-after in seconds', { 'retry-after': '3' }, 3_000],
  ])('takes the wait from %s', (_, headers, wait) => {
    expect(waitOf(classifyAnthropic(apiError(429, 'rate_limit_error', { headers })))).toBe(wait);
  });

  it('takes the wait from retry-after as a date', () => {
    const at = new Date(Date.now() + 60_000).toUTCString();
    const wait = waitOf(
      classifyAnthropic(apiError(503, 'api_error', { headers: { 'retry-after': at } })),
    );
    expect(wait).toBeGreaterThan(55_000);
    expect(wait).toBeLessThanOrEqual(60_000);
  });

  it('never throws', () => {
    const hostile = new Proxy(new Error('x'), {
      get() {
        throw new Error('A getter that throws.');
      },
    });
    expect(classifyAnthropic(hostile)).toEqual({ kind: 'temporary' });
  });
});
