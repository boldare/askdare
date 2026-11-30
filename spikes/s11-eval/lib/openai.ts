/**
 * Everything in the spike that talks to OpenAI, plus the spend ledger. Model IDs and prices live
 * here and in the scripts' arguments only (checked 2026-11-29 on developers.openai.com/api/docs/
 * pricing, /models/gpt-6.1-terra, /guides/flex-processing and /guides/prompt-caching).
 */
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import OpenAI, { toFile } from 'openai';
import type { ResponseUsage } from 'openai/resources/responses/responses';
import type { KnowledgeDocument } from './scan.ts';

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 1536;
export const EMBEDDING_PRICE = 0.02;
export const FILE_SEARCH_CALL_PRICE = 2.5 / 1000;

/** USD per 1M tokens, Standard tier. Flex is half of Standard on terra and luna (no Flex on 6.2). */
export const PRICES: Record<string, { input: number; cached: number; output: number; flex: boolean }> = {
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5, flex: true },
  'gpt-6.1-terra': { input: 1, cached: 0.05, output: 5, flex: true },
  'gpt-6.2-sol': { input: 2, cached: 0.1, output: 10, flex: false },
  'gpt-6.2-astra': { input: 8, cached: 0.4, output: 40, flex: false },
};

const ROOT = join(import.meta.dirname, '..');

export function client(): OpenAI {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is missing: pass --env-file with a key (see FINDINGS.md, How to run).');
  }
  return new OpenAI({ timeout: 180_000, maxRetries: 4 });
}

/**
 * Cost of one response from its usage (prompt-caching guide: ordinary input at the input price,
 * cache reads at the cached price, 30-minute writes at 1.25x and 12-hour writes at 2.5x input).
 */
export function responseCost(model: string, usage: ResponseUsage | null | undefined, tier?: string | null): number {
  const price = PRICES[model];
  if (!price) throw new Error(`No price for ${model}`);
  if (!usage) return 0;
  const details = usage.input_tokens_details;
  const cached = details?.cached_tokens ?? 0;
  const write30 = details?.cache_write_tokens_details?.ttl_30m_tokens ?? details?.cache_write_tokens ?? 0;
  const write12 = details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
  const ordinary = Math.max(0, usage.input_tokens - cached - write30 - write12);
  const usd =
    (ordinary * price.input +
      cached * price.cached +
      write30 * price.input * 1.25 +
      write12 * price.input * 2.5 +
      usage.output_tokens * price.output) /
    1e6;
  return tier === 'flex' ? usd / 2 : usd;
}

// ---------------------------------------------------------------- spend ledger and budget

const LEDGER = join(ROOT, 'results/spend.jsonl');
let spent: number | undefined;

export async function totalSpent(): Promise<number> {
  if (spent !== undefined) return spent;
  spent = 0;
  if (existsSync(LEDGER)) {
    for (const line of (await readFile(LEDGER, 'utf8')).split('\n')) {
      if (line) spent += (JSON.parse(line) as { usd: number }).usd;
    }
  }
  return spent;
}

/** Records spend in batches so the ledger stays small: one line per label per flush. */
const pending = new Map<string, number>();
export async function charge(label: string, usd: number): Promise<void> {
  await totalSpent();
  spent! += usd;
  pending.set(label, (pending.get(label) ?? 0) + usd);
}
export async function flushSpend(): Promise<void> {
  if (pending.size === 0) return;
  await mkdir(join(ROOT, 'results'), { recursive: true });
  const at = new Date().toISOString();
  const lines = [...pending].map(([label, usd]) => JSON.stringify({ at, label, usd: Number(usd.toFixed(6)) }));
  pending.clear();
  await appendFile(LEDGER, `${lines.join('\n')}\n`);
}

export class BudgetExceeded extends Error {}
export async function assertBudget(cap: number): Promise<void> {
  const total = await totalSpent();
  if (total >= cap) throw new BudgetExceeded(`Spend ${total.toFixed(2)} USD reached the cap of ${cap} USD`);
}

// ---------------------------------------------------------------- embeddings (cached by text hash)

const EMBED_CACHE = join(ROOT, '.cache/embeddings.json');
let embedCache: Record<string, number[]> | undefined;

async function loadEmbedCache(): Promise<Record<string, number[]>> {
  if (embedCache) return embedCache;
  embedCache = existsSync(EMBED_CACHE) ? (JSON.parse(await readFile(EMBED_CACHE, 'utf8')) as Record<string, number[]>) : {};
  return embedCache;
}
export async function saveEmbedCache(): Promise<void> {
  if (!embedCache) return;
  await mkdir(join(ROOT, '.cache'), { recursive: true });
  await writeFile(EMBED_CACHE, JSON.stringify(embedCache));
}

export async function embed(openai: OpenAI, keys: readonly string[], texts: readonly string[]): Promise<number[][]> {
  const cache = await loadEmbedCache();
  const missing = keys.map((k, i) => (cache[k] ? -1 : i)).filter((i) => i !== -1);
  for (let start = 0; start < missing.length; start += 256) {
    const batch = missing.slice(start, start + 256);
    const response = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: batch.map((i) => texts[i]!),
      dimensions: EMBEDDING_DIMENSIONS,
    });
    await charge(`embeddings`, (response.usage.total_tokens / 1e6) * EMBEDDING_PRICE);
    for (const d of response.data) cache[keys[batch[d.index]!]!] = d.embedding;
  }
  return keys.map((k) => cache[k]!);
}

// ---------------------------------------------------------------- vector store for file_search

/** IDs of everything created at OpenAI, written before use so `cleanup.ts` can remove leftovers. */
const CREATED = join(ROOT, '.created.json');
type Created = { vectorStores: string[]; files: string[] };
export async function readCreated(): Promise<Created> {
  if (!existsSync(CREATED)) return { vectorStores: [], files: [] };
  return JSON.parse(await readFile(CREATED, 'utf8')) as Created;
}
/** Serialised: parallel uploads must not overwrite each other's entries. */
let recording: Promise<void> = Promise.resolve();
function record(update: (c: Created) => void): Promise<void> {
  recording = recording.then(async () => {
    const c = await readCreated();
    update(c);
    await writeFile(CREATED, JSON.stringify(c, null, 2));
  });
  return recording;
}

/** What `askdare kb sync` builds today: one file per document, attributes path/sha256/title/url. */
export async function createVectorStore(openai: OpenAI, root: string, documents: readonly KnowledgeDocument[]): Promise<string> {
  const store = await openai.vectorStores.create({ name: 'askdare spike s11 (delete me)' });
  await record((c) => c.vectorStores.push(store.id));
  const files: { file_id: string; attributes: Record<string, string> }[] = [];
  // Uploads in parallel, eight at a time.
  for (let i = 0; i < documents.length; i += 8) {
    const slice = documents.slice(i, i + 8);
    const uploaded = await Promise.all(
      slice.map(async (d) => {
        const file = await openai.files.create({
          file: await toFile(await readFile(join(root, d.path)), basename(d.path)),
          purpose: 'assistants',
        });
        await record((c) => c.files.push(file.id));
        return { d, id: file.id };
      }),
    );
    for (const { d, id } of uploaded) {
      files.push({
        file_id: id,
        attributes: { path: d.path, sha256: d.sha256, title: d.title.slice(0, 512), ...(d.url ? { url: d.url } : {}) },
      });
    }
  }
  const batch = await openai.vectorStores.fileBatches.createAndPoll(store.id, { files });
  if (batch.file_counts.failed > 0 || batch.status !== 'completed') {
    throw new Error(`file batch ${batch.status}: ${JSON.stringify(batch.file_counts)}`);
  }
  return store.id;
}

export async function deleteEverything(openai: OpenAI, log: (line: string) => void): Promise<void> {
  const created = await readCreated();
  for (const id of created.vectorStores) {
    try {
      await openai.vectorStores.delete(id);
      log(`deleted vector store ${id}`);
    } catch (error) {
      if (!(error instanceof OpenAI.NotFoundError)) throw error;
    }
    await record((c) => {
      c.vectorStores = c.vectorStores.filter((x) => x !== id);
    });
  }
  let n = 0;
  for (const id of created.files) {
    try {
      await openai.files.delete(id);
      n += 1;
    } catch (error) {
      if (!(error instanceof OpenAI.NotFoundError)) throw error;
    }
    await record((c) => {
      c.files = c.files.filter((x) => x !== id);
    });
  }
  log(`deleted ${n} files`);
}
