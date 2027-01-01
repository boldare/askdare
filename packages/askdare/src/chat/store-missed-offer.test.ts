import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryMessage, HistoryResponse } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import type { ChatConfig } from './config';
import type { ChatState } from './state';
import { memoryStorage } from './storage';
import { createChatStore } from './store';
import { type FakeServerOptions, fakeServer, testClient, testConfig } from './testing/fake-server';

/*
 * The offer after a live chat nobody joined (ADR-0056, decision 4) in the store: `POST /live`
 * carries no words, so the chat reads the latest history page once after `missed` and puts the
 * offer in right after the missed line.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      hidden: false,
      visibilityState: 'visible',
      defaultView: new EventTarget(),
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

const AFTER_MISSED = { hidesButton: false, afterMissed: true } as const;
const WORDS = 'We are back on Monday at 9:00.';

const said = (id: string, role: 'user' | 'assistant', extra: Partial<HistoryMessage> = {}) =>
  ({ id, role, text: `Text of ${id}`, citations: [], attachments: 0, ...extra }) as HistoryMessage;

/** The page as the chat loads it: the answer that asked, with the chat waiting. */
const waitingPage: HistoryResponse = {
  messages: [said('h1', 'user'), said('h2', 'assistant', { handoff: { state: 'waiting' } })],
};

/** The offer's entry, as the server's history has it. */
const offer = (extra: Partial<HistoryMessage> = {}): HistoryMessage => ({
  id: 'itm_offer',
  role: 'assistant',
  text: '',
  citations: [],
  attachments: 0,
  handoff: { state: 'requested', message: WORDS },
  forms: [{ callId: 'hm_1', name: 'note', purpose: 'message', state: 'open', handle: 'h-offer' }],
  ...extra,
});

/** The page after the chat was missed, with `entry` after the missed line. */
const missedPage = (...entry: HistoryMessage[]): HistoryResponse => ({
  messages: [
    said('h1', 'user'),
    said('h2', 'assistant', {
      handoff: { state: 'missed' },
      notices: [
        { state: 'waiting', at: 1 },
        { state: 'missed', at: 2 },
      ],
    }),
    ...entry,
  ],
});

async function ready(
  live: readonly LiveResponse[],
  /** The latest page after the first load, by the resume token it was asked with. */
  later: (resumeToken: unknown) => HistoryResponse | Response | Promise<HistoryResponse | Response>,
  config: Partial<ChatConfig> = { handoff: true, handoffUnavailable: AFTER_MISSED },
  {
    first = waitingPage,
    handoff,
    hold,
  }: Pick<FakeServerOptions, 'handoff'> & {
    readonly first?: HistoryResponse;
    /** Each answer of `POST /live` waits for it. */
    readonly hold?: () => Promise<void>;
  } = {},
) {
  const storage = memoryStorage();
  storage.set('askdare:support:resume', 'resume-1');
  let loads = 0;
  let reads = 0;
  const options: FakeServerOptions = {
    historyPage: (_before, resumeToken) => {
      loads += 1;
      return loads === 1 ? first : later(resumeToken);
    },
    live: async () => {
      const answer = live[Math.min(reads, live.length - 1)];
      reads += 1;
      await hold?.();
      return answer;
    },
    ...(handoff ? { handoff } : {}),
  };
  const server = fakeServer(options);
  const store = createChatStore(testConfig(config), { client: testClient(server, storage) });
  const focused: string[] = [];
  store.onFocus('input', () => {
    focused.push('input');
    return true;
  });
  store.onFocus('form:h-offer', () => {
    focused.push('form');
    return true;
  });
  store.start();
  await until(store, (state) => state.phase === 'ready');
  const histories = () => server.requests.filter((request) => request.path === '/history');
  return { server, store, storage, histories, focused };
}

const ids = (state: ChatState) => state.messages.map((message) => message.id);
const WAITING: LiveResponse = { state: 'waiting', messages: [] };
const MISSED: LiveResponse = { state: 'missed', messages: [] };

describe('the offer after a missed chat', () => {
  it('is read once after missed and put in right after the missed line, and focus stays', async () => {
    const { store, histories, focused } = await ready([WAITING, MISSED], () => missedPage(offer()));
    expect(histories()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(store.getSnapshot().messages.at(-1)?.handoff).toBe('waiting');
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.length === 3);
    expect(histories()).toHaveLength(2);
    expect(ids(store.getSnapshot())).toEqual(['h1', 'h2', 'itm_offer']);
    const [, asked, entry] = store.getSnapshot().messages;
    expect(asked?.handoff).toBe('missed');
    expect(asked?.notices?.at(-1)?.state).toBe('missed');
    expect(entry).toMatchObject({
      role: 'assistant',
      text: '',
      status: 'done',
      handoff: 'requested',
      handoffMessage: WORDS,
      forms: [{ name: 'note', purpose: 'message', state: 'open', handle: 'h-offer' }],
    });
    expect(focused).toEqual([]);
    expect(store.getSnapshot().error).toBeUndefined();
    // Never again for this chat: no more reads of either kind.
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(histories()).toHaveLength(2);
  });

  it('goes after the missed line, not at the end, when the visitor wrote on meanwhile', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The page comes back only once the visitor's next message and its answer show.
    const { store } = await ready([MISSED], async () => {
      await held;
      return missedPage(offer());
    });
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.at(1)?.handoff === 'missed');
    await store.actions.send('Thanks anyway');
    await until(store, (state) => state.messages.length === 4);
    release?.();
    await until(store, (state) => state.messages.length === 5);
    const shown = ids(store.getSnapshot());
    expect(shown.slice(0, 3)).toEqual(['h1', 'h2', 'itm_offer']);
    expect(store.getSnapshot().messages.at(3)?.text).toBe('Thanks anyway');
  });

  it('reads nothing for a bot without afterMissed, and nothing for a chat that ended', async () => {
    for (const config of [
      { handoff: true as const },
      { handoff: true as const, handoffUnavailable: { hidesButton: true } },
    ]) {
      const { store, histories } = await ready([MISSED], () => missedPage(offer()), config);
      await vi.advanceTimersByTimeAsync(3_000);
      await settle();
      expect(store.getSnapshot().messages.at(1)?.handoff).toBe('missed');
      expect(histories()).toHaveLength(1);
      expect(ids(store.getSnapshot())).toEqual(['h1', 'h2']);
      store.stop();
    }
    const ended: LiveResponse = { state: 'ended', messages: [] };
    const { store, histories } = await ready([ended], () => missedPage(offer()));
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(store.getSnapshot().messages.at(1)?.handoff).toBe('ended');
    expect(histories()).toHaveLength(1);
  });

  it('changes nothing when the read fails or the page has no offer yet, and reads once', async () => {
    const pages: [string, () => HistoryResponse | Response][] = [
      ['failed', () => new Response('{}', { status: 500 })],
      ['without', () => missedPage()],
      [
        'a person',
        () =>
          missedPage(
            said('p1', 'assistant', {
              author: 'person',
              text: '',
              handoff: { state: 'unavailable' },
            }),
          ),
      ],
      [
        'with text',
        () => missedPage(said('a3', 'assistant', { handoff: { state: 'unavailable' } })),
      ],
      ['live', () => missedPage(offer({ handoff: { state: 'ended' } }))],
    ];
    for (const [name, later] of pages) {
      const { store, histories } = await ready([MISSED], later);
      await vi.advanceTimersByTimeAsync(3_000);
      await settle();
      expect(histories(), name).toHaveLength(2);
      expect(ids(store.getSnapshot()), name).toEqual(['h1', 'h2']);
      expect(store.getSnapshot().messages.at(1)?.handoff, name).toBe('missed');
      expect(store.getSnapshot().error, name).toBeUndefined();
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
      expect(histories(), name).toHaveLength(2);
      store.stop();
    }
  });

  it('puts in an offer without a form as it is, and not one already shown', async () => {
    const plain = offer({ handoff: { state: 'unavailable', message: WORDS } });
    const { forms: _forms, ...bare } = plain;
    const { store } = await ready([MISSED], () => missedPage(bare));
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.length === 3);
    expect(store.getSnapshot().messages[2]).toMatchObject({
      handoff: 'unavailable',
      handoffMessage: WORDS,
    });
    expect(store.getSnapshot().messages[2]).not.toHaveProperty('forms');
  });

  it('takes a press after the offer on the offer, where the history puts it', async () => {
    const { forms: _forms, ...bare } = offer({ handoff: { state: 'unavailable', message: WORDS } });
    const { store, server } = await ready([MISSED, WAITING], () => missedPage(bare), undefined, {
      handoff: () => ({ state: 'waiting' }),
    });
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.length === 3);
    await store.actions.handoff();
    const [, asked, entry] = store.getSnapshot().messages;
    expect(asked?.handoff).toBe('missed');
    expect(entry).toMatchObject({ id: 'itm_offer', handoff: 'waiting' });
    expect(entry?.notices?.map((notice) => notice.state)).toEqual(['waiting']);
    // The chat waits, so the chat reads it.
    const reads = () => server.requests.filter((request) => request.path === '/live').length;
    const before = reads();
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(reads()).toBeGreaterThan(before);
  });

  it('reads a chat asked for after the offer when a reload shows it on the offer', async () => {
    const { forms: _forms, ...bare } = offer({
      handoff: { state: 'waiting' },
      notices: [{ state: 'waiting', at: 3 }],
    });
    const person = said('p1', 'assistant', { author: 'person', text: 'Hi there' });
    const { store, server } = await ready(
      [{ state: 'live', messages: [person] }],
      () => missedPage(bare),
      undefined,
      { first: missedPage(bare) },
    );
    expect(store.getSnapshot().messages.at(-1)?.handoff).toBe('waiting');
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.length === 4);
    expect(server.requests.filter((request) => request.path === '/live')).toHaveLength(1);
    const [, asked, entry, reply] = store.getSnapshot().messages;
    expect(asked?.handoff).toBe('missed');
    expect(entry?.handoff).toBe('live');
    expect(reply).toMatchObject({ author: 'person', text: 'Hi there' });
  });

  it('reads the conversation shown and stays on it when another tab stored its own', async () => {
    const { forms: _mine, ...mine } = offer({ handoff: { state: 'unavailable', message: WORDS } });
    const { forms: _theirs, ...theirs } = offer({
      id: 'itm_offer_y',
      handoff: { state: 'unavailable' },
    });
    const { store, server, storage } = await ready(
      [WAITING, MISSED],
      (token) => missedPage(token === 'resume-1' ? mine : theirs),
      undefined,
      { handoff: () => ({ state: 'unavailable' }) },
    );
    // Another tab of this browser starts a conversation of its own.
    storage.set('askdare:support:resume', 'resume-2');
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    await vi.advanceTimersByTimeAsync(3_000);
    await until(store, (state) => state.messages.length === 3);
    expect(ids(store.getSnapshot())).toEqual(['h1', 'h2', 'itm_offer']);
    await store.actions.handoff();
    const tokens = (path: string) =>
      server.requests
        .filter((request) => request.path === path)
        .map((request) => request.body['resumeToken']);
    expect(tokens('/history')).toEqual(['resume-1', 'resume-1']);
    expect(tokens('/handoff')).toEqual(['resume-1']);
    expect(new Set(tokens('/live'))).toEqual(new Set(['resume-1']));
  });

  it('reads the offer once when two reads both answer missed', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { store, server, histories } = await ready(
      [MISSED],
      () => missedPage(offer()),
      undefined,
      { hold: () => gate },
    );
    // The poll's read and the visitor's message to the person are both on their way.
    await vi.advanceTimersByTimeAsync(3_000);
    const sent = store.actions.send('Anyone there?');
    await settle();
    expect(server.requests.filter((request) => request.path === '/live')).toHaveLength(2);
    release();
    await sent;
    await until(store, (state) => state.messages.some((message) => message.id === 'itm_offer'));
    await settle();
    expect(histories()).toHaveLength(2);
    expect(ids(store.getSnapshot()).filter((id) => id === 'itm_offer')).toHaveLength(1);
  });

  it("doesn't put in an entry that shows already", async () => {
    const shown = said('o1', 'assistant', { text: '' });
    const { store, histories } = await ready(
      [MISSED],
      () => missedPage({ ...shown, handoff: { state: 'unavailable', message: WORDS } }),
      undefined,
      { first: { messages: [...waitingPage.messages, shown] } },
    );
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(histories()).toHaveLength(2);
    expect(ids(store.getSnapshot())).toEqual(['h1', 'h2', 'o1']);
  });
});
