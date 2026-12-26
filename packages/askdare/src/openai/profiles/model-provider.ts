import { adapterOf, type CheckedAdapter, type ModelProvider } from '../../model/model-provider';
import type { ProviderProfile } from './profile';

export type { ModelProvider } from '../../model/model-provider';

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

/**
 * Any handle, with the provider's name and, but for an adapter's, the variable its key is read
 * from. An adapter keeps its own key. Internal.
 */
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
    })
  | { readonly kind: 'adapter'; readonly adapter: CheckedAdapter; readonly label: string };

/** Kept beside the handles, so printing one shows neither its key nor its settings. */
const providers = new WeakMap<object, ResolvedHandle>();

function handleOf(resolved: ResolvedHandle): ModelProvider {
  const handle = Object.freeze({}) as ModelProvider;
  providers.set(handle, resolved);
  return handle;
}

export function profileProvider(resolved: ResolvedProvider): ModelProvider {
  const { label, keyVariable } = resolved.profile;
  return handleOf({ ...resolved, kind: 'profile', label, keyVariable });
}

export function openaiProvider(resolved: ResolvedOpenAI): ModelProvider {
  return handleOf({ ...resolved, kind: 'openai', label: 'OpenAI', keyVariable: 'OPENAI_API_KEY' });
}

/** The provider behind a handle, or undefined for a value no factory of askdare's made. */
export function handleOrUndefined(value: unknown): ResolvedHandle | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const resolved = providers.get(value);
  if (resolved) return resolved;
  const adapter = adapterOf(value);
  return adapter ? { kind: 'adapter', adapter, label: adapter.label } : undefined;
}

/** The provider behind a handle of any kind, or a `TypeError`. */
export function resolveHandle(handle: ModelProvider): ResolvedHandle {
  const resolved = handleOrUndefined(handle);
  if (!resolved) {
    throw new TypeError(
      '[askdare] provider must come from openRouter() or openai(), imported from @boldare/askdare/next, or from modelProvider() of @boldare/askdare.',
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
