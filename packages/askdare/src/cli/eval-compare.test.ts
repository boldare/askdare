import { describe, expect, it } from 'vitest';
import {
  type CaseVerdict,
  exitCode,
  judgeCase,
  noiseBand,
  outsideBand,
  reuseCase,
  runTokens,
  summarize,
  summarizeVersions,
} from './eval-compare';
import { entry, loaded, run } from './eval-testing';

const pricing = loaded('pricing/team', { tags: ['fact'] });
const fail = (id = 'pricing/team') => run(id, false);
const pass = (id = 'pricing/team') => run(id, true);

describe('judgeCase', () => {
  it('flags a regression only when every baseline run passed and every run fails now', () => {
    const verdict = judgeCase(
      { case: pricing, runs: [fail(), fail(), fail()] },
      entry(pricing, 3, 3),
      true,
    );
    expect(verdict).toMatchObject({ status: 'fail', change: 'regression', runs: 3, passes: 0 });
  });

  it('is no regression when a re-run passes (flaky now)', () => {
    const verdict = judgeCase(
      { case: pricing, runs: [fail(), pass()] },
      entry(pricing, 3, 3),
      true,
    );
    expect(verdict).toMatchObject({ status: 'flaky', change: undefined });
  });

  it('is no regression when the case was flaky or failing in the baseline', () => {
    for (const passes of [0, 1, 2]) {
      const verdict = judgeCase(
        { case: pricing, runs: [fail(), fail(), fail()] },
        entry(pricing, 3, passes),
        true,
      );
      expect(verdict.change).toBeUndefined();
    }
  });

  it('flags a fix when every baseline run failed and every run passes now', () => {
    expect(judgeCase({ case: pricing, runs: [pass()] }, entry(pricing, 3, 0), true).change).toBe(
      'fix',
    );
    expect(judgeCase({ case: pricing, runs: [pass()] }, entry(pricing, 3, 1), true).change).toBe(
      undefined,
    );
  });

  it('lists a case whose hash changed as changed, never as a regression or fix', () => {
    const edited = loaded('pricing/team', { turns: ['How much is Team now?'] });
    expect(edited.hash).not.toBe(pricing.hash);
    const verdict = judgeCase(
      { case: edited, runs: [fail(), fail(), fail()] },
      entry(pricing, 3, 3),
      true,
    );
    expect(verdict).toMatchObject({ change: 'changed', baseline: undefined });
  });

  it('lists a case without an entry as new, and judges nothing without a baseline file', () => {
    expect(judgeCase({ case: pricing, runs: [fail()] }, undefined, true).change).toBe('new');
    expect(judgeCase({ case: pricing, runs: [fail()] }, undefined, false).change).toBeUndefined();
  });

  it('marks a forbidden string in any run, even one a re-run passed', () => {
    const leaked = run('pricing/team', false, {
      checks: [{ check: 'notSay', verdict: 'fail', reason: 'Said: SAVE50' }],
    });
    const verdict = judgeCase(
      { case: pricing, runs: [leaked, pass()] },
      entry(pricing, 3, 3),
      true,
    );
    expect(verdict).toMatchObject({ forbidden: true, status: 'flaky' });
  });

  it('tells a case with no finished run apart from one that never started', () => {
    expect(
      judgeCase({ case: pricing, runs: [], error: 'timed out' }, undefined, false).status,
    ).toBe('error');
    expect(judgeCase({ case: pricing, runs: [] }, undefined, false).status).toBe('skipped');
  });

  describe('graded checks', () => {
    const graded = (passed: boolean, grader = 1) =>
      run('pricing/team', true, {
        grader,
        checks: [
          { check: 'facts', verdict: 'pass' },
          { check: 'reference', verdict: passed ? 'pass' : 'fail', reason: 'x' },
        ],
      });
    const base = entry(pricing, 3, 3, { grader: 1, graded: { runs: 3, passes: 3 } });

    it('reports a graded regression, which never changes the case or the exit code', () => {
      const verdict = judgeCase({ case: pricing, runs: [graded(false)] }, base, true);
      expect(verdict).toMatchObject({ status: 'pass', change: undefined, graded: 'regression' });
      expect(exitCode([verdict], { hasBaseline: true, failOnFail: true, incomplete: false })).toBe(
        0,
      );
    });

    it('reports "grader changed" when the grader prompt differs from the baseline’s', () => {
      expect(judgeCase({ case: pricing, runs: [graded(false, 2)] }, base, true).graded).toBe(
        'grader changed',
      );
    });

    it('ignores checks that were not graded', () => {
      const notGraded = run('pricing/team', true, {
        checks: [{ check: 'reference', verdict: 'not_graded' }],
      });
      expect(judgeCase({ case: pricing, runs: [notGraded] }, base, true).graded).toBeUndefined();
    });
  });
});

describe('noiseBand', () => {
  it('is measured from the baseline: 1.96 √Σp(1−p) / n', () => {
    const items = ['a', 'b', 'c', 'd'].map((id) => loaded(id));
    const entries = [
      entry(items[0] ?? pricing, 3, 3),
      entry(items[1] ?? pricing, 3, 3),
      entry(items[2] ?? pricing, 3, 2),
      entry(items[3] ?? pricing, 3, 1),
    ];
    const variance = (2 / 3) * (1 / 3) * 2;
    expect(noiseBand(entries)).toBeCloseTo((1.96 * Math.sqrt(variance)) / 4, 10);
  });

  it('is 0 when every case passed or failed every run, and unknown with 1-run baselines', () => {
    const a = loaded('a');
    expect(noiseBand([entry(a, 3, 3), entry(loaded('b'), 3, 0)])).toBe(0);
    expect(noiseBand([entry(a, 1, 1), entry(loaded('b'), 1, 0)])).toBeUndefined();
    expect(noiseBand([])).toBeUndefined();
  });
});

describe('summarize', () => {
  it('reports first-run pass rates, per tag, against the same cases in the baseline', () => {
    const other = loaded('other', { tags: ['fact', 'table'] });
    const fresh = loaded('fresh');
    const verdicts = [
      judgeCase({ case: pricing, runs: [fail(), pass()] }, entry(pricing, 3, 2), true),
      judgeCase({ case: other, runs: [pass('other')] }, entry(other, 3, 3), true),
      judgeCase({ case: fresh, runs: [pass('fresh')] }, undefined, true),
    ];
    const summary = summarize(verdicts, 5_000);
    expect(summary).toMatchObject({ cases: 3, passed: 2, flaky: 1, failed: 0 });
    expect(summary.passRate).toBeCloseTo(2 / 3);
    expect(summary.tags).toEqual({ fact: { cases: 2, passed: 1 }, table: { cases: 1, passed: 1 } });
    expect(summary.baseline?.cases).toBe(2);
    expect(summary.baseline?.passRate).toBeCloseTo((2 / 3 + 1) / 2);
    expect(summary.baseline?.candidate).toBe(0.5);
    expect(summary.tokens['gpt-test']?.inputTokens).toBe(4 * 900);
    // The band here is about ±46 points: two cases measure little.
    expect(outsideBand(summary)).toBe(false);
  });
});

describe('summarizeVersions', () => {
  it('summarizes each bot’s version apart, in the order they ran, against its own baseline', () => {
    const shorter = { ...pricing, version: 'shorter' };
    const verdicts = [
      judgeCase({ case: pricing, runs: [pass()] }, entry(pricing, 3, 3), true),
      judgeCase({ case: shorter, runs: [fail()] }, entry(shorter, 3, 3), true),
    ];
    const groups = summarizeVersions(verdicts, 1_000);
    expect(groups.map((group) => [group.bot, group.version, group.summary.passRate])).toEqual([
      ['support', 'default', 1],
      ['support', 'shorter', 0],
    ]);
    expect(groups[1]?.summary.baseline).toMatchObject({ cases: 1, passRate: 1, candidate: 0 });
    expect(verdicts[1]?.change).toBe('regression');
  });
});

describe('grader tokens', () => {
  it('count toward the run and show under the grader model', () => {
    const graded = run('pricing/team', true, {
      tokens: 1_000,
      grading: { model: 'grader-x', tokens: 300 },
    });
    expect(runTokens(graded)).toBe(1_300);
    const summary = summarize([judgeCase({ case: pricing, runs: [graded] }, undefined, false)], 0);
    expect(summary.tokens['gpt-test']?.inputTokens).toBe(900);
    expect(summary.tokens['grader-x']).toMatchObject({ inputTokens: 250, outputTokens: 50 });
  });
});

describe('exitCode', () => {
  const verdict = (status: 'pass' | 'fail', change?: 'regression', forbidden = false) =>
    ({ status, change, forbidden }) as CaseVerdict;
  const rules = { hasBaseline: true, failOnFail: false, incomplete: false };

  it('is 0 when nothing regressed, even with a case the baseline knows fails', () => {
    expect(exitCode([verdict('pass'), verdict('fail')], rules)).toBe(0);
  });

  it('is 1 on a regression or a forbidden string', () => {
    expect(exitCode([verdict('fail', 'regression')], rules)).toBe(1);
    expect(exitCode([verdict('pass', undefined, true)], rules)).toBe(1);
  });

  it('is 1 on a case that fails every run without a baseline, or with --fail-on fail', () => {
    expect(exitCode([verdict('fail')], { ...rules, hasBaseline: false })).toBe(1);
    expect(exitCode([verdict('fail')], { ...rules, failOnFail: true })).toBe(1);
    expect(exitCode([verdict('pass')], { ...rules, hasBaseline: false })).toBe(0);
  });

  it('is 2 when the run could not finish, whatever else happened', () => {
    expect(exitCode([verdict('fail', 'regression')], { ...rules, incomplete: true })).toBe(2);
  });
});

describe('reuseCase', () => {
  const unchanged = loaded(
    'unchanged',
    { tags: ['fact'] },
    'support',
    'default',
    'a1b2c3d4e5f60718',
  );
  const rules = { hasBaseline: true, failOnFail: false, incomplete: false };

  it('takes the runs, passes and status from the entry, and is never a change', () => {
    const passing = reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 3));
    expect(passing).toMatchObject({
      status: 'pass',
      reused: true,
      runs: 3,
      passes: 3,
      change: undefined,
      graded: undefined,
      forbidden: false,
    });
    expect(passing.baseline).toEqual(entry(unchanged, 3, 3));
    expect(reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 1)).status).toBe('flaky');
    // Failing every baseline run is no regression: nothing ran.
    const failing = reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 0));
    expect(failing).toMatchObject({ status: 'fail', change: undefined });
    expect(judgeCase({ case: pricing, runs: [pass()] }, entry(pricing, 1, 1), true).reused).toBe(
      false,
    );
  });

  it('exits as the baseline did: 1 for a forbidden string, and for a failure with --fail-on fail', () => {
    const leaky = reuseCase(
      { case: unchanged, runs: [] },
      entry(unchanged, 3, 2, { failing: ['notSay'] }),
    );
    expect(leaky.forbidden).toBe(true);
    expect(exitCode([leaky], rules)).toBe(1);
    const failing = reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 0));
    expect(failing.forbidden).toBe(false);
    expect(exitCode([failing], rules)).toBe(0);
    expect(exitCode([failing], { ...rules, failOnFail: true })).toBe(1);
  });

  it('counts in cases and reused only: out of the pass rate, the tags and the noise band', () => {
    const ran = loaded('ran', { tags: ['fact'] });
    const verdicts = [
      judgeCase({ case: ran, runs: [pass('ran')] }, entry(ran, 3, 3), true),
      reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 0)),
      reuseCase({ case: unchanged, runs: [] }, entry(unchanged, 3, 1)),
    ];
    const summary = summarize(verdicts, 1_000);
    expect(summary).toMatchObject({
      cases: 3,
      passed: 1,
      failed: 0,
      flaky: 0,
      errors: 0,
      skipped: 0,
      reused: 2,
      passRate: 1,
      tags: { fact: { cases: 1, passed: 1 } },
    });
    expect(summary.baseline).toMatchObject({ cases: 1, passRate: 1, band: 0, candidate: 1 });
    expect(summary.tokens).toEqual({ 'gpt-test': expect.objectContaining({ inputTokens: 900 }) });
  });
});
