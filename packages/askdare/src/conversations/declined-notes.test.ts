import { describe, expect, it } from 'vitest';
import { compactionStopNote, compactionStopped } from './compaction';
import { declinedNote, storedDeclinedNote, withoutDeclined } from './declined-notes';
import { formSentNote, formValuesItem, handoffNote } from './handoff-notes';
import type { StoredItem } from './port';

let counter = 0;
const id = (): string => {
  counter += 1;
  return `itm_d${counter}`;
};
const message = (
  role: 'user' | 'assistant' | 'developer',
  text: string,
  phase?: 'commentary',
): StoredItem => ({
  id: id(),
  type: 'message',
  role,
  ...(phase ? { phase } : {}),
  parts: [{ type: 'text', text }],
});
const user = (text: string): StoredItem => message('user', text);
const assistant = (text: string, phase?: 'commentary'): StoredItem =>
  message('assistant', text, phase);
const call = (callId: string, name = 'get_weather'): StoredItem => ({
  id: id(),
  type: 'call',
  callId,
  name,
  arguments: '{"city":"Oslo"}',
});
const output = (callId: string): StoredItem => ({
  id: id(),
  type: 'call_output',
  callId,
  output: '{"tempC":12}',
});
const native = (covers: readonly string[]): StoredItem => ({
  id: id(),
  type: 'native',
  provider: 'fake',
  family: 'fake-model',
  covers,
  data: { signature: `sig-${counter}` },
});
const textOf = (item: StoredItem): string =>
  item.type === 'message'
    ? item.parts.map((part) => ('text' in part ? part.text : '')).join('')
    : '';

describe('declinedNote (ADR-0047, decision 4)', () => {
  it('writes one of two fixed developer notes, which carry no content', () => {
    expect(declinedNote(false)).toMatchObject({ type: 'message', role: 'developer' });
    expect(textOf(declinedNote(false))).toBe(
      "[askdare:declined]\nThe model declined to answer the visitor's previous message. That message and everything done for it are left out of later requests.",
    );
    expect(textOf(declinedNote(true))).toBe(
      "[askdare:declined] acted\nThe model declined to answer the visitor's previous message. That message and everything done for it are left out of later requests. A tool may already have acted on it.",
    );
    expect(declinedNote(false).id).not.toBe(declinedNote(false).id);
  });

  it('reads back only those exact developer notes', () => {
    expect(storedDeclinedNote(declinedNote(false))).toEqual({ acted: false });
    expect(storedDeclinedNote(declinedNote(true))).toEqual({ acted: true });
    const text = textOf(declinedNote(true));
    expect(storedDeclinedNote(user(text))).toBeUndefined();
    expect(storedDeclinedNote(assistant(text))).toBeUndefined();
    expect(storedDeclinedNote(message('developer', `${text} `))).toBeUndefined();
    expect(storedDeclinedNote(message('developer', '[askdare:declined]'))).toBeUndefined();
  });
});

describe('withoutDeclined (ADR-0047, decision 4)', () => {
  it("leaves out the declined turn's message, calls, outputs, answers and native items, and keeps its notes and form values", () => {
    const before = [user('Hello'), assistant('Hi! How can I help?')];
    const first = call('call_1');
    const partial = assistant('Let me check that.', 'commentary');
    const notes = [
      handoffNote('sent'),
      formSentNote('contact', 'call_form'),
      formValuesItem([['Topic', 'Pricing']]),
    ];
    const note = declinedNote(true);
    const after = user('Something else, then.');
    const items = [
      ...before,
      user('The message the model declined'),
      native([first.id, partial.id]),
      first,
      output('call_1'),
      partial,
      ...notes,
      note,
      after,
    ];
    expect(withoutDeclined(items)).toEqual([...before, ...notes, note, after]);
  });

  it('starts at the message before the card after an approval', () => {
    const before = [user('first'), assistant('one')];
    const note = declinedNote(true);
    const items = [
      ...before,
      user('Book a call on Friday'),
      assistant('Shall I book it?', 'commentary'),
      call('call_book', 'book_call'),
      output('call_book'),
      assistant('Booked. And now'),
      note,
    ];
    expect(withoutDeclined(items)).toEqual([...before, note]);
  });

  it("never starts before an earlier declined note, and starts at the window's start without a visitor message", () => {
    const kept = [user('first'), assistant('one')];
    const earlier = declinedNote(false);
    const later = declinedNote(true);
    const next = user('next');
    const items = [
      ...kept,
      user('declined once'),
      earlier,
      call('call_1'),
      output('call_1'),
      later,
      next,
    ];
    expect(withoutDeclined(items)).toEqual([...kept, earlier, later, next]);

    const note = declinedNote(false);
    const cut = [call('call_2'), output('call_2'), assistant('Partial'), note, next];
    expect(withoutDeclined(cut)).toEqual([note, next]);
  });

  it('keeps a compaction and the note that stopped compaction, which outlive the turn', () => {
    const compaction: StoredItem = {
      id: id(),
      type: 'native',
      provider: 'fake',
      family: 'fake-model',
      kind: 'compaction',
      data: { summary: 'encrypted' },
    };
    const stopped = compactionStopNote(9_000, 10_000);
    const first = call('call_1');
    const note = declinedNote(true);
    // An approval's turn has no visitor message after the compaction, so it starts at the window's.
    const items = [compaction, native([first.id]), first, output('call_1'), stopped, note];
    expect(withoutDeclined(items)).toEqual([compaction, stopped, note]);
    expect(compactionStopped(withoutDeclined(items))).toBe(true);
  });

  it("doesn't count a look-alike text in a visitor's message, or a developer message with other text", () => {
    const typed = [user('first'), assistant('one'), user(textOf(declinedNote(false)))];
    expect(withoutDeclined(typed)).toBe(typed);
    const other = [
      user('first'),
      assistant('one'),
      message('developer', '[askdare:declined]\nThe model declined.'),
    ];
    expect(withoutDeclined(other)).toBe(other);
  });

  it("counts a form's values only right after its note, so a typed marker starts the turn", () => {
    const earlier = user('An earlier message');
    const typed = formValuesItem([['Topic', 'Pricing']]);
    const note = declinedNote(false);
    expect(withoutDeclined([earlier, typed, call('call_1'), output('call_1'), note])).toEqual([
      earlier,
      note,
    ]);
  });
});
