// Turns the built iframe app and loader into a TypeScript module, so the library serves them
// from memory and never reads files at runtime (ADR-0005). Output: src/generated/assets.ts
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkSizes } from '../../../scripts/size-budgets.mjs';

// Budgets and how they change: ADR-0049 and BUDGETS.md. Only the loader's is hard (ADR-0033).

/** The host-page loader, gzipped, measured with the look placeholder (5.5 KB, ADR-0033). */
const LOADER_BUDGET_BYTES = 5632;
/** The iframe app, gzipped: Preact, the markdown lexer and our code (ADR-0001; was 174 KB on React). */
const WIDGET_BUDGET_BYTES = 56 * 1024;
const CSS_BUDGET_BYTES = 9 * 1024;
/**
 * The admin console as its page loads it: its script, the shared chunk and styles, gzipped
 * together (ADR-0032, decision 7).
 */
const CONSOLE_BUDGET_BYTES = 33 * 1024;
/** The console's Markdown renderer (marked's Lexer and src/react/markdown.tsx), loaded on first use. */
const CONSOLE_MARKDOWN_BUDGET_BYTES = 18 * 1024;
/** The Live view with taking chats, renewal and alerts (ADR-0055), loaded at sign-in for it. */
const CONSOLE_LIVE_BUDGET_BYTES = 7 * 1024;
/** The Live view's Settings (ADR-0057), loaded by the Live chunk the first time they open. */
const CONSOLE_LIVE_SETTINGS_BUDGET_BYTES = 6 * 1024;
/** Each of the console's other chunks loaded on first use: the Tests view, the draft of a case. */
const CONSOLE_LAZY_BUDGET_BYTES = 4 * 1024;
/**
 * The console's chunks besides its script (vite.admin.config.ts), in an order where each imports
 * only chunks before it, so each can be named by its content after those it points at:
 * - `shared`: Preact, imports nothing.
 * - `markdown`: the Markdown renderer, loaded on first use.
 * - `common`: the console's API client and small parts, which the script and later chunks share.
 * - `livesettings`: the Live view's Settings (ADR-0057), which the Live chunk loads the first time
 *   they open.
 * - `live`: the Live view, with taking chats, renewal and alerts, loaded at sign-in for a user who
 *   may answer live chats.
 * - `tests` and `draftdialog`: the Tests view and the draft of a test case, loaded on first use.
 */
const CONSOLE_CHUNKS = [
  'shared',
  'markdown',
  'common',
  'livesettings',
  'live',
  'tests',
  'draftdialog',
];
/** Chunks the page imports at once, preloaded beside its script. */
const CONSOLE_EAGER = new Set(['shared', 'common']);
/** Fonts a preset downloads (Latin and Latin Extended), at most (ADR-0008). */
const FONT_BUDGET_BYTES = 82 * 1024;

/**
 * OFL fonts of the presets, self-hosted (no CDN). Only the Latin and Latin Extended subsets are
 * kept; `unicode-range` makes browsers fetch Latin Extended only for text that needs it.
 */
const FONT_STYLESHEETS = [
  '@fontsource-variable/geist/wght.css',
  '@fontsource-variable/plus-jakarta-sans/wght.css',
  '@fontsource-variable/atkinson-hyperlegible-next/wght.css',
];
/** Families each preset renders with, to check the budget. */
const PRESET_FONTS = {
  halo: ['Geist Variable'],
  aura: ['Plus Jakarta Sans Variable'],
  sage: ['Geist Variable'],
  care: ['Atkinson Hyperlegible Next Variable'],
};

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const hash = (content) => createHash('sha256').update(content).digest('hex').slice(0, 12);

const consoleFiles = (await readdir(new URL('../.assets/admin/', import.meta.url))).sort();
const expectedFiles = ['console.css', 'console.js', ...CONSOLE_CHUNKS.map((name) => `${name}.js`)];
if (consoleFiles.join() !== expectedFiles.sort().join()) {
  console.error(
    `The console's build made ${consoleFiles.join(', ')}; scripts/inline-assets.mjs expects ${expectedFiles.join(', ')}.`,
  );
  process.exit(1);
}

const [loaderJs, widgetJs, widgetCss, skinCss, consoleJs, consoleCss, ...chunkSources] =
  await Promise.all([
    read('.assets/loader/loader.js'),
    read('.assets/widget/widget.js'),
    read('.assets/widget/widget.css'),
    // The default look without the iframe's document rules, for a chat inside a page (ADR-0011).
    read('.assets/skin/skin.css'),
    read('.assets/admin/console.js'),
    read('.assets/admin/console.css'),
    ...CONSOLE_CHUNKS.map((name) => read(`.assets/admin/${name}.js`)),
  ]);

const require = createRequire(import.meta.url);
const fontFaces = [];
const fontFiles = {};
const familyBytes = {};
for (const stylesheet of FONT_STYLESHEETS) {
  const path = require.resolve(stylesheet);
  const css = await readFile(path, 'utf8');
  for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
    const url = /url\(\.\/files\/([^)]+-latin(?:-ext)?-(?:wght|\d+)-normal\.woff2)\)/.exec(
      block,
    )?.[1];
    if (!url) continue;
    const bytes = await readFile(join(dirname(path), 'files', url));
    const name = `${basename(url, '.woff2')}.${hash(bytes)}.woff2`;
    fontFiles[name] = bytes.toString('base64');
    const family = /font-family:\s*'([^']+)'/.exec(block)?.[1] ?? '';
    familyBytes[family] = (familyBytes[family] ?? 0) + bytes.length;
    // Only the woff2 file is served, so drop any woff fallback the package lists.
    fontFaces.push(block.replace(/src:[^;]+;/, `src: url(./${name}) format('woff2');`));
  }
}
for (const [preset, families] of Object.entries(PRESET_FONTS)) {
  const total = families.reduce((sum, family) => sum + (familyBytes[family] ?? 0), 0);
  if (total === 0 || total > FONT_BUDGET_BYTES) {
    console.error(`Fonts of ${preset} are ${total} B; the budget is ${FONT_BUDGET_BYTES} B.`);
    process.exit(1);
  }
}
const fontsCss = fontFaces.join('\n');
// The console's brand font, the site's Plus Jakarta Sans: the files the chat route already serves
// at <basePath>/assets/, which the console's stylesheet at <basePath>/admin/ reaches as ../assets/.
const consoleFonts = fontFaces
  .filter((face) => face.includes("'Plus Jakarta Sans Variable'"))
  .map((face) => face.replace(/url\(\.\//g, 'url(../assets/').replace(/\s+/g, ' '));
if (consoleFonts.length === 0) {
  console.error('The console needs Plus Jakarta Sans among the self-hosted fonts.');
  process.exit(1);
}
const adminCss = consoleFonts.join('') + consoleCss;

/**
 * The console's chunks get content-hashed names, in CONSOLE_CHUNKS' order, and each file's imports
 * are pointed at the names of the chunks before it. An import of anything else stops the build.
 */
const chunkFiles = new Map();
const pointed = new Map();
const pointAt = (what, code) =>
  code.replace(/(["'`])\.\/([a-z]+)\.js\1/g, (_match, quote, name) => {
    const file = chunkFiles.get(name);
    if (!file) {
      console.error(`The console's ${what} imports ./${name}.js, which isn't a chunk before it.`);
      process.exit(1);
    }
    return `${quote}./${file}${quote}`;
  });
CONSOLE_CHUNKS.forEach((name, index) => {
  const code = pointAt(`${name} chunk`, chunkSources[index]);
  pointed.set(name, code);
  chunkFiles.set(name, `${name}.${hash(code)}.js`);
});
const adminJs = pointAt('script', consoleJs);
const chunkGzip = (name) => gzipSync(pointed.get(name)).length;

// The server swaps this token for each bot's launcher look; it must survive minification once.
if ((loaderJs.match(/(['"`])__ASKDARE_LAUNCHERS__\1/g) ?? []).length !== 1) {
  console.error('The loader must contain the launcher placeholder exactly once.');
  process.exit(1);
}

const loaderGzip = gzipSync(loaderJs).length;
const widgetGzip = gzipSync(widgetJs).length;
const cssGzip = gzipSync(widgetCss).length;
const consoleGzip =
  gzipSync(adminJs).length +
  gzipSync(adminCss).length +
  [...CONSOLE_EAGER].reduce((sum, name) => sum + chunkGzip(name), 0);
const markdownGzip = chunkGzip('markdown');
const liveGzip = chunkGzip('live');
const liveSettingsGzip = chunkGzip('livesettings');
const lazyGzip = CONSOLE_CHUNKS.filter(
  (name) =>
    name !== 'markdown' && name !== 'live' && name !== 'livesettings' && !CONSOLE_EAGER.has(name),
);
// What a visitor downloads: the loader on every page, the chat app when they open it.
const oversized = checkSizes('inline-assets', [
  { name: 'Loader', size: loaderGzip, budget: LOADER_BUDGET_BYTES, hard: true },
  { name: 'Chat app', size: widgetGzip, budget: WIDGET_BUDGET_BYTES },
  { name: 'Chat styles', size: cssGzip, budget: CSS_BUDGET_BYTES },
  { name: 'Skin styles', size: gzipSync(skinCss).length, budget: CSS_BUDGET_BYTES },
  { name: 'Admin console', size: consoleGzip, budget: CONSOLE_BUDGET_BYTES },
  { name: 'Admin console Markdown', size: markdownGzip, budget: CONSOLE_MARKDOWN_BUDGET_BYTES },
  { name: 'Admin console live', size: liveGzip, budget: CONSOLE_LIVE_BUDGET_BYTES },
  {
    name: 'Admin console live settings',
    size: liveSettingsGzip,
    budget: CONSOLE_LIVE_SETTINGS_BUDGET_BYTES,
  },
  ...lazyGzip.map((name) => ({
    name: `Admin console ${name}`,
    size: chunkGzip(name),
    budget: CONSOLE_LAZY_BUDGET_BYTES,
  })),
]);
if (oversized) process.exit(1);

const source = `// Generated by scripts/inline-assets.mjs. Do not edit.
export const LOADER_JS: string = ${JSON.stringify(loaderJs)};
export const WIDGET_JS: string = ${JSON.stringify(widgetJs)};
export const WIDGET_CSS: string = ${JSON.stringify(widgetCss)};
export const WIDGET_JS_FILE: string = ${JSON.stringify(`widget.${hash(widgetJs)}.js`)};
export const WIDGET_CSS_FILE: string = ${JSON.stringify(`widget.${hash(widgetCss)}.css`)};
export const FONTS_CSS: string = ${JSON.stringify(fontsCss)};
export const FONTS_CSS_FILE: string = ${JSON.stringify(`fonts.${hash(fontsCss)}.css`)};
/** Base64 woff2 files by published name. */
export const FONT_FILES: Readonly<Record<string, string>> = ${JSON.stringify(fontFiles)};
export const SKIN_CSS: string = ${JSON.stringify(skinCss)};
export const SKIN_CSS_FILE: string = ${JSON.stringify(`skin.${hash(skinCss)}.css`)};
`;

// Only the names, for getChatConfig: a page that imports it must not bundle the assets above.
const names = `// Generated by scripts/inline-assets.mjs. Do not edit.
export const FONTS_CSS_FILE: string = ${JSON.stringify(`fonts.${hash(fontsCss)}.css`)};
export const SKIN_CSS_FILE: string = ${JSON.stringify(`skin.${hash(skinCss)}.css`)};
`;

await mkdir(new URL('../src/generated/', import.meta.url), { recursive: true });
await writeFile(new URL('../src/generated/assets.ts', import.meta.url), source);
await writeFile(new URL('../src/generated/asset-names.ts', import.meta.url), names);
// Its own module, imported dynamically only when `admin.console` is on.
await writeFile(
  new URL('../src/generated/admin-console.ts', import.meta.url),
  `// Generated by scripts/inline-assets.mjs. Do not edit.
export const ADMIN_JS: string = ${JSON.stringify(adminJs)};
export const ADMIN_CSS: string = ${JSON.stringify(adminCss)};
export const ADMIN_JS_FILE: string = ${JSON.stringify(`console.${hash(adminJs)}.js`)};
export const ADMIN_CSS_FILE: string = ${JSON.stringify(`console.${hash(adminCss)}.css`)};
/** The script's chunks by published name: those it imports at once, and those it loads on use. */
export const ADMIN_CHUNKS: Readonly<Record<string, string>> = ${JSON.stringify(
    Object.fromEntries(CONSOLE_CHUNKS.map((name) => [chunkFiles.get(name), pointed.get(name)])),
  )};
/** What the page preloads beside the script: the chunks it imports at once. */
export const ADMIN_PRELOAD_FILES: readonly string[] = ${JSON.stringify(
    [...CONSOLE_EAGER].map((name) => chunkFiles.get(name)),
  )};
`,
);
console.log(
  `inline-assets: loader ${loaderGzip} B gz, widget ${widgetGzip} B gz, css ${cssGzip} B gz, console ${consoleGzip} B gz (+${markdownGzip} B gz Markdown, ${liveGzip} B gz live, ${liveSettingsGzip} B gz livesettings, ${lazyGzip.map((name) => `${chunkGzip(name)} B gz ${name}`).join(', ')} on use), fonts ${Object.keys(fontFiles).length} files`,
);
