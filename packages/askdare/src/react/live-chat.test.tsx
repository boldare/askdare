// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixtureStore } from '../chat/fixture-store';
import type { ChatMessage, ChatNotice, ChatState } from '../chat/state';
import type { ChatStore } from '../chat/store';
import { testConfig } from '../chat/testing/fake-server';
import type { HandoffState } from '../protocol/handoff';
import { ChatProvider } from './context';
import {
  Disclosure,
  HandoffButton,
  HandoffStatus,
  Input,
  Message,
  MessageAuthor,
  MessageList,
  MessageNotices,
  Messages,
  MessageText,
} from './headless';
import { DefaultPanel } from './skin';

/*
 * A live chat after a handoff (ADR-0044) on screen: its state, who wrote each reply, the message
 * field while a person is asked, and what screen readers hear.
 */

afterEach(() => {
  cleanup();
});

const ANSWER = { ignore: 'script, style, [data-ask-part="announcement"]' };

const visitor: ChatMessage = {
  id: 'u1',
  role: 'user',
  text: 'A person, please',
  citations: [],
  attachments: 0,
  status: 'done',
};
const asked = (handoff: HandoffState): ChatMessage => ({
  id: 'a1',
  role: 'assistant',
  text: 'I asked the team.',
  citations: [],
  attachments: 0,
  status: 'done',
  handoff,
});
const person = (id: string, text: string, name?: string, avatar?: string): ChatMessage => ({
  id,
  role: 'assistant',
  text,
  citations: [],
  attachments: 0,
  status: 'done',
  author: 'person',
  ...(name ? { name } : {}),
  ...(avatar ? { avatar } : {}),
});
/** A line of a live chat's change, at a minute past 10:00 UTC. */
const notice = (state: ChatNotice['state'], minute: number, name?: string): ChatNotice => ({
  state,
  at: Date.UTC(2026, 11, 21, 10, minute),
  ...(name ? { name } : {}),
});

/** A store whose messages the test changes, as reads of a live chat do. */
function liveStore(messages: readonly ChatMessage[], config = testConfig()) {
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
      state = { ...state, messages: next };
      for (const listener of listeners) listener();
    },
  };
}

const announcement = (): string =>
  document.querySelector('[data-ask-part="announcement"]')?.textContent ?? '';

describe('the message field', () => {
  it('fits its placeholder whenever that changes, as a live chat waits and ends', () => {
    // As browsers do: an empty field is as tall as its placeholder, here a line per 20 characters.
    const height = vi
      .spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLTextAreaElement) {
        return 20 * Math.ceil((this.value || this.placeholder).length / 20);
      });
    const { store, show } = liveStore([visitor, asked('live')]);
    const field = (): HTMLTextAreaElement => screen.getByRole('textbox');
    const { rerender } = render(
      <ChatProvider store={store}>
        <Input />
      </ChatProvider>,
    );
    const usual = field().style.height;
    act(() => show([visitor, asked('waiting')]));
    expect(field().placeholder).toBe('Waiting for a person to join. You can write to them here.');
    expect(field().style.height).toBe('60px');
    act(() => show([visitor, asked('ended')]));
    expect(field().style.height).toBe(usual);
    // Your own placeholder too.
    rerender(
      <ChatProvider store={store}>
        <Input placeholder="Ask about orders, deliveries, returns or anything else in the shop" />
      </ChatProvider>,
    );
    expect(field().style.height).toBe('80px');
    height.mockRestore();
  });
});

describe('the state of a live chat', () => {
  it.each(['waiting', 'live', 'ended', 'missed'] as const)(
    'is not a status under the answer that asked when it is %s, form or not',
    (state) => {
      for (const forms of [
        undefined,
        [{ callId: 'c1', name: 'contact', purpose: 'handoff', state: 'sent' }] as const,
      ]) {
        const { unmount } = render(
          <ChatProvider
            store={createFixtureStore(testConfig(), {
              messages: [visitor, { ...asked(state), ...(forms ? { forms } : {}) }],
            })}
          >
            <MessageList>
              <HandoffStatus />
            </MessageList>
          </ChatProvider>,
        );
        expect(document.querySelector('[data-ask-part="handoff-status"]')).toBeNull();
        unmount();
      }
    },
  );

  it('hides "Talk to a person" while a person is asked or writing', () => {
    for (const [state, shown] of [
      ['waiting', false],
      ['live', false],
      ['ended', true],
      ['missed', true],
    ] as const) {
      const { unmount } = render(
        <ChatProvider
          store={createFixtureStore(testConfig({ handoff: true }), {
            messages: [visitor, asked(state)],
          })}
        >
          <HandoffButton />
        </ChatProvider>,
      );
      expect(screen.queryByRole('button', { name: 'Talk to a person' }) !== null).toBe(shown);
      unmount();
    }
  });

  it('asks the visitor to write to the person while waiting, keeping the field’s name', async () => {
    const { store, show } = liveStore([visitor, asked('waiting')]);
    render(
      <ChatProvider store={store}>
        <DefaultPanel />
      </ChatProvider>,
    );
    const field = screen.getByRole('textbox', { name: 'Ask anything' });
    expect(field.getAttribute('placeholder')).toBe(
      'Waiting for a person to join. You can write to them here.',
    );
    show([visitor, asked('live')]);
    await waitFor(() => expect(field.getAttribute('placeholder')).toBe('Ask anything'));
  });
});

describe('the mark of an answer generated by AI (ADR-0045)', () => {
  it('is on the element of a marked answer, never on the visitor’s or a person’s', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [visitor, { ...asked('live'), ai: true }, person('p1', 'Hi'), asked('ended')],
        })}
      >
        <DefaultPanel />
      </ChatProvider>,
    );
    const messages = [...document.querySelectorAll('[data-ask-part="message"]')];
    expect(messages.map((message) => message.getAttribute('ai-disclosure'))).toEqual([
      null,
      'ai-autonomous',
      null,
      null,
    ]);
  });
});

describe("a person's message", () => {
  it('says who wrote it: their name, or the team', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [asked('live'), person('p1', 'Hi', 'Anna'), person('p2', 'Hello')],
        })}
      >
        <MessageList>
          <Message>
            <MessageAuthor />
            <MessageText />
          </Message>
        </MessageList>
      </ChatProvider>,
    );
    const authors = [...document.querySelectorAll('[data-ask-part="author"]')];
    expect(authors.map((author) => author.textContent)).toEqual(['Anna', 'Team']);
    const messages = [...document.querySelectorAll('[data-ask-part="message"]')];
    expect(messages.map((message) => message.getAttribute('data-author'))).toEqual([
      null,
      'person',
      'person',
    ]);
  });

  it('has their face and label in place of the assistant’s in the default look', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [visitor, asked('live'), person('p1', 'Hi', 'Anna Maria Nowak')],
        })}
      >
        <DefaultPanel />
      </ChatProvider>,
    );
    const [answer, reply] = [...document.querySelectorAll('[data-role="assistant"]')];
    expect(answer?.querySelector('[data-ask-part="avatar"]')?.getAttribute('data-kind')).toBe(
      'orb',
    );
    const face = reply?.querySelector('[data-ask-part="avatar"]');
    expect(face?.getAttribute('data-author')).toBe('person');
    expect(face?.getAttribute('aria-hidden')).toBe('true');
    // Their initials: the first two words'.
    expect(face?.getAttribute('data-kind')).toBe('initials');
    expect(face?.textContent).toBe('AM');
    expect(reply?.querySelector('[data-ask-part="author"]')?.textContent).toBe('Anna Maria Nowak');
  });

  it('goes through the same Markdown and sanitizer as answers', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [
            asked('live'),
            person(
              'p1',
              '**Sure.** See [the offer](https://example.com/offer) [x](javascript:alert(1)) <img src=x onerror=alert(1)>',
            ),
          ],
        })}
      >
        <DefaultPanel />
      </ChatProvider>,
    );
    expect(screen.getByText('Sure.', ANSWER).tagName).toBe('STRONG');
    expect(screen.getByRole('link', { name: /the offer/ }).getAttribute('href')).toBe(
      'https://example.com/offer',
    );
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(document.querySelector('[data-author="person"] img')).toBeNull();
  });
});

describe('what screen readers hear in a live chat', () => {
  function chat(messages: readonly ChatMessage[]) {
    const live = liveStore(messages);
    render(
      <ChatProvider store={live.store}>
        <Messages>
          <MessageList>
            <Message>
              <MessageAuthor />
              <MessageText />
            </Message>
          </MessageList>
        </Messages>
      </ChatProvider>,
    );
    return live;
  }

  it("reads a person's reply once, as rendered text with who wrote it", async () => {
    const before = [visitor, asked('live')];
    const { show } = chat(before);
    expect(announcement()).toBe('');
    show([...before, person('p1', 'Your order **1234** is on its way.', 'Anna')]);
    await waitFor(() => expect(announcement()).toBe('Anna: Your order 1234 is on its way.'));
  });

  it('reads every reply of one read, not only the last', async () => {
    const before = [visitor, asked('live')];
    const { show } = chat(before);
    show([...before, person('p1', 'Hi!', 'Anna'), person('p2', 'Give me a minute.')]);
    await waitFor(() => expect(announcement()).toBe('Anna: Hi!\nTeam: Give me a minute.'));
  });

  it('reads the same words again for a new reply', async () => {
    const before = [visitor, asked('live')];
    const { show } = chat(before);
    const first = [...before, person('p1', 'OK')];
    show(first);
    await waitFor(() => expect(announcement()).toBe('Team: OK'));
    const heard: string[] = [];
    const region = document.querySelector('[data-ask-part="announcement"]') as HTMLElement;
    const observer = new MutationObserver(() => heard.push(region.textContent ?? ''));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    show([...first, person('p2', 'OK')]);
    await waitFor(() => expect(heard.at(-1)).toBe('Team: OK'));
    expect(heard).toContain('');
    observer.disconnect();
  });

  it("doesn't read replies of a conversation that loads, nor the visitor's own message", async () => {
    const { show } = chat([]);
    show([visitor, asked('live'), person('p1', 'Restored')]);
    show([visitor, asked('live'), person('p1', 'Restored'), { ...visitor, id: 'u2' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(announcement()).toBe('');
  });

  it('reads a change of the chat once, with the replies it came with, in order', async () => {
    const live = liveStore([visitor, asked('waiting')]);
    render(
      <ChatProvider store={live.store}>
        <Messages>
          <MessageList>
            <Message>
              <MessageText />
            </Message>
            <MessageNotices />
          </MessageList>
        </Messages>
      </ChatProvider>,
    );
    // The request reached the team: a line under the answer that asked.
    live.show([visitor, { ...asked('waiting'), notices: [notice('waiting', 1)] }]);
    await waitFor(() =>
      expect(announcement()).toBe('You asked to talk to a person from our team.'),
    );
    // A person joins and writes, in one read.
    const joined = [
      visitor,
      { ...asked('live'), notices: [notice('waiting', 1), notice('live', 2, 'Anna')] },
      person('p1', 'Hi!', 'Anna'),
    ];
    live.show(joined);
    await waitFor(() => expect(announcement()).toBe('Anna joined the chat.\nAnna: Hi!'));
    // The last reply and the end, in one read.
    live.show([
      ...joined,
      { ...person('p2', 'Bye.', 'Anna'), notices: [notice('ended', 3, 'Anna')] },
    ]);
    await waitFor(() =>
      expect(announcement()).toBe('Anna: Bye.\nAnna left the chat. The assistant is back.'),
    );
    // Lines never take focus.
    expect(document.activeElement).toBe(document.body);
  });

  it("doesn't read the lines of a conversation that loads", async () => {
    const live = liveStore([]);
    render(
      <ChatProvider store={live.store}>
        <Messages>
          <MessageList>
            <MessageNotices />
          </MessageList>
        </Messages>
      </ChatProvider>,
    );
    live.show([{ ...asked('ended'), notices: [notice('waiting', 1), notice('ended', 2)] }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(announcement()).toBe('');
    expect(document.querySelectorAll('[data-ask-part="notice"]')).toHaveLength(2);
  });
});

describe('the lines of a live chat in the conversation', () => {
  /** A whole live chat: asked, a person joins and writes, the visitor answers, it ends. */
  const whole: readonly ChatMessage[] = [
    visitor,
    { ...asked('ended'), notices: [notice('waiting', 30), notice('live', 32, 'Anna')] },
    person('p1', 'Hi, I’m Anna.', 'Anna'),
    { ...visitor, id: 'u2', text: 'Thanks' },
    { ...person('p2', 'Bye!', 'Anna'), notices: [notice('ended', 41, 'Anna')] },
    { ...visitor, id: 'u3', text: 'One more question' },
  ];
  const lines = (): Element[] => [...document.querySelectorAll('[data-ask-part="notice"]')];

  it('shows each change where it happened, between the messages, in order', () => {
    render(
      <ChatProvider store={createFixtureStore(testConfig(), { messages: whole })}>
        <DefaultPanel />
      </ChatProvider>,
    );
    const order = [
      ...document.querySelectorAll('[data-ask-part="message"], [data-ask-part="notice"]'),
    ].map((item) =>
      item.getAttribute('data-ask-part') === 'notice'
        ? `(${item.getAttribute('data-state')})`
        : item.querySelector('[data-ask-part="bubble"]')?.textContent,
    );
    expect(order).toEqual([
      'A person, please',
      'I asked the team.',
      '(waiting)',
      '(live)',
      'Hi, I’m Anna.',
      'Thanks',
      'Bye!',
      '(ended)',
      'One more question',
    ]);
    // Across the conversation, outside everyone's messages; never a status of its own, and
    // nothing under the answer that asked changes.
    for (const line of lines()) {
      expect(line.closest('[data-ask-part="message"]')).toBeNull();
      expect(line.getAttribute('role')).toBeNull();
    }
    expect(document.querySelector('[data-ask-part="handoff-status"]')).toBeNull();
  });

  it('says who joined and left, with the time it happened', () => {
    render(
      <ChatProvider store={createFixtureStore(testConfig(), { messages: whole })}>
        <MessageList>
          <MessageNotices />
        </MessageList>
      </ChatProvider>,
    );
    const time = (minute: number): string =>
      new Date(Date.UTC(2026, 11, 21, 10, minute)).toLocaleTimeString('en', {
        timeStyle: 'short',
      });
    expect(lines().map((line) => line.textContent)).toEqual([
      `You asked to talk to a person from our team. ${time(30)}`,
      `Anna joined the chat. ${time(32)}`,
      `Anna left the chat. The assistant is back. ${time(41)}`,
    ]);
    const stamp = lines()[1]?.querySelector('time[data-ask-part="notice-time"]');
    expect(stamp?.getAttribute('datetime')).toBe('2026-12-21T10:32:00.000Z');
  });

  it('says the team joined and the chat ended when the bot shows no names, or nobody joined', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [
            {
              ...asked('missed'),
              notices: [notice('live', 1), notice('ended', 2), notice('missed', 3)],
            },
          ],
        })}
      >
        <MessageList>
          <MessageNotices />
        </MessageList>
      </ChatProvider>,
    );
    expect(lines().map((line) => line.firstChild?.firstChild?.textContent)).toEqual([
      'A person from our team joined the chat.',
      'The chat with our team has ended. The assistant is back.',
      'Nobody could join right now. The team has your request and will get back to you if you left a way to reach you.',
    ]);
  });

  it('takes the texts the bot overrides, in its language', () => {
    const config = testConfig();
    render(
      <ChatProvider
        store={createFixtureStore(
          {
            ...config,
            widget: {
              ...config.widget,
              texts: { ...config.widget.texts, 'handoff.joinedName': '{name} is here.' },
            },
          },
          { messages: [{ ...asked('live'), notices: [notice('live', 5, 'Ola')] }] },
        )}
      >
        <MessageList>
          <MessageNotices />
        </MessageList>
      </ChatProvider>,
    );
    expect(lines()[0]?.firstChild?.firstChild?.textContent).toBe('Ola is here.');
  });
});

describe('the notice under the message field', () => {
  const PERSON = 'You’re chatting with a person from our team.';

  it('says a person writes while one does, and the AI notice is back when the chat ends', async () => {
    const { store, show } = liveStore([visitor, asked('waiting')]);
    render(
      <ChatProvider store={store}>
        <Disclosure>Our own AI notice</Disclosure>
      </ChatProvider>,
    );
    const footer = document.querySelector('[data-ask-part="disclosure"]') as HTMLElement;
    // Nobody writes yet: the app's own notice stays.
    expect(footer.textContent).toBe('Our own AI notice');
    show([visitor, asked('live'), person('p1', 'Hi', 'Anna')]);
    await waitFor(() => expect(footer.textContent).toBe(PERSON));
    expect(footer.getAttribute('data-state')).toBe('live');
    show([visitor, asked('ended'), person('p1', 'Hi', 'Anna')]);
    await waitFor(() => expect(footer.textContent).toBe('Our own AI notice'));
    expect(footer.hasAttribute('data-state')).toBe(false);
  });

  it('keeps the privacy link while a person writes', () => {
    const config = testConfig();
    render(
      <ChatProvider
        store={createFixtureStore(
          {
            ...config,
            widget: { ...config.widget, disclosure: { privacyUrl: 'https://example.com/privacy' } },
          },
          { messages: [visitor, asked('live')] },
        )}
      >
        <Disclosure />
      </ChatProvider>,
    );
    const footer = document.querySelector('[data-ask-part="disclosure"]');
    expect(footer?.firstChild?.textContent).toBe(PERSON);
    expect(footer?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/privacy');
  });

  it('stays off for a bot without the notice', () => {
    const config = testConfig();
    render(
      <ChatProvider
        store={createFixtureStore(
          { ...config, widget: { ...config.widget, disclosure: false } },
          { messages: [visitor, asked('live')] },
        )}
      >
        <Disclosure />
      </ChatProvider>,
    );
    expect(document.querySelector('[data-ask-part="disclosure"]')).toBeNull();
  });
});

describe("a person's face", () => {
  const face = (message: ChatMessage, config = testConfig()) => {
    render(
      <ChatProvider store={createFixtureStore(config, { messages: [asked('live'), message] })}>
        <DefaultPanel />
      </ChatProvider>,
    );
    return document.querySelector('[data-author="person"] [data-ask-part="avatar"]') as HTMLElement;
  };
  const PICTURE = 'https://avatars.slack-edge.com/2026-01-01/1_abc_72.png';

  it('is their picture, without a referrer', () => {
    const avatar = face(person('p1', 'Hi', 'Anna', PICTURE));
    expect(avatar.getAttribute('data-kind')).toBe('image');
    const image = avatar.querySelector('img');
    expect(image?.getAttribute('src')).toBe(PICTURE);
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image?.getAttribute('alt')).toBe('');
  });

  it('loads a picture only from an https: address', () => {
    for (const address of [
      'http://avatars.example.com/a.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '//avatars.example.com/a.png',
    ]) {
      const avatar = face(person('p1', 'Hi', 'Anna', address));
      expect(avatar.querySelector('img')).toBeNull();
      expect(avatar.textContent).toBe('A');
      cleanup();
    }
  });

  it('gives way to their initials when the picture fails to load', async () => {
    const avatar = face(person('p1', 'Hi', 'Zoë Ąbel', PICTURE));
    avatar.querySelector('img')?.dispatchEvent(new Event('error'));
    await waitFor(() => expect(avatar.getAttribute('data-kind')).toBe('initials'));
    expect(avatar.querySelector('img')).toBeNull();
    expect(avatar.textContent).toBe('ZĄ');
  });

  it('is a person icon without a name', () => {
    const avatar = face(person('p1', 'Hi'));
    expect(avatar.getAttribute('data-kind')).toBe('icon');
    expect(avatar.querySelector('svg')).not.toBeNull();
    expect(avatar.textContent).toBe('');
  });

  it('is left out with the assistant’s in a look without avatars', () => {
    const config = testConfig();
    const avatar = face(person('p1', 'Hi', 'Anna'), {
      ...config,
      widget: { ...config.widget, variants: { ...config.widget.variants, avatar: 'none' } },
    });
    expect(avatar).toBeNull();
  });
});
