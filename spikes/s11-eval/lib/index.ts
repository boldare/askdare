/**
 * An in-process knowledge index with ADR-0025's search: embeddings (cosine) and full text fused by
 * reciprocal rank, text weight 0.3. Full text here is BM25 over a language-neutral tokenizer, the
 * stand-in for Postgres' `simple` configuration. Chunks come from S8's heading-aware chunker.
 * Brute force is fine at this size (S8 Q6: about 9 ms per query at 1k chunks).
 */
import type OpenAI from 'openai';
import { chunkDocument, embeddingInput } from './chunk.ts';
import { embed, saveEmbedCache } from './openai.ts';
import type { KnowledgeDocument } from './scan.ts';

export interface Passage {
  /** Stable across turns, as shipped (ADR-0025): "k" + 12 hex of the chunk hash. */
  readonly sourceId: string;
  readonly path: string;
  readonly title: string;
  readonly url: string | undefined;
  readonly section: string | undefined;
  readonly text: string;
}

const tokenize = (text: string): string[] => text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}][\p{L}\p{N}.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? [];

export class KnowledgeIndex {
  readonly passages: Passage[] = [];
  #vectors: number[][] = [];
  #terms: Map<string, number>[] = [];
  #lengths: number[] = [];
  #df = new Map<string, number>();
  #openai: OpenAI;
  queryCount = 0;

  private constructor(openai: OpenAI) {
    this.#openai = openai;
  }

  static async build(openai: OpenAI, documents: readonly KnowledgeDocument[]): Promise<KnowledgeIndex> {
    const index = new KnowledgeIndex(openai);
    const keys: string[] = [];
    const inputs: string[] = [];
    for (const d of documents) {
      for (const chunk of chunkDocument(d.title, d.text)) {
        const sourceId = `k${chunk.sha256.slice(0, 12)}`;
        if (index.passages.some((p) => p.sourceId === sourceId)) continue;
        index.passages.push({ sourceId, path: d.path, title: d.title, url: d.url, section: chunk.section, text: chunk.text });
        keys.push(chunk.sha256);
        inputs.push(embeddingInput(d.title, chunk));
      }
    }
    index.#vectors = (await embed(openai, keys, inputs)).map(normalizeVector);
    await saveEmbedCache();
    for (const input of inputs) {
      const counts = new Map<string, number>();
      const tokens = tokenize(input);
      for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
      index.#terms.push(counts);
      index.#lengths.push(tokens.length);
      for (const t of counts.keys()) index.#df.set(t, (index.#df.get(t) ?? 0) + 1);
    }
    return index;
  }

  #bm25(query: string): number[] {
    const n = this.passages.length;
    const avg = this.#lengths.reduce((a, b) => a + b, 0) / n;
    const terms = [...new Set(tokenize(query))];
    return this.#terms.map((counts, i) => {
      let score = 0;
      for (const t of terms) {
        const tf = counts.get(t);
        if (!tf) continue;
        const df = this.#df.get(t) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (this.#lengths[i]! / avg)));
      }
      return score;
    });
  }

  async search(query: string, maxResults: number): Promise<Passage[]> {
    this.queryCount += 1;
    const [q] = await embed(this.#openai, [`query:${query}`], [query]);
    const qv = normalizeVector(q!);
    const cosine = this.#vectors.map((v) => v.reduce((s, x, i) => s + x * qv[i]!, 0));
    const text = this.#bm25(query);
    const rank = (scores: number[]) => {
      const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
      const ranks = new Array<number>(scores.length).fill(Infinity);
      order.forEach(([s, i], r) => {
        if (s > 0) ranks[i] = r;
      });
      return ranks;
    };
    const vr = rank(cosine);
    const tr = rank(text);
    const fused = this.passages.map((_, i) => [1 / (60 + vr[i]!) + 0.3 / (60 + tr[i]!), i] as const);
    return fused
      .sort((a, b) => b[0] - a[0])
      .slice(0, maxResults)
      .map(([, i]) => this.passages[i]!);
  }

  byId(sourceId: string): Passage | undefined {
    return this.passages.find((p) => p.sourceId === sourceId);
  }
}

function normalizeVector(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}
