// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { createFixtureStore } from '../chat/fixture-store';
import type { ChatMessage } from '../chat/state';
import { memoryStorage } from '../chat/storage';
import { createChatStore } from '../chat/store';
import { heldStream, offeringAnswers } from '../chat/testing/answers';
import { type FakeServer, fakeServer, testClient, testConfig } from '../chat/testing/fake-server';
import type { ProtocolEvent } from '../protocol/events';
import type { ChatForm } from '../protocol/forms';
import type { HistoryMessage } from '../protocol/history';
import { ChatProvider } from './context';
import {
  Composer,
  HandoffButton,
  HandoffStatus,
  Input,
  MessageList,
  MessageText,
  Root,
} from './headless';
import { DefaultPanel } from './skin';
import css from './skin/askdare.css?raw';

// The chat's part of ADR-0056: the button hides while nobody is offered, `HandoffStatus` shows the
// site's message and link, a message form is titled with the message, and a press while the
// handoff's form is open brings the visitor back to it.

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LEAVE: ChatForm = {
  name: 'leave',
  title: 'Leave a message',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'note', type: 'textarea', label: 'Your message', required: false },
  ],
};
const LINK = { url: 'https://example.com/book', label: 'Book a call' };
const AWAY = 'We are **closed** <b>today</b>.\nBack on Monday at 9:00.';
const IGNORE = 'script, style, [data-ask-part="announcement"]';

function open(options: Parameters<typeof fakeServer>[0], config: Partial<ChatConfig> = {}) {
  const server = fakeServer(options);
  vi.stubGlobal('fetch', server.fetch);
  render(
    <Root config={testConfig({ handoff: true, forms: [LEAVE], ...config })}>
      <DefaultPanel />
    </Root>,
  );
  return server;
}

/** Sends a message from the message field. */
async function write(text: string): Promise<void> {
  const field = screen.getByRole('textbox', { name: 'Ask anything' });
  fireEvent.change(field, { target: { value: text } });
  await waitFor(() =>
    expect(document.querySelector('[data-ask-part="send"]')?.hasAttribute('disabled')).toBe(false),
  );
  fireEvent.keyDown(field, { key: 'Enter' });
}

/** Waits until this many answers are complete. */
const answered = (count: number) =>
  waitFor(() =>
    expect(
      document.querySelectorAll(
        '[data-ask-part="message"][data-role="assistant"][data-status="done"]',
      ),
    ).toHaveLength(count),
  );

const talk = () => screen.queryByRole('button', { name: 'Talk to a person' });
const presses = (server: FakeServer) =>
  server.requests.filter((request) => request.path === '/handoff');
const status = () => document.querySelector<HTMLElement>('[data-ask-part="handoff-status"]');
const link = () => document.querySelector<HTMLAnchorElement>('[data-ask-part="handoff-link"]');

const said = (id: string, role: 'user' | 'assistant', extra: Partial<HistoryMessage> = {}) =>
  ({ id, role, text: `Text of ${id}`, citations: [], attachments: 0, ...extra }) as HistoryMessage;

/** The first answer comes from the test, event by event; the next ones are echoes. */
function heldFirst(offers: readonly (boolean | undefined)[] = []) {
  const held = heldStream();
  const later = offeringAnswers([undefined, ...offers]);
  let first = true;
  return {
    held,
    answer: (text: string): readonly ProtocolEvent[] | Response => {
      const events = later(text);
      if (!first) return events;
      first = false;
      return held.response;
    },
  };
}

describe('HandoffButton while nobody is available', () => {
  it('hides on handoff.offer: false, and comes back with an answer that offers a person', async () => {
    open({ answer: offeringAnswers([false, true]) });
    await write('One');
    await answered(1);
    expect(talk()).toBeNull();
    await write('Two');
    await answered(2);
    expect(talk()).not.toBeNull();
  });

  it.each([
    [false, false],
    [true, true],
  ])(
    'after a reload whose latest page says offered: %s, shows the button: %s',
    async (offered, shown) => {
      localStorage.setItem('askdare:support:resume', 'resume-1');
      open(
        {
          historyPage: () => ({
            messages: [said('h1', 'user'), said('h2', 'assistant')],
            handoff: { offered },
          }),
        },
        { handoffUnavailable: { hidesButton: true } },
      );
      await screen.findByText('Text of h2', { ignore: IGNORE });
      expect(talk() !== null).toBe(shown);
    },
  );

  it('never shows during the first answer for a bot that hides it, so it is never taken away', async () => {
    const { held, answer } = heldFirst([true]);
    open({ answer }, { handoffUnavailable: { hidesButton: true } });
    await write('Hi');
    held.push(
      { type: 'conversation.created', resumeToken: 'resume-1' },
      { type: 'message.start', messageId: 'held' },
      { type: 'text.delta', messageId: 'held', delta: 'Let me check.' },
    );
    await screen.findByText('Let me check.', { ignore: IGNORE });
    expect(talk()).toBeNull();
    held.push(
      { type: 'handoff.offer', messageId: 'held', offered: false },
      { type: 'message.end', messageId: 'held', reason: 'completed' },
    );
    held.end();
    await answered(1);
    expect(talk()).toBeNull();
    // The next answer offers a person: the button shows for the first time.
    await write('Again');
    await answered(2);
    expect(talk()).not.toBeNull();
  });

  it.each([
    ['a bot without handoff.unavailable', {}],
    ['a bot that keeps its button', { handoffUnavailable: { hidesButton: false } }],
  ] as const)('shows during the first answer as in 0.9, for %s', async (_name, config) => {
    const { held, answer } = heldFirst();
    open({ answer }, config);
    await write('Hi');
    held.push(
      { type: 'conversation.created', resumeToken: 'resume-1' },
      { type: 'message.start', messageId: 'held' },
      { type: 'text.delta', messageId: 'held', delta: 'Let me check.' },
    );
    await screen.findByText('Let me check.', { ignore: IGNORE });
    expect(talk()?.getAttribute('aria-disabled')).toBe('true');
    // A server that sends none of the new fields.
    held.push({ type: 'message.end', messageId: 'held', reason: 'completed' });
    held.end();
    await answered(1);
    await waitFor(() => expect(talk()?.hasAttribute('aria-disabled')).toBe(false));
  });

  it('hands focus to the message field when the focused button goes, and only then', async () => {
    const held = heldStream();
    const echoes = offeringAnswers([undefined, undefined, undefined]);
    let count = 0;
    open({
      answer: (text) => {
        count += 1;
        return count === 2 ? held.response : echoes(text);
      },
    });
    await write('One');
    await answered(1);
    const button = talk() as HTMLElement;
    await write('Two');
    held.push(
      { type: 'message.start', messageId: 'held' },
      { type: 'text.delta', messageId: 'held', delta: 'Let me check.' },
    );
    await screen.findByText('Let me check.', { ignore: IGNORE });
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    // Nobody is offered, before the answer ends and the chat would move focus by itself.
    held.push({ type: 'handoff.offer', messageId: 'held', offered: false });
    await waitFor(() => expect(talk()).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Ask anything' }));
    held.push({ type: 'message.end', messageId: 'held', reason: 'completed' });
    held.end();
    await answered(2);
  });

  it('leaves focus alone when the button that goes had none', async () => {
    const held = heldStream();
    const echoes = offeringAnswers([undefined]);
    let first = true;
    const server = fakeServer({
      answer: (text) => {
        if (!first) return held.response;
        first = false;
        return echoes(text);
      },
    });
    vi.stubGlobal('fetch', server.fetch);
    render(
      <>
        <input aria-label="On the page" />
        <Root config={testConfig({ handoff: true })}>
          <DefaultPanel />
        </Root>
      </>,
    );
    await write('One');
    await answered(1);
    expect(talk()).not.toBeNull();
    await write('Two');
    held.push(
      { type: 'message.start', messageId: 'held' },
      { type: 'text.delta', messageId: 'held', delta: 'Let me check.' },
    );
    await screen.findByText('Let me check.', { ignore: IGNORE });
    const page = screen.getByRole('textbox', { name: 'On the page' });
    act(() => page.focus());
    held.push({ type: 'handoff.offer', messageId: 'held', offered: false });
    await waitFor(() => expect(talk()).toBeNull());
    expect(document.activeElement).toBe(page);
    held.end();
  });
});

describe('HandoffStatus while nobody is available', () => {
  it('shows the site’s message in place of handoff.unavailable, in the same status, as plain text', async () => {
    let reply: (value: unknown) => void = () => {};
    const server = open({
      answer: offeringAnswers([undefined]),
      handoff: () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    });
    await write('Hi');
    await answered(1);
    fireEvent.click(talk() as HTMLElement);
    const connecting = await screen.findByText('Connecting you with a person…');
    reply({ state: 'unavailable', message: AWAY });
    await waitFor(() => expect(status()?.getAttribute('data-state')).toBe('unavailable'));
    expect(status()).toBe(connecting);
    expect(status()?.getAttribute('role')).toBe('status');
    expect(status()?.textContent).toBe(AWAY);
    expect(status()?.querySelector('b, strong')).toBeNull();
    expect(screen.queryByText('Nobody is available right now. Please try again later.')).toBeNull();
    expect(presses(server)).toHaveLength(1);
  });

  it('shows the words and the link from the stream, and again after a reload', async () => {
    const server = open({
      answer: offeringAnswers(
        [false],
        [
          (messageId) => [
            { type: 'handoff', messageId, state: 'requested' },
            { type: 'handoff', messageId, state: 'unavailable', message: AWAY, link: LINK },
          ],
        ],
      ),
    });
    await write('I want a person [handoff]');
    await answered(1);
    expect(status()?.textContent).toBe(AWAY);
    expect(link()?.textContent).toBe('Book a call');
    expect(server.requests.some((request) => request.path === '/handoff')).toBe(false);
    cleanup();

    localStorage.setItem('askdare:support:resume', 'resume-1');
    open({
      history: [
        said('h1', 'user'),
        said('h2', 'assistant', { handoff: { state: 'unavailable', message: AWAY, link: LINK } }),
      ],
    });
    await screen.findByText('Text of h2', { ignore: IGNORE });
    expect(status()?.textContent).toBe(AWAY);
    expect(link()?.getAttribute('href')).toBe(LINK.url);
  });

  it('keeps the words in their language after a language switch', async () => {
    const storage = memoryStorage();
    storage.set('askdare:support:resume', 'resume-1');
    const server = fakeServer({
      history: [
        said('h1', 'user'),
        said('h2', 'assistant', { handoff: { state: 'unavailable', message: AWAY, link: LINK } }),
      ],
    });
    const store = createChatStore(testConfig({ handoff: true }), {
      client: testClient(server, storage),
    });
    render(
      <ChatProvider store={store}>
        <DefaultPanel />
      </ChatProvider>,
    );
    act(() => store.start());
    await screen.findByText('Text of h2', { ignore: IGNORE });
    await act(async () => {
      expect(await store.setLocale('pl')).toBe(true);
    });
    expect(screen.getByRole('button', { name: 'Wyślij' })).toBeTruthy();
    expect(status()?.textContent).toBe(AWAY);
    expect(link()?.textContent).toBe('Book a call');
    act(() => store.stop());
  });

  it('titles a form for a message with the site’s message, and the link follows the form', async () => {
    const server = open({
      answer: offeringAnswers([undefined]),
      handoff: () => ({
        state: 'requested',
        form: { name: 'leave', handle: 'form-9', purpose: 'message' },
        message: 'Leave us a message.\nWe reply by noon.',
        link: LINK,
      }),
      submitForm: () => ({ state: 'sent', handoff: 'saved' }),
    });
    await write('Hi');
    await answered(1);
    fireEvent.click(talk() as HTMLElement);
    const form = await screen.findByRole('form', {
      name: /^Leave us a message\.\s+We reply by noon\.$/,
    });
    expect(form.querySelector('[data-ask-part="form-title"]')?.textContent).toBe(
      'Leave us a message.\nWe reply by noon.',
    );
    // In place of the status: the link alone, after the form.
    expect(status()).toBeNull();
    expect(
      form.compareDocumentPosition(link() as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: 'anna@example.com' },
    });
    fireEvent.submit(form);
    await screen.findByText('We’ve saved your message. A person will reply by email.');
    expect(link()?.textContent).toBe('Book a call');
    expect(posted(server, '/forms')).toHaveLength(1);
  });

  it('gives the status and a form’s title line feeds in the default look', () => {
    // Each rule's selector list and declarations, inside any at-rule.
    const rules = css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('}')
      .map((chunk) => chunk.split('{'));
    const preLine = (part: string) =>
      rules.some(
        (parts) =>
          (parts.at(-2) ?? '').includes(`[data-ask-part="${part}"]`) &&
          /white-space:\s*pre-line/.test(parts.at(-1) ?? ''),
      );
    expect(preLine('handoff-status')).toBe(true);
    expect(preLine('form-title')).toBe(true);
  });
});

const posted = (server: FakeServer, path: string) =>
  server.requests.filter((request) => request.path === path);

describe('the site’s link', () => {
  const answer = (change: Partial<ChatMessage>): ChatMessage => ({
    id: 'a1',
    role: 'assistant',
    text: 'Hi',
    citations: [],
    attachments: 0,
    status: 'done',
    handoff: 'unavailable',
    ...change,
  });
  const show = (message: ChatMessage) =>
    render(
      <ChatProvider store={createFixtureStore(testConfig(), { messages: [message] })}>
        <MessageList>
          <HandoffStatus />
        </MessageList>
      </ChatProvider>,
    );

  it('is a real link that opens in a new tab without a referrer, outside the status', () => {
    show(answer({ handoffMessage: 'Back at 9:00.', handoffLink: LINK }));
    const found = screen.getByRole('link', { name: 'Book a call' });
    expect(found.getAttribute('data-ask-part')).toBe('handoff-link');
    expect(found.getAttribute('href')).toBe(LINK.url);
    expect(found.getAttribute('target')).toBe('_blank');
    expect(found.getAttribute('rel')?.split(' ')).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer']),
    );
    expect(found.closest('[role="status"]')).toBeNull();
    expect(status()?.contains(found)).toBe(false);
    expect(status()?.textContent).toBe('Back at 9:00.');
  });

  it.each(['https://example.com/book?day=monday', 'mailto:team@example.com', 'tel:+48123456789'])(
    'shows %s',
    (url) => {
      show(answer({ handoffLink: { url, label: 'Reach us' } }));
      expect(screen.getByRole('link', { name: 'Reach us' }).getAttribute('href')).toBe(url);
      // Without a message, the default text.
      expect(status()?.textContent).toBe('Nobody is available right now. Please try again later.');
    },
  );

  it.each([
    'javascript:alert(1)',
    'http://example.com/book',
    'data:text/html,<p>hi</p>',
    'https://ann@example.com/book',
    'https://ann:secret@example.com/book',
  ])('shows no link for %s, and the message still', (url) => {
    show(answer({ handoffMessage: 'Back at 9:00.', handoffLink: { url, label: 'Reach us' } }));
    expect(document.querySelector('a')).toBeNull();
    expect(screen.queryByText('Reach us')).toBeNull();
    expect(status()?.textContent).toBe('Back at 9:00.');
  });

  it.each(['waiting', 'live', 'ended', 'missed'] as const)(
    'shows none in a live chat’s state %s',
    (handoff) => {
      show(answer({ handoff, handoffMessage: 'Back at 9:00.', handoffLink: LINK }));
      expect(document.querySelector('a')).toBeNull();
      expect(status()).toBeNull();
    },
  );
});

describe('a second press while the handoff’s form is open', () => {
  const formAnswer = () => ({
    state: 'requested',
    form: { name: 'leave', handle: 'form-9', purpose: 'message' },
    message: 'Leave us a message.',
  });

  it('brings the visitor to the form under the latest answer or an older one, and asks nothing', async () => {
    const server = open({ answer: offeringAnswers([undefined, undefined]), handoff: formAnswer });
    await write('Hi');
    await answered(1);
    fireEvent.click(talk() as HTMLElement);
    const email = await screen.findByRole('textbox', { name: 'Email' });
    act(() => (talk() as HTMLElement).focus());
    expect(talk()?.hasAttribute('aria-disabled')).toBe(false);

    fireEvent.click(talk() as HTMLElement);
    expect(document.activeElement).toBe(email);
    expect(presses(server)).toHaveLength(1);
    expect(screen.queryByText(/already asked for a person/)).toBeNull();

    await write('Another question');
    await answered(2);
    expect(talk()?.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.click(talk() as HTMLElement);
    expect(document.activeElement).toBe(email);
    expect(presses(server)).toHaveLength(1);
    expect(screen.queryByText(/already asked for a person/)).toBeNull();
    expect(document.querySelectorAll('form[data-ask-part="form"]')).toHaveLength(1);
  });

  it('is aria-disabled while a request runs and while the form is sent, and a press then sends nothing', async () => {
    let reply: (value: unknown) => void = () => {};
    let sent: (value: unknown) => void = () => {};
    const server = open({
      answer: offeringAnswers([undefined]),
      handoff: () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
      submitForm: () =>
        new Promise((resolve) => {
          sent = resolve;
        }),
    });
    await write('Hi');
    await answered(1);
    fireEvent.click(talk() as HTMLElement);
    await waitFor(() => expect(talk()?.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(talk() as HTMLElement);
    expect(presses(server)).toHaveLength(1);

    reply(formAnswer());
    const email = await screen.findByRole('textbox', { name: 'Email' });
    await waitFor(() => expect(talk()?.hasAttribute('aria-disabled')).toBe(false));
    fireEvent.change(email, { target: { value: 'anna@example.com' } });
    fireEvent.submit(email.closest('form') as HTMLFormElement);
    await waitFor(() => expect(talk()?.getAttribute('aria-disabled')).toBe('true'));
    act(() => (talk() as HTMLElement).focus());
    fireEvent.click(talk() as HTMLElement);
    expect(document.activeElement).toBe(talk());
    expect(presses(server)).toHaveLength(1);
    sent({ state: 'sent', handoff: 'saved' });
    await screen.findByText('We’ve saved your message. A person will reply by email.');
  });
});

describe('the gallery', () => {
  it('shows each case from fixtures alone', async () => {
    const { FIXTURES } = await import('../widget-app/gallery');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const look = (state: keyof typeof FIXTURES) => {
      const { unmount } = render(
        <ChatProvider store={createFixtureStore(testConfig(), FIXTURES[state])}>
          <DefaultPanel />
        </ChatProvider>,
      );
      const seen = {
        button: talk() !== null,
        status: status()?.textContent,
        link: link()?.textContent,
        title: document.querySelector('[data-ask-part="form-title"]')?.textContent,
      };
      unmount();
      return seen;
    };
    const away = 'Our team answers on weekdays from 9:00 to 17:00.\nWe’re back on Monday at 9:00.';
    expect(look('handoff-message')).toEqual({
      button: true,
      status: away,
      link: undefined,
      title: undefined,
    });
    expect(look('handoff-message-link')).toMatchObject({
      status: away,
      link: 'Book a call for Monday',
    });
    expect(look('handoff-form-message')).toEqual({
      button: true,
      status: undefined,
      link: 'Book a call for Monday',
      title: away,
    });
    expect(look('handoff-link')).toMatchObject({
      status: 'Nobody is available right now. Please try again later.',
      link: 'Book a call for Monday',
    });
    expect(look('handoff-hidden')).toEqual({
      button: false,
      status: undefined,
      link: undefined,
      title: undefined,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the headless parts', () => {
  it('hide the button and show the message and the link', async () => {
    localStorage.setItem('askdare:support:resume', 'resume-1');
    const server = fakeServer({
      historyPage: () => ({
        messages: [
          said('h1', 'user'),
          said('h2', 'assistant', { handoff: { state: 'unavailable', message: AWAY, link: LINK } }),
        ],
        handoff: { offered: false },
      }),
    });
    vi.stubGlobal('fetch', server.fetch);
    render(
      <Root config={testConfig({ handoff: true, handoffUnavailable: { hidesButton: true } })}>
        <HandoffButton />
        <MessageList>
          <MessageText />
          <HandoffStatus />
        </MessageList>
        <Composer>
          <Input />
        </Composer>
      </Root>,
    );
    await screen.findByText('Text of h2', { ignore: IGNORE });
    expect(talk()).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(AWAY);
    expect(screen.getByRole('link', { name: 'Book a call' }).getAttribute('href')).toBe(LINK.url);
  });
});
