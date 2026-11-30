import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  type EvalCase,
  type EvalExpect,
  evalFileSchema,
  GRADED_CHECKS,
  issuePath,
} from '../eval/format';

/*
 * `askdare eval` reads the app's case files (ADR-0035, decision 2): `*.eval.json` under `--dir`,
 * validated with the schema the server and the published JSON Schema share.
 */

/** A case file that can't run: an invalid file, a draft case or an ID used twice. Exit 2. */
export class EvalCasesError extends Error {}

/** One case, resolved against its file: the bot and language it runs with, and its hash. */
export interface LoadedCase {
  /** The file, relative to the working folder, with forward slashes. */
  readonly file: string;
  readonly bot: string;
  readonly language: string;
  readonly case: EvalCase;
  /** What the case asks and checks, hashed: a baseline for another hash isn't compared. */
  readonly hash: string;
  /** Whether the case has a check a grader model judges. */
  readonly graded: boolean;
}

/** Which cases to run: every given filter must match (`--bot`, `--case`, `--tag`). */
export interface CaseFilter {
  readonly bots?: readonly string[] | undefined;
  /** Case IDs; one ending in `*` matches the IDs that start with the rest (`pricing/*`). */
  readonly cases?: readonly string[] | undefined;
  readonly tags?: readonly string[] | undefined;
}

/** JSON with its keys sorted, so the hash doesn't move when a file is reformatted. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * A case's hash: its bot, language, turns and expectations. Notes and tags don't change what runs
 * or what passes, so editing them keeps the baseline.
 */
export function hashCase(bot: string, language: string, testCase: EvalCase): string {
  const what = canonical({ bot, language, turns: testCase.turns, expect: testCase.expect });
  return createHash('sha256').update(what).digest('hex').slice(0, 16);
}

/** Whether a case has a check only a grader model can judge. */
export function hasGradedChecks(expect: EvalExpect): boolean {
  return GRADED_CHECKS.some((check) => expect[check] !== undefined);
}

const shownPath = (root: string, file: string): string => relative(root, file).split(sep).join('/');

/** The case files under `dir`, in a stable order: `*.eval.json`, in subfolders too. */
async function caseFiles(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    throw new EvalCasesError(`No case folder at ${dir}. Pass --dir, or add evals/*.eval.json.`);
  }
  return entries
    .filter((entry) => entry.endsWith('.eval.json'))
    .map((entry) => join(dir, entry))
    .sort();
}

/**
 * Reads and checks every case file under `dir`. Refuses an invalid file with its path and the
 * failing field, a case ID used twice, and any draft case: removing `"draft"` is a person's
 * statement that they reviewed it (ADR-0035, decision 2).
 */
export async function loadCases(root: string, dir: string): Promise<LoadedCase[]> {
  const files = await caseFiles(dir);
  if (files.length === 0) {
    throw new EvalCasesError(`No *.eval.json files in ${shownPath(root, dir) || '.'}.`);
  }
  const loaded: LoadedCase[] = [];
  const seen = new Map<string, string>();
  for (const path of files) {
    const file = shownPath(root, path);
    let json: unknown;
    try {
      json = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      throw new EvalCasesError(`${file}: not valid JSON (${(error as Error).message}).`);
    }
    const parsed = evalFileSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new EvalCasesError(
        `${file}: ${issue ? `${issuePath(issue.path) || '(file)'}: ${issue.message}` : 'invalid'}`,
      );
    }
    for (const testCase of parsed.data.cases) {
      if (testCase.draft) {
        throw new EvalCasesError(
          `${file}: the case "${testCase.id}" is a draft. Review it, write its "expect", and remove "draft": true.`,
        );
      }
      const other = seen.get(testCase.id);
      if (other !== undefined) {
        throw new EvalCasesError(`The case ID "${testCase.id}" is in ${other} and in ${file}.`);
      }
      seen.set(testCase.id, file);
      const bot = testCase.bot ?? parsed.data.bot;
      const language = testCase.language ?? parsed.data.language;
      loaded.push({
        file,
        bot,
        language,
        case: testCase,
        hash: hashCase(bot, language, testCase),
        graded: hasGradedChecks(testCase.expect),
      });
    }
  }
  return loaded;
}

const matchesId = (id: string, pattern: string): boolean =>
  pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : id === pattern;

/** The cases the filters pick; each filter given must match. */
export function selectCases(
  cases: readonly LoadedCase[],
  filter: CaseFilter,
): readonly LoadedCase[] {
  return cases.filter(
    (item) =>
      (!filter.bots?.length || filter.bots.includes(item.bot)) &&
      (!filter.cases?.length || filter.cases.some((pattern) => matchesId(item.case.id, pattern))) &&
      (!filter.tags?.length || filter.tags.some((tag) => item.case.tags?.includes(tag))),
  );
}
