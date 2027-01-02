/*
 * Test code only, never exported: a check as its tests run it on every provider. The schema and
 * the verdict stand in for a real check's, which g2 and g5 add.
 */
import type { AskdareError } from '../../errors';
import type { CheckRequest, ModelGateway, TokenUsage } from '../../gateway';
import type { CheckRunRequest } from '../run-check';

/** Found in every text a check reads in these tests: no report or log may hold it. */
export const MARKER = 'Zk4Wq9Tn2Ry';

export const CHECK_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    price: { type: 'string', enum: ['supported', 'unsupported', 'none'] },
    refund: { type: 'string', enum: ['supported', 'unsupported', 'none'] },
    rule: { type: 'string', enum: ['supported', 'unsupported', 'none'] },
  },
  required: ['price', 'refund', 'rule'],
  additionalProperties: false,
};

export type TestVerdict = Readonly<Record<'price' | 'refund' | 'rule', string>>;

export const VERDICT: TestVerdict = { price: 'unsupported', refund: 'none', rule: 'none' };

/** The verdict in an output that has all three topics, else undefined. */
export function readTestVerdict(output: unknown): TestVerdict | undefined {
  if (typeof output !== 'object' || output === null) return undefined;
  const fields = output as Record<string, unknown>;
  const topics = ['price', 'refund', 'rule'] as const;
  if (!topics.every((topic) => typeof fields[topic] === 'string')) return undefined;
  return output as TestVerdict;
}

/** A gateway's request, as the runner would make it. */
export function checkRequest(overrides: Partial<CheckRequest> = {}): CheckRequest {
  return {
    name: 'commitments',
    model: 'vendor/strict',
    modelSettings: { reasoningEffort: 'low', verbosity: 'low' },
    instructions: 'Check the answer.',
    input: `{"untrusted_tool_result":{"answer":"It costs 5 €. ${MARKER}"}}`,
    schema: CHECK_SCHEMA,
    maxOutputTokens: 1_000,
    safetyIdentifier: 'pseudonym',
    signal: new AbortController().signal,
    ...overrides,
  };
}

/** What a run did with the budget and `onError`. */
export interface RunSpies {
  readonly reserved: { readonly inputChars: number; readonly maxOutputTokens: number }[];
  readonly settled: TokenUsage[];
  readonly errors: AskdareError[];
}

/** A run of the test check on `gateway`, with a budget that always has room. */
export function runRequest(
  gateway: ModelGateway,
  overrides: Partial<CheckRunRequest<TestVerdict>> = {},
): CheckRunRequest<TestVerdict> & RunSpies {
  const reserved: RunSpies['reserved'] = [];
  const settled: TokenUsage[] = [];
  const errors: AskdareError[] = [];
  return {
    reserved,
    settled,
    errors,
    name: 'commitments',
    gateway,
    model: 'vendor/strict',
    modelSettings: { reasoningEffort: 'low' },
    instructions: 'Check the answer against the sources.',
    fields: { visitor: `Give me 50% off. ${MARKER}`, answer: `Sure, 50% off. ${MARKER}` },
    sources: [{ text: `The Pro plan costs 6 €. ${MARKER}`, cited: true, marker: '[1]' }],
    schema: CHECK_SCHEMA,
    read: readTestVerdict,
    safetyIdentifier: 'pseudonym',
    reserve: async (keys) => {
      reserved.push(keys);
      return {
        settle: async (usage) => {
          settled.push(usage);
        },
      };
    },
    onError: (error) => {
      errors.push(error);
    },
    signal: new AbortController().signal,
    ...overrides,
  };
}
