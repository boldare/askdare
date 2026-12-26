import type OpenAI from 'openai';
import { NotFoundError } from 'openai';
import { toResponseInputItem } from 'openai/lib/responses/ResponseInputItems';
import type { ConversationItem } from 'openai/resources/conversations/items';
import type {
  ConversationExport,
  ConversationExporter,
  ConversationExportOptions,
} from '../conversations/export';
import type { StoredItem } from '../conversations/port';
import { citedSourceIds } from '../knowledge/markers';
import { PassageLookup } from '../knowledge/passages';
import type { KnowledgeIndex, Passage } from '../knowledge/port';
import { SEARCH_KNOWLEDGE } from '../knowledge/tool';
import { UNTRUSTED } from '../tools/outputs';
import type { KnowledgeSources } from '../turn/citation-registry';
import { addSources, consultedByAnswer } from './citations';
import type { ConversationTags } from './conversation-store';
import { fromOpenAIError } from './errors';
import { fromConversationItem } from './items';

/** The Conversations API returns at most this many items per page. */
const PAGE_LIMIT = 100;

/** Index lookups per 100 items, as a history read makes per store page. */
const LOOKUPS_PER_PAGE = 200;

/**
 * What a call left without output gets, so the copy never holds a call the Responses API refuses
 * to replay (ADR-0051, decision 7). The same text as `openai/turn-port.ts` writes, which a test
 * checks: that file belongs to the turn loop and isn't changed for this.
 */
export const INTERRUPTED_OUTPUT: string = JSON.stringify({
  error: 'The previous request was interrupted.',
});

const timedOut = (signal: AbortSignal | undefined): boolean =>
  signal?.reason instanceof DOMException && signal.reason.name === 'TimeoutError';

/** An item's type as a plain string, since the SDK's union may not name it yet. */
const typeOf = (item: ConversationItem): string => (item as { readonly type: string }).type;

const idOf = (item: ConversationItem): string | undefined =>
  'id' in item && typeof item.id === 'string' && item.id !== '' ? item.id : undefined;

/** Every item of the conversation, oldest first, or `undefined` when a page can't be followed. */
async function allItems(
  client: OpenAI,
  id: string,
  signal: AbortSignal | undefined,
): Promise<ConversationItem[] | undefined> {
  const newestFirst: ConversationItem[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const page = await client.conversations.items.list(
      id,
      {
        order: 'desc',
        limit: PAGE_LIMIT,
        // Search results carry the titles and URLs that file citations link to.
        include: ['file_search_call.results'],
        ...(after === undefined ? {} : { after }),
      },
      signal ? { signal } : undefined,
    );
    newestFirst.push(...page.data);
    if (!page.has_more) return newestFirst.toReversed();
    const oldest = page.data.at(-1);
    after = oldest === undefined ? undefined : idOf(oldest);
    // An item without an ID can't be a cursor, and a cursor seen before would loop.
    if (after === undefined || seen.has(after)) return undefined;
    seen.add(after);
  }
}

/** The passages the stored `search_knowledge` outputs name, by source ID: title and section. */
function searchedPassages(
  items: readonly ConversationItem[],
): Map<string, { readonly title: string; readonly section?: string | undefined }> {
  const searches = new Set<string>();
  const passages = new Map<string, { readonly title: string; readonly section?: string }>();
  for (const item of items) {
    if (item.type === 'function_call' && item.name === SEARCH_KNOWLEDGE) searches.add(item.call_id);
    if (
      item.type !== 'function_call_output' ||
      typeof item.call_id !== 'string' ||
      !searches.has(item.call_id) ||
      typeof item.output !== 'string'
    ) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(item.output);
    } catch {
      continue;
    }
    const wrapper = (parsed as Record<string, unknown> | null)?.[UNTRUSTED];
    const results = (wrapper as Record<string, unknown> | null | undefined)?.['results'];
    if (!Array.isArray(results)) continue;
    for (const result of results as unknown[]) {
      if (typeof result !== 'object' || result === null) continue;
      const { id, title, section } = result as Record<string, unknown>;
      if (typeof id !== 'string' || typeof title !== 'string') continue;
      passages.set(id.toLowerCase(), typeof section === 'string' ? { title, section } : { title });
    }
  }
  return passages;
}

/** Never asked: a lookup without an index only holds the passages the search outputs named. */
const unread = (): Promise<never> => Promise.reject(new Error('No knowledge index was given.'));
const NO_INDEX: KnowledgeIndex = {
  sync: unread,
  search: unread,
  passage: unread,
  clear: unread,
  diagnose: unread,
};

/**
 * The passages the answers cite (ADR-0051, decision 5): the title from the stored search output,
 * the link from the index when one is given and still has the passage. An ID found nowhere is
 * dropped, as history drops it.
 */
async function citedPassages(
  items: readonly ConversationItem[],
  index: KnowledgeIndex | undefined,
  signal: AbortSignal | undefined,
): Promise<PassageLookup | undefined> {
  const cited = new Set<string>();
  for (const item of items) {
    if (item.type !== 'message' || item.role !== 'assistant') continue;
    for (const part of item.content) {
      if (part.type === 'output_text') for (const id of citedSourceIds(part.text)) cited.add(id);
    }
  }
  if (cited.size === 0) return undefined;
  const lookups = index ? LOOKUPS_PER_PAGE * Math.max(1, Math.ceil(items.length / PAGE_LIMIT)) : 0;
  const lookup = new PassageLookup(index ?? NO_INDEX, lookups);
  await lookup.resolve([...cited], signal);
  const searched = searchedPassages(items);
  lookup.add(
    [...cited].flatMap((sourceId): Passage[] => {
      const stored = searched.get(sourceId);
      if (!stored) return [];
      const found = lookup.get(sourceId);
      return [
        {
          sourceId,
          path: found?.path ?? '',
          title: stored.title,
          url: found?.url,
          section: stored.section ?? found?.section,
          text: '',
        },
      ];
    }),
  );
  return lookup;
}

/** The stored items of a conversation's items, and how many were left out. */
async function mapItems(
  items: readonly ConversationItem[],
  index: KnowledgeIndex | undefined,
  signal: AbortSignal | undefined,
): Promise<{ readonly items: StoredItem[]; readonly leftOut: number }> {
  // Over every page: an answer's sources can be on the page before it.
  const sources: KnowledgeSources = new Map();
  for (const item of items) if (item.type === 'file_search_call') addSources(item, sources);
  const consulted = consultedByAnswer(items, sources);
  const passages = await citedPassages(items, index, signal);
  const context = { sources, passages, consulted };

  // The position of each call's last output that is kept, to find the calls left open.
  const answered = new Map<string, number>();
  items.forEach((item, position) => {
    if (
      item.type === 'function_call_output' &&
      typeof item.output === 'string' &&
      typeof item.call_id === 'string' &&
      idOf(item) !== undefined
    ) {
      answered.set(item.call_id, position);
    }
  });

  const stored: StoredItem[] = [];
  let leftOut = 0;
  items.forEach((item, position) => {
    const type = typeOf(item);
    // Replay needs the model family that wrote it, which items don't say (decision 7).
    if (type === 'reasoning') return;
    const id = idOf(item);
    if (id === undefined) {
      leftOut += 1;
      return;
    }
    if (item.type === 'file_search_call' || item.type === 'web_search_call') {
      let data: unknown;
      try {
        data = toResponseInputItem(item);
      } catch {
        data = null;
      }
      if (data === null || data === undefined) leftOut += 1;
      else stored.push({ id, type: 'native', provider: 'openai', data });
      return;
    }
    const kept =
      (item.type === 'message' &&
        (item.role === 'user' || item.role === 'assistant' || item.role === 'developer')) ||
      item.type === 'function_call' ||
      (item.type === 'function_call_output' &&
        typeof item.output === 'string' &&
        typeof item.call_id === 'string');
    if (!kept) {
      leftOut += 1;
      return;
    }
    stored.push(fromConversationItem(item, context));
    if (item.type === 'function_call' && (answered.get(item.call_id) ?? -1) < position) {
      // Derived from the call's ID, so every export of the source gives the same IDs.
      stored.push({
        id: `${id}_interrupted`,
        type: 'call_output',
        callId: item.call_id,
        output: INTERRUPTED_OUTPUT,
      });
    }
  });
  return { items: stored, leftOut };
}

/**
 * Reads a whole OpenAI conversation to import it into an item store (ADR-0051, decisions 4 to 7).
 * `tags` reads the bot and owner as `info()` does. `updatedAt` is the time of the export: OpenAI
 * reports no last activity, so callers that know one replace it.
 */
export function createConversationExporter(
  client: () => OpenAI,
  tags: (metadata: unknown) => ConversationTags,
): ConversationExporter {
  return async (
    id: string,
    options: ConversationExportOptions = {},
  ): Promise<ConversationExport> => {
    const { index, signal } = options;
    try {
      const openai = client();
      const conversation = await openai.conversations.retrieve(id, signal ? { signal } : undefined);
      const { botId, owner } = tags(conversation.metadata);
      // The project may hold other apps' conversations.
      if (!botId) return { outcome: 'not_askdare' };
      const items = await allItems(openai, id, signal);
      // Only the model that wrote a compaction item can read what came before it.
      if (items === undefined || items.some((item) => typeOf(item) === 'compaction')) {
        return { outcome: 'refused' };
      }
      const mapped = await mapItems(items, index, signal);
      return {
        outcome: 'found',
        conversation: {
          id: conversation.id,
          botId,
          owner: owner ?? '',
          createdAt: conversation.created_at * 1000,
          updatedAt: Date.now(),
          items: mapped.items,
        },
        leftOut: mapped.leftOut,
      };
    } catch (error) {
      if (error instanceof NotFoundError) return { outcome: 'not_found' };
      throw fromOpenAIError(error, timedOut(signal));
    }
  };
}
