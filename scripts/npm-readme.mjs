// Writes the npm page of @boldare/askdare (packages/askdare/README.md) from the repository's
// README.md, so the two can't drift apart. Links to guides go to the website, links to packages to
// npm, the rest to GitHub.
//   node scripts/npm-readme.mjs
// scripts/npm-readme.test.mjs fails when the file is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');
const SITE = 'https://askdare.vercel.app/docs';
const GITHUB = 'https://github.com/boldare/askdare/blob/main';
const RAW = 'https://raw.githubusercontent.com/boldare/askdare/main';

/** Where a link of the repository's README leads from npm. */
function target(href) {
  if (/^(https?:|#)/.test(href)) return href;
  if (href.startsWith('.github/assets/')) return `${RAW}/${href}`;
  const guide = /^docs\/([a-z0-9-]+)\.md(#.*)?$/.exec(href);
  if (guide) return `${SITE}/${guide[1]}${guide[2] ?? ''}`;
  if (href === 'docs/adr/README.md') return `${SITE}/adr`;
  const pkg = /^packages\/([a-z0-9-]+)$/.exec(href);
  if (pkg) return `https://www.npmjs.com/package/@boldare/${pkg[1]}`;
  return `${GITHUB}/${href}`;
}

/** The npm page's text for a README. */
export const npmReadme = (readme) =>
  `<!-- Generated from the repository's README.md by scripts/npm-readme.mjs. Don't edit. -->\n\n# @boldare/askdare\n\n${readme}`
    .replace(/\]\(([^)\s]+)\)/g, (_, href) => `](${target(href)})`)
    .replace(/(href|src)="([^"]+)"/g, (_, name, href) => `${name}="${target(href)}"`);

export const SOURCE = join(repo, 'README.md');
export const OUTPUT = join(repo, 'packages/askdare/README.md');

if (process.argv[1] === import.meta.filename) {
  writeFileSync(OUTPUT, npmReadme(readFileSync(SOURCE, 'utf8')));
}
