import { type BaseEvent, EventType, type Interrupt } from '@ag-ui/client';
import type { HistoryMessage, ProtocolEvent } from '@boldare/askdare-client';
import { fakeServer, recordedEvents } from '@boldare/askdare-client/testing';
import { lastValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { renumbered, run, say, setup, types } from './test-support';

const NOT_FOUND = Response.json(
  {
    error: {
      code: 'not_found',
      message: 'This card has expired.',
      key: 'approval.expired',
    },
  },
  { status: 404 },
);

/** An agent whose first answer is the `[book]` card, then `answers` in turn. */
async function carded(answers: (ProtocolEvent[] | Response)[]) {
  const queue: (readonly ProtocolEvent[] | Response)[] = [recordedEvents('approval'), ...answers];
  const setupResult = setup(fakeServer({ answer: () => queue.shift() ?? recordedEvents('text') }));
  const first = await say(setupResult.agent, 'Book us a call [book]', 'user-1');
  expect(first.events.at(-1)?.['outcome']).toMatchObject({ type: 'interrupt' });
  return setupResult;
}

const results = (events: readonly BaseEvent[]): BaseEvent[] =>
  events.filter((event) => event.type === EventType.TOOL_CALL_RESULT);

describe('approvals as interrupts (ADR-0043, decision 4)', () => {
  it('resolved with approved: true sends the approval, settles the card with the server’s status, and the answer is a new message', async () => {
    const { agent, server } = await carded([renumbered('approval-approved', 'msg-4')]);
    const ran = await run(agent, {
      resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }],
    });
    expect(ran.error).toBeUndefined();
    expect(server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      text: '',
      locale: 'en',
      resumeToken: 'resume-1',
      approval: { handle: 'approval-1', approve: true },
    });
    expect(JSON.stringify(server.requests.at(-1))).not.toContain('Book a 30-minute call');
    // The card has its tool call: no second start.
    expect(types(ran.events).filter((type) => type === 'TOOL_CALL_START')).toEqual([]);
    expect(results(ran.events)).toEqual([
      expect.objectContaining({
        toolCallId: 'call_1',
        messageId: 'call_1:result',
        content: 'null',
      }),
    ]);
    expect(agent.pendingInterrupts).toEqual([]);
    expect(agent.messages.map((message) => [message.id, message.role])).toEqual([
      ['user-1', 'user'],
      ['msg-2', 'assistant'],
      ['call_1:result', 'tool'],
      ['msg-4', 'assistant'],
    ]);
    expect(agent.messages.at(-1)?.content).toBe('Booked: see you on Tuesday at 10:00.');
  });

  it.each([
    ['resolved with approved: false', { status: 'resolved', payload: { approved: false } }],
    ['cancelled', { status: 'cancelled' }],
  ] as const)(
    '%s declines: {"status":"declined"} right after RUN_STARTED, and the answer follows',
    async (_, answer) => {
      const { agent, server } = await carded([renumbered('approval-declined', 'msg-4')]);
      const ran = await run(agent, { resume: [{ interruptId: 'approval-1', ...answer }] });
      expect(ran.error).toBeUndefined();
      expect(server.requests.at(-1)?.body).toMatchObject({
        text: '',
        approval: { handle: 'approval-1', approve: false },
      });
      expect(ran.events[1]).toEqual({
        type: EventType.TOOL_CALL_RESULT,
        messageId: 'call_1:result',
        toolCallId: 'call_1',
        content: '{"status":"declined"}',
      });
      expect(results(ran.events)).toHaveLength(1);
      expect(agent.pendingInterrupts).toEqual([]);
      expect(agent.messages.at(-1)).toMatchObject({
        id: 'msg-4',
        content: 'All right, I didn’t book the call.',
      });
    },
  );

  it('refuses a malformed resume with invalid_input before any request', async () => {
    const { agent, server } = await carded([]);
    const sent = server.requests.length;
    const malformed = [
      [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: 'yes' } }],
      [{ interruptId: 'approval-1', status: 'resolved' }],
      [
        { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
        { interruptId: 'approval-2', status: 'cancelled' },
      ],
    ] as const;
    for (const resume of malformed) {
      const ran = await run(agent, { resume: [...resume] });
      expect(ran.events.at(-1), JSON.stringify(resume)).toMatchObject({
        type: EventType.RUN_ERROR,
        code: 'invalid_input',
      });
      // A failed run leaves the interrupt as it was.
      expect(agent.pendingInterrupts).toHaveLength(1);
    }
    // Answering no interrupt: runAgent itself refuses while one waits. The agent does too.
    const bare = await lastValueFrom(
      agent.clone().run({
        threadId: 'thread-1',
        runId: 'run-x',
        messages: [],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
        resume: [],
      }),
    );
    expect(bare?.type).toBe(EventType.RUN_ERROR);
    expect(server.requests).toHaveLength(sent);
  });

  it('a cancel with a new user message sends that message, and the card expires', async () => {
    const { agent, server } = await carded([renumbered('text', 'msg-4')]);
    agent.addMessage({ id: 'user-2', role: 'user', content: 'Something else' });
    const ran = await run(agent, { resume: [{ interruptId: 'approval-1', status: 'cancelled' }] });
    expect(ran.error).toBeUndefined();
    expect(server.requests.at(-1)?.body).toEqual({
      botId: 'support',
      text: 'Something else',
      locale: 'en',
      resumeToken: 'resume-1',
    });
    expect(results(ran.events)).toEqual([
      expect.objectContaining({ toolCallId: 'call_1', content: '{"status":"expired"}' }),
    ]);
    expect(agent.pendingInterrupts).toEqual([]);
  });

  it.each([
    ['resolved with approved: false', { status: 'resolved', payload: { approved: false } }],
    ['cancelled', { status: 'cancelled' }],
  ] as const)(
    '%s on an expired card ends with {"status":"expired"} and RUN_FINISHED',
    async (_, answer) => {
      const { agent } = await carded([NOT_FOUND.clone()]);
      const ran = await run(agent, { resume: [{ interruptId: 'approval-1', ...answer }] });
      expect(ran.error).toBeUndefined();
      expect(types(ran.events)).toEqual([
        'RUN_STARTED',
        'TOOL_CALL_RESULT',
        'TOOL_CALL_RESULT',
        'RUN_FINISHED',
      ]);
      expect(results(ran.events).map((event) => event['content'])).toEqual([
        '{"status":"declined"}',
        '{"status":"expired"}',
      ]);
      expect(agent.pendingInterrupts).toEqual([]);
      expect(agent.messages.at(-1)).toEqual({
        id: 'call_1:result',
        role: 'tool',
        toolCallId: 'call_1',
        content: '{"status":"expired"}',
      });
    },
  );

  it('approving an expired card fails with RUN_ERROR, and the interrupt stays to cancel', async () => {
    const { agent } = await carded([NOT_FOUND.clone(), NOT_FOUND.clone()]);
    const approved = await run(agent, {
      resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }],
    });
    expect(approved.events.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      code: 'not_found',
      metadata: { askdare: { key: 'approval.expired' } },
    });
    expect(agent.pendingInterrupts).toHaveLength(1);
    const cancelled = await run(agent, {
      resume: [{ interruptId: 'approval-1', status: 'cancelled' }],
    });
    expect(cancelled.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(agent.pendingInterrupts).toEqual([]);
  });

  it('AG-UI refuses a resolved answer past expiresAt, and a cancel still gets past it', async () => {
    const { agent } = await carded([NOT_FOUND.clone()]);
    const [interrupt] = agent.pendingInterrupts as Interrupt[];
    agent.pendingInterrupts = [
      { ...(interrupt as Interrupt), expiresAt: '2020-01-01T00:00:00.000Z' },
    ];
    const refused = await run(agent, {
      resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: false } }],
    });
    expect(String(refused.error)).toContain('expired');
    const cancelled = await run(agent, {
      resume: [{ interruptId: 'approval-1', status: 'cancelled' }],
    });
    expect(cancelled.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });
});

describe('connect after a reload (ADR-0043, decision 4)', () => {
  const HISTORY: HistoryMessage[] = [
    { id: 'u-1', role: 'user', text: 'Book us a call [book]', citations: [], attachments: 0 },
    {
      id: 'a-1',
      role: 'assistant',
      text: 'Please approve it below.',
      citations: [],
      attachments: 0,
      approval: {
        callId: 'call_1',
        name: 'book_call',
        summary: 'Book a 30-minute call',
        state: 'pending',
        handle: 'approval-fresh',
      },
    },
  ];

  it('gives MESSAGES_SNAPSHOT and the waiting card’s interrupt, and a resume from it approves the card', async () => {
    const answers = [renumbered('approval-approved', 'msg-9')];
    const { agent, server, storage } = setup(
      fakeServer({ history: HISTORY, answer: () => answers.shift() ?? recordedEvents('text') }),
      {},
      { threadId: 'after-reload' },
    );
    storage.set('askdare:support:resume', 'resume-1');
    const restored = await run(agent, {}, 'connect');
    expect(restored.error).toBeUndefined();
    expect(types(restored.events)).toEqual(['RUN_STARTED', 'MESSAGES_SNAPSHOT', 'RUN_FINISHED']);
    expect(restored.events[0]).toMatchObject({ threadId: 'after-reload' });
    expect(restored.events.at(-1)?.['outcome']).toEqual({
      type: 'interrupt',
      interrupts: [
        {
          id: 'approval-fresh',
          reason: 'tool_call',
          toolCallId: 'call_1',
          message: 'Book a 30-minute call',
          responseSchema: {
            type: 'object',
            properties: { approved: { type: 'boolean' } },
            required: ['approved'],
          },
        },
      ],
    });
    expect(agent.pendingInterrupts.map((interrupt) => interrupt.id)).toEqual(['approval-fresh']);
    expect(agent.messages.map((message) => message.id)).toEqual(['u-1', 'a-1']);

    const approved = await run(agent, {
      resume: [{ interruptId: 'approval-fresh', status: 'resolved', payload: { approved: true } }],
    });
    expect(approved.error).toBeUndefined();
    expect(server.requests.at(-1)?.body).toMatchObject({
      text: '',
      resumeToken: 'resume-1',
      approval: { handle: 'approval-fresh', approve: true },
    });
    expect(types(approved.events)).not.toContain('TOOL_CALL_START');
    expect(results(approved.events)).toEqual([
      expect.objectContaining({ toolCallId: 'call_1', content: 'null' }),
    ]);
    expect(agent.pendingInterrupts).toEqual([]);
  });

  it('declines a restored card through cancel, found by its handle in pendingInterrupts', async () => {
    const answers = [renumbered('approval-declined', 'msg-9')];
    const { agent, storage } = setup(
      fakeServer({ history: HISTORY, answer: () => answers.shift() ?? recordedEvents('text') }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    await run(agent, {}, 'connect');
    // A copy of the agent, as AG-UI middleware or CopilotKit runs it.
    const copy = agent.clone();
    const ran = await run(copy, {
      resume: [{ interruptId: 'approval-fresh', status: 'cancelled' }],
    });
    expect(ran.events[1]).toMatchObject({
      type: EventType.TOOL_CALL_RESULT,
      toolCallId: 'call_1',
      content: '{"status":"declined"}',
    });
  });

  it('an empty snapshot without a stored conversation, or for one that is gone', async () => {
    const none = setup(fakeServer({ history: HISTORY }));
    const empty = await run(none.agent, {}, 'connect');
    expect(types(empty.events)).toEqual(['RUN_STARTED', 'MESSAGES_SNAPSHOT', 'RUN_FINISHED']);
    expect(empty.events[1]?.['messages']).toEqual([]);
    expect(none.server.requests).toEqual([]);

    const gone = setup(fakeServer({ historyPage: () => new Response(null, { status: 404 }) }));
    gone.storage.set('askdare:support:resume', 'resume-1');
    const ran = await run(gone.agent, {}, 'connect');
    expect(ran.events[1]?.['messages']).toEqual([]);
    expect(ran.events.at(-1)).toEqual({
      type: EventType.RUN_FINISHED,
      threadId: 'thread-1',
      runId: ran.events[0]?.['runId'],
    });
    expect(gone.storage.get('askdare:support:resume')).toBeUndefined();
  });

  it('a refused history request ends with RUN_ERROR', async () => {
    const { agent, storage } = setup(
      fakeServer({ historyPage: () => new Response(null, { status: 500 }) }),
    );
    storage.set('askdare:support:resume', 'resume-1');
    const ran = await run(agent, {}, 'connect');
    expect(types(ran.events)).toEqual(['RUN_STARTED', 'RUN_ERROR']);
    expect(ran.events[1]).toMatchObject({
      code: 'upstream_error',
      metadata: { askdare: { key: 'error.history' } },
    });
  });

  it('refuses to send again a message the history holds', async () => {
    const { agent, server, storage } = setup(fakeServer({ history: HISTORY.slice(0, 1) }));
    storage.set('askdare:support:resume', 'resume-1');
    await run(agent, {}, 'connect');
    const again = await run(agent);
    expect(again.events.at(-1)).toMatchObject({ code: 'invalid_input' });
    expect(server.requests.map((request) => request.path)).not.toContain('/messages');
  });
});
