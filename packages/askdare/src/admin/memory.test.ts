import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminStoreContract } from '../testing/admin-store-contract';
import { memoryAdminStore } from './memory';
import type { AdminLiveChat, AdminStore, AdminTurnRecord } from './port';

adminStoreContract('memoryAdminStore', () => memoryAdminStore(), { describe, it, expect });

// A store written before 0.10, or outside this repo, may have no list of live chats.
adminStoreContract(
  'memoryAdminStore without liveChats',
  () => {
    const { liveChats: _liveChats, ...store } = memoryAdminStore();
    return store;
  },
  { describe, it, expect },
);

// A store written before 0.10, or outside this repo, may keep no live chat settings.
adminStoreContract(
  'memoryAdminStore without liveSettings',
  () => {
    const { liveSettings: _liveSettings, ...store } = memoryAdminStore();
    return store;
  },
  { describe, it, expect },
);

const turn: AdminTurnRecord = {
  bot: 'support',
  version: 'default',
  conversationId: 'c1',
  visitor: 'v1',
  at: Date.UTC(2026, 10, 26, 12),
  source: 'chat',
  model: 'm',
  durationMs: 10,
  outcome: 'completed',
  usage: {
    inputTokens: 1,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
    reasoningTokens: 0,
  },
  steps: 1,
  tools: [{ name: 'lookup_order', outcome: 'ok' }],
  citations: 0,
  newConversation: true,
  unanswered: false,
};
const range = { from: '2026-11-26', to: '2026-11-26' };

describe('memoryAdminStore', () => {
  it('warns in production that records stay in one instance', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      memoryAdminStore();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept in memory, per instance'));
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('tells askdare doctor that admin records are kept in memory, except in development', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.stubEnv('NODE_ENV', 'production');
      expect(await memoryAdminStore().diagnose?.()).toEqual([
        expect.objectContaining({
          status: 'warn',
          title: expect.stringContaining('kept in memory'),
        }),
      ]);
      vi.stubEnv('NODE_ENV', 'development');
      expect(await memoryAdminStore().diagnose?.()).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it('returns copies: changing a returned row changes nothing stored', async () => {
    const store = memoryAdminStore();
    await store.recordTurn(turn);
    const [row] = (await store.days(range)).turns;
    if (row) (row.usage as { inputTokens: number }).inputTokens = 99;
    const [summary] = (await store.conversations({ ...range, order: 'latest', limit: 1 })).items;
    if (summary) (summary as { turns: number }).turns = 99;
    expect((await store.days(range)).turns[0]?.usage.inputTokens).toBe(1);
    expect(
      (await store.conversations({ ...range, order: 'latest', limit: 1 })).items[0]?.turns,
    ).toBe(1);
  });

  it("counts a turn whose split names no part of its model in that model's row, with zeros", async () => {
    const store = memoryAdminStore();
    const part = (inputTokens: number) => ({ ...turn.usage, inputTokens, outputTokens: 0 });
    await store.recordTurn({
      ...turn,
      usage: { ...turn.usage, inputTokens: 5, outputTokens: 0 },
      usageByModel: [
        { model: 'a', usage: part(2) },
        { model: 'b', usage: part(3) },
      ],
    });
    const { turns } = await store.days(range);
    expect(turns.map((row) => [row.model, row.turns, row.usage.inputTokens])).toEqual([
      ['a', 0, 2],
      ['b', 0, 3],
      ['m', 1, 0],
    ]);
    // The conversation keeps the whole turn.
    const [summary] = (await store.conversations({ ...range, order: 'latest', limit: 1 })).items;
    expect([summary?.turns, summary?.usage.inputTokens]).toEqual([1, 5]);
  });

  it('refuses a cursor it did not issue', async () => {
    const store = memoryAdminStore();
    await expect(store.ratings({ ...range, limit: 10, cursor: 'nope' })).rejects.toThrow();
  });

  it('writes and sweeps nothing once the signal is aborted', async () => {
    const store = memoryAdminStore();
    await expect(store.recordTurn(turn, { signal: AbortSignal.abort() })).rejects.toThrow();
    await store.recordTurn(turn);
    const options = { recordsBefore: Date.now() + 1, daysBefore: '2100-01-01', limit: 10 };
    await expect(store.sweep(options, AbortSignal.abort())).rejects.toThrow();
    expect((await store.days(range)).turns[0]?.turns).toBe(1);
  });
});

describe('memoryAdminStore live chats (ADR-0055)', () => {
  const chat: AdminLiveChat = {
    bot: 'support',
    conversationId: 'c1',
    target: 'thread-1',
    state: 'waiting',
    openedAt: Date.UTC(2026, 11, 25, 12),
    activityAt: Date.UTC(2026, 11, 25, 12),
  };
  const MINUTE = 60_000;

  it('has the list of live chats', () => {
    expect(memoryAdminStore().liveChats).toBeDefined();
  });

  it.each([
    ['remove', (store: AdminStore) => store.liveChats?.remove('c1', 'thread-1')],
    ['deleteConversation', (store: AdminStore) => store.deleteConversation('c1')],
  ])('keeps a late write out for an hour after %s', async (_name, end) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const store = memoryAdminStore();
      const live = store.liveChats;
      const start = Date.UTC(2026, 11, 25, 12);
      vi.setSystemTime(start);
      await live?.put(chat);
      await end(store);
      vi.setSystemTime(start + 59 * MINUTE);
      await live?.put(chat);
      expect(await live?.list({ limit: 10 })).toEqual([]);
      vi.setSystemTime(start + 61 * MINUTE);
      await live?.put(chat);
      expect(await live?.list({ limit: 10 })).toEqual([chat]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns copies: changing a listed entry changes nothing stored', async () => {
    const live = memoryAdminStore().liveChats;
    const input = { ...chat };
    await live?.put(input);
    (input as { target: string }).target = 'changed';
    const [listed] = (await live?.list({ limit: 10 })) ?? [];
    if (listed) (listed as { state: string }).state = 'missed';
    expect(await live?.list({ limit: 10 })).toEqual([chat]);
  });

  describe('as time passes', () => {
    const start = Date.UTC(2026, 11, 25, 12);
    const sweep = { recordsBefore: 0, daysBefore: '2000-01-01', limit: 10 };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: start });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('counts an attend only until it ends, without another write', async () => {
      const live = memoryAdminStore().liveChats;
      await live?.attend('anna', ['support'], start + MINUTE);
      vi.setSystemTime(start + MINUTE - 1);
      expect(await live?.desk('support')).toEqual({ attended: true, open: 0 });
      vi.setSystemTime(start + MINUTE);
      expect(await live?.desk('support')).toEqual({ attended: false, open: 0 });
    });

    it("deletes other people's expired attends with the next attend", async () => {
      const store = memoryAdminStore();
      await store.liveChats?.attend('anna', ['support'], start + MINUTE);
      vi.setSystemTime(start + 2 * MINUTE);
      await store.liveChats?.attend('tom', ['support'], start + 10 * MINUTE);
      // Nothing expired is left for the sweep.
      expect(await store.sweep(sweep)).toBe(0);
      expect((await store.liveChats?.desk('support'))?.attended).toBe(true);
    });

    it('sweeps expired marks and attends, and only those', async () => {
      const store = memoryAdminStore();
      await store.liveChats?.remove('c1', 'thread-1');
      await store.liveChats?.attend('anna', ['support'], start + MINUTE);
      await store.liveChats?.attend('tom', ['support'], start + 120 * MINUTE);
      expect(await store.sweep(sweep)).toBe(0);
      vi.setSystemTime(start + 2 * MINUTE);
      expect(await store.sweep(sweep)).toBe(1);
      vi.setSystemTime(start + 60 * MINUTE);
      expect(await store.sweep(sweep)).toBe(1);
      expect(await store.sweep(sweep)).toBe(0);
      expect((await store.liveChats?.desk('support'))?.attended).toBe(true);
    });
  });

  it("copies an attend's bots: changing the list later changes nothing stored", async () => {
    const live = memoryAdminStore().liveChats;
    const bots = ['support'];
    await live?.attend('anna', bots, Date.now() + MINUTE);
    bots[0] = 'sales';
    expect((await live?.desk('support'))?.attended).toBe(true);
    expect((await live?.desk('sales'))?.attended).toBe(false);
  });

  it('reads nothing once the signal is aborted', async () => {
    const live = memoryAdminStore().liveChats;
    const signal = AbortSignal.abort();
    await expect(live?.list({ limit: 10 }, signal)).rejects.toThrow(signal.reason);
    await expect(live?.desk('support', signal)).rejects.toThrow(signal.reason);
  });

  it('refuses bad input with invalid_input', async () => {
    const live = memoryAdminStore().liveChats;
    await expect(live?.list({ limit: 101 })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(live?.put({ ...chat, bot: '' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(live?.attend('who', undefined, Number.POSITIVE_INFINITY)).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });
});

describe('memoryAdminStore prompt versions (ADR-0039, decision 3)', () => {
  const at = Date.UTC(2026, 10, 26, 12);
  const versioned = async () => {
    const store = memoryAdminStore();
    await store.recordTurn({ ...turn, conversationId: 'a', version: 'v1' });
    await store.recordTurn({
      ...turn,
      conversationId: 'a',
      at: at + 1,
      newConversation: false,
      version: 'v1',
    });
    await store.recordTurn({ ...turn, conversationId: 'b', version: 'shorter' });
    await store.recordTurn({ ...turn, bot: 'sales', conversationId: 'c', version: 'v1' });
    await store.recordRating({
      bot: 'support',
      version: 'shorter',
      conversationId: 'b',
      visitor: 'v1',
      at: at + 2,
      source: 'chat',
      itemId: 'msg_1',
      rating: 'down',
    });
    await store.count({
      kind: 'handoff',
      bot: 'support',
      version: 'shorter',
      at,
      source: 'chat',
      state: 'sent',
    });
    await store.count({ kind: 'lead', bot: 'support', version: 'v1', at, source: 'chat' });
    return store;
  };

  it('keys the daily rows by version, ordered by day, bot, version and model', async () => {
    const store = await versioned();
    const { turns, bots } = await store.days(range);
    expect(turns.map((row) => [row.bot, row.version, row.turns])).toEqual([
      ['sales', 'v1', 1],
      ['support', 'shorter', 1],
      ['support', 'v1', 2],
    ]);
    expect(
      bots.map((row) => [
        row.bot,
        row.version,
        row.conversations,
        row.down,
        row.leads,
        row.handoffs.sent,
      ]),
    ).toEqual([
      ['sales', 'v1', 1, 0, 0, 0],
      ['support', 'shorter', 1, 1, 0, 1],
      ['support', 'v1', 1, 0, 1, 0],
    ]);
  });

  it('filters days, conversations and ratings by a version of one bot', async () => {
    const store = await versioned();
    const only = { ...range, bot: 'support', version: 'shorter' };
    const { turns, bots } = await store.days(only);
    expect(turns.map((row) => row.version)).toEqual(['shorter']);
    expect(bots.map((row) => row.version)).toEqual(['shorter']);
    const listed = await store.conversations({ ...only, order: 'latest', limit: 10 });
    expect(listed.items.map((item) => [item.conversationId, item.version])).toEqual([
      ['b', 'shorter'],
    ]);
    expect((await store.ratings({ ...only, limit: 10 })).items).toHaveLength(1);
    expect((await store.ratings({ ...only, version: 'v1', limit: 10 })).items).toHaveLength(0);
  });

  it('refuses a version filter without a bot', async () => {
    const store = await versioned();
    await expect(store.days({ ...range, version: 'v1' })).rejects.toMatchObject({
      code: 'invalid_input',
    });
    await expect(
      store.conversations({ ...range, version: 'v1', order: 'latest', limit: 1 }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.ratings({ ...range, version: 'v1', limit: 1 })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('reads records without a version, written before 0.8, as default', async () => {
    const store = memoryAdminStore();
    const { version: _version, ...old } = turn;
    await store.recordTurn(old as AdminTurnRecord);
    await store.recordRating({
      bot: 'support',
      conversationId: 'c1',
      visitor: 'v1',
      at,
      source: 'chat',
      itemId: 'msg_1',
      rating: 'up',
    });
    const only = { ...range, bot: 'support', version: 'default' };
    const { turns, bots } = await store.days(only);
    expect(turns.map((row) => [row.version, row.turns])).toEqual([['default', 1]]);
    expect(bots.map((row) => [row.version, row.conversations, row.up])).toEqual([
      ['default', 1, 1],
    ]);
    const listed = await store.conversations({ ...only, order: 'latest', limit: 1 });
    expect(listed.items[0]?.version).toBe('default');
    expect((await store.ratings({ ...only, limit: 1 })).items).toHaveLength(1);
  });

  it('gives a conversation the version of its first turn', async () => {
    const store = memoryAdminStore();
    await store.recordTurn({ ...turn, version: 'v1' });
    await store.recordTurn({ ...turn, at: at + 1, newConversation: false, version: 'v2' });
    const listed = await store.conversations({ ...range, order: 'latest', limit: 1 });
    expect(listed.items[0]?.version).toBe('v1');
  });
});
