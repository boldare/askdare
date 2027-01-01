// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureStore } from '../chat/fixture-store';
import { echo, fakeServer, testConfig } from '../chat/testing/fake-server';
import { textsFor } from '../i18n/texts';
import type { ProtocolEvent } from '../protocol/events';
import { ChatProvider } from './context';
import {
  Citations,
  Composer,
  FeedbackButton,
  Input,
  Message,
  MessageList,
  Messages,
  MessageText,
  QuickReplies,
  Root,
  Send,
  useChat,
  useMessage,
} from './headless';
import { DefaultPanel } from './skin';

/** The answer's bubble, not its copy in the screen-reader announcement. */
const ANSWER = { ignore: 'script, style, [data-ask-part="announcement"]' };

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Root and the default look', () => {
  it('chats: the welcome, a sent message and its answer', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    expect(screen.getByRole('region', { name: 'Brightloop assistant' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Brightloop assistant' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Hi! How can I help?' })).toBeTruthy();

    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hello', ANSWER);
    expect(document.querySelectorAll('[data-ask-part="message"]')).toHaveLength(2);
  });

  it('rates an answer and asks what went wrong after a 👎', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    const group = await screen.findByRole('group', { name: 'Rate this answer' });
    expect(group.parentElement?.closest('[data-role="assistant"]')).toBeTruthy();
    const down = screen.getByRole('button', { name: 'Not helpful' });
    expect(down.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(down);
    const comment = await screen.findByLabelText('What went wrong?');
    expect(down.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(comment));
    fireEvent.change(comment, { target: { value: 'Too vague' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    await waitFor(() => expect(screen.queryByLabelText('What went wrong?')).toBeNull());
    const ratings = server.requests.filter((request) => request.path === '/feedback');
    expect(ratings.at(-1)?.body).toMatchObject({ rating: 'down', comment: 'Too vague' });

    // A second click on the pressed button takes the rating back.
    fireEvent.click(down);
    await waitFor(() => expect(down.getAttribute('aria-pressed')).toBe('false'));
    expect(screen.queryByLabelText('What went wrong?')).toBeNull();
  });

  it('takes the page greeting and starters from its props', () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    render(
      <Root
        config={testConfig()}
        greeting="Questions about prices?"
        starters={['  Is there a trial?  ']}
      >
        <DefaultPanel />
      </Root>,
    );
    expect(screen.getByRole('heading', { name: 'Questions about prices?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Is there a trial?' })).toBeTruthy();
  });

  it('reports events to the latest onEvent, without restarting the chat', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const first = vi.fn();
    const second = vi.fn();
    const view = render(
      <Root config={testConfig()} onEvent={first}>
        <DefaultPanel />
      </Root>,
    );
    await waitFor(() => expect(first).toHaveBeenCalledWith({ type: 'ready', bot: 'support' }));
    view.rerender(
      <Root config={testConfig()} onEvent={second}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hello', ANSWER);
    await waitFor(() =>
      expect(second).toHaveBeenCalledWith(expect.objectContaining({ type: 'message.received' })),
    );
    expect(second).toHaveBeenCalledWith({
      type: 'message.sent',
      bot: 'support',
      length: 5,
      attachments: 0,
      source: 'typed',
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second.mock.calls.some(([event]) => event.type === 'ready')).toBe(false);
  });

  it('tells onEvent how an answer under way ended when it unmounts', async () => {
    const server = fakeServer({ holdAnswer: true, answer: (text) => echo(text).slice(0, 3) });
    vi.stubGlobal('fetch', server.fetch);
    const onEvent = vi.fn();
    const view = render(
      <Root config={testConfig()} onEvent={onEvent}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hello', ANSWER);
    view.unmount();
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'message.received', outcome: 'stopped' }),
    );
  });

  it('starts another chat when the config changes', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const view = render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    const other = testConfig();
    view.rerender(
      <Root config={{ ...other, botId: 'sales', widget: { ...other.widget, title: 'Sales' } }}>
        <DefaultPanel />
      </Root>,
    );
    expect(await screen.findByRole('region', { name: 'Sales' })).toBeTruthy();
  });

  it('switches the language in place when only the locale changes', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const view = render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hello', ANSWER);
    const requests = server.requests.length;

    const english = testConfig();
    view.rerender(
      <Root
        config={{
          ...english,
          widget: {
            ...english.widget,
            locale: 'pl',
            placeholder: 'Napisz wiadomość…',
            texts: { ...english.widget.texts, 'composer.send': 'Wyślij' },
          },
        }}
      >
        <DefaultPanel />
      </Root>,
    );
    expect(await screen.findByRole('button', { name: 'Wyślij' })).toBeTruthy();
    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe('Napisz wiadomość…');
    // The same chat: the conversation stays, and the config came with the props.
    expect(screen.getByText('You said: Hello', ANSWER)).toBeTruthy();
    expect(server.requests.length).toBe(requests);
  });

  it('switches the labels of primitives that read only their message', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const english = testConfig();
    const polish = {
      ...english,
      widget: { ...english.widget, locale: 'pl', texts: textsFor('pl') },
    };
    // No useChat above the message list: only the primitives themselves can notice the switch.
    const chat = (config: typeof english) => (
      <Root config={config}>
        <Messages>
          <MessageList>
            <Message>
              <MessageText />
              <FeedbackButton rating="up" />
            </Message>
          </MessageList>
        </Messages>
        <Composer>
          <Input />
          <Send />
        </Composer>
      </Root>
    );
    const view = render(chat(english));
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    const up = textsFor('en')['feedback.up'] ?? '';
    expect(await screen.findByRole('button', { name: up })).toBeTruthy();

    view.rerender(chat(polish));
    const polishUp = textsFor('pl')['feedback.up'] ?? '';
    expect(await screen.findByRole('button', { name: polishUp })).toBeTruthy();
  });

  it('closes on Escape only when it is pressed in the chat', () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const onClose = vi.fn();
    render(
      <>
        <button type="button">Outside</button>
        <Root config={testConfig()}>
          <DefaultPanel onClose={onClose} />
        </Root>
      </>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Outside' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('leaves Escape outside the chat to the page, even as the main landmark', () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const onClose = vi.fn();
    render(
      <>
        <button type="button">Outside</button>
        <Root config={testConfig()}>
          <DefaultPanel headingLevel={1} onClose={onClose} />
        </Root>
      </>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Outside' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    // A handler that already used Escape keeps it.
    const field = screen.getByRole('textbox');
    field.addEventListener('keydown', (event) => event.preventDefault());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape anywhere when the chat is the whole document', () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const onClose = vi.fn();
    render(
      <>
        <button type="button">Outside</button>
        <Root config={testConfig()}>
          <DefaultPanel headingLevel={1} onClose={onClose} ownsDocument />
        </Root>
      </>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Outside' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks before starting over, modal only when the chat is the whole document', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const ask = async (ownsDocument: boolean): Promise<HTMLElement> => {
      render(
        <Root config={testConfig()}>
          <DefaultPanel ownsDocument={ownsDocument} />
        </Root>,
      );
      const field = screen.getByRole('textbox');
      fireEvent.change(field, { target: { value: 'Hello' } });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
      );
      fireEvent.keyDown(field, { key: 'Enter' });
      fireEvent.click(await screen.findByRole('button', { name: 'Start a new conversation' }));
      return screen.getByRole('alertdialog');
    };
    // Inside a page, the page around the chat stays usable.
    expect((await ask(false)).hasAttribute('aria-modal')).toBe(false);
    cleanup();
    localStorage.clear();
    expect((await ask(true)).getAttribute('aria-modal')).toBe('true');
  });

  it('returns focus to the field after an answer, but never from the page', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    render(
      <>
        <input aria-label="Newsletter" />
        <Root config={testConfig()}>
          <DefaultPanel />
        </Root>
      </>,
    );
    const field = screen.getByRole('textbox', { name: 'Ask anything' });
    field.focus();
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    // The visitor moves on to the page's own form while the answer streams.
    const newsletter = screen.getByRole('textbox', { name: 'Newsletter' });
    newsletter.focus();
    await screen.findByText('You said: Hello', ANSWER);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true),
    );
    expect(document.activeElement).toBe(newsletter);

    // From inside the chat, focus comes back to the field.
    fireEvent.change(field, { target: { value: 'Again' } });
    const button = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    button.focus();
    fireEvent.click(button);
    await screen.findByText('You said: Again', ANSWER);
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('refuses a basePath on another origin', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(<Root config={testConfig({ basePath: 'https://evil.example/api/chat' })} />),
    ).toThrow(/must be a path on this app/);
  });

  it('refuses stylesheets from anywhere but the chat route', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const styles = { theme: '/api/chat/theme/support.css', fonts: '/api/chat/assets/f.css' };
    for (const skin of [
      'https://evil.example/skin.css',
      '/other/skin.css',
      '/api/chat//evil.example/x.css',
    ]) {
      expect(() => render(<Root config={testConfig({ styles: { ...styles, skin } })} />)).toThrow(
        /stylesheets must come from/,
      );
    }
  });

  it('renders on the server without storage or network', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    const html = renderToString(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    expect(html).toContain('data-ask-part="welcome"');
    expect(html).toContain('Hi! How can I help?');
    expect(fetch).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
  });

  it('reads neither the clock nor a random number on the server', () => {
    // Next.js with `cacheComponents`, the default of a new app, fails the build of a page that does.
    const now = vi.spyOn(Date, 'now');
    const random = vi.spyOn(Math, 'random');
    for (const config of [
      testConfig(),
      testConfig({ handoff: true, liveJoin: { checkSeconds: 15 } }),
    ]) {
      renderToString(
        <Root config={config}>
          <DefaultPanel />
        </Root>,
      );
    }
    expect(now).not.toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
  });
});

function Role() {
  return <span data-testid="role">{useMessage().role}</span>;
}

function Draft() {
  const { state, actions, bot, t } = useChat();
  return (
    <button type="button" onClick={() => actions.setDraft('Changed')}>
      {`${state.draft} · ${bot.title} · ${t('composer.send')}`}
    </button>
  );
}

describe('the announcement of a finished answer', () => {
  const markdown = (text: string) =>
    echo(text).map((event) =>
      event.type === 'text.delta' ? { ...event, delta: `**${text}** is the answer.` } : event,
    );
  const announcement = () =>
    document.querySelector('[data-ask-part="announcement"]') as HTMLElement;

  async function ask(answer: (text: string) => readonly ProtocolEvent[]) {
    const server = fakeServer({ holdAnswer: true, answer });
    vi.stubGlobal('fetch', server.fetch);
    render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('is the answer.', { exact: false, ...ANSWER });
  }

  it('is a status region outside the log, which itself is not a live region', () => {
    render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    expect(announcement().getAttribute('role')).toBe('status');
    expect(announcement().closest('[role="log"]')).toBeNull();
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('off');
  });

  it('says nothing while an answer streams', async () => {
    await ask((text) => markdown(text).slice(0, 3));
    expect(announcement().textContent).toBe('');
  });

  it('reads a finished answer once, as rendered text', async () => {
    await ask(markdown);
    await waitFor(() => expect(announcement().textContent).toBe('Hello is the answer.'));
    expect(document.querySelectorAll('[data-ask-part="announcement"]')).toHaveLength(1);
  });

  it('does not read out a restored conversation', () => {
    render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [
            {
              id: 'a1',
              role: 'assistant',
              text: 'An earlier answer.',
              citations: [],
              attachments: 0,
              status: 'done',
            },
          ],
        })}
      >
        <Messages>
          <MessageList>
            <MessageText />
          </MessageList>
        </Messages>
      </ChatProvider>,
    );
    expect(screen.getByText('An earlier answer.')).toBeTruthy();
    expect(announcement().textContent).toBe('');
  });
});

describe('primitives', () => {
  const store = () =>
    createFixtureStore(testConfig(), {
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          text: 'See the sources.',
          citations: [
            { index: 1, title: 'Pricing', url: 'https://example.com/pricing' },
            { index: 2, title: 'Injected', url: 'javascript:alert(1)' },
          ],
          attachments: 0,
          status: 'done',
        },
      ],
      draft: 'Draft',
    });

  it('pass native props and refs to their element', () => {
    const log = createRef<HTMLDivElement>();
    const field = createRef<HTMLTextAreaElement>();
    render(
      <ChatProvider store={store()}>
        <Messages ref={log} className="my-log" />
        <Composer>
          <Input ref={field} id="question" />
          <Send>Go</Send>
        </Composer>
      </ChatProvider>,
    );
    expect(log.current?.getAttribute('data-ask-part')).toBe('messages');
    expect(log.current?.className).toBe('my-log');
    expect(field.current?.id).toBe('question');
    expect(field.current?.value).toBe('Draft');
  });

  it('let your handlers take over sending and pasting', async () => {
    const sendSpy = vi.fn();
    const chat = store();
    const send = vi.spyOn(chat.actions, 'send').mockImplementation(async () => sendSpy());
    const addFiles = vi.spyOn(chat.actions, 'addFiles');
    const onSubmit = vi.fn();
    let takeOver = true;
    render(
      <ChatProvider store={chat}>
        <Composer
          onSubmit={(event) => {
            onSubmit();
            if (takeOver) event.preventDefault();
          }}
        >
          <Input onPaste={(event) => event.preventDefault()} />
          <Send>Go</Send>
        </Composer>
      </ChatProvider>,
    );
    const field = screen.getByRole('textbox');
    // Enter goes through the form, so onSubmit sees it like the button.
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    takeOver = false;
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());

    fireEvent.paste(field, {
      clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] },
    });
    expect(addFiles).not.toHaveBeenCalled();
  });

  it('render each message with useMessage(), and check citation links', () => {
    render(
      <ChatProvider store={store()}>
        <MessageList>
          <Message>
            <Role />
            <MessageText />
            <Citations />
          </Message>
        </MessageList>
      </ChatProvider>,
    );
    expect(screen.getByTestId('role').textContent).toBe('assistant');
    expect(screen.getByRole('link', { name: 'Pricing' }).getAttribute('href')).toBe(
      'https://example.com/pricing',
    );
    expect(screen.queryByRole('link', { name: 'Injected' })).toBeNull();
    expect(screen.getByText('Injected').tagName).toBe('SPAN');
  });

  it('give useChat() the state, actions, bot and texts', async () => {
    render(
      <ChatProvider store={store()}>
        <Draft />
      </ChatProvider>,
    );
    const button = screen.getByRole('button');
    expect(button.textContent).toBe('Draft · Brightloop assistant · Send');
    await act(async () => fireEvent.click(button));
    expect(button.textContent).toBe('Changed · Brightloop assistant · Send');
  });

  it('offer the options of the latest answer only, as plain text', () => {
    const answer = (id: string, replies: readonly string[]) => ({
      id,
      role: 'assistant' as const,
      text: 'Pick one.',
      citations: [],
      attachments: 0,
      status: 'done' as const,
      replies,
    });
    const chat = createFixtureStore(testConfig(), {
      messages: [answer('a1', ['Old option']), answer('a2', ['**Plans**', '<b>Prices</b>'])],
    });
    const send = vi.spyOn(chat.actions, 'send');
    render(
      <ChatProvider store={chat}>
        <MessageList>
          <Message>
            <QuickReplies className="mine" />
          </Message>
        </MessageList>
      </ChatProvider>,
    );
    const group = screen.getByRole('group', { name: 'Suggested replies' });
    expect(group.getAttribute('data-ask-part')).toBe('replies');
    expect(group.className).toBe('mine');
    expect(screen.queryByRole('button', { name: 'Old option' })).toBeNull();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['**Plans**', '<b>Prices</b>']);
    expect(buttons.every((button) => button.getAttribute('data-ask-part') === 'reply')).toBe(true);
    expect(group.querySelector('strong, b, a')).toBeNull();
    fireEvent.click(buttons[0] as HTMLElement);
    expect(send).toHaveBeenCalledWith('**Plans**');
  });

  it("show the latest answer's options outside a message too, such as above the field", () => {
    const offered = (id: string, replies: readonly string[]) => ({
      id,
      role: 'assistant' as const,
      text: 'Pick one.',
      citations: [],
      attachments: 0,
      status: 'done' as const,
      replies,
    });
    const view = render(
      <ChatProvider
        store={createFixtureStore(testConfig(), {
          messages: [offered('a1', ['Old option']), offered('a2', ['Yes', 'No'])],
        })}
      >
        <QuickReplies />
      </ChatProvider>,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Yes',
      'No',
    ]);
    view.unmount();
    // Nothing once the visitor has written, or while an answer streams.
    for (const messages of [
      [offered('a2', ['Yes']), { ...offered('u3', []), role: 'user' as const }],
      [{ ...offered('a2', ['Yes']), status: 'streaming' as const }],
    ]) {
      const { container, unmount } = render(
        <ChatProvider store={createFixtureStore(testConfig(), { messages })}>
          <QuickReplies />
        </ChatProvider>,
      );
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('put the options above the message field when the theme says so', () => {
    const config = testConfig();
    const chat = createFixtureStore(
      {
        ...config,
        widget: { ...config.widget, variants: { ...config.widget.variants, replies: 'composer' } },
      },
      {
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            text: 'Pick one.',
            citations: [],
            attachments: 0,
            status: 'done',
            replies: ['Yes', 'No'],
          },
        ],
      },
    );
    render(
      <ChatProvider store={chat}>
        <DefaultPanel />
      </ChatProvider>,
    );
    const groups = screen.getAllByRole('group', { name: 'Suggested replies' });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.getAttribute('data-placement')).toBe('composer');
    expect(groups[0]?.closest('[data-ask-part="message"]')).toBeNull();
  });

  it('take the options away once the visitor sends anything, and send a click as text', async () => {
    const server = fakeServer({
      // Options with the first answer only.
      answer: (text) =>
        text === 'Hello'
          ? [
              ...echo(text).slice(0, -1),
              { type: 'replies', messageId: 'msg_1', items: ['Show prices'] },
              ...echo(text).slice(-1),
            ]
          : echo(text).map((event) =>
              'messageId' in event ? { ...event, messageId: 'msg_2' } : event,
            ),
      holdAnswer: true,
    });
    vi.stubGlobal('fetch', server.fetch);
    render(
      <Root config={testConfig()}>
        <DefaultPanel />
      </Root>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    // Not while the answer is still streaming: the turn is under way.
    const reply = await screen.findByRole('button', { name: 'Show prices' });
    expect(reply.hasAttribute('disabled')).toBe(true);
    act(() => server.release());
    await waitFor(() => expect(reply.hasAttribute('disabled')).toBe(false));
    expect(reply.closest('[data-role="assistant"]')).toBeTruthy();

    fireEvent.click(reply);
    await screen.findByText('You said: Show prices', ANSWER);
    expect(screen.queryByRole('group', { name: 'Suggested replies' })).toBeNull();
    expect(screen.getByText('Show prices').closest('[data-role="user"]')).toBeTruthy();
    const sent = server.requests.filter((request) => request.path === '/messages');
    expect(sent.at(-1)?.body['text']).toBe('Show prices');
  });

  it('say clearly when they are outside Root', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Messages />)).toThrow('[askdare] Chat components must be inside <Root>.');
  });
});
