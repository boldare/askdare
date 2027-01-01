// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createRef, type ReactElement, type RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { createFixtureStore } from '../chat/fixture-store';
import type { ChatMessage, ChatNotice, ChatState } from '../chat/state';
import type { ChatStore } from '../chat/store';
import { testConfig } from '../chat/testing/fake-server';
import { textsFor } from '../i18n/texts';
import { CHAT_TIMES, type MessageTimes, resolveTimes } from '../times/options';
import { ChatProvider } from './context';
import { DefaultChat } from './default-chat';
import {
  Day,
  Message,
  MessageList,
  MessageNotices,
  Messages,
  MessageText,
  MessageTime,
  useMessage,
} from './headless';

/*
 * Times on the messages visitors see (ADR-0058): where `widget.times` puts them over the messages
 * shown, how they read, and that nothing about them is announced.
 */

/** The reader's clock: 31 December 2026, 14:30, in the reader's own time zone. */
const NOW = new Date(2026, 11, 31, 14, 30).getTime();
const at = (day: number, hour: number, minute: number): number =>
  new Date(2026, 11, day, hour, minute).getTime();

beforeEach(() => {
  // Only Date, so waitFor keeps its own timers.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const message = (
  id: string,
  role: ChatMessage['role'],
  when: number | undefined,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role,
  text: id,
  citations: [],
  attachments: 0,
  status: 'done',
  ...(when === undefined ? {} : { at: when }),
  ...extra,
});
const visitor = (id: string, when: number | undefined, extra?: Partial<ChatMessage>) =>
  message(id, 'user', when, extra);
const bot = (id: string, when: number | undefined, extra?: Partial<ChatMessage>) =>
  message(id, 'assistant', when, extra);
const person = (id: string, when: number | undefined, extra?: Partial<ChatMessage>) =>
  message(id, 'assistant', when, { author: 'person', name: 'Anna', ...extra });
const notice = (state: ChatNotice['state'], when: number, name?: string): ChatNotice => ({
  state,
  at: when,
  ...(name ? { name } : {}),
});

/**
 * A conversation from yesterday into a live chat today: two messages yesterday, a question and
 * the answer that asked for a person, the visitor writing while waiting, Anna joining and writing
 * twice, the visitor again, Anna's last reply and the end, then the bot again.
 */
const BEFORE: readonly ChatMessage[] = [
  visitor('v1', at(30, 10, 0)),
  bot('b1', at(30, 10, 1)),
  visitor('v2', at(31, 14, 0)),
  bot('b2', at(31, 14, 0)),
];
const DURING: readonly ChatMessage[] = [
  ...BEFORE.slice(0, 3),
  bot('b2', at(31, 14, 0), { handoff: 'live', notices: [notice('waiting', at(31, 14, 1))] }),
  visitor('v3', at(31, 14, 2), { notices: [notice('live', at(31, 14, 5), 'Anna')] }),
  person('p1', at(31, 14, 6)),
  person('p2', at(31, 14, 8)),
];
const AFTER: readonly ChatMessage[] = [
  ...DURING,
  visitor('v4', at(31, 14, 9)),
  person('p3', at(31, 14, 10), { notices: [notice('ended', at(31, 14, 12), 'Anna')] }),
  visitor('v5', at(31, 14, 20)),
  bot('b5', at(31, 14, 20)),
];
const STAGES = { before: BEFORE, during: DURING, after: AFTER } as const;

type Clock = NonNullable<MessageTimes['clock']>;
const HOUR_CYCLES = { auto: undefined, '12h': 'h12', '24h': 'h23' } as const;
/** The short time as `Intl` writes it in a language and clock. */
const short = (when: number, clock: Clock = 'auto', locale = 'en'): string =>
  new Intl.DateTimeFormat(locale, { timeStyle: 'short', hourCycle: HOUR_CYCLES[clock] }).format(
    when,
  );
const full = (when: number, locale = 'en'): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short' }).format(when);
const date = (when: number, locale = 'en'): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(when);

/** A config with the bot's times option, resolved as the server sends it. */
const timed = (
  times?: boolean | 'live' | 'all' | MessageTimes,
  locale = 'en',
  change: Partial<ChatConfig> = {},
): ChatConfig => {
  const config = testConfig(change);
  return {
    ...config,
    widget: {
      ...config.widget,
      locale,
      texts: textsFor(locale),
      ...(times === undefined ? {} : { times: resolveTimes(times, 'widget.times', 'live') }),
    },
  };
};

/** A store whose messages the test changes, as reads and streamed answers do. */
function liveStore(messages: readonly ChatMessage[], config: ChatConfig) {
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
  return {
    store,
    show(next: readonly ChatMessage[]): void {
      act(() => {
        state = { ...state, messages: next };
        for (const listener of listeners) listener();
      });
    },
  };
}

/** The headless chat in the order the default look has, with the time outside the bubble. */
function Chat({ store }: { readonly store: ChatStore }): ReactElement {
  return (
    <ChatProvider store={store}>
      <Messages>
        <MessageList>
          <Day />
          <Message>
            <MessageText />
            <MessageTime />
          </Message>
          <MessageNotices />
        </MessageList>
      </Messages>
    </ChatProvider>
  );
}

const show = (messages: readonly ChatMessage[], config: ChatConfig) =>
  render(<Chat store={createFixtureStore(config, { messages })} />);

/** A list item of your own markup, with the separator's ref on `v1` and the time's on `b2`. */
function OwnItem(props: {
  readonly day: RefObject<HTMLParagraphElement | null>;
  readonly time: RefObject<HTMLTimeElement | null>;
}): ReactElement {
  const { id } = useMessage();
  return (
    <li>
      <Day className="separator" ref={id === 'v1' ? props.day : undefined} />
      <Message>
        <MessageText />
      </Message>
      <MessageTime
        className="when"
        title="Sent"
        tabIndex={-1}
        ref={id === 'b2' ? props.time : undefined}
      />
    </li>
  );
}

/** Each message's separator and time, which count how often they render. */
function Probe({ count }: { readonly count: (key: string) => string }): ReactElement {
  const { id } = useMessage();
  return (
    <>
      <Day>{() => count(`day:${id}`)}</Day>
      <MessageTime>{() => count(`time:${id}`)}</MessageTime>
    </>
  );
}

/**
 * The conversation as the eye reads it: `[label]` for a day, a message's text with its time,
 * and `(state time)` for a live chat's line.
 */
function timeline(root: ParentNode = document): string[] {
  return [
    ...root.querySelectorAll(
      '[data-ask-part="day"], [data-ask-part="message"], [data-ask-part="notice"]',
    ),
  ].map((item) => {
    const part = item.getAttribute('data-ask-part');
    if (part === 'day') return `[${item.textContent}]`;
    if (part === 'notice') {
      const time = item.querySelector('[data-ask-part="notice-time"]')?.textContent;
      return `(${item.getAttribute('data-state')} ${time})`;
    }
    const text = item.querySelector('[data-ask-part="bubble"]')?.textContent ?? '';
    const time = item.querySelector('[data-ask-part="message-time"] [aria-hidden="true"]');
    return time ? `${text} ${time.textContent}` : text;
  });
}

/** What the timeline should be: the messages with a time, and the days' labels above messages. */
function expected(
  messages: readonly ChatMessage[],
  withTime: readonly string[],
  days: Readonly<Record<string, string>> = {},
  clock: Clock = 'auto',
): string[] {
  return messages.flatMap((item) => [
    ...(days[item.id] ? [`[${days[item.id]}]`] : []),
    withTime.includes(item.id) && item.at !== undefined
      ? `${item.id} ${short(item.at, clock)}`
      : item.id,
    ...(item.notices ?? []).map((line) => `(${line.state} ${short(line.at, clock)})`),
  ]);
}

const TWO_DAYS = { v1: 'Yesterday', v2: 'Today' } as const;
const EVERY = ['v1', 'b1', 'v2', 'b2', 'v3', 'p1', 'p2', 'v4', 'p3', 'v5', 'b5'];
const LIVE = ['v3', 'p1', 'p2', 'v4', 'p3'];

describe('where times go', () => {
  it.each([
    // `show` alone: by default only the live chat's messages, from the request on.
    ['the defaults', undefined, 'before', [], {}],
    ['the defaults', undefined, 'during', ['v3', 'p2'], {}],
    ['the defaults', undefined, 'after', ['v3', 'p2', 'v4', 'p3'], {}],
    ["show: 'live'", 'live', 'after', ['v3', 'p2', 'v4', 'p3'], {}],
    ["show: 'all'", 'all', 'before', ['v1', 'b1', 'v2', 'b2'], TWO_DAYS],
    ["show: 'all'", 'all', 'during', ['v1', 'b1', 'v2', 'b2', 'v3', 'p2'], TWO_DAYS],
    [
      "show: 'all'",
      'all',
      'after',
      ['v1', 'b1', 'v2', 'b2', 'v3', 'p2', 'v4', 'p3', 'v5', 'b5'],
      TWO_DAYS,
    ],
    [
      'show: true',
      true,
      'after',
      ['v1', 'b1', 'v2', 'b2', 'v3', 'p2', 'v4', 'p3', 'v5', 'b5'],
      TWO_DAYS,
    ],
    ['show: false', false, 'before', [], {}],
    ['show: false', false, 'during', [], {}],
    ['show: false', false, 'after', [], {}],
    // `messages` alone, with the live chat's messages.
    ["messages: 'group'", { messages: 'group' }, 'after', ['v3', 'p2', 'v4', 'p3'], {}],
    ["messages: 'each'", { messages: 'each' }, 'before', [], {}],
    ["messages: 'each'", { messages: 'each' }, 'during', ['v3', 'p1', 'p2'], {}],
    ["messages: 'each'", { messages: 'each' }, 'after', LIVE, {}],
    ["messages: 'hover'", { messages: 'hover' }, 'during', ['v3', 'p1', 'p2'], {}],
    ["messages: 'hover'", { messages: 'hover' }, 'after', LIVE, {}],
    ['messages: false', { messages: false }, 'after', [], {}],
    // `days` alone: all of the live chat is from today, so there is no separator either way.
    ['days: true', { days: true }, 'after', ['v3', 'p2', 'v4', 'p3'], {}],
    ['days: false', { days: false }, 'after', ['v3', 'p2', 'v4', 'p3'], {}],
    // Together.
    ["show: 'all', messages: 'each'", { show: 'all', messages: 'each' }, 'after', EVERY, TWO_DAYS],
    [
      "show: 'all', days: false",
      { show: 'all', days: false },
      'before',
      ['v1', 'b1', 'v2', 'b2'],
      {},
    ],
    ["show: 'all', messages: false", { show: 'all', messages: false }, 'after', [], TWO_DAYS],
    [
      "show: 'all', messages: 'hover', days: false",
      { show: 'all', messages: 'hover', days: false },
      'during',
      ['v1', 'b1', 'v2', 'b2', 'v3', 'p1', 'p2'],
      {},
    ],
    ['show: false, messages: each', { show: false, messages: 'each' }, 'after', [], {}],
  ] as const)('%s, %s: %s a live chat', (_, times, stage, withTime, days) => {
    const messages = STAGES[stage];
    show(messages, timed(times));
    expect(timeline()).toEqual(expected(messages, withTime, days));
  });

  it("shows only the lines' times with show: false, as before times on messages", () => {
    show(AFTER, timed(false));
    expect(document.querySelectorAll('[data-ask-part="message-time"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-ask-part="day"]')).toHaveLength(0);
    expect(
      [...document.querySelectorAll('[data-ask-part="notice-time"]')].map(
        (time) => time.textContent,
      ),
    ).toEqual([at(31, 14, 1), at(31, 14, 5), at(31, 14, 12)].map((when) => short(when)));
  });

  it('keeps the separators with messages: false', () => {
    show(BEFORE, timed({ show: 'all', messages: false }));
    expect(timeline()).toEqual(['[Yesterday]', 'v1', 'b1', '[Today]', 'v2', 'b2']);
  });

  it('renders a config without times with the defaults', () => {
    const config = testConfig();
    expect(config.widget).not.toHaveProperty('times');
    show(AFTER, config);
    expect(timeline()).toEqual(expected(AFTER, ['v3', 'p2', 'v4', 'p3']));
    cleanup();
    show(AFTER, timed({ ...CHAT_TIMES }));
    expect(timeline()).toEqual(expected(AFTER, ['v3', 'p2', 'v4', 'p3']));
  });

  it('puts no time on a message without one, as after a reload on OpenAI Conversations', () => {
    const reloaded = AFTER.map(({ at: _at, ...item }) => item);
    show(reloaded, timed('all'));
    expect(timeline()).toEqual(expected(reloaded, []));
  });

  it.each([
    [1, [at(31, 14, 0), at(31, 14, 1), at(31, 14, 2)], ['m2', 'm3']],
    [5, [at(31, 14, 0), at(31, 14, 5), at(31, 14, 6)], ['m2', 'm3']],
    [60, [at(31, 13, 0), at(31, 14, 0), at(31, 14, 1)], ['m2', 'm3']],
    [60, [at(31, 13, 0), at(31, 13, 30), at(31, 14, 0)], ['m3']],
  ])(
    'groups one author’s messages within groupMinutes %i of the first, and not a minute over',
    (groupMinutes, [first, second, third], withTime) => {
      const messages = [visitor('m1', first), visitor('m2', second), visitor('m3', third)];
      show(messages, timed({ show: 'all', groupMinutes }));
      expect(timeline()).toEqual(expected(messages, withTime));
    },
  );

  it('splits a group at midnight, with a separator for each day', () => {
    const messages = [visitor('m1', at(30, 23, 58)), visitor('m2', at(31, 0, 1))];
    show(messages, timed('all'));
    expect(timeline()).toEqual(expected(messages, ['m1', 'm2'], { m1: 'Yesterday', m2: 'Today' }));
  });

  it('has no separator when every message is from today', () => {
    const messages = [visitor('m1', at(31, 9, 0)), bot('m2', at(31, 9, 0))];
    show(messages, timed({ show: 'all', messages: 'each' }));
    expect(document.querySelector('[data-ask-part="day"]')).toBeNull();
    expect(timeline()).toEqual(expected(messages, ['m1', 'm2']));
  });

  it('places groups and separators again when an older page goes in above', () => {
    const latest = [visitor('v3', at(31, 14, 0)), bot('b3', at(31, 14, 0))];
    const older = [
      visitor('v1', at(29, 9, 0)),
      bot('b1', at(29, 9, 1)),
      visitor('v2', at(29, 9, 3)),
      visitor('v2b', at(29, 9, 4)),
    ];
    const chat = liveStore(latest, timed('all'));
    render(<Chat store={chat.store} />);
    expect(timeline()).toEqual(expected(latest, ['v3', 'b3']));
    chat.show([...older, ...latest]);
    expect(timeline()).toEqual(
      expected([...older, ...latest], ['v1', 'b1', 'v2b', 'v3', 'b3'], {
        v1: date(at(29, 9, 0)),
        v3: 'Today',
      }),
    );
  });

  it("times a person's message whose chat began on an older page, with show: 'live'", () => {
    // No line before it: the notices are on the page not loaded yet.
    const shown = [person('p1', at(31, 14, 6)), visitor('v1', at(31, 14, 7))];
    render(<Chat store={liveStore(shown, timed()).store} />);
    expect(timeline()).toEqual(expected(shown, ['p1']));
  });

  it("places times again when only a message's lines change", () => {
    const pair = [visitor('v1', at(31, 14, 0)), visitor('v2', at(31, 14, 1))];
    const chat = liveStore(pair, timed('all'));
    render(<Chat store={chat.store} />);
    expect(timeline()).toEqual(expected(pair, ['v2']));
    const lined = [{ ...pair[0], notices: [notice('waiting', at(31, 14, 1))] }, pair[1]];
    chat.show(lined as readonly ChatMessage[]);
    // The line now stands between them, so each is a group.
    expect(timeline()).toEqual(expected(lined as readonly ChatMessage[], ['v1', 'v2']));
  });

  it('names the day again on the first render after midnight', () => {
    const shown = [visitor('v1', at(30, 10, 0)), visitor('v2', at(31, 14, 0))];
    const chat = liveStore(shown, timed('all'));
    render(<Chat store={chat.store} />);
    const labels = () =>
      [...document.querySelectorAll('[data-ask-part="day-label"]')].map((day) => day.textContent);
    expect(labels()).toEqual(['Yesterday', 'Today']);
    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    chat.show([...shown]);
    expect(labels()).toEqual([date(at(30, 10, 0)), 'Yesterday']);
  });

  it('starts showing times on the live chat as its lines arrive', () => {
    const chat = liveStore(BEFORE, timed());
    render(<Chat store={chat.store} />);
    expect(document.querySelector('[data-ask-part="message-time"]')).toBeNull();
    chat.show(DURING);
    expect(timeline()).toEqual(expected(DURING, ['v3', 'p2']));
    chat.show(AFTER);
    expect(timeline()).toEqual(expected(AFTER, ['v3', 'p2', 'v4', 'p3']));
  });
});

describe('how times read', () => {
  it.each(['auto', '12h', '24h'] as const)(
    'writes messages and the lines on the %s clock',
    (clock) => {
      show(AFTER, timed({ clock }));
      expect(timeline()).toEqual(expected(AFTER, ['v3', 'p2', 'v4', 'p3'], {}, clock));
    },
  );

  it('follows the language with clock: auto, and the bot with 12h or 24h', () => {
    const p2 = at(31, 14, 8);
    const read = (locale: string, clock: Clock): string => {
      const { unmount } = show(AFTER, timed({ clock }, locale));
      const time = document.querySelectorAll('[data-ask-part="message-time"] [aria-hidden]')[1];
      unmount();
      return time?.textContent ?? '';
    };
    expect(read('en', 'auto')).toBe(short(p2, 'auto', 'en'));
    expect(read('en', 'auto')).toMatch(/^2:08\sPM$/);
    expect(read('de', 'auto')).toBe('14:08');
    expect(read('pl', 'auto')).toBe('14:08');
    expect(read('en', '24h')).toBe('14:08');
    expect(read('de', '12h')).toBe(short(p2, '12h', 'de'));
    expect(read('de', '12h')).toMatch(/^0?2:08\s/);
  });

  it("keeps the lines' text of clock: auto exactly as before", () => {
    for (const locale of ['en', 'pl', 'de']) {
      const { unmount } = show(AFTER, timed(undefined, locale));
      expect(
        [...document.querySelectorAll('[data-ask-part="notice-time"]')].map((t) => t.textContent),
      ).toEqual(
        [at(31, 14, 1), at(31, 14, 5), at(31, 14, 12)].map((when) =>
          new Date(when).toLocaleTimeString(locale, { timeStyle: 'short' }),
        ),
      );
      unmount();
    }
  });

  it.each(['en', 'cs', 'de', 'es', 'fr', 'it', 'pl'])(
    'names today and yesterday in %s as the browser does, capitalised',
    (locale) => {
      const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
      const capital = (label: string) => label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
      show(BEFORE, timed('all', locale));
      const labels = [...document.querySelectorAll('[data-ask-part="day-label"]')].map(
        (label) => label.textContent,
      );
      expect(labels).toEqual([
        capital(relative.format(-1, 'day')),
        capital(relative.format(0, 'day')),
      ]);
    },
  );

  it('names an older day by its date in the visitor’s language', () => {
    const older = at(20, 12, 0);
    show([visitor('m1', older), visitor('m2', at(31, 9, 0))], timed('all', 'pl'));
    expect(
      [...document.querySelectorAll('[data-ask-part="day-label"]')].map((l) => l.textContent),
    ).toEqual([date(older, 'pl'), 'Dzisiaj']);
  });

  it('holds the full date in each time for screen readers, hidden from the eye by an inline style', () => {
    show(AFTER, timed({ messages: 'hover' }));
    const times = [...document.querySelectorAll<HTMLElement>('[data-ask-part="message-time"]')];
    expect(times).toHaveLength(LIVE.length);
    for (const [index, time] of times.entries()) {
      const when = AFTER.find((item) => item.id === LIVE[index])?.at as number;
      expect(time.tagName).toBe('TIME');
      expect(time.getAttribute('datetime')).toBe(new Date(when).toISOString());
      expect(time.hasAttribute('data-hover')).toBe(true);
      expect(time.tabIndex).toBe(0);
      expect(time.dataset['full']).toBe(full(when));
      const [seen, read] = [...time.children] as HTMLElement[];
      expect(seen?.getAttribute('aria-hidden')).toBe('true');
      expect(seen?.textContent).toBe(short(when));
      expect(read?.textContent).toBe(full(when));
      expect(read?.getAttribute('aria-hidden')).toBeNull();
      expect(read?.style.position).toBe('absolute');
      expect(read?.style.clipPath).toBe('inset(50%)');
      expect(read?.style.overflow).toBe('hidden');
    }
    cleanup();
    show(AFTER, timed({ messages: 'each' }));
    expect(document.querySelector('[data-ask-part="message-time"][data-hover]')).toBeNull();
  });

  it('takes a function for each part’s content, and keeps the full date in the time', () => {
    const messages = [visitor('m1', at(30, 18, 0)), visitor('m2', at(31, 14, 25))];
    render(
      <ChatProvider store={createFixtureStore(timed('all'), { messages })}>
        <MessageList>
          <Day>{(when) => `Day of the ${new Date(when).getDate()}th`}</Day>
          <Message>
            <MessageText />
            <MessageTime>
              {(when) => `${Math.round((Date.now() - when) / 60_000)} minutes ago`}
            </MessageTime>
          </Message>
        </MessageList>
      </ChatProvider>,
    );
    expect(timeline()).toEqual([
      '[Day of the 30th]',
      'm1 1230 minutes ago',
      '[Day of the 31th]',
      'm2 5 minutes ago',
    ]);
    const time = document.querySelectorAll('[data-ask-part="message-time"]')[1];
    expect(time?.textContent).toBe(`5 minutes ago${full(at(31, 14, 25))}`);
  });
});

describe('the parts', () => {
  it('render nothing where the placement puts nothing', () => {
    show(BEFORE, timed());
    expect(document.querySelector('[data-ask-part="message-time"]')).toBeNull();
    expect(document.querySelector('[data-ask-part="day"]')).toBeNull();
    expect(document.querySelector('time')).toBeNull();
  });

  it('work in your own markup, with native props and a ref', () => {
    const time = createRef<HTMLTimeElement>();
    const day = createRef<HTMLParagraphElement>();
    render(
      <ChatProvider store={createFixtureStore(timed('all'), { messages: BEFORE })}>
        <ol>
          <MessageList>
            <OwnItem day={day} time={time} />
          </MessageList>
        </ol>
      </ChatProvider>,
    );
    expect(document.querySelectorAll('li')).toHaveLength(4);
    expect(day.current?.className).toBe('separator');
    expect(day.current?.textContent).toBe('Yesterday');
    expect(time.current?.className).toBe('when');
    expect(time.current?.title).toBe('Sent');
    expect(time.current?.tabIndex).toBe(-1);
    expect(
      time.current?.closest('li')?.querySelector('[data-ask-part="bubble"]')?.textContent,
    ).toBe('b2');
    expect(document.querySelectorAll('.when')).toHaveLength(4);
  });

  it('are never inside the bubble, so the bubble reads only the message', () => {
    render(
      <ChatProvider store={createFixtureStore(timed('all'), { messages: AFTER })}>
        <DefaultChat />
      </ChatProvider>,
    );
    for (const time of document.querySelectorAll('[data-ask-part="message-time"]')) {
      expect(time.closest('[data-ask-part="bubble"]')).toBeNull();
    }
  });
});

describe('the default look inside a page', () => {
  it('shows a live chat’s times under the messages and a day before the first of each', () => {
    const messages = [...AFTER];
    const { container } = render(
      <ChatProvider store={createFixtureStore(timed(), { messages })}>
        <DefaultChat />
      </ChatProvider>,
    );
    expect(container.querySelector('[data-ask-skin]')).toBeTruthy();
    expect(timeline(container)).toEqual(expected(AFTER, ['v3', 'p2', 'v4', 'p3']));
    // Under what the message says, on its side: in its body, after the sources, before the forms.
    for (const time of container.querySelectorAll('[data-ask-part="message-time"]')) {
      expect(time.parentElement?.getAttribute('data-ask-part')).toBe('message-body');
    }
  });

  it('puts the day’s separator before the message, across the conversation', () => {
    const contact = {
      name: 'contact',
      title: 'Contact',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
      submit: 'Send',
    } as const;
    const { container } = render(
      <ChatProvider
        store={createFixtureStore(timed('all', 'en', { forms: [contact] }), {
          messages: [
            bot('b1', at(30, 10, 0), {
              citations: [{ index: 1, title: 'Pricing', url: 'https://example.com/pricing' }],
              forms: [
                { callId: 'c1', name: 'contact', purpose: 'lead', state: 'open', handle: 'h' },
              ],
            }),
          ],
        })}
      >
        <DefaultChat />
      </ChatProvider>,
    );
    const day = container.querySelector('[data-ask-part="day"]');
    expect(day?.textContent).toBe('Yesterday');
    expect(day?.nextElementSibling?.getAttribute('data-ask-part')).toBe('message');
    const body = container.querySelector('[data-ask-part="message-body"]');
    const parts = [...(body?.children ?? [])].map((part) => part.getAttribute('data-ask-part'));
    expect(parts.indexOf('message-time')).toBe(parts.indexOf('citations') + 1);
    expect(parts.indexOf('form')).toBeGreaterThan(parts.indexOf('message-time'));
  });
});

const announcement = (): string =>
  document.querySelector('[data-ask-part="announcement"]')?.textContent ?? '';

describe('what is announced', () => {
  it('holds no time after a live line, a person’s reply and a finished answer', async () => {
    const asked = [visitor('u1', at(31, 14, 0)), bot('a1', at(31, 14, 0), { handoff: 'waiting' })];
    const chat = liveStore(asked, timed({ show: 'all', messages: 'each' }));
    render(<Chat store={chat.store} />);
    const [question] = asked as [ChatMessage];
    const line = notice('waiting', at(31, 14, 1));
    chat.show([question, bot('a1', at(31, 14, 0), { handoff: 'waiting', notices: [line] })]);
    await waitFor(() =>
      expect(announcement()).toBe('You asked to talk to a person from our team.'),
    );
    const joined = [
      question,
      bot('a1', at(31, 14, 0), {
        handoff: 'live',
        notices: [line, notice('live', at(31, 14, 2), 'Anna')],
      }),
      person('p1', at(31, 14, 3), { text: 'Hi, I’m **Anna**.' }),
    ];
    chat.show(joined);
    await waitFor(() => expect(announcement()).toBe('Anna joined the chat.\nAnna: Hi, I’m Anna.'));
    const ended = [
      ...joined,
      person('p2', at(31, 14, 4), {
        text: 'Bye.',
        notices: [notice('ended', at(31, 14, 5), 'Anna')],
      }),
    ];
    chat.show(ended);
    await waitFor(() =>
      expect(announcement()).toBe('Anna: Bye.\nAnna left the chat. The assistant is back.'),
    );
    const streaming = bot('a2', at(31, 14, 6), { status: 'streaming', text: '' });
    chat.show([...ended, visitor('u2', at(31, 14, 6)), streaming]);
    chat.show([
      ...ended,
      visitor('u2', at(31, 14, 6)),
      { ...streaming, text: 'Your **order** ships today.' },
    ]);
    chat.show([
      ...ended,
      visitor('u2', at(31, 14, 6)),
      { ...streaming, status: 'done', text: 'Your **order** ships today.' },
    ]);
    await waitFor(() => expect(announcement()).toBe('Your order ships today.'));
    // Every message shows its time on screen, and none of them is in what was read.
    expect(document.querySelectorAll('[data-ask-part="message-time"]')).toHaveLength(6);
    expect(announcement()).not.toMatch(/\d:\d\d/);
  });
});

describe('a streaming answer', () => {
  it('renders no earlier message’s time or day again', () => {
    const calls: Record<string, number> = {};
    const count = (key: string): string => {
      calls[key] = (calls[key] ?? 0) + 1;
      return key;
    };
    const earlier = [visitor('v1', at(30, 10, 0)), visitor('v2', at(31, 14, 0))];
    const chat = liveStore(earlier, timed('all'));
    render(
      <ChatProvider store={chat.store}>
        <MessageList>
          <Probe count={count} />
        </MessageList>
      </ChatProvider>,
    );
    // v1 and v2 are one author's, but on two days: two groups, two separators.
    expect(calls).toEqual({ 'day:v1': 1, 'time:v1': 1, 'day:v2': 1, 'time:v2': 1 });
    const answer = bot('a1', at(31, 14, 0), { status: 'streaming', text: '' });
    chat.show([...earlier, answer]);
    for (const text of ['Go', 'Go to', 'Go to Settings']) {
      chat.show([...earlier, { ...answer, text }]);
    }
    chat.show([...earlier, { ...answer, text: 'Go to Settings.', status: 'done' }]);
    expect(calls['day:v1']).toBe(1);
    expect(calls['time:v1']).toBe(1);
    expect(calls['day:v2']).toBe(1);
    expect(calls['time:v2']).toBe(1);
    expect(calls['time:a1']).toBeGreaterThanOrEqual(5);
    expect(calls['day:a1']).toBeUndefined();
  });
});
