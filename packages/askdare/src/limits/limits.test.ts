import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { rateLimitStoreContract } from '../testing/rate-limit-store-contract';
import { defineTool } from '../tools/define-tool';
import { getClientIp, normalizeIp } from './client-ip';
import { budgetTokens, createLimits } from './limits';
import { memoryStore, type RateLimitStore } from './store';

const bot = createBot({
  id: 'support',
  model: 'm',
  instructions: 'x',
  limits: {
    maxOutputTokens: 100,
    dailyTokens: 1_000,
    dailyTokensPerIp: 600,
    sessionsPerIpPerHour: 2,
    conversationsPerIpPerHour: 3,
    messagesPerVisitorPerMinute: 2,
    messagesPerIpPerMinute: 3,
    maxTurns: 2,
  },
});

const DAY_KEY = 'ask:t:support:2026-10-29';
const DAY_MS = 24 * 60 * 60_000;
const usage = (input: number, output: number) => ({
  inputTokens: input,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: output,
  reasoningTokens: 0,
});

function setup(start = Date.parse('2026-10-29T12:00:00Z'), globalDailyTokens?: number) {
  let clock = start;
  const store = memoryStore({ now: () => clock });
  let disabled = false;
  const limits = createLimits({
    store,
    now: () => clock,
    disabled: () => disabled,
    globalDailyTokens,
  });
  const spent = async (key = DAY_KEY) => (await store.hit(key, 1, 0)).count;
  return {
    limits,
    spent,
    advance: (ms: number) => {
      clock += ms;
    },
    disable: () => {
      disabled = true;
    },
  };
}

/** Each turn reserves ceil(20 / 2) + maxOutputTokens 100 = 110 tokens before history. */
const turn = (clientIp: string, visitorId: string, conversationId?: string) => ({
  clientIp,
  visitorId,
  conversationId,
  inputChars: 20,
});

rateLimitStoreContract('memoryStore', () => memoryStore(), { describe, it, expect });

describe('memoryStore', () => {
  it('counts within a window, refunds with negative amounts and resets after the window', async () => {
    let clock = 0;
    const store = memoryStore({ now: () => clock });
    expect(await store.hit('k', 1_000, 3)).toEqual({ count: 3, resetMs: 1_000 });
    expect(await store.hit('k', 1_000, -1)).toEqual({ count: 2, resetMs: 1_000 });
    clock = 1_000;
    expect(await store.hit('k', 1_000, 1)).toEqual({ count: 1, resetMs: 1_000 });
  });

  it('evicts short-lived rate counters before it would ever forget a budget', async () => {
    const store = memoryStore({ maxKeys: 3 });
    await store.hit('budget', 2 * 86_400_000, 900);
    for (const key of ['r1', 'r2', 'r3', 'r4', 'r5']) await store.hit(key, 60_000, 1);
    expect((await store.hit('budget', 2 * 86_400_000, 0)).count).toBe(900);
  });

  it('fails closed instead of evicting live long windows', async () => {
    const store = memoryStore({ maxKeys: 2 });
    await store.hit('budget-a', 2 * 86_400_000, 1);
    await store.hit('budget-b', 2 * 86_400_000, 1);
    await expect(store.hit('budget-c', 2 * 86_400_000, 1)).rejects.toThrow(/full/);
  });
});

describe('sessions', () => {
  it('limits new sessions per IP per hour', async () => {
    const { limits, advance } = setup();
    await limits.checkSession(bot, { clientIp: '1.1.1.1' });
    await limits.checkSession(bot, { clientIp: '1.1.1.1' });
    await expect(limits.checkSession(bot, { clientIp: '1.1.1.1' })).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfterMs: expect.any(Number),
    });
    await expect(limits.checkSession(bot, { clientIp: '2.2.2.2' })).resolves.toBeUndefined();
    advance(60 * 60_000);
    await expect(limits.checkSession(bot, { clientIp: '1.1.1.1' })).resolves.toBeUndefined();
  });

  it('counts renewals by returning visitors per visitor, not per shared IP', async () => {
    const { limits } = setup();
    for (let index = 0; index < 5; index += 1) {
      await limits.checkSession(bot, { clientIp: 'nat', returningVisitorId: `v${index}` });
    }
    await expect(limits.checkSession(bot, { clientIp: 'nat' })).resolves.toBeUndefined();
  });
});

describe('turns', () => {
  it('limits messages per visitor and per IP', async () => {
    const { limits } = setup();
    await limits.beginTurn(bot, turn('ip', 'v1', 'c1'));
    await limits.beginTurn(bot, turn('ip', 'v1', 'c1'));
    await expect(limits.beginTurn(bot, turn('ip', 'v1', 'c1'))).rejects.toMatchObject({
      code: 'rate_limited',
    });
    await limits.beginTurn(bot, turn('ip', 'v2', 'c2'));
    await expect(limits.beginTurn(bot, turn('ip', 'v3', 'c3'))).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('limits new conversations per IP', async () => {
    const { limits, advance } = setup();
    for (const visitor of ['a', 'b', 'c']) {
      await limits.beginTurn(bot, turn('ip-c', visitor));
      advance(61_000);
    }
    await expect(limits.beginTurn(bot, turn('ip-c', 'd'))).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('counts the first turn of a new conversation and stops long conversations', async () => {
    const { limits, advance } = setup();
    const first = await limits.beginTurn(bot, turn('ip-t', 'v'));
    await first.settle(usage(10, 10), 'conv_long');
    advance(61_000);
    await limits.beginTurn(bot, turn('ip-t', 'v', 'conv_long'));
    advance(61_000);
    await expect(limits.beginTurn(bot, turn('ip-t', 'v', 'conv_long'))).rejects.toMatchObject({
      code: 'rate_limited',
      message: expect.stringContaining('new one'),
    });
  });
});

describe('budgets', () => {
  it('keeps the estimate charged when a turn never settles (aborted or failed)', async () => {
    const { limits, spent } = setup();
    await limits.beginTurn(bot, turn('ip', 'v'));
    expect(await spent()).toBe(110);
  });

  it('replaces the estimate with real usage and includes history in the next estimate', async () => {
    const { limits, spent, advance } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    await first.settle(usage(40, 25), 'conv_1');
    expect(await spent()).toBe(65);
    advance(61_000);
    await limits.beginTurn(bot, turn('ip', 'v', 'conv_1'));
    expect(await spent()).toBe(65 + 40 + 110);
  });

  it('keeps the estimate when the usage is partial or no number (security review)', async () => {
    const { limits, spent, advance } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    await first.settle({ ...usage(0, 0), partial: true }, 'conv_1');
    expect(await spent()).toBe(110);
    advance(61_000);
    // The next turn still counts a history, though the provider reported none.
    const second = await limits.beginTurn(bot, turn('ip', 'v', 'conv_1'));
    expect(await spent()).toBe(110 + 110 + 110);
    for (const broken of [usage(Number.NaN, 1), usage(-500, 1), usage(Infinity, 0)]) {
      await second.settle(broken, 'conv_1');
      expect(await spent()).toBe(330);
    }
    // What is known already is more than the estimate.
    await second.settle({ ...usage(400, 25), partial: true }, 'conv_1');
    expect(await spent()).toBe(110 + 425);
  });

  it('rejects a turn that would exceed the bot budget and refunds the partial reservation', async () => {
    const { limits, spent } = setup();
    for (let index = 0; index < 9; index += 1) {
      await limits.beginTurn(bot, turn(`ip-${index}`, `v${index}`));
    }
    expect(await spent()).toBe(990);
    await expect(limits.beginTurn(bot, turn('ip-9', 'v9'))).rejects.toMatchObject({
      code: 'budget_exceeded',
      retryAfterMs: 12 * 60 * 60_000,
    });
    expect(await spent()).toBe(990);
    expect(await spent('ask:ti:support:ip-9:2026-10-29')).toBe(0);
  });

  it('caps one IP below the bot budget so it cannot take the bot offline for everyone', async () => {
    const { limits, advance } = setup();
    for (let index = 0; index < 5; index += 1) {
      await limits.beginTurn(bot, turn('greedy', `v${index}`, `conv_${index}`));
      advance(61_000);
    }
    await expect(limits.beginTurn(bot, turn('greedy', 'v9', 'conv_9'))).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
    await expect(limits.beginTurn(bot, turn('someone-else', 'w'))).resolves.toBeDefined();
  });

  it('cannot be overshot by concurrent turns', async () => {
    const { limits } = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        limits.beginTurn(bot, turn(`p${index}`, `c${index}`)),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(9);
  });

  it('charges input read from the prompt cache at a tenth, rounded up', async () => {
    const { limits, spent } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    await first.settle({ ...usage(400, 20), cachedInputTokens: 295 }, 'conv_1');
    // 105 uncached + ceil(295 / 10) cached + 20 output
    expect(await spent()).toBe(105 + 30 + 20);
    expect(await spent('ask:ti:support:ip:2026-10-29')).toBe(155);
  });

  it('keeps the history estimate at full weight, in case the cache has gone cold', async () => {
    const { limits, spent, advance } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    await first.settle({ ...usage(300, 20), cachedInputTokens: 200 }, 'conv_1');
    expect(await spent()).toBe(100 + 20 + 20);
    advance(61_000);
    await limits.beginTurn(bot, turn('ip', 'v', 'conv_1'));
    expect(await spent()).toBe(140 + 300 + 110);
  });

  // The port has one operation, so every store counts the same; a shared one answers later.
  const memory = (): RateLimitStore => memoryStore();
  const remote = (): RateLimitStore => {
    const store = memoryStore();
    return {
      shared: true,
      hit: async (key, windowMs, amount) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        const result = await store.hit(key, windowMs, amount);
        await new Promise((resolve) => setTimeout(resolve, 1));
        return result;
      },
    };
  };
  it.each([
    ['memory', memory],
    ['a remote store', remote],
  ])(
    'reserves what a live chat wrote since the last turn, from both sides at once (%s)',
    async (_, create) => {
      const store = create();
      const limits = createLimits({ store });
      const roomy = createBot({ id: 'support', model: 'm', instructions: 'x' });
      const held = async () => {
        const key = `ask:t:support:${new Date().toISOString().slice(0, 10)}`;
        return (await store.hit(key, 2 * DAY_MS, 0)).count;
      };
      const first = await limits.beginTurn(roomy, turn('ip', 'v'));
      await first.settle(usage(40, 25), 'conv_1');
      expect(await held()).toBe(65);
      // 40 messages of 1,000 characters at once: 500 tokens each, and no budget charged for them.
      await Promise.all(Array.from({ length: 40 }, () => limits.countLiveText('conv_1', 1_000)));
      expect(await held()).toBe(65);
      const next = await limits.beginTurn(roomy, turn('ip', 'v', 'conv_1'));
      const reserved = 40 + 40 * 500 + 10 + roomy.limits.maxOutputTokens;
      expect(await held()).toBe(65 + reserved);
      // The turn's real usage replaces it all, and a message counted while it settles stays.
      await Promise.all([
        next.settle(usage(9_000, 50), 'conv_1'),
        limits.countLiveText('conv_1', 200),
      ]);
      expect(await held()).toBe(65 + 9_050);
      await limits.beginTurn(roomy, turn('ip', 'v', 'conv_1'));
      const again = (await held()) - (65 + 9_050) - 10 - roomy.limits.maxOutputTokens;
      // Counted before the turn's size was read, it is part of it; after, it is added.
      expect([9_000, 9_100]).toContain(again);
    },
  );

  it.each([
    ['its default budgets', {}],
    ['a low budget per IP', { dailyTokensPerIp: 5_000 }],
    ['a budget for all below the one per IP', { dailyTokens: 6_000 }],
  ])('answers again on a fresh day after a very long live chat, with %s', async (_, own) => {
    const { limits, advance } = setup();
    const some = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { ...own, maxOutputTokens: 500 },
    });
    const first = await limits.beginTurn(some, turn('ip', 'v'));
    await first.settle(usage(40, 25), 'conv_1');
    for (let index = 0; index < 100; index += 1) await limits.countLiveText('conv_1', 4_100);
    advance(24 * 60 * 60_000);
    // Others were here first today: the bot doesn't need the whole day's budget to answer.
    const other = await limits.beginTurn(some, turn('ip', 'w'));
    await other.settle(usage(700, 100), 'conv_2');
    const back = await limits.beginTurn(some, turn('ip', 'v', 'conv_1'));
    // The model read far more than the estimate held, as may happen once a day: it is charged.
    await back.settle(usage(150_000, 50), 'conv_1');
    advance(24 * 60 * 60_000);
    // Its size is real by now, and still above a low budget: the next day answers again.
    await expect(limits.beginTurn(some, turn('ip', 'v', 'conv_1'))).resolves.toBeDefined();
  });

  it('lets one very long conversation at once onto a budget, and no other once it settled', async () => {
    const { limits, advance, spent } = setup();
    for (const id of ['conv_1', 'conv_2', 'conv_3']) {
      await limits.countLiveText(id, 400_000);
    }
    const starts = await Promise.allSettled(
      ['conv_1', 'conv_2', 'conv_3'].map((id) => limits.beginTurn(bot, turn('ip', id, id))),
    );
    expect(starts.map((start) => start.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    // Three quarters of the bot's 1,000 and of the address's 600.
    expect(await spent()).toBe(750);
    expect(await spent('ask:ti:support:ip:2026-10-29')).toBe(450);
    advance(24 * 60 * 60_000);
    const alone = await limits.beginTurn(bot, turn('ip', 'conv_1', 'conv_1'));
    await alone.settle(usage(200_000, 50), 'conv_1');
    await expect(limits.beginTurn(bot, turn('ip', 'conv_2', 'conv_2'))).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
  });

  it("caps the history by each budget's own size, so many addresses can't pass the bot's", async () => {
    const { limits, spent } = setup();
    const wide = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { maxOutputTokens: 500, dailyTokens: 2_000_000, dailyTokensPerIp: 200_000 },
    });
    const ids = Array.from({ length: 13 }, (_, index) => index);
    for (const id of ids) await limits.countLiveText(`conv_${id}`, 400_000);
    const starts = await Promise.allSettled(
      ids.map((id) => limits.beginTurn(wide, turn(`ip-${id}`, `v-${id}`, `conv_${id}`))),
    );
    const begun = starts.flatMap((start) => (start.status === 'fulfilled' ? [start.value] : []));
    // Each holds all of its 200,510 tokens of the bot's 2M, and 150,000 of its address's 200,000.
    expect(begun).toHaveLength(9);
    const ip = (id: number) => `ask:ti:support:ip-${id}:2026-10-29`;
    expect(await spent()).toBe(9 * 200_510);
    expect(await spent(ip(0))).toBe(150_000);
    // A refused one gave back what it held.
    expect(await spent(ip(12))).toBe(0);
    // Each budget gets back its own share, and is charged the same real usage.
    await Promise.all(begun.map((each, id) => each.settle(usage(199_000, 100), `conv_${id}`)));
    expect(await spent()).toBe(9 * 199_100);
    expect(await spent(ip(0))).toBe(199_100);
  });

  it("keeps each budget's own share when the usage is unknown or partial", async () => {
    const { limits, spent } = setup();
    const wide = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { maxOutputTokens: 500, dailyTokens: 2_000_000, dailyTokensPerIp: 200_000 },
    });
    const ip = 'ask:ti:support:ip:2026-10-29';
    await limits.countLiveText('conv_1', 400_000);
    const begun = await limits.beginTurn(wide, turn('ip', 'v', 'conv_1'));
    for (const unknown of [{ ...usage(0, 0), partial: true as const }, usage(Number.NaN, 1)]) {
      await begun.settle(unknown, 'conv_1');
      expect(await spent()).toBe(200_510);
      expect(await spent(ip)).toBe(150_000);
    }
    // What is known already is more than the address's share, not more than the bot's.
    await begun.settle({ ...usage(170_000, 0), partial: true }, 'conv_1');
    expect(await spent()).toBe(200_510);
    expect(await spent(ip)).toBe(170_000);
  });

  it('holds and gives back each budget its own share across tool rounds', async () => {
    const { limits, spent } = setup();
    const some = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { maxOutputTokens: 90, dailyTokens: 10_000, dailyTokensPerIp: 2_000 },
    });
    const ip = 'ask:ti:support:ip:2026-10-29';
    await limits.countLiveText('conv_1', 5_800);
    const begun = await limits.beginTurn(some, turn('ip', 'v', 'conv_1'));
    expect([await spent(), await spent(ip)]).toEqual([3_000, 1_500]);
    // The address has no room for another round of 1,500: neither budget keeps any of it.
    expect(await begun.extend()).toBe(false);
    expect([await spent(), await spent(ip)]).toEqual([3_000, 1_500]);
    await begun.settle(usage(700, 100), 'conv_1');
    expect([await spent(), await spent(ip)]).toEqual([800, 800]);
    // A short history is below every cap: both hold the same, a round included.
    const next = await limits.beginTurn(some, turn('ip', 'w', 'conv_2'));
    expect(await next.extend()).toBe(true);
    expect([await spent(), await spent(ip)]).toEqual([1_000, 1_000]);
    await next.settle(usage(30, 20), 'conv_2');
    expect([await spent(), await spent(ip)]).toEqual([850, 850]);
  });

  it('refuses the turn after a long live chat when the day has little left', async () => {
    const { limits, advance, spent } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    // More than a quarter of the 600 per IP.
    await first.settle(usage(340, 25), 'conv_1');
    await limits.countLiveText('conv_1', 1_000);
    advance(61_000);
    await expect(limits.beginTurn(bot, turn('ip', 'v', 'conv_1'))).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
    expect(await spent()).toBe(365);
  });

  it('estimates the next turn from the last model call of a tool-using turn', async () => {
    const { limits, spent, advance } = setup();
    const first = await limits.beginTurn(bot, turn('ip', 'v'));
    // Three calls, each re-reading the growing turn (60, 80, 100): 240 in all, 100 to replay.
    await first.settle(usage(240, 30), 'conv_1', 100);
    expect(await spent()).toBe(270);
    advance(61_000);
    // Holding the summed 240 would exceed the per-IP 600.
    await limits.beginTurn(bot, turn('ip', 'v', 'conv_1'));
    expect(await spent()).toBe(270 + 100 + 110);
  });

  it('applies a global budget across bots', async () => {
    const { limits } = setup(Date.parse('2026-10-29T12:00:00Z'), 150);
    await limits.beginTurn(bot, turn('a', 'v'));
    await expect(limits.beginTurn(bot, turn('b', 'w'))).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
  });

  it('honours the kill switch', async () => {
    const { limits, disable } = setup();
    disable();
    await expect(limits.checkSession(bot, { clientIp: 'a' })).rejects.toMatchObject({
      code: 'bot_unavailable',
    });
    await expect(limits.beginTurn(bot, turn('a', 'v'))).rejects.toMatchObject({
      code: 'bot_unavailable',
    });
  });
});

describe('budgetTokens', () => {
  it('charges cache writes, other input and output at full weight', () => {
    expect(budgetTokens({ ...usage(1_000, 50), cacheWriteTokens: 1_000 })).toBe(1_050);
    expect(budgetTokens({ ...usage(1_000, 50), cachedInputTokens: 1_000 })).toBe(150);
    expect(budgetTokens({ ...usage(1_000, 50), cachedInputTokens: 1 })).toBe(1_050);
  });

  it('counts missing or impossible cached counts as nothing cached', () => {
    // Servers other than OpenAI may leave the usage details out (task h1).
    const missing = { ...usage(1_000, 50), cachedInputTokens: undefined as unknown as number };
    expect(budgetTokens(missing)).toBe(1_050);
    expect(budgetTokens({ ...usage(1_000, 50), cachedInputTokens: Number.NaN })).toBe(1_050);
    expect(budgetTokens({ ...usage(1_000, 50), cachedInputTokens: -500 })).toBe(1_050);
    expect(budgetTokens({ ...usage(1_000, 50), cachedInputTokens: 5_000 })).toBe(150);
  });
});

describe('long conversations', () => {
  const defaults = createBot({ id: 'support', model: 'm', instructions: 'x' });

  /**
   * One visitor's conversation shaped like spike S9's 50 turns: about 1,600 more input tokens each
   * turn (80k by turn 50), with the previous turn's input read from the cache. Resolves to the
   * number of turns answered before a budget ran out.
   */
  async function answeredTurns(cacheHit: boolean): Promise<number> {
    const { limits, advance } = setup();
    let previousInput = 0;
    for (let index = 1; index <= defaults.limits.maxTurns; index += 1) {
      const conversationId = index === 1 ? undefined : 'conv_long';
      let reservation: Awaited<ReturnType<typeof limits.beginTurn>>;
      try {
        reservation = await limits.beginTurn(defaults, { ...turn('ip', 'v'), conversationId });
      } catch {
        return index - 1;
      }
      const input = 1_800 + 1_610 * (index - 1);
      const cached = cacheHit ? Math.floor(previousInput / 128) * 128 : 0;
      await reservation.settle({ ...usage(input, 40), cachedInputTokens: cached }, 'conv_long');
      previousInput = input;
      advance(61_000);
    }
    return defaults.limits.maxTurns;
  }

  it('lets a mostly cached conversation run far past where full weight cut it off', async () => {
    // Without cache hits every input token costs full price, and the default 200,000 per IP lasts
    // 15 turns. Charging cached input at full weight cut the cached conversation off there too.
    expect(await answeredTurns(false)).toBe(15);
    // With the history read from the cache (about 95 % of the input), the same budget lasts 34.
    expect(await answeredTurns(true)).toBe(34);
  });
});

describe('exhausted budgets', () => {
  it("tells the operator once a day when a bot's budget runs out, never about one visitor's", async () => {
    let clock = Date.parse('2026-10-29T12:00:00Z');
    const told: string[] = [];
    const limits = createLimits({
      store: memoryStore({ now: () => clock }),
      now: () => clock,
      onExhausted: (message) => told.push(message),
    });
    const small = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { maxOutputTokens: 100, dailyTokens: 1_000, dailyTokensPerIp: 200 },
    });
    // One visitor's budget: refused, but not the operator's business.
    await limits.beginTurn(small, turn('ip-a', 'va'));
    await expect(limits.beginTurn(small, turn('ip-a', 'va2'))).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
    expect(told).toEqual([]);
    // The whole bot's budget, from many IPs: reported once, however often it refuses.
    for (let ip = 0; ip < 12; ip += 1) {
      await limits.beginTurn(small, turn(`ip-${ip}`, `v${ip}`)).catch(() => undefined);
    }
    expect(told).toEqual([
      'The daily token budget of bot "support" (limits.dailyTokens) is used up until 00:00 UTC.',
    ]);
    clock += 24 * 60 * 60_000;
    for (let ip = 0; ip < 12; ip += 1) {
      await limits.beginTurn(small, turn(`ip-${ip}`, `w${ip}`)).catch(() => undefined);
    }
    expect(told).toHaveLength(2);
  });
});

describe('attachments', () => {
  const toolBot = createBot({
    id: 'support',
    model: 'm',
    instructions: 'x',
    limits: { maxOutputTokens: 100, maxSteps: 4, dailyTokens: 100_000, dailyTokensPerIp: 100_000 },
    tools: [
      defineTool({ name: 'ping', description: 'Ping', input: z.object({}), execute: () => 'pong' }),
    ],
  });

  it('reserves one model call up front, and another only for each tool round', async () => {
    const { limits, spent } = setup();
    await limits.beginTurn(bot, { ...turn('ip-a', 'va'), attachmentTokens: 300 });
    expect(await spent()).toBe(110 + 300);
    const reservation = await limits.beginTurn(toolBot, {
      ...turn('ip-b', 'vb'),
      attachmentTokens: 300,
    });
    expect(await spent()).toBe(2 * (110 + 300));
    // Each call re-reads the files, so a tool round holds a whole call more.
    expect(await reservation.extend()).toBe(true);
    expect(await spent()).toBe(3 * (110 + 300));
  });

  it("refuses a tool round the budget can't cover, and settles against what it held", async () => {
    const tight = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { maxOutputTokens: 100, maxSteps: 4, dailyTokens: 100_000, dailyTokensPerIp: 1_000 },
      tools: toolBot.tools,
    });
    const { limits, spent } = setup();
    // A large PDF: one call fits the visitor's budget, three don't.
    const reservation = await limits.beginTurn(tight, {
      ...turn('ip-c', 'vc'),
      attachmentTokens: 300,
    });
    expect(await reservation.extend()).toBe(true);
    expect(await reservation.extend()).toBe(false);
    expect(await spent()).toBe(2 * 410);
    await reservation.settle(
      {
        inputTokens: 500,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      'conv_1',
    );
    expect(await spent()).toBe(550);
  });

  it('caps uploads per visitor, per IP and per bot per day', async () => {
    const { limits, advance } = setup();
    const uploadBot = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { uploadsPerVisitorPerHour: 2, uploadsPerIpPerHour: 3, uploadsPerDay: 4 },
    });
    await limits.checkUpload(uploadBot, { clientIp: 'ip', visitorId: 'v1' });
    await limits.checkUpload(uploadBot, { clientIp: 'ip', visitorId: 'v1' });
    await expect(
      limits.checkUpload(uploadBot, { clientIp: 'ip', visitorId: 'v1' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    await limits.checkUpload(uploadBot, { clientIp: 'ip', visitorId: 'v2' });
    await expect(
      limits.checkUpload(uploadBot, { clientIp: 'ip', visitorId: 'v3' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    advance(60 * 60 * 1000);
    await limits.checkUpload(uploadBot, { clientIp: 'ip-2', visitorId: 'v4' });
    await expect(
      limits.checkUpload(uploadBot, { clientIp: 'ip-3', visitorId: 'v5' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('caps form submissions with the defaults, per visitor and per IP', async () => {
    const { limits } = setup();
    const formBot = createBot({ id: 'support', model: 'm', instructions: 'x' });
    for (let index = 0; index < 5; index += 1) {
      await limits.checkFormSubmission(formBot, { clientIp: 'ip', visitorId: `v${index}` });
    }
    await expect(
      limits.checkFormSubmission(formBot, { clientIp: 'ip', visitorId: 'v9' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it("caps form submissions with the bot's own limits, a minute and a day", async () => {
    const { limits, advance } = setup();
    const formBot = createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: {
        formsPerVisitorPerMinute: 2,
        formsPerIpPerMinute: 8,
        formsPerVisitorPerDay: 3,
        formsPerIpPerDay: 4,
      },
    });
    const send = (visitorId: string, clientIp = 'ip') =>
      limits.checkFormSubmission(formBot, { clientIp, visitorId });
    await send('v1');
    await send('v1');
    await expect(send('v1')).rejects.toMatchObject({ code: 'rate_limited' });
    advance(60 * 1000);
    // The visitor's minute is over, but not their day.
    await send('v1');
    await expect(send('v1')).rejects.toMatchObject({ code: 'rate_limited' });
    // The IP's day: v1 sent 3, so one more from another visitor, then none.
    await send('v2');
    await expect(send('v3')).rejects.toMatchObject({ code: 'rate_limited' });
    await send('v3', 'ip-2');
  });
});

describe('voice', () => {
  const voiceBot = createBot({
    id: 'support',
    model: 'm',
    instructions: 'x',
    voice: { model: 't', maxSeconds: 30 },
    limits: {
      transcriptionsPerVisitorPerHour: 5,
      voiceSecondsPerDay: 100,
      voiceSecondsPerIpPerDay: 60,
    },
  });
  const VOICE_KEY = 'ask:vsi:support:ip:2026-10-29';

  it('reserves the longest dictation and settles the billed seconds', async () => {
    const { limits, spent } = setup();
    const keys = { clientIp: 'ip', visitorId: 'v1' };
    const first = await limits.beginTranscription(voiceBot, keys);
    expect(await spent(VOICE_KEY)).toBe(30);
    await first.settle(4);
    expect(await spent(VOICE_KEY)).toBe(4);
    const second = await limits.beginTranscription(voiceBot, keys);
    await second.settle(0);
    expect(await spent(VOICE_KEY)).toBe(4);
  });

  it('lets two dictations per IP transcribe at once and rounds billed seconds up', async () => {
    const { limits, spent } = setup();
    const first = await limits.beginTranscription(voiceBot, { clientIp: 'ip', visitorId: 'v1' });
    const second = await limits.beginTranscription(voiceBot, { clientIp: 'ip', visitorId: 'v2' });
    await expect(
      limits.beginTranscription(voiceBot, { clientIp: 'ip', visitorId: 'v3' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    await first.settle(3.2);
    await second.settle(1);
    const third = await limits.beginTranscription(voiceBot, { clientIp: 'ip', visitorId: 'v3' });
    await third.settle(0);
    expect(await spent(VOICE_KEY)).toBe(4 + 1);
  });

  it('refuses once the speech budget for the day is used up', async () => {
    const { limits } = setup();
    const keys = { clientIp: 'ip', visitorId: 'v1' };
    await (await limits.beginTranscription(voiceBot, keys)).settle(25);
    await limits.beginTranscription(voiceBot, keys);
    // Typing still works, so the visitor is told only dictation is used up.
    await expect(limits.beginTranscription(voiceBot, keys)).rejects.toMatchObject({
      code: 'budget_exceeded',
      key: 'error.dictationBudget',
    });
  });
});

describe('client IP', () => {
  const request = (headers: Record<string, string>) => new Request('https://app.test', { headers });

  it('takes the entry added by the trusted proxy, ignoring spoofed entries to its left', () => {
    const spoofed = request({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7' });
    expect(getClientIp(spoofed, 'heroku')).toBe('203.0.113.7');
    expect(getClientIp(spoofed, 1)).toBe('203.0.113.7');
    const twoProxies = request({ 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 10.0.0.1' });
    expect(getClientIp(twoProxies, 2)).toBe('203.0.113.7');
  });

  it('does not trust x-real-ip outside Vercel and requires enough proxy entries', () => {
    expect(getClientIp(request({ 'x-real-ip': '9.9.9.9' }), 1)).toBe('unknown');
    expect(getClientIp(request({ 'x-forwarded-for': '203.0.113.7' }), 2)).toBe('unknown');
    expect(getClientIp(request({ 'x-real-ip': '198.51.100.1' }), 'vercel')).toBe('198.51.100.1');
  });

  it('rejects garbage and oversized values', () => {
    expect(getClientIp(request({ 'x-forwarded-for': 'x'.repeat(5_000) }), 1)).toBe('unknown');
    expect(getClientIp(request({ 'x-forwarded-for': '<script>' }), 1)).toBe('unknown');
  });

  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['203.0.113.7:51234', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:85a3:12:8a2e:370:7334:1', '2001:db8:85a3:12::/64'],
    ['2001:db8:85a3:12::99', '2001:db8:85a3:12::/64'],
    ['[2001:db8::1]:443', '2001:db8:0:0::/64'],
    ['256.1.1.1', undefined],
    ['2001:db8::1::2', undefined],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeIp(input)).toBe(expected);
  });
});

describe('lockConversation', () => {
  it('lets one turn hold a conversation at a time, until it releases it or the hold expires', async () => {
    const { limits, advance } = setup();
    const release = await limits.lockConversation(bot, 'conv_1');
    await expect(limits.lockConversation(bot, 'conv_1')).rejects.toMatchObject({
      code: 'rate_limited',
      key: 'error.rate_limited',
    });
    // Other conversations are free.
    await (await limits.lockConversation(bot, 'conv_2'))();
    await release();
    const again = await limits.lockConversation(bot, 'conv_1');
    // A process that died mid-turn never releases: the hold ends within twice the deadline.
    advance(2 * (bot.limits.turnTimeoutMs + 60_000));
    await expect(limits.lockConversation(bot, 'conv_1')).resolves.toBeTypeOf('function');
    await again();
  });

  it('holds a turn for its whole deadline, whenever an earlier one began', async () => {
    const holdMs = bot.limits.turnTimeoutMs + 60_000;
    for (let start = 0; start < 2 * holdMs; start += holdMs / 6) {
      const { limits, advance } = setup();
      await (await limits.lockConversation(bot, 'conv_1'))();
      advance(start);
      const release = await limits.lockConversation(bot, 'conv_1');
      for (let held = 0; held < 5; held += 1) {
        advance(holdMs / 6);
        await expect(limits.lockConversation(bot, 'conv_1')).rejects.toMatchObject({
          code: 'rate_limited',
        });
      }
      await release();
      await expect(limits.lockConversation(bot, 'conv_1')).resolves.toBeTypeOf('function');
    }
  });

  it('lets one of the turns that start together through', async () => {
    const { limits } = setup();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => limits.lockConversation(bot, 'conv_1')),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
    ]);
  });

  it('a release long after the hold expired lets no two later turns in', async () => {
    const { limits, advance } = setup();
    const late = await limits.lockConversation(bot, 'conv_1');
    advance(3 * (bot.limits.turnTimeoutMs + 60_000));
    await late();
    await limits.lockConversation(bot, 'conv_1');
    await expect(limits.lockConversation(bot, 'conv_1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('holds nothing when the store fails halfway', async () => {
    const memory = memoryStore();
    let hits = 0;
    const limits = createLimits({
      store: {
        shared: false,
        hit: (...args) => {
          hits += 1;
          return hits === 2 ? Promise.reject(new Error('down')) : memory.hit(...args);
        },
      },
    });
    await expect(limits.lockConversation(bot, 'conv_1')).rejects.toThrow('down');
    await expect(limits.lockConversation(bot, 'conv_1')).resolves.toBeTypeOf('function');
  });
});

describe('compaction budget (ADR-0029)', () => {
  const big = createBot({
    id: 'support',
    model: 'm',
    instructions: 'x',
    limits: { maxOutputTokens: 100, dailyTokens: 100_000, dailyTokensPerIp: 10_000 },
  });

  it('holds the cached window and about 2,000 output tokens, never the 20,000 maximum', async () => {
    const { limits, spent } = setup();
    const reservation = await limits.beginTurn(big, turn('ip-a', 'va'));
    await reservation.settle(usage(100, 10), 'conv_1');
    expect(await spent()).toBe(110);
    const held = await reservation.compaction(30_000);
    expect(await spent()).toBe(110 + 3_000 + 2_000);
    await held?.settle({
      inputTokens: 30_000,
      cachedInputTokens: 29_000,
      cacheWriteTokens: 0,
      outputTokens: 900,
      reasoningTokens: 0,
    });
    // 1,000 uncached + 2,900 cached at a tenth + 900 output.
    expect(await spent()).toBe(110 + 1_000 + 2_900 + 900);
  });

  it("refuses a compaction the budget can't cover, and holds nothing for it", async () => {
    const { limits, spent } = setup();
    const reservation = await limits.beginTurn(big, turn('ip-b', 'vb'));
    await reservation.settle(usage(100, 10), 'conv_2');
    expect(await reservation.compaction(100_000)).toBe(undefined);
    expect(await spent()).toBe(110);
  });
});

describe('eval turns (ADR-0035)', () => {
  it('skip the per-visitor and per-IP rates and budgets, but count toward the bot budget', async () => {
    const { limits, spent } = setup();
    // Messages per minute (2 per visitor, 3 per IP) and the per-IP budget (600) don't apply.
    for (let index = 0; index < 8; index += 1) {
      const reservation = await limits.beginEvalTurn(bot, { inputChars: 20 });
      await reservation.settle(usage(10, 10), `eval-${index}`);
    }
    expect(await spent()).toBe(160);
    expect(await spent('ask:ti:support:undefined:2026-10-29')).toBe(0);
    // The bot's daily budget (1,000) stops them.
    for (let index = 0; index < 7; index += 1) {
      await limits.beginEvalTurn(bot, { inputChars: 20 });
    }
    await expect(limits.beginEvalTurn(bot, { inputChars: 20 })).rejects.toMatchObject({
      code: 'budget_exceeded',
    });
  });

  it('reserve the history of a continued conversation, and stop with the kill switch', async () => {
    const { limits, spent, disable } = setup();
    const first = await limits.beginEvalTurn(bot, { inputChars: 20 });
    await first.settle(usage(300, 10), 'eval-c', 300);
    const before = await spent();
    await limits.beginEvalTurn(bot, { conversationId: 'eval-c', inputChars: 20 });
    expect((await spent()) - before).toBe(410);
    disable();
    await expect(limits.beginEvalTurn(bot, { inputChars: 20 })).rejects.toMatchObject({
      code: 'bot_unavailable',
    });
  });
  it('reserve a grader call against the bot budget, then charge what it used', async () => {
    const { limits, spent, disable } = setup();
    const reservation = await limits.beginEvalGrade(bot, { inputChars: 400, maxOutputTokens: 300 });
    expect(await spent()).toBe(500);
    await reservation.settle(usage(150, 30));
    expect(await spent()).toBe(180);
    // The bot's daily budget (1,000) refuses one that can't fit.
    await expect(
      limits.beginEvalGrade(bot, { inputChars: 0, maxOutputTokens: 900 }),
    ).rejects.toMatchObject({ code: 'budget_exceeded' });
    disable();
    await expect(
      limits.beginEvalGrade(bot, { inputChars: 0, maxOutputTokens: 10 }),
    ).rejects.toMatchObject({ code: 'bot_unavailable' });
  });
});

/**
 * A shared store with the semantics of `@boldare/askdare-upstash`'s script: INCRBY, then start the
 * window only when the key has none. Core can't import the add-on, so its fake Redis is mirrored.
 */
function upstashLikeStore(now: () => number): RateLimitStore {
  const values = new Map<string, { count: number; expiresAt: number | undefined }>();
  return {
    shared: true,
    async hit(key, windowMs, amount) {
      let entry = values.get(key);
      if (!entry || (entry.expiresAt !== undefined && entry.expiresAt <= now())) {
        entry = { count: 0, expiresAt: undefined };
        values.set(key, entry);
      }
      entry.count += amount;
      entry.expiresAt ??= now() + windowMs;
      return { count: entry.count, resetMs: entry.expiresAt - now() };
    },
  };
}

describe.each([
  ['memoryStore', (now: () => number) => memoryStore({ now })],
  ['an Upstash-like store', upstashLikeStore],
])('remote calls (ADR-0038) with %s', (_, createStore) => {
  const remoteBot = createBot({
    id: 'shop',
    model: 'm',
    instructions: 'x',
    limits: { remoteCalls: { perBotPerDay: 5, perVisitorPerDay: 2 } },
  });

  function remoteSetup() {
    let clock = Date.parse('2026-11-30T12:00:00Z');
    const now = () => clock;
    const store = createStore(now);
    const exhausted: string[] = [];
    let disabled = false;
    const limits = createLimits({
      store,
      now,
      disabled: () => disabled,
      onExhausted: (message) => exhausted.push(message),
    });
    return {
      limits,
      store,
      exhausted,
      advance: (ms: number) => {
        clock += ms;
      },
      disable: () => {
        disabled = true;
      },
    };
  }

  it('allows the defaults: 5 per turn, 1,000 per bot and 100 per visitor a day', () => {
    const plain = createBot({ id: 'p', model: 'm', instructions: 'x' });
    expect(plain.limits.remoteCalls).toEqual({
      perTurn: 5,
      perBotPerDay: 1_000,
      perVisitorPerDay: 100,
    });
    const partial = createBot({
      id: 'q',
      model: 'm',
      instructions: 'x',
      limits: { remoteCalls: { perVisitorPerDay: 7 } },
    });
    expect(partial.limits.remoteCalls).toEqual({
      perTurn: 5,
      perBotPerDay: 1_000,
      perVisitorPerDay: 7,
    });
  });

  it('counts per visitor, per IP and per bot, and refunds what a refused call took', async () => {
    const { limits, store } = remoteSetup();
    const take = (subject: string, clientIp: string) =>
      limits.takeRemoteCall(remoteBot, { subject, clientIp });
    expect(await take('v1', '1.1.1.1')).toBe(true);
    expect(await take('v1', '1.1.1.1')).toBe(true);
    // The visitor's two are used up, whatever their IP.
    expect(await take('v1', '2.2.2.2')).toBe(false);
    // And the IP's two, whoever the visitor.
    expect(await take('v2', '1.1.1.1')).toBe(false);
    expect(await take('v2', '2.2.2.2')).toBe(true);
    // Refused calls left nothing behind.
    expect((await store.hit('ask:xb:shop:2026-11-30', 1, 0)).count).toBe(3);
    expect((await store.hit('ask:xi:shop:2.2.2.2:2026-11-30', 1, 0)).count).toBe(1);
  });

  it('stops the bot for the day and tells the operator once, without IPs', async () => {
    const { limits, exhausted, advance } = remoteSetup();
    const results: boolean[] = [];
    for (let i = 0; i < 8; i += 1) {
      results.push(await limits.takeRemoteCall(remoteBot, { subject: `v${i}` }));
    }
    expect(results).toEqual([true, true, true, true, true, false, false, false]);
    expect(exhausted).toEqual([
      'The daily remote call limit of bot "shop" (limits.remoteCalls.perBotPerDay) is used up until 00:00 UTC; its httpTool and MCP calls fail until then.',
    ]);
    // A new UTC day starts over, and reports again when it runs out.
    advance(DAY_MS);
    expect(await limits.takeRemoteCall(remoteBot, { subject: 'v1' })).toBe(true);
  });

  it('counts eval turns against the bot only', async () => {
    const { limits } = remoteSetup();
    for (let i = 0; i < 5; i += 1) expect(await limits.takeRemoteCall(remoteBot, {})).toBe(true);
    expect(await limits.takeRemoteCall(remoteBot, {})).toBe(false);
  });

  it('refuses every call while the kill switch is on', async () => {
    const { limits, disable } = remoteSetup();
    disable();
    expect(await limits.takeRemoteCall(remoteBot, { subject: 'v1', clientIp: '1.1.1.1' })).toBe(
      false,
    );
  });
});

describe('web search (ADR-0038)', () => {
  const searching = createBot({
    id: 'web',
    model: 'm',
    instructions: 'x',
    limits: { maxOutputTokens: 100, dailyTokens: 100_000, dailyTokensPerIp: 100_000 },
    webSearch: { when: 'always', limits: { perTurn: 2, perVisitorPerDay: 3, perBotPerDay: 5 } },
  });

  it('reserves 8,000 input tokens per search the turn may run, settled on real usage', async () => {
    const { limits, spent } = setup();
    const key = 'ask:t:web:2026-10-29';
    const reservation = await limits.beginTurn(searching, turn('1.1.1.1', 'v1'));
    expect(await spent(key)).toBe(110 + 2 * 8_000);
    // A tool round re-reserves the call, not the searches.
    expect(await reservation.extend()).toBe(true);
    expect(await spent(key)).toBe(220 + 2 * 8_000);
    await reservation.settle(usage(9_000, 50), 'conv_1');
    expect(await spent(key)).toBe(9_050);
  });

  it('counts per visitor, per IP and per bot a day, and reads what is left without counting', async () => {
    const { limits, advance } = setup();
    const visitor = limits.webSearches(searching, { subject: 'v1', clientIp: '1.1.1.1' });
    expect(await visitor.left()).toBe(3);
    expect(await visitor.left()).toBe(3);
    await visitor.count(2);
    expect(await visitor.left()).toBe(1);
    // The same IP under another visitor shares the IP's count.
    const sameIp = limits.webSearches(searching, { subject: 'v2', clientIp: '1.1.1.1' });
    expect(await sameIp.left()).toBe(1);
    const other = limits.webSearches(searching, { subject: 'v3', clientIp: '2.2.2.2' });
    await other.count(3);
    // The bot's five are used up for everyone, an eval run included.
    expect(await limits.webSearches(searching, {}).left()).toBe(0);
    expect(await limits.webSearches(searching, { subject: 'v4', clientIp: '3.3.3.3' }).left()).toBe(
      0,
    );
    advance(24 * 60 * 60_000);
    expect(await visitor.left()).toBe(3);
  });

  it('tells the operator once a day when the bot runs out, and allows nothing when disabled', async () => {
    let clock = Date.parse('2026-10-29T12:00:00Z');
    const store = memoryStore({ now: () => clock });
    const exhausted: string[] = [];
    let disabled = false;
    const limits = createLimits({
      store,
      now: () => clock,
      disabled: () => disabled,
      onExhausted: (message) => exhausted.push(message),
    });
    const counter = limits.webSearches(searching, {});
    await counter.count(5);
    await counter.count(1);
    expect(exhausted).toEqual([
      'The daily web search limit of bot "web" (webSearch.limits.perBotPerDay) is used up until 00:00 UTC.',
    ]);
    clock += 24 * 60 * 60_000;
    expect(await counter.left()).toBe(5);
    disabled = true;
    expect(await counter.left()).toBe(0);
  });
});

describe("the admin console's replies (ADR-0055)", () => {
  it('claims a reply once for 10 minutes, and a release lets it be claimed again', async () => {
    const { limits, advance } = setup();
    const claim = await limits.claimConsoleReply('key-1');
    expect(claim).toBeDefined();
    expect(await limits.claimConsoleReply('key-1')).toBeUndefined();
    await claim?.release();
    expect(await limits.claimConsoleReply('key-1')).toBeDefined();
    expect(await limits.claimConsoleReply('key-2')).toBeDefined();
    advance(10 * 60_000 - 1);
    expect(await limits.claimConsoleReply('key-1')).toBeUndefined();
    advance(1);
    expect(await limits.claimConsoleReply('key-1')).toBeDefined();
  });

  it('remembers a stored reply for 10 minutes', async () => {
    const { limits, advance } = setup();
    expect(await limits.consoleReplyStored('key-1')).toBe(false);
    await limits.markConsoleReply('key-1');
    expect(await limits.consoleReplyStored('key-1')).toBe(true);
    expect(await limits.consoleReplyStored('key-2')).toBe(false);
    advance(10 * 60_000 - 1);
    expect(await limits.consoleReplyStored('key-1')).toBe(true);
    advance(1);
    expect(await limits.consoleReplyStored('key-1')).toBe(false);
  });

  it('takes 60 replies a minute per subject, and nothing while the kill switch is on', async () => {
    const { limits, advance, disable } = setup();
    for (let index = 0; index < 60; index += 1) await limits.takeConsoleReply('subject-1');
    await expect(limits.takeConsoleReply('subject-1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    await limits.takeConsoleReply('subject-2');
    advance(60_000);
    await limits.takeConsoleReply('subject-1');
    disable();
    await expect(limits.takeConsoleReply('subject-2')).rejects.toMatchObject({
      code: 'bot_unavailable',
    });
    await expect(limits.claimConsoleReply('key-3')).rejects.toMatchObject({
      code: 'bot_unavailable',
    });
  });
});

describe('what each model call can write (ADR-0047, decision 4)', () => {
  /** Without a limit of its own, so a call writes the provider's default. */
  const ownless = (dailyTokensPerIp: number) =>
    createBot({
      id: 'support',
      model: 'm',
      instructions: 'x',
      limits: { dailyTokens: 100_000, dailyTokensPerIp },
    });
  const IP_KEY = 'ask:ti:support:ip:2026-10-29';

  it('holds the input and the 4,096 tokens the first call can write', async () => {
    const { limits, spent } = setup();
    await limits.beginTurn(ownless(50_000), { ...turn('ip', 'v'), maxOutputTokens: 4_096 });
    expect([await spent(), await spent(IP_KEY)]).toEqual([10 + 4_096, 10 + 4_096]);
  });

  it("holds another call at the output it is given, and at the first call's without one", async () => {
    const { limits, spent } = setup();
    const reservation = await limits.beginTurn(ownless(50_000), {
      ...turn('ip', 'v'),
      maxOutputTokens: 4_096,
    });
    expect(await reservation.extend(1_024)).toBe(true);
    expect(await spent()).toBe(4_106 + 1_034);
    expect(await reservation.extend()).toBe(true);
    expect(await spent()).toBe(4_106 + 1_034 + 4_106);
  });

  it('refuses a call that can write more than the budget has left, and holds nothing for it', async () => {
    const { limits, spent } = setup();
    const reservation = await limits.beginTurn(ownless(6_000), {
      ...turn('ip', 'v'),
      maxOutputTokens: 4_096,
    });
    expect(await reservation.extend(4_096)).toBe(false);
    expect([await spent(), await spent(IP_KEY)]).toEqual([4_106, 4_106]);
    expect(await reservation.extend(1_024)).toBe(true);
    expect([await spent(), await spent(IP_KEY)]).toEqual([5_140, 5_140]);
  });

  it("caps each call at three quarters of a budget, with the call's own output", async () => {
    const { limits, spent } = setup();
    // 400 tokens of history.
    await limits.countLiveText('conv_1', 800);
    const reservation = await limits.beginTurn(ownless(6_000), turn('ip', 'v', 'conv_1'));
    // 400 + 10 + 1,024: below 4,500, three quarters of the address's 6,000.
    expect([await spent(), await spent(IP_KEY)]).toEqual([1_434, 1_434]);
    // 400 + 10 + 4,096 is more: the address holds 4,500 of it, and the bot all of it.
    expect(await reservation.extend(4_096)).toBe(true);
    expect([await spent(), await spent(IP_KEY)]).toEqual([1_434 + 4_506, 1_434 + 4_500]);
  });

  it('honours maxOutputTokens on an eval turn', async () => {
    const { limits, spent } = setup();
    await limits.beginEvalTurn(ownless(50_000), { inputChars: 20, maxOutputTokens: 4_096 });
    expect(await spent()).toBe(4_106);
  });

  it('keeps everything held on partial usage, the 4,096 and the extended call included', async () => {
    const { limits, spent, advance } = setup();
    const roomy = ownless(50_000);
    const reservation = await limits.beginTurn(roomy, {
      ...turn('ip', 'v'),
      maxOutputTokens: 4_096,
    });
    expect(await reservation.extend(1_024)).toBe(true);
    await reservation.settle({ ...usage(300, 20), partial: true }, 'conv_1');
    expect([await spent(), await spent(IP_KEY)]).toEqual([5_140, 5_140]);
    // The next turn replays at least the first call's estimate as history.
    advance(61_000);
    await limits.beginTurn(roomy, turn('ip', 'v', 'conv_1'));
    expect(await spent()).toBe(5_140 + 4_106 + 1_034);
  });
});

describe('check budget (ADR-0052, decision 4)', () => {
  const roomy = createBot({
    id: 'support',
    model: 'm',
    instructions: 'x',
    limits: { maxOutputTokens: 100, dailyTokens: 100_000, dailyTokensPerIp: 10_000 },
  });
  const IP_KEY = 'ask:ti:support:ip:2026-10-29';
  const GLOBAL_KEY = 'ask:tg:2026-10-29';
  /** 4,000 characters and 1,000 output tokens: 2,000 + 1,000 on each budget. */
  const CHECK = { inputChars: 4_000, maxOutputTokens: 1_000 };
  /** 1,000 uncached input + 1,000 cached at a tenth + 200 output: 1,300. */
  const USED = {
    inputTokens: 2_000,
    cachedInputTokens: 1_000,
    cacheWriteTokens: 0,
    outputTokens: 200,
    reasoningTokens: 0,
  };

  async function settledTurn(globalDailyTokens = 1_000_000) {
    const state = setup(Date.parse('2026-10-29T12:00:00Z'), globalDailyTokens);
    const reservation = await state.limits.beginTurn(roomy, turn('ip', 'v'));
    await reservation.settle(usage(100, 10), 'conv_1');
    const spentAll = async () => [
      await state.spent(),
      await state.spent(IP_KEY),
      await state.spent(GLOBAL_KEY),
    ];
    return { reservation, spentAll };
  }

  it("holds ceil(chars / 2) + output on the bot's, the IP's and the global budget", async () => {
    const { reservation, spentAll } = await settledTurn();
    expect(await spentAll()).toEqual([110, 110, 110]);
    expect(await reservation.check(CHECK)).toBeDefined();
    expect(await spentAll()).toEqual([3_110, 3_110, 3_110]);
  });

  it("holds it on the bot's and the global budget only, for an eval turn", async () => {
    const { limits, spent } = setup(Date.parse('2026-10-29T12:00:00Z'), 1_000_000);
    const reservation = await limits.beginEvalTurn(roomy, { inputChars: 20 });
    await reservation.settle(usage(100, 10), 'eval-1');
    expect(await reservation.check(CHECK)).toBeDefined();
    expect(await spent()).toBe(3_110);
    expect(await spent(GLOBAL_KEY)).toBe(3_110);
    expect(await spent('ask:ti:support:undefined:2026-10-29')).toBe(0);
  });

  it("refuses a check a budget can't cover, and holds nothing on any budget", async () => {
    const { reservation, spentAll } = await settledTurn();
    // The IP's 10,000 can't hold 10,000 more: the bot's and the global hold is given back.
    expect(await reservation.check({ inputChars: 0, maxOutputTokens: 10_000 })).toBeUndefined();
    expect(await spentAll()).toEqual([110, 110, 110]);
    // The same for the global budget, the last one held.
    const tight = await settledTurn(2_000);
    expect(await tight.reservation.check(CHECK)).toBeUndefined();
    expect(await tight.spentAll()).toEqual([110, 110, 110]);
  });

  it('lets a store error through', async () => {
    let failing = false;
    const memory = memoryStore();
    const limits = createLimits({
      store: {
        shared: false,
        hit: (...args) => (failing ? Promise.reject(new Error('down')) : memory.hit(...args)),
      },
    });
    const reservation = await limits.beginTurn(roomy, turn('ip', 'v'));
    failing = true;
    await expect(reservation.check(CHECK)).rejects.toThrow('down');
  });

  it('charges budgetTokens(usage) once settled, in place of the estimate', async () => {
    const { reservation, spentAll } = await settledTurn();
    const held = await reservation.check(CHECK);
    await held?.settle(USED);
    expect(budgetTokens(USED)).toBe(1_300);
    expect(await spentAll()).toEqual([1_410, 1_410, 1_410]);
  });

  it('keeps the estimate of a check that never settles', async () => {
    const { reservation, spentAll } = await settledTurn();
    await reservation.check(CHECK);
    await reservation.check(CHECK);
    expect(await spentAll()).toEqual([6_110, 6_110, 6_110]);
  });
});
