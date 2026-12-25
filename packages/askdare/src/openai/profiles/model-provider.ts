import type { ProviderProfile } from './profile';

declare const MODEL_PROVIDER: unique symbol;

/**
 * A model provider for `createChatHandler({ provider })` (ADR-0042, ADR-0047), made by a factory
 * such as `openai()` or `openRouter()`. An app passes it on and can't read or build one.
 */
export interface ModelProvider {
  readonly [MODEL_PROVIDER]: true;
}

/** What a {@link ModelProvider} of a profile stands for. Internal. */
export interface ResolvedProvider {
  readonly profile: ProviderProfile;
  /** The key the app passed; undefined to read `profile.keyVariable` on the first request. */
  readonly apiKey: string | undefined;
  /** Whether the app passed `apiKey`, even as undefined: then only that value may be used. */
  readonly keyGiven: boolean;
}

/** What an `openai()` handle stands for. Internal. */
export interface ResolvedOpenAI {
  readonly apiKey: string | undefined;
  readonly keyGiven: boolean;
  /** Checked already. Undefined: the SDK's default, or `OPENAI_BASE_URL` without a given key. */
  readonly baseURL: string | undefined;
}

/** Any handle, with the provider's name and the variable its key is read from. Internal. */
export type ResolvedHandle =
  | (ResolvedProvider & {
      readonly kind: 'profile';
      readonly label: string;
      readonly keyVariable: string;
    })
  | (ResolvedOpenAI & {
      readonly kind: 'openai';
      readonly label: 'OpenAI';
      readonly keyVariable: 'OPENAI_API_KEY';
    });

/** Kept beside the handles, so printing one shows neither its key nor its settings. */
const providers = new WeakMap<object, ResolvedHandle>();

function handleOf(resolved: ResolvedHandle): ModelProvider {
  const handle = Object.freeze({}) as ModelProvider;
  providers.set(handle, resolved);
  return handle;
}

export function modelProvider(resolved: ResolvedProvider): ModelProvider {
  const { label, keyVariable } = resolved.profile;
  return handleOf({ ...resolved, kind: 'profile', label, keyVariable });
}

export function openaiProvider(resolved: ResolvedOpenAI): ModelProvider {
  return handleOf({ ...resolved, kind: 'openai', label: 'OpenAI', keyVariable: 'OPENAI_API_KEY' });
}

/** The provider behind a handle, or undefined for a value no factory of askdare's made. */
export function handleOrUndefined(value: unknown): ResolvedHandle | undefined {
  return typeof value === 'object' && value !== null ? providers.get(value) : undefined;
}

/** The provider behind a handle of either kind, or a `TypeError`. */
export function resolveHandle(handle: ModelProvider): ResolvedHandle {
  const resolved = handleOrUndefined(handle);
  if (!resolved) {
    throw new TypeError(
      '[askdare] provider must come from openRouter() or openai(), imported from @boldare/askdare/next.',
    );
  }
  return resolved;
}

/** The profile behind a handle, or a `TypeError` when no profile's factory made it. */
export function resolveProvider(handle: ModelProvider): ResolvedProvider {
  const resolved = resolveHandle(handle);
  if (resolved.kind !== 'profile') {
    throw new TypeError('[askdare] Expected a provider profile, such as openRouter().');
  }
  return resolved;
}
