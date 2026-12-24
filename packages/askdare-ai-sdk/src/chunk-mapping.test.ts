import type { ProtocolEvent } from '@boldare/askdare-client';
import { fakeServer, recordedEvents, recordedServer } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { build, collect, send, setup, user } from './test-support';
import type { AskdareUIMessage } from './types';

const M = 'msg-2';
const start: ProtocolEvent[] = [
  { type: 'conversation.created', resumeToken: 'resume-1' },
  { type: 'message.start', messageId: M },
];
const end: ProtocolEvent = { type: 'message.end', messageId: M, reason: 'completed' };
const status = (
  state: 'running' | 'done' | 'error',
  name = 'get_current_time',
  messageId = M,
): ProtocolEvent => ({ type: 'tool.status', messageId, callId: 'call_1', name, state });
const reasoning = (state: 'started' | 'done'): ProtocolEvent => ({
  type: 'reasoning',
  messageId: M,
  state,
});
const text = (delta: string): ProtocolEvent => ({ type: 'text.delta', messageId: M, delta });

/** The chunks and the message of one answer made of these events. */
async function answer(events: readonly ProtocolEvent[]) {
  const { transport } = setup(fakeServer({ answer: () => events }));
  const { chunks, error } = await collect(await send(transport, [user('Hi')]));
  expect(error).toBeUndefined();
  return { chunks, message: await build(chunks) };
}

describe('event sequences beyond the recorded streams', () => {
  it('keeps a card that comes after its call settled, as a bot with output checks sends it', async () => {
    // Output checks hold `tool.ui` and text to the turn's end, while reasoning and status stream.
    const { chunks, message } = await answer([
      ...start,
      reasoning('started'),
      reasoning('done'),
      status('running'),
      status('done'),
      reasoning('started'),
      reasoning('done'),
      // A repeated status never sends the output again, nor takes the card's data away.
      status('done'),
      reasoning('started'),
      reasoning('done'),
      {
        type: 'tool.ui',
        messageId: M,
        callId: 'call_1',
        name: 'get_current_time',
        data: { now: 'ten' },
      },
      status('done'),
      {
        type: 'tool.ui',
        messageId: M,
        callId: 'call_1',
        name: 'get_current_time',
        data: { now: 'six' },
      },
      text('It is ten.'),
      end,
    ]);
    expect(chunks.filter((chunk) => chunk.type === 'tool-output-available')).toEqual([
      { type: 'tool-output-available', toolCallId: 'call_1', output: null },
      { type: 'tool-output-available', toolCallId: 'call_1', output: { now: 'ten' } },
    ]);
    const tools = message.parts.filter((part) => part.type === 'tool-get_current_time');
    expect(tools).toEqual([
      expect.objectContaining({ state: 'output-available', output: { now: 'ten' } }),
    ]);
  });

  it('marks every tool part as run by the server, so useChat never calls onToolCall, one part per call', async () => {
    const { transport } = setup(recordedServer('tool-card'));
    const { chunks } = await collect(await send(transport, [user('Hi')]));
    expect(chunks.filter((chunk) => chunk.type === 'tool-input-available')).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: 'call_1',
        toolName: 'get_current_time',
        input: {},
        providerExecuted: true,
      },
    ]);
    const { message } = await answer([...start, status('running'), status('done'), end]);
    expect(message.parts[1]).toMatchObject({ providerExecuted: true });
  });

  it('ends the open text before reasoning, a handoff, a form and reply options, with an id per part', async () => {
    const { chunks, message } = await answer([
      ...start,
      text('A'),
      reasoning('started'),
      // A second start ends the first reasoning part.
      reasoning('started'),
      reasoning('done'),
      text('B'),
      { type: 'handoff', messageId: M, state: 'requested' },
      text('C'),
      {
        type: 'form',
        messageId: M,
        callId: 'call_f',
        name: 'contact',
        handle: 'form-1',
        purpose: 'lead',
      },
      text('D'),
      { type: 'replies', messageId: M, items: ['Yes', 'No'] },
      end,
    ]);
    expect(
      chunks.filter((chunk) => chunk.type !== 'text-delta').map((chunk) => chunk.type),
    ).toEqual([
      'start',
      'start-step',
      'text-start',
      'text-end',
      'reasoning-start',
      'reasoning-end',
      'reasoning-start',
      'reasoning-end',
      'text-start',
      'text-end',
      'data-askdare-handoff',
      'text-start',
      'text-end',
      'data-askdare-form',
      'text-start',
      'text-end',
      'data-askdare-replies',
      'finish-step',
      'finish',
    ]);
    const ids = chunks.flatMap((chunk) =>
      chunk.type === 'text-start' || chunk.type === 'reasoning-start' ? [chunk.id] : [],
    );
    expect(new Set(ids).size).toBe(6);
    expect(message.parts.map((part) => part.type)).toEqual([
      'step-start',
      'text',
      'reasoning',
      'reasoning',
      'text',
      'data-askdare-handoff',
      'text',
      'data-askdare-form',
      'text',
      'data-askdare-replies',
    ]);
  });

  it('leaves a failed call’s part failed, whatever comes for it after', async () => {
    const { chunks, message } = await answer([
      ...start,
      status('running'),
      status('error'),
      status('error'),
      status('done'),
      { type: 'tool.ui', messageId: M, callId: 'call_1', name: 'get_current_time', data: 1 },
      text('Sorry.'),
      end,
    ]);
    expect(chunks.filter((chunk) => chunk.type.startsWith('tool-output'))).toEqual([
      { type: 'tool-output-error', toolCallId: 'call_1', errorText: 'The tool failed.' },
    ]);
    expect(message.parts[1]).toMatchObject({ state: 'output-error' });
  });

  it('passes on the mark of an answer generated by AI (ADR-0045)', async () => {
    const { message } = await answer([...start, text('Done.'), { ...end, ai: true }]);
    expect(message.metadata).toStrictEqual({ askdare: { reason: 'completed', ai: true } });
  });

  it('gives an answer without a rating handle no feedback in its metadata', async () => {
    const { message } = await answer([...start, text('Done.'), { ...end, reason: 'max_steps' }]);
    expect(message.metadata).toStrictEqual({ askdare: { reason: 'max_steps' } });
  });

  it('keeps one text part across the citations inside it', async () => {
    const { message } = await answer([
      ...start,
      text('Prices are on the page [1]'),
      { type: 'citation', messageId: M, index: 1, title: 'Pricing', url: 'https://example.com/p' },
      text(', and in the guide.'),
      end,
    ]);
    expect(message.parts.map((part) => part.type)).toEqual(['step-start', 'text', 'source-url']);
    expect(message.parts[1]).toMatchObject({
      text: 'Prices are on the page [1], and in the guide.',
    });
  });

  it('ends a text part at a tool part and starts a new one after it', async () => {
    const { message } = await answer([
      ...start,
      text('Let me check. '),
      status('running'),
      status('done'),
      text('It is ten.'),
      end,
    ]);
    expect(message.parts.map((part) => part.type)).toEqual([
      'step-start',
      'text',
      'tool-get_current_time',
      'text',
    ]);
  });

  it('replaces a handoff’s state in its own part', async () => {
    const { message } = await answer([
      ...start,
      { type: 'handoff', messageId: M, state: 'requested' },
      { type: 'handoff', messageId: M, state: 'sent' },
      end,
    ]);
    expect(message.parts.filter((part) => part.type === 'data-askdare-handoff')).toEqual([
      { type: 'data-askdare-handoff', id: `${M}:handoff`, data: { state: 'sent' } },
    ]);
  });

  it('closes open reasoning and settles held tools when the answer ends', async () => {
    const { chunks, message } = await answer([
      ...start,
      reasoning('started'),
      status('running'),
      status('done'),
      end,
    ]);
    expect(chunks.slice(-4).map((chunk) => chunk.type)).toEqual([
      'tool-output-available',
      'reasoning-end',
      'finish-step',
      'finish',
    ]);
    expect(message.parts).toEqual([
      { type: 'step-start' },
      expect.objectContaining({ type: 'reasoning', state: 'done' }),
      expect.objectContaining({
        type: 'tool-get_current_time',
        state: 'output-available',
        output: null,
      }),
    ]);
  });

  it('leaves a declined card’s part as denied, whatever status its call reports after', async () => {
    const answers: (readonly ProtocolEvent[])[] = [
      recordedEvents('approval'),
      [
        { type: 'message.start', messageId: 'msg-4' },
        status('running', 'book_call', 'msg-4'),
        status('done', 'book_call', 'msg-4'),
        status('error', 'book_call', 'msg-4'),
        { type: 'text.delta', messageId: 'msg-4', delta: 'Not booked.' },
        { type: 'message.end', messageId: 'msg-4', reason: 'completed' },
      ],
    ];
    const { transport } = setup(fakeServer({ answer: () => answers.shift() ?? [] }));
    const question = user('Book it [book]');
    const card = await build((await collect(await send(transport, [question]))).chunks);
    const answered: AskdareUIMessage = {
      ...card,
      parts: card.parts.map((part) =>
        part.type === 'tool-book_call' && part.state === 'approval-requested'
          ? {
              ...part,
              state: 'approval-responded',
              approval: { ...part.approval, approved: false },
            }
          : part,
      ),
    };
    const { chunks } = await collect(await send(transport, [question, answered], answered.id));
    expect(chunks.filter((chunk) => chunk.type.startsWith('tool-'))).toEqual([
      { type: 'tool-output-denied', toolCallId: 'call_1' },
    ]);
    const settled = await build(chunks, answered);
    expect(settled.parts.find((part) => part.type === 'tool-book_call')).toMatchObject({
      state: 'output-denied',
    });
  });
});
