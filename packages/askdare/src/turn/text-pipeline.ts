import { MarkerMerger } from '../citation-markers';
import { MarkerRewriter } from '../knowledge/markers';
import { citationKey, type PassageLookup, passageCitation } from '../knowledge/passages';
import type { ProtocolEvent } from '../protocol/events';
import type { CitationRegistry } from './citation-registry';

/**
 * What a step's streamed text goes through before the visitor sees it, whichever provider wrote
 * it: `[id]` markers of the bot's own index become `[n]` with their citation events, repeated
 * markers merge, and the rest goes out as `text.delta`.
 */
export class TextPipeline {
  readonly #messageId: string;
  readonly #emit: (event: ProtocolEvent) => void;
  readonly #citations: CitationRegistry;
  readonly #signal: AbortSignal | undefined;
  readonly #markers: MarkerMerger;
  /** Rewrites `[id]` markers of the bot's own index into `[n]`; undefined without one. */
  readonly #rewriter: MarkerRewriter | undefined;

  constructor(
    messageId: string,
    emit: (event: ProtocolEvent) => void,
    citations: CitationRegistry,
    signal?: AbortSignal,
  ) {
    this.#messageId = messageId;
    this.#emit = emit;
    this.#citations = citations;
    this.#signal = signal;
    this.#markers = new MarkerMerger((index) => citations.has(index));
    const passages = citations.passages;
    this.#rewriter = passages
      ? new MarkerRewriter((ids) => this.#resolvePassages(passages, ids))
      : undefined;
  }

  /**
   * Takes one delta. Returns a promise while a cited passage is looked up in the bot's index: await
   * it before the next delta, so text stays in order. Rewritten markers are registered before the
   * merger sees them, so their repeats merge.
   */
  push(delta: string): void | Promise<void> {
    if (this.#rewriter) {
      return this.#rewriter.push(delta).then((text) => this.#pushText(text));
    }
    this.#pushText(delta);
  }

  /** Sends what the rewriter and the merger still hold, at the end of the step. */
  flush(): void | Promise<void> {
    if (this.#rewriter) {
      return this.#rewriter.flush().then((text) => {
        this.#pushText(text);
        this.#emitText(this.#markers.flush());
      });
    }
    this.#emitText(this.#markers.flush());
  }

  #pushText(text: string): void {
    this.#emitText(this.#markers.push(text));
  }

  #emitText(delta: string): void {
    if (delta !== '') this.#emit({ type: 'text.delta', messageId: this.#messageId, delta });
  }

  /**
   * Looks up the cited IDs (this turn's results first, the index after) and returns each one's
   * `[n]`, announcing a source the first time it is cited. Unknown IDs are dropped and counted.
   */
  async #resolvePassages(
    passages: PassageLookup,
    ids: readonly string[],
  ): Promise<(id: string) => number | undefined> {
    await passages.resolve(ids, this.#signal);
    return (id) => {
      const passage = passages.get(id);
      if (!passage) {
        passages.unknown += 1;
        return undefined;
      }
      const citation = passageCitation(passage);
      const { index, isNew } = this.#citations.register(citationKey(citation));
      this.#citations.citedPassage(index, passage);
      if (isNew) {
        this.#emit({
          type: 'citation',
          messageId: this.#messageId,
          index,
          title: citation.title,
          url: citation.url,
        });
      }
      return index;
    };
  }
}
