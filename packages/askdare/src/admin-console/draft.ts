/**
 * A draft test case from a 👎 answer (ADR-0035, decision 2), built in the page from what the review
 * shows: the bot, the language and the visitor's turns up to the rated answer. Personal data the
 * page can recognize becomes a placeholder before anything is shown; the rest is the person's to
 * check. The rating's comment and the rated answer are never part of it. Nothing is stored or sent.
 */

/** What a scrubbed value is replaced with, by kind. */
export const PLACEHOLDERS = {
  email: '[email]',
  phone: '[phone]',
  url: '[url]',
  number: '[number]',
  name: '[name]',
  user: '[user]',
} as const;

export type ScrubKind = keyof typeof PLACEHOLDERS;

/** Any placeholder in a text, to highlight it. */
export const PLACEHOLDER: RegExp = /\[(?:email|phone|url|number|name|user)\]/g;

/** A signed-in visitor's identity fields (ADR-0009), when the page knows them. */
export interface DraftIdentity {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly email?: string | undefined;
}

/**
 * A URL with a query string or a fragment with a value, with or without its scheme: either often
 * carries tokens, emails or order numbers.
 */
const URL_WITH_QUERY =
  /(?:\b(?:https?:\/\/|www\.)|(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}\/)[^\s<>"'`]*(?:\?|#[^\s<>"'`]*=)[^\s<>"'`]+/giu;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
/**
 * Groups of up to four digits joined by one separator each, as phone numbers are written: an
 * optional `+` and area code in brackets. Seven digits or more make it a phone number (below).
 */
const PHONE =
  /(?:\+\d{1,3}[ .\u00a0-]?|(?<![\p{L}\p{N}+]))(?:\(\d{1,4}\)[ .\u00a0-]?)?\d{1,4}(?:[ ./\u00a0-]\d{1,4}){1,6}(?![\p{L}\p{N}])/gu;
/** A date such as 2026-11-30 or 30.11.2026, which looks like a phone number and isn't one. */
const DATE = /^(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4})$/;
/** A long run of digits: an account, order, card or ID number. */
const DIGITS = /\d{6,}/g;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces each match of `pattern` with the kind's placeholder, counting them. */
function replace(
  text: string,
  pattern: RegExp,
  kind: ScrubKind,
  counts: Map<ScrubKind, number>,
  keep?: (match: string) => boolean,
): string {
  return text.replace(pattern, (match) => {
    if (keep?.(match)) return match;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return PLACEHOLDERS[kind];
  });
}

/**
 * Replaces the personal data a pattern can find with placeholders: the identity's fields, URLs
 * with query strings, email addresses, phone numbers and runs of six or more digits. Names,
 * addresses and anything else in prose need a person's eye; the page says so.
 */
export function scrub(
  text: string,
  identity?: DraftIdentity,
  counts: Map<ScrubKind, number> = new Map(),
): string {
  let result = text;
  const known: [string | undefined, ScrubKind][] = [
    [identity?.email, 'email'],
    [identity?.id, 'user'],
    [identity?.name, 'name'],
    // Each part of a name on its own as well, as a visitor writes "Kowalski" or "Jan".
    ...(identity?.name?.split(/\s+/) ?? []).map((part): [string, ScrubKind] => [part, 'name']),
  ];
  for (const [value, kind] of known) {
    const trimmed = value?.trim() ?? '';
    // Two letters or fewer would replace parts of ordinary words.
    if (trimmed.length < 3) continue;
    result = replace(
      result,
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}])`, 'giu'),
      kind,
      counts,
    );
  }
  result = replace(result, URL_WITH_QUERY, 'url', counts);
  result = replace(result, EMAIL, 'email', counts);
  result = replace(
    result,
    PHONE,
    'phone',
    counts,
    // Fewer than seven digits, a date, or digits alone (a number, below) aren't a phone number.
    (match) => DATE.test(match) || (match.match(/\d/g)?.length ?? 0) < 7 || /^\d+$/.test(match),
  );
  return replace(result, DIGITS, 'number', counts);
}

/** A visitor's turn as the review shows it. */
export interface DraftTurn {
  readonly text: string;
  /** Files sent with it: a case can't carry them (not in 0.8). */
  readonly attachments?: number | undefined;
}

export interface Draft {
  /** The case file, version 1, as `askdare eval` reads it, with one draft case. */
  readonly file: {
    readonly $schema: string;
    readonly version: 1;
    readonly bot: string;
    readonly language: string;
    readonly cases: readonly [
      {
        readonly id: string;
        readonly turns: readonly string[];
        readonly expect: Record<string, never>;
        readonly draft: true;
      },
    ];
  };
  /** Placeholders put in, by kind. */
  readonly replaced: ReadonlyMap<ScrubKind, number>;
  /** Turns that had files attached, which the case can't carry. */
  readonly attachments: number;
  /** Earlier turns left out: a case holds at most 20, the last ones. */
  readonly cut: number;
}

/** A case holds at most this many turns, each at most this long (src/eval/format.ts). */
const MAX_TURNS = 20;
const MAX_TURN_CHARS = 10_000;

/**
 * A case file with one draft case from the visitor's turns up to the rated answer, scrubbed, with
 * an empty `expect` for the person to write and `"draft": true`, which `askdare eval` refuses to run
 * until the person removes it. Turns that were only a file are left out.
 */
export function draftCase(input: {
  readonly bot: string;
  readonly language: string;
  readonly turns: readonly DraftTurn[];
  readonly identity?: DraftIdentity | undefined;
  /** When the draft is made: its ID says when, never which conversation. */
  readonly now?: number | undefined;
}): Draft {
  const replaced = new Map<ScrubKind, number>();
  const texts = input.turns
    .map((turn) => scrub(turn.text, input.identity, replaced).trim().slice(0, MAX_TURN_CHARS))
    .filter((text) => text.length > 0);
  const turns = texts.slice(-MAX_TURNS);
  const stamp = new Date(input.now ?? Date.now()).toISOString();
  return {
    file: {
      $schema: '../node_modules/@boldare/askdare/eval.schema.json',
      version: 1,
      bot: input.bot,
      language: input.language,
      cases: [
        {
          id: `review/${stamp.slice(0, 10)}-${stamp.slice(11, 13)}${stamp.slice(14, 16)}`,
          turns,
          expect: {},
          draft: true,
        },
      ],
    },
    replaced,
    attachments: input.turns.filter((turn) => (turn.attachments ?? 0) > 0).length,
    cut: texts.length - turns.length,
  };
}
