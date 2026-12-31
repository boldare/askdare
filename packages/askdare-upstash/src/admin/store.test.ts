import type { AdminLiveChat } from '@boldare/askdare';
import { adminStoreContract } from '@boldare/askdare/testing';
import { Redis } from '@upstash/redis';
import { afterAll, describe, expect, it } from 'vitest';
import type { RedisEval } from '../index';
import { DAYS_SCRIPT, LIVE_SETTINGS_GET_SCRIPT, LIVE_SETTINGS_PUT_SCRIPT } from './scripts';
import { upstashAdminStore } from './store';

/** A client that fails the test if the store reaches Redis. */
const unreachable: RedisEval = {
  eval: () => {
    throw new Error('Redis was called.');
  },
};
const calls = (): RedisEval & { args: unknown[][] } => {
  const args: unknown[][] = [];
  return {
    args,
    async eval<TArgs extends unknown[], TData>(_script: string, _keys: string[], a: TArgs) {
      args.push(a);
      return 1 as TData;
    },
  };
};
const DAY_MS = 86_400_000;
const transcript = (conversationId: string, at: number) =>
  ({
    bot: 'support',
    conversationId,
    visitor: 'visitor',
    at,
    source: 'chat',
    input: 'hi',
    attachments: 0,
    answer: 'hello',
    citations: [],
    reason: 'completed',
  }) as const;
const chat: AdminLiveChat = {
  bot: 'support',
  conversationId: 'conv_1',
  target: 'thread-1',
  state: 'waiting',
  openedAt: Date.UTC(2026, 11, 25, 12),
  activityAt: Date.UTC(2026, 11, 25, 12),
};
const failure = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('upstashAdminStore', () => {
  it('refuses queries outside their bounds before reaching Redis', async () => {
    const store = upstashAdminStore({ redis: unreachable });
    const live = store.liveChats;
    if (!live) throw new Error('The store has no liveChats.');
    const range = { from: '2026-01-01', to: '2026-01-02' };
    for (const work of [
      store.days({ from: '2026-01-01', to: '2027-02-05' }),
      store.days({ from: '2026-01-02', to: '2026-01-01' }),
      store.days({ from: '2026-1-1', to: '2026-01-02' }),
      store.days({ from: '2026-02-30', to: '2026-03-01' }),
      store.conversations({ ...range, order: 'latest', limit: 101 }),
      store.conversations({ ...range, order: 'tokens', limit: 0 }),
      store.conversations({ ...range, order: 'tokens', limit: 10, cursor: 'm:10' }),
      store.ratings({ ...range, limit: 1.5 }),
      store.ratings({ ...range, limit: 10, cursor: 'u1.bm90LWpzb24' }),
      store.sweep({ recordsBefore: 0, daysBefore: '2026-13-01', limit: 10 }),
      store.sweep({ recordsBefore: 0, daysBefore: '2026-01-01', limit: 0 }),
      live.put({ ...chat, state: 'ended' as AdminLiveChat['state'] }),
      live.put({ ...chat, openedAt: 1.5 }),
      live.put({ ...chat, activityAt: -1 }),
      live.put({ ...chat, bot: '' }),
      live.put({ ...chat, conversationId: '' }),
      live.put({ ...chat, target: '' }),
      live.list({ limit: 0 }),
      live.list({ limit: 101 }),
      live.list({ limit: 1.5 }),
      live.attend('who', undefined, Number.NaN),
    ]) {
      expect(await failure(work)).toBeInstanceOf(RangeError);
    }
  });

  it('has the list of live chats', () => {
    expect(upstashAdminStore({ redis: unreachable }).liveChats).toBeDefined();
  });

  it('refuses bad live chat settings before reaching Redis', async () => {
    const settings = upstashAdminStore({ redis: unreachable }).liveSettings;
    if (!settings) throw new Error('The store has no liveSettings.');
    const fields = { enabled: { value: false, at: 1 } };
    for (const work of [
      settings.get(Array.from({ length: 101 }, (_, n) => `bot-${n}`)),
      settings.put('', fields, 0),
      settings.put('support', fields, -1),
      settings.put('support', fields, 1.5),
      settings.put('support', [] as unknown as typeof fields, 0),
      settings.put('support', { enabled: { value: false, at: -1 } }, 0),
      settings.put('support', { enabled: { value: false, at: 1.5 } }, 0),
    ]) {
      expect(await failure(work)).toBeInstanceOf(RangeError);
    }
    expect(await settings.get([])).toEqual([]);
  });

  it('keeps live chat settings in one hash, with no bot or value in a key name and no expiry', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis, prefix: 'app1:' });
    const value = { message: { value: { pl: 'secret-words' }, by: 'secret-name', at: 1 } };
    await store.liveSettings?.get(['secret-bot', 'other bot']);
    await store.liveSettings?.put('secret-bot', value, 0);
    const [get, put] = redis.args.map((args) => args.map(String));
    // The prefix, the time and no time to live, then the fields: bots URI-encoded, the value as JSON.
    expect(get).toEqual(['app1:admin:', get?.[1], '0', 'secret-bot', 'other%20bot']);
    expect(put).toEqual(['app1:admin:', put?.[1], '0', 'secret-bot', '0', JSON.stringify(value)]);
    for (const script of [LIVE_SETTINGS_GET_SCRIPT, LIVE_SETTINGS_PUT_SCRIPT]) {
      expect(script).toContain("ARGV[1] .. 'live:settings'");
      // Every command names the one hash, so no argument becomes a key.
      const keys = [...script.matchAll(/redis\.call\('[A-Z]+', ([^,)]+)/g)].map(
        (match) => match[1],
      );
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every((key) => key === 'SETTINGS')).toBe(true);
      expect(/EXPIRE|PERSIST|'PX'|'EX'|extend\(/i.test(script)).toBe(false);
    }
  });

  it('refuses a retention that is not positive', async () => {
    const store = upstashAdminStore({ redis: unreachable });
    expect(
      await failure(store.recordTranscript(transcript('conv_1', Date.now()), { retentionDays: 0 })),
    ).toBeInstanceOf(RangeError);
  });

  it('expires records after the retention core passes, or 400 days without one', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis });
    await store.recordTranscript(transcript('conv_1', Date.now()), { retentionDays: 90 });
    await store.recordTranscript(transcript('conv_1', Date.now()));
    await store.deleteConversation('conv_1');
    const live = { ...chat, openedAt: Date.now(), activityAt: Date.now() };
    await store.liveChats?.put(live, { retentionDays: 90 });
    await store.liveChats?.put(live);
    // ARGV[3]: the write's time to live; 0 for a script that keeps the stored one.
    expect(redis.args.map((args) => args[2])).toEqual([
      90 * DAY_MS,
      400 * DAY_MS,
      0,
      90 * DAY_MS,
      400 * DAY_MS,
    ]);
  });

  it('stops before writing when the signal is aborted', async () => {
    const store = upstashAdminStore({ redis: unreachable });
    const error = await failure(
      store.count(
        { kind: 'lead', bot: 'support', version: 'default', at: Date.now(), source: 'chat' },
        AbortSignal.abort(),
      ),
    );
    expect((error as Error).name).toBe('AbortError');
  });

  it('passes the conversation ID only as a hashed key part and a value', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis, prefix: 'app1:' });
    await store.deleteConversation('conv_secret');
    const [args] = redis.args;
    expect(args?.[0]).toBe('app1:admin:');
    expect(args?.[3]).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.stringify(args)).not.toContain('conv_secret');
  });

  it('passes a live chat’s conversation ID hashed, and in clear only in the stored value', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis });
    await store.liveChats?.remove('conv_secret', 'thread-1');
    await store.deleteConversation('conv_secret');
    await store.liveChats?.put({ ...chat, conversationId: 'conv_secret' });
    const [remove, deleted, put] = redis.args.map((args) => args.map(String));
    for (const args of [remove, deleted]) {
      expect(args?.[3]).toMatch(/^[0-9a-f]{40}$/);
      expect(args?.some((arg) => arg.includes('conv_secret'))).toBe(false);
    }
    expect(put?.filter((arg) => arg.includes('conv_secret'))).toEqual(['conv_secret']);
  });

  it('sums what the provider charged in whole counters, and which turns the sum misses', async () => {
    // The daily rows alone, as the scripts keep them; the contract runs on a real Redis in CI.
    const fields = new Map<string, number>();
    const redis: RedisEval = {
      async eval<TArgs extends unknown[], TData>(script: string, _keys: string[], args: TArgs) {
        if (script === DAYS_SCRIPT) {
          const row = [...fields].flatMap(([field, value]) => [`~${field}`, value]);
          return [[args[3], ...row]] as TData;
        }
        // After the prefix, the time, the time to live and 11 arguments of the turn.
        for (let i = 14; i < args.length; i += 2) {
          const value = Number(args[i + 1]);
          expect(Number.isSafeInteger(value)).toBe(true);
          fields.set(String(args[i]), (fields.get(String(args[i])) ?? 0) + value);
        }
        return 1 as TData;
      },
    };
    const store = upstashAdminStore({ redis });
    const turn = (model: string, inputTokens: number, costUsd?: number, more: object = {}) =>
      store.recordTurn({
        bot: 'support',
        conversationId: 'conv_1',
        visitor: 'visitor',
        at: Date.UTC(2026, 11, 4, 12),
        source: 'chat',
        version: 'default',
        model,
        durationMs: 1,
        outcome: 'completed',
        usage: {
          inputTokens,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        steps: 1,
        tools: [],
        citations: 0,
        newConversation: false,
        unanswered: false,
        ...(costUsd === undefined ? {} : { costUsd }),
        ...more,
      });
    await turn('whole', 10, 0.0002385);
    await turn('whole', 10, 0.000159);
    await turn('whole', 0);
    await turn('free', 10, 0);
    await turn('partial', 10, 0.5);
    await turn('partial', 10);
    await turn('partial', 0, undefined, { outcome: 'stopped', costPartial: true });
    await turn('partial', 10, 0.25, { costPartial: true });
    await turn('absurd', 10, 1);
    // Not an integer Redis takes once it is in nano-dollars: refused before anything is written.
    await turn('absurd', 10, 1e300);
    await turn('absurd', 10, 1e12);
    await turn('stopped', 0, undefined, { outcome: 'stopped', costPartial: true });
    await turn('none', 10);
    const { turns } = await store.days({ from: '2026-12-04', to: '2026-12-04' });
    expect(
      Object.fromEntries(turns.map((row) => [row.model, [row.costUsd, row.costUncoveredTurns]])),
    ).toEqual({
      whole: [0.0003975, undefined],
      free: [0, undefined],
      partial: [0.75, 3],
      absurd: [1, 2],
      stopped: [undefined, 1],
      none: [undefined, undefined],
    });
  });

  it('counts a turn’s web searches in its daily row, and nothing for a turn without', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis });
    const turn = {
      bot: 'support',
      conversationId: 'conv_1',
      visitor: 'visitor',
      at: Date.UTC(2026, 11, 4, 12),
      source: 'chat',
      version: 'default',
      model: 'model-a',
      durationMs: 1,
      outcome: 'completed',
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
      steps: 2,
      tools: [],
      citations: 1,
      newConversation: false,
      unanswered: false,
    } as const;
    await store.recordTurn({ ...turn, webSearchCalls: 3 });
    await store.recordTurn({ ...turn, at: turn.at + 1 });
    const field = `["t","chat","support","model-a","default"]\u001fws`;
    const [searched, none] = redis.args.map((args) => args.map(String));
    expect(searched?.[searched.indexOf(field) + 1]).toBe('3');
    expect(none).not.toContain(field);
  });

  it("adds each model's part to its own row in the same call, and the turn only to its model's", async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis });
    const used = (n: number) => ({
      inputTokens: 10 * n,
      cachedInputTokens: n,
      cacheWriteTokens: n,
      outputTokens: 2 * n,
      reasoningTokens: n,
    });
    const turn = {
      bot: 'support',
      conversationId: 'conv_1',
      visitor: 'visitor',
      at: Date.UTC(2026, 11, 26, 12),
      source: 'chat',
      version: 'default',
      model: 'model-b',
      durationMs: 1,
      outcome: 'completed',
      usage: used(3),
      steps: 1,
      tools: [],
      citations: 1,
      newConversation: false,
      unanswered: false,
    } as const;
    await store.recordTurn({
      ...turn,
      usageByModel: [
        { model: 'model-a', usage: used(1) },
        { model: 'model-b', usage: used(2) },
      ],
    });
    // A split of one part is not one to use: all of the turn goes under its model.
    await store.recordTurn({ ...turn, usageByModel: [{ model: 'model-a', usage: used(3) }] });
    // Neither is one whose parts don't sum to the turn's usage.
    await store.recordTurn({
      ...turn,
      usageByModel: [
        { model: 'model-a', usage: { ...used(1), cachedInputTokens: 2 } },
        { model: 'model-b', usage: used(2) },
      ],
    });
    const row = (model: string) => `["t","chat","support","${model}","default"]\u001f`;
    /** The field/increment pairs, after the prefix, the time, the time to live and 11 arguments. */
    const increments = (args: readonly unknown[] | undefined) => {
      const pairs: Record<string, number> = {};
      for (let i = 14; i < (args?.length ?? 0); i += 2) {
        pairs[String(args?.[i])] = Number(args?.[i + 1]);
      }
      return pairs;
    };
    const [split, whole, off] = redis.args;
    expect(redis.args).toHaveLength(3);
    expect(increments(split)).toEqual({
      [`${row('model-b')}turns`]: 1,
      [`${row('model-b')}i`]: 20,
      [`${row('model-b')}ci`]: 2,
      [`${row('model-b')}cw`]: 2,
      [`${row('model-b')}o`]: 4,
      [`${row('model-b')}r`]: 2,
      [`${row('model-a')}i`]: 10,
      [`${row('model-a')}ci`]: 1,
      [`${row('model-a')}cw`]: 1,
      [`${row('model-a')}o`]: 2,
      [`${row('model-a')}r`]: 1,
    });
    // The turn itself keeps its whole usage.
    expect(String(split?.[11]).split(' ').slice(0, 5)).toEqual(['30', '3', '3', '6', '3']);
    expect(increments(whole)).toEqual({
      [`${row('model-b')}turns`]: 1,
      [`${row('model-b')}i`]: 30,
      [`${row('model-b')}ci`]: 3,
      [`${row('model-b')}cw`]: 3,
      [`${row('model-b')}o`]: 6,
      [`${row('model-b')}r`]: 3,
    });
    expect(increments(off)).toEqual(increments(whole));
  });

  it('reads web searches from the daily rows, and a row without them as 0', async () => {
    const day = Math.floor(Date.UTC(2026, 11, 4) / DAY_MS);
    const row = (model: string) => `~["t","chat","support","${model}","default"]\u001f`;
    const redis: RedisEval = {
      async eval<_TArgs extends unknown[], TData>() {
        return [
          [
            day,
            `${row('model-a')}turns`,
            2,
            `${row('model-a')}ws`,
            5,
            // Written before 0.9: no web search field.
            `${row('model-b')}turns`,
            1,
          ],
        ] as TData;
      },
    };
    const store = upstashAdminStore({ redis });
    const { turns } = await store.days({ from: '2026-12-04', to: '2026-12-04' });
    expect(turns.map((r) => [r.model, r.turns, r.webSearchCalls])).toEqual([
      ['model-a', 2, 5],
      ['model-b', 1, 0],
    ]);
  });

  it('counts a turn that moved to a fallback model in its daily row, and nothing for one that didn’t', async () => {
    const redis = calls();
    const store = upstashAdminStore({ redis });
    const turn = {
      bot: 'support',
      conversationId: 'conv_1',
      visitor: 'visitor',
      at: Date.UTC(2026, 11, 28, 12),
      source: 'chat',
      version: 'default',
      model: 'model-b',
      durationMs: 1,
      outcome: 'completed',
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
      steps: 1,
      tools: [],
      citations: 0,
      newConversation: false,
      unanswered: false,
    } as const;
    await store.recordTurn({ ...turn, fallback: true });
    await store.recordTurn({ ...turn, at: turn.at + 1 });
    const field = `["t","chat","support","model-b","default"]\u001ffb`;
    const [moved, stayed] = redis.args.map((args) => args.map(String));
    expect(moved?.[moved.indexOf(field) + 1]).toBe('1');
    expect(stayed).not.toContain(field);
  });

  it('reads fallback turns from the daily rows, and a row without them as 0', async () => {
    const day = Math.floor(Date.UTC(2026, 11, 28) / DAY_MS);
    const row = (model: string) => `~["t","chat","support","${model}","default"]\u001f`;
    const redis: RedisEval = {
      async eval<_TArgs extends unknown[], TData>() {
        return [
          [
            day,
            `${row('model-b')}turns`,
            3,
            `${row('model-b')}fb`,
            2,
            // Written before 0.10: no fallback field.
            `${row('model-c')}turns`,
            1,
          ],
        ] as TData;
      },
    };
    const store = upstashAdminStore({ redis });
    const { turns } = await store.days({ from: '2026-12-28', to: '2026-12-28' });
    expect(turns.map((r) => [r.model, r.turns, r.fallbackTurns])).toEqual([
      ['model-b', 3, 2],
      ['model-c', 1, 0],
    ]);
  });

  it('reports a database it cannot reach as a failed check', async () => {
    const store = upstashAdminStore({ redis: unreachable });
    const checks = await store.diagnose?.();
    expect(checks?.[0]?.status).toBe('fail');
  });
});

// Against a real database: ASKDARE_TEST_UPSTASH=1 with UPSTASH_REDIS_REST_URL and
// UPSTASH_REDIS_REST_TOKEN set (docker-compose.yml runs Redis behind Upstash's REST proxy). Keys use
// the prefix `askdare-test:`. The suite's epoch is recent, so the records' expiry (counted from
// their time) is in the future; its cleanup sweeps every admin record under that prefix.
if (process.env['ASKDARE_TEST_UPSTASH'] === '1') {
  const epoch = Math.floor(Date.now() / DAY_MS) * DAY_MS - 100 * DAY_MS;
  const prefix = 'askdare-test:';
  adminStoreContract('upstashAdminStore on Upstash', () => upstashAdminStore({ prefix }), {
    describe,
    it,
    expect,
    epoch,
    timeoutMs: 60_000,
  });

  // Nothing deletes live chat settings, so the contract's stay in their hash until here.
  afterAll(async () => {
    await Redis.fromEnv().del(`${prefix}admin:live:settings`);
  });

  describe('upstashAdminStore on Upstash', () => {
    const redis = Redis.fromEnv();

    it('keeps conversation IDs, visitors and content out of key names', async () => {
      const store = upstashAdminStore({ prefix });
      const run = crypto.randomUUID();
      const conversationId = `keys-conversation-${run}`;
      const visitor = `keys-visitor-${run}`;
      const base = {
        bot: 'keys',
        conversationId,
        visitor,
        at: Date.now(),
        source: 'chat',
      } as const;
      await store.recordTurn({
        ...base,
        version: 'default',
        model: 'keys-model',
        durationMs: 1,
        outcome: 'completed',
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        steps: 1,
        tools: [],
        citations: 0,
        newConversation: true,
        unanswered: false,
      });
      await store.recordRating({ ...base, itemId: `item-${run}`, rating: 'down', comment: run });
      await store.recordTranscript({
        ...base,
        itemId: `item-${run}`,
        input: `question ${run}`,
        attachments: 0,
        answer: `answer ${run}`,
        citations: [],
        reason: 'completed',
      });
      const target = `thread-${run}`;
      await store.liveChats?.put({
        bot: 'keys',
        conversationId,
        target,
        state: 'live',
        openedAt: base.at,
        activityAt: base.at,
        by: `name-${run}`,
      });
      try {
        const fields = await redis.hkeys(`${prefix}admin:live`);
        expect(fields.length > 0).toBe(true);
        expect(fields.filter((field) => field.includes(run))).toEqual([]);
        // A removed chat leaves a mark, a key of its own.
        await store.liveChats?.remove(conversationId, target);
        const keys: string[] = [];
        let cursor = '0';
        do {
          const [next, page] = await redis.scan(cursor, { match: `${prefix}admin:*`, count: 1000 });
          cursor = String(next);
          keys.push(...page);
        } while (cursor !== '0');
        expect(keys.length > 0).toBe(true);
        expect(keys.some((key) => key.startsWith(`${prefix}admin:live:m:`))).toBe(true);
        expect(keys.filter((key) => key.includes(run))).toEqual([]);
        // Expiring: no conversation key outlives its retention.
        const ttl = await redis.pttl(`${prefix}admin:rec`);
        expect(ttl).toBe(-1);
      } finally {
        await store.deleteConversation(conversationId);
      }
    });

    it('reads what 0.7 wrote as the default version, and versions it from the next write', async () => {
      // A prefix of its own, written by this store and then rewritten as 0.7 wrote it: daily
      // fields, turns and ratings without a version, and no per-version index.
      const own = `askdare-test-v07-${crypto.randomUUID()}:`;
      const p = `${own}admin:`;
      const store = upstashAdminStore({ prefix: own });
      const conversationId = `old-${crypto.randomUUID()}`;
      const at = Date.now() - 10 * DAY_MS;
      const n = Math.floor(at / DAY_MS);
      const day = new Date(n * DAY_MS).toISOString().slice(0, 10);
      const base = { bot: 'support', conversationId, visitor: 'v', source: 'chat' } as const;
      const turn = (time: number, version: string, newConversation: boolean) => ({
        ...base,
        at: time,
        version,
        model: 'model-a',
        durationMs: 1,
        outcome: 'completed' as const,
        usage: {
          inputTokens: 10,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        steps: 1,
        tools: [],
        citations: 0,
        newConversation,
        unanswered: false,
      });
      const SEP = '\u001f';
      const hash = (await import('node:crypto'))
        .createHash('sha1')
        .update(conversationId)
        .digest('hex');
      const S = `${p}c:${hash}`;
      await store.recordTurn(turn(at, 'default', true));
      await store.recordRating({ ...base, at: at + 1, itemId: 'msg_1', rating: 'down' });
      await store.count({ kind: 'lead', bot: 'support', version: 'default', at, source: 'chat' });
      try {
        const fields = (await redis.hgetall<Record<string, number>>(`${p}d:${n}`)) ?? {};
        for (const [field, value] of Object.entries(fields)) {
          const cut = field.lastIndexOf(SEP);
          const key = JSON.parse(field.slice(0, cut)) as string[];
          await redis.hdel(`${p}d:${n}`, field);
          const old = JSON.stringify(key.slice(0, -1));
          await redis.hincrby(`${p}d:${n}`, `${old}${SEP}${field.slice(cut + 1)}`, Number(value));
        }
        const turns = (await redis.hgetall<Record<string, string>>(`${S}:t`)) ?? {};
        for (const [time, value] of Object.entries(turns)) {
          await redis.hset(`${S}:t`, { [time]: String(value).split(' ').slice(0, 5).join(' ') });
        }
        const stored = String(await redis.hget(`${S}:r`, 'msg_1'));
        const parts = stored.split(SEP);
        const { version: _version, ...record } = JSON.parse(parts[6] ?? '{}');
        await redis.hset(`${S}:r`, {
          msg_1: [...parts.slice(0, 5), JSON.stringify(record)].join(SEP),
        });
        await redis.hdel(S, 'vk', 'iv');
        await redis.del(
          ...['t', 'l', 'd'].map((o) => `${p}i:chat:${n}:${o}:support:default`),
          ...['all', 'down'].map((r) => `${p}q:chat:${n}:${r}:support:default`),
        );

        const range = { from: day, to: day, bot: 'support' };
        const days = await store.days({ ...range, version: 'default' });
        expect(days.turns.map((row) => [row.version, row.turns, row.webSearchCalls])).toEqual([
          ['default', 1, 0],
        ]);
        expect(
          days.bots.map((row) => [row.version, row.conversations, row.down, row.leads]),
        ).toEqual([['default', 1, 1, 1]]);
        const latest = { ...range, order: 'latest' as const, limit: 10 };
        expect((await store.conversations(latest)).items.map((item) => item.version)).toEqual([
          'default',
        ]);
        // The lists filter by version from the upgrade on.
        expect((await store.conversations({ ...latest, version: 'default' })).items).toEqual([]);
        expect((await store.ratings({ ...range, limit: 10 })).items.length).toBe(1);
        expect((await store.ratings({ ...range, version: 'default', limit: 10 })).items).toEqual(
          [],
        );

        // The next turn refreshes the conversation: its first turn, from 0.7, was the default.
        // Its web searches (0.9) add to the old row.
        await store.recordTurn({ ...turn(at + 2, 'default', false), webSearchCalls: 2 });
        // Replacing the 0.7 rating takes it off the field it was counted in.
        await store.recordRating({
          ...base,
          version: 'default',
          at: at + 3,
          itemId: 'msg_1',
          rating: 'up',
        });
        const after = await store.days(range);
        expect(after.turns.map((row) => [row.version, row.turns, row.webSearchCalls])).toEqual([
          ['default', 2, 2],
        ]);
        expect(after.bots.map((row) => [row.version, row.down, row.up])).toEqual([
          ['default', 0, 1],
        ]);
        const listed = await store.conversations({ ...latest, version: 'default' });
        expect(listed.items.map((item) => [item.conversationId, item.turns])).toEqual([
          [conversationId, 2],
        ]);
        const rated = await store.ratings({ ...range, version: 'default', limit: 10 });
        expect(rated.items.map((item) => item.rating)).toEqual(['up']);
      } finally {
        await store.deleteConversation(conversationId);
        await store.sweep({ recordsBefore: Date.now(), daysBefore: '2100-01-01', limit: 100 });
      }
      const [, left] = await redis.scan('0', { match: `${own}*`, count: 1000 });
      // The deleted conversation's mark, which keeps a late live chat write out for an hour.
      expect(left).toEqual([`${p}live:m:${hash}`]);
      await redis.del(`${p}live:m:${hash}`);
    });

    it('expires a conversation’s keys after the retention core passes, also after a sweep', async () => {
      const store = upstashAdminStore({ prefix });
      const conversationId = `ttl-conversation-${crypto.randomUUID()}`;
      const now = Date.now();
      const write = { retentionDays: 2 };
      await store.recordTranscript(
        { ...transcript(conversationId, now - 1.5 * DAY_MS), itemId: 'old' },
        write,
      );
      await store.recordTranscript(
        { ...transcript(conversationId, now - DAY_MS), itemId: 'new' },
        write,
      );
      const hash = (await import('node:crypto'))
        .createHash('sha1')
        .update(conversationId)
        .digest('hex');
      const key = `${prefix}admin:c:${hash}:x`;
      // The expiry is counted from this machine's clock and PTTL from the server's, so on a real
      // Upstash database it can come out a little over a day: allow a minute of clock skew.
      const expiresInADay = async () => {
        const ttl = await redis.pttl(key);
        return ttl > 0.9 * DAY_MS && ttl <= DAY_MS + 60_000;
      };
      try {
        expect(await expiresInADay()).toBe(true);
        // A sweep that removes the older record keeps the retention the writes passed.
        await store.sweep({
          recordsBefore: now - 1.25 * DAY_MS,
          daysBefore: '1970-01-01',
          limit: 100,
        });
        expect((await store.transcript(conversationId)).map((record) => record.itemId)).toEqual([
          'new',
        ]);
        expect(await expiresInADay()).toBe(true);
      } finally {
        await store.deleteConversation(conversationId);
      }
    });

    it('keeps the marks of a removed chat and a deleted conversation for an hour', async () => {
      const store = upstashAdminStore({ prefix });
      const conversationId = `mark-conversation-${crypto.randomUUID()}`;
      const { createHash } = await import('node:crypto');
      const sha1 = (value: string) => createHash('sha1').update(value).digest('hex');
      const conversation = `${prefix}admin:live:m:${sha1(conversationId)}`;
      const removed = `${conversation}:${sha1(JSON.stringify([conversationId, 'thread-1']))}`;
      await store.liveChats?.remove(conversationId, 'thread-1');
      await store.deleteConversation(conversationId);
      try {
        for (const key of [removed, conversation]) {
          const ttl = await redis.pttl(key);
          expect(ttl > 3_540_000 && ttl <= 3_600_000).toBe(true);
        }
      } finally {
        await redis.del(removed, conversation);
      }
    });
  });
}
