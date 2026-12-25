import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  NotFoundError,
} from 'openai';
import { describe, expect, it } from 'vitest';
import { AskdareError, loggableMessage, TurnAbortedError } from '../errors';
import { fromOpenAIError, missingFileError } from './errors';

const apiError = (status: number, body: object, headers: Record<string, string> = {}): APIError =>
  APIError.generate(status, { error: body }, undefined, new Headers(headers));

const asAskdare = (error: Error): AskdareError => {
  expect(error).toBeInstanceOf(AskdareError);
  return error as AskdareError;
};

const causeOf = (error: Error): Error & Record<string, unknown> =>
  (error as Error & { cause: Error & Record<string, unknown> }).cause;

describe('fromOpenAIError', () => {
  it('explains a redirect, which only a client of openai() answers with', () => {
    const error = asAskdare(
      fromOpenAIError(APIError.generate(307, undefined, undefined, new Headers()), false),
    );
    expect(error.code).toBe('bot_unavailable');
    expect(causeOf(error)).toMatchObject({ status: 307 });
    expect(causeOf(error)['advice']).toMatch(/redirect.*Check baseURL in openai\(\)/s);
  });

  it('passes askdare errors and aborted turns through unchanged', () => {
    const own = new AskdareError('rate_limited');
    const aborted = new TurnAbortedError('gone');
    expect(fromOpenAIError(own, false)).toBe(own);
    expect(fromOpenAIError(aborted, true)).toBe(aborted);
  });

  it('tells a server deadline apart from the visitor leaving', () => {
    for (const abort of [
      new APIUserAbortError(),
      new DOMException('stop', 'AbortError'),
      new DOMException('late', 'TimeoutError'),
      Object.assign(new Error('stop'), { name: 'AbortError' }),
    ]) {
      expect(asAskdare(fromOpenAIError(abort, true)).code).toBe('timeout');
      expect(fromOpenAIError(abort, false)).toBeInstanceOf(TurnAbortedError);
    }
  });

  it('maps connection failures, checking timeouts first', () => {
    expect(asAskdare(fromOpenAIError(new APIConnectionTimeoutError(), false)).code).toBe('timeout');
    expect(asAskdare(fromOpenAIError(new APIConnectionError({}), false)).code).toBe(
      'upstream_error',
    );
  });

  it('makes a missing model the operator’s problem and a deleted conversation the visitor’s', () => {
    const model = apiError(404, {
      code: 'model_not_found',
      message: "The model 'x' does not exist",
    });
    expect(model).toBeInstanceOf(NotFoundError);
    expect(asAskdare(fromOpenAIError(model, false)).code).toBe('bot_unavailable');

    const gone = asAskdare(
      fromOpenAIError(
        apiError(404, { message: "Conversation with id 'conv_1' not found." }),
        false,
      ),
    );
    expect(gone.code).toBe('not_found');
    expect(gone.key).toBe('error.conversationGone');

    const other = apiError(404, { message: 'Vector store not found.' });
    expect(asAskdare(fromOpenAIError(other, false)).code).toBe('upstream_error');
  });

  it('treats a rejected key as the bot being unavailable', () => {
    for (const status of [401, 403]) {
      const error = apiError(status, {
        message: 'Incorrect API key provided: sk-proj-abcdef123456.',
      });
      const mapped = asAskdare(fromOpenAIError(error, false));
      expect(mapped.code).toBe('bot_unavailable');
      expect(causeOf(mapped).message).not.toContain('abcdef123456');
    }
  });

  it('passes on how long to wait after a rate limit', () => {
    const ms = asAskdare(fromOpenAIError(apiError(429, {}, { 'retry-after-ms': '1500' }), false));
    expect(ms.code).toBe('upstream_error');
    expect(ms.retryAfterMs).toBe(1500);
    const seconds = fromOpenAIError(apiError(429, {}, { 'retry-after': '2' }), false);
    expect(asAskdare(seconds).retryAfterMs).toBe(2000);
    const none = fromOpenAIError(apiError(429, {}, { 'retry-after': 'soon' }), false);
    expect(asAskdare(none).retryAfterMs).toBeUndefined();
  });

  it('tells a Flex request without capacity to wait, and never a request without Flex', () => {
    // flex-processing guide: "429 Resource Unavailable", with no code given; not billed.
    const unavailable = apiError(
      429,
      { message: 'Resource unavailable for org-secret.', type: 'rate_limit_error' },
      { 'retry-after': '20' },
    );
    const flex = asAskdare(fromOpenAIError(unavailable, false, 'flex'));
    expect(flex).toMatchObject({
      code: 'upstream_error',
      params: { reason: 'flex_unavailable' },
      retryAfterMs: 20_000,
    });
    expect(flex.message).not.toContain('org-secret');
    // The same answer to a request at the default tier is a plain upstream_error.
    expect(asAskdare(fromOpenAIError(unavailable, false)).params).toBeUndefined();
  });

  it('tells a streamed Flex request without capacity to wait', () => {
    // Verified live on 2026-12-01: a stream's error event, so no HTTP status.
    const streamed = new APIError(
      undefined,
      {
        code: 'flex_unavailable',
        message:
          'Flex processing is temporarily unavailable. Please try again later or use standard processing.',
      },
      undefined,
      new Headers(),
    );
    expect(asAskdare(fromOpenAIError(streamed, false, 'flex'))).toMatchObject({
      code: 'upstream_error',
      params: { reason: 'flex_unavailable' },
    });
    expect(asAskdare(fromOpenAIError(streamed, false)).params).toBeUndefined();
  });

  it('stops on billing errors of a Flex request as on any other', () => {
    for (const code of [
      'credit_balance_exhausted',
      'insufficient_quota',
      'project_spend_limit_exceeded',
      'organization_spend_limit_exceeded',
      'organization_usage_limit_exceeded',
    ]) {
      const error = asAskdare(fromOpenAIError(apiError(429, { code }), false, 'flex'));
      expect(error.code).toBe('upstream_error');
      expect(error.params).toBeUndefined();
    }
    const quota = apiError(429, { type: 'insufficient_quota', code: null });
    const plain = asAskdare(fromOpenAIError(quota, false, 'flex'));
    expect(plain.params).toBeUndefined();
    // The server's log and /eval read the type when OpenAI sends no code.
    expect(plain.cause).toMatchObject({ status: 429, code: 'insufficient_quota' });
  });

  it('makes a Flex tier the project or model rejects a configuration error', () => {
    // error-codes guide: "400 - Invalid service_tier argument", param service_tier.
    const rejected = apiError(400, {
      message: 'Invalid service_tier argument: The requested service tier is not allowed.',
      type: 'invalid_request_error',
      param: 'service_tier',
      code: null,
    });
    const error = asAskdare(fromOpenAIError(rejected, false, 'flex'));
    expect(error.code).toBe('bot_unavailable');
    expect(causeOf(error)).toMatchObject({
      code: 'model_setting_rejected',
      setting: 'eval.serviceTier',
    });
  });

  it('keeps status, code and request ID in the cause, never the SDK error itself', () => {
    const error = apiError(
      500,
      { code: 'server_error', message: 'The server had an error.' },
      { 'x-request-id': 'req_123' },
    );
    const cause = causeOf(fromOpenAIError(error, false));
    expect(cause).not.toBe(error);
    expect(cause).toMatchObject({ status: 500, code: 'server_error', requestId: 'req_123' });
    expect(cause).not.toHaveProperty('headers');
    expect(cause).not.toHaveProperty('error');
  });

  it('does not log the visitor’s text when a 400 quotes it', () => {
    const secret = 'my card number is 4111 1111 1111 1111 and my address is';
    const error = apiError(400, {
      message: `Invalid value for 'input': '${secret}'.`,
      param: 'input',
    });
    const cause = causeOf(fromOpenAIError(error, false));
    expect(cause.message).not.toContain('4111');
    expect(cause.message).toContain("'input'");
  });

  it('asks for a new conversation when the context window overflows', () => {
    const overflow = apiError(400, {
      code: 'context_length_exceeded',
      message: 'Your input exceeds the context window of this model.',
    });
    const mapped = asAskdare(fromOpenAIError(overflow, false));
    expect(mapped.code).toBe('invalid_input');
    expect(mapped.key).toBe('error.conversationTooLong');
    const other = asAskdare(fromOpenAIError(apiError(400, { code: 'invalid_value' }), false));
    expect(other.code).toBe('upstream_error');
  });

  it('turns anything else into an internal error', () => {
    expect(asAskdare(fromOpenAIError(new Error('boom'), false)).code).toBe('internal_error');
    expect(asAskdare(fromOpenAIError('boom', false)).code).toBe('internal_error');
  });
});

describe('loggableMessage', () => {
  it('keeps short quoted values such as model and parameter names', () => {
    expect(loggableMessage("Unsupported parameter: 'temperature' for model 'gpt-x'.")).toBe(
      "Unsupported parameter: 'temperature' for model 'gpt-x'.",
    );
  });

  it('cuts keys, long quoted values and very long messages', () => {
    expect(loggableMessage('Incorrect API key provided: sk-proj-abcdef123456')).toBe(
      'Incorrect API key provided: sk-…',
    );
    expect(loggableMessage(`Bad "${'a'.repeat(40)}"`)).toBe('Bad "[…]"');
    expect(loggableMessage('x'.repeat(400))).toHaveLength(301);
  });
});

describe('missingFileError', () => {
  const notFound = (message: string, code: string | null = null): APIError =>
    apiError(404, { message, type: 'invalid_request_error', param: null, code });

  it('reads every file ID from the recorded 404', () => {
    expect(missingFileError(notFound('Files [file-a1, file-b2] were not found'))).toEqual([
      'file-a1',
      'file-b2',
    ]);
    expect(missingFileError(notFound('Files [file-a1] were not found'))).toEqual(['file-a1']);
  });

  it('knows a 404 about files whose IDs it cannot read', () => {
    expect(missingFileError(notFound('No such File object: file-a1'))).toEqual([]);
    expect(missingFileError(notFound('Files [] were not found'))).toEqual([]);
  });

  it('leaves every other failure alone', () => {
    expect(
      missingFileError(notFound('The model does not exist', 'model_not_found')),
    ).toBeUndefined();
    expect(missingFileError(notFound("Conversation with id 'conv_1' not found"))).toBeUndefined();
    expect(missingFileError(notFound('Not found'))).toBeUndefined();
    expect(missingFileError(notFound('Vector store file not found'))).toBeUndefined();
    expect(
      missingFileError(apiError(400, { message: 'Files [file-a1] were not found' })),
    ).toBeUndefined();
    expect(missingFileError(new Error('Files [file-a1] were not found'))).toBeUndefined();
  });
});
