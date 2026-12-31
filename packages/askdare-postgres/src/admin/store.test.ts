import type { AdminLiveChat, AdminTurnRecord } from '@boldare/askdare';
import { adminStoreContract } from '@boldare/askdare/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CONVERSATIONS_PART, CONVERSATIONS_TABLE } from '../conversations/schema';
import { postgresConversations } from '../conversations/store';
import { KNOWLEDGE_SCHEMA } from '../knowledge/schema';
import { migrate, migrateParts } from '../schema/migrate';
import { createTestSchema, TEST_DATABASE_URL, type TestSchema } from '../testing/database';
import {
  ADMIN_PART,
  BOT_DAYS_TABLE,
  LIVE_MARKS_TABLE,
  LIVE_SETTINGS_TABLE,
  RATINGS_TABLE,
  SUMMARIES_TABLE,
  SUMMARIES_VERSION_INDEX,
  TRANSCRIPTS_TABLE,
  TURN_DAYS_TABLE,
  TURNS_TABLE,
} from './schema';
import { postgresAdminStore } from './store';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 10, 26, 12);

const turn = (fields: Partial<AdminTurnRecord> & { conversationId: string }): AdminTurnRecord => ({
  bot: 'support',
  version: 'default',
  visitor: 'visitor-1',
  at: NOW,
  source: 'chat',
  model: 'model-a',
  durationMs: 900,
  outcome: 'completed',
  usage: {
    inputTokens: 100,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 10,
    reasoningTokens: 0,
  },
  steps: 1,
  tools: [],
  citations: 0,
  newConversation: false,
  unanswered: false,
  ...fields,
});

describe('postgresAdminStore without a database', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('can be created without DATABASE_URL, so a build that loads the route works', async () => {
    vi.stubEnv('DATABASE_URL', '');
    const store = postgresAdminStore();
    expect(store.name).toBe('postgres');
    const [check] = await store.diagnose();
    expect(check?.status).toBe('fail');
    await expect(store.recordTurn(turn({ conversationId: 'c' }))).rejects.toThrow(
      'Set DATABASE_URL',
    );
  });

  it("reports a database it can't reach by its error code only", async () => {
    const store = postgresAdminStore({ url: 'postgres://127.0.0.1:1/askdare' });
    expect(await store.diagnose()).toEqual([
      {
        status: 'fail',
        title: "Postgres admin store: the database can't be reached (ECONNREFUSED).",
        fix: expect.stringContaining('DATABASE_URL'),
      },
    ]);
  });

  it('refuses bad bounds and cursors before asking the database', async () => {
    const store = postgresAdminStore({ url: 'postgres://127.0.0.1:1/askdare' });
    const range = { from: '2026-11-01', to: '2026-11-02' };
    await expect(store.ratings({ ...range, limit: 10, cursor: 'nope' })).rejects.toThrow(
      'Unknown cursor',
    );
    // A cursor of another list.
    const ratingCursor = Buffer.from(JSON.stringify(['r', 1, 'c', 'i'])).toString('base64url');
    await expect(
      store.conversations({ ...range, order: 'latest', limit: 10, cursor: ratingCursor }),
    ).rejects.toThrow('Unknown cursor');
    await expect(store.recordTurn(turn({ conversationId: 'c', at: 1.5 }))).rejects.toThrow(
      'whole epoch milliseconds',
    );
    await expect(
      store.sweep({ recordsBefore: NOW, daysBefore: '2026-13-01', limit: 10 }),
    ).rejects.toThrow('YYYY-MM-DD');
  });

  it('has the list of live chats, and refuses its bad input before asking the database', async () => {
    const asked = (): never => {
      throw new Error('The database was asked.');
    };
    const store = postgresAdminStore({ pool: { query: asked, connect: asked } });
    const live = store.liveChats;
    expect(live).toBeDefined();
    if (!live) return;
    const chat: AdminLiveChat = {
      bot: 'support',
      conversationId: 'c',
      target: 'thread-1',
      state: 'waiting',
      openedAt: NOW,
      activityAt: NOW,
    };
    for (const work of [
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
      await expect(work).rejects.toThrow('[askdare-postgres]');
    }
  });
});

describe.skipIf(!TEST_DATABASE_URL)('postgresAdminStore against Postgres', () => {
  let schema: TestSchema;

  beforeAll(async () => {
    schema = await createTestSchema();
    await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
  });

  afterAll(async () => {
    await schema.drop();
  });

  adminStoreContract('postgresAdminStore', () => postgresAdminStore({ pool: schema.pool }), {
    describe,
    it,
    expect,
  });

  const store = () => postgresAdminStore({ pool: schema.pool });
  const id = () => `conversation-${crypto.randomUUID()}`;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);

  it('counts each turn once when several instances write it at the same time', async () => {
    const conversationId = id();
    const bot = `concurrent-${crypto.randomUUID()}`;
    const record = turn({ conversationId, bot, newConversation: true });
    const others = Array.from({ length: 6 }, (_, n) =>
      turn({ conversationId, bot, at: NOW + n + 1 }),
    );
    await Promise.all([
      ...Array.from({ length: 4 }, () => store().recordTurn(record)),
      ...others.map((each) => store().recordTurn(each)),
    ]);
    const { turns, bots } = await store().days({ from: day(NOW), to: day(NOW), bot });
    expect(turns[0]?.turns).toBe(7);
    expect(bots[0]?.conversations).toBe(1);
    const { items } = await store().conversations({
      from: day(NOW),
      to: day(NOW),
      bot,
      order: 'latest',
      limit: 10,
    });
    expect(items[0]?.turns).toBe(7);
    expect(items[0]?.usage.inputTokens).toBe(700);
    await store().deleteConversation(conversationId);
  });

  it('stores text Postgres refuses as the replacement character', async () => {
    const conversationId = id();
    await store().recordTranscript({
      bot: 'support',
      conversationId,
      visitor: 'v',
      at: NOW,
      source: 'chat',
      input: 'a\0b\uD800c',
      attachments: 0,
      answer: undefined,
      citations: [{ index: 1, title: 'x\0' }],
      reason: 'completed',
    });
    const [record] = await store().transcript(conversationId);
    expect(record?.input).toBe('a�b�c');
    expect(record?.answer).toBe(undefined);
    expect(record?.itemId).toBe(undefined);
    expect(record?.citations).toEqual([{ index: 1, title: 'x�' }]);
    await store().deleteConversation(conversationId);
  });

  it('keeps a summary of the records that remain after a partial sweep', async () => {
    const conversationId = id();
    const bot = `partial-${crypto.randomUUID()}`;
    const start = Date.UTC(2001, 0, 1);
    await store().recordTurn(turn({ conversationId, bot, at: start, newConversation: true }));
    await store().recordTurn(turn({ conversationId, bot, at: start + 2 * DAY_MS }));
    while (
      (await store().sweep({
        recordsBefore: start + DAY_MS,
        daysBefore: '2000-01-01',
        limit: 50,
      })) === 50
    ) {
      // Until the batch is short.
    }
    const range = { from: day(start), to: day(start + 2 * DAY_MS), bot, order: 'latest' as const };
    const { items } = await store().conversations({ ...range, limit: 10 });
    expect(items.map((item) => [item.firstAt, item.turns])).toEqual([[start + 2 * DAY_MS, 1]]);
    await store().deleteConversation(conversationId);
    await store().sweep({ recordsBefore: 0, daysBefore: '2001-02-01', limit: 100 });
  });

  it('reports the oldest record’s age in diagnose, and leaves the retention warning to core', async () => {
    const conversationId = id();
    const fresh = postgresAdminStore({ pool: schema.pool });
    // Whatever earlier tests left behind.
    const cutoff = {
      recordsBefore: Date.now() - 20 * DAY_MS,
      daysBefore: '2000-01-01',
      limit: 100,
    };
    while ((await fresh.sweep(cutoff)) === cutoff.limit) {
      // Until the batch is short.
    }
    expect((await fresh.diagnose())[0]).toEqual({
      status: 'ok',
      title: `Postgres admin store: schema version ${ADMIN_PART.migrations.length}.`,
    });
    await fresh.recordTurn(turn({ conversationId, at: Date.now() - 10 * DAY_MS }));
    const checks = await fresh.diagnose();
    expect(checks[1]).toEqual({
      status: 'ok',
      title: 'Postgres admin store: the oldest record is 10 days old.',
    });
    await fresh.deleteConversation(conversationId);
  });

  it('marks a removed chat and a deleted conversation with hashes that expire in an hour', async () => {
    const conversationId = id();
    const admin = store();
    await admin.liveChats?.put({
      bot: 'support',
      conversationId,
      target: 'thread-1',
      state: 'waiting',
      openedAt: NOW,
      activityAt: NOW,
    });
    const before = Date.now();
    await admin.liveChats?.remove(conversationId, 'thread-1');
    await admin.deleteConversation(conversationId);
    const after = Date.now();
    // Earlier tests' marks expire before these two.
    const { rows } = await schema.pool.query<{ hash: string; expires_at: number }>(
      `select hash, expires_at::float8 as expires_at from ${LIVE_MARKS_TABLE}
       where expires_at >= $1`,
      [before + 3_600_000],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.hash).not.toContain(conversationId);
      expect(Number(row.expires_at)).toBeLessThanOrEqual(after + 3_600_000);
    }
  });

  describe('indexes', () => {
    beforeAll(async () => {
      // 20,000 conversations over 40 days, so the planner prefers an index where one serves.
      await schema.pool.query(`
        insert into ${SUMMARIES_TABLE} (conversation_id, bot, visitor, source, first_at, last_at,
          turns, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
          reasoning_tokens, up, down, transcripts)
        select 'seed-' || n, 'bot-' || (n % 5), 'v', 'chat',
          ${NOW} - (n % 40) * ${DAY_MS}::bigint, ${NOW} - (n % 40) * ${DAY_MS}::bigint + n,
          1, n, 0, 0, n % 100, 0, 0, n % 7, 0
        from generate_series(1, 20000) n`);
      await schema.pool.query(`analyze ${SUMMARIES_TABLE}`);
    });

    afterAll(async () => {
      await schema.pool.query(`delete from ${SUMMARIES_TABLE} where conversation_id like 'seed-%'`);
    });

    it('lists the conversations of a day range from the first_at index', async () => {
      const result = await schema.pool.query<{ 'QUERY PLAN': string }>(
        `explain select conversation_id from ${SUMMARIES_TABLE}
         where first_at >= $1 and first_at < $2 order by tokens desc limit 11`,
        [NOW - DAY_MS, NOW + DAY_MS],
      );
      const plan = result.rows.map((row) => row['QUERY PLAN']).join('\n');
      expect(plan).toContain(`${SUMMARIES_TABLE}_first_at`);
    });

    it("lists one bot's prompt version from the version index", async () => {
      const result = await schema.pool.query<{ 'QUERY PLAN': string }>(
        `explain select conversation_id from ${SUMMARIES_TABLE}
         where first_at >= $1 and first_at < $2 and bot = $3 and version = $4
         order by last_at desc limit 11`,
        [NOW - 30 * DAY_MS, NOW + DAY_MS, 'bot-1', 'v2'],
      );
      const plan = result.rows.map((row) => row['QUERY PLAN']).join('\n');
      expect(plan).toContain(SUMMARIES_VERSION_INDEX);
    });
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part on a 0.6 database', () => {
  let schema: TestSchema;

  beforeAll(async () => {
    schema = await createTestSchema();
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('is added by migrate, leaving the conversations and the knowledge index as they were', async () => {
    // The parts 0.6 shipped, with a conversation in them.
    await migrateParts(schema.pool, [CONVERSATIONS_PART, KNOWLEDGE_SCHEMA]);
    const conversations = postgresConversations({ pool: schema.pool });
    const conversationId = await conversations.create({ botId: 'support', owner: 'visitor:1' });

    const report = await migrate({ pool: schema.pool });
    expect(report.applied).toEqual([
      { part: 'admin', version: 1, name: 'create the admin store' },
      { part: 'admin', version: 2, name: 'add prompt versions' },
      { part: 'admin', version: 3, name: 'add web search calls' },
      { part: 'admin', version: 4, name: 'add provider costs' },
      { part: 'admin', version: 5, name: 'add live chats' },
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);
    expect((await conversations.info(conversationId))?.botId).toBe('support');
    const rows = await schema.pool.query(`select 1 from ${CONVERSATIONS_TABLE}`);
    expect(rows.rowCount).toBe(1);

    const admin = postgresAdminStore({ pool: schema.pool });
    await admin.recordTurn(turn({ conversationId, newConversation: true }));
    const { turns } = await admin.days({ from: day(NOW), to: day(NOW) });
    expect(turns.map((row) => row.turns)).toEqual([1]);
    expect((await admin.diagnose()).map((check) => check.status)).toEqual(['ok', 'ok']);
  });

  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part on a 0.7 database', () => {
  let schema: TestSchema;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const AT = NOW - DAY_MS;

  beforeAll(async () => {
    schema = await createTestSchema();
    // The admin part as 0.7 shipped it, with a conversation's records written by 0.7's store.
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 1) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
    const usage = '100, 0, 0, 10, 0';
    await schema.pool.query(`
      insert into ${TURNS_TABLE} (conversation_id, at, bot, visitor, source, model, input_tokens,
        cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, detail)
      values ('old', ${AT}, 'support', 'v', 'chat', 'model-a', ${usage}, '{}');
      insert into ${RATINGS_TABLE} (conversation_id, item_id, at, bot, visitor, source, rating)
      values ('old', 'msg_1', ${AT + 1}, 'support', 'v', 'chat', 'down');
      insert into ${TRANSCRIPTS_TABLE} (conversation_id, at, item_id, bot, visitor, source, input,
        attachments, citations, reason)
      values ('old', ${AT}, 'msg_1', 'support', 'v', 'chat', 'hi', 0, '[]', 'completed');
      insert into ${SUMMARIES_TABLE} (conversation_id, bot, visitor, source, first_at, last_at,
        turns, input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
        reasoning_tokens, up, down, transcripts)
      values ('old', 'support', 'v', 'chat', ${AT}, ${AT + 1}, 1, ${usage}, 0, 1, 1);
      insert into ${TURN_DAYS_TABLE} (day, bot, model, source, turns, input_tokens, output_tokens)
      values ('${day(AT)}', 'support', 'model-a', 'chat', 1, 100, 10);
      insert into ${BOT_DAYS_TABLE} (day, bot, source, conversations, down)
      values ('${day(AT)}', 'support', 'chat', 1, 1)`);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('upgrades without losing rows, and reads them as the default version', async () => {
    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([
      { part: 'admin', version: 2, name: 'add prompt versions' },
      { part: 'admin', version: 3, name: 'add web search calls' },
      { part: 'admin', version: 4, name: 'add provider costs' },
      { part: 'admin', version: 5, name: 'add live chats' },
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);
    for (const table of [
      TURNS_TABLE,
      RATINGS_TABLE,
      TRANSCRIPTS_TABLE,
      SUMMARIES_TABLE,
      TURN_DAYS_TABLE,
      BOT_DAYS_TABLE,
    ]) {
      const rows = await schema.pool.query<{ version: string }>(`select version from ${table}`);
      expect(rows.rows).toEqual([{ version: 'default' }]);
    }

    const admin = postgresAdminStore({ pool: schema.pool });
    const range = { from: day(AT), to: day(AT), bot: 'support', version: 'default' };
    const { turns, bots } = await admin.days(range);
    expect(turns.map((row) => [row.version, row.model, row.turns])).toEqual([
      ['default', 'model-a', 1],
    ]);
    expect(bots.map((row) => [row.version, row.conversations, row.down])).toEqual([
      ['default', 1, 1],
    ]);
    const listed = await admin.conversations({ ...range, order: 'latest', limit: 10 });
    expect(listed.items.map((item) => [item.conversationId, item.version, item.down])).toEqual([
      ['old', 'default', 1],
    ]);
    expect(
      (await admin.ratings({ ...range, limit: 10 })).items.map((item) => item.version),
    ).toEqual(['default']);
    expect((await admin.transcript('old')).map((record) => record.version)).toEqual(['default']);
    expect((await admin.diagnose())[0]).toEqual({
      status: 'ok',
      title: `Postgres admin store: schema version ${ADMIN_PART.migrations.length}.`,
    });

    // Later records of the same day add to the old rows when they are the default version, and
    // to rows of their own otherwise; replacing the old rating moves it off the old row.
    await admin.recordTurn(turn({ conversationId: 'old', at: AT + 2 }));
    await admin.recordTurn(
      turn({ conversationId: 'new', at: AT + 3, version: 'v1', newConversation: true }),
    );
    await admin.recordRating({
      bot: 'support',
      version: 'default',
      conversationId: 'old',
      visitor: 'v',
      at: AT + 4,
      source: 'chat',
      itemId: 'msg_1',
      rating: 'up',
    });
    const after = await admin.days({ from: day(AT), to: day(AT), bot: 'support' });
    expect(after.turns.map((row) => [row.version, row.turns])).toEqual([
      ['default', 2],
      ['v1', 1],
    ]);
    expect(after.bots.map((row) => [row.version, row.conversations, row.up, row.down])).toEqual([
      ['default', 1, 1, 0],
      ['v1', 1, 0, 0],
    ]);
    const v1 = await admin.conversations({ ...range, version: 'v1', order: 'latest', limit: 10 });
    expect(v1.items.map((item) => item.conversationId)).toEqual(['new']);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part on a 0.8 database', () => {
  let schema: TestSchema;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const AT = NOW - DAY_MS;

  beforeAll(async () => {
    schema = await createTestSchema();
    // The admin part as 0.8 shipped it, with a day's row written by 0.8's store.
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 2) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
    await schema.pool.query(`
      insert into ${TURN_DAYS_TABLE} (day, bot, version, model, source, turns, input_tokens,
        output_tokens)
      values ('${day(AT)}', 'support', 'default', 'model-a', 'chat', 2, 200, 20)`);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('upgrades without a backfill: old rows read as no web searches, and new turns add theirs', async () => {
    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([
      { part: 'admin', version: 3, name: 'add web search calls' },
      { part: 'admin', version: 4, name: 'add provider costs' },
      { part: 'admin', version: 5, name: 'add live chats' },
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);

    const admin = postgresAdminStore({ pool: schema.pool });
    const range = { from: day(AT), to: day(AT), bot: 'support' };
    const before = await admin.days(range);
    expect(before.turns.map((row) => [row.turns, row.webSearchCalls])).toEqual([[2, 0]]);

    await admin.recordTurn(turn({ conversationId: 'a', at: AT + 1, webSearchCalls: 4 }));
    await admin.recordTurn(turn({ conversationId: 'b', at: AT + 2 }));
    const after = await admin.days(range);
    expect(after.turns.map((row) => [row.turns, row.webSearchCalls])).toEqual([[4, 4]]);
    const stored = await schema.pool.query<{ detail: { webSearchCalls?: number } }>(
      `select detail from ${TURNS_TABLE} where conversation_id = 'a'`,
    );
    expect(stored.rows.map((row) => row.detail.webSearchCalls)).toEqual([4]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part before provider costs', () => {
  let schema: TestSchema;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const AT = NOW - DAY_MS;

  beforeAll(async () => {
    schema = await createTestSchema();
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 3) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
    await schema.pool.query(`
      insert into ${TURN_DAYS_TABLE} (day, bot, version, model, source, turns, input_tokens,
        output_tokens)
      values ('${day(AT)}', 'support', 'default', 'model-a', 'chat', 2, 200, 20)`);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('upgrades without a backfill: a row that holds older turns never claims a whole cost', async () => {
    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([
      { part: 'admin', version: 4, name: 'add provider costs' },
      { part: 'admin', version: 5, name: 'add live chats' },
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);

    const admin = postgresAdminStore({ pool: schema.pool });
    await admin.recordTurn(turn({ conversationId: 'a', at: AT + 1, costUsd: 0.002 }));
    await admin.recordTurn(turn({ conversationId: 'b', at: AT + DAY_MS, costUsd: 0.002 }));
    const { turns } = await admin.days({ from: day(AT), to: day(AT + DAY_MS), bot: 'support' });
    expect(turns.map((row) => [row.turns, row.costUsd, row.costUncoveredTurns])).toEqual([
      [3, 0.002, 2],
      [1, 0.002, undefined],
    ]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part before live chats', () => {
  let schema: TestSchema;
  const chat: AdminLiveChat = {
    bot: 'support',
    conversationId: 'live-1',
    target: 'thread-1',
    state: 'waiting',
    openedAt: NOW,
    activityAt: NOW,
  };

  beforeAll(async () => {
    schema = await createTestSchema();
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 4) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('reports the schema as behind, and writes turns and live chats once migrated', async () => {
    const admin = postgresAdminStore({ pool: schema.pool });
    // The daily rows lack version 6's count of fallback turns, and nothing of the turn stays.
    await expect(
      admin.recordTurn(turn({ conversationId: 'a', newConversation: true })),
    ).rejects.toThrow();
    expect(await admin.diagnose()).toEqual([
      {
        status: 'fail',
        title:
          'Postgres admin store: the schema is at version 4; this version of @boldare/askdare-postgres needs 7.',
        fix: 'Run `npx askdare-postgres migrate` before this code serves requests.',
      },
    ]);
    // Both also clear the list of live chats, which isn't there yet.
    await expect(admin.deleteConversation('a')).rejects.toThrow();
    await expect(
      admin.sweep({ recordsBefore: 0, daysBefore: '2000-01-01', limit: 10 }),
    ).rejects.toThrow();

    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([
      { part: 'admin', version: 5, name: 'add live chats' },
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);
    await admin.recordTurn(turn({ conversationId: 'a', newConversation: true }));
    const { turns } = await admin.days({ from: day(NOW), to: day(NOW) });
    expect(turns.map((row) => row.turns)).toEqual([1]);
    await admin.liveChats?.put(chat);
    expect(await admin.liveChats?.list({ limit: 10 })).toEqual([chat]);
    expect((await admin.diagnose())[0]?.status).toBe('ok');
    await admin.deleteConversation('a');
    await admin.deleteConversation(chat.conversationId);
    expect(await admin.liveChats?.list({ limit: 10 })).toEqual([]);
  });

  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part before fallback turns', () => {
  let schema: TestSchema;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const AT = NOW - DAY_MS;

  beforeAll(async () => {
    schema = await createTestSchema();
    // The admin part as 0.9 left it, with a day's row written by its store.
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 5) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
    await schema.pool.query(`
      insert into ${TURN_DAYS_TABLE} (day, bot, version, model, source, turns, input_tokens,
        output_tokens)
      values ('${day(AT)}', 'support', 'default', 'model-b', 'chat', 2, 200, 20)`);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('writes no turn until migrate adds version 6, and reads old rows as no fallback turns', async () => {
    const admin = postgresAdminStore({ pool: schema.pool });
    const moved = turn({ conversationId: 'a', at: AT + 1, model: 'model-b', fallback: true });
    await expect(admin.recordTurn(moved)).rejects.toThrow();
    expect((await admin.diagnose())[0]?.title).toBe(
      'Postgres admin store: the schema is at version 5; this version of @boldare/askdare-postgres needs 7.',
    );

    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([
      { part: 'admin', version: 6, name: 'add fallback turns' },
      { part: 'admin', version: 7, name: 'add live chat settings' },
    ]);
    const range = { from: day(AT), to: day(AT), bot: 'support' };
    const before = await admin.days(range);
    expect(before.turns.map((row) => [row.turns, row.fallbackTurns])).toEqual([[2, 0]]);

    await admin.recordTurn(moved);
    await admin.recordTurn(turn({ conversationId: 'b', at: AT + 2, model: 'model-b' }));
    const after = await admin.days(range);
    expect(after.turns.map((row) => [row.turns, row.fallbackTurns])).toEqual([[4, 1]]);
    const stored = await schema.pool.query<{ detail: { fallback?: boolean } }>(
      `select detail from ${TURNS_TABLE} order by conversation_id`,
    );
    expect(stored.rows.map((row) => row.detail.fallback)).toEqual([true, undefined]);
  });
});

describe('postgresAdminStore live chat settings without a database', () => {
  it('has them, and refuses their bad input before asking the database', async () => {
    const asked = (): never => {
      throw new Error('The database was asked.');
    };
    const store = postgresAdminStore({ pool: { query: asked, connect: asked } });
    const settings = store.liveSettings;
    expect(settings).toBeDefined();
    if (!settings) return;
    const fields = { enabled: { value: false, at: NOW } };
    for (const work of [
      settings.get(Array.from({ length: 101 }, (_, n) => `bot-${n}`)),
      settings.put('', fields, 0),
      settings.put('support', fields, -1),
      settings.put('support', fields, 1.5),
      settings.put('support', [] as unknown as typeof fields, 0),
      settings.put('support', { enabled: { value: false, at: -1 } }, 0),
      settings.put('support', { enabled: { value: false, at: 1.5 } }, 0),
    ]) {
      await expect(work).rejects.toThrow('[askdare-postgres]');
    }
    await expect(settings.put('support', fields, 0, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(await settings.get([])).toEqual([]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('the admin part before live chat settings', () => {
  let schema: TestSchema;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const AT = NOW - DAY_MS;

  beforeAll(async () => {
    schema = await createTestSchema();
    // The admin part before ADR-0057.
    const released = { ...ADMIN_PART, migrations: ADMIN_PART.migrations.slice(0, 6) };
    await migrateParts(schema.pool, [CONVERSATIONS_PART, released]);
  });

  afterAll(async () => {
    await schema.drop();
  });

  it('reports the schema as behind and reads no settings, writes turns, then adds version 7 only', async () => {
    const admin = postgresAdminStore({ pool: schema.pool });
    expect(await admin.diagnose()).toEqual([
      {
        status: 'fail',
        title:
          'Postgres admin store: the schema is at version 6; this version of @boldare/askdare-postgres needs 7.',
        fix: 'Run `npx askdare-postgres migrate` before this code serves requests.',
      },
    ]);
    await expect(admin.liveSettings?.get(['support'])).rejects.toThrow();
    await admin.recordTurn(turn({ conversationId: 'a', at: AT, newConversation: true }));
    const { turns } = await admin.days({ from: day(AT), to: day(AT) });
    expect(turns.map((row) => row.turns)).toEqual([1]);

    const report = await migrate({ pool: schema.pool, parts: ['conversations', 'admin'] });
    expect(report.applied).toEqual([{ part: 'admin', version: 7, name: 'add live chat settings' }]);
    const settings = admin.liveSettings;
    if (!settings) throw new Error('The store has no liveSettings.');
    const fields = {
      message: { value: { pl: 'Wrócimy jutro.', de: 'Morgen wieder da.' }, by: 'Anna', at: NOW },
    };
    const record = { bot: 'support', version: 1, fields };
    expect(await settings.put('support', fields, 0)).toEqual({ written: true, record });
    expect(await settings.put('support', fields, 0)).toEqual({ written: false, record });
    // A version for a bot never written creates no row.
    expect(await settings.put('sales', fields, 1)).toEqual({ written: false, record: undefined });
    const [stored] = await settings.get(['support', 'sales']);
    expect(stored).toEqual(record);
    expect(Object.keys(stored?.fields['message']?.value as object)).toEqual(['pl', 'de']);
    const rows = await schema.pool.query(`select bot from ${LIVE_SETTINGS_TABLE}`);
    expect(rows.rows).toEqual([{ bot: 'support' }]);
    expect((await admin.diagnose())[0]?.status).toBe('ok');
  });
});
