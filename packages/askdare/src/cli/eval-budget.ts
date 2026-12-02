import { type BaselineCase, itemKey } from './eval-baseline';
import type { LoadedCase } from './eval-cases';
import type { VersionedCase } from './eval-versions';

/*
 * The run's budget in tokens (ADR-0035, decision 5): estimated before the run starts, from the
 * baseline's tokens per run where it has the case, else from s11's numbers.
 */

/** Default `--max-tokens`. */
export const DEFAULT_MAX_TOKENS = 1_000_000;
/** A turn without a baseline: s11 measured about 3,100 input tokens per conversation. */
export const TOKENS_PER_TURN = 4_000;
/** A grader call without a baseline: the turns, the reference and the answer, read once. */
export const GRADER_TOKENS = 2_000;

export interface EstimateOptions {
  /** Runs per case: 1 for a candidate run, `--runs` for a baseline. */
  readonly runs: number;
  /** Re-runs of a failing case (`--retries`); 0 when building a baseline. */
  readonly retries: number;
}

/** One run of a case: the baseline's tokens per run, else 4,000 per turn plus a grader call. */
export function tokensPerRun(item: LoadedCase, baseline: BaselineCase | undefined): number {
  if (baseline !== undefined && baseline.runs > 0 && baseline.tokens > 0) return baseline.tokens;
  return item.case.turns.length * TOKENS_PER_TURN + (item.graded ? GRADER_TOKENS : 0);
}

/**
 * The run's tokens: each case's tokens per run times the runs, for every version it runs, plus the
 * re-runs of cases that failed in some baseline run.
 */
export function estimateTokens(
  cases: readonly VersionedCase[],
  baseline: ReadonlyMap<string, BaselineCase>,
  options: EstimateOptions,
): number {
  let total = 0;
  for (const item of cases) {
    // The version's own entry: another version's tokens say nothing about this one's answers.
    const entry = baseline.get(itemKey(item));
    const perRun = tokensPerRun(item, entry);
    const failedBefore = entry !== undefined && entry.passes < entry.runs;
    total += perRun * (options.runs + (failedBefore ? options.retries : 0));
  }
  return total;
}
