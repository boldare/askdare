import { EFFORTS, type ReasoningEffort } from '../bot/model-settings';
import type { ModelAdapter, ModelCapabilities } from './port';

declare const MODEL_PROVIDER: unique symbol;

/**
 * A model provider for `createChatHandler({ provider })` (ADR-0042, ADR-0047), made by a factory
 * such as `openai()` or `openRouter()`, or by `modelProvider(adapter)` for an adapter of your own.
 * An app passes it on and can't read or build one.
 */
export interface ModelProvider {
  readonly [MODEL_PROVIDER]: true;
}

/** A `defineBot` name of a model setting that a provider may honour (ADR-0036). */
export type ModelSettingName = 'model.reasoning.effort' | 'model.verbosity';

/**
 * The IDs that mark the native items of askdare's own providers (ADR-0042, decision 0). An
 * adapter with one of them would get OpenAI's encrypted reasoning, or hand its own content to
 * OpenAI.
 */
export const RESERVED_PROVIDER_IDS: readonly string[] = ['openai', 'openrouter'];

/**
 * An adapter as `modelProvider()` checked it, with copies of what it read, so a later change to the
 * adapter can't get around the checks. Internal.
 */
export interface CheckedAdapter {
  readonly id: string;
  readonly version: string;
  readonly label: string;
  readonly appendOnly: boolean;
  readonly inlineFiles: boolean;
  readonly modelSettings: readonly ModelSettingName[];
  /** The efforts the adapter sends, without repeats. Undefined: every effort. */
  readonly reasoningEfforts: readonly ReasoningEffort[] | undefined;
  /** What a call may write when the bot sets no `limits.maxOutputTokens`. The budget holds it. */
  readonly defaultMaxOutputTokens: number;
  /** The capabilities object as checked: `model` is called on it. */
  readonly capabilities: ModelCapabilities;
  /** The adapter as the app passed it: its methods are called on it. */
  readonly adapter: ModelAdapter;
}

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const SETTINGS: readonly ModelSettingName[] = ['model.reasoning.effort', 'model.verbosity'];
const KNOWN_EFFORTS: readonly string[] = EFFORTS;
/** The range of `limits.maxOutputTokens`, so a default sizes a reservation as a bot's limit would. */
const MIN_OUTPUT_TOKENS = 16;
const MAX_OUTPUT_TOKENS = 128_000;

/** Kept beside the handles, so printing one shows nothing of its adapter. */
const adapters = new WeakMap<object, CheckedAdapter>();

const invalid = (problem: string): TypeError =>
  new TypeError(`[askdare] modelProvider(): ${problem}`);

/** One line of 1 to 64 characters. */
const isShortLine = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= 64 &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

/**
 * A handle for `createChatHandler({ provider })` from an adapter of your own (ADR-0047, decision
 * 1). Throws a `TypeError` when the adapter isn't one, without printing any of it.
 *
 * ```ts
 * createChatHandler({ bots, conversations, provider: modelProvider(myAdapter) });
 * ```
 *
 * @experimental A minor release may change it until 1.0.
 */
export function modelProvider(adapter: ModelAdapter): ModelProvider {
  if (typeof adapter !== 'object' || adapter === null) {
    throw invalid('the adapter must be an object.');
  }
  for (const method of ['respond', 'classify', 'diagnose'] as const) {
    if (typeof adapter[method] !== 'function') {
      throw invalid(`the adapter's ${method} must be a function.`);
    }
  }
  const { id, version, label, capabilities } = adapter;
  if (typeof id !== 'string' || !ID.test(id)) {
    throw invalid(
      "the adapter's id must be 1 to 32 lowercase letters, digits or hyphens, starting with a letter.",
    );
  }
  if (RESERVED_PROVIDER_IDS.includes(id)) {
    throw invalid(
      "the adapter's id is reserved for a provider askdare ships. Use your provider's own name.",
    );
  }
  if (!isShortLine(version)) {
    throw invalid("the adapter's version must be one line of 1 to 64 characters.");
  }
  if (!isShortLine(label)) {
    throw invalid("the adapter's label must be one line of 1 to 64 characters.");
  }
  if (typeof capabilities !== 'object' || capabilities === null) {
    throw invalid("the adapter's capabilities must be an object.");
  }
  const { appendOnly, inlineFiles, modelSettings, reasoningEfforts, defaultMaxOutputTokens } =
    capabilities;
  if (typeof appendOnly !== 'boolean') {
    throw invalid('capabilities.appendOnly must be true or false.');
  }
  if (typeof inlineFiles !== 'boolean') {
    throw invalid('capabilities.inlineFiles must be true or false.');
  }
  if (
    !Array.isArray(modelSettings) ||
    !modelSettings.every((name: unknown) => SETTINGS.includes(name as ModelSettingName))
  ) {
    throw invalid(
      "capabilities.modelSettings must be a list of 'model.reasoning.effort' and 'model.verbosity'.",
    );
  }
  if (
    reasoningEfforts !== undefined &&
    !(
      Array.isArray(reasoningEfforts) &&
      reasoningEfforts.length > 0 &&
      reasoningEfforts.every(
        (effort: unknown) => typeof effort === 'string' && KNOWN_EFFORTS.includes(effort),
      )
    )
  ) {
    throw invalid(
      `capabilities.reasoningEfforts must be a list of at least one of ${EFFORTS.map((effort) => `'${effort}'`).join(', ')}, or left out.`,
    );
  }
  if (
    !Number.isSafeInteger(defaultMaxOutputTokens) ||
    defaultMaxOutputTokens < MIN_OUTPUT_TOKENS ||
    defaultMaxOutputTokens > MAX_OUTPUT_TOKENS
  ) {
    throw invalid('capabilities.defaultMaxOutputTokens must be a whole number from 16 to 128,000.');
  }
  if (typeof capabilities.model !== 'function') {
    throw invalid('capabilities.model must be a function.');
  }
  const handle = Object.freeze({}) as ModelProvider;
  adapters.set(
    handle,
    Object.freeze({
      id,
      version,
      label,
      appendOnly,
      inlineFiles,
      modelSettings: Object.freeze([...new Set<ModelSettingName>(modelSettings)]),
      reasoningEfforts:
        reasoningEfforts === undefined
          ? undefined
          : Object.freeze([...new Set<ReasoningEffort>(reasoningEfforts)]),
      defaultMaxOutputTokens,
      capabilities,
      adapter,
    }),
  );
  return handle;
}

/** The adapter behind a handle `modelProvider()` made, or undefined for any other value. */
export function adapterOf(value: unknown): CheckedAdapter | undefined {
  return typeof value === 'object' && value !== null ? adapters.get(value) : undefined;
}
