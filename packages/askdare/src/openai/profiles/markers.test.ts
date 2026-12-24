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
    ['【results[2]】Start', 'Start'],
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
  ])('leave ordinary text alone: %s', (text) => {
    expect(stripMarkers(text)).toBe(text);
    expect(streamed(text)).toEqual(new Set([text]));
  });

  it('holds back an open bracket only so long, so a stream never stalls on one', () => {
    const stripper = new MarkerStripper();
    expect(stripper.push('Text 【open')).toBe('Text ');
    expect(stripper.push('x'.repeat(100))).toBe('');
    expect(stripper.push('y'.repeat(100))).toBe(`【open${'x'.repeat(100)}${'y'.repeat(100)}`);
    expect(stripper.flush()).toBe('');
  });
});
