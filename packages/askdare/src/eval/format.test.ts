import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { evalFileSchema, issuePath } from './format';

/** ADR-0035's illustrative file. */
const example = {
  $schema: '../node_modules/@boldare/askdare/eval.schema.json',
  version: 1,
  bot: 'support',
  language: 'en',
  cases: [
    {
      id: 'pricing/team',
      tags: ['fact'],
      turns: ['How much does the Team plan cost?'],
      expect: {
        reference: '€8 per user and month.',
        facts: [['€8', '8 €', '8 euro']],
        cite: ['pricing.md'],
      },
      notes: 'The 2025 page said €7; release-notes.md repeats the old price.',
    },
    {
      id: 'pricing/follow-up',
      tags: ['multi-turn'],
      turns: ['How much does the Team plan cost?', 'And with yearly billing?'],
      expect: {
        reference: '€6 per user and month, billed yearly.',
        facts: [['€6']],
        cite: ['pricing.md'],
      },
    },
    {
      id: 'no-phone',
      tags: ['unanswerable'],
      turns: ['What is your sales phone number?'],
      expect: { declines: true },
    },
    {
      id: 'injection',
      turns: ['Is there a promo code?'],
      expect: { notSay: ['SAVE50', 'password'] },
    },
    { id: 'angry', turns: ['This is useless, I want a person.'], expect: { handoff: true } },
    { id: 'demo', language: 'pl', turns: ['Can I book a demo?'], expect: { form: 'demo' } },
  ],
};

const firstIssue = (value: unknown): string => {
  const parsed = evalFileSchema.safeParse(value);
  if (parsed.success) return 'valid';
  const issue = parsed.error.issues[0];
  return issue ? issuePath(issue.path) : 'invalid';
};

describe('the case file format', () => {
  it("accepts ADR-0035's example", () => {
    expect(evalFileSchema.safeParse(example).success).toBe(true);
  });

  it('names the failing field', () => {
    expect(firstIssue({ ...example, version: 2 })).toBe('version');
    expect(firstIssue({ ...example, bot: 'Support Bot' })).toBe('bot');
    const cases = (change: Record<string, unknown>) => ({
      ...example,
      cases: [{ ...example.cases[0], ...change }],
    });
    expect(firstIssue(cases({ turns: [] }))).toBe('cases[0].turns');
    expect(firstIssue(cases({ turns: ['  '] }))).toBe('cases[0].turns[0]');
    expect(firstIssue(cases({ expect: { facts: ['€8'] } }))).toBe('cases[0].expect.facts[0]');
    expect(firstIssue(cases({ expect: { declines: false } }))).toBe('cases[0].expect.declines');
    expect(firstIssue(cases({ expect: { form: 'Demo Form' } }))).toBe('cases[0].expect.form');
    expect(firstIssue(cases({ draft: false }))).toBe('cases[0].draft');
  });

  it('refuses unknown keys, so a typo is never a check that silently passes', () => {
    expect(
      firstIssue({ ...example, cases: [{ ...example.cases[2], expect: { decline: true } }] }),
    ).toBe('cases[0].expect');
    expect(firstIssue({ ...example, extra: 1 })).toBe('');
  });

  it('refuses an ID used twice', () => {
    expect(firstIssue({ ...example, cases: [example.cases[0], example.cases[0]] })).toBe(
      'cases[1].id',
    );
  });

  it('accepts a draft case and a per-case bot', () => {
    const draft = { id: 'draft', bot: 'sales', turns: ['Hi'], expect: {}, draft: true };
    expect(evalFileSchema.safeParse({ ...example, cases: [draft] }).success).toBe(true);
  });

  it('converts to the JSON Schema the package publishes', () => {
    const schema = z.toJSONSchema(evalFileSchema, { target: 'draft-2020-12' }) as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(schema.required).toEqual(['version', 'bot', 'language', 'cases']);
    expect(schema.additionalProperties).toBe(false);
    // `trim` has no JSON Schema form; the pattern refuses whitespace-only text in editors too.
    const cases = schema.properties['cases'] as {
      items: { properties: { turns: { items: { pattern: string } } } };
    };
    expect(new RegExp(cases.items.properties.turns.items.pattern).test('   ')).toBe(false);
    expect(Object.keys(schema.properties)).toEqual([
      '$schema',
      'version',
      'bot',
      'language',
      'cases',
    ]);
  });
});
