import type { Bot } from '../bot/define-bot';
import { WEB_SEARCH_TOKENS } from '../bot/web-search';
import { AskdareError, type AskdareErrorOptions } from '../errors';
import type { TokenUsage, TurnWebSearch } from '../gateway';
import type { RateLimitStore } from './store';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CONVERSATION_TTL = 30 * DAY;
/** A form's handle lives a day; its claim a little longer. */
const FORM_CLAIM_WINDOW = DAY + HOUR;
/** An approval handle lives 10 minutes (ADR-0038); its claim a little longer. */
const APPROVAL_WINDOW = 10 * MINUTE;
const APPROVAL_CLAIM_WINDOW = APPROVAL_WINDOW + MINUTE;
/** A live channel's event is applied once within 10 minutes (ADR-0044, decision 5). */
const LIVE_EVENT_WINDOW = 10 * MINUTE;
/** `POST /live` a minute per visitor: a read every 3 seconds, the visitor's messages and room. */
const LIVE_READS_PER_MINUTE = 60;
/**
 * `POST /live` a minute per IP and bot, so many sessions from one address can't add up. An open
 * chat reads 20 times a minute at most, so 30 visible chats behind one office's address fit even
 * if none of them is quiet; a quiet one reads 4 times, and 150 of those fit.
 */
const LIVE_READS_PER_IP_PER_MINUTE = 600;
/** Inbound requests a minute per IP: a vendor sends from a few addresses, a busy team often. */
const INBOUND_PER_IP_PER_MINUTE = 600;
/** A reply from the admin console is stored once within 10 minutes (ADR-0055, decision 1). */
const CONSOLE_REPLY_WINDOW = 10 * MINUTE;
/** Replies from the admin console a minute per user, so a stolen session stays small. */
const CONSOLE_REPLIES_PER_MINUTE = 60;
/** Dictations transcribing at once, per IP and per bot, which bounds how far parallel requests can overshoot. */
const TRANSCRIPTIONS_IN_FLIGHT_PER_IP = 2;
const TRANSCRIPTIONS_IN_FLIGHT_PER_BOT = 10;
/** In-flight slots expire on their own if a process dies mid-transcription. */
const IN_FLIGHT_WINDOW = 2 * MINUTE;
/** Rough input cost of one file search chunk (about 800 tokens by default). */
const SEARCH_RESULT_TOKENS = 800;
/**
 * Input read from the prompt cache costs a tenth of other input on most models (OpenAI's prompt
 * caching guide, checked 2026-11-23), so budgets charge it at a tenth (ADR-0004).
 */
const CACHED_INPUT_DIVISOR = 10;
/**
 * Output reserved for a compaction (ADR-0029): S9's summaries took 862–1,606 tokens. Its
 * `max_output_tokens` of 20,000 is the API's minimum for the trigger, not what it spends.
 */
const COMPACTION_OUTPUT_TOKENS = 2_000;

/** The input estimate for text, before the model has counted it: high for most languages. */
const textTokens = (chars: number): number => Math.ceil(chars / 2);

/** Remembers a conversation's size in tokens, for the next turn's reservation. */
const historyKey = (conversationId: string): string => `ask:ci:${conversationId}`;

/**
 * What a turn's usage costs the budgets: cached input at a tenth, rounded up, and everything else
 * (other input, cache writes, output) at full weight. A missing or impossible cached count counts
 * as 0 cached, so the whole input is charged.
 */
export function budgetTokens(usage: TokenUsage): number {
  const reported = usage.cachedInputTokens;
  const cached = Number.isFinite(reported) ? Math.min(Math.max(reported, 0), usage.inputTokens) : 0;
  return usage.inputTokens - cached + Math.ceil(cached / CACHED_INPUT_DIVISOR) + usage.outputTokens;
}

export interface SessionLimitKeys {
  readonly clientIp: string;
  /** Set when a valid resume token proves a returning visitor; renewals are then counted per visitor. */
  readonly returningVisitorId?: string | undefined;
}

export interface TurnLimitKeys {
  readonly clientIp: string;
  readonly visitorId: string;
  readonly conversationId?: string | undefined;
  /** Characters sent to the model besides history (instructions + message), for the estimate. */
  readonly inputChars: number;
  /** Server estimate for the attached files (from their handles). */
  readonly attachmentTokens?: number;
  /** What the turn's first model call can write. Absent: the bot's `limits.maxOutputTokens`. */
  readonly maxOutputTokens?: number | undefined;
}

export type EvalTurnLimitKeys = Pick<
  TurnLimitKeys,
  'conversationId' | 'inputChars' | 'maxOutputTokens'
>;

/** What an eval run's grader call may cost, for its reservation. */
export interface EvalGradeLimitKeys {
  /** Characters of the grader's instructions and input. */
  readonly inputChars: number;
  readonly maxOutputTokens: number;
}

/** An accepted handoff, counted against its limits. */
export interface TakenHandoff {
  /** Takes the counts back, on the day they were made for. */
  giveBack(): Promise<void>;
}

export interface HandoffLimitKeys {
  readonly conversationId: string;
  /** The signed-in user's key, else the visitor's ID. */
  readonly subject: string;
  readonly clientIp: string;
}

/**
 * Who a remote call or a web search is counted for. An eval turn has neither: only the bot's count
 * applies.
 */
export interface RemoteCallKeys {
  /** The signed-in user's key, else the visitor's ID. */
  readonly subject?: string | undefined;
  readonly clientIp?: string | undefined;
}

/** Who sends a live message (ADR-0044, decision 2). */
export interface LiveMessageKeys {
  /** The signed-in user's key, else the visitor's ID. */
  readonly subject: string;
  readonly clientIp: string;
  readonly conversationId: string;
}

export interface UploadLimitKeys {
  readonly clientIp: string;
  readonly visitorId: string;
}

/** Speech seconds and an in-flight slot held for a dictation; `settle` charges the billed duration and frees the slot. */
export interface TranscriptionReservation {
  settle(seconds: number): Promise<void>;
}

/**
 * Budget held for one model call besides a turn's: a compaction after a turn, a check of a turn's
 * answer, or an eval run's grader. Without `settle`, the estimate stays charged.
 */
export interface CompactionReservation {
  /** Replaces the estimate with the call's real usage. */
  settle(usage: TokenUsage): Promise<void>;
}

/** A turn's usage; `partial` when a model call's is missing, so the real one is higher. */
export type SettledUsage = TokenUsage & { readonly partial?: true | undefined };

/** Budget held for a turn in flight. Without `settle`, the estimate stays charged. */
export interface TurnReservation {
  /**
   * Holds the budget for one more model call of this turn, before a round of tool calls, that may
   * write `maxOutputTokens`, by default as much as the turn's first call. False when a budget
   * can't cover it: the turn must then answer without tools.
   */
  extend(maxOutputTokens?: number): Promise<boolean>;
  /**
   * Replaces the estimate with real usage once the turn completed, and remembers the history the
   * next turn replays: the input of the turn's last model call (`usage.inputTokens` when absent).
   * `usage` sums every call, so after a tool round it counts the history more than once.
   *
   * With partial usage, or one that isn't a number a counter can add, the estimate stays charged,
   * and so does more when the known part is higher.
   */
  settle(usage: SettledUsage, conversationId: string, historyTokens?: number): Promise<void>;
  /**
   * Holds the budget for a compaction of the conversation after the turn (ADR-0029): the window
   * it rereads, `inputTokens`, as cached input (it reads the cache the turn just wrote), plus about
   * 2,000 output tokens. Undefined when a budget can't cover it: the conversation isn't compacted.
   */
  compaction(inputTokens: number): Promise<CompactionReservation | undefined>;
  /**
   * Holds the budget for one check of the turn's answer (ADR-0052, decision 4), on every budget
   * the turn holds: its prompt and input as text, plus all the output it may write. Undefined when
   * a budget can't cover it: the check doesn't run.
   */
  check(keys: {
    readonly inputChars: number;
    readonly maxOutputTokens: number;
  }): Promise<CompactionReservation | undefined>;
}

export interface Limits {
  checkSession(bot: Bot, keys: SessionLimitKeys): Promise<void>;
  /** Enforces rates, then atomically reserves tokens against every budget. */
  beginTurn(bot: Bot, keys: TurnLimitKeys): Promise<TurnReservation>;
  /**
   * An eval turn (ADR-0035, decision 4): no per-visitor or per-IP rates or budgets, but its tokens
   * count toward the bot's and the global daily budgets, and the kill switch stops it.
   */
  beginEvalTurn(bot: Bot, keys: EvalTurnLimitKeys): Promise<TurnReservation>;
  /**
   * The grader call of an eval run (ADR-0035, decision 3): reserved like an eval turn, against the
   * bot's and the global daily budgets, since it is real spend.
   */
  beginEvalGrade(bot: Bot, keys: EvalGradeLimitKeys): Promise<CompactionReservation>;
  /**
   * Takes a conversation for one turn and resolves to its release; `rate_limited` while another
   * turn holds it. The hold expires on its own shortly after the turn's deadline.
   */
  lockConversation(bot: Bot, conversationId: string): Promise<() => Promise<void>>;
  /** History reads and deletions: no tokens, but they still cost upstream calls. */
  checkConversationAccess(bot: Bot, visitorId: string): Promise<void>;
  /**
   * Resumed answers (`POST /resume`): no tokens, but each holds a connection and reads the turn
   * log until the answer ends. A client retries a dropped stream a few times, then reloads.
   */
  checkResume(bot: Bot, visitorId: string): Promise<void>;
  /** Ratings of answers, which each reach the app's `onFeedback`. */
  checkFeedback(bot: Bot, visitorId: string): Promise<void>;
  /**
   * Takes one handoff (ADR-0030, decision 7): per conversation, per visitor or user and per IP a
   * day, and per bot a day. Undefined when a limit refuses it; nothing is counted then. An accepted
   * one stays counted whatever its delivery does, unless it is given back: nobody was available,
   * so nobody was asked.
   */
  takeHandoff(bot: Bot, keys: HandoffLimitKeys): Promise<TakenHandoff | undefined>;
  /**
   * Takes one remote call (ADR-0038, decision 5): per visitor or user and per IP a day, and per
   * bot a day (`limits.remoteCalls`). False when a limit refuses it, or the kill switch is on;
   * nothing is counted then. A taken call stays counted whatever it does.
   */
  takeRemoteCall(bot: Bot, keys: RemoteCallKeys): Promise<boolean>;
  /** Whether the conversation has a handoff left, read without counting. */
  handoffsLeft(bot: Bot, conversationId: string): Promise<boolean>;
  /**
   * Whether the conversation has a handoff counted, read without counting: without one, no
   * handoff's form can be open in it (ADR-0056, decision 2).
   */
  handoffTaken(conversationId: string): Promise<boolean>;
  /**
   * A turn's web search counters (ADR-0038, decision 3): per bot, and per visitor or user and per
   * IP, a UTC day each. A search is counted when it starts and stays counted.
   */
  webSearches(bot: Bot, keys: RemoteCallKeys): TurnWebSearch;
  /** `POST /handoff` itself: a few requests a minute per visitor, then `rate_limited`. */
  checkHandoffRequest(bot: Bot, visitorId: string): Promise<void>;
  /** Form submissions (ADR-0031): the bot's `limits.forms*`, per visitor and per IP, a minute and a day. */
  checkFormSubmission(bot: Bot, keys: UploadLimitKeys): Promise<void>;
  /**
   * Claims a form's one submission under `key`; undefined when it was claimed already. Release it
   * when the submission fails, so the visitor can send it again.
   */
  claimForm(key: string): Promise<{ release(): Promise<void> } | undefined>;
  /**
   * Opens the 10 minutes in which the call under `key` may be approved (ADR-0038, decision 4), so
   * the history can give a reloaded card a handle for the rest of them.
   */
  openApproval(key: string): Promise<void>;
  /** The milliseconds left to approve the call under `key`; 0 once they are over, or unknown. */
  approvalLeft(key: string): Promise<number>;
  /**
   * Claims the one answer to the call under `key`; undefined when it was claimed already. Release
   * it when the answer fails before the call is answered, so the visitor can try again.
   */
  claimApproval(key: string): Promise<{ release(): Promise<void> } | undefined>;
  /**
   * `POST /live` itself (ADR-0044): reads every few seconds, per visitor and per IP, then
   * `rate_limited`. Also before a message reads a chat's state.
   */
  checkLive(
    bot: Bot,
    keys: { readonly visitorId: string; readonly clientIp: string },
  ): Promise<void>;
  /**
   * One visitor message in a live chat (ADR-0044, decision 2): `handoff.live.limits.perMinute` per
   * visitor or user and per IP, and `perConversation` for the conversation. No tokens.
   */
  takeLiveMessage(bot: Bot, keys: LiveMessageKeys): Promise<void>;
  /**
   * Adds text stored outside a turn to the conversation's size: a live chat's messages, and the
   * site's words after a press while nobody is available. The next turn's model reads it. One atomic hit, so messages from both
   * sides at once all count. It charges no budget by itself.
   */
  countLiveText(conversationId: string, chars: number): Promise<void>;
  /**
   * The inbound route of a live channel, before its signature is checked: the kill switch, whose
   * `503` makes a vendor such as Slack send the event again, then a limit per IP.
   */
  checkInbound(clientIp: string): Promise<void>;
  /**
   * Claims an inbound event's one use for 10 minutes; undefined when it was claimed already.
   * Release it when the event couldn't be applied, so the vendor's retry can.
   */
  claimLiveEvent(key: string): Promise<{ release(): Promise<void> } | undefined>;
  /**
   * Claims telling the live channel once that a chat ended (a timeout found by several requests
   * at once, or `gone`); undefined when it was claimed already. Release it when the end couldn't
   * be recorded, so a later request tries again.
   */
  claimLiveEnd(key: string): Promise<{ release(): Promise<void> } | undefined>;
  /**
   * Claims a reply from the admin console for 10 minutes (ADR-0055), so sending it again after a
   * lost answer stores it once. Undefined when it was claimed already. The kill switch throws
   * `bot_unavailable` first. Release it when nothing was stored, so a retry can.
   */
  claimConsoleReply(key: string): Promise<{ release(): Promise<void> } | undefined>;
  /** Marks the reply under `key` as stored for 10 minutes, so a duplicate answers `stored`. */
  markConsoleReply(key: string): Promise<void>;
  /** Whether the reply under `key` is marked as stored. */
  consoleReplyStored(key: string): Promise<boolean>;
  /** One reply from the admin console: 60 a minute per user, then `rate_limited`. */
  takeConsoleReply(subject: string): Promise<void>;
  /** File uploads: no tokens until sent (then reserved with the turn), but they use storage. */
  checkUpload(bot: Bot, keys: UploadLimitKeys): Promise<void>;
  /** Dictations: rate per visitor, then the longest allowed duration reserved against daily speech budgets. */
  beginTranscription(bot: Bot, keys: UploadLimitKeys): Promise<TranscriptionReservation>;
  /** `askdare doctor` runs, which make small OpenAI requests: a few per minute for the whole app. */
  checkDoctor(): Promise<void>;
  /** The kill switch, for every console request (ADR-0032). */
  checkAdmin(): void;
  /** A console sign-in, before its credential is read: 5 a minute per IP (ADR-0032, decision 8). */
  checkAdminSignIn(clientIp: string): Promise<void>;
  /**
   * A console sign-in with a wrong credential: 20 an hour across the app. Only these count, so
   * nobody without a credential can use up the sign-ins of the team.
   */
  countFailedAdminSignIn(): Promise<void>;
}

export interface LimitsOptions {
  readonly store: RateLimitStore;
  /**
   * Input plus output tokens per UTC day across all bots, with input read from the prompt cache
   * counted at a tenth. Unlimited when absent.
   */
  readonly globalDailyTokens?: number | undefined;
  /** When it returns true, every bot answers `bot_unavailable` (ASKDARE_DISABLED). */
  readonly disabled?: () => boolean;
  /**
   * Told once per UTC day and instance when a bot-wide or global budget runs out, so the operator
   * learns the chat stopped answering. Per-visitor and per-IP budgets are not reported.
   */
  readonly onExhausted?: ((message: string) => void) | undefined;
  /** Clock in ms, for tests. */
  readonly now?: () => number;
}

/** A daily or per-conversation count, such as handoffs or remote calls. */
interface Counter {
  readonly key: string;
  readonly windowMs: number;
  readonly limit: number;
  /** For the operator when this count runs out; absent for per-visitor and per-IP counts. */
  readonly exhausted?: string;
}

interface Budget {
  readonly key: string;
  readonly limit: number;
  /** For the operator when this budget runs out; absent for per-IP budgets. */
  readonly exhausted?: string;
}

/**
 * Bounds what an anonymous visitor can cost (ADR-0004). Each turn first passes request-rate limits,
 * then reserves an estimate (expected input + what the call can write) against the bot, per-IP and
 * global daily budgets. The reservation is atomic, so concurrent turns can't overshoot, and it
 * stays charged when a turn is aborted or fails, so disconnecting early saves the attacker nothing.
 */
export function createLimits(options: LimitsOptions): Limits {
  const { store } = options;
  const now = options.now ?? Date.now;

  const assertEnabled = (): void => {
    if (options.disabled?.()) throw new AskdareError('bot_unavailable');
  };

  /** The one use of a key: the first `hit` takes it; a later one refunds itself and gets none. */
  const claimOnce = async (
    claim: string,
    windowMs: number,
  ): Promise<{ release(): Promise<void> } | undefined> => {
    const { count } = await store.hit(claim, windowMs, 1);
    const release = async (): Promise<void> => {
      await store.hit(claim, windowMs, -1);
    };
    if (count > 1) {
      await release();
      return undefined;
    }
    return { release };
  };

  const enforce = async (
    key: string,
    windowMs: number,
    limit: number,
    custom?: Pick<AskdareErrorOptions, 'message' | 'key'>,
  ) => {
    const { count, resetMs } = await store.hit(key, windowMs, 1);
    if (count > limit) {
      throw new AskdareError('rate_limited', {
        retryAfterMs: Math.max(resetMs, 1000),
        ...custom,
      });
    }
  };

  const day = (): string => new Date(now()).toISOString().slice(0, 10);
  const untilMidnight = (): number => Date.parse(`${day()}T00:00:00Z`) + DAY - now();

  /** The budgets a turn reserves against; an eval turn has no client IP, so no per-IP budget. */
  const budgets = (bot: Bot, clientIp: string | undefined): Budget[] => [
    {
      key: `ask:t:${bot.id}:${day()}`,
      limit: bot.limits.dailyTokens,
      exhausted: `The daily token budget of bot "${bot.id}" (limits.dailyTokens) is used up until 00:00 UTC.`,
    },
    ...(clientIp === undefined
      ? []
      : [{ key: `ask:ti:${bot.id}:${clientIp}:${day()}`, limit: bot.limits.dailyTokensPerIp }]),
    ...(options.globalDailyTokens === undefined
      ? []
      : [
          {
            key: `ask:tg:${day()}`,
            limit: options.globalDailyTokens,
            exhausted:
              'The global daily token budget (globalDailyTokens) is used up until 00:00 UTC.',
          },
        ]),
  ];

  /**
   * Reserves one model call of a turn against `list` and returns the turn's reservation. Every
   * call re-reads the history, the message and its files, so a tool round reserves another call
   * (`extend`) only when it happens.
   */
  const startTurn = async (
    bot: Bot,
    list: readonly Budget[],
    keys: Pick<
      TurnLimitKeys,
      'conversationId' | 'inputChars' | 'attachmentTokens' | 'maxOutputTokens'
    >,
    historyTokens: number,
  ): Promise<TurnReservation> => {
    const { limits } = bot;
    const firstOutput = keys.maxOutputTokens ?? limits.maxOutputTokens;
    const own = (output: number): number =>
      textTokens(keys.inputChars) +
      output +
      (keys.attachmentTokens ?? 0) +
      (bot.knowledge ? bot.knowledge.maxResults * SEARCH_RESULT_TOKENS : 0);
    // The content of every search the turn may run, once: `perTurn` bounds them across its calls
    // (ADR-0038, decision 3). Settled with the rest on real usage.
    const searches = bot.webSearch ? bot.webSearch.limits.perTurn * WEB_SEARCH_TOKENS : 0;
    const perCall = (output: number): number => historyTokens + own(output);
    /**
     * What one call that may write `output` holds of a budget. A long history can be more than a
     * whole day's budget (a live chat of 100 long messages, or a low budget). Held in full it would
     * refuse every turn, and only a turn's real usage corrects it. So it brings a turn to three
     * quarters of each budget at most: a day that others began still has room for it, and never
     * for two such turns at once. By each budget's own size, so the share of one address doesn't
     * shrink what the bot's budget holds for many.
     */
    const callShare =
      (output: number) =>
      ({ limit }: Budget): number =>
        Math.min(perCall(output), Math.max(own(output), Math.floor(limit * 0.75) - searches));
    const first = (budget: Budget): number => callShare(firstOutput)(budget) + searches;
    await reserve(list, first);
    /** What the turn holds of each budget, until its real usage replaces it. */
    const reserved = new Map(list.map((budget) => [budget, first(budget)]));

    return {
      async extend(maxOutputTokens = firstOutput) {
        const share = callShare(maxOutputTokens);
        try {
          await reserve(list, share);
        } catch (error) {
          if (error instanceof AskdareError && error.code === 'budget_exceeded') return false;
          throw error;
        }
        for (const [budget, held] of reserved) reserved.set(budget, held + share(budget));
        return true;
      },
      async settle(usage, conversationId, historyTokens = usage.inputTokens) {
        const counted = budgetTokens(usage);
        const valid = Number.isSafeInteger(counted) && counted >= 0;
        const known = valid && usage.partial !== true;
        // Unknown or partial usage keeps at least what the turn holds of each budget.
        const charged = (held: number): number =>
          known ? counted : Math.max(held, valid ? counted : 0);
        // Read first: a live message counted from here on (`countLiveText`) stays in the sum.
        const inputKey = historyKey(conversationId);
        const previous = (await store.hit(inputKey, CONVERSATION_TTL, 0)).count;
        await Promise.all(
          Array.from(reserved, ([{ key }, held]) => store.hit(key, 2 * DAY, charged(held) - held)),
        );
        // Remember the conversation's size so the next turn's estimate includes its history. The
        // estimate charges it at full weight, so it holds enough when the cache has gone cold.
        const history = known
          ? historyTokens
          : Math.max(perCall(firstOutput), valid ? historyTokens : 0);
        await store.hit(inputKey, CONVERSATION_TTL, history - previous);
        if (!keys.conversationId) await store.hit(`ask:c:${conversationId}`, CONVERSATION_TTL, 1);
      },
      compaction: (inputTokens) =>
        holdCall(
          list,
          budgetTokens({
            inputTokens,
            cachedInputTokens: inputTokens,
            cacheWriteTokens: 0,
            outputTokens: COMPACTION_OUTPUT_TOKENS,
            reasoningTokens: 0,
          }),
        ),
      check: ({ inputChars, maxOutputTokens }) =>
        holdCall(list, textTokens(inputChars) + maxOutputTokens),
    };
  };

  /**
   * Holds `estimate` on every budget of `list` for one model call after a turn. Undefined, and
   * nothing held, when a budget can't cover it.
   */
  const holdCall = async (
    list: readonly Budget[],
    estimate: number,
  ): Promise<CompactionReservation | undefined> => {
    try {
      await reserve(list, () => estimate);
    } catch (error) {
      if (error instanceof AskdareError && error.code === 'budget_exceeded') return undefined;
      throw error;
    }
    return {
      async settle(usage) {
        const actual = budgetTokens(usage);
        await Promise.all(list.map((budget) => store.hit(budget.key, 2 * DAY, actual - estimate)));
      },
    };
  };

  const giveBack = async (counters: readonly Counter[]): Promise<void> => {
    await Promise.all(counters.map((item) => store.hit(item.key, item.windowMs, -1)));
  };

  /**
   * Counts one against each counter, in order. When one is over its limit, refunds all and
   * returns false; a bot-wide one reports once a day.
   */
  const take = async (counters: readonly Counter[]): Promise<boolean> => {
    const taken: Counter[] = [];
    for (const counter of counters) {
      const { count } = await store.hit(counter.key, counter.windowMs, 1);
      taken.push(counter);
      if (count > counter.limit) {
        await giveBack(taken);
        if (counter.exhausted) report(counter.key, counter.exhausted);
        return false;
      }
    }
    return true;
  };

  // Budgets already reported as exhausted. Their keys carry the day, so each day reports anew.
  const reported = new Set<string>();
  const report = (key: string, message: string): void => {
    if (reported.has(key)) return;
    if (reported.size > 1_000) reported.clear(); // a few keys a day; never grows unbounded
    reported.add(key);
    options.onExhausted?.(message);
  };
  /** Takes each budget's `share` from all of them, or from none when one hasn't got it. */
  const reserve = async (
    list: readonly Budget[],
    share: (budget: Budget) => number,
  ): Promise<void> => {
    const charged: Budget[] = [];
    for (const budget of list) {
      const { count } = await store.hit(budget.key, 2 * DAY, share(budget));
      charged.push(budget);
      if (count > budget.limit) {
        await Promise.all(charged.map((item) => store.hit(item.key, 2 * DAY, -share(item))));
        if (budget.exhausted) report(budget.key, budget.exhausted);
        throw new AskdareError('budget_exceeded', {
          retryAfterMs: Math.max(untilMidnight(), 1000),
        });
      }
    }
  };

  return {
    async checkSession(bot, keys) {
      assertEnabled();
      if (keys.returningVisitorId) {
        await enforce(`ask:sv:${bot.id}:${keys.returningVisitorId}`, HOUR, 12);
      } else {
        await enforce(`ask:s:${bot.id}:${keys.clientIp}`, HOUR, bot.limits.sessionsPerIpPerHour);
      }
    },

    async checkDoctor() {
      assertEnabled();
      await enforce('ask:doctor', MINUTE, 3);
    },

    checkAdmin() {
      assertEnabled();
    },

    async checkAdminSignIn(clientIp) {
      assertEnabled();
      await enforce(`ask:as:${clientIp}`, MINUTE, 5);
    },

    async countFailedAdminSignIn() {
      await enforce('ask:as', HOUR, 20);
    },

    async checkConversationAccess(bot, visitorId) {
      assertEnabled();
      await enforce(`ask:r:${bot.id}:${visitorId}`, MINUTE, 20);
    },

    async checkResume(bot, visitorId) {
      assertEnabled();
      await enforce(`ask:rs:${bot.id}:${visitorId}`, MINUTE, 30);
    },

    async checkFeedback(bot, visitorId) {
      assertEnabled();
      await enforce(`ask:f:${bot.id}:${visitorId}`, MINUTE, 20);
    },

    async takeHandoff(bot, keys) {
      assertEnabled();
      const limits = bot.handoff?.limits;
      if (!limits) return undefined;
      const counters: Counter[] = [
        {
          key: `ask:hc:${keys.conversationId}`,
          windowMs: CONVERSATION_TTL,
          limit: limits.perConversation,
        },
        {
          key: `ask:hv:${bot.id}:${keys.subject}:${day()}`,
          windowMs: 2 * DAY,
          limit: limits.perVisitorPerDay,
        },
        {
          key: `ask:hi:${bot.id}:${keys.clientIp}:${day()}`,
          windowMs: 2 * DAY,
          limit: limits.perVisitorPerDay,
        },
        {
          key: `ask:hb:${bot.id}:${day()}`,
          windowMs: 2 * DAY,
          limit: limits.perBotPerDay,
          exhausted: `The daily handoff limit of bot "${bot.id}" (handoff.limits.perBotPerDay) is used up until 00:00 UTC.`,
        },
      ];
      return (await take(counters)) ? { giveBack: () => giveBack(counters) } : undefined;
    },
    async takeRemoteCall(bot, keys) {
      if (options.disabled?.()) return false;
      const limits = bot.limits.remoteCalls;
      return take([
        ...(keys.subject === undefined
          ? []
          : [
              {
                key: `ask:xv:${bot.id}:${keys.subject}:${day()}`,
                windowMs: 2 * DAY,
                limit: limits.perVisitorPerDay,
              },
            ]),
        ...(keys.clientIp === undefined
          ? []
          : [
              {
                key: `ask:xi:${bot.id}:${keys.clientIp}:${day()}`,
                windowMs: 2 * DAY,
                limit: limits.perVisitorPerDay,
              },
            ]),
        {
          key: `ask:xb:${bot.id}:${day()}`,
          windowMs: 2 * DAY,
          limit: limits.perBotPerDay,
          exhausted: `The daily remote call limit of bot "${bot.id}" (limits.remoteCalls.perBotPerDay) is used up until 00:00 UTC; its httpTool and MCP calls fail until then.`,
        },
      ]);
    },
    async handoffsLeft(bot, conversationId) {
      const limit = bot.handoff?.limits.perConversation ?? 0;
      const { count } = await store.hit(`ask:hc:${conversationId}`, CONVERSATION_TTL, 0);
      return count < limit;
    },
    async handoffTaken(conversationId) {
      const { count } = await store.hit(`ask:hc:${conversationId}`, CONVERSATION_TTL, 0);
      return count > 0;
    },
    webSearches(bot, keys) {
      const limits = bot.webSearch?.limits;
      // Read per call: a turn may run past midnight.
      const counters = () => [
        {
          key: `ask:wb:${bot.id}:${day()}`,
          limit: limits?.perBotPerDay ?? 0,
          exhausted: `The daily web search limit of bot "${bot.id}" (webSearch.limits.perBotPerDay) is used up until 00:00 UTC.`,
        },
        ...(keys.subject === undefined
          ? []
          : [
              {
                key: `ask:wv:${bot.id}:${keys.subject}:${day()}`,
                limit: limits?.perVisitorPerDay ?? 0,
              },
            ]),
        ...(keys.clientIp === undefined
          ? []
          : [
              {
                key: `ask:wi:${bot.id}:${keys.clientIp}:${day()}`,
                limit: limits?.perVisitorPerDay ?? 0,
              },
            ]),
      ];
      return {
        async left() {
          if (options.disabled?.()) return 0;
          const counts = await Promise.all(
            counters().map(async (counter) => {
              const { count } = await store.hit(counter.key, 2 * DAY, 0);
              return counter.limit - count;
            }),
          );
          return Math.max(0, Math.min(...counts));
        },
        async count(searches) {
          // Each counter is tried, so a store error on one still counts the search on the others.
          const results = await Promise.allSettled(
            counters().map(async (counter) => {
              const { count } = await store.hit(counter.key, 2 * DAY, searches);
              if (count >= counter.limit && counter.exhausted && !reported.has(counter.key)) {
                if (reported.size > 1_000) reported.clear();
                reported.add(counter.key);
                options.onExhausted?.(counter.exhausted);
              }
            }),
          );
          const failed = results.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
        },
      };
    },
    async checkHandoffRequest(bot, visitorId) {
      assertEnabled();
      await enforce(`ask:hr:${bot.id}:${visitorId}`, MINUTE, 5);
    },
    async checkFormSubmission(bot, keys) {
      assertEnabled();
      const { limits } = bot;
      await enforce(`ask:fv:${bot.id}:${keys.visitorId}`, MINUTE, limits.formsPerVisitorPerMinute);
      await enforce(`ask:fi:${bot.id}:${keys.clientIp}`, MINUTE, limits.formsPerIpPerMinute);
      await enforce(
        `ask:fvd:${bot.id}:${keys.visitorId}:${day()}`,
        2 * DAY,
        limits.formsPerVisitorPerDay,
      );
      await enforce(
        `ask:fid:${bot.id}:${keys.clientIp}:${day()}`,
        2 * DAY,
        limits.formsPerIpPerDay,
      );
    },
    claimForm: (key) => claimOnce(`ask:fs:${key}`, FORM_CLAIM_WINDOW),
    async openApproval(key) {
      await store.hit(`ask:ao:${key}`, APPROVAL_WINDOW, 1);
    },
    async approvalLeft(key) {
      const { count, resetMs } = await store.hit(`ask:ao:${key}`, APPROVAL_WINDOW, 0);
      return count > 0 ? Math.max(0, resetMs) : 0;
    },
    claimApproval: (key) => claimOnce(`ask:ac:${key}`, APPROVAL_CLAIM_WINDOW),
    async checkLive(bot, keys) {
      assertEnabled();
      // The visitor's own first: past it, one visitor uses up nothing of the address they share.
      await enforce(`ask:lr:${bot.id}:${keys.visitorId}`, MINUTE, LIVE_READS_PER_MINUTE);
      await enforce(`ask:lri:${bot.id}:${keys.clientIp}`, MINUTE, LIVE_READS_PER_IP_PER_MINUTE);
    },
    async takeLiveMessage(bot, keys) {
      assertEnabled();
      const limits = bot.handoff?.live?.limits;
      if (!limits) throw new AskdareError('not_found');
      await enforce(`ask:lv:${bot.id}:${keys.subject}`, MINUTE, limits.perMinute);
      await enforce(`ask:li:${bot.id}:${keys.clientIp}`, MINUTE, limits.perMinute);
      await enforce(`ask:lc:${keys.conversationId}`, CONVERSATION_TTL, limits.perConversation);
    },
    async countLiveText(conversationId, chars) {
      await store.hit(historyKey(conversationId), CONVERSATION_TTL, textTokens(chars));
    },
    async checkInbound(clientIp) {
      assertEnabled();
      await enforce(`ask:ib:${clientIp}`, MINUTE, INBOUND_PER_IP_PER_MINUTE);
    },
    claimLiveEvent: (key) => claimOnce(`ask:le:${key}`, LIVE_EVENT_WINDOW),
    claimLiveEnd: (key) => claimOnce(`ask:ln:${key}`, CONVERSATION_TTL),
    async claimConsoleReply(key) {
      assertEnabled();
      return claimOnce(`ask:kc:${key}`, CONSOLE_REPLY_WINDOW);
    },
    async markConsoleReply(key) {
      await store.hit(`ask:km:${key}`, CONSOLE_REPLY_WINDOW, 1);
    },
    async consoleReplyStored(key) {
      const { count } = await store.hit(`ask:km:${key}`, CONSOLE_REPLY_WINDOW, 0);
      return count > 0;
    },
    async takeConsoleReply(subject) {
      assertEnabled();
      await enforce(`ask:kr:${subject}`, MINUTE, CONSOLE_REPLIES_PER_MINUTE);
    },
    async checkUpload(bot, keys) {
      assertEnabled();
      await enforce(
        `ask:uv:${bot.id}:${keys.visitorId}`,
        HOUR,
        bot.limits.uploadsPerVisitorPerHour,
      );
      await enforce(`ask:ui:${bot.id}:${keys.clientIp}`, HOUR, bot.limits.uploadsPerIpPerHour);
      await enforce(`ask:ud:${bot.id}:${day()}`, DAY, bot.limits.uploadsPerDay);
    },

    async beginTranscription(bot, keys) {
      assertEnabled();
      const { limits } = bot;
      await enforce(
        `ask:tv:${bot.id}:${keys.visitorId}`,
        HOUR,
        limits.transcriptionsPerVisitorPerHour,
      );
      const slots = [
        { key: `ask:tfi:${bot.id}:${keys.clientIp}`, limit: TRANSCRIPTIONS_IN_FLIGHT_PER_IP },
        { key: `ask:tfb:${bot.id}`, limit: TRANSCRIPTIONS_IN_FLIGHT_PER_BOT },
      ];
      const taken: { readonly key: string }[] = [];
      const release = () =>
        Promise.all(taken.map((slot) => store.hit(slot.key, IN_FLIGHT_WINDOW, -1)));
      for (const slot of slots) {
        const { count } = await store.hit(slot.key, IN_FLIGHT_WINDOW, 1);
        taken.push(slot);
        if (count > slot.limit) {
          await release();
          throw new AskdareError('rate_limited', {
            retryAfterMs: 5_000,
            message: 'Another dictation is still being transcribed. Please try again in a moment.',
            key: 'error.dictationBusy',
          });
        }
      }
      const reserved = bot.voice?.maxSeconds ?? 60;
      const list: Budget[] = [
        {
          key: `ask:vs:${bot.id}:${day()}`,
          limit: limits.voiceSecondsPerDay,
          exhausted: `The daily speech budget of bot "${bot.id}" (limits.voiceSecondsPerDay) is used up until 00:00 UTC.`,
        },
        {
          key: `ask:vsi:${bot.id}:${keys.clientIp}:${day()}`,
          limit: limits.voiceSecondsPerIpPerDay,
        },
      ];
      try {
        await reserve(list, () => reserved);
      } catch (error) {
        await release();
        // Only speech is used up: typing still works, so say that rather than "unavailable".
        if (error instanceof AskdareError && error.code === 'budget_exceeded') {
          throw new AskdareError('budget_exceeded', {
            retryAfterMs: Math.max(untilMidnight(), 1000),
            message: 'Dictation is unavailable for the rest of the day. You can still type.',
            key: 'error.dictationBudget',
          });
        }
        throw error;
      }
      return {
        async settle(seconds) {
          // Whole seconds: shared stores count in integers.
          const difference = Math.ceil(seconds) - reserved;
          await Promise.all([
            ...list.map((budget) => store.hit(budget.key, 2 * DAY, difference)),
            release(),
          ]);
        },
      };
    },

    async lockConversation(bot, conversationId) {
      // Past the deadline, in case a process dies mid-turn and never releases it.
      const holdMs = bot.limits.turnTimeoutMs + MINUTE;
      // A counter's window starts at its first hit and stays, so one key would protect a turn only
      // for what an earlier turn left of it. A turn holds the key of this stretch of time and the
      // next one's instead: it is held for `holdMs` at least and twice that at most, and a late
      // release can't reach the keys of turns after it.
      const stretch = Math.floor(now() / holdMs);
      const hit = (index: number, amount: number) =>
        store.hit(`ask:cf:${conversationId}:${index}`, 2 * holdMs, amount);
      const release = async (): Promise<void> => {
        await Promise.all([hit(stretch, -1), hit(stretch + 1, -1)]);
      };
      // One after the other: of two turns that start together, the first key picks one.
      let held = (await hit(stretch, 1)).count > 1;
      if (held) {
        await hit(stretch, -1);
      } else {
        try {
          held = (await hit(stretch + 1, 1)).count > 1;
        } catch (error) {
          await hit(stretch, -1).catch(() => undefined);
          throw error;
        }
        if (held) await release();
      }
      if (held) {
        throw new AskdareError('rate_limited', {
          retryAfterMs: 5_000,
          message:
            'The previous answer in this conversation is still on its way. Please wait a moment.',
          key: 'error.rate_limited',
        });
      }
      return release;
    },

    async beginTurn(bot, keys) {
      assertEnabled();
      const { limits } = bot;
      await enforce(
        `ask:mv:${bot.id}:${keys.visitorId}`,
        MINUTE,
        limits.messagesPerVisitorPerMinute,
      );
      await enforce(`ask:mi:${bot.id}:${keys.clientIp}`, MINUTE, limits.messagesPerIpPerMinute);
      let historyTokens = 0;
      if (keys.conversationId) {
        await enforce(`ask:c:${keys.conversationId}`, CONVERSATION_TTL, limits.maxTurns, {
          message: 'This conversation is too long. Please start a new one.',
          key: 'error.conversationTooLong',
        });
        historyTokens = (await store.hit(historyKey(keys.conversationId), CONVERSATION_TTL, 0))
          .count;
      } else {
        await enforce(`ask:cc:${bot.id}:${keys.clientIp}`, HOUR, limits.conversationsPerIpPerHour);
      }

      return startTurn(bot, budgets(bot, keys.clientIp), keys, historyTokens);
    },

    async beginEvalTurn(bot, keys) {
      assertEnabled();
      const historyTokens = keys.conversationId
        ? (await store.hit(historyKey(keys.conversationId), CONVERSATION_TTL, 0)).count
        : 0;
      return startTurn(bot, budgets(bot, undefined), keys, historyTokens);
    },

    async beginEvalGrade(bot, keys) {
      assertEnabled();
      const list = budgets(bot, undefined);
      const estimate = Math.ceil(keys.inputChars / 2) + keys.maxOutputTokens;
      await reserve(list, () => estimate);
      return {
        async settle(usage) {
          const actual = budgetTokens(usage);
          await Promise.all(
            list.map((budget) => store.hit(budget.key, 2 * DAY, actual - estimate)),
          );
        },
      };
    },
  };
}
