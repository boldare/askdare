/**
 * The renewal of a session that may answer (ADR-0055, decision 4): 12 minutes after each token
 * arrived, by the page's own timer, so 3 of its 15 minutes remain for a throttled tab and
 * retries. It never reads the server's times against the page's clock. `api.ts` signs out on
 * `unauthorized` and `session_expired`, and nothing here does.
 */
import { ConsoleError, setToken } from './api';
import { request } from './live-request';

const RENEW_MS = 12 * 60_000;
const TOKEN_MS = 15 * 60_000;
const RETRY_MS = 15_000;
/** The codes of a 5xx answer, which a later try may get past. */
const PASSING = new Set(['internal_error', 'upstream_error', 'bot_unavailable', 'timeout']);

/**
 * Renews the token that arrived at `arrivedAt` on the page's clock, and each one after it, until
 * one lasts to `endsAt`. Both `expiresAt` and `endsAt` are the server's Unix seconds.
 */
export function startRenewal(
  expiresAt: number,
  endsAt: number,
  arrivedAt: number,
): (quiet: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let arrived = arrivedAt;
  const renew = async (): Promise<void> => {
    try {
      const answer = await request<{ token: string; expiresAt: number }>('renew', {});
      if (stopped) return;
      setToken(answer.token);
      arrived = Date.now();
      if (answer.expiresAt < endsAt) timer = setTimeout(renew, RENEW_MS);
    } catch (error) {
      if (stopped) return;
      const passing = !(error instanceof ConsoleError) || PASSING.has(error.code);
      // While the token lasts. `not_found` means the session isn't renewed.
      if (passing && Date.now() + RETRY_MS < arrived + TOKEN_MS) {
        timer = setTimeout(renew, RETRY_MS);
      }
    }
  };
  if (expiresAt < endsAt) timer = setTimeout(renew, Math.max(0, arrivedAt + RENEW_MS - Date.now()));
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
