import type { ProtocolEvent } from '@boldare/askdare-client';
import {
  type FakeServerOptions,
  fakeServer,
  streamResponse,
} from '@boldare/askdare-client/testing';
import { AbstractChat, type ChatState, type ChatStatus } from 'ai';
import { describe, expect, it } from 'vitest';
import { collect, pause, send, setup, user } from './test-support';
import type { AskdareTransport, AskdareUIMessage } from './types';

/** What `useChat` runs, with its state in plain fields. */
class PlainChat extends AbstractChat<AskdareUIMessage> {
  constructor(transport: AskdareTransport) {
    const state: ChatState<AskdareUIMessage> = {
      status: 'ready' as ChatStatus,
      error: undefined,
      messages: [],
      pushMessage: (message) => {
        state.messages = [...state.messages, message];
      },
      popMessage: () => {
        state.messages = state.messages.slice(0, -1);
      },
      replaceMessage: (index, message) => {
        state.messages = state.messages.with(index, message);
      },
      snapshot: (value) => structuredClone(value),
    };
    super({ transport, state });
  }
}

/** A chat route whose answers are written by the test, one event at a time. */
function live(options: Pick<FakeServerOptions, 'session'> = {}) {
  const encoder = new TextEncoder();
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  let id = 0;
  const server = fakeServer({
    ...options,
    identityKey: (token) => `key-${token}`,
    answer: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
          },
        }),
        { headers: streamResponse('').headers },
      ),
  });
  const push = (event: ProtocolEvent): void => {
    id += 1;
    try {
      body?.enqueue(
        encoder.encode(`id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
      );
    } catch {
      // The transport cancelled the body.
    }
  };
  return { server, push, end: () => body?.close() };
}

const text = (delta: string): ProtocolEvent => ({ type: 'text.delta', messageId: 'm1', delta });

describe('when the conversation is gone from the browser', () => {
  it.each(['identify', 'deleteConversation'] as const)(
    '%s ends an answer under way, and nothing of it comes back',
    async (method) => {
      const { server, push } = live();
      const { transport, storage } = setup(server);
      if (method === 'identify') await transport.identify('alice');
      const chat = new PlainChat(transport);
      const sending = chat.sendMessage({ text: 'What do I earn?' });
      await pause(20);
      push({ type: 'conversation.created', resumeToken: 'resume-1' });
      push({ type: 'message.start', messageId: 'm1' });
      push(text('You earn '));
      await pause(20);
      expect(JSON.stringify(chat.messages)).toContain('You earn');

      const leaving =
        method === 'identify' ? transport.identify(null) : transport.deleteConversation();
      push(text('a lot, '));
      const gone = await leaving;
      if (method === 'identify') expect(gone).toBe(true);
      chat.messages = [];
      push(text('100k'));
      push({ type: 'message.end', messageId: 'm1', reason: 'completed', resumeToken: 'resume-2' });
      await sending;
      await pause(20);
      expect(chat.messages).toEqual([]);
      expect([chat.status, chat.error]).toEqual(['ready', undefined]);
      expect(storage.get('askdare:support:resume')).toBeUndefined();
      if (method === 'deleteConversation') {
        expect(server.requests.at(-1)).toMatchObject({
          path: '/conversation',
          body: { resumeToken: 'resume-1' },
        });
      }
    },
  );

  it('fails the stream as an abort, so sendAutomaticallyWhen isn’t asked', async () => {
    const { server, push } = live();
    const { transport } = setup(server);
    const reading = collect(await send(transport, [user('Hi')]));
    await pause(20);
    push({ type: 'message.start', messageId: 'm1' });
    await pause(20);
    await transport.deleteConversation();
    expect((await reading).error).toMatchObject({ name: 'AbortError' });
  });

  it('identify lets an answer go on when the conversation stays', async () => {
    const { server, push, end } = live();
    const { transport } = setup(server);
    await transport.identify('alice');
    const chat = new PlainChat(transport);
    const sending = chat.sendMessage({ text: 'Hi' });
    await pause(20);
    push({ type: 'message.start', messageId: 'm1' });
    expect(await transport.identify('alice')).toBe(false);
    push(text('Hello'));
    push({ type: 'message.end', messageId: 'm1', reason: 'completed' });
    end();
    await sending;
    expect(JSON.stringify(chat.messages)).toContain('Hello');
  });

  describe('and the session request of identify fails', () => {
    const refused = (): Response =>
      Response.json({ error: { code: 'rate_limited', message: 'Wait' } }, { status: 429 });

    it('says the conversation is gone and ends its answer', async () => {
      let fail = false;
      const { server, push } = live({ session: () => (fail ? refused() : undefined) });
      const { transport } = setup(server);
      await transport.identify('alice');
      const reading = collect(await send(transport, [user('What do I earn?')]));
      await pause(20);
      push({ type: 'message.start', messageId: 'm1' });
      await pause(20);
      fail = true;
      expect(await transport.identify(null)).toBe(true);
      push(text('100k'));
      const { chunks, error } = await reading;
      expect(error).toMatchObject({ name: 'AbortError' });
      expect(JSON.stringify(chunks)).not.toContain('100k');
      // Still unknown: a repeated call says so again.
      expect(await transport.identify(null)).toBe(true);
    });

    it('sends the next message as the next person, or says why it can’t', async () => {
      let fail = false;
      const server = fakeServer({
        identityKey: (token) => `key-${token}`,
        session: () => (fail ? refused() : undefined),
      });
      const { transport, storage } = setup(server);
      await transport.identify('alice');
      await collect(await send(transport, [user('What do I earn?')]));
      fail = true;
      await transport.identify(null);
      await expect(send(transport, [user('Hello', 'user-2')])).rejects.toMatchObject({
        name: 'AskdareError',
        code: 'rate_limited',
      });
      await expect(transport.loadHistory()).rejects.toMatchObject({ code: 'rate_limited' });
      expect(server.requests.filter(({ path }) => path === '/messages')).toHaveLength(1);

      fail = false;
      const { chunks, error } = await collect(await send(transport, [user('Hello', 'user-2')]));
      expect(error).toBeUndefined();
      expect(JSON.stringify(chunks)).toContain('You said: Hello');
      const sent = server.requests.filter(({ path }) => path === '/messages');
      expect(sent.at(-1)?.body['resumeToken']).toBeUndefined();
      expect(storage.get('askdare:support:resume:key-alice')).toBe('resume-1');
      expect(await transport.identify(null)).toBe(false);
    });
  });

  it('a message that never went out, since someone else signed in, fails', async () => {
    let answer = (_response: Response | undefined): void => {};
    let hold = false;
    const server = fakeServer({
      identityKey: (token) => `key-${token}`,
      session: () =>
        hold
          ? new Promise<Response | undefined>((resolve) => {
              answer = resolve;
            })
          : undefined,
    });
    const { transport } = setup(server);
    // The first session is opened by the message, and the visitor signs in before it is there.
    hold = true;
    const stream = await send(transport, [user('Hi')]);
    await pause(10);
    const signingIn = transport.identify('alice');
    hold = false;
    answer(undefined);
    const { error } = await collect(stream);
    expect(await signingIn).toBe(true);
    expect(error).toBeDefined();
    expect(server.requests.some(({ path }) => path === '/messages')).toBe(false);
  });

  it('a history load under way rejects as an abort, not with the previous visitor’s messages', async () => {
    const server = fakeServer({
      identityKey: (token) => `key-${token}`,
      holdHistory: true,
      history: [{ id: '1', role: 'user', text: 'Secret', citations: [], attachments: 0 }],
    });
    const { transport, storage } = setup(server);
    storage.set('askdare:support:resume:key-alice', 'resume-1');
    await transport.identify('alice');
    const loading = transport.loadHistory().then(
      () => 'loaded',
      (error: unknown) => error,
    );
    await pause(10);
    expect(await transport.identify(null)).toBe(true);
    server.release();
    expect(await loading).toMatchObject({ name: 'AbortError' });
  });
});
