import { describe, expect, it } from 'vitest';
import { itemKey } from './eval-baseline';
import {
  estimateTokens,
  FAILING_SHARE,
  GRADER_TOKENS,
  TOKENS_PER_TURN,
  tokensPerRun,
} from './eval-budget';
import { entry, loaded } from './eval-testing';

describe('the budget estimate', () => {
  const single = loaded('single');
  const followUp = loaded('follow-up', { turns: ['How much?', 'And yearly?'] });
  const graded = loaded('graded', { expect: { reference: '€8' } });
  const gradedFollowUp = loaded('graded-follow-up', {
    turns: ['How much?', 'And yearly?', 'In euros?'],
    expect: { reference: '€80' },
  });
  const candidate = { runs: 1, retries: 2 };

  it('takes 8,000 tokens a turn, plus a grader call for graded cases, without a baseline', () => {
    expect(TOKENS_PER_TURN).toBe(8_000);
    expect(tokensPerRun(single, undefined)).toBe(TOKENS_PER_TURN);
    expect(tokensPerRun(followUp, undefined)).toBe(2 * TOKENS_PER_TURN);
    expect(tokensPerRun(graded, undefined)).toBe(TOKENS_PER_TURN + GRADER_TOKENS);
    expect(tokensPerRun(gradedFollowUp, undefined)).toBe(3 * TOKENS_PER_TURN + GRADER_TOKENS);
  });

  it("takes the baseline's tokens per run, whatever the case's hash", () => {
    expect(tokensPerRun(single, entry(single, 3, 3, { tokens: 3_100 }))).toBe(3_100);
    expect(tokensPerRun(single, entry(single, 3, 3, { tokens: 3_100, hash: '0'.repeat(16) }))).toBe(
      3_100,
    );
    // A baseline that measured nothing doesn't count.
    expect(tokensPerRun(single, entry(single, 0, 0, { tokens: 0 }))).toBe(TOKENS_PER_TURN);
  });

  it('expects a share of the cases without a baseline to fail and use every re-run', () => {
    // single: 8,000 a run, and a quarter of 2 re-runs of it.
    expect(estimateTokens([single], new Map(), candidate)).toEqual({
      total: 8_000 + FAILING_SHARE * 2 * 8_000,
      runs: 8_000,
      grader: 0,
      reruns: FAILING_SHARE * 2 * 8_000,
    });
    expect(estimateTokens([single], new Map(), { runs: 1, retries: 0 }).total).toBe(8_000);
  });

  it('counts the grader once per graded run, re-runs included, without a baseline', () => {
    const estimate = estimateTokens([graded], new Map(), candidate);
    expect(estimate.grader).toBe(GRADER_TOKENS);
    expect(estimate.reruns).toBe(FAILING_SHARE * 2 * (TOKENS_PER_TURN + GRADER_TOKENS));
    expect(estimate.total).toBe((TOKENS_PER_TURN + GRADER_TOKENS) * (1 + FAILING_SHARE * 2));
  });

  it('pays for every turn of a multi-turn case on each re-run', () => {
    const estimate = estimateTokens([gradedFollowUp], new Map(), candidate);
    expect(estimate.runs).toBe(3 * TOKENS_PER_TURN);
    expect(estimate.reruns).toBe(FAILING_SHARE * 2 * (3 * TOKENS_PER_TURN + GRADER_TOKENS));
    // A failing case that failed every baseline run: each re-run is a whole run, all turns.
    const failed = new Map([
      [itemKey(gradedFollowUp), entry(gradedFollowUp, 3, 0, { tokens: 26_000 })],
    ]);
    expect(estimateTokens([gradedFollowUp], failed, candidate)).toEqual({
      total: 3 * 26_000,
      runs: 26_000,
      grader: 0,
      reruns: 2 * 26_000,
    });
  });

  it('adds re-runs only for cases that failed in some baseline run', () => {
    const baseline = new Map([
      [itemKey(single), entry(single, 3, 2, { tokens: 3_000 })],
      [itemKey(followUp), entry(followUp, 3, 3, { tokens: 5_000 })],
    ]);
    // single: 1 run + 2 re-runs; follow-up: 1 run, no re-run; graded: no baseline, the share.
    const estimate = estimateTokens([single, followUp, graded], baseline, candidate);
    expect(estimate).toEqual({
      total: 3 * 3_000 + 5_000 + (TOKENS_PER_TURN + GRADER_TOKENS) * (1 + FAILING_SHARE * 2),
      runs: 3_000 + 5_000 + TOKENS_PER_TURN,
      // The baseline's tokens per run hold their grader calls already.
      grader: GRADER_TOKENS,
      reruns: 2 * 3_000 + FAILING_SHARE * 2 * (TOKENS_PER_TURN + GRADER_TOKENS),
    });
  });

  it('estimates each version from its own entry only', () => {
    const shorter = { ...single, version: 'shorter' };
    const baseline = new Map([[itemKey(single), entry(single, 3, 3, { tokens: 3_000 })]]);
    expect(estimateTokens([single, shorter], baseline, candidate).total).toBe(
      3_000 + TOKENS_PER_TURN * (1 + FAILING_SHARE * 2),
    );
  });

  it('times the runs for a baseline, without re-runs', () => {
    expect(estimateTokens([single, followUp, graded], new Map(), { runs: 3, retries: 0 })).toEqual({
      total: 3 * (TOKENS_PER_TURN + 2 * TOKENS_PER_TURN + TOKENS_PER_TURN + GRADER_TOKENS),
      runs: 3 * 4 * TOKENS_PER_TURN,
      grader: 3 * GRADER_TOKENS,
      reruns: 0,
    });
  });
});
