// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatConfig } from '../chat/config';
import { fakeServer, testConfig } from '../chat/testing/fake-server';
import { holdStylesheets } from '../chat/testing/stylesheets';
import { PRESETS } from '../theme/presets';
import { DefaultChat } from './default-chat';
import { Root, Theme, useChat } from './headless';

const THEMES = {
  default: {
    preset: 'aura',
    variants: PRESETS.aura.variants,
    href: '/api/chat/theme/support.css?scope=inline&v=1',
  },
  care: {
    preset: 'care',
    variants: { ...PRESETS.aura.variants, welcome: 'intro' },
    href: '/api/chat/theme/support.css?scope=inline&theme=care&v=2',
  },
} as const satisfies ChatConfig['themes'];

/** A bot with two looks; with `styles`, as `getChatConfig` gives it. */
const config = (styles = false): ChatConfig =>
  testConfig({
    themes: THEMES,
    ...(styles
      ? {
          styles: {
            theme: THEMES.default.href,
            skin: '/api/chat/assets/skin.css',
            fonts: '/api/chat/assets/fonts.css',
          },
        }
      : {}),
  });

const root = (): HTMLElement => document.querySelector('[data-askdare-root]') as HTMLElement;
const layout = (): string | null =>
  document.querySelector('[data-ask-part="welcome"]')?.getAttribute('data-layout') ?? null;

function Variants(): ReactElement {
  const { bot } = useChat();
  return <output>{`${bot.preset} ${bot.variants.welcome}`}</output>;
}

/** Switches the look as the page's own state does. */
let pick: (theme: string) => void = () => {};
function Page(): ReactElement {
  const [theme, setTheme] = useState('default');
  pick = setTheme;
  return (
    <Root config={config(true)}>
      <Theme theme={theme} colorScheme="dark" data-testid="theme" />
    </Root>
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Theme's look (ADR-0041)", () => {
  it('switches the look with the conversation and the draft kept', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const page = (theme?: string) => (
      <Root config={config()}>
        <DefaultChat theme={theme} />
      </Root>
    );
    const { rerender } = render(page());
    expect(root().dataset['askTheme']).toBe('default');
    expect(layout()).toBe('hero');

    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Hello' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findAllByText('You said: Hello');
    fireEvent.change(field, { target: { value: 'Half a thought' } });

    rerender(page('care'));
    await waitFor(() => expect(root().dataset['askTheme']).toBe('care'));
    expect(root().dataset['askPreset']).toBe('care');
    expect(root().dataset['askWelcome']).toBe('intro');
    expect(screen.getAllByText('You said: Hello').length).toBeGreaterThan(0);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Half a thought');
    expect(server.requests.filter((request) => request.path === '/session')).toHaveLength(1);
  });

  it("gives useChat() the preset and variants of the look on screen, and the skin's markup follows", async () => {
    const page = (theme?: string) => (
      <Root config={config()}>
        <Theme theme={theme}>
          <Variants />
        </Theme>
        <Variants />
        <DefaultChat theme={theme} />
      </Root>
    );
    const { rerender } = render(page());
    const outputs = () => screen.getAllByRole('status').map((output) => output.textContent);
    // Inside Theme its look; outside, the bot's own.
    expect(outputs()).toContain('aura hero');
    expect(layout()).toBe('hero');
    rerender(page('care'));
    await waitFor(() => expect(layout()).toBe('intro'));
    expect(outputs()).toEqual(expect.arrayContaining(['care intro', 'aura hero']));
    rerender(page('default'));
    await waitFor(() => expect(layout()).toBe('hero'));
    expect(outputs()).not.toContain('care intro');
  });

  it("shows the bot's own look for a name it doesn't list, and warns", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <Root config={config()}>
        <DefaultChat theme="neon" />
      </Root>,
    );
    expect(root().dataset['askTheme']).toBe('default');
    expect(root().dataset['askPreset']).toBe('aura');
    expect(layout()).toBe('hero');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('has no theme "neon"'));
    // Not one of the object's own keys either.
    warn.mockClear();
    render(
      <Root config={config()}>
        <Theme theme="constructor" data-testid="odd" />
      </Root>,
    );
    expect(screen.getByTestId('odd').dataset['askTheme']).toBe('default');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('has no theme "constructor"'));
  });

  it('marks no look on a bot with one, whatever the prop says', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(
      <Root config={testConfig()}>
        <Theme theme="care" data-testid="theme" />
      </Root>,
    );
    const theme = screen.getByTestId('theme');
    expect(theme.hasAttribute('data-ask-theme')).toBe(false);
    expect(theme.dataset['askPreset']).toBe('aura');
  });

  it("links each look's stylesheet, keeping the old look until it loads, there and back", async () => {
    const loaded = holdStylesheets();
    const links = (href: string) =>
      document.querySelectorAll<HTMLLinkElement>(`link[rel="stylesheet"][href="${href}"]`);
    const loadAll = () =>
      act(() => document.querySelectorAll<HTMLLinkElement>('link').forEach(loaded));
    render(<Page />);
    await waitFor(() => expect(links(THEMES.default.href)).toHaveLength(1));
    loadAll();
    await screen.findByTestId('theme');

    // As a click in the page would, outside `act`, which commits without waiting for stylesheets.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      pick('care');
      await waitFor(() =>
        expect(document.querySelector(`link[href="${THEMES.care.href}"]`)).not.toBeNull(),
      );
      expect(root().dataset['askTheme']).toBe('default');
      expect(root().dataset['askScheme']).toBe('dark');
      await waitFor(() => {
        document.querySelectorAll<HTMLLinkElement>('link').forEach(loaded);
        expect(root().dataset['askTheme']).toBe('care');
      });
      expect(root().dataset['askPreset']).toBe('care');

      // Back: React keeps both stylesheets, each keyed by its look's name, so the default applies.
      pick('default');
      await waitFor(() => expect(root().dataset['askTheme']).toBe('default'));
      expect(links(THEMES.default.href)).toHaveLength(1);
      expect(links(THEMES.care.href)).toHaveLength(1);
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it("refuses a look's stylesheet from anywhere but the chat route", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const themes = { ...THEMES, care: { ...THEMES.care, href: 'https://evil.example/care.css' } };
    expect(() => render(<Root config={testConfig({ themes })} />)).toThrow(
      /stylesheets must come from/,
    );
  });
});
