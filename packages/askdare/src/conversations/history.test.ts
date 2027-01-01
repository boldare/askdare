import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import { readSuggestedReplies, SUGGEST_REPLIES } from '../tools/suggest-replies';
import { declinedNote } from './declined-notes';
import { settledAnswerItems } from './guard-notes';
import {
  formSentNote,
  formShownNote,
  handoffNote,
  liveStateNote,
  personItems,
  visitorItems,
} from './handoff-notes';
import { historyFromItems, historyPageFromItems, itemHistory } from './history';
import { memoryConversations } from './memory';
import type { StoredItem } from './port';
import type { HistoryRequest } from './provider-history';

const user: StoredItem = {
  id: 'itm_u',
  type: 'message',
  role: 'user',
  parts: [{ type: 'text', text: 'Hi' }],
};

/** The answer shape of GPT-5.4 and later with reply options: commentary, then only the options. */
const commentaryWithOptions: readonly StoredItem[] = [
  {
    id: 'itm_a',
    type: 'message',
    role: 'assistant',
    phase: 'commentary',
    parts: [{ type: 'text', text: 'Checked answer.' }],
  },
  {
    id: 'itm_c',
    type: 'call',
    callId: 'call_s',
    name: SUGGEST_REPLIES,
    arguments: JSON.stringify({ items: ['Yes', 'No'] }),
  },
  { id: 'itm_o', type: 'call_output', callId: 'call_s', output: '"shown"' },
];

const texts = (items: readonly StoredItem[], checked: boolean): string[] =>
  historyFromItems(items, { checked, replies: readSuggestedReplies }).map(
    (message) => message.text,
  );

describe('historyFromItems: a commentary answer before reply options (ADR-0022)', () => {
  it('shows it without output checks', () => {
    expect(texts([user, ...commentaryWithOptions], false)).toEqual(['Hi', 'Checked answer.']);
  });

  it('shows it with its options once a note allowed it', () => {
    const history = historyFromItems(
      [user, ...commentaryWithOptions, ...settledAnswerItems({ action: 'allowed' })],
      { checked: true, replies: readSuggestedReplies },
    );
    expect(history.map((message) => message.text)).toEqual(['Hi', 'Checked answer.']);
    expect(history.at(-1)?.replies).toEqual(['Yes', 'No']);
  });

  it('hides it when a note withheld it', () => {
    const withheld = [
      user,
      ...commentaryWithOptions,
      ...settledAnswerItems({ action: 'withheld' }),
    ];
    expect(texts(withheld, true)).toEqual(['Hi']);
    expect(texts(withheld, false)).toEqual(['Hi']);
  });

  it('hides it when no note settled it, with output checks', () => {
    expect(texts([user, ...commentaryWithOptions], true)).toEqual(['Hi']);
  });

  it('shows only the replacement, without the options, when a note replaced it', () => {
    const history = historyFromItems(
      [
        user,
        ...commentaryWithOptions,
        ...settledAnswerItems({ action: 'replaced', text: 'Safe.' }),
      ],
      { checked: true, replies: readSuggestedReplies },
    );
    expect(history.map((message) => message.text)).toEqual(['Hi', 'Safe.']);
    expect(history.at(-1)?.replies).toBeUndefined();
  });
});

describe('historyFromItems: a declined turn (ADR-0047, decision 4)', () => {
  it("still shows the visitor's message, and never the note", () => {
    const items: StoredItem[] = [
      user,
      { ...user, id: 'itm_u2', parts: [{ type: 'text', text: 'The message the model declined' }] },
      declinedNote(true),
      { ...user, id: 'itm_u3', parts: [{ type: 'text', text: 'Something else, then.' }] },
    ];
    for (const checked of [false, true]) {
      expect(texts(items, checked)).toEqual([
        'Hi',
        'The message the model declined',
        'Something else, then.',
      ]);
    }
  });
});

describe('historyPageFromItems: the answers the model wrote (ADR-0045)', () => {
  const answer = (id: string, text: string): StoredItem => ({
    id,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text }],
  });

  it('lists them, a redacted one included, and neither a visitor’s nor a person’s', () => {
    const { messages, generated } = historyPageFromItems(
      [
        user,
        answer('itm_1', 'From the model.'),
        ...visitorItems('Anyone there?', 1_000),
        ...personItems('Hi, Eva here.', 2_000, 'Eva'),
        { ...user, id: 'itm_u2' },
        answer('itm_2', 'Call 555.'),
        ...settledAnswerItems({ action: 'replaced', text: 'Call [phone].' }),
      ],
      {},
    );
    expect(messages.map(({ text }) => text)).toEqual([
      'Hi',
      'From the model.',
      'Anyone there?',
      'Hi, Eva here.',
      'Hi',
      'Call [phone].',
    ]);
    expect(generated).toEqual([messages[1]?.id, messages[5]?.id]);
  });
});

describe('historyMessage citations', () => {
  it('keeps two sources of one text that share a title, and merges a source repeated in another part', () => {
    const [message] = historyFromItems(
      [
        {
          id: 'itm_a',
          type: 'message',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: 'Plans [1] and limits [2]. ',
              citations: [{ title: 'Pricing' }, { title: 'Pricing' }],
            },
            { type: 'text', text: 'Again [1].', citations: [{ title: 'Pricing' }] },
          ],
        },
      ],
      {},
    );
    expect(message?.citations).toEqual([
      { index: 1, title: 'Pricing', url: undefined },
      { index: 2, title: 'Pricing', url: undefined },
    ]);
  });
});

describe("the site's words in the history (ADR-0056)", () => {
  const words = {
    message: 'Wracamy o 9:00.',
    link: { url: 'https://example.com/book', label: 'Umów rozmowę' },
  };
  const answer = (id: string): StoredItem => ({
    id,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text: 'Answer.' }],
  });

  it("puts them beside the button's state, as written in the language they were sent in", () => {
    const page = historyFromItems(
      [user, answer('itm_a'), handoffNote('unavailable', undefined, words)],
      {},
    );
    expect(page[1]?.handoff).toEqual({ state: 'unavailable', ...words });
  });

  it("keeps them for a later note of the same handoff, such as its form's saved", () => {
    const items = [
      user,
      answer('itm_a'),
      formShownNote('message', 'hv_1', 'message', 'pl'),
      handoffNote('requested', 'hv_1', words),
      formSentNote('message', 'hv_1'),
      handoffNote('saved', 'hv_1'),
    ];
    expect(historyFromItems(items, {})[1]).toMatchObject({
      handoff: { state: 'saved', ...words },
      forms: [{ callId: 'hv_1', name: 'message', purpose: 'message', state: 'sent' }],
    });
  });

  it('replaces them with a newer handoff on that answer', () => {
    const items = [
      user,
      answer('itm_a'),
      handoffNote('unavailable', undefined, words),
      handoffNote('sent'),
    ];
    expect(historyFromItems(items, {})[1]?.handoff).toEqual({ state: 'sent' });
    const newer = [
      ...items.slice(0, 3),
      handoffNote('unavailable', undefined, { message: 'Later.' }),
    ];
    expect(historyFromItems(newer, {})[1]?.handoff).toEqual({
      state: 'unavailable',
      message: 'Later.',
    });
  });

  it("reads them from the model's call, and drops those that fail the rules", () => {
    const call = (output: string): StoredItem[] => [
      {
        id: 'itm_c',
        type: 'call',
        callId: 'call_h',
        name: HANDOFF,
        arguments: '{"reason":"visitor_asked"}',
      },
      { id: 'itm_o', type: 'call_output', callId: 'call_h', output },
    ];
    const told = historyFromItems(
      [user, ...call(handoffOutput('unavailable', undefined, 'pl', words)), answer('itm_a')],
      {},
    );
    expect(told[1]?.handoff).toEqual({ state: 'unavailable', ...words });
    const forged = JSON.stringify({
      state: 'unavailable',
      message: 'x'.repeat(501),
      link: { url: 'data:text/html,hi', label: 'Go' },
    });
    expect(historyFromItems([user, ...call(forged), answer('itm_a')], {})[1]?.handoff).toEqual({
      state: 'unavailable',
    });
  });
});

describe("the site's words and a live chat on the same answer (ADR-0056)", () => {
  it('drops the words once a live chat starts on the answer they were on', () => {
    const words = {
      message: 'Back at 9.',
      link: { url: 'https://example.com/book', label: 'Book a call' },
    };
    const answer: StoredItem = {
      id: 'itm_a',
      type: 'message',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Answer.' }],
    };
    // Nobody was there for the first press. Someone was for the second, and a chat opened.
    const items = [
      user,
      answer,
      handoffNote('unavailable', undefined, words),
      liveStateNote('waiting', Date.UTC(2026, 11, 26, 10), 'C0123:1700000000.000100'),
    ];
    expect(historyFromItems(items.slice(0, 3), {})[1]?.handoff).toEqual({
      state: 'unavailable',
      ...words,
    });
    expect(historyFromItems(items, {})[1]?.handoff).toEqual({ state: 'waiting' });
  });
});

describe('the internal fields of a history page (ADR-0055)', () => {
  const AT = Date.UTC(2026, 11, 28, 10);
  const TARGET = 'console:0123456789abcdef0123456789abcdef';
  const answer = (id: string): StoredItem => ({
    id,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text: 'Answer.' }],
  });
  const handoffCall = (callId: string, args: string, output?: string): StoredItem[] => [
    { id: `itm_c_${callId}`, type: 'call', callId, name: HANDOFF, arguments: args },
    ...(output === undefined
      ? []
      : [{ id: `itm_o_${callId}`, type: 'call_output' as const, callId, output }]),
  ];

  it("puts the model's reason and summary under the answer whose turn handed off", () => {
    const items = [
      user,
      ...handoffCall(
        'call_h',
        JSON.stringify({ reason: 'complaint', summary: '  Wants a refund.  ' }),
        handoffOutput('waiting'),
      ),
      // A second call in the turn didn't run: the first one's arguments stay.
      ...handoffCall('call_l', JSON.stringify({ reason: 'sales' }), handoffOutput('limited')),
      answer('itm_a'),
      liveStateNote('waiting', AT, TARGET),
    ];
    const page = historyPageFromItems(items, {});
    expect(page.asked).toEqual(
      new Map([['itm_a', { reason: 'complaint', summary: 'Wants a refund.' }]]),
    );
    expect(page.messages.find((message) => message.id === 'itm_a')).not.toHaveProperty('asked');
  });

  it('leaves out a handoff call that never ran, and a page without either field', () => {
    const failed = historyPageFromItems(
      [user, ...handoffCall('call_h', JSON.stringify({ reason: 'complaint' })), answer('itm_a')],
      {},
    );
    expect(failed).not.toHaveProperty('asked');
    expect(failed).not.toHaveProperty('toPerson');
  });

  it("marks the visitor's messages to a person, and no other visitor message", () => {
    const first = visitorItems('Are you there?', AT + 1_000);
    const second = visitorItems('Thanks!', AT + 3_000);
    const later: StoredItem = {
      id: 'itm_later',
      type: 'message',
      role: 'user',
      parts: [{ type: 'text', text: 'A question for the bot' }],
    };
    const items = [
      user,
      ...handoffCall(
        'call_h',
        JSON.stringify({ reason: 'visitor_asked' }),
        handoffOutput('waiting'),
      ),
      answer('itm_a'),
      liveStateNote('waiting', AT, TARGET),
      ...first,
      liveStateNote('live', AT + 2_000, TARGET),
      ...personItems('Hello, how can I help?', AT + 2_000, 'Anna'),
      ...second,
      liveStateNote('ended', AT + 4_000, TARGET),
      later,
      answer('itm_b'),
    ];
    const page = historyPageFromItems(items, { names: true });
    expect(page.toPerson).toEqual(new Set([first[1]?.id, second[1]?.id]));
    expect(page.messages.map((message) => message.text)).toEqual([
      'Hi',
      'Answer.',
      'Are you there?',
      'Hello, how can I help?',
      'Thanks!',
      'A question for the bot',
      'Answer.',
    ]);
    // The messages themselves don't say it: the field is the server's own.
    expect(page.messages.filter((message) => message.role === 'user' && message.author)).toEqual(
      [],
    );
  });
});

describe('the offer after a missed chat (ADR-0056, decision 4)', () => {
  const AT = Date.UTC(2026, 11, 29, 10);
  const TARGET = 'C0123:1700000000.000100';
  const request = { id: `ho_${'a'.repeat(32)}`, reason: 'cannot_help', trigger: 'model' } as const;
  const words = { message: 'Back at 9.', link: { url: 'https://example.com/b', label: 'Book' } };
  const CALL = `hm_${'b'.repeat(32)}`;
  const answer: StoredItem = {
    id: 'itm_a',
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text: 'I asked the team.' }],
  };
  const visitor: StoredItem = {
    id: 'itm_v',
    type: 'message',
    role: 'user',
    parts: [{ type: 'text', text: 'Hello?' }],
  };
  const offer = handoffNote('requested', CALL, words, request);
  const shown = formShownNote('note', CALL, 'message', 'pl');
  const missed = liveStateNote('missed', AT + 600_000, TARGET);
  const chat = (...after: StoredItem[]): StoredItem[] => [
    user,
    answer,
    liveStateNote('waiting', AT, TARGET),
    ...visitorItems('Anyone?', AT + 1_000),
    missed,
    ...after,
  ];

  it('is an entry of its own right after the missed line, whatever order its notes have', () => {
    for (const items of [chat(offer, shown), chat(shown, offer)]) {
      const page = historyPageFromItems(items, { replies: () => ['Yes', 'No'] });
      const at = page.messages.findIndex((message) =>
        message.notices?.some((notice) => notice.state === 'missed'),
      );
      expect(page.messages[at]?.text).toBe('Anyone?');
      expect(page.messages[at + 1]).toEqual({
        id: offer.id,
        role: 'assistant',
        text: '',
        citations: [],
        attachments: 0,
        handoff: { state: 'requested', ...words },
        forms: [{ callId: CALL, name: 'note', purpose: 'message', state: 'open' }],
      });
      // The answer that asked keeps the chat's state, and the entry gets no options.
      expect(page.messages[1]?.handoff).toEqual({ state: 'missed' });
      expect(page.messages.at(-1)?.replies).toBeUndefined();
      expect(page.rated).not.toContain(offer.id);
      expect(page.generated).not.toContain(offer.id);
      expect(page.origins?.get(CALL)).toEqual({
        locale: 'pl',
        handoff: { reason: 'cannot_help', trigger: 'model', missed: request.id },
      });
    }
  });

  it('is never hidden by output checks, and settles with its form', () => {
    const items = [
      user,
      answer,
      ...settledAnswerItems({ action: 'allowed' }),
      liveStateNote('waiting', AT, TARGET),
      missed,
      offer,
      shown,
      { ...visitor, id: 'itm_v2' },
      formSentNote('note', CALL),
      handoffNote('saved', CALL),
    ];
    const page = historyPageFromItems(items, { checked: true });
    const entry = page.messages.find((message) => message.id === offer.id);
    expect(page.messages.map((message) => message.id)).toEqual([
      'itm_u',
      'itm_a',
      offer.id,
      'itm_v2',
    ]);
    expect(entry?.handoff).toEqual({ state: 'saved', ...words });
    expect(entry?.forms?.[0]?.state).toBe('sent');
  });

  it('stays out of rated, generated and the options, also with output checks', () => {
    const unavailable = handoffNote('unavailable', undefined, words, request);
    const items = [
      user,
      answer,
      ...settledAnswerItems({ action: 'allowed' }),
      liveStateNote('waiting', AT, TARGET),
      missed,
      unavailable,
    ];
    const page = historyPageFromItems(items, { checked: true, replies: () => ['Yes', 'No'] });
    expect(page.messages.map((message) => message.id)).toEqual(['itm_u', 'itm_a', unavailable.id]);
    expect(page.rated).toEqual(['itm_a']);
    expect(page.generated).toEqual(['itm_a']);
    expect(page.messages.filter((message) => message.replies)).toEqual([]);
  });

  it('reads an offer without a form as unavailable with its words, and a plain note as before', () => {
    const plain = historyPageFromItems(chat(handoffNote('unavailable', undefined, words)), {});
    expect(plain.messages.some((message) => message.text === '' && message.handoff)).toBe(false);
    const page = historyPageFromItems(
      chat(handoffNote('unavailable', undefined, words, request)),
      {},
    );
    expect(page.messages.at(-1)).toMatchObject({
      text: '',
      handoff: { state: 'unavailable', ...words },
    });
    expect(page.messages.at(-1)).not.toHaveProperty('forms');
  });

  it('takes a press made while it is the latest answer, and the live chat that press opens', () => {
    const unavailable = handoffNote('unavailable', undefined, words, request);
    const second = liveStateNote('waiting', AT + 700_000, 'C0123:1700000000.000200');
    const page = historyPageFromItems(chat(unavailable, second), {});
    const entry = page.messages.find((message) => message.id === unavailable.id);
    expect(page.messages[1]?.handoff).toEqual({ state: 'missed' });
    expect(entry?.handoff).toEqual({ state: 'waiting' });
    expect(entry?.notices).toEqual([{ state: 'waiting', at: AT + 700_000 }]);
    expect(page.messages.findLast((message) => message.handoff)?.id).toBe(unavailable.id);
    // Nobody available for the press: its words replace the offer's, as in the chat.
    const later = { message: 'Still away.' };
    const pressed = historyPageFromItems(
      chat(unavailable, handoffNote('unavailable', undefined, later)),
      {},
    );
    expect(pressed.messages.at(-1)).toMatchObject({
      id: unavailable.id,
      handoff: { state: 'unavailable', ...later },
    });
  });

  it('leaves a press after a newer answer on that answer', () => {
    const unavailable = handoffNote('unavailable', undefined, words, request);
    const newer: StoredItem = {
      id: 'itm_b',
      type: 'message',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Back again.' }],
    };
    const page = historyPageFromItems(
      chat(
        unavailable,
        { ...visitor, id: 'itm_v3' },
        newer,
        liveStateNote('waiting', AT + 700_000, 'C0123:1700000000.000200'),
      ),
      {},
    );
    expect(page.messages.find((message) => message.id === unavailable.id)?.handoff).toEqual({
      state: 'unavailable',
      ...words,
    });
    expect(page.messages.at(-1)).toMatchObject({ id: 'itm_b', handoff: { state: 'waiting' } });
    expect(page.rated).toEqual(['itm_a', 'itm_b']);
  });
});

describe('message times (ADR-0058)', () => {
  const AT = Date.UTC(2026, 11, 30, 10);
  const MINUTE = 60_000;
  const TARGET = 'C0123:1700000000.000100';
  const answer = (id: string, text = 'Answer.'): StoredItem => ({
    id,
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text }],
  });
  const question = (id: string, text = 'Hi'): StoredItem => ({
    ...user,
    id,
    parts: [{ type: 'text', text }],
  });
  let clock = AT;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The latest history page of the memory store, each group of items appended a minute apart. */
  async function timed(
    groups: readonly (readonly StoredItem[])[],
    request: Omit<HistoryRequest, 'signal'> = {},
  ): Promise<[string, number | undefined][]> {
    const store = memoryConversations();
    const id = await store.create({ botId: 'support', owner: 'visitor:v' });
    for (const [index, items] of groups.entries()) {
      clock = AT + index * MINUTE;
      await store.append(id, items);
    }
    const page = await itemHistory(store)(id, request);
    return page.messages.map((message) => [message.id, message.at]);
  }

  it("gives each message its item's time: the visitor's, an answer and a person's", async () => {
    const toPerson = visitorItems('Are you there?', AT + 2 * MINUTE);
    const person = personItems('Hello, how can I help?', AT + 3 * MINUTE, 'Anna');
    expect(
      await timed(
        [
          [user],
          [answer('itm_a'), liveStateNote('waiting', AT + MINUTE, TARGET)],
          toPerson,
          [liveStateNote('live', AT + 3 * MINUTE, TARGET), ...person],
          [liveStateNote('ended', AT + 4 * MINUTE, TARGET)],
        ],
        { names: true },
      ),
    ).toEqual([
      ['itm_u', AT],
      ['itm_a', AT + MINUTE],
      [toPerson[1]?.id, AT + 2 * MINUTE],
      [person[1]?.id, AT + 3 * MINUTE],
    ]);
  });

  it('gives an answer that is only an approval card the time of its call', async () => {
    const call: StoredItem = {
      id: 'itm_call',
      type: 'call',
      callId: 'call_b',
      name: 'book_call',
      arguments: '{}',
    };
    expect(
      await timed([[user], [call], [question('itm_u2')]], { approval: () => 'Book a call' }),
    ).toEqual([
      ['itm_u', AT],
      ['itm_call', AT + MINUTE],
      ['itm_u2', AT + 2 * MINUTE],
    ]);
  });

  it("gives a missed chat's offer entry the time of its handoff note", async () => {
    const CALL = `hm_${'b'.repeat(32)}`;
    const request = {
      id: `ho_${'a'.repeat(32)}`,
      reason: 'cannot_help',
      trigger: 'model',
    } as const;
    const offer = handoffNote('requested', CALL, {}, request);
    const anyone = visitorItems('Anyone?', AT + MINUTE);
    const messages = await timed([
      [user, answer('itm_a'), liveStateNote('waiting', AT, TARGET)],
      anyone,
      [liveStateNote('missed', AT + 2 * MINUTE, TARGET)],
      [offer, formShownNote('note', CALL, 'message', 'en')],
    ]);
    expect(messages).toEqual([
      ['itm_u', AT],
      ['itm_a', AT],
      [anyone[1]?.id, AT + MINUTE],
      [offer.id, AT + 3 * MINUTE],
    ]);
  });

  it('leaves the time out of an imported conversation, whose items have none', async () => {
    const store = memoryConversations();
    const imported = await store.import?.({
      id: 'conv_imported',
      botId: 'support',
      owner: 'visitor:v',
      createdAt: AT,
      updatedAt: AT,
      items: [user, answer('itm_a')],
    });
    expect(imported).toBe(true);
    const page = await itemHistory(store)('conv_imported', {});
    expect(page.messages.map((message) => message.id)).toEqual(['itm_u', 'itm_a']);
    for (const message of page.messages) expect(message).not.toHaveProperty('at');
  });

  it('sends only a positive whole number of milliseconds from a store', () => {
    for (const at of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, 8.64e15 + 1]) {
      const messages = historyFromItems(
        [
          { ...user, at },
          { ...answer('itm_a'), at },
        ],
        {},
      );
      expect(messages).toHaveLength(2);
      for (const message of messages) expect(message, String(at)).not.toHaveProperty('at');
    }
    const messages = historyFromItems([{ ...user, at: 1 }, answer('itm_a')], {});
    expect(messages.map((message) => message.at)).toEqual([1, undefined]);
    expect(messages[1]).not.toHaveProperty('at');
  });
});

describe('a chat a colleague joined though nobody asked (ADR-0055, decision 8)', () => {
  const AT = Date.UTC(2026, 11, 31, 10);
  const CONSOLE = `console:${'c'.repeat(32)}`;
  const SLACK = 'C0123:1700000000.000100';
  const answer: StoredItem = {
    id: 'itm_a',
    type: 'message',
    role: 'assistant',
    parts: [{ type: 'text', text: 'Here is the answer.' }],
  };
  /** What a join appends: the `live` note, then the person's note and message of the same time. */
  const joined = (at: number, text: string, name?: string): StoredItem[] => [
    liveStateNote('live', at, CONSOLE),
    ...personItems(text, at, name),
  ];
  const lines = (page: { readonly messages: readonly { notices?: unknown }[] }) =>
    page.messages.flatMap((message) =>
      ((message.notices ?? []) as { state: string; name?: string }[]).map(
        ({ state, name }) => `${state}${name ? `:${name}` : ''}`,
      ),
    );

  it('puts live on the newest answer and the joined line once, with no chat before', () => {
    const items = [user, answer, ...joined(AT, 'Hi, I’m Tom.', 'Tom')];
    for (const live of [undefined, 'live'] as const) {
      const page = historyPageFromItems(items, { names: true, live });
      expect(page.messages.map((message) => message.id)).toEqual([
        'itm_u',
        'itm_a',
        items.at(-1)?.id,
      ]);
      expect(page.messages[1]?.handoff).toEqual({ state: 'live' });
      expect(page.messages[1]?.notices).toEqual([{ state: 'live', at: AT, name: 'Tom' }]);
      expect(page.messages[2]).toMatchObject({ author: 'person', name: 'Tom' });
      expect(lines(page)).toEqual(['live:Tom']);
    }
  });

  it('starts a chat again after an ended one, on the newest answer before it', () => {
    const items = [
      user,
      answer,
      liveStateNote('waiting', AT, SLACK),
      ...visitorItems('Anyone?', AT + 1_000),
      liveStateNote('live', AT + 2_000, SLACK),
      ...personItems('Anna here.', AT + 2_000, 'Anna'),
      liveStateNote('ended', AT + 3_000, SLACK),
      ...joined(AT + 600_000, 'Tom again.', 'Tom'),
    ];
    const page = historyPageFromItems(items, { names: true });
    expect(page.messages[1]).toMatchObject({ id: 'itm_a', handoff: { state: 'live' } });
    expect(page.messages.filter((message) => message.handoff)).toHaveLength(1);
    expect(lines(page)).toEqual(['waiting', 'live:Anna', 'ended:Anna', 'live:Tom']);
    // The second chat's line follows the first chat's last message, where the join came.
    expect(page.messages.at(-2)?.notices).toEqual([
      { state: 'ended', at: AT + 3_000, name: 'Anna' },
      { state: 'live', at: AT + 600_000, name: 'Tom' },
    ]);
  });

  it('starts a chat after a missed one, on the offer entry as for a press', () => {
    const request = {
      id: `ho_${'a'.repeat(32)}`,
      reason: 'cannot_help',
      trigger: 'model',
    } as const;
    const CALL = `hm_${'b'.repeat(32)}`;
    const offer = handoffNote('requested', CALL, { message: 'Back at 9.' }, request);
    const items = [
      user,
      answer,
      liveStateNote('waiting', AT, SLACK),
      liveStateNote('missed', AT + 600_000, SLACK),
      offer,
      formShownNote('note', CALL, 'message', 'en'),
      ...joined(AT + 660_000, 'Tom here.', 'Tom'),
    ];
    const page = historyPageFromItems(items, { names: true });
    expect(page.messages[1]?.handoff).toEqual({ state: 'missed' });
    const entry = page.messages.find((message) => message.id === offer.id);
    expect(entry?.handoff).toEqual({ state: 'live' });
    expect(entry?.forms).toEqual([
      { callId: CALL, name: 'note', purpose: 'message', state: 'open' },
    ]);
    expect(page.messages.findLast((message) => message.handoff)?.id).toBe(offer.id);
    expect(lines(page)).toEqual(['waiting', 'missed', 'live:Tom']);
  });

  it('keeps the state of a chat that waits on the answer that asked, past a newer answer', () => {
    const later: StoredItem = { ...answer, id: 'itm_b' };
    const items = [
      user,
      answer,
      liveStateNote('waiting', AT, CONSOLE),
      { ...user, id: 'itm_v' },
      later,
      ...joined(AT + 60_000, 'Tom here.', 'Tom'),
    ];
    const page = historyPageFromItems(items, { names: true });
    expect(
      page.messages.flatMap(({ id, handoff }) => (handoff ? [[id, handoff.state]] : [])),
    ).toEqual([['itm_a', 'live']]);
  });

  it('names the person in the line only with names', () => {
    const named = [user, answer, ...joined(AT, 'Hi.', 'Tom')];
    const page = historyPageFromItems(named, { names: false });
    expect(page.messages[1]?.notices).toEqual([{ state: 'live', at: AT }]);
    expect(page.messages[2]).not.toHaveProperty('name');
    // A join without `names` stores no name: none to show later either.
    const unnamed = historyPageFromItems([user, answer, ...joined(AT, 'Hi.')], { names: true });
    expect(unnamed.messages[1]?.notices).toEqual([{ state: 'live', at: AT }]);
    expect(unnamed.messages[1]?.handoff).toEqual({ state: 'live' });
  });

  it('lets a later end replace the state on that answer', () => {
    const items = [
      user,
      answer,
      ...joined(AT, 'Hi.', 'Tom'),
      ...visitorItems('Thanks!', AT + 1_000),
      liveStateNote('ended', AT + 2_000, CONSOLE),
    ];
    const page = historyPageFromItems(items, { names: true });
    expect(page.messages[1]?.handoff).toEqual({ state: 'ended' });
    expect(lines(page)).toEqual(['live:Tom', 'ended:Tom']);
    expect(page.messages.at(-1)).toMatchObject({ text: 'Thanks!', notices: [{ state: 'ended' }] });
  });

  it('starts no chat with a copy of a live note that a long chat writes forward', () => {
    for (const forward of [
      [liveStateNote('live', AT, CONSOLE), ...personItems('More.', AT + 5_000, 'Tom')],
      [liveStateNote('live', AT, CONSOLE), ...visitorItems('Still there?', AT + 6_000)],
    ]) {
      const page = historyPageFromItems([user, answer, ...forward], { names: true });
      expect(page.messages[1]).not.toHaveProperty('handoff');
      expect(lines(page)).toEqual([]);
    }
    // A copy of a joined chat's note after the note itself: still one chat, and one line.
    const page = historyPageFromItems(
      [
        user,
        answer,
        ...joined(AT, 'Hi.', 'Tom'),
        liveStateNote('live', AT, CONSOLE),
        ...personItems('Again.', AT, 'Tom'),
      ],
      { names: true },
    );
    expect(page.messages[1]?.handoff).toEqual({ state: 'live' });
    expect(lines(page)).toEqual(['live:Tom']);
  });
});
