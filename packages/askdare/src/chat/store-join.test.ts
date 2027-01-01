import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryMessage } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import { encodeComment, encodeEvent } from '../protocol/sse';
import type { ChatConfig } from './config';
import type { ChatMessage, ChatState } from './state';
import { memoryStorage } from './storage';
import { createChatStore } from './store';
import {
  echo,
  type FakeServerOptions,
  fakeServer,
  testClient,
  testConfig,
} from './testing/fake-server';

/*
 * The reads before a chat (ADR-0055, decision 8): for a bot whose conversations a person from the
 * team may join though nobody asked, the chat reads `POST /live` every `liveJoin.checkSeconds`
 * while it is visible, no answer streams and it knows of no live chat, for 10 minutes after the
 * last message.
 */

type Page = EventTarget & {
  hidden: boolean;
  visibilityState: 'visible' | 'hidden';
  defaultView: EventTarget;
};
let page: Page;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  page = Object.assign(new EventTarget(), {
    hidden: false,
    visibilityState: 'visible' as const,
    defaultView: new EventTarget(),
  });
  vi.stubGlobal('document', page);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SECOND = 1_000;
const MINUTE = 60_000;

async function until(store: { getSnapshot(): ChatState }, check: (state: ChatState) => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check(store.getSnapshot())) return;
    await vi.advanceTimersByTimeAsync(0);
  }
  throw new Error(`State never matched: ${JSON.stringify(store.getSnapshot())}`);
}

const settle = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await vi.advanceTimersByTimeAsync(0);
};

const setVisible = (visible: boolean): void => {
  page.hidden = !visible;
  page.visibilityState = visible ? 'visible' : 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
};

const person = (id: string, text: string, name?: string): HistoryMessage => ({
  id,
  role: 'assistant',
  text,
  citations: [],
  attachments: 0,
  author: 'person',
  ...(name ? { name } : {}),
});

/** A conversation with an answer, and no live chat known. */
const answered = (handoff?: HistoryMessage['handoff']): HistoryMessage[] => [
  { id: 'h1', role: 'user', text: 'Where is my order?', citations: [], attachments: 0 },
  {
    id: 'h2',
    role: 'assistant',
    text: 'It left the warehouse.',
    citations: [],
    attachments: 0,
    ...(handoff ? { handoff } : {}),
  },
];

const joining = (checkSeconds: number | false): ChatConfig =>
  testConfig({ liveJoin: checkSeconds === false ? {} : { checkSeconds } });

async function ready(options: FakeServerOptions, config: ChatConfig) {
  const storage = memoryStorage();
  storage.set('askdare:support:resume', 'resume-1');
  const server = fakeServer(options);
  const store = createChatStore(config, { client: testClient(server, storage) });
  store.start();
  await until(store, (state) => state.phase === 'ready');
  const reads = () => server.requests.filter((request) => request.path === '/live');
  return { server, store, reads };
}

/** A `POST /live` that answers from a list, one answer per request, then the last one again. */
function answers(...list: LiveResponse[]) {
  let index = 0;
  return (): LiveResponse => {
    const answer = list[Math.min(index, list.length - 1)];
    index += 1;
    return answer as LiveResponse;
  };
}

const nobody = (): LiveResponse => ({ state: 'ended', messages: [], after: 'c0' });

/** Each live line as `message:state[:name]`. */
const lines = (messages: readonly ChatMessage[]) =>
  messages.flatMap(({ id, notices }) =>
    (notices ?? []).map(({ state, name }) => `${id}:${state}${name ? `:${name}` : ''}`),
  );

describe('the reads before a chat', () => {
  it.each([5, 15, 60])('reads every %i s', async (seconds) => {
    const { reads } = await ready({ history: answered(), live: nobody }, joining(seconds));
    await vi.advanceTimersByTimeAsync(seconds * SECOND - 1);
    expect(reads()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toHaveLength(1);
    expect(reads()[0]?.body).toMatchObject({ botId: 'support', resumeToken: 'resume-1' });
    await vi.advanceTimersByTimeAsync(seconds * SECOND);
    expect(reads()).toHaveLength(2);
    expect(reads()[1]?.body).toMatchObject({ after: 'c0' });
  });

  it('never reads without liveJoin or with checkSeconds: false', async () => {
    for (const config of [testConfig(), joining(false)]) {
      const { store, reads } = await ready({ history: answered(), live: nobody }, config);
      await vi.advanceTimersByTimeAsync(11 * MINUTE);
      expect(reads()).toHaveLength(0);
      store.stop();
    }
  });

  it('never reads while the page is hidden, or while an answer streams', async () => {
    const hidden = await ready({ history: answered(), live: nobody }, joining(5));
    setVisible(false);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(hidden.reads()).toHaveLength(0);
    hidden.store.stop();
    setVisible(true);

    let answer = (_response: Response): void => {};
    const holdMessages = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { store, reads } = await ready(
      { history: answered(), live: nobody, holdMessages },
      joining(5),
    );
    const sending = store.actions.send('And the invoice?');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(store.getSnapshot().busy).toBe(true);
    expect(reads()).toHaveLength(0);
    const events = echo('And the invoice?');
    answer(
      new Response(
        encodeComment('ok') + events.map((event, index) => encodeEvent(event, index + 1)).join(''),
        { headers: { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' } },
      ),
    );
    await sending;
    expect(store.getSnapshot().busy).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(reads()).toHaveLength(1);
  });

  it('keeps one read at a time, and stops on a new conversation', async () => {
    let open = 0;
    let most = 0;
    const { store, reads } = await ready(
      {
        history: answered(),
        live: async (_body, signal) => {
          open += 1;
          most = Math.max(most, open);
          await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
          open -= 1;
          return nobody();
        },
      },
      joining(5),
    );
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(reads()).toHaveLength(1);
    expect(most).toBe(1);
    await store.actions.newConversation();
    await settle();
    expect(open).toBe(0);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(reads()).toHaveLength(1);
  });

  it('stops on stop(), and on a sign-out', async () => {
    const stopped = await ready({ history: answered(), live: nobody }, joining(5));
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(stopped.reads()).toHaveLength(1);
    stopped.store.stop();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(stopped.reads()).toHaveLength(1);

    const storage = memoryStorage();
    storage.set('askdare:support:resume:user-a', 'resume-a');
    const server = fakeServer({
      identityKey: (token) => `user-${token}`,
      history: answered(),
      live: nobody,
    });
    const store = createChatStore(joining(5), { client: testClient(server, storage) });
    store.identify('a');
    store.start();
    await until(store, (state) => state.phase === 'ready' && state.messages.length > 0);
    const reads = () => server.requests.filter((request) => request.path === '/live');
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    expect(reads()).toHaveLength(1);
    store.identify(null);
    await until(store, (state) => state.phase === 'ready' && state.messages.length === 0);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(reads()).toHaveLength(1);
  });

  it('reads once at once when the page shows again, also after the ten minutes', async () => {
    const { reads } = await ready({ history: answered(), live: nobody }, joining(15));
    setVisible(false);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reads()).toHaveLength(0);
    setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(reads()).toHaveLength(2);
    setVisible(false);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toHaveLength(3);
    // Past the ten minutes: that one read only.
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reads()).toHaveLength(3);
  });

  it('stops ten minutes after the last message, and starts again with a new one', async () => {
    const { store, reads } = await ready({ history: answered(), live: nobody }, joining(15));
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    // At 15, 30 … 585 s: the read due at 600 s would come ten minutes after the load.
    expect(reads()).toHaveLength(39);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reads()).toHaveLength(39);
    await store.actions.send('One more thing');
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(reads()).toHaveLength(40);
  });

  it('counts the ten minutes from the newest time of a message shown', async () => {
    const history = answered();
    const later = { ...history[1], at: Date.now() + 5 * MINUTE } as HistoryMessage;
    const { reads } = await ready(
      { history: [history[0] as HistoryMessage, later], live: nobody },
      joining(60),
    );
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(reads()).toHaveLength(14);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reads()).toHaveLength(14);
  });

  it('counts the ten minutes again from a read that brought a message, whatever its time', async () => {
    const at = Date.now();
    let brought = false;
    const { store, reads } = await ready(
      {
        history: answered(),
        // A colleague joined and ended between two reads: the read nine minutes in brings it all.
        live: () => {
          const late = Date.now() >= at + 9 * MINUTE && !brought;
          brought ||= late;
          return {
            state: 'ended',
            messages: late ? [{ ...person('p1', 'Sorry, wrong chat.'), at }] : [],
            after: 'c1',
          };
        },
      },
      joining(60),
    );
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(reads()).toHaveLength(9);
    expect(store.getSnapshot().messages.at(-1)).toMatchObject({ id: 'p1', at });
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(reads()).toHaveLength(18);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reads()).toHaveLength(18);
  });

  it('goes to the 3 s reads once a person joined', async () => {
    const { store, reads } = await ready(
      {
        history: answered(),
        live: answers(
          nobody(),
          { state: 'live', messages: [person('p1', 'Hi, Tom here.', 'Tom')], after: 'c1' },
          { state: 'live', messages: [], after: 'c1' },
        ),
      },
      joining(15),
    );
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(reads()).toHaveLength(2);
    expect(store.getSnapshot().messages.at(-1)).toMatchObject({ id: 'p1', author: 'person' });
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(reads()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(reads()).toHaveLength(4);
  });
});

describe('a person who joined though nobody asked', () => {
  it('shows the joined line, and again for a second join after an end', async () => {
    const { store, reads } = await ready(
      {
        history: answered(),
        live: answers(
          { state: 'live', messages: [person('p1', 'Hi, Tom here.', 'Tom')], after: 'c1' },
          { state: 'ended', messages: [], after: 'c2' },
          { state: 'live', messages: [person('p2', 'Eva here.', 'Eva')], after: 'c3' },
          { state: 'live', messages: [], after: 'c3' },
        ),
      },
      joining(15),
    );
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    let state = store.getSnapshot();
    expect(state.messages.map((message) => message.id)).toEqual(['h1', 'h2', 'p1']);
    expect(state.messages[1]?.handoff).toBe('live');
    expect(lines(state.messages)).toEqual(['h2:live:Tom']);
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(lines(store.getSnapshot().messages)).toEqual(['h2:live:Tom', 'p1:ended:Tom']);
    // The chat is over: the reads before a chat take over again.
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(reads()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(12 * SECOND);
    expect(reads()).toHaveLength(3);
    state = store.getSnapshot();
    expect(state.messages.map((message) => message.id)).toEqual(['h1', 'h2', 'p1', 'p2']);
    expect(lines(state.messages)).toEqual(['h2:live:Tom', 'p1:ended:Tom', 'p1:live:Eva']);
    // Once each: a quiet read adds no line.
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(reads()).toHaveLength(4);
    expect(lines(store.getSnapshot().messages)).toHaveLength(3);
  });

  it('adds no joined line on the read after a load: the chat is on an older page, line included', async () => {
    const { store, reads } = await ready(
      {
        historyPage: (before) => ({
          messages: before ? [] : answered(),
          ...(before ? {} : { before: 'older' }),
        }),
        live: () => ({ state: 'live', messages: [], after: 'c1' }),
      },
      testConfig({ handoff: true, liveJoin: { checkSeconds: 15 } }),
    );
    await settle();
    expect(reads()).toHaveLength(1);
    const { messages } = store.getSnapshot();
    expect(messages.at(-1)).toMatchObject({ id: 'h2', handoff: 'live' });
    expect(lines(messages)).toEqual([]);
  });

  it('shows the joined line after a 409 hand-over, also with checkSeconds: false', async () => {
    const { store, reads } = await ready(
      {
        history: answered(),
        answer: () =>
          Response.json(
            {
              error: {
                code: 'live_chat',
                message: 'A person from the team is handling this chat.',
              },
            },
            { status: 409 },
          ),
        live: () => ({ state: 'live', messages: [person('p1', 'Tom here.', 'Tom')], after: 'c1' }),
      },
      joining(false),
    );
    await store.actions.send('Hello?');
    expect(reads()).toHaveLength(1);
    expect(reads()[0]?.body).toMatchObject({ text: 'Hello?' });
    const { messages, error } = store.getSnapshot();
    expect(error).toBeUndefined();
    expect(messages.map(({ id, role, handoff }) => [role, handoff, id === 'h2'])).toEqual([
      ['user', undefined, false],
      ['assistant', 'live', true],
      ['user', undefined, false],
      ['assistant', undefined, false],
    ]);
    expect(lines(messages)).toEqual(['h2:live:Tom']);
  });

  it('leaves a one-way sent state as it was after an ended or missed read', async () => {
    for (const state of ['ended', 'missed'] as const) {
      const { store, reads } = await ready(
        { history: answered({ state: 'sent' }), live: () => ({ state, messages: [] }) },
        joining(5),
      );
      const before = store.getSnapshot().messages;
      await vi.advanceTimersByTimeAsync(10 * SECOND);
      expect(reads()).toHaveLength(2);
      const after = store.getSnapshot().messages;
      expect(after[1]?.handoff, state).toBe('sent');
      expect(lines(after), state).toEqual([]);
      expect(after.map((message) => message.id)).toEqual(before.map((message) => message.id));
      store.stop();
    }
  });
});
