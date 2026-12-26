import { z } from 'zod';

/**
 * How long the model thinks before it answers (ADR-0036). Which values a model accepts depends on
 * the model: `npx @boldare/askdare doctor` sends the bot's settings and names one it rejects.
 */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** How long and detailed the answers are (ADR-0036). Depends on the model, like the effort. */
export type Verbosity = 'low' | 'medium' | 'high';

/**
 * A bot's model with its settings (ADR-0036). Unset settings aren't sent, so the model's own
 * defaults apply. Every model call of the bot sends the same settings: each step of a turn, its
 * last step and compaction, so the prompt cache holds.
 */
export interface BotModel {
  /** OpenAI model ID. */
  readonly id: string;
  readonly reasoning?: {
    /**
     * More effort takes longer and spends more output tokens, which count against
     * `limits.maxOutputTokens`: raise it with the effort. OpenAI recommends `low` for chat.
     */
    readonly effort: ReasoningEffort;
  };
  /** OpenAI's lever for answer length, better than asking for brevity in the instructions. */
  readonly verbosity?: Verbosity;
}

/** The settings of a bot's model, resolved. Unset means not sent. Internal. */
export interface ModelSettings {
  readonly reasoningEffort?: ReasoningEffort;
  readonly verbosity?: Verbosity;
}

/**
 * The log code of a turn that failed because the model rejected one of these settings: the chat
 * answers `bot_unavailable`, and the log names the setting (ADR-0036, decision 3).
 */
export const MODEL_SETTING_REJECTED = 'model_setting_rejected';

/** Closed lists: a new OpenAI value is a patch release that adds it (ADR-0036, settled 3). */
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const VERBOSITIES = ['low', 'medium', 'high'] as const;

const idSchema = z.string().trim().min(1, 'is required');
const objectSchema = z
  .object({
    id: idSchema,
    reasoning: z
      .object({ effort: z.enum(EFFORTS) })
      .strict()
      .optional(),
    verbosity: z.enum(VERBOSITIES).optional(),
  })
  .strict();

/**
 * `model`: an ID, or an ID with its settings. Checked by shape rather than as a union, so a typo
 * in a setting fails with its own path (`model.reasoning.effort`), not "invalid input".
 */
export const botModelSchema: z.ZodType<string | BotModel> = z
  .unknown()
  .superRefine((value, context) => {
    const schema = typeof value === 'object' && value !== null ? objectSchema : idSchema;
    for (const issue of schema.safeParse(value).error?.issues ?? []) {
      context.addIssue({ code: 'custom', message: issue.message, path: issue.path });
    }
  }) as z.ZodType<string | BotModel>;

/** The model ID of a validated `model`. */
export const modelId = (model: string | BotModel): string =>
  (typeof model === 'string' ? model : model.id).trim();

/** The settings of a validated `model`; a string has none. */
export function modelSettings(model: string | BotModel): ModelSettings {
  if (typeof model === 'string') return Object.freeze({});
  return Object.freeze({
    ...(model.reasoning ? { reasoningEffort: model.reasoning.effort } : {}),
    ...(model.verbosity ? { verbosity: model.verbosity } : {}),
  });
}

/** The settings in words, as `defineBot` names them: `reasoning.effort: low, verbosity: low`. */
export function describeModelSettings(settings: ModelSettings): string {
  return [
    settings.reasoningEffort && `reasoning.effort: ${settings.reasoningEffort}`,
    settings.verbosity && `verbosity: ${settings.verbosity}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** `high` and above; below `HIGH_EFFORT_MIN_OUTPUT_TOKENS` the answer may come back empty. */
const HIGH_EFFORTS: ReadonlySet<ReasoningEffort> = new Set(['high', 'xhigh', 'max']);

/**
 * Reasoning tokens are output tokens, so a high effort can spend all of `maxOutputTokens` before
 * any visible text (ADR-0036, decision 4). A judgement, not a measurement (settled 4).
 */
export const HIGH_EFFORT_MIN_OUTPUT_TOKENS = 4_096;

/** Whether the effort is high enough for `maxOutputTokens` to end answers before they start. */
export const effortOutrunsLimit = (settings: ModelSettings, maxOutputTokens: number): boolean =>
  settings.reasoningEffort !== undefined &&
  HIGH_EFFORTS.has(settings.reasoningEffort) &&
  maxOutputTokens < HIGH_EFFORT_MIN_OUTPUT_TOKENS;
