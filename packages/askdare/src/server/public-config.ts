import { type Bot, widgetTexts } from '../bot/define-bot';
import type { ChatConfig } from '../chat/config';
import { publicForm } from '../forms/public';
import { textsFor } from '../i18n/texts';
import { PROTOCOL_VERSION } from '../protocol/version';
import type { ResolvedTheme } from '../theme/theme';
import { consentText, consentTextHash } from './consent-text';

export interface PublicView {
  /** The language this visitor sees; default: the bot's, or English for `auto`. */
  readonly locale?: string | undefined;
  /** Default: the bot's theme. */
  readonly theme?: ResolvedTheme | undefined;
  /** Whether answers can be rated. Default: the bot's `widget.feedback`. */
  readonly feedback?: boolean | undefined;
}

/**
 * The public part of a bot, for browsers: the iframe's configuration and `getChatConfig` are both
 * built from it. It must never contain secrets, the model, instructions, tools or vector stores
 * (ADR-0008); a test checks that.
 */
export function publicConfig(bot: Bot, basePath: string, view: PublicView = {}): ChatConfig {
  const {
    theme,
    css: _css,
    texts: _texts,
    textsByLocale: _textsByLocale,
    feedback,
    replies: _replies,
    // Each look's CSS stays on the server; its stylesheet's URL goes in `themes` (ADR-0041).
    looks: _looks,
    ...widget
  } = bot.widget;
  const resolved = view.theme ?? theme;
  const unavailable = bot.handoff?.unavailable;
  const join = bot.handoff?.live?.join;
  const locale = view.locale ?? (widget.locale === 'auto' ? 'en' : widget.locale);
  const own = textsFor(locale, widgetTexts(bot.widget, locale));
  // Visitors learn before they write that the team can read the chat and join it (ADR-0054,
  // decision 1). The server adds it, so it costs the bundles nothing.
  const noticed = join?.notice
    ? { ...own, 'disclosure.text': `${own['disclosure.text']} ${own['handoff.joinNotice']}` }
    : own;
  // The words the consent text's hash covers, filled in here, so what is shown is what is hashed
  // (ADR-0050, decision 3).
  const consent = bot.consent;
  const texts = consent ? { ...noticed, 'consent.text': consentText(bot, locale).text } : noticed;
  return {
    protocolVersion: PROTOCOL_VERSION,
    basePath,
    botId: bot.id,
    pageContext: bot.pageContext,
    feedback: view.feedback ?? feedback,
    widget: {
      ...widget,
      locale,
      title: texts['header.title'] ?? widget.title,
      greeting: texts['welcome.greeting'] ?? widget.greeting,
      placeholder: texts['composer.placeholder'] ?? widget.placeholder,
      launcherLabel: texts['launcher.label'] ?? widget.launcherLabel,
      texts,
      preset: resolved.preset,
      variants: resolved.variants,
      colorScheme: resolved.colorScheme,
    },
    // The widget's own checks; the per-conversation cap is the server's (ADR-0037).
    ...(bot.attachments
      ? {
          attachments: {
            images: bot.attachments.images,
            pdf: bot.attachments.pdf,
            maxBytes: bot.attachments.maxBytes,
            maxPerMessage: bot.attachments.maxPerMessage,
            maxPdfPages: bot.attachments.maxPdfPages,
          },
        }
      : {}),
    // Never a form's description, `model` or `toModel` (ADR-0031, decision 3).
    ...(bot.forms.length > 0 ? { forms: bot.forms.map((form) => publicForm(form, locale)) } : {}),
    // Only whether the button shows; the rest of the handoff settings stay on the server. With
    // `unavailable`, whether the button waits for an answer that offers a person, so it never
    // shows and then goes, and the chat sends its language with a press (ADR-0056). With
    // `afterMissed`, also without the button, that the chat reads the offer after a missed chat.
    // Never whether anyone is available, since this is cached and the same for every visitor.
    ...(bot.handoff?.button ? { handoff: true as const } : {}),
    ...(unavailable && (bot.handoff?.button || unavailable.afterMissed)
      ? {
          handoffUnavailable: {
            hidesButton: unavailable.hide !== false,
            ...(unavailable.afterMissed ? { afterMissed: true as const } : {}),
          },
        }
      : {}),
    // Only how often the chat looks for a person who joined. The rest stays on the server.
    ...(join
      ? {
          liveJoin:
            typeof join.checkSeconds === 'number' ? { checkSeconds: join.checkSeconds } : {},
        }
      : {}),
    ...(bot.voice ? { voice: { maxSeconds: bot.voice.maxSeconds } } : {}),
    // The link too, since `disclosure: false` leaves none in the configuration.
    ...(consent
      ? {
          consent: {
            when: consent.when,
            text: consentTextHash(bot, locale),
            ...(consent.privacyUrl === undefined ? {} : { privacyUrl: consent.privacyUrl }),
          },
        }
      : {}),
    // The site key alone, whatever else a custom verifier carries.
    ...(bot.security.humanVerifier
      ? {
          humanCheck: {
            provider: bot.security.humanVerifier.challenge.provider,
            siteKey: bot.security.humanVerifier.challenge.siteKey,
          },
        }
      : {}),
  };
}
