import { type BaseEvent, EventType } from '@ag-ui/client';
import {
  ERROR_CODES,
  MESSAGE_END_REASONS,
  PROTOCOL_EVENT_TYPES,
  type ProtocolEvent,
} from '@boldare/askdare-client';
import {
  endStream,
  errorStream,
  fakeServer,
  RECORDED_STREAMS,
  recordedEvents,
  recordedServer,
  recordedStream,
  streamResponse,
} from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { MAPPED_EVENT_TYPES } from './mapped-events';
import { type Ran, say, setup, types } from './test-support';

/** The run a recorded stream answers with, and the messages it leaves on the agent. */
async function answer(name: string) {
  const { agent } = setup(recordedServer(name));
  const ran = await say(agent, 'Hi', 'user-1');
  return { ...ran, messages: agent.messages, agent };
}

const of = (ran: Ran, type: EventType): BaseEvent[] =>
  ran.events.filter((event) => event.type === type);

const customs = (ran: Ran): unknown[] =>
  of(ran, EventType.CUSTOM).map((event) => ({ name: event['name'], value: event['value'] }));

const SCHEMA = {
  type: 'object',
  properties: { approved: { type: 'boolean' } },
  required: ['approved'],
};

describe('the AG-UI table (ADR-0043, decision 4)', () => {
  it('runs every recorded stream through runAgent, whose verifier accepts each sequence', async () => {
    expect(RECORDED_STREAMS).toHaveLength(30);
    for (const name of RECORDED_STREAMS) {
      const ran = await answer(name);
      expect(ran.error, name).toBeUndefined();
      expect(ran.events[0], name).toMatchObject({
        type: EventType.RUN_STARTED,
        threadId: 'thread-1',
      });
      expect([EventType.RUN_FINISHED, EventType.RUN_ERROR], name).toContain(
        ran.events.at(-1)?.type,
      );
    }
  });

  it('text: one assistant message with askdare’s ID, and the reason and rating handle in RUN_FINISHED.result', async () => {
    const text = await answer('text');
    expect(types(text.events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      ...Array(8).fill('TEXT_MESSAGE_CONTENT'),
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
    ]);
    expect(text.events[1]).toMatchObject({ messageId: 'msg-2', role: 'assistant' });
    expect(text.messages).toEqual([
      { id: 'user-1', role: 'user', content: 'Hi' },
      {
        id: 'msg-2',
        role: 'assistant',
        content: 'You said: Hello from the recorder (in conv_1)',
      },
    ]);
    const feedback = { handle: 'feedback-1', key: '1e2ebba68024db823b9becd6b89251b0' };
    expect(text.events.at(-1)).toEqual({
      type: EventType.RUN_FINISHED,
      threadId: 'thread-1',
      runId: text.events[0]?.['runId'],
      result: { reason: 'completed', ai: true, feedback },
    });
    expect(text.result).toEqual({ reason: 'completed', ai: true, feedback });
  });

  it('reasoning: REASONING_START and REASONING_END without content, ended before the text', async () => {
    const reasoning = await answer('reasoning');
    expect(types(reasoning.events).slice(0, 4)).toEqual([
      'RUN_STARTED',
      'REASONING_START',
      'REASONING_END',
      'TEXT_MESSAGE_START',
    ]);
    expect(reasoning.events[1]).toEqual({
      type: EventType.REASONING_START,
      messageId: 'msg-2:reasoning-1',
    });
    expect(types(reasoning.events).some((type) => type.startsWith('REASONING_MESSAGE'))).toBe(
      false,
    );
  });

  it('closes an open reasoning span and text before RUN_FINISHED', async () => {
    const events: ProtocolEvent[] = [
      { type: 'message.start', messageId: 'msg-2' },
      { type: 'text.delta', messageId: 'msg-2', delta: 'Thinking' },
      { type: 'reasoning', messageId: 'msg-2', state: 'started' },
      { type: 'message.end', messageId: 'msg-2', reason: 'max_output_tokens' },
    ];
    const { agent } = setup(fakeServer({ answer: () => events }));
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.error).toBeUndefined();
    expect(types(ran.events)).toEqual([
      'RUN_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'REASONING_START',
      'REASONING_END',
      'RUN_FINISHED',
    ]);
  });

  it('citations: CUSTOM askdare.citation with and without a URL, inside the open text', async () => {
    const citations = await answer('citations');
    expect(customs(citations)).toEqual([
      {
        name: 'askdare.citation',
        value: {
          messageId: 'msg-2',
          index: 1,
          title: 'Brightloop pricing',
          url: 'https://example.com/pricing',
        },
      },
      {
        name: 'askdare.citation',
        value: { messageId: 'msg-2', index: 2, title: 'plans-guide.md' },
      },
    ]);
    expect(of(citations, EventType.TEXT_MESSAGE_START)).toHaveLength(1);
    expect(citations.messages[1]?.content).toContain('[1]');
  });

  it('a tool card: the call without arguments, then its result once the step settles', async () => {
    const card = await answer('tool-card');
    expect(types(card.events).slice(0, 5)).toEqual([
      'RUN_STARTED',
      'TOOL_CALL_START',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'TEXT_MESSAGE_START',
    ]);
    expect(card.events[1]).toEqual({
      type: EventType.TOOL_CALL_START,
      toolCallId: 'call_1',
      toolCallName: 'get_current_time',
      parentMessageId: 'msg-2',
    });
    expect(of(card, EventType.TOOL_CALL_ARGS)).toEqual([]);
    expect(card.messages.slice(1)).toEqual([
      {
        id: 'msg-2',
        role: 'assistant',
        content: 'You said: What time is it in Warsaw? [card] (in conv_3)',
        toolCalls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_current_time', arguments: '' },
          },
        ],
      },
      {
        id: 'call_1:result',
        role: 'tool',
        toolCallId: 'call_1',
        content: JSON.stringify({
          timeZone: 'Europe/Warsaw',
          now: 'Tuesday, 22 December 2026 at 20:44:09 CET',
        }),
      },
    ]);
  });

  it('a status-only tool settles with null, and a failed tool with {"status":"error"}', async () => {
    const status = await answer('tool-status');
    expect(of(status, EventType.TOOL_CALL_RESULT)).toEqual([
      expect.objectContaining({ toolCallId: 'fs_1', messageId: 'fs_1:result', content: 'null' }),
    ]);
    const failed = await answer('tool-error');
    expect(of(failed, EventType.TOOL_CALL_RESULT)).toEqual([
      expect.objectContaining({ toolCallId: 'call_1', content: '{"status":"error"}' }),
    ]);
    expect(failed.messages.at(-1)).toMatchObject({ role: 'tool', content: '{"status":"error"}' });
  });

  it('replies, handoff and form: CUSTOM events with the protocol event’s fields, after the text', async () => {
    const replies = await answer('replies');
    expect(customs(replies)).toEqual([
      {
        name: 'askdare.replies',
        value: { messageId: 'msg-2', items: ['**Show** prices', 'Talk to a person'] },
      },
    ]);
    expect(types(replies.events).slice(-3)).toEqual(['TEXT_MESSAGE_END', 'CUSTOM', 'RUN_FINISHED']);
    const handoff = await answer('handoff');
    expect(customs(handoff)).toEqual([
      { name: 'askdare.handoff', value: { messageId: 'msg-2', state: 'requested' } },
      {
        name: 'askdare.form',
        value: {
          messageId: 'msg-2',
          callId: 'call_1',
          name: 'handoff',
          handle: 'form-1',
          purpose: 'handoff',
        },
      },
    ]);
    const form = await answer('form');
    expect(customs(form)).toEqual([
      {
        name: 'askdare.form',
        value: {
          messageId: 'msg-2',
          callId: 'call_1',
          name: 'contact',
          handle: 'form-1',
          purpose: 'lead',
        },
      },
    ]);
    expect(types(form.events).slice(-3)).toEqual(['TEXT_MESSAGE_END', 'CUSTOM', 'RUN_FINISHED']);
  });

  it('an approval card: a tool call without a result, and RUN_FINISHED with the interrupt', async () => {
    const before = Date.now();
    const approval = await answer('approval');
    expect(types(approval.events).slice(-4)).toEqual([
      'TEXT_MESSAGE_END',
      'TOOL_CALL_START',
      'TOOL_CALL_END',
      'RUN_FINISHED',
    ]);
    expect(of(approval, EventType.TOOL_CALL_RESULT)).toEqual([]);
    const finished = approval.events.at(-1);
    expect(finished).toMatchObject({
      result: { reason: 'completed' },
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: 'approval-1',
            reason: 'tool_call',
            toolCallId: 'call_1',
            message: 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com',
            responseSchema: SCHEMA,
          },
        ],
      },
    });
    const expiresAt = Date.parse(approval.agent.pendingInterrupts[0]?.expiresAt ?? '');
    expect(expiresAt - before).toBeGreaterThanOrEqual(10 * 60_000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(approval.agent.pendingInterrupts).toHaveLength(1);
  });

  it('every message.end reason in RUN_FINISHED.result', async () => {
    for (const reason of MESSAGE_END_REASONS) {
      const ran = await answer(endStream(reason));
      expect(ran.events.at(-1), reason).toMatchObject({
        type: EventType.RUN_FINISHED,
        result: { reason },
      });
    }
  });

  it('every error code as RUN_ERROR, with the text to show and metadata.askdare', async () => {
    for (const code of ERROR_CODES) {
      const ran = await answer(errorStream(code));
      const error = recordedEvents(errorStream(code)).find((event) => event.type === 'error');
      if (error?.type !== 'error') throw new Error(`${code}: no error event`);
      expect(ran.events.at(-1), code).toEqual({
        type: EventType.RUN_ERROR,
        code,
        message: error.message,
        metadata: {
          askdare: {
            ...(error.key ? { key: error.key } : {}),
            ...(error.params ? { params: error.params } : {}),
            ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
          },
        },
      });
    }
    const limited = await answer(errorStream('rate_limited'));
    expect(limited.events.at(-1)).toMatchObject({
      metadata: { askdare: { key: 'error.rate_limited', retryAfterMs: 30_000 } },
    });
    // AG-UI keeps the run's messages, and a later run goes on.
    expect(limited.agent.messages).toEqual([{ id: 'user-1', role: 'user', content: 'Hi' }]);
  });

  it('live_chat: a JSON 409 before any stream, as the server refuses a message while a person is asked or writing', async () => {
    const { agent } = setup(
      fakeServer({
        answer: () =>
          Response.json(
            {
              error: {
                code: 'live_chat',
                message: 'A person from the team is handling this chat. Your message goes to them.',
              },
            },
            { status: 409 },
          ),
      }),
    );
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.events.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      code: 'live_chat',
      message: 'A person from the team is handling this chat. Your message goes to them.',
    });
    // In the rarer race, the stream's only event (askdare-client's error-live-chat.sse).
    expect(recordedEvents(errorStream('live_chat'))).toEqual([
      {
        type: 'error',
        code: 'live_chat',
        message: 'A person from the team is handling this chat. Your message goes to them.',
      },
    ]);
  });

  it('shows an error in the visitor’s language when the bot has a text for its key', async () => {
    const { agent } = setup(recordedServer(errorStream('rate_limited')), {
      widget: {
        ...(await import('@boldare/askdare-client/testing')).testConfig().widget,
        texts: { 'error.rate_limited': 'Slow down, {name}.' },
      },
    });
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.events.at(-1)).toMatchObject({ message: 'Slow down, {name}.' });
  });

  it('text after a tool call is a message of its own, so clients that key text by ID keep the order', async () => {
    const events: ProtocolEvent[] = [
      { type: 'message.start', messageId: 'msg-2' },
      { type: 'text.delta', messageId: 'msg-2', delta: 'Let me check. ' },
      { type: 'tool.status', messageId: 'msg-2', callId: 'c1', name: 'lookup', state: 'running' },
      { type: 'tool.status', messageId: 'msg-2', callId: 'c1', name: 'lookup', state: 'done' },
      { type: 'text.delta', messageId: 'msg-2', delta: 'Found it.' },
      { type: 'message.end', messageId: 'msg-2', reason: 'completed' },
    ];
    const { agent } = setup(fakeServer({ answer: () => events }));
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.error).toBeUndefined();
    expect(of(ran, EventType.TEXT_MESSAGE_START).map((event) => event['messageId'])).toEqual([
      'msg-2',
      'msg-2:text-2',
    ]);
    expect(agent.messages.slice(1)).toEqual([
      expect.objectContaining({ id: 'msg-2', content: 'Let me check. ' }),
      expect.objectContaining({ id: 'c1:result', role: 'tool', content: 'null' }),
      expect.objectContaining({ id: 'msg-2:text-2', role: 'assistant', content: 'Found it.' }),
    ]);
  });

  it('a late card replaces the call’s null result, and nothing replaces a card’s data', async () => {
    const id = 'msg-2';
    const ui = (data: unknown): ProtocolEvent => ({
      type: 'tool.ui',
      messageId: id,
      callId: 'c1',
      name: 'get_current_time',
      data,
    });
    const events: ProtocolEvent[] = [
      { type: 'message.start', messageId: id },
      {
        type: 'tool.status',
        messageId: id,
        callId: 'c1',
        name: 'get_current_time',
        state: 'running',
      },
      { type: 'tool.status', messageId: id, callId: 'c1', name: 'get_current_time', state: 'done' },
      { type: 'reasoning', messageId: id, state: 'started' },
      { type: 'reasoning', messageId: id, state: 'done' },
      ui({ now: 'late' }),
      ui(null),
      ui({ now: 'second' }),
      { type: 'tool.status', messageId: id, callId: 'c2', name: 'lookup', state: 'running' },
      { type: 'tool.status', messageId: id, callId: 'c2', name: 'lookup', state: 'error' },
      { type: 'tool.ui', messageId: id, callId: 'c2', name: 'lookup', data: { late: true } },
      { type: 'message.end', messageId: id, reason: 'completed' },
    ];
    const { agent } = setup(fakeServer({ answer: () => events }));
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.error).toBeUndefined();
    expect(of(ran, EventType.TOOL_CALL_RESULT).map((event) => event['content'])).toEqual([
      'null',
      '{"now":"late"}',
      '{"status":"error"}',
    ]);
    expect(agent.messages.filter((message) => message.role === 'tool')).toEqual([
      { id: 'c1:result', role: 'tool', toolCallId: 'c1', content: '{"now":"late"}' },
      { id: 'c2:result', role: 'tool', toolCallId: 'c2', content: '{"status":"error"}' },
    ]);
  });

  it('settles a call the server never settled before RUN_FINISHED, so no client waits on it', async () => {
    const events: ProtocolEvent[] = [
      { type: 'message.start', messageId: 'msg-2' },
      { type: 'tool.status', messageId: 'msg-2', callId: 'c1', name: 'lookup', state: 'running' },
      { type: 'message.end', messageId: 'msg-2', reason: 'max_steps' },
    ];
    const { agent } = setup(fakeServer({ answer: () => events }));
    const ran = await say(agent, 'Hi', 'user-1');
    expect(types(ran.events)).toEqual([
      'RUN_STARTED',
      'TOOL_CALL_START',
      'TOOL_CALL_END',
      'TOOL_CALL_RESULT',
      'RUN_FINISHED',
    ]);
  });

  it('ignores event types it doesn’t know', async () => {
    const future = recordedStream('text').replace(
      'id: 3\n',
      'id: 3\nevent: future.thing\ndata: {"type":"future.thing"}\n\nid: 3\n',
    );
    const { agent } = setup(fakeServer({ answer: () => streamResponse(future) }));
    const ran = await say(agent, 'Hi', 'user-1');
    expect(ran.error).toBeUndefined();
    expect(agent.messages.at(-1)?.content).toBe('You said: Hello from the recorder (in conv_1)');
  });

  it('coverage: maps every type in PROTOCOL_EVENT_TYPES', () => {
    const missing = PROTOCOL_EVENT_TYPES.filter((type) => !MAPPED_EVENT_TYPES.includes(type));
    expect(missing, 'protocol event types without a deliberate mapping').toEqual([]);
  });
});
