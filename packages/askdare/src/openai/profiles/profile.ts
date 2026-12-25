/*
 * Provider profiles (ADR-0026, ADR-0042): everything that differs between OpenAI and another
 * server that speaks the Responses API, as data. The gateway reads it; without a profile it talks
 * to OpenAI, exactly as before.
 */

import type { RepliesMode } from '../../turn/port';

/** How one model behaves on a provider: an entry of the app's model map, with its defaults. */
export interface ProfileModel {
  readonly replies: RepliesMode;
  readonly promptCache: boolean;
  /** Whether it follows a JSON schema, so it may grade eval runs. */
  readonly structuredOutputs: boolean;
}

/** What an entry the app left out means. */
const DEFAULT_MODEL: ProfileModel = {
  replies: 'after',
  promptCache: false,
  structuredOutputs: false,
};

/** A `defineBot` name of a model setting that a provider may honour (ADR-0036). */
export type ModelSettingName = 'model.reasoning.effort' | 'model.verbosity';

/** What the provider does besides answering with text and function calls. */
export interface ProfileCapabilities {
  /** The model settings it honours. A bot that sets any other one is refused at startup. */
  readonly modelSettings: readonly ModelSettingName[];
  /** Whether it reads images and PDFs sent inline, from the app's file store (ADR-0037). */
  readonly inlineFiles: boolean;
}

/** What an error said, whichever way it came: an HTTP answer, or an event in a stream. */
export interface UpstreamFailure {
  /** The HTTP status; undefined for a failure inside a stream. */
  readonly status?: number | undefined;
  /** The provider's canonical error type, such as OpenRouter's `error_type`. */
  readonly type?: string | undefined;
  readonly code?: string | undefined;
  /** Only for matching, never for a log: it may quote the conversation. */
  readonly message: string;
  /** Which limit a refused payment hit. */
  readonly limitSource?: string | undefined;
  /** The request field the server refused, when it names one that isn't the input. */
  readonly field?: string | undefined;
  /** The answer named what a content check found; what it found stays out. */
  readonly contentBlocked?: boolean | undefined;
}

/**
 * What a failure means for the bot:
 * - `configuration`: every turn fails the same way until the operator acts (`bot_unavailable`);
 * - `too_long`: the conversation outgrew the model's context (`error.conversationTooLong`);
 * - `blocked`: a content check of the provider's account refused this message (`content_blocked`);
 * - `temporary`: another try may work (`upstream_error`, with the server's `Retry-After`).
 *
 * `advice` is for the developer and says what to do. For `configuration` it is the explanation;
 * for the other two it goes in the logged cause.
 */
export type Classification =
  | { readonly kind: 'configuration'; readonly advice: string }
  | { readonly kind: 'too_long' }
  | { readonly kind: 'blocked'; readonly advice: string }
  | { readonly kind: 'temporary'; readonly advice?: string | undefined };

/** Why a model ID is refused at startup, after "its model …", and what to do instead. */
export interface RefusedModel {
  readonly problem: string;
  readonly fix: string;
}

/** A server that speaks the Responses API, as the gateway sees it. */
export interface ProviderProfile {
  /** Marks the native items it wrote, so none is replayed to another provider; also in reports. */
  readonly id: string;
  /** Its name in messages to the developer. */
  readonly label: string;
  /** The environment variable its API key is read from. */
  readonly keyVariable: string;
  /** The factory an app calls, such as `openRouter`, to name a key given to it. */
  readonly factory: string;
  readonly baseURL: string;
  /** Sent with every request. */
  readonly headers: Readonly<Record<string, string>>;
  readonly capabilities: ProfileCapabilities;
  /** Whether the app's model map has this model. */
  configures(model: string): boolean;
  /** Why bots and the grader may not use this ID; undefined when they may. */
  refusedModel(id: string): RefusedModel | undefined;
  /** The ID the provider's list of models has for it. */
  listedModel(id: string): string;
  /** Whether an entry of that list picks another model for each request. */
  isRouter(entry: unknown): boolean;
  /** How the model behaves, from the app's map or the defaults. */
  model(id: string): ProfileModel;
  /** Fields a turn's request sends besides those of the Responses API that askdare sends. */
  turnFields(model: string): object;
  /** The same for a grader's request. */
  graderFields(model: string): object;
  classify(failure: UpstreamFailure): Classification;
  /** What the provider charged for one response, in US dollars; undefined when it doesn't say. */
  costUsd(usage: unknown): number | undefined;
}

/** What a preset gives {@link openResponses}: the profile, with the model map as the app wrote it. */
export interface OpenResponsesOptions
  extends Omit<ProviderProfile, 'configures' | 'model' | 'turnFields' | 'graderFields'> {
  readonly models: ReadonlyMap<string, Partial<ProfileModel>>;
  readonly turnFields: (model: ProfileModel) => object;
  readonly graderFields: (model: ProfileModel) => object;
}

/**
 * The general factory behind every preset (ADR-0042, decision 0): a second provider is another
 * call of this one, not other code. Internal until a second provider is verified.
 */
export function openResponses(options: OpenResponsesOptions): ProviderProfile {
  const { models, turnFields, graderFields, ...rest } = options;
  const model = (id: string): ProfileModel => ({ ...DEFAULT_MODEL, ...models.get(id) });
  return {
    ...rest,
    configures: (id) => models.has(id),
    model,
    turnFields: (id) => turnFields(model(id)),
    graderFields: (id) => graderFields(model(id)),
  };
}
