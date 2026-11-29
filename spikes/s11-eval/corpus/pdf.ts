/**
 * A tiny PDF writer for the corpus: Helvetica text, headings, wrapped paragraphs and ruled tables,
 * A4 pages. No dependency, so the committed PDFs are reproducible byte for byte. The standard 14
 * fonts only cover WinAnsi (Latin-1 plus a few signs), so the PDFs are in English; Polish
 * documents are Markdown and HTML.
 */

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;

/** Helvetica advance widths (per 1000 em) for ASCII; others use an average. */
const WIDTHS: Record<string, number> = {
  ' ': 278, '.': 278, ',': 278, ':': 278, ';': 278, '-': 333, '(': 333, ')': 333, '/': 278,
  i: 222, l: 222, j: 222, f: 278, t: 278, r: 333, I: 278, m: 833, w: 722, M: 833, W: 944,
};
const charWidth = (c: string, bold: boolean): number =>
  (WIDTHS[c] ?? (c >= 'A' && c <= 'Z' ? 667 : c >= '0' && c <= '9' ? 556 : 556)) * (bold ? 1.05 : 1);
const textWidth = (text: string, size: number, bold = false): number =>
  [...text].reduce((w, c) => w + charWidth(c, bold), 0) * (size / 1000);

const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97,
};

/** A PDF string literal in WinAnsi: escapes, and octal for bytes above 127. */
function literal(text: string): string {
  let out = '(';
  for (const c of text) {
    const code = WIN_ANSI[c] ?? c.codePointAt(0) ?? 63;
    const byte = code > 255 ? 63 : code;
    if (c === '(' || c === ')' || c === '\\') out += `\\${c}`;
    else if (byte < 32 || byte > 126) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return `${out})`;
}

export class PdfDocument {
  readonly #title: string;
  readonly #pages: string[][] = [];
  #y = 0;

  constructor(title: string) {
    this.#title = title;
    this.#newPage();
  }

  #newPage(): void {
    this.#pages.push([]);
    this.#y = PAGE_H - MARGIN;
  }

  #ops(): string[] {
    return this.#pages.at(-1)!;
  }

  #ensure(height: number): void {
    if (this.#y - height < MARGIN) this.#newPage();
  }

  #text(x: number, y: number, text: string, size: number, bold = false): void {
    this.#ops().push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td ${literal(text)} Tj ET`);
  }

  #wrap(text: string, width: number, size: number, bold = false): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && textWidth(candidate, size, bold) > width) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) lines.push(line);
    return lines.length > 0 ? lines : [''];
  }

  heading(text: string, size = 16): this {
    this.#ensure(size * 2.2);
    this.#y -= size * 1.4;
    this.#text(MARGIN, this.#y, text, size, true);
    this.#y -= size * 0.6;
    return this;
  }

  paragraph(text: string, size = 10): this {
    for (const line of this.#wrap(text, PAGE_W - 2 * MARGIN, size)) {
      this.#ensure(size * 1.4);
      this.#y -= size * 1.4;
      this.#text(MARGIN, this.#y, line, size);
    }
    this.#y -= size * 0.6;
    return this;
  }

  /** A ruled table; `widths` are fractions of the text width. The header row repeats on a new page. */
  table(header: readonly string[], rows: readonly (readonly string[])[], widths?: readonly number[], size = 9): this {
    const total = PAGE_W - 2 * MARGIN;
    const cols = (widths ?? header.map(() => 1 / header.length)).map((f) => f * total);
    const pad = 4;
    const lineH = size * 1.3;
    const drawRow = (cells: readonly string[], bold: boolean): void => {
      const wrapped = cells.map((cell, i) => this.#wrap(cell, cols[i]! - 2 * pad, size, bold));
      const height = Math.max(...wrapped.map((l) => l.length)) * lineH + 2 * pad;
      if (this.#y - height < MARGIN) {
        this.#newPage();
        if (!bold) drawRow(header, true);
      }
      const top = this.#y;
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        this.#ops().push(`${x.toFixed(1)} ${(top - height).toFixed(1)} ${cols[i]!.toFixed(1)} ${height.toFixed(1)} re S`);
        lines.forEach((line, j) => this.#text(x + pad, top - pad - (j + 1) * lineH + size * 0.25, line, size, bold));
        x += cols[i]!;
      });
      this.#y -= height;
    };
    this.#ensure(lineH * 3);
    this.#y -= 4;
    drawRow(header, true);
    for (const row of rows) drawRow(row, false);
    this.#y -= size;
    return this;
  }

  toBytes(): Buffer {
    const objects: string[] = [];
    const add = (body: string): number => objects.push(body);
    const catalog = add('');
    const pages = add('');
    const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    this.#pages.forEach((ops, i) => {
      const footer = `BT /F1 8 Tf ${MARGIN} 30 Td ${literal(`${this.#title} - page ${i + 1} of ${this.#pages.length}`)} Tj ET`;
      const stream = `0.5 w\n${[...ops, footer].join('\n')}`;
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    });
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
    objects[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title ${literal(this.#title)} /Producer (askdare spike s11) >>`);

    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
