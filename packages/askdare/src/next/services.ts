import {
  handleOrUndefined,
  type ModelProvider,
  type ResolvedHandle,
} from '../openai/profiles/model-provider';

/** The services `createChatHandler` can take from a named provider (ADR-0047, decision 6). */
export type ServiceName = 'transcription' | 'moderation';

/** A function that picks the provider of a service for a bot, with a provider function's rules. */
export type ServiceResolver = (context: {
  readonly botId: string;
}) => ModelProvider | Promise<ModelProvider>;

/** An `openai()` handle checked when the route loads, or a function called for each operation. */
export type ServiceEntry =
  { readonly handle: object; readonly resolved: ResolvedHandle } | ServiceResolver;

/** The `services` option, checked. An entry is undefined when the app didn't set it. */
export interface CheckedServices {
  readonly transcription: ServiceEntry | undefined;
  readonly moderation: ServiceEntry | undefined;
}

const NAMES: readonly ServiceName[] = ['transcription', 'moderation'];

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function checkEntry(name: ServiceName, value: unknown): ServiceEntry | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'function') return value as ServiceResolver;
  const resolved = handleOrUndefined(value);
  if (resolved?.kind === 'openai') return { handle: value as object, resolved };
  // Never quotes the value: it could be a key passed by mistake.
  throw new TypeError(
    resolved
      ? `[askdare] services.${name} must be openai() from @boldare/askdare/next: ${resolved.label} has no ${name}.`
      : `[askdare] services.${name} must be openai(), or a function that returns one.`,
  );
}

/** Checks `services` when the route loads: a mistake there is a `TypeError`, as for `provider`. */
export function checkServices(value: unknown): CheckedServices {
  if (value === undefined) return { transcription: undefined, moderation: undefined };
  if (handleOrUndefined(value) !== undefined) {
    throw new TypeError(
      '[askdare] services takes a provider for each service, not one for all, such as { transcription: openai({ apiKey }), moderation: openai({ apiKey }) }.',
    );
  }
  if (!isPlainObject(value)) {
    throw new TypeError(
      '[askdare] services must be an object with transcription, moderation or both, such as { transcription: openai({ apiKey }) }.',
    );
  }
  const unknown = Object.keys(value).find((key) => !NAMES.includes(key as ServiceName));
  if (unknown !== undefined) {
    throw new TypeError(
      `[askdare] services has no "${unknown}": it takes transcription and moderation.`,
    );
  }
  return {
    transcription: checkEntry('transcription', value['transcription']),
    moderation: checkEntry('moderation', value['moderation']),
  };
}
