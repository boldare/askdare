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

/** What an API error reports besides its kind: its status, its code and the request's ID. */
const reported = (status: number, code: string) => ({ status, code, requestId: 'req_011' });

const ADVICE = {
  key: 'Anthropic refused the API key. Check ANTHROPIC_API_KEY or the apiKey given to anthropic(), and that the key is active.',
  payment: 'Anthropic asked for payment (HTTP 402). Check the billing of the Anthropic account.',
  forbidden:
    "Anthropic refused the request for this key (HTTP 403). Check the key's workspace and its access to the model.",
  notFound:
    "Anthropic doesn't have the bot's model for this key (HTTP 404). Check the model in defineBot.",
  noCredits: 'The Anthropic account has no credits left. Add credits in the Claude Console.',
  badRequest:
    "Anthropic refused the request (HTTP 400). Check the bot's model and model.reasoning.effort, and the account's spend limit and data retention in the Claude Console.",
  spendLimit:
    'The Anthropic account or workspace reached its spend limit. Raise it in the Claude Console, or wait for it to reset.',
  redirect:
    "Anthropic's address answered with a redirect, which askdare doesn't follow: it would send the key and the conversation elsewhere. Check baseURL in anthropic().",
  noVariable: 'Set ANTHROPIC_API_KEY where the app runs, or pass apiKey to anthropic().',
  emptyKey:
    'The apiKey given to anthropic() is empty. Pass the key, or leave apiKey out to read ANTHROPIC_API_KEY.',
  foreignOrigin:
    'anthropic() refused a request to another address than its baseURL. Check baseURL, and update @boldare/askdare-anthropic.',
  unreadableFile:
    "Anthropic couldn't read a file the visitor attached. askdare leaves that message out of later turns.",
};

const rows: [string, unknown, ModelFailure][] = [
  [
    '401',
    apiError(401, 'authentication_error'),
    { kind: 'configuration', advice: ADVICE.key, ...reported(401, 'authentication_error') },
  ],
  [
    '402',
    apiError(402, 'billing_error'),
    { kind: 'configuration', advice: ADVICE.payment, ...reported(402, 'billing_error') },
  ],
  [
    '403',
    apiError(403, 'permission_error'),
    { kind: 'configuration', advice: ADVICE.forbidden, ...reported(403, 'permission_error') },
  ],
  [
    '404',
    apiError(404, 'not_found_error'),
    { kind: 'configuration', advice: ADVICE.notFound, ...reported(404, 'not_found_error') },
  ],
  [
    'a 400 for an account without credits',
    apiError(400, 'invalid_request_error', {
      message:
        'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.',
    }),
    { kind: 'configuration', advice: ADVICE.noCredits, ...reported(400, 'invalid_request_error') },
  ],
  [
    'another 400',
    apiError(400, 'invalid_request_error'),
    { kind: 'configuration', advice: ADVICE.badRequest, ...reported(400, 'invalid_request_error') },
  ],
  [
    'a 429 of a spend limit',
    apiError(429, 'rate_limit_error', { code: 'enforced_spend_limit_reached' }),
    {
      kind: 'configuration',
      advice: ADVICE.spendLimit,
      ...reported(429, 'enforced_spend_limit_reached'),
    },
  ],
  [
    'another 429',
    apiError(429, 'rate_limit_error', { headers: { 'retry-after-ms': '1500' } }),
    { kind: 'temporary', ...reported(429, 'rate_limit_error'), retryAfterMs: 1_500 },
  ],
  ['a 500', apiError(500, 'api_error'), { kind: 'temporary', ...reported(500, 'api_error') }],
  ['a 503', apiError(503, 'api_error'), { kind: 'temporary', ...reported(503, 'api_error') }],
  [
    'a 529',
    apiError(529, 'overloaded_error'),
    { kind: 'temporary', ...reported(529, 'overloaded_error') },
  ],
  [
    'a 400 for a prompt that is too long',
    apiError(400, 'invalid_request_error', {
      message: 'prompt is too long: 1050000 tokens > 1000000 maximum',
    }),
    { kind: 'too_long', ...reported(400, 'invalid_request_error') },
  ],
  [
    'a 413',
    apiError(413, 'request_too_large'),
    { kind: 'too_long', ...reported(413, 'request_too_large') },
  ],
  [
    'a 413 for a request too large once its files are decoded',
    apiError(413, 'request_too_large', { code: 'request_body_too_large_after_decoding' }),
    { kind: 'too_long', ...reported(413, 'request_body_too_large_after_decoding') },
  ],
  ...['image_dimensions_too_large', 'document_text_limit_exceeded', 'media_processing_failed'].map(
    (code): [string, unknown, ModelFailure] => [
      `a 400 with ${code}, about a file the visitor attached`,
      apiError(400, 'invalid_request_error', { code }),
      { kind: 'blocked', advice: ADVICE.unreadableFile, ...reported(400, code) },
    ],
  ),
  [
    'a 400 with another code',
    apiError(400, 'invalid_request_error', { code: 'media_download_failed' }),
    { kind: 'configuration', advice: ADVICE.badRequest, ...reported(400, 'media_download_failed') },
  ],
  [
    'a 400 that says too many PDF pages, without a code',
    apiError(400, 'invalid_request_error', {
      message: 'A maximum of 100 PDF pages may be provided.',
    }),
    { kind: 'configuration', advice: ADVICE.badRequest, ...reported(400, 'invalid_request_error') },
  ],
  [
    'a context window that ran out',
    new UnexpectedStopError('model_context_window_exceeded'),
    { kind: 'too_long', code: 'model_context_window_exceeded' },
  ],
  [
    'a 307',
    apiError(307, 'redirect'),
    { kind: 'configuration', advice: ADVICE.redirect, ...reported(307, 'redirect') },
  ],
  ['no key', new MissingKeyError(false), { kind: 'configuration', advice: ADVICE.noVariable }],
  ['an empty key', new MissingKeyError(true), { kind: 'configuration', advice: ADVICE.emptyKey }],
  [
    "the guard's refusal",
    new ForeignOriginError(),
    { kind: 'configuration', advice: ADVICE.foreignOrigin },
  ],
  [
    "the guard's refusal inside the SDK's connection error",
    new APIConnectionError({ message: 'Connection failed', cause: new ForeignOriginError() }),
    { kind: 'configuration', advice: ADVICE.foreignOrigin },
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
    expect(classifyAnthropic(error)).toEqual(failure);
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
    ).toEqual({
      kind: 'configuration',
      advice: ADVICE.spendLimit,
      ...reported(400, 'workspace_spend_limit_reached'),
    });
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

  it.each([
    'claude-haiku-5-5 does not support the `fallbacks` parameter.',
    'This model does not support the fallbacks parameter',
  ])('makes a 400 that refuses fallbacks configuration, with what to change: %s', (message) => {
    const failure = classifyAnthropic(apiError(400, 'invalid_request_error', { message }));
    expect(failure).toEqual({
      kind: 'configuration',
      advice:
        "Anthropic has no fallback after a refusal on the bot's model. Remove refusalFallback for it in anthropic({ models }).",
      ...reported(400, 'invalid_request_error'),
    });
    expect(JSON.stringify(failure)).not.toContain('claude-haiku');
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
