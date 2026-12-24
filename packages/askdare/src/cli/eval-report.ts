import type { EvalCheckVerdict } from '../protocol/eval';
import type { ChatTokenUsage } from '../server/usage-report';
import {
  type CaseVerdict,
  type EvalRun,
  type EvalSummary,
  outsideBand,
  summarizeVersions,
} from './eval-compare';

/*
 * The reporters of `askdare eval` (ADR-0035, decision 4): `pretty` for people, JUnit and a
 * versioned JSON report for CI. Reports hold case IDs, verdicts, the grader's reasons, citations'
 * titles and paths, tool names and usage; answers only with `--answers` (decision 5). Every
 * result names its prompt version (ADR-0039); with `--version`, versions are reported side by side.
 */

export const REPORT_VERSION: 1 = 1;

/** What every reporter is given about the run as a whole. */
export interface RunInfo {
  /** The CLI's version. */
  readonly askdare: string;
  readonly startedAt: Date;
  /** `candidate`: one run and re-runs of failing cases; `baseline`: `--runs` each, written. */
  readonly mode: 'candidate' | 'baseline';
  /** The baseline file, as shown, and whether it was read. */
  readonly baseline: { readonly path: string; readonly present: boolean };
  readonly budget: {
    readonly maxTokens: number;
    readonly estimate: number;
    readonly spent: number;
  };
  /** Why the run stopped early or couldn't finish. */
  readonly stopped: string | undefined;
  readonly exitCode: 0 | 1 | 2;
  /** Include answers (`--answers`). */
  readonly answers: boolean;
  /** `--version` was given: name the version of each case, and compare versions side by side. */
  readonly versions: boolean;
}

const MARK = { pass: '✔', fail: '✘', flaky: '~', error: '!', skipped: '-' } as const;

/** A case's mark: `=` for one reported from the baseline. */
const mark = (verdict: CaseVerdict): string => (verdict.reused ? '=' : MARK[verdict.status]);

const percent = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;
const points = (rate: number): string => `${Math.round(rate * 1000) / 10}`;
const number = (value: number): string => value.toLocaleString('en-US');

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The run to explain a case by: the last that failed, else the last. */
function shownRun(verdict: CaseVerdict): EvalRun | undefined {
  const { runs } = verdict.outcome;
  return runs.findLast((run) => !run.passed) ?? runs.at(-1);
}

const describe = (check: EvalCheckVerdict): string =>
  `${check.check}${check.verdict === 'not_graded' ? ' (not graded)' : ''}${check.reason ? `: ${check.reason}` : ''}`;

/** Who ran a case: the bot, and its version with `--version` (`support@shorter`). */
const runBy = (verdict: CaseVerdict, versions: boolean): string => {
  const { bot, version } = verdict.outcome.case;
  return versions ? `${bot}@${version}` : bot;
};

/** A case's runs and its changes, as `1/3  flaky, graded: fix`, or `3/3  reused`. */
function runsAndNotes(verdict: CaseVerdict): string {
  const notes = [
    verdict.reused ? 'reused' : undefined,
    verdict.change,
    verdict.status === 'flaky' ? 'flaky' : undefined,
    verdict.graded ? `graded: ${verdict.graded}` : undefined,
  ].filter(Boolean);
  const runs =
    verdict.status === 'skipped'
      ? 'not run'
      : verdict.runs === 0
        ? 'no run finished'
        : `${verdict.passes}/${verdict.runs}`;
  return `${runs}${notes.length ? `  ${notes.join(', ')}` : ''}`;
}

/**
 * A case's lines: its mark, runs and change, the failing checks and warnings, the answer. A reused
 * case has the baseline's failing checks, by name.
 */
export function prettyCase(verdict: CaseVerdict, answers: boolean, versions = false): string[] {
  const item = verdict.outcome.case;
  const lines = [
    `  ${mark(verdict)} ${runBy(verdict, versions)} ${item.case.id}  ${runsAndNotes(verdict)}`,
  ];
  const failing = verdict.reused ? (verdict.baseline?.failing ?? []) : [];
  if (failing.length > 0) lines.push(`      failing in the baseline: ${failing.join(', ')}`);
  if (verdict.outcome.error) lines.push(`      error: ${verdict.outcome.error}`);
  const run = shownRun(verdict);
  if (run) {
    for (const check of run.checks) {
      if (check.verdict === 'fail') lines.push(`      ${describe(check)}`);
    }
    for (const warning of run.warnings) lines.push(`      ! ${describe(warning)}`);
    if (answers && run.answer !== undefined) {
      lines.push(`      answer: ${run.answer.replace(/\s*\n\s*/g, ' ⏎ ')}`);
    }
  }
  return lines;
}

/**
 * Case IDs, each with its version when versions are shown, and marked when reported from the
 * baseline: `pricing/team (shorter) (reused)`.
 */
const ids = (verdicts: readonly CaseVerdict[], versions: boolean): string =>
  verdicts
    .map(({ outcome, reused }) => {
      const id = versions
        ? `${outcome.case.case.id} (${outcome.case.version})`
        : outcome.case.case.id;
      return reused ? `${id} (reused)` : id;
    })
    .join(', ');

function tokenLine(model: string, usage: ChatTokenUsage): string {
  const cached = usage.cachedInputTokens ? ` (${number(usage.cachedInputTokens)} cached)` : '';
  return `    ${model}: ${number(usage.inputTokens)} in${cached}, ${number(usage.outputTokens)} out`;
}

/**
 * The pass rate of the first runs, then the baseline's over the same cases with its noise band.
 * Both leave reused cases out: they didn't run.
 */
function rateLines(summary: EvalSummary, lead: string): string[] {
  const lines: string[] = [];
  const ran = summary.cases - summary.skipped - summary.errors - summary.reused;
  if (summary.passRate !== undefined) {
    lines.push(
      `${lead}Pass rate ${percent(summary.passRate)} of ${ran} cases (first runs): ${summary.passed} passed, ${summary.failed} failed, ${summary.flaky} flaky.`,
    );
  }
  const baseline = summary.baseline;
  if (baseline) {
    const band = baseline.band === undefined ? '' : ` ± ${points(baseline.band)} points`;
    const moved = outsideBand(summary);
    const verdict =
      moved === undefined ? '' : moved ? ': outside the noise band' : ': within the noise band';
    lines.push(
      `${' '.repeat(lead.length)}Baseline ${percent(baseline.passRate)}${band} over the same ${baseline.cases} cases; now ${percent(baseline.candidate)}${verdict}.`,
    );
  }
  return lines;
}

/**
 * The cases a bot ran in several versions, a line each with every version's runs next to each
 * other (ADR-0039): `support pricing/team: v1 ✔ 1/1 · shorter ✘ 0/1  regression`.
 */
function sideBySide(verdicts: readonly CaseVerdict[]): string[] {
  const rows = new Map<string, CaseVerdict[]>();
  for (const verdict of verdicts) {
    const { bot, case: testCase } = verdict.outcome.case;
    const key = `${bot}\u0000${testCase.id}`;
    const row = rows.get(key) ?? [];
    rows.set(key, row);
    row.push(verdict);
  }
  const lines: string[] = [];
  for (const row of rows.values()) {
    const first = row[0]?.outcome.case;
    if (!first || row.length < 2) continue;
    const cells = row.map(
      (verdict) => `${verdict.outcome.case.version} ${mark(verdict)} ${runsAndNotes(verdict)}`,
    );
    lines.push(`    ${first.bot} ${first.case.id}: ${cells.join(' · ')}`);
  }
  return lines.length === 0 ? [] : ['  Side by side:', ...lines];
}

/** The summary: pass rates with the noise band, changes against the baseline, tokens and time. */
export function prettySummary(
  verdicts: readonly CaseVerdict[],
  summary: EvalSummary,
  info: RunInfo,
): string[] {
  const lines = ['', 'Summary'];
  const versions = info.versions ? summarizeVersions(verdicts, summary.durationMs) : [];
  if (versions.length > 1) {
    // Each version against its own baseline: one rate over several would compare nothing.
    lines.push('  Versions:');
    for (const group of versions) {
      lines.push(...rateLines(group.summary, `    ${group.bot}@${group.version}: `));
    }
  } else {
    lines.push(...rateLines(summary, '  '));
  }
  if (summary.reused > 0) {
    const reused = verdicts.filter((verdict) => verdict.reused);
    const count = (status: CaseVerdict['status']) =>
      reused.filter((verdict) => verdict.status === status).length;
    lines.push(
      `  Reused ${summary.reused} of ${summary.cases} cases from the baseline: ${count('pass')} passed, ${count('fail')} failed, ${count('flaky')} flaky. --all runs every case.`,
    );
  }
  const tags = Object.entries(summary.tags).sort(([a], [b]) => (a < b ? -1 : 1));
  if (tags.length > 0) {
    lines.push(
      `  Tags: ${tags.map(([tag, rates]) => `${tag} ${percent(rates.passed / rates.cases)} (${rates.cases})`).join(', ')}`,
    );
  }
  const groups: [string, readonly CaseVerdict[]][] = [
    ['Regressions', verdicts.filter((verdict) => verdict.change === 'regression')],
    ['Fixes', verdicts.filter((verdict) => verdict.change === 'fix')],
    ['Forbidden strings', verdicts.filter((verdict) => verdict.forbidden)],
    ['New', verdicts.filter((verdict) => verdict.change === 'new')],
    ['Changed', verdicts.filter((verdict) => verdict.change === 'changed')],
    ['Flaky', verdicts.filter((verdict) => verdict.status === 'flaky')],
    ['Failing', verdicts.filter((verdict) => verdict.status === 'fail')],
    ['Errors', verdicts.filter((verdict) => verdict.status === 'error')],
    ['Not run', verdicts.filter((verdict) => verdict.status === 'skipped')],
  ];
  for (const [title, group] of groups) {
    if (group.length > 0) lines.push(`  ${title} (${group.length}): ${ids(group, info.versions)}`);
  }
  lines.push(...sideBySide(verdicts));
  const graded = verdicts.filter((verdict) => verdict.graded !== undefined);
  if (graded.length > 0) {
    lines.push(
      `  Graded checks (they inform, never fail the run): ${graded.map((verdict) => `${ids([verdict], info.versions)} ${verdict.graded}`).join(', ')}`,
    );
  }
  const models = Object.entries(summary.tokens);
  if (models.length > 0) {
    lines.push('  Tokens:');
    for (const [model, usage] of models) lines.push(tokenLine(model, usage));
  }
  lines.push(
    `  Budget: ${number(info.budget.spent)} of ${number(info.budget.maxTokens)} tokens (estimated ${number(info.budget.estimate)}).`,
  );
  lines.push(`  Time: ${duration(summary.durationMs)}.`);
  if (info.mode === 'baseline') {
    lines.push(
      info.exitCode === 2
        ? `  Baseline not written: the run didn't finish.`
        : `  Baseline written to ${info.baseline.path}.`,
    );
  } else if (!info.baseline.present) {
    lines.push(
      `  No baseline at ${info.baseline.path}: any case that fails every run fails the run. Record one with --update-baseline.`,
    );
  }
  if (info.stopped) lines.push('', `Stopped: ${info.stopped}`);
  return lines;
}

/** The JSON report, version 1. */
export function jsonReport(
  verdicts: readonly CaseVerdict[],
  summary: EvalSummary,
  info: RunInfo,
): unknown {
  const rates = (rated: EvalSummary) => ({
    cases: rated.cases,
    passed: rated.passed,
    failed: rated.failed,
    flaky: rated.flaky,
    errors: rated.errors,
    skipped: rated.skipped,
    reused: rated.reused,
    passRate: rated.passRate ?? null,
    baseline: rated.baseline ? { ...rated.baseline, band: rated.baseline.band ?? null } : null,
    outsideBand: outsideBand(rated) ?? null,
  });
  return {
    version: REPORT_VERSION,
    askdare: info.askdare,
    startedAt: info.startedAt.toISOString(),
    durationMs: summary.durationMs,
    mode: info.mode,
    exitCode: info.exitCode,
    complete: info.exitCode !== 2,
    ...(info.stopped ? { stopped: info.stopped } : {}),
    baseline: info.baseline,
    budget: info.budget,
    summary: {
      ...rates(summary),
      tags: summary.tags,
      tokens: summary.tokens,
      // Each bot's prompt version against its own baseline entries, side by side (ADR-0039).
      versions: summarizeVersions(verdicts, summary.durationMs).map((group) => ({
        bot: group.bot,
        version: group.version,
        ...rates(group.summary),
      })),
    },
    results: verdicts.map((verdict) => ({
      bot: verdict.outcome.case.bot,
      version: verdict.outcome.case.version,
      id: verdict.outcome.case.case.id,
      file: verdict.outcome.case.file,
      language: verdict.outcome.case.language,
      tags: verdict.outcome.case.case.tags ?? [],
      hash: verdict.outcome.case.hash,
      // The app's value for the case's bot, version and language, or null when it sent none.
      fingerprint: verdict.outcome.case.fingerprint ?? null,
      // Reported from the baseline, not run: its `results` are empty.
      reused: verdict.reused,
      status: verdict.status,
      runs: verdict.runs,
      passes: verdict.passes,
      change: verdict.change ?? null,
      graded: verdict.graded ?? null,
      forbidden: verdict.forbidden,
      baseline: verdict.baseline
        ? { runs: verdict.baseline.runs, passes: verdict.baseline.passes }
        : null,
      ...(verdict.outcome.error ? { error: verdict.outcome.error } : {}),
      results: verdict.outcome.runs.map((run) => ({
        passed: run.passed,
        outcome: run.outcome,
        ...(run.finishReason ? { finishReason: run.finishReason } : {}),
        turns: run.turns,
        checks: run.checks,
        warnings: run.warnings,
        citations: run.citations,
        tools: run.tools,
        usage: run.usage,
        model: run.model,
        ...(run.grading ? { grading: run.grading } : {}),
        durationMs: run.durationMs,
        ...(run.grader === undefined ? {} : { grader: run.grader }),
        ...(info.answers && run.answer !== undefined ? { answer: run.answer } : {}),
      })),
    })),
  };
}

/** Text in XML: the five entities escaped, and characters XML 1.0 can't hold dropped. */
function xml(text: string): string {
  return [...text]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return (
        code === 0x9 ||
        code === 0xa ||
        code === 0xd ||
        (code >= 0x20 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        code >= 0x10000
      );
    })
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/**
 * JUnit XML: a suite per bot (per bot and version with `--version`, as `support@shorter`), a test
 * case per case, its failing checks as the failure. A reused case is never skipped: it passes or
 * fails as its baseline did, with the baseline's failing checks.
 */
export function junitReport(
  verdicts: readonly CaseVerdict[],
  summary: EvalSummary,
  versions = false,
): string {
  const suites = [...new Set(verdicts.map((verdict) => runBy(verdict, versions)))];
  const failed = (verdict: CaseVerdict) => verdict.status === 'fail';
  const errored = (verdict: CaseVerdict) => verdict.status === 'error';
  const skipped = (verdict: CaseVerdict) => verdict.status === 'skipped';
  const time = (verdict: CaseVerdict) =>
    verdict.outcome.runs.reduce((sum, run) => sum + run.durationMs, 0);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="askdare eval" tests="${verdicts.length}" failures="${verdicts.filter(failed).length}" errors="${verdicts.filter(errored).length}" skipped="${verdicts.filter(skipped).length}" time="${seconds(summary.durationMs)}">`,
  ];
  for (const bot of suites) {
    const own = verdicts.filter((verdict) => runBy(verdict, versions) === bot);
    lines.push(
      `  <testsuite name="${xml(bot)}" tests="${own.length}" failures="${own.filter(failed).length}" errors="${own.filter(errored).length}" skipped="${own.filter(skipped).length}" time="${seconds(own.reduce((sum, verdict) => sum + time(verdict), 0))}">`,
    );
    for (const verdict of own) {
      const item = verdict.outcome.case;
      const open = `    <testcase classname="${xml(bot)}" name="${xml(item.case.id)}" file="${xml(item.file)}" time="${seconds(time(verdict))}"`;
      const run = shownRun(verdict);
      const failing = run?.checks.filter((check) => check.verdict === 'fail') ?? [];
      const notes = [
        `${verdict.passes} of ${verdict.runs} runs passed`,
        verdict.change,
        verdict.status === 'flaky' ? 'flaky' : undefined,
        ...(run?.warnings.map((warning) => `warning: ${describe(warning)}`) ?? []),
      ].filter(Boolean);
      const body: string[] = [];
      if (verdict.reused) {
        const ran = `reused from the baseline: ${verdict.passes} of ${verdict.runs} runs passed`;
        body.push(
          failed(verdict)
            ? `      <failure message="${xml(verdict.baseline?.failing.join(', ') || 'failed')}" type="fail">${xml(ran)}</failure>`
            : `      <system-out>${xml(ran)}</system-out>`,
        );
        lines.push(`${open}>`, ...body, '    </testcase>');
        continue;
      }
      if (failed(verdict)) {
        body.push(
          `      <failure message="${xml(failing.map((check) => check.check).join(', ') || 'failed')}" type="${verdict.change ?? 'fail'}">${xml(failing.map(describe).join('\n'))}</failure>`,
        );
      } else if (errored(verdict)) {
        body.push(`      <error message="${xml(verdict.outcome.error ?? 'error')}"/>`);
      } else if (skipped(verdict)) {
        body.push('      <skipped message="not run: the run stopped first"/>');
      }
      if (verdict.runs > 0) body.push(`      <system-out>${xml(notes.join('\n'))}</system-out>`);
      lines.push(body.length === 0 ? `${open}/>` : `${open}>`, ...body);
      if (body.length > 0) lines.push('    </testcase>');
    }
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
}
