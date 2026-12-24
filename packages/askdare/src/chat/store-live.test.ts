import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryMessage } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import type { ChatEvent } from './events';
import type { Recording } from './recorder';
import type { ChatState } from './state';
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
 * A live chat after a handoff (ADR-0044): the chat reads `POST /live` while a person is asked or
 * writing, and the visitor's messages go to them there.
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

/** Lets requests and their answers finish, without letting time pass. */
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

/** A conversation whose answer asked for a person, who is now asked (`waiting`) or writing. */
const handedOff = (state: 'waiting' | 'live'): HistoryMessage[] => [
  { id: 'h1', role: 'user', text: 'I want a person', citations: [], attachments: 0 },
  {
    id: 'h2',
    role: 'assistant',
    text: 'I asked the team.',
    citations: [],
    attachments: 0,
    handoff: { state },
  },
];

async function ready(options: FakeServerOptions, config = testConfig()) {
  const storage = memoryStorage();
  storage.set('askdare:support:resume', 'resume-1');
  const server = fakeServer(options);
  const store = createChatStore(config, { client: testClient(server, storage) });
  const seen: ChatEvent[] = [];
  store.onEvent((event) => seen.push(event));
  store.start();
  await until(store, (state) => state.phase === 'ready');
  const reads = () => server.requests.filter((request) => request.path === '/live');
  return { server, store, seen, reads };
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

/**
 * A `POST /live` whose check takes a time of its own for each text, as `onInput` does: what
 * reached the person, in the order it did. `outcomes` answers a text instead of delivering it.
 */
function checked(
  delays: Readonly<Record<string, number>>,
  outcomes: Readonly<Record<string, () => Response>> = {},
) {
  const arrived: string[] = [];
  const live = async (body: Record<string, unknown>): Promise<unknown> => {
    const text = body['text'];
    if (typeof text !== 'string') return { state: 'live', messages: [] };
    await new Promise((resolve) => setTimeout(resolve, delays[text] ?? 0));
    const outcome = outcomes[text];
    if (outcome) return outcome();
    arrived.push(text);
    return { state: 'live', messages: [] };
  };
  return { arrived, live };
}

const refused = (status: number, code: string, message: string) => () =>
  Response.json({ error: { code, message } }, { status });

describe('the order of messages to a person', () => {
  const texts = (store: { getSnapshot(): ChatState }) =>
    store
      .getSnapshot()
      .messages.filter((message) => message.role === 'user')
      .map((message) => message.text);

  it('is the visitor’s, however long each check takes, and typing never waits', async () => {
    const { arrived, live } = checked({ first: 150, third: 40 });
    const { store } = await ready({ history: handedOff('live'), live });
    const sends = [store.actions.send('first')];
    await vi.advanceTimersByTimeAsync(30);
    // Shown at once, with the field free, although the first is still on its way.
    store.actions.setDraft('second');
    sends.push(store.actions.send());
    expect(texts(store)).toEqual(['I want a person', 'first', 'second']);
    expect(store.getSnapshot()).toMatchObject({ busy: false, draft: '' });
    sends.push(store.actions.send('third'), store.actions.send('fourth'));
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(sends);
    expect(arrived).toEqual(['first', 'second', 'third', 'fourth']);
    expect(texts(store)).toEqual(['I want a person', 'first', 'second', 'third', 'fourth']);
    // Nothing on its way: the next one goes at once.
    const next = store.actions.send('fifth');
    await vi.advanceTimersByTimeAsync(0);
    await next;
    expect(arrived.at(-1)).toBe('fifth');
  });

  it.each([
    ['blocked', refused(422, 'content_blocked', 'No card numbers, please.')],
    ['not delivered', refused(502, 'upstream_error', 'It could not reach the team.')],
    ['lost', () => Promise.reject(new TypeError('Failed to fetch')) as unknown as Response],
  ])('goes on after a message that was %s, which comes back', async (_, outcome) => {
    const { arrived, live } = checked({ first: 150 }, { first: outcome });
    const { store } = await ready({ history: handedOff('live'), live });
    const sends = [store.actions.send('first'), store.actions.send('second')];
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(sends);
    expect(arrived).toEqual(['second']);
    expect(texts(store)).toEqual(['I want a person', 'second']);
    expect(store.getSnapshot().draft).toBe('first');
    expect(store.getSnapshot().error).toBeTruthy();
  });

  it('holds when the chat ends meanwhile: the bot answers each in turn', async () => {
    let over = false;
    const { store, server } = await ready({
      history: handedOff('live'),
      live: async (body) => {
        if (body['text'] === undefined) return { state: over ? 'ended' : 'live', messages: [] };
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        over = true;
        return refused(409, 'live_chat', 'Over.')();
      },
    });
    const sends = [store.actions.send('first')];
    await vi.advanceTimersByTimeAsync(100);
    sends.push(store.actions.send('second'));
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all(sends);
    const asked = server.requests.filter((request) => request.path === '/messages');
    expect(asked.map((request) => request.body['text'])).toEqual(['first', 'second']);
    expect(store.getSnapshot()).toMatchObject({ busy: false, draft: '' });
  });

  it('waits 15 s at most for a message that never settles, and still keeps the rest in order', async () => {
    const { arrived, live } = checked({ stuck: 86_400_000, second: 4_000 });
    const { store } = await ready({ history: handedOff('live'), live });
    for (const text of ['stuck', 'second', 'third']) void store.actions.send(text);
    await vi.advanceTimersByTimeAsync(14_900);
    expect(arrived).toEqual([]);
    // The second goes, once; the third waits for it, not for the first one's 15 s.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(arrived).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(arrived).toEqual(['second', 'third']);
    // A stuck message holds nothing back that is sent later.
    const next = store.actions.send('fourth');
    await vi.advanceTimersByTimeAsync(0);
    await next;
    expect(arrived).toEqual(['second', 'third', 'fourth']);
  });

  it('gives a message back that finds the chat over after others went before it', async () => {
    let first = true;
    const { store, server } = await ready({
      history: handedOff('live'),
      live: async (body) => {
        if (body['text'] === undefined) return { state: 'live', messages: [] };
        if (first) {
          first = false;
          await new Promise((resolve) => setTimeout(resolve, 20_000));
          return refused(409, 'live_chat', 'Over.')();
        }
        return { state: 'live', messages: [] };
      },
    });
    const sends = [store.actions.send('slow'), store.actions.send('second')];
    await vi.advanceTimersByTimeAsync(21_000);
    await Promise.all(sends);
    expect(server.requests.some((request) => request.path === '/messages')).toBe(false);
    expect(store.getSnapshot().draft).toBe('slow');
  });

  it('gives way to delivery when the visitor leaves the page: what waits goes at once', async () => {
    for (const leave of ['the page', 'the chat'] as const) {
      const { arrived, live } = checked({ first: 5_000 });
      const { store, reads } = await ready({ history: handedOff('live'), live });
      void store.actions.send('first');
      void store.actions.send('second');
      void store.actions.send('third');
      await settle();
      expect(arrived).toEqual([]);
      if (leave === 'the page') page.defaultView.dispatchEvent(new Event('pagehide'));
      else store.stop();
      // Without time passing: a page that is going away has none.
      await settle();
      expect(arrived).toEqual(['second', 'third']);
      expect(reads().filter((request) => request.body['text'])).toHaveLength(3);
      store.stop();
      await vi.advanceTimersByTimeAsync(10_000);
    }
  });

  it('never carries a waiting message over to another conversation, nor makes one wait there', async () => {
    const { arrived, live } = checked({ first: 5_000 });
    const { store, server } = await ready({ history: handedOff('live'), live });
    const sends = [store.actions.send('first'), store.actions.send('second')];
    await settle();
    await store.actions.newConversation();
    await store.actions.send('Hello, bot');
    expect(server.requests.at(-1)).toMatchObject({
      path: '/messages',
      body: { text: 'Hello, bot' },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all(sends);
    expect(arrived).toEqual(['first']);
    expect(texts(store)).toEqual(['Hello, bot']);
  });
});

describe('whose message it is', () => {
  const A = 'askdare:support:resume:user-a';
  const B = 'askdare:support:resume:user-b';
  const SECRET = "A's secret";
  const denied = () => new Response(null, { status: 401 });

  /** A signed in and in a live chat; B has a live chat of their own, and so has nobody. */
  async function signedIn(options: FakeServerOptions, first: string | null = 'a') {
    const storage = memoryStorage();
    storage.set(A, 'resume-a');
    storage.set(B, 'resume-b');
    storage.set('askdare:support:resume', 'resume-nobody');
    const server = fakeServer({
      identityKey: (token) => `user-${token}`,
      historyPage: (_, token) => ({
        messages: [
          ...handedOff('live'),
          { id: `of-${token}`, role: 'user', text: `${token}`, citations: [], attachments: 0 },
        ],
      }),
      ...options,
    });
    const store = createChatStore(testConfig(), { client: testClient(server, storage) });
    if (first) store.identify(first);
    store.start();
    await until(store, (state) => state.phase === 'ready');
    const sent = () =>
      server.requests
        .filter((request) => JSON.stringify(request.body).includes(SECRET))
        .map((request) => `${request.path} ${request.body['resumeToken']}`);
    const shows = (token: string) =>
      until(
        store,
        (state) => state.phase === 'ready' && state.messages.at(-1)?.id === `of-${token}`,
      );
    return { storage, server, store, sent, shows };
  }

  /** `POST /live` that holds each message until `answer`, and answers reads at once. */
  function held() {
    const waiting: ((answer: unknown) => void)[] = [];
    return {
      live: (body: Record<string, unknown>): unknown =>
        body['text'] === undefined
          ? { state: 'live', messages: [] }
          : new Promise((resolve) => {
              waiting.push(resolve);
            }),
      answer: (make: () => unknown) => {
        for (const resolve of waiting.splice(0)) resolve(make());
      },
    };
  }

  describe.each([
    ['someone else signs in', 'b', 'resume-b'],
    ['they sign out', null, 'resume-nobody'],
  ] as const)('when %s', (_, next, token) => {
    it.each([
      ['is refused with their session', denied],
      ['fails', refused(502, 'upstream_error', 'It could not reach the team.')],
      ['is blocked', refused(422, 'content_blocked', 'No.')],
      ['finds the chat over', refused(409, 'live_chat', 'Over.')],
    ])('is never sent, retried or shown as theirs when it %s', async (_name, outcome) => {
      const { live, answer } = held();
      const { store, server, sent, shows } = await signedIn({ live });
      const sends = [store.actions.send(SECRET), store.actions.send(`${SECRET}, waiting`)];
      await settle();
      store.identify(next);
      await shows(token);
      answer(outcome);
      await settle();
      await Promise.all(sends);
      expect(sent()).toEqual(['/live resume-a']);
      expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
      expect(store.getSnapshot()).toMatchObject({ busy: false, draft: '', error: undefined });
      // The next message is theirs, and doesn't wait for A's.
      void store.actions.send('Mine');
      await settle();
      expect(server.requests.at(-1)?.body).toMatchObject({ text: 'Mine', resumeToken: token });
    });

    it('leaves nothing they typed or attached in the field', async () => {
      const { store, shows } = await signedIn({});
      store.actions.setDraft(SECRET);
      store.identify(next);
      await shows(token);
      expect(store.getSnapshot()).toMatchObject({ draft: '', files: [] });
    });

    it('is not sent when its session is refused while the next one opens', async () => {
      let open = (): void => {};
      const { live, answer } = held();
      const { store, sent, shows } = await signedIn({
        live,
        session: (body) =>
          body['identityToken'] === next
            ? new Promise((resolve) => {
                open = () => resolve(undefined);
              })
            : undefined,
      });
      const sending = store.actions.send(SECRET);
      await settle();
      store.identify(next);
      await settle();
      // The retry joins the session being opened, which is the next person's.
      answer(denied);
      await settle();
      open();
      await shows(token);
      await sending;
      expect(sent()).toEqual(['/live resume-a']);
      expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
    });

    it('waits in the field while the identity changes, also after the change failed', async () => {
      let down = true;
      const { store, sent, shows } = await signedIn({
        session: (body) =>
          down && body['identityToken'] === next ? new Response(null, { status: 503 }) : undefined,
      });
      store.identify(next);
      await settle();
      // The chat still shows A's conversation, and nobody knows whose it is now.
      store.actions.setDraft(SECRET);
      await store.actions.send();
      expect(sent()).toEqual([]);
      expect(store.getSnapshot().draft).toBe(SECRET);
      expect(store.getSnapshot().error).toBeTruthy();
      down = false;
      await store.actions.send();
      await shows(token);
      expect(sent()).toEqual([]);
      expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
    });
  });

  describe('when their sign-in lapses without a word from the page', () => {
    const EXPIRED = 'Your sign-in has expired. Please reload the page.';

    /** A's token `a` lapses once `lapse()` was called; `a2` is A's next one. */
    async function lapsing(options: FakeServerOptions = {}) {
      let lapsed = false;
      let hold: Promise<void> | undefined;
      const chat = await signedIn({
        identityKey: (token) => `user-${token.charAt(0)}`,
        session: async (body) => {
          if (!lapsed || body['identityToken'] !== 'a') return undefined;
          await hold;
          return Response.json({
            accessToken: 'access-nobody',
            expiresAt: Date.now() / 1000 + 900,
            resumable: false,
            identified: false,
            identityProblem: 'expired',
          });
        },
        ...options,
      });
      const sessions = () =>
        chat.server.requests.filter((request) => request.path === '/session').length;
      return {
        ...chat,
        sessions,
        lapse: (until?: Promise<void>) => {
          lapsed = true;
          hold = until;
          vi.setSystemTime(Date.now() + 900_000);
        },
      };
    }
    const toBot = {
      historyPage: (_: unknown, token: unknown) => ({
        messages: [
          { id: `of-${token}`, role: 'user', text: `${token}`, citations: [], attachments: 0 },
        ],
      }),
    } as FakeServerOptions;

    it.each([
      ['the bot', toBot],
      ['a person', { live: () => ({ state: 'live', messages: [] }) }],
    ])(
      'keeps a message to %s in the field, says why, and goes on after a refresh',
      async (_, options) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { store, sent, shows, lapse, sessions, storage } = await lapsing(options);
        lapse();
        store.actions.setDraft(SECRET);
        await store.actions.send();
        const before = store.getSnapshot();
        expect(before).toMatchObject({ draft: SECRET, error: EXPIRED, busy: false });
        // Still their conversation, and nothing went out as anyone.
        expect(before.messages.at(-1)?.id).toBe('of-resume-a');
        expect(sent()).toEqual([]);
        expect(storage.get(A)).toBe('resume-a');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('waits for a new token'));
        // Trying again costs no request: only another token can help.
        const asked = sessions();
        await store.actions.send();
        expect(sessions()).toBe(asked);
        expect(store.getSnapshot().draft).toBe(SECRET);

        store.identify('a2');
        await settle();
        expect(store.getSnapshot()).toMatchObject({ draft: SECRET, error: undefined });
        await shows('resume-a');
        await store.actions.send();
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toContain('resume-a');
        warn.mockRestore();
      },
    );

    it.each([
      ['another person', 'b', 'resume-b'],
      ['a sign-out', null, 'resume-nobody'],
    ])('drops the draft when %s follows', async (_, next, token) => {
      const { store, sent, shows, lapse } = await lapsing();
      lapse();
      store.actions.setDraft(SECRET);
      await store.actions.send();
      store.identify(next);
      await shows(token);
      expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
      expect(store.getSnapshot().error).toBeUndefined();
      expect(sent()).toEqual([]);
    });

    it('survives reads of a live chat, and says so only when no refresh comes', async () => {
      const { store, lapse, sessions } = await lapsing({
        live: () => ({ state: 'live', messages: [] }),
      });
      store.actions.setDraft('Half-typed');
      lapse();
      await vi.advanceTimersByTimeAsync(3_000);
      // The page may be a moment late.
      expect(store.getSnapshot()).toMatchObject({ draft: 'Half-typed', error: undefined });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(store.getSnapshot()).toMatchObject({ draft: 'Half-typed', error: EXPIRED });
      const asked = sessions();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sessions()).toBe(asked);
      store.identify('a2');
      await settle();
      expect(store.getSnapshot()).toMatchObject({ draft: 'Half-typed', error: undefined });
      expect(store.getSnapshot().messages.at(-1)?.id).toBe('of-resume-a');
    });

    it('gives the message back with its files when the server ends the session first', async () => {
      let refuse = false;
      const { store, storage, server, lapse } = await lapsing({
        ...toBot,
        answer: (text) => (refuse ? denied() : echo(text)),
      });
      const allowed = {
        images: true,
        pdf: true,
        maxBytes: 1_000_000,
        maxPerMessage: 2,
        maxPdfPages: 50,
      };
      const withFiles = createChatStore(testConfig({ attachments: allowed }), {
        client: testClient(server, storage),
      });
      withFiles.identify('a');
      withFiles.start();
      await until(withFiles, (state) => state.phase === 'ready');
      withFiles.actions.addFiles([new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' })]);
      await until(withFiles, (state) => state.files[0]?.status === 'ready');
      lapse();
      // This browser's clock is behind, so its session still looks good.
      vi.setSystemTime(Date.now() - 900_000);
      refuse = true;
      withFiles.actions.setDraft(SECRET);
      await withFiles.actions.send();
      expect(withFiles.getSnapshot()).toMatchObject({
        draft: SECRET,
        error: EXPIRED,
        busy: false,
        files: [{ name: 'doc.pdf', status: 'ready', handle: 'file-handle' }],
      });
      refuse = false;
      withFiles.identify('a2');
      await settle();
      await withFiles.actions.send();
      expect(server.requests.at(-1)?.body).toMatchObject({
        text: SECRET,
        attachments: ['file-handle'],
        resumeToken: 'resume-a',
      });
      store.stop();
    });

    it('is over once the page names someone, even with a token that lapsed before', async () => {
      const { store, shows, lapse } = await lapsing();
      lapse();
      store.actions.setDraft(SECRET);
      await store.actions.send();
      store.identify('b');
      await shows('resume-b');
      store.actions.setDraft("B's draft");
      store.identify('a');
      // Refused, so nobody: B's chat doesn't stay on screen for whoever that is.
      await shows('resume-nobody');
      expect(store.getSnapshot()).toMatchObject({ draft: '', error: undefined });
    });

    it('takes no session opened with a token the page replaced meanwhile', async () => {
      let release = (): void => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { store, server, lapse, sessions } = await lapsing({
        live: () => ({ state: 'live', messages: [] }),
      });
      store.actions.setDraft('Half-typed');
      lapse(held);
      const asked = sessions();
      await vi.advanceTimersByTimeAsync(3_000);
      store.identify('a2');
      release();
      await settle();
      expect(store.getSnapshot()).toMatchObject({ draft: 'Half-typed', error: undefined });
      expect(store.getSnapshot().messages.at(-1)?.id).toBe('of-resume-a');
      expect(sessions()).toBe(asked + 2);
      // The read that waited went out as A.
      expect(server.requests.at(-1)).toMatchObject({
        path: '/live',
        body: { resumeToken: 'resume-a' },
      });
    });
  });

  describe.each([
    ['someone else signs in', 'b'],
    ['they sign out', null],
  ])('when %s, with no conversation of their own,', (_, next) => {
    /** The next session waits for `open`, and the next person has no conversation yet. */
    async function switching(options: FakeServerOptions = {}) {
      let open = (): void => {};
      const chat = await signedIn({
        session: (body) =>
          body['identityToken'] === next
            ? new Promise((resolve) => {
                open = () => resolve(undefined);
              })
            : undefined,
        ...options,
      });
      chat.storage.remove(B);
      chat.storage.remove('askdare:support:resume');
      return { ...chat, open: () => open() };
    }

    it('a reply button pressed before is not sent as them', async () => {
      const { store, server, sent, open } = await switching();
      store.identify(next);
      const picked = store.actions.send(SECRET);
      await settle();
      open();
      await picked;
      await settle();
      expect(sent()).toEqual([]);
      expect(server.requests.some((request) => request.path === '/messages')).toBe(false);
      expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
    });

    it('a comment that waits for an earlier rating is not sent as them', async () => {
      let rate = (): void => {};
      const { store, sent, open } = await switching({
        historyPage: () => ({
          messages: [
            {
              id: 'a0',
              role: 'assistant',
              text: 'Hi',
              citations: [],
              attachments: 0,
              feedback: { handle: 'handle-1', key: 'a1b2c3d4e5f60718' },
            },
          ],
        }),
        feedback: () =>
          new Promise((resolve) => {
            rate = () => resolve(true);
          }),
      });
      const down = store.actions.rate('a0', 'down');
      await settle();
      const comment = store.actions.rate('a0', 'down', SECRET);
      store.identify(next);
      await settle();
      open();
      await settle();
      rate();
      await Promise.all([down, comment]);
      expect(sent()).toEqual([]);
      expect(store.getSnapshot().error).toBeUndefined();
    });

    it('a dictation under way is neither sent nor shown as theirs, nor does one start', async () => {
      let stop = (): void => {};
      let allow = (): void => {};
      const cancel = vi.fn();
      const storage = memoryStorage();
      storage.set(A, 'resume-a');
      const server = fakeServer({ identityKey: (token) => `user-${token}`, transcript: SECRET });
      const recording = (held: boolean): Recording => ({
        level: () => 0.5,
        stop: async () => {
          if (held) {
            await new Promise<void>((resolve) => {
              stop = resolve;
            });
          }
          return new Blob([new Uint8Array(2_000)]);
        },
        cancel,
      });
      let first = true;
      const store = createChatStore(testConfig({ voice: { maxSeconds: 60 } }), {
        client: testClient(server, storage),
        recorder: {
          canRecord: () => true,
          startRecording: async () => {
            if (first) {
              first = false;
              return recording(true);
            }
            await new Promise<void>((resolve) => {
              allow = resolve;
            });
            return recording(false);
          },
        },
      });
      store.identify('a');
      store.start();
      await until(store, (state) => state.phase === 'ready');
      await store.actions.startDictation();
      const finishing = store.actions.finishDictation();
      store.identify(next);
      await settle();
      stop();
      await finishing;
      expect(server.requests.some((request) => request.path === '/transcriptions')).toBe(false);
      expect(store.getSnapshot()).toMatchObject({ draft: '', dictation: 'idle', error: undefined });

      // The microphone asked for by one person never opens for another.
      store.identify('c');
      await settle();
      const starting = store.actions.startDictation();
      store.identify(next);
      await settle();
      allow();
      await starting;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().dictation).toBe('idle');
    });

    it('a form, an approval and a handoff request don’t go out as them', async () => {
      const { store, server, open } = await switching({
        historyPage: (_page, token) => ({
          messages:
            token === 'resume-a'
              ? [
                  {
                    id: 'a0',
                    role: 'assistant',
                    text: 'Hi',
                    citations: [],
                    attachments: 0,
                    forms: [
                      {
                        handle: 'form-1',
                        name: 'contact',
                        title: 'Contact',
                        fields: [],
                        submit: 'Send',
                        state: 'open',
                      },
                    ],
                    approval: { handle: 'approval-1', summary: 'Cancel it', state: 'pending' },
                  } as unknown as HistoryMessage,
                ]
              : [],
        }),
      });
      store.identify(next);
      const acts = [
        store.actions.submitForm('form-1', { name: SECRET }),
        store.actions.handoff(),
        store.actions.approve('approval-1', true),
      ];
      await settle();
      const before = server.requests.length;
      open();
      await Promise.all(acts);
      await settle();
      const paths = server.requests.slice(before).map((request) => request.path);
      expect(paths.filter((path) => !['/session', '/history'].includes(path))).toEqual([]);
      expect(store.getSnapshot()).toMatchObject({ messages: [], error: undefined, busy: false });
    });

    it('a new conversation of theirs that ends late leaves the next chat alone', async () => {
      let deleted = (): void => {};
      const { store, server, storage } = await signedIn({
        historyPage: (_page, token) => ({
          messages: [
            { id: `of-${token}`, role: 'user', text: `${token}`, citations: [], attachments: 0 },
          ],
        }),
        holdDelete: new Promise((resolve) => {
          deleted = resolve;
        }),
      });
      const starting = store.actions.newConversation();
      await settle();
      store.identify(next);
      const token = next ? 'resume-b' : 'resume-nobody';
      await until(store, (state) => state.messages.at(-1)?.id === `of-${token}`);
      store.actions.setDraft('Mine');
      deleted();
      await starting;
      expect(store.getSnapshot().messages.at(-1)?.id).toBe(`of-${token}`);
      expect(store.getSnapshot()).toMatchObject({ busy: false, draft: 'Mine' });
      expect(storage.get(A)).toBeUndefined();
      await store.actions.send();
      expect(server.requests.at(-1)?.body).toMatchObject({ resumeToken: token });
    });
  });

  it('stays in this tab’s conversation after older messages loaded, too', async () => {
    const message = (id: string): HistoryMessage => ({
      id,
      role: 'user',
      text: id,
      citations: [],
      attachments: 0,
    });
    const { store, storage, sent, server } = await signedIn({
      historyPage: (before) =>
        before
          ? { messages: [message('older')] }
          : { messages: [...handedOff('live'), message('latest')], before: 'c1' },
      live: () => ({ state: 'live', messages: [] }),
    });
    storage.set(A, 'resume-other-tab');
    await store.actions.loadEarlier();
    expect(store.getSnapshot().messages[0]?.id).toBe('older');
    // The cursor is this conversation's, so the page is asked for with its token.
    expect(server.requests.at(-1)?.body).toMatchObject({ before: 'c1', resumeToken: 'resume-a' });
    await store.actions.send(SECRET);
    expect(sent()).toEqual(['/live resume-a']);
  });

  it('never goes to the bot as someone else either', async () => {
    let open = (): void => {};
    let refuse = (): void => {};
    const { store, sent, shows } = await signedIn({
      historyPage: (_, token) => ({
        messages: [
          { id: `of-${token}`, role: 'user', text: `${token}`, citations: [], attachments: 0 },
        ],
      }),
      session: (body) =>
        body['identityToken'] === 'b'
          ? new Promise((resolve) => {
              open = () => resolve(undefined);
            })
          : undefined,
      holdMessages: new Promise<Response>((resolve) => {
        refuse = () => resolve(denied());
      }),
    });
    const sending = store.actions.send(SECRET);
    await settle();
    store.identify('b');
    await settle();
    refuse();
    await settle();
    open();
    await shows('resume-b');
    await sending;
    expect(sent()).toEqual(['/messages resume-a']);
    expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
  });

  it('keeps the draft of an anonymous visitor who signs in: the conversation is theirs too', async () => {
    const { store, sent, shows } = await signedIn({}, null);
    store.actions.setDraft(SECRET);
    store.identify('a');
    // Sent at once, it waits for the sign-in, and then for the conversation to load.
    await store.actions.send();
    await shows('resume-a');
    expect(sent()).toEqual([]);
    expect(store.getSnapshot().draft).toBe(SECRET);
  });

  it.each([
    ['someone else', 'b', 'resume-b'],
    ['nobody', null, 'resume-nobody'],
  ])('follows a change to %s that comes while a renewal is being read', async (_, next, token) => {
    let release = (): void => {};
    let hold = false;
    const { store, sent, shows } = await signedIn({
      session: (body) => {
        if (!hold || body['identityToken'] !== 'a') return undefined;
        const answer = JSON.stringify({
          accessToken: 'access-a2',
          expiresAt: Date.now() / 1000 + 900,
          resumable: true,
          identified: true,
          identityKey: 'user-a',
        });
        // The headers are here, the body follows.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            release = () => {
              controller.enqueue(new TextEncoder().encode(answer));
              controller.close();
            };
          },
        });
        return Promise.resolve(new Response(stream));
      },
    });
    hold = true;
    vi.setSystemTime(Date.now() + 880_000);
    await vi.advanceTimersByTimeAsync(3_000);
    store.identify(next);
    await settle();
    release();
    await shows(token);
    await store.actions.send(SECRET);
    await settle();
    expect(sent().length).toBeGreaterThan(0);
    for (const request of sent()) expect(request).toContain(token);
  });

  it('comes back only to the one who signed in, not to whoever follows them', async () => {
    const { live, answer } = held();
    const { store, shows } = await signedIn({ live }, null);
    const sending = store.actions.send(SECRET);
    await settle();
    store.identify('a');
    await shows('resume-a');
    store.identify('b');
    await shows('resume-b');
    answer(() => Response.json({ error: { code: 'upstream_error' } }, { status: 502 }));
    await sending;
    await settle();
    expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
  });

  it('comes back to an anonymous visitor who signs in before it was delivered', async () => {
    const { live, answer } = held();
    const { store, sent, shows } = await signedIn({ live }, null);
    const sends = [store.actions.send(SECRET), store.actions.send('Waiting')];
    await settle();
    store.identify('a');
    await shows('resume-a');
    answer(denied);
    await Promise.all(sends);
    // Not sent as Ada's, who may have another conversation: theirs to send again.
    expect(sent()).toEqual(['/live resume-nobody']);
    const { draft } = store.getSnapshot();
    expect(draft.split('\n').sort()).toEqual([SECRET, 'Waiting']);
  });

  it('waits for the last of several identity changes', async () => {
    const { store, sent, shows } = await signedIn({
      live: () => ({ state: 'live', messages: [] }),
    });
    store.identify('b');
    store.identify('a');
    store.identify('b');
    store.actions.setDraft(SECRET);
    await store.actions.send();
    await shows('resume-b');
    expect(sent()).toEqual([]);
    expect(store.getSnapshot().draft).toBe('');
  });

  it('is retried in its own conversation when the visitor started a new one', async () => {
    const { live, answer } = held();
    const { store, sent } = await signedIn({
      live,
      answer: (text) => [
        { type: 'conversation.created', resumeToken: 'resume-new' },
        ...echo(text).slice(1),
      ],
    });
    const sending = store.actions.send(SECRET);
    await settle();
    await store.actions.newConversation();
    await store.actions.send('Something else');
    answer(denied);
    await settle();
    answer(refused(502, 'upstream_error', 'It could not reach the team.'));
    await sending;
    expect(sent()).toEqual(['/live resume-a', '/live resume-a']);
    expect(JSON.stringify(store.getSnapshot())).not.toContain(SECRET);
  });

  it('stays in the conversation this tab shows when another tab moved on', async () => {
    const { store, storage, sent, server } = await signedIn({
      live: () => ({ state: 'live', messages: [] }),
    });
    storage.set(A, 'resume-other-tab');
    await store.actions.send(SECRET);
    expect(sent()).toEqual(['/live resume-a']);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(server.requests.at(-1)?.body).toMatchObject({ resumeToken: 'resume-a' });
  });

  it('opens no new conversation when the visitor starts one while the end is read', async () => {
    let read = (): void => {};
    const { store, server } = await signedIn({
      live: (body) =>
        body['text'] === undefined
          ? new Promise((resolve) => {
              read = () => resolve({ state: 'ended', messages: [] });
            })
          : refused(409, 'live_chat', 'Over.')(),
    });
    const sending = store.actions.send(SECRET);
    await settle();
    await store.actions.newConversation();
    read();
    await sending;
    expect(server.requests.filter((request) => request.path === '/messages')).toEqual([]);
    expect(store.getSnapshot()).toMatchObject({ messages: [], busy: false, draft: '' });
  });
});

describe('a live chat', () => {
  it('reads every 3 s while waiting, shows each reply once and stops when the chat ends', async () => {
    const { store, seen, reads } = await ready({
      history: handedOff('waiting'),
      live: answers(
        { state: 'waiting', messages: [], after: 'c1' },
        { state: 'live', messages: [person('p1', 'Hi, I am **Anna**.', 'Anna')], after: 'c2' },
        { state: 'live', messages: [], after: 'c2' },
        { state: 'ended', messages: [person('p2', 'Bye!')], after: 'c3' },
      ),
    });
    expect(reads()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(1);
    // The first read has no cursor: it gets the whole live chat.
    expect(reads()[0]?.body).toMatchObject({ botId: 'support', resumeToken: 'resume-1' });
    expect(reads()[0]?.body).not.toHaveProperty('after');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()[1]?.body).toMatchObject({ after: 'c1' });
    const state = store.getSnapshot();
    expect(state.messages.at(-1)).toMatchObject({
      id: 'p1',
      role: 'assistant',
      author: 'person',
      name: 'Anna',
      text: 'Hi, I am **Anna**.',
      status: 'done',
    });
    // The state stays on the answer that asked for a person.
    expect(state.messages.find((message) => message.id === 'h2')?.handoff).toBe('live');
    expect(state.busy).toBe(false);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reads()).toHaveLength(4);
    const after = store.getSnapshot();
    expect(after.messages.map((message) => message.id)).toEqual(['h1', 'h2', 'p1', 'p2']);
    expect(after.messages.find((message) => message.id === 'h2')?.handoff).toBe('ended');
    // Ended: no more reads.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toHaveLength(4);
    expect(seen.filter((event) => event.type === 'message.received')).toEqual([
      {
        type: 'message.received',
        bot: 'support',
        outcome: 'completed',
        durationMs: 0,
        citations: 0,
        from: 'person',
      },
      {
        type: 'message.received',
        bot: 'support',
        outcome: 'completed',
        durationMs: 0,
        citations: 0,
        from: 'person',
      },
    ]);
  });

  it('reads every 15 s after 20 quiet reads, and every 3 s again after a reply', async () => {
    let reply = false;
    const { reads } = await ready({
      history: handedOff('live'),
      live: (body) =>
        reply
          ? {
              state: 'live',
              messages: [person(`p${String(body['after'])}`, 'Still here')],
              after: 'x',
            }
          : { state: 'live', messages: [], after: 'c' },
    });
    await vi.advanceTimersByTimeAsync(20 * 3_000);
    expect(reads()).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(reads()).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toHaveLength(21);
    reply = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads()).toHaveLength(22);
    reply = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(23);
  });

  it('counts a failed read as a quiet one, and goes on reading', async () => {
    const { reads, store } = await ready({
      history: handedOff('live'),
      live: () => Response.json({ error: { code: 'upstream_error' } }, { status: 502 }),
    });
    await vi.advanceTimersByTimeAsync(20 * 3_000 + 15_000);
    expect(reads()).toHaveLength(21);
    // A read's failure isn't the visitor's: nothing to show.
    expect(store.getSnapshot().error).toBeUndefined();
  });

  it("doesn't read while the page is hidden, and reads at once when it shows again", async () => {
    const { reads } = await ready({
      history: handedOff('live'),
      live: () => ({ state: 'live', messages: [], after: 'c' }),
    });
    setVisible(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toHaveLength(0);
    setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(2);
  });

  it('starts reading when a handoff turns live in the stream', async () => {
    const { store, reads } = await ready({
      answer: (text): readonly ProtocolEvent[] => [
        ...echo(text).slice(0, 3),
        { type: 'handoff', messageId: 'msg_1', state: 'waiting' },
        { type: 'message.end', messageId: 'msg_1', reason: 'completed' },
      ],
      live: () => ({ state: 'waiting', messages: [] }),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads()).toHaveLength(0);
    await store.actions.send('A person, please');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(1);
  });

  it('stops reading on stop(), aborting a read under way, and reads again after start()', async () => {
    let signal: AbortSignal | undefined;
    let hold = true;
    const { store, reads } = await ready({
      history: handedOff('live'),
      live: async (_body, requestSignal) => {
        signal = requestSignal;
        if (hold)
          await new Promise<void>((resolve) =>
            requestSignal?.addEventListener('abort', () => resolve()),
          );
        return { state: 'live', messages: [person('p1', 'Too late')] };
      },
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(1);
    store.stop();
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(store.getSnapshot().messages.some((message) => message.id === 'p1')).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toHaveLength(1);
    hold = false;
    store.start();
    await until(store, (state) => state.phase === 'ready');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(2);
  });

  it('drops a read under way when a new conversation starts, and forgets the cursor', async () => {
    let signal: AbortSignal | undefined;
    const { store, reads } = await ready({
      history: handedOff('live'),
      live: async (_body, requestSignal) => {
        signal = requestSignal;
        await new Promise<void>((resolve) =>
          requestSignal?.addEventListener('abort', () => resolve()),
        );
        return { state: 'live', messages: [person('p1', 'For the old conversation')] };
      },
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(1);
    await store.actions.newConversation();
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(store.getSnapshot().messages).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toHaveLength(1);
  });

  it("doesn't show a reply twice after a reload: the first read brings what the history has", async () => {
    const { store, reads } = await ready({
      history: [...handedOff('live'), person('p1', 'Hello from the team')],
      live: answers(
        { state: 'live', messages: [person('p1', 'Hello from the team')], after: 'c1' },
        { state: 'live', messages: [person('p2', 'Anything else?')], after: 'c2' },
      ),
    });
    expect(store.getSnapshot().messages.at(-1)).toMatchObject({ id: 'p1', author: 'person' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reads()).toHaveLength(2);
    expect(store.getSnapshot().messages.map((message) => message.id)).toEqual([
      'h1',
      'h2',
      'p1',
      'p2',
    ]);
  });

  it("leaves out a person's replies older than the page shown", async () => {
    const { store } = await ready({
      history: [...handedOff('live'), person('p2', 'Second')],
      live: () => ({
        state: 'live',
        messages: [
          person('p1', 'First, on an older page'),
          person('p2', 'Second'),
          person('p3', 'Third'),
        ],
      }),
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(store.getSnapshot().messages.map((message) => message.id)).toEqual([
      'h1',
      'h2',
      'p2',
      'p3',
    ]);
  });

  it('sends the visitor’s message to the person through /live, with no turn and no busy', async () => {
    const { store, server, reads, seen } = await ready({
      history: handedOff('live'),
      live: (body) => ({
        state: 'live',
        messages: body['text'] ? [person('p1', 'Got it')] : [],
        after: 'c1',
      }),
    });
    const busy: boolean[] = [];
    store.subscribe(() => busy.push(store.getSnapshot().busy));
    store.actions.setDraft('  My order is 1234  ');
    await store.actions.send();
    expect(server.requests.some((request) => request.path === '/messages')).toBe(false);
    expect(reads()[0]?.body).toMatchObject({ text: 'My order is 1234' });
    expect(busy).not.toContain(true);
    const state = store.getSnapshot();
    expect(state.draft).toBe('');
    expect(state.error).toBeUndefined();
    expect(state.messages.slice(-2)).toMatchObject([
      { role: 'user', text: 'My order is 1234', status: 'done' },
      { id: 'p1', author: 'person' },
    ]);
    expect(seen.find((event) => event.type === 'message.sent')).toMatchObject({
      length: 16,
      attachments: 0,
    });
    // The next read goes on after the cursor the message brought.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()[1]?.body).toMatchObject({ after: 'c1' });
    expect(reads()[1]?.body).not.toHaveProperty('text');
  });

  it('keeps the files for the bot: they never go to a person', async () => {
    const { store, reads } = await ready(
      {
        history: handedOff('waiting'),
        live: () => ({ state: 'waiting', messages: [] }),
      },
      testConfig({
        attachments: {
          images: true,
          pdf: true,
          maxBytes: 1_000_000,
          maxPerMessage: 2,
          maxPdfPages: 50,
        },
      }),
    );
    store.actions.addFiles([new File(['%PDF-1.4'], 'offer.pdf', { type: 'application/pdf' })]);
    await until(store, (state) => state.files.every((file) => file.status === 'ready'));
    store.actions.setDraft('Here you go');
    await store.actions.send();
    expect(reads()[0]?.body).not.toHaveProperty('attachments');
    expect(store.getSnapshot().files).toHaveLength(1);
    expect(store.getSnapshot().messages.at(-1)?.files ?? []).toEqual([]);
  });

  it('sends the message to the bot when the chat ended before it reached the person', async () => {
    const { store, server, reads, seen } = await ready({
      history: handedOff('live'),
      live: (body) =>
        body['text'] === undefined
          ? { state: 'ended', messages: [], after: 'c9' }
          : Response.json(
              { error: { code: 'live_chat', message: 'This chat with the team has ended.' } },
              { status: 409 },
            ),
    });
    store.actions.setDraft('Are you there?');
    await store.actions.send();
    expect(reads().map((read) => read.body['text'])).toEqual(['Are you there?', undefined]);
    expect(server.requests.filter((request) => request.path === '/messages')).toHaveLength(1);
    const state = store.getSnapshot();
    expect(state.error).toBeUndefined();
    expect(state.busy).toBe(false);
    expect(state.draft).toBe('');
    expect(
      state.messages.map(({ id, text, handoff }) => [
        id.startsWith('local_') ? 'local' : id,
        text,
        handoff,
      ]),
    ).toEqual([
      ['h1', 'I want a person', undefined],
      ['h2', 'I asked the team.', 'ended'],
      ['local', 'Are you there?', undefined],
      ['msg_1', 'You said: Are you there?', undefined],
    ]);
    expect(seen.map((event) => event.type)).toEqual(['ready', 'message.sent', 'message.received']);
    // Over: no more reads.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads()).toHaveLength(2);
  });

  it('puts the message back in the field when it didn’t reach the person', async () => {
    let refuse = true;
    const { store } = await ready({
      history: handedOff('live'),
      live: () =>
        refuse
          ? Response.json(
              {
                error: {
                  code: 'upstream_error',
                  message: 'Your message could not reach the team.',
                },
              },
              { status: 502 },
            )
          : { state: 'live', messages: [] },
    });
    store.actions.setDraft('Hello?');
    await store.actions.send();
    const state = store.getSnapshot();
    expect(state.error).toBe('Your message could not reach the team.');
    expect(state.draft).toBe('Hello?');
    expect(state.messages.map((message) => message.id)).toEqual(['h1', 'h2']);
    // Sent again, it goes.
    refuse = false;
    await store.actions.send();
    expect(store.getSnapshot().messages.at(-1)).toMatchObject({ role: 'user', text: 'Hello?' });
    expect(store.getSnapshot().error).toBeUndefined();
  });

  it('lets a message to a person finish when the visitor leaves the page, but not a read', async () => {
    let sent: AbortSignal | undefined;
    let answer = (): void => {};
    const { server, store, reads, seen } = await ready({
      history: handedOff('live'),
      live: (body, signal) => {
        if (body['text'] === undefined) return { state: 'live', messages: [] };
        sent = signal;
        return new Promise((resolve) => {
          answer = () => resolve({ state: 'live', messages: [person('p1', 'Too late')] });
        });
      },
    });
    const sending = store.actions.send('On my way');
    await settle();
    expect(reads().at(-1)).toMatchObject({ body: { text: 'On my way' }, keepalive: true });
    store.stop();
    // The browser finishes the request; its answer is for nobody.
    expect(sent?.aborted ?? false).toBe(false);
    answer();
    await sending;
    expect(seen.some((event) => event.type === 'message.received')).toBe(false);
    store.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads().at(-1)?.body['text']).toBeUndefined();
    expect(reads().at(-1)?.keepalive).toBeUndefined();
    // Browsers refuse more than 64 KB that outlives the page: a longer message goes as before.
    const long = store.actions.send('ł'.repeat(20_000));
    await settle();
    expect(reads().at(-1)?.keepalive).toBeUndefined();
    answer();
    await long;
    expect(store.getSnapshot().error).toBeUndefined();
    expect(server.requests.filter((request) => request.keepalive)).toHaveLength(1);
  });

  it.each([
    ['is lost', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'finds the chat over',
      () => Response.json({ error: { code: 'live_chat', message: 'Over.' } }, { status: 409 }),
    ],
  ])('gives a message back that %s while the chat is stopped', async (_, outcome) => {
    let answer = (): void => {};
    const { server, store } = await ready({
      history: handedOff('live'),
      live: () =>
        new Promise((resolve) => {
          answer = () => resolve(outcome());
        }),
    });
    const sending = store.actions.send('On my way');
    await settle();
    store.stop();
    answer();
    await sending;
    expect(store.getSnapshot().draft).toBe('On my way');
    expect(store.getSnapshot().messages.map((message) => message.id)).toEqual(['h1', 'h2']);
    // Nobody is there to read the bot's answer.
    expect(server.requests.some((request) => request.path === '/messages')).toBe(false);
  });

  it('puts a message the checks blocked back in the field, with their explanation', async () => {
    const asked: Record<string, unknown>[] = [];
    const { server, store, seen } = await ready({
      history: handedOff('live'),
      live: (body) => {
        if (body['text'] === undefined) return { state: 'live', messages: [] };
        asked.push(body);
        return asked.length === 1
          ? Response.json(
              { error: { code: 'content_blocked', message: 'No card numbers, please.' } },
              { status: 422 },
            )
          : { state: 'live', messages: [] };
      },
    });
    store.actions.setDraft('4111 1111 1111 1111');
    await store.actions.send();
    const state = store.getSnapshot();
    expect(state.error).toBe('No card numbers, please.');
    expect(state.draft).toBe('4111 1111 1111 1111');
    // Not shown as delivered, and not sent to the bot instead.
    expect(state.messages.map((message) => message.id)).toEqual(['h1', 'h2']);
    expect(server.requests.filter((request) => request.path === '/messages')).toEqual([]);
    expect(seen.some((event) => event.type === 'message.received')).toBe(false);
    // The hook gets the language the visitor chats in.
    expect(asked[0]).toMatchObject({ locale: 'en' });
    // Edited, it goes.
    store.actions.setDraft('My card doesn’t work');
    await store.actions.send();
    expect(store.getSnapshot().error).toBeUndefined();
    expect(store.getSnapshot().messages.at(-1)).toMatchObject({ text: 'My card doesn’t work' });
  });

  it('keeps what the visitor typed meanwhile when a message comes back after a lost connection', async () => {
    let fail = (): void => {};
    const { store } = await ready({
      history: handedOff('live'),
      live: (body) =>
        body['text'] === undefined
          ? { state: 'live', messages: [] }
          : new Promise((_, reject) => {
              fail = () => reject(new TypeError('Failed to fetch'));
            }),
    });
    const sending = store.actions.send('First');
    await settle();
    store.actions.setDraft('Second, half-typed');
    fail();
    await sending;
    const state = store.getSnapshot();
    expect(state.error).toBe('Connection problem. Please try again.');
    // Neither text is lost: the older one stands first, on its own line.
    expect(state.draft).toBe('First\nSecond, half-typed');
    expect(state.messages.some((message) => message.text === 'First')).toBe(false);
  });

  it('gives several messages back in the order they were written, before the new draft', async () => {
    const all = refused(502, 'upstream_error', 'It could not reach the team.');
    const { live } = checked({ one: 50 }, { one: all, 'two\nlines': all, three: all });
    const { store } = await ready({ history: handedOff('live'), live });
    const sends = ['one', 'two\nlines', 'three'].map((text) => store.actions.send(text));
    store.actions.setDraft('four, half-typed');
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(sends);
    expect(store.getSnapshot().draft).toBe('one\ntwo\nlines\nthree\nfour, half-typed');
    // Sent and refused again on its own, it is the draft as it was: nothing is doubled.
    store.actions.setDraft('three');
    const again = store.actions.send();
    await vi.advanceTimersByTimeAsync(100);
    await again;
    expect(store.getSnapshot().draft).toBe('three');
    // Edited after it came back, it is the visitor's text like any other.
    store.actions.setDraft('three, edited');
    const last = store.actions.send('one');
    await vi.advanceTimersByTimeAsync(100);
    await last;
    expect(store.getSnapshot().draft).toBe('one\nthree, edited');
  });

  it('sends the message to the person when the server says a live chat runs that the chat missed', async () => {
    const { store, reads, seen } = await ready({
      history: [{ id: 'a0', role: 'assistant', text: 'Hi!', citations: [], attachments: 0 }],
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
      live: () => ({ state: 'live', messages: [person('p1', 'Here')], after: 'c1' }),
    });
    await store.actions.send('Hello');
    expect(reads()[0]?.body).toMatchObject({ text: 'Hello' });
    const state = store.getSnapshot();
    expect(state.error).toBeUndefined();
    expect(state.busy).toBe(false);
    // No answer asked for a person here: the state goes on the latest answer or reply.
    expect(state.messages.map(({ role, text, handoff }) => ({ role, text, handoff }))).toEqual([
      { role: 'assistant', text: 'Hi!', handoff: undefined },
      { role: 'user', text: 'Hello', handoff: undefined },
      { role: 'assistant', text: 'Here', handoff: 'live' },
    ]);
    // Not a failed turn: the message went to the person, and their reply arrived.
    expect(seen.map((event) => [event.type, 'from' in event ? event.from : undefined])).toEqual([
      ['ready', undefined],
      ['message.sent', undefined],
      ['message.received', 'person'],
    ]);
    // And reading starts.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toHaveLength(2);
  });

  it('reads once on load when the answer that asked for a person is on an older page', async () => {
    const handoff = testConfig({ handoff: true });
    const answer = (id: string): HistoryMessage => ({
      id,
      role: 'assistant',
      text: 'An answer',
      citations: [],
      attachments: 0,
    });
    const visitor = (id: string): HistoryMessage => ({
      id,
      role: 'user',
      text: 'More',
      citations: [],
      attachments: 0,
    });
    const visit = (
      page: HistoryMessage[],
      live: (body: Record<string, unknown>) => LiveResponse,
      before?: string,
    ) =>
      ready(
        { historyPage: () => ({ messages: page, ...(before ? { before } : {}) }), live },
        handoff,
      );

    // Neither the request nor a reply on the page: the read brings the state and the cursor, and
    // its replies, older than the page, stay there.
    const older = await visit(
      [answer('a8'), visitor('u9')],
      (body) =>
        body['after'] === undefined
          ? { state: 'live', messages: [person('p0', 'Old'), person('p1', 'Older')], after: 'c1' }
          : { state: 'live', messages: [person('p2', 'New')], after: 'c2' },
      'older',
    );
    await settle();
    expect(older.reads()).toHaveLength(1);
    expect(older.store.getSnapshot().messages.map(({ id, handoff: state }) => [id, state])).toEqual(
      [
        ['a8', 'live'],
        ['u9', undefined],
      ],
    );
    expect(older.seen.filter((event) => event.type === 'message.received')).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(older.reads()[1]?.body).toMatchObject({ after: 'c1' });
    expect(older.store.getSnapshot().messages.map(({ id }) => id)).toEqual(['a8', 'u9', 'p2']);
    older.store.stop();

    // The page has a reply: the read's replies after it are new.
    const going = await visit(
      [person('p1', 'Earlier'), visitor('u9')],
      () => ({ state: 'live', messages: [person('p1', 'Earlier'), person('p2', 'Still here')] }),
      'older',
    );
    await settle();
    expect(going.store.getSnapshot().messages.map(({ id, handoff: state }) => [id, state])).toEqual(
      [
        ['p1', undefined],
        ['u9', undefined],
        ['p2', 'live'],
      ],
    );
    going.store.stop();

    // Over, or never live: nothing changes, and no more reads.
    const over = await visit([answer('a8')], () => ({ state: 'ended', messages: [] }), 'older');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(over.reads()).toHaveLength(1);
    expect(over.store.getSnapshot().messages.every((message) => !message.handoff)).toBe(true);
    over.store.stop();
    // The whole conversation shown: nothing to read.
    const whole = await visit([answer('a8')], () => ({ state: 'ended', messages: [] }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(whole.reads()).toHaveLength(0);
  });

  it("doesn't ask for a person again while one is asked or writing", async () => {
    const { store, server } = await ready({
      history: handedOff('waiting'),
      handoff: () => ({ state: 'sent' }),
      live: () => ({ state: 'waiting', messages: [] }),
    });
    await store.actions.handoff();
    expect(server.requests.some((request) => request.path === '/handoff')).toBe(false);
  });

  it('reads nothing for a handoff that ended or was missed', async () => {
    for (const state of ['ended', 'missed'] as const) {
      const { reads } = await ready({
        history: [
          ...handedOff('live').slice(0, 1),
          { ...handedOff('live')[1], handoff: { state } } as HistoryMessage,
        ],
        live: () => ({ state, messages: [] }),
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads()).toHaveLength(0);
    }
  });
});
