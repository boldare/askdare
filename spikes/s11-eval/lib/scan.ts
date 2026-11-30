/**
 * Reads the corpus folder the way `askdare kb sync` does (front matter, askdare.kb.json, sha256),
 * copied from spike S8's scan.ts, plus PDF text extraction with unpdf (pdf.js), which the own
 * retrieval path would need for PDFs (ADR-0025 decision 8 left PDFs for later).
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';

export interface KnowledgeDocument {
  readonly path: string;
  readonly sha256: string;
  readonly title: string;
  readonly url: string | undefined;
  readonly text: string;
  readonly lang: 'en' | 'pl';
}

const MANIFEST = 'askdare.kb.json';
const SUPPORTED = new Set(['.md', '.html', '.pdf']);
type Meta = { readonly title?: string; readonly url?: string };

function frontMatter(text: string): { meta: Meta; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match?.[1]) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^(title|url):\s*(.+?)\s*$/.exec(line);
    if (field?.[1] && field[2]) meta[field[1]] = field[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return { meta, body: text.slice(match[0].length) };
}

/** S8's tag stripper: headings become Markdown headings, cells and items become lines. */
export function htmlToText(html: string): { title: string | undefined; text: string } {
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();
  const SKIPPED = new Set(['script', 'style', 'head']);
  const BLOCK_END = new Set(['p', 'div', 'ul', 'ol', 'li', 'table', 'tr']);
  let out = '';
  let skipping: string | undefined;
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    const textEnd = open === -1 ? html.length : open;
    if (!skipping) out += html.slice(i, textEnd);
    if (open === -1) break;
    const close = html.indexOf('>', open + 1);
    if (close === -1) break;
    const tag = html.slice(open + 1, close).trim().toLowerCase();
    const closing = tag.startsWith('/');
    const name = /^\/?([a-z0-9]+)/.exec(tag)?.[1] ?? '';
    if (skipping) {
      if (closing && name === skipping) skipping = undefined;
    } else if (SKIPPED.has(name) && !closing) {
      skipping = name;
    } else if (/^h[1-6]$/.test(name)) {
      out += closing ? '\n\n' : `\n\n${'#'.repeat(Number(name[1]))} `;
    } else if (name === 'li' && !closing) {
      out += '\n- ';
    } else if ((name === 'td' || name === 'th') && closing) {
      out += ' | ';
    } else if (closing && BLOCK_END.has(name)) {
      out += '\n';
    }
    i = close + 1;
  }
  const text = out
    .replace(/&(lt|gt);/g, (_, e: string) => (e === 'lt' ? '<' : '>'))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

export async function pdfToText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

export async function scanFolder(root: string): Promise<KnowledgeDocument[]> {
  const manifest = JSON.parse(await readFile(join(root, MANIFEST), 'utf8')) as Record<string, Meta>;
  const documents: KnowledgeDocument[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      const path = relative(root, absolute).split(sep).join('/');
      const extension = extname(path).toLowerCase();
      if (!SUPPORTED.has(extension)) continue;
      const bytes = await readFile(absolute);
      let title: string | undefined;
      let url: string | undefined;
      let text: string;
      if (extension === '.pdf') {
        text = await pdfToText(bytes);
      } else if (extension === '.html') {
        const html = htmlToText(bytes.toString('utf8'));
        title = html.title;
        text = html.text;
      } else {
        const { meta, body } = frontMatter(bytes.toString('utf8'));
        title = meta.title;
        url = meta.url;
        text = body;
      }
      const meta = manifest[path];
      title = meta?.title ?? title ?? basename(path, extension);
      url = meta?.url ?? url;
      documents.push({
        path,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        title,
        url: url && /^https?:\/\/\S+$/i.test(url) ? url : undefined,
        text,
        lang: path.startsWith('pl/') || /^(jak-oszczedzac|nowe-biuro)/.test(basename(path)) ? 'pl' : 'en',
      });
    }
  };
  await walk(root);
  return documents.sort((a, b) => a.path.localeCompare(b.path));
}
