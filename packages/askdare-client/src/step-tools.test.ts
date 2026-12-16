import { describe, expect, it } from 'vitest';
import type { ProtocolEvent } from './index';
import { StepTools } from './step-tools';

const status = (callId: string, state: 'running' | 'done' | 'error'): ProtocolEvent => ({
  type: 'tool.status',
  messageId: 'msg_1',
  callId,
  name: `tool_${callId}`,
  state,
});

describe('StepTools', () => {
  it('holds outputs until the step settles, with the data of each call', () => {
    const tools = new StepTools();
    const events: ProtocolEvent[] = [
      status('a', 'running'),
      status('b', 'running'),
      status('b', 'done'),
      status('a', 'done'),
      { type: 'tool.ui', messageId: 'msg_1', callId: 'a', name: 'tool_a', data: { now: 1 } },
    ];
    for (const event of events) expect(tools.push(event)).toEqual([]);
    expect(tools.push({ type: 'text.delta', messageId: 'msg_1', delta: 'Hi' })).toEqual([
      { callId: 'b', name: 'tool_b', data: null },
      { callId: 'a', name: 'tool_a', data: { now: 1 } },
    ]);
    expect(tools.flush()).toEqual([]);
  });

  it('keeps holding across forms and an approval card', () => {
    const tools = new StepTools();
    tools.push(status('a', 'done'));
    expect(
      tools.push({
        type: 'form',
        messageId: 'msg_1',
        callId: 'f',
        name: 'contact',
        handle: 'form-1',
        purpose: 'lead',
      }),
    ).toEqual([]);
    expect(
      tools.push({
        type: 'tool.approval',
        messageId: 'msg_1',
        callId: 'c',
        name: 'book_call',
        summary: 'Book it',
        handle: 'approval-1',
      }),
    ).toEqual([]);
    expect(tools.flush()).toEqual([{ callId: 'a', name: 'tool_a', data: null }]);
  });

  it('never holds a failed call', () => {
    const tools = new StepTools();
    tools.push(status('a', 'error'));
    expect(tools.flush()).toEqual([]);
  });

  it('returns a card that comes after its call settled, as output checks send it', () => {
    const tools = new StepTools();
    tools.push(status('a', 'running'));
    tools.push(status('a', 'done'));
    // Reasoning streams while the checked answer's cards wait for the turn's end.
    expect(tools.push({ type: 'reasoning', messageId: 'msg_1', state: 'started' })).toEqual([
      { callId: 'a', name: 'tool_a', data: null },
    ]);
    expect(
      tools.push({ type: 'tool.ui', messageId: 'msg_1', callId: 'a', name: 'tool_a', data: 1 }),
    ).toEqual([{ callId: 'a', name: 'tool_a', data: 1 }]);
    expect(tools.flush()).toEqual([]);
  });
});
