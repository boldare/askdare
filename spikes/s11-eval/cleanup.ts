/**
 * Deletes what a crashed run left behind: everything in .created.json, and, with --orphans
 * <minutes>, files uploaded in the last <minutes> whose name is one of the corpus file names and
 * whose purpose is "assistants" (an early run lost some ledger entries to a race). Other files in
 * the project are listed as kept and never touched.
 */
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { client, deleteEverything } from './lib/openai.ts';

const { values } = parseArgs({ options: { orphans: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
const openai = client();
await deleteEverything(openai, (line) => console.log(line));

if (values.orphans) {
  const names = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(dir, e.name));
      else names.add(basename(e.name));
    }
  };
  await walk(join(import.meta.dirname, 'corpus/docs'));
  const since = Date.now() / 1000 - Number(values.orphans) * 60;
  let deleted = 0;
  let kept = 0;
  for await (const file of openai.files.list({ purpose: 'assistants', order: 'desc' })) {
    if (file.created_at < since) break;
    if (!names.has(file.filename)) {
      kept += 1;
      continue;
    }
    if (!values['dry-run']) await openai.files.delete(file.id);
    console.log(`${values['dry-run'] ? 'would delete' : 'deleted'} orphan ${file.id} ${file.filename}`);
    deleted += 1;
  }
  console.log(`orphans: ${deleted} ${values['dry-run'] ? 'found' : 'deleted'}, ${kept} other recent files kept`);
}
