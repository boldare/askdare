import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBot } from '../bot/define-bot';
import { defineTool } from '../tools/define-tool';
import {
  type EmbedAssets,
  embedConfig,
  embedContentSecurityPolicy,
  renderEmbedPage,
} from './embed-page';

describe('embedConfig', () => {
  it('sends the browser only the public part of a bot (ADR-0008)', () => {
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
      widget: { greeting: 'Public greeting' },
    });

    const json = JSON.stringify(embedConfig(bot, '/api/chat'));

    expect(json).toContain('Public greeting');
    expect(json).not.toContain('stays on the server');
    expect(json).not.toContain('stays_on_the_server');
    expect(json).not.toContain('stays-on-the-server');
  });
});

describe('renderEmbedPage', () => {
  const assets: EmbedAssets = {
    loaderJs: '',
    widgetJs: '',
    widgetCss: '',
    widgetJsFile: 'widget.js',
    widgetCssFile: 'widget.css',
    fontsCss: '',
    fontsCssFile: 'fonts.css',
    fontFiles: {},
    skinCss: '[data-ask-part="panel"]{display:flex}',
    skinCssFile: 'skin.333.css',
  };
  const page = (
    widget: NonNullable<Parameters<typeof createBot>[0]['widget']>,
    visitor = 'en',
  ): string => {
    const bot = createBot({ id: 'support', model: 'm', instructions: 'x', widget });
    const locale = bot.widget.locale === 'auto' ? visitor : bot.widget.locale;
    return renderEmbedPage(bot, '/api/chat', assets, {
      locale,
      theme: bot.widget.theme,
      themeHref: '/api/chat/theme/support.css',
    });
  };

  it('marks a translation into a language without a dictionary with its own lang', () => {
    expect(page({ locale: 'nl', texts: { 'header.title': 'Assistent' } })).toContain('lang="nl"');
    // Untranslated, the interface is English, and says so.
    expect(page({ locale: 'nl' })).toContain('lang="en"');
    expect(page({ locale: 'pl-PL' })).toContain('lang="pl-PL"');
    expect(page({ locale: 'nl', texts: { nl: { 'header.title': 'Assistent' } } })).toContain(
      'lang="nl"',
    );
    // With auto, a visitor whose language has a set gets it, and its lang.
    const auto = { locale: 'auto', texts: { nl: { 'header.title': 'Assistent' } } } as const;
    expect(page(auto, 'nl-BE')).toContain('lang="nl-BE"');
    expect(page(auto, 'sv')).toContain('lang="en"');
    // A set for another language doesn't translate this one.
    expect(page({ locale: 'nl', texts: { pl: { 'header.title': 'Asystent' } } })).toContain(
      'lang="en"',
    );
  });
});

describe('embedContentSecurityPolicy, with names the console may change (ADR-0057)', () => {
  const origins = ['https://avatars.example.com'];
  const imgSrc = (policy: string) => policy.split('; ').find((part) => part.startsWith('img-src'));
  const withNames = (names: boolean) =>
    createBot({ id: 'support', model: 'm', instructions: 'Help.', handoff: { live: { names } } });

  it("follows the bot's names without a value, and the effective value with one", () => {
    expect(imgSrc(embedContentSecurityPolicy(withNames(true), origins))).toBe(
      "img-src 'self' data: blob: https://avatars.example.com",
    );
    expect(imgSrc(embedContentSecurityPolicy(withNames(false), origins))).toBe(
      "img-src 'self' data: blob:",
    );
    expect(imgSrc(embedContentSecurityPolicy(withNames(false), origins, true))).toBe(
      "img-src 'self' data: blob: https://avatars.example.com",
    );
    expect(imgSrc(embedContentSecurityPolicy(withNames(true), origins, false))).toBe(
      "img-src 'self' data: blob:",
    );
  });

  it('allows no picture for a bot without live chat, whatever the value', () => {
    const plain = createBot({ id: 'docs', model: 'm', instructions: 'Read.' });
    expect(imgSrc(embedContentSecurityPolicy(plain, origins, true))).toBe(
      "img-src 'self' data: blob:",
    );
  });
});
