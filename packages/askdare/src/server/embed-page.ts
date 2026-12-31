import { type Bot, type BotLook, DEFAULT_LOOK_NAME, languageTexts } from '../bot/define-bot';
import type { ChatConfig, ChatLook, ChatWidget } from '../chat/config';
import { textLocale } from '../i18n/texts';
import { CHALLENGE_ORIGINS } from '../security/human-verifier';

const uiLanguage = (locale: string): string =>
  locale.toLowerCase().split('-')[0] === textLocale(locale) ? locale : textLocale(locale);

import {
  inlineCustomCss,
  inlineThemeStylesheet,
  themeAttributes,
  themeStylesheet,
} from '../theme/css';
import type { ResolvedTheme } from '../theme/theme';
import { publicConfig } from './public-config';

/** Built iframe app and loader, inlined into the package at build time (no runtime file reads). */
export interface EmbedAssets {
  readonly loaderJs: string;
  readonly widgetJs: string;
  readonly widgetCss: string;
  /** Content-hashed file names, served with immutable caching. */
  readonly widgetJsFile: string;
  readonly widgetCssFile: string;
  /** `@font-face` rules of the presets; browsers fetch only the fonts in use. */
  readonly fontsCss: string;
  readonly fontsCssFile: string;
  /** Base64 woff2 files by published name. */
  readonly fontFiles: Readonly<Record<string, string>>;
  /** The default look alone, for a chat inside a page (ADR-0011). */
  readonly skinCss: string;
  readonly skinCssFile: string;
}

/** States the gallery can render without a model, for design review and visual tests. */
export const GALLERY_STATES = [
  'welcome',
  'conversation',
  'streaming',
  'attachments',
  'error',
  'listening',
  'feedback',
  'replies',
  'replies-composer',
  'handoff',
  'form',
  'form-errors',
  'approval',
  'approval-answered',
  'live-waiting',
  'live',
  'live-ended',
  'times',
  'live-missed-form',
  'live-missed-message',
  'handoff-message',
  'handoff-message-link',
  'handoff-form-message',
  'handoff-link',
  'handoff-hidden',
] as const;
export type GalleryState = (typeof GALLERY_STATES)[number];

/** The widget settings the iframe app needs; colors arrive as the theme stylesheet. */
export type EmbedWidget = ChatWidget;

/** Public configuration handed to the iframe app. Must never contain secrets. */
export interface EmbedConfig extends ChatConfig {
  readonly allowedOrigins: readonly string[];
  /** Only in gallery mode: render this state from fixtures instead of talking to the server. */
  readonly gallery?: GalleryState;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** JSON that is safe inside a `<script type="application/json">` element. */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll(' ', '\\u2028')
    .replaceAll(' ', '\\u2029');
}

export interface EmbedView {
  /** The language this visitor sees: the configured one, or for `auto` their page's or browser's. */
  readonly locale: string;
  readonly theme: ResolvedTheme;
  /** Theme stylesheet URL, content-hashed. */
  readonly themeHref: string;
  readonly gallery?: GalleryState | undefined;
  /** Whether answers get rating buttons; see `EmbedConfig.feedback`. */
  readonly feedback?: boolean | undefined;
}

export function embedConfig(bot: Bot, basePath: string, view?: EmbedView): EmbedConfig {
  const themes = lookConfigs(bot, basePath, 'iframe');
  return {
    ...publicConfig(bot, basePath, {
      locale: view?.locale,
      theme: view?.theme,
      // The iframe is served by the route, which knows whether it takes ratings.
      feedback: view?.feedback ?? false,
    }),
    ...(themes ? { themes } : {}),
    allowedOrigins: bot.security.allowedOrigins,
    ...(view?.gallery ? { gallery: view.gallery } : {}),
  };
}

/** Who may frame the chat's page: the app itself and the bot's allowlist (ADR-0005). */
export function frameAncestors(bot: Bot): string {
  return `frame-ancestors ${["'self'", ...bot.security.allowedOrigins].join(' ')}`;
}

/** No camera or location, and the microphone only for a bot with voice input (ADR-0005). */
export function embedPermissionsPolicy(bot: Bot): string {
  return `camera=(), geolocation=(), microphone=${bot.voice ? '(self)' : '()'}`;
}

/**
 * Content Security Policy for the iframe document: same-origin resources only, no inline script,
 * and `frame-ancestors` limited to the app itself plus the bot's allowlist (ADR-0005). A bot with
 * a human check also allows its provider's script and frame, and only that (ADR-0019). A bot that
 * shows who writes in a live chat (`handoff.live.names`) also allows the pictures of the live
 * channel's `avatarOrigins`, and only those (ADR-0044). `names` is the bot's effective value: the
 * console may change it (ADR-0057).
 */
export function embedContentSecurityPolicy(
  bot: Bot,
  avatarOrigins: readonly string[] = [],
  names: boolean = bot.handoff?.live?.names === true,
): string {
  const verifier = bot.security.humanVerifier;
  const challenge = verifier ? CHALLENGE_ORIGINS[verifier.challenge.provider] : undefined;
  return [
    "default-src 'none'",
    challenge ? `script-src 'self' ${challenge}` : "script-src 'self'",
    ...(challenge ? [`frame-src ${challenge}`] : []),
    "style-src 'self'",
    "connect-src 'self'",
    // blob: previews the visitor's own files before they are sent.
    ["img-src 'self' data: blob:", ...(names && bot.handoff?.live ? avatarOrigins : [])].join(' '),
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    frameAncestors(bot),
  ].join('; ');
}

/** Stylesheet and content hash of a theme plus a bot's own CSS, cached per distinct pair. */
const stylesheets = new WeakMap<ResolvedTheme, Map<string, { css: string; hash: string }>>();

/**
 * With `inlineFor`, a bot id: for that bot's chat inside a page, scoped to it (ADR-0011). With
 * `look` too, scoped to that look's root, for a bot with several looks (ADR-0041).
 */
export function themeAsset(
  theme: ResolvedTheme,
  custom = '',
  inlineFor?: string,
  look?: string,
): { css: string; hash: string } {
  let byCustom = stylesheets.get(theme);
  if (!byCustom) {
    byCustom = new Map();
    stylesheets.set(theme, byCustom);
  }
  const key = `${inlineFor ?? ''}\n${look ?? ''}\n${custom}`;
  let asset = byCustom.get(key);
  if (!asset) {
    const [rules, own] =
      inlineFor === undefined
        ? [themeStylesheet(theme), custom]
        : [inlineThemeStylesheet(theme, inlineFor, look), inlineCustomCss(custom, inlineFor, look)];
    // The bot's CSS comes after the theme and outside the library's layer, so it wins.
    const css = own ? `${rules}\n${own}` : rules;
    // FNV-1a: only a cache key for the URL, not a security boundary.
    let value = 0x811c9dc5;
    for (let index = 0; index < css.length; index += 1) {
      value = Math.imul(value ^ css.charCodeAt(index), 0x01000193) >>> 0;
    }
    asset = { css, hash: value.toString(16).padStart(8, '0') };
    byCustom.set(key, asset);
  }
  return asset;
}

/** Whether a bot lists looks besides its own. */
export const hasLooks = (bot: Bot): boolean => Object.keys(bot.widget.looks).length > 0;

/** A look of the bot by name, `default` for its own; undefined for a name it doesn't list. */
export function lookOf(bot: Bot, name: string): BotLook | undefined {
  if (name === DEFAULT_LOOK_NAME) return { theme: bot.widget.theme, css: bot.widget.css };
  return Object.hasOwn(bot.widget.looks, name) ? bot.widget.looks[name] : undefined;
}

/**
 * A look's stylesheet for one scope. Inside a page, a bot with several looks keys every look's
 * rules by its name, its own included, so React's hoisted stylesheets don't override each other.
 */
export function lookAsset(
  bot: Bot,
  name: string,
  look: BotLook,
  scope: 'iframe' | 'inline',
): { css: string; hash: string } {
  return scope === 'iframe'
    ? themeAsset(look.theme, look.css)
    : themeAsset(look.theme, look.css, bot.id, hasLooks(bot) ? name : undefined);
}

/** The stylesheet's URL for a look and a scope, with its content hash. */
export function lookHref(
  bot: Bot,
  basePath: string,
  name: string,
  look: BotLook,
  scope: 'iframe' | 'inline',
): string {
  const params = new URLSearchParams();
  if (scope === 'inline') params.set('scope', 'inline');
  if (name !== DEFAULT_LOOK_NAME) params.set('theme', name);
  params.set('v', lookAsset(bot, name, look, scope).hash);
  return `${basePath}/theme/${bot.id}.css?${params}`;
}

/** Every look of a bot with several, for its configuration; undefined for a bot with one. */
export function lookConfigs(
  bot: Bot,
  basePath: string,
  scope: 'iframe' | 'inline',
): Record<string, ChatLook> | undefined {
  if (!hasLooks(bot)) return undefined;
  const names = [DEFAULT_LOOK_NAME, ...Object.keys(bot.widget.looks)];
  return Object.fromEntries(
    names.flatMap((name) => {
      const look = lookOf(bot, name);
      if (!look) return [];
      const { preset, variants } = look.theme;
      return [[name, { preset, variants, href: lookHref(bot, basePath, name, look, scope) }]];
    }),
  );
}

/**
 * The language the chat's interface is written in, for its document's `lang`: the visitor's
 * when the operator wrote texts for it (or for every language of a fixed locale), else the
 * dictionary's, which is English for a language without one.
 */
export function documentLanguage(bot: Bot, locale: string): string {
  const translated =
    languageTexts(bot.widget, locale) !== undefined ||
    (bot.widget.locale !== 'auto' && Object.keys(bot.widget.texts).length > 0);
  return translated ? locale : uiLanguage(locale);
}

export function renderEmbedPage(
  bot: Bot,
  basePath: string,
  assets: EmbedAssets,
  view: EmbedView,
): string {
  const config = embedConfig(bot, basePath, view);
  const lang = documentLanguage(bot, config.widget.locale);
  const attributes = Object.entries(themeAttributes(view.theme))
    .map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
    .join('');
  return [
    '<!doctype html>',
    // The language the interface is written in: English for a locale without a dictionary or
    // a translation of the operator's.
    // The theme root (ADR-0011) with the default look: the skin scopes every rule to [data-ask-skin].
    `<html lang="${escapeHtml(lang)}" data-askdare-root data-ask-skin${attributes}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(config.widget.title)}</title>`,
    `<link rel="stylesheet" href="${basePath}/assets/${assets.fontsCssFile}">`,
    `<link rel="stylesheet" href="${basePath}/assets/${assets.widgetCssFile}">`,
    `<link rel="stylesheet" href="${escapeHtml(view.themeHref)}">`,
    '</head>',
    '<body>',
    '<div id="askdare-root"></div>',
    `<script type="application/json" id="askdare-config">${scriptSafeJson(config)}</script>`,
    `<script type="module" src="${basePath}/assets/${assets.widgetJsFile}"></script>`,
    '</body>',
    '</html>',
  ].join('\n');
}
