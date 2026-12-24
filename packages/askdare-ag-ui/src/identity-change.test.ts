import type { ProtocolEvent } from '@boldare/askdare-client';
import { fakeServer, recordedEvents, streamResponse } from '@boldare/askdare-client/testing';
import { describe, expect, it } from 'vitest';
import { pause, run, say, setup, types } from './test-support';

const refused = (): Response =>
  Response.json({ error: { code: 'rate_limited', message: 'Wait' } }, { status: 429 });

/** A chat route that holds its first answer open for the test to write, and ends the others. */
function heldFirst() {
  const encoder = new TextEncoder();
  let first: ReadableStreamDefaultController<Uint8Array> | undefined;
  let answers = 0;
  let id = 0;
  const frame = (event: ProtocolEvent): Uint8Array => {
    id += 1;
    return encoder.encode(`id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const state = { fail: false };
  const server = fakeServer({
    identityKey: (token) => `key-${token}`,
    session: () => (state.fail ? refused() : undefined),
    answer: () => {
      answers += 1;
      const messageId = `m${answers}`;
      const resumeToken = `resume-${answers}`;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(frame({ type: 'conversation.created', resumeToken }));
            controller.enqueue(frame({ type: 'message.start', messageId }));
            if (messageId === 'm1') {
              first = controller;
              return;
            }
            controller.enqueue(
              frame({ type: 'message.end', messageId, reason: 'completed', resumeToken }),
            );
            controller.close();
          },
        }),
        { headers: streamResponse('').headers },
      );
    },
  });
  const push = (event: ProtocolEvent): void => {
    try {
      first?.enqueue(frame(event));
    } catch {
      // The agent cancelled the body.
    }
  };
  return { server, push, state };
}

const messages = (server: ReturnType<typeof fakeServer>) =>
  server.requests.filter(({ path }) => path === '/messages').map(({ body }) => body);

describe('an identify whose session request fails', () => {
  it('says the conversation is gone, and ends its run', async () => {
    const { server, push, state } = heldFirst();
    const { agent } = setup(server);
    await agent.identify('alice');
    const running = say(agent, 'What do I earn?', 'user-1');
    await pause(20);
    state.fail = true;
    expect(await agent.identify(null)).toBe(true);
    push({ type: 'text.delta', messageId: 'm1', delta: '100k' });
    const { events } = await running;
    expect(types(events)).not.toContain('RUN_FINISHED');
    expect(JSON.stringify(events)).not.toContain('100k');
    expect(await agent.identify(null)).toBe(true);
  });

  it('sends the next message as the next person, or says why it can’t', async () => {
    const state = { fail: false };
    const server = fakeServer({
      identityKey: (token) => `key-${token}`,
      session: () => (state.fail ? refused() : undefined),
    });
    const { agent, storage } = setup(server);
    await agent.identify('alice');
    await say(agent, 'What do I earn?', 'user-1');
    state.fail = true;
    await agent.identify(null);
    agent.messages = [];
    // A new thread too: it must not forget the previous visitor's conversation in their place.
    agent.threadId = 'thread-2';
    const failed = await say(agent, 'Hello', 'user-2');
    expect(failed.events.at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'rate_limited' });
    expect((await run(agent, {}, 'connect')).events.at(-1)).toMatchObject({ type: 'RUN_ERROR' });
    await expect(agent.loadHistory()).rejects.toThrow('Wait');
    expect(messages(server)).toHaveLength(1);

    state.fail = false;
    const sent = await run(agent);
    expect(types(sent.events).at(-1)).toBe('RUN_FINISHED');
    expect(messages(server).at(-1)).toMatchObject({ text: 'Hello' });
    expect(messages(server).at(-1)?.['resumeToken']).toBeUndefined();
    expect(storage.get('askdare:support:resume:key-alice')).toBe('resume-1');
  });
});

describe('a waiting approval card', () => {
  it.each(['identify', 'deleteConversation'] as const)(
    '%s takes it from the agent and its clones',
    async (method) => {
      const server = fakeServer({
        identityKey: (token) => `key-${token}`,
        answer: (text) => recordedEvents(text === 'Book a call' ? 'approval' : 'text'),
      });
      const { agent } = setup(server);
      await agent.identify('alice');
      await say(agent, 'Book a call', 'user-1');
      const clone = agent.clone();
      expect([agent.pendingInterrupts, clone.pendingInterrupts]).toMatchObject([[{}], [{}]]);

      if (method === 'identify') expect(await agent.identify(null)).toBe(true);
      else await agent.deleteConversation();
      expect([agent.pendingInterrupts, clone.pendingInterrupts]).toEqual([[], []]);
      agent.messages = [];
      expect((await say(agent, 'Hi', 'user-2')).error).toBeUndefined();
    },
  );
});

describe('a new thread while the previous one’s answer streams', () => {
  it.each(['the same agent', 'a clone'] as const)(
    'keeps its own conversation, on %s',
    async (which) => {
      const { server, push } = heldFirst();
      const { agent, storage } = setup(server);
      const running = say(agent, 'Thread one', 'user-1');
      await pause(20);
      const next = which === 'a clone' ? agent.clone() : agent;
      next.threadId = 'thread-2';
      next.messages = [];
      await say(next, 'Thread two', 'user-2');
      push({ type: 'message.end', messageId: 'm1', reason: 'completed', resumeToken: 'resume-1' });
      await running;
      await pause(20);
      expect(storage.get('askdare:support:resume')).toBe('resume-2');
      await say(next, 'Thread two again', 'user-3');
      expect(messages(server).map(({ resumeToken }) => resumeToken)).toEqual([
        undefined,
        undefined,
        'resume-2',
      ]);
    },
  );
});
