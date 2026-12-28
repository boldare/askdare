import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryMessage, HistoryResponse } from '../protocol/history';
import type { ChatConfig } from './config';
import type { ChatState } from './state';
import { memoryStorage } from './storage';
import { createChatStore } from './store';
import { offeringAnswers } from './testing/answers';
import { type FakeServer, fakeServer, testClient, testConfig } from './testing/fake-server';

// The chat's part of ADR-0056 in the store: whether a person is offered, the site's words and link
// on an answer's handoff, a press while the handoff's form is open, and the language of a press.

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function until(store: { getSnapshot(): ChatState }, check: (state: ChatState) => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check(store.getSnapshot())) return;
    await settled();
  }
  throw new Error(`State never matched: ${JSON.stringify(store.getSnapshot())}`);
}

beforeEach(() => {
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const LINK = { url: 'https://example.com/book', label: 'Book a call' };
const said = (id: string, role: 'user' | 'assistant', extra: Partial<HistoryMessage> = {}) =>
  ({ id, role, text: `Text of ${id}`, citations: [], attachments: 0, ...extra }) as HistoryMessage;

/** Answers that say in turn whether a person is offered; `undefined` sends no `handoff.offer`. */
const answers = (
  ...offers: (boolean | undefined)[]
): ((text: string) => readonly ProtocolEvent[]) => offeringAnswers(offers);

async function ready(
  options: Parameters<typeof fakeServer>[0],
  { stored = false, config = {} }: { stored?: boolean; config?: Partial<ChatConfig> } = {},
) {
  const storage = memoryStorage();
  if (stored) storage.set('askdare:support:resume', 'resume-1');
  const server = fakeServer(options);
  const store = createChatStore(testConfig(config), { client: testClient(server, storage) });
  store.start();
  await until(store, (state) => state.phase === 'ready');
  return { server, store, storage };
}
const latest = (state: ChatState) => state.messages.findLast((m) => m.role === 'assistant');
const presses = (server: FakeServer) =>
  server.requests.filter((request) => request.path === '/handoff');
const words = (state: ChatState, index = -1) => {
  const answer = state.messages.filter((m) => m.role === 'assistant').at(index);
  return {
    handoff: answer?.handoff,
    handoffMessage: answer?.handoffMessage,
    handoffLink: answer?.handoffLink,
  };
};

describe('whether a person is offered', () => {
  it('is undefined until the server says, then follows each answer', async () => {
    const { store } = await ready({ answer: answers(undefined, false, true) });
    expect(store.getSnapshot().handoffOffered).toBeUndefined();
    await store.actions.send('One');
    expect(store.getSnapshot().handoffOffered).toBeUndefined();
    await store.actions.send('Two');
    expect(store.getSnapshot().handoffOffered).toBe(false);
    await store.actions.send('Three');
    expect(store.getSnapshot().handoffOffered).toBe(true);
  });

  it('comes from the latest history page, and older pages leave it alone', async () => {
    const pages: Readonly<Record<string, HistoryResponse>> = {
      latest: {
        messages: [said('m3', 'user'), said('m4', 'assistant')],
        before: 'c1',
        handoff: { offered: false },
      },
      // Older pages carry none. This one does, to show that the chat doesn't read it there.
      c1: { messages: [said('m1', 'user'), said('m2', 'assistant')], handoff: { offered: true } },
    };
    const { store } = await ready(
      { historyPage: (before) => pages[before ?? 'latest'] ?? { messages: [] } },
      { stored: true },
    );
    expect(store.getSnapshot().handoffOffered).toBe(false);
    await store.actions.loadEarlier();
    expect(store.getSnapshot().messages).toHaveLength(4);
    expect(store.getSnapshot().handoffOffered).toBe(false);
  });

  it('is undefined for a latest page without the field', async () => {
    const { store } = await ready(
      { history: [said('m1', 'user'), said('m2', 'assistant')] },
      { stored: true },
    );
    expect(store.getSnapshot().messages).toHaveLength(2);
    expect(store.getSnapshot().handoffOffered).toBeUndefined();
  });

  it('comes from the history when a lost answer is taken from it', async () => {
    const { store } = await ready({
      // The stream drops before `handoff.offer`, and `/resume` answers 404.
      answer: (text) => answers(false)(text).slice(0, 3),
      historyPage: () => ({
        messages: [said('h1', 'user', { text: 'Hi' }), said('h2', 'assistant')],
        handoff: { offered: false },
      }),
    });
    await store.actions.send('Hi');
    expect(latest(store.getSnapshot())?.text).toBe('Text of h2');
    expect(store.getSnapshot().handoffOffered).toBe(false);
  });

  it('goes back to undefined with a new conversation', async () => {
    const { store } = await ready({ answer: answers(false) });
    await store.actions.send('Hi');
    expect(store.getSnapshot().handoffOffered).toBe(false);
    await store.actions.newConversation();
    expect(store.getSnapshot()).toMatchObject({ messages: [], handoffOffered: undefined });
  });

  it('goes back to undefined when the visitor signs in', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume:user-b', 'resume-b');
    const server = fakeServer({
      answer: answers(false),
      identityKey: () => 'user-b',
      history: [said('msg_b', 'assistant')],
    });
    const store = createChatStore(testConfig(), { client: testClient(server, storage) });
    const seen: (boolean | undefined)[] = [];
    store.subscribe(() => {
      if (store.getSnapshot().messages.length === 0) seen.push(store.getSnapshot().handoffOffered);
    });
    store.start();
    await until(store, (state) => state.phase === 'ready');
    await store.actions.send('Anonymous question');
    expect(store.getSnapshot().handoffOffered).toBe(false);
    seen.length = 0;
    store.identify('b.b.b');
    await until(store, (state) => state.messages[0]?.id === 'msg_b');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((offered) => offered === undefined)).toBe(true);
    expect(store.getSnapshot().handoffOffered).toBeUndefined();
  });
});

describe('a press while nobody is available', () => {
  it('still asks the server while nothing is offered: it decides every press', async () => {
    const { server, store } = await ready({
      answer: answers(false),
      handoff: () => ({ state: 'unavailable', message: 'Back at 9:00.' }),
    });
    await store.actions.send('Hi');
    expect(store.getSnapshot().handoffOffered).toBe(false);
    await store.actions.handoff();
    expect(presses(server)).toHaveLength(1);
    expect(words(store.getSnapshot())).toEqual({
      handoff: 'unavailable',
      handoffMessage: 'Back at 9:00.',
      handoffLink: undefined,
    });
  });

  it("sends the chat's language for a bot with handoff.unavailable, also after a switch", async () => {
    const { server, store } = await ready(
      { answer: answers(undefined, undefined), handoff: () => ({ state: 'unavailable' }) },
      { config: { handoffUnavailable: { hidesButton: false } } },
    );
    await store.actions.send('Hi');
    await store.actions.handoff();
    expect(presses(server)[0]?.body).toEqual({
      botId: 'support',
      resumeToken: 'resume-1',
      locale: 'en',
    });
    expect(await store.setLocale('pl')).toBe(true);
    await store.actions.send('Cześć');
    await store.actions.handoff();
    expect(presses(server)[1]?.body).toEqual({
      botId: 'support',
      resumeToken: 'resume-1',
      locale: 'pl',
    });
  });

  it('sends no language for a bot without it', async () => {
    const { server, store } = await ready({ handoff: () => ({ state: 'sent' }) });
    await store.actions.send('Hi');
    await store.actions.handoff();
    expect(presses(server)[0]?.body).toEqual({ botId: 'support', resumeToken: 'resume-1' });
  });

  it('shows the words and the link of the answer, and the form for a message', async () => {
    const { store } = await ready({
      handoff: () => ({
        state: 'requested',
        form: { name: 'contact', handle: 'form-9', purpose: 'message' },
        message: 'Leave us a message.',
        link: LINK,
      }),
      submitForm: () => ({ state: 'sent', handoff: 'saved' }),
    });
    await store.actions.send('Hi');
    await store.actions.handoff();
    expect(latest(store.getSnapshot())).toMatchObject({
      handoff: 'requested',
      handoffMessage: 'Leave us a message.',
      handoffLink: LINK,
      forms: [{ handle: 'form-9', purpose: 'message', state: 'open' }],
    });
    // Sent: the words the form showed stay with its outcome.
    await store.actions.submitForm('form-9', { email: 'anna@example.com' });
    expect(words(store.getSnapshot())).toEqual({
      handoff: 'saved',
      handoffMessage: 'Leave us a message.',
      handoffLink: LINK,
    });
  });

  it('restores the earlier state and words when a press fails', async () => {
    let tries = 0;
    const { store } = await ready({
      handoff: () =>
        ++tries === 1
          ? { state: 'unavailable', message: 'Back at 9:00.', link: LINK }
          : Response.json(
              {
                error: {
                  code: 'rate_limited',
                  message: 'Too many messages. Please wait a moment.',
                },
              },
              { status: 429 },
            ),
    });
    await store.actions.send('Hi');
    await store.actions.handoff();
    const before = words(store.getSnapshot());
    expect(before.handoffMessage).toBe('Back at 9:00.');
    const pressing = store.actions.handoff();
    // A new handoff starts without them.
    expect(words(store.getSnapshot())).toEqual({
      handoff: 'requested',
      handoffMessage: undefined,
      handoffLink: undefined,
    });
    await pressing;
    expect(words(store.getSnapshot())).toEqual(before);
    expect(store.getSnapshot().error).toBe('Too many messages. Please wait a moment.');
  });

  it.each([
    ['a message with a control character', { message: 'Back\u0007 at 9:00.' }],
    ['an http: link', { link: { url: 'http://example.com/book', label: 'Book' } }],
    ['a link with a user name', { link: { url: 'https://ann@example.com/', label: 'Book' } }],
    ['a link without a label', { link: { url: 'https://example.com/book' } }],
  ])('treats an answer with %s as a failed press', async (_name, broken) => {
    const { store } = await ready({ handoff: () => ({ state: 'unavailable', ...broken }) });
    await store.actions.send('Hi');
    await store.actions.handoff();
    expect(words(store.getSnapshot())).toEqual({
      handoff: undefined,
      handoffMessage: undefined,
      handoffLink: undefined,
    });
    expect(store.getSnapshot().error).toBe(
      'The assistant is temporarily unavailable. Please try again.',
    );
  });
});

describe('a press while the handoff’s form is open (ADR-0056, decision 2)', () => {
  const formAnswer = () => ({
    state: 'requested',
    form: { name: 'contact', handle: 'form-9', purpose: 'message' },
    message: 'Leave us a message.',
  });

  it('moves focus to the form under the latest answer, or an older one, and sends nothing', async () => {
    const { server, store } = await ready({
      answer: answers(undefined, undefined),
      handoff: formAnswer,
    });
    const focused: boolean[] = [];
    store.onFocus('form:form-9', (explicit) => focused.push(explicit) > 0);
    await store.actions.send('Hi');
    await store.actions.handoff();
    expect(presses(server)).toHaveLength(1);
    const shown = store.getSnapshot().messages;

    await store.actions.handoff();
    expect(focused).toEqual([true]);
    expect(presses(server)).toHaveLength(1);
    // Nothing changes, and nothing says the visitor already asked.
    expect(store.getSnapshot().messages).toBe(shown);
    expect(store.getSnapshot().error).toBeUndefined();

    await store.actions.send('Another question');
    await store.actions.handoff();
    expect(focused).toEqual([true, true]);
    expect(presses(server)).toHaveLength(1);
    expect(latest(store.getSnapshot())?.handoff).toBeUndefined();
    expect(store.getSnapshot().messages.flatMap((m) => m.forms ?? [])).toHaveLength(1);
  });

  it('sends nothing while the form is being sent, or while a request runs', async () => {
    let send: (value: unknown) => void = () => {};
    let answer: (value: unknown) => void = () => {};
    let tries = 0;
    const { server, store } = await ready({
      answer: answers(undefined, undefined),
      handoff: () =>
        ++tries === 1
          ? formAnswer()
          : new Promise((resolve) => {
              answer = resolve;
            }),
      submitForm: () =>
        new Promise((resolve) => {
          send = resolve;
        }),
    });
    const focused: boolean[] = [];
    store.onFocus('form:form-9', (explicit) => focused.push(explicit) > 0);
    await store.actions.send('Hi');
    await store.actions.handoff();
    const sending = store.actions.submitForm('form-9', { email: 'anna@example.com' });
    await store.actions.handoff();
    expect(focused).toEqual([]);
    expect(presses(server)).toHaveLength(1);
    send({ state: 'sent', handoff: 'saved' });
    await sending;
    // A sent form waits for nothing: the next press under a new answer asks again.
    await store.actions.send('Another question');
    const asking = store.actions.handoff();
    await until(store, () => presses(server).length === 2);
    await store.actions.handoff();
    expect(presses(server)).toHaveLength(2);
    answer({ state: 'limited' });
    await asking;
    expect(latest(store.getSnapshot())?.handoff).toBe('limited');
  });

  it('asks again for a handoff whose form expired', async () => {
    const { server, store } = await ready(
      {
        history: [
          said('h1', 'user'),
          said('h2', 'assistant', {
            handoff: { state: 'requested' },
            forms: [{ callId: 'c1', name: 'contact', purpose: 'handoff', state: 'expired' }],
          }),
        ],
        handoff: () => ({ state: 'sent' }),
      },
      { stored: true },
    );
    await store.actions.handoff();
    expect(presses(server)).toHaveLength(1);
    expect(latest(store.getSnapshot())?.handoff).toBe('sent');
  });

  it('asks the server when the open form is on a page not loaded, and shows the form it returns', async () => {
    const { server, store } = await ready(
      {
        historyPage: (before) =>
          before
            ? {
                messages: [
                  said('m1', 'user'),
                  said('m2', 'assistant', {
                    handoff: { state: 'requested', message: 'Leave us a message.' },
                    forms: [
                      {
                        callId: 'c1',
                        name: 'contact',
                        purpose: 'message',
                        state: 'open',
                        handle: 'form-9',
                      },
                    ],
                  }),
                ],
              }
            : { messages: [said('m3', 'user'), said('m4', 'assistant')], before: 'c1' },
        handoff: () => ({ ...formAnswer(), form: { ...formAnswer().form, handle: 'form-10' } }),
      },
      { stored: true },
    );
    await store.actions.handoff();
    expect(presses(server)).toHaveLength(1);
    expect(latest(store.getSnapshot())).toMatchObject({
      id: 'm4',
      handoff: 'requested',
      handoffMessage: 'Leave us a message.',
      forms: [{ handle: 'form-10', purpose: 'message', state: 'open' }],
    });
  });
});
