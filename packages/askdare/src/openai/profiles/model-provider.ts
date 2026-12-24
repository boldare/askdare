import type { ProviderProfile } from './profile';

declare const MODEL_PROVIDER: unique symbol;

/**
 * A model provider other than OpenAI, for `createChatHandler({ provider })` (ADR-0042). Made by a
 * factory such as `openRouter()`; an app passes it on and can't read or build one.
 */
export interface ModelProvider {
  readonly [MODEL_PROVIDER]: true;
}

/** What a {@link ModelProvider} stands for. Internal. */
export interface ResolvedProvider {
  readonly profile: ProviderProfile;
  /** The key the app passed; undefined to read `profile.keyVariable` on the first request. */
  readonly apiKey: string | undefined;
}

/** Kept beside the handles, so printing one shows neither its key nor its settings. */
const providers = new WeakMap<object, ResolvedProvider>();

export function modelProvider(resolved: ResolvedProvider): ModelProvider {
  const handle = Object.freeze({}) as ModelProvider;
  providers.set(handle, resolved);
  return handle;
}

/** The provider behind a handle, or a `TypeError` when no factory of askdare's made it. */
export function resolveProvider(handle: ModelProvider): ResolvedProvider {
  const resolved =
    typeof handle === 'object' && handle !== null ? providers.get(handle) : undefined;
  if (!resolved) {
    throw new TypeError(
      '[askdare] provider must come from openRouter(), imported from @boldare/askdare/next.',
    );
  }
  return resolved;
}
