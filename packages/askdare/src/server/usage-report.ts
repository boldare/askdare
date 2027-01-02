import type { ErrorCode, MessageEndReason } from '../protocol/events';

/** Tokens one turn used, summed over its model calls, as OpenAI reports them. */
export interface ChatTokenUsage {
  readonly inputTokens: number;
  /** Input tokens read from the prompt cache; part of `inputTokens`. */
  readonly cachedInputTokens: number;
  /** Input tokens written to the prompt cache; part of `inputTokens`. */
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  /** Output tokens spent on reasoning; part of `outputTokens`. */
  readonly reasoningTokens: number;
}

/**
 * One tool call of a turn. Its arguments, result, URL and headers are never reported (ADR-0038,
 * decision 5).
 */
export interface ChatToolCallReport {
  readonly name: string;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  readonly durationMs: number;
  readonly outcome: 'ok' | 'error' | 'timeout';
  /**
   * What the call reached: `function` (a `defineTool` or a reserved tool such as
   * `search_knowledge`), `http` (an `httpTool`), `mcp` (an MCP server's tool) or `web_search`.
   * Since 0.8.
   */
  readonly kind: 'function' | 'http' | 'mcp' | 'web_search';
  /**
   * For `http`: the remote server's status code, when it answered, also for a failed call (a
   * `404`, a `302` that wasn't followed). Absent when the request never got an answer.
   */
  readonly status?: number | undefined;
}

/**
 * The compaction after a turn (ADR-0029), when one was due: the turn's last model call read at
 * least `limits.compactAt` input tokens in a conversation store that keeps the items. Its usage is
 * apart from the turn's own.
 */
export interface ChatCompactionReport {
  /**
   * - `compacted`: the summary was stored, and the next turns replay from it;
   * - `conflict`: the visitor wrote again before it was stored, so it was dropped; a later turn
   *   compacts again;
   * - `skipped`: no request was made: a budget couldn't cover it, or the conversation stopped
   *   compacting because each summary left too large a floor;
   * - `failed`: the request failed or returned no summary; a later turn tries again.
   */
  readonly outcome: 'compacted' | 'conflict' | 'skipped' | 'failed';
  /** What the compaction request used, as OpenAI reported it; zero when none finished. */
  readonly usage: ChatTokenUsage;
  readonly durationMs: number;
}

/**
 * One check of a turn's answer (ADR-0052, decision 10). Labels and counters only, never the
 * answer, an amount, a matched word or the checking model's reasoning. Narrow by `kind`: later
 * checks add entries of their own.
 */
export interface ChatCheckReport {
  readonly kind: 'commitments';
  /**
   * - `passed`: the answer was shown as written.
   * - `replaced`: the visitor got the site's fixed text.
   * - `would_replace`: in `observe`, what `enforce` would have replaced.
   * - `failed`: the check couldn't run.
   */
  readonly outcome: 'passed' | 'replaced' | 'would_replace' | 'failed';
  /** Whether the rules in code or the check's model decided. */
  readonly by: 'rules' | 'model';
  readonly topics: readonly ('price' | 'refund' | 'rule')[];
  /** The model that checked, when one was called. */
  readonly model?: string | undefined;
  /** What the check's model used. Apart from the turn's `usage`, like a compaction's. */
  readonly usage?: ChatTokenUsage | undefined;
  readonly durationMs: number;
}

/**
 * One chat turn, as `onUsage` receives it (ADR-0012). It carries counters, timings and
 * pseudonyms only: never message text, tool arguments or results, IP addresses or raw IDs.
 */
export interface ChatUsageReport {
  readonly bot: string;
  /**
   * The prompt version that answered (ADR-0039): the bot's `version`, `default` unless named, or
   * the one its experiment gave the conversation.
   */
  readonly version: string;
  /**
   * Who ran the turn: a visitor's `chat`, the console's playground (`console`) or `askdare eval`
   * (`eval`), so cost tracking can tell them apart. Always set by askdare since 0.8.
   */
  readonly source?: 'chat' | 'console' | 'eval' | undefined;
  /**
   * The model that answered, as its provider reports it, also when another model took over after a
   * refusal, and the fallback's after a move. When none answered, the bot's model, or the
   * fallback's after a move.
   */
  readonly model: string;
  /**
   * Set when the bot's own model failed for a while on the turn's first call, and the turn moved to
   * the model `fallback` named (ADR-0047, decision 10). `provider` is `openai`, or the profile's or
   * adapter's ID.
   */
  readonly fallbackFrom?: { readonly model: string; readonly provider: string } | undefined;
  /** A pseudonym (HMAC) of the conversation; undefined when none was created. */
  readonly conversation: string | undefined;
  /**
   * A pseudonym (HMAC) of the signed-in user's ID, or of the visitor's when nobody is signed in:
   * the same value OpenAI gets as `safety_identifier`.
   */
  readonly visitor: string;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  readonly durationMs: number;
  /** `stopped` when the turn was aborted before it could answer. */
  readonly outcome: 'completed' | 'stopped' | 'failed';
  /** Why the answer ended, when it did. */
  readonly finishReason?: MessageEndReason | undefined;
  /** The stable error code, when the turn failed. */
  readonly errorCode?: ErrorCode | undefined;
  /**
   * What the provider reported for the model calls that finished, every attempt of a call included.
   * Less than billed if one broke off.
   */
  readonly usage: ChatTokenUsage;
  /**
   * Each model's part of `usage`, when more than one model ran in the turn, such as a model that
   * declined and the one that took over (`refusalFallback` in `@boldare/askdare-anthropic`). The
   * parts sum to `usage`. Absent when one model ran: then all of `usage` is `model`'s.
   */
  readonly usageByModel?:
    | readonly { readonly model: string; readonly usage: ChatTokenUsage }[]
    | undefined;
  /** Model calls in the turn: one, plus one after each round of tool calls. */
  readonly steps: number;
  readonly tools: readonly ChatToolCallReport[];
  /**
   * Web searches the turn ran, as OpenAI bills them (ADR-0038): multiply by the fee per call to
   * price them; their content tokens are already in `usage`. Always set by askdare since 0.8, 0
   * for a bot without `webSearch`.
   */
  readonly webSearchCalls?: number | undefined;
  /**
   * What the provider says it charged for the turn, in US dollars (ADR-0042). Set only when every
   * model call of the turn reported a charge, so it is never a partial sum. Absent on OpenAI, which
   * reports none, for a turn whose call was tried again because the first attempt got no answer,
   * and for calls on your own upstream key at OpenRouter. It leaves out the checks.
   */
  readonly costUsd?: number | undefined;
  /**
   * The compaction after the turn, when one was due (`limits.compactAt`). The report then comes
   * once it has ended, up to a minute and a half after the turn.
   */
  readonly compaction?: ChatCompactionReport | undefined;
  /**
   * The checks of the turn's answer (ADR-0052, decision 10), when the bot has any. Their usage is
   * apart from `usage`, `usageByModel` and `costUsd`, like a compaction's.
   */
  readonly checks?: readonly ChatCheckReport[] | undefined;
}

/**
 * The provider's ID on the reports of a bot that runs on a provider profile or an adapter, for
 * `@boldare/askdare-otel`'s `gen_ai.provider.name`. Absent on OpenAI. Not in the public type:
 * ADR-0042, decision 10 lists no name for it.
 */
export const providerField = (gateway: {
  readonly provider?: string | undefined;
}): { readonly provider?: string } =>
  gateway.provider === undefined ? {} : { provider: gateway.provider };
