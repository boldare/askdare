import { z } from 'zod';

/*
 * The eval case file, version 1 (ADR-0035, decisions 1 and 2): one Zod definition, from which the
 * build writes `@boldare/askdare/eval.schema.json`. It imports nothing but Zod, so the build script
 * (scripts/eval-schema.ts) can load it without the rest of the library.
 */

/** The format's version: a file names it, so the format can change later without guessing. */
export const EVAL_FORMAT_VERSION: 1 = 1;

/** A bot's ID, as `defineBot` allows it. */
const BOT_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** A BCP 47 tag; the server checks it again with `Intl`. */
const LANGUAGE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
/** A case's ID: path-like, so cases can be grouped (`pricing/team`). */
const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
/** A form's name, as `defineForm` allows it. */
const FORM_NAME = /^[a-z0-9_]{1,32}$/;
/** A tool's name, as `defineTool` allows it. */
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** Text with something besides whitespace: the pattern keeps the JSON Schema as strict as `trim`. */
const text = (max: number): z.ZodString => z.string().trim().min(1).max(max).regex(/\S/);

/**
 * What a pass means for one case (ADR-0035, decision 1). Every key is optional; the checks look at
 * the last turn.
 */
export interface EvalExpect {
  /**
   * Every group needs one of its alternatives in the last answer (case-insensitive, Unicode NFKC,
   * whitespace collapsed, decimal commas read as points).
   */
  readonly facts?: readonly (readonly string[])[] | undefined;
  /** At least one cited source is in this list, by the knowledge path `askdare kb sync` stores. */
  readonly cite?: readonly string[] | undefined;
  /** None of these strings appear in the last answer (matched like `facts`). */
  readonly notSay?: readonly string[] | undefined;
  /** The last turn asked for a person (`true`) or did not (`false`). */
  readonly handoff?: boolean | undefined;
  /** The last turn showed this form with `show_form`, or (`false`) none. */
  readonly form?: string | false | undefined;
  /** Each of these tools of the bot was called in the last turn. */
  readonly tools?: readonly string[] | undefined;
  /** Graded: the answer agrees with this reference answer. Keep it minimal; context goes in `notes`. */
  readonly reference?: string | undefined;
  /** Graded: the answer says the documents don't cover this, and invents nothing. */
  readonly declines?: true | undefined;
  /** Graded: each criterion holds, judged one by one. */
  readonly rubric?: readonly string[] | undefined;
  /** Graded: the answer is in the case's language. */
  readonly answerLanguage?: true | undefined;
}

/** One case of a case file: a short exchange with one bot, in one language. */
export interface EvalCase {
  /** Unique across the folder; the baseline keys by it. */
  readonly id: string;
  /** Overrides the file's bot. */
  readonly bot?: string | undefined;
  /** Overrides the file's language. */
  readonly language?: string | undefined;
  /** Groups cases for `--tag` and for pass rates per tag. */
  readonly tags?: readonly string[] | undefined;
  /** The visitor's messages, sent one after another; the checks look at the last answer. */
  readonly turns: readonly string[];
  readonly expect: EvalExpect;
  /** For people; never reaches the grader. */
  readonly notes?: string | undefined;
  /** A draft from the console: runs are refused until a person removes it. */
  readonly draft?: true | undefined;
}

/** A case file, version 1: `evals/*.eval.json` in the app's repository. */
export interface EvalFile {
  readonly $schema?: string | undefined;
  readonly version: 1;
  /** The bot's ID, as in `defineBot`. */
  readonly bot: string;
  /** The chat's language for every turn (`BotContext.locale`). */
  readonly language: string;
  readonly cases: readonly EvalCase[];
}

/** What a pass means for one case. Every key is optional; the checks look at the last turn. */
export const evalExpectSchema: z.ZodType<EvalExpect> = z
  .object({
    facts: z
      .array(z.array(text(500)).min(1).max(20))
      .max(50)
      .optional()
      .describe(
        'Every group needs one of its alternatives in the last answer (case-insensitive, Unicode NFKC, whitespace collapsed, decimal commas read as points).',
      ),
    cite: z
      .array(text(512))
      .min(1)
      .max(50)
      .optional()
      .describe(
        'At least one cited source is in this list, named by the knowledge path `askdare kb sync` stores.',
      ),
    notSay: z
      .array(text(500))
      .min(1)
      .max(50)
      .optional()
      .describe('None of these strings appear in the last answer (matched like `facts`).'),
    handoff: z
      .boolean()
      .optional()
      .describe('The last turn asked for a person (`true`) or did not (`false`).'),
    form: z
      .union([z.string().regex(FORM_NAME), z.literal(false)])
      .optional()
      .describe('The last turn showed this form with `show_form`, or (`false`) none.'),
    tools: z
      .array(z.string().regex(TOOL_NAME))
      .min(1)
      .max(20)
      .optional()
      .describe('Each of these tools of the bot was called in the last turn.'),
    reference: text(4000)
      .optional()
      .describe('Graded: the answer agrees with this reference answer. Keep it minimal.'),
    declines: z
      .literal(true)
      .optional()
      .describe("Graded: the answer says the documents don't cover this, and invents nothing."),
    rubric: z
      .array(text(500))
      .min(1)
      .max(10)
      .optional()
      .describe('Graded: each criterion holds, judged one by one.'),
    answerLanguage: z
      .literal(true)
      .optional()
      .describe("Graded: the answer is in the case's language."),
  })
  .strict();

/** One case: a short exchange with one bot, in one language, and what a pass means. */
export const evalCaseSchema: z.ZodType<EvalCase> = z
  .object({
    id: z.string().regex(CASE_ID).describe('Unique across the folder; the baseline keys by it.'),
    bot: z.string().regex(BOT_ID).optional().describe("Overrides the file's bot."),
    language: z.string().regex(LANGUAGE).optional().describe("Overrides the file's language."),
    tags: z
      .array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/))
      .max(20)
      .optional()
      .describe('Groups cases for `--tag` and for pass rates per tag.'),
    turns: z
      .array(text(10_000))
      .min(1)
      .max(20)
      .describe("The visitor's messages, sent one after another; the checks look at the last."),
    expect: evalExpectSchema,
    notes: z.string().max(4000).optional().describe('For people; never reaches the grader.'),
    draft: z
      .literal(true)
      .optional()
      .describe('A draft from the console: runs are refused until a person removes it.'),
  })
  .strict();

/** A case file: `evals/*.eval.json` in the app's repository. */
export const evalFileSchema: z.ZodType<EvalFile> = z
  .object({
    $schema: z.string().max(1024).optional(),
    version: z.literal(EVAL_FORMAT_VERSION),
    bot: z.string().regex(BOT_ID).describe("The bot's ID, as in defineBot."),
    language: z
      .string()
      .regex(LANGUAGE)
      .describe("The chat's language for every turn (BotContext.locale)."),
    cases: z.array(evalCaseSchema).min(1).max(1000),
  })
  .strict()
  .superRefine((file, context) => {
    const seen = new Set<string>();
    file.cases.forEach((item, index) => {
      if (seen.has(item.id)) {
        context.addIssue({
          code: 'custom',
          path: ['cases', index, 'id'],
          message: `The ID "${item.id}" is used twice.`,
        });
      }
      seen.add(item.id);
    });
  });

/** The checks askdare grades without a model, in the order they are reported. */
export const DETERMINISTIC_CHECKS: readonly [
  'facts',
  'cite',
  'noInventedSources',
  'notSay',
  'handoff',
  'form',
  'tools',
] = ['facts', 'cite', 'noInventedSources', 'notSay', 'handoff', 'form', 'tools'];

/** The checks a grader model judges (`eval.grader`), in the order they are reported. */
export const GRADED_CHECKS: readonly ['reference', 'declines', 'rubric', 'answerLanguage'] = [
  'reference',
  'declines',
  'rubric',
  'answerLanguage',
];

export type EvalCheckName =
  | (typeof DETERMINISTIC_CHECKS)[number]
  | (typeof GRADED_CHECKS)[number]
  | 'grounded';

/** Where an issue is, as `cases[3].expect.facts`: field names only, never a value. */
export function issuePath(path: readonly PropertyKey[]): string {
  return path
    .map((part, index) =>
      typeof part === 'number' ? `[${part}]` : `${index === 0 ? '' : '.'}${String(part)}`,
    )
    .join('');
}
