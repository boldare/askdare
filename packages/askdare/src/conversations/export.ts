import type { KnowledgeIndex } from '../knowledge/port';
import type { ConversationStore, ImportedConversation } from './port';

/** What reading one conversation out of a provider store gave (ADR-0051). */
export type ConversationExport =
  | {
      readonly outcome: 'found';
      readonly conversation: ImportedConversation;
      /** Items that can't be copied, such as types askdare doesn't write. Reasoning isn't counted. */
      readonly leftOut: number;
    }
  | { readonly outcome: 'not_found' }
  /** The project holds it, but askdare didn't create it: it has no `askdare_bot`. */
  | { readonly outcome: 'not_askdare' }
  /** It can't be copied faithfully, such as one with a compaction item (ADR-0051, decision 7). */
  | { readonly outcome: 'refused' };

export interface ConversationExportOptions {
  /** The bot's own index, so citations of its passages keep their links. */
  readonly index?: KnowledgeIndex | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Reads a whole conversation, every page of it, to import it into another store. */
export type ConversationExporter = (
  id: string,
  options?: ConversationExportOptions,
) => Promise<ConversationExport>;

const exporters = new WeakMap<ConversationStore, ConversationExporter>();

/**
 * Gives a provider store the reader that `importOnReturn` and `askdare migrate` copy from.
 * Internal: not part of the public port.
 */
export function withExport<Store extends ConversationStore>(
  store: Store,
  exporter: ConversationExporter,
): Store {
  exporters.set(store, exporter);
  return store;
}

/** The store's exporter, or undefined for a store nothing can be copied from. */
export function conversationExporter(store: ConversationStore): ConversationExporter | undefined {
  return exporters.get(store);
}
