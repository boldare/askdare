// Runs with React aliased to Preact 11, as the iframe app is built (vitest.config.ts).
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { createFixtureStore } from '../chat/fixture-store';
import type { HostBridge } from '../chat/host-bridge';
import type { ChatMessage, ChatState } from '../chat/state';
import type { ChatStore } from '../chat/store';
import { testConfig } from '../chat/testing/fake-server';
import { CHAT_TIMES, type ResolvedTimes } from '../times/options';
import { App } from '../widget-app/app';

/** The reader's clock: 31 December 2026, 14:30, in the reader's own time zone. */
const NOW = new Date(2026, 11, 31, 14, 30).getTime();
const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 11, day, hour, minute).getTime();
const short = (when: number): string =>
  new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(when);
const full = (when: number): string =>
  new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' }).format(when);

const message = (
  id: string,
  role: ChatMessage['role'],
  when: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role,
  text: id,
  citations: [],
  attachments: 0,
  status: 'done',
  at: when,
  ...extra,
});

/** Yesterday's question, today's request for a person, and Anna's replies. */
const ASKED: readonly ChatMessage[] = [
  message('v1', 'user', at(30, 10, 0)),
  message('b1', 'assistant', at(30, 10, 1)),
  message('v2', 'user', at(31, 14, 0)),
  message('b2', 'assistant', at(31, 14, 0), {
    handoff: 'live',
    notices: [
      { state: 'waiting', at: at(31, 14, 1) },
      { state: 'live', at: at(31, 14, 3), name: 'Anna' },
    ],
  }),
];
const REPLIED: readonly ChatMessage[] = [
  ...ASKED,
  message('p1', 'assistant', at(31, 14, 4), { author: 'person', name: 'Anna' }),
  message('p2', 'assistant', at(31, 14, 6), { author: 'person', name: 'Anna' }),
];

const bridge: HostBridge = {
  embedded: true,
  close: () => {},
  emit: () => {},
  onHidden: () => () => {},
  onConfigure: () => () => {},
  handshake: Promise.resolve(),
  onIdentify: () => () => {},
  onLocale: () => () => {},
  onTheme: () => () => {},
};

const timed = (times?: ResolvedTimes): ChatConfig => {
  const config = testConfig({ handoff: true });
  return times ? { ...config, widget: { ...config.widget, times } } : config;
};

const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

/** The iframe's app on a store whose messages the test changes, as a live chat's reads do. */
async function open(messages: readonly ChatMessage[], config: ChatConfig, close?: () => void) {
  const base = createFixtureStore(config, { messages });
  let state: ChatState = base.getSnapshot();
  const listeners = new Set<() => void>();
  const store: ChatStore = {
    ...base,
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  // Floating, with a way to close it, only for `close`: a floating chat takes the focus.
  root.render(
    close ? (
      <App store={store} bridge={{ ...bridge, close }} />
    ) : (
      <App store={store} bridge={bridge} inline />
    ),
  );
  cleanups.push(() => {
    root.unmount();
    container.remove();
  });
  await vi.waitFor(() => expect(container.querySelector('[data-ask-part="message"]')).toBeTruthy());
  return {
    container,
    show(next: readonly ChatMessage[]) {
      state = { ...state, messages: next };
      for (const listener of listeners) listener();
    },
  };
}

const times = (root: ParentNode) =>
  [...root.querySelectorAll('[data-ask-part="message-time"] [aria-hidden="true"]')].map(
    (time) => time.textContent,
  );
const days = (root: ParentNode) =>
  [...root.querySelectorAll('[data-ask-part="day-label"]')].map((label) => label.textContent);

describe('message times in the iframe’s panel', () => {
  it('show on a live chat’s messages by default, as replies arrive', async () => {
    const { container, show } = await open(ASKED, timed());
    expect(times(container)).toEqual([]);
    show(REPLIED);
    await vi.waitFor(() => expect(times(container)).toEqual([short(at(31, 14, 6))]));
    // All of the live chat is from today: no separator.
    expect(days(container)).toEqual([]);
    // The lines keep their times.
    expect(
      [...container.querySelectorAll('[data-ask-part="notice-time"]')].map((t) => t.textContent),
    ).toEqual([short(at(31, 14, 1)), short(at(31, 14, 3))]);
  });

  it("show on every message with show: 'all', with a separator per day and the full date", async () => {
    const { container } = await open(REPLIED, timed({ ...CHAT_TIMES, show: 'all' }));
    expect(days(container)).toEqual(['Yesterday', 'Today']);
    expect(times(container)).toEqual(
      [at(30, 10, 0), at(30, 10, 1), at(31, 14, 0), at(31, 14, 0), at(31, 14, 6)].map(short),
    );
    const time = container.querySelector<HTMLElement>('[data-ask-part="message-time"]');
    expect(time?.getAttribute('datetime')).toBe(new Date(at(30, 10, 0)).toISOString());
    expect(time?.getAttribute('tabindex')).toBe('0');
    expect(time?.getAttribute('data-full')).toBe(full(at(30, 10, 0)));
    const read = time?.lastElementChild as HTMLElement | null;
    expect(read?.textContent).toBe(full(at(30, 10, 0)));
    expect(read?.style.clipPath).toBe('inset(50%)');
    expect(read?.style.position).toBe('absolute');
    // Outside the bubble, under what the message says.
    expect(time?.closest('[data-ask-part="bubble"]')).toBeNull();
    expect(time?.parentElement?.getAttribute('data-ask-part')).toBe('message-body');
    expect(
      container
        .querySelector('[data-ask-part="day"]')
        ?.nextElementSibling?.getAttribute('data-ask-part'),
    ).toBe('message');
  });

  it('hides a full date on Escape before the chat closes, until the focus leaves its time', async () => {
    const close = vi.fn();
    const { container } = await open(REPLIED, timed(), close);
    const time = container.querySelector<HTMLElement>('[data-ask-part="message-time"]');
    const pressEscape = (): void => {
      const init = { key: 'Escape', bubbles: true, cancelable: true };
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init));
    };
    time?.focus();
    pressEscape();
    expect(time?.hasAttribute('data-dismissed')).toBe(true);
    expect(close).not.toHaveBeenCalled();
    // The focus stayed, and the next Escape is the chat's.
    expect(document.activeElement).toBe(time);
    pressEscape();
    expect(close).toHaveBeenCalledTimes(1);
    time?.blur();
    expect(time?.hasAttribute('data-dismissed')).toBe(false);
  });

  it("marks every time with data-hover for messages: 'hover'", async () => {
    const { container } = await open(REPLIED, timed({ ...CHAT_TIMES, messages: 'hover' }));
    const all = container.querySelectorAll('[data-ask-part="message-time"]');
    expect(all).toHaveLength(2);
    for (const time of all) expect(time.hasAttribute('data-hover')).toBe(true);
  });
});
