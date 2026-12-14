import type { ConversationItem } from 'openai/resources/conversations/items';
import type { ResponseFileSearchToolCall } from 'openai/resources/responses/responses';
import { guardNoteAction } from '../conversations/guard-notes';
import type { StoredCitation, StoredPart } from '../conversations/port';
import { citationKey, type PassageLookup } from '../knowledge/passages';

const MAX_TITLE = 200;
const MAX_URL = 512;

/** Title and URL per file ID, from the attributes `askdare kb sync` stores with each file. */
export type KnowledgeSources = Map<
  string,
  { readonly title: string | undefined; readonly url: string | undefined }
>;

export interface CitationSource {
  /** Identity for de-duplication: files citing the same page collapse into one source. */
  readonly key: string;
  readonly title: string;
  readonly url: string | undefined;
}

const httpUrl = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= MAX_URL && /^https?:\/\/\S+$/i.test(value)
    ? value
    : undefined;

const label = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, MAX_TITLE) : undefined;

/** Remembers how to cite each file a search returned (needs `include: file_search_call.results`). */
export function addSources(call: ResponseFileSearchToolCall, sources: KnowledgeSources): void {
  for (const result of call.results ?? []) {
    if (!result.file_id) continue;
    sources.set(result.file_id, {
      title: label(result.attributes?.['title']) ?? label(result.filename),
      url: httpUrl(result.attributes?.['url']),
    });
  }
}

/**
 * Turns a text annotation into a source to show. Only http(s) links pass; unknown annotation
 * types are ignored because the SDK adds them in minor releases.
 */
export function citationSource(
  annotation: unknown,
  sources: KnowledgeSources,
): CitationSource | undefined {
  if (typeof annotation !== 'object' || annotation === null || !('type' in annotation)) {
    return undefined;
  }
  if (annotation.type === 'url_citation' && 'url' in annotation) {
    const url = httpUrl(annotation.url);
    if (!url) return undefined;
    const title = 'title' in annotation ? label(annotation.title) : undefined;
    return { key: `url:${url}`, title: title ?? url, url };
  }
  if (
    annotation.type === 'file_citation' &&
    'file_id' in annotation &&
    typeof annotation.file_id === 'string'
  ) {
    const source = sources.get(annotation.file_id);
    const filename = 'filename' in annotation ? label(annotation.filename) : undefined;
    return {
      key: source?.url ? `url:${source.url}` : `file:${annotation.file_id}`,
      title: source?.title ?? filename ?? 'Document',
      url: source?.url,
    };
  }
  return undefined;
}

/** How the text of a turn or of history finds what it cites. */
export interface CitationContext {
  /** Files of `file_search` results, by ID. */
  readonly sources: KnowledgeSources;
  /** Passages of the bot's own index, for its `[id]` markers; undefined without one. */
  readonly passages?: PassageLookup | undefined;
  /**
   * Sources an answer read but carries no annotation for, by the answer's OpenAI item ID (see
   * `consultedSources`); added after the text's own citations.
   */
  readonly consulted?: ReadonlyMap<string, readonly StoredCitation[]> | undefined;
}

/**
 * The files a turn's searches returned, as sources to show under an answer that has no file
 * annotation of its own (task 0.8.x-p5). OpenAI annotates only an answer written in the response
 * that ran `file_search`: when the model calls another tool first, the answer comes in a later
 * response with `annotations: []`, although it used the results. These are the files the model
 * read, not the ones it named, so the eval observer never hears of them as cited.
 */
export function consultedSources(
  fileIds: Iterable<string>,
  sources: KnowledgeSources,
): CitationSource[] {
  const seen = new Set<string>();
  const consulted: CitationSource[] = [];
  for (const fileId of fileIds) {
    const source = citationSource({ type: 'file_citation', file_id: fileId }, sources);
    if (!source || seen.has(source.key)) continue;
    seen.add(source.key);
    consulted.push(source);
  }
  return consulted;
}

/** A source as stored with the text that shows it. */
export const storedCitation = ({ title, url }: CitationSource): StoredCitation =>
  url ? { title, url } : { title };

/** Whether an output text cites a file through an annotation. */
export const citesFiles = (annotations: readonly unknown[]): boolean =>
  annotations.some(
    (annotation) =>
      typeof annotation === 'object' &&
      annotation !== null &&
      'type' in annotation &&
      annotation.type === 'file_citation',
  );

/**
 * Adds an answer's consulted sources to its last text part, after the citations it has: the order
 * the live answer numbered them in. A source the part already cites isn't added twice.
 */
export function withConsulted(
  parts: readonly StoredPart[],
  consulted: readonly StoredCitation[] | undefined,
): StoredPart[] {
  const last = parts.findLastIndex((part) => part.type === 'text');
  const part = parts[last];
  if (!consulted?.length || part?.type !== 'text') return [...parts];
  const keys = new Set((part.citations ?? []).map(citationKey));
  const added = consulted.filter((citation) => !keys.has(citationKey(citation)));
  if (added.length === 0) return [...parts];
  return parts.map((candidate, index) =>
    index === last ? { ...part, citations: [...(part.citations ?? []), ...added] } : candidate,
  );
}

/**
 * The consulted sources of each answer in a page of an OpenAI conversation, oldest first, by the
 * answer's item ID: the live turn's rule, read back from the items. A turn starts at a visitor's
 * message; a function call's output starts the next response of it. A turn's last assistant
 * message gets the files its earlier responses' searches returned when its own response searched
 * nothing and it cites no file. Messages after a guardrail's note (its replacement) are never the
 * model's answer; a handoff or form note that landed while the turn streamed changes nothing.
 */
export function consultedByAnswer(
  oldestFirst: readonly ConversationItem[],
  sources: KnowledgeSources,
): Map<string, StoredCitation[]> {
  const consulted = new Map<string, StoredCitation[]>();
  let files: string[] = [];
  let searched = false;
  let closed = false;
  let answer: { readonly id: string; readonly files: readonly string[] } | undefined;
  const settle = (): void => {
    if (!answer || answer.files.length === 0) return;
    const citations = consultedSources(answer.files, sources).map(storedCitation);
    if (citations.length > 0) consulted.set(answer.id, citations);
  };
  for (const item of oldestFirst) {
    if (item.type === 'message' && item.role === 'user') {
      settle();
      files = [];
      searched = false;
      closed = false;
      answer = undefined;
    } else if (item.type === 'message' && item.role === 'developer') {
      // Only a guardrail's verdict settles the answer: a handoff or form note may land mid-turn.
      const text = item.content
        .map((part) => (part.type === 'input_text' ? part.text : ''))
        .join('');
      if (guardNoteAction(text) !== undefined) closed = true;
    } else if (item.type === 'file_search_call') {
      for (const result of item.results ?? []) if (result.file_id) files.push(result.file_id);
      searched = true;
    } else if (item.type === 'function_call_output') {
      searched = false;
    } else if (item.type === 'message' && item.role === 'assistant' && !closed) {
      const cites = item.content.some(
        (part) => part.type === 'output_text' && citesFiles(part.annotations),
      );
      answer =
        typeof item.id === 'string' && !searched && !cites
          ? { id: item.id, files: [...files] }
          : undefined;
    }
  }
  settle();
  return consulted;
}

/**
 * The citations stored with one output text (ADR-0024, decision 8): the sources its file
 * annotations cite, and the passages its `[id]` markers cite, whose markers stay in the text.
 */
export function textCitations(
  text: string,
  annotations: readonly unknown[],
  { sources, passages }: CitationContext,
): StoredCitation[] {
  const files: StoredCitation[] = [];
  const seen = new Set<string>();
  for (const annotation of annotations) {
    const source = citationSource(annotation, sources);
    if (!source || seen.has(source.key)) continue;
    seen.add(source.key);
    files.push(source.url ? { title: source.title, url: source.url } : { title: source.title });
  }
  return [...files, ...(passages?.citationsOf(text) ?? [])];
}
