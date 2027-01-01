import { describe, expect, it, vi } from 'vitest';
import { type Bot, createBot } from '../bot/define-bot';
import { fakeConversations } from '../conversations/testing/fake-store';
import type { ModelGateway } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { getChatConfig } from '../next/get-chat-config';
import { getEmbedConfig } from '../next/get-embed-config';
import { defineTheme } from '../theme/theme';
import { consoleBotView } from './admin-console';
import { type EmbedAssets, embedConfig } from './embed-page';
import { createRequestHandler } from './handler';
import { launcherLook, loaderWithLook } from './launcher';
import { publicConfig } from './public-config';

/** ADR-0041: a bot's looks on the server (task 0.9-r1a). */

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;

const assets: EmbedAssets = {
  loaderJs: 'console.log(JSON.parse(`__ASKDARE_LAUNCHERS__`))',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.1.js',
  widgetCssFile: 'widget.2.css',
  fontsCss: '',
  fontsCssFile: 'fonts.3.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.4.css',
};

const SHARED_CSS = '[data-ask-part="bubble"] { border-radius: 4px; }';
const BLDR_CSS = ':root { --ask-radius: 0px; } [data-ask-part="header"] { letter-spacing: 1px; }';

const lookingBot = (overrides: Partial<Parameters<typeof createBot>[0]> = {}): Bot =>
  createBot({
    id: 'demo',
    model: 'model-that-stays-on-the-server',
    instructions: 'Instructions that stay on the server.',
    security: { allowedOrigins: ['https://partner.example'] },
    widget: {
      theme: 'aura',
      css: SHARED_CSS,
      themes: {
        sage: 'sage',
        care: defineTheme({ extends: 'care', accent: '#4f46e5' }),
        bldr: { theme: { extends: 'halo', accent: '#ff5500' }, css: BLDR_CSS },
      },
    },
    ...overrides,
  });

const plainBot = createBot({
  id: 'plain',
  model: 'm',
  instructions: 'x',
  widget: { css: SHARED_CSS },
});

function handlerFor(bots: readonly Bot[], extra: { gallery?: boolean } = {}) {
  return createRequestHandler({
    openaiFiles: () => ({ deleteFiles: async () => {} }),
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => ({}) as ModelGateway,
    conversations: fakeConversations(),
    tokens: async () => {
      throw new Error('no tokens in these tests');
    },
    limits: createLimits({ store: memoryStore() }),
    clientIp: () => 'test',
    onError: () => {},
    ...extra,
  });
}

const definition = (themes: unknown) => ({
  id: 'demo',
  model: 'm',
  instructions: 'x',
  widget: { themes: themes as Record<string, 'sage'> },
});

describe('widget.themes in defineBot', () => {
  it('resolves each look with the bot color scheme, and its css or the bot one', () => {
    const bot = lookingBot({});
    expect(Object.keys(bot.widget.looks)).toEqual(['sage', 'care', 'bldr']);
    const { sage, care, bldr } = bot.widget.looks;
    expect(sage?.theme.preset).toBe('sage');
    expect(care?.theme.light.accent).toBe('#4f46e5');
    expect(bldr?.theme.preset).toBe('halo');
    expect(sage?.css).toBe(SHARED_CSS);
    // A look's own css replaces the bot's: no rules written for another look.
    expect(bldr?.css).toBe(BLDR_CSS);
    for (const look of Object.values(bot.widget.looks)) {
      expect(look.theme.colorScheme).toBe('auto');
    }
    const dark = createBot({
      ...definition({ sage: 'sage' }),
      widget: { colorScheme: 'dark', themes: { sage: 'sage' } },
    });
    expect(dark.widget.looks['sage']?.theme.colorScheme).toBe('dark');
  });

  it('gives a bot without themes no looks', () => {
    expect(plainBot.widget['looks']).toEqual({});
  });

  it('accepts names of a-z, 0-9 and -, up to 32 characters', () => {
    expect(() =>
      createBot(definition({ 'dark-mode-2': 'sage', ['a'.repeat(32)]: 'care' })),
    ).not.toThrow();
    for (const name of ['', 'Sage', 'sage_2', 'a b', '../x', 'é', 'a'.repeat(33), '"x"']) {
      expect(() => createBot(definition({ [name]: 'sage' })), name).toThrow(
        /widget\.themes\..* must be a name of 1 to 32 characters/,
      );
    }
  });

  it('reserves default for the bot own look', () => {
    expect(() => createBot(definition({ default: 'sage' }))).toThrow(
      /widget\.themes\.default default is the bot's own look/,
    );
  });

  it('takes at most 8 looks', () => {
    const looks = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`look-${index}`, 'sage']));
    expect(() => createBot(definition(looks(8)))).not.toThrow();
    expect(() => createBot(definition(looks(9)))).toThrow(/at most 8 looks/);
  });

  it('caps a look css at 50,000 characters and refuses unknown fields and presets', () => {
    expect(() =>
      createBot(definition({ big: { theme: 'sage', css: 'a'.repeat(50_000) } })),
    ).not.toThrow();
    expect(() =>
      createBot(definition({ big: { theme: 'sage', css: 'a'.repeat(50_001) } })),
    ).toThrow(/widget\.themes/);
    expect(() => createBot(definition({ x: { theme: 'sage', texts: {} } }))).toThrow();
    expect(() => createBot(definition({ x: 'nope' }))).toThrow();
    expect(() => createBot(definition({ x: { tokens: { orb: 'url(https://x)' } } }))).toThrow();
  });

  it('warns about contrast in a customized look, in development', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createBot(definition({ pale: { extends: 'aura', accent: '#fafafa' } }));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Bot "demo" look "pale":'));
      warn.mockClear();
      createBot(definition({ sage: 'sage' }));
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the configuration lists every look', () => {
  it('is absent for a bot with one look, so its configuration is the same as before', () => {
    expect(embedConfig(plainBot, '/api/chat')).not.toHaveProperty('themes');
    expect(getChatConfig({ bots: [plainBot], bot: 'plain' })).not.toHaveProperty('themes');
    expect(publicConfig(plainBot, '/api/chat').widget).not.toHaveProperty('looks');
  });

  it('carries each look preset, variants and stylesheet for the iframe', () => {
    const bot = lookingBot();
    const themes = embedConfig(bot, '/api/chat').themes ?? {};
    expect(Object.keys(themes)).toEqual(['default', 'sage', 'care', 'bldr']);
    expect(themes['default']?.href).toMatch(/^\/api\/chat\/theme\/demo\.css\?v=[0-9a-f]{8}$/);
    expect(themes['bldr']).toMatchObject({
      preset: 'halo',
      variants: bot.widget.looks['bldr']?.theme.variants,
    });
    expect(themes['bldr']?.href).toMatch(
      /^\/api\/chat\/theme\/demo\.css\?theme=bldr&v=[0-9a-f]{8}$/,
    );
  });

  it('carries the inline stylesheets in getChatConfig and getEmbedConfig', () => {
    const bot = lookingBot();
    for (const config of [
      getChatConfig({ bots: [bot], bot: 'demo' }),
      getEmbedConfig({ bots: [bot], bot: 'demo', searchParams: new URLSearchParams() }),
    ]) {
      expect(config.themes?.['sage']?.href).toMatch(
        /^\/api\/chat\/theme\/demo\.css\?scope=inline&theme=sage&v=[0-9a-f]{8}$/,
      );
      expect(config.themes?.['default']?.href).toBe(config.styles?.theme);
    }
  });

  it('holds no secrets, CSS or tokens in themes (ADR-0008)', () => {
    const bot = lookingBot();
    for (const config of [
      embedConfig(bot, '/api/chat'),
      getChatConfig({ bots: [bot], bot: 'demo' }),
      publicConfig(bot, '/api/chat'),
    ]) {
      const json = JSON.stringify(config);
      expect(json).not.toContain('stays on the server');
      expect(json).not.toContain('stays-on-the-server');
      // CSS and tokens travel as stylesheets.
      expect(json).not.toContain('letter-spacing');
      expect(json).not.toContain('border-radius');
      expect(json).not.toContain('#4f46e5');
      expect(json).not.toContain('looks');
    }
  });
});

describe('GET /theme/<bot>.css?theme=', () => {
  const bot = lookingBot();
  const handler = handlerFor([bot, plainBot]);
  const get = (path: string) => handler(new Request(`${BASE}${path}`));

  it("serves each look's stylesheet for the iframe, with its own CSS", async () => {
    const href = embedConfig(bot, '/api/chat').themes?.['bldr']?.href ?? '';
    const response = await get(href.replace('/api/chat', ''));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('immutable');
    const css = await response.text();
    expect(css).toContain(`--ask-color-accent:#ff5500`);
    expect(css).toContain(':root[data-ask-scheme="dark"]{');
    expect(css).toContain(BLDR_CSS);
    expect(css).not.toContain(SHARED_CSS);
  });

  it('keys every look inside a page, the default one included', async () => {
    const bldr = await (await get('/theme/demo.css?scope=inline&theme=bldr')).text();
    const root = '[data-askdare-root][data-ask-bot="demo"][data-ask-theme="bldr"]';
    expect(bldr).toContain(`${root}{--ask-color-accent:#ff5500`);
    expect(bldr).toContain(`@scope (${root}){`);
    expect(bldr).toContain('letter-spacing');
    const own = await (await get('/theme/demo.css?scope=inline')).text();
    expect(own).toContain('[data-askdare-root][data-ask-bot="demo"][data-ask-theme="default"]{');
    expect(own).toContain(
      '@scope ([data-askdare-root][data-ask-bot="demo"][data-ask-theme="default"])',
    );
    expect(await (await get('/theme/demo.css?scope=inline&theme=default')).text()).toBe(own);
  });

  it('keeps the selectors of a bot with one look', async () => {
    const css = await (await get('/theme/plain.css?scope=inline')).text();
    expect(css).not.toContain('data-ask-theme');
    expect(css).toContain('@scope ([data-askdare-root][data-ask-bot="plain"])');
  });

  it('hashes each look and scope apart, and caches a stale hash for 60 seconds', async () => {
    const iframe = embedConfig(bot, '/api/chat').themes ?? {};
    const inline = getChatConfig({ bots: [bot], bot: 'demo' }).themes ?? {};
    const hashes = [...Object.values(iframe), ...Object.values(inline)].map((look) =>
      new URL(look.href, APP).searchParams.get('v'),
    );
    expect(new Set(hashes).size).toBe(8);
    const stale = await get('/theme/demo.css?theme=sage&v=00000000');
    expect(stale.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('answers 404 for a look the bot does not list, in both scopes', async () => {
    for (const path of [
      '/theme/demo.css?theme=nope',
      '/theme/demo.css?scope=inline&theme=nope',
      '/theme/demo.css?theme=constructor',
      '/theme/demo.css?theme=__proto__',
      '/theme/plain.css?theme=sage',
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });
});

describe('GET /embed/<bot>?theme=&scheme=', () => {
  const bot = lookingBot();
  const handler = handlerFor([bot]);
  const page = async (search: string) =>
    (await handler(new Request(`${BASE}/embed/demo${search}`))).text();
  const config = (html: string) =>
    JSON.parse(/id="askdare-config">(.*?)<\/script>/.exec(html)?.[1] ?? '{}') as ReturnType<
      typeof embedConfig
    >;

  it('renders the look asked for, linking its stylesheet', async () => {
    const html = await page('?theme=sage&scheme=dark');
    expect(html).toContain('data-ask-preset="sage"');
    expect(html).toContain('data-ask-scheme="dark"');
    const href = embedConfig(bot, '/api/chat').themes?.['sage']?.href ?? '';
    expect(html).toContain(`href="${href.replaceAll('&', '&amp;')}"`);
    expect(config(html).widget.preset).toBe('sage');
    expect(config(html).widget.colorScheme).toBe('dark');
    expect(Object.keys(config(html).themes ?? {})).toEqual(['default', 'sage', 'care', 'bldr']);
  });

  it('shows the default look for an unknown name and ignores an unknown scheme', async () => {
    const html = await page('?theme=%22%3E%3Cscript%3E&scheme=sepia');
    expect(html).toContain('data-ask-preset="aura"');
    expect(html).toContain('data-ask-scheme="auto"');
    expect(html).not.toContain('<script>"');
    expect(html).toContain(`href="${embedConfig(bot, '/api/chat').themes?.['default']?.href}"`);
  });

  it('keeps preset for the gallery only', async () => {
    expect(await page('?preset=care')).toContain('data-ask-preset="aura"');
    const gallery = handlerFor([bot], { gallery: true });
    const html = await (
      await gallery(new Request(`${BASE}/embed/demo?gallery=welcome&preset=care&theme=sage`))
    ).text();
    expect(html).toContain('data-ask-preset="care"');
  });

  it("forwards the look and the scheme to the bot's own page, only as the bot lists them", async () => {
    const own = handlerFor([lookingBot({ embedPath: '/askdare/demo' })]);
    const location = async (search: string) =>
      (await own(new Request(`${BASE}/embed/demo${search}`))).headers.get('location');
    expect(await location('?mode=inline&theme=bldr&scheme=light')).toBe(
      '/askdare/demo?mode=inline&theme=bldr&scheme=light',
    );
    expect(await location('?theme=nope&scheme=sepia')).toBe('/askdare/demo');
    expect(await location('?theme=default&scheme=dark')).toBe('/askdare/demo?scheme=dark');
  });
});

describe("the launcher's looks", () => {
  it('lists every other look, without texts', () => {
    const bot = lookingBot();
    const look = launcherLook(bot);
    expect(Object.keys(look.looks ?? {})).toEqual(['sage', 'care', 'bldr']);
    const bldr = bot.widget.looks['bldr']?.theme;
    expect(look.looks?.['bldr']).toEqual({
      style: bldr?.variants.launcher,
      accent: '#ff5500',
      onAccent: bldr?.light.onAccent,
      orb: bldr?.light.orb,
      light: bldr?.light.background,
      dark: bldr?.dark.background,
      text: bldr?.light.text,
      textDark: bldr?.dark.text,
      radius: bldr?.light.radius,
    });
  });

  it('is absent for a bot with one look', () => {
    expect(launcherLook(plainBot)).not.toHaveProperty('looks');
  });

  it('costs about 66 bytes per look in the served loader, gzipped', async () => {
    const { gzipSync } = await import('node:zlib');
    const size = (bot: Bot) => gzipSync(loaderWithLook(assets.loaderJs, bot)).length;
    const five = lookingBot({
      widget: {
        theme: 'aura',
        themes: {
          sage: 'sage',
          care: 'care',
          halo: 'halo',
          bldr: { extends: 'halo', accent: '#ff5500' },
        },
      },
    });
    const one = lookingBot({ widget: { theme: 'aura' } });
    expect(size(five) - size(one)).toBeLessThan(5 * 100);
  });
});

describe('the console', () => {
  it("lists a bot's look names beside its color scheme", () => {
    const widget = (view: Record<string, unknown>) => view['widget'] as Record<string, unknown>;
    expect(widget(consoleBotView(lookingBot()))['looks']).toEqual(['sage', 'care', 'bldr']);
    expect(widget(consoleBotView(plainBot))['looks']).toEqual([]);
  });
});
