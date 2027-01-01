import {
  type AdminDashboardRequest,
  type AdminStore,
  type AdminTurnRecord,
  memoryAdminStore,
} from '@boldare/askdare';
import { beforeEach, describe, expect, it } from 'vitest';
import { type AdminPrices, cost, createHandlers, resolution, webSearchCost } from './handlers';
import type {
  WireConversation,
  WireDays,
  WirePage,
  WireRating,
  WireTranscript,
  WireVersions,
} from './wire';

const DAY1 = Date.UTC(2026, 10, 24, 12);
const DAY2 = Date.UTC(2026, 10, 25, 12);

const usage = (
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
  cacheWriteTokens = 0,
) => ({
  inputTokens,
  cachedInputTokens,
  cacheWriteTokens,
  outputTokens,
  reasoningTokens: 0,
});

const turn = (overrides: Partial<AdminTurnRecord>): AdminTurnRecord => ({
  bot: 'support',
  version: 'default',
  conversationId: 'c1',
  visitor: 'v1',
  at: DAY1,
  source: 'chat',
  model: 'model-a',
  durationMs: 10,
  outcome: 'completed',
  usage: usage(1_000_000, 100_000, 500_000),
  steps: 1,
  tools: [],
  citations: 1,
  newConversation: true,
  unanswered: false,
  ...overrides,
});

/** Seals by keeping a table, as core's sealed references would: the browser gets opaque strings. */
function sealer() {
  const sealed = new Map<string, string>();
  return {
    seal: async (value: string) => {
      const reference = `ref-${sealed.size}`;
      sealed.set(reference, value);
      return reference;
    },
    open: async (reference: string) => sealed.get(reference),
  };
}

const prices = { 'model-a': { input: 2, cachedInput: 0.5, output: 8 } };

describe('dashboard handlers', () => {
  let store: AdminStore;
  let keys: ReturnType<typeof sealer>;
  const handlers = createHandlers(prices);
  const call = async <T>(action: string, input: unknown): Promise<T> => {
    const handler = handlers[action];
    if (!handler) throw new Error(`no handler ${action}`);
    const request: AdminDashboardRequest = {
      store,
      input,
      seal: keys.seal,
      open: keys.open,
      signal: new AbortController().signal,
    };
    return (await handler(request)) as T;
  };
  const range = { from: '2026-11-24', to: '2026-11-25' };

  beforeEach(async () => {
    store = memoryAdminStore();
    keys = sealer();
    await store.recordTurn(turn({}));
    await store.recordTurn(
      turn({ at: DAY1 + 1000, newConversation: false, unanswered: true, citations: 0 }),
    );
    await store.recordTurn(turn({ conversationId: 'c2', at: DAY2, usage: usage(10, 10) }));
    await store.recordTurn(
      turn({
        bot: 'sales',
        conversationId: 'c3',
        at: DAY2,
        model: 'model-unpriced',
        outcome: 'failed',
        usage: usage(5, 5),
      }),
    );
    // A playground turn the dashboard leaves out.
    await store.recordTurn(turn({ conversationId: 'c4', at: DAY2, source: 'console' }));
    await store.recordRating({
      bot: 'support',
      conversationId: 'c1',
      visitor: 'v1',
      at: DAY1 + 2000,
      source: 'chat',
      itemId: 'i1',
      rating: 'down',
      comment: '<b>wrong</b> answer',
    });
    await store.recordRating({
      bot: 'support',
      conversationId: 'c2',
      visitor: 'v2',
      at: DAY2 + 2000,
      source: 'chat',
      itemId: 'i2',
      rating: 'up',
    });
    await store.count({
      kind: 'handoff',
      bot: 'support',
      version: 'default',
      at: DAY1,
      source: 'chat',
      state: 'sent',
    });
    await store.count({
      kind: 'handoff',
      bot: 'support',
      version: 'default',
      at: DAY1,
      source: 'chat',
      state: 'limited',
    });
    await store.count({
      kind: 'lead',
      bot: 'support',
      version: 'default',
      at: DAY2,
      source: 'chat',
    });
  });

  describe('days', () => {
    it('prices rows per model and leaves models without a price at null', async () => {
      const days = await call<WireDays>('days', range);
      const day1 = days.models.find((row) => row.day === '2026-11-24' && row.bot === 'support');
      // Two turns of 1M input (500k cached) and 100k output at 2 / 0.5 / 8 per million.
      expect(day1).toMatchObject({ turns: 2, unanswered: 1 });
      expect(day1?.cost).toBeCloseTo(2 * (0.5 * 2 + 0.5 * 0.5 + 0.1 * 8));
      const unpriced = days.models.find((row) => row.model === 'model-unpriced');
      expect(unpriced).toMatchObject({ cost: null, failed: 1, tokens: { input: 5, output: 5 } });
      expect(days.totals.unpriced).toEqual(['model-unpriced']);
      expect(days.totals.cost).toBeCloseTo(2 * 2.05 + (10 * 2 + 10 * 8) / 1e6);
      expect(days.bots).toEqual(['sales', 'support']);
    });

    it('leaves playground turns out', async () => {
      const days = await call<WireDays>('days', range);
      expect(days.totals.turns).toBe(4);
      expect(days.totals.conversations).toBe(3);
    });

    it('gives the resolution rate per bot and day, without limited handoffs', async () => {
      const days = await call<WireDays>('days', { ...range, bot: 'support' });
      const day1 = days.days.find((row) => row.day === '2026-11-24');
      expect(day1).toMatchObject({
        conversations: 1,
        handoffs: 1,
        limited: 1,
        resolution: 0,
        down: 1,
      });
      const day2 = days.days.find((row) => row.day === '2026-11-25');
      expect(day2).toMatchObject({ conversations: 1, handoffs: 0, leads: 1, up: 1, resolution: 1 });
      expect(days.totals.resolution).toBe(0.5);
      expect(days.bots).toEqual(['support']);
    });

    it('refuses malformed and oversized ranges', async () => {
      await expect(call('days', { from: '2026-11-24' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
      await expect(call('days', { from: '24.11.2026', to: '2026-11-25' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
      await expect(call('days', 'nope')).rejects.toMatchObject({ code: 'invalid_input' });
      await expect(call('days', { from: '2024-01-01', to: '2026-11-25' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
      await expect(call('days', { from: '2026-11-25', to: '2026-11-24' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
    });
  });

  describe('conversations', () => {
    it('lists the most expensive first, with sealed references only', async () => {
      const page = await call<WirePage<WireConversation>>('conversations', range);
      expect(page.items.map((item) => item.bot)).toEqual(['support', 'support', 'sales']);
      expect(JSON.stringify(page)).not.toMatch(/"c[1-4]"/);
      expect(await keys.open(page.items[0]?.ref ?? '')).toBe('c1');
      expect(page.items[0]).toMatchObject({ turns: 2, down: 1, transcript: false });
      expect(page.items[0]?.cost).toBeCloseTo(4.1);
      // The sales bot answered with a model that has no price.
      expect(page.items[2]?.cost).toBeNull();
    });

    it('pages with sealed cursors', async () => {
      const first = await call<WirePage<WireConversation>>('conversations', { ...range, limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.cursor).toBeDefined();
      expect(first.cursor).not.toMatch(/^m:/);
      const second = await call<WirePage<WireConversation>>('conversations', {
        ...range,
        limit: 2,
        cursor: first.cursor,
      });
      expect(second.items.map((item) => item.bot)).toEqual(['sales']);
      expect(second.cursor).toBeUndefined();
    });

    it('refuses a reference as a cursor, a raw store cursor and bad limits', async () => {
      const page = await call<WirePage<WireConversation>>('conversations', range);
      await expect(
        call('conversations', { ...range, cursor: page.items[0]?.ref }),
      ).rejects.toMatchObject({ code: 'invalid_input' });
      await expect(call('conversations', { ...range, cursor: 'm:1' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
      for (const limit of [0, 101, 1.5, '10']) {
        await expect(call('conversations', { ...range, limit })).rejects.toMatchObject({
          code: 'invalid_input',
        });
      }
      await expect(call('conversations', { ...range, order: 'cost' })).rejects.toMatchObject({
        code: 'invalid_input',
      });
    });

    it('orders by latest and filters to conversations with a 👎', async () => {
      const latest = await call<WirePage<WireConversation>>('conversations', {
        ...range,
        order: 'latest',
        bot: 'support',
      });
      expect(await Promise.all(latest.items.map((item) => keys.open(item.ref)))).toEqual([
        'c2',
        'c1',
      ]);
      const down = await call<WirePage<WireConversation>>('conversations', {
        ...range,
        rated: 'down',
      });
      expect(down.items).toHaveLength(1);
    });
  });

  describe('ratings', () => {
    it('lists 👎 answers with their comments as given', async () => {
      const page = await call<WirePage<WireRating>>('ratings', { ...range, rating: 'down' });
      expect(page.items).toEqual([
        expect.objectContaining({ bot: 'support', rating: 'down', comment: '<b>wrong</b> answer' }),
      ]);
      expect(await keys.open(page.items[0]?.ref ?? '')).toBe('c1');
      expect(page.items[0]).not.toHaveProperty('conversationId');
      expect(page.items[0]).not.toHaveProperty('visitor');
    });

    it('pages newest first', async () => {
      const first = await call<WirePage<WireRating>>('ratings', { ...range, limit: 1 });
      expect(first.items[0]?.rating).toBe('up');
      const second = await call<WirePage<WireRating>>('ratings', {
        ...range,
        limit: 1,
        cursor: first.cursor,
      });
      expect(second.items[0]?.rating).toBe('down');
      expect(second.cursor).toBeUndefined();
    });
  });

  describe('prompt versions', () => {
    // Two versions of `support` and an old one that only got a rating, hand-summed below. At
    // 2 per million input and 8 per million output (no cached input here):
    //   v1:      c1 (two turns, 1M in + 100k out each = 2.8 + 2.8) on day 1, c5 (failed,
    //            500k in = 1.0) on day 2: 2 conversations, 3 turns, 1 failed, 2 unanswered,
    //            cost 6.6; 👍 1, 👎 2; a sent and a limited handoff; 1 lead.
    //   shorter: c6 (1M in = 2.0) and c7 (250k out = 2.0) on day 2: 2 conversations, cost 4;
    //            👍 1; nothing else.
    //   old:     a 👎 on day 2 to an answer it wrote before the range.
    beforeEach(async () => {
      store = memoryAdminStore();
      const v1 = { version: 'v1', usage: usage(1_000_000, 100_000) };
      await store.recordTurn(turn({ ...v1 }));
      await store.recordTurn(
        turn({ ...v1, at: DAY1 + 1000, newConversation: false, unanswered: true }),
      );
      await store.recordTurn(
        turn({
          ...v1,
          conversationId: 'c5',
          at: DAY2,
          outcome: 'failed',
          unanswered: true,
          usage: usage(500_000, 0),
        }),
      );
      const shorter = { version: 'shorter', at: DAY2 + 5000 };
      await store.recordTurn(
        turn({ ...shorter, conversationId: 'c6', usage: usage(1_000_000, 0) }),
      );
      await store.recordTurn(turn({ ...shorter, conversationId: 'c7', usage: usage(0, 250_000) }));
      // Left out: another bot's v1 and a playground turn.
      await store.recordTurn(turn({ ...v1, bot: 'sales', conversationId: 'c8' }));
      await store.recordTurn(turn({ ...v1, conversationId: 'c9', source: 'console' }));
      const rating = {
        bot: 'support',
        visitor: 'v1',
        source: 'chat' as const,
        itemId: 'i',
      };
      await store.recordRating({
        ...rating,
        version: 'v1',
        conversationId: 'c1',
        at: DAY1,
        rating: 'up',
      });
      await store.recordRating({
        ...rating,
        version: 'v1',
        conversationId: 'c1',
        itemId: 'i2',
        at: DAY1 + 2000,
        rating: 'down',
      });
      await store.recordRating({
        ...rating,
        version: 'v1',
        conversationId: 'c5',
        at: DAY2,
        rating: 'down',
      });
      await store.recordRating({
        ...rating,
        version: 'shorter',
        conversationId: 'c6',
        at: DAY2 + 6000,
        rating: 'up',
      });
      await store.recordRating({
        ...rating,
        version: 'old',
        conversationId: 'c0',
        at: DAY2,
        rating: 'down',
      });
      const count = { bot: 'support', version: 'v1', source: 'chat' as const };
      await store.count({ ...count, kind: 'handoff', at: DAY1, state: 'sent' });
      await store.count({ ...count, kind: 'handoff', at: DAY2, state: 'limited' });
      await store.count({ ...count, kind: 'lead', at: DAY2 });
    });

    it("compares one bot's versions, each rate with its n", async () => {
      const answer = await call<WireVersions>('versions', { ...range, bot: 'support' });
      expect(answer).toMatchObject({ ...range, bot: 'support' });
      expect(answer.versions.map((row) => row.version)).toEqual(['v1', 'shorter', 'old']);
      const [v1, shorter, old] = answer.versions;
      expect(v1).toMatchObject({
        conversations: 2,
        turns: 3,
        failed: 1,
        up: 1,
        down: 2,
        downShare: { n: 3 },
        unanswered: { n: 3 },
        handoffs: { rate: 0.5, n: 2 },
        leads: 1,
        leadsPer100: 50,
        firstDay: '2026-11-24',
      });
      expect(v1?.cost).toBeCloseTo(6.6);
      expect(v1?.costPerConversation).toBeCloseTo(3.3);
      expect(v1?.downShare.rate).toBeCloseTo(2 / 3);
      expect(v1?.unanswered.rate).toBeCloseTo(2 / 3);
      expect(shorter).toMatchObject({
        conversations: 2,
        turns: 2,
        failed: 0,
        up: 1,
        down: 0,
        downShare: { rate: 0, n: 1 },
        unanswered: { rate: 0, n: 2 },
        handoffs: { rate: 0, n: 2 },
        leads: 0,
        leadsPer100: 0,
        firstDay: '2026-11-25',
      });
      expect(shorter?.cost).toBeCloseTo(4);
      expect(shorter?.costPerConversation).toBeCloseTo(2);
      // No turn in the range: no first day, and no rate over conversations it didn't start.
      expect(old).toMatchObject({
        conversations: 0,
        turns: 0,
        down: 1,
        downShare: { rate: 1, n: 1 },
        unanswered: { rate: null, n: 0 },
        handoffs: { rate: null, n: 0 },
        leadsPer100: null,
        cost: null,
        costPerConversation: null,
        firstDay: null,
      });
    });

    it('gives no cost for a version that answered with a model without a price', async () => {
      await store.recordTurn(
        turn({ version: 'shorter', conversationId: 'c10', at: DAY2, model: 'model-unpriced' }),
      );
      const answer = await call<WireVersions>('versions', { ...range, bot: 'support' });
      const shorter = answer.versions.find((row) => row.version === 'shorter');
      expect(shorter).toMatchObject({ cost: null, costPerConversation: null, conversations: 3 });
    });

    it('needs a bot, and compares every version whatever the filter', async () => {
      await expect(call('versions', range)).rejects.toMatchObject({ code: 'invalid_input' });
      const answer = await call<WireVersions>('versions', {
        ...range,
        bot: 'support',
        version: 'v1',
      });
      expect(answer.versions).toHaveLength(3);
    });

    it('filters every view by version', async () => {
      const filter = { ...range, bot: 'support', version: 'shorter' };
      const days = await call<WireDays>('days', filter);
      expect(days.totals).toMatchObject({ turns: 2, conversations: 2, up: 1, down: 0 });
      expect(days.totals.cost).toBeCloseTo(4);
      const conversations = await call<WirePage<WireConversation>>('conversations', filter);
      expect(await Promise.all(conversations.items.map((item) => keys.open(item.ref)))).toEqual([
        'c6',
        'c7',
      ]);
      const ratings = await call<WirePage<WireRating>>('ratings', { ...filter, version: 'v1' });
      expect(ratings.items.map((item) => item.rating)).toEqual(['down', 'down', 'up']);
      const old = await call<WirePage<WireRating>>('ratings', { ...filter, version: 'old' });
      expect(old.items).toHaveLength(1);
    });

    it('refuses a version without its bot, and what is not a version name', async () => {
      for (const input of [
        { ...range, version: 'v1' },
        { ...range, bot: 'support', version: 'V1' },
        { ...range, bot: 'support', version: 'a'.repeat(33) },
        { ...range, bot: 'support', version: 1 },
      ]) {
        await expect(call('days', input)).rejects.toMatchObject({ code: 'invalid_input' });
        await expect(call('conversations', input)).rejects.toMatchObject({
          code: 'invalid_input',
        });
      }
    });
  });

  describe('transcript', () => {
    it('returns the stored transcript of a sealed reference', async () => {
      await store.recordTranscript({
        bot: 'support',
        conversationId: 'c1',
        visitor: 'v1',
        at: DAY1,
        source: 'chat',
        itemId: 'i1',
        input: 'Where is my order?',
        attachments: 0,
        answer: 'It shipped [1].',
        citations: [{ index: 1, title: 'Shipping', url: 'https://example.com/shipping' }],
        reason: 'completed',
      });
      const page = await call<WirePage<WireConversation>>('conversations', range);
      const transcript = await call<WireTranscript>('transcript', { ref: page.items[0]?.ref });
      expect(transcript.turns).toEqual([
        {
          at: DAY1,
          input: 'Where is my order?',
          attachments: 0,
          answer: 'It shipped [1].',
          ai: true,
          model: 'model-a',
          citations: [{ index: 1, title: 'Shipping', url: 'https://example.com/shipping' }],
          reason: 'completed',
        },
      ]);
    });

    it('marks what the model wrote, and names its model only when the day had one (ADR-0045)', async () => {
      const record = {
        bot: 'support',
        conversationId: 'c1',
        visitor: 'v1',
        source: 'chat',
        input: 'Hi',
        attachments: 0,
        citations: [],
        reason: 'completed',
      } as const;
      const page = await call<WirePage<WireConversation>>('conversations', range);
      const ref = page.items[0]?.ref;
      await store.recordTranscript({ ...record, at: DAY1, answer: 'Mine.', check: 'allowed' });
      await store.recordTranscript({
        ...record,
        at: DAY2,
        answer: 'Call [phone].',
        check: 'replaced',
      });
      await store.recordTranscript({
        ...record,
        at: DAY2 + 1,
        answer: undefined,
        check: 'withheld',
      });
      await store.recordTurn(turn({ conversationId: 'c5', at: DAY2, model: 'model-b' }));
      const { turns } = await call<WireTranscript>('transcript', { ref });
      expect(turns.map(({ ai, model }) => [ai, model])).toEqual([
        [true, 'model-a'],
        [true, undefined],
        [false, undefined],
      ]);
    });

    it('answers empty without a transcript, and not_found for unknown references or cursors', async () => {
      const page = await call<WirePage<WireConversation>>('conversations', { ...range, limit: 1 });
      expect(await call('transcript', { ref: page.items[0]?.ref })).toEqual({ turns: [] });
      await expect(call('transcript', { ref: 'forged' })).rejects.toMatchObject({
        code: 'not_found',
      });
      await expect(call('transcript', { ref: page.cursor })).rejects.toMatchObject({
        code: 'not_found',
      });
      await expect(call('transcript', {})).rejects.toMatchObject({ code: 'invalid_input' });
    });
  });
});

describe('web search fees', () => {
  const range = { from: '2026-11-24', to: '2026-11-25', bot: 'support' };
  // At 2 per million input and 8 per million output: c1 is 1M in = 2.0 with 4 searches, c2 is
  // 250k out = 2.0 with 6 searches on another version, c3 is a priced turn with none.
  async function seeded(): Promise<AdminStore> {
    const store = memoryAdminStore();
    await store.recordTurn(turn({ usage: usage(1_000_000, 0), webSearchCalls: 4 }));
    await store.recordTurn(
      turn({
        conversationId: 'c2',
        at: DAY2,
        version: 'v2',
        usage: usage(0, 250_000),
        webSearchCalls: 6,
      }),
    );
    await store.recordTurn(turn({ conversationId: 'c3', at: DAY2, usage: usage(1_000_000, 0) }));
    return store;
  }
  const call = async <T>(
    handlers: ReturnType<typeof createHandlers>,
    store: AdminStore,
    action: string,
    input: unknown,
  ): Promise<T> => {
    const keys = sealer();
    const handler = handlers[action];
    if (!handler) throw new Error(`no handler ${action}`);
    return (await handler({
      store,
      input,
      seal: keys.seal,
      open: keys.open,
      signal: new AbortController().signal,
    })) as T;
  };
  const model = { 'model-a': { input: 2, output: 8 } };

  it('adds web search to the costs at the price per 1,000 calls', async () => {
    const store = await seeded();
    const handlers = createHandlers(model, { webSearch: { per1000Calls: 10 } });
    const days = await call<WireDays>(handlers, store, 'days', range);
    const day1 = days.models.find((row) => row.day === '2026-11-24');
    expect(day1).toMatchObject({ cost: 2, webSearchCalls: 4 });
    expect(day1?.webSearchCost).toBeCloseTo(0.04);
    expect(
      days.models.find((row) => row.day === '2026-11-25' && row.webSearchCalls === 0),
    ).toMatchObject({ cost: 2, webSearchCost: 0 });
    expect(days.totals.webSearch.calls).toBe(10);
    expect(days.totals.webSearch.cost).toBeCloseTo(0.1);
    expect(days.totals.cost).toBeCloseTo(6.1);
    expect(days.totals.unpriced).toEqual([]);

    const answer = await call<WireVersions>(handlers, store, 'versions', range);
    const byName = Object.fromEntries(answer.versions.map((row) => [row.version, row]));
    expect(byName['default']?.webSearch.calls).toBe(4);
    expect(byName['default']?.cost).toBeCloseTo(4.04);
    expect(byName['default']?.costPerConversation).toBeCloseTo(2.02);
    expect(byName['v2']?.webSearch.cost).toBeCloseTo(0.06);
    expect(byName['v2']?.cost).toBeCloseTo(2.06);
  });

  it('counts the searches without a price, and leaves their fee out of the costs', async () => {
    const store = await seeded();
    const handlers = createHandlers(model);
    const days = await call<WireDays>(handlers, store, 'days', range);
    expect(days.models.find((row) => row.day === '2026-11-24')).toMatchObject({
      cost: 2,
      webSearchCalls: 4,
      webSearchCost: null,
    });
    expect(days.totals.webSearch).toEqual({ calls: 10, cost: null });
    expect(days.totals.cost).toBeCloseTo(6);
    // Unpriced models stay a list of models; web search has its own field.
    expect(days.totals.unpriced).toEqual([]);

    const answer = await call<WireVersions>(handlers, store, 'versions', range);
    const v2 = answer.versions.find((row) => row.version === 'v2');
    expect(v2?.webSearch).toEqual({ calls: 6, cost: null });
    expect(v2?.cost).toBeCloseTo(2);
  });

  it('reads a daily row without web searches, as stores before 0.9 return it, as none', async () => {
    const memory = await seeded();
    const old: AdminStore = {
      ...memory,
      days: async (query, signal) => {
        const days = await memory.days(query, signal);
        return {
          ...days,
          turns: days.turns.map(({ webSearchCalls: _calls, ...row }) => row),
        };
      },
    };
    const handlers = createHandlers(model);
    const days = await call<WireDays>(handlers, old, 'days', range);
    expect(days.totals.webSearch).toEqual({ calls: 0, cost: 0 });
    expect(days.models.every((row) => row.webSearchCalls === 0 && row.webSearchCost === 0)).toBe(
      true,
    );
    const answer = await call<WireVersions>(handlers, old, 'versions', range);
    expect(answer.versions.map((row) => row.webSearch)).toEqual([
      { calls: 0, cost: 0 },
      { calls: 0, cost: 0 },
    ]);
  });
});

describe('turns that moved to a fallback model', () => {
  const range = { from: '2026-11-24', to: '2026-11-25', bot: 'support' };
  const call = async (store: AdminStore): Promise<WireDays> => {
    const keys = sealer();
    const handler = createHandlers(prices)['days'];
    if (!handler) throw new Error('no handler days');
    return (await handler({
      store,
      input: range,
      seal: keys.seal,
      open: keys.open,
      signal: new AbortController().signal,
    })) as WireDays;
  };

  it('counts them on the fallback model’s rows and in the totals, failed ones included', async () => {
    const store = memoryAdminStore();
    const moved = { model: 'model-b', fallback: true as const };
    await store.recordTurn(turn({ ...moved }));
    await store.recordTurn(turn({ ...moved, conversationId: 'c2', at: DAY2, outcome: 'failed' }));
    await store.recordTurn(turn({ conversationId: 'c3', at: DAY2 }));
    const days = await call(store);
    expect(days.models.map((row) => [row.day, row.model, row.turns, row.fallbackTurns])).toEqual([
      ['2026-11-24', 'model-b', 1, 1],
      ['2026-11-25', 'model-a', 1, 0],
      ['2026-11-25', 'model-b', 1, 1],
    ]);
    expect(days.totals).toMatchObject({ turns: 3, failed: 1, fallbackTurns: 2 });
  });

  it('reads a daily row without them, as stores before 0.10 return it, as none', async () => {
    const memory = memoryAdminStore();
    await memory.recordTurn(turn({ model: 'model-b', fallback: true }));
    const old: AdminStore = {
      ...memory,
      days: async (query, signal) => {
        const days = await memory.days(query, signal);
        return { ...days, turns: days.turns.map(({ fallbackTurns: _moved, ...row }) => row) };
      },
    };
    const days = await call(old);
    expect(days.models.map((row) => row.fallbackTurns)).toEqual([0]);
    expect(days.totals.fallbackTurns).toBe(0);
  });
});

describe('webSearchCost', () => {
  it('is 0 without searches, null without a price, and the price per 1,000 otherwise', () => {
    expect(webSearchCost(0, {})).toBe(0);
    expect(webSearchCost(3, {})).toBeNull();
    expect(webSearchCost(250, { webSearch: { per1000Calls: 10 } })).toBe(2.5);
    expect(webSearchCost(0, { webSearch: { per1000Calls: 10 } })).toBe(0);
  });
});

describe('cost', () => {
  it('prices cached input at its own price, or as input without one', () => {
    expect(
      cost({ input: 1e6, cachedInput: 1e6, cacheWrite: 0, output: 0 }, { input: 2, output: 8 }),
    ).toBe(2);
    expect(
      cost(
        { input: 1e6, cachedInput: 1e6, cacheWrite: 0, output: 0 },
        { input: 2, cachedInput: 0.5, output: 8 },
      ),
    ).toBe(0.5);
    expect(cost({ input: 0, cachedInput: 0, cacheWrite: 0, output: 1e6 }, undefined)).toBeNull();
  });

  it('prices cache writes at their own price, or as input without one', () => {
    const writes = { input: 1e6, cachedInput: 0, cacheWrite: 1e6, output: 0 };
    expect(cost(writes, { input: 1, cacheWrite: 1.25, output: 5 })).toBeCloseTo(1.25);
    expect(cost(writes, { input: 1, output: 5 })).toBe(1);
    const price = { input: 2, cachedInput: 0.5, cacheWrite: 2.5, output: 8 };
    // 250k plain input at 2, 500k read at 0.5 and 250k written at 2.5.
    expect(cost({ input: 1e6, cachedInput: 5e5, cacheWrite: 2.5e5, output: 0 }, price)).toBeCloseTo(
      1.375,
    );
    // Counts that overlap: only the 200k input left after the reads can be writes.
    expect(cost({ input: 1e6, cachedInput: 8e5, cacheWrite: 5e5, output: 0 }, price)).toBeCloseTo(
      0.9,
    );
    expect(cost(writes, undefined)).toBeNull();
  });
});

describe('resolution', () => {
  it('is a ratio within 0 and 1, and null without new conversations', () => {
    expect(resolution(4, 1)).toBe(0.75);
    expect(resolution(1, 3)).toBe(0);
    expect(resolution(0, 2)).toBeNull();
  });
});

describe('costs the provider reports (ADR-0042)', () => {
  const range = { from: '2026-11-24', to: '2026-11-25', bot: 'support' };
  const call = async <T>(store: AdminStore, prices: AdminPrices, action: string): Promise<T> => {
    const keys = sealer();
    const handler = createHandlers(prices)[action];
    if (!handler) throw new Error(`no handler ${action}`);
    const { seal, open } = keys;
    const { signal } = new AbortController();
    return (await handler({ store, input: range, seal, open, signal })) as T;
  };
  async function seeded(): Promise<AdminStore> {
    const store = memoryAdminStore();
    // 2.0 at the app's price for model-a.
    await store.recordTurn(turn({ usage: usage(1_000_000, 0), costUsd: 0.5 }));
    await store.recordTurn(
      turn({ conversationId: 'c2', at: DAY2, model: 'open-weight', costUsd: 0.25 }),
    );
    return store;
  }

  it("come before the app's prices, and need none", async () => {
    const store = await seeded();
    const prices = { 'model-a': { input: 2, output: 8 } };
    const days = await call<WireDays>(store, prices, 'days');
    expect(days.models.map((row) => [row.model, row.cost])).toEqual([
      ['model-a', 0.5],
      ['open-weight', 0.25],
    ]);
    expect(days.totals).toMatchObject({ cost: 0.75, unpriced: [] });
    const { versions } = await call<WireVersions>(store, prices, 'versions');
    expect(versions[0]).toMatchObject({ cost: 0.75 });
  });

  it('show a day of only stopped turns as "at least", not as free or without a price', async () => {
    const store = memoryAdminStore();
    const stopped = { outcome: 'stopped' as const, usage: usage(0, 0), costPartial: true as const };
    await store.recordTurn(turn(stopped));
    // As on OpenAI, which reports no charge.
    await store.recordTurn(
      turn({ model: 'openai', at: DAY1 + 1, outcome: 'stopped', usage: usage(0, 0) }),
    );
    // On the app's own upstream key: its prices, and what the stopped turn may have cost on top.
    await store.recordTurn(turn({ model: 'own-key', at: DAY1 + 2, ...stopped }));
    await store.recordTurn(turn({ model: 'own-key', at: DAY1 + 3, usage: usage(1_000_000, 0) }));
    const prices = { 'own-key': { input: 2, output: 8 } };
    const days = await call<WireDays>(store, prices, 'days');
    expect(days.models.map((row) => [row.model, row.cost, row.costAtLeast])).toEqual([
      ['model-a', 0, true],
      ['openai', null, undefined],
      ['own-key', 2, true],
    ]);
    const unpriced = await call<WireDays>(store, {}, 'days');
    expect(unpriced.totals.unpriced).toEqual(['openai', 'own-key']);
  });

  it("stay as 'at least' when a turn isn't covered, with a price or without", async () => {
    const store = await seeded();
    // Stopped in its first model call, which OpenRouter may have billed.
    const stopped = { outcome: 'stopped' as const, usage: usage(0, 0), costPartial: true as const };
    await store.recordTurn(turn({ at: DAY1 + 60_000, ...stopped }));
    for (const prices of [{}, { 'model-a': { input: 2, output: 8 } }]) {
      const days = await call<WireDays>(store, prices, 'days');
      expect(days.models.map((row) => [row.model, row.cost, row.costAtLeast])).toEqual([
        ['model-a', 0.5, true],
        ['open-weight', 0.25, undefined],
      ]);
      expect(days.totals).toMatchObject({ cost: 0.75, costAtLeast: true, unpriced: [] });
      const { versions } = await call<WireVersions>(store, prices, 'versions');
      expect(versions[0]).toMatchObject({ cost: 0.75, costAtLeast: true });
    }
  });
});

describe('cache writes', () => {
  const range = { from: '2026-11-24', to: '2026-11-25', bot: 'support' };
  // At 2 per million input and 2.5 per million written to the cache: c1 is 1M in, 400k of it
  // written (0.6 × 2 + 0.4 × 2.5 = 2.2), c2 on version v2 is 2M in, 1M of it written (2 + 2.5).
  const prices = { 'model-a': { input: 2, cacheWrite: 2.5, output: 8 } };
  const call = async <T>(store: AdminStore, action: string): Promise<T> => {
    const keys = sealer();
    const handler = createHandlers(prices)[action];
    if (!handler) throw new Error(`no handler ${action}`);
    const { seal, open } = keys;
    const { signal } = new AbortController();
    return (await handler({ store, input: range, seal, open, signal })) as T;
  };
  async function seeded(): Promise<AdminStore> {
    const store = memoryAdminStore();
    await store.recordTurn(turn({ usage: usage(1_000_000, 0, 0, 400_000) }));
    await store.recordTurn(
      turn({
        conversationId: 'c2',
        at: DAY2,
        version: 'v2',
        usage: usage(2_000_000, 0, 0, 1_000_000),
      }),
    );
    return store;
  }

  it('carries them on each model row, sums them and prices them at cacheWrite', async () => {
    const days = await call<WireDays>(await seeded(), 'days');
    expect(days.models.map((row) => [row.day, row.tokens.cacheWrite])).toEqual([
      ['2026-11-24', 400_000],
      ['2026-11-25', 1_000_000],
    ]);
    expect(days.models[0]?.cost).toBeCloseTo(2.2);
    expect(days.models[1]?.cost).toBeCloseTo(4.5);
    expect(days.totals.tokens.cacheWrite).toBe(1_400_000);
    expect(days.totals.cost).toBeCloseTo(6.7);
  });

  it('prices them at cacheWrite in the versions and conversations costs', async () => {
    const store = await seeded();
    const { versions } = await call<WireVersions>(store, 'versions');
    const byName = Object.fromEntries(versions.map((row) => [row.version, row.cost]));
    expect(byName['default']).toBeCloseTo(2.2);
    expect(byName['v2']).toBeCloseTo(4.5);
    const page = await call<WirePage<WireConversation>>(store, 'conversations');
    expect(page.items.map((item) => [item.tokens.cacheWrite, item.cost])).toEqual([
      [1_000_000, expect.closeTo(4.5)],
      [400_000, expect.closeTo(2.2)],
    ]);
  });

  it("keeps a cost the provider reported, though the model's price has cacheWrite", async () => {
    const store = memoryAdminStore();
    // 2.5 at the app's price.
    await store.recordTurn(turn({ usage: usage(1_000_000, 0, 0, 1_000_000), costUsd: 0.3 }));
    const days = await call<WireDays>(store, 'days');
    expect(days.models[0]).toMatchObject({ tokens: { cacheWrite: 1_000_000 }, cost: 0.3 });
  });
});
