import { describe, expect, it } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore, AdminTurnRecord } from '../admin/port';
import {
  ACTION_ROLES,
  ADMIN_ROLES,
  actionRole,
  hasRole,
  LIVE_ACTIONS,
  LIVE_SETTINGS_ACTIONS,
  readAllow,
  scopedReads,
} from './admin-roles';

const BOTS = ['support', 'docs', 'sales'];

describe('hasRole', () => {
  it('includes every role before it, and nothing after', () => {
    expect(ADMIN_ROLES).toEqual(['viewer', 'reviewer', 'developer', 'owner']);
    for (const [have, index] of ADMIN_ROLES.map((role, at) => [role, at] as const)) {
      ADMIN_ROLES.forEach((least, at) => {
        expect(hasRole(have, least)).toBe(index >= at);
      });
    }
  });

  it('asks for owner when the least role is none of the four', () => {
    expect(hasRole('developer', 'admin' as never)).toBe(false);
    expect(hasRole('owner', 'admin' as never)).toBe(true);
    expect(hasRole('root' as never, 'viewer')).toBe(false);
  });

  it('lets no one below its role run an action', () => {
    expect(ACTION_ROLES).toEqual({
      config: 'reviewer',
      doctor: 'developer',
      message: 'developer',
      delete: 'developer',
      conversations: 'reviewer',
      conversation: 'reviewer',
      'delete-conversation': 'owner',
      cases: 'developer',
      'run-case': 'developer',
    });
  });
});

describe('actionRole (ADR-0055)', () => {
  it("gives the table's role, whatever live chat's role is", () => {
    for (const [action, role] of Object.entries(ACTION_ROLES)) {
      expect(actionRole(action, undefined)).toBe(role);
      expect(actionRole(action, 'owner')).toBe(role);
    }
  });

  it("gives each live action live chat's role, and none without it", () => {
    expect(LIVE_ACTIONS).toEqual([
      'live',
      'live-page',
      'live-reply',
      'live-end',
      'live-done',
      'live-attend',
      'renew',
      'live-join',
    ]);
    for (const action of LIVE_ACTIONS) {
      expect(actionRole(action, undefined)).toBeUndefined();
      expect(actionRole(action, 'reviewer')).toBe('reviewer');
      expect(actionRole(action, 'developer')).toBe('developer');
    }
  });

  it('gives no role to an unknown action, or to a name from the prototype', () => {
    for (const action of ['dashboard', 'live-mirror', 'toString', '__proto__', '']) {
      expect(actionRole(action, 'reviewer')).toBeUndefined();
    }
  });
});

describe('readAllow', () => {
  it('reads the 0.7 list as developers on every bot, skipping empty entries as 0.7 did', () => {
    expect(readAllow([''], BOTS).users.size).toBe(0);
    const { users } = readAllow(['a', '', 'b'], BOTS);
    expect([...users]).toEqual([
      ['a', { role: 'developer' }],
      ['b', { role: 'developer' }],
    ]);
  });

  it('reads a map of roles, and of roles with sorted bots without repeats', () => {
    const { users, unknownBots } = readAllow(
      {
        a: 'owner',
        b: { role: 'reviewer', bots: ['support', 'docs', 'support'] },
        c: { role: 'viewer' },
        d: { role: 'owner', bots: ['gone', 'docs'] },
      },
      BOTS,
    );
    expect(users.get('a')).toEqual({ role: 'owner' });
    expect(users.get('b')).toEqual({ role: 'reviewer', bots: ['docs', 'support'] });
    expect(users.get('c')).toEqual({ role: 'viewer' });
    expect(users.get('d')).toEqual({ role: 'owner', bots: ['docs', 'gone'] });
    expect(unknownBots).toEqual(['gone']);
  });

  it('reads own keys only', () => {
    const { users } = readAllow(JSON.parse('{"__proto__":"viewer","a":"owner"}'), BOTS);
    expect(users.get('__proto__')).toEqual({ role: 'viewer' });
    expect(users.get('constructor')).toBeUndefined();
    expect(users.get('toString')).toBeUndefined();
    expect(readAllow({ a: 'owner' }, BOTS).users.has('__proto__')).toBe(false);
  });

  it('refuses an unknown role, empty bots and unknown keys', () => {
    for (const allow of [
      { a: 'admin' },
      { a: { role: 'superuser' } },
      { a: { role: 'reviewer', bots: [] } },
      { a: { role: 'reviewer', bots: [''] } },
      { a: { role: 'reviewer', bots: 'support' } },
      // A typo would leave the user on every bot.
      { a: { role: 'reviewer', bot: ['support'] } },
      { a: null },
      { a: ['reviewer'] },
      ['a', 3],
    ]) {
      expect(() => readAllow(allow as never, BOTS), JSON.stringify(allow)).toThrow(
        /admin\.console\.allow/,
      );
    }
  });
});

const usage = {
  inputTokens: 10,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 5,
  reasoningTokens: 0,
};
const AT = Date.UTC(2026, 10, 26, 12);
const RANGE = { from: '2026-11-26', to: '2026-11-26' };

function turn(bot: string, conversationId: string, model = 'm'): AdminTurnRecord {
  return {
    bot,
    version: 'default',
    conversationId,
    visitor: `v_${bot}`,
    at: AT,
    source: 'chat',
    model,
    durationMs: 1,
    outcome: 'completed',
    usage,
    steps: 1,
    tools: [],
    citations: 0,
    newConversation: true,
    unanswered: false,
  };
}

async function seeded(): Promise<AdminStore> {
  const store = memoryAdminStore();
  for (const [bot, id] of [
    ['support', 'c_support'],
    ['docs', 'c_docs'],
    ['sales', 'c_sales'],
  ] as const) {
    await store.recordTurn(turn(bot, id));
    await store.recordRating({
      bot,
      conversationId: id,
      visitor: `v_${bot}`,
      at: AT,
      source: 'chat',
      itemId: 'msg_1',
      rating: 'down',
      comment: `about ${bot}`,
    });
    await store.recordTranscript({
      bot,
      conversationId: id,
      visitor: `v_${bot}`,
      at: AT,
      source: 'chat',
      input: `question to ${bot}`,
      attachments: 0,
      answer: 'answer',
      citations: [],
      reason: 'completed',
    });
  }
  await store.recordTurn({ ...turn('docs', 'c_docs_2', 'other'), at: AT + 1 });
  return store;
}

const query = { ...RANGE, order: 'latest' as const, limit: 10 };

describe('scopedReads', () => {
  it('refuses a version filter without a bot for a scope of several, whatever the store does', async () => {
    const store = await seeded();
    // A store from before 0.8 ignores `version`: the scope must not depend on it refusing.
    const ignoring: AdminStore = {
      ...store,
      days: (range, signal) => store.days({ ...range, version: undefined }, signal),
    };
    const reads = scopedReads(ignoring, { role: 'viewer', bots: ['docs', 'support'] });
    await expect(reads.days({ ...RANGE, version: 'v1' })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('has the reads only: no writes, deletes, sweeps or checks', async () => {
    const reads = scopedReads(await seeded(), { role: 'owner' });
    expect(Object.keys(reads).sort()).toEqual(['conversations', 'days', 'ratings', 'transcript']);
  });

  it('passes every query through without a scope', async () => {
    const reads = scopedReads(await seeded(), { role: 'owner' });
    expect((await reads.days(RANGE)).bots.map((row) => row.bot)).toEqual([
      'docs',
      'sales',
      'support',
    ]);
    expect((await reads.conversations(query)).items).toHaveLength(4);
    expect((await reads.ratings({ ...RANGE, limit: 10 })).items).toHaveLength(3);
    expect(await reads.transcript('c_sales')).toHaveLength(1);
  });

  it('sums the days over the scope, in the store order, and nothing outside it', async () => {
    const reads = scopedReads(await seeded(), { role: 'viewer', bots: ['docs', 'support'] });
    const days = await reads.days(RANGE);
    expect(days.bots.map((row) => row.bot)).toEqual(['docs', 'support']);
    expect(days.turns.map((row) => [row.bot, row.model])).toEqual([
      ['docs', 'm'],
      ['docs', 'other'],
      ['support', 'm'],
    ]);
    expect((await reads.days({ ...RANGE, bot: 'docs' })).turns).toHaveLength(2);
    expect(await reads.days({ ...RANGE, bot: 'sales' })).toEqual({ turns: [], bots: [] });
  });

  it("sets a one-bot scope's bot on lists, and refuses any other", async () => {
    const reads = scopedReads(await seeded(), { role: 'reviewer', bots: ['docs'] });
    const page = await reads.conversations(query);
    expect(page.items.map((item) => item.bot)).toEqual(['docs', 'docs']);
    expect((await reads.conversations({ ...query, bot: 'sales' })).items).toEqual([]);
    expect((await reads.ratings({ ...RANGE, limit: 10 })).items.map((item) => item.bot)).toEqual([
      'docs',
    ]);
    expect((await reads.ratings({ ...RANGE, limit: 10, bot: 'support' })).items).toEqual([]);
  });

  it('lists one bot of a scope of several, only when the query names it', async () => {
    const reads = scopedReads(await seeded(), { role: 'reviewer', bots: ['docs', 'support'] });
    expect((await reads.conversations(query)).items).toEqual([]);
    expect((await reads.ratings({ ...RANGE, limit: 10 })).items).toEqual([]);
    expect(
      (await reads.conversations({ ...query, bot: 'support' })).items.map((item) => item.bot),
    ).toEqual(['support']);
    expect((await reads.conversations({ ...query, bot: 'sales' })).items).toEqual([]);
  });

  it('returns no transcript of a bot outside the scope', async () => {
    const reads = scopedReads(await seeded(), { role: 'reviewer', bots: ['support'] });
    expect(await reads.transcript('c_support')).toHaveLength(1);
    expect(await reads.transcript('c_sales')).toEqual([]);
  });
});

describe('actionRole for live chat settings (ADR-0057)', () => {
  it('keeps the settings actions out of the table and the live actions', () => {
    expect(LIVE_SETTINGS_ACTIONS).toEqual(['live-settings', 'live-settings-save']);
    for (const action of LIVE_SETTINGS_ACTIONS) {
      expect(Object.hasOwn(ACTION_ROLES, action)).toBe(false);
      expect(LIVE_ACTIONS.includes(action)).toBe(false);
    }
  });

  it("needs live chat's role to read, and the higher of both roles to save", () => {
    expect(actionRole('live-settings', 'reviewer', 'owner')).toBe('reviewer');
    expect(actionRole('live-settings-save', 'reviewer', 'owner')).toBe('owner');
    expect(actionRole('live-settings-save', 'developer', 'reviewer')).toBe('developer');
    expect(actionRole('live-settings-save', 'owner', 'developer')).toBe('owner');
  });

  it('gives no role without settings, or without live chat', () => {
    for (const action of LIVE_SETTINGS_ACTIONS) {
      expect(actionRole(action, 'reviewer')).toBeUndefined();
      expect(actionRole(action, 'reviewer', undefined)).toBeUndefined();
      expect(actionRole(action, undefined, 'owner')).toBeUndefined();
    }
  });
});
