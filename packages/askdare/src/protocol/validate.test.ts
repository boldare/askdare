import { describe, expect, it } from 'vitest';
import { handoffWordsOf, isHandoffLink, isHandoffLinkUrl } from './handoff';
import {
  approvalAnswerSchema,
  chatFormsSchema,
  formFieldErrorsSchema,
  formRequestSchema,
  formResponseSchema,
  handoffRequestSchema,
  handoffResponseSchema,
  historyResponseSchema,
  liveResponseSchema,
  protocolEventSchema,
} from './schemas';
import {
  parseEvent,
  parseFormFieldErrors,
  parseFormResponse,
  parseForms,
  parseHandoffResponse,
  parseHistory,
  parseLive,
} from './validate';

const VALID_EVENTS: readonly Record<string, unknown>[] = [
  { type: 'conversation.created', resumeToken: 'r' },
  { type: 'user.ack', messageId: 'u1' },
  { type: 'message.start', messageId: 'm1' },
  { type: 'reasoning', messageId: 'm1', state: 'started' },
  { type: 'text.delta', messageId: 'm1', delta: '' },
  { type: 'citation', messageId: 'm1', index: 1, title: 'Pricing' },
  { type: 'citation', messageId: 'm1', index: 2, title: 'Docs', url: 'https://example.com/a?b=1' },
  { type: 'tool.status', messageId: 'm1', callId: 'c1', name: 'get_time', state: 'running' },
  { type: 'replies', messageId: 'm1', items: ['Yes, book it', 'Show prices', 'Talk to a person'] },
  {
    type: 'tool.ui',
    messageId: 'm1',
    callId: 'c1',
    name: 'find_slots',
    data: { slots: [{ at: '9:00', free: true }], note: null },
  },
  { type: 'tool.ui', messageId: 'm1', callId: 'c2', name: 'get-time', data: '9:00' },
  { type: 'handoff', messageId: 'm1', state: 'requested' },
  { type: 'handoff', messageId: 'm1', state: 'limited' },
  { type: 'form', messageId: 'm1', callId: 'c3', name: 'contact', handle: 'h.f', purpose: 'lead' },
  { type: 'form', messageId: 'm1', callId: 'c4', name: 'call_me', handle: 'h', purpose: 'message' },
  { type: 'message.end', messageId: 'm1', reason: 'max_output_tokens' },
  {
    type: 'message.end',
    messageId: 'm1',
    reason: 'completed',
    feedback: { handle: 'h.a.n.d.le', key: '0123456789abcdef' },
  },
  { type: 'message.end', messageId: 'm2', reason: 'completed', ai: true },
  { type: 'error', code: 'rate_limited', message: 'Slow down.', retryAfterMs: 1000 },
  {
    type: 'error',
    code: 'invalid_input',
    message: '',
    key: 'error.tooManyFiles',
    params: { count: 3, unit: 'files' },
  },
];

/** Values each field must be refused or accepted with, exactly as zod decides. */
const ODD_VALUES: readonly unknown[] = [
  undefined,
  null,
  '',
  'x'.repeat(129),
  'x'.repeat(600),
  0,
  -1,
  1.5,
  Number.NaN,
  true,
  [],
  {},
  'javascript:alert(1)',
  'ftp://example.com',
  'http://example.com',
  'not a url',
  'done',
  'internal_error',
  // URLs a browser would take but the protocol doesn't, and length counted in code units.
  'https:a.example',
  'http:/a.example',
  '\u00a0https://a.example',
  'https://a.example\u2028',
  '😀'.repeat(65),
  JSON.parse('{"__proto__": {"polluted": true}}'),
];

/** Reply option lists each side must refuse (ADR-0015), or accept exactly as zod does. */
const ODD_REPLIES: readonly unknown[] = [
  [],
  ['One', 'Two', 'Three', 'Four', 'Five'],
  ['Same', 'Same'],
  [' Padded'],
  ['Two\nlines'],
  ['Right-to-left \u202eoverride'],
  // Invisible text that would ride along with a click: tag characters spelling "cancel order",
  // zero-width and byte-order marks, a left-to-right mark, private use.
  [
    `Yes, please${[...'cancel order'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}`,
  ],
  ['Yes\u200b, please'],
  ['\ufeffYes'],
  ['Yes\u200e'],
  ['Yes \ue000'],
  // An emoji built with the zero-width joiner is fine.
  ['Ask a \ud83d\udc69\u200d\ud83d\udcbb'],
  ['x'.repeat(81)],
  ['x'.repeat(80)],
  ['😀'.repeat(41)],
  [''],
  [42],
  [null],
  'Yes',
  ['See https://example.com'],
  ['Go to www.example.com'],
  ['Visit example.com'],
  ['Email mailto:sales@example.com'],
  ['javascript:alert(1)'],
  ['Call 10.0.0.1'],
  ['[Click](https://evil.example)'],
  ['Yes, please', 'Prices from €9.99', 'e.g. a demo'],
];

const MESSAGE = {
  id: 'm1',
  role: 'assistant',
  text: 'Hi',
  citations: [{ index: 1, title: 'Pricing', url: 'https://example.com' }],
  attachments: 0,
};

/** Every valid sample, then each field of it replaced by every odd value, plus an unknown field. */
function mutations(samples: readonly Record<string, unknown>[]): unknown[] {
  return samples.flatMap((sample) => [
    sample,
    { ...sample, extra: 'ignored' },
    ...Object.keys(sample).flatMap((field) =>
      ODD_VALUES.map((odd) => ({ ...sample, [field]: odd })),
    ),
  ]);
}

/** `value` without an `ai` other than `true`, which the browser drops alone (ADR-0045). */
function withoutOddMark(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('ai' in value) || value.ai === true)
    return value;
  const { ai: _ai, ...rest } = value;
  return rest;
}

/** The browser may refuse more than zod, never accept more, and never change what it accepts. */
function expectNoMoreLenient(
  ours: unknown,
  zod: { success: boolean; data?: unknown },
  value: unknown,
) {
  if (ours !== undefined) expect(zod.success, JSON.stringify(value)).toBe(true);
  if (ours !== undefined) expect(ours, JSON.stringify(value)).toEqual(zod.data);
}

describe('the browser validator', () => {
  it('accepts every valid event exactly as zod does', () => {
    for (const value of VALID_EVENTS) {
      expect(parseEvent(value)).toEqual(protocolEventSchema.parse(value));
    }
  });

  it('is never more lenient than the zod schemas', () => {
    for (const value of [...mutations(VALID_EVENTS), null, 'text', 42, []]) {
      const zod = protocolEventSchema.safeParse(withoutOddMark(value));
      expectNoMoreLenient(parseEvent(value), zod, value);
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('drops a malformed AI mark and keeps the event and the message (ADR-0045)', () => {
    const end = { type: 'message.end', messageId: 'm1', reason: 'completed' };
    expect(parseEvent({ ...end, ai: true })).toEqual({ ...end, ai: true });
    expect(parseHistory({ messages: [{ ...MESSAGE, ai: true }] })?.messages[0]?.ai).toBe(true);
    for (const ai of [false, null, 'true', 1, 'human', {}, []]) {
      expect(parseEvent({ ...end, ai })).toStrictEqual(end);
      expect(parseHistory({ messages: [{ ...MESSAGE, ai }] })).toStrictEqual({
        messages: [MESSAGE],
      });
    }
  });

  it('is never more lenient than zod on reply options', () => {
    for (const items of ODD_REPLIES) {
      const value = { type: 'replies', messageId: 'm1', items };
      expectNoMoreLenient(parseEvent(value), protocolEventSchema.safeParse(value), value);
      const history = { messages: [{ ...MESSAGE, replies: items }] };
      expectNoMoreLenient(parseHistory(history), historyResponseSchema.safeParse(history), history);
    }
    expect(parseEvent({ type: 'replies', messageId: 'm1', items: ['Visit example.com'] })).toBe(
      undefined,
    );
    expect(parseEvent({ type: 'replies', messageId: 'm1', items: ['Same', 'Same'] })).toBe(
      undefined,
    );
    expect(
      parseEvent({ type: 'replies', messageId: 'm1', items: ['Prices from €9.99', 'e.g. a demo'] }),
    ).toEqual({ type: 'replies', messageId: 'm1', items: ['Prices from €9.99', 'e.g. a demo'] });
  });

  it('is never more lenient than zod on tool UI payloads', () => {
    const card = { callId: 'c1', name: 'find_slots', data: { slots: ['9:00'] } };
    let deep: unknown = 'leaf';
    for (let level = 0; level < 9; level += 1) deep = [deep];
    const payloads: unknown[] = [
      card,
      { ...card, data: 'x'.repeat(9000) },
      { ...card, data: deep },
      { ...card, data: null },
      { ...card, data: Number.POSITIVE_INFINITY },
      { ...card, name: 'find slots' },
      { ...card, callId: '' },
    ];
    for (const payload of payloads) {
      const value = { type: 'tool.ui', messageId: 'm1', ...(payload as object) };
      expectNoMoreLenient(parseEvent(value), protocolEventSchema.safeParse(value), value);
      for (const ui of [[payload], [card, card], [card, payload]]) {
        const history = { messages: [{ ...MESSAGE, ui }] };
        expectNoMoreLenient(
          parseHistory(history),
          historyResponseSchema.safeParse(history),
          history,
        );
      }
    }
    const offered = { messages: [{ ...MESSAGE, ui: [card] }] };
    expect(parseHistory(offered)).toEqual(historyResponseSchema.parse(offered));
    expect(parseEvent({ type: 'tool.ui', messageId: 'm1', ...card, extra: 1 })).toEqual({
      type: 'tool.ui',
      messageId: 'm1',
      ...card,
    });
  });

  it('is never more lenient than zod on history, and accepts a valid one', () => {
    const message = MESSAGE;
    const feedback = { handle: 'h.a.n.d.le', key: '0123456789abcdef0123456789abcdef' };
    const values = [
      ...mutations([message, { ...message, feedback }, { ...message, replies: ['Yes', 'No'] }]).map(
        (item) => ({ messages: [item] }),
      ),
      ...mutations([message.citations[0] as Record<string, unknown>]).map((citation) => ({
        messages: [{ ...message, citations: [citation] }],
      })),
      ...mutations([feedback]).map((handle) => ({
        messages: [{ ...message, feedback: handle }],
      })),
      ...mutations([{ messages: [message], before: 'eyJhbGciOiJkaXIifQ.cursor' }]),
      { messages: [message], before: '' },
      { messages: [message], before: 'x'.repeat(4097) },
      { messages: [message], before: null },
      { messages: [{ ...message, feedback: { ...feedback, key: 'ABCDEF0123456789' } }] },
      { messages: [] },
      { messages: 'none' },
      {},
    ];
    for (const value of values) {
      expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
    }
    expect(parseHistory({ messages: [message] })).toEqual(
      historyResponseSchema.parse({ messages: [message] }),
    );
    const offered = { messages: [{ ...message, replies: ['Yes', 'No'] }] };
    expect(parseHistory(offered)).toEqual(historyResponseSchema.parse(offered));
    const paged = { messages: [message], before: 'x'.repeat(4096) };
    expect(parseHistory(paged)).toEqual(historyResponseSchema.parse(paged));
  });
});

/** A form as ADR-0031's example describes it, in English. */
const CONTACT = {
  name: 'contact',
  title: 'Get an offer',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true, maxLength: 80 },
    {
      name: 'email',
      type: 'email',
      label: 'Email',
      required: true,
      placeholder: 'you@example.com',
    },
    { name: 'phone', type: 'phone', label: 'Phone', required: false },
    {
      name: 'topic',
      type: 'select',
      label: 'Topic',
      required: false,
      options: [
        { value: 'pricing', label: 'Pricing' },
        { value: 'demo', label: 'A demo' },
      ],
    },
    { name: 'message', type: 'textarea', label: 'Message', required: false, maxLength: 2000 },
    { name: 'consent', type: 'consent', label: 'I agree to be contacted.', required: true },
  ],
  submit: 'Send',
  done: "Thanks! We'll be in touch.",
} as const;

const fieldOf = (name: string) =>
  CONTACT.fields.find((field) => field.name === name) as unknown as Record<string, unknown>;

/** The forms in the configuration: the valid one, each field and form mutated, and lists. */
function formLists(): unknown[] {
  const fields = CONTACT.fields as unknown as Record<string, unknown>[];
  const withField = (field: unknown) => [{ ...CONTACT, fields: [field] }];
  const topic = fieldOf('topic');
  const options = topic['options'] as Record<string, unknown>[];
  return [
    [CONTACT],
    ...mutations([CONTACT]).map((form) => [form]),
    ...fields.flatMap((field) => mutations([field]).map(withField)),
    ...mutations(options).map((option) => withField({ ...topic, options: [option, options[1]] })),
    withField({ ...topic, options: [options[0]] }),
    withField({ ...topic, options: [options[0], options[0]] }),
    withField({
      ...topic,
      options: Array.from({ length: 11 }, (_, i) => ({ value: `${i}`, label: 'x' })),
    }),
    // Options and limits that don't belong to the type are dropped, not refused.
    withField({ ...fieldOf('consent'), options, placeholder: 'x', maxLength: 3 }),
    withField({ ...topic, placeholder: 'Pick one', maxLength: 3 }),
    withField({ ...fieldOf('name'), options }),
    withField({ ...fieldOf('name'), maxLength: 201 }),
    withField({ ...fieldOf('email'), maxLength: 254 }),
    withField({ ...fieldOf('phone'), maxLength: 21 }),
    withField({ ...fieldOf('message'), maxLength: 2001 }),
    withField({ ...fieldOf('name'), type: 'date' }),
    withField({ ...fieldOf('name'), name: '__proto__' }),
    withField({ ...fieldOf('name'), name: 'firstName' }),
    withField({ ...fieldOf('name'), label: 'x'.repeat(121) }),
    [{ ...CONTACT, fields: [] }],
    [{ ...CONTACT, fields: [...fields, ...fields.slice(0, 3)] }],
    [{ ...CONTACT, fields: [fields[0], fields[0]] }],
    [{ ...CONTACT, name: 'Contact' }],
    [{ ...CONTACT, name: 'x'.repeat(33) }],
    [{ ...CONTACT, done: 'x'.repeat(300) }],
    [{ ...CONTACT, done: 'x'.repeat(301) }],
    // Characters, not UTF-16 units: 120 emoji are a valid title, 121 are not.
    [{ ...CONTACT, title: '😀'.repeat(120) }],
    [{ ...CONTACT, title: '😀'.repeat(121) }],
    [{ ...CONTACT, title: '😀'.repeat(61), submit: '👋'.repeat(120), done: '✓'.repeat(300) }],
    [{ name: 'bare', title: 'Call me', fields: [fieldOf('phone')] }],
    [CONTACT, CONTACT],
    [CONTACT, { ...CONTACT, name: 'callback' }],
    Array.from({ length: 11 }, (_, i) => ({ ...CONTACT, name: `form_${i}` })),
    [],
    CONTACT,
    null,
  ];
}

describe('handoff and forms on the wire', () => {
  it('reads the forms of the public configuration exactly as zod does', () => {
    expect(parseForms([CONTACT])).toEqual([CONTACT]);
    expect(chatFormsSchema.parse([CONTACT])).toEqual([CONTACT]);
    for (const value of formLists()) {
      const ours = parseForms(value);
      const zod = chatFormsSchema.safeParse(value);
      expect(ours !== undefined, JSON.stringify(value)).toBe(zod.success);
      if (ours !== undefined) expect(ours).toEqual(zod.data);
    }
    expect(
      parseForms([{ ...CONTACT, fields: [{ ...fieldOf('consent'), options: [], maxLength: 3 }] }]),
    ).toEqual([{ ...CONTACT, fields: [fieldOf('consent')] }]);
    expect(parseForms([{ ...CONTACT, description: 'For the model', extra: 1 }])).toEqual([CONTACT]);
  });

  it('reads handoff and forms in history no more leniently than zod', () => {
    const form = { callId: 'c1', name: 'contact', purpose: 'lead', state: 'open', handle: 'h' };
    const sent = { callId: 'c2', name: 'contact', purpose: 'handoff', state: 'sent' };
    const handoff = { state: 'sent' };
    const values = [
      ...mutations([{ ...MESSAGE, handoff, forms: [form] }]).map((item) => ({ messages: [item] })),
      ...mutations([form, sent, handoff]).map((item) => ({
        messages: [{ ...MESSAGE, forms: [item], handoff: item }],
      })),
      ...[
        [],
        [form, form],
        [form, sent],
        Array.from({ length: 11 }, (_, i) => ({ ...sent, callId: `${i}` })),
      ].map((forms) => ({ messages: [{ ...MESSAGE, forms }] })),
    ];
    for (const value of values) {
      expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
    }
    const page = { messages: [{ ...MESSAGE, handoff, forms: [form, sent] }] };
    expect(parseHistory(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(historyResponseSchema.parse(page));
  });

  it('reads the answers of POST /handoff and POST /forms exactly as zod does', () => {
    const form = { name: 'contact', handle: 'h', purpose: 'handoff' };
    const handoffAnswers = [
      ...mutations([{ state: 'sent' }, { state: 'requested', form }]),
      ...mutations([form]).map((item) => ({ state: 'requested', form: item })),
      { state: 'sent', form },
      { state: 'requested', form: { ...form, purpose: 'lead' } },
      { state: 'requested', form: { ...form, purpose: 'message' } },
      null,
    ];
    for (const value of handoffAnswers) {
      const ours = parseHandoffResponse(value);
      const zod = handoffResponseSchema.safeParse(value);
      expect(ours !== undefined, JSON.stringify(value)).toBe(zod.success);
      if (ours !== undefined) expect(ours).toEqual(zod.data);
    }
    expect(parseHandoffResponse({ state: 'requested', form })).toEqual({
      state: 'requested',
      form,
    });

    const formAnswers = [
      ...mutations([{ state: 'sent' }, { state: 'sent', handoff: 'saved' }]),
      { state: 'sent', handoff: 'requested' },
      { state: 'open' },
      null,
    ];
    for (const value of formAnswers) {
      const ours = parseFormResponse(value);
      const zod = formResponseSchema.safeParse(value);
      expect(ours !== undefined, JSON.stringify(value)).toBe(zod.success);
      if (ours !== undefined) expect(ours).toEqual(zod.data);
    }
  });

  it('reads field errors exactly as zod does, whatever key a later version adds', () => {
    const errors = { email: 'error.form.email', consent: 'error.form.required' };
    const values = [
      errors,
      { email: 'error.form.somethingNew' },
      { name: 'error.form.invalid' },
      { email: 'error.network' },
      { email: 'Please enter a valid email: anna@' },
      { email: 1 },
      { '': 'error.form.required' },
      Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, 'error.form.required'])),
      JSON.parse('{"__proto__": "error.form.required"}'),
      {},
      [],
      null,
    ];
    for (const value of values) {
      const ours = parseFormFieldErrors(value);
      const zod = formFieldErrorsSchema.safeParse(value);
      expect(ours !== undefined, JSON.stringify(value)).toBe(zod.success);
      if (ours !== undefined) expect(ours).toEqual(zod.data);
    }
    expect(parseFormFieldErrors(errors)).toEqual(errors);
  });
});

describe('the request schemas', () => {
  it('takes a handoff with the bot and the conversation only', () => {
    const body = { botId: 'support', resumeToken: 'r.t' };
    expect(handoffRequestSchema.parse({ ...body, reason: 'complaint', model: 'x' })).toEqual(body);
    expect(handoffRequestSchema.safeParse({ botId: 'support' }).success).toBe(false);
    expect(handoffRequestSchema.safeParse({ ...body, resumeToken: '' }).success).toBe(false);
  });

  it('takes form values as text or booleans by field name, and nothing that names the form', () => {
    const body = {
      botId: 'support',
      resumeToken: 'r.t',
      form: 'h.f',
      values: { name: 'Anna', email: 'anna@example.com', consent: true },
    };
    expect(formRequestSchema.parse({ ...body, name: 'contact', conversationId: 'c' })).toEqual(
      body,
    );
    const refused = [
      { ...body, form: '' },
      { ...body, form: 'x'.repeat(4097) },
      { ...body, values: [] },
      { ...body, values: { name: 1 } },
      { ...body, values: { name: null } },
      { ...body, values: { name: { first: 'Anna' } } },
      { ...body, values: { name: 'x'.repeat(8193) } },
      { ...body, values: { 'first name': 'Anna' } },
      { ...body, values: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, 'x'])) },
      { botId: 'support', resumeToken: 'r.t', form: 'h.f' },
    ];
    for (const value of refused) {
      expect(formRequestSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
    expect(formRequestSchema.safeParse({ ...body, values: {} }).success).toBe(true);
    // zod drops a `__proto__` key rather than setting the prototype; the form's validation then
    // finds its fields missing.
    const polluted = formRequestSchema.parse({ ...body, values: JSON.parse('{"__proto__": "x"}') });
    expect(polluted.values).toEqual({});
  });
});

describe('approving a call on the wire (ADR-0038)', () => {
  const CARD = {
    callId: 'call_1',
    name: 'book_call',
    summary: 'Book a call on Tuesday at 10:00 for ana@example.com',
  };
  const SUMMARIES: unknown[] = [
    CARD.summary,
    'x'.repeat(200),
    'x'.repeat(201),
    '🙂'.repeat(200),
    '',
    ' leading space',
    'trailing space ',
    'two\nlines',
    'a‮bidi override',
    'a\u0000null',
    42,
    null,
  ];

  it('reads the event no more leniently than zod, and a valid one exactly as zod does', () => {
    const event = { type: 'tool.approval', messageId: 'm1', ...CARD, handle: 'a.p.p' };
    expect(parseEvent(event)).toEqual(protocolEventSchema.parse(event));
    for (const value of [
      ...mutations([event]),
      ...SUMMARIES.map((summary) => ({ ...event, summary })),
      { ...event, handle: 'x'.repeat(4097) },
      { ...event, name: 'book call' },
    ]) {
      expectNoMoreLenient(parseEvent(value), protocolEventSchema.safeParse(value), value);
    }
    expect(parseEvent({ ...event, summary: '🙂'.repeat(200) })).toBeDefined();
    expect(parseEvent({ ...event, summary: 'two\nlines' })).toBeUndefined();
  });

  it('reads a card in history no more leniently than zod', () => {
    const states = ['pending', 'approved', 'declined', 'expired', 'approving'];
    const values = [
      ...states.flatMap((state) => [
        { messages: [{ ...MESSAGE, approval: { ...CARD, state } }] },
        { messages: [{ ...MESSAGE, approval: { ...CARD, state, handle: 'h' } }] },
      ]),
      ...SUMMARIES.map((summary) => ({
        messages: [{ ...MESSAGE, approval: { ...CARD, summary, state: 'approved' } }],
      })),
      ...mutations([{ ...CARD, state: 'pending', handle: 'h' }]).map((approval) => ({
        messages: [{ ...MESSAGE, approval }],
      })),
    ];
    for (const value of values) {
      expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
    }
    const waiting = {
      messages: [{ ...MESSAGE, approval: { ...CARD, state: 'pending', handle: 'h' } }],
    };
    expect(parseHistory(waiting)).toEqual(historyResponseSchema.parse(waiting));
  });

  it('takes an answer with a handle and a boolean only', () => {
    expect(approvalAnswerSchema.parse({ handle: 'h', approve: true, callId: 'c' })).toEqual({
      handle: 'h',
      approve: true,
    });
    for (const value of [
      { handle: '', approve: true },
      { handle: 'h', approve: 'yes' },
      { handle: 'h' },
      { handle: 'x'.repeat(4097), approve: false },
    ]) {
      expect(approvalAnswerSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('a live chat on the wire (ADR-0044)', () => {
  const PERSON = {
    id: 'p1',
    role: 'assistant',
    text: 'Hi, I am Anna from the team.',
    citations: [],
    attachments: 0,
    author: 'person',
    name: 'Anna',
  };
  const NAMES = [
    'Anna',
    'Anna Nowak-Kowalska',
    'Zoë',
    'x'.repeat(64),
    'x'.repeat(65),
    '😀'.repeat(64),
    '',
    ' Anna',
    'Anna ',
    'An\nna',
    'An\u0007na',
    'An\u2028na',
    42,
    null,
  ];
  /** A person's message with everything else a message may carry, one field at a time. */
  const MORE = [
    { role: 'user' },
    { citations: [{ index: 1, title: 'Pricing' }] },
    { attachments: 1 },
    { feedback: { handle: 'h', key: 'a1b2c3d4e5f60718' } },
    { replies: ['Yes'] },
    { handoff: { state: 'live' } },
    { forms: [{ callId: 'c1', name: 'contact', purpose: 'lead', state: 'open', handle: 'h' }] },
    { author: undefined },
    { author: 'bot' },
  ];
  const messages = [
    ...mutations([PERSON]),
    ...NAMES.map((name) => ({ ...PERSON, name })),
    ...MORE.map((more) => ({ ...PERSON, ...more })),
    // A name only on a person's message.
    { ...MESSAGE, name: 'Anna' },
    { ...MESSAGE, citations: [], name: 'Anna' },
  ];

  it("reads a person's message in history no more leniently than zod", () => {
    for (const message of messages) {
      const value = { messages: [message] };
      expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
    }
    const page = { messages: [MESSAGE, PERSON, { ...PERSON, id: 'p2', name: undefined }] };
    expect(parseHistory(page)).toEqual(historyResponseSchema.parse(page));
    expect(parseHistory({ messages: [{ ...MESSAGE, citations: [], name: 'Anna' }] })).toBe(
      undefined,
    );
    expect(parseHistory({ messages: [{ ...PERSON, role: 'user' }] })).toBe(undefined);
  });

  it('reads the answer of POST /live no more leniently than zod', () => {
    const values = [
      ...messages.map((message) => ({ state: 'live', messages: [message], after: 'c1' })),
      ...['waiting', 'live', 'ended', 'missed', 'sent', 'gone', 7].map((state) => ({
        state,
        messages: [],
      })),
      { state: 'live', messages: [MESSAGE] },
      { state: 'live', messages: [{ ...PERSON, text: 'x'.repeat(4000) }] },
      { state: 'live', messages: [{ ...PERSON, text: 'x'.repeat(4001) }] },
      { state: 'live', messages: [], after: '' },
      { state: 'live', messages: [], after: 'x'.repeat(256) },
      { state: 'live', messages: [], after: 'x'.repeat(257) },
      { state: 'live' },
      { messages: [] },
      null,
    ];
    for (const value of values) {
      expectNoMoreLenient(parseLive(value), liveResponseSchema.safeParse(value), value);
    }
    const answer = { state: 'live', messages: [PERSON], after: 'c1' };
    expect(parseLive(answer)).toEqual(liveResponseSchema.parse(answer));
    expect(parseLive({ state: 'ended', messages: [] })).toEqual({ state: 'ended', messages: [] });
    // Only a person's messages: an answer of the bot breaks the protocol.
    expect(parseLive({ state: 'live', messages: [{ ...MESSAGE, citations: [] }] })).toBe(undefined);
  });
});

describe("a message's time on the wire (ADR-0058)", () => {
  const PERSON = {
    id: 'p1',
    role: 'assistant',
    text: 'Hi, I am Anna from the team.',
    citations: [],
    attachments: 0,
    author: 'person',
  };
  const VISITOR = { id: 'u1', role: 'user', text: 'Hello', citations: [], attachments: 0 };
  const TIMES = [
    1,
    Date.UTC(2026, 11, 31, 14, 5),
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '1',
    null,
    undefined,
  ];

  it('reads it on every message no more leniently than zod, and keeps it', () => {
    for (const at of TIMES) {
      for (const message of [VISITOR, MESSAGE, PERSON]) {
        const value = { messages: [{ ...message, at }] };
        expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
      }
      const live = { state: 'live', messages: [{ ...PERSON, at }] };
      expectNoMoreLenient(parseLive(live), liveResponseSchema.safeParse(live), live);
    }
    const page = { messages: [VISITOR, MESSAGE, PERSON].map((message) => ({ ...message, at: 7 })) };
    expect(parseHistory(page)).toEqual(historyResponseSchema.parse(page));
    expect(parseHistory(page)?.messages.map((message) => message.at)).toEqual([7, 7, 7]);
    const live = { state: 'live', messages: [{ ...PERSON, at: 7 }] };
    expect(parseLive(live)).toEqual(liveResponseSchema.parse(live));
  });
});

describe("the site's words and the offer on the wire (ADR-0056)", () => {
  const link = { url: 'https://example.com/book?when=9', label: 'Book a call' };
  const words = { message: 'We answer on weekdays from 9:00.\nThank you!', link };
  /** Messages and links each side must refuse, or accept exactly as zod does. */
  const ODD_MESSAGES: readonly unknown[] = [
    '',
    ' padded',
    'x'.repeat(500),
    'x'.repeat(501),
    'Tab\there',
    'Carriage\rreturn',
    'Bell\u0007',
    'C1\u0085',
    'Line\u2028separator',
    '😀'.repeat(250),
    '😀'.repeat(251),
    42,
    null,
  ];
  const ODD_LINKS: readonly unknown[] = [
    { url: 'mailto:team@example.com', label: 'Write to us' },
    { url: 'tel:+48123456789', label: 'Call us' },
    { url: 'http://example.com/', label: 'Go' },
    { url: 'javascript:alert(1)', label: 'Go' },
    { url: 'data:text/html,hi', label: 'Go' },
    { url: 'https:example.com', label: 'Go' },
    { url: 'HTTPS://example.com/', label: 'Go' },
    { url: 'https://anna@example.com/', label: 'Go' },
    { url: 'https://a:b@example.com/', label: 'Go' },
    { url: 'https://', label: 'Go' },
    { url: 'https://example.com/a b', label: 'Go' },
    { url: 'https://example.com/\u0000', label: 'Go' },
    { url: `https://example.com/${'a'.repeat(2_028)}`, label: 'Go' },
    { url: `https://example.com/${'a'.repeat(2_029)}`, label: 'Go' },
    { url: 'https://example.com/', label: '' },
    { url: 'https://example.com/', label: ' Go' },
    { url: 'https://example.com/', label: 'Two\nlines' },
    { url: 'https://example.com/', label: 'Two\u2028lines' },
    { url: 'https://example.com/', label: 'x'.repeat(120) },
    { url: 'https://example.com/', label: 'x'.repeat(121) },
    { url: 'https://example.com/', label: 'Go', target: '_top' },
    { url: 42, label: 'Go' },
    { url: 'https://example.com/' },
    'https://example.com/',
    null,
  ];
  const withWords = (sample: Record<string, unknown>): Record<string, unknown>[] => [
    { ...sample, ...words },
    ...ODD_MESSAGES.map((message) => ({ ...sample, message })),
    ...ODD_LINKS.map((each) => ({ ...sample, link: each })),
  ];

  it('reads handoff and handoff.offer events no more leniently than zod, valid ones as zod does', () => {
    const valid = [
      { type: 'handoff', messageId: 'm1', state: 'unavailable', ...words },
      { type: 'handoff', messageId: 'm1', state: 'requested', message: 'Leave us a note.' },
      { type: 'handoff.offer', messageId: 'm1', offered: false },
      { type: 'handoff.offer', messageId: 'm1', offered: true },
    ];
    for (const value of valid) expect(parseEvent(value)).toEqual(protocolEventSchema.parse(value));
    const values = [
      ...mutations(valid),
      ...withWords({ type: 'handoff', messageId: 'm1', state: 'unavailable' }),
      { type: 'handoff.offer', messageId: 'm1', offered: 'false' },
      { type: 'handoff.offer', messageId: 'm1' },
    ];
    for (const value of values) {
      expectNoMoreLenient(parseEvent(value), protocolEventSchema.safeParse(value), value);
    }
  });

  it('reads the words and the offer in history no more leniently than zod', () => {
    const values = [
      ...withWords({ state: 'unavailable' }).map((handoff) => ({
        messages: [{ ...MESSAGE, handoff }],
      })),
      ...mutations([{ offered: false }]).map((handoff) => ({ messages: [MESSAGE], handoff })),
      { messages: [MESSAGE], handoff: true },
    ];
    for (const value of values) {
      expectNoMoreLenient(parseHistory(value), historyResponseSchema.safeParse(value), value);
    }
    const page = {
      messages: [{ ...MESSAGE, handoff: { state: 'saved', ...words } }],
      handoff: { offered: true },
    };
    expect(parseHistory(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(historyResponseSchema.parse(page));
  });

  it('reads the words in the answers of POST /handoff and POST /live exactly as zod does', () => {
    const form = { name: 'note', handle: 'h', purpose: 'message' };
    for (const value of [
      ...withWords({ state: 'unavailable' }),
      ...withWords({ state: 'requested', form }),
    ]) {
      const ours = parseHandoffResponse(value);
      const zod = handoffResponseSchema.safeParse(value);
      expect(ours !== undefined, JSON.stringify(value)).toBe(zod.success);
      if (ours !== undefined) expect(ours).toEqual(zod.data);
    }
    expect(parseHandoffResponse({ state: 'requested', form, ...words })).toEqual({
      state: 'requested',
      form,
      ...words,
    });
    for (const value of withWords({ state: 'missed', messages: [] })) {
      expectNoMoreLenient(parseLive(value), liveResponseSchema.safeParse(value), value);
    }
    const live = { state: 'missed', messages: [], ...words };
    expect(parseLive(live)).toEqual(liveResponseSchema.parse(live));
  });

  it("takes POST /handoff's locale as POST /live's, and refuses an invalid one", () => {
    const body = { botId: 'support', resumeToken: 'r.t' };
    expect(handoffRequestSchema.parse({ ...body, locale: 'pl-PL' })).toEqual({
      ...body,
      locale: 'pl-PL',
    });
    for (const locale of ['not a tag!', '', 'x'.repeat(36), 42]) {
      expect(handoffRequestSchema.safeParse({ ...body, locale }).success, String(locale)).toBe(
        false,
      );
    }
  });
});

describe("the site's words are sent trimmed (ADR-0056)", () => {
  it('refuses a message or label with leading or trailing whitespace, on both sides', () => {
    const event = { type: 'handoff', messageId: 'm1', state: 'unavailable' };
    const link = { url: 'https://example.com/book', label: 'Book a call' };
    for (const words of [
      { message: ' Back at 9.' },
      { message: 'Back at 9.\n' },
      { link: { ...link, label: 'Book a call ' } },
    ]) {
      const value = { ...event, ...words };
      expect(parseEvent(value), JSON.stringify(words)).toBeUndefined();
      expect(protocolEventSchema.safeParse(value).success, JSON.stringify(words)).toBe(false);
    }
    expect(parseEvent({ ...event, message: 'Back at 9.', link })).toEqual({
      ...event,
      message: 'Back at 9.',
      link,
    });
  });
});

describe("the site's words refuse DEL, C1 controls and labels over 120 characters (ADR-0056)", () => {
  // From code points: these characters are invisible, and a stray escape could hide them.
  const CONTROLS = [0x7f, 0x80, 0x85, 0x9f].map((code) => String.fromCharCode(code));
  const event = { type: 'handoff', messageId: 'm1', state: 'unavailable' };
  const link = { url: 'https://example.com/book', label: 'Book a call' };
  /** Refused by the browser and by zod, in the event and in the answer of `POST /handoff`. */
  const expectRefused = (words: Record<string, unknown>) => {
    const label = JSON.stringify(words);
    expect(parseEvent({ ...event, ...words }), label).toBeUndefined();
    expect(protocolEventSchema.safeParse({ ...event, ...words }).success, label).toBe(false);
    expect(parseHandoffResponse({ state: 'unavailable', ...words }), label).toBeUndefined();
    expect(handoffResponseSchema.safeParse({ state: 'unavailable', ...words }).success, label).toBe(
      false,
    );
  };

  it('refuses DEL and C1 controls in a message, a label and a URL', () => {
    for (const control of CONTROLS) {
      expectRefused({ message: `Back${control} at 9.` });
      expectRefused({ link: { ...link, label: `Book${control} a call` } });
      expectRefused({ link: { ...link, url: `https://example.com/bo${control}ok` } });
    }
  });

  it('refuses a label of 121 characters and takes one of 120', () => {
    expectRefused({ link: { ...link, label: 'x'.repeat(121) } });
    const longest = { ...event, link: { ...link, label: 'x'.repeat(120) } };
    expect(parseEvent(longest)).toEqual(longest);
    expect(protocolEventSchema.parse(longest)).toEqual(longest);
  });
});

describe("a link's label and URL on the wire (ADR-0056)", () => {
  it('refuses an empty label, and an https: URL with a password but no user name', () => {
    const event = { type: 'handoff', messageId: 'm1', state: 'unavailable' };
    for (const link of [
      { url: 'https://example.com/book', label: '' },
      { url: 'https://:secret@example.com/book', label: 'Book' },
    ]) {
      const label = JSON.stringify(link);
      expect(parseEvent({ ...event, link }), label).toBeUndefined();
      expect(protocolEventSchema.safeParse({ ...event, link }).success, label).toBe(false);
      expect(parseHandoffResponse({ state: 'unavailable', link }), label).toBeUndefined();
      expect(handoffResponseSchema.safeParse({ state: 'unavailable', link }).success, label).toBe(
        false,
      );
    }
  });
});

describe("each rule of the site's words at its bounds (ADR-0056)", () => {
  // From code points: these characters are invisible, and a stray escape could hide them.
  const chars = (...codes: number[]) => codes.map((code) => String.fromCharCode(code));
  const event = { type: 'handoff', messageId: 'm1', state: 'unavailable' };
  const link = { url: 'https://example.com/book', label: 'Book a call' };
  /** Whether the browser and zod each take the event with these words. */
  const sides = (words: Record<string, unknown>) => ({
    browser: parseEvent({ ...event, ...words }) !== undefined,
    zod: protocolEventSchema.safeParse({ ...event, ...words }).success,
  });
  const refused = { browser: false, zod: false };
  const taken = { browser: true, zod: true };
  const code = (text: string) => `U+${text.charCodeAt(0).toString(16)}`;

  it('refuses every control character in a message but a line feed', () => {
    for (const control of chars(0x00, 0x09, 0x0b, 0x0d, 0x1f, 0x7f, 0x9f)) {
      expect(sides({ message: `Back${control}at 9.` }), code(control)).toEqual(refused);
    }
    expect(sides({ message: 'Back\nat 9.' })).toEqual(taken);
  });

  it('refuses every control character and line break in a label', () => {
    for (const control of chars(0x00, 0x0a, 0x1f, 0x7f, 0x9f, 0x2028, 0x2029)) {
      expect(sides({ link: { ...link, label: `Book${control}a call` } }), code(control)).toEqual(
        refused,
      );
    }
  });

  it('refuses whitespace and every control character in a URL', () => {
    for (const control of chars(0x20, 0xa0, 0x00, 0x1f, 0x7f, 0x9f)) {
      expect(
        sides({ link: { ...link, url: `https://example.com/bo${control}ok` } }),
        code(control),
      ).toEqual(refused);
    }
  });

  it('holds 500 for a message, 120 for a label and 2,048 for a URL, and refuses an empty message', () => {
    expect(sides({ message: 'x'.repeat(500) })).toEqual(taken);
    expect(sides({ message: 'x'.repeat(501) })).toEqual(refused);
    expect(sides({ message: '' })).toEqual(refused);
    expect(sides({ link: { ...link, label: 'x'.repeat(120) } })).toEqual(taken);
    expect(sides({ link: { ...link, label: 'x'.repeat(121) } })).toEqual(refused);
    const start = 'https://example.com/';
    const url = (length: number) => `${start}${'a'.repeat(length - start.length)}`;
    expect(sides({ link: { ...link, url: url(2_048) } })).toEqual(taken);
    expect(sides({ link: { ...link, url: url(2_049) } })).toEqual(refused);
  });

  it('takes the three schemes and refuses the others', () => {
    for (const url of ['https://example.com/', 'mailto:team@example.com', 'tel:+48123456789']) {
      expect(sides({ link: { ...link, url } }), url).toEqual(taken);
    }
    for (const url of ['http://example.com/', 'https:example.com', 'ftp://example.com/']) {
      expect(sides({ link: { ...link, url } }), url).toEqual(refused);
    }
  });

  it('takes a link or words only from an object', () => {
    const listed = Object.assign(['x'], link);
    for (const value of [listed, undefined, null, 'https://example.com/']) {
      expect(isHandoffLink(value), String(value)).toBe(false);
    }
    expect(parseHandoffResponse({ state: 'unavailable', link: listed })).toBeUndefined();
    expect(handoffResponseSchema.safeParse({ state: 'unavailable', link: listed }).success).toBe(
      false,
    );
    const words = Object.assign(['x'], { message: 'Back at 9.' });
    for (const value of [words, undefined, null, 'Back at 9.', 42]) {
      expect(handoffWordsOf(value), String(value)).toEqual({});
    }
  });
});

describe("a link's scheme is the start of its URL (ADR-0056)", () => {
  /** Each holds an allowed scheme, but later in the text. */
  const EMBEDDED = [
    "javascript:alert('https://x')",
    'data:text/html,https://x',
    'javascript:alert(1)//mailto:a',
    'http://evil.example/?https://x',
    "javascript:alert('tel:1')",
    'data:text/html,tel:1',
    'javascript:alert(1)//tel:1',
    'http://evil.example/?tel:1',
    'http://evil.example/?mailto:a',
  ];

  it('refuses a URL that holds an allowed scheme only later, on both sides', () => {
    const event = { type: 'handoff', messageId: 'm1', state: 'unavailable' };
    for (const url of EMBEDDED) {
      const link = { url, label: 'Book' };
      expect(isHandoffLinkUrl(url), url).toBe(false);
      expect(isHandoffLink(link), url).toBe(false);
      expect(parseEvent({ ...event, link }), url).toBeUndefined();
      expect(protocolEventSchema.safeParse({ ...event, link }).success, url).toBe(false);
      expect(parseHandoffResponse({ state: 'unavailable', link }), url).toBeUndefined();
      expect(handoffResponseSchema.safeParse({ state: 'unavailable', link }).success, url).toBe(
        false,
      );
      const page = { messages: [{ ...MESSAGE, handoff: { state: 'unavailable', link } }] };
      expect(parseHistory(page), url).toBeUndefined();
      expect(historyResponseSchema.safeParse(page).success, url).toBe(false);
    }
  });
});
