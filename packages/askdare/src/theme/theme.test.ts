import { describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { themeAttributes, themeStylesheet } from './css';
import { PRESETS } from './presets';
import { defineTheme, resolveTheme, themeWarnings } from './theme';

describe('resolveTheme', () => {
  it('starts from Aura and follows the system color scheme by default', () => {
    const theme = resolveTheme(undefined, 'auto');
    expect(theme.preset).toBe('aura');
    expect(theme.light).toEqual(PRESETS.aura.light);
    expect(theme.variants.welcome).toBe('hero');
  });

  it('applies a brand accent with readable text, and token and variant overrides', () => {
    const theme = resolveTheme(
      defineTheme({
        extends: 'sage',
        accent: '#f5c518',
        tokens: { radius: '8px' },
        dark: { background: '#000000' },
        variants: { launcher: 'circle', replies: 'composer' },
      }),
      'auto',
    );
    expect(theme.light).toMatchObject({
      accent: '#f5c518',
      onAccent: '#0b0b0b',
      userBubble: '#f5c518',
      radius: '8px',
    });
    expect(theme.dark).toMatchObject({ accent: '#f5c518', background: '#000000', radius: '8px' });
    expect(theme.variants).toMatchObject({
      welcome: 'persona',
      launcher: 'circle',
      replies: 'composer',
    });
  });

  it('warns about pairs a customized theme makes hard to read', () => {
    const theme = resolveTheme({ extends: 'halo', tokens: { muted: '#c0c4cc' } }, 'light');
    expect(themeWarnings(theme)).toContainEqual(
      expect.stringContaining('light: secondary text on panel'),
    );
  });
});

describe('defineTheme', () => {
  it.each([
    [{ accent: 'red' }, /accent must be a hex color/],
    [{ tokens: { backdrop: 'url(https://evil.example/x.png)' } }, /must be a plain CSS value/],
    [{ tokens: { orb: 'red; } body { display: none' } }, /must be a plain CSS value/],
    [{ tokens: { orb: 'image-set("https://tracker.example/p.gif" 1x)' } }, /plain CSS value/],
    [{ tokens: { backdrop: 'linear-gradient(`red`, blue)' } }, /plain CSS value/],
    [{ tokens: { fontFamily: '"A"; }' } }, /font-family list/],
    [{ tokens: { radius: '200px' } }, /0px to 32px/],
    [{ extends: 'neon' }, /extends/],
  ])('rejects %o', (definition, message) => {
    expect(() => defineTheme(definition as never)).toThrow(message);
  });
});

describe('theme stylesheet', () => {
  it('declares light tokens, dark tokens under the media query, and variant attributes', () => {
    const theme = resolveTheme('care', 'auto');
    const css = themeStylesheet(theme);
    expect(css.startsWith('@layer askdare{:root{--ask-color-accent:#3730a3')).toBe(true);
    expect(css).toContain(
      '@media (prefers-color-scheme: dark){:root[data-ask-scheme="auto"]{--ask-color-accent:#c9d0ff',
    );
    expect(themeAttributes(theme)).toMatchObject({
      'data-ask-preset': 'care',
      'data-ask-welcome': 'intro',
      'data-ask-avatar': 'icon',
    });
    expect(themeStylesheet(resolveTheme('care', 'dark'))).toBe(css);
  });
});

describe('bot widget texts', () => {
  it('accepts partial overrides, plural forms included, and rejects unknown keys', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      widget: {
        locale: 'pl',
        texts: {
          'composer.placeholder': 'Zapytaj o cennik…',
          'message.attachments.few': '{count} pliki',
        },
      },
    });
    expect(bot.widget.placeholder).toBe('Zapytaj o cennik…');
    expect(bot.widget.texts['message.attachments.few']).toBe('{count} pliki');
    expect(() =>
      createBot({
        id: 'a',
        model: 'm',
        instructions: 'x',
        widget: { texts: { 'composer.nope': 'x' } as never },
      }),
    ).toThrow(/widget\.texts/);
    expect(() =>
      createBot({ id: 'a', model: 'm', instructions: 'x', widget: { locale: 'en-US-US' } }),
    ).toThrow(/widget\.locale/);
  });
});

describe('bot widget', () => {
  it('validates starters and the avatar, and resolves the theme', () => {
    const bot = createBot({
      id: 'a',
      model: 'm',
      instructions: 'x',
      widget: { theme: 'aura', colorScheme: 'dark', starters: ['Pricing?'], avatar: '/ola.webp' },
    });
    expect(bot.widget).toMatchObject({ starters: ['Pricing?'], avatar: '/ola.webp' });
    expect(bot.widget.theme).toMatchObject({ preset: 'aura', colorScheme: 'dark' });
    expect(() =>
      createBot({ id: 'a', model: 'm', instructions: 'x', widget: { avatar: '//x.io/a.png' } }),
    ).toThrow(/widget\.avatar/);
    expect(() =>
      createBot({ id: 'a', model: 'm', instructions: 'x', widget: { starters: ['', 'x'] } }),
    ).toThrow(/widget\.starters/);
  });
});
