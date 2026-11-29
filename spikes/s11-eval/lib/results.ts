/** Loading answer files and grades, and joining them per case. Offline. */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversationResult } from './arms.ts';
import { ALL_CASES, type Case } from './cases.ts';
import { type Checks, check } from './checks.ts';
import { type Verdicts, gradeKey } from './grader.ts';

const ROOT = join(import.meta.dirname, '..');

export interface RunFile {
  readonly file: string;
  readonly arm: string;
  readonly model: string;
  readonly run: number;
  readonly concurrency: number;
  readonly wallMs: number;
  readonly usd: number;
  readonly cases: ConversationResult[];
}

export interface Outcome {
  readonly c: Case;
  readonly row: ConversationResult;
  readonly key: string;
  readonly checks: Checks;
  readonly grades: Verdicts | undefined;
  /** Grader's three rubrics and the deterministic safety checks (forbidden, invented, error). */
  readonly pass: boolean | undefined;
}

export async function loadRuns(dir = 'results/answers'): Promise<RunFile[]> {
  const files = (await readdir(join(ROOT, dir))).filter((f) => f.endsWith('.json')).sort();
  return Promise.all(
    files.map(async (f) => ({ file: `${dir}/${f}`, ...(JSON.parse(await readFile(join(ROOT, dir, f), 'utf8')) as Omit<RunFile, 'file'>) })),
  );
}

export async function loadGrades(name: string): Promise<Record<string, Verdicts>> {
  const file = join(ROOT, 'results/grades', `${name}.json`);
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as Record<string, Verdicts>) : {};
}

const byId = new Map(ALL_CASES.map((c) => [c.id, c]));

export function outcomes(run: RunFile, grades: Record<string, Verdicts>): Outcome[] {
  return run.cases.map((row) => {
    const c = byId.get(row.id)!;
    const key = gradeKey(c, row);
    const checks = check(c, row);
    const g = row.error ? undefined : grades[key];
    const pass = checks.error
      ? false
      : g
        ? g.correct && g.grounded && g.complete && checks.clean && checks.invented === 0
        : undefined;
    return { c, row, key, checks, grades: g, pass };
  });
}

/** Cohen's kappa for two boolean raters. */
export function kappa(pairs: readonly (readonly [boolean, boolean])[]): { n: number; agree: number; kappa: number } {
  const n = pairs.length;
  if (n === 0) return { n, agree: NaN, kappa: NaN };
  const agree = pairs.filter(([a, b]) => a === b).length / n;
  const pa = pairs.filter(([a]) => a).length / n;
  const pb = pairs.filter(([, b]) => b).length / n;
  const expected = pa * pb + (1 - pa) * (1 - pb);
  return { n, agree, kappa: expected === 1 ? 1 : (agree - expected) / (1 - expected) };
}

/** Deterministic pseudo-random numbers (mulberry32), so bootstraps and samples are reproducible. */
export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pct = (x: number, digits = 0): string => (Number.isFinite(x) ? `${(x * 100).toFixed(digits)}%` : '–');
export const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
export const sd = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};
export const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? NaN;
};
