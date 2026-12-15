import { instructionsFor } from '../bot/versions';
import type { EvalInputsRequest } from '../gateway';
import { guardedInstructions } from './guardrails';
import { modelSettingsParams } from './model-settings';
import { responseTools } from './tools';

/**
 * What every step of an eval turn sends besides the conversation, built by the same functions as
 * `runStep`, so the eval fingerprint follows what is sent (ADR-0035, as built in 0.9-e1). Throws
 * when the instructions throw.
 */
export function evalInputs({
  bot,
  version,
  context,
}: EvalInputsRequest): Readonly<Record<string, unknown>> {
  return {
    instructions: guardedInstructions(bot, instructionsFor(bot, version)(context)),
    tools: responseTools(bot),
    model: bot.model,
    settings: modelSettingsParams(bot.modelSettings),
    maxOutputTokens: bot.limits.maxOutputTokens,
  };
}
