import { AskdareError, conversationTooLong, plainName } from '../errors';
import type { CheckedAdapter } from './model-provider';
import type { ModelFailure } from './port';

const KINDS: ReadonlySet<string> = new Set(['configuration', 'too_long', 'blocked', 'temporary']);
const MAX_ADVICE = 500;

/** The first line of an adapter's advice, at most 500 characters. */
function oneLine(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const [first = ''] = value.split(/[\r\n\p{Zl}\p{Zp}]/u);
  const line = first
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, MAX_ADVICE);
  return line === '' ? undefined : line;
}

/** What `classify` returned, or nothing when it threw or returned no object. */
function classified(checked: CheckedAdapter, error: unknown): Record<string, unknown> {
  try {
    const failure: unknown = checked.adapter.classify(error);
    return typeof failure === 'object' && failure !== null
      ? (failure as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The client-safe error a failed call ends with, from what the adapter's `classify` makes of it
 * (ADR-0042, decision 5). The cause holds only the status, code and request ID it reports, and its
 * advice: an error's own message may quote the conversation or a key, so it is never read.
 */
export function adapterFailure(checked: CheckedAdapter, error: unknown): AskdareError {
  const failure = classified(checked, error);
  const kind = (
    typeof failure['kind'] === 'string' && KINDS.has(failure['kind'])
      ? failure['kind']
      : 'temporary'
  ) as ModelFailure['kind'];
  const { status: reported, code: rawCode, requestId: rawId } = failure;
  const status =
    typeof reported === 'number' && Number.isInteger(reported) && reported >= 100 && reported <= 599
      ? reported
      : undefined;
  const code = typeof rawCode === 'string' ? plainName(rawCode) : undefined;
  const requestId = typeof rawId === 'string' ? plainName(rawId) : undefined;
  const advice = oneLine(failure['advice']);
  const said = [status && `HTTP ${status}`, code].filter(Boolean).join(', ');
  const hint = kind === 'blocked' && advice ? ` ${advice}` : '';
  const cause = Object.assign(
    new Error(`${checked.label} failed the request${said ? ` (${said})` : ''}.${hint}`),
    {
      name: 'ProviderError',
      status,
      code,
      requestId,
      ...(kind === 'configuration'
        ? { advice: advice ?? `Check the setup of ${checked.label}.` }
        : {}),
    },
  );
  switch (kind) {
    case 'configuration':
      return new AskdareError('bot_unavailable', { cause });
    case 'too_long':
      return conversationTooLong(cause);
    case 'blocked':
      return new AskdareError('content_blocked', { cause });
    case 'temporary': {
      const retry = failure['retryAfterMs'];
      return new AskdareError('upstream_error', {
        cause,
        ...(typeof retry === 'number' && Number.isFinite(retry) && retry > 0
          ? { retryAfterMs: Math.round(retry) }
          : {}),
      });
    }
  }
}
