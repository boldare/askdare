import type { Fixture } from '../chat/fixture-store';
import type { ChatMessage, MessageForm } from '../chat/state';
import type { ChatForm } from '../protocol/forms';
import type { GalleryState } from '../server/embed-page';
import { CHAT_TIMES } from '../times/options';

/** A small landscape, as a stand-in for a visitor's photo (an <img> never runs SVG scripts). */
const PHOTO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><defs><linearGradient id="s" x2="0" y2="1"><stop offset="0" stop-color="#9cc9ff"/><stop offset="1" stop-color="#fde2c4"/></linearGradient></defs><rect width="40" height="40" fill="url(#s)"/><circle cx="29" cy="12" r="5" fill="#fff6d5"/><path d="M0 30l11-11 9 9 6-5 14 12v5H0z" fill="#4f7d6a"/></svg>',
)}`;

const message = (
  id: string,
  role: ChatMessage['role'],
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, text, citations: [], attachments: 0, status: 'done', ...extra });

const conversation: readonly ChatMessage[] = [
  message('u1', 'user', 'What does the Business plan include?'),
  message(
    'a1',
    'assistant',
    [
      'The **Business** plan is built for larger teams:',
      '',
      '- Unlimited users and **1 TB** of storage',
      '- Single sign-on with SAML and an audit log',
      '- Priority support, first reply within 4 business hours',
      '',
      '| Billing | Price per user |',
      '| --- | --- |',
      '| Monthly | €15 |',
      '| Yearly | €12 |',
    ].join('\n'),
    {
      citations: [
        { index: 1, title: 'Brightloop pricing and plans', url: 'https://example.com/pricing' },
        { index: 2, title: 'Brightloop security and privacy', url: 'https://example.com/security' },
      ],
    },
  ),
  message('u2', 'user', 'Can we try it first?'),
  message(
    'a2',
    'assistant',
    'Yes. Every paid plan starts with a **14-day free trial**, and you don’t need a card to start it.',
  ),
];

/** When the gallery's live chat changed, fixed, so the times shown don't move. */
const at = (minute: number): number => Date.UTC(2026, 11, 21, 10, minute);

/** When each message of the live chat's states was written, in minutes after 10:00. */
const WRITTEN: Readonly<Record<string, number>> = {
  u1: 2,
  a1: 2,
  u2: 24,
  a2: 24,
  u3: 29,
  a3: 29,
  p1: 33,
  u4: 35,
  p2: 38,
  u5: 44,
  a5: 44,
};

/** The messages at their fixed times, so a picture never depends on the clock. */
const written = (messages: readonly ChatMessage[]): readonly ChatMessage[] =>
  messages.map((item) => {
    const minute = WRITTEN[item.id];
    return minute === undefined ? item : { ...item, at: at(minute) };
  });

/** Midday on a day of December 2026 (UTC), and some minutes, for the `times` state. */
const midday = (day: number, minute = 0): number => Date.UTC(2026, 11, day, 12, minute);

/** The conversation after the visitor asked for a person, who is now asked or writing. */
const asked = (
  handoff: 'waiting' | 'live' | 'ended' | 'missed',
  notices: ChatMessage['notices'] = [{ state: 'waiting', at: at(30) }],
): readonly ChatMessage[] => [
  ...conversation,
  message('u3', 'user', 'I’d rather talk to someone about the contract.'),
  message('a3', 'assistant', 'Of course. I’ve asked our team to join this chat.', {
    handoff,
    notices,
  }),
];

/** Anna from sales joined after the answer that asked, and wrote twice. */
const chatted = (handoff: 'live' | 'ended'): readonly ChatMessage[] => [
  ...asked(handoff, [
    { state: 'waiting', at: at(30) },
    { state: 'live', at: at(32), name: 'Anna Nowak' },
  ]),
  message('p1', 'assistant', 'Hi, I’m **Anna** from sales. Which plan are you on now?', {
    author: 'person',
    name: 'Anna Nowak',
  }),
  message('u4', 'user', 'The Team plan, for 40 people.'),
  message('p2', 'assistant', 'Thanks! I’ll prepare an offer for 40 seats and send it today.', {
    author: 'person',
    name: 'Anna Nowak',
    ...(handoff === 'ended'
      ? { notices: [{ state: 'ended', at: at(41), name: 'Anna Nowak' }] as const }
      : {}),
  }),
];

const offering: readonly ChatMessage[] = conversation.map((item) =>
  item.id === 'a2'
    ? { ...item, replies: ['Start the free trial', 'Compare the plans', 'Talk to sales'] }
    : item,
);

/** A lead form with every kind of field (ADR-0031). */
const CONTACT: ChatForm = {
  name: 'contact',
  title: 'Get an offer for your team',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'email', type: 'email', label: 'Work email', required: true },
    {
      name: 'size',
      type: 'select',
      label: 'Team size',
      required: false,
      options: [
        { value: 'small', label: '1–20 people' },
        { value: 'medium', label: '21–200 people' },
        { value: 'large', label: 'More than 200' },
      ],
    },
    { name: 'message', type: 'textarea', label: 'Anything else?', required: false },
    {
      name: 'consent',
      type: 'consent',
      label: 'Brightloop may contact me about this request.',
      required: true,
    },
  ],
  submit: 'Get my offer',
};

/** The conversation, with a lead form under the latest answer. */
const withForm = (form: Partial<MessageForm>): readonly ChatMessage[] => [
  ...conversation.slice(0, 2),
  message('u2', 'user', 'Can we get an offer for 40 people?'),
  message('a2', 'assistant', 'Sure. Leave your details and our sales team will send one.', {
    forms: [
      { callId: 'c1', name: 'contact', purpose: 'lead', state: 'open', handle: 'h', ...form },
    ],
  }),
];

/*
 * While nobody is available (ADR-0056): the visitor pressed "Talk to a person" under the latest
 * answer, and the site answered with its own words, a link, or a form for a message.
 */
const AWAY = 'Our team answers on weekdays from 9:00 to 17:00.\nWe’re back on Monday at 9:00.';
const BOOKING = { url: 'https://example.com/book', label: 'Book a call for Monday' };
/** A form that takes a message while nobody is available. */
const LEAVE_MESSAGE: ChatForm = {
  name: 'message',
  title: 'Leave a message',
  fields: [
    { name: 'email', type: 'email', label: 'Work email', required: true },
    { name: 'message', type: 'textarea', label: 'Your message', required: true },
  ],
  submit: 'Send message',
};
const away = (extra: Partial<ChatMessage>): readonly ChatMessage[] =>
  conversation.map((item) => (item.id === 'a2' ? { ...item, ...extra } : item));

/**
 * Nobody joined the live chat in time (ADR-0056, decision 4): the missed line, then the site's
 * offer as an entry of its own.
 */
const missed = (offer: Partial<ChatMessage>): readonly ChatMessage[] => [
  ...asked('missed', [
    { state: 'waiting', at: at(30) },
    { state: 'missed', at: at(40) },
  ]),
  message('o3', 'assistant', '', { handoffMessage: AWAY, handoffLink: BOOKING, ...offer }),
];
const AFTER_MISSED = { hidesButton: false, afterMissed: true } as const;

/** A call to approve under an answer (ADR-0038), in one of its states. */
const card = (
  callId: string,
  summary: string,
  state: NonNullable<ChatMessage['approval']>['state'],
): ChatMessage['approval'] => ({
  callId,
  name: 'book_call',
  summary,
  state,
  ...(state === 'pending' ? { handle: 'h' } : {}),
});

/** Every state a theme has to look right in. */
export const FIXTURES: Readonly<Record<GalleryState, Fixture>> = {
  welcome: { messages: [] },
  conversation: { messages: conversation },
  streaming: {
    messages: [
      ...conversation.slice(0, 2),
      message('u2', 'user', 'How do I move our projects from Trello?'),
      message(
        'a2',
        'assistant',
        'Go to **Settings → Import** and choose Trello. Brightloop brings over',
        {
          status: 'streaming',
        },
      ),
    ],
    busy: true,
  },
  attachments: {
    messages: [
      message('u1', 'user', 'Is this the right screen for exporting?', {
        attachments: 2,
        files: [
          { name: 'screenshot.jpg', kind: 'image', previewUrl: PHOTO },
          { name: 'export-guide.pdf', kind: 'pdf' },
        ],
      }),
      message('a1', 'assistant', '', { status: 'streaming' }),
    ],
    pending: [
      { key: 'p1', name: 'invoice-march.pdf', kind: 'pdf', status: 'ready', handle: 'h' },
      { key: 'p2', name: 'team-photo.jpg', kind: 'image', status: 'uploading', previewUrl: PHOTO },
      { key: 'p3', name: 'notes.svg', status: 'error', error: 'This file type is not supported.' },
    ],
    busy: true,
    activity: 'Searching documents…',
  },
  error: {
    messages: [
      ...conversation.slice(0, 2),
      message('u2', 'user', 'And the Enterprise plan?'),
      message('a2', 'assistant', 'Enterprise adds', { status: 'error' }),
    ],
    error: 'The assistant took too long to respond. Please try again.',
    draft: 'And the Enterprise plan?',
  },
  listening: { messages: conversation.slice(0, 2), dictation: 'recording', elapsed: 7 },
  // One answer rated 👍, and the question after a 👎 on the other.
  feedback: {
    messages: conversation.map((item) =>
      item.role === 'assistant' ? { ...item, feedback: { handle: 'h', key: item.id } } : item,
    ),
    ratings: { a1: 'up', a2: 'down' },
    commenting: 'a2',
  },
  // Options under the latest answer only (ADR-0015), and in one row above the message field.
  replies: { messages: offering },
  'replies-composer': { messages: offering, variants: { replies: 'composer' } },
  // A visitor asked for a person (ADR-0030): the header's button, and the outcome under the answer.
  handoff: {
    messages: [
      ...conversation,
      message('u3', 'user', 'I’d rather talk to someone about the contract.'),
      message('a3', 'assistant', 'Of course. I’ve passed your request on to our team.', {
        handoff: 'sent',
      }),
    ],
    config: { handoff: true },
  },
  // A live chat after a handoff (ADR-0044): waiting for a person, with the message field's hint,
  // then a person writing, with their face and name, and lines where the chat changed.
  'live-waiting': {
    messages: asked('waiting'),
    config: { handoff: true },
  },
  // With the default times (ADR-0058): the live chat's messages, under a separator for their day.
  live: { messages: written(chatted('live')), config: { handoff: true } },
  // The person left: a line says so where it happened, and the bot answers again, with no time.
  'live-ended': {
    messages: written([
      ...chatted('ended'),
      message('u5', 'user', 'Great. Does the offer include onboarding?'),
      message(
        'a5',
        'assistant',
        'Yes. Every Team plan of 25 seats or more comes with a **free onboarding session**.',
      ),
    ]),
    config: { handoff: true },
  },
  // Times on every message (ADR-0058): a separator per day, the visitor's two messages within five
  // minutes under one time, an answer, and a person's reply after the line that they joined.
  times: {
    messages: [
      message('u1', 'user', 'Do you ship to Norway?', { at: midday(20) }),
      message('a1', 'assistant', 'Yes. Orders to Norway arrive in **3 to 5 business days**.', {
        at: midday(20),
      }),
      message('u2', 'user', 'My order hasn’t arrived yet.', { at: midday(21, 1) }),
      message('u3', 'user', 'It’s order 4417.', { at: midday(21, 3) }),
      message('a3', 'assistant', 'I’m sorry about that. I’ve asked our team to join this chat.', {
        at: midday(21, 3),
        handoff: 'live',
        notices: [
          { state: 'waiting', at: midday(21, 4) },
          { state: 'live', at: midday(21, 6), name: 'Anna Nowak' },
        ],
      }),
      message('p1', 'assistant', 'Hi, I’m **Anna**. I’m checking order 4417 now.', {
        at: midday(21, 7),
        author: 'person',
        name: 'Anna Nowak',
      }),
    ],
    config: { handoff: true },
    times: { ...CHAT_TIMES, show: 'all' },
  },
  // Nobody is available (ADR-0056): the site's words in place of the default text, with a link.
  'handoff-message': {
    messages: away({ handoff: 'unavailable', handoffMessage: AWAY }),
    config: { handoff: true },
  },
  'handoff-message-link': {
    messages: away({ handoff: 'unavailable', handoffMessage: AWAY, handoffLink: BOOKING }),
    config: { handoff: true },
  },
  // A form for a message, titled with the site's words, and the link after it.
  'handoff-form-message': {
    messages: away({
      handoff: 'requested',
      handoffMessage: AWAY,
      handoffLink: BOOKING,
      forms: [{ callId: 'c1', name: 'message', purpose: 'message', state: 'open', handle: 'h' }],
    }),
    config: { handoff: true, forms: [LEAVE_MESSAGE] },
  },
  // The default text, with the site's link.
  'handoff-link': {
    messages: away({ handoff: 'unavailable', handoffLink: BOOKING }),
    config: { handoff: true },
  },
  // After a missed chat: a form for a message titled with the site's words, and the link after it.
  'live-missed-form': {
    messages: missed({
      handoff: 'requested',
      forms: [{ callId: 'c3', name: 'message', purpose: 'message', state: 'open', handle: 'h' }],
    }),
    config: { handoff: true, forms: [LEAVE_MESSAGE], handoffUnavailable: AFTER_MISSED },
  },
  // The same for a visitor who left an email with the request: the words and the link, no form.
  'live-missed-message': {
    messages: missed({ handoff: 'unavailable' }),
    config: { handoff: true, handoffUnavailable: AFTER_MISSED },
  },
  // A bot that hides the button while nobody is available: the header has none.
  'handoff-hidden': {
    messages: conversation,
    config: { handoff: true, handoffUnavailable: { hidesButton: true } },
    handoffOffered: false,
  },
  // A lead form under the latest answer (ADR-0031), and the same form refused by the server.
  form: { messages: withForm({}), config: { forms: [CONTACT] } },
  'form-errors': {
    messages: withForm({
      errors: { email: 'error.form.email', consent: 'error.form.required' },
    }),
    config: { forms: [CONTACT] },
  },
  // A call that waits for the visitor's approval under the latest answer (ADR-0038).
  approval: {
    messages: [
      ...conversation.slice(0, 2),
      message('u2', 'user', 'Book us a call on Tuesday at 10:00, ana@example.com.'),
      message('a2', 'assistant', 'I can book that call for you. Please approve it below.', {
        approval: card(
          'c1',
          'Book a 30-minute call on Tuesday at 10:00 for ana@example.com',
          'pending',
        ),
      }),
    ],
  },
  // Each outcome: left to expire, declined, approved, with the answer after the approval.
  'approval-answered': {
    messages: [
      message('a1', 'assistant', '', {
        approval: card('c1', 'Book a call on Monday at 14:00', 'expired'),
      }),
      message('a2', 'assistant', '', {
        approval: card('c2', 'Book a call on Friday at 9:00', 'declined'),
      }),
      message('a3', 'assistant', '', {
        approval: card('c3', 'Book a call on Tuesday at 10:00', 'approved'),
      }),
      message(
        'a4',
        'assistant',
        'Booked: see you on Tuesday. [Add it to your calendar](https://example.com/calendar).',
      ),
    ],
  },
};
