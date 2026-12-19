import {
  type ComponentProps,
  type ReactElement,
  useContext,
  useDeferredValue,
  useMemo,
} from 'react';
import { chatLook, LookContext, useChatConfig } from './context';

/** React 19 hoists these into <head> and waits for them, in this order, before showing the chat. */
const PRECEDENCE = 'askdare';

// Replaced by the app's bundler. Declared here because the React entry builds without Node's types.
declare const process: { readonly env: { readonly NODE_ENV?: string | undefined } };

export interface ThemeProps extends ComponentProps<'div'> {
  /** Overrides the bot's color scheme, for example to follow your site's dark mode switch. */
  readonly colorScheme?: 'auto' | 'light' | 'dark' | undefined;
  /**
   * One of the bot's looks by name (`widget.themes`), or `default` for its own. Switching keeps
   * the conversation, the draft and an answer under way; a name the bot doesn't list shows its
   * own look.
   */
  readonly theme?: string | undefined;
}

/**
 * The theme root of a chat inside a page: sets the bot's tokens (`--ask-*`) and variant attributes
 * for everything inside it, and loads the bot's theme and fonts from the chat route. Size it with
 * `className` or `style`; the chat fills it.
 */
export function Theme({ colorScheme, theme, children, ...props }: ThemeProps): ReactElement {
  const config = useChatConfig();
  const { botId, widget, styles, themes } = config;
  const asked = useContext(LookContext);
  // Deferred (ADR-0041): React holds a commit until a new stylesheet has loaded, so the old look
  // stays on screen meanwhile while the chat goes on updating, an answer under way included.
  const wanted = useDeferredValue(theme ?? asked.theme ?? 'default');
  const look = chatLook(config, wanted);
  if (process.env.NODE_ENV !== 'production' && !look && wanted !== 'default') {
    console.warn(`[askdare] The bot "${botId}" has no theme "${wanted}"; showing its own.`);
  }
  const name = look ? wanted : 'default';
  const scheme = colorScheme ?? asked.colorScheme ?? widget.colorScheme;
  const { preset, variants } = look ?? widget;
  const attributes = Object.fromEntries(
    Object.entries(variants).map(([key, value]) => [`data-ask-${key}`, value]),
  );
  const value = useMemo(() => ({ theme: name, colorScheme: scheme }), [name, scheme]);
  return (
    <div
      data-askdare-root=""
      data-ask-bot={botId}
      // Only a bot with several looks keys its stylesheets by name (ADR-0041).
      data-ask-theme={themes && name}
      data-ask-preset={preset}
      data-ask-scheme={scheme}
      {...attributes}
      {...props}
    >
      {styles && (
        <>
          <link rel="stylesheet" href={styles.fonts} precedence={PRECEDENCE} />
          <link rel="stylesheet" href={look?.href ?? styles.theme} precedence={PRECEDENCE} />
        </>
      )}
      <LookContext.Provider value={value}>{children}</LookContext.Provider>
    </div>
  );
}
