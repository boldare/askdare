import type { Bot } from '../../bot/define-bot';
import {
  type CheckModel,
  checkProviderSupport,
  type ProviderSetup,
} from '../../model/provider-checks';
import type { ProviderProfile } from './profile';

export type { ProviderSetup } from '../../model/provider-checks';

/**
 * Refuses, at startup, a bot that uses what its provider doesn't have (ADR-0042, decision 4):
 * nothing is silently dropped. A function of one bot and one provider, so that a resolver can run
 * it when it first returns a provider. A check's model needs `structuredOutputs: true`, as the
 * grader's does (ADR-0042, decision 8).
 */
export function checkBotOnProvider(
  bot: Bot,
  profile: ProviderProfile,
  setup: ProviderSetup,
  checks: readonly CheckModel[] = [],
): void {
  checkProviderSupport(
    bot,
    {
      label: profile.label,
      modelSettings: profile.capabilities.modelSettings,
      inlineFiles: profile.capabilities.inlineFiles,
      refusedModel: (id) => profile.refusedModel(id),
      structuredOutputs: (id) => profile.model(id).structuredOutputs,
    },
    setup,
    checks,
  );
}

/**
 * The models of the bots that the app's map leaves out, each once, as a warning: the library names
 * no models, so it can't know which are verified (ADR-0042, decision 3).
 */
export function unconfiguredModels(
  bots: readonly Bot[],
  profile: ProviderProfile,
): string | undefined {
  const models = [
    ...new Set(bots.map((bot) => bot.model).filter((model) => !profile.configures(model))),
  ];
  if (models.length === 0) return undefined;
  return `${profile.label}: ${models.map((model) => `"${model}"`).join(', ')} ${models.length === 1 ? "isn't" : "aren't"} in the provider's models, so the defaults apply. Copy the entry of a verified model from https://askdare.vercel.app/docs/providers#verified-models.`;
}
