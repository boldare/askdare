import { describe, expect, it } from 'vitest';
import { adminDashboard } from './index';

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

  it('keeps no model IDs or prices of its own', () => {
    expect(adminDashboard().script).not.toMatch(/gpt-|o\d-mini/);
  });
});
