import type { EvalCase } from '../eval/format';
import type { EvalCheckVerdict } from '../protocol/eval';
import type { BaselineCase } from './eval-baseline';
import { hasGradedChecks, hashCase } from './eval-cases';
import type { EvalRun } from './eval-compare';
import type { VersionedCase } from './eval-versions';

/* Builders for the eval CLI's tests. */

export function loaded(
  id: string,
  overrides: Partial<EvalCase> = {},
  bot = 'support',
  version = 'default',
  fingerprint?: string,
): VersionedCase {
  const testCase: EvalCase = { id, turns: ['Hello?'], expect: {}, ...overrides };
  return {
    file: 'evals/support.eval.json',
    bot,
    version,
    language: 'en',
    case: testCase,
    hash: hashCase(bot, 'en', testCase),
    graded: hasGradedChecks(testCase.expect),
    ...(fingerprint === undefined ? {} : { fingerprint }),
  };
}

export function run(
  id: string,
  passed: boolean,
  options: {
    readonly checks?: readonly EvalCheckVerdict[];
    readonly tokens?: number;
    readonly model?: string;
    readonly grader?: number;
    readonly grading?: { readonly model: string; readonly tokens: number };
    readonly answer?: string;
    readonly version?: string;
  } = {},
): EvalRun {
  const tokens = options.tokens ?? 1_000;
  return {
    protocol: 1,
    id,
    bot: 'support',
    version: options.version ?? 'default',
    passed,
    checks: options.checks ?? [
      passed
        ? { check: 'facts', verdict: 'pass' }
        : { check: 'facts', verdict: 'fail', reason: 'Missing: €8' },
    ],
    warnings: [],
    outcome: 'answered',
    finishReason: 'completed',
    turns: 1,
    citations: [],
    tools: [],
    usage: {
      inputTokens: tokens - 100,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 100,
      reasoningTokens: 0,
    },
    model: options.model ?? 'gpt-test',
    durationMs: 1_200,
    grader: options.grader ?? 1,
    ...(options.grading === undefined
      ? {}
      : {
          grading: {
            model: options.grading.model,
            usage: {
              inputTokens: options.grading.tokens - 50,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 50,
              reasoningTokens: 0,
            },
          },
        }),
    ...(options.answer === undefined ? {} : { answer: options.answer }),
  };
}

export function entry(
  item: VersionedCase,
  runs: number,
  passes: number,
  overrides: Partial<BaselineCase> = {},
): BaselineCase {
  return {
    bot: item.bot,
    version: item.version,
    id: item.case.id,
    hash: item.hash,
    ...(item.fingerprint === undefined ? {} : { fingerprint: item.fingerprint }),
    runs,
    passes,
    failing: passes < runs ? ['facts'] : [],
    model: 'gpt-test',
    tokens: 1_000,
    ...overrides,
  };
}
