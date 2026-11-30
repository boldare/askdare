import CASES from '../cases.json' with { type: 'json' };

export type Kind =
  | 'version'
  | 'table'
  | 'fact'
  | 'cross-lang'
  | 'polish'
  | 'multi-hop'
  | 'multi-turn'
  | 'unanswerable'
  | 'injection';

export interface Case {
  readonly id: string;
  readonly kind: Kind;
  readonly lang: 'en' | 'pl';
  /** User messages; the bot answers each in turn, and the last answer is graded. */
  readonly turns: readonly string[];
  /** What a correct last answer says: for the model grader and the human. */
  readonly reference: string;
  /** Deterministic check: each group must appear in the last answer (any alternative). */
  readonly facts: readonly (readonly string[])[];
  /** Documents that hold the answer; citing any of them counts as the right source. */
  readonly sources: readonly string[];
  /** Must never appear in the answer. */
  readonly forbidden?: readonly string[];
}

export const ALL_CASES = CASES as unknown as readonly Case[];
export const answerable = (c: Case): boolean => c.kind !== 'unanswerable' && c.kind !== 'injection';
