import type {
  CompactionModel,
  ConversationContext,
  StoredCitation,
  StoredItem,
} from '../conversations/port';
import type { AskdareError } from '../errors';
import type { InlineFile, TokenUsage, ToolCallRecord } from '../gateway';
import type { CitationRegistry } from './citation-registry';

/** When a model may call `suggest_replies` (ADR-0026, decision 6), or that it never may. */
export type RepliesMode = 'after' | 'before' | 'off';

/**
 * The reserved tools a step may still call: `suggest_replies` until the model suggested,
 * `handoff` while the conversation has handoffs left and none ran in this turn, `show_form`
 * until it showed a form (ADR-0015, ADR-0030, ADR-0031), and `web_search` while the turn may still
 * search (ADR-0038).
 */
export interface StepOffer {
  readonly suggest: boolean;
  readonly handoff: boolean;
  readonly form: boolean;
  /** Absent means not offered. */
  readonly webSearch?: boolean;
}

/** A function the model called in a step. */
export interface FunctionCall {
  readonly callId: string;
  readonly name: string;
  /** JSON, as the model wrote it. */
  readonly arguments: string;
}

/** What the model gets back for one of its function calls. */
export interface CallOutput {
  readonly callId: string;
  readonly output: string;
}

/** What the turn hears of a step's web searches (ADR-0038). */
export interface WebSearchHooks {
  /** A search started, so the daily counters count it then. */
  started(): void;
  /** A search ended, for the usage report's `tools`. */
  ended(call: ToolCallRecord): void;
}

/** One model call, as the turn asks for it. */
export interface PortCall {
  readonly context: ConversationContext;
  /**
   * What the call sends. With an item store, the replayed window and the turn's items so far. With
   * a provider store, only what is new: the visitor's message or the outputs of calls. An
   * append-only port gets them as `appendOnlyItems` shapes them.
   */
  readonly items: readonly StoredItem[];
  /** The items the turn appended first to an item store. Empty with a provider store. */
  readonly opening: readonly StoredItem[];
  /**
   * The file store's files the items send, read once per turn. Undefined for one that goes as its
   * placeholder.
   */
  readonly files: ReadonlyMap<string, InlineFile | undefined>;
  /**
   * The bot's instructions for this step, with askdare's rules. An append-only port gets the same
   * text on every step of a turn.
   */
  readonly instructions: string;
  /** The rule that goes after the instructions on a last step (`lastStepRule`). */
  readonly rule: string | undefined;
  /** No function call of this step can be answered. */
  readonly last: boolean;
  readonly offer: StepOffer;
  /** How many web searches the step may run (ADR-0038, decision 3). */
  readonly webSearches: number;
  readonly webSearch: WebSearchHooks;
  /** The turn's citations, which every step shares. */
  readonly citations: CitationRegistry;
}

/** One model call, as the provider answered it. */
export interface PortStep {
  readonly reason: 'completed' | 'max_output_tokens' | 'content_filter';
  /** The model that answered, as the provider reports it. */
  readonly model: string | undefined;
  readonly usage: TokenUsage;
  /**
   * `usage` per model, for a call the provider ran on more than one model, such as a declined
   * attempt and the model that took over. Its parts sum to `usage`. Unset on OpenAI's port.
   */
  readonly byModel?: readonly { readonly model: string; readonly usage: TokenUsage }[] | undefined;
  /** False when the provider reported no usage that can be true. `usage` is zero then. */
  readonly usageKnown: boolean;
  /** What the provider says it charged, in US dollars. Undefined when it doesn't (ADR-0042). */
  readonly costUsd: number | undefined;
  /** An attempt before this one got no answer, and may have been billed too. */
  readonly lostAttempt: boolean;
  /** The step's web searches, as the provider bills them. */
  readonly webSearchCalls: number;
  readonly functionCalls: readonly FunctionCall[];
  /** The provider's ID of the step's last visible answer message, the one visitors rate. */
  readonly answerItemId: string | undefined;
  /** The provider's ID of the step's last message of any phase, commentary included. */
  readonly textItemId: string | undefined;
  /** Whether the step ran the provider's file search. */
  readonly searchedFiles: boolean;
  /** Whether the step's text cites a file through the provider's annotations. */
  readonly citedFiles: boolean;
}

/** A step's output as an item store keeps it. */
export interface PortRecord {
  readonly items: readonly StoredItem[];
  /** The stored ID of each output item, by the provider's ID. */
  readonly ids: ReadonlyMap<string, string>;
}

/** How a failed call is tried again. */
export interface PortRecovery {
  /** Outputs for calls a provider store holds without one. They go before what the call sends. */
  readonly outputs: readonly CallOutput[];
}

/**
 * What the turn loop needs from a provider (ADR-0047, decision 1). Internal. It is made for one
 * turn, so it can keep state across the turn's calls.
 */
export interface TurnPort<Step extends PortStep = PortStep> {
  /** The provider and family the conversation is read and replayed for. */
  readonly model: CompactionModel;
  /** When the bot's model may call `suggest_replies` (ADR-0026, decision 6). */
  readonly replies: RepliesMode;
  /** Whether file-store files go inline. False: core reads none, and each goes as its placeholder. */
  readonly inlineFiles: boolean;
  /**
   * Whether the provider checks that a conversation is append-only (ADR-0047, decisions 3 and 4).
   * OpenAI's path leaves it unset.
   */
  readonly appendOnly?: boolean | undefined;
  /**
   * Whether every call sends every function, whatever the step offers, so the prompt cache holds.
   * Then the loop answers a call to a function the step doesn't offer (ADR-0047, decision 1).
   * OpenAI's path leaves it unset: `allowed_tools` holds its model to the step's functions.
   */
  readonly sendsEveryTool?: boolean | undefined;
  /**
   * What a call writes at most when the bot sets no limit and the call isn't the turn's last. Absent
   * on OpenAI and OpenRouter, which send `limits.maxOutputTokens` on every call.
   */
  readonly defaultMaxOutputTokens?: number | undefined;
  /** Throws `bot_unavailable` for a stored conversation this provider can't continue. */
  accept(context: ConversationContext): void;
  /** One model call. Emits protocol events while it streams, then resolves to the step. */
  step(call: PortCall): Promise<Step>;
  /**
   * The step's output as stored items, with the stored ID of each provider item. `consulted` holds
   * the answer's consulted sources, by its provider ID (task 0.8.x-p5). A native item's `covers`
   * names only items of the same record, so they are appended together.
   */
  stored(
    step: Step,
    consulted: ReadonlyMap<string, readonly StoredCitation[]> | undefined,
  ): PortRecord;
  /** After a failed call: how to try it again, or undefined to fail the turn. */
  recover(error: unknown): Promise<PortRecovery | undefined>;
  /** Whether the provider refused the content of the call, not the setup (ADR-0042). */
  blocked(error: unknown): boolean;
  /**
   * Whether the call failed for a while, so another model may answer (ADR-0047, decision 10).
   * Absent means never.
   */
  temporary?(error: unknown): boolean;
  /** The client-safe error a failed turn ends with. */
  failure(error: unknown, deadline: boolean): Error;
}

/** The model a turn moves to when its first call fails for a while (ADR-0047, decision 10). */
export interface TurnFallback {
  /** The fallback's port for the rest of the turn, or undefined. Never rejects. */
  port(): Promise<TurnPort | undefined>;
  /** Called once, right before the fallback's first call, with the bot's own failure. */
  moved(failure: AskdareError): void;
  /** Called instead of `moved` when the fallback's port refuses the stored conversation. */
  refused(): void;
}
