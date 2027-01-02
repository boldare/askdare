import type { StoredCitation } from '../conversations/port';
import type { TurnObserver } from '../gateway';
import { PassageLookup } from '../knowledge/passages';
import type { KnowledgeIndex, Passage } from '../knowledge/port';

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

/** A file a search returned, as the provider described it. */
export interface SearchedFile {
  readonly fileId: string;
  /** Its title, else its file name. */
  readonly title: string | undefined;
  /** Its page, when that is an http(s) link. */
  readonly url: string | undefined;
  /** Its knowledge path. */
  readonly path: string | undefined;
  /** The text the model read of it. */
  readonly text: string;
}

/** What a citation the provider put in the text points to: a file of its search, or a web page. */
export type CitedTarget =
  | { readonly kind: 'file'; readonly fileId: string }
  | { readonly kind: 'web'; readonly url: string };

/**
 * A file as a source to show: one source per page it links to, else per file, under its title,
 * its file name or "Document".
 */
export function fileSource(
  fileId: string,
  sources: KnowledgeSources,
  filename?: string | undefined,
): CitationSource {
  const source = sources.get(fileId);
  return {
    key: source?.url ? `url:${source.url}` : `file:${fileId}`,
    title: source?.title ?? filename ?? 'Document',
    url: source?.url,
  };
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
    const source = fileSource(fileId, sources);
    if (seen.has(source.key)) continue;
    seen.add(source.key);
    consulted.push(source);
  }
  return consulted;
}

/** A source as stored with the text that shows it. */
export const storedCitation = ({ title, url }: CitationSource): StoredCitation =>
  url ? { title, url } : { title };

/** Assigns stable [n] markers to sources across all steps of one turn. */
export class CitationRegistry {
  readonly #indices = new Map<string, number>();
  /** Files returned by this turn's searches, so citations can link to their pages. */
  readonly sources: KnowledgeSources = new Map();
  /** Passages of the bot's own index this turn can cite; undefined without one. */
  readonly passages: PassageLookup | undefined;
  /**
   * The observer of the eval path (ADR-0035), or of a chat turn whose check reads the sources
   * (ADR-0052, decision 4). Undefined otherwise, so the turn keeps no passage text.
   */
  readonly #observe: TurnObserver | undefined;
  /** For the observer: each searched file's knowledge path and the text the model read. */
  readonly #files = new Map<string, { readonly path: string | undefined; readonly text: string }>();
  /** Files and passages already reported as cited. */
  readonly #cited = new Set<string>();

  constructor(index?: KnowledgeIndex, observe?: TurnObserver) {
    this.passages = index ? new PassageLookup(index) : undefined;
    this.#observe = observe;
  }

  /** Remembers how to cite each file a search returned, and tells the observer. */
  addFileSearch(files: readonly SearchedFile[]): void {
    for (const { fileId, title, url } of files) this.sources.set(fileId, { title, url });
    const observe = this.#observe;
    if (!observe) return;
    for (const { fileId, path, text } of files) {
      const known = this.#files.get(fileId);
      this.#files.set(fileId, { path, text: known ? `${known.text}\n${text}` : text });
      observe.searched({ key: `file:${fileId}`, path, text });
    }
  }

  /** Remembers the passages a `search_knowledge` call returned, and tells the observer. */
  addPassages(passages: readonly Passage[]): void {
    this.passages?.add(passages);
    for (const passage of passages) {
      this.#observe?.searched({
        key: `passage:${passage.sourceId}`,
        path: passage.path,
        text: passage.text,
      });
    }
  }

  /** Tells the observer what a text annotation cites, once per file or link. */
  citedAnnotation(index: number, target: CitedTarget): void {
    const observe = this.#observe;
    if (!observe) return;
    if (target.kind === 'file') {
      const key = `file:${target.fileId}`;
      if (this.#cited.has(key)) return;
      this.#cited.add(key);
      const file = this.#files.get(target.fileId);
      observe.cited({ index, key, kind: 'file', path: file?.path, text: file?.text });
    } else {
      const key = `url:${target.url}`;
      if (this.#cited.has(key)) return;
      this.#cited.add(key);
      observe.cited({ index, key, kind: 'web', path: undefined, text: undefined });
    }
  }

  /** Tells the observer about a cited passage of the bot's own index, once per passage. */
  citedPassage(index: number, passage: Passage): void {
    const key = `passage:${passage.sourceId}`;
    if (!this.#observe || this.#cited.has(key)) return;
    this.#cited.add(key);
    this.#observe.cited({ index, key, kind: 'passage', path: passage.path, text: passage.text });
  }

  /**
   * The files this turn's searches returned, for an answer without file annotations
   * (`consultedSources`). Never reported to the observer as cited.
   */
  consulted(): CitationSource[] {
    return consultedSources(this.sources.keys(), this.sources);
  }

  /** Returns the marker for a source and whether it is new. */
  register(key: string): { readonly index: number; readonly isNew: boolean } {
    const existing = this.#indices.get(key);
    if (existing !== undefined) return { index: existing, isNew: false };
    const index = this.#indices.size + 1;
    this.#indices.set(key, index);
    return { index, isNew: true };
  }

  /** Whether `[index]` is the marker of a source registered in this turn. */
  has(index: number): boolean {
    return Number.isInteger(index) && index >= 1 && index <= this.#indices.size;
  }
}
