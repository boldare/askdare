/*
 * The public port for model adapters (ADR-0047, decision 1): one model call. askdare keeps the
 * turn (budgets, tool checks, approvals, handoff, forms, reply options, guardrails, citations and
 * the order of stored items), and an adapter turns one call into its provider's request and the
 * answer into events and items. Pass an adapter to `modelProvider()`.
 */

import type { ReasoningEffort, Verbosity } from '../bot/model-settings';
import type { StoredItem } from '../conversations/port';
import type { DoctorCheck } from '../protocol/doctor';

/**
 * A model provider of your own, for `modelProvider(adapter)`. askdare calls `respond` once for
 * every model call of a turn, and checks everything it returns.
 *
 * @experimental A minor release may change it until 1.0.
 */
export interface ModelAdapter {
  /**
   * Marks the adapter's native items and reports, such as `'anthropic'`: 1 to 32 lowercase letters,
   * digits or hyphens, starting with a letter. `openai` and `openrouter` are askdare's own.
   */
  readonly id: string;
  /**
   * Changes when what the adapter sends changes. Part of the eval fingerprint, so a new version
   * runs every case again. One line, at most 64 characters.
   */
  readonly version: string;
  /** Its name in messages to the developer, such as `'Anthropic'`. One line, at most 64 characters. */
  readonly label: string;
  readonly capabilities: ModelCapabilities;
  /**
   * One model call. Yields `text`, `reasoning` and `call` events as they stream, then exactly one
   * `done`, or throws. Stop when `call.signal` aborts: askdare stops reading then anyway.
   */
  respond(call: ModelCall): AsyncIterable<ModelEvent>;
  /**
   * What an error thrown by `respond` means. Never throws. askdare logs only what it returns, never
   * the error's message, which may quote the conversation.
   */
  classify(error: unknown): ModelFailure;
  /**
   * Free or nearly free checks for `askdare doctor`, such as the key and the model. askdare keeps
   * at most 8 of them, and stops waiting after 20 seconds.
   */
  diagnose(request: AdapterDiagnoseRequest): Promise<readonly DoctorCheck[]>;
}

/**
 * What an adapter can do. askdare copies the values once, at `modelProvider()`, and refuses at
 * startup a bot that needs more. It keeps calling `model()`.
 *
 * @experimental A minor release may change it until 1.0.
 */
export interface ModelCapabilities {
  /**
   * Whether the provider checks that a conversation is append-only, as Claude does. Then askdare
   * reads the instructions once per turn, places its notes after the visitor's messages in words
   * for that place, and leaves out a declined turn (ADR-0047, decisions 3 and 4).
   */
  readonly appendOnly: boolean;
  /** Whether the adapter reads images and PDFs inline, from the app's file store (`files`). */
  readonly inlineFiles: boolean;
  /** The model settings of `defineBot` the adapter sends. A bot that sets another one is refused. */
  readonly modelSettings: readonly ('model.reasoning.effort' | 'model.verbosity')[];
  /**
   * The values of `model.reasoning.effort` the adapter sends. A bot with another one is refused.
   * Unset means every value.
   */
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  /**
   * The output limit the adapter sends when `ModelCall.maxOutputTokens` is undefined, reasoning
   * included: a whole number from 16 to 128,000 tokens. askdare's budgets reserve it for each such
   * call.
   */
  readonly defaultMaxOutputTokens: number;
  /**
   * How one model behaves. askdare calls it at startup for each bot's model and for `eval.grader`'s
   * model, and refuses a bot when it throws. It calls it again on every turn and grader call, so
   * keep it quick and its answers the same.
   */
  model(id: string): {
    /**
     * Whether it calls `suggest_replies` after the answer, before it, or never (ADR-0026,
     * decision 6).
     */
    readonly replies: 'after' | 'before' | 'off';
    /**
     * `true` when the model follows `ModelCall.outputSchema`, so it may be `eval.grader` (ADR-0042,
     * decision 8). Absent means false.
     */
    readonly structuredOutputs?: boolean;
  };
}

/**
 * One model call, as askdare asks for it. Every field is the server's: the visitor chooses none of
 * them.
 *
 * @experimental A minor release may change it until 1.0.
 */
export interface ModelCall {
  /** The bot's model ID, as `defineBot` names it. On the eval grader's call, the grader's model. */
  readonly model: string;
  /**
   * The bot's model settings, or the grader's on its call. Unset means the model's own default.
   * Only those the adapter lists.
   */
  readonly settings: {
    readonly reasoningEffort?: ReasoningEffort;
    readonly verbosity?: Verbosity;
  };
  /**
   * The bot's instructions with askdare's rules. On an append-only adapter, the same all turn. On
   * the eval grader's call, the grader's prompt.
   */
  readonly instructions: string;
  /**
   * The rule of a last step that leaves out functions the model could call before, and undefined
   * otherwise. When set, send it after the tool results, as an instruction for this call only
   * (ADR-0047, decision 3, rule 5).
   */
  readonly note: string | undefined;
  /**
   * The conversation to send, oldest first, without blocked messages and declined turns. Neutral
   * items, and this adapter's own native items of any family. Never another provider's.
   * - `developer` messages are askdare's notes. On an append-only adapter they come worded and
   *   placed for that.
   * - A native item's `covers` names the items it stands for. Send its `data` in their place.
   * - Message parts are `text`, `refusal` and `file` only. A `file` part comes only when `files`
   *   has its bytes.
   */
  readonly items: readonly StoredItem[];
  /** The bytes of the file parts in `items`, by `fileId`. */
  readonly files: ReadonlyMap<
    string,
    { readonly bytes: Uint8Array; readonly mime: string; readonly filename: string }
  >;
  /**
   * Every function of the bot, on every call, so the prompt cache holds. A step may not offer some
   * of them: askdare answers a call to one of those itself.
   */
  readonly tools: readonly {
    readonly name: string;
    readonly description: string;
    /** A JSON Schema of the arguments. */
    readonly parameters: Readonly<Record<string, unknown>>;
  }[];
  /** `none` on the last step of a turn, where no function can run. */
  readonly toolChoice: 'auto' | 'none';
  /**
   * A JSON Schema the answer must follow. askdare sets it only on the eval grader's call, for a
   * model that `capabilities.model()` marks `structuredOutputs: true`. Send it as the provider's
   * JSON schema output format, and the answer is one JSON text. When the provider says the answer
   * broke the schema, end with a `done` that holds no assistant message.
   */
  readonly outputSchema?:
    | { readonly name: string; readonly schema: Readonly<Record<string, unknown>> }
    | undefined;
  /**
   * The bot's `limits.maxOutputTokens`, or undefined when the bot sets none and the call isn't a
   * turn's last step. Then send `capabilities.defaultMaxOutputTokens`. On the eval grader's call,
   * 4,000 tokens.
   */
  readonly maxOutputTokens: number | undefined;
  /**
   * A stable pseudonym of the end user for the provider's abuse checks: an HMAC, never an ID or an
   * e-mail. OpenAI gets the same value.
   */
  readonly endUser: string;
  /** Aborts when the visitor leaves or the turn's deadline passes. */
  readonly signal: AbortSignal;
}

/**
 * What `respond` yields. askdare ignores event types it doesn't know.
 * - `text`: a piece of the answer the visitor reads, refusals included.
 * - `reasoning`: a piece of a reasoning summary. The visitor sees only that the model thinks.
 * - `call`: a function call started. It runs only if `done` stops with `tool_calls`.
 * - `done`: the end of the call, once. `items` are what the call produced: assistant messages,
 *   calls, and native items of the adapter's `id`. Their text must equal the `text` deltas joined
 *   in order: askdare stores only text that was streamed. Calls belong only in a `done` with
 *   `stop: 'tool_calls'`. Native items are stored after the messages and calls, whatever their
 *   place in `items`: one whose place matters needs `covers`. A `refusal` declines the turn.
 *   A call's `callId` must be new in the conversation and at most 128 characters: approvals, forms
 *   and outputs find their call by it. `usage` and `model` are as the provider reports them, and
 *   `costUsd` what it charged, if it says. `attempts` splits `usage` by model for a call the
 *   provider ran on more than one.
 *
 * @experimental A minor release may change it until 1.0.
 */
export type ModelEvent =
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'reasoning'; readonly delta: string }
  | { readonly type: 'call'; readonly callId: string; readonly name: string }
  | {
      readonly type: 'done';
      readonly stop: 'end' | 'tool_calls' | 'max_output_tokens' | 'refusal';
      readonly items: readonly StoredItem[];
      readonly usage:
        | {
            /** Every input token, those read from and written to the cache included. */
            readonly inputTokens: number;
            readonly cachedInputTokens: number;
            readonly cacheWriteTokens: number;
            /** Every output token, reasoning included. */
            readonly outputTokens: number;
            readonly reasoningTokens: number;
          }
        | undefined;
      /** The model that answered, as the provider names it. */
      readonly model: string | undefined;
      /** What the provider charged for the call, in US dollars. */
      readonly costUsd?: number | undefined;
      /**
       * The attempts of a call the provider ran on more than one model, in order, the one that
       * answered last, such as a declined attempt and the model that took over. Then `usage` is
       * their sum and `model` the model that answered. Absent for a call on one model.
       */
      readonly attempts?:
        | readonly {
            readonly model: string;
            readonly usage: {
              /** Every input token, those read from and written to the cache included. */
              readonly inputTokens: number;
              readonly cachedInputTokens: number;
              readonly cacheWriteTokens: number;
              /** Every output token, reasoning included. */
              readonly outputTokens: number;
              readonly reasoningTokens: number;
            };
          }[]
        | undefined;
    };

/**
 * What an error means for the bot (ADR-0042, decision 5):
 * - `configuration`: every turn fails the same way until the developer acts (`bot_unavailable`).
 * - `too_long`: the conversation outgrew the model's context (`error.conversationTooLong`).
 * - `blocked`: the provider refused this message's content (`content_blocked`).
 * - `temporary`: another try may work (`upstream_error`, with `retryAfterMs` when known).
 *
 * `advice` is for the developer: what to do, in one line. It never quotes the request or a key.
 * `status`, `code` and `requestId` are the provider's, for the log.
 *
 * @experimental A minor release may change it until 1.0.
 */
export type ModelFailure = (
  | { readonly kind: 'configuration'; readonly advice: string }
  | { readonly kind: 'too_long' }
  | { readonly kind: 'blocked'; readonly advice?: string | undefined }
  | { readonly kind: 'temporary'; readonly retryAfterMs?: number | undefined }
) & {
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly requestId?: string | undefined;
};

/**
 * What `diagnose` checks for one bot.
 *
 * @experimental A minor release may change it until 1.0.
 */
export interface AdapterDiagnoseRequest {
  readonly model: string;
  readonly settings: ModelCall['settings'];
  readonly maxOutputTokens: number;
  /** Aborts after 20 seconds. */
  readonly signal: AbortSignal;
}
