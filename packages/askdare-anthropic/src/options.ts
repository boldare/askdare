import { ANTHROPIC_BASE_URL, checkedBaseURL } from './base-url';

/** How askdare uses one Claude model. */
export interface AnthropicModel {
  /**
   * When the model may offer reply options, for a bot with `widget.replies: 'suggest'`: `before`
   * its answer (the default), which costs one more call on turns that offer them, or `off`.
   */
  readonly replies?: 'before' | 'off';
  /**
   * `true` lets this model grade eval runs (`eval.grader`) with Claude's structured outputs. Mark
   * only models whose structured outputs you checked.
   */
  readonly structuredOutputs?: boolean;
  /**
   * `true` lets Anthropic retry a refusal of this model on the model it recommends, a beta of its
   * API. Another model then answers, and every attempt is billed. Off by default.
   */
  readonly refusalFallback?: boolean;
}

export interface AnthropicOptions {
  /**
   * Default `process.env.ANTHROPIC_API_KEY`, read on the first request. A key given here is the
   * only one used: given as `undefined` or empty, the bot answers `bot_unavailable`.
   */
  readonly apiKey?: string | undefined;
  /**
   * Default `https://api.anthropic.com`, never `ANTHROPIC_BASE_URL`. An https URL, or http on this
   * machine.
   */
  readonly baseURL?: string | undefined;
  /** Settings by model ID, for the models that need any. The package names no model. */
  readonly models?: Readonly<Record<string, AnthropicModel>>;
}

/** The key as `anthropic()` got it: given, possibly empty, or left to the environment. */
export type KeySource =
  { readonly given: true; readonly key: string | undefined } | { readonly given: false };

/** The options as `anthropic()` checked them. Internal. */
export interface CheckedOptions {
  readonly key: KeySource;
  readonly baseURL: string;
  /** `replies` by model ID: only the models the app listed. */
  readonly replies: ReadonlyMap<string, 'before' | 'off'>;
  /** The models marked `structuredOutputs: true`. */
  readonly structuredOutputs: ReadonlySet<string>;
  /** The models marked `refusalFallback: true`. */
  readonly refusalFallback: ReadonlySet<string>;
}

export function invalidOption(option: string, problem: string): TypeError {
  return new TypeError(`[askdare] anthropic(): ${option} ${problem}.`);
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An unknown key is a typo that would leave a default in force without a word. */
function knownKeys(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  prefix: string,
): void {
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) {
    throw invalidOption(
      `${prefix}${extra}`,
      `is not one of its options: ${keys.slice(0, -1).join(', ')}${keys.length > 1 ? ' and ' : ''}${keys.at(-1) ?? ''}`,
    );
  }
}

/** What the model map says, by model ID. */
type CheckedModels = Pick<CheckedOptions, 'replies' | 'structuredOutputs' | 'refusalFallback'>;

const noModels = (): CheckedModels => ({
  replies: new Map(),
  structuredOutputs: new Set(),
  refusalFallback: new Set(),
});

function checkedModels(models: unknown): CheckedModels {
  if (!isObject(models)) throw invalidOption('models', 'must be an object of model IDs');
  const replies = new Map<string, 'before' | 'off'>();
  const structuredOutputs = new Set<string>();
  const refusalFallback = new Set<string>();
  for (const [id, entry] of Object.entries(models)) {
    const name = `models["${id}"]`;
    if (!isObject(entry)) throw invalidOption(name, 'must be an object');
    knownKeys(entry, ['replies', 'structuredOutputs', 'refusalFallback'], `${name}.`);
    const value = entry['replies'];
    if (value === 'after') {
      throw invalidOption(
        `${name}.replies`,
        "can't be 'after': asked for options after the answer, Sonnet and Opus lost 7 of 10 answers. Use 'before' or 'off'",
      );
    }
    if (value !== undefined && value !== 'before' && value !== 'off') {
      throw invalidOption(`${name}.replies`, "must be 'before' or 'off'");
    }
    if (value !== undefined) replies.set(id, value);
    const marked = entry['structuredOutputs'];
    if (marked !== undefined && typeof marked !== 'boolean') {
      throw invalidOption(`${name}.structuredOutputs`, 'must be true or false');
    }
    if (marked === true) structuredOutputs.add(id);
    const fallback = entry['refusalFallback'];
    if (fallback !== undefined && typeof fallback !== 'boolean') {
      throw invalidOption(`${name}.refusalFallback`, 'must be true or false');
    }
    if (fallback === true) refusalFallback.add(id);
  }
  return { replies, structuredOutputs, refusalFallback };
}

/**
 * Checks what `anthropic()` got, when it is called (ADR-0047, decision 7). Each problem is a
 * `TypeError` that names the option and never prints the key.
 */
export function checkedOptions(options: unknown): CheckedOptions {
  if (options === undefined) {
    return { key: { given: false }, baseURL: ANTHROPIC_BASE_URL, ...noModels() };
  }
  if (!isObject(options)) throw invalidOption('options', 'must be an object');
  knownKeys(options, ['apiKey', 'baseURL', 'models'], '');
  const given = Object.hasOwn(options, 'apiKey');
  const key = options['apiKey'];
  if (key !== undefined && typeof key !== 'string') {
    throw invalidOption('apiKey', 'must be a string');
  }
  return {
    key: given ? { given: true, key } : { given: false },
    baseURL:
      options['baseURL'] === undefined
        ? ANTHROPIC_BASE_URL
        : checkedBaseURL(options['baseURL'], invalidOption),
    ...(options['models'] === undefined ? noModels() : checkedModels(options['models'])),
  };
}
