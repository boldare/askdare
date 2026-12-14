import { type BaselineCase, itemKey } from './eval-baseline';
import type { LoadedCase } from './eval-cases';
import type { VersionedCase } from './eval-versions';

/*
 * The run's budget in tokens (ADR-0035, decision 5): estimated before the run starts, from the
 * baseline's tokens per run where it has the case, else from the live run at the 0.8 release.
 */

/** Default `--max-tokens`. */
export const DEFAULT_MAX_TOKENS = 1_000_000;
/**
 * A turn without a baseline. The live run at the 0.8 release (2026-12-01, the site's docs bot on
 * `file_search`, `gpt-6-luna` at Flex) spent about 8,200 input tokens per run, and its 21 cases
 * cost 238,693 tokens by the budget's count (ADR-0035, "As built in 0.8-q3"). s11's 3,100 tokens
 * per conversation came from a smaller set of documents and no failed tries.
 */
export const TOKENS_PER_TURN = 8_000;
/** A grader call without a baseline: the turns, the reference and the answer, read once. */
export const GRADER_TOKENS = 2_000;
/**
 * The share of cases without a baseline that fail their first run and every re-run. In the live
 * run, 6 of 21 cases failed their first run and 5 of them every run. A case with a baseline
 * re-runs only when it failed there.
 */
export const FAILING_SHARE = 0.25;

export interface EstimateOptions {
  /** Runs per case: 1 for a candidate run, `--runs` for a baseline. */
  readonly runs: number;
  /** Re-runs of a failing case (`--retries`); 0 when building a baseline. */
  readonly retries: number;
}

/** What a run should spend, in parts a team can act on. The parts add up to `total`. */
export interface TokenEstimate {
  readonly total: number;
  /** The cases' runs: their turns, or the baseline's tokens per run (its grader included). */
  readonly runs: number;
  /** The grader's calls in those runs, for cases without a baseline. */
  readonly grader: number;
  /** The expected re-runs of failing cases, their turns and grader included. */
  readonly reruns: number;
}

/** One run of a case: the baseline's tokens per run, else its turns and a grader call apart. */
function perRun(
  item: LoadedCase,
  baseline: BaselineCase | undefined,
): { readonly turns: number; readonly grader: number } {
  if (baseline !== undefined && baseline.runs > 0 && baseline.tokens > 0) {
    return { turns: baseline.tokens, grader: 0 };
  }
  return {
    turns: item.case.turns.length * TOKENS_PER_TURN,
    grader: item.graded ? GRADER_TOKENS : 0,
  };
}

/** One run of a case: the baseline's tokens per run, else 8,000 per turn plus a grader call. */
export function tokensPerRun(item: LoadedCase, baseline: BaselineCase | undefined): number {
  const run = perRun(item, baseline);
  return run.turns + run.grader;
}

/**
 * The run's tokens: each case's tokens per run times the runs, for every version it runs, plus
 * the expected re-runs. A re-run runs the whole case again, so a multi-turn case pays for every
 * turn each time. Re-runs come from the baseline where it has the case (all of them for a case
 * that failed some baseline run, none for one that passed every run), else from `FAILING_SHARE`.
 */
export function estimateTokens(
  cases: readonly VersionedCase[],
  baseline: ReadonlyMap<string, BaselineCase>,
  options: EstimateOptions,
): TokenEstimate {
  let runs = 0;
  let grader = 0;
  let reruns = 0;
  for (const item of cases) {
    // The version's own entry: another version's tokens say nothing about this one's answers.
    const entry = baseline.get(itemKey(item));
    const run = perRun(item, entry);
    let failing = FAILING_SHARE;
    if (entry !== undefined && entry.runs > 0) failing = entry.passes < entry.runs ? 1 : 0;
    runs += run.turns * options.runs;
    grader += run.grader * options.runs;
    reruns += (run.turns + run.grader) * failing * options.retries;
  }
  const rounded = {
    runs: Math.round(runs),
    grader: Math.round(grader),
    reruns: Math.round(reruns),
  };
  return { total: rounded.runs + rounded.grader + rounded.reruns, ...rounded };
}
