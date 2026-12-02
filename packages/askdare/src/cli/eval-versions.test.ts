import { describe, expect, it } from 'vitest';
import { loaded } from './eval-testing';
import { EvalVersionsError, parseVersions, withVersions } from './eval-versions';
import { UsageError } from './usage';

describe('parseVersions', () => {
  it('takes version names, or all alone, dropping repeats', () => {
    expect(parseVersions([])).toEqual([]);
    expect(parseVersions(['v1', 'shorter', 'v1'])).toEqual(['v1', 'shorter']);
    expect(parseVersions(['all', 'all'])).toEqual(['all']);
    expect(() => parseVersions(['all', 'v1'])).toThrow(UsageError);
    expect(() => parseVersions(['V1'])).toThrow('--version takes a version name');
    expect(() => parseVersions(['1st'])).toThrow(UsageError);
  });
});

describe('withVersions', () => {
  const versions = new Map([
    ['support', ['v1', 'shorter']],
    ['sales', ['default']],
  ]);
  const support = loaded('a');
  const sales = loaded('b', {}, 'sales');
  const label = (items: readonly { bot: string; version: string; case: { id: string } }[]) =>
    items.map((item) => `${item.bot}@${item.version} ${item.case.id}`);

  it("runs each bot's own version without --version", () => {
    expect(label(withVersions([support, sales], versions, []))).toEqual([
      'support@v1 a',
      'sales@default b',
    ]);
  });

  it("runs every version of each bot with all, a case's versions next to each other", () => {
    expect(label(withVersions([support, sales], versions, ['all']))).toEqual([
      'support@v1 a',
      'support@shorter a',
      'sales@default b',
    ]);
  });

  it('refuses a named version a selected bot lacks, with --bot only for several bots', () => {
    expect(label(withVersions([support], versions, ['shorter', 'v1']))).toEqual([
      'support@shorter a',
      'support@v1 a',
    ]);
    expect(() => withVersions([support], versions, ['longer'])).toThrow(
      new EvalVersionsError('The bot "support" has no version "longer". It has: v1, shorter.'),
    );
    expect(() => withVersions([support, sales], versions, ['shorter'])).toThrow(
      'The bot "sales" has no version "shorter". It has: default. Pick the cases of a bot that has it with --bot.',
    );
  });

  it('refuses a bot the app does not have', () => {
    expect(() => withVersions([loaded('c', {}, 'nobody')], versions, [])).toThrow(
      'The app has no bot "nobody"',
    );
  });
});
