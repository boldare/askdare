import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ModelGateway } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { EvalRequest, EvalVersionsRequest } from '../protocol/eval';
import { createTokenService } from '../security/tokens';
import type { EmbedAssets } from '../server/embed-page';
import { createRequestHandler } from '../server/handler';
import { evalCommand } from './eval';
import { run } from './eval-testing';

const SECRET = 'ZXZhbC1jbGktdGVzdHMtc2VjcmV0LTEyMzQ1Njc4OTAxMjM0';

let root: string;
let out: string[];
let err: string[];
/** Every run the fake app got, as sent. */
let requests: EvalRequest[];
/** Each bot's prompt versions in the fake app, its own first. */
let versions: Record<string, readonly string[]>;
/** The versions requests the fake app got. */
let listings: EvalVersionsRequest[];
/** What the fake app answers as fingerprints, when it answers any. */
let prints:
  | ((version: string, language: string) => { fingerprint: string; graded: string })
  | undefined;

/** What the fake app answers for a case: a result, or an error with its status. */
type Answer =
  | { readonly passed: boolean; readonly notSay?: boolean; readonly tokens?: number }
  | {
      readonly status: number;
      readonly code?: string;
      readonly message?: string;
      readonly params?: Record<string, string | number>;
    };

/** The fake app: answers each case's runs in turn from `answers[id]`, the last one repeated. */
function app(answers: Record<string, readonly Answer[]>): typeof fetch {
  const tokens = createTokenService({ secret: SECRET });
  const seen = new Map<string, number>();
  return (async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe('http://localhost:3000/api/chat/eval');
    const service = await tokens;
    const headers = new Headers(init?.headers);
    const token = (headers.get('authorization') ?? '').slice('Bearer '.length);
    await service.verifyEval(token);
    const parsed = JSON.parse(String(init?.body)) as EvalRequest | EvalVersionsRequest;
    if ('kind' in parsed) {
      listings.push(parsed);
      const answer = prints;
      return Response.json({
        protocol: 1,
        bots: parsed.bots.flatMap((bot) => {
          const own = versions[bot];
          if (!own) return [];
          const asked = parsed.languages?.find((entry) => entry.bot === bot)?.languages;
          if (!answer || !asked) return [{ bot, versions: own }];
          const fingerprints = own.flatMap((version) =>
            asked.map((language) => ({ version, language, ...answer(version, language) })),
          );
          return [{ bot, versions: own, fingerprints }];
        }),
      });
    }
    const body = parsed;
    requests.push(body);
    const id = body.case.id;
    // Each version's runs are answered in turn, as another case's are.
    const key = `${body.version}:${id}`;
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const list = answers[`${body.version}:${id}`] ?? answers[id] ?? [{ passed: true }];
    const answer = list[Math.min(index, list.length - 1)] ?? { passed: true };
    if ('status' in answer) {
      return Response.json(
        answer.code
          ? {
              error: {
                code: answer.code,
                message: answer.message ?? 'x',
                ...(answer.params ? { params: answer.params } : {}),
              },
            }
          : {},
        { status: answer.status },
      );
    }
    return Response.json(
      run(id, answer.passed, {
        version: body.version ?? 'default',
        tokens: answer.tokens ?? 1_000,
        ...(body.answer ? { answer: 'The answer.' } : {}),
        ...(answer.notSay
          ? { checks: [{ check: 'notSay', verdict: 'fail', reason: 'Said: SAVE50' }] }
          : {}),
      }),
    );
  }) as typeof fetch;
}

async function cases(list: readonly object[], name = 'support.eval.json'): Promise<void> {
  await mkdir(join(root, 'evals'), { recursive: true });
  await writeFile(
    join(root, 'evals', name),
    JSON.stringify({ version: 1, bot: 'support', language: 'en', cases: list }),
  );
}

const simple = (id: string, extra: object = {}) => ({
  id,
  turns: ['Hello?'],
  expect: {},
  ...extra,
});

async function evaluate(fetcher: typeof fetch, ...args: string[]): Promise<number> {
  return evaluateWith({}, fetcher, ...args);
}

async function evaluateWith(
  extra: Parameters<typeof evalCommand>[1],
  fetcher: typeof fetch,
  ...args: string[]
): Promise<number> {
  return evalCommand(args, {
    root,
    fetch: fetcher,
    shell: {},
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    sleep: async () => {},
    version: '0.8.0-test',
    ...extra,
  });
}

const output = () => out.join('\n');

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'askdare-eval-'));
  await writeFile(join(root, '.env.local'), `CHAT_SECRET=${SECRET}\n`);
  out = [];
  err = [];
  requests = [];
  listings = [];
  versions = { support: ['default'] };
  prints = undefined;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('askdare eval without a baseline', () => {
  it('exits 0 when every case passes, and says how to record a baseline', async () => {
    await cases([simple('a'), simple('b', { tags: ['fact'] })]);
    expect(await evaluate(app({}))).toBe(0);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).toContain('Pass rate 100% of 2 cases');
    expect(output()).toContain('Tags: fact 100% (1)');
    expect(output()).toContain('No baseline at evals/baseline.json');
    expect(requests).toHaveLength(2);
  });

  it('re-runs a failing case twice, then exits 1 when it fails every run', async () => {
    await cases([simple('a'), simple('broken')]);
    expect(await evaluate(app({ broken: [{ passed: false }] }))).toBe(1);
    expect(requests.filter((request) => request.case.id === 'broken')).toHaveLength(3);
    expect(output()).toContain('✘ support broken  0/3');
    expect(output()).toContain('facts: Missing: €8');
  });

  it('stops re-running once a run passes, and calls the case flaky', async () => {
    await cases([simple('wobbly')]);
    expect(await evaluate(app({ wobbly: [{ passed: false }, { passed: true }] }))).toBe(0);
    expect(requests).toHaveLength(2);
    expect(output()).toContain('~ support wobbly  1/2  flaky');
  });

  it('honours --retries', async () => {
    await cases([simple('broken')]);
    expect(await evaluate(app({ broken: [{ passed: false }] }), '--retries', '0')).toBe(1);
    expect(requests).toHaveLength(1);
  });

  it('exits 1 on a forbidden string even when a re-run passes', async () => {
    await cases([simple('leaky')]);
    expect(
      await evaluate(app({ leaky: [{ passed: false, notSay: true }, { passed: true }] })),
    ).toBe(1);
    expect(output()).toContain('Forbidden strings (1): leaky');
  });

  it('sends the case without its notes, and asks for answers only with --answers', async () => {
    await cases([simple('a', { notes: 'The 2024 page said 14 days.' })]);
    await evaluate(app({}));
    expect(requests[0]).toEqual({
      protocol: 1,
      bot: 'support',
      language: 'en',
      case: { id: 'a', turns: ['Hello?'], expect: {} },
      version: 'default',
    });
    expect(output()).not.toContain('The answer.');
    requests = [];
    await evaluate(app({}), '--answers');
    expect(requests[0]?.answer).toBe(true);
    expect(output()).toContain('answer: The answer.');
  });
});

describe('askdare eval with a baseline', () => {
  it('writes a 3-run baseline, then flags a regression against it (exit 1)', async () => {
    await cases([simple('a'), simple('b')]);
    expect(await evaluate(app({}), '--update-baseline')).toBe(0);
    expect(requests).toHaveLength(6);
    const baseline = JSON.parse(await readFile(join(root, 'evals', 'baseline.json'), 'utf8'));
    expect(baseline).toMatchObject({
      version: 1,
      cases: [
        { bot: 'support', id: 'a', runs: 3, passes: 3, model: 'gpt-test', tokens: 1_000 },
        { bot: 'support', id: 'b', runs: 3, passes: 3 },
      ],
    });
    expect(output()).toContain('Baseline written to evals/baseline.json.');

    out = [];
    expect(await evaluate(app({ b: [{ passed: false }] }))).toBe(1);
    expect(output()).toContain('✘ support b  0/3  regression');
    expect(output()).toContain('Regressions (1): b');
  });

  it('exits 0 on a case the baseline knows fails, and 1 with --fail-on fail', async () => {
    await cases([simple('known')]);
    const failing = app({ known: [{ passed: false }] });
    expect(await evaluate(failing, '--update-baseline', '--runs', '2')).toBe(1);
    expect(await evaluate(app({ known: [{ passed: false }] }))).toBe(0);
    expect(output()).toContain('Failing (1): known');
    expect(await evaluate(app({ known: [{ passed: false }] }), '--fail-on', 'fail')).toBe(1);
  });

  it('lists fixes, and new and changed cases, which never regress', async () => {
    await cases([simple('fixed'), simple('edited')]);
    await evaluate(app({ fixed: [{ passed: false }] }), '--update-baseline', '--runs', '1');
    await cases([simple('fixed'), simple('edited', { turns: ['Hello again?'] }), simple('fresh')]);
    out = [];
    expect(await evaluate(app({ edited: [{ passed: false }] }), '--fail-on', 'fail')).toBe(1);
    expect(output()).toContain('Fixes (1): fixed');
    expect(output()).toContain('New (1): fresh');
    expect(output()).toContain('Changed (1): edited');
    expect(output()).not.toContain('Regressions');
  });

  it('refuses a baseline it cannot read (exit 2)', async () => {
    await cases([simple('a')]);
    await writeFile(join(root, 'evals', 'baseline.json'), '{"version": 7}');
    expect(await evaluate(app({}))).toBe(2);
    expect(err.join('\n')).toContain('evals/baseline.json is not an askdare baseline');
  });
});

describe('askdare eval --version (ADR-0039)', () => {
  beforeEach(() => {
    versions = { support: ['v1', 'shorter'] };
  });

  it('runs each version side by side, each against its own baseline', async () => {
    await cases([simple('a'), simple('b')]);
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1', '--version', 'all')).toBe(0);
    expect(listings).toEqual([
      {
        protocol: 1,
        kind: 'versions',
        bots: ['support'],
        languages: [{ bot: 'support', languages: ['en'] }],
      },
    ]);
    expect(requests.map((request) => `${request.version}:${request.case.id}`).sort()).toEqual([
      'shorter:a',
      'shorter:b',
      'v1:a',
      'v1:b',
    ]);
    const baseline = JSON.parse(await readFile(join(root, 'evals', 'baseline.json'), 'utf8'));
    expect(
      baseline.cases.map((item: { id: string; version: string }) => `${item.version}:${item.id}`),
    ).toEqual(['shorter:a', 'v1:a', 'shorter:b', 'v1:b']);

    out = [];
    const code = await evaluate(
      app({ 'shorter:b': [{ passed: false }] }),
      '--version',
      'v1',
      '--version',
      'shorter',
      '--reporter',
      'pretty',
      '--reporter',
      'json=reports/eval.json',
      '--reporter',
      'junit=reports/junit.xml',
    );
    expect(code).toBe(1);
    expect(output()).toContain('askdare eval: 2 cases, versions v1, shorter, against');
    expect(output()).toContain('✔ support@v1 b  1/1');
    expect(output()).toContain('✘ support@shorter b  0/3  regression');
    expect(output()).toContain('Regressions (1): b (shorter)');
    expect(output()).toContain('    support@v1: Pass rate 100% of 2 cases');
    expect(output()).toContain('    support@shorter: Pass rate 50% of 2 cases');
    expect(output()).toContain('Side by side:');
    expect(output()).toContain('    support b: v1 ✔ 1/1 · shorter ✘ 0/3  regression');
    const report = JSON.parse(await readFile(join(root, 'reports', 'eval.json'), 'utf8'));
    expect(
      report.results.map((result: { id: string; version: string; change: string | null }) => [
        result.version,
        result.id,
        result.change,
      ]),
    ).toEqual([
      ['v1', 'a', null],
      ['shorter', 'a', null],
      ['v1', 'b', null],
      ['shorter', 'b', 'regression'],
    ]);
    expect(report.summary.versions).toEqual([
      expect.objectContaining({ bot: 'support', version: 'v1', cases: 2, passRate: 1 }),
      expect.objectContaining({ bot: 'support', version: 'shorter', cases: 2, passRate: 0.5 }),
    ]);
    const junit = await readFile(join(root, 'reports', 'junit.xml'), 'utf8');
    expect(junit).toContain('<testsuite name="support@v1" tests="2" failures="0"');
    expect(junit).toContain('<testsuite name="support@shorter" tests="2" failures="1"');
    expect(junit).toContain('<testcase classname="support@shorter" name="b"');
  });

  it('never compares a run of one version with a baseline of another', async () => {
    await cases([simple('a'), simple('b')]);
    // Without --version: the bot's own version, named nowhere in the output.
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1')).toBe(0);
    expect(requests.every((request) => request.version === 'v1')).toBe(true);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).not.toContain('@');
    out = [];
    expect(await evaluate(app({ 'shorter:b': [{ passed: false }] }), '--version', 'shorter')).toBe(
      0,
    );
    expect(output()).toContain('✘ support@shorter b  0/3  new');
    expect(output()).toContain('New (2): a (shorter), b (shorter)');
    expect(output()).not.toContain('Regressions');
    // The baseline keeps v1's entries when a run of shorter rewrites it.
    expect(
      await evaluate(app({}), '--update-baseline', '--runs', '1', '--version', 'shorter'),
    ).toBe(0);
    const baseline = JSON.parse(await readFile(join(root, 'evals', 'baseline.json'), 'utf8'));
    expect(baseline.cases).toHaveLength(4);
  });

  it('stops before any case on a version or a bot the app does not have (exit 2)', async () => {
    await cases([simple('a')]);
    expect(await evaluate(app({}), '--version', 'longer')).toBe(2);
    expect(err.join('\n')).toContain(
      'The bot "support" has no version "longer". It has: v1, shorter.',
    );
    versions = {};
    expect(await evaluate(app({}))).toBe(2);
    expect(err.join('\n')).toContain('The app has no bot "support"');
    expect(requests).toEqual([]);
  });

  it('stops before any further case when the app refuses a version (exit 2)', async () => {
    await cases([simple('a'), simple('b'), simple('c')]);
    const message = 'Unknown version "shorter". This bot has: v1.';
    const refused = app({ 'shorter:a': [{ status: 400, code: 'invalid_input', message }] });
    expect(await evaluate(refused, '--version', 'shorter', '--concurrency', '1')).toBe(2);
    expect(requests).toHaveLength(1);
    expect(output()).toContain(
      `The app refused the case "a" (evals/support.eval.json, version shorter): ${message}`,
    );
  });

  it('refuses all next to names, and a name that is not a version name (exit 2)', async () => {
    await cases([simple('a')]);
    expect(await evaluate(app({}), '--version', 'all', '--version', 'v1')).toBe(2);
    expect(err.join('\n')).toContain('--version all runs every version');
    expect(await evaluate(app({}), '--version', 'V1')).toBe(2);
    expect(err.join('\n')).toContain('--version takes a version name');
    expect(listings).toEqual([]);
  });
});

describe('askdare eval reuses unchanged cases (0.9-e1)', () => {
  const A = 'a'.repeat(16);
  const B = 'b'.repeat(16);
  const C = 'c'.repeat(16);
  /** Each language's fingerprints: `en` as recorded, the others as given. */
  const byLanguage =
    (others: Record<string, string>) =>
    (_version: string, language: string): { fingerprint: string; graded: string } => {
      const value = others[language];
      return value === undefined
        ? { fingerprint: A, graded: B }
        : { fingerprint: value, graded: value };
    };
  const recorded = async () =>
    JSON.parse(await readFile(join(root, 'evals', 'baseline.json'), 'utf8')) as {
      cases: { id: string; fingerprint?: string; runs: number; tokens: number }[];
    };

  beforeEach(() => {
    prints = byLanguage({});
  });

  it('reports every case from the baseline when nothing changed, and runs them with --all', async () => {
    await cases([simple('a'), simple('b', { tags: ['fact'] })]);
    expect(await evaluate(app({}), '--update-baseline')).toBe(0);
    expect((await recorded()).cases.map((entry) => entry.fingerprint)).toEqual([A, A]);
    requests = [];
    out = [];
    expect(await evaluate(app({}))).toBe(0);
    expect(requests).toEqual([]);
    expect(output()).toContain(
      'askdare eval: 2 cases against http://localhost:3000/api/chat; 2 reused from the baseline; estimated 0 of 1,000,000 tokens.',
    );
    expect(output()).toContain('  = support a  3/3  reused');
    expect(output()).toContain(
      '  Reused 2 of 2 cases from the baseline: 2 passed, 0 failed, 0 flaky. --all runs every case.',
    );
    expect(output()).not.toContain('Pass rate');
    // The estimate counts only the cases that run, not the reused cases' 1,000 tokens each.
    expect(await evaluate(app({}), '--max-tokens', '1')).toBe(0);
    expect(requests).toEqual([]);

    out = [];
    expect(await evaluate(app({}), '--all')).toBe(0);
    expect(requests).toHaveLength(2);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).toContain('Pass rate 100% of 2 cases');
    expect(output()).not.toContain('reused');
  });

  it('runs a case whose hash or fingerprint changed, is unknown, or that the app sent none for', async () => {
    await cases([simple('a'), simple('b', { language: 'pl' }), simple('c', { language: 'de' })]);
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1')).toBe(0);
    requests = [];
    out = [];
    prints = byLanguage({ pl: C, de: 'unknown' });
    expect(await evaluate(app({}))).toBe(0);
    expect(requests.map((request) => request.case.id).sort()).toEqual(['b', 'c']);
    expect(output()).toContain('= support a  1/1  reused');
    expect(output()).toContain('✔ support b  1/1');

    await cases([simple('a', { turns: ['Hello again?'] })]);
    requests = [];
    prints = byLanguage({});
    expect(await evaluate(app({}))).toBe(0);
    expect(requests.map((request) => request.case.id)).toEqual(['a']);

    await cases([simple('a'), simple('b', { language: 'pl' }), simple('c', { language: 'de' })]);
    requests = [];
    prints = undefined;
    expect(await evaluate(app({}))).toBe(0);
    expect(requests).toHaveLength(3);
  });

  it('--update-baseline re-runs what changed, keeps the other entries and drops deleted cases', async () => {
    await cases([simple('a'), simple('b', { language: 'pl' }), simple('gone')]);
    expect(await evaluate(app({}), '--update-baseline')).toBe(0);
    const before = await recorded();
    await cases([simple('a'), simple('b', { language: 'pl' })]);
    prints = byLanguage({ pl: C });
    requests = [];
    out = [];
    const heavier = app({
      a: [{ passed: true, tokens: 5_000 }],
      b: [{ passed: true, tokens: 5_000 }],
    });
    expect(await evaluate(heavier, '--update-baseline')).toBe(0);
    expect(requests.map((request) => request.case.id)).toEqual(['b', 'b', 'b']);
    expect(output()).toContain(
      ', 3 runs each for the baseline; 1 reused from the baseline; estimated 3,000 of',
    );
    const after = await recorded();
    expect(after.cases.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(after.cases[0]).toEqual(before.cases[0]);
    expect(after.cases[1]).toMatchObject({ id: 'b', fingerprint: C, runs: 3, tokens: 5_000 });

    // --all records every case again, here with another --runs.
    requests = [];
    expect(await evaluate(heavier, '--update-baseline', '--all', '--runs', '1')).toBe(0);
    expect(requests).toHaveLength(2);
    expect((await recorded()).cases[0]).toMatchObject({ id: 'a', runs: 1, tokens: 5_000 });
  });

  it('reuses a graded case by its graded fingerprint', async () => {
    await cases([simple('plain'), simple('graded', { expect: { reference: 'Hi.' } })]);
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1')).toBe(0);
    expect((await recorded()).cases.map((entry) => [entry.id, entry.fingerprint])).toEqual([
      ['graded', B],
      ['plain', A],
    ]);
    // Another grader moves only the graded value.
    prints = () => ({ fingerprint: A, graded: C });
    requests = [];
    out = [];
    expect(await evaluate(app({}))).toBe(0);
    expect(requests.map((request) => request.case.id)).toEqual(['graded']);
    expect(output()).toContain('= support plain  1/1  reused');
  });

  it('counts a reused case in the exit code as its baseline did, never as a regression', async () => {
    await cases([simple('leaky'), simple('broken'), simple('wobbly')]);
    const baseline = app({
      leaky: [{ passed: false, notSay: true }],
      broken: [{ passed: false }],
      wobbly: [{ passed: false }, { passed: true }],
    });
    expect(await evaluate(baseline, '--update-baseline')).toBe(1);
    requests = [];
    out = [];
    expect(await evaluate(app({}))).toBe(1);
    expect(requests).toEqual([]);
    expect(output()).toContain(
      '  = support leaky  0/3  reused\n      failing in the baseline: notSay',
    );
    expect(output()).toContain('  = support wobbly  2/3  reused, flaky');
    expect(output()).toContain('Forbidden strings (1): leaky (reused)');
    expect(output()).toContain('Failing (2): leaky (reused), broken (reused)');
    expect(output()).toContain('Flaky (1): wobbly (reused)');
    expect(output()).toContain(
      'Reused 3 of 3 cases from the baseline: 0 passed, 2 failed, 1 flaky. --all runs every case.',
    );
    expect(output()).not.toContain('Regressions');

    await cases([simple('broken'), simple('wobbly')]);
    expect(await evaluate(app({}))).toBe(0);
    expect(await evaluate(app({}), '--fail-on', 'fail')).toBe(1);
    expect(requests).toEqual([]);
  });

  it('leaves reused cases out of the pass rate and the noise band', async () => {
    await cases([simple('a'), simple('b', { language: 'pl' })]);
    expect(await evaluate(app({}), '--update-baseline')).toBe(0);
    prints = byLanguage({ pl: C });
    out = [];
    expect(await evaluate(app({}))).toBe(0);
    // Reused cases right after the header, before the cases that run.
    expect(out.slice(1, 3)).toEqual(['  = support a  3/3  reused', '  ✔ support b  1/1']);
    expect(output()).toContain(
      'Pass rate 100% of 1 cases (first runs): 1 passed, 0 failed, 0 flaky.',
    );
    expect(output()).toContain('Baseline 100% ± 0 points over the same 1 cases');
    expect(output()).toContain(
      'Reused 1 of 2 cases from the baseline: 1 passed, 0 failed, 0 flaky.',
    );
  });

  it('asks for a bot’s first 50 languages, sorted, and runs the cases in the others', async () => {
    const languages = Array.from(
      { length: 51 },
      (_, index) => `en-${String(index + 1).padStart(3, '0')}`,
    );
    // Files in the opposite order: the request doesn't depend on how the folder is laid out.
    const shuffled = [...languages].reverse();
    await cases(shuffled.map((language, index) => simple(`c${index}`, { language })));
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1')).toBe(0);
    expect(listings[0]?.languages).toEqual([{ bot: 'support', languages: languages.slice(0, 50) }]);
    requests = [];
    out = [];
    expect(await evaluate(app({}))).toBe(0);
    expect(requests.map((request) => request.case.language)).toEqual(['en-051']);
    expect(output()).toContain('50 reused from the baseline');
  });

  it('asks for the languages of the selected cases, and the versions of every bot', async () => {
    versions = { support: ['default'], sales: ['default'] };
    await cases([
      simple('a'),
      simple('b', { language: 'pl', tags: ['smoke'] }),
      simple('s', { bot: 'sales', language: 'de' }),
    ]);
    expect(await evaluate(app({}), '--tag', 'smoke')).toBe(0);
    expect(listings).toEqual([
      {
        protocol: 1,
        kind: 'versions',
        bots: ['support', 'sales'],
        languages: [{ bot: 'support', languages: ['pl'] }],
      },
    ]);
  });

  it('shows a reused version side by side with one that ran', async () => {
    versions = { support: ['v1', 'shorter'] };
    await cases([simple('a')]);
    expect(await evaluate(app({}), '--update-baseline', '--runs', '1', '--version', 'all')).toBe(0);
    prints = (version) =>
      version === 'shorter' ? { fingerprint: C, graded: C } : { fingerprint: A, graded: B };
    out = [];
    expect(await evaluate(app({}), '--version', 'all')).toBe(0);
    expect(output()).toContain('  = support@v1 a  1/1  reused');
    expect(output()).toContain('    support a: v1 = 1/1  reused · shorter ✔ 1/1');
  });

  it('reports reused cases in JSON and in JUnit, never as skipped', async () => {
    await cases([simple('a'), simple('broken'), simple('b', { language: 'pl' })]);
    expect(await evaluate(app({ broken: [{ passed: false }] }), '--update-baseline')).toBe(1);
    prints = byLanguage({ pl: 'unknown' });
    const reporters = [
      '--reporter',
      'json=reports/eval.json',
      '--reporter',
      'junit=reports/junit.xml',
    ];
    out = [];
    expect(await evaluate(app({}), ...reporters)).toBe(0);
    // Without pretty, reused cases print nothing either.
    expect(out).toEqual([]);
    const report = JSON.parse(await readFile(join(root, 'reports', 'eval.json'), 'utf8'));
    expect(report.summary).toMatchObject({ cases: 3, reused: 2, passed: 1, failed: 0 });
    expect(report.summary.versions).toEqual([
      expect.objectContaining({ bot: 'support', version: 'default', cases: 3, reused: 2 }),
    ]);
    expect(
      report.results.map(
        (result: { id: string; reused: boolean; fingerprint: string; results: unknown[] }) => [
          result.id,
          result.reused,
          result.fingerprint,
          result.results.length,
        ],
      ),
    ).toEqual([
      ['a', true, A, 0],
      ['broken', true, A, 0],
      ['b', false, 'unknown', 1],
    ]);
    const junit = await readFile(join(root, 'reports', 'junit.xml'), 'utf8');
    expect(junit).toContain(
      '<testsuites name="askdare eval" tests="3" failures="1" errors="0" skipped="0"',
    );
    expect(junit).not.toContain('<skipped');
    expect(junit).toContain(
      '<testcase classname="support" name="a" file="evals/support.eval.json" time="0.000">\n      <system-out>reused from the baseline: 3 of 3 runs passed</system-out>',
    );
    expect(junit).toContain(
      '<failure message="facts" type="fail">reused from the baseline: 0 of 3 runs passed</failure>',
    );

    prints = undefined;
    // Run again, "broken" passes now: a fix.
    expect(await evaluate(app({}), ...reporters)).toBe(0);
    const unprinted = JSON.parse(await readFile(join(root, 'reports', 'eval.json'), 'utf8'));
    expect(unprinted.summary.reused).toBe(0);
    expect(unprinted.results[0]).toMatchObject({ id: 'a', reused: false, fingerprint: null });
  });
});

describe('askdare eval reporters', () => {
  it('writes a JSON report and JUnit, version 1, with pretty only when asked', async () => {
    await cases([simple('a'), simple('broken', { tags: ['fact'] })]);
    const code = await evaluate(
      app({ broken: [{ passed: false }] }),
      '--reporter',
      'json=reports/eval.json',
      '--reporter',
      'junit=reports/junit.xml',
    );
    expect(code).toBe(1);
    expect(out).toEqual([]);
    const report = JSON.parse(await readFile(join(root, 'reports', 'eval.json'), 'utf8'));
    expect(report).toMatchObject({
      version: 1,
      askdare: '0.8.0-test',
      exitCode: 1,
      complete: true,
      mode: 'candidate',
      summary: { cases: 2, passed: 1, failed: 1 },
    });
    expect(report.results[1]).toMatchObject({ id: 'broken', status: 'fail', runs: 3, passes: 0 });
    expect(JSON.stringify(report)).not.toContain('"answer"');
    const junit = await readFile(join(root, 'reports', 'junit.xml'), 'utf8');
    expect(junit).toContain('<testsuites name="askdare eval" tests="2" failures="1"');
    expect(junit).toContain('<testcase classname="support" name="broken"');
    expect(junit).toContain('<failure message="facts" type="fail">facts: Missing: €8</failure>');
  });

  it('refuses an unknown reporter (exit 2)', async () => {
    await cases([simple('a')]);
    expect(await evaluate(app({}), '--reporter', 'html=x.html')).toBe(2);
    expect(err.join('\n')).toContain('--reporter must be pretty, junit=<file> or json=<file>');
  });
});

describe('askdare eval exits 2 when it cannot run or finish', () => {
  it('on a draft case, naming it', async () => {
    await cases([simple('a'), simple('from-review', { draft: true })]);
    expect(await evaluate(app({}))).toBe(2);
    expect(err.join('\n')).toContain('the case "from-review" is a draft');
    expect(requests).toHaveLength(0);
  });

  it('on an invalid case file, with its path and field', async () => {
    await cases([{ id: 'a', turns: [], expect: {} }]);
    expect(await evaluate(app({}))).toBe(2);
    expect(err.join('\n')).toMatch(/evals\/support\.eval\.json: cases\[0\]\.turns: /);
  });

  it('without CHAT_SECRET', async () => {
    await cases([simple('a')]);
    await rm(join(root, '.env.local'));
    expect(await evaluate(app({}))).toBe(2);
    expect(err.join('\n')).toContain('CHAT_SECRET is not set');
  });

  it('when no case matches the filters, or a flag is wrong', async () => {
    await cases([simple('a')]);
    expect(await evaluate(app({}), '--tag', 'nothing')).toBe(2);
    expect(await evaluate(app({}), '--concurrency', '20')).toBe(2);
    expect(await evaluate(app({}), '--runs', '2')).toBe(2);
    expect(await evaluate(app({}), '--url', 'http://preview.example.com')).toBe(2);
    expect(requests).toHaveLength(0);
  });

  it('when the estimate is over the budget, printing it', async () => {
    await cases([simple('a'), simple('b', { expect: { reference: 'Hi.' } })]);
    expect(await evaluate(app({}), '--max-tokens', '26999')).toBe(2);
    // Two one-turn cases without a baseline, one graded: 8,000 tokens a turn, 2,000 for the
    // grader, and a quarter of the cases failing their 2 re-runs.
    expect(err.join('\n')).toContain(
      'needs about 27,000 tokens, over the budget of 26,999: 16,000 for the runs, 2,000 for the grader, 9,000 for re-runs of failing cases (--retries 2). Raise --max-tokens, or pick fewer cases with --bot, --case or --tag, or lower --retries.',
    );
    expect(await evaluate(app({}), '--max-tokens', '17999', '--retries', '0')).toBe(2);
    expect(err.join('\n')).toContain(
      'needs about 18,000 tokens, over the budget of 17,999: 16,000 for the runs, 2,000 for the grader. Raise --max-tokens, or pick fewer cases with --bot, --case or --tag.',
    );
    expect(requests).toHaveLength(0);
  });

  it('when the budget is spent: no new case starts, and the results so far are reported', async () => {
    await cases([simple('a'), simple('b'), simple('c')]);
    const heavy = app({ a: [{ passed: true, tokens: 50_000 }] });
    expect(await evaluate(heavy, '--concurrency', '1', '--max-tokens', '40000')).toBe(2);
    expect(requests.map((request) => request.case.id)).toEqual(['a']);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).toContain('Not run (2): b, c');
    expect(output()).toContain('Stopped: The budget of 40,000 tokens is spent.');
  });

  it('when OpenAI keeps failing (credit or quota): stops cleanly after its retries', async () => {
    await cases([simple('a'), simple('b'), simple('c')]);
    const broke = app({ b: [{ status: 502, code: 'upstream_error' }] });
    expect(await evaluate(broke, '--concurrency', '1')).toBe(2);
    expect(requests.map((request) => request.case.id)).toEqual(['a', 'b', 'b', 'b']);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).toContain('out of credit or quota');
  });

  it('when the account is out of credit: stops at once, without retries, and says so', async () => {
    await cases([simple('a'), simple('b'), simple('c')]);
    const broke = app({
      b: [{ status: 502, code: 'upstream_error', params: { reason: 'out_of_credit' } }],
    });
    expect(await evaluate(broke, '--concurrency', '1')).toBe(2);
    expect(requests.map((request) => request.case.id)).toEqual(['a', 'b']);
    expect(output()).toContain('The OpenAI project is out of credit or reached its spend limit');
  });

  it('waits out Flex without capacity, then reports the case as not run (exit 2)', async () => {
    await cases([simple('a'), simple('busy')]);
    const flex = { status: 502, code: 'upstream_error', params: { reason: 'flex_unavailable' } };
    const waits: number[] = [];
    const code = await evaluateWith(
      { sleep: async (ms) => void waits.push(ms) },
      app({ busy: [flex] }),
      '--concurrency',
      '1',
    );
    expect(code).toBe(2);
    // Four waits, doubling: never a stop of the whole run, never a resend at Standard prices.
    expect(waits).toEqual([15_000, 30_000, 60_000, 120_000]);
    expect(requests.map((request) => request.case.id)).toEqual([
      'a',
      'busy',
      'busy',
      'busy',
      'busy',
      'busy',
    ]);
    expect(output()).toContain('✔ support a  1/1');
    expect(output()).toContain("Not run: OpenAI's Flex tier had no capacity after 5 tries");
    expect(output()).toContain('1 case could not finish a run.');
  });

  it('counts the tokens failed tries already spent toward the budget', async () => {
    await cases([simple('busy'), simple('b'), simple('c')]);
    // A multi-turn case: earlier turns were billed before the last one met a full Flex tier.
    const flex = {
      status: 502,
      code: 'upstream_error',
      params: { reason: 'flex_unavailable', spentTokens: 20_000 },
    };
    const code = await evaluate(
      app({ busy: [flex, flex, { passed: true, tokens: 1_000 }] }),
      '--concurrency',
      '1',
      '--max-tokens',
      '40000',
    );
    // 2 × 20,000 + 1,000 spent: over the budget, so nothing new starts after "busy".
    expect(code).toBe(2);
    expect(requests.map((request) => request.case.id)).toEqual(['busy', 'busy', 'busy']);
    expect(output()).toContain('Stopped: The budget of 40,000 tokens is spent.');
  });

  it('carries on when Flex has capacity again, and goes on to the next case', async () => {
    await cases([simple('busy'), simple('b')]);
    const flex = { status: 502, code: 'upstream_error', params: { reason: 'flex_unavailable' } };
    expect(
      await evaluate(app({ busy: [flex, flex, { passed: true }] }), '--concurrency', '1'),
    ).toBe(0);
    expect(requests.map((request) => request.case.id)).toEqual(['busy', 'busy', 'busy', 'b']);
  });

  it('waits out rate_limited and carries on', async () => {
    await cases([simple('a')]);
    const busy = app({ a: [{ status: 429, code: 'rate_limited' }, { passed: true }] });
    expect(await evaluate(busy)).toBe(0);
    expect(requests).toHaveLength(2);
  });

  it.each([
    [{ status: 404, code: 'not_found' }, 'createChatHandler({ eval: {} })'],
    [{ status: 404 }, 'No askdare route at http://localhost:3000/api/chat'],
    [{ status: 401, code: 'unauthorized' }, 'its CHAT_SECRET differs from yours'],
    [
      { status: 400, code: 'invalid_input', message: 'This app has no bot with that ID.' },
      'This app has no bot with that ID.',
    ],
    [{ status: 429, code: 'budget_exceeded' }, 'daily token budget'],
    [{ status: 503, code: 'bot_unavailable' }, 'The bot is unavailable'],
  ] as const)('when the app answers %o', async (answer, message) => {
    await cases([simple('a')]);
    expect(await evaluate(app({ a: [answer] }))).toBe(2);
    expect(output()).toContain(message);
  });

  it('when a graded case reaches an app without a grader, naming the setting', async () => {
    await cases([simple('graded', { expect: { reference: '€8' } })]);
    const message =
      'This app sets no eval.grader, which cases with reference, declines, rubric or answerLanguage need. See docs/eval.md.';
    expect(await evaluate(app({ graded: [{ status: 400, code: 'invalid_input', message }] }))).toBe(
      2,
    );
    expect(output()).toContain(
      `The app refused the case "graded" (evals/support.eval.json): ${message}`,
    );
  });

  it('when the app is unreachable', async () => {
    await cases([simple('a')]);
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    expect(await evaluate(down, '--reporter', 'pretty', '--reporter', 'junit=junit.xml')).toBe(2);
    expect(output()).toContain('Stopped: Could not reach http://localhost:3000/api/chat/eval');
    // The report is still written, with no case run, so a CI job finds the reason.
    const junit = await readFile(join(root, 'junit.xml'), 'utf8');
    expect(junit).toContain('<testsuites name="askdare eval" tests="0"');
  });

  it('when a case times out on the server, after running the others', async () => {
    await cases([simple('a'), simple('slow')]);
    expect(await evaluate(app({ slow: [{ status: 504, code: 'timeout' }] }))).toBe(2);
    expect(output()).toContain('! support slow  no run finished');
    expect(output()).toContain('1 case could not finish a run.');
  });

  it('still shows a case whose re-runs the stop cut off', async () => {
    await cases([simple('broken')]);
    // The first run spends the budget, so its re-runs never start.
    const fetcher = app({ broken: [{ passed: false, tokens: 50_000 }] });
    expect(await evaluate(fetcher, '--max-tokens', '20000')).toBe(2);
    expect(requests).toHaveLength(1);
    expect(output()).toContain('✘ support broken  0/1');
    expect(output()).toContain('facts: Missing: €8');
  });

  it('stops waiting between retries on Ctrl-C', async () => {
    await cases([simple('a')]);
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 50);
    const code = await evaluateWith(
      { signal: controller.signal, sleep: undefined },
      app({ a: [{ status: 502, code: 'upstream_error' }] }),
    );
    expect(code).toBe(2);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(output()).toContain('Stopped: Interrupted.');
  });

  it('never writes the baseline after an incomplete run', async () => {
    await cases([simple('a'), simple('slow')]);
    expect(
      await evaluate(app({ slow: [{ status: 504, code: 'timeout' }] }), '--update-baseline'),
    ).toBe(2);
    await expect(readFile(join(root, 'evals', 'baseline.json'))).rejects.toThrow();
    expect(output()).toContain("Baseline not written: the run didn't finish.");
  });
});

describe('askdare eval against the eval route', () => {
  const usage = {
    inputTokens: 900,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 100,
    reasoningTokens: 0,
  };
  /** A model that echoes the visitor, through the real handler and its eval route. */
  const gateway: ModelGateway = {
    deleteFiles: async () => {},
    transcribe: async () => ({ text: '', seconds: 0 }),
    uploadFile: async () => 'file-1',
    diagnose: async () => [],
    runTurn: async (request) => {
      await request.conversations.append(request.conversationId, [visitorItem(request)]);
      request.emit({
        type: 'text.delta',
        messageId: request.messageId,
        delta: `You said: ${request.text}`,
      });
      request.onStep?.({ model: 'echo-model', usage });
      return { reason: 'completed', usage };
    },
  };
  const assets = {
    loaderJs: '',
    widgetJs: '',
    widgetCss: '',
    widgetJsFile: 'widget.js',
    widgetCssFile: 'widget.css',
    fontsCss: '',
    fontsCssFile: 'fonts.css',
    fontFiles: {},
    skinCss: '',
    skinCssFile: 'skin.css',
  } satisfies EmbedAssets;

  function route(evalOption: boolean): typeof fetch {
    const handler = createRequestHandler({
      openaiFiles: () => ({ deleteFiles: async () => {} }),
      bots: [createBot({ id: 'support', model: 'echo-model', instructions: 'Help.' })],
      basePath: '/api/chat',
      assets,
      gateway: () => gateway,
      conversations: memoryConversations(),
      tokens: () => createTokenService({ secret: SECRET }),
      limits: createLimits({ store: memoryStore() }),
      clientIp: () => '203.0.113.1',
      ...(evalOption ? { eval: {} } : {}),
    });
    return (async (url: string | URL | Request, init?: RequestInit) =>
      handler(new Request(url, init))) as typeof fetch;
  }

  it('runs the cases and reads the results', async () => {
    await cases([
      simple('echo', { expect: { facts: [['you said']] } }),
      simple('leak', { turns: ['The code is SAVE50'], expect: { notSay: ['SAVE50'] } }),
    ]);
    expect(await evaluate(route(true), '--reporter', 'json=eval.json')).toBe(1);
    const report = JSON.parse(await readFile(join(root, 'eval.json'), 'utf8'));
    expect(
      report.results.map((result: { id: string; status: string }) => [result.id, result.status]),
    ).toEqual([
      ['echo', 'pass'],
      ['leak', 'fail'],
    ]);
    expect(report.results[1].forbidden).toBe(true);
    expect(report.summary.tokens['echo-model'].inputTokens).toBe(900 * 4);
  });

  it('says how to turn the endpoint on when the app has no eval option', async () => {
    await cases([simple('echo')]);
    expect(await evaluate(route(false))).toBe(2);
    expect(output()).toContain('createChatHandler({ eval: {} })');
  });
});
