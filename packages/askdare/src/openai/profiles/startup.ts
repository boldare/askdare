import type { Bot } from '../../bot/define-bot';
import type { ModelSettings } from '../../bot/model-settings';
import { checkHostedTools } from '../../bot/web-search';
import type { ConversationStore } from '../../conversations/port';
import { historyReader } from '../../conversations/provider-history';
import type { ModelSettingName, ProviderProfile } from './profile';

/** What of the handler's setup a provider depends on. */
export interface ProviderSetup {
  readonly conversations: ConversationStore | undefined;
  /** Whether the app keeps attachments in its own file store. */
  readonly files: boolean;
  readonly eval:
    | {
        readonly grader: { readonly model: string; readonly settings: ModelSettings } | undefined;
        readonly serviceTier: 'flex' | undefined;
      }
    | undefined;
  /** Which entries of `services` the app set: those serve every bot, whatever its provider. */
  readonly services?: { readonly transcription: boolean; readonly moderation: boolean } | undefined;
}

/** The settings of a model that the provider doesn't honour, by their `defineBot` names. */
function unsupportedSetting(
  settings: ModelSettings,
  profile: ProviderProfile,
): ModelSettingName | undefined {
  const set: ModelSettingName[] = [
    ...(settings.reasoningEffort === undefined ? [] : ['model.reasoning.effort' as const]),
    ...(settings.verbosity === undefined ? [] : ['model.verbosity' as const]),
  ];
  return set.find((name) => !profile.capabilities.modelSettings.includes(name));
}

/**
 * Refuses, at startup, a bot that uses what its provider doesn't have (ADR-0042, decision 4):
 * nothing is silently dropped. A function of one bot and one provider, so that a resolver can run
 * it when it first returns a provider.
 */
export function checkBotOnProvider(bot: Bot, profile: ProviderProfile, setup: ProviderSetup): void {
  const { label } = profile;
  const refuse = (problem: string, fix: string): never => {
    throw new TypeError(`[askdare] Bot "${bot.id}" runs on ${label}, ${problem}. ${fix}`);
  };
  if (setup.conversations === undefined || historyReader(setup.conversations) !== undefined) {
    refuse(
      'which stores no conversations, so it needs a conversation store of your own',
      'Set conversations in createChatHandler, for example to postgresConversations() from @boldare/askdare-postgres.',
    );
  }
  if (bot.knowledge?.vectorStoreId !== undefined) {
    refuse(
      "but knowledge.vectorStoreId is searched by OpenAI's file_search",
      'Use knowledge.index, an index in your own database.',
    );
  }
  checkHostedTools([bot], { webSearch: false });
  if (bot.guardrails.moderation && setup.services?.moderation !== true) {
    refuse(
      "but moderation uses OpenAI's moderation model",
      'Set services.moderation in createChatHandler, such as openai({ apiKey }), or remove it and check messages in your own onInput and onOutput.',
    );
  }
  if (bot.voice && setup.services?.transcription !== true) {
    refuse(
      "but voice input uses OpenAI's transcription",
      'Set services.transcription in createChatHandler, such as openai({ apiKey }). Turn voice off otherwise.',
    );
  }
  if (bot.attachments && !setup.files) {
    refuse(
      'but attachments without a file store go to OpenAI Files',
      profile.capabilities.inlineFiles
        ? 'Set files in createChatHandler, for example to s3Files() from @boldare/askdare-s3.'
        : `Turn attachments off: askdare hasn't verified images and PDFs on ${label} yet, with a file store either.`,
    );
  }
  if (bot.attachments && !profile.capabilities.inlineFiles) {
    refuse("where askdare hasn't verified images and PDFs yet", 'Turn attachments off.');
  }
  if (bot.limits.compactAt !== undefined) {
    refuse(
      "but limits.compactAt uses OpenAI's compaction",
      'Remove it, and bound conversations with limits.maxTurns.',
    );
  }
  const checkModel = (model: string, whose: string): void => {
    const refused = profile.refusedModel(model);
    if (refused) refuse(`but ${whose} model "${model}" ${refused.problem}`, refused.fix);
  };
  checkModel(bot.model, 'its');
  const setting = unsupportedSetting(bot.modelSettings, profile);
  if (setting !== undefined) {
    refuse(`where askdare hasn't verified ${setting}`, 'Remove it from defineBot.');
  }
  if (setup.eval?.serviceTier !== undefined) {
    refuse("but eval.serviceTier 'flex' is OpenAI's", 'Remove eval.serviceTier.');
  }
  const grader = setup.eval?.grader;
  if (grader) {
    checkModel(grader.model, "eval.grader's");
    if (!profile.model(grader.model).structuredOutputs) {
      refuse(
        `but eval.grader's model "${grader.model}" isn't marked structuredOutputs: true in the provider's models`,
        'Pick a model with structured outputs, copy its entry from the docs, or remove eval.grader.',
      );
    }
    const graderSetting = unsupportedSetting(grader.settings, profile);
    if (graderSetting !== undefined) {
      refuse(`where askdare hasn't verified ${graderSetting}`, 'Remove it from eval.grader.');
    }
  }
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
