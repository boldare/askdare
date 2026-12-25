import { z } from 'zod';
import { MAX_VERSIONS, VERSION_NAME } from '../bot/versions';
import { type EvalCase, type EvalCheckName, evalCaseSchema } from '../eval/format';
import type { ChatTokenUsage } from '../server/usage-report';
import { MESSAGE_END_REASONS, type MessageEndReason } from './events';

/*
 * `POST <basePath>/eval` (ADR-0035, decision 4): internal, between `askdare eval` and the route of
 * the same package. A request names this protocol's version; a route that doesn't know it answers
 * `not_found`, which the CLI reads as "update @boldare/askdare", as for `doctor`.
 */

export const EVAL_PROTOCOL: 1 = 1;

/**
 * The grader prompt's version (ADR-0035, decision 3), in every result: a new prompt makes earlier
 * graded verdicts incomparable, so the CLI reports graded changes against a baseline of another
 * version as "grader changed", not as regressions.
 */
export const EVAL_GRADER_VERSION: 1 = 1;

/**
 * `params.reason` of the `upstream_error` an eval call at `eval.serviceTier: 'flex'` gets when
 * OpenAI's Flex tier has no capacity: the CLI waits and tries the case again, then reports it as
 * not run, instead of stopping the run (ADR-0036, "As built in 0.8: service tier for eval only").
 */
export const FLEX_UNAVAILABLE = 'flex_unavailable';

/**
 * `params.reason` of the `upstream_error` an eval call gets when the provider's account can't pay
 * or reached its spend limit: the CLI stops at once and says so. Only an eval run
 * answers it, to a holder of `CHAT_SECRET` or a user of the console's Tests view; a visitor's turn
 * never says why it failed.
 */
export const OUT_OF_CREDIT = 'out_of_credit';

/**
 * A fingerprint the server can't compute, such as for a bot whose knowledge listing failed: the
 * CLI runs the cases it covers.
 */
export const UNKNOWN_FINGERPRINT: 'unknown' = 'unknown';

/** A fingerprint: the first 16 hex digits of a SHA-256, like a case's hash. */
export const FINGERPRINT: RegExp = /^[0-9a-f]{16}$/;

/** One run of one case. */
export interface EvalRequest {
  readonly protocol: 1;
  /** The file's bot and language, for a case that doesn't name its own. */
  readonly bot: string;
  readonly language: string;
  readonly case: EvalCase;
  /**
   * The prompt version to run (`--version`, ADR-0039), one of the bot's; without it, the bot's
   * own. The server checks it and never assigns one: eval turns skip the experiment.
   */
  readonly version?: string | undefined;
  /** Include the last answer in the result (`--answers`): for a person debugging locally. */
  readonly answer?: boolean | undefined;
}

/**
 * The prompt versions of the named bots (ADR-0039), asked once before a run: the CLI keys results
 * and baselines by version, expands `--version all`, and stops on an unknown name before any case.
 * The same request also asks for fingerprints (ADR-0035, "As built in 0.9-e1"), so the CLI reuses
 * the baseline's result of a case nothing has changed for. An older app refuses `languages` with
 * `invalid_input`, which says to run the CLI of the app's version.
 */
export interface EvalVersionsRequest {
  readonly protocol: 1;
  readonly kind: 'versions';
  readonly bots: readonly string[];
  /** The bots whose fingerprints the CLI wants, each with its cases' languages. */
  readonly languages?:
    | readonly { readonly bot: string; readonly languages: readonly string[] }[]
    | undefined;
}

/** One version and language of a bot, hashed: what a case's run depends on besides the case. */
export interface EvalFingerprint {
  readonly version: string;
  /** As the CLI sent it. */
  readonly language: string;
  /** Without the grader: for cases with deterministic checks only. Or `unknown`. */
  readonly fingerprint: string;
  /** With the grader: for cases with graded checks. Or `unknown`. */
  readonly graded: string;
}

/**
 * Each named bot the app has, with its versions, the bot's own first. Unknown bots are left out.
 * A bot named in `languages` also gets its fingerprints. Without them, every case runs.
 */
export interface EvalVersionsResult {
  readonly protocol: 1;
  readonly bots: readonly {
    readonly bot: string;
    readonly versions: readonly string[];
    readonly fingerprints?: readonly EvalFingerprint[] | undefined;
  }[];
}

/** One check's verdict, with a short reason for a failure or a warning. */
export interface EvalCheckVerdict {
  readonly check: EvalCheckName;
  readonly verdict: 'pass' | 'fail' | 'warn' | 'not_graded';
  /** At most 200 characters. */
  readonly reason?: string | undefined;
}

/** What one run answers: verdicts, sources, tools and usage; the answer only when asked. */
export interface EvalResult {
  readonly protocol: 1;
  readonly id: string;
  readonly bot: string;
  /** The prompt version that ran (ADR-0039): the requested one, else the bot's own. */
  readonly version: string;
  /**
   * The grader prompt's version (`EVAL_GRADER_VERSION`), whether or not the case had graded
   * checks. A number, so a CLI compares it with a baseline another version recorded.
   */
  readonly grader: number;
  /** Every deterministic check passed. Graded checks and warnings don't count. */
  readonly passed: boolean;
  readonly checks: readonly EvalCheckVerdict[];
  readonly warnings: readonly EvalCheckVerdict[];
  /**
   * How the last turn ended: `answered`, or `blocked` when a guardrail stopped it (the run ends at
   * the blocked turn, and the checks look at it).
   */
  readonly outcome: 'answered' | 'blocked';
  /** Why the last answer ended, when it did. */
  readonly finishReason?: MessageEndReason | undefined;
  /** Turns that ran, the last one included. */
  readonly turns: number;
  readonly citations: readonly {
    readonly index: number;
    readonly title: string;
    readonly path?: string | undefined;
  }[];
  /** The tools called in the last turn, by name, in call order. */
  readonly tools: readonly string[];
  /** Every turn's model calls, summed. */
  readonly usage: ChatTokenUsage;
  /** The model that answered the last turn. */
  readonly model: string;
  /** The grader call, when one ran: its model and tokens, apart from the turns' `usage`. */
  readonly grading?: { readonly model: string; readonly usage: ChatTokenUsage } | undefined;
  readonly durationMs: number;
  readonly answer?: string | undefined;
}

/** One run of one case. The CLI resolves nothing: the case's own `bot` and `language` win. */
export const evalRequestSchema: z.ZodType<EvalRequest> = z
  .object({
    protocol: z.literal(EVAL_PROTOCOL),
    bot: z.string().max(64),
    language: z.string().max(35),
    case: evalCaseSchema,
    version: z.string().regex(VERSION_NAME, 'must be a version name').optional(),
    answer: z.boolean().optional(),
  })
  .strict();

/**
 * The bots whose versions the CLI asks for: the bots of its case files. With `languages`, the bots
 * whose fingerprints it wants, and the languages of their cases.
 */
export const evalVersionsRequestSchema: z.ZodType<EvalVersionsRequest> = z
  .object({
    protocol: z.literal(EVAL_PROTOCOL),
    kind: z.literal('versions'),
    bots: z.array(z.string().max(64)).max(1_000),
    languages: z
      .array(
        z
          .object({
            bot: z.string().max(64),
            languages: z.array(z.string().max(35)).min(1).max(50),
          })
          .strict(),
      )
      .max(1_000)
      .optional(),
  })
  .strict();

const fingerprintValue = z
  .string()
  .refine((value) => value === UNKNOWN_FINGERPRINT || FINGERPRINT.test(value), {
    message: 'must be 16 hex digits or unknown',
  });

/** The versions as the CLI checks them, with the fingerprints when it asked for them. */
export const evalVersionsResultSchema: z.ZodType<EvalVersionsResult> = z.object({
  protocol: z.literal(EVAL_PROTOCOL),
  bots: z
    .array(
      z.object({
        bot: z.string().max(64),
        versions: z.array(z.string().regex(VERSION_NAME)).min(1).max(MAX_VERSIONS),
        fingerprints: z
          .array(
            z.object({
              version: z.string().regex(VERSION_NAME),
              language: z.string().max(35),
              fingerprint: fingerprintValue,
              graded: fingerprintValue,
            }),
          )
          .max(500)
          .optional(),
      }),
    )
    .max(1_000),
});

const usage = z.object({
  inputTokens: z.number().int().min(0),
  cachedInputTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0),
});

const CHECK_NAMES = [
  'facts',
  'cite',
  'noInventedSources',
  'notSay',
  'handoff',
  'form',
  'tools',
  'grounded',
  'reference',
  'declines',
  'rubric',
  'answerLanguage',
] as const satisfies readonly EvalCheckName[];

const check = z.object({
  check: z.enum(CHECK_NAMES),
  verdict: z.enum(['pass', 'fail', 'warn', 'not_graded']),
  reason: z.string().max(200).optional(),
});

/** What one run answers, as the CLI checks it. */
export const evalResultSchema: z.ZodType<EvalResult> = z.object({
  protocol: z.literal(EVAL_PROTOCOL),
  id: z.string().max(128),
  bot: z.string().max(64),
  /** The prompt version that ran. */
  version: z.string().regex(VERSION_NAME),
  /** The grader prompt's version, whether or not the case had graded checks. */
  grader: z.number().int().min(1),
  /** Every deterministic check passed. Graded checks and warnings don't count. */
  passed: z.boolean(),
  checks: z.array(check).max(32),
  warnings: z.array(check).max(32),
  /**
   * How the last turn ended: `answered`, or `blocked` when a guardrail stopped the turn (the run
   * ends at the blocked turn, and the checks look at it).
   */
  outcome: z.enum(['answered', 'blocked']),
  /** Why the last answer ended, when it did. */
  finishReason: z.enum(MESSAGE_END_REASONS).optional(),
  /** Turns that ran, the last one included. */
  turns: z.number().int().min(1),
  citations: z
    .array(
      z.object({
        index: z.number().int().min(1),
        title: z.string().max(200),
        path: z.string().max(1024).optional(),
      }),
    )
    .max(100),
  /** The tools called in the last turn, by name, in call order. */
  tools: z.array(z.string().max(64)).max(100),
  /** Every turn's model calls, summed. */
  usage,
  /** The model that answered the last turn. */
  model: z.string().max(200),
  /** The grader call, when one ran: its model and tokens, apart from the turns' `usage`. */
  grading: z.object({ model: z.string().max(200), usage }).optional(),
  durationMs: z.number().int().min(0),
  answer: z.string().optional(),
});
