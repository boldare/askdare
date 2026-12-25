import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { isBasePath } from '../base-path';
import type { EvalCase } from '../eval/format';
import {
  EVAL_PROTOCOL,
  type EvalFingerprint,
  type EvalRequest,
  type EvalVersionsRequest,
  evalResultSchema,
  evalVersionsResultSchema,
  FLEX_UNAVAILABLE,
  OUT_OF_CREDIT,
} from '../protocol/eval';
import { createTokenService, type TokenService } from '../security/tokens';
import { isLocal } from './doctor';
import {
  type Baseline,
  type BaselineCase,
  BaselineError,
  indexBaseline,
  itemKey,
  readBaseline,
  updateBaseline,
  writeBaseline,
} from './eval-baseline';
import { DEFAULT_MAX_TOKENS, estimateTokens, type TokenEstimate } from './eval-budget';
import { EvalCasesError, type LoadedCase, loadCases, selectCases } from './eval-cases';
import {
  type CaseOutcome,
  type CaseVerdict,
  type EvalRun,
  exitCode,
  judgeCase,
  reuseCase,
  runTokens,
  summarize,
} from './eval-compare';
import { jsonReport, junitReport, prettyCase, prettySummary, type RunInfo } from './eval-report';
import { reusable } from './eval-reuse';
import {
  EvalVersionsError,
  parseVersions,
  type VersionedCase,
  withVersions,
} from './eval-versions';
import { readEnv } from './project';
import { UsageError } from './usage';

export const EVAL_USAGE = `Usage: npx @boldare/askdare eval [options]

Runs the app's test cases (evals/*.eval.json) against the running app, compares
them with the committed baseline, and exits 0, 1 (a regression, a forbidden
string, or without a baseline a case that fails every run) or 2 (the run
couldn't run or finish). The app needs createChatHandler({ eval: {} }).

The app:
  --url <url>           Where the app runs (default: http://localhost:3000)
  --base-path <p>       Path of the askdare route (default: /api/chat)
  --env-file <path>     Read CHAT_SECRET from this file
                        (default: .env.local and .env, then the shell)

Which cases:
  --dir <folder>        Where the case files are (default: evals)
  --bot <id>            Only this bot's cases (repeatable)
  --case <id>           Only this case; pricing/* for every ID that starts so
                        (repeatable)
  --tag <tag>           Only cases with this tag (repeatable)
  --version <name>      Run the cases against this prompt version of the bot
                        (repeatable, or all for every version); versions are
                        reported side by side, each against its own baseline
                        (default: the bot's own version)

Running:
  --concurrency <n>     Cases at once, 1 to 8 (default: 4)
  --retries <n>         Re-runs of a failing case, 0 to 5 (default: 2)
  --max-tokens <n>      The run's budget in tokens (default: 1,000,000)
  --all                 Run every case, also those whose baseline result would
                        be reused
  --baseline <file>     The baseline (default: <dir>/baseline.json)
  --update-baseline     Run each case whose case or fingerprint changed --runs
                        times and write the baseline (every case with --all)
  --runs <n>            Runs per case for the baseline, 1 to 10 (default: 3)

Reports:
  --reporter <r>        pretty (default), junit=<file> or json=<file>;
                        repeatable, they combine
  --fail-on fail        Exit 1 on a case that fails every run, even with a
                        baseline
  --answers             Show the bot's answers, for debugging on your machine.
                        Never in CI: an answer can hold data a tool read.
  -h, --help            Show this help

Docs: https://askdare.vercel.app/docs/eval
`;

/** What `askdare eval` needs from its surroundings; tests replace them. */
export interface EvalDependencies {
  readonly root?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly shell?: NodeJS.ProcessEnv | undefined;
  readonly print?: ((line: string) => void) | undefined;
  readonly printError?: ((line: string) => void) | undefined;
  /** Waits between retries; ends early when `signal` aborts. */
  readonly sleep?: ((ms: number, signal: AbortSignal | undefined) => Promise<void>) | undefined;
  /** Aborted on Ctrl-C: no new run starts, and the runs in flight are cut off. */
  readonly signal?: AbortSignal | undefined;
  /** The CLI's version, for the JSON report. */
  readonly version?: string | undefined;
}

type Reporter =
  { readonly kind: 'pretty' } | { readonly kind: 'junit' | 'json'; readonly file: string };

interface EvalOptions {
  readonly url: string;
  readonly base: string;
  readonly envFile: string | undefined;
  readonly dir: string;
  readonly bots: readonly string[];
  readonly cases: readonly string[];
  readonly tags: readonly string[];
  /** `--version`: names, `['all']`, or none for each bot's own. */
  readonly versions: readonly string[];
  readonly runs: number;
  readonly retries: number;
  readonly concurrency: number;
  readonly maxTokens: number;
  /** `--all`: run every case, also those whose baseline result would be reused. */
  readonly all: boolean;
  readonly baseline: string;
  readonly updateBaseline: boolean;
  readonly reporters: readonly Reporter[];
  readonly answers: boolean;
  readonly failOnFail: boolean;
}

/** A whole number from a flag, within bounds; `1_000_000` and `1,000,000` read as numbers. */
function integer(value: string, flag: string, min: number, max: number): number {
  const parsed = Number(value.replaceAll(/[_,]/g, ''));
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new UsageError(`${flag} must be a whole number from ${min} to ${max}.`);
  }
  return parsed;
}

function parseReporter(value: string): Reporter {
  if (value === 'pretty') return { kind: 'pretty' };
  const match = /^(junit|json)=(.+)$/.exec(value);
  if (!match?.[1] || !match[2]) {
    throw new UsageError(`--reporter must be pretty, junit=<file> or json=<file>, not "${value}".`);
  }
  return { kind: match[1] as 'junit' | 'json', file: match[2] };
}

function parseOptions(args: readonly string[], root: string): EvalOptions | 'help' {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      url: { type: 'string', default: 'http://localhost:3000' },
      'base-path': { type: 'string', default: '/api/chat' },
      'env-file': { type: 'string' },
      dir: { type: 'string', default: 'evals' },
      bot: { type: 'string', multiple: true, default: [] },
      case: { type: 'string', multiple: true, default: [] },
      tag: { type: 'string', multiple: true, default: [] },
      version: { type: 'string', multiple: true, default: [] },
      runs: { type: 'string', default: '3' },
      retries: { type: 'string', default: '2' },
      concurrency: { type: 'string', default: '4' },
      'max-tokens': { type: 'string', default: String(DEFAULT_MAX_TOKENS) },
      all: { type: 'boolean', default: false },
      baseline: { type: 'string' },
      'update-baseline': { type: 'boolean', default: false },
      reporter: { type: 'string', multiple: true, default: [] },
      answers: { type: 'boolean', default: false },
      'fail-on': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) return 'help';
  if (positionals.length > 0) {
    throw new UsageError(`Unexpected argument "${positionals[0]}": cases are picked with --dir.`);
  }
  let target: URL;
  try {
    target = new URL(values.url);
  } catch {
    throw new UsageError('--url must be a URL such as https://preview.example.com.');
  }
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLocal(values.url))) {
    // The eval token is signed with CHAT_SECRET; it must not cross the network in the clear.
    throw new UsageError('--url must use https (plain http only for localhost).');
  }
  if (!isBasePath(values['base-path'])) {
    throw new UsageError('--base-path must look like /api/chat.');
  }
  if (values['fail-on'] !== undefined && values['fail-on'] !== 'fail') {
    throw new UsageError('--fail-on takes one value: fail.');
  }
  const runs = integer(values.runs, '--runs', 1, 10);
  if (
    !values['update-baseline'] &&
    args.some((arg) => arg === '--runs' || arg.startsWith('--runs='))
  ) {
    throw new UsageError(
      '--runs goes with --update-baseline: a candidate run runs each case once and re-runs failing ones (--retries).',
    );
  }
  const dir = resolve(root, values.dir);
  const reporters = values.reporter.map(parseReporter);
  return {
    url: values.url,
    base: `${values.url.replace(/\/+$/, '')}${values['base-path']}`,
    envFile: values['env-file'],
    dir,
    bots: values.bot,
    cases: values.case,
    tags: values.tag,
    versions: parseVersions(values.version),
    runs: values['update-baseline'] ? runs : 1,
    retries: values['update-baseline'] ? 0 : integer(values.retries, '--retries', 0, 5),
    concurrency: integer(values.concurrency, '--concurrency', 1, 8),
    maxTokens: integer(values['max-tokens'], '--max-tokens', 1, 1_000_000_000),
    all: values.all,
    baseline: resolve(root, values.baseline ?? resolve(dir, 'baseline.json')),
    updateBaseline: values['update-baseline'],
    reporters: reporters.length > 0 ? reporters : [{ kind: 'pretty' }],
    answers: values.answers,
    failOnFail: values['fail-on'] === 'fail',
  };
}

/**
 * What one request came to: a result, an error of this case, or one that stops the run. `spent`
 * is what failed tries before it already used (`params.spentTokens`), for the budget.
 */
type Attempt = (
  | { readonly kind: 'result'; readonly run: EvalRun }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'stop'; readonly message: string }
) & { readonly spent?: number };

const errorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string().optional(),
    retryAfterMs: z.number().optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
});

/** A run may take several turns, each up to the bot's turn timeout. */
const REQUEST_TIMEOUT_MS = 15 * 60_000;
/** `rate_limited` from the app: wait and try again, this many times. */
const RATE_LIMIT_TRIES = 10;
/** `upstream_error` (OpenAI failing): this many re-tries before the run stops. */
const UPSTREAM_RETRIES = 2;
/**
 * OpenAI's Flex tier had no capacity (`eval.serviceTier: 'flex'`): this many re-tries, waiting
 * 15, 30, 60 and 120 seconds (or longer when OpenAI says so), before the case is reported as not
 * run. Never resent at Standard prices; the other cases go on.
 */
const FLEX_RETRIES = 4;
const FLEX_FIRST_WAIT_MS = 15_000;
const FLEX_MAX_WAIT_MS = 120_000;

interface ClientOptions {
  readonly base: string;
  readonly tokens: TokenService;
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  readonly signal: AbortSignal | undefined;
  readonly answers: boolean;
  /** `--version` was given: messages name the version of a case. */
  readonly versions: boolean;
}

/** The case as sent: without `notes`, which are for people and never reach the grader. */
function sentCase(testCase: EvalCase): EvalCase {
  const { notes: _notes, ...rest } = testCase;
  return rest;
}

/** Waits `ms`, or less when `signal` aborts (Ctrl-C during a retry's wait). */
function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** One run of one case, with the app's own retries for `rate_limited` and OpenAI's failures. */
async function runOnce(options: ClientOptions, item: VersionedCase): Promise<Attempt> {
  const body: EvalRequest = {
    protocol: EVAL_PROTOCOL,
    bot: item.bot,
    language: item.language,
    case: sentCase(item.case),
    // Always named: the app listed it, and the result and the baseline are keyed by it.
    version: item.version,
    ...(options.answers ? { answer: true } : {}),
  };
  const answer = await postEval(
    options,
    body,
    `the case "${item.case.id}" (${item.file}${options.versions ? `, version ${item.version}` : ''})`,
  );
  if (answer.kind !== 'ok') return answer;
  // What failed tries before this answer spent, for the budget.
  const spent = answer.spent === undefined ? {} : { spent: answer.spent };
  const result = evalResultSchema.safeParse(answer.json);
  if (!result.success || result.data.id !== item.case.id || result.data.version !== item.version) {
    return { kind: 'stop', message: unlike(options.base), ...spent };
  }
  return { kind: 'result', run: result.data, ...spent };
}

const unlike = (base: string): string =>
  `${base}/eval did not answer like askdare's eval endpoint. Run the CLI of the app's @boldare/askdare version.`;

/** Languages the versions request names per bot, at most: the request's own limit. */
const MAX_LANGUAGES = 50;

/**
 * Each bot of the selected cases with the distinct languages of its cases, sorted: the
 * fingerprints the run needs. A case in a language past the first 50 gets none, and runs.
 */
function caseLanguages(
  cases: readonly LoadedCase[],
): NonNullable<EvalVersionsRequest['languages']> {
  const byBot = new Map<string, Set<string>>();
  for (const item of cases) {
    const languages = byBot.get(item.bot) ?? new Set<string>();
    byBot.set(item.bot, languages);
    languages.add(item.language);
  }
  return [...byBot].map(([bot, languages]) => ({
    bot,
    languages: [...languages].sort().slice(0, MAX_LANGUAGES),
  }));
}

/**
 * The prompt versions of the cases' bots, each bot's own first (ADR-0039): asked once, before any
 * case runs, so an unknown bot or version stops the run before it spends anything. The same
 * request asks for the fingerprints of the selected cases' bots and languages.
 */
async function listVersions(
  options: ClientOptions,
  bots: readonly string[],
  languages: NonNullable<EvalVersionsRequest['languages']>,
): Promise<
  | {
      readonly kind: 'ok';
      readonly versions: ReadonlyMap<string, readonly string[]>;
      readonly fingerprints: ReadonlyMap<string, readonly EvalFingerprint[]>;
    }
  | Exclude<Attempt, { kind: 'result' }>
> {
  const body: EvalVersionsRequest = { protocol: EVAL_PROTOCOL, kind: 'versions', bots, languages };
  const answer = await postEval(options, body, 'the request for the bots’ versions');
  if (answer.kind !== 'ok') return answer;
  const listed = evalVersionsResultSchema.safeParse(answer.json);
  if (!listed.success) return { kind: 'stop', message: unlike(options.base) };
  return {
    kind: 'ok',
    versions: new Map(listed.data.bots.map((entry) => [entry.bot, entry.versions])),
    fingerprints: new Map(
      listed.data.bots.flatMap((entry) =>
        entry.fingerprints ? [[entry.bot, entry.fingerprints] as const] : [],
      ),
    ),
  };
}

/**
 * One request to the eval endpoint, with the app's own retries for `rate_limited` and OpenAI's
 * failures; `subject` names what was sent in a refusal's message.
 */
async function postEval(
  options: ClientOptions,
  body: EvalRequest | EvalVersionsRequest,
  subject: string,
): Promise<
  | { readonly kind: 'ok'; readonly json: unknown; readonly spent?: number }
  | Exclude<Attempt, { kind: 'result' }>
> {
  const url = `${options.base}/eval`;
  let rateLimited = 0;
  let upstream = 0;
  let flex = 0;
  /** Tokens failed tries used: a turn or the grader can fail after earlier calls were billed. */
  let spent = 0;
  const withSpent = <T extends object>(answer: T): T & { readonly spent?: number } =>
    spent > 0 ? { ...answer, spent } : answer;
  for (;;) {
    if (options.signal?.aborted) return { kind: 'stop', message: 'Interrupted.' };
    // A token per request: they last 5 minutes, and a run can be longer.
    const { token } = await options.tokens.issueEval();
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
          : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (options.signal?.aborted) return { kind: 'stop', message: 'Interrupted.' };
      if ((error as { name?: unknown }).name === 'TimeoutError') {
        return {
          kind: 'error',
          message: `No answer within ${REQUEST_TIMEOUT_MS / 60_000} minutes.`,
        };
      }
      return {
        kind: 'stop',
        message: `Could not reach ${url}. Start the app (next dev, or next start in CI) or pass --url with where it runs.`,
      };
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return {
        kind: 'stop',
        message: `${url} redirects to ${response.headers.get('location') ?? 'another page'}. Leave askdare's route out of proxy.ts and of sign-in redirects.`,
      };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (response.ok) return withSpent({ kind: 'ok', json });
    const error = errorBodySchema.safeParse(json);
    const code = error.success ? error.data.error.code : undefined;
    const retryAfter = error.success ? error.data.error.retryAfterMs : undefined;
    const serverMessage = error.success ? error.data.error.message : undefined;
    const failedSpent = error.data?.error.params?.['spentTokens'];
    if (typeof failedSpent === 'number' && failedSpent > 0) spent += failedSpent;
    if (code === 'upstream_error' && error.data?.error.params?.['reason'] === FLEX_UNAVAILABLE) {
      if (flex < FLEX_RETRIES) {
        await options.sleep(
          Math.min(Math.max(retryAfter ?? 0, FLEX_FIRST_WAIT_MS * 2 ** flex), FLEX_MAX_WAIT_MS),
          options.signal,
        );
        flex += 1;
        continue;
      }
      return withSpent({
        kind: 'error',
        message: `Not run: OpenAI's Flex tier had no capacity after ${FLEX_RETRIES + 1} tries (eval.serviceTier), or the OpenAI project's rate limit was reached. Run again later with a lower --concurrency, or remove eval.serviceTier to pay Standard prices.`,
      });
    }
    if (code === 'upstream_error' && error.data?.error.params?.['reason'] === OUT_OF_CREDIT) {
      return withSpent({
        kind: 'stop',
        message:
          'The OpenAI project is out of credit or reached its spend limit. Check its billing and limits in the OpenAI dashboard, then run again.',
      });
    }
    if (code === 'rate_limited' && rateLimited < RATE_LIMIT_TRIES) {
      rateLimited += 1;
      await options.sleep(Math.min(Math.max(retryAfter ?? 1_000, 500), 30_000), options.signal);
      continue;
    }
    if (code === 'upstream_error' && upstream < UPSTREAM_RETRIES) {
      upstream += 1;
      await options.sleep(
        Math.min(Math.max(retryAfter ?? 0, 5_000 * upstream), 60_000),
        options.signal,
      );
      continue;
    }
    return withSpent(failure(response.status, code, serverMessage, subject, options.base));
  }
}

/** What an error answer means for the run. Messages name the fix; never the case's text. */
function failure(
  status: number,
  code: string | undefined,
  serverMessage: string | undefined,
  subject: string,
  base: string,
): Exclude<Attempt, { kind: 'result' }> {
  const stop = (message: string) => ({ kind: 'stop', message }) as const;
  switch (code) {
    case undefined:
      return status === 404
        ? stop(`No askdare route at ${base}. Check --url and --base-path.`)
        : stop(`${base}/eval answered HTTP ${status}. Check the app's logs.`);
    case 'not_found':
      return stop(
        "The app has no eval endpoint. Turn it on with createChatHandler({ eval: {} }) (docs/eval.md), and run the CLI of the app's @boldare/askdare version.",
      );
    case 'unauthorized':
    case 'session_expired':
      return stop(
        "The app rejected the eval token: its CHAT_SECRET differs from yours. Pass --env-file with that app's CHAT_SECRET.",
      );
    case 'invalid_input':
      return stop(`The app refused ${subject}: ${serverMessage ?? 'invalid input'}`);
    case 'budget_exceeded':
      return stop(
        "The bot's daily token budget, or the app's global one, is used up. Eval turns count toward it: run against a preview or staging deployment.",
      );
    case 'bot_unavailable':
      return stop(
        "The bot is unavailable: the app is switched off (ASKDARE_DISABLED), OpenAI rejected its key, or the bot's model or settings are wrong. Check the app's logs.",
      );
    case 'upstream_error':
      return stop(
        "OpenAI calls keep failing: OpenAI may be down, or, with an app on an earlier askdare version, the OpenAI project out of credit or quota (check its billing and limits). Check the app's logs.",
      );
    case 'rate_limited':
      return stop(
        'The app keeps answering rate_limited: another eval may be running against it. Lower --concurrency, or try again later.',
      );
    case 'timeout':
      return {
        kind: 'error',
        message:
          "The run timed out on the server: the bot's limits.turnTimeoutMs or the route's maxDuration.",
      };
    default:
      return { kind: 'error', message: `${base}/eval answered HTTP ${status} (${code}).` };
  }
}

/** A case's runs as they arrive. */
interface Progress {
  readonly runs: EvalRun[];
  error: string | undefined;
  pending: number;
  /** Passed to `done` already. */
  reported: boolean;
}

interface PoolOptions {
  readonly concurrency: number;
  readonly runs: number;
  readonly retries: number;
  readonly maxTokens: number;
  readonly run: (item: VersionedCase) => Promise<Attempt>;
  /** A case has all its runs. */
  readonly done: (item: VersionedCase, progress: Progress) => void;
}

interface PoolResult {
  readonly progress: ReadonlyMap<VersionedCase, Progress>;
  readonly spent: number;
  readonly stopped: string | undefined;
}

/**
 * Runs the cases, `concurrency` requests at a time: `runs` runs each, and a failing case again up
 * to `retries` times until one passes. Starts nothing once the budget is spent or a stop came.
 */
export async function runPool(
  cases: readonly VersionedCase[],
  options: PoolOptions,
): Promise<PoolResult> {
  const progress = new Map<VersionedCase, Progress>(
    cases.map((item) => [
      item,
      { runs: [], error: undefined, pending: options.runs, reported: false },
    ]),
  );
  const queue: { item: VersionedCase; retry: number }[] = [];
  for (let run = 0; run < options.runs; run++) {
    for (const item of cases) queue.push({ item, retry: 0 });
  }
  const active = new Set<Promise<void>>();
  let spent = 0;
  let stopped: string | undefined;

  const report = (item: VersionedCase, state: Progress) => {
    if (state.reported || (state.runs.length === 0 && state.error === undefined)) return;
    state.reported = true;
    options.done(item, state);
  };

  const start = (job: { item: VersionedCase; retry: number }) => {
    const state = progress.get(job.item);
    if (!state) return;
    const task = (async () => {
      let attempt: Attempt;
      try {
        attempt = await options.run(job.item);
      } catch (error) {
        attempt = {
          kind: 'error',
          message: error instanceof Error ? error.message : String(error),
        };
      }
      spent += attempt.spent ?? 0;
      if (attempt.kind === 'result') {
        state.runs.push(attempt.run);
        spent += runTokens(attempt.run);
        if (
          !attempt.run.passed &&
          job.retry < options.retries &&
          state.runs.every((run) => !run.passed)
        ) {
          state.pending += 1;
          // First in line: the case's verdict waits on it.
          queue.unshift({ item: job.item, retry: job.retry + 1 });
        }
      } else if (attempt.kind === 'error') {
        state.error = attempt.message;
      } else {
        stopped ??= attempt.message;
      }
      state.pending -= 1;
      if (state.pending === 0) report(job.item, state);
    })();
    active.add(task);
    // The task handles its own failures: this chain never rejects.
    void task.finally(() => active.delete(task));
  };

  for (;;) {
    while (stopped === undefined && active.size < options.concurrency && queue.length > 0) {
      if (spent >= options.maxTokens) {
        stopped = `The budget of ${options.maxTokens.toLocaleString('en-US')} tokens is spent. Raise --max-tokens, or run fewer cases.`;
        break;
      }
      const job = queue.shift();
      if (job) start(job);
    }
    if (active.size === 0) break;
    await Promise.race(active);
  }
  // Cases a stop cut off before their re-runs: what they have is still reported.
  for (const [item, state] of progress) report(item, state);
  return { progress, spent, stopped };
}

/** A path for messages: relative to the working folder when inside it. */
function shown(root: string, path: string): string {
  const inside = relative(root, path);
  if (inside.startsWith('..') || isAbsolute(inside)) return path;
  return inside.split(sep).join('/') || '.';
}

async function writeReport(root: string, file: string, text: string): Promise<void> {
  const path = resolve(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** The estimate's parts, for the refusal: what a team can change to fit the budget. */
function estimateParts(estimate: TokenEstimate, retries: number): string {
  const tokens = (n: number) => n.toLocaleString('en-US');
  const parts = [`${tokens(estimate.runs)} for the runs`];
  if (estimate.grader > 0) parts.push(`${tokens(estimate.grader)} for the grader`);
  if (estimate.reruns > 0) {
    parts.push(`${tokens(estimate.reruns)} for re-runs of failing cases (--retries ${retries})`);
  }
  return parts.join(', ');
}

/** `askdare eval`: returns the exit code (ADR-0035, decision 4). */
export async function evalCommand(
  args: readonly string[],
  dependencies: EvalDependencies = {},
): Promise<number> {
  const root = dependencies.root ?? process.cwd();
  const print = dependencies.print ?? ((line: string) => console.log(line));
  const printError = dependencies.printError ?? ((line: string) => console.error(line));
  let options: EvalOptions | 'help';
  try {
    options = parseOptions(args, root);
  } catch (error) {
    const parseError = (error as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    if (error instanceof UsageError || parseError) {
      printError(`${(error as Error).message}\n\n${EVAL_USAGE}`);
      return 2;
    }
    throw error;
  }
  if (options === 'help') {
    print(EVAL_USAGE);
    return 0;
  }

  let all: Awaited<ReturnType<typeof loadCases>>;
  let baseline: Baseline | undefined;
  const baselinePath = shown(root, options.baseline);
  try {
    all = await loadCases(root, options.dir);
    baseline = await readBaseline(options.baseline, baselinePath);
  } catch (error) {
    if (error instanceof EvalCasesError || error instanceof BaselineError) {
      printError(`askdare eval: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const cases = selectCases(all, options);
  if (cases.length === 0) {
    printError('askdare eval: no case matches --bot, --case and --tag.');
    return 2;
  }

  const { env, files } = await readEnv(root, options.envFile, dependencies.shell, [
    '.env.local',
    '.env',
  ]).catch((error: unknown) => {
    throw new Error(`Could not read ${options.envFile}: ${(error as Error).message}`);
  });
  const secret = env['CHAT_SECRET'];
  if (!secret) {
    printError(
      `askdare eval: CHAT_SECRET is not set (read ${files.join(', ') || 'no .env file'} and the shell). Use the app's own secret, or pass --env-file.`,
    );
    return 2;
  }
  let tokens: TokenService;
  try {
    tokens = await createTokenService({ secret });
  } catch (error) {
    printError(`askdare eval: ${(error as Error).message.replace('[askdare] ', '')}`);
    return 2;
  }

  const showVersions = options.versions.length > 0;
  const client: ClientOptions = {
    base: options.base,
    tokens,
    fetch: dependencies.fetch ?? fetch,
    sleep: dependencies.sleep ?? wait,
    signal: dependencies.signal,
    answers: options.answers,
    versions: showVersions,
  };
  // Every bot of the folder, so the baseline can drop the versions a bot no longer has.
  const listed = await listVersions(
    client,
    [...new Set(all.map((item) => item.bot))],
    caseLanguages(cases),
  );
  // The app unreachable, or refusing the token, stops the run at its first request; the reports
  // are still written, with no case run, so a CI job finds them and the reason.
  const refused = listed.kind === 'ok' ? undefined : listed.message;
  let items: VersionedCase[] = [];
  try {
    if (listed.kind === 'ok') {
      items = withVersions(cases, listed.versions, options.versions, listed.fingerprints);
    }
  } catch (error) {
    if (error instanceof EvalVersionsError) {
      printError(`askdare eval: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const ran = [...new Set(items.map((item) => item.version))];

  const index = indexBaseline(baseline);
  // Cases nothing has changed for keep the baseline's result and cost nothing (0.9-e1).
  const reuse = new Map<VersionedCase, BaselineCase>();
  for (const item of items) {
    const entry = index.get(itemKey(item));
    if (reusable(item, entry, options.all)) reuse.set(item, entry);
  }
  const running = items.filter((item) => !reuse.has(item));
  const estimate = estimateTokens(running, index, options);
  const header = `askdare eval: ${cases.length} case${cases.length === 1 ? '' : 's'}${showVersions ? `, version${ran.length === 1 ? '' : 's'} ${ran.join(', ')},` : ''} against ${options.base}${options.updateBaseline ? `, ${options.runs} run${options.runs === 1 ? '' : 's'} each for the baseline` : ''}${reuse.size > 0 ? `; ${reuse.size} reused from the baseline` : ''}; estimated ${estimate.total.toLocaleString('en-US')} of ${options.maxTokens.toLocaleString('en-US')} tokens.`;
  const pretty = options.reporters.some((reporter) => reporter.kind === 'pretty');
  if (pretty && refused === undefined) print(`${header}\n`);
  if (estimate.total > options.maxTokens) {
    printError(
      `askdare eval: the run needs about ${estimate.total.toLocaleString('en-US')} tokens, over the budget of ${options.maxTokens.toLocaleString('en-US')}: ${estimateParts(estimate, options.retries)}. Raise --max-tokens, or pick fewer cases with --bot, --case or --tag${estimate.reruns > 0 ? ', or lower --retries' : ''}.`,
    );
    return 2;
  }

  const startedAt = new Date();
  const started = performance.now();
  const hasBaseline = baseline !== undefined;
  // Only the entry of the version that ran: another version's is never compared (ADR-0039).
  const judge = (item: VersionedCase, outcome: CaseOutcome): CaseVerdict => {
    const entry = reuse.get(item);
    return entry
      ? reuseCase(outcome, entry)
      : judgeCase(outcome, index.get(itemKey(item)), hasBaseline);
  };
  if (pretty) {
    for (const item of reuse.keys()) {
      for (const line of prettyCase(judge(item, { case: item, runs: [] }), false, showVersions)) {
        print(line);
      }
    }
  }
  const pool = await runPool(running, {
    concurrency: options.concurrency,
    runs: options.runs,
    retries: options.retries,
    maxTokens: options.maxTokens,
    run: (item) => runOnce(client, item),
    done: (item, progress) => {
      if (!pretty) return;
      const outcome = { case: item, runs: progress.runs, error: progress.error };
      for (const line of prettyCase(judge(item, outcome), options.answers, showVersions)) {
        print(line);
      }
    },
  });

  const outcomes: CaseOutcome[] = items.map((item) => {
    const progress = pool.progress.get(item);
    return { case: item, runs: progress?.runs ?? [], error: progress?.error };
  });
  const verdicts = outcomes.map((outcome) => judge(outcome.case, outcome));
  const summary = summarize(verdicts, Math.round(performance.now() - started));
  const caseErrors = verdicts.filter((verdict) => verdict.outcome.error !== undefined).length;
  const stopped =
    refused ??
    pool.stopped ??
    (caseErrors > 0
      ? `${caseErrors} case${caseErrors === 1 ? '' : 's'} could not finish a run.`
      : undefined);
  const code = exitCode(verdicts, {
    hasBaseline,
    failOnFail: options.failOnFail,
    incomplete: stopped !== undefined,
  });
  if (options.updateBaseline && code !== 2 && listed.kind === 'ok') {
    // Only the cases that ran: a reused case's entry stays as it was.
    const measured = outcomes.filter((outcome) => !reuse.has(outcome.case));
    await writeBaseline(options.baseline, updateBaseline(baseline, measured, all, listed.versions));
  }
  const info: RunInfo = {
    askdare: dependencies.version ?? 'unknown',
    startedAt,
    mode: options.updateBaseline ? 'baseline' : 'candidate',
    baseline: { path: baselinePath, present: hasBaseline },
    budget: { maxTokens: options.maxTokens, estimate: estimate.total, spent: pool.spent },
    stopped,
    exitCode: code,
    answers: options.answers,
    versions: showVersions,
  };
  for (const reporter of options.reporters) {
    if (reporter.kind === 'pretty') {
      for (const line of prettySummary(verdicts, summary, info)) print(line);
    } else if (reporter.kind === 'json') {
      await writeReport(
        root,
        reporter.file,
        `${JSON.stringify(jsonReport(verdicts, summary, info), null, 2)}\n`,
      );
    } else {
      await writeReport(root, reporter.file, junitReport(verdicts, summary, showVersions));
    }
  }
  if (!pretty && stopped) printError(`askdare eval: ${stopped}`);
  return code;
}
