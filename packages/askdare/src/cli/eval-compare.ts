import { GRADED_CHECKS } from '../eval/format';
import type { EvalResult } from '../protocol/eval';
import type { ChatTokenUsage } from '../server/usage-report';
import { addUsage, ZERO_USAGE } from '../usage';
import type { BaselineCase } from './eval-baseline';
import type { VersionedCase } from './eval-versions';

/*
 * How `askdare eval` reads a run against the baseline (ADR-0035, decision 3, from spike s11): a
 * regression is a case that passed every baseline run and fails every run now; a fix is the
 * reverse; the aggregate pass rate is reported with a noise band measured from the baseline.
 */

/**
 * One run of one case, as the endpoint answered it: with the grader prompt's version, and the
 * grader call's model and tokens when one ran (0.8-q2).
 */
export type EvalRun = EvalResult;

/** A run's input and output tokens, the grader's included: what the budget counts. */
export function runTokens(run: EvalRun): number {
  const grading = run.grading?.usage;
  return (
    run.usage.inputTokens +
    run.usage.outputTokens +
    (grading ? grading.inputTokens + grading.outputTokens : 0)
  );
}

/** A case's runs of one version; `error` when one of them couldn't finish. */
export interface CaseOutcome {
  readonly case: VersionedCase;
  readonly runs: readonly EvalRun[];
  readonly error?: string | undefined;
}

/**
 * `pass` every run passed, `fail` none did, `flaky` some did; `error` no run finished and
 * `skipped` none started (the run stopped first).
 */
export type CaseStatus = 'pass' | 'fail' | 'flaky' | 'error' | 'skipped';

/**
 * Against the baseline: `regression` passed every baseline run and fails every run now, `fix` the
 * reverse; `new` has no baseline and `changed` a baseline for another version of the case.
 */
export type CaseChange = 'regression' | 'fix' | 'new' | 'changed';

/** The graded checks against the baseline; they inform and never gate in 0.8 (decision 3). */
export type GradedChange = 'regression' | 'fix' | 'grader changed';

export interface CaseVerdict {
  readonly outcome: CaseOutcome;
  readonly status: CaseStatus;
  /**
   * Reported from the baseline, not run: the case and the app's fingerprint are as recorded
   * (0.9-e1). Its runs and passes are the baseline's, and it is never a regression or a fix.
   */
  readonly reused: boolean;
  readonly runs: number;
  readonly passes: number;
  readonly change: CaseChange | undefined;
  /** The baseline's entry for this version of the case. */
  readonly baseline: BaselineCase | undefined;
  readonly graded: GradedChange | undefined;
  /** A `notSay` check failed in some run: a forbidden string is never noise. */
  readonly forbidden: boolean;
}

export interface PassRates {
  readonly cases: number;
  readonly passed: number;
}

/**
 * Every count but `cases` and `reused` covers the cases that ran: `cases` is `passed + failed +
 * flaky + errors + skipped + reused`.
 */
export interface EvalSummary {
  readonly cases: number;
  readonly passed: number;
  readonly failed: number;
  readonly flaky: number;
  readonly errors: number;
  readonly skipped: number;
  /** Cases reported from the baseline, not run. */
  readonly reused: number;
  /** The share of cases whose first run passed, comparable with one baseline run; 0 to 1. */
  readonly passRate: number | undefined;
  /** The same cases in the baseline (same hash): its mean pass rate and the noise band. */
  readonly baseline:
    | {
        readonly cases: number;
        readonly passRate: number;
        /** Half the width of the 95 % band of one run's pass rate; undefined with 1-run baselines. */
        readonly band: number | undefined;
        /** This run's first-run pass rate over the same cases. */
        readonly candidate: number;
      }
    | undefined;
  readonly tags: Readonly<Record<string, PassRates>>;
  readonly tokens: Readonly<Record<string, ChatTokenUsage>>;
  readonly durationMs: number;
}

/** Whether every graded check of a run passed; undefined when none was graded. */
export function gradedPassed(run: EvalResult): boolean | undefined {
  const graded = run.checks.filter(
    (check) =>
      (GRADED_CHECKS as readonly string[]).includes(check.check) &&
      (check.verdict === 'pass' || check.verdict === 'fail'),
  );
  if (graded.length === 0) return undefined;
  return graded.every((check) => check.verdict === 'pass');
}

/** The graded checks against the baseline's, when both were graded. */
function gradedChange(
  runs: readonly EvalRun[],
  baseline: BaselineCase | undefined,
): GradedChange | undefined {
  const before = baseline?.graded;
  const verdicts = runs.map(gradedPassed).filter((verdict) => verdict !== undefined);
  if (before === undefined || before.runs === 0 || verdicts.length === 0) return undefined;
  const grader = runs.find((run) => run.grader !== undefined)?.grader;
  const passedAll = verdicts.every(Boolean);
  const failedAll = verdicts.every((verdict) => !verdict);
  const regressed = before.passes === before.runs && failedAll;
  const fixed = before.passes === 0 && passedAll;
  if (!regressed && !fixed) return undefined;
  // Another grader prompt makes earlier graded results incomparable (ADR-0035, decision 3).
  if (grader !== baseline?.grader) return 'grader changed';
  return regressed ? 'regression' : 'fix';
}

/** One case's runs against its baseline entry (any hash); `undefined` without a baseline file. */
export function judgeCase(
  outcome: CaseOutcome,
  baseline: BaselineCase | undefined,
  hasBaseline: boolean,
): CaseVerdict {
  const runs = outcome.runs.length;
  const passes = outcome.runs.filter((run) => run.passed).length;
  const status: CaseStatus =
    runs === 0
      ? outcome.error === undefined
        ? 'skipped'
        : 'error'
      : passes === runs
        ? 'pass'
        : passes === 0
          ? 'fail'
          : 'flaky';
  const same = baseline?.hash === outcome.case.hash ? baseline : undefined;
  let change: CaseChange | undefined;
  if (hasBaseline && runs > 0) {
    if (baseline === undefined) change = 'new';
    else if (same === undefined) change = 'changed';
    else if (same.runs > 0 && same.passes === same.runs && status === 'fail') change = 'regression';
    else if (same.runs > 0 && same.passes === 0 && status === 'pass') change = 'fix';
  }
  const forbidden = outcome.runs.some((run) =>
    run.checks.some((check) => check.check === 'notSay' && check.verdict === 'fail'),
  );
  return {
    outcome,
    status,
    reused: false,
    runs,
    passes,
    change,
    baseline: same,
    graded: same === undefined ? undefined : gradedChange(outcome.runs, same),
    forbidden,
  };
}

/**
 * A case reported from its baseline entry, not run (`reusable` in eval-reuse.ts): the entry's runs
 * and passes, and a forbidden string when the entry failed `notSay`, so the exit code counts it as
 * the baseline did. Never a regression or a fix: nothing ran.
 */
export function reuseCase(outcome: CaseOutcome, entry: BaselineCase): CaseVerdict {
  return {
    outcome,
    status: entry.passes === entry.runs ? 'pass' : entry.passes === 0 ? 'fail' : 'flaky',
    reused: true,
    runs: entry.runs,
    passes: entry.passes,
    change: undefined,
    baseline: entry,
    graded: undefined,
    forbidden: entry.failing.includes('notSay'),
  };
}

/**
 * The 95 % noise band of one run's aggregate pass rate, from the baseline's runs per case: each case
 * passes with the rate it passed at, so one run's pass rate varies by √Σp(1−p)/n. Undefined when no
 * case ran twice, since one run per case measures no variation.
 */
export function noiseBand(entries: readonly BaselineCase[]): number | undefined {
  const measured = entries.filter((entry) => entry.runs > 0);
  if (measured.length === 0 || measured.every((entry) => entry.runs < 2)) return undefined;
  const variance = measured.reduce((sum, entry) => {
    const rate = entry.passes / entry.runs;
    return sum + rate * (1 - rate);
  }, 0);
  return (1.96 * Math.sqrt(variance)) / measured.length;
}

/** Whether a run's pass rate moved further than the baseline's noise band. */
export function outsideBand(summary: EvalSummary): boolean | undefined {
  const baseline = summary.baseline;
  if (baseline?.band === undefined) return undefined;
  return Math.abs(baseline.candidate - baseline.passRate) > baseline.band + 1e-9;
}

/**
 * The run's counts, pass rates and tokens. Reused cases count in `cases` and `reused` only: the
 * pass rates, tags and the noise band cover the cases that ran.
 */
export function summarize(verdicts: readonly CaseVerdict[], durationMs: number): EvalSummary {
  const ran = verdicts.filter((verdict) => !verdict.reused && verdict.runs > 0);
  const firstPassed = (verdict: CaseVerdict): boolean => verdict.outcome.runs[0]?.passed === true;
  const tags: Record<string, { cases: number; passed: number }> = {};
  for (const verdict of ran) {
    for (const tag of verdict.outcome.case.case.tags ?? []) {
      const rates = tags[tag] ?? { cases: 0, passed: 0 };
      tags[tag] = rates;
      rates.cases += 1;
      if (firstPassed(verdict)) rates.passed += 1;
    }
  }
  const tokens: Record<string, ChatTokenUsage> = {};
  for (const verdict of verdicts) {
    for (const run of verdict.outcome.runs) {
      tokens[run.model] = addUsage(tokens[run.model] ?? ZERO_USAGE, run.usage);
      if (run.grading) {
        const { model, usage } = run.grading;
        tokens[model] = addUsage(tokens[model] ?? ZERO_USAGE, usage);
      }
    }
  }
  const compared = ran.filter((verdict) => verdict.baseline !== undefined);
  const entries = compared.flatMap((verdict) => (verdict.baseline ? [verdict.baseline] : []));
  const count = (status: CaseStatus) =>
    verdicts.filter((item) => !item.reused && item.status === status).length;
  return {
    cases: verdicts.length,
    passed: count('pass'),
    failed: count('fail'),
    flaky: count('flaky'),
    errors: count('error'),
    skipped: count('skipped'),
    reused: verdicts.filter((verdict) => verdict.reused).length,
    passRate: ran.length === 0 ? undefined : ran.filter(firstPassed).length / ran.length,
    baseline:
      compared.length === 0
        ? undefined
        : {
            cases: compared.length,
            passRate:
              entries.reduce((sum, entry) => sum + entry.passes / entry.runs, 0) / entries.length,
            band: noiseBand(entries),
            candidate: compared.filter(firstPassed).length / compared.length,
          },
    tags,
    tokens,
    durationMs,
  };
}

/** One bot's version in a run, with the summary of its cases. */
export interface VersionSummary {
  readonly bot: string;
  readonly version: string;
  readonly summary: EvalSummary;
}

/**
 * The run per bot and prompt version, in the order they first ran, so versions read side by side
 * (ADR-0039): each against its own baseline entries only.
 */
export function summarizeVersions(
  verdicts: readonly CaseVerdict[],
  durationMs: number,
): readonly VersionSummary[] {
  const groups = new Map<string, CaseVerdict[]>();
  for (const verdict of verdicts) {
    const { bot, version } = verdict.outcome.case;
    const key = `${bot}\u0000${version}`;
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    group.push(verdict);
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0]?.outcome.case;
    return first
      ? [{ bot: first.bot, version: first.version, summary: summarize(group, durationMs) }]
      : [];
  });
}

/** What a CI job gates on. */
export interface ExitRules {
  /** A baseline file was read. */
  readonly hasBaseline: boolean;
  /** `--fail-on fail`: a case that fails every run fails the build even with a baseline. */
  readonly failOnFail: boolean;
  /** The run couldn't run or finish: an error, a refused or spent budget, a stop. */
  readonly incomplete: boolean;
}

/**
 * The exit code (ADR-0035, decision 4): 2 when the run couldn't run or finish; 1 on a regression,
 * a forbidden string, or a case that fails every run without a baseline (or with `--fail-on fail`);
 * else 0. Graded checks count towards none of these in 0.8.
 */
export function exitCode(verdicts: readonly CaseVerdict[], rules: ExitRules): 0 | 1 | 2 {
  if (rules.incomplete) return 2;
  const failing = verdicts.some((verdict) => verdict.status === 'fail');
  if (
    verdicts.some((verdict) => verdict.change === 'regression' || verdict.forbidden) ||
    ((!rules.hasBaseline || rules.failOnFail) && failing)
  ) {
    return 1;
  }
  return 0;
}
