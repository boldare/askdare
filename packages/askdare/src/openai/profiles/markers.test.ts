import { describe, expect, it } from 'vitest';
import { MarkerStripper, stripMarkers } from './markers';

/** Every way to cut a text in two, and one character at a time. */
function streamed(text: string): Set<string> {
  const run = (deltas: readonly string[]): string => {
    const stripper = new MarkerStripper();
    return deltas.map((delta) => stripper.push(delta)).join('') + stripper.flush();
  };
  const cuts = Array.from({ length: text.length }, (_, at) => [text.slice(0, at), text.slice(at)]);
  return new Set([...cuts.map(run), run([...text])]);
}

describe('citation markers of a provider', () => {
  it.each([
    // Recorded in spike S6b.
    ['The plan costs 10 EUR【untrusted_tool_result.results[0].text】.', 'The plan costs 10 EUR.'],
    ['One【4†source】 two【12:0†file.md】', 'One two'],
    ['Done `a` and【untrusted_tool_result.results[12].text】 `b`.', 'Done `a` and `b`.'],
    // Indentation is how lists nest, so it never counts as code.
    [
      '- Basic\n    - Costs 10 EUR【untrusted_tool_result.results[0].text】',
      '- Basic\n    - Costs 10 EUR',
    ],
    ['- Basic\n\t- Costs 10 EUR【4†source】', '- Basic\n\t- Costs 10 EUR'],
    ['1. Basic\n\n    Costs 10 EUR【4†source】', '1. Basic\n\n    Costs 10 EUR'],
    // An opening backtick without its pair ends with the paragraph.
    ['A ` alone.\n\nOne【4†source】.', 'A ` alone.\n\nOne.'],
    ['```js\nconst a = 1;\n```\nOne【4†source】.', '```js\nconst a = 1;\n```\nOne.'],
  ])('go, however the stream cuts them: %s', (text, clean) => {
    expect(stripMarkers(text)).toBe(clean);
    expect(streamed(text)).toEqual(new Set([clean]));
  });

  it.each([
    '【重要】お知らせ',
    '【FAQ】よくある質問',
    '【Node.js】の使い方',
    '第【3】章',
    'an open 【 bracket',
    'a closing 】 bracket',
    'code: a[0].b and [doc_1]',
    // What a Chinese or Japanese text sets off can look like a path (code review).
    '请设置【API_KEY】后重试',
    '【user_id】は必須です',
    '【results[2]】Start',
    '【第1章†注】',
    // Code holds what it shows, a marker included.
    'Use `【a[0]】` here',
    'Use `【4†source】` here',
    'Use ``a ` 【4†source】`` here',
    'Run:\n\n```\n【4†source】\n\n【untrusted_tool_result.results[0].text】\n```\n',
    '~~~md\n```\n【4†source】\n~~~\n',
    '- Run:\n  ```sh\n  a\n\n  【4†source】\n  ```',
  ])('leave ordinary text alone: %s', (text) => {
    expect(stripMarkers(text)).toBe(text);
    expect(streamed(text)).toEqual(new Set([text]));
  });

  it('reads a long answer in no time', () => {
    const started = performance.now();
    for (const text of ['【'.repeat(200_000), '`【4†'.repeat(50_000), ' '.repeat(200_000)]) {
      expect(stripMarkers(text)).toBe(text);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('holds back an open bracket only so long, so a stream never stalls on one', () => {
    const stripper = new MarkerStripper();
    expect(stripper.push('Text 【open')).toBe('Text ');
    expect(stripper.push('x'.repeat(100))).toBe('');
    expect(stripper.push('y'.repeat(100))).toBe(`【open${'x'.repeat(100)}${'y'.repeat(100)}`);
    expect(stripper.flush()).toBe('');
  });
});
