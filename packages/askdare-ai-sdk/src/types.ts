import type { ChatConfig } from '@boldare/askdare/next';
import type { FormPurpose, HandoffState, MessageEndReason } from '@boldare/askdare-client';
import type { ChatTransport, UIMessage, UITools } from 'ai';

/** What askdare adds to a message's `metadata`. */
type AskdareMetadata = {
  readonly askdare?: {
    /** On answers streamed in this page: why the answer ended. The history doesn't keep it. */
    readonly reason?: MessageEndReason;
    /** On answers the visitor may rate: what `rate` takes, and a key stable across reloads. */
    readonly feedback?: { readonly handle: string; readonly key: string };
    /** On the visitor's messages after a reload: how many files went with it. */
    readonly attachments?: number;
    /**
     * After a reload, on a message a person from the team wrote in a live chat (ADR-0044), which
     * is an `assistant` message too. Absent on the bot's answers.
     */
    readonly author?: 'person';
    /** With `author`, the person's display name when the bot shows names. Plain text. */
    readonly name?: string;
  };
};

/** A form under an answer (ADR-0031): its fields are in `config.forms`, by `name`. */
type AskdareFormData = {
  readonly callId: string;
  readonly name: string;
  /** What `submitForm` takes, while the form is open. */
  readonly handle?: string;
  readonly purpose: FormPurpose;
  readonly state: 'open' | 'sent' | 'expired';
};

/** askdare's data parts: `data-askdare-replies`, `data-askdare-handoff` and `data-askdare-form`. */
type AskdareDataParts = {
  /** Options the visitor can click instead of typing (ADR-0015). Plain text, never Markdown. */
  readonly 'askdare-replies': { readonly items: readonly string[] };
  /** Where a handoff to a person stands (ADR-0030). */
  readonly 'askdare-handoff': { readonly state: HandoffState };
  readonly 'askdare-form': AskdareFormData;
};

/**
 * A `UIMessage` with askdare's metadata and data parts. `TOOLS` types the app's `tool-<name>`
 * parts: their `input` is always `{}`, their `output` the tool's card data or `null`.
 */
export type AskdareUIMessage<TOOLS extends UITools = UITools> = UIMessage<
  AskdareMetadata,
  AskdareDataParts,
  TOOLS
>;

/** The browser's `localStorage`, or the app's own place for askdare's keys. */
type AskdareStorage = {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
};

export interface AskdareTransportOptions {
  /** What `getChatConfig` from `@boldare/askdare/next` returns, passed from a Server Component. */
  readonly config: ChatConfig;
  /**
   * Where the conversation's resume token lives. Default: `localStorage`, under the keys askdare's
   * own chat uses. The transport keeps no ratings there.
   */
  readonly storage?: AskdareStorage;
  /** For a bot with a human check: a fresh token from its Turnstile challenge (ADR-0023). */
  readonly humanToken?: () => Promise<string>;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

/** What `submitForm` resolves to: sent, still open with what to fix, or past its time. */
type AskdareFormResult =
  | { readonly state: 'sent'; readonly handoff?: HandoffState }
  | {
      readonly state: 'open';
      /** A text key per field, looked up in `config.widget.texts`. */
      readonly errors?: Readonly<Record<string, string>>;
      /** What to show, in the visitor's language. */
      readonly error?: string;
    }
  | { readonly state: 'expired' };

/** What `handoff` resolves to: the handoff's state with a form to fill in first, or an error to show. */
type AskdareHandoffResult =
  { readonly state: HandoffState; readonly form?: AskdareFormData } | { readonly error: string };

/** A `ChatTransport` for `useChat`, with what askdare's own chat can do beside sending. */
export interface AskdareTransport<TOOLS extends UITools = UITools>
  extends ChatTransport<AskdareUIMessage<TOOLS>> {
  /**
   * The stored conversation as messages with the parts the live stream builds, but no reasoning
   * and no tool without a card, which the history doesn't keep. The latest page, or with `before`
   * the page before the one that gave it. Rejects with `AskdareError`.
   */
  loadHistory(options?: {
    readonly before?: string;
    readonly signal?: AbortSignal;
  }): Promise<{ messages: AskdareUIMessage<TOOLS>[]; before?: string }>;
  /**
   * Rates an answer by its `metadata.askdare.feedback.handle`, and null takes the rating back.
   * Resolves to the error to show, or undefined. Nothing is kept in storage: to show a rating
   * again after a reload, keep it by `feedback.key`.
   */
  rate(handle: string, rating: 'up' | 'down' | null, comment?: string): Promise<string | undefined>;
  /** Sends a form's values by its handle: text by field name, `true` or `false` for a consent. */
  submitForm(
    handle: string,
    values: Readonly<Record<string, string | boolean>>,
  ): Promise<AskdareFormResult>;
  /** Asks for a person, as the chat's "Talk to a person" button does. */
  handoff(): Promise<AskdareHandoffResult>;
  /**
   * Signs the visitor in with a token from the app's backend, or out with null. Resolves to true
   * when the stored conversation is gone from this browser: clear the messages then. An answer or a
   * `loadHistory` under way has ended as an abort by then.
   */
  identify(token: string | null): Promise<boolean>;
  /**
   * Switches the language of answers and errors. Resolves to the widget's texts and forms in it,
   * or undefined when they can't be loaded or a later switch overtook this one.
   */
  setLocale(
    tag: string,
  ): Promise<{ widget: ChatConfig['widget']; forms?: ChatConfig['forms'] } | undefined>;
  /**
   * Deletes the conversation on the server and forgets it in this browser. An answer or a
   * `loadHistory` under way ends as an abort first.
   */
  deleteConversation(): Promise<void>;
}
