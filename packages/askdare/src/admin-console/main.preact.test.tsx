import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEntry, SessionView } from './types';

// The console with and without live chat (ADR-0055): the Live tab first for a user who may answer
// and never otherwise, the count of waiting chats on the tab and in the title, and a sign-out that
// says this tab no longer takes chats with the token it still has.

interface Call {
  readonly action: string;
  readonly body: Record<string, unknown>;
  readonly token: string | undefined;
}

let calls: Call[];
let session: SessionView & { token: string };
let chats: LiveEntry[];
let expired: boolean;

const waiting = (target: string, state: LiveEntry['state'] = 'waiting'): LiveEntry => ({
  reference: target,
  target,
  bot: 'support',
  state,
  openedAt: Date.now(),
  activityAt: Date.now(),
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  calls = [];
  chats = [];
  expired = false;
  session = {
    token: 'token-0',
    expiresAt: Math.floor(Date.now() / 1000) + 900,
    role: 'owner',
    bots: ['support'],
    scoped: false,
    store: { name: 'memory', transcripts: true },
    retentionDays: 30,
    dashboard: false,
  };
  document.title = 'askdare console';
  document.body.innerHTML = '<div id="askdare-console"></div>';
  history.replaceState(null, '', '/admin#identity=signed');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      const headers = init.headers as Record<string, string>;
      calls.push({
        action,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        token: headers['Authorization']?.replace('Bearer ', ''),
      });
      if (expired && action !== 'session') {
        return Response.json({ error: { code: 'session_expired', message: 'x' } }, { status: 401 });
      }
      switch (action) {
        case 'session':
          return Response.json(session);
        case 'config':
          return Response.json({ bots: [{ id: 'support', model: 'm', instructions: '' }] });
        case 'live':
          return Response.json({ chats });
        default:
          return Response.json({});
      }
    }),
  );
});

afterEach(async () => {
  const { render } = await import('preact');
  const root = document.getElementById('askdare-console');
  if (root) render(null, root);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function boot(): Promise<void> {
  // Loaded ahead, so that the page's own import of the chunk settles with the fake timers.
  await import('./live');
  await act(async () => {
    await import('./main');
  });
  await settle();
  await settle();
}

const tabs = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Console"] button'),
];
const tabNames = (): string[] => tabs().map((tab) => tab.textContent ?? '');
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === name);
const switchOf = (): HTMLButtonElement | null => document.querySelector('[role="switch"]');

describe('the console without live chat', () => {
  it('has the same views as before, in the same order, with no count and its own title', async () => {
    await boot();
    expect(tabNames()).toEqual(['Bots', 'Doctor', 'Playground', 'Tests', 'Conversations']);
    expect(document.querySelector('.ac-badge')).toBeNull();
    await settle(60_000);
    expect(document.title).toBe('askdare console');
    expect(calls.map((call) => call.action)).toEqual(['session', 'config']);
  });
});

describe('the console with live chat', () => {
  beforeEach(() => {
    session = { ...session, live: { bots: ['support'], checkSeconds: 5, name: 'Tom' } };
  });

  it('shows Live first, at once, with the count of waiting chats on its tab and in the title', async () => {
    chats = [waiting('a'), waiting('b'), waiting('c', 'live'), waiting('d', 'missed')];
    await boot();
    expect(tabNames()[0]).toBe('Live 2 waiting');
    expect(tabNames().slice(1)).toEqual(['Bots', 'Doctor', 'Playground', 'Tests', 'Conversations']);
    expect(tabs()[0]?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('h1')?.textContent).toBe('Live');
    expect(switchOf()).not.toBeNull();
    expect(document.title).toBe('(2) askdare console');
    chats = [waiting('c', 'live')];
    await settle(15_000);
    expect(tabNames()[0]).toBe('Live');
    expect(document.querySelector('.ac-badge')).toBeNull();
    expect(document.title).toBe('askdare console');
  });

  it('keeps counting in other views', async () => {
    await boot();
    await act(() => tabs()[1]?.click());
    chats = [waiting('a')];
    await settle(15_000);
    expect(tabNames()[0]).toBe('Live 1 waiting');
    expect(document.title).toBe('(1) askdare console');
  });

  it('says on sign-out, with the token it still has, that this tab no longer takes chats, then sends nothing', async () => {
    chats = [waiting('a')];
    await boot();
    expect(switchOf()?.getAttribute('aria-checked')).toBe('false');
    await act(() => switchOf()?.click());
    await settle();
    expect(switchOf()?.getAttribute('aria-checked')).toBe('true');
    expect(calls.filter((call) => call.action === 'live-attend').map((call) => call.body)).toEqual([
      { taking: true },
    ]);
    await act(() => button('Sign out')?.click());
    await settle();
    expect(calls.at(-1)).toEqual({
      action: 'live-attend',
      body: { taking: false },
      token: 'token-0',
    });
    expect(document.title).toBe('askdare console');
    expect(document.body.textContent).toContain('You’re signed out.');
    const before = calls.length;
    await settle(5 * 60_000);
    expect(calls).toHaveLength(before);
  });

  it('forgets the drafts and what it knew of the chats on sign-out', async () => {
    await boot();
    const { drafts, dropped, joined } = await import('./live-memory');
    drafts.set('a', { text: 'Half a reply' });
    joined.add('a');
    dropped.add('1 a');
    await act(() => button('Sign out')?.click());
    await settle();
    expect([drafts.size, joined.size, dropped.size]).toEqual([0, 0, 0]);
  });

  it('stops without a request when the session ends on its own', async () => {
    chats = [waiting('a')];
    await boot();
    await act(() => switchOf()?.click());
    await settle();
    expired = true;
    await settle(15_000);
    expect(document.body.textContent).toContain('Your session has ended.');
    expect(document.title).toBe('askdare console');
    expect(calls.some((call) => call.body['taking'] === false)).toBe(false);
    const before = calls.length;
    await settle(5 * 60_000);
    expect(calls).toHaveLength(before);
  });
});
