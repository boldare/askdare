/** @jsxImportSource preact */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fullTime } from '../times/format';
import { resolveTimes } from '../times/options';
import { setToken } from './api';
import { Live, startLive } from './live';
import { forgetAll } from './live-memory';
import { createLivePoll, type LivePoll } from './live-poll';
import { Thread } from './thread';
import type { LiveEntry, LiveMessage, SessionView } from './types';

// The Live view (ADR-0055, decision 3) against a fake console API: the list, the open chat, the
// reply field, End chat and Done, the live region, drafts, the clocks and the session's end.

const MINUTE = 60_000;
const REPLY_ID = /^[A-Za-z0-9_-]{16,64}$/;

interface Call {
  readonly action: string;
  readonly body: Record<string, unknown>;
  readonly token: string | undefined;
}

let root: HTMLElement;
let calls: Call[];
let poll: LivePoll;
let stopLive: ((quiet: boolean) => void) | undefined;
/** The server's list, its threads and its answers. */
let list: LiveEntry[];
let threads: Map<string, LiveMessage[]>;
let older: Map<string, LiveMessage[]>;
let gone: Set<string>;
let reply: () => string | Response | Promise<string>;
let ending: () => string;
let marking: () => string;
let failing: boolean;
let polls: number;
/** How far the page's clock is ahead of the server's. */
let skew: number;

const serverNow = (): number => Date.now() - skew;
const entry = (target: string, state: LiveEntry['state'], extra: Partial<LiveEntry> = {}) => ({
  reference: target,
  target,
  bot: 'support',
  state,
  openedAt: serverNow(),
  activityAt: serverNow(),
  ...extra,
});
const message = (id: string, extra: Partial<LiveMessage> = {}): LiveMessage => ({
  id,
  role: 'user',
  text: `Message ${id}`,
  attachments: 0,
  citations: [],
  ...extra,
});

function answerLive(body: Record<string, unknown>): unknown {
  polls += 1;
  const chats = list.map((item) => ({ ...item, reference: `${item.target}.${polls}` }));
  const asked = body['chat'] as { reference: string; target: string; after?: string } | undefined;
  if (!asked) return { chats };
  expect(asked.reference.startsWith(`${asked.target}.`)).toBe(true);
  if (gone.has(asked.target)) return { chats, chat: { state: 'deleted', messages: [] } };
  const state = list.find((item) => item.target === asked.target)?.state ?? 'ended';
  const messages = threads.get(asked.target) ?? [];
  const from = messages.findIndex((item) => item.id === asked.after);
  return {
    chats,
    chat:
      from === -1
        ? {
            state,
            messages,
            reset: true,
            ...(older.get(asked.target)?.length ? { before: 'older-page' } : {}),
          }
        : { state, messages: messages.slice(from) },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  // On a whole second, as the server's Unix seconds are.
  vi.setSystemTime(Date.UTC(2026, 11, 30, 9, 0, 0));
  calls = [];
  list = [];
  threads = new Map();
  older = new Map();
  gone = new Set();
  failing = false;
  polls = 0;
  skew = 0;
  reply = () => 'stored';
  ending = () => 'ended';
  marking = () => 'done';
  setToken('token-0');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const headers = init.headers as Record<string, string>;
      calls.push({ action, body, token: headers['Authorization']?.replace('Bearer ', '') });
      const target = String(body['target']);
      switch (action) {
        case 'live':
          if (failing) throw new TypeError('Failed to fetch');
          return Response.json(answerLive(body));
        case 'live-reply': {
          const outcome = await reply();
          if (outcome === 'network') throw new TypeError('Failed to fetch');
          if (outcome instanceof Response) return outcome;
          if (outcome === 'stored') {
            threads.set(target, [
              ...(threads.get(target) ?? []),
              message(String(body['id']), {
                role: 'assistant',
                author: 'person',
                name: 'Tom',
                text: String(body['text']),
                at: serverNow(),
              }),
            ]);
            list = list.map((item) =>
              item.target === target ? { ...item, state: 'live', by: 'Tom' } : item,
            );
          }
          return Response.json({ outcome });
        }
        case 'live-end': {
          const outcome = ending();
          if (outcome === 'ended') list = list.filter((item) => item.target !== target);
          return Response.json({ outcome });
        }
        case 'live-done': {
          const outcome = marking();
          if (outcome !== 'open') list = list.filter((item) => item.target !== target);
          return Response.json({ outcome });
        }
        case 'live-page':
          return Response.json({
            messages: older.get(String(body['reference']).split('.')[0] ?? '') ?? [],
          });
        case 'renew':
          return Response.json({
            token: 'token-1',
            expiresAt: Math.floor(serverNow() / 1000) + 900,
          });
        case 'live-settings':
          return Response.json({
            fields: ['waitMinutes'],
            canEdit: true,
            bots: [{ bot: 'support', version: 0, fields: { waitMinutes: { code: 10 } } }],
          });
        default:
          return Response.json({});
      }
    }),
  );
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  stopLive?.(true);
  stopLive = undefined;
  forgetAll();
  poll.stop();
  setToken(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function sessionOf(live: Partial<NonNullable<SessionView['live']>> = {}): SessionView {
  return {
    role: 'reviewer',
    bots: ['support'],
    scoped: false,
    store: null,
    retentionDays: 30,
    dashboard: false,
    expiresAt: Math.floor(serverNow() / 1000) + 900,
    live: { bots: ['support'], checkSeconds: 5, name: 'Tom', ...live },
  };
}

let session: SessionView;
let startedAt: number;

async function show(next: SessionView = sessionOf()): Promise<void> {
  session = next;
  startedAt = Date.now();
  poll = createLivePoll(5);
  poll.start();
  await mount();
}

async function mount(): Promise<void> {
  await act(() => {
    render(<Live poll={poll} session={session} startedAt={startedAt} Thread={Thread} />, root);
  });
  await settle();
}

const rows = (): HTMLButtonElement[] => [
  ...root.querySelectorAll<HTMLButtonElement>('.ac-live-row'),
];
const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((candidate) =>
    typeof name === 'string'
      ? candidate.textContent?.trim() === name
      : name.test(candidate.textContent ?? ''),
  );
const field = (): HTMLTextAreaElement | null => root.querySelector('textarea');
const sent = (action: string): Call[] => calls.filter((call) => call.action === action);

async function open(target: string): Promise<void> {
  await act(() =>
    rows()
      .find((row) => row.dataset['target'] === target)
      ?.click(),
  );
  await settle();
}

async function type(text: string): Promise<void> {
  const element = field();
  if (!element) throw new Error('No reply field');
  await act(() => {
    element.value = text;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(() => {
    field()?.dispatchEvent(event);
  });
  await settle();
  return event;
}

const text = (): string => root.textContent ?? '';

describe('the Live view: the list', () => {
  it('lists the chats in the server’s order, with the bot, the wait, the state and who answers', async () => {
    list = [
      entry('a', 'waiting', { openedAt: serverNow() - 4 * MINUTE }),
      entry('b', 'live', { by: 'Anna', openedAt: serverNow() - 75 * MINUTE }),
      entry('c', 'missed', { bot: 'sales', openedAt: serverNow() - 30_000 }),
      // Answered with the admin secret, which has no name.
      entry('d', 'live', { openedAt: serverNow() - 30_000 }),
    ];
    await show();
    expect(rows().map((row) => row.textContent)).toEqual([
      'supportWaitingAsked 4 min ago · Nobody yet',
      'supportLiveAsked 1 h 15 min ago · Anna',
      'salesMissedAsked just now · Nobody yet',
      'supportLiveAsked just now · Someone from the team',
    ]);
    expect(rows()[0]?.querySelector('time')?.getAttribute('datetime')).toBe('PT4M');
  });

  it('reads the waits on the page’s clock, and never below 0', async () => {
    // The page's clock is 5 minutes behind the server's: the visitor asked a minute ago.
    skew = -5 * MINUTE;
    list = [
      entry('a', 'waiting', { openedAt: serverNow() - MINUTE }),
      entry('b', 'waiting', { openedAt: serverNow() + 10 * MINUTE }),
    ];
    await show();
    expect(rows()[0]?.textContent).toContain('Asked 1 min ago');
    expect(rows()[1]?.textContent).toContain('Asked just now');
    expect(rows()[1]?.querySelector('time')?.getAttribute('datetime')).toBe('PT0M');
  });

  it('says nobody is waiting, for the session’s bots', async () => {
    await show();
    expect(text()).toContain('Nobody is waiting');
    expect(text()).toContain('a visitor of support asks for a person');
  });

  it('shows the retry notice while the poll fails, and keeps the list', async () => {
    list = [entry('a', 'waiting')];
    await show();
    failing = true;
    await settle(15_000);
    expect(text()).toContain('Can’t reach the server. Retrying…');
    expect(rows()).toHaveLength(1);
    failing = false;
    await settle(15_000);
    expect(text()).not.toContain('Can’t reach the server');
  });
});

describe('the Live view: the open chat', () => {
  it('shows the whole thread, its lines with their time, and why the bot asked for a person', async () => {
    const asked = Date.UTC(2026, 11, 30, 9, 41);
    // Some time zones are half an hour off.
    const minutes = String(new Date(asked).getMinutes()).padStart(2, '0');
    list = [entry('a', 'waiting')];
    threads.set('a', [
      message('m1', { text: 'I want a refund' }),
      message('m2', {
        role: 'assistant',
        text: 'Let me get someone.',
        handoff: 'waiting',
        asked: { reason: 'complaint', summary: 'Wants a refund for order 42.' },
        notices: [{ state: 'waiting', at: asked }],
      }),
    ]);
    await show();
    await open('a');
    expect(root.querySelector('h2')?.textContent).toBe('Chat on support');
    expect(document.activeElement).toBe(root.querySelector('h2'));
    const items = root.querySelectorAll('.ac-thread > li');
    expect(items).toHaveLength(2);
    expect(items[1]?.querySelector('.ac-live-asked')?.textContent).toBe(
      'Why the bot asked for a person: a complaintWants a refund for order 42.',
    );
    const line = items[1]?.querySelector('.ac-live-line');
    expect(line?.textContent).toMatch(
      new RegExp(`^The visitor asked for a person\\. \\d{1,2}:${minutes}\\s[AP]M$`),
    );
    expect(line?.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-30T09:41:00.000Z');
  });

  it('renders the visitor’s words and the summary as text, and the team’s through Markdown', async () => {
    await import('./markdown');
    list = [entry('a', 'live', { by: 'Anna' })];
    threads.set('a', [
      message('m1', { text: '<b>hi</b>' }),
      message('m2', {
        role: 'assistant',
        text: 'One moment.',
        asked: { reason: 'cannot_help', summary: '<b>Angry</b>' },
      }),
      message('m3', { role: 'user', author: 'visitor', text: '<b>still there?</b>' }),
      message('m4', { role: 'assistant', author: 'person', name: '<b>Anna</b>', text: '**Yes**' }),
    ]);
    await show();
    await open('a');
    await vi.waitFor(() => expect(root.querySelector('.ac-thread strong')).not.toBeNull());
    await settle();
    expect(root.querySelector('.ac-thread b')).toBeNull();
    expect(text()).toContain('<b>hi</b>');
    expect(text()).toContain('<b>still there?</b>');
    expect(text()).toContain('<b>Angry</b>');
    expect(text()).toContain('Team · <b>Anna</b>');
    expect(root.querySelector('.ac-thread strong')?.textContent).toBe('Yes');
  });

  it('loads earlier messages above the thread, keyed by their IDs', async () => {
    list = [entry('a', 'waiting')];
    threads.set('a', [message('m3'), message('m4')]);
    older.set('a', [message('m1'), message('m2')]);
    await show();
    await open('a');
    const first = root.querySelector('.ac-thread > li');
    await act(() => button('Load earlier messages')?.click());
    await settle();
    expect(sent('live-page').at(-1)?.body).toEqual({ reference: 'a.2', cursor: 'older-page' });
    expect(
      [...root.querySelectorAll('.ac-thread > li .ac-bubble')].map((b) => b.textContent),
    ).toEqual(['Message m1', 'Message m2', 'Message m3', 'Message m4']);
    // The element of m3 is the one it was: the thread grew above it.
    expect(root.querySelectorAll('.ac-thread > li')[2]).toBe(first);
    expect(button('Load earlier messages')).toBeUndefined();
  });

  it('announces a new message in a polite live region, and leaves the focus in the reply field', async () => {
    list = [entry('a', 'waiting')];
    threads.set('a', [message('m1')]);
    await show();
    await open('a');
    field()?.focus();
    threads.set('a', [message('m1'), message('m2', { author: 'visitor', text: 'Are you there?' })]);
    await settle(5_000);
    const region = root.querySelector('p.ac-sr[role="status"]');
    expect(region?.textContent).toBe('The visitor: Are you there?');
    expect(document.activeElement).toBe(field());
  });

  it('says when the visitor deleted the conversation, drops the chat from the list, and keeps the draft until it is closed', async () => {
    list = [entry('a', 'waiting'), entry('b', 'waiting')];
    await show();
    await open('a');
    await type('Draft for a');
    gone.add('a');
    await settle(5_000);
    expect(text()).toContain('The visitor deleted this conversation.');
    expect(rows().map((row) => row.dataset['target'])).toEqual(['b']);
    expect(field()?.value).toBe('Draft for a');
    expect(field()?.readOnly).toBe(true);
    await act(() => button('Back to the list')?.click());
    await settle();
    expect(rows().map((row) => row.dataset['target'])).toEqual(['b']);
  });
});

describe('the Live view: replies', () => {
  it('sends on Enter, adds a line on Shift+Enter, sends nothing on Enter while composing, and empties the field once stored', async () => {
    list = [entry('a', 'waiting')];
    await show();
    await open('a');
    await type('Hello');
    const shift = await press({ shiftKey: true });
    expect(shift.defaultPrevented).toBe(false);
    const composing = await press({ isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    expect(sent('live-reply')).toEqual([]);
    const enter = await press();
    expect(enter.defaultPrevented).toBe(true);
    const [call] = sent('live-reply');
    expect(call?.body).toMatchObject({ reference: 'a.2', target: 'a', text: 'Hello' });
    expect(String(call?.body['id'])).toMatch(REPLY_ID);
    expect(field()?.value).toBe('');
    // A stored reply asks for a poll at once, which brings it into the thread.
    expect(text()).toContain('Team · Tom');
  });

  it('refuses an empty reply and one of 4,001 characters without a request, and sends 4,000', async () => {
    list = [entry('a', 'waiting')];
    await show();
    await open('a');
    await type('   ');
    await press();
    expect(text()).toContain('Write a reply first.');
    await type('x'.repeat(4001));
    await press();
    expect(text()).toContain('A reply can be at most 4,000 characters. This one has 4,001.');
    expect(text()).toContain('4,001 of 4,000 characters.');
    expect(field()?.getAttribute('aria-invalid')).toBe('true');
    expect(field()?.hasAttribute('maxlength')).toBe(false);
    expect(sent('live-reply')).toEqual([]);
    await type('x'.repeat(4000));
    await press();
    expect(sent('live-reply')).toHaveLength(1);
    expect(field()?.value).toBe('');
  });

  it('keeps the text after busy, rate_limited and a network failure, and sends it again with the same ID', async () => {
    list = [entry('a', 'waiting')];
    await show();
    await open('a');
    await type('Hello there');
    const outcomes: (() => string | Response | 'network')[] = [
      () => 'busy',
      () =>
        Response.json({ error: { code: 'rate_limited', message: 'Slow down.' } }, { status: 429 }),
      () => 'network',
      () => 'stored',
    ];
    const said = [
      'The chat was busy, so your reply wasn’t sent. Send it again.',
      'Too many requests right now. Wait a minute, then try again.',
      'The server could not be reached. Check your connection and try again.',
    ];
    for (const words of said) {
      reply = outcomes.shift() ?? (() => 'stored');
      await press();
      expect(text()).toContain(words);
      expect(field()?.value).toBe('Hello there');
    }
    reply = () => 'stored';
    await press();
    const ids = sent('live-reply').map((call) => call.body['id']);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(1);
    expect(field()?.value).toBe('');
  });

  it('keeps what is typed while a reply is on its way, as the next reply', async () => {
    list = [entry('a', 'waiting')];
    await show();
    await open('a');
    let stored = (): void => {};
    reply = () =>
      new Promise((resolve) => {
        stored = () => resolve('stored');
      });
    await type('Yes');
    await press();
    await type('Yes, and');
    stored();
    await settle();
    expect(field()?.value).toBe('Yes, and');
    // Even the same words are a reply of their own.
    reply = () => 'stored';
    await type('Yes');
    await press();
    expect(field()?.value).toBe('');
    const ids = sent('live-reply').map((call) => call.body['id']);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('gives a changed text a new ID', async () => {
    list = [entry('a', 'waiting')];
    await show();
    await open('a');
    reply = () => 'busy';
    await type('First');
    await press();
    await type('First, changed');
    await press();
    const [first, second] = sent('live-reply').map((call) => call.body['id']);
    expect(first).not.toBe(second);
  });

  it('keeps the text when the chat ended, says the bot is back, and turns sending off', async () => {
    list = [entry('a', 'live', { by: 'Tom' })];
    await show();
    await open('a');
    reply = () => 'ended';
    await type('Too late');
    await press();
    expect(text()).toContain('This chat ended. The bot is back.');
    expect(field()?.value).toBe('Too late');
    expect(field()?.readOnly).toBe(true);
    expect(button(/^Send/)?.disabled).toBe(true);
    await press();
    expect(sent('live-reply')).toHaveLength(1);
  });

  it('asks before the first reply to a live chat someone else answers, and never blocks it', async () => {
    list = [entry('a', 'live', { by: 'Anna' })];
    await show();
    await open('a');
    await type('I can help');
    await press();
    expect(sent('live-reply')).toEqual([]);
    expect(text()).toContain('Anna is already answering this chat. Send your reply too?');
    expect(document.activeElement).toBe(button('Send anyway'));
    await act(() => button('Send anyway')?.click());
    await settle();
    expect(sent('live-reply')).toHaveLength(1);
    // After its own stored reply, the page asks no more.
    list = [entry('a', 'live', { by: 'Anna' })];
    await settle(5_000);
    await type('Anything else?');
    await press();
    expect(sent('live-reply')).toHaveLength(2);
  });

  it('names nobody when the chat has no name, and asks nothing for a waiting chat or one the session answers', async () => {
    list = [entry('a', 'live'), entry('b', 'waiting'), entry('c', 'live', { by: 'Tom' })];
    await show();
    await open('a');
    await type('Hi');
    await press();
    expect(text()).toContain('Someone from the team is already answering this chat.');
    await act(() => button('Cancel')?.click());
    expect(document.activeElement).toBe(field());
    for (const target of ['b', 'c']) {
      await open(target);
      await type(`Hi ${target}`);
      await press();
      expect(text()).not.toContain('already answering');
    }
    expect(sent('live-reply').map((call) => call.body['target'])).toEqual(['b', 'c']);
  });
});

describe('the Live view: message times (ADR-0058)', () => {
  // Local times, so the days and the clock don't depend on the runner's time zone.
  const at = (day: number, hours: number, minutes: number): number =>
    new Date(2026, 11, day, hours, minutes).getTime();
  const withTimes = (): SessionView => ({
    ...sessionOf(),
    times: resolveTimes(undefined, 'admin.console.times', 'all'),
  });
  const items = (): HTMLLIElement[] => [...root.querySelectorAll<HTMLLIElement>('.ac-thread > li')];
  /** Each message's day label and visible time, in order. */
  const shown = (): [string | undefined, string | undefined][] =>
    items().map((item) => [
      item.querySelector('.ac-day-label')?.textContent ?? undefined,
      item.querySelector('.ac-msg-time [aria-hidden]')?.textContent?.replace(/\s/g, ' ') ??
        undefined,
    ]);

  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 11, 31, 14, 30));
  });

  it('shows a day per separator and one time under each group, with the full date for screen readers', async () => {
    list = [entry('a', 'waiting')];
    threads.set('a', [
      message('m1', { at: at(30, 18, 0) }),
      message('m2', { role: 'assistant', text: 'An answer.', at: at(30, 18, 1) }),
      message('m3', { at: at(31, 14, 5) }),
      message('m4', { at: at(31, 14, 7) }),
      message('m5', { role: 'assistant', text: 'No time.' }),
    ]);
    await show(withTimes());
    await open('a');
    expect(items()).toHaveLength(5);
    expect(shown()).toEqual([
      ['Yesterday', '6:00 PM'],
      [undefined, '6:01 PM'],
      ['Today', undefined],
      [undefined, '2:07 PM'],
      [undefined, undefined],
    ]);
    // The label is the first part of the day's first message.
    expect(items()[0]?.firstElementChild?.className).toBe('ac-day');
    const time = items()[3]?.querySelector('.ac-msg-time time');
    expect(time?.getAttribute('datetime')).toBe(new Date(at(31, 14, 7)).toISOString());
    expect(time?.getAttribute('tabindex')).toBe('0');
    expect(time?.querySelector('.ac-sr')?.textContent).toBe(fullTime(at(31, 14, 7), 'en', 'auto'));
    expect(time?.querySelector('.ac-sr')?.textContent).toMatch(/^Thursday, December 31, 2026/);
    // The message without a time has none, and no separator.
    expect(items()[4]?.querySelector('time, .ac-day')).toBeNull();
  });

  it('keeps groups and separators right when an older page comes in above', async () => {
    list = [entry('a', 'waiting')];
    threads.set('a', [
      message('m3', { at: at(31, 14, 3) }),
      message('m4', { role: 'assistant', text: 'An answer.', at: at(31, 14, 4) }),
    ]);
    older.set('a', [
      message('m1', { role: 'assistant', text: 'Hello.', at: at(30, 18, 0) }),
      message('m2', { at: at(31, 14, 1) }),
    ]);
    await show(withTimes());
    await open('a');
    // All from today: no separator.
    expect(shown()).toEqual([
      [undefined, '2:03 PM'],
      [undefined, '2:04 PM'],
    ]);
    await act(() => button('Load earlier messages')?.click());
    await settle();
    // The visitor's m2 and m3 are one group across the two pages, with one time.
    expect(shown()).toEqual([
      ['Yesterday', '6:00 PM'],
      ['Today', undefined],
      [undefined, '2:03 PM'],
      [undefined, '2:04 PM'],
    ]);
  });

  it('shows the time of a reply that comes in the poll after stored, and announces no time', async () => {
    list = [entry('a', 'live', { by: 'Tom' })];
    threads.set('a', [
      message('m1', { at: at(31, 14, 25) }),
      message('m2', {
        role: 'assistant',
        author: 'person',
        name: 'Tom',
        text: 'Hello.',
        at: at(31, 14, 28),
      }),
    ]);
    await show(withTimes());
    await open('a');
    expect(shown()).toEqual([
      [undefined, '2:25 PM'],
      [undefined, '2:28 PM'],
    ]);
    await type('How can I help?');
    await press();
    // Tom's two messages are one group now: only the reply has a time.
    expect(shown()).toEqual([
      [undefined, '2:25 PM'],
      [undefined, undefined],
      [undefined, '2:30 PM'],
    ]);
    const region = root.querySelector('p.ac-sr[role="status"]');
    expect(region?.textContent).toBe('Tom: How can I help?');
    expect(root.querySelector('.ac-live-notices')?.textContent).toBe('');
  });

  it('follows clock and show, and keeps the lines’ times in every mode', async () => {
    list = [entry('a', 'waiting')];
    threads.set('a', [
      message('m1', { role: 'assistant', text: 'An answer.', at: at(31, 14, 0) }),
      message('m2', {
        at: at(31, 14, 5),
        notices: [{ state: 'waiting', at: at(31, 14, 5) }],
      }),
      message('m3', { author: 'visitor', text: 'Still there?', at: at(31, 14, 6) }),
    ]);
    await show({
      ...sessionOf(),
      times: resolveTimes({ show: 'live', clock: '24h' }, 'admin.console.times', 'all'),
    });
    await open('a');
    // Only the live chat's message has a time, on the 24-hour clock, as the line has.
    expect(shown()).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, '14:06'],
    ]);
    expect(root.querySelector('.ac-live-line time')?.textContent).toBe('14:05');
    poll.stop();
    render(null, root);
    await show({ ...sessionOf(), times: resolveTimes(false, 'admin.console.times', 'all') });
    await open('a');
    expect(root.querySelector('.ac-msg-time')).toBeNull();
    expect(root.querySelector('.ac-live-line time')?.textContent).toMatch(/^2:05\sPM$/);
  });
});

describe('the Live view: End chat and Done', () => {
  it('offers End chat for waiting and live chats, and handles ended, busy and deleted', async () => {
    list = [entry('a', 'waiting'), entry('b', 'live', { by: 'Tom' }), entry('c', 'waiting')];
    await show();
    await open('a');
    expect(button('Done')).toBeUndefined();
    ending = () => 'busy';
    await act(() => button('End chat')?.click());
    await settle();
    expect(text()).toContain('The chat was busy, so it didn’t end.');
    ending = () => 'ended';
    await act(() => button('Try again')?.click());
    await settle();
    // The busy answer asked for a poll, which sealed the reference anew.
    expect(sent('live-end').map((call) => call.body)).toEqual([
      { reference: 'a.2', target: 'a' },
      { reference: 'a.3', target: 'a' },
    ]);
    expect(text()).toContain('This chat ended. The bot is back.');
    expect(button('End chat')).toBeUndefined();

    await open('b');
    expect(button('End chat')).toBeDefined();
    ending = () => 'deleted';
    await act(() => button('End chat')?.click());
    await settle();
    expect(text()).toContain('The visitor deleted this conversation.');
    expect(rows().map((row) => row.dataset['target'])).toEqual(['c']);
  });

  it('offers Done for a missed chat only, with no reply field, and handles done, open and gone', async () => {
    list = [entry('a', 'missed'), entry('b', 'missed'), entry('c', 'missed'), entry('d', 'live')];
    await show();
    await open('d');
    expect(button('Done')).toBeUndefined();
    await open('a');
    expect(button('End chat')).toBeUndefined();
    expect(field()).toBeNull();
    marking = () => 'open';
    await act(() => button('Done')?.click());
    await settle();
    expect(text()).toContain('Someone joined this chat, so it stays on the list.');
    expect(rows().map((row) => row.dataset['target'])).toEqual(['a', 'b', 'c', 'd']);
    marking = () => 'done';
    await act(() => button('Done')?.click());
    await settle();
    expect(text()).toContain('Done. The chat is off the list.');
    expect(document.activeElement?.textContent).toBe('Done. The chat is off the list.');
    expect(rows().map((row) => row.dataset['target'])).toEqual(['b', 'c', 'd']);
    await open('b');
    marking = () => 'gone';
    await act(() => button('Done')?.click());
    await settle();
    expect(text()).toContain('That chat is no longer listed.');
    expect(rows().map((row) => row.dataset['target'])).toEqual(['c', 'd']);
  });
});

describe('the Live view: drafts, renewal and the session’s end', () => {
  it('keeps each chat’s draft across a new message, another chat, and leaving the view', async () => {
    list = [entry('a', 'waiting'), entry('b', 'waiting')];
    await show();
    await open('a');
    await type('Draft for a');
    threads.set('a', [message('m1')]);
    await settle(5_000);
    expect(field()?.value).toBe('Draft for a');
    await open('b');
    expect(field()?.value).toBe('');
    await type('Draft for b');
    await open('a');
    expect(field()?.value).toBe('Draft for a');
    await act(() => render(null, root));
    await settle(30_000);
    await mount();
    expect(field()?.value).toBe('Draft for a');
    await open('b');
    expect(field()?.value).toBe('Draft for b');
  });

  it('keeps the draft and the open chat across a renewal, which sets the next token', async () => {
    list = [entry('a', 'waiting')];
    await show(sessionOf({ endsAt: Math.floor(serverNow() / 1000) + 8 * 3600 }));
    stopLive = startLive({ poll, session, startedAt, show: () => {} });
    await open('a');
    await type('Half a reply');
    const box = field();
    await settle(12 * MINUTE);
    expect(sent('renew')).toHaveLength(1);
    expect(field()).toBe(box);
    expect(field()?.value).toBe('Half a reply');
    expect(root.querySelector('h2')?.textContent).toBe('Chat on support');
    await settle(5_000);
    expect(calls.at(-1)?.token).toBe('token-1');
  });

  for (const [name, offset] of [
    ['on the same clock', 0],
    ['with the page 5 minutes ahead', 5 * MINUTE],
    ['with the page 5 minutes behind', -5 * MINUTE],
  ] as const) {
    it(`warns from 10 minutes before the session ends, ${name}`, async () => {
      skew = offset;
      // The session ends 30 minutes from now on the server's clock, and so on the page's.
      await show(sessionOf({ endsAt: Math.floor(serverNow() / 1000) + 30 * 60 }));
      await settle(19 * MINUTE + 45_000);
      expect(text()).not.toContain('Your session ends');
      await settle(15_000);
      expect(text()).toMatch(
        /Your session ends at \d{1,2}:\d\d\s[AP]M\. Signing in again reloads the page, and drafts are lost\./,
      );
    });
  }

  it('never warns, and never renews, without the session’s end', async () => {
    await show();
    stopLive = startLive({ poll, session, startedAt, show: () => {} });
    await settle(60 * MINUTE);
    expect(text()).not.toContain('Your session ends');
    expect(sent('renew')).toEqual([]);
  });
});

describe('the Live view: Settings (ADR-0057)', () => {
  const toggle = (): HTMLButtonElement | undefined => button('Settings');

  async function flip(): Promise<void> {
    await act(() => toggle()?.click());
    await settle();
  }

  beforeEach(async () => {
    // Loaded once, so the chunk's import resolves at once under fake timers.
    await import('./live-settings');
  });

  it('shows the toggle only with session.live.settings, and reads nothing before Settings open', async () => {
    await show();
    expect(toggle()).toBeUndefined();
    await act(() => render(null, root));
    poll.stop();
    await show(sessionOf({ settings: true }));
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle()?.closest('.ac-live-tools')).not.toBeNull();
    await settle(60_000);
    expect(sent('live-settings')).toEqual([]);
    await flip();
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    expect(sent('live-settings')).toHaveLength(1);
    expect(root.querySelector('h2')?.textContent).toBe('Live chat settings');
  });

  it('focuses the part’s heading on open, and the toggle on close', async () => {
    await show(sessionOf({ settings: true }));
    toggle()?.focus();
    await flip();
    expect(document.activeElement).toBe(root.querySelector('h2'));
    await flip();
    expect(root.querySelector('h2')).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it('takes the place of the list and the open chat, which come back with the draft, while the poll goes on', async () => {
    list = [entry('a', 'waiting'), entry('b', 'waiting')];
    await show(sessionOf({ settings: true }));
    await open('a');
    await type('Draft for a');
    await flip();
    expect(root.querySelector('.ac-live')).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(field()).toBeNull();
    expect(root.querySelector('.ac-live-tools')).not.toBeNull();
    const before = sent('live').length;
    await settle(10_000);
    expect(sent('live').length).toBeGreaterThan(before);
    expect(sent('live').at(-1)?.body['chat']).toMatchObject({ target: 'a' });
    expect(document.title).toBe('(2) askdare console');
    await flip();
    expect(root.querySelector('.ac-live.ac-live-open')).not.toBeNull();
    expect(root.querySelector('.ac-live-chat h2')?.textContent).toBe('Chat on support');
    expect(field()?.value).toBe('Draft for a');
    expect(document.activeElement).toBe(toggle());
  });

  it('drops the unsaved edits when it closes', async () => {
    await show(sessionOf({ settings: true }));
    await flip();
    const minutes = root.querySelector<HTMLInputElement>('input[type="number"]');
    await act(() => {
      if (!minutes) return;
      minutes.value = '7';
      minutes.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flip();
    await flip();
    expect(root.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('10');
    expect(sent('live-settings')).toHaveLength(2);
    expect(sent('live-settings-save')).toEqual([]);
  });
});
