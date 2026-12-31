import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { defineForm } from '../forms/define-form';
import { getChatConfig } from '../next/get-chat-config';
import { defineTool } from '../tools/define-tool';
import { themeAsset } from './embed-page';
import { publicConfig } from './public-config';

const bot = createBot({
  id: 'support',
  model: 'model-that-stays-on-the-server',
  instructions: 'Instructions that stay on the server.',
  tools: [
    defineTool({
      name: 'tool_that_stays_on_the_server',
      description: 'A description that stays on the server.',
      input: z.object({}),
      execute: () => 1,
    }),
  ],
  knowledge: { vectorStoreId: 'vs_store_that_stays_on_the_server' },
  voice: { model: 'transcriber-that-stays-on-the-server' },
  security: { allowedOrigins: ['https://partner.example'] },
  widget: {
    locale: 'auto',
    greeting: 'Public greeting',
    replies: 'suggest',
    css: ':root { --ask-color-accent: #0f766e; } [data-ask-part="bubble"] { border-radius: 6px; }',
  },
});

describe('publicConfig', () => {
  it('holds only the public part of a bot (ADR-0008)', () => {
    for (const config of [
      publicConfig(bot, '/api/chat'),
      getChatConfig({ bots: [bot], bot: 'support' }),
    ]) {
      const json = JSON.stringify(config);
      expect(json).toContain('Public greeting');
      expect(json).not.toContain('stays on the server');
      expect(json).not.toContain('stays_on_the_server');
      expect(json).not.toContain('stays-on-the-server');
      // The bot's own CSS travels as a stylesheet, and its allowlist is the iframe's business.
      expect(json).not.toContain('0f766e');
      expect(json).not.toContain('partner.example');
      // Options arrive as events; the browser doesn't need to know where they come from.
      expect(json).not.toContain('"suggest"');
    }
  });

  it("says only whether the handoff button shows, never the rest of the bot's handoff", () => {
    const base = { id: 'h', model: 'm', instructions: 'x' } as const;
    expect(publicConfig(bot, '/api/chat')).not.toHaveProperty('handoff');
    const contact = defineForm({
      name: 'handoff_contact_form',
      model: false,
      title: 'Contact',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const helped = publicConfig(
      createBot({
        ...base,
        forms: [contact],
        handoff: {
          form: 'handoff_contact_form',
          available: () => true,
          content: 'transcript',
          limits: { perConversation: 7, perVisitorPerDay: 8, perBotPerDay: 987 },
        },
      }),
      '/api/chat',
    );
    // A flag, not an object: the form, limits, content and availability stay on the server.
    expect(helped.handoff).toBe(true);
    const { forms, ...rest } = helped;
    const json = JSON.stringify(rest);
    expect(json).not.toMatch(
      /handoff_contact_form|"transcript"|987|perConversation|"available"|"limits"/,
    );
    // The form itself is public like every form (ADR-0031); only `forms` names it.
    expect(forms?.map((form) => form.name)).toEqual(['handoff_contact_form']);
    // Transports belong to createChatHandler, which publicConfig never sees.
    const modelOnly = createBot({ ...base, handoff: { button: false } });
    expect(publicConfig(modelOnly, '/api/chat')).not.toHaveProperty('handoff');
    expect(getChatConfig({ bots: [modelOnly], bot: 'h' })).not.toHaveProperty('handoff');
  });

  it('says whether a bot with handoff.unavailable hides its button, and nothing else of it', () => {
    const base = { id: 'u', model: 'm', instructions: 'x' } as const;
    const leave = defineForm({
      name: 'leave_message_form',
      model: false,
      title: 'Leave a message',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const away = (handoff: Record<string, unknown>) =>
      createBot({ ...base, forms: [leave], handoff: { available: () => false, ...handoff } });
    const words = {
      form: 'leave_message_form',
      message: 'We are back on Monday at 9:00.',
      link: { url: 'https://example.com/book', label: 'Book a call' },
    };
    const hasFunction = (value: unknown): boolean =>
      typeof value === 'function' ||
      (typeof value === 'object' && value !== null && Object.values(value).some(hasFunction));
    for (const [hide, hidesButton] of [
      [true, true],
      ['button', true],
      [false, false],
      [undefined, false],
    ] as const) {
      const bot = away({ unavailable: { ...words, ...(hide === undefined ? {} : { hide }) } });
      for (const config of [
        publicConfig(bot, '/api/chat'),
        getChatConfig({ bots: [bot], bot: 'u' }),
      ]) {
        expect(config.handoff).toBe(true);
        expect(config.handoffUnavailable).toEqual({ hidesButton });
        // The form is public like every form (ADR-0031), but nothing says it takes the messages.
        const { forms, ...rest } = config;
        expect(JSON.stringify(rest)).not.toMatch(
          /leave_message_form|Monday|example\.com\/book|Book a call|"available"|"offered"|"hide"/,
        );
      }
    }
    const functions = away({
      unavailable: { hide: true, message: () => 'From a function', link: () => undefined },
    });
    expect(publicConfig(functions, '/api/chat').handoffUnavailable).toEqual({ hidesButton: true });
    expect(hasFunction(publicConfig(functions, '/api/chat'))).toBe(false);
    // Without `unavailable`, or without the button, nothing at all.
    expect(publicConfig(away({}), '/api/chat')).not.toHaveProperty('handoffUnavailable');
    const hidden = publicConfig(away({ button: false, unavailable: { hide: true } }), '/api/chat');
    expect(hidden).not.toHaveProperty('handoff');
    expect(hidden).not.toHaveProperty('handoffUnavailable');
  });

  it('adds afterMissed for a bot with the option, also without the button (ADR-0056)', () => {
    const base = { id: 'u', model: 'm', instructions: 'x' } as const;
    const leave = defineForm({
      name: 'leave_message_form',
      model: false,
      title: 'Leave a message',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const missed = (handoff: Record<string, unknown>, unavailable: Record<string, unknown> = {}) =>
      createBot({
        ...base,
        forms: [leave],
        handoff: {
          available: () => false,
          live: true,
          ...handoff,
          unavailable: {
            form: 'leave_message_form',
            message: 'We are back on Monday at 9:00.',
            link: { url: 'https://example.com/book', label: 'Book a call' },
            afterMissed: true,
            ...unavailable,
          },
        },
      });
    for (const [bot, expected] of [
      [missed({}), { hidesButton: false, afterMissed: true }],
      [missed({}, { hide: true }), { hidesButton: true, afterMissed: true }],
      [missed({ button: false }), { hidesButton: false, afterMissed: true }],
      [missed({ button: false }, { hide: 'button' }), { hidesButton: true, afterMissed: true }],
    ] as const) {
      for (const config of [
        publicConfig(bot, '/api/chat'),
        getChatConfig({ bots: [bot], bot: 'u' }),
      ]) {
        expect(config.handoffUnavailable).toEqual(expected);
        expect(config.handoff).toBe(bot.handoff?.button ? true : undefined);
        const { forms: _forms, ...rest } = config;
        expect(JSON.stringify(rest)).not.toMatch(
          /leave_message_form|Monday|example\.com\/book|Book a call|"available"|"offered"/,
        );
      }
    }
    // The same bot without the option: byte for byte what it was, with and without the button.
    const before = (handoff: Record<string, unknown>) =>
      JSON.stringify(publicConfig(missed(handoff, { afterMissed: false }), '/api/chat'));
    const unset = (handoff: Record<string, unknown>) =>
      JSON.stringify(publicConfig(missed(handoff, { afterMissed: undefined }), '/api/chat'));
    expect(before({})).toBe(unset({}));
    expect(before({})).toContain('"handoff":true,"handoffUnavailable":{"hidesButton":false}');
    expect(before({ button: false })).toBe(unset({ button: false }));
    expect(before({ button: false })).not.toContain('handoffUnavailable');
  });
});

describe('publicConfig with handoff.live.join (ADR-0055, decision 8)', () => {
  const base = { id: 'j', model: 'm', instructions: 'x' } as const;
  const joining = (join: unknown, widget: Record<string, unknown> = {}) =>
    createBot({
      ...base,
      handoff: { live: { join: join as boolean } },
      widget: { locale: 'auto', ...widget },
    });
  const SENTENCES = {
    en: 'People from our team can read this chat and join it.',
    cs: 'Lidé z našeho týmu mohou tento chat číst a připojit se k němu.',
    de: 'Personen aus unserem Team können diesen Chat lesen und ihm beitreten.',
    es: 'Las personas de nuestro equipo pueden leer este chat y unirse a él.',
    fr: 'Des personnes de notre équipe peuvent lire cette discussion et la rejoindre.',
    it: 'Le persone del nostro team possono leggere questa chat e parteciparvi.',
    pl: 'Osoby z naszego zespołu mogą czytać tę rozmowę i do niej dołączyć.',
  } as const;

  it('ends the AI notice with the sentence in all seven languages while the notice is on', () => {
    for (const [locale, sentence] of Object.entries(SENTENCES)) {
      const plain = publicConfig(joining(false), '/api/chat', { locale }).widget.texts;
      for (const bot of [
        joining(true),
        joining({ checkSeconds: false }),
        joining({ notice: true }),
      ]) {
        const texts = publicConfig(bot, '/api/chat', { locale }).widget.texts;
        expect(texts['disclosure.text'], locale).toBe(`${plain['disclosure.text']} ${sentence}`);
        expect(texts['handoff.joinNotice'], locale).toBe(sentence);
      }
    }
  });

  it('adds the sentence after the site’s own words, its own sentence included', () => {
    const texts = publicConfig(
      joining(true, {
        locale: 'en',
        texts: { 'disclosure.text': 'You talk to a bot.', 'handoff.joinNotice': 'We may join.' },
      }),
      '/api/chat',
    ).widget.texts;
    expect(texts['disclosure.text']).toBe('You talk to a bot. We may join.');
  });

  it('leaves the AI notice as it is with notice: false, and without join', () => {
    for (const locale of Object.keys(SENTENCES)) {
      const plain = publicConfig(createBot({ ...base, widget: { locale: 'auto' } }), '/api/chat', {
        locale,
      }).widget.texts['disclosure.text'];
      for (const bot of [joining({ notice: false }), joining(false), joining(undefined)]) {
        expect(publicConfig(bot, '/api/chat', { locale }).widget.texts['disclosure.text']).toBe(
          plain,
        );
      }
    }
  });

  it('says how often the chat looks for every bot with join, and nothing else of it', () => {
    for (const [join, expected] of [
      [true, { checkSeconds: 15 }],
      [{ checkSeconds: 5 }, { checkSeconds: 5 }],
      [{ checkSeconds: 60, notice: false }, { checkSeconds: 60 }],
      [{ checkSeconds: false }, {}],
      [{ checkSeconds: false, notice: false }, {}],
    ] as const) {
      const bot = joining(join);
      for (const config of [
        publicConfig(bot, '/api/chat'),
        getChatConfig({ bots: [bot], bot: 'j' }),
      ]) {
        expect(config.liveJoin, JSON.stringify(join)).toEqual(expected);
        expect(JSON.stringify(config)).not.toMatch(/"notice"|"join"/);
      }
    }
    for (const bot of [joining(false), joining(undefined), createBot(base)]) {
      expect(publicConfig(bot, '/api/chat')).not.toHaveProperty('liveJoin');
    }
  });
});

describe('getChatConfig', () => {
  it('points at the stylesheets the route serves', () => {
    const config = getChatConfig({ bots: [bot], bot: 'support', basePath: '/chat-api' });
    const { hash } = themeAsset(bot.widget.theme, bot.widget.css, bot.id);
    expect(config.basePath).toBe('/chat-api');
    expect(config.styles?.theme).toBe(`/chat-api/theme/support.css?scope=inline&v=${hash}`);
    expect(config.styles?.skin).toMatch(/^\/chat-api\/assets\/skin\.[0-9a-f]+\.css$/);
    expect(config.styles?.fonts).toMatch(/^\/chat-api\/assets\/fonts\.[0-9a-f]+\.css$/);
    expect(config.widget.colorScheme).toBe('auto');
  });

  it("uses the page's language for a bot set to auto, and a fixed locale otherwise", () => {
    expect(getChatConfig({ bots: [bot], bot: 'support' }).widget.locale).toBe('en');
    const polish = getChatConfig({ bots: [bot], bot: 'support', locale: 'pl-PL' });
    expect(polish.widget.locale).toBe('pl-PL');
    expect(polish.widget.texts['composer.send']).toBe('Wyślij');
    const fixed = createBot({ id: 'de', model: 'm', instructions: 'x', widget: { locale: 'de' } });
    expect(getChatConfig({ bots: [fixed], bot: 'de', locale: 'pl' }).widget.locale).toBe('de');
  });

  it('refuses an unknown bot and a basePath that is not a path', () => {
    expect(() => getChatConfig({ bots: [bot], bot: 'sales' })).toThrow(/no bot "sales"/);
    expect(() =>
      getChatConfig({ bots: [bot], bot: 'support', basePath: 'https://x.example' }),
    ).toThrow(/basePath/);
  });

  it("scopes the bot's theme and its own CSS to that bot's chat", () => {
    const own = [
      '@font-face { font-family: "Brand"; src: url("/fonts/brand.woff2"); }',
      ':root { --ask-color-accent: #0f766e; }',
      'body { background: red; }',
      '@media (max-width: 600px) { [data-ask-part="bubble"] { border-radius: 6px; } }',
      '[data-ask-part="title"]::after { content: "}"; }',
    ].join('\n');
    const { css } = themeAsset(bot.widget.theme, own, 'support');
    const root = '[data-askdare-root][data-ask-bot="support"]';
    expect(css).toContain(`${root}{--ask-color-accent:`);
    expect(css).toContain(`${root}[data-ask-scheme="dark"]{`);
    // Fonts are global by nature; everything else lives inside the bot's scope.
    const [before, scoped] = css.split(`@scope (${root}){`);
    expect(before).toContain('@font-face');
    expect(scoped).toContain(':scope { --ask-color-accent: #0f766e; }');
    expect(scoped).toContain('body { background: red; }');
    expect(scoped).toContain('@media (max-width: 600px)');
    expect(scoped).toContain('content: "}"');
    expect(css).not.toContain(':root');
    // Another bot gets its own stylesheet and hash.
    expect(themeAsset(bot.widget.theme, own, 'sales').hash).not.toBe(
      themeAsset(bot.widget.theme, own, 'support').hash,
    );
  });

  it('gives each language its own texts, and keeps the sets out of the config', () => {
    const multi = createBot({
      id: 'multi',
      model: 'm',
      instructions: 'x',
      widget: {
        locale: 'auto',
        texts: {
          en: { 'welcome.greeting': 'Hello' },
          pl: { 'welcome.greeting': 'Dzień dobry' },
        },
      },
    });
    const polish = publicConfig(multi, '/api/chat', { locale: 'pl-PL' });
    expect(polish.widget.greeting).toBe('Dzień dobry');
    expect(polish.widget.texts['welcome.greeting']).toBe('Dzień dobry');
    expect(polish.widget.texts['composer.send']).toBe('Wyślij');
    expect(publicConfig(multi, '/api/chat', { locale: 'sv' }).widget.greeting).toBe('Hello');
    expect(publicConfig(multi, '/api/chat').widget.greeting).toBe('Hello');
    expect(JSON.stringify(polish)).not.toContain('textsByLocale');
    expect(JSON.stringify(polish)).not.toContain('Hello');
  });

  it('carries widget.times with every option set (ADR-0058)', () => {
    const base = { id: 't', model: 'm', instructions: 'x' } as const;
    const DEFAULTS = {
      show: 'live',
      messages: 'group',
      days: true,
      groupMinutes: 5,
      clock: 'auto',
    };
    const timed = createBot({ ...base, widget: { times: { messages: 'each', clock: '24h' } } });
    for (const config of [
      publicConfig(timed, '/api/chat'),
      getChatConfig({ bots: [timed], bot: 't' }),
    ]) {
      expect(config.widget.times).toEqual({ ...DEFAULTS, messages: 'each', clock: '24h' });
    }
    expect(publicConfig(createBot(base), '/api/chat').widget.times).toEqual(DEFAULTS);
    expect(
      publicConfig(createBot({ ...base, widget: { times: true } }), '/api/chat').widget.times,
    ).toEqual({ ...DEFAULTS, show: 'all' });
    // The five options and nothing else of the bot's widget comes with them.
    const { widget } = publicConfig(timed, '/api/chat');
    expect(Object.keys(widget.times ?? {}).sort()).toEqual([
      'clock',
      'days',
      'groupMinutes',
      'messages',
      'show',
    ]);
    expect(Object.keys(widget).sort()).toEqual([
      'avatar',
      'colorScheme',
      'disclosure',
      'greeting',
      'launcherGreeting',
      'launcherLabel',
      'locale',
      'placeholder',
      'preset',
      'starters',
      'subtitle',
      'texts',
      'times',
      'title',
      'variants',
    ]);
  });
});
