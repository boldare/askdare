import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  NotFoundError,
} from 'openai';
import { isBillingCode } from '../billing';
import { MODEL_SETTING_REJECTED } from '../bot/model-settings';
import { conversationGone } from '../conversations/owner';
import {
  AskdareError,
  conversationTooLong,
  loggableMessage,
  plainName,
  TurnAbortedError,
} from '../errors';
import { FLEX_UNAVAILABLE } from '../protocol/eval';
import { flexUnavailable, rejectedSetting, serviceTierRejected } from './model-settings';
import type { ProviderProfile, UpstreamFailure } from './profiles/profile';

/** What OpenAI said, for logs and the developer: status, code, request ID and a loggable message. */
function redacted(error: APIError): Error {
  const copy = new Error(loggableMessage(error.message));
  copy.name = error.name;
  return Object.assign(copy, {
    status: error.status,
    // Some answers name the failure in `type` only.
    code: error.code ?? error.type,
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

/** An SDK error as a profile's classifier reads it; `flattenError` put the extra fields there. */
export function failureOf(error: APIError): UpstreamFailure {
  const {
    error_type: type,
    limit_source: limitSource,
    content_blocked: contentBlocked,
    message,
  } = (error.error ?? {}) as Record<string, unknown>;
  const { code, param } = error;
  return {
    status: error.status,
    type: typeof type === 'string' ? type : undefined,
    code: typeof code === 'string' ? code : undefined,
    // The SDK's own message puts the status before the server's.
    message: typeof message === 'string' ? message : error.message,
    limitSource: typeof limitSource === 'string' ? limitSource : undefined,
    field: typeof param === 'string' && !/^input\b/.test(param) ? plainName(param) : undefined,
    ...(contentBlocked === true ? { contentBlocked } : {}),
  };
}

/** What a classified failure's cause is named, so a temporary one can be told apart (`isTemporary`). */
const PROVIDER_ERROR = 'ProviderError';

/** The codes of a failure inside OpenAI's stream that passes by itself (`ResponseError.code`). */
const TEMPORARY_STREAM_CODES: ReadonlySet<unknown> = new Set([
  'server_error',
  'rate_limit_exceeded',
]);

/** Refusals a profile's classifier calls temporary for now (ADR-0042, decision 5). */
const REFUSALS: ReadonlySet<unknown> = new Set(['refusal', 'content_policy_violation']);

const codeOf = (cause: unknown): unknown =>
  typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;

/**
 * Whether a model call failed for a while, so another model may answer the turn (ADR-0047,
 * decision 10). Always for a lost connection, the SDK's own timeout included. On OpenAI, also for
 * 408, 429 and 5xx without a billing code, and for a server error or rate limit inside the stream.
 * With a profile, also for what its classifier calls temporary, refusals excepted.
 */
export function isTemporary(error: unknown, profile?: ProviderProfile): boolean {
  if (error instanceof APIConnectionError) return true;
  if (profile) {
    const failure = fromOpenAIError(error, false, undefined, profile);
    const cause = failure instanceof AskdareError ? failure.cause : undefined;
    // Only what the classifier made, not askdare's own error for a stream that stopped early.
    return (
      failure instanceof AskdareError &&
      failure.code === 'upstream_error' &&
      cause instanceof Error &&
      cause.name === PROVIDER_ERROR &&
      !REFUSALS.has(codeOf(cause))
    );
  }
  if (error instanceof APIError) {
    const status = error.status ?? 0;
    return (
      (status === 408 || status === 429 || status >= 500) &&
      !isBillingCode(error.code ?? error.type)
    );
  }
  return (
    error instanceof AskdareError &&
    error.code === 'upstream_error' &&
    TEMPORARY_STREAM_CODES.has(codeOf(error.cause))
  );
}

/** A `response.failed` event, or an `error` one, as a profile's classifier reads it. */
export function streamFailure(event: {
  readonly error: unknown;
  readonly error_type?: unknown;
}): UpstreamFailure {
  const { code, message, error_type: inner } = (event.error ?? {}) as Record<string, unknown>;
  const type = event.error_type ?? inner;
  return {
    type: typeof type === 'string' ? type : undefined,
    code: typeof code === 'string' ? code : undefined,
    message: typeof message === 'string' ? message : 'The response failed.',
  };
}

/**
 * What a provider profile makes of a failure (ADR-0042, decision 5). The cause carries `advice` for
 * the developer, and of the provider's answer its status and error type only: its message can quote
 * the conversation, and unlike OpenAI's, nobody has checked in which shapes.
 */
export function fromFailure(
  profile: ProviderProfile,
  failure: UpstreamFailure,
  details: { readonly requestId?: unknown; readonly retryAfterMs?: number | undefined } = {},
): AskdareError {
  const classified = profile.classify(failure);
  const { status } = failure;
  const code = plainName(failure.type) ?? plainName(failure.code);
  const said = [status && `HTTP ${status}`, code].filter(Boolean).join(', ');
  const { kind } = classified;
  const hint = kind === 'blocked' || kind === 'temporary' ? classified.advice : undefined;
  const cause = Object.assign(
    new Error(
      `${profile.label} failed the request${said ? ` (${said})` : ''}.${hint ? ` ${hint}` : ''}`,
    ),
    {
      name: PROVIDER_ERROR,
      status,
      code,
      requestId: details.requestId ?? undefined,
      ...(kind === 'configuration' ? { advice: classified.advice } : {}),
    },
  );
  switch (kind) {
    case 'configuration':
      return new AskdareError('bot_unavailable', { cause });
    case 'too_long':
      return conversationTooLong(cause);
    case 'blocked':
      return new AskdareError('content_blocked', { cause });
    case 'temporary':
      return new AskdareError('upstream_error', {
        cause,
        ...(details.retryAfterMs === undefined ? {} : { retryAfterMs: details.retryAfterMs }),
      });
  }
}

/**
 * Maps SDK failures to client-safe errors. The SDK error is kept as `cause` for server logs only.
 * `deadlineExceeded` tells a server-side timeout apart from the visitor disconnecting.
 * `serviceTier` is what the request sent: only an eval call sends `flex` (ADR-0036 as built).
 * With a `profile`, its classifier decides what the server's answer means; the rest is shared.
 */
export function fromOpenAIError(
  error: unknown,
  deadlineExceeded: boolean,
  serviceTier?: 'flex' | undefined,
  profile?: ProviderProfile | undefined,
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
  // A rejected model setting reads the same on every provider that has them, so it goes on below.
  if (profile && error instanceof APIError && rejectedSetting(error) === undefined) {
    return fromFailure(profile, failureOf(error), {
      requestId: error.requestID,
      retryAfterMs: retryAfterMs(error.headers),
    });
  }
  // Only clients made by openai() refuse redirects, so only they see one (ADR-0047, decision 7).
  if (error instanceof APIError && Math.floor((error.status ?? 0) / 100) === 3) {
    const cause = Object.assign(redacted(error), {
      advice:
        "OpenAI's address answered with a redirect, which askdare doesn't follow: it would send the conversation somewhere else. Check baseURL in openai().",
    });
    return new AskdareError('bot_unavailable', { cause });
  }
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
      return conversationTooLong(redacted(error));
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
