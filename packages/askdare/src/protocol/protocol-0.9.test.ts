import { describe, expect, it } from 'vitest';
import type { ProtocolEvent } from './events';
import { decodeEvent as decodeEvent08, SseParser as SseParser08 } from './fixtures/0.8/sse';
import {
  parseEvent as parseEvent08,
  parseFormResponse as parseFormResponse08,
  parseHandoffResponse as parseHandoffResponse08,
  parseHistory as parseHistory08,
} from './fixtures/0.8/validate';
import type { HandoffState } from './handoff';
import {
  formResponseSchema,
  handoffResponseSchema,
  historyResponseSchema,
  liveRequestSchema,
  liveResponseSchema,
  protocolEventSchema,
} from './schemas';
import { encodeEvent } from './sse';
import { parseEvent, parseFormResponse, parseHandoffResponse, parseHistory } from './validate';

/*
 * Live chat after a handoff is additive in protocol version 1 (ADR-0044, decision 6): four handoff
 * states, a person's messages in the history (`author`, `name`, `avatar`), the lines of a live
 * chat's changes after a message (`notices`), `POST /live`, and the error code
 * `live_chat`. A 0.8 client, whose validator ./fixtures/0.8 keeps as released, is pinned here as it
 * really behaves: it drops what it doesn't know, and a history page with a new state is refused
 * whole (docs/protocol.md says so). Today's client reads a 0.8 server's answers as before.
 */

const LIVE_STATES: readonly HandoffState[] = ['waiting', 'live', 'ended', 'missed'];

const ANSWER = {
  id: 'm1',
  role: 'assistant',
  text: 'Someone from the team will join you here.',
  citations: [],
  attachments: 0,
} as const;

const PERSON = {
  id: 'item_2',
  role: 'assistant',
  text: 'Hi, I am **Anna** from the team.',
  citations: [],
  attachments: 0,
  author: 'person',
  name: 'Anna',
} as const;

const TURN: readonly ProtocolEvent[] = [
  { type: 'user.ack', messageId: 'u1' },
  { type: 'message.start', messageId: 'm1' },
  { type: 'text.delta', messageId: 'm1', delta: ANSWER.text },
  { type: 'handoff', messageId: 'm1', state: 'waiting' },
  { type: 'message.end', messageId: 'm1', reason: 'completed' },
];

describe('the 0.9 server', () => {
  it('sends the live states in the handoff event, the answers and the history', () => {
    for (const state of LIVE_STATES) {
      const event: ProtocolEvent = { type: 'handoff', messageId: 'm1', state };
      expect(protocolEventSchema.parse(event)).toEqual(event);
      expect(parseEvent(event)).toEqual(event);
      expect(handoffResponseSchema.parse({ state })).toEqual({ state });
      expect(parseHandoffResponse({ state })).toEqual({ state });
      expect(formResponseSchema.parse({ state: 'sent', handoff: state })).toEqual({
        state: 'sent',
        handoff: state,
      });
      expect(parseFormResponse({ state: 'sent', handoff: state })).toEqual({
        state: 'sent',
        handoff: state,
      });
      const page = { messages: [{ ...ANSWER, handoff: { state } }] };
      expect(historyResponseSchema.parse(page)).toEqual(page);
      expect(parseHistory(page)).toEqual(page);
    }
  });

  it("sends a person's message in the history as plain text, nothing of an answer's", () => {
    const page = { messages: [{ ...ANSWER, handoff: { state: 'live' } }, PERSON] };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    const { name: _name, ...unnamed } = PERSON;
    expect(historyResponseSchema.parse({ messages: [unnamed] })).toEqual({ messages: [unnamed] });
    const refused = [
      { ...PERSON, role: 'user' },
      { ...PERSON, citations: [{ index: 1, title: 'Source' }] },
      { ...PERSON, feedback: { handle: 'h', key: '0123456789abcdef' } },
      { ...PERSON, replies: ['Yes'] },
      { ...PERSON, handoff: { state: 'live' } },
      { ...PERSON, author: 'bot' },
      { ...PERSON, name: '' },
      { ...PERSON, name: 'x'.repeat(65) },
      { ...PERSON, name: 'Anna\nKowalska' },
      { ...PERSON, name: ' Anna' },
      { ...ANSWER, name: 'Anna' },
    ];
    for (const message of refused) {
      expect(historyResponseSchema.safeParse({ messages: [message] }).success, message.text).toBe(
        false,
      );
    }
  });

  it("sends what happened in a live chat after a message, and a person's picture", () => {
    const AVATAR = 'https://avatars.slack-edge.com/2026-12-01/1_ab-c_72.png';
    const page = {
      messages: [
        { ...ANSWER, handoff: { state: 'ended' }, notices: [{ state: 'waiting', at: 1 }] },
        { ...PERSON, avatar: AVATAR, notices: [{ state: 'ended', at: 3, name: 'Anna' }] },
        {
          id: 'u2',
          role: 'user',
          text: 'Thanks',
          citations: [],
          attachments: 0,
          notices: [
            { state: 'live', at: 2, name: 'Anna' },
            { state: 'missed', at: 4 },
          ],
        },
      ],
    };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory(page)).toEqual(page);
    const live = { state: 'live', messages: [{ ...PERSON, avatar: AVATAR }] };
    expect(liveResponseSchema.parse(live)).toEqual(live);
    const refused = [
      { ...PERSON, avatar: 'http://avatars.slack-edge.com/a.png' },
      { ...PERSON, avatar: 'https://avatars.slack-edge.com/a b.png' },
      { ...PERSON, avatar: 'javascript:alert(1)' },
      { ...PERSON, avatar: `https://a.example.com/${'x'.repeat(500)}` },
      { ...ANSWER, avatar: AVATAR },
      { ...ANSWER, notices: [] },
      { ...ANSWER, notices: [{ state: 'sent', at: 1 }] },
      { ...ANSWER, notices: [{ state: 'live', at: -1 }] },
      { ...ANSWER, notices: [{ state: 'live', at: 1.5 }] },
      { ...ANSWER, notices: [{ state: 'live', at: 1, name: 'Anna\nK' }] },
      { ...ANSWER, notices: Array.from({ length: 9 }, (_, at) => ({ state: 'ended', at })) },
    ];
    for (const message of refused) {
      const label = JSON.stringify(message).slice(-80);
      expect(historyResponseSchema.safeParse({ messages: [message] }).success, label).toBe(false);
      expect(parseHistory({ messages: [message] }), label).toBeUndefined();
    }
  });

  it('answers POST /live with the state, the person’s messages and a cursor', () => {
    expect(
      liveRequestSchema.parse({ botId: 'support', resumeToken: 'r.e.s', after: 'item_1' }),
    ).toEqual({ botId: 'support', resumeToken: 'r.e.s', after: 'item_1' });
    expect(liveRequestSchema.parse({ botId: 'support', resumeToken: 'r', text: 'Hi' })).toEqual({
      botId: 'support',
      resumeToken: 'r',
      text: 'Hi',
    });
    expect(
      liveRequestSchema.safeParse({ botId: 'support', resumeToken: 'r', locale: 'x y' }).success,
    ).toBe(false);
    expect(
      liveRequestSchema.safeParse({ botId: 'support', resumeToken: 'r', after: '' }).success,
    ).toBe(false);
    const answer = { state: 'live', messages: [PERSON], after: 'item_2' };
    expect(liveResponseSchema.parse(answer)).toEqual(answer);
    expect(liveResponseSchema.parse({ state: 'ended', messages: [] })).toEqual({
      state: 'ended',
      messages: [],
    });
    // Only a person's messages: never an answer of the bot, nor a visitor's.
    expect(liveResponseSchema.safeParse({ state: 'live', messages: [ANSWER] }).success).toBe(false);
    expect(
      liveResponseSchema.safeParse({ state: 'live', messages: [{ ...PERSON, role: 'user' }] })
        .success,
    ).toBe(false);
  });

  it('refuses a message while a person is asked or writing with live_chat', () => {
    const event: ProtocolEvent = {
      type: 'error',
      code: 'live_chat',
      message: 'A person from the team is handling this chat. Your message goes to them.',
    };
    expect(protocolEventSchema.parse(event)).toEqual(event);
    expect(parseEvent(event)).toEqual(event);
  });
});

describe('a 0.8 client', () => {
  it('reads a stream with a live state, dropping only the handoff event', () => {
    for (const event of TURN) expect(protocolEventSchema.parse(event)).toEqual(event);
    const wire = TURN.map((event, index) => encodeEvent(event, index + 1)).join(': ping\n\n');
    const parser = new SseParser08();
    const raw = [wire.slice(0, 101), wire.slice(101)].flatMap((chunk) => parser.push(chunk));
    expect(raw).toHaveLength(TURN.length);
    for (const [index, result] of raw.map(decodeEvent08).entries()) {
      const event = TURN[index];
      if (event?.type === 'handoff') {
        expect(result).toMatchObject({ ok: false, type: 'handoff' });
      } else {
        expect(result).toEqual({ ok: true, event });
      }
    }
  });

  it('reads a person’s message as an answer, without its author or name', () => {
    const page = { messages: [{ ...ANSWER, handoff: { state: 'sent' } }, PERSON] };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    const { author: _author, name: _name, ...asAnswer } = PERSON;
    expect(parseHistory08(page)).toEqual({
      messages: [{ ...ANSWER, handoff: { state: 'sent' } }, asAnswer],
    });
  });

  it("reads a history page without a live chat's lines and a person's picture", () => {
    const page = {
      messages: [
        { ...ANSWER, handoff: { state: 'sent' }, notices: [{ state: 'waiting', at: 1 }] },
        { ...PERSON, avatar: 'https://avatars.slack-edge.com/a.png' },
      ],
    };
    const { author: _author, name: _name, ...asAnswer } = PERSON;
    expect(parseHistory08(page)).toEqual({
      messages: [{ ...ANSWER, handoff: { state: 'sent' } }, asAnswer],
    });
  });

  it('refuses a whole history page, the answers and the error code it does not know', () => {
    // ADR-0044 expected an unknown state to show as nothing; the 0.8 validator refuses the
    // value that carries it, and its chat then shows an empty history (docs/protocol.md).
    for (const state of LIVE_STATES) {
      expect(parseHistory08({ messages: [{ ...ANSWER, handoff: { state } }] })).toBeUndefined();
      expect(parseHandoffResponse08({ state })).toBeUndefined();
      expect(parseFormResponse08({ state: 'sent', handoff: state })).toBeUndefined();
      expect(parseEvent08({ type: 'handoff', messageId: 'm1', state })).toBeUndefined();
    }
    expect(
      parseEvent08({
        type: 'error',
        code: 'live_chat',
        message: 'A person is handling this chat.',
      }),
    ).toBeUndefined();
  });
});

describe('today’s client on a 0.8 server', () => {
  it('reads its turns, answers and history as before', () => {
    for (const event of TURN.filter((each) => each.type !== 'handoff')) {
      expect(parseEvent(event)).toEqual(event);
    }
    const page = { messages: [{ ...ANSWER, handoff: { state: 'sent' } }] };
    expect(parseHistory(page)).toEqual(page);
    expect(parseHandoffResponse({ state: 'sent' })).toEqual({ state: 'sent' });
    expect(parseFormResponse({ state: 'sent', handoff: 'saved' })).toEqual({
      state: 'sent',
      handoff: 'saved',
    });
  });
});
