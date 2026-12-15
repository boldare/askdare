import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Lexer } from 'marked';
import { describe, expect, it } from 'vitest';
import { foldLexerOptions, lexerOnlyMarked } from '../scripts/marked-lexer-only';

// The build folds the options of askdare's only call, `Lexer.lex(text, { gfm: true })`, into marked
// (scripts/marked-lexer-only.ts). This file checks the folded code and compares its Lexer with
// marked's own on the repository's docs. The package's docs/ is a copy the build makes, so the
// comparison reads the root's.
const DOCS = new URL('../../../docs/', import.meta.url);

const cutMarked = async (): Promise<string> =>
  lexerOnlyMarked(await readFile(createRequire(import.meta.url).resolve('marked'), 'utf8'));

describe("marked, with askdare's options folded in", () => {
  it('reads no fixed option and keeps the tokenizer the Lexer adds', async () => {
    const cut = await cutMarked();
    expect(cut).not.toMatch(/this\.options\.(?:pedantic|breaks|silent|extensions|hooks|gfm)\b/);
    expect(cut).toContain('this.options.tokenizer');
  });

  it("lexes the repository's docs, whole and by paragraph, exactly as marked does", async () => {
    const cut = await cutMarked();
    const module = (await import(
      `data:text/javascript;base64,${Buffer.from(cut).toString('base64')}`
    )) as { Lexer: typeof Lexer };
    const files = (await readdir(DOCS, { recursive: true })).filter((name) => name.endsWith('.md'));
    expect(files.length).toBeGreaterThan(50);
    for (const name of files) {
      const text = await readFile(new URL(name, DOCS), 'utf8');
      for (const sample of [text, ...text.split(/\n[ \t]*\n/)]) {
        expect(module.Lexer.lex(sample, { gfm: true }), name).toEqual(
          Lexer.lex(sample, { gfm: true }),
        );
      }
    }
  });

  it('folds reads only, and leaves the options it does not fix', () => {
    expect(
      foldLexerOptions(
        'class L{constructor(e){this.options=e,this.options.tokenizer=this.options.tokenizer||1,' +
          'this.options.hooks=2,this.options.gfm++}lex(s){return this.options.pedantic?s:' +
          'this.options.gfm&&!this.options.breaks&&this.options.extensions?.block?.(s)}}',
      ),
    ).toBe(
      'class L{constructor(e){this.options=e,this.options.tokenizer=this.options.tokenizer||1,' +
        'this.options.hooks=2,this.options.gfm++}lex(s){return (void 0)?s:' +
        '(!0)&&!(void 0)&&(void 0)?.block?.(s)}}',
    );
  });

  it('fails the build when marked no longer reads its options this way', () => {
    expect(() => foldLexerOptions('class L{lex(){return this.options.gfm}}')).toThrow(
      /marked-lexer-only/,
    );
    expect(() => foldLexerOptions('class L{lex(o){return o.pedantic}}')).toThrow(
      /marked-lexer-only/,
    );
  });
});
