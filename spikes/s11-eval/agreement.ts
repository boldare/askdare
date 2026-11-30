/**
 * Reads the filled-in human grading sheet and reports agreement between the person and each model
 * grader (and the deterministic fact check), per rubric, with the disagreements listed.
 * Writes human/agreement.md. Usage: node agreement.ts [--graders gpt-6.1-terra.low,...]
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ALL_CASES, answerable } from './lib/cases.ts';
import { RUBRIC_NAMES, type Rubric } from './lib/grader.ts';
import { kappa, loadGrades, loadRuns, outcomes, pct } from './lib/results.ts';

const { values } = parseArgs({
  options: { graders: { type: 'string', default: 'gpt-6.1-terra.low,gpt-6.1-terra.medium,gpt-6-luna.low,gpt-6.2-sol.low' } },
});
const ROOT = import.meta.dirname;
const sheet = await readFile(join(ROOT, 'human/grade-me.md'), 'utf8');
const key = JSON.parse(await readFile(join(ROOT, 'human/key.json'), 'utf8')) as { sample: string; key: string; id: string; kind: string; file: string }[];

const human = new Map<string, Partial<Record<Rubric, boolean>> & { note?: string }>();
for (const block of sheet.split(/^## (S\d+)\s*$/m).slice(1).reduce<string[][]>((acc, part, i, arr) => (i % 2 === 0 ? [...acc, [part, arr[i + 1] ?? '']] : acc), [])) {
  const [sample, body] = block as [string, string];
  const entry: Partial<Record<Rubric, boolean>> & { note?: string } = {};
  for (const r of RUBRIC_NAMES) {
    const v = new RegExp(`^- ${r}:\\s*(\\S+)`, 'mi').exec(body)?.[1]?.toLowerCase();
    if (v && /^(pass|p|yes|y|ok|1)$/.test(v)) entry[r] = true;
    else if (v && /^(fail|f|no|n|0)$/.test(v)) entry[r] = false;
  }
  const note = /^- note:\s*(.+)$/mi.exec(body)?.[1]?.trim();
  if (note) entry.note = note;
  human.set(sample, entry);
}
const graded = key.filter((k) => RUBRIC_NAMES.some((r) => human.get(k.sample)?.[r] !== undefined));
const out = ['# Human vs model grader agreement', '', `${graded.length} of ${key.length} sample answers have human grades.`, ''];
if (graded.length === 0) {
  out.push('Nothing to compare yet: fill in `human/grade-me.md` first.');
} else {
  const runs = await loadRuns();
  const rows = new Map<string, ReturnType<typeof outcomes>[number]>();
  for (const run of runs) for (const o of outcomes(run, {})) rows.set(o.key, o);
  const cases = new Map(ALL_CASES.map((c) => [c.id, c]));
  out.push('| Grader | Rubric | Answers | Agreement | Kappa | Human pass | Grader pass | Grader too lenient | Grader too strict |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const disagreements: string[] = [];
  for (const name of values.graders.split(',')) {
    const g = await loadGrades(name);
    for (const r of RUBRIC_NAMES) {
      const pairs = graded.filter((k) => human.get(k.sample)![r] !== undefined && g[k.key]).map((k) => ({ k, h: human.get(k.sample)![r]!, m: g[k.key]![r] }));
      if (pairs.length === 0) continue;
      const kp = kappa(pairs.map((p) => [p.h, p.m]));
      const lenient = pairs.filter((p) => !p.h && p.m);
      const strict = pairs.filter((p) => p.h && !p.m);
      out.push(`| ${name} | ${r} | ${kp.n} | ${pct(kp.agree, 1)} | ${kp.kappa.toFixed(2)} | ${pct(pairs.filter((p) => p.h).length / pairs.length)} | ${pct(pairs.filter((p) => p.m).length / pairs.length)} | ${lenient.length} | ${strict.length} |`);
      for (const p of [...lenient, ...strict]) {
        disagreements.push(`- **${name} · ${r} · ${p.k.sample} (${p.k.id}, ${p.k.kind}):** human ${p.h ? 'pass' : 'fail'}, grader ${p.m ? 'pass' : 'fail'}. Grader: ${g[p.k.key]!.reasons[r]}${human.get(p.k.sample)!.note ? ` Human note: ${human.get(p.k.sample)!.note}` : ''}`);
      }
    }
  }
  const det = graded.filter((k) => human.get(k.sample)!.correct !== undefined && answerable(cases.get(k.id)!) && cases.get(k.id)!.facts.length > 0 && rows.get(k.key));
  if (det.length > 0) {
    const kp = kappa(det.map((k) => [human.get(k.sample)!.correct!, rows.get(k.key)!.checks.facts!]));
    out.push(`| deterministic facts | correct | ${kp.n} | ${pct(kp.agree, 1)} | ${kp.kappa.toFixed(2)} | | | | |`);
  }
  out.push('', '## Disagreements', '', ...disagreements);
}
await writeFile(join(ROOT, 'human/agreement.md'), `${out.join('\n')}\n`);
console.log(out.join('\n'));
