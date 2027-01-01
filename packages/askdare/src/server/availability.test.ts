import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BotDefinition, createBot } from '../bot/define-bot';
import type { AskdareError } from '../errors';
import {
  AVAILABILITY_TIMEOUT_MS,
  createAvailability,
  hidesOffer,
  settleWithin,
  watchAvailability,
} from './availability';

const SECRET = 'secret-office-hours-detail';

const bot = (handoff: BotDefinition['handoff']) =>
  createBot({ id: 'support', model: 'test-model', instructions: 'Help.', handoff });

function setup() {
  const errors: string[] = [];
  const available = createAvailability({
    onError: (error: AskdareError) => errors.push(error.message),
  });
  return { errors, available };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createAvailability (ADR-0056)', () => {
  it('is true without handoff.available, and passes the bot, language and identity', async () => {
    const { available, errors } = setup();
    expect(await available(bot(true), { locale: 'pl' })).toBe(true);
    const check = vi.fn(() => true);
    const identity = { id: 'u1', email: 'anna@example.com', claims: {} };
    expect(await available(bot({ available: check }), { locale: 'pl', identity })).toBe(true);
    expect(check).toHaveBeenCalledWith({ bot: 'support', locale: 'pl', identity });
    expect(errors).toEqual([]);
  });

  it('counts anything but true as nobody, without a report', async () => {
    const { available, errors } = setup();
    for (const value of [false, 'yes', 1, undefined, null]) {
      expect(await available(bot({ available: () => value as boolean }), { locale: 'en' })).toBe(
        false,
      );
    }
    expect(await available(bot({ available: async () => true }), { locale: 'en' })).toBe(true);
    expect(errors).toEqual([]);
  });

  it('never rejects: a throw counts as nobody, reported by its class name only', async () => {
    const { available, errors } = setup();
    const throwing = bot({
      available: () => {
        throw new RangeError(SECRET);
      },
    });
    expect(await available(throwing, { locale: 'en' })).toBe(false);
    const rejecting = bot({ available: () => Promise.reject(new TypeError(SECRET)) });
    expect(await available(rejecting, { locale: 'en' })).toBe(false);
    expect(errors).toEqual([
      'The handoff.available hook failed: RangeError.',
      'The handoff.available hook failed: TypeError.',
    ]);
    expect(errors.join()).not.toContain(SECRET);
  });

  it('counts more than two seconds as nobody', async () => {
    vi.useFakeTimers();
    const { available, errors } = setup();
    const answer = available(bot({ available: () => new Promise<boolean>(() => {}) }), {
      locale: 'en',
    });
    await vi.advanceTimersByTimeAsync(AVAILABILITY_TIMEOUT_MS);
    expect(await answer).toBe(false);
    expect(errors).toEqual(['The handoff.available hook failed: HandoffTimeoutError.']);
  });
});

describe('watchAvailability', () => {
  it('says nothing while the check runs, then its answer', async () => {
    let answer!: (value: boolean) => void;
    const check = watchAvailability(new Promise<boolean>((resolve) => (answer = resolve)));
    expect(check.settled()).toBeUndefined();
    answer(false);
    expect(await check.answer).toBe(false);
    expect(check.settled()).toBe(false);
  });
});

describe('a bot whose live chat the console paused (ADR-0057)', () => {
  it('has nobody at once, and asks neither handoff.available nor the desk', async () => {
    const errors: string[] = [];
    const check = vi.fn(() => true);
    const desk = vi.fn(async () => ({ attended: true, open: 0 }));
    const paused = new Set(['support']);
    const available = createAvailability({
      onError: (error: AskdareError) => errors.push(error.message),
      console: { serves: () => true, offer: 'always', desk },
      off: (bot) => paused.has(bot.id),
    });
    const live = bot({ live: true, available: check });
    expect(await available(live, { locale: 'en' })).toBe(false);
    expect(check).not.toHaveBeenCalled();
    expect(desk).not.toHaveBeenCalled();
    paused.clear();
    expect(await available(live, { locale: 'en' })).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    expect(desk).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });
});

describe('settleWithin', () => {
  it('lets a function that answers at once win even with no time left', async () => {
    expect(await settleWithin(0, () => 'now')).toEqual({ ok: true, value: 'now' });
    expect(await settleWithin(-5, async () => 'soon')).toEqual({ ok: true, value: 'soon' });
  });
});

describe('hidesOffer', () => {
  it('is true only with handoff.unavailable.hide true or button', () => {
    const available = () => true;
    expect(hidesOffer(bot(true))).toBe(false);
    expect(hidesOffer(bot({ available }))).toBe(false);
    expect(hidesOffer(bot({ available, unavailable: {} }))).toBe(false);
    expect(hidesOffer(bot({ available, unavailable: { hide: false } }))).toBe(false);
    expect(hidesOffer(bot({ available, unavailable: { hide: true } }))).toBe(true);
    expect(hidesOffer(bot({ available, unavailable: { hide: 'button' } }))).toBe(true);
  });
});

describe("available's two seconds, to the millisecond", () => {
  it('answers nobody at 2,000 ms, not a millisecond before', async () => {
    vi.useFakeTimers();
    const { available } = setup();
    let settled = false;
    const answer = available(bot({ available: () => new Promise<boolean>(() => {}) }), {
      locale: 'en',
    }).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect(await answer).toBe(false);
  });

  it('takes an answer that comes at 1,999 ms', async () => {
    vi.useFakeTimers();
    const { available, errors } = setup();
    const answer = available(
      bot({
        available: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 1_999)),
      }),
      { locale: 'en' },
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await answer).toBe(true);
    expect(errors).toEqual([]);
  });
});
