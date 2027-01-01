import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertsState, startAlerts, turnOnAlerts } from './live-alerts';
import { createLivePoll, type LivePoll } from './live-poll';
import type { LiveEntry } from './types';

// Alerts (ADR-0055, decision 5): nothing before the click, then a tone for each new waiting chat
// and, while the tab is hidden, a notification that names the bot only.

let chats: LiveEntry[];
let tones: number;
let shown: { title: string; options: NotificationOptions }[];
let permission: NotificationPermission;
let throws: boolean;
let hidden: boolean;
let poll: LivePoll;
let stop: (quiet: boolean) => void;
const show = vi.fn();

const entry = (target: string): LiveEntry => ({
  reference: `secret-reference-${target}`,
  target,
  bot: 'support',
  state: 'waiting',
  openedAt: 0,
  activityAt: 0,
});

class FakeAudioContext {
  currentTime = 0;
  destination = {};
  resume = vi.fn(() => Promise.resolve());
  close = vi.fn(() => Promise.resolve());
  createGain() {
    const ramp = () => {};
    return {
      gain: { setValueAtTime: ramp, exponentialRampToValueAtTime: ramp },
      connect: () => ({}),
    };
  }
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect: (node: unknown) => node,
      start: () => {
        tones += 1;
      },
      stop: () => {},
    };
  }
}

class FakeNotification {
  static get permission(): NotificationPermission {
    return permission === 'granted' ? 'default' : permission;
  }
  static requestPermission = vi.fn(() => Promise.resolve(permission));
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(title: string, options: NotificationOptions) {
    if (throws) throw new TypeError('Illegal constructor');
    shown.push({ title, options });
    last = this;
  }
}
let last: FakeNotification | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  chats = [];
  tones = 0;
  shown = [];
  permission = 'granted';
  throws = false;
  hidden = true;
  last = undefined;
  show.mockReset();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('Notification', FakeNotification);
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ chats })),
  );
  poll = createLivePoll(5);
  stop = startAlerts(poll, show);
  poll.start();
});

afterEach(() => {
  stop(true);
  poll.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The next poll, with `next` on the list. */
async function list(...next: LiveEntry[]): Promise<void> {
  chats = next;
  await vi.advanceTimersByTimeAsync(15_000);
}

describe('alerts', () => {
  it('do nothing before the click', async () => {
    await vi.advanceTimersByTimeAsync(0);
    await list(entry('a'));
    expect(tones).toBe(0);
    expect(shown).toEqual([]);
    expect(alertsState()).toBe('off');
  });

  it('play a tone for a new waiting chat after the click, and notify while hidden without the visitor or a reference', async () => {
    await vi.advanceTimersByTimeAsync(0);
    turnOnAlerts();
    await vi.advanceTimersByTimeAsync(0);
    expect(alertsState()).toBe('on');
    await list(entry('a'));
    expect(tones).toBe(1);
    expect(shown).toEqual([
      { title: 'A visitor is waiting', options: { body: 'support', tag: 'askdare-live' } },
    ]);
    expect(JSON.stringify(shown)).not.toContain('secret-reference');
    last?.onclick?.();
    expect(show).toHaveBeenCalledTimes(1);
    // Shown, the tab plays the tone only.
    hidden = false;
    await list(entry('a'), entry('b'));
    expect(tones).toBe(2);
    expect(shown).toHaveLength(1);
  });

  it('leave out the chats already waiting at the click', async () => {
    await list(entry('a'));
    turnOnAlerts();
    await list(entry('a'));
    expect(tones).toBe(0);
    await list(entry('a'), entry('b'));
    expect(tones).toBe(1);
  });

  it('play the tone only when notifications are denied, and say they are blocked', async () => {
    permission = 'denied';
    await vi.advanceTimersByTimeAsync(0);
    turnOnAlerts();
    await vi.advanceTimersByTimeAsync(0);
    expect(alertsState()).toBe('blocked');
    await list(entry('a'));
    expect(tones).toBe(1);
    expect(shown).toEqual([]);
  });

  it('play the tone only when the notification throws, as in Chrome on Android', async () => {
    throws = true;
    await vi.advanceTimersByTimeAsync(0);
    turnOnAlerts();
    await vi.advanceTimersByTimeAsync(0);
    await list(entry('a'));
    expect(tones).toBe(1);
    expect(alertsState()).toBe('blocked');
    await list(entry('a'), entry('b'));
    expect(tones).toBe(2);
  });

  it('play the tone only where the browser has no notifications', async () => {
    vi.stubGlobal('Notification', undefined);
    await vi.advanceTimersByTimeAsync(0);
    turnOnAlerts();
    expect(alertsState()).toBe('blocked');
    await list(entry('a'));
    expect(tones).toBe(1);
  });
});
