import { describe, expect, it } from 'vitest';
import { escapeMarkdown } from './markdown';

const INLINE = '\\`*_[]<>~|';

/**
 * Each character of `chars` follows an odd run of backslashes, so Markdown reads it as text,
 * and every other run of backslashes is even, so it escapes nothing.
 */
function escapedEverywhere(text: string, chars: string = INLINE): boolean {
  let run = 0;
  for (const char of text) {
    if (char === '\\') {
      run++;
      continue;
    }
    if ((run % 2 === 1) !== chars.includes(char)) return false;
    run = 0;
  }
  return run % 2 === 0;
}

describe('escapeMarkdown', () => {
  it.each([
    [
      'a link',
      '[your account](https://attacker.example/login)',
      '\\[your account\\](https://attacker.example/login)',
    ],
    ['an image', '![](https://attacker.example/p.png)', '!\\[\\](https://attacker.example/p.png)'],
    ['a reference', '[1]: https://attacker.example', '\\[1\\]: https://attacker.example'],
    [
      'HTML',
      '<img src="https://attacker.example/i.png">',
      '\\<img src="https://attacker.example/i.png"\\>',
    ],
    ['an autolink', '<https://attacker.example>', '\\<https://attacker.example\\>'],
    ['emphasis', '**urgent** _now_', '\\*\\*urgent\\*\\* \\_now\\_'],
    ['code', '`rm -rf`', '\\`rm -rf\\`'],
    ['strikethrough', '~~paid~~', '\\~\\~paid\\~\\~'],
    ['a table row', '| a | b |', '\\| a \\| b \\|'],
    ['a quote', '> said the bot', '\\> said the bot'],
    [
      'a backslash before a bracket',
      '\\[x](https://attacker.example)',
      '\\\\\\[x\\](https://attacker.example)',
    ],
  ])('escapes %s', (_, text, escaped) => {
    expect(escapeMarkdown(text)).toBe(escaped);
  });

  it('escapes a heading at the start of a line, after up to three spaces', () => {
    expect(escapeMarkdown('# Call me\n   ## now\n    # code\nissue #12')).toBe(
      '\\# Call me\n   \\## now\n    # code\nissue #12',
    );
  });

  it('leaves plain text, addresses and URLs as they are', () => {
    const text =
      'Order 12-34 (paid): anna.smith@example.com, https://example.com/a-b?c=1&d=2! 50% off.';
    expect(escapeMarkdown(text)).toBe(text);
  });

  it('leaves no Markdown character unescaped, whatever the visitor typed', () => {
    const nasty = [
      '\\\\[x](https://attacker.example)',
      '\\',
      'end\\',
      '[a]\\(b) <c>\\<d> `e`\\` *f*\\* _g_\\_ ~h~ |i|',
      '\\\\\\[\\]\\<\\>',
    ];
    for (const text of nasty) expect(escapedEverywhere(escapeMarkdown(text)), text).toBe(true);
  });
});
