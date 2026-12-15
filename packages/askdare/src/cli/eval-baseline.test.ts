import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BaselineError,
  baselineEntry,
  indexBaseline,
  itemKey,
  readBaseline,
  updateBaseline,
  writeBaseline,
} from './eval-baseline';
import { entry, loaded, run } from './eval-testing';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'askdare-eval-baseline-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('baselineEntry', () => {
  it('keeps runs, passes, failing checks, hash, model, grader and tokens per run; no answers', () => {
    const item = loaded('pricing/team', { expect: { facts: [['€8']], reference: '€8' } });
    const graded = (passed: boolean, tokens: number) =>
      run('pricing/team', passed, {
        tokens,
        grader: 1,
        answer: 'The Team plan costs €8.',
        model: 'gpt-x',
        checks: [
          { check: 'facts', verdict: passed ? 'pass' : 'fail' },
          { check: 'reference', verdict: 'pass' },
        ],
      });
    const result = baselineEntry({
      case: item,
      runs: [graded(true, 3_000), graded(false, 3_200), graded(true, 3_100)],
    });
    expect(result).toEqual({
      bot: 'support',
      version: 'default',
      id: 'pricing/team',
      hash: item.hash,
      runs: 3,
      passes: 2,
      failing: ['facts'],
      model: 'gpt-x',
      grader: 1,
      graded: { runs: 3, passes: 3 },
      tokens: 3_100,
    });
    expect(JSON.stringify(result)).not.toContain('€8');
  });

  it('keeps the fingerprint the runs were recorded against, never unknown', () => {
    const runs = [run('a', true)];
    const recorded = loaded('a', {}, 'support', 'default', 'a1b2c3d4e5f60718');
    expect(baselineEntry({ case: recorded, runs }).fingerprint).toBe('a1b2c3d4e5f60718');
    const unknown = loaded('a', {}, 'support', 'default', 'unknown');
    expect('fingerprint' in baselineEntry({ case: unknown, runs })).toBe(false);
    expect('fingerprint' in baselineEntry({ case: loaded('a'), runs })).toBe(false);
  });
});

describe('baselineEntry with a grader call', () => {
  it("averages the bot's and the grader's tokens per run", () => {
    const item = loaded('graded', { expect: { reference: '€8' } });
    const graded = run('graded', true, {
      tokens: 1_000,
      grading: { model: 'grader-x', tokens: 400 },
    });
    expect(baselineEntry({ case: item, runs: [graded, graded] }).tokens).toBe(1_400);
  });
});

describe('updateBaseline', () => {
  it('replaces the cases that ran, keeps filtered-out ones, drops removed ones, sorted', () => {
    const [a, b, c, gone] = ['a', 'b', 'c', 'gone'].map((id) => loaded(id));
    if (!a || !b || !c || !gone) throw new Error('unreachable');
    const previous = {
      version: 1 as const,
      cases: [entry(c, 3, 3), entry(a, 3, 0), entry(gone, 3, 3)],
    };
    const next = updateBaseline(
      previous,
      [
        { case: a, runs: [run('a', true)] },
        { case: b, runs: [run('b', false)] },
      ],
      [a, b, c],
      new Map([['support', ['default']]]),
    );
    expect(next.cases.map((item) => [item.id, item.runs, item.passes])).toEqual([
      ['a', 1, 1],
      ['b', 1, 0],
      ['c', 3, 3],
    ]);
  });

  it('keeps an entry per version: a run of one version leaves the others’ entries alone', () => {
    const own = loaded('a', {}, 'support', 'v1');
    const shorter = loaded('a', {}, 'support', 'shorter');
    const removed = loaded('a', {}, 'support', 'old');
    const other = loaded('a', {}, 'sales', 'gone');
    const previous = {
      version: 1 as const,
      cases: [entry(own, 3, 3), entry(shorter, 3, 3), entry(removed, 3, 3), entry(other, 3, 3)],
    };
    const next = updateBaseline(
      previous,
      [{ case: shorter, runs: [run('a', false, { version: 'shorter' })] }],
      [own, other],
      // `old` is a version the app's bot no longer has; `sales` wasn't listed, so it keeps its own.
      new Map([['support', ['v1', 'shorter']]]),
    );
    expect(next.cases.map((item) => [item.bot, item.version, item.runs, item.passes])).toEqual([
      ['sales', 'gone', 3, 3],
      ['support', 'shorter', 1, 0],
      ['support', 'v1', 3, 3],
    ]);
    const index = indexBaseline(next);
    expect(index.get(itemKey(own))?.passes).toBe(3);
    expect(index.get(itemKey(shorter))?.passes).toBe(0);
  });
});

describe('readBaseline and writeBaseline', () => {
  const path = () => join(root, 'evals', 'baseline.json');

  it('round-trips a baseline, version 1, and reads a missing file as none', async () => {
    expect(await readBaseline(path(), 'evals/baseline.json')).toBeUndefined();
    const item = loaded('a');
    const baseline = { version: 1 as const, cases: [entry(item, 3, 2)] };
    await writeBaseline(path(), baseline);
    expect(JSON.parse(await readFile(path(), 'utf8'))).toMatchObject({ version: 1 });
    expect(await readBaseline(path(), 'evals/baseline.json')).toEqual(baseline);
    const fingerprinted = {
      version: 1 as const,
      cases: [entry(loaded('a', {}, 'support', 'default', 'a1b2c3d4e5f60718'), 3, 3)],
    };
    await writeBaseline(path(), fingerprinted);
    expect(await readBaseline(path(), 'evals/baseline.json')).toEqual(fingerprinted);
  });

  it('refuses an entry whose fingerprint is not 16 hex digits', async () => {
    await writeBaseline(path(), { version: 1, cases: [] });
    await writeFile(
      path(),
      JSON.stringify({
        version: 1,
        cases: [{ ...entry(loaded('a'), 3, 3), fingerprint: 'unknown' }],
      }),
    );
    await expect(readBaseline(path(), 'evals/baseline.json')).rejects.toThrow(
      'cases.0.fingerprint',
    );
  });

  it('refuses a file that is not a baseline, naming it', async () => {
    await writeBaseline(path(), { version: 1, cases: [] });
    await writeFile(path(), JSON.stringify({ version: 2, cases: [] }));
    await expect(readBaseline(path(), 'evals/baseline.json')).rejects.toThrow(BaselineError);
    await writeFile(
      path(),
      JSON.stringify({ version: 1, cases: [{ ...entry(loaded('a'), 3, 0), runs: 0 }] }),
    );
    await expect(readBaseline(path(), 'evals/baseline.json')).rejects.toThrow('cases.0.runs');
    const { version: _version, ...unversioned } = entry(loaded('a'), 3, 0);
    await writeFile(path(), JSON.stringify({ version: 1, cases: [unversioned] }));
    await expect(readBaseline(path(), 'evals/baseline.json')).rejects.toThrow('cases.0.version');
    await writeFile(path(), '{');
    await expect(readBaseline(path(), 'evals/baseline.json')).rejects.toThrow(
      'evals/baseline.json is not valid JSON',
    );
  });
});
