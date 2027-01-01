// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { createFixtureStore } from '../chat/fixture-store';
import type { ChatMessage, ChatNotice, ChatState } from '../chat/state';
import type { ChatStore } from '../chat/store';
import { testConfig } from '../chat/testing/fake-server';
import { ChatProvider } from './context';
import {
  HandoffStatus,
  Message,
  MessageList,
  MessageNotices,
  Messages,
  MessageText,
} from './headless';

/*
 * The offer after a live chat nobody joined (ADR-0056, decision 4) on screen: the chat puts it in
 * after the missed line, and `Messages` reads its words once, without moving focus.
 */

afterEach(() => {
  cleanup();
});

const WORDS = 'We are back on Monday at 9:00.';
const MISSED =
  'Nobody could join right now. The team has your request and will get back to you if you left a way to reach you.';

const visitor: ChatMessage = {
  id: 'u1',
  role: 'user',
  text: 'A person, please',
  citations: [],
  attachments: 0,
  status: 'done',
};
const notice = (state: ChatNotice['state'], minute: number): ChatNotice => ({
  state,
  at: Date.UTC(2026, 11, 29, 10, minute),
});
const asked = (handoff: 'waiting' | 'missed', notices: readonly ChatNotice[]): ChatMessage => ({
  id: 'a1',
  role: 'assistant',
  text: 'I asked the team.',
  citations: [],
  attachments: 0,
  status: 'done',
  handoff,
  notices,
});
/** A bot with the option on. */
const AFTER_MISSED = { handoffUnavailable: { hidesButton: false, afterMissed: true } } as const;
const waited = [visitor, asked('waiting', [notice('waiting', 1)])];
const missed = [visitor, asked('missed', [notice('waiting', 1), notice('missed', 11)])];
const offer = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'itm_offer',
  role: 'assistant',
  text: '',
  citations: [],
  attachments: 0,
  status: 'done',
  handoff: 'requested',
  handoffMessage: WORDS,
  forms: [{ callId: 'hm_1', name: 'note', purpose: 'message', state: 'open', handle: 'h' }],
  ...extra,
});

function chat(messages: readonly ChatMessage[], config: Partial<ChatConfig> = AFTER_MISSED) {
  const base: ChatStore = createFixtureStore(testConfig(config), { messages });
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
  render(
    <ChatProvider store={store}>
      <button type="button">Elsewhere</button>
      <Messages>
        <MessageList>
          <Message>
            <MessageText />
            <HandoffStatus />
          </Message>
          <MessageNotices />
        </MessageList>
      </Messages>
    </ChatProvider>,
  );
  return (next: readonly ChatMessage[]): void => {
    state = { ...state, messages: next };
    for (const listener of listeners) listener();
  };
}

const announcement = (): string =>
  document.querySelector('[data-ask-part="announcement"]')?.textContent ?? '';

describe('the offer after a missed chat', () => {
  it('is read once after the missed line, with its words, and focus stays where it was', async () => {
    const show = chat(waited);
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    show(missed);
    await waitFor(() => expect(announcement()).toBe(MISSED));
    const region = document.querySelector('[data-ask-part="announcement"]') as HTMLElement;
    const heard: string[] = [];
    const observer = new MutationObserver(() => heard.push(region.textContent ?? ''));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    show([...missed, offer()]);
    await waitFor(() => expect(announcement()).toBe(WORDS));
    expect(document.activeElement).toBe(elsewhere);
    // Its form being sent, or a later change, doesn't read it again.
    show([...missed, offer({ forms: [{ ...offer().forms?.[0], state: 'sent' } as never] })]);
    show([...missed, offer({ handoff: 'saved' }), { ...visitor, id: 'u2', text: 'Thanks' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    observer.disconnect();
    expect(heard.filter((each) => each === WORDS)).toHaveLength(1);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("reads the form's default title, or the default text, when the site has no words", async () => {
    const titled = chat(missed);
    titled([...missed, offer({ handoffMessage: undefined })]);
    await waitFor(() =>
      expect(announcement()).toBe(
        'Nobody is available right now. Leave a message and we’ll reply by email.',
      ),
    );
    cleanup();
    const plain = chat(missed);
    plain([
      ...missed,
      offer({ handoff: 'unavailable', handoffMessage: undefined, forms: undefined }),
    ]);
    await waitFor(() =>
      expect(announcement()).toBe('Nobody is available right now. Please try again later.'),
    );
  });

  it('reads no answer without text as an offer for a bot without `afterMissed`', async () => {
    const show = chat(missed, { handoffUnavailable: { hidesButton: false } });
    show([...missed, offer()]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(announcement()).not.toBe(WORDS);
  });

  it('reads nothing on a reload, nor for older messages loaded above', async () => {
    const load = chat([]);
    load([...missed, offer()]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(announcement()).toBe('');
    cleanup();
    const older = chat([{ ...visitor, id: 'u9' }]);
    older([...missed, offer(), { ...visitor, id: 'u9' }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(announcement()).not.toBe(WORDS);
  });
});
