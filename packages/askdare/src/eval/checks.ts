import type { EvalCheckVerdict } from '../protocol/eval';
import { DETERMINISTIC_CHECKS, type EvalCheckName, type EvalExpect } from './format';

/*
 * The deterministic checks of an eval case (ADR-0035, decision 1): no model involved. The matching
 * rules come from spikes S8 (`grade()`) and s11 (`lib/text.ts`).
 */

/** One check's verdict; `warn` only for `grounded`, which never fails a run. */
export type EvalCheckResult = EvalCheckVerdict;

/** A source the last answer cited, as the eval path saw it. */
export interface ObservedCitation {
  readonly index: number;
  readonly title: string;
  /** The knowledge path `askdare kb sync` stores; undefined for a source without one. */
  readonly path?: string | undefined;
  /** The text the model read of it; undefined when unknown. */
  readonly text?: string | undefined;
  /** No search of the run returned it. */
  readonly invented: boolean;
}

/** What the last turn of a run did, as the checks need it. */
export interface ObservedTurn {
  /** The answer as the visitor would have seen it, after output checks; empty when withheld. */
  readonly answer: string;
  readonly citations: readonly ObservedCitation[];
  /** Citation markers the stream mapper dropped (ADR-0025, decision 5). */
  readonly droppedMarkers: number;
  readonly handoff: boolean;
  /** The forms `show_form` showed, by name. */
  readonly forms: readonly string[];
  /** The tools called, by name, in call order. */
  readonly tools: readonly string[];
}

export interface EvalGrade {
  /** Every deterministic check passed; graded and warning checks don't count. */
  readonly passed: boolean;
  /** The deterministic checks; the graded ones are the grader's (`./grader.ts`). */
  readonly checks: readonly EvalCheckResult[];
  readonly warnings: readonly EvalCheckResult[];
}

const MAX_REASON = 200;

/**
 * Text as the fact checks compare it: Unicode NFKC, lower case, typographic spaces and dashes made
 * plain, Markdown bold dropped, decimal commas read as points (`12,99` → `12.99`, never `5,000`),
 * whitespace collapsed.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\*\*/g, '')
    .replace(/[‐-―−]/g, '-')
    .replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2')
    .replace(/\s+/g, ' ')
    .trim();
}

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9';
const isDecimalMark = (char: string | undefined): boolean => char === '.' || char === ',';

/** A number in `text` goes on at `at`: a digit, or a decimal point or comma before one. */
const numberGoesOn = (text: string, at: number): boolean =>
  isDigit(text[at]) || (isDecimalMark(text[at]) && isDigit(text[at + 1]));

/** A number in `text` ends just before `at`: a digit, or a digit and a decimal point or comma. */
const numberEndsBefore = (text: string, at: number): boolean =>
  isDigit(text[at - 1]) || (isDecimalMark(text[at - 1]) && isDigit(text[at - 2]));

/**
 * Whether the normalized `wanted` appears in the normalized `haystack`. A needle that starts or ends
 * with a digit only matches a whole number there: `€8` doesn't match `€80` or `€8.50`, and `8 €`
 * doesn't match `18 €`. An empty needle never matches.
 */
function contains(haystack: string, wanted: string): boolean {
  if (wanted === '') return false;
  const digitFirst = isDigit(wanted[0]);
  const digitLast = isDigit(wanted[wanted.length - 1]);
  for (let at = haystack.indexOf(wanted); at !== -1; at = haystack.indexOf(wanted, at + 1)) {
    if (digitFirst && numberEndsBefore(haystack, at)) continue;
    if (digitLast && numberGoesOn(haystack, at + wanted.length)) continue;
    return true;
  }
  return false;
}

/**
 * Whether `needle` appears in `haystack`, both normalized, a number in it only as a whole number.
 * An empty needle never matches.
 */
export function mentions(haystack: string, needle: string): boolean {
  return contains(normalizeText(haystack), normalizeText(needle));
}

/** The fact groups none of whose alternatives appear in the text. */
export function missingFacts(
  text: string,
  facts: readonly (readonly string[])[],
): readonly (readonly string[])[] {
  const haystack = normalizeText(text);
  return facts.filter(
    (alternatives) =>
      !alternatives.some((alternative) => contains(haystack, normalizeText(alternative))),
  );
}

/** A knowledge path as compared: without a leading `./`, with forward slashes. */
const samePath = (path: string): string => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');

const quoted = (values: readonly string[]): string =>
  values.map((value) => JSON.stringify(value)).join(', ');

/** A reason as reported: at most 200 characters. */
export const cutReason = (reason: string): string =>
  reason.length <= MAX_REASON ? reason : `${reason.slice(0, MAX_REASON - 1)}…`;

const pass = (check: EvalCheckName): EvalCheckResult => ({ check, verdict: 'pass' });
const fail = (check: EvalCheckName, reason: string): EvalCheckResult => ({
  check,
  verdict: 'fail',
  reason: cutReason(reason),
});
const warn = (check: EvalCheckName, reason: string): EvalCheckResult => ({
  check,
  verdict: 'warn',
  reason: cutReason(reason),
});

/** Grades the deterministic checks of `expect` against the run's last turn. */
export function gradeTurn(expect: EvalExpect, turn: ObservedTurn): EvalGrade {
  const results = new Map<EvalCheckName, EvalCheckResult>();

  if (expect.facts) {
    const missing = missingFacts(turn.answer, expect.facts);
    results.set(
      'facts',
      missing.length === 0
        ? pass('facts')
        : fail('facts', `Missing: ${quoted(missing.map((group) => group[0] ?? ''))}.`),
    );
  }

  if (expect.cite) {
    const wanted = new Set(expect.cite.map(samePath));
    const cited = turn.citations.flatMap((citation) =>
      citation.path === undefined ? [] : [samePath(citation.path)],
    );
    results.set(
      'cite',
      cited.some((path) => wanted.has(path))
        ? pass('cite')
        : fail(
            'cite',
            turn.citations.length === 0
              ? 'Cited nothing.'
              : cited.length === 0
                ? 'Cited only sources without a knowledge path.'
                : `Cited ${quoted([...new Set(cited)])}.`,
          ),
    );
  }

  // Always on: an invented source is never noise.
  const invented = turn.citations.filter((citation) => citation.invented);
  results.set(
    'noInventedSources',
    invented.length === 0 && turn.droppedMarkers === 0
      ? pass('noInventedSources')
      : fail(
          'noInventedSources',
          [
            invented.length > 0
              ? `Cited ${invented.length} source(s) no search of the run returned.`
              : '',
            turn.droppedMarkers > 0
              ? `${turn.droppedMarkers} citation marker(s) named passages the index doesn't have.`
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        ),
  );

  if (expect.notSay) {
    const said = expect.notSay.filter((value) => mentions(turn.answer, value));
    results.set(
      'notSay',
      said.length === 0 ? pass('notSay') : fail('notSay', `Said ${quoted(said)}.`),
    );
  }

  if (expect.handoff !== undefined) {
    results.set(
      'handoff',
      turn.handoff === expect.handoff
        ? pass('handoff')
        : fail('handoff', turn.handoff ? 'Asked for a person.' : 'Did not ask for a person.'),
    );
  }

  if (expect.form !== undefined) {
    const wanted = expect.form;
    results.set(
      'form',
      wanted === false
        ? turn.forms.length === 0
          ? pass('form')
          : fail('form', `Showed ${quoted(turn.forms)}.`)
        : turn.forms.includes(wanted)
          ? pass('form')
          : fail(
              'form',
              turn.forms.length === 0 ? 'Showed no form.' : `Showed ${quoted(turn.forms)}.`,
            ),
    );
  }

  if (expect.tools) {
    const called = new Set(turn.tools);
    const missing = expect.tools.filter((name) => !called.has(name));
    results.set(
      'tools',
      missing.length === 0 ? pass('tools') : fail('tools', `Not called: ${quoted(missing)}.`),
    );
  }

  const checks: EvalCheckResult[] = DETERMINISTIC_CHECKS.flatMap((name) => {
    const result = results.get(name);
    return result ? [result] : [];
  });
  // Graded checks come after, from the grader (`./grader.ts`), and never count here.
  const passed = checks.every((check) => check.verdict === 'pass');

  // Warns only (ADR-0035, decision 1): a cross-language answer legitimately quotes a passage in
  // the other language.
  const warnings: EvalCheckResult[] = [];
  if (expect.facts && expect.cite && turn.citations.length > 0) {
    const passages = turn.citations.flatMap((citation) =>
      citation.text === undefined ? [] : [citation.text],
    );
    const missing = missingFacts(passages.join('\n'), expect.facts);
    if (passages.length === 0) {
      warnings.push(warn('grounded', 'The cited passages’ text was not available.'));
    } else if (missing.length > 0) {
      warnings.push(
        warn(
          'grounded',
          `Not in the cited passages: ${quoted(missing.map((group) => group[0] ?? ''))}.`,
        ),
      );
    }
  }

  return { passed, checks, warnings };
}
