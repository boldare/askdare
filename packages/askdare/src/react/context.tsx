import {
  type Context,
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { ChatAttachments, ChatConfig, ChatLook } from '../chat/config';
import type { PageLook } from '../chat/host-bridge';
import type { Translate } from '../chat/reducer';
import type { ChatMessage, ChatState } from '../chat/state';
import type { ChatActions, ChatStore } from '../chat/store';
import type { ChatForm } from '../protocol/forms';
import type { PresetName, ThemeVariants } from '../theme/presets';

/** The bot as the visitor sees it: its settings, with the page's greeting and starters applied. */
export interface ChatBot {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly greeting: string;
  readonly starters: readonly string[];
  readonly placeholder: string;
  /** The picture configured for the assistant, if any. */
  readonly avatar: string | undefined;
  /** The language the visitor sees. */
  readonly locale: string;
  /** The AI notice under the message field, with an optional privacy policy link; false when off. */
  readonly disclosure: false | { readonly privacyUrl: string | undefined };
  /** The preset and variants of the look on screen, which `Theme`'s `theme` switches (ADR-0041). */
  readonly preset: PresetName;
  readonly variants: ThemeVariants;
  /** What visitors may attach; undefined when attachments are off. */
  readonly attachments: ChatAttachments | undefined;
  /** Longest dictation in seconds; undefined when voice input is off. */
  readonly maxDictationSeconds: number | undefined;
  /** Every text in the visitor's language, plural forms included. */
  readonly texts: Readonly<Record<string, string>>;
  /** The bot's forms in the visitor's language (ADR-0031), found by a message form's `name`. */
  readonly forms: readonly ChatForm[];
}

export interface Chat {
  readonly state: ChatState;
  readonly actions: ChatActions;
  readonly bot: ChatBot;
  /** A text in the visitor's language by its key, such as `composer.send`. */
  readonly t: Translate;
}

/** The chat's store. `Root` provides it, and `ChatProvider` provides one made elsewhere. */
export const StoreContext: Context<ChatStore | null> = createContext<ChatStore | null>(null);

/**
 * The chat is the whole document of the widget's iframe (`EmbedRoot`, ADR-0018): `close` asks the
 * loader to close the panel; undefined when the page isn't in an iframe or in `inline` mode.
 */
export interface Frame {
  readonly close: (() => void) | undefined;
}

/** Set by `EmbedRoot`; null in a chat inside a page. */
export const FrameContext: Context<Frame | null> = createContext<Frame | null>(null);

/**
 * Inside `EmbedRoot`, on your own page in the widget's iframe (ADR-0018): the chat is the whole
 * document, and `close` asks the loader to close the panel (undefined in `inline` mode or when the
 * page isn't in the widget). Null everywhere else. Your own markup uses it for a close button.
 */
export function useFrame(): Frame | null {
  return useContext(FrameContext);
}
const MessageContext = createContext<ChatMessage | null>(null);

/**
 * The look for the chat below (ADR-0041): the one `Theme` shows, or above it the one the embedding
 * page asked for, from `EmbedRoot` and the iframe. Internal; `useChat().bot` reads it.
 */
export const LookContext: Context<PageLook> = createContext<PageLook>({});

/** One of the bot's looks by name; undefined for a name it doesn't list or a bot with one look. */
export function chatLook({ themes }: ChatConfig, name = ''): ChatLook | undefined {
  return themes && Object.hasOwn(themes, name) ? themes[name] : undefined;
}

/** Provides a chat store made outside `Root`, as `EmbedRoot` and the iframe make theirs. */
export function ChatProvider({
  store,
  children,
}: {
  readonly store: ChatStore;
  readonly children?: ReactNode;
}): ReactElement {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

/** The store of the surrounding chat. Throws outside `Root`, with a hint. */
export function useStore(): ChatStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('[askdare] Chat components must be inside <Root>.');
  return store;
}

/**
 * The chat's texts in its current language. Re-renders when the language switches in place
 * (ADR-0014), which components reading `useStore().t` would miss.
 */
export function useTexts(): Translate {
  const store = useStore();
  const read = (): Translate => store.t;
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The chat's public configuration, current after a language switch in place. */
export function useChatConfig(): ChatConfig {
  const store = useStore();
  const read = (): ChatConfig => store.config;
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The whole chat: its state, actions, bot settings and texts. Re-renders on every change. */
export function useChat(): Chat {
  const store = useStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  const { config } = store;
  const { page } = state;
  // The look on screen: `bot.variants` decide the markup, such as where reply options go.
  const look = chatLook(config, useContext(LookContext).theme) ?? config.widget;
  const bot = useMemo<ChatBot>(
    () => ({
      id: config.botId,
      title: config.widget.title,
      subtitle: config.widget.subtitle,
      greeting: page.greeting ?? config.widget.greeting,
      starters: page.starters ?? config.widget.starters,
      placeholder: config.widget.placeholder,
      avatar: config.widget.avatar,
      locale: config.widget.locale,
      disclosure: config.widget.disclosure,
      preset: look.preset,
      variants: look.variants,
      attachments: config.attachments,
      maxDictationSeconds: config.voice?.maxSeconds,
      texts: config.widget.texts,
      forms: config.forms ?? [],
    }),
    [config, page, look],
  );
  return { state, actions: store.actions, bot, t: store.t };
}

/**
 * One value from the chat's state, such as `useChatState((state) => state.busy)`. Re-renders only
 * when that value changes, so return a primitive or a part of the state, not a new object.
 */
export function useChatState<T>(select: (state: ChatState) => T): T {
  const store = useStore();
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.getSnapshot()),
    () => select(store.getServerSnapshot()),
  );
}

/** Provides one message to the components inside `MessageList`. */
export function MessageProvider({
  message,
  children,
}: {
  readonly message: ChatMessage;
  readonly children?: ReactNode;
}): ReactElement {
  return <MessageContext.Provider value={message}>{children}</MessageContext.Provider>;
}

/** The message being rendered, or null outside `MessageList`. */
export function useOptionalMessage(): ChatMessage | null {
  return useContext(MessageContext);
}

/** The message being rendered, inside `MessageList`. */
export function useMessage(): ChatMessage {
  const message = useContext(MessageContext);
  if (!message) throw new Error('[askdare] useMessage() works only inside <MessageList>.');
  return message;
}
