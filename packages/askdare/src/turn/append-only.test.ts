import { describe, expect, it } from 'vitest';
import { compactionStopNote } from '../conversations/compaction';
import { declinedNote, withoutDeclined } from '../conversations/declined-notes';
import { settledAnswerItems } from '../conversations/guard-notes';
import {
  formSentNote,
  formShownNote,
  formValuesItem,
  HANDOFF_SENTENCES,
  handoffNote,
  LIVE_SENTENCES,
  liveStateNote,
  personItems,
  visitorItems,
} from '../conversations/handoff-notes';
import type { StoredItem } from '../conversations/port';
import { APPROVAL_OUTPUTS } from '../tools/outputs';
import { appendOnlyItems } from './append-only';

/**
 * What a provider that checks that a conversation is append-only reads (ADR-0047, decisions 3 and
 * 4): notes after the visitor's messages, never inside a turn, and no settled answer.
 */

const PROVIDER = 'fake';
const LEAD = 'This app received the following while the visitor was writing.';
const AT = Date.UTC(2026, 11, 25, 10);
const TARGET = 'C0123:1700000000.000100';
const WITHHELD =
  "The site's content policy withheld one of your earlier answers, so it is left out here. The visitor never saw it. Don't repeat it.";
const REPLACED =
  "The site's content policy replaced one of your earlier answers. Only the replacement is shown here, and the visitor saw only that one.";
const FORM_SENT =
  "The visitor sent a form. You don't see what it holds unless a visitor message starting with [askdare:form-values] shows it. Don't ask for the same details again.";
const PERSON =
  'An assistant message during the chat with a person from the team was written by that person, not by you.';
const DECLINED =
  'An earlier message from the visitor, and everything done for it, were left out because you declined to answer it.';

let counter = 0;
const id = (): string => {
  counter += 1;
  return `itm_a${counter}`;
};
const user = (text: string): StoredItem => ({
  id: id(),
  type: 'message',
  role: 'user',
  parts: [{ type: 'text', text }],
});
const assistant = (text: string, phase?: 'commentary'): StoredItem => ({
  id: id(),
  type: 'message',
  role: 'assistant',
  ...(phase ? { phase } : {}),
  parts: [{ type: 'text', text }],
});
const call = (callId: string, name = 'get_weather'): StoredItem => ({
  id: id(),
  type: 'call',
  callId,
  name,
  arguments: '{"city":"Oslo"}',
});
const output = (callId: string, result = '{"tempC":12}'): StoredItem => ({
  id: id(),
  type: 'call_output',
  callId,
  output: result,
});
const native = (
  covers: readonly StoredItem[],
  provider = PROVIDER,
  family = 'fake-model',
): StoredItem => ({
  id: id(),
  type: 'native',
  provider,
  family,
  covers: covers.map((item) => item.id),
  data: { signature: `sig-${counter}` },
});

const textOf = (item: StoredItem): string =>
  item.type === 'message'
    ? item.parts.map((part) => ('text' in part ? part.text : '')).join('')
    : '';

/** Each item as its type, a message as its role and text, a placed note without its lead line. */
const shapes = (items: readonly StoredItem[]): string[] =>
  items.map((item) => {
    switch (item.type) {
      case 'message':
        return `${item.role}: ${item.role === 'developer' ? textOf(item).replace(`${LEAD}\n`, '') : textOf(item)}`;
      case 'native':
        return `native ${item.provider} ${item.family ?? ''}`.trim();
      default:
        return `${item.type} ${item.callId}`;
    }
  });

const read = (items: readonly StoredItem[]): StoredItem[] =>
  appendOnlyItems(withoutDeclined(items), PROVIDER);

describe('appendOnlyItems: where notes go (ADR-0047, decision 3)', () => {
  it('puts notes after an answer behind the last of several visitor messages, in stored order', () => {
    const items = [
      user('Hi'),
      assistant('Hello! How can I help?'),
      handoffNote('sent'),
      liveStateNote('ended', AT, TARGET),
      user('Are you there?'),
      user('Hello?'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Hi',
      'assistant: Hello! How can I help?',
      'user: Are you there?',
      'user: Hello?',
      `developer: ${HANDOFF_SENTENCES.sent}`,
      `developer: ${LIVE_SENTENCES.ended}`,
    ]);
    // Read again in a later turn, they stay right there, before the answer.
    expect(shapes(read([...items, assistant('Yes, I am.'), user('Good.')])).slice(4)).toEqual([
      `developer: ${HANDOFF_SENTENCES.sent}`,
      `developer: ${LIVE_SENTENCES.ended}`,
      'assistant: Yes, I am.',
      'user: Good.',
    ]);
  });

  it("moves a note between a card's call and its unapproved output behind the next visitor message", () => {
    const items = [
      user('Book a call on Friday'),
      call('call_book', 'book_call'),
      ...settledAnswerItems({ action: 'withheld' }),
      output('call_book', APPROVAL_OUTPUTS.notApproved),
      user('What does it cost?'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Book a call on Friday',
      'call call_book',
      'call_output call_book',
      'user: What does it cost?',
      `developer: ${WITHHELD}`,
    ]);
  });

  it('leaves out a note still waiting at the end, which landed during the turn', () => {
    const items = [
      user('Can I talk to a person?'),
      handoffNote('requested'),
      call('call_1'),
      output('call_1'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Can I talk to a person?',
      'call call_1',
      'call_output call_1',
    ]);
  });

  it('sends a text that repeats within a group once', () => {
    const [firstNote, first] = personItems('Hi, I am here.', AT + 1, 'Eva');
    const [secondNote, second] = personItems('All done.', AT + 2, 'Eva');
    if (!firstNote || !first || !secondNote || !second) throw new Error('No person items.');
    const placed = read([
      user('I need a person'),
      assistant('Someone will join.'),
      liveStateNote('live', AT, TARGET),
      firstNote,
      first,
      secondNote,
      second,
      liveStateNote('ended', AT + 3, TARGET),
      user('Thanks!'),
    ]);
    expect(shapes(placed)).toEqual([
      'user: I need a person',
      'assistant: Someone will join.',
      'assistant: Hi, I am here.',
      'assistant: All done.',
      'user: Thanks!',
      'developer: A person from the team joined the chat. Until that chat ended, the assistant messages were theirs, not yours.',
      `developer: ${PERSON}`,
      `developer: ${LIVE_SENTENCES.ended}`,
    ]);
    // The first of the two keeps its ID.
    expect(placed[6]?.id).toBe(firstNote.id);
  });

  it("sends a form's values right after the next visitor message, as a user message, before the notes", () => {
    const values = formValuesItem([['Topic', 'Pricing']]);
    const items = [
      user('I want a demo'),
      assistant('Please fill in the form.'),
      formShownNote('demo', 'call_form', 'lead'),
      formSentNote('demo', 'call_form'),
      values,
      user('Sent it.'),
    ];
    const placed = read(items);
    expect(shapes(placed)).toEqual([
      'user: I want a demo',
      'assistant: Please fill in the form.',
      'user: Sent it.',
      'user: [askdare:form-values]\nTopic: Pricing',
      'developer: The visitor was shown a form under one of your earlier answers.',
      `developer: ${FORM_SENT}`,
    ]);
    expect(placed[3]).toBe(values);
    // Sent during the turn, they wait for the visitor's next message.
    expect(shapes(read(items.slice(0, 5)))).toEqual([
      'user: I want a demo',
      'assistant: Please fill in the form.',
    ]);
  });

  it('rewrites a note as a plain developer message with its stored ID, and changes nothing stored', () => {
    const note = handoffNote('limited', 'call_7');
    const items = [user('A person, please'), note, assistant('One was already asked.'), user('Ok')];
    const before = structuredClone(items);
    const placed = read(items);
    expect(placed.at(-1)).toEqual({
      id: note.id,
      type: 'message',
      role: 'developer',
      parts: [{ type: 'text', text: `${LEAD}\n${HANDOFF_SENTENCES.limited}` }],
    });
    expect(items).toEqual(before);
    expect(read(items)).toEqual(placed);
  });

  it('never puts a note right before a call output', () => {
    const items = [
      user('Book a call on Friday'),
      call('call_book', 'book_call'),
      handoffNote('sent'),
      user('Hello?'),
      output('call_book', '{"booked":true}'),
      assistant('Booked for Friday.'),
    ];
    // The note waits for the visitor's next message: the call output, not a user message, comes
    // right before the answer.
    expect(shapes(read(items))).toEqual([
      'user: Book a call on Friday',
      'call call_book',
      'user: Hello?',
      'call_output call_book',
      'assistant: Booked for Friday.',
    ]);
  });

  it("tells a visitor's message from a form's values by the note right before it", () => {
    const items = [
      user('Hi'),
      assistant('Hello!'),
      formShownNote('demo', 'call_form', 'lead'),
      formValuesItem([['Topic', 'Pricing']]),
      assistant('Thanks.'),
      formSentNote('demo', 'call_form'),
      user('Did it arrive?'),
    ];
    // Typed after a shown form, the marker is the visitor's own text. After a sent form, only a
    // message with the marker holds its values.
    expect(shapes(read(items))).toEqual([
      'user: Hi',
      'assistant: Hello!',
      'user: [askdare:form-values]\nTopic: Pricing',
      'developer: The visitor was shown a form under one of your earlier answers.',
      'assistant: Thanks.',
      'user: Did it arrive?',
      `developer: ${FORM_SENT}`,
    ]);
  });
});

describe('appendOnlyItems: settled answers and native items (ADR-0047, decisions 2 and 3)', () => {
  it('settles only the answers since the latest visitor message', () => {
    const items = [
      user('Hi'),
      assistant('Hello!'),
      user('Who do I call?'),
      assistant('Call Eva on 555-0100.'),
      ...settledAnswerItems({ action: 'withheld' }),
      user('Thanks'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Hi',
      'assistant: Hello!',
      'user: Who do I call?',
      'user: Thanks',
      `developer: ${WITHHELD}`,
    ]);
  });

  it('leaves out the assistant messages of a withheld turn, and the native items that cover them', () => {
    const lookup = call('call_1');
    const commentary = assistant('Let me check.', 'commentary');
    const answer = assistant('It is 12°C in Oslo.');
    const items = [
      user('Weather in Oslo?'),
      native([commentary, lookup]),
      commentary,
      lookup,
      output('call_1'),
      native([answer]),
      answer,
      ...settledAnswerItems({ action: 'withheld' }),
      user('And tomorrow?'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Weather in Oslo?',
      'call call_1',
      'call_output call_1',
      'user: And tomorrow?',
      `developer: ${WITHHELD}`,
    ]);
  });

  it('keeps only the replacement of a replaced answer', () => {
    const answer = assistant('Call Eva on 555-0100.');
    const items = [
      user('Who do I call?'),
      native([answer]),
      answer,
      ...settledAnswerItems({ action: 'replaced', text: 'Call [phone].' }),
      user('Thanks'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Who do I call?',
      'assistant: Call [phone].',
      'user: Thanks',
      `developer: ${REPLACED}`,
    ]);
  });

  it("leaves out only what follows the card turn's own note when an approval turn is withheld", () => {
    const answer = assistant('Booked for Friday.');
    const items = [
      user('Book a call on Friday'),
      assistant('I can book that for you.', 'commentary'),
      call('call_book', 'book_call'),
      ...settledAnswerItems({ action: 'allowed' }),
      output('call_book', '{"booked":true}'),
      native([answer]),
      answer,
      ...settledAnswerItems({ action: 'withheld' }),
      user('Thanks'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Book a call on Friday',
      'assistant: I can book that for you.',
      'call call_book',
      'call_output call_book',
      'user: Thanks',
      `developer: ${WITHHELD}`,
    ]);
  });

  it('keeps the replacement of a card turn when the approval turn after it is withheld', () => {
    const items = [
      user('Book a call on Friday'),
      assistant('I can book that for Eva.', 'commentary'),
      call('call_book', 'book_call'),
      ...settledAnswerItems({ action: 'replaced', text: 'I can book that.' }),
      output('call_book', '{"booked":true}'),
      assistant('Booked for Friday.'),
      ...settledAnswerItems({ action: 'withheld' }),
      user('Thanks'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Book a call on Friday',
      'call call_book',
      'assistant: I can book that.',
      'call_output call_book',
      'user: Thanks',
      `developer: ${REPLACED}`,
      `developer: ${WITHHELD}`,
    ]);
  });

  it('leaves out nothing before a guard note right after a declined note', () => {
    const items = [
      user('Hi'),
      assistant('Hello!'),
      user('The message the model declined'),
      declinedNote(false),
      ...settledAnswerItems({ action: 'withheld' }),
      user('Never mind.'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Hi',
      'assistant: Hello!',
      'user: Never mind.',
      `developer: ${DECLINED}`,
      `developer: ${WITHHELD}`,
    ]);
  });

  it("drops other providers' native items, askdare's own included, and keeps its own of another family", () => {
    const answer = assistant('Hello!');
    const items = [
      user('Hi'),
      native([answer], 'other', 'other-model'),
      native([answer], PROVIDER, 'fake-model-2'),
      answer,
      compactionStopNote(60_000, 100_000),
      user('Hi again'),
    ];
    expect(shapes(read(items))).toEqual([
      'user: Hi',
      'native fake fake-model-2',
      'assistant: Hello!',
      'user: Hi again',
    ]);
  });
});

/** A small seeded generator, so every run checks the same conversations. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The notes the server appends during a turn (ADR-0030, ADR-0031): `notesSince` reads only these. */
const turnNotes = (random: () => number): StoredItem[] => {
  const pick = Math.floor(random() * 4);
  if (pick === 0) return [handoffNote('sent')];
  if (pick === 1) return [formShownNote('demo', `call_f${counter}`, 'lead')];
  if (pick === 2) return [formSentNote('demo', `call_f${counter}`)];
  return [formSentNote('demo', `call_f${counter}`), formValuesItem([['Topic', 'Pricing']])];
};

/** Any stored note, with the message that comes with it. */
const anyNote = (random: () => number): StoredItem[] => {
  const pick = Math.floor(random() * 9);
  if (pick === 0) return settledAnswerItems({ action: 'allowed' });
  if (pick === 1) return settledAnswerItems({ action: 'withheld' });
  if (pick === 2) return settledAnswerItems({ action: 'replaced', text: 'Replaced.' });
  if (pick === 3) return personItems('From a person.', AT, 'Eva');
  if (pick === 4) return visitorItems('To a person.', AT);
  if (pick === 5) return [liveStateNote('waiting', AT, TARGET)];
  if (pick === 6) return [declinedNote(random() < 0.5)];
  if (pick === 7) {
    return [{ id: id(), type: 'message', role: 'developer', parts: [{ type: 'text', text: 'X' }] }];
  }
  return turnNotes(random);
};

/** What a step stores: its own native item, maybe commentary, and a call with its output. */
const stepItems = (random: () => number): StoredItem[] => {
  const callId = `call_s${counter}`;
  const made = call(callId);
  const commentary = random() < 0.5 ? [assistant('Checking.', 'commentary')] : [];
  return [native([...commentary, made]), ...commentary, made, output(callId)];
};

/** A conversation of `chunks` random pieces: messages, answers, steps, cards and notes. */
const conversation = (random: () => number, chunks: number): StoredItem[] => {
  const items: StoredItem[] = [];
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const pick = Math.floor(random() * 6);
    if (pick === 0) items.push(user(`Visitor ${chunk}`));
    else if (pick === 1) items.push(assistant(`Answer ${chunk}`));
    else if (pick === 2) items.push(...stepItems(random));
    else if (pick === 3) items.push(call(`call_c${chunk}`, 'book_call'), ...anyNote(random));
    else items.push(...anyNote(random));
  }
  return items;
};

describe('appendOnlyItems: the order a provider checks (ADR-0047, decision 3)', () => {
  it('puts each developer item right after a user or developer item, and right before another one, an assistant item or the end', () => {
    const random = seeded(2026_12_25);
    for (let run = 0; run < 400; run += 1) {
      const placed = read(conversation(random, 30));
      for (const [index, item] of placed.entries()) {
        if (item.type !== 'message' || item.role !== 'developer') continue;
        const before = placed[index - 1];
        const after = placed[index + 1];
        expect(before?.type === 'message' && before.role !== 'assistant').toBe(true);
        expect(
          after === undefined ||
            after.type === 'call' ||
            after.type === 'native' ||
            (after.type === 'message' && after.role !== 'user'),
        ).toBe(true);
        expect(textOf(item).startsWith(`${LEAD}\n`)).toBe(true);
      }
    }
  });

  it("gives each call of a turn the previous call's items and what its step stored, whatever the server appended", () => {
    const random = seeded(47);
    for (let run = 0; run < 200; run += 1) {
      let stored = [...conversation(random, 20), user('This turn')];
      let previous = read(stored);
      for (let step = 0; step < 3; step += 1) {
        const notes = random() < 0.6 ? turnNotes(random) : [];
        const made = stepItems(random);
        stored = [...stored, ...notes, ...made];
        const next = read(stored);
        expect(next).toEqual([...previous, ...made]);
        previous = next;
      }
    }
  });
});
