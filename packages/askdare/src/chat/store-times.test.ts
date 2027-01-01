import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryMessage, HistoryResponse } from '../protocol/history';
import type { ChatState } from './state';
import { memoryStorage, type SafeStorage } from './storage';
import { createChatStore } from './store';
import {
  echo,
  type FakeServerOptions,
  fakeServer,
  testClient,
  testConfig,
} from './testing/fake-server';

/*
 * When messages were written (ADR-0058, decision 1): a message of this visit takes the page's
 * clock until the history has the store's time, and a history without times makes none up.
 */

/** The page's clock while the visitor writes. */
const PAGE = new Date(2026, 11, 31, 14, 5).getTime();
/** When the conversation store wrote the messages, a little before the page saw them. */
const STORED = new Date(2026, 11, 31, 14, 4, 58).getTime();

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function until(store: { getSnapshot(): ChatState }, check: (state: ChatState) => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check(store.getSnapshot())) return;
    await settled();
  }
  throw new Error(`State never matched: ${JSON.stringify(store.getSnapshot())}`);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(PAGE);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const said = (
  id: string,
  role: 'user' | 'assistant',
  text: string,
  at?: number,
): HistoryMessage => ({
  id,
  role,
  text,
  citations: [],
  attachments: 0,
  ...(at === undefined ? {} : { at }),
});

async function started(options: FakeServerOptions, storage: SafeStorage = memoryStorage()) {
  const server = fakeServer(options);
  const store = createChatStore(testConfig(), { client: testClient(server, storage) });
  store.start();
  await until(store, (state) => state.phase === 'ready');
  return { server, store };
}

const times = (state: ChatState) => state.messages.map(({ id, at }) => [id, at]);

describe('the page’s clock', () => {
  it('times the visitor’s message when it is sent, and an answer at its start', async () => {
    const { store } = await started({
      answer: (text) => {
        // The answer starts a minute after the visitor sent the message.
        vi.setSystemTime(PAGE + 60_000);
        return echo(text);
      },
    });
    await store.actions.send('Hello');
    expect(times(store.getSnapshot())).toEqual([
      ['local_1', PAGE],
      ['msg_1', PAGE + 60_000],
    ]);
  });
});

describe('a reload', () => {
  const RESUME = 'askdare:support:resume';

  it('takes the store’s times from the history, in place of the page’s', async () => {
    const storage = memoryStorage();
    const first = await started({}, storage);
    await first.store.actions.send('Hello');
    expect(times(first.store.getSnapshot())).toEqual([
      ['local_1', PAGE],
      ['msg_1', PAGE],
    ]);
    expect(storage.get(RESUME)).toBe('resume-1');

    vi.setSystemTime(PAGE + 3_600_000);
    const { store } = await started(
      {
        history: [
          said('h1', 'user', 'Hello', STORED),
          said('h2', 'assistant', 'You said: Hello', STORED + 1_500),
        ],
      },
      storage,
    );
    expect(times(store.getSnapshot())).toEqual([
      ['h1', STORED],
      ['h2', STORED + 1_500],
    ]);
  });

  it('makes no time up when the history has none, as on OpenAI Conversations', async () => {
    const storage = memoryStorage();
    storage.set(RESUME, 'resume-1');
    const { store } = await started(
      { history: [said('h1', 'user', 'Hello'), said('h2', 'assistant', 'You said: Hello')] },
      storage,
    );
    expect(times(store.getSnapshot())).toEqual([
      ['h1', undefined],
      ['h2', undefined],
    ]);
    expect(store.getSnapshot().messages[0]).not.toHaveProperty('at');
  });

  it('gives an older page the store’s times, or none', async () => {
    const storage = memoryStorage();
    storage.set(RESUME, 'resume-1');
    const PAGES: Readonly<Record<string, HistoryResponse>> = {
      latest: {
        messages: [said('m3', 'user', 'Third', STORED), said('m4', 'assistant', 'Fourth')],
        before: 'c1',
      },
      c1: {
        messages: [
          said('m1', 'user', 'First', STORED - 86_400_000),
          said('m2', 'assistant', 'Second'),
        ],
      },
    };
    const { store } = await started(
      { historyPage: (before) => PAGES[before ?? 'latest'] ?? { messages: [] } },
      storage,
    );
    await store.actions.loadEarlier();
    expect(times(store.getSnapshot())).toEqual([
      ['m1', STORED - 86_400_000],
      ['m2', undefined],
      ['m3', STORED],
      ['m4', undefined],
    ]);
  });

  it('takes a lost answer’s time from the history, or none, and keeps the visitor’s', async () => {
    for (const at of [STORED, undefined]) {
      const { store } = await started({
        // The answer's start and its first words, then the stream drops, and can't be resumed.
        answer: (text) => echo(text).slice(0, 3),
        historyPage: () => ({
          messages: [
            said('h1', 'user', 'Hi', STORED),
            said('h2', 'assistant', 'The whole answer.', at),
          ],
        }),
      });
      await store.actions.send('Hi');
      expect(store.getSnapshot().messages.at(-1)?.text).toBe('The whole answer.');
      expect(times(store.getSnapshot())).toEqual([
        ['local_1', PAGE],
        ['msg_1', at],
      ]);
    }
  });
});
