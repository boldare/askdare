import type { CitedSource, TurnObserver } from '../gateway';
import { CHECK_MAX_SOURCE_CHARS } from './bounds';

/** A source a check reads: what the model read of it, and whether the answer cited it. */
export interface CheckSource {
  readonly text: string;
  readonly cited: boolean;
  /** The `[n]` the visitor sees, when the answer cited it. */
  readonly marker?: string | undefined;
  /** The knowledge path `askdare kb sync` stored, when known. */
  readonly path?: string | undefined;
}

/** What a turn's searches and citations leave for a check. */
export interface SourceCollector {
  /** What a check passes to `streamTurn` as `observe`. */
  readonly observe: TurnObserver;
  /**
   * The sources, each key once: cited ones first, in the order cited, then those searched but
   * not cited, in the order read. Web citations and sources without text are left out.
   */
  sources(): readonly CheckSource[];
}

/**
 * Collects the sources of one chat turn for its check (ADR-0052, decisions 1 and 4). Web results
 * never support a statement, so the collector leaves them out.
 */
export function collectSources(): SourceCollector {
  const searched = new Map<string, { path: string | undefined; texts: string[] }>();
  const cited = new Map<string, CitedSource>();
  /** What the searches returned for one key, joined as the eval path joins them. */
  const searchedText = (key: string): string | undefined => searched.get(key)?.texts.join('\n');
  return {
    observe: {
      searched({ key, path, text }) {
        const known = searched.get(key);
        if (known) {
          known.texts.push(text);
          known.path ??= path;
        } else {
          searched.set(key, { path, texts: [text] });
        }
      },
      cited(citation) {
        if (citation.kind === 'web' || cited.has(citation.key)) return;
        cited.set(citation.key, citation);
      },
      dropped() {},
    },
    sources() {
      const sources: CheckSource[] = [];
      for (const { key, index, path, text } of cited.values()) {
        const read = text || searchedText(key);
        const where = path ?? searched.get(key)?.path;
        if (!read) continue;
        sources.push({
          text: read,
          cited: true,
          marker: `[${index}]`,
          ...(where === undefined ? {} : { path: where }),
        });
      }
      for (const [key, { path }] of searched) {
        const read = searchedText(key);
        if (cited.has(key) || !read) continue;
        sources.push({ text: read, cited: false, ...(path === undefined ? {} : { path }) });
      }
      return sources;
    },
  };
}

/**
 * The sources a check reads, in their order, up to 40,000 characters of text in all. The source
 * that crosses the limit is cut to what fits, and later ones are dropped.
 */
export function cutSources(sources: readonly CheckSource[]): CheckSource[] {
  const kept: CheckSource[] = [];
  let left = CHECK_MAX_SOURCE_CHARS;
  for (const source of sources) {
    if (left <= 0) break;
    const text = source.text.slice(0, left);
    kept.push(text === source.text ? source : { ...source, text });
    left -= text.length;
  }
  return kept;
}
