// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmbedChatConfig } from '../chat/config';
import { echo, fakeServer, testConfig } from '../chat/testing/fake-server';
import { holdStylesheets } from '../chat/testing/stylesheets';
import { encodeComment, encodeEvent } from '../protocol/sse';
import type { ToolRendererProps } from '../react/tool-results';
import { PRESETS } from '../theme/presets';

const LOADER = 'https://www.example.com';

const config = (change: Partial<EmbedChatConfig> = {}): EmbedChatConfig => ({
  ...testConfig(),
  allowedOrigins: [LOADER],
  mode: 'floating',
  ...change,
});

/** A fresh copy of the entry, so each test gets its own bridge and its own held handshake. */
async function load() {
  vi.resetModules();
  const [{ EmbedRoot }, { DefaultChat }] = await Promise.all([
    import('./index'),
    import('../react/index'),
  ]);
  return { EmbedRoot, DefaultChat };
}

/** The page inside the loader's iframe: `window.parent` is the embedding site's window. */
function framed() {
  const parent = { postMessage: vi.fn() } as unknown as Window;
  vi.spyOn(window, 'parent', 'get').mockReturnValue(parent);
  const channel = new MessageChannel();
  const received: Record<string, unknown>[] = [];
  channel.port1.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
    received.push(event.data);
  };
  return {
    received,
    /** The loader's hello, as it sends it once the iframe has loaded. */
    init(origin = LOADER, identity?: string | null) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { v: 1, type: 'askdare:init', ...(identity === undefined ? {} : { identity }) },
          origin,
          source: parent as unknown as MessageEventSource,
          ports: [channel.port2],
        }),
      );
    },
    send(message: Record<string, unknown>) {
      channel.port1.postMessage({ v: 1, ...message });
    },
  };
}

function Slots({ data }: ToolRendererProps): ReactElement {
  return <p>Slots: {(data as { slots: string[] }).slots.join(', ')}</p>;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EmbedRoot', () => {
  it('works opened directly: the chat owns the document, with no close button', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { EmbedRoot, DefaultChat } = await load();
    const { container } = render(
      <EmbedRoot config={config()}>
        <DefaultChat />
      </EmbedRoot>,
    );
    expect(container.querySelector('[data-askdare-embed]')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Brightloop assistant' })).toBeTruthy();
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close chat' })).toBeNull();
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hello');
  });

  it('hides the button while nobody is offered, and shows the site’s message and link', async () => {
    const link = { url: 'https://example.com/book', label: 'Book a call' };
    const server = fakeServer({
      answer: (text) => [
        ...echo(text).slice(0, 3),
        { type: 'handoff', messageId: 'msg_1', state: 'requested' },
        {
          type: 'handoff',
          messageId: 'msg_1',
          state: 'unavailable',
          message: 'Back on Monday at 9:00.',
          link,
        },
        { type: 'handoff.offer', messageId: 'msg_1', offered: false },
        ...echo(text).slice(3),
      ],
    });
    vi.stubGlobal('fetch', server.fetch);
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config({ handoff: true, handoffUnavailable: { hidesButton: true } })}>
        <DefaultChat />
      </EmbedRoot>,
    );
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'A person, please' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    const status = await screen.findByText('Back on Monday at 9:00.');
    expect(status.getAttribute('data-ask-part')).toBe('handoff-status');
    expect(screen.getByRole('link', { name: 'Book a call' }).getAttribute('href')).toBe(link.url);
    expect(screen.queryByRole('button', { name: 'Talk to a person' })).toBeNull();
  });

  it('joins the loader: identity, configure, events and the close button', async () => {
    const server = fakeServer({ identityKey: (token) => `key-${token.length}` });
    vi.stubGlobal('fetch', server.fetch);
    const loader = framed();
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config()}>
        <DefaultChat />
      </EmbedRoot>,
    );
    const token = 'eyJ.e30.sig';
    act(() => loader.init(LOADER, token));
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'ready' }));
    // The first request waited for the handshake, so it carries the visitor's identity.
    await waitFor(() =>
      expect(server.requests.find((request) => request.path === '/session')?.body).toMatchObject({
        identityToken: token,
      }),
    );

    act(() => loader.send({ type: 'configure', greeting: 'Hello from the shop' }));
    await screen.findByText('Hello from the shop');

    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hi' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('You said: Hi');
    await waitFor(() =>
      expect(
        loader.received.some(
          (message) =>
            message['type'] === 'event' &&
            (message['event'] as { type: string }).type === 'message.sent',
        ),
      ).toBe(true),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Close chat' }));
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'close' }));
  });

  it('switches look and scheme in place while an answer streams, and the answer completes', async () => {
    const server = fakeServer();
    // The answer's second half arrives only after the switch.
    const encoder = new TextEncoder();
    let rest = (): void => {};
    let messages = 0;
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/messages')) return server.fetch(input, init);
      messages += 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: Parameters<typeof encodeEvent>[0], id: number) =>
            controller.enqueue(encoder.encode(encodeEvent(event, id)));
          controller.enqueue(encoder.encode(encodeComment('ok')));
          send({ type: 'conversation.created', resumeToken: 'resume-1' }, 1);
          send({ type: 'message.start', messageId: 'msg_1' }, 2);
          send({ type: 'text.delta', messageId: 'msg_1', delta: 'First half, ' }, 3);
          rest = () => {
            send({ type: 'text.delta', messageId: 'msg_1', delta: 'second half.' }, 4);
            send({ type: 'message.end', messageId: 'msg_1', reason: 'completed' }, 5);
            controller.close();
          };
        },
      });
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream', 'x-askdare-protocol': '1' },
      });
    }) as typeof fetch);
    const loader = framed();
    const origin = 'https://look.example';
    const { EmbedRoot, DefaultChat } = await load();
    const loaded = holdStylesheets();
    const themes = {
      default: {
        preset: 'aura',
        variants: PRESETS.aura.variants,
        href: '/api/chat/theme/support.css?scope=inline&v=1',
      },
      care: {
        preset: 'care',
        variants: { ...PRESETS.aura.variants, welcome: 'intro', replies: 'composer' },
        href: '/api/chat/theme/support.css?scope=inline&theme=care&v=2',
      },
    } as const;
    const { container } = render(
      <EmbedRoot
        config={config({
          allowedOrigins: [origin],
          themes,
          styles: {
            theme: themes.default.href,
            skin: '/api/chat/assets/skin.css',
            fonts: '/api/chat/assets/fonts.css',
          },
        })}
      >
        <DefaultChat />
      </EmbedRoot>,
    );
    // The first look's stylesheets load; React shows the chat once they have.
    const first = await waitFor(() => {
      const links = document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');
      expect(links).toHaveLength(3);
      return links;
    });
    act(() => first.forEach(loaded));
    act(() => loader.init(origin));
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'ready' }));
    const field = await screen.findByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hi' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    // The answer has started and its stream is still open.
    await screen.findAllByText('First half,', { exact: false });
    const received = () =>
      loader.received.filter(
        (message) =>
          message['type'] === 'event' &&
          (message['event'] as { type: string }).type === 'message.received',
      );
    expect(received()).toHaveLength(0);
    const root = () => container.querySelector('[data-askdare-root]') as HTMLElement;
    expect(root().dataset['askTheme']).toBe('default');

    act(() => loader.send({ type: 'theme', theme: 'care', scheme: 'dark' }));
    // The scheme is in every look's stylesheet, so it switches at once.
    await waitFor(() => expect(root().dataset['askScheme']).toBe('dark'));
    // The new look's stylesheet is on its way; until it loads, the old look stays.
    const sheets = () =>
      document.querySelectorAll<HTMLLinkElement>(`link[href="${themes.care.href}"]`);
    await waitFor(() => expect(sheets().length).toBeGreaterThan(0));
    expect(root().dataset['askTheme']).toBe('default');
    act(() => rest());
    // Meanwhile the answer goes on rendering, in the old look.
    await waitFor(() => expect(document.body.textContent).toContain('second half.'));
    expect(root().dataset['askTheme']).toBe('default');
    expect(root().dataset['askReplies']).toBe('answer');
    // React preloads the stylesheet, then links it: the look switches once both have loaded.
    await waitFor(() => {
      act(() => sheets().forEach(loaded));
      expect(root().dataset['askTheme']).toBe('care');
    });
    expect(root().dataset['askPreset']).toBe('care');
    expect(root().dataset['askReplies']).toBe('composer');

    // Still the same turn: the rest of the answer arrived in the new look.
    await waitFor(() => expect(received()[0]?.['event']).toMatchObject({ outcome: 'completed' }));
    expect(screen.getAllByText('First half, second half.').length).toBeGreaterThan(0);
    // One turn, one stream: nothing was reloaded or sent again.
    expect(messages).toBe(1);
    expect(server.requests.filter((request) => request.path === '/session')).toHaveLength(1);
  });

  it('keeps a handshake that came before the page hydrated, and connects once in Strict Mode', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const loader = framed();
    const { EmbedRoot, DefaultChat } = await load();
    // Its own origin: bridges of the tests above still listen on this window for newer handshakes.
    const origin = 'https://strict.example';
    // The iframe's load event fired before React rendered anything.
    loader.init(origin);
    render(
      <StrictMode>
        <EmbedRoot config={config({ allowedOrigins: [origin] })}>
          <DefaultChat />
        </EmbedRoot>
      </StrictMode>,
    );
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'ready' }));
    expect(loader.received.filter((message) => message['type'] === 'ready')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Close chat' })).toBeTruthy();
  });

  it('ignores a handshake from an origin outside the allowlist', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const loader = framed();
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config()}>
        <DefaultChat />
      </EmbedRoot>,
    );
    act(() => loader.init('https://evil.example'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // No port was taken, so nothing reaches that page: not even `ready`.
    expect(loader.received).toEqual([]);
  });

  it('shows no close button inline, and draws tool cards with toolRenderers', async () => {
    const card = { callId: 'c1', name: 'find_slots', data: { slots: ['9:00'] } };
    const server = fakeServer({
      answer: (text) => [
        ...echo(text).slice(0, 2),
        { type: 'tool.ui', messageId: 'msg_1', ...card },
        ...echo(text).slice(2),
      ],
    });
    vi.stubGlobal('fetch', server.fetch);
    const loader = framed();
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config({ mode: 'inline' })} toolRenderers={{ find_slots: Slots }}>
        <DefaultChat />
      </EmbedRoot>,
    );
    act(() => loader.init());
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'ready' }));
    expect(screen.queryByRole('button', { name: 'Close chat' })).toBeNull();
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Book' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('Slots: 9:00')).toBeTruthy();
  });

  it("follows the page's language in place, and keeps it in the URL for a reload", async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const loader = framed();
    const origin = 'https://lang.example';
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config({ allowedOrigins: [origin] })}>
        <DefaultChat />
      </EmbedRoot>,
    );
    act(() => loader.init(origin));
    await waitFor(() => expect(loader.received).toContainEqual({ v: 1, type: 'ready' }));
    act(() => loader.send({ type: 'locale', locale: 'pl', inPlace: 1 }));
    await waitFor(() => expect(document.documentElement.lang).toBe('pl'));
    expect(new URL(location.href).searchParams.get('lang')).toBe('pl');
    expect(await screen.findByText('Greeting in pl')).toBeTruthy();
  });

  it('keeps what the visitor typed before the page hydrated', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const { EmbedRoot, DefaultChat } = await load();
    const { renderToString } = await import('react-dom/server');
    const { hydrateRoot } = await import('react-dom/client');
    const page = (
      <EmbedRoot config={config()}>
        <DefaultChat />
      </EmbedRoot>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(page);
    document.body.append(container);
    const field = container.querySelector('textarea') as HTMLTextAreaElement;
    field.value = 'Typed early';
    await act(async () => {
      hydrateRoot(container, page);
    });
    await waitFor(() =>
      expect(
        (container.querySelector('[data-ask-part="send"]') as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(field.value).toBe('Typed early');
    container.remove();
  });

  it('refuses a config that points anywhere but its own route', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { EmbedRoot } = await load();
    expect(() => render(<EmbedRoot config={config({ basePath: '//evil.example' })} />)).toThrow(
      /basePath must be a path on this app/,
    );
  });

  it("shows a live chat's times with DefaultChat, from the stored conversation (ADR-0058)", async () => {
    localStorage.setItem('askdare:support:resume', 'resume-1');
    const now = Date.now();
    const minutesAgo = (minutes: number): number => now - minutes * 60_000;
    const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number) => ({
      id,
      role,
      text,
      citations: [],
      attachments: 0,
      at: minutesAgo(minutes),
    });
    const asked = { state: 'waiting' as const, at: minutesAgo(9) };
    const joined = { state: 'live' as const, at: minutesAgo(7), name: 'Anna' };
    const history = [
      said('h1', 'user', 'A person, please', 10),
      {
        ...said('h2', 'assistant', 'I asked our team.', 10),
        handoff: { state: 'live' as const },
        notices: [asked],
      },
      { ...said('h3', 'user', 'My order is late.', 8), notices: [joined] },
      {
        ...said('h4', 'assistant', 'Let me check it.', 6),
        author: 'person' as const,
        name: 'Anna',
      },
    ];
    const server = fakeServer({ history, live: () => ({ state: 'live', messages: [] }) });
    vi.stubGlobal('fetch', server.fetch);
    const { EmbedRoot, DefaultChat } = await load();
    render(
      <EmbedRoot config={config({ handoff: true })}>
        <DefaultChat />
      </EmbedRoot>,
    );
    await screen.findByText('Let me check it.');
    const short = (minutes: number) =>
      new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(minutesAgo(minutes));
    const times = [...document.querySelectorAll('[data-ask-part="message-time"]')];
    // The visitor's message to the team ends its group with the lines, and Anna's reply has its own.
    expect(times.map((time) => time.querySelector('[aria-hidden="true"]')?.textContent)).toEqual([
      short(8),
      short(6),
    ]);
    expect(times.map((time) => time.getAttribute('datetime'))).toEqual([
      new Date(history[2]?.at as number).toISOString(),
      new Date(history[3]?.at as number).toISOString(),
    ]);
  });
});
