import type { ChatConfig } from '../chat/config';
import type { PageLook } from '../chat/host-bridge';
import { chatLook } from '../react/context';

/**
 * Switches askdare's own chat page to the look and color scheme the embedding page asked for, in
 * place (ADR-0041). The document is the theme root: the scheme is an attribute of `<html>`, both
 * schemes being in the stylesheet, so it switches at once. A look's stylesheet is added after the
 * current one; once it has loaded, the old one goes, `<html>` takes the look's preset and variants
 * and `shown` gets the look for the skin. Until then the old look stays, and an answer under way
 * goes on rendering in it. A name the bot doesn't list shows its own look.
 */
export function switchLook(
  config: ChatConfig,
  asked: PageLook,
  shown: (look: PageLook) => void,
): void {
  const root = document.documentElement;
  const colorScheme = asked.colorScheme ?? config.widget.colorScheme;
  root.setAttribute('data-ask-scheme', colorScheme);
  const theme = chatLook(config, asked.theme) ? asked.theme : 'default';
  const look = chatLook(config, theme);
  const apply = (): void => {
    if (look) {
      root.setAttribute('data-ask-preset', look.preset);
      for (const [key, value] of Object.entries(look.variants)) {
        root.setAttribute(`data-ask-${key}`, value);
      }
    }
    shown({ theme, colorScheme });
  };
  const sheets = (): HTMLLinkElement[] =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter((link) =>
      link.getAttribute('href')?.startsWith(`${config.basePath}/theme/`),
    );
  const current = sheets().at(-1);
  if (!look || !current || current.getAttribute('href') === look.href) {
    apply();
    return;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = look.href;
  link.onload = () => {
    const all = sheets();
    // A later switch added a newer one, which takes over once it has loaded.
    if (all.at(-1) !== link) return;
    for (const sheet of all) if (sheet !== link) sheet.remove();
    apply();
  };
  // The old look stays.
  link.onerror = () => link.remove();
  current.after(link);
}
