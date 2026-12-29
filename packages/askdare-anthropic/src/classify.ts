import { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import type { ModelFailure } from '@boldare/askdare';
import { ForeignOriginError, MissingKeyError, UnexpectedStopError } from './errors';

// The API's message is only matched against these, never kept or printed.
const NO_CREDITS = /credit balance is too low/i;
/** Not recorded yet: the wording Anthropic's docs give for a prompt over the context window. */
const TOO_LONG = /prompt is too long|exceeds? the (model's )?context (window|limit)/i;
/** Not recorded yet: the wording Anthropic's docs give for `fallbacks` on a model without one. */
const NO_FALLBACK = /does not support the `?fallbacks`? parameter/i;

/** Whether Anthropic's error says the account has no credits. It comes as a 400, not a 402 (S15). */
export function isOutOfCredits(error: unknown): boolean {
  return error instanceof APIError && NO_CREDITS.test(error.apiMessage ?? '');
}

/** The codes of a 400 about a file the visitor attached (`messages.d.ts` in the SDK). */
const FILE_ERRORS: ReadonlySet<string> = new Set([
  'image_dimensions_too_large',
  'document_text_limit_exceeded',
  'media_processing_failed',
]);

const KEY_ADVICE =
  'Anthropic refused the API key. Check ANTHROPIC_API_KEY or the apiKey given to anthropic(), and that the key is active.';

const ADVICE = {
  noVariable: 'Set ANTHROPIC_API_KEY where the app runs, or pass apiKey to anthropic().',
  emptyKey:
    'The apiKey given to anthropic() is empty. Pass the key, or leave apiKey out to read ANTHROPIC_API_KEY.',
  foreignOrigin:
    'anthropic() refused a request to another address than its baseURL. Check baseURL, and update @boldare/askdare-anthropic.',
  redirect:
    "Anthropic's address answered with a redirect, which askdare doesn't follow: it would send the key and the conversation elsewhere. Check baseURL in anthropic().",
  noCredits: 'The Anthropic account has no credits left. Add credits in the Claude Console.',
  noFallback:
    "Anthropic has no fallback after a refusal on the bot's model. Remove refusalFallback for it in anthropic({ models }).",
  spendLimit:
    'The Anthropic account or workspace reached its spend limit. Raise it in the Claude Console, or wait for it to reset.',
  badRequest:
    "Anthropic refused the request (HTTP 400). Check the bot's model and model.reasoning.effort, and the account's spend limit and data retention in the Claude Console.",
  payment: 'Anthropic asked for payment (HTTP 402). Check the billing of the Anthropic account.',
  forbidden:
    "Anthropic refused the request for this key (HTTP 403). Check the key's workspace and its access to the model.",
  notFound:
    "Anthropic doesn't have the bot's model for this key (HTTP 404). Check the model in defineBot.",
  unreadableFile:
    "Anthropic couldn't read a file the visitor attached. askdare leaves that message out of later turns.",
} as const;

/** The wait an error asks for, from `retry-after-ms`, else `retry-after` in seconds or as a date. */
function retryAfterMs(headers: unknown): number | undefined {
  if (!(headers instanceof Headers)) return undefined;
  const ms = Number.parseFloat(headers.get('retry-after-ms') ?? '');
  if (Number.isFinite(ms) && ms > 0) return ms;
  const after = headers.get('retry-after')?.trim();
  if (!after) return undefined;
  const seconds = Number(after);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1_000 : undefined;
  const at = Date.parse(after);
  return Number.isFinite(at) && at > Date.now() ? at - Date.now() : undefined;
}

const causeOf = (error: unknown): unknown =>
  error instanceof Error ? (error as { readonly cause?: unknown }).cause : undefined;

/** What the SDK's error says, for the log: its status, code and request ID. */
function reported(error: APIError): Omit<ModelFailure, 'kind' | 'advice' | 'retryAfterMs'> {
  const code = error.errorCode ?? error.type ?? undefined;
  const requestId = error.requestID ?? undefined;
  return {
    ...(typeof error.status === 'number' ? { status: error.status } : {}),
    ...(typeof code === 'string' && code !== '' ? { code } : {}),
    ...(typeof requestId === 'string' && requestId !== '' ? { requestId } : {}),
  };
}

function classified(error: unknown): ModelFailure {
  if (error instanceof MissingKeyError) {
    return {
      kind: 'configuration',
      advice: error.given ? ADVICE.emptyKey : ADVICE.noVariable,
    };
  }
  if (error instanceof ForeignOriginError || causeOf(error) instanceof ForeignOriginError) {
    return { kind: 'configuration', advice: ADVICE.foreignOrigin };
  }
  if (error instanceof UnexpectedStopError) {
    return error.stop === 'model_context_window_exceeded'
      ? { kind: 'too_long', code: error.stop }
      : { kind: 'temporary', code: error.stop };
  }
  if (!(error instanceof APIError) || error instanceof APIConnectionError) {
    return { kind: 'temporary' };
  }
  const fields = reported(error);
  const { status, code } = fields;
  const configuration = (advice: string): ModelFailure => ({
    kind: 'configuration',
    advice,
    ...fields,
  });
  const temporary = (): ModelFailure => {
    const wait = retryAfterMs(error.headers);
    return { kind: 'temporary', ...fields, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
  };
  // The code first: a spend limit comes as a 429, which is otherwise worth another try.
  if (code?.endsWith('_spend_limit_reached')) return configuration(ADVICE.spendLimit);
  if (code === 'overloaded_error') return temporary();
  // An `error` event in the stream has no status.
  if (status === undefined) return temporary();
  const message = error.apiMessage ?? '';
  if (status >= 300 && status < 400) return configuration(ADVICE.redirect);
  if (status === 400) {
    // It concerns the visitor's message, not the setup. Blocked on a turn's first call, core leaves
    // that message and its file out of later requests (ADR-0042, decision 5), which would
    // otherwise fail the same way.
    if (code !== undefined && FILE_ERRORS.has(code)) {
      return { kind: 'blocked', advice: ADVICE.unreadableFile, ...fields };
    }
    if (isOutOfCredits(error)) return configuration(ADVICE.noCredits);
    if (NO_FALLBACK.test(message)) return configuration(ADVICE.noFallback);
    if (TOO_LONG.test(message)) return { kind: 'too_long', ...fields };
    return configuration(ADVICE.badRequest);
  }
  if (status === 401) return configuration(KEY_ADVICE);
  if (status === 402) return configuration(ADVICE.payment);
  if (status === 403) return configuration(ADVICE.forbidden);
  if (status === 404) return configuration(ADVICE.notFound);
  if (status === 413) return { kind: 'too_long', ...fields };
  return temporary();
}

/**
 * What an error of `respond` means (ADR-0042, decision 5, ADR-0047, decision 4). Never throws.
 * The advice is askdare's own fixed text: the API's message may quote the request or a key.
 */
export function classifyAnthropic(error: unknown): ModelFailure {
  try {
    return classified(error);
  } catch {
    return { kind: 'temporary' };
  }
}
