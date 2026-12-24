import type { HistoryMessage, HistoryResponse } from '@boldare/askdare-client';
import { fakeServer } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { setup } from './test-support';

const SUMMARY = 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com';

const message = (fields: Partial<HistoryMessage> & Pick<HistoryMessage, 'id' | 'role'>) => ({
  text: '',
  citations: [],
  attachments: 0,
  ...fields,
});

const LATEST: HistoryResponse = {
  messages: [
    message({ id: 'q2', role: 'user', text: 'Book us a call [book]' }),
    message({
      id: 'a2',
      role: 'assistant',
      text: 'Please approve it below.',
      approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'approved' },
    }),
    message({
      id: 'a3',
      role: 'assistant',
      text: 'Booked.',
      ui: [{ callId: 'call_1', name: 'book_call', data: { booked: true } }],
      feedback: { handle: 'feedback-3', key: 'a3a3a3a3a3a3a3a3' },
      replies: ['Thanks'],
      ai: true,
    }),
  ],
  before: 'cursor-1',
};

const OLDER: HistoryResponse = {
  messages: [
    message({ id: 'q1', role: 'user', text: 'What time is it? [card]', attachments: 2 }),
    message({
      id: 'a1',
      role: 'assistant',
      text: 'It is ten [1] [2].',
      citations: [
        { index: 1, title: 'Brightloop pricing', url: 'https://example.com/pricing' },
        { index: 2, title: 'plans-guide.md' },
      ],
      ui: [{ callId: 'call_0', name: 'get_current_time', data: { now: 'ten' } }],
      handoff: { state: 'sent' },
      forms: [
        { callId: 'call_f', name: 'contact', purpose: 'lead', state: 'open', handle: 'form-9' },
        { callId: 'call_g', name: 'contact', purpose: 'lead', state: 'sent', handle: 'form-stale' },
      ],
      feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' },
    }),
    message({ id: 'q0', role: 'user', text: 'Book another [book]' }),
    message({
      id: 'a0',
      role: 'assistant',
      text: 'Declined one.',
      approval: { callId: 'call_d', name: 'book_call', summary: SUMMARY, state: 'declined' },
    }),
    message({ id: 'q9', role: 'user', text: 'And another' }),
    message({
      id: 'a9',
      role: 'assistant',
      text: 'Expired one.',
      approval: { callId: 'call_e', name: 'book_call', summary: SUMMARY, state: 'expired' },
    }),
  ],
};

/** A page after a live chat (ADR-0044): what the team wrote, around the bot's own answers. */
const LIVE: HistoryResponse = {
  messages: [
    message({ id: 'q1', role: 'user', text: 'Book us a call' }),
    message({
      id: 'a1',
      role: 'assistant',
      text: 'Please approve it below.',
      approval: { callId: 'call_1', name: 'book_call', summary: SUMMARY, state: 'expired' },
      feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' },
    }),
    message({
      id: 'p1',
      role: 'assistant',
      text: 'Hi, Anna here.',
      author: 'person',
      name: 'Anna',
    }),
    message({ id: 'p2', role: 'assistant', text: 'Still there?', author: 'person' }),
    message({ id: 'q2', role: 'user', text: 'Yes, thanks.' }),
    message({ id: 'a2', role: 'assistant', text: 'Anything else?' }),
  ],
};

const call = (id: string, name: string) => ({
  id,
  type: 'function',
  function: { name, arguments: '{}' },
});

describe('loadHistory and the snapshot’s messages (ADR-0043, decision 4)', () => {
  it("marks a team member's messages after a live chat, and no other", async () => {
    const { agent, storage } = setup(fakeServer({ historyPage: () => LIVE }));
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await agent.loadHistory();
    expect(messages.filter((item) => ['p1', 'p2'].includes(item.id))).toEqual([
      {
        id: 'p1',
        role: 'assistant',
        content: 'Hi, Anna here.',
        metadata: { askdare: { author: 'person', name: 'Anna' } },
      },
      {
        id: 'p2',
        role: 'assistant',
        content: 'Still there?',
        metadata: { askdare: { author: 'person' } },
      },
    ]);
    expect(messages.filter((item) => JSON.stringify(item).includes('person'))).toHaveLength(2);
  });

  it('maps each stored message to its own message, with tool messages under the live IDs', async () => {
    const { agent, server, storage } = setup(
      fakeServer({ historyPage: (before) => (before === 'cursor-1' ? OLDER : LATEST) }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    const latest = await agent.loadHistory();
    expect(latest).toEqual({
      before: 'cursor-1',
      messages: [
        { id: 'q2', role: 'user', content: 'Book us a call [book]' },
        {
          id: 'a2',
          role: 'assistant',
          content: 'Please approve it below.',
          toolCalls: [call('call_1', 'book_call')],
          metadata: {
            askdare: {
              approval: {
                callId: 'call_1',
                name: 'book_call',
                summary: SUMMARY,
                state: 'approved',
              },
            },
          },
        },
        // The approved card's run is stored on the next answer: its data is the card's result.
        { id: 'call_1:result', role: 'tool', toolCallId: 'call_1', content: '{"booked":true}' },
        {
          id: 'a3',
          role: 'assistant',
          content: 'Booked.',
          metadata: {
            askdare: {
              replies: ['Thanks'],
              ai: true,
              feedback: { handle: 'feedback-3', key: 'a3a3a3a3a3a3a3a3' },
            },
          },
        },
      ],
    });
    const older = await agent.loadHistory({ before: 'cursor-1' });
    expect(server.requests.at(-1)?.body).toMatchObject({ before: 'cursor-1' });
    expect(older.before).toBeUndefined();
    expect(older.messages).toEqual([
      {
        id: 'q1',
        role: 'user',
        content: 'What time is it? [card]',
        metadata: { askdare: { attachments: 2 } },
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'It is ten [1] [2].',
        toolCalls: [call('call_0', 'get_current_time')],
        metadata: {
          askdare: {
            citations: [
              { index: 1, title: 'Brightloop pricing', url: 'https://example.com/pricing' },
              { index: 2, title: 'plans-guide.md' },
            ],
            handoff: { state: 'sent' },
            forms: [
              {
                callId: 'call_f',
                name: 'contact',
                purpose: 'lead',
                state: 'open',
                handle: 'form-9',
              },
              { callId: 'call_g', name: 'contact', purpose: 'lead', state: 'sent' },
            ],
            feedback: { handle: 'feedback-1', key: 'a1a1a1a1a1a1a1a1' },
          },
        },
      },
      { id: 'call_0:result', role: 'tool', toolCallId: 'call_0', content: '{"now":"ten"}' },
      { id: 'q0', role: 'user', content: 'Book another [book]' },
      expect.objectContaining({ id: 'a0', toolCalls: [call('call_d', 'book_call')] }),
      {
        id: 'call_d:result',
        role: 'tool',
        toolCallId: 'call_d',
        content: '{"status":"declined"}',
      },
      { id: 'q9', role: 'user', content: 'And another' },
      expect.objectContaining({ id: 'a9', toolCalls: [call('call_e', 'book_call')] }),
      { id: 'call_e:result', role: 'tool', toolCallId: 'call_e', content: '{"status":"expired"}' },
    ]);
  });

  it('an approved card whose run sent no card settles with null, and a waiting card has no result', async () => {
    const page: HistoryResponse = {
      messages: [
        message({
          id: 'a1',
          role: 'assistant',
          approval: { callId: 'c1', name: 'book_call', summary: SUMMARY, state: 'approved' },
        }),
        message({
          id: 'a2',
          role: 'assistant',
          approval: {
            callId: 'c2',
            name: 'book_call',
            summary: SUMMARY,
            state: 'pending',
            handle: 'h',
          },
        }),
      ],
    };
    const { agent, storage } = setup(fakeServer({ historyPage: () => page }));
    storage.set('askdare:support:resume', 'resume-1');
    const { messages } = await agent.loadHistory();
    expect(messages.filter((entry) => entry.role === 'tool')).toEqual([
      { id: 'c1:result', role: 'tool', toolCallId: 'c1', content: 'null' },
    ]);
  });

  it('resolves to no messages without a conversation, and rejects with the text to show', async () => {
    const empty = setup(fakeServer());
    expect(await empty.agent.loadHistory()).toEqual({ messages: [] });
    const refusing = (status: number) => {
      const result = setup(
        fakeServer({ historyPage: () => Response.json({ error: { code: 'x' } }, { status }) }),
      );
      result.storage.set('askdare:support:resume', 'resume-1');
      return result.agent;
    };
    await expect(refusing(400).loadHistory({ before: 'cursor' })).rejects.toThrow(
      'Could not load the previous conversation.',
    );
    await expect(refusing(404).loadHistory({ before: 'cursor' })).rejects.toThrow(
      'This conversation is no longer available.',
    );
    await expect(refusing(500).loadHistory()).rejects.toThrow(
      'Could not load the previous conversation.',
    );
  });
});
