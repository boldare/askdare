// Fails when published type declarations reference `openai` or `next` (ADR-0002), Anthropic's
// `@anthropic-ai/sdk` (ADR-0047, decision 1), or the private `@boldare/askdare-client` that the
// adapters bundle and never publish (ADR-0043, decision 2).
// Usage: node scripts/check-dts-no-leak.mjs <dist-dir>
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const IMPORT = String.raw`(?:from\s+|import\s*\(\s*|require\s*\(\s*)`;
const FORBIDDEN = new RegExp(
  `${IMPORT}['"](openai|next|@anthropic-ai\\/sdk)(?:\\/[^'"]*)?['"]`,
  'g',
);
const PRIVATE = new RegExp(`${IMPORT}['"](@boldare\\/askdare-client)(?:\\/[^'"]*)?['"]`, 'g');

async function* declarationFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* declarationFiles(path);
    else if (/\.d\.[cm]?ts$/.test(entry.name)) yield path;
  }
}

const distDir = process.argv[2];
if (!distDir) {
  console.error('Usage: node scripts/check-dts-no-leak.mjs <dist-dir>');
  process.exit(2);
}

const leaks = [];
const privates = [];
let checked = 0;
for await (const file of declarationFiles(distDir)) {
  checked += 1;
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(FORBIDDEN)) {
    leaks.push(`${file}: imports "${match[1]}" (${match[0]})`);
  }
  for (const match of source.matchAll(PRIVATE)) {
    privates.push(`${file}: imports "${match[1]}" (${match[0]})`);
  }
}

if (checked === 0) {
  console.error(`No declaration files found in ${distDir}. Build first.`);
  process.exit(1);
}
if (leaks.length > 0) {
  console.error(
    'Published types must not reference openai or next (ADR-0002), or @anthropic-ai/sdk (ADR-0047):',
  );
  for (const leak of leaks) console.error(`  ${leak}`);
}
if (privates.length > 0) {
  console.error(
    'Published types must not reference @boldare/askdare-client: it is private and bundled, never published (ADR-0043):',
  );
  for (const leak of privates) console.error(`  ${leak}`);
}
if (leaks.length > 0 || privates.length > 0) process.exit(1);
console.log(`no-leak: ${checked} declaration file(s) clean.`);
