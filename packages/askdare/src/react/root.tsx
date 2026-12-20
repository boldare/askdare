import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { isBasePath } from '../base-path';
import type { ChatConfig } from '../chat/config';
import type { ChatEventListener } from '../chat/events';
import { identityToken, type PageOptions, pageOptions } from '../chat/page-options';
import { createChatStore } from '../chat/store';
import { StoreContext } from './context';
import { noteMissingDisclosure } from './disclosure';
import { RenderersContext, type ToolRenderers } from './tool-results';

// Replaced by the app's bundler. Declared here because the React entry builds without Node's types.
declare const process: { readonly env: { readonly NODE_ENV?: string | undefined } };

export interface RootProps {
  /** From `getChatConfig()` in a Server Component. */
  readonly config: ChatConfig;
  /**
   * The signed-in visitor: a token from your backend, as for `askdare('identify')`, or null when
   * signed out (ADR-0009). A page that passes one must not be cached.
   */
  readonly identity?: string | null | undefined;
  /** A short description of the page for the assistant, up to 1,000 characters (`pageContext`). */
  readonly context?: string | undefined;
  /** This page's greeting, instead of the bot's. */
  readonly greeting?: string | undefined;
  /** This page's suggested questions, up to 4. */
  readonly starters?: readonly string[] | undefined;
  /**
   * Called with what happens in the chat, for analytics: a message sent, an answer received, a
   * rating (ADR-0013). Metadata only, never the text. A new function doesn't restart the chat.
   */
  readonly onEvent?: ChatEventListener | undefined;
  /**
   * Your components for tools' results, by tool name (ADR-0017): each gets what the tool's `ui`
   * returned and is drawn by `ToolResults`, in `DefaultChat` under the answer. Type them with
   * `satisfies ToolRenderers<[typeof myTool]>`. Define the map outside your component (or
   * memoize it): a new object on every render re-renders every card.
   */
  readonly toolRenderers?: ToolRenderers | undefined;
  readonly children?: ReactNode;
}

/** Refuses a config that would make the chat talk to, or load styles from, anywhere but its route. */
export function checkConfig(config: ChatConfig): void {
  if (!isBasePath(config.basePath)) {
    throw new TypeError(
      `[askdare] The chat's basePath must be a path on this app, like /api/chat; got "${config.basePath}".`,
    );
  }
  // The stylesheets come from the same route: a config must not point them anywhere else.
  const looks = Object.values(config.themes ?? {}).map((look) => look.href);
  for (const href of [...Object.values(config.styles ?? {}), ...looks]) {
    if (!href.startsWith(`${config.basePath}/`) || href.includes('//') || href.includes('\\')) {
      throw new TypeError(`[askdare] The chat's stylesheets must come from ${config.basePath}.`);
    }
  }
}

/**
 * Runs one bot's chat for the components inside it, without rendering any element. Its props
 * take what `askdare('identify')` and `askdare('configure')` take, checked the same way.
 */
export function Root({
  config,
  identity,
  context,
  greeting,
  starters,
  onEvent,
  toolRenderers,
  children,
}: RootProps): ReactElement {
  checkConfig(config);
  const page: PageOptions = pageOptions({ greeting, starters, context });
  // One chat per bot and route: another language switches the same chat in place (ADR-0014).
  const id = `${config.basePath} ${config.botId}`;
  const [held, setHeld] = useState(() => ({ id, store: createChatStore(config, { page }) }));
  let { store } = held;
  if (held.id !== id) {
    store = createChatStore(config, { page });
    setHeld({ id, store });
  }

  // The latest props, so a new function per render doesn't resubscribe. A layout effect, so they
  // are current before any event that follows the render.
  const latest = useRef({ onEvent, config });
  useLayoutEffect(() => {
    latest.current = { onEvent, config };
  });

  // Before start(), so the first request already carries the identity.
  useEffect(() => {
    if (identity === undefined) return;
    const token = identityToken(identity);
    if (token !== undefined) store.identify(token);
  }, [identity, store]);

  useEffect(() => {
    // Listening before start(), so it hears `ready`, and until after stop(), so it hears how an
    // answer under way ended.
    const stopEvents = store.onEvent((event) => latest.current.onEvent?.(event));
    store.start();
    // After the children's first render, so a Disclosure among them has marked the chat.
    if (process.env.NODE_ENV !== 'production') noteMissingDisclosure(store);
    return () => {
      store.stop();
      stopEvents();
    };
  }, [store]);

  // A config in another language: the chat takes its texts and keeps the conversation.
  const locale = config.widget.locale;
  useEffect(() => {
    if (store.config.widget.locale !== locale) void store.setLocale(locale, latest.current.config);
  }, [locale, store]);

  const key = JSON.stringify(page);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the page options
  useEffect(() => {
    if (JSON.stringify(store.getSnapshot().page) !== key) store.configure(page);
  }, [key, store]);

  return (
    <StoreContext.Provider value={store}>
      <RenderersContext.Provider value={toolRenderers}>{children}</RenderersContext.Provider>
    </StoreContext.Provider>
  );
}
