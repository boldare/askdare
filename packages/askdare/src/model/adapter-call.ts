import { missingAttachmentText } from '../attachments/missing';
import type { ModelSettings } from '../bot/model-settings';
import { pageContextText } from '../conversations/page-context';
import type { StoredItem, StoredPart } from '../conversations/port';
import type { InlineFile } from '../gateway';
import type { RepliesMode } from '../turn/port';
import { ignorePromise } from './adapter-failure';
import type { CheckedAdapter, ModelSettingName } from './model-provider';
import type { ModelCall } from './port';

/** A JSON value an adapter can't change for the next call. */
export function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const each of Object.values(value)) frozen(each);
    Object.freeze(value);
  }
  return value;
}

/** How the adapter says a model handles `suggest_replies`, or undefined when it says nothing valid. */
export function modelReplies(checked: CheckedAdapter, model: string): RepliesMode | undefined {
  try {
    const described: unknown = checked.capabilities.model(model);
    ignorePromise(described);
    const replies =
      typeof described === 'object' && described !== null
        ? (described as { readonly replies?: unknown }).replies
        : undefined;
    return replies === 'after' || replies === 'before' || replies === 'off' ? replies : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the adapter marks a model `structuredOutputs: true`, so it may grade (ADR-0042). */
export function modelStructuredOutputs(checked: CheckedAdapter, model: string): boolean {
  try {
    const described: unknown = checked.capabilities.model(model);
    ignorePromise(described);
    return (
      typeof described === 'object' &&
      described !== null &&
      (described as { readonly structuredOutputs?: unknown }).structuredOutputs === true
    );
  } catch {
    return false;
  }
}

/** The bot's model settings as a call sends them: only those the adapter lists. */
export function callSettings(
  settings: ModelSettings,
  listed: readonly ModelSettingName[],
): ModelCall['settings'] {
  const { reasoningEffort, verbosity } = settings;
  return Object.freeze({
    ...(reasoningEffort !== undefined && listed.includes('model.reasoning.effort')
      ? { reasoningEffort }
      : {}),
    ...(verbosity !== undefined && listed.includes('model.verbosity') ? { verbosity } : {}),
  });
}

/** A part as the adapter gets it: text, a refusal, or a file whose bytes the call carries. */
function callPart(
  part: StoredPart,
  files: ReadonlyMap<string, InlineFile | undefined>,
): StoredPart | undefined {
  switch (part.type) {
    case 'text':
      return Object.freeze({
        type: 'text',
        text: part.text,
        ...(part.citations ? { citations: frozen(structuredClone(part.citations)) } : {}),
      });
    case 'refusal':
      return Object.freeze({ type: 'refusal', text: part.text });
    // The same text OpenAI's requests send for it, so a switch of provider changes nothing.
    case 'page_context':
      return Object.freeze({ type: 'text', text: pageContextText(part.text) });
    case 'file':
      // An OpenAI file, a file the store no longer has, or any file when the adapter reads none.
      if (part.location !== 'file-store' || files.get(part.fileId) === undefined) {
        return Object.freeze({ type: 'text', text: missingAttachmentText(part) });
      }
      return Object.freeze({ ...part });
    default:
      return undefined;
  }
}

/**
 * The items an adapter gets (ADR-0047, decisions 1 and 2): neutral items and its own native items,
 * never another provider's. Copies, frozen to the bottom, so an adapter can't change what the turn
 * or the store keeps.
 */
export function callItems(
  items: readonly StoredItem[],
  provider: string,
  files: ReadonlyMap<string, InlineFile | undefined>,
): readonly StoredItem[] {
  return Object.freeze(
    items.flatMap((item): StoredItem[] => {
      switch (item.type) {
        case 'message':
          return [
            Object.freeze({
              ...item,
              parts: Object.freeze(item.parts.flatMap((part) => callPart(part, files) ?? [])),
            }),
          ];
        case 'call':
        case 'call_output':
          return [Object.freeze({ ...item })];
        case 'native':
          if (item.provider !== provider) return [];
          return [
            Object.freeze({
              ...item,
              ...(item.covers ? { covers: Object.freeze([...item.covers]) } : {}),
              data: frozen(structuredClone(item.data)),
            }),
          ];
        default:
          return [];
      }
    }),
  );
}

/** The file store's files a call sends, by ID: only those with bytes. */
export function callFiles(files: ReadonlyMap<string, InlineFile | undefined>): ModelCall['files'] {
  const sent = new Map<string, InlineFile>();
  for (const [id, file] of files) if (file) sent.set(id, file);
  return sent;
}
