import { describe, expect, it } from 'vitest';
import { reusable } from './eval-reuse';
import { entry, loaded } from './eval-testing';

const FINGERPRINT = 'a1b2c3d4e5f60718';
const OTHER = '0f1e2d3c4b5a6978';

describe('reusable', () => {
  const item = loaded('pricing/team', {}, 'support', 'default', FINGERPRINT);
  const recorded = entry(item, 3, 3);

  it('reuses a case whose hash and fingerprint equal its entry’s', () => {
    expect(recorded.fingerprint).toBe(FINGERPRINT);
    expect(reusable(item, recorded, false)).toBe(true);
    // A failing or flaky entry too: the result stands as recorded.
    expect(reusable(item, entry(item, 3, 1), false)).toBe(true);
  });

  it('runs a case whose hash changed', () => {
    const edited = loaded('pricing/team', { turns: ['How much now?'] }, 'support', 'default');
    expect(reusable({ ...edited, fingerprint: FINGERPRINT }, recorded, false)).toBe(false);
  });

  it('runs a case whose fingerprint changed, or is unknown', () => {
    expect(reusable({ ...item, fingerprint: OTHER }, recorded, false)).toBe(false);
    expect(reusable({ ...item, fingerprint: 'unknown' }, recorded, false)).toBe(false);
    expect(
      reusable({ ...item, fingerprint: 'unknown' }, { ...recorded, fingerprint: 'unknown' }, false),
    ).toBe(false);
  });

  it('runs a case the app sent no fingerprint for, or whose entry has none', () => {
    const { fingerprint: _, ...withoutFingerprint } = item;
    expect(reusable(withoutFingerprint, recorded, false)).toBe(false);
    const { fingerprint: __, ...oldEntry } = recorded;
    expect(reusable(item, oldEntry, false)).toBe(false);
  });

  it('runs a case without an entry, and every case with --all', () => {
    expect(reusable(item, undefined, false)).toBe(false);
    expect(reusable(item, recorded, true)).toBe(false);
  });
});
