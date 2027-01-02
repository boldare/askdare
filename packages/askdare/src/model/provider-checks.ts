import type { Bot } from '../bot/define-bot';
import type { ModelSettings, ReasoningEffort } from '../bot/model-settings';
import { checkHostedTools } from '../bot/web-search';
import type { ConversationStore } from '../conversations/port';
import { historyReader } from '../conversations/provider-history';
import type { ModelSettingName } from './model-provider';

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

/** A model the app named for a check of a bot's answers (ADR-0052, decision 4). */
export interface CheckModel {
  /** The option that names it, for the message, such as `guardrails.commitments.model`. */
  readonly setting: string;
  readonly model: string;
  readonly settings: ModelSettings;
}

/** Why a model ID is refused at startup, after "its model …", and what to do instead. */
export interface RefusedModel {
  readonly problem: string;
  readonly fix: string;
}

/** What a provider other than OpenAI's default says about itself, for the startup checks. */
export interface CheckedProvider {
  /** Its name in messages to the developer. */
  readonly label: string;
  /** The model settings it honours. */
  readonly modelSettings: readonly ModelSettingName[];
  /** The values of `model.reasoning.effort` it takes. Absent: every value. */
  readonly reasoningEfforts?: readonly ReasoningEffort[] | undefined;
  /** Whether it reads images and PDFs sent inline, from the app's file store (ADR-0037). */
  readonly inlineFiles: boolean;
  /** Why bots and the grader may not use a model ID. Absent: no model is refused. */
  readonly refusedModel?: ((id: string) => RefusedModel | undefined) | undefined;
  /**
   * Whether a model follows a JSON schema, so it may grade or check. Absent: neither `eval.grader`
   * nor a check's model is checked.
   */
  readonly structuredOutputs?: ((id: string) => boolean) | undefined;
}

/** Why the provider doesn't take a model's settings, and the efforts it takes when that is why. */
interface UnsupportedSetting {
  readonly problem: string;
  readonly efforts?: readonly ReasoningEffort[] | undefined;
}

/** The first of a model's settings that the provider doesn't honour, by its `defineBot` name. */
function unsupportedSetting(
  settings: ModelSettings,
  provider: CheckedProvider,
): UnsupportedSetting | undefined {
  const set: ModelSettingName[] = [
    ...(settings.reasoningEffort === undefined ? [] : ['model.reasoning.effort' as const]),
    ...(settings.verbosity === undefined ? [] : ['model.verbosity' as const]),
  ];
  const name = set.find((each) => !provider.modelSettings.includes(each));
  if (name !== undefined) return { problem: `where askdare hasn't verified ${name}` };
  const effort = settings.reasoningEffort;
  const efforts = provider.reasoningEfforts;
  if (effort !== undefined && efforts !== undefined && !efforts.includes(effort)) {
    return { problem: `which doesn't take model.reasoning.effort '${effort}'`, efforts };
  }
  return undefined;
}

/** What to do about an unsupported setting of `defineBot`, `eval.grader` or a check's model. */
function settingFix(setting: UnsupportedSetting, where: string): string {
  const { efforts } = setting;
  if (efforts === undefined) return `Remove it from ${where}.`;
  const quoted = efforts.map((effort) => `'${effort}'`);
  const listed =
    quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}` : quoted.join('');
  return `Set it to ${listed}, or remove it from ${where}.`;
}

/**
 * Refuses, at startup, a bot that uses what its provider doesn't have (ADR-0042, decision 4):
 * nothing is silently dropped. A function of one bot and one provider, so that a resolver can run
 * it when it first returns a provider. A profile and an adapter get the same words. `checks` are
 * the models the bot's checks run on, held to the grader's rules.
 */
export function checkProviderSupport(
  bot: Bot,
  provider: CheckedProvider,
  setup: ProviderSetup,
  checks: readonly CheckModel[] = [],
): void {
  const { label } = provider;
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
      provider.inlineFiles
        ? 'Set files in createChatHandler, for example to s3Files() from @boldare/askdare-s3.'
        : `Turn attachments off: askdare hasn't verified images and PDFs on ${label} yet, with a file store either.`,
    );
  }
  if (bot.attachments && !provider.inlineFiles) {
    refuse("where askdare hasn't verified images and PDFs yet", 'Turn attachments off.');
  }
  if (bot.limits.compactAt !== undefined) {
    refuse(
      "but limits.compactAt uses OpenAI's compaction",
      'Remove it, and bound conversations with limits.maxTurns.',
    );
  }
  const checkModel = (model: string, whose: string): void => {
    const refused = provider.refusedModel?.(model);
    if (refused) refuse(`but ${whose} model "${model}" ${refused.problem}`, refused.fix);
  };
  checkModel(bot.model, 'its');
  const setting = unsupportedSetting(bot.modelSettings, provider);
  if (setting !== undefined) refuse(setting.problem, settingFix(setting, 'defineBot'));
  if (setup.eval?.serviceTier !== undefined) {
    refuse("but eval.serviceTier 'flex' is OpenAI's", 'Remove eval.serviceTier.');
  }
  const { structuredOutputs } = provider;
  /** A model that must follow a JSON schema: the grader's, or a check's. */
  const checkStructured = ({ setting, model, settings }: CheckModel): void => {
    // Only profiles and adapters have the flag: OpenAI has none.
    if (!structuredOutputs) return;
    checkModel(model, `${setting}'s`);
    if (!structuredOutputs(model)) {
      refuse(
        `but ${setting}'s model "${model}" isn't marked structuredOutputs: true in the provider's models`,
        `Pick a model with structured outputs, copy its entry from the docs, or remove ${setting}.`,
      );
    }
    const unsupported = unsupportedSetting(settings, provider);
    if (unsupported !== undefined) refuse(unsupported.problem, settingFix(unsupported, setting));
  };
  const grader = setup.eval?.grader;
  if (grader) checkStructured({ setting: 'eval.grader', ...grader });
  for (const each of checks) checkStructured(each);
}
