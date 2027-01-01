import type { TokenUsage } from './gateway';

export const ZERO_USAGE: TokenUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  reasoningTokens: a.reasoningTokens + b.reasoningTokens,
});

/** A position the server gave, or anything else it counts. */
export const isIndex = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/**
 * More than any one model call can use: the largest context windows hold about 2 million tokens. A
 * higher count is a broken answer, and settling it would use up the day's budgets.
 */
const MAX_CALL_TOKENS = 2_500_000;

/** A token count a budget can add up: anything else would break the day's counter. */
export const isCount = (value: unknown): value is number =>
  isIndex(value) && value <= MAX_CALL_TOKENS;

/** A provider's token counts, as it reported them: its word, not yet checked. */
export interface ReportedUsage {
  readonly inputTokens?: unknown;
  readonly outputTokens?: unknown;
  readonly cachedInputTokens?: unknown;
  readonly cacheWriteTokens?: unknown;
  readonly reasoningTokens?: unknown;
}

/**
 * A call's usage as askdare counts it, or undefined when it reports none, or no counts that can be
 * true. The details are optional, and one larger than its whole reads as zero.
 */
export function checkedUsage(usage: ReportedUsage | null | undefined): TokenUsage | undefined {
  const { inputTokens, outputTokens } = usage ?? {};
  if (!isCount(inputTokens) || !isCount(outputTokens)) return undefined;
  const part = (value: unknown, whole: number): number =>
    isCount(value) && value <= whole ? value : 0;
  return {
    inputTokens,
    cachedInputTokens: part(usage?.cachedInputTokens, inputTokens),
    cacheWriteTokens: part(usage?.cacheWriteTokens, inputTokens),
    outputTokens,
    reasoningTokens: part(usage?.reasoningTokens, outputTokens),
  };
}

/** The longest model name taken from a provider: it goes into reports and admin records. */
const MAX_MODEL_NAME = 200;

/** A model name a provider reported, or undefined when it isn't one a report can carry. */
export const modelName = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' && value.length <= MAX_MODEL_NAME ? value : undefined;
