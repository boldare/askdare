import type { EvalCase } from '../eval/format';
import type { EvalCheckVerdict } from '../protocol/eval';
import type { BaselineCase } from './eval-baseline';
import { hasGradedChecks, hashCase, type LoadedCase } from './eval-cases';
import type { EvalRun } from './eval-compare';

/* Builders for the eval CLI's tests. */

export function loaded(id: string, overrides: Partial<EvalCase> = {}, bot = 'support'): LoadedCase {
  const testCase: EvalCase = { id, turns: ['Hello?'], expect: {}, ...overrides };
  return {
    file: 'evals/support.eval.json',
    bot,
    language: 'en',
    case: testCase,
    hash: hashCase(bot, 'en', testCase),
    graded: hasGradedChecks(testCase.expect),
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
  } = {},
): EvalRun {
  const tokens = options.tokens ?? 1_000;
  return {
    protocol: 1,
    id,
    bot: 'support',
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
    ...(options.grader === undefined ? {} : { grader: options.grader }),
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
  item: LoadedCase,
  runs: number,
  passes: number,
  overrides: Partial<BaselineCase> = {},
): BaselineCase {
  return {
    bot: item.bot,
    id: item.case.id,
    hash: item.hash,
    runs,
    passes,
    failing: passes < runs ? ['facts'] : [],
    model: 'gpt-test',
    tokens: 1_000,
    ...overrides,
  };
}
