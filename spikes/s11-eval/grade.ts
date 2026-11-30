/**
 * Grades answer files with a model grader. Verdicts are cached per answer in
 * results/grades/<grader>.<effort>.json (identical answers are graded once).
 * Usage: node --env-file=<key file> grade.ts --grader gpt-6.1-terra [--effort low]
 *        [--files results/answers/tool.gpt-6.1-terra.r1.json,...] [--ids-from human/key.json] [--tag repeat] [--budget 18]
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { ConversationResult } from './lib/arms.ts';
import { ALL_CASES } from './lib/cases.ts';
import { type Verdicts, grade, gradeKey } from './lib/grader.ts';
import { BudgetExceeded, assertBudget, client, flushSpend, totalSpent } from './lib/openai.ts';

const { values } = parseArgs({
  options: {
    grader: { type: 'string', default: 'gpt-6.1-terra' },
    effort: { type: 'string', default: 'low' },
    files: { type: 'string' },
    'ids-from': { type: 'string' },
    concurrency: { type: 'string', default: '12' },
    budget: { type: 'string', default: '18' },
    /** A separate cache, to grade the same answers again (the grader's own repeatability). */
    tag: { type: 'string' },
  },
});

const ROOT = import.meta.dirname;
const effort = values.effort as 'none' | 'low' | 'medium' | 'high';
const cacheFile = join(ROOT, 'results/grades', `${values.grader}.${effort}${values.tag ? `.${values.tag}` : ''}.json`);
await mkdir(join(ROOT, 'results/grades'), { recursive: true });
const cache: Record<string, Verdicts> = existsSync(cacheFile) ? JSON.parse(await readFile(cacheFile, 'utf8')) : {};
const save = () => writeFile(cacheFile, `${JSON.stringify(cache, null, 1)}\n`);

const files = values.files
  ? values.files.split(',')
  : (await readdir(join(ROOT, 'results/answers'))).filter((f) => f.endsWith('.json')).map((f) => `results/answers/${f}`);
/** Only these grade keys (the human sample), when given. */
const only = values['ids-from']
  ? new Set((JSON.parse(await readFile(join(ROOT, values['ids-from']), 'utf8')) as { key: string }[]).map((k) => k.key))
  : undefined;

const byId = new Map(ALL_CASES.map((c) => [c.id, c]));
const todo: { key: string; c: (typeof ALL_CASES)[number]; row: ConversationResult }[] = [];
const queued = new Set<string>();
for (const file of files) {
  const data = JSON.parse(await readFile(join(ROOT, file), 'utf8')) as { cases: ConversationResult[] };
  for (const row of data.cases) {
    const c = byId.get(row.id);
    if (!c || row.error) continue;
    const key = gradeKey(c, row);
    if (cache[key] || queued.has(key) || (only && !only.has(key))) continue;
    queued.add(key);
    todo.push({ key, c, row });
  }
}
console.log(`${todo.length} answers to grade with ${values.grader} (${effort}); spent so far ${(await totalSpent()).toFixed(3)} USD`);

const openai = client();
let next = 0;
let done = 0;
let failed = 0;
try {
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      while (next < todo.length) {
        const item = todo[next++]!;
        await assertBudget(Number(values.budget));
        try {
          cache[item.key] = await grade(openai, values.grader, effort, item.c, item.row);
        } catch (error) {
          if (error instanceof BudgetExceeded) throw error;
          failed += 1;
          console.log(`  ${item.c.id}: ${error instanceof Error ? error.message.slice(0, 200) : error}`);
        }
        done += 1;
        if (done % 50 === 0) {
          await save();
          await flushSpend();
          console.log(`  ${done}/${todo.length}, total spent ${(await totalSpent()).toFixed(3)} USD`);
        }
      }
    }),
  );
} catch (error) {
  if (error instanceof BudgetExceeded) console.log(error.message);
  else throw error;
} finally {
  await save();
  await flushSpend();
}
console.log(`graded ${done - failed}, failed ${failed}; total spent ${(await totalSpent()).toFixed(3)} USD`);
