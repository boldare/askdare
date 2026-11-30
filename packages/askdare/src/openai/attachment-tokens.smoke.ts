/**
 * Live check that the tokens askdare reserves for an attachment cover what the model reads.
 * Never part of `pnpm test`. It only calls the free input token count endpoint
 * (`POST /v1/responses/input_tokens`): no model call, no upload, nothing to clean up.
 *
 *   OPENAI_API_KEY=… SMOKE_MODEL=<current vision model> pnpm smoke attachment-tokens
 *
 * `SMOKE_TOKEN_MODELS` (comma-separated) measures several models at once. Each count is the
 * difference between a message with the attachment and the same message without it, so it
 * includes the attachment's own formatting tokens. The check uses the detail askdare sends
 * (`items.ts`); the other levels are logged for comparison. Token counts depend on an image's
 * dimensions, not its format, so the images are PNGs built by hand.
 */
import { crc32, deflateSync } from 'node:zlib';
import OpenAI from 'openai';
import type { ResponseInputContent } from 'openai/resources/responses/responses';
import { describe, expect, it } from 'vitest';
import { IMAGE_TOKENS, PDF_PAGE_TOKENS } from '../attachments/files';
import { IMAGE_DETAIL } from './items';

const apiKey = process.env['OPENAI_API_KEY'];
const models = (process.env['SMOKE_TOKEN_MODELS'] ?? process.env['SMOKE_MODEL'] ?? '')
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean);

/** A PNG of horizontal stripes, built by hand so the test needs no image library. */
function stripedPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit grayscale
  const rows = Array.from({ length: height }, (_, y) =>
    Buffer.concat([Buffer.from([0]), Buffer.alloc(width, y % 16 < 8 ? 40 : 220)]),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const LOREM =
  'The quarterly report lists revenue, costs and headcount for each office, with notes on hiring, travel and the new contracts signed this year. ';

/**
 * A PDF with a valid cross-reference table, on US Letter pages by default:
 * - `text`: a dense page of prose, 11-point lines from top to bottom (45 on Letter);
 * - `scan`: one full-page grayscale image (150 dpi on Letter) and no text, as a scanner makes;
 * - `mixed`: the text, with the image as a picture in a corner;
 * - `vector`: a bar chart drawn with paths, no text and no image.
 */
function pagedPdf(
  pages: number,
  kind: 'text' | 'scan' | 'mixed' | 'vector',
  [pageWidth, pageHeight]: readonly [number, number] = [612, 792],
): Buffer {
  const objects: (string | Buffer)[] = [];
  const add = (object: string | Buffer): number => objects.push(object);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // the page tree, filled in below
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const [scanWidth, scanHeight] = [1275, 1650];
  const scan = deflateSync(
    Buffer.concat(
      Array.from({ length: scanHeight }, (_, y) =>
        Buffer.alloc(scanWidth, y % 24 < 12 && y > 150 && y < 1500 ? 30 : 245),
      ),
    ),
  );
  const image = add(
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${scanWidth} /Height ${scanHeight} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${scan.length} >>\nstream\n`,
        'latin1',
      ),
      scan,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  const kids: number[] = [];
  for (let page = 0; page < pages; page += 1) {
    const text = `BT /F1 11 Tf 13 TL 50 ${pageHeight - 52} Td ${Array.from(
      { length: Math.floor((pageHeight - 100) / 13) },
      (_, line) => `(${`${page + 1}.${line + 1} ${LOREM}`.slice(0, 95)}) Tj T*`,
    ).join(' ')} ET`;
    const picture =
      kind === 'scan'
        ? `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im1 Do Q`
        : `q 300 0 0 388 ${pageWidth - 320} 20 cm /Im1 Do Q`;
    const chart = Array.from(
      { length: 40 },
      (_, bar) => `${50 + bar * 12} 100 8 ${50 + ((bar * 37) % 500)} re f`,
    ).join(' ');
    const content =
      kind === 'text'
        ? text
        : kind === 'scan'
          ? picture
          : kind === 'vector'
            ? `0.2 0.4 0.8 rg ${chart}`
            : `${text} ${picture}`;
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Contents ${stream} 0 R /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${image} 0 R >> >> >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] /Count ${pages} >>`;
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = parts[0]?.length ?? 0;
  const offsets = objects.map((object, index) => {
    const offset = length;
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'latin1'),
      typeof object === 'string' ? Buffer.from(object, 'latin1') : object,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    parts.push(part);
    length += part.length;
    return offset;
  });
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, '0')} 00000 n \n`;
  trailer += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(Buffer.from(trailer, 'latin1'));
  return Buffer.concat(parts);
}

const images = [
  { name: 'photo 2048×1536 (the widget’s largest)', png: stripedPng(2048, 1536) },
  { name: 'square 2048×2048', png: stripedPng(2048, 2048) },
  { name: 'square 1600×1600 (2,500 patches)', png: stripedPng(1600, 1600) },
  { name: 'square 1024×1024', png: stripedPng(1024, 1024) },
  { name: 'panorama 2048×400', png: stripedPng(2048, 400) },
  { name: 'screenshot 800×500', png: stripedPng(800, 500) },
  { name: 'large 4000×3000 (API client, no widget)', png: stripedPng(4000, 3000) },
];
const PDF_PAGES = 10;
const pdfs = [
  { name: `${PDF_PAGES} pages of text`, pdf: pagedPdf(PDF_PAGES, 'text') },
  { name: `${PDF_PAGES} scanned pages`, pdf: pagedPdf(PDF_PAGES, 'scan') },
  { name: `${PDF_PAGES} pages of text and a picture`, pdf: pagedPdf(PDF_PAGES, 'mixed') },
  { name: `${PDF_PAGES} scanned A4 pages`, pdf: pagedPdf(PDF_PAGES, 'scan', [595, 842]) },
  {
    name: `${PDF_PAGES} A4 pages of text and a picture`,
    pdf: pagedPdf(PDF_PAGES, 'mixed', [595, 842]),
  },
  { name: `${PDF_PAGES} pages of a vector chart`, pdf: pagedPdf(PDF_PAGES, 'vector') },
  // Larger pages read more pixels and aren't covered by the estimate: logged, not checked.
  {
    name: `${PDF_PAGES} scanned A3 pages`,
    pdf: pagedPdf(PDF_PAGES, 'scan', [842, 1191]),
    checked: false,
  },
  {
    name: `${PDF_PAGES} A3 pages of text and a picture`,
    pdf: pagedPdf(PDF_PAGES, 'mixed', [842, 1191]),
    checked: false,
  },
];

describe.skipIf(!apiKey || models.length === 0)('attachment token estimates (live)', () => {
  const client = new OpenAI({ apiKey, timeout: 60_000, maxRetries: 2 });

  async function count(model: string, part?: ResponseInputContent): Promise<number> {
    const content: ResponseInputContent[] = [{ type: 'input_text', text: 'Describe this.' }];
    if (part) content.unshift(part);
    const result = await client.responses.inputTokens.count({
      model,
      input: [{ type: 'message', role: 'user', content }],
    });
    return result.input_tokens;
  }

  for (const model of models) {
    it(`reserves enough for images on ${model}`, { timeout: 120_000 }, async () => {
      const base = await count(model);
      const sent: number[] = [];
      for (const { name, png } of images) {
        const imageUrl = `data:image/png;base64,${png.toString('base64')}`;
        const tokens: Record<string, number> = {};
        for (const detail of ['low', 'high', 'auto'] as const) {
          tokens[detail] =
            (await count(model, { type: 'input_image', image_url: imageUrl, detail })) - base;
        }
        console.log(`${model} image ${name}: ${JSON.stringify(tokens)}`);
        sent.push(tokens[IMAGE_DETAIL] ?? Infinity);
      }
      expect(Math.max(...sent)).toBeLessThanOrEqual(IMAGE_TOKENS);
    });

    it(`reserves enough for PDF pages on ${model}`, { timeout: 120_000 }, async () => {
      const base = await count(model);
      const perPage: number[] = [];
      for (const { name, pdf, checked = true } of pdfs) {
        const fileData = `data:application/pdf;base64,${pdf.toString('base64')}`;
        const tokens: Record<string, number> = {};
        for (const detail of ['low', 'high', 'auto', 'sent'] as const) {
          // askdare sends PDFs without a detail (`items.ts`).
          const level = detail === 'sent' ? undefined : detail;
          tokens[detail] =
            (await count(model, {
              type: 'input_file',
              filename: 'report.pdf',
              file_data: fileData,
              ...(level ? { detail: level } : {}),
            })) - base;
        }
        console.log(`${model} PDF ${name}: ${JSON.stringify(tokens)}`);
        if (checked) perPage.push((tokens['sent'] ?? Infinity) / PDF_PAGES);
      }
      expect(Math.max(...perPage)).toBeLessThanOrEqual(PDF_PAGE_TOKENS);
    });
  }
});
