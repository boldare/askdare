import type { AgentConfig } from '@ag-ui/client';
import type { ChatConfig } from '@boldare/askdare/next';
import type { FormPurpose, FormState, HandoffState } from '@boldare/askdare-client';

/** The browser's `localStorage`, or the app's own place for askdare's keys. */
type AskdareStorage = {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
};

/** `AbstractAgent`'s `AgentConfig`, and what askdare needs to reach the bot. */
export interface AskdareAgentOptions extends AgentConfig {
  /** What `getChatConfig` from `@boldare/askdare/next` returns, passed from a Server Component. */
  readonly config: ChatConfig;
  /**
   * Where the conversation's resume token lives. Default: `localStorage`, under the keys askdare's
   * own chat uses, so the widget and the agent share the conversation. No ratings are kept there.
   */
  readonly storage?: AskdareStorage;
  /** For a bot with a human check: a fresh token from its Turnstile challenge (ADR-0023). */
  readonly humanToken?: () => Promise<string>;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

/** A form under an answer (ADR-0031): its fields are in `config.forms`, by `name`. */
export type AskdareForm = {
  readonly callId: string;
  readonly name: string;
  /** What `submitForm` takes, while the form is open. */
  readonly handle?: string;
  readonly purpose: FormPurpose;
  readonly state: FormState;
};

/** What `submitForm` resolves to: sent, still open with what to fix, or past its time. */
export type AskdareFormResult =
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
export type AskdareHandoffResult =
  | { readonly state: HandoffState; readonly form?: AskdareForm }
  | { readonly error: string };
