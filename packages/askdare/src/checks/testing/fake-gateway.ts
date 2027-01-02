/* Test code only, never exported: a gateway whose check the test writes, and nothing else. */
import type { CheckResult, ModelGateway, TokenUsage } from '../../gateway';

export const CHECK_USAGE: TokenUsage = {
  inputTokens: 2_000,
  cachedInputTokens: 1_000,
  cacheWriteTokens: 0,
  outputTokens: 200,
  reasoningTokens: 120,
};

/** A result of the gateway's check, `ok` with the output unless the fields say otherwise. */
export const checkResult = (fields: Partial<CheckResult> = {}): CheckResult => ({
  outcome: 'ok',
  model: 'vendor/strict-2026',
  usage: CHECK_USAGE,
  ...fields,
});

/** A gateway that can only check, with `check` when given. */
export function checkGateway(check?: ModelGateway['check']): ModelGateway {
  const none = async (): Promise<never> => {
    throw new Error('Not in these tests.');
  };
  return {
    uploadFile: none,
    deleteFiles: none,
    transcribe: none,
    runTurn: none,
    diagnose: none,
    ...(check ? { check } : {}),
  };
}
