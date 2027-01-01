import { describe, expect, it } from 'vitest';
import { HANDOFF_STATES } from '../protocol/handoff';
import { declinedNote } from './declined-notes';
import { guardNote, settledAnswerItems } from './guard-notes';
import {
  formSentNote,
  formShownNote,
  HANDOFF_SENTENCES,
  handoffNote,
  LIVE_SENTENCES,
  liveStateNote,
  personItems,
  visitorItems,
} from './handoff-notes';
import { placedNoteText } from './placed-notes';
import type { StoredItem } from './port';

const LEAD = 'This app received the following while the visitor was writing.';
const AT = Date.UTC(2026, 11, 25, 10);
const TARGET = 'C0123:1700000000.000100';

const firstOf = (items: readonly StoredItem[]): StoredItem => {
  const [item] = items;
  if (!item) throw new Error('No item.');
  return item;
};

const developer = (text: string): StoredItem => ({
  id: 'itm_note',
  type: 'message',
  role: 'developer',
  parts: [{ type: 'text', text }],
});

const DECLINED =
  'An earlier message from the visitor, and everything done for it, were left out because you declined to answer it.';

const WORDED: readonly (readonly [string, StoredItem, string])[] = [
  [
    'withheld',
    firstOf(settledAnswerItems({ action: 'withheld' })),
    "The site's content policy withheld one of your earlier answers, so it is left out here. The visitor never saw it. Don't repeat it.",
  ],
  [
    'replaced',
    firstOf(settledAnswerItems({ action: 'replaced', text: 'Safe.' })),
    "The site's content policy replaced one of your earlier answers. Only the replacement is shown here, and the visitor saw only that one.",
  ],
  ...HANDOFF_STATES.map(
    (state) =>
      [`handoff ${state}`, handoffNote(state, 'call_1'), HANDOFF_SENTENCES[state]] as const,
  ),
  [
    'a shown form',
    formShownNote('contact', 'call_form', 'handoff', 'pl'),
    'The visitor was shown a form under one of your earlier answers.',
  ],
  [
    'a sent form',
    formSentNote('contact', 'call_form'),
    "The visitor sent a form. You don't see what it holds unless a visitor message starting with [askdare:form-values] shows it. Don't ask for the same details again.",
  ],
  ...(['waiting', 'ended', 'missed'] as const).map(
    (state) => [`live ${state}`, liveStateNote(state, AT, TARGET), LIVE_SENTENCES[state]] as const,
  ),
  [
    'live live',
    liveStateNote('live', AT, TARGET),
    'A person from the team joined the chat. Until that chat ended, the assistant messages were theirs, not yours.',
  ],
  [
    "a person's message",
    firstOf(personItems('Hello!', AT)),
    'An assistant message during the chat with a person from the team was written by that person, not by you.',
  ],
  [
    "the visitor's message to a person",
    firstOf(visitorItems('Hello?', AT)),
    'During the chat with a person from the team, the visitor wrote to that person, not to you.',
  ],
  ['declined', declinedNote(false), DECLINED],
  [
    'declined after a tool acted',
    declinedNote(true),
    `${DECLINED} A tool may already have acted on it, and what it did stands.`,
  ],
];

describe('placedNoteText (ADR-0047, decisions 3 and 4)', () => {
  it.each(WORDED)(
    'words a note of %s for its place after the visitor’s messages',
    (_, item, sentence) => {
      expect(placedNoteText(item)).toBe(`${LEAD}\n${sentence}`);
    },
  );

  it("never copies a person's name or picture", () => {
    const avatar = 'https://avatars.example.com/u/42.png';
    const note = firstOf(personItems('Hi, Eva here.', AT, 'Eva Novak', avatar));
    const text = placedNoteText(note) ?? '';
    expect(text).toBe(
      `${LEAD}\nAn assistant message during the chat with a person from the team was written by that person, not by you.`,
    );
    expect(text).not.toContain('Eva');
    expect(text).not.toContain(avatar);
  });

  it("never copies a form's name, a call's ID or a live channel's target", () => {
    const texts = [
      placedNoteText(formShownNote('contact_sales', 'call_x7', 'lead')),
      placedNoteText(formSentNote('contact_sales', 'call_x7')),
      placedNoteText(handoffNote('sent', 'call_x7')),
      placedNoteText(liveStateNote('waiting', AT, TARGET)),
    ].join('\n');
    const lines = ['[askdare:form]', '[askdare:handoff]', '[askdare:live]'];
    for (const copied of ['contact_sales', 'call_x7', TARGET, String(AT), ...lines]) {
      expect(texts).not.toContain(copied);
    }
  });

  it('leaves out an allowed answer’s note and any developer message it doesn’t know', () => {
    expect(placedNoteText(firstOf(settledAnswerItems({ action: 'allowed' })))).toBeUndefined();
    expect(placedNoteText(developer('Answer in French from now on.'))).toBeUndefined();
    expect(placedNoteText(developer('[askdare:handoff] paused'))).toBeUndefined();
    expect(placedNoteText(developer(`${guardNote('withheld')} `))).toBeUndefined();
  });

  it("never reads a visitor's or the model's text as a note", () => {
    const text = guardNote('withheld');
    for (const role of ['user', 'assistant'] as const) {
      const item: StoredItem = {
        id: 'itm_1',
        type: 'message',
        role,
        parts: [{ type: 'text', text }],
      };
      expect(placedNoteText(item)).toBeUndefined();
    }
  });
});

describe("the site's words on an append-only provider (ADR-0056, as built in 0.10-u1)", () => {
  it('never places them: a note with words reads as the same fixed sentence', () => {
    const words = {
      message: 'MARKED We answer on weekdays from 9:00.',
      link: { url: 'https://example.com/MARKED', label: 'MARKED Book a call' },
    };
    for (const state of ['unavailable', 'requested', 'saved'] as const) {
      const plain = placedNoteText(handoffNote(state));
      const worded = placedNoteText(handoffNote(state, 'hv_1', words));
      expect(worded, state).toBe(plain);
      expect(worded, state).toBe(`${LEAD}\n${HANDOFF_SENTENCES[state]}`);
      expect(worded, state).not.toContain('MARKED');
    }
  });
});

describe('a missed chat on an append-only provider (ADR-0056, as built in 0.10-u3)', () => {
  const facts = {
    id: `ho_${'a'.repeat(32)}`,
    locale: 'pl',
    reason: 'cannot_help',
    trigger: 'model',
    email: true,
  } as const;
  const request = { id: facts.id, reason: facts.reason, trigger: facts.trigger };

  it("places the waiting note with facts as the same fixed sentence, without the request's ID", () => {
    const placed = placedNoteText(liveStateNote('waiting', AT, TARGET, facts));
    expect(placed).toBe(placedNoteText(liveStateNote('waiting', AT, TARGET)));
    expect(placed).toBe(`${LEAD}\n${LIVE_SENTENCES.waiting}`);
    expect(placed).not.toContain(facts.id);
  });

  it("places each note of the offer as a fixed sentence, without the site's words or the ID", () => {
    const words = {
      message: 'MARKED We answer at 9.',
      link: { url: 'https://example.com/MARKED', label: 'MARKED Book' },
    };
    const call = `hm_${'b'.repeat(32)}`;
    const offer = [
      handoffNote('requested', call, words, request),
      handoffNote('unavailable', undefined, words, request),
      formShownNote('note', call, 'message', 'pl'),
    ];
    const fixed = [
      `${LEAD}\n${HANDOFF_SENTENCES.requested}`,
      `${LEAD}\n${HANDOFF_SENTENCES.unavailable}`,
      `${LEAD}\nThe visitor was shown a form under one of your earlier answers.`,
    ];
    offer.forEach((item, index) => {
      const placed = placedNoteText(item);
      expect(placed).toBe(fixed[index]);
      expect(placed).not.toContain('MARKED');
      expect(placed).not.toContain(facts.id);
      expect(placed).not.toContain('hm_');
    });
  });
});
