import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { VERSION_NAME } from '../bot/versions';
import { FINGERPRINT } from '../protocol/eval';
import type { LoadedCase } from './eval-cases';
import { type CaseOutcome, gradedPassed, runTokens } from './eval-compare';
import type { VersionedCase } from './eval-versions';

/*
 * The baseline, version 1 (ADR-0035, decision 4): committed next to the cases, written only by
 * `--update-baseline` after a complete run without errors. Per bot and case it keeps the runs and
 * passes, the failing checks, the case's hash, the app's fingerprint the runs were recorded
 * against (0.9-e1), the model, the grader prompt's version and the tokens per run. Never answers.
 * Entries are a flat list keyed by bot, prompt version (ADR-0039) and case: a baseline recorded
 * for one version is never compared with a run of another. A case whose hash and fingerprint
 * match its entry isn't run again, and its entry stays as it was.
 */

export const BASELINE_VERSION: 1 = 1;

/** One case in the baseline. */
export interface BaselineCase {
  readonly bot: string;
  /** The prompt version the runs ran (ADR-0039). */
  readonly version: string;
  readonly id: string;
  /** The case's hash when it was recorded: another hash means the case changed. */
  readonly hash: string;
  /**
   * The app's fingerprint of the bot, version and language the runs were recorded against:
   * another one means the bot changed. Absent when the app sent none.
   */
  readonly fingerprint?: string | undefined;
  readonly runs: number;
  readonly passes: number;
  /** The checks that failed in any run, by name. */
  readonly failing: readonly string[];
  /** The model that answered. */
  readonly model: string;
  /** The grader prompt's version, when a grader judged the case. */
  readonly grader?: number | undefined;
  /** Runs in which every graded check was judged, and how many of those passed them all. */
  readonly graded?: { readonly runs: number; readonly passes: number } | undefined;
  /** Input and output tokens per run, the grader's included, averaged: the budget's estimate. */
  readonly tokens: number;
}

export interface Baseline {
  readonly version: 1;
  readonly cases: readonly BaselineCase[];
}

/** A baseline file that can't be read. Exit 2. */
export class BaselineError extends Error {}

const count = z.number().int().min(0);

const baselineCaseSchema: z.ZodType<BaselineCase> = z
  .object({
    bot: z.string().min(1).max(64),
    version: z.string().regex(VERSION_NAME),
    id: z.string().min(1).max(128),
    hash: z.string().regex(/^[0-9a-f]{16}$/),
    fingerprint: z.string().regex(FINGERPRINT).optional(),
    // A baseline entry measured something: a case that never ran isn't written.
    runs: z.number().int().min(1),
    passes: count,
    failing: z.array(z.string().max(64)).max(32),
    model: z.string().max(200),
    grader: z.number().int().min(1).optional(),
    graded: z.object({ runs: count, passes: count }).optional(),
    tokens: count,
  })
  .refine((entry) => entry.passes <= entry.runs, { message: 'passes exceeds runs' });

const baselineSchema: z.ZodType<Baseline> = z.object({
  version: z.literal(BASELINE_VERSION),
  cases: z.array(baselineCaseSchema).max(100_000),
});

/** The key a case's baseline entry is found by: its bot, prompt version and ID. */
export function baselineKey(
  item: Pick<BaselineCase, 'bot' | 'version'> & { readonly id: string },
): string {
  return `${item.bot}\u0000${item.version}\u0000${item.id}`;
}

/** A run item's key: its case, with the version it runs. */
export const itemKey = (item: VersionedCase): string =>
  baselineKey({ bot: item.bot, version: item.version, id: item.case.id });

/** Each entry by its key. */
export function indexBaseline(baseline: Baseline | undefined): ReadonlyMap<string, BaselineCase> {
  return new Map(baseline?.cases.map((entry) => [baselineKey(entry), entry]));
}

/** The baseline at `path`; undefined when there is none yet. */
export async function readBaseline(path: string, shown: string): Promise<Baseline | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined;
    throw new BaselineError(`Could not read ${shown}: ${(error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BaselineError(
      `${shown} is not valid JSON. Restore it, or rebuild it with --update-baseline.`,
    );
  }
  const parsed = baselineSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.map(String).join('.') || '(file)';
    throw new BaselineError(
      `${shown} is not an askdare baseline (${where}: ${issue?.message ?? 'invalid'}). Restore it, or rebuild it with --update-baseline.`,
    );
  }
  return parsed.data;
}

/** One case's entry from its runs. */
export function baselineEntry(outcome: CaseOutcome): BaselineCase {
  const { runs } = outcome;
  const failing = new Set<string>();
  for (const run of runs) {
    for (const check of run.checks) if (check.verdict === 'fail') failing.add(check.check);
  }
  const graded = runs.map(gradedPassed).filter((verdict) => verdict !== undefined);
  const grader = runs.find((run) => run.grader !== undefined)?.grader;
  const tokens = runs.reduce((sum, run) => sum + runTokens(run), 0);
  const { fingerprint } = outcome.case;
  return {
    bot: outcome.case.bot,
    version: outcome.case.version,
    id: outcome.case.case.id,
    hash: outcome.case.hash,
    ...(fingerprint !== undefined && FINGERPRINT.test(fingerprint) ? { fingerprint } : {}),
    runs: runs.length,
    passes: runs.filter((run) => run.passed).length,
    failing: [...failing].sort(),
    model: runs.at(-1)?.model ?? '',
    ...(grader === undefined ? {} : { grader }),
    ...(graded.length === 0
      ? {}
      : { graded: { runs: graded.length, passes: graded.filter(Boolean).length } }),
    tokens: runs.length === 0 ? 0 : Math.round(tokens / runs.length),
  };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The new baseline: this run's cases replace their entries for the versions they ran; entries of
 * cases or versions left out by a filter stay, and entries of cases no longer in the folder, or of
 * versions the app's bot no longer has, go. `versions` is each bot's versions as the app listed
 * them; a bot it didn't list keeps its entries.
 */
export function updateBaseline(
  previous: Baseline | undefined,
  outcomes: readonly CaseOutcome[],
  existing: readonly LoadedCase[],
  versions: ReadonlyMap<string, readonly string[]>,
): Baseline {
  const entries = new Map(indexBaseline(previous));
  for (const outcome of outcomes) entries.set(itemKey(outcome.case), baselineEntry(outcome));
  const present = new Set(existing.map((item) => `${item.bot}\u0000${item.case.id}`));
  const cases = [...entries.values()]
    .filter(
      (entry) =>
        present.has(`${entry.bot}\u0000${entry.id}`) &&
        (versions.get(entry.bot)?.includes(entry.version) ?? true),
    )
    .sort((a, b) => compare(a.bot, b.bot) || compare(a.id, b.id) || compare(a.version, b.version));
  return { version: BASELINE_VERSION, cases };
}

/** Writes the baseline in one step: a run cut short never leaves half a file. */
export async function writeBaseline(path: string, baseline: Baseline): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(baseline, null, 2)}\n`);
  await rename(temporary, path);
}
