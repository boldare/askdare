import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BotDefinition, createBot } from './define-bot';
import {
  assignVersion,
  hasVersion,
  instructionsFor,
  versionBucket,
  versionNames,
} from './versions';

const base: BotDefinition = { id: 'support', model: 'm', instructions: 'Own.' };

/** Pseudonym-like visitors: 64 hex characters, as `onUsage` reports them. */
const visitors = Array.from({ length: 2_000 }, (_, index) => index.toString(16).padStart(64, '0'));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('defineBot versions (ADR-0039, decision 1)', () => {
  it('names the own version default, and resolves every version by name', () => {
    const plain = createBot(base);
    expect(plain.version).toBe('default');
    expect(versionNames(plain)).toEqual(['default']);
    expect(plain.experiment).toBeUndefined();

    const bot = createBot({
      ...base,
      version: 'v1',
      versions: {
        shorter: { instructions: 'Shorter.' },
        local: { instructions: ({ locale }) => `Answer in ${locale}.` },
      },
    });
    expect(versionNames(bot)).toEqual(['v1', 'shorter', 'local']);
    expect(hasVersion(bot, 'shorter')).toBe(true);
    expect(hasVersion(bot, 'v2')).toBe(false);
    expect(instructionsFor(bot, 'v1')({ locale: 'en' })).toBe('Own.');
    expect(instructionsFor(bot, undefined)({ locale: 'en' })).toBe('Own.');
    expect(instructionsFor(bot, 'shorter')({ locale: 'en' })).toBe('Shorter.');
    expect(instructionsFor(bot, 'local')({ locale: 'pl' })).toBe('Answer in pl.');
  });

  it.each([
    ['an upper-case name', { version: 'V1' }, /version use 1-32 lowercase/],
    ['a name starting with a digit', { version: '1st' }, /version use 1-32/],
    ['a name over 32 characters', { version: `v${'x'.repeat(32)}` }, /version use 1-32/],
    ['a name with an underscore', { versions: { short_er: { instructions: 'x' } } }, /versions/],
    ['empty instructions', { versions: { shorter: { instructions: '  ' } } }, /must not be empty/],
    [
      'a version without instructions',
      { versions: { shorter: {} as unknown as { instructions: string } } },
      /versions\.shorter\.instructions/,
    ],
    [
      'an unknown key on a version',
      { versions: { shorter: { instructions: 'x', model: 'other' } as { instructions: string } } },
      /versions\.shorter/,
    ],
    [
      'a version repeating the own name',
      { version: 'v1', versions: { v1: { instructions: 'x' } } },
      /versions\.v1 must not repeat the bot's own version "v1"/,
    ],
    [
      'a version named default when the own one is unnamed',
      { versions: { default: { instructions: 'x' } } },
      /must not repeat the bot's own version "default"/,
    ],
    [
      'more than 10 versions',
      {
        versions: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [`v${index}`, { instructions: 'x' }]),
        ),
      },
      /at most 10 versions/,
    ],
    [
      'a split naming an unknown version',
      { experiment: { name: 'e', split: { default: 50, other: 50 } } },
      /experiment\.split\.other must name the bot's version or one in versions, got "other"/,
    ],
    [
      'a split that adds up to 90',
      {
        versions: { b: { instructions: 'x' } },
        experiment: { name: 'e', split: { default: 80, b: 10 } },
      },
      /experiment\.split must add up to 100, got 90/,
    ],
    [
      'a fractional share',
      {
        versions: { b: { instructions: 'x' } },
        experiment: { name: 'e', split: { default: 50.5, b: 49.5 } },
      },
      /must be a whole number/,
    ],
    [
      'a share over 100',
      {
        versions: { b: { instructions: 'x' } },
        experiment: { name: 'e', split: { default: 120, b: -20 } },
      },
      /experiment\.split/,
    ],
    [
      'an invalid experiment name',
      { experiment: { name: 'Shorter Answers', split: { default: 100 } } },
      /experiment\.name/,
    ],
    [
      'an experiment without a split',
      { experiment: { name: 'e' } as unknown as BotDefinition['experiment'] },
      /experiment\.split/,
    ],
  ] as const)('refuses %s', (_title, definition, message) => {
    expect(() => createBot({ ...base, ...(definition as Partial<BotDefinition>) })).toThrow(
      message,
    );
  });

  it('accepts 10 versions and a split with a share of 0, which assigns nobody', () => {
    const versions = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`v${index}`, { instructions: 'x' }]),
    );
    expect(versionNames(createBot({ ...base, versions }))).toHaveLength(10);
    const bot = createBot({
      ...base,
      versions: { draft: { instructions: 'Draft.' } },
      experiment: { name: 'e', split: { default: 100, draft: 0 } },
    });
    expect(bot.experiment).toEqual({ name: 'e', split: [['default', 100]] });
  });
});

describe('assignVersion (ADR-0039, decision 2)', () => {
  const split = (shares: Record<string, number>, name = 'shorter-answers') =>
    createBot({
      ...base,
      version: 'v1',
      versions: { shorter: { instructions: 'Shorter.' } },
      experiment: { name, split: shares },
    });

  it("gives the bot's own version without an experiment", async () => {
    const bot = createBot({ ...base, version: 'v1', versions: { b: { instructions: 'x' } } });
    expect(await assignVersion(bot, visitors[0] ?? '')).toBe('v1');
  });

  it('buckets 0-99 from SHA-256 of the bot, the experiment and the visitor', async () => {
    const input = new TextEncoder().encode(`support\nshorter-answers\n${visitors[7]}`);
    const digest = await crypto.subtle.digest('SHA-256', input);
    const expected = new DataView(digest).getUint32(0) % 100;
    expect(await versionBucket('support', 'shorter-answers', visitors[7] ?? '')).toBe(expected);
  });

  it('is stable per visitor and follows the shares', async () => {
    const bot = split({ v1: 80, shorter: 20 });
    const first = await Promise.all(visitors.map((visitor) => assignVersion(bot, visitor)));
    const again = await Promise.all(visitors.map((visitor) => assignVersion(bot, visitor)));
    expect(again).toEqual(first);
    const shorter = first.filter((version) => version === 'shorter').length / visitors.length;
    expect(shorter).toBeGreaterThan(0.15);
    expect(shorter).toBeLessThan(0.25);
    // Each visitor's version is the one whose range holds their bucket, in the split's order.
    for (const [index, visitor] of visitors.slice(0, 100).entries()) {
      const bucket = await versionBucket('support', 'shorter-answers', visitor);
      expect(first[index]).toBe(bucket < 80 ? 'v1' : 'shorter');
    }
  });

  it('moves only the visitors whose bucket crosses a moved boundary', async () => {
    const before = split({ v1: 80, shorter: 20 });
    const after = split({ v1: 70, shorter: 30 });
    for (const visitor of visitors.slice(0, 300)) {
      const bucket = await versionBucket('support', 'shorter-answers', visitor);
      const was = await assignVersion(before, visitor);
      const is = await assignVersion(after, visitor);
      if (bucket < 70 || bucket >= 80) expect(is).toBe(was);
      else expect([was, is]).toEqual(['v1', 'shorter']);
    }
  });

  it('re-buckets everyone under another experiment name', async () => {
    const buckets = (name: string) =>
      Promise.all(visitors.slice(0, 200).map((visitor) => versionBucket('support', name, visitor)));
    const [one, two] = await Promise.all([
      buckets('shorter-answers'),
      buckets('shorter-answers-2'),
    ]);
    const same = one.filter((bucket, index) => bucket === two[index]).length;
    // Independent draws agree about 1 time in 100.
    expect(same).toBeLessThan(15);
  });

  it('keeps visitors of different bots apart', async () => {
    const a = await versionBucket('support', 'e', visitors[3] ?? '');
    const buckets = await Promise.all(
      ['sales', 'docs', 'billing', 'help'].map((bot) => versionBucket(bot, 'e', visitors[3] ?? '')),
    );
    expect(buckets.some((bucket) => bucket !== a)).toBe(true);
  });
});

describe('instructionsFor a removed version', () => {
  it("runs the bot's own instructions and warns once per name, naming the version", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bot = createBot({ ...base, id: 'removed', version: 'v2' });
    expect(instructionsFor(bot, 'gone')({ locale: 'en' })).toBe('Own.');
    expect(instructionsFor(bot, 'gone')({ locale: 'en' })).toBe('Own.');
    expect(instructionsFor(bot, 'also-gone')({ locale: 'en' })).toBe('Own.');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatch(/Bot "removed" has no version "gone"/);
  });
});
