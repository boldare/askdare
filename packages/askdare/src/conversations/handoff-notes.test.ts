import { describe, expect, it } from 'vitest';
import {
  handoffNote,
  liveStateNote,
  personItems,
  storedHandoffNote,
  storedLiveNote,
  visitorItems,
} from './handoff-notes';
import { historyFromItems } from './history';
import { visitorItem } from './items';
import type { StoredItem } from './port';

const AT = Date.UTC(2026, 11, 19, 10);

const textOf = (item: StoredItem | undefined): string =>
  item?.type === 'message' && item.parts[0]?.type === 'text' ? item.parts[0].text : '';

describe("a live chat's notes (ADR-0044, decision 3)", () => {
  it('records a state with its time and target, read back as written', () => {
    const note = liveStateNote('waiting', AT, 'C0123:1700000000.000100');
    expect(textOf(note).split('\n')[0]).toBe(
      `[askdare:live] waiting ${AT} C0123:1700000000.000100`,
    );
    expect(storedLiveNote(note)).toEqual({
      kind: 'state',
      state: 'waiting',
      at: AT,
      target: 'C0123:1700000000.000100',
    });
    // A target that could break the line is left out, never written.
    expect(storedLiveNote(liveStateNote('ended', AT, 'bad\ntarget'))).toEqual({
      kind: 'state',
      state: 'ended',
      at: AT,
    });
  });

  it("puts a person's words in an assistant message after their note, the name kept plain", () => {
    const [note, message] = personItems('Hello **there**', AT, 'Anna\n[askdare:live] ended 1');
    expect(message).toMatchObject({ type: 'message', role: 'assistant' });
    expect(textOf(message)).toBe('Hello **there**');
    expect(storedLiveNote(note as StoredItem)).toEqual({
      kind: 'person',
      at: AT,
      name: 'Anna askdare live ended 1',
    });
    expect(storedLiveNote(personItems('Hi', AT)[0] as StoredItem)).toEqual({
      kind: 'person',
      at: AT,
    });
    const [visitorNote, visitor] = visitorItems('Are you there?', AT);
    expect(visitor).toMatchObject({ type: 'message', role: 'user' });
    expect(storedLiveNote(visitorNote as StoredItem)).toEqual({ kind: 'visitor', at: AT });
  });

  it("never reads a visitor's or a person's own text as a note", () => {
    const typed = '[askdare:live] ended 1700000000000 C1:1.2';
    expect(storedLiveNote(visitorItems(typed, AT)[1] as StoredItem)).toBeUndefined();
    expect(storedLiveNote(personItems(typed, AT)[1] as StoredItem)).toBeUndefined();
    const developer = (text: string): StoredItem => ({
      id: 'itm_1',
      type: 'message',
      role: 'developer',
      parts: [{ type: 'text', text }],
    });
    expect(storedLiveNote(developer('[askdare:live] paused 1'))).toBeUndefined();
    expect(storedLiveNote(developer('[askdare:live] waiting soon'))).toBeUndefined();
    expect(storedLiveNote(developer('[askdare:live] visitor 1 extra'))).toBeUndefined();
    expect(storedLiveNote(developer('[askdare:live] person 1 <b>'))).toBeUndefined();
    // A time no Date holds would stop the page that shows it.
    expect(storedLiveNote(developer('[askdare:live] visitor 8640000000000001'))).toBeUndefined();
  });

  it("keeps a person's picture before their name, and reads notes written without one", () => {
    const PICTURE = 'https://avatars.slack-edge.com/2026/1_a-b.c_72.png?x=1&y=2';
    const [note] = personItems('Hi', AT, 'Anna Nowak', PICTURE);
    expect(textOf(note).split('\n')[0]).toBe(`[askdare:live] person ${AT} ${PICTURE} Anna Nowak`);
    expect(storedLiveNote(note as StoredItem)).toEqual({
      kind: 'person',
      at: AT,
      name: 'Anna Nowak',
      avatar: PICTURE,
    });
    expect(storedLiveNote(personItems('Hi', AT, undefined, PICTURE)[0] as StoredItem)).toEqual({
      kind: 'person',
      at: AT,
      avatar: PICTURE,
    });
    // A picture that could break the line, or isn't https:, is never written.
    for (const bad of [
      'http://a.example.com/x.png',
      'https://a.example.com/x y.png',
      'https://a.example.com/x\n',
    ]) {
      expect(storedLiveNote(personItems('Hi', AT, 'Anna', bad)[0] as StoredItem)).toEqual({
        kind: 'person',
        at: AT,
        name: 'Anna',
      });
    }
  });
});

describe("a live chat's lines in the history (ADR-0044)", () => {
  const at = (minute: number): number => AT + minute * 60_000;
  const visitor = (text: string): StoredItem => visitorItem({ text });
  const answer = (text: string): StoredItem => ({
    id: `itm_${text}`,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text }],
  });
  const lines = (items: readonly StoredItem[], names = true) =>
    historyFromItems(items, { names }).flatMap(({ text, notices }) =>
      (notices ?? []).map((notice) => [text, notice.state, notice.name]),
    );

  it("starts a page with a long chat's copied note and shows no line for it", () => {
    // The page starts after the chat's own notes: only the copies, each with a message.
    const items = [
      visitor('Still there?'),
      liveStateNote('live', at(1), 'C1:1.2'),
      ...visitorItems('Hello?', at(30)),
      liveStateNote('live', at(1), 'C1:1.2'),
      ...personItems('Yes', at(31), 'Anna'),
      liveStateNote('ended', at(40), 'C1:1.2'),
    ];
    expect(lines(items)).toEqual([['Yes', 'ended', 'Anna']]);
  });

  it('names who joined from their first message and who wrote last at the end, only with names', () => {
    const items = [
      visitor('Hi'),
      answer('Answer'),
      liveStateNote('waiting', at(0), 'C1:1.2'),
      ...visitorItems('Hello?', at(1)),
      liveStateNote('live', at(2), 'C1:1.2'),
      ...personItems('Anna here', at(2), 'Anna'),
      ...personItems('Ola here', at(3), 'Ola'),
      liveStateNote('ended', at(9), 'C1:1.2'),
      // A second chat, asked under the same answer: nobody joined.
      liveStateNote('waiting', at(20), 'C1:3.4'),
      liveStateNote('missed', at(30), 'C1:3.4'),
    ];
    expect(lines(items)).toEqual([
      ['Answer', 'waiting', undefined],
      ['Hello?', 'live', 'Anna'],
      ['Ola here', 'ended', 'Ola'],
      ['Ola here', 'waiting', undefined],
      ['Ola here', 'missed', undefined],
    ]);
    expect(lines(items, false).map(([, , name]) => name)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("a handoff note with the site's words (ADR-0056)", () => {
  const words = {
    message: 'We answer on weekdays from 9:00.\nThank you!',
    link: { url: 'https://example.com/book', label: 'Book a call' },
  };

  it('keeps its first line and sentence, and adds one line to the same item', () => {
    const plain = handoffNote('unavailable');
    const note = handoffNote('unavailable', undefined, words);
    const lines = textOf(note).split('\n');
    expect(lines.slice(0, 2)).toEqual(textOf(plain).split('\n'));
    expect(lines.slice(2)).toEqual([
      '[askdare:handoff-words] {"message":"We answer on weekdays from 9:00.\\nThank you!","link":{"url":"https://example.com/book","label":"Book a call"}}',
    ]);
    expect(storedHandoffNote(note)).toEqual({ kind: 'handoff', state: 'unavailable', words });
    expect(storedHandoffNote(handoffNote('requested', 'hv_1', { link: words.link }))).toEqual({
      kind: 'handoff',
      state: 'requested',
      callId: 'hv_1',
      words: { link: words.link },
    });
  });

  it('writes no line without words, and reads a note without one as before', () => {
    expect(textOf(handoffNote('sent', 'call_1', {}))).toBe(textOf(handoffNote('sent', 'call_1')));
    expect(storedHandoffNote(handoffNote('sent', 'call_1'))).toEqual({
      kind: 'handoff',
      state: 'sent',
      callId: 'call_1',
    });
  });

  it('drops words that fail the rules when writing and when reading, and keeps the state', () => {
    const bad = { message: 'x'.repeat(501), link: { url: 'javascript:alert(1)', label: 'Go' } };
    expect(textOf(handoffNote('unavailable', undefined, bad))).not.toContain('handoff-words');
    const stored = (line: string): StoredItem => ({
      id: 'itm_n',
      type: 'message',
      role: 'developer',
      parts: [{ type: 'text', text: `[askdare:handoff] unavailable\nSentence.\n${line}` }],
    });
    expect(
      storedHandoffNote(
        stored(
          '[askdare:handoff-words] {"message":"Fine.","link":{"url":"http://example.com","label":"Go"}}',
        ),
      ),
    ).toEqual({ kind: 'handoff', state: 'unavailable', words: { message: 'Fine.' } });
    for (const line of [
      '[askdare:handoff-words] {"message":""}',
      '[askdare:handoff-words] not json',
      '[askdare:handoff-words] ["We answer."]',
    ]) {
      expect(storedHandoffNote(stored(line)), line).toEqual({
        kind: 'handoff',
        state: 'unavailable',
      });
    }
  });
});

describe("a handoff note's words read back (ADR-0056)", () => {
  it('keeps only the url and label of a stored link, whatever else the line holds', () => {
    const stored: StoredItem = {
      id: 'itm_k',
      type: 'message',
      role: 'developer',
      parts: [
        {
          type: 'text',
          text: '[askdare:handoff] unavailable\nSentence.\n[askdare:handoff-words] {"message":"Fine.","link":{"url":"https://example.com/book","label":"Book","target":"_top","rel":"opener"},"extra":true}',
        },
      ],
    };
    const note = storedHandoffNote(stored);
    expect(note).toEqual({
      kind: 'handoff',
      state: 'unavailable',
      words: { message: 'Fine.', link: { url: 'https://example.com/book', label: 'Book' } },
    });
    expect(note?.kind === 'handoff' && Object.keys(note.words?.link ?? {})).toEqual([
      'url',
      'label',
    ]);
  });
});

describe("a handoff note's words that break the rules are dropped on read (ADR-0056)", () => {
  const stored = (words: unknown): StoredItem => ({
    id: 'itm_r',
    type: 'message',
    role: 'developer',
    parts: [
      {
        type: 'text',
        text: `[askdare:handoff] unavailable\nSentence.\n[askdare:handoff-words] ${JSON.stringify(words)}`,
      },
    ],
  });
  const message = 'Back at 9.';
  const link = { url: 'https://example.com/book', label: 'Book' };
  const kept = (words: Record<string, unknown>) => ({
    kind: 'handoff',
    state: 'unavailable',
    words,
  });

  it('drops a label over 120 characters, and keeps one of 120', () => {
    const long = { ...link, label: 'x'.repeat(121) };
    expect(storedHandoffNote(stored({ message, link: long }))).toEqual(kept({ message }));
    const longest = { ...link, label: 'x'.repeat(120) };
    expect(storedHandoffNote(stored({ message, link: longest }))).toEqual(
      kept({ message, link: longest }),
    );
  });

  it('drops a message, label or URL with DEL or a C1 control', () => {
    // From code points: these characters are invisible, and a stray escape could hide them.
    for (const control of [0x7f, 0x80, 0x85, 0x9f].map((code) => String.fromCharCode(code))) {
      expect(storedHandoffNote(stored({ message: `Back${control} at 9.`, link }))).toEqual(
        kept({ link }),
      );
      expect(
        storedHandoffNote(stored({ message, link: { ...link, label: `Bo${control}ok` } })),
      ).toEqual(kept({ message }));
      expect(
        storedHandoffNote(
          stored({ message, link: { ...link, url: `https://example.com/bo${control}ok` } }),
        ),
      ).toEqual(kept({ message }));
    }
  });
});

describe("a handoff note's link read back (ADR-0056)", () => {
  it('drops an empty label and an https: URL with a password, and keeps the message', () => {
    for (const link of [
      { url: 'https://example.com/book', label: '' },
      { url: 'https://:secret@example.com/book', label: 'Book' },
    ]) {
      const stored: StoredItem = {
        id: 'itm_l',
        type: 'message',
        role: 'developer',
        parts: [
          {
            type: 'text',
            text: `[askdare:handoff] unavailable\nSentence.\n[askdare:handoff-words] ${JSON.stringify({ message: 'Back at 9.', link })}`,
          },
        ],
      };
      expect(storedHandoffNote(stored), JSON.stringify(link)).toEqual({
        kind: 'handoff',
        state: 'unavailable',
        words: { message: 'Back at 9.' },
      });
    }
  });
});

describe("a handoff note's link whose scheme isn't at its start (ADR-0056)", () => {
  it('drops it on read, and keeps the message', () => {
    for (const url of [
      "javascript:alert('https://x')",
      'data:text/html,https://x',
      'javascript:alert(1)//mailto:a',
      'http://evil.example/?https://x',
      "javascript:alert('tel:1')",
      'data:text/html,tel:1',
      'javascript:alert(1)//tel:1',
      'http://evil.example/?tel:1',
    ]) {
      const stored: StoredItem = {
        id: 'itm_s',
        type: 'message',
        role: 'developer',
        parts: [
          {
            type: 'text',
            text: `[askdare:handoff] unavailable\nSentence.\n[askdare:handoff-words] ${JSON.stringify({ message: 'Back at 9.', link: { url, label: 'Book' } })}`,
          },
        ],
      };
      expect(storedHandoffNote(stored), url).toEqual({
        kind: 'handoff',
        state: 'unavailable',
        words: { message: 'Back at 9.' },
      });
    }
  });
});

describe("a handoff note's words line starts with its marker (ADR-0056)", () => {
  it('ignores a line that holds the marker after other text', () => {
    const stored: StoredItem = {
      id: 'itm_m',
      type: 'message',
      role: 'developer',
      parts: [
        {
          type: 'text',
          text: '[askdare:handoff] unavailable\nSentence.\nx[askdare:handoff-words] {"message":"Back at 9."}',
        },
      ],
    };
    expect(storedHandoffNote(stored)).toEqual({ kind: 'handoff', state: 'unavailable' });
  });
});

describe("a waiting note's request facts (ADR-0056, decision 4)", () => {
  const TARGET = 'C0123:1700000000.000100';
  const ID = `ho_${'0123456789abcdef'.repeat(2)}`;
  const facts = {
    id: ID,
    locale: 'pl',
    reason: 'cannot_help',
    trigger: 'model',
    email: true,
  } as const;
  /** A `waiting` note whose facts line holds `line`. */
  const noted = (line: string): StoredItem => ({
    id: 'itm_w',
    type: 'message',
    role: 'developer',
    parts: [
      {
        type: 'text',
        text: `[askdare:live] waiting ${AT} ${TARGET}\nSentence.\n[askdare:live-request] ${line}`,
      },
    ],
  });

  it('adds one line after the sentence, and the first line stays as a 0.9 server reads it', () => {
    const note = liveStateNote('waiting', AT, TARGET, facts);
    const lines = textOf(note).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`[askdare:live] waiting ${AT} ${TARGET}`);
    expect(lines.slice(0, 2)).toEqual(textOf(liveStateNote('waiting', AT, TARGET)).split('\n'));
    expect(lines[2]).toBe(
      `[askdare:live-request] {"id":"${ID}","locale":"pl","reason":"cannot_help","trigger":"model","email":true}`,
    );
    expect(storedLiveNote(note)).toEqual({
      kind: 'state',
      state: 'waiting',
      at: AT,
      target: TARGET,
      facts,
    });
  });

  it('writes no line without facts, or on another state', () => {
    expect(textOf(liveStateNote('waiting', AT, TARGET)).split('\n')).toHaveLength(2);
    expect(textOf(liveStateNote('missed', AT, TARGET, facts)).split('\n')).toHaveLength(2);
    expect(storedLiveNote(liveStateNote('waiting', AT, TARGET))).not.toHaveProperty('facts');
  });

  it('reads every invalid variant as no facts, and keeps the state', () => {
    const good = { ...facts };
    for (const variant of [
      { ...good, id: 'ho_short' },
      { ...good, id: `hv_${'0'.repeat(32)}` },
      { ...good, locale: 'pl pl' },
      { ...good, locale: '' },
      { ...good, reason: 'curious' },
      { ...good, trigger: 'person' },
      { ...good, email: 'yes' },
      { ...good, email: 1 },
      { ...good, extra: 1 },
      { id: ID, locale: 'pl', reason: 'cannot_help', trigger: 'model' },
    ]) {
      expect(storedLiveNote(noted(JSON.stringify(variant))), JSON.stringify(variant)).toEqual({
        kind: 'state',
        state: 'waiting',
        at: AT,
        target: TARGET,
      });
    }
    for (const broken of ['{', '[]', '"text"', 'null']) {
      expect(storedLiveNote(noted(broken))).not.toHaveProperty('facts');
    }
    expect(storedLiveNote(noted(JSON.stringify(good)))).toHaveProperty('facts', facts);
  });

  it('never writes invalid facts, nor a key it does not know', () => {
    const note = liveStateNote('waiting', AT, TARGET, { ...facts, locale: 'no spaces' });
    expect(textOf(note)).not.toContain('[askdare:live-request]');
    const extra = { ...facts, contact: 'anna@example.com' } as typeof facts;
    const kept = liveStateNote('waiting', AT, TARGET, extra);
    expect(textOf(kept)).not.toContain('anna@example.com');
    expect(storedLiveNote(kept)).toHaveProperty('facts', facts);
  });
});

describe("a live state note's place line (ADR-0057, decision 1)", () => {
  const TARGET = 'C0123:1700000000.000100';
  const PLACE = '[askdare:live-place] channel';
  const facts = {
    id: `ho_${'0123456789abcdef'.repeat(2)}`,
    locale: 'en',
    reason: 'visitor_asked',
    trigger: 'visitor',
    email: false,
  } as const;
  /** A state note whose lines after the first are `rest`. */
  const noted = (first: string, ...rest: string[]): StoredItem => ({
    id: 'itm_p',
    type: 'message',
    role: 'developer',
    parts: [{ type: 'text', text: [first, ...rest].join('\n') }],
  });

  it('is written only when asked, last, and leaves the first line and the sentence as they were', () => {
    for (const state of ['waiting', 'live', 'ended', 'missed'] as const) {
      const plain = textOf(liveStateNote(state, AT, TARGET)).split('\n');
      const placed = textOf(liveStateNote(state, AT, TARGET, undefined, true)).split('\n');
      expect(placed, state).toEqual([...plain, PLACE]);
      expect(storedLiveNote(liveStateNote(state, AT, TARGET, undefined, true))).toEqual({
        kind: 'state',
        state,
        at: AT,
        target: TARGET,
        channelOnly: true,
      });
      expect(textOf(liveStateNote(state, AT, TARGET, undefined, false))).toBe(plain.join('\n'));
      expect(storedLiveNote(liveStateNote(state, AT, TARGET))).not.toHaveProperty('channelOnly');
    }
  });

  it('follows the facts line on a waiting note', () => {
    const lines = textOf(liveStateNote('waiting', AT, TARGET, facts, true)).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.slice(0, 3)).toEqual(
      textOf(liveStateNote('waiting', AT, TARGET, facts)).split('\n'),
    );
    expect(lines[3]).toBe(PLACE);
    expect(storedLiveNote(liveStateNote('waiting', AT, TARGET, facts, true))).toEqual({
      kind: 'state',
      state: 'waiting',
      at: AT,
      target: TARGET,
      facts,
      channelOnly: true,
    });
  });

  it('is read back only from a line after the first that is exactly the line', () => {
    const first = `[askdare:live] live ${AT} ${TARGET}`;
    expect(storedLiveNote(noted(first, 'Sentence.', PLACE))).toHaveProperty('channelOnly', true);
    expect(storedLiveNote(noted(first, PLACE, 'Sentence.'))).toHaveProperty('channelOnly', true);
    for (const near of [
      '[askdare:live-place] console',
      '[askdare:live-place] both',
      '[askdare:live-place] channel ',
      ' [askdare:live-place] channel',
      '[askdare:live-place]  channel',
      '[askdare:live-place]channel',
      '[askdare:live-place] Channel',
      '[askdare:live-place] channel extra',
      '[askdare:live-place]',
    ]) {
      const read = storedLiveNote(noted(first, 'Sentence.', near));
      expect(read, JSON.stringify(near)).toMatchObject({ kind: 'state', state: 'live' });
      expect(read, JSON.stringify(near)).not.toHaveProperty('channelOnly');
    }
    // The line first is no live note at all, and after a valid first line's target it isn't one.
    expect(storedLiveNote(noted(PLACE, first, 'Sentence.'))).toBeUndefined();
    expect(storedLiveNote(noted(`${first} ${PLACE}`, 'Sentence.'))).toBeUndefined();
  });

  it('never makes a note of another kind say anything', () => {
    const person = personItems('Hello', AT, 'Anna')[0];
    expect(storedLiveNote(person ?? noted(''))).toEqual({ kind: 'person', at: AT, name: 'Anna' });
    const visitor = noted(`[askdare:live] visitor ${AT}`, 'Sentence.', PLACE);
    expect(storedLiveNote(visitor)).toEqual({ kind: 'visitor', at: AT });
  });
});

describe("a missed chat's offer note (ADR-0056, decision 4)", () => {
  const ID = `ho_${'fedcba9876543210'.repeat(2)}`;
  const request = { id: ID, reason: 'visitor_asked', trigger: 'visitor' } as const;
  const words = { message: 'Back at 9.' };

  it('adds a last line that marks it, read back with the words', () => {
    const note = handoffNote('requested', 'hm_1', words, request);
    const lines = textOf(note).split('\n');
    expect(lines[0]).toBe('[askdare:handoff] requested hm_1');
    expect(lines.at(-1)).toBe(
      `[askdare:missed-offer] {"id":"${ID}","reason":"visitor_asked","trigger":"visitor"}`,
    );
    expect(storedHandoffNote(note)).toEqual({
      kind: 'handoff',
      state: 'requested',
      callId: 'hm_1',
      words,
      missed: request,
    });
    expect(storedHandoffNote(handoffNote('unavailable', undefined, {}, request))).toEqual({
      kind: 'handoff',
      state: 'unavailable',
      missed: request,
    });
  });

  it('reads a line with an unknown key or a bad value as no offer', () => {
    for (const line of [
      JSON.stringify({ ...request, extra: true }),
      JSON.stringify({ ...request, id: 'ho_1' }),
      JSON.stringify({ ...request, reason: 'bored' }),
      JSON.stringify({ id: ID, reason: 'sales' }),
      '{',
    ]) {
      const item: StoredItem = {
        id: 'itm_o',
        type: 'message',
        role: 'developer',
        parts: [
          {
            type: 'text',
            text: `[askdare:handoff] unavailable\nSentence.\n[askdare:missed-offer] ${line}`,
          },
        ],
      };
      expect(storedHandoffNote(item), line).toEqual({ kind: 'handoff', state: 'unavailable' });
    }
  });

  it('never writes an invalid request, nor a key it does not know', () => {
    for (const bad of [
      { ...request, id: 'ho_1' },
      { ...request, id: `hv_${'0'.repeat(32)}` },
      { ...request, reason: 'bored' },
      { ...request, trigger: 'person' },
    ]) {
      const note = handoffNote('unavailable', undefined, words, bad as unknown as typeof request);
      expect(textOf(note), JSON.stringify(bad)).not.toContain('[askdare:missed-offer]');
      expect(storedHandoffNote(note)).toEqual({ kind: 'handoff', state: 'unavailable', words });
    }
    const extra = { ...request, contact: 'anna@example.com' } as typeof request;
    const kept = handoffNote('unavailable', undefined, words, extra);
    expect(textOf(kept)).not.toContain('anna@example.com');
    expect(textOf(kept).split('\n').at(-1)).toBe(
      `[askdare:missed-offer] {"id":"${ID}","reason":"visitor_asked","trigger":"visitor"}`,
    );
    expect(storedHandoffNote(kept)).toHaveProperty('missed', request);
  });
});
