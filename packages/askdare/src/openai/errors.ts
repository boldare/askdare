import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  NotFoundError,
} from 'openai';
import { MODEL_SETTING_REJECTED } from '../bot/model-settings';
import { conversationGone } from '../conversations/owner';
import { AskdareError, loggableMessage, TurnAbortedError } from '../errors';
import { FLEX_UNAVAILABLE } from '../protocol/eval';
import { flexUnavailable, rejectedSetting, serviceTierRejected } from './model-settings';

/** What OpenAI said, for logs and the developer: status, code, request ID and a loggable message. */
function redacted(error: APIError): Error {
  const copy = new Error(loggableMessage(error.message));
  copy.name = error.name;
  return Object.assign(copy, {
    status: error.status,
    code: error.code,
    requestId: error.requestID,
  });
}

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const ms = Number(headers?.get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return Math.round(ms);
  const seconds = Number(headers?.get('retry-after'));
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000);
  return undefined;
}

/**
 * What `/v1/responses` answers for input files it doesn't have, deleted or expired: 404 with no
 * code and every missing ID in the message (verified live on 2026-11-30, recorded in
 * `testing/fixtures/missing-files.json`).
 */
const FILES_NOT_FOUND = /\bFiles \[([^\]]*)\] were not found\b/;

/**
 * Whether a request failed because input files are gone, and which ones the error names. `undefined`
 * for any other failure; an empty list when it is about files but names none askdare can read.
 */
export function missingFileError(error: unknown): readonly string[] | undefined {
  if (!(error instanceof NotFoundError) || error.code === 'model_not_found') return undefined;
  const { message } = error;
  // A knowledge base's file is the vector store's, not an attachment.
  if (/conversation|vector.store/i.test(message) || !/\bfiles?\b/i.test(message)) return undefined;
  const named = FILES_NOT_FOUND.exec(message)?.[1];
  return named === undefined ? [] : named.split(',').flatMap((id) => id.trim() || []);
}

/**
 * Maps SDK failures to client-safe errors. The SDK error is kept as `cause` for server logs only.
 * `deadlineExceeded` tells a server-side timeout apart from the visitor disconnecting.
 * `serviceTier` is what the request sent: only an eval call sends `flex` (ADR-0036 as built).
 */
export function fromOpenAIError(
  error: unknown,
  deadlineExceeded: boolean,
  serviceTier?: 'flex' | undefined,
): Error {
  if (error instanceof AskdareError || error instanceof TurnAbortedError) return error;
  const isAbort =
    error instanceof APIUserAbortError ||
    (error instanceof DOMException &&
      (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    (error instanceof Error && error.name === 'AbortError');
  if (isAbort) {
    return deadlineExceeded
      ? new AskdareError('timeout', { cause: error })
      : new TurnAbortedError('Turn aborted by the caller.', { cause: error });
  }
  if (error instanceof APIConnectionTimeoutError)
    return new AskdareError('timeout', { cause: redacted(error) });
  if (error instanceof APIConnectionError)
    return new AskdareError('upstream_error', { cause: redacted(error) });
  if (error instanceof NotFoundError) {
    // Verified live (spike S1): a misconfigured model answers 404 `model_not_found`, a deleted
    // conversation answers 404 "Conversation with id '…' not found". Only the latter resets the chat.
    if (error.code === 'model_not_found')
      return new AskdareError('bot_unavailable', { cause: redacted(error) });
    if (/conversation/i.test(error.message)) return conversationGone(redacted(error));
    return new AskdareError('upstream_error', { cause: redacted(error) });
  }
  if (serviceTier === 'flex' && error instanceof APIError) {
    // Flex had no capacity: nothing was billed. The CLI waits and tries again, then reports the
    // case as not run; it never resends at Standard prices.
    if (flexUnavailable(error)) {
      const retry = retryAfterMs(error.headers);
      return new AskdareError('upstream_error', {
        message: "OpenAI's Flex tier has no capacity right now.",
        params: { reason: FLEX_UNAVAILABLE },
        cause: redacted(error),
        ...(retry === undefined ? {} : { retryAfterMs: retry }),
      });
    }
    // The project, or the model, doesn't take Flex: configuration, as a rejected model setting.
    if (serviceTierRejected(error)) {
      const cause = Object.assign(new Error('OpenAI rejected eval.serviceTier: flex.'), {
        name: 'ModelSettingRejected',
        status: error.status,
        code: MODEL_SETTING_REJECTED,
        requestId: error.requestID,
        setting: 'eval.serviceTier',
      });
      return new AskdareError('bot_unavailable', { cause });
    }
  }
  const setting = rejectedSetting(error);
  if (setting !== undefined && error instanceof APIError) {
    // The bot's configuration, not the visitor's message: every turn fails the same way until it
    // changes (ADR-0036, decision 3). Logged with a stable code and the setting, never OpenAI's
    // message, which names the model's other values and could change.
    const cause = Object.assign(new Error(`The bot's model rejected ${setting}.`), {
      name: 'ModelSettingRejected',
      status: error.status,
      code: MODEL_SETTING_REJECTED,
      requestId: error.requestID,
      setting,
    });
    return new AskdareError('bot_unavailable', { cause });
  }
  if (error instanceof APIError) {
    if (error.status === 400 && error.code === 'context_length_exceeded') {
      // The conversation outgrew the model's context window: only a new conversation helps.
      return new AskdareError('invalid_input', {
        message: 'This conversation is too long. Please start a new one.',
        key: 'error.conversationTooLong',
        cause: redacted(error),
      });
    }
    if (error.status === 401 || error.status === 403) {
      return new AskdareError('bot_unavailable', { cause: redacted(error) });
    }
    const retry = error.status === 429 ? retryAfterMs(error.headers) : undefined;
    return new AskdareError('upstream_error', {
      cause: redacted(error),
      ...(retry === undefined ? {} : { retryAfterMs: retry }),
    });
  }
  return new AskdareError('internal_error', { cause: error });
}
