/**
 * Picks the human-graded sample and writes the grading sheet. Blind: the sheet shows no arm, no
 * model and no grader verdict. Stratified: half the answers the primary grader failed on at least
 * one rubric, half it passed, spread over kinds of case, at most one answer per case.
 * Usage: node sample.ts [--size 60] [--grader gpt-6.1-terra.low]
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { RUBRICS, RUBRIC_NAMES, citedSources } from './lib/grader.ts';
import { type Outcome, loadGrades, loadRuns, outcomes, random } from './lib/results.ts';

const { values } = parseArgs({ options: { size: { type: 'string', default: '60' }, grader: { type: 'string', default: 'gpt-6.1-terra.low' } } });
const size = Number(values.size);
const grades = await loadGrades(values.grader);
const runs = await loadRuns();
const unique = new Map<string, Outcome & { file: string }>();
for (const run of runs) for (const o of outcomes(run, grades)) if (o.grades && !unique.has(o.key)) unique.set(o.key, { ...o, file: run.file });

const rnd = random(11);
const shuffled = [...unique.values()].map((o) => [rnd(), o] as const).sort((a, b) => a[0] - b[0]).map(([, o]) => o);
const failed = (o: Outcome) => !(o.grades!.correct && o.grades!.grounded && o.grades!.complete);
const picked: (Outcome & { file: string })[] = [];
const usedCases = new Set<string>();
for (const wantFail of [true, false]) {
  const pool = shuffled.filter((o) => failed(o) === wantFail);
  const kinds = [...new Set(pool.map((o) => o.c.kind))];
  let added = 0;
  while (added < size / 2) {
    let progress = false;
    for (const kind of kinds) {
      const next = pool.find((o) => o.c.kind === kind && !usedCases.has(o.c.id));
      if (!next || added >= size / 2) continue;
      picked.push(next);
      usedCases.add(next.c.id);
      added += 1;
      progress = true;
    }
    if (!progress) break;
  }
}
const order = picked.map((o) => [rnd(), o] as const).sort((a, b) => a[0] - b[0]).map(([, o]) => o);

const quote = (text: string) => text.split('\n').map((l) => `> ${l}`).join('\n');
const sheet: string[] = [
  '# S11 human grading sheet',
  '',
  `${order.length} answers from the S11 eval runs, in random order. You don't see which configuration or model wrote them, or what the model grader said: that is the point. Norrfield Home is fictional; the reference answers and passages come from the spike's corpus.`,
  '',
  '## How to grade',
  '',
  'For each answer, replace the `?` after each rubric with `pass` or `fail`. Optionally add a short note. Grade the **final answer** only; earlier turns are context. Then run `node agreement.ts`.',
  '',
  ...RUBRIC_NAMES.map((r) => `- **${r}:** ${RUBRICS[r]}`),
  '',
  'The passages are what the answer cited, numbered like its `[n]` markers. Judge `grounded` against them only, not against what you know about the corpus.',
  '',
];
order.forEach((o, i) => {
  const id = `S${String(i + 1).padStart(2, '0')}`;
  sheet.push('---', '', `## ${id}`, '');
  o.row.turns.slice(0, -1).forEach((t) => sheet.push(`**User:** ${t.user}`, '', '**Assistant (earlier turn):**', '', quote(t.answer), ''));
  sheet.push(`**User (last message):** ${o.row.turns.at(-1)!.user}`, '', '**Final answer:**', '', quote(o.row.turns.at(-1)!.answer || '(empty)'), '', '**Cited passages:**', '');
  const sources = citedSources(o.row);
  if (sources.length === 0) sheet.push('(none)', '');
  sources.forEach((s, n) => sheet.push(`<details><summary>[${n + 1}] ${s.title}</summary>`, '', quote(s.text), '', '</details>', ''));
  sheet.push(`**Reference answer:** ${o.c.reference}`, '', ...RUBRIC_NAMES.map((r) => `- ${r}: ?`), '- note: ', '');
});
await writeFile(join(import.meta.dirname, 'human/grade-me.md'), `${sheet.join('\n')}\n`);
await writeFile(
  join(import.meta.dirname, 'human/key.json'),
  `${JSON.stringify(order.map((o, i) => ({ sample: `S${String(i + 1).padStart(2, '0')}`, key: o.key, id: o.c.id, kind: o.c.kind, file: o.file })), null, 1)}\n`,
);
const tally = (pick: (o: Outcome & { file: string }) => string) =>
  Object.entries(Object.groupBy(order, pick)).map(([k, v]) => `${k} ${v!.length}`).join(', ');
console.log(`${order.length} answers: ${tally((o) => (failed(o) ? 'grader-fail' : 'grader-pass'))}; ${tally((o) => o.c.kind)}; ${tally((o) => o.file.split('/').at(-1)!.replace(/\.r\d+\.json$/, ''))}`);
