// Writes dist/eval.schema.json, the JSON Schema of an eval case file (ADR-0035, decision 2), from
// the one Zod definition in src/eval/format.ts, so editors and the CLI check the same format. Run by
// `build` after tsdown; the library itself never reads it. (Node strips the types itself; format.ts
// imports nothing but Zod, so no resolver is needed.)
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { evalFileSchema } from '../src/eval/format.ts';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(pkg, 'dist', 'eval.schema.json');
const schema = {
  ...z.toJSONSchema(evalFileSchema, { target: 'draft-2020-12' }),
  title: 'askdare eval case file',
  description:
    'Regression tests for an askdare bot, run with `npx @boldare/askdare eval`. See docs/eval.md.',
};
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(schema, null, 2)}\n`);
