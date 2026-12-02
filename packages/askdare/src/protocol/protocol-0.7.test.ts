import { describe, expect, it } from 'vitest';
import type { ProtocolEvent } from './events';
import { decodeEvent as decodeEvent07, SseParser as SseParser07 } from './fixtures/0.7/sse';
import { parseHistory as parseHistory07 } from './fixtures/0.7/validate';
import { historyResponseSchema, protocolEventSchema } from './schemas';
import { encodeEvent } from './sse';
import { parseEvent, parseHistory } from './validate';

/*
 * Approving a call is additive in protocol version 1 (ADR-0038): a 0.7 client, whose validator
 * ./fixtures/0.7 keeps as released, reads a stream and a history that carry a card and sees
 * everything else as before; and today's client reads a 0.7 server's, which never has one.
 */

const TURN: readonly ProtocolEvent[] = [
  { type: 'user.ack', messageId: 'u1' },
  { type: 'message.start', messageId: 'm1' },
  { type: 'text.delta', messageId: 'm1', delta: 'Please approve it below.' },
  {
    type: 'tool.approval',
    messageId: 'm1',
    callId: 'call_1',
    name: 'book_call',
    summary: 'Book a call on Tuesday at 10:00',
    handle: 'a.p.p',
  },
  { type: 'message.end', messageId: 'm1', reason: 'completed' },
];

const ANSWER = {
  id: 'm1',
  role: 'assistant',
  text: 'Please approve it below.',
  citations: [],
  attachments: 0,
} as const;

describe('a 0.7 client', () => {
  it('reads a stream with a card, skipping only the card', () => {
    for (const event of TURN) expect(protocolEventSchema.parse(event)).toEqual(event);
    const wire = TURN.map((event, index) => encodeEvent(event, index + 1)).join(': ping\n\n');
    const parser = new SseParser07();
    const raw = [wire.slice(0, 97), wire.slice(97)].flatMap((chunk) => parser.push(chunk));
    expect(raw).toHaveLength(TURN.length);
    for (const [index, result] of raw.map(decodeEvent07).entries()) {
      const event = TURN[index];
      if (event?.type === 'tool.approval') {
        expect(result).toEqual({ ok: false, reason: 'unknown_type', type: 'tool.approval' });
      } else {
        expect(result).toEqual({ ok: true, event });
      }
    }
    expect(raw.map((event) => event.id)).toEqual(TURN.map((_, index) => `${index + 1}`));
  });

  it('reads a history with a card, without it', () => {
    const page = {
      messages: [
        {
          ...ANSWER,
          approval: {
            callId: 'call_1',
            name: 'book_call',
            summary: 'Book a call on Tuesday at 10:00',
            state: 'pending',
            handle: 'a.p.p',
          },
        },
      ],
    };
    expect(historyResponseSchema.parse(page)).toEqual(page);
    expect(parseHistory07(page)).toEqual({ messages: [ANSWER] });
  });
});

describe('today’s client on a 0.7 server', () => {
  it('reads its turns and history as before', () => {
    for (const event of TURN.filter((each) => each.type !== 'tool.approval')) {
      expect(parseEvent(event)).toEqual(event);
    }
    expect(parseHistory({ messages: [ANSWER] })).toEqual({ messages: [ANSWER] });
  });
});
