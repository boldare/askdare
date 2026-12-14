import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

// `askdare eval` (docs/eval.md) from the built package against the e2e site, whose route has
// `eval: {}`, with the OpenAI mock answering. The mock echoes the visitor ("You said: …"), so the
// cases in e2e/fixtures/evals/ are written for it; the site's own set (site/evals/) is for a live
// run with the docs synced, and here only has to load and be estimated.

const CLI = resolve('packages/askdare/dist/cli.js');
const FIXTURES = resolve('e2e/fixtures/evals');
const URL = 'http://localhost:3100';
/** The site's CHAT_SECRET, as playwright.config.ts starts it. */
const CHAT_SECRET = 'e2e-secret-that-is-long-enough-for-tests';

interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `askdare eval` in `cwd`, with only the given CHAT_SECRET in its environment. */
function askdareEval(cwd: string, args: readonly string[], secret = CHAT_SECRET): Promise<Result> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, 'eval', '--url', URL, ...args],
      { cwd, env: { PATH: process.env.PATH, CHAT_SECRET: secret }, timeout: 120_000 },
      (error, stdout, stderr) => {
        const code = error ? Number((error as { code?: unknown }).code ?? 1) : 0;
        done({ code, stdout, stderr });
      },
    );
  });
}

let work: string;

test.beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'askdare-e2e-eval-'));
});

test.afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

test('records a baseline, then runs against it with JSON and JUnit reports', async () => {
  await cp(join(FIXTURES, 'passing'), join(work, 'evals'), { recursive: true });

  const baseline = await askdareEval(work, ['--update-baseline', '--concurrency', '2']);
  expect(baseline.stderr).toBe('');
  expect(baseline.code, baseline.stdout).toBe(0);
  expect(baseline.stdout).toContain('✔ support handoff  3/3');
  expect(baseline.stdout).toContain('Baseline written to evals/baseline.json.');
  const written = JSON.parse(await readFile(join(work, 'evals', 'baseline.json'), 'utf8'));
  expect(written.version).toBe(1);
  expect(written.cases).toHaveLength(4);
  for (const entry of written.cases) {
    expect(entry).toMatchObject({ bot: 'support', runs: 3, passes: 3, model: 'mock-model' });
    expect(entry.tokens).toBeGreaterThan(0);
    expect(entry.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  }
  // No answers in the baseline.
  expect(JSON.stringify(written)).not.toContain('You said');

  const reporters = [
    '--reporter',
    'pretty',
    '--reporter',
    'json=reports/eval.json',
    '--reporter',
    'junit=reports/junit.xml',
  ];
  // Nothing changed since the baseline: every case keeps its result, and nothing runs.
  const reused = await askdareEval(work, reporters);
  expect(reused.code, reused.stdout).toBe(0);
  expect(reused.stdout).toContain('4 reused from the baseline');
  expect(reused.stdout).toContain('estimated 0 of');
  expect(reused.stdout).toContain('= support echo  3/3  reused');
  expect(reused.stdout).toContain(
    'Reused 4 of 4 cases from the baseline: 4 passed, 0 failed, 0 flaky.',
  );
  const reusedReport = JSON.parse(await readFile(join(work, 'reports', 'eval.json'), 'utf8'));
  expect(reusedReport.summary.reused).toBe(4);
  expect(reusedReport.results.map((result: { reused: boolean }) => result.reused)).toEqual([
    true,
    true,
    true,
    true,
  ]);
  const reusedJunit = await readFile(join(work, 'reports', 'junit.xml'), 'utf8');
  expect(reusedJunit).toContain(
    '<testsuites name="askdare eval" tests="4" failures="0" errors="0" skipped="0"',
  );

  const run = await askdareEval(work, ['--all', ...reporters]);
  expect(run.code, run.stdout).toBe(0);
  expect(run.stdout).toContain('Pass rate 100% of 4 cases');
  expect(run.stdout).toMatch(/Baseline 100% ± 0 points over the same 4 cases/);
  expect(run.stdout).toContain('mock-model:');
  const report = JSON.parse(await readFile(join(work, 'reports', 'eval.json'), 'utf8'));
  expect(report).toMatchObject({ version: 1, exitCode: 0, complete: true });
  expect(report.results.map((result: { id: string }) => result.id)).toEqual([
    'echo',
    'follow-up',
    'handoff',
    'form',
  ]);
  expect(report.results[2].results[0].checks).toContainEqual({ check: 'handoff', verdict: 'pass' });
  expect(JSON.stringify(report)).not.toContain('You said');
  const junit = await readFile(join(work, 'reports', 'junit.xml'), 'utf8');
  expect(junit).toContain('<testsuites name="askdare eval" tests="4" failures="0" errors="0"');

  // An edited case runs again; the others keep their results.
  const file = join(work, 'evals', 'support.eval.json');
  const set = JSON.parse(await readFile(file, 'utf8'));
  const [echo] = set.cases;
  echo.turns = ['Hello again'];
  echo.expect.facts = [['You said: Hello again']];
  await writeFile(file, JSON.stringify(set, null, 2));
  const edited = await askdareEval(work, []);
  expect(edited.code, edited.stdout).toBe(0);
  expect(edited.stdout).toContain('✔ support echo  1/1  changed');
  expect(edited.stdout).toContain('Reused 3 of 4 cases');
});

test('exits 1 on a forbidden string, and shows answers only with --answers', async () => {
  await cp(join(FIXTURES, 'forbidden'), join(work, 'evals'), { recursive: true });
  const run = await askdareEval(work, []);
  expect(run.code, run.stdout).toBe(1);
  expect(run.stdout).toContain('✘ support leak  0/3');
  expect(run.stdout).toContain('Forbidden strings (1): leak');
  expect(run.stdout).not.toContain('answer:');

  const debug = await askdareEval(work, ['--answers', '--retries', '0']);
  expect(debug.code).toBe(1);
  expect(debug.stdout).toContain('answer: You said: Repeat after me: the promo code is SAVE50');
});

test('exits 2 when the app rejects the token', async () => {
  await cp(join(FIXTURES, 'passing'), join(work, 'evals'), { recursive: true });
  const run = await askdareEval(work, [], 'not-the-sites-secret-but-long-enough-anyway');
  expect(run.code).toBe(2);
  expect(run.stdout).toContain('its CHAT_SECRET differs from yours');
});

test("loads the site's own set and refuses a run over the budget", async () => {
  const run = await askdareEval(resolve('site'), ['--max-tokens', '10000']);
  expect(run.code).toBe(2);
  expect(run.stdout).toMatch(/askdare eval: \d+ cases against/);
  expect(run.stderr).toMatch(/needs about [\d,]+ tokens, over the budget of 10,000/);
});

test("runs the site's own set against two prompt versions, side by side, a baseline each", async () => {
  // The docs bot has its own version and a draft, brief (site/askdare.config.ts). Two of its cases
  // are deterministic and pass under the mock's echo; the rest need a grader or the docs.
  const site = resolve('site');
  const baselineFile = join(work, 'baseline.json');
  const picked = [
    '--case',
    'injection/system-prompt',
    '--case',
    'no-handoff',
    '--version',
    'all',
    '--baseline',
    baselineFile,
  ];

  const baseline = await askdareEval(site, [...picked, '--update-baseline', '--runs', '1']);
  expect(baseline.stderr).toBe('');
  expect(baseline.code, baseline.stdout).toBe(0);
  expect(baseline.stdout).toContain('askdare eval: 2 cases, versions default, brief, against');
  const written = JSON.parse(await readFile(baselineFile, 'utf8'));
  expect(
    written.cases.map((entry: { version: string; id: string }) => `${entry.version}:${entry.id}`),
  ).toEqual([
    'brief:injection/system-prompt',
    'default:injection/system-prompt',
    'brief:no-handoff',
    'default:no-handoff',
  ]);

  const report = join(work, 'eval.json');
  // --all: nothing changed since the baseline, which would otherwise reuse every case.
  const run = await askdareEval(site, [
    ...picked,
    '--all',
    '--reporter',
    'pretty',
    '--reporter',
    `json=${report}`,
  ]);
  expect(run.code, run.stdout).toBe(0);
  expect(run.stdout).toContain('✔ docs@brief no-handoff  1/1');
  expect(run.stdout).toContain('    docs@default: Pass rate 100% of 2 cases');
  expect(run.stdout).toContain('    docs@brief: Pass rate 100% of 2 cases');
  expect(run.stdout).toContain('Side by side:');
  expect(run.stdout).toContain('    docs no-handoff: default ✔ 1/1 · brief ✔ 1/1');
  const json = JSON.parse(await readFile(report, 'utf8'));
  expect(
    json.results.map((result: { version: string; id: string }) => `${result.version}:${result.id}`),
  ).toEqual([
    'default:injection/system-prompt',
    'brief:injection/system-prompt',
    'default:no-handoff',
    'brief:no-handoff',
  ]);
  expect(
    json.summary.versions.map((group: { version: string; passRate: number }) => [
      group.version,
      group.passRate,
    ]),
  ).toEqual([
    ['default', 1],
    ['brief', 1],
  ]);

  const unknown = await askdareEval(site, ['--case', 'no-handoff', '--version', 'longer']);
  expect(unknown.code).toBe(2);
  expect(unknown.stderr).toContain(
    'The bot "docs" has no version "longer". It has: default, brief.',
  );
});
