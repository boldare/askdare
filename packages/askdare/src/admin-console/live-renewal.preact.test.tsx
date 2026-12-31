import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send, setToken } from './api';
import { startRenewal } from './live-renewal';

// Renewal (ADR-0055, decision 4): 12 minutes after each token arrived, on the page's own timer,
// whatever the server's clock says. Never past the session's end, and retried on a network error.

let calls: { action: string; token: string | undefined }[];
/** What `renew` answers: a token lasting 15 minutes, or an error. */
let renew: () => Response | 'network';
let stop: ((quiet: boolean) => void) | undefined;

const MINUTE = 60_000;
/** The server's clock, in Unix seconds, `skew` milliseconds behind the page's. */
const serverNow = (skew: number): number => Math.floor((Date.now() - skew) / 1000);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  let issued = 0;
  renew = () => {
    issued += 1;
    return Response.json({ token: `token-${issued}`, expiresAt: serverNow(0) + 900 });
  };
  setToken('token-0');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const headers = init.headers as Record<string, string>;
      calls.push({ action, token: headers['Authorization']?.replace('Bearer ', '') });
      if (action !== 'renew') return Response.json({});
      const answer = renew();
      if (answer === 'network') throw new TypeError('Failed to fetch');
      return answer;
    }),
  );
});

afterEach(() => {
  stop?.(true);
  stop = undefined;
  setToken(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
const renewals = (): number => calls.filter((call) => call.action === 'renew').length;

describe('renewal', () => {
  for (const [name, skew] of [
    ['on the same clock', 0],
    ['with the page 5 minutes ahead', 5 * MINUTE],
    ['with the page 5 minutes behind', -5 * MINUTE],
  ] as const) {
    it(`renews once 12 minutes after the token arrived, ${name}, and the next request carries the new token`, async () => {
      const expiresAt = serverNow(skew) + 900;
      stop = startRenewal(expiresAt, serverNow(skew) + 8 * 3600, Date.now());
      await tick(12 * MINUTE - 1);
      expect(renewals()).toBe(0);
      await tick(1);
      expect(renewals()).toBe(1);
      await send('config', {});
      expect(calls.at(-1)).toEqual({ action: 'config', token: 'token-1' });
      await tick(12 * MINUTE - 1);
      expect(renewals()).toBe(1);
      await tick(1);
      expect(renewals()).toBe(2);
    });
  }

  it('counts the 12 minutes from when the token arrived, not from when it started', async () => {
    const arrived = Date.now();
    await tick(2 * MINUTE);
    stop = startRenewal(serverNow(0) + 780, serverNow(0) + 3600, arrived);
    await tick(10 * MINUTE);
    expect(renewals()).toBe(1);
  });

  it('stops once a token lasts to the session’s end', async () => {
    const endsAt = serverNow(0) + 20 * 60;
    renew = () => Response.json({ token: 'last', expiresAt: endsAt });
    stop = startRenewal(serverNow(0) + 900, endsAt, Date.now());
    await tick(12 * MINUTE);
    expect(renewals()).toBe(1);
    await tick(60 * MINUTE);
    expect(renewals()).toBe(1);
  });

  it('never renews a token that already lasts to the end', async () => {
    const endsAt = serverNow(0) + 900;
    stop = startRenewal(endsAt, endsAt, Date.now());
    await tick(60 * MINUTE);
    expect(renewals()).toBe(0);
  });

  it('tries again every 15 s on a network error while the token lasts', async () => {
    renew = () => 'network';
    stop = startRenewal(serverNow(0) + 900, serverNow(0) + 3600, Date.now());
    await tick(12 * MINUTE);
    expect(renewals()).toBe(1);
    await tick(15_000);
    expect(renewals()).toBe(2);
    await tick(15_000);
    expect(renewals()).toBe(3);
    // Up to the token's 15 minutes, then the next request signs the page out.
    await tick(10 * MINUTE);
    expect(renewals()).toBe(12);
  });

  it('tries again on a 5xx', async () => {
    let first = true;
    renew = () => {
      if (first) {
        first = false;
        return Response.json({ error: { code: 'upstream_error', message: 'x' } }, { status: 502 });
      }
      return Response.json({ token: 'after', expiresAt: serverNow(0) + 900 });
    };
    stop = startRenewal(serverNow(0) + 900, serverNow(0) + 3600, Date.now());
    await tick(12 * MINUTE + 15_000);
    expect(renewals()).toBe(2);
    await send('config', {});
    expect(calls.at(-1)?.token).toBe('after');
  });

  it('stops on not_found, and keeps the token it has', async () => {
    renew = () => Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 });
    stop = startRenewal(serverNow(0) + 900, serverNow(0) + 3600, Date.now());
    await tick(12 * MINUTE);
    await tick(10 * MINUTE);
    expect(renewals()).toBe(1);
    await send('config', {});
    expect(calls.at(-1)?.token).toBe('token-0');
  });

  it('sets no token once stopped', async () => {
    let release: (() => void) | undefined;
    renew = () => Response.json({ token: 'late', expiresAt: serverNow(0) + 900 });
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(Response.json({ token: 'late', expiresAt: serverNow(0) + 900 }));
        }),
    );
    stop = startRenewal(serverNow(0) + 900, serverNow(0) + 3600, Date.now());
    await tick(12 * MINUTE);
    stop(true);
    release?.();
    await tick();
    await send('config', {});
    expect(calls.at(-1)?.token).toBe('token-0');
  });
});
