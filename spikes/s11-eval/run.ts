/**
 * Runs the set against one or more arms, several times. Each run writes
 * results/answers/<arm>.<model>.r<n>.json with every answer, its citations and its cost.
 * Usage: node --env-file=<key file> run.ts --arms tool,file_search --model gpt-6.1-terra --runs 3
 *        [--first-run 1] [--only v01,t02] [--concurrency 8] [--budget 18]
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type Arm, type ConversationResult, runCase } from './lib/arms.ts';
import { ALL_CASES } from './lib/cases.ts';
import { KnowledgeIndex } from './lib/index.ts';
import { BudgetExceeded, assertBudget, client, createVectorStore, deleteEverything, flushSpend, totalSpent } from './lib/openai.ts';
import { scanFolder } from './lib/scan.ts';

const { values } = parseArgs({
  options: {
    arms: { type: 'string', default: 'tool' },
    model: { type: 'string', default: 'gpt-6.1-terra' },
    runs: { type: 'string', default: '1' },
    'first-run': { type: 'string', default: '1' },
    only: { type: 'string' },
    concurrency: { type: 'string', default: '8' },
    budget: { type: 'string', default: '18' },
    out: { type: 'string', default: 'results/answers' },
    'keep-store': { type: 'boolean', default: false },
  },
});

const DOCS = join(import.meta.dirname, 'corpus/docs');
const arms = values.arms.split(',') as Arm[];
const cases = ALL_CASES.filter((c) => !values.only || values.only.split(',').includes(c.id));
const budget = Number(values.budget);
const concurrency = Number(values.concurrency);
const openai = client();

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i]!);
      }
    }),
  );
  return results;
}

const documents = await scanFolder(DOCS);
const index = await KnowledgeIndex.build(openai, documents);
console.log(`${documents.length} documents, ${index.passages.length} chunks; spent so far ${(await totalSpent()).toFixed(3)} USD`);

let vectorStoreId: string | undefined;
try {
  if (arms.includes('file_search')) {
    const t = performance.now();
    vectorStoreId = await createVectorStore(openai, DOCS, documents);
    console.log(`vector store ${vectorStoreId} ready in ${Math.round((performance.now() - t) / 1000)} s`);
  }
  await mkdir(join(import.meta.dirname, values.out), { recursive: true });
  for (let r = Number(values['first-run']); r < Number(values['first-run']) + Number(values.runs); r += 1) {
    for (const arm of arms) {
      const file = join(import.meta.dirname, values.out, `${arm}.${values.model}.r${r}.json`);
      if (existsSync(file) && !values.only) {
        console.log(`skip ${file}: exists`);
        continue;
      }
      await assertBudget(budget);
      const label = `answers ${arm} ${values.model}`;
      const started = performance.now();
      let done = 0;
      const rows = await pool(cases, concurrency, async (c): Promise<ConversationResult> => {
        await assertBudget(budget);
        const row = await runCase(arm, { openai, model: values.model, index, vectorStoreId }, c, label);
        done += 1;
        if (row.error) console.log(`  ${arm} r${r} ${c.id} ERROR ${row.error}`);
        if (done % 20 === 0) {
          await flushSpend();
          console.log(`  ${arm} r${r}: ${done}/${cases.length}, total spent ${(await totalSpent()).toFixed(3)} USD`);
        }
        return row;
      });
      await flushSpend();
      const wallMs = Math.round(performance.now() - started);
      const usd = rows.reduce((s, x) => s + x.usd, 0);
      await writeFile(
        file,
        `${JSON.stringify({ arm, model: values.model, run: r, concurrency, wallMs, usd, cases: rows }, null, 1)}\n`,
      );
      console.log(
        `${arm} r${r}: ${rows.length} cases, ${rows.filter((x) => x.error).length} errors, ${usd.toFixed(3)} USD, wall ${(wallMs / 1000).toFixed(0)} s; total spent ${(await totalSpent()).toFixed(3)} USD`,
      );
    }
  }
} catch (error) {
  if (error instanceof BudgetExceeded) console.log(error.message);
  else throw error;
} finally {
  await flushSpend();
  if (vectorStoreId && !values['keep-store']) await deleteEverything(openai, (line) => console.log(line));
}
