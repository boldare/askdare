/**
 * The JSON the dashboard's handlers answer with, shared by the server and the browser app. Internal:
 * none of it is exported from the package. Conversations are addressed by sealed references (`ref`)
 * only, never by their store IDs (ADR-0032, decision 8).
 */

/** Token counts of a row, as the store keeps them. */
export interface WireTokens {
  readonly input: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  readonly output: number;
}

/** Web searches and their fee: `cost` is `null` when there were some and the app passed no price. */
export interface WireWebSearch {
  readonly calls: number;
  readonly cost: number | null;
}

/**
 * One bot, day and model. `cost` is what the provider charged when it reported it, else the tokens
 * at the app's price; `null` when the app passed none for the model.
 */
export interface WireModelDay {
  readonly day: string;
  readonly bot: string;
  readonly model: string;
  readonly turns: number;
  readonly failed: number;
  readonly unanswered: number;
  readonly tokens: WireTokens;
  /** The tokens' cost, without web search. */
  readonly cost: number | null;
  /** The provider's charge may miss a part, of a turn that broke off: `cost` is a lower bound. */
  readonly costAtLeast?: true;
  readonly webSearchCalls: number;
  /** `null` when there were searches and the app passed no web search price. */
  readonly webSearchCost: number | null;
  /** Turns that moved to this model as a fallback, when the bot's own model failed for a while. */
  readonly fallbackTurns: number;
}

/** One bot and day: what has no model. */
export interface WireBotDay {
  readonly day: string;
  readonly bot: string;
  readonly conversations: number;
  readonly up: number;
  readonly down: number;
  readonly leads: number;
  /** Handoffs in any final state but `limited`. */
  readonly handoffs: number;
  readonly limited: number;
  /** One minus handoffs over new conversations, from 0 to 1; `null` without new conversations. */
  readonly resolution: number | null;
}

/** Totals of the range. */
export interface WireTotals {
  readonly turns: number;
  readonly failed: number;
  readonly unanswered: number;
  readonly conversations: number;
  readonly up: number;
  readonly down: number;
  readonly leads: number;
  readonly handoffs: number;
  readonly resolution: number | null;
  readonly tokens: WireTokens;
  /** The cost of the priced models' tokens, plus web search when it has a price. */
  readonly cost: number;
  /** As in {@link WireModelDay}, for any of the rows. */
  readonly costAtLeast?: true;
  /** Models in the range the app passed no price for. */
  readonly unpriced: readonly string[];
  readonly webSearch: WireWebSearch;
  /** As in {@link WireModelDay}, over every row. */
  readonly fallbackTurns: number;
}

/** The `days` action's answer. */
export interface WireDays {
  readonly from: string;
  readonly to: string;
  readonly bots: readonly string[];
  readonly models: readonly WireModelDay[];
  readonly days: readonly WireBotDay[];
  readonly totals: WireTotals;
}

/** A conversation in a list. */
export interface WireConversation {
  readonly ref: string;
  readonly bot: string;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly turns: number;
  readonly tokens: WireTokens;
  /** `null` when a model of it has no price, or when the store doesn't say which model it used. */
  readonly cost: number | null;
  readonly up: number;
  readonly down: number;
  readonly transcript: boolean;
}

/** A rating in a list. */
export interface WireRating {
  readonly ref: string;
  readonly bot: string;
  readonly at: number;
  readonly rating: 'up' | 'down';
  readonly comment?: string | undefined;
}

/** A page of a list; `cursor` is sealed, absent on the last page. */
export interface WirePage<T> {
  readonly items: readonly T[];
  readonly cursor?: string | undefined;
}

/** One turn of a stored transcript, as text. */
export interface WireTranscriptTurn {
  readonly at: number;
  readonly input: string;
  readonly attachments: number;
  readonly answer: string | null;
  /** The answer has the model's text, a redacted one included (ADR-0045); false without an answer. */
  readonly ai: boolean;
  /** The model that answered, when the bot's version used only one that day. */
  readonly model?: string | undefined;
  readonly citations: readonly {
    readonly index: number;
    readonly title: string;
    readonly url?: string | undefined;
  }[];
  readonly check?: 'allowed' | 'replaced' | 'withheld' | undefined;
  readonly reason: string;
}

/** The `transcript` action's answer: empty when the store keeps no transcript of it. */
export interface WireTranscript {
  readonly turns: readonly WireTranscriptTurn[];
}

/** A share and the count it is a share of: the n to read it with (ADR-0039, decision 4). */
export interface WireRate {
  /** From 0 to 1; `null` when `n` is 0. */
  readonly rate: number | null;
  readonly n: number;
}

/**
 * One prompt version of one bot over the range, from its daily rows (ADR-0039, decision 4).
 * Numbers, no verdicts: no p-values, intervals or winners.
 */
export interface WireVersion {
  readonly version: string;
  /** New conversations: the n of the conversation rates. */
  readonly conversations: number;
  readonly turns: number;
  readonly failed: number;
  /**
   * Tokens plus web search when it has a price. `null` when a model the version answered with has
   * no price, or it answered no turn.
   */
  readonly cost: number | null;
  /** As in {@link WireModelDay}, for both costs. */
  readonly costAtLeast?: true;
  readonly costPerConversation: number | null;
  readonly webSearch: WireWebSearch;
  readonly up: number;
  readonly down: number;
  /** 👎 over rated answers. */
  readonly downShare: WireRate;
  /** Unanswered turns (ADR-0032's heuristic) over turns. */
  readonly unanswered: WireRate;
  /** Handoffs in any final state but `limited` over new conversations, a daily ratio within 0 and 1. */
  readonly handoffs: WireRate;
  readonly leads: number;
  /** Leads per 100 new conversations; `null` without new conversations. */
  readonly leadsPer100: number | null;
  /** The first day in the range the version answered a turn; `null` when it answered none. */
  readonly firstDay: string | null;
}

/** The `versions` action's answer: one bot's versions, the earliest to answer first. */
export interface WireVersions {
  readonly from: string;
  readonly to: string;
  readonly bot: string;
  readonly versions: readonly WireVersion[];
}
