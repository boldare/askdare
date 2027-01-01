import { memoryAdminStore } from '@boldare/askdare';
import { describe, expect, it } from 'vitest';
import { adminDashboard } from './index';
import type { WireDays } from './wire';

describe('adminDashboard', () => {
  it('returns the inlined assets and the read handlers', () => {
    const dashboard = adminDashboard();
    expect(dashboard.script).toContain('askdareAdminDashboard');
    expect(dashboard.style).toContain('.askdare-dashboard');
    expect(Object.keys(dashboard.handlers).sort()).toEqual([
      'conversations',
      'days',
      'ratings',
      'transcript',
      'versions',
    ]);
  });

  it('declares the least role of every handler (ADR-0034)', () => {
    const dashboard = adminDashboard();
    expect(dashboard.roles).toEqual({
      days: 'viewer',
      versions: 'viewer',
      conversations: 'reviewer',
      ratings: 'reviewer',
      transcript: 'reviewer',
    });
    // A handler without a role would need owner: none is left out.
    expect(Object.keys(dashboard.roles ?? {}).sort()).toEqual(
      Object.keys(dashboard.handlers).sort(),
    );
  });

  it('refuses prices that are not numbers of 0 or more', () => {
    expect(() => adminDashboard({ prices: { m: { input: -1, output: 1 } } })).toThrow(TypeError);
    expect(() => adminDashboard({ prices: { m: { input: 1, output: Number.NaN } } })).toThrow(
      TypeError,
    );
    expect(() =>
      adminDashboard({ prices: { m: { input: 1, cachedInput: 0, output: 4 } } }),
    ).not.toThrow();
  });

  it('refuses a web search price that is not a number of 0 or more', () => {
    for (const per1000Calls of [-1, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
      expect(() =>
        adminDashboard({ toolPrices: { webSearch: { per1000Calls: per1000Calls as number } } }),
      ).toThrow(TypeError);
    }
    expect(() =>
      adminDashboard({ toolPrices: { webSearch: null as unknown as { per1000Calls: number } } }),
    ).toThrow(TypeError);
    expect(() => adminDashboard({ toolPrices: { webSearch: { per1000Calls: 10 } } })).not.toThrow();
    expect(() => adminDashboard({ toolPrices: {} })).not.toThrow();
  });

  it('refuses a cache write price that is not a number of 0 or more, and keeps a valid one', async () => {
    for (const cacheWrite of [-1, Number.NaN, Number.POSITIVE_INFINITY, '1']) {
      expect(() =>
        adminDashboard({
          prices: { m: { input: 1, cacheWrite: cacheWrite as number, output: 4 } },
        }),
      ).toThrow(TypeError);
    }
    expect(() =>
      adminDashboard({ prices: { m: { input: 1, cacheWrite: 0, output: 4 } } }),
    ).not.toThrow();
    expect(() => adminDashboard({ prices: { m: { input: 1, output: 4 } } })).not.toThrow();

    const store = memoryAdminStore();
    await store.recordTurn({
      bot: 'support',
      version: 'default',
      conversationId: 'c1',
      visitor: 'v1',
      at: Date.UTC(2026, 10, 24, 12),
      source: 'chat',
      model: 'm',
      durationMs: 10,
      outcome: 'completed',
      usage: {
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
        cacheWriteTokens: 1_000_000,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      steps: 1,
      tools: [],
      citations: 0,
      newConversation: true,
      unanswered: false,
    });
    const { handlers } = adminDashboard({
      prices: { m: { input: 1, cacheWrite: 1.25, output: 4 } },
    });
    const days = (await handlers['days']?.({
      store,
      input: { from: '2026-11-24', to: '2026-11-24' },
      seal: async (value) => value,
      open: async (value) => value,
      signal: new AbortController().signal,
    })) as WireDays;
    expect(days.models[0]?.cost).toBeCloseTo(1.25);
  });

  it('keeps no model IDs or prices of its own', () => {
    expect(adminDashboard().script).not.toMatch(/gpt-|o\d-mini/);
  });
});
