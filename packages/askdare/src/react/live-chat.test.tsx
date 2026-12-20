// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixtureStore } from '../chat/fixture-store';
import type { ChatMessage, ChatState } from '../chat/state';
import type { ChatStore } from '../chat/store';
import { testConfig } from '../chat/testing/fake-server';
import type { HandoffState } from '../protocol/handoff';
import { ChatProvider } from './context';
import {
  HandoffButton,
  HandoffStatus,
  Message,
  MessageAuthor,
  MessageList,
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
const person = (id: string, text: string, name?: string): ChatMessage => ({
  id,
  role: 'assistant',
  text,
  citations: [],
  attachments: 0,
  status: 'done',
  author: 'person',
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

describe('the state of a live chat', () => {
  it.each([
    ['waiting', 'Waiting for a person to join. You can write to them here.'],
    ['live', 'You’re chatting with a person from our team.'],
    ['ended', 'The chat with our team has ended. I’m back to help.'],
    [
      'missed',
      'Nobody could join right now. The team has your request and will get back to you if you left a way to reach you.',
    ],
  ] as const)('says when it is %s, under the answer that asked, form or not', (state, text) => {
    const message = {
      ...asked(state),
      forms: [{ callId: 'c1', name: 'contact', purpose: 'handoff', state: 'sent' }] as const,
    };
    render(
      <ChatProvider store={createFixtureStore(testConfig(), { messages: [visitor, message] })}>
        <MessageList>
          <HandoffStatus />
        </MessageList>
      </ChatProvider>,
    );
    const status = screen.getByText(text);
    expect(status.getAttribute('data-state')).toBe(state);
    expect(status.getAttribute('role')).toBe('status');
  });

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

  it('has its label in place of the assistant’s face in the default look', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [visitor, asked('live'), person('p1', 'Hi', 'Anna')],
        })}
      >
        <DefaultPanel />
      </ChatProvider>,
    );
    const [answer, reply] = [...document.querySelectorAll('[data-role="assistant"]')];
    expect(answer?.querySelector('[data-ask-part="avatar"]')).not.toBeNull();
    expect(reply?.querySelector('[data-ask-part="avatar"]')).toBeNull();
    expect(reply?.querySelector('[data-ask-part="author"]')?.textContent).toBe('Anna');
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
});
