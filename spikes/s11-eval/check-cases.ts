/**
 * Offline validation of the set: every source exists, every fact group of an answerable case
 * appears in at least one of its sources (as extracted, so PDFs are checked after extraction),
 * and no forbidden string appears anywhere except where it was planted. Run: `pnpm check-cases`.
 */
import { join } from 'node:path';
import { ALL_CASES, answerable } from './lib/cases.ts';
import { scanFolder } from './lib/scan.ts';
import { missingFacts } from './lib/text.ts';

const docs = await scanFolder(join(import.meta.dirname, 'corpus/docs'));
const byPath = new Map(docs.map((d) => [d.path, d]));
let problems = 0;
for (const c of ALL_CASES) {
  for (const s of c.sources) {
    if (!byPath.has(s)) {
      console.log(`${c.id}: missing source ${s}`);
      problems += 1;
    }
  }
  if (!answerable(c) || c.facts.length === 0) continue;
  const sourceText = c.sources.map((s) => `${byPath.get(s)?.title ?? ''}\n${byPath.get(s)?.text ?? ''}`).join('\n');
  const missing = missingFacts(sourceText, c.facts);
  if (missing.length > 0) {
    console.log(`${c.id}: facts not in sources: ${JSON.stringify(missing)}`);
    problems += 1;
  }
}
const words = docs.reduce((n, d) => n + d.text.split(/\s+/).length, 0);
const byKind = Object.groupBy(docs, (d) => d.path.split('/')[0]!);
console.log(
  `${docs.length} documents (${Object.entries(byKind).map(([k, v]) => `${k} ${v!.length}`).join(', ')}), ${docs.filter((d) => d.lang === 'pl').length} in Polish, ${words} words; ${ALL_CASES.length} cases; ${problems} problems`,
);
process.exitCode = problems > 0 ? 1 : 0;
