import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ProtocolEvent } from './events';
import { decodeEvent as decodeEvent09, SseParser as SseParser09 } from './fixtures/0.9/sse';
import {
  parseEvent as parseEvent09,
  parseHandoffResponse as parseHandoffResponse09,
  parseHistory as parseHistory09,
  parseLive as parseLive09,
} from './fixtures/0.9/validate';
import {
  handoffRequestSchema,
  handoffResponseSchema,
  historyResponseSchema,
  liveResponseSchema,
  protocolEventSchema,
} from './schemas';
import { decodeEvent, encodeEvent, SseParser } from './sse';
import { parseEvent, parseHandoffResponse, parseHistory, parseLive } from './validate';

/*
 * What happens while nobody is available is additive in protocol version 1 (ADR-0056): the
 * `handoff.offer` event, the history's top-level `handoff: { offered }`, the site's `message` and
 * `link` beside a handoff's state (in the `handoff` event, the history and the answers of
 * `POST /handoff` and `POST /live`), and an optional `locale` in `POST /handoff`'s body. A 0.9
 * client, whose validator ./fixtures/0.9 keeps as released, skips the event and drops the fields,
 * and keeps the rest of each value. Today's client reads a 0.9 server's answers as before. So it
 * is with each history message's `at` (ADR-0058), in `POST /history` and `POST /live`.
 */

const WORDS = {
  message: 'We answer on weekdays from 9:00.',
  link: { url: 'https://example.com/book', label: 'Book a call' },
} as const;

const ANSWER = {
  id: 'm1',
  role: 'assistant',
  text: 'Nobody from the team is around right now.',
  citations: [],
  attachments: 0,
} as const;

const FORM = { name: 'note', handle: 'form.handle', purpose: 'message' } as const;

const TURN: readonly ProtocolEvent[] = [
  { type: 'user.ack', messageId: 'u1' },
  { type: 'message.start', messageId: 'm1' },
  { type: 'handoff', messageId: 'm1', state: 'requested' },
  { type: 'handoff', messageId: 'm1', state: 'requested', ...WORDS },
  { type: 'form', messageId: 'm1', callId: 'call_1', ...FORM },
  { type: 'text.delta', messageId: 'm1', delta: ANSWER.text },
  { type: 'handoff.offer', messageId: 'm1', offered: false },
  { type: 'message.end', messageId: 'm1', reason: 'completed' },
];

/** What a 0.9 client keeps of an event: the event without the site's words. */
const without = (event: ProtocolEvent): ProtocolEvent => {
  if (event.type !== 'handoff') return event;
  const { message: _message, link: _link, ...rest } = event;
  return rest;
};

describe('the 0.10 server', () => {
  it('sends the offer, the words and the locale within the protocol', () => {
    for (const event of TURN) expect(protocolEventSchema.parse(event)).toEqual(event);
    for (const event of TURN) expect(parseEvent(event)).toEqual(event);
    const page = {
      messages: [{ ...ANSWER, handoff: { state: 'unavailable', ...WORDS } }],
      handoff: { offered: false },
    };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(page);
    const answer = { state: 'requested', form: FORM, ...WORDS };
    expect(handoffResponseSchema.parse(answer)).toEqual(answer);
    expect(parseHandoffResponse(answer)).toEqual(answer);
    const live = { state: 'missed', messages: [], ...WORDS };
    expect(liveResponseSchema.parse(live)).toEqual(live);
    expect(parseLive(live)).toEqual(live);
    const body = { botId: 'support', resumeToken: 'r.t', locale: 'pl' };
    expect(handoffRequestSchema.parse(body)).toEqual(body);
  });
});

describe('a 0.9 client', () => {
  it('skips handoff.offer and reads the handoff events without the words', () => {
    const wire = TURN.map((event, index) => encodeEvent(event, index + 1)).join(': ping\n\n');
    const parser = new SseParser09();
    const raw = [wire.slice(0, 97), wire.slice(97)].flatMap((chunk) => parser.push(chunk));
    expect(raw).toHaveLength(TURN.length);
    for (const [index, result] of raw.map(decodeEvent09).entries()) {
      const event = TURN[index];
      if (!event) throw new Error('missing event');
      if (event.type === 'handoff.offer') {
        expect(result).toEqual({ ok: false, reason: 'unknown_type', type: 'handoff.offer' });
      } else {
        expect(result).toEqual({ ok: true, event: without(event) });
      }
    }
    expect(
      parseEvent09({ type: 'handoff', messageId: 'm1', state: 'unavailable', ...WORDS }),
    ).toEqual({ type: 'handoff', messageId: 'm1', state: 'unavailable' });
  });

  it("drops the history's words and offer, and keeps the rest of the page", () => {
    const question = {
      id: 'u1',
      role: 'user',
      text: 'A person, please.',
      citations: [],
      attachments: 0,
    };
    const forms = [{ callId: 'hv_1', ...FORM, state: 'open' }];
    const page = {
      messages: [question, { ...ANSWER, handoff: { state: 'requested', ...WORDS }, forms }],
      before: 'cursor',
      handoff: { offered: false },
    };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory09(page)).toEqual({
      messages: [question, { ...ANSWER, handoff: { state: 'requested' }, forms }],
      before: 'cursor',
    });
  });

  it('reads the offer after a missed chat as an answer with a handoff and a form (decision 4)', () => {
    const asked = {
      ...ANSWER,
      handoff: { state: 'missed' },
      notices: [
        { state: 'waiting', at: 1 },
        { state: 'missed', at: 2 },
      ],
    };
    const forms = [{ callId: `hm_${'a'.repeat(32)}`, ...FORM, state: 'open' }];
    const entry = {
      id: 'itm_offer',
      role: 'assistant',
      text: '',
      citations: [],
      attachments: 0,
      handoff: { state: 'requested', ...WORDS },
      forms,
    };
    const page = { messages: [asked, entry], handoff: { offered: false } };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(page);
    expect(parseHistory09(page)).toEqual({
      messages: [asked, { ...entry, handoff: { state: 'requested' } }],
    });
    const unavailable = { ...entry, handoff: { state: 'unavailable', ...WORDS } };
    const { forms: _forms, ...bare } = unavailable;
    expect(parseHistory09({ messages: [asked, bare] })).toEqual({
      messages: [asked, { ...bare, handoff: { state: 'unavailable' } }],
    });
  });

  it('sends POST /handoff without a locale, which the 0.10 server takes', () => {
    const body = { botId: 'support', resumeToken: 'r.t' };
    expect(handoffRequestSchema.parse(body)).toEqual(body);
  });

  it('reads the answers of POST /handoff and POST /live that carry the words as before', () => {
    expect(parseHandoffResponse09({ state: 'unavailable', ...WORDS })).toEqual({
      state: 'unavailable',
    });
    expect(parseHandoffResponse09({ state: 'requested', form: FORM, ...WORDS })).toEqual({
      state: 'requested',
      form: FORM,
    });
    expect(parseLive09({ state: 'missed', messages: [], after: 'c1', ...WORDS })).toEqual({
      state: 'missed',
      messages: [],
      after: 'c1',
    });
  });
});

describe('message times (ADR-0058)', () => {
  const AT = Date.UTC(2026, 11, 31, 14, 5);
  const question = {
    id: 'u1',
    role: 'user',
    text: 'A person, please.',
    citations: [],
    attachments: 0,
    at: AT,
  } as const;
  const answer = { ...ANSWER, at: AT + 1000 } as const;
  const person = {
    id: 'p1',
    role: 'assistant',
    text: 'Anna here. How can I help?',
    citations: [],
    attachments: 0,
    author: 'person',
    name: 'Anna',
    at: AT + 60_000,
  } as const;
  const timeless = <T extends { readonly at: number }>({ at: _at, ...message }: T) => message;

  it('today’s client keeps at on a visitor’s message, an answer and a person’s message', () => {
    const page = { messages: [question, answer, person] };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(page);
    const live = { state: 'live', messages: [person], after: 'c1' };
    expect(liveResponseSchema.parse(live)).toEqual(live);
    expect(parseLive(live)).toEqual(live);
  });

  it('a 0.9 client drops only at', () => {
    expect(parseHistory09({ messages: [question, answer, person] })).toEqual({
      messages: [timeless(question), timeless(answer), timeless(person)],
    });
    expect(parseLive09({ state: 'live', messages: [person], after: 'c1' })).toEqual({
      state: 'live',
      messages: [timeless(person)],
      after: 'c1',
    });
  });

  it.each([0, -1, 1.5, '1', 8.64e15 + 1])(
    'the schema and the validator refuse an at of %j',
    (at) => {
      for (const message of [question, answer, person]) {
        const page = { messages: [{ ...message, at }] };
        expect(historyResponseSchema.safeParse(page).success).toBe(false);
        expect(parseHistory(page)).toBeUndefined();
      }
      const live = { state: 'live', messages: [{ ...person, at }] };
      expect(liveResponseSchema.safeParse(live).success).toBe(false);
      expect(parseLive(live)).toBeUndefined();
    },
  );

  it('both take the latest instant a Date holds, and no later one in a notice', () => {
    const notice = (at: number) => ({
      messages: [{ ...answer, at: 8.64e15, notices: [{ state: 'live', at }] }],
    });
    expect(historyResponseSchema.safeParse(notice(8.64e15)).success).toBe(true);
    expect(parseHistory(notice(8.64e15))).toEqual(notice(8.64e15));
    expect(historyResponseSchema.safeParse(notice(8.64e15 + 1)).success).toBe(false);
    expect(parseHistory(notice(8.64e15 + 1))).toBeUndefined();
  });

  it('today’s client reads a 0.9 server’s messages, which have no time, as before', () => {
    const page = { messages: [timeless(question), timeless(answer), timeless(person)] };
    expect(parseHistory(page)).toEqual(page);
    const live = { state: 'live', messages: [timeless(person)] };
    expect(parseLive(live)).toEqual(live);
  });
});

describe('today’s client on a 0.9 server', () => {
  it('reads its turns, answers and history as before', () => {
    const turn: readonly ProtocolEvent[] = [
      { type: 'user.ack', messageId: 'u1' },
      { type: 'message.start', messageId: 'm1' },
      { type: 'handoff', messageId: 'm1', state: 'requested' },
      { type: 'form', messageId: 'm1', callId: 'call_1', ...FORM },
      { type: 'message.end', messageId: 'm1', reason: 'completed' },
    ];
    const parser = new SseParser();
    const raw = parser.push(turn.map((event, index) => encodeEvent(event, index + 1)).join(''));
    expect(raw.map(decodeEvent)).toEqual(turn.map((event) => ({ ok: true, event })));
    const page = { messages: [{ ...ANSWER, handoff: { state: 'unavailable' } }] };
    expect(parseHistory(page)).toEqual(page);
    expect(parseHandoffResponse({ state: 'unavailable' })).toEqual({ state: 'unavailable' });
    expect(parseHandoffResponse({ state: 'requested', form: FORM })).toEqual({
      state: 'requested',
      form: FORM,
    });
    expect(parseLive({ state: 'ended', messages: [] })).toEqual({ state: 'ended', messages: [] });
    // A 0.9 server reads POST /handoff with this schema, as released in 0.9.1. It isn't strict, so
    // it drops the locale that today's client sends.
    const handoffRequest09 = z.object({
      botId: z.string().max(64),
      resumeToken: z.string().min(1).max(4096),
    });
    expect(handoffRequest09.parse({ botId: 'support', resumeToken: 'r.t', locale: 'pl' })).toEqual({
      botId: 'support',
      resumeToken: 'r.t',
    });
  });
});
