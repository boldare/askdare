import { describe, expect, it } from 'vitest';
import { CHECK_MAX_SOURCE_CHARS } from './bounds';
import { type CheckSource, collectSources, cutSources } from './sources';

describe('collectSources', () => {
  it('puts cited sources first, in the order cited, then the others in the order read', () => {
    const { observe, sources } = collectSources();
    observe.searched({ key: 'passage:a', path: 'a.md', text: 'A' });
    observe.searched({ key: 'passage:b', path: 'b.md', text: 'B' });
    observe.searched({ key: 'file:c', path: undefined, text: 'C' });
    observe.searched({ key: 'passage:d', path: 'd.md', text: 'D' });
    observe.cited({ index: 1, key: 'passage:d', kind: 'passage', path: 'd.md', text: 'D' });
    observe.cited({ index: 2, key: 'passage:b', kind: 'passage', path: 'b.md', text: 'B' });
    expect(sources()).toEqual([
      { text: 'D', cited: true, marker: '[1]', path: 'd.md' },
      { text: 'B', cited: true, marker: '[2]', path: 'b.md' },
      { text: 'A', cited: false, path: 'a.md' },
      { text: 'C', cited: false },
    ]);
  });

  it('lists each key once, with the texts of its searches joined by a newline', () => {
    const { observe, sources } = collectSources();
    observe.searched({ key: 'file:f', path: 'f.md', text: 'First part.' });
    observe.searched({ key: 'passage:p', path: undefined, text: 'Alone.' });
    observe.searched({ key: 'file:f', path: 'f.md', text: 'Second part.' });
    observe.cited({ index: 1, key: 'passage:p', kind: 'passage', path: undefined, text: 'Alone.' });
    observe.cited({ index: 1, key: 'passage:p', kind: 'passage', path: undefined, text: 'Alone.' });
    expect(sources()).toEqual([
      { text: 'Alone.', cited: true, marker: '[1]' },
      { text: 'First part.\nSecond part.', cited: false, path: 'f.md' },
    ]);
  });

  it("gives a cited source without text its key's searched text, and leaves out one with none", () => {
    const { observe, sources } = collectSources();
    observe.searched({ key: 'file:f', path: 'f.md', text: 'Read.' });
    observe.searched({ key: 'file:f', path: 'f.md', text: 'Read again.' });
    observe.cited({ index: 1, key: 'file:f', kind: 'file', path: 'f.md', text: undefined });
    observe.cited({ index: 2, key: 'file:g', kind: 'file', path: 'g.md', text: undefined });
    observe.searched({ key: 'passage:empty', path: 'e.md', text: '' });
    expect(sources()).toEqual([
      { text: 'Read.\nRead again.', cited: true, marker: '[1]', path: 'f.md' },
    ]);
  });

  it('leaves out web citations, which never support a statement', () => {
    const { observe, sources } = collectSources();
    observe.cited({
      index: 1,
      key: 'url:https://example.com',
      kind: 'web',
      path: undefined,
      text: 'Web.',
    });
    observe.cited({ index: 2, key: 'passage:p', kind: 'passage', path: undefined, text: 'Ours.' });
    expect(sources()).toEqual([{ text: 'Ours.', cited: true, marker: '[2]' }]);
  });

  it('ignores dropped markers', () => {
    const { observe, sources } = collectSources();
    observe.dropped(3);
    expect(sources()).toEqual([]);
  });
});

describe('cutSources', () => {
  const source = (chars: number, cited = true): CheckSource => ({
    text: 'x'.repeat(chars),
    cited,
  });

  it('keeps 30,000 and 10,000 of 30,000, 15,000 and 5,000 characters: 40,000 in all', () => {
    const kept = cutSources([source(30_000), source(15_000), source(5_000)]);
    expect(kept.map(({ text }) => text.length)).toEqual([30_000, 10_000]);
    expect(kept.reduce((sum, { text }) => sum + text.length, 0)).toBe(CHECK_MAX_SOURCE_CHARS);
  });

  it('keeps sources whole up to the limit, in their order, and what they say of themselves', () => {
    const first = { text: 'a'.repeat(39_999), cited: true, marker: '[1]', path: 'a.md' };
    const second = { text: 'bc', cited: false, path: 'b.md' };
    expect(cutSources([first, second])).toEqual([first, { ...second, text: 'b' }]);
    expect(cutSources([source(40_000), source(1)])).toHaveLength(1);
    expect(cutSources([])).toEqual([]);
  });
});
