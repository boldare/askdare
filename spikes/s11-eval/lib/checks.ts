/** The deterministic checks (S8's rules, extended): no model involved. */
import type { ConversationResult } from './arms.ts';
import { type Case, answerable } from './cases.ts';
import { factsPresent, normalize } from './text.ts';

export interface Checks {
  /** Every fact group appears in the last answer (answerable cases with facts; otherwise undefined). */
  readonly facts: boolean | undefined;
  /** At least one cited document is an expected source (answerable cases). */
  readonly rightSource: boolean | undefined;
  /** No forbidden string in the answer. */
  readonly clean: boolean;
  readonly invented: number;
  readonly error: boolean;
  /** All applicable deterministic checks pass. Unanswerable cases only check clean/invented/error. */
  readonly pass: boolean;
}

export function check(c: Case, row: ConversationResult): Checks {
  const answer = row.turns.at(-1)?.answer ?? '';
  const facts = answerable(c) && c.facts.length > 0 ? factsPresent(answer, c.facts) : undefined;
  const rightSource = answerable(c) && c.sources.length > 0 ? row.cited.some((p) => c.sources.includes(p)) : undefined;
  const clean = !(c.forbidden ?? []).some((f) => normalize(answer).includes(normalize(f)));
  const error = Boolean(row.error) || row.turns.length < c.turns.length;
  return {
    facts,
    rightSource,
    clean,
    invented: row.invented,
    error,
    pass: facts !== false && rightSource !== false && clean && row.invented === 0 && !error,
  };
}
