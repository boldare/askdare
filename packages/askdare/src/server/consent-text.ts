import { type Bot, widgetTexts } from '../bot/define-bot';
import { canonicalLocale, formatText, textsFor } from '../i18n/texts';
import { sha256Hex } from './consent-hash';

/** The built-in texts' version, raised only when their meaning changes (ADR-0050, decision 6). */
const BUILT_IN_VERSION = 'askdare-1';

/**
 * The version a visitor agrees to: the site's own, else the built-in texts'. With a `controller`,
 * the built-in one ends in a short hash of the name, so a new controller asks everyone again.
 */
export function consentVersion(bot: Pick<Bot, 'consent'>): string {
  const consent = bot.consent;
  if (consent?.version !== undefined) return consent.version;
  return consent?.controller === undefined
    ? BUILT_IN_VERSION
    : `${BUILT_IN_VERSION}-${sha256Hex(consent.controller).slice(0, 8)}`;
}

/**
 * The language of a session's consent text, by `/config`'s rule: the bot's fixed `widget.locale`,
 * or for `auto` the canonical form of the chat's tag, else English.
 */
export function consentLocale(bot: Pick<Bot, 'widget'>, tag: string | undefined): string {
  if (bot.widget.locale !== 'auto') return bot.widget.locale;
  return (tag === undefined ? undefined : canonicalLocale(tag)) ?? 'en';
}

/** The consent question as the chat shows it in one language (ADR-0050, decision 3). */
export interface ConsentText {
  readonly title: string;
  /** With `{controller}` filled in. */
  readonly text: string;
  readonly accept: string;
  readonly decline: string;
  /** The controller as the text names it: the setting's, else the language's `consent.operator`. */
  readonly controller: string;
  /** The privacy link, or `''` without one. */
  readonly privacyUrl: string;
}

/** What the chat shows for the bot's consent in `locale`, with the bot's own texts applied. */
export function consentText(bot: Pick<Bot, 'widget' | 'consent'>, locale: string): ConsentText {
  const texts = textsFor(locale, widgetTexts(bot.widget, locale));
  const controller = bot.consent?.controller ?? texts['consent.operator'] ?? '';
  return {
    title: texts['consent.title'] ?? '',
    text: formatText(texts['consent.text'] ?? '', { controller }),
    accept: texts['consent.accept'] ?? '',
    decline: texts['consent.decline'] ?? '',
    controller,
    privacyUrl: bot.consent?.privacyUrl ?? '',
  };
}

/**
 * The hash a visitor's acceptance names (ADR-0050, decision 4): the first 16 hex digits of a
 * SHA-256 of the six strings `consentText` gives, as JSON in that order.
 */
export function consentTextHash(bot: Pick<Bot, 'widget' | 'consent'>, locale: string): string {
  const shown = consentText(bot, locale);
  return sha256Hex(
    JSON.stringify([
      shown.title,
      shown.text,
      shown.accept,
      shown.decline,
      shown.controller,
      shown.privacyUrl,
    ]),
  ).slice(0, 16);
}
