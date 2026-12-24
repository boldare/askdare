import { instructionsFor } from '../bot/versions';
import type { EvalInputsRequest } from '../gateway';
import { guardedInstructions } from '../turn/instructions';
import { modelSettingsParams } from './model-settings';
import type { ProviderProfile } from './profiles/profile';
import { responseTools } from './tools';

/**
 * What every step of an eval turn sends besides the conversation, built by the same functions as
 * the turn loop and `runStep`, so the eval fingerprint follows what is sent (ADR-0035, as built in
 * 0.9-e1). Throws when the instructions throw.
 */
export function evalInputs(
  { bot, version, context }: EvalInputsRequest,
  profile?: ProviderProfile,
): Readonly<Record<string, unknown>> {
  return {
    instructions: guardedInstructions(bot, instructionsFor(bot, version)(context)),
    tools: responseTools(bot, profile?.model(bot.model).replies),
    model: bot.model,
    settings: modelSettingsParams(bot.modelSettings),
    maxOutputTokens: bot.limits.maxOutputTokens,
    // Another provider, or other routing, is another model as far as a run can tell (ADR-0042).
    ...(profile ? { provider: profile.id, providerFields: profile.turnFields(bot.model) } : {}),
  };
}
