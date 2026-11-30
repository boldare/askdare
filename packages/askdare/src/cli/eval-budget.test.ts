import { describe, expect, it } from 'vitest';
import { itemKey } from './eval-baseline';
import { estimateTokens, GRADER_TOKENS, TOKENS_PER_TURN, tokensPerRun } from './eval-budget';
import { entry, loaded } from './eval-testing';

describe('the budget estimate', () => {
  const single = loaded('single');
  const followUp = loaded('follow-up', { turns: ['How much?', 'And yearly?'] });
  const graded = loaded('graded', { expect: { reference: '€8' } });

  it('takes 4,000 tokens a turn, plus a grader call for graded cases, without a baseline', () => {
    expect(tokensPerRun(single, undefined)).toBe(TOKENS_PER_TURN);
    expect(tokensPerRun(followUp, undefined)).toBe(2 * TOKENS_PER_TURN);
    expect(tokensPerRun(graded, undefined)).toBe(TOKENS_PER_TURN + GRADER_TOKENS);
  });

  it("takes the baseline's tokens per run, whatever the case's hash", () => {
    expect(tokensPerRun(single, entry(single, 3, 3, { tokens: 3_100 }))).toBe(3_100);
    expect(tokensPerRun(single, entry(single, 3, 3, { tokens: 3_100, hash: '0'.repeat(16) }))).toBe(
      3_100,
    );
    // A baseline that measured nothing doesn't count.
    expect(tokensPerRun(single, entry(single, 0, 0, { tokens: 0 }))).toBe(TOKENS_PER_TURN);
  });

  it('adds the re-runs of cases that failed in some baseline run', () => {
    const baseline = new Map([
      [itemKey(single), entry(single, 3, 2, { tokens: 3_000 })],
      [itemKey(followUp), entry(followUp, 3, 3, { tokens: 5_000 })],
    ]);
    // single: 1 run + 2 re-runs; follow-up: 1 run; graded: 1 run without a baseline.
    expect(estimateTokens([single, followUp, graded], baseline, { runs: 1, retries: 2 })).toBe(
      3 * 3_000 + 5_000 + TOKENS_PER_TURN + GRADER_TOKENS,
    );
  });

  it('estimates each version from its own entry only', () => {
    const shorter = { ...single, version: 'shorter' };
    const baseline = new Map([[itemKey(single), entry(single, 3, 3, { tokens: 3_000 })]]);
    expect(estimateTokens([single, shorter], baseline, { runs: 1, retries: 2 })).toBe(
      3_000 + TOKENS_PER_TURN,
    );
  });

  it('times the runs for a baseline, without re-runs', () => {
    expect(estimateTokens([single, followUp], new Map(), { runs: 3, retries: 0 })).toBe(
      3 * TOKENS_PER_TURN + 3 * 2 * TOKENS_PER_TURN,
    );
  });
});
