import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Lexer } from 'marked';
import { describe, expect, it } from 'vitest';
import { dropUnusedRules, lexerOnlyMarked } from '../scripts/marked-lexer-only';

// The React build cuts marked down to its classes (scripts/marked-lexer-only.ts). This runs the
// cut on the installed marked and checks that its Lexer still reads markdown exactly as marked's.
const SAMPLES = [
  '# Title\n\nSome **bold**, _italic_, `code`, ~~gone~~ and [a link](https://example.com).',
  '- a\n- [ ] task\n  - nested\n\n1. one\n2. two\n\n> quote\nlazy line',
  '```js\nlet x = 1;\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |',
  '<b>html</b> &amp; &#169; ![image](x.png) www.example.com mail@example.com\n\n---\nline  \nbreak',
  '[ref]: https://example.com\n\n[ref] and [text][ref]',
  'Title\n===\n\nSub\n---\npara\n- list after it\n| a |\n| - |\n| 1 |\npara\n> quote',
  '*a **b** c* _d_ __e__ ***f*** foo*bar*baz _a_b_ **"q"** ~one~ ~~two~~ https://x.example/z?q www.a.example',
  '*'.repeat(60),
  '',
];

describe('marked, cut to its lexer', () => {
  it('keeps the Lexer, which reads markdown exactly as before, and drops marked()', async () => {
    const file = createRequire(import.meta.url).resolve('marked');
    const cut = lexerOnlyMarked(await readFile(file, 'utf8'));
    const module = (await import(
      `data:text/javascript;base64,${Buffer.from(cut).toString('base64')}`
    )) as Record<string, unknown> & { Lexer: typeof Lexer };
    expect(Object.keys(module)).toContain('Lexer');
    expect(Object.keys(module)).not.toContain('marked');
    expect(Object.keys(module)).not.toContain('parse');
    for (const sample of SAMPLES) {
      expect(module.Lexer.lex(sample)).toEqual(Lexer.lex(sample));
    }
  });

  it('points every rule table at GFM and cuts what only the other rules used', async () => {
    const file = createRequire(import.meta.url).resolve('marked');
    const whole = await readFile(file, 'utf8');
    const cut = lexerOnlyMarked(whole);
    expect(cut.match(/\{normal:([\w$]+),gfm:\1(?:,breaks:\1)?,pedantic:\1\}/g)).toHaveLength(2);
    // The pedantic rules' own expressions are gone.
    expect(whole).toContain('openQuote');
    expect(cut).not.toContain('openQuote');
  });

  it('cuts only rules GFM replaces and variables the cut left unused', () => {
    const code =
      'var u=g(1),a=g(2),b=g(3),c=h(b),n={x:b,y:u},m={...n,x:a},o={p:c,r:u},q={...o,p:a},' +
      't={normal:n,gfm:m,pedantic:c},i={normal:o,gfm:q,breaks:c,pedantic:o};export{t as T,i as I};';
    expect(dropUnusedRules(code)).toBe(
      'var u=g(1),a=g(2),n={y:u},m={...n,x:a},o={r:u},q={...o,p:a},' +
        't={normal:m,gfm:m,pedantic:m},i={normal:q,gfm:q,breaks:q,pedantic:q};export{t as T,i as I};',
    );
  });

  it('fails the build when marked no longer has the expected shape', () => {
    expect(() => lexerOnlyMarked('export{a as Lexer};')).toThrow(/marked-lexer-only/);
    expect(() => dropUnusedRules('var a={normal:1,gfm:2};export{a as A};')).toThrow(
      /marked-lexer-only/,
    );
    // GFM rules that don't extend the normal ones.
    expect(() =>
      dropUnusedRules(
        'var n={x:1},m={x:2},t={normal:n,gfm:m,pedantic:n},i={normal:n,gfm:m,breaks:m,pedantic:n};export{t as T,i as I};',
      ),
    ).toThrow(/marked-lexer-only/);
  });
});
