import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setToken } from './api';
import { deskState, setTaking, startDesk } from './live-desk';

// Taking chats (ADR-0055, decision 6): off when the page opens, a mark at once and every minute
// while on, `taking: false` when turned off, on leaving the page and on sign-out, and the notice
// after a frozen tab.

interface Call {
  readonly body: unknown;
  readonly token: string | undefined;
  readonly keepalive: boolean;
}

let calls: Call[];
let fail: boolean;
let stop: ((quiet: boolean) => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  fail = false;
  setToken('first-token');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({
        body: JSON.parse(String(init.body)),
        token: headers['Authorization']?.replace('Bearer ', ''),
        keepalive: init.keepalive === true,
      });
      if (fail) throw new TypeError('Failed to fetch');
      return Response.json({ taking: true });
    }),
  );
  stop = startDesk();
});

afterEach(() => {
  stop?.(true);
  setToken(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
const ON = { taking: true };
const OFF = { taking: false };

describe('taking chats', () => {
  it('is off when the page opens, and marks nothing', async () => {
    expect(deskState().taking).toBe(false);
    await tick(5 * 60_000);
    expect(calls).toEqual([]);
  });

  it('marks at once and every minute while on, and says so once when turned off', async () => {
    setTaking(true);
    await tick();
    expect(calls.map((call) => call.body)).toEqual([ON]);
    await tick(60_000);
    await tick(60_000);
    expect(calls.map((call) => call.body)).toEqual([ON, ON, ON]);
    setTaking(false);
    await tick(5 * 60_000);
    expect(calls.map((call) => call.body)).toEqual([ON, ON, ON, OFF]);
    expect(deskState().taking).toBe(false);
  });

  it('says it with the old token when the session is stopped, and sends nothing when quiet', async () => {
    setTaking(true);
    await tick();
    stop?.(false);
    setToken(undefined);
    expect(calls.at(-1)).toEqual({ body: OFF, token: 'first-token', keepalive: false });
    expect(deskState().taking).toBe(false);

    stop = startDesk();
    setToken('second-token');
    setTaking(true);
    await tick();
    const before = calls.length;
    stop?.(true);
    await tick(5 * 60_000);
    expect(calls).toHaveLength(before);
  });

  it('says it with keepalive when the page is left', async () => {
    dispatchEvent(new Event('pagehide'));
    expect(calls).toEqual([]);
    setTaking(true);
    await tick();
    dispatchEvent(new Event('pagehide'));
    expect(calls.at(-1)).toEqual({ body: OFF, token: 'first-token', keepalive: true });
  });

  it('says how long the tab was away after more than three minutes between marks, and marks again at once', async () => {
    setTaking(true);
    await tick();
    // A frozen tab: the clock moves, the timers don't.
    vi.setSystemTime(Date.now() + 4 * 60_000);
    await tick(60_000);
    expect(deskState().away).toBe(5);
    await tick(1);
    expect(calls.map((call) => call.body)).toEqual([ON, ON, ON]);
    await tick(60_000);
    expect(calls).toHaveLength(4);
  });

  it('says a mark failed, and tries again a minute later', async () => {
    fail = true;
    setTaking(true);
    await tick();
    expect(deskState().failed).toBe(true);
    fail = false;
    await tick(59_999);
    expect(calls).toHaveLength(1);
    await tick(1);
    expect(calls).toHaveLength(2);
    expect(deskState().failed).toBe(false);
  });
});
