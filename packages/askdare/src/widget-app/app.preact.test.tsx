// Runs with React aliased to Preact 11, as the iframe app is built (vitest.config.ts).
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { createFixtureStore } from '../chat/fixture-store';
import type { HostBridge, PageLook } from '../chat/host-bridge';
import { testConfig } from '../chat/testing/fake-server';
import { holdStylesheets } from '../chat/testing/stylesheets';
import { Root, Theme, useChat } from '../react/headless';
import { PRESETS } from '../theme/presets';
import { App } from './app';

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const THEMES = {
  default: {
    preset: 'aura',
    variants: PRESETS.aura.variants,
    href: '/api/chat/theme/support.css?v=1',
  },
  care: {
    preset: 'care',
    variants: { ...PRESETS.aura.variants, welcome: 'intro' },
    href: '/api/chat/theme/support.css?theme=care&v=2',
  },
} as const satisfies ChatConfig['themes'];

/** A loader that switches the look when told to, as the bridge passes it on. */
function fakeBridge() {
  const listeners = new Set<(look: PageLook) => void>();
  const bridge: HostBridge = {
    embedded: true,
    close: () => {},
    emit: () => {},
    onHidden: () => () => {},
    onConfigure: () => () => {},
    handshake: Promise.resolve(),
    onIdentify: () => () => {},
    onLocale: () => () => {},
    onTheme: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    bridge,
    listening: () => listeners.size > 0,
    switchTo: (look: PageLook) => {
      for (const listener of listeners) listener(look);
    },
  };
}

const html = document.documentElement;
const sheets = () =>
  [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) =>
    link.getAttribute('href'),
  );
const layout = () =>
  document.querySelector('[data-ask-part="welcome"]')?.getAttribute('data-layout') ?? null;
let loaded: (link: HTMLLinkElement) => void = () => {};
const newest = () => document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');

beforeEach(() => {
  loaded = holdStylesheets();
  // askdare's chat page, as the route serves it in the default look.
  document.head.innerHTML = `<link rel="stylesheet" href="/api/chat/assets/fonts.css"><link rel="stylesheet" href="${THEMES.default.href}">`;
  for (const name of [...html.getAttributeNames()]) html.removeAttribute(name);
  html.setAttribute('data-ask-preset', 'aura');
  html.setAttribute('data-ask-scheme', 'auto');
  html.setAttribute('data-ask-welcome', 'hero');
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe("the iframe's look (ADR-0041)", () => {
  async function open() {
    const { bridge, listening, switchTo } = fakeBridge();
    const store = createFixtureStore(testConfig({ themes: THEMES }), { messages: [] });
    const container = document.createElement('div');
    document.body.append(container);
    createRoot(container).render(<App store={store} bridge={bridge} inline />);
    // Preact runs effects after the next frame.
    await vi.waitFor(() => expect(listening()).toBe(true));
    return { switchTo };
  }

  it('switches the scheme at once and the look once its stylesheet has loaded', async () => {
    const { switchTo } = await open();
    expect(layout()).toBe('hero');

    switchTo({ theme: 'care', colorScheme: 'dark' });
    await settled();
    expect(html.getAttribute('data-ask-scheme')).toBe('dark');
    // The new stylesheet comes after the old one, which stays until it has loaded.
    expect(sheets()).toEqual(['/api/chat/assets/fonts.css', THEMES.default.href, THEMES.care.href]);
    expect(html.getAttribute('data-ask-preset')).toBe('aura');
    expect(layout()).toBe('hero');

    loaded(newest()[2] as HTMLLinkElement);
    await settled();
    expect(sheets()).toEqual(['/api/chat/assets/fonts.css', THEMES.care.href]);
    expect(html.getAttribute('data-ask-preset')).toBe('care');
    expect(html.getAttribute('data-ask-welcome')).toBe('intro');
    expect(layout()).toBe('intro');
  });

  it('ends on the latest look when the page switches again before a stylesheet loads', async () => {
    const { switchTo } = await open();
    switchTo({ theme: 'care' });
    switchTo({ theme: 'default' });
    const [, , care, again] = newest();
    expect(sheets()).toEqual([
      '/api/chat/assets/fonts.css',
      THEMES.default.href,
      THEMES.care.href,
      THEMES.default.href,
    ]);
    // An older switch that loads late changes nothing.
    loaded(care as HTMLLinkElement);
    await settled();
    expect(html.getAttribute('data-ask-preset')).toBe('aura');
    loaded(again as HTMLLinkElement);
    await settled();
    expect(sheets()).toEqual(['/api/chat/assets/fonts.css', THEMES.default.href]);
    expect(html.getAttribute('data-ask-preset')).toBe('aura');
    expect(layout()).toBe('hero');
  });

  it("keeps the look when its stylesheet fails, and shows the bot's own for an unknown name", async () => {
    const { switchTo } = await open();
    switchTo({ theme: 'care' });
    newest()[2]?.dispatchEvent(new Event('error'));
    expect(sheets()).toEqual(['/api/chat/assets/fonts.css', THEMES.default.href]);
    expect(html.getAttribute('data-ask-preset')).toBe('aura');

    switchTo({ theme: 'neon', colorScheme: 'light' });
    await settled();
    expect(sheets()).toEqual(['/api/chat/assets/fonts.css', THEMES.default.href]);
    expect(html.getAttribute('data-ask-scheme')).toBe('light');
    expect(layout()).toBe('hero');
  });
});

function Variants() {
  const { bot } = useChat();
  return <output>{`${bot.preset} ${bot.variants.welcome}`}</output>;
}

describe("Theme's look under Preact", () => {
  it('sets the look on its root and gives useChat() its variants', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const container = document.createElement('div');
    const page = (theme: string) => (
      <Root config={testConfig({ themes: THEMES })}>
        <Theme theme={theme}>
          <Variants />
        </Theme>
      </Root>
    );
    const root = createRoot(container);
    root.render(page('care'));
    await settled();
    const theme = container.querySelector('[data-askdare-root]') as HTMLElement;
    expect(theme.dataset['askTheme']).toBe('care');
    expect(theme.dataset['askWelcome']).toBe('intro');
    expect(container.querySelector('output')?.textContent).toBe('care intro');
    root.render(page('neon'));
    await settled();
    expect(theme.dataset['askTheme']).toBe('default');
    expect(container.querySelector('output')?.textContent).toBe('aura hero');
  });
});
