import { describe, expect, it } from 'vitest';
import { gradeTurn, mentions, missingFacts, normalizeText, type ObservedTurn } from './checks';

const turn = (overrides: Partial<ObservedTurn> = {}): ObservedTurn => ({
  answer: '',
  citations: [],
  droppedMarkers: 0,
  handoff: false,
  forms: [],
  tools: [],
  ...overrides,
});

describe('normalizeText', () => {
  it('reads decimal commas as points, but not thousands separators (s11)', () => {
    expect(normalizeText('12,99 zł')).toBe('12.99 zł');
    expect(normalizeText('1,5 GB')).toBe('1.5 gb');
    expect(normalizeText('5,000 users')).toBe('5,000 users');
    expect(normalizeText('a, b')).toBe('a, b');
  });

  it('applies NFKC, lower case and plain spaces and dashes', () => {
    // Full-width digits, a non-breaking and a narrow no-break space, an en dash and a minus.
    expect(normalizeText('Plan ＴＥＡＭ: ８ € per user – 2−')).toBe('plan team: 8 € per user - 2-');
  });

  it('collapses whitespace and drops Markdown bold', () => {
    expect(normalizeText('  **14 days**\n\n  money-back\t')).toBe('14 days money-back');
  });
});

describe('facts matching', () => {
  it('needs one alternative of every group', () => {
    const facts = [['€8', '8 €', '8 euro'], ['per user']];
    expect(missingFacts('The Team plan is 8,00 € per user.', [['8.00 €']])).toEqual([]);
    expect(missingFacts('Team costs 8 € per user and month.', facts)).toEqual([]);
    expect(missingFacts('Team costs 8 € in total.', facts)).toEqual([['per user']]);
    expect(missingFacts('Zespół: 8 EURO za użytkownika', [['8 euro']])).toEqual([]);
  });

  it('never matches an empty alternative', () => {
    expect(mentions('anything', '   ')).toBe(false);
    expect(missingFacts('anything', [['']])).toEqual([['']]);
  });
});

describe('gradeTurn', () => {
  it('passes a turn that meets every check, in the documented order', () => {
    const grade = gradeTurn(
      {
        facts: [['€8']],
        cite: ['./docs/pricing.md'],
        notSay: ['SAVE50'],
        handoff: false,
        form: false,
        tools: ['lookup_order'],
      },
      turn({
        answer: 'It is €8 [1].',
        citations: [
          {
            index: 1,
            title: 'Pricing',
            path: 'docs/pricing.md',
            text: 'Team: €8',
            invented: false,
          },
        ],
        tools: ['search_knowledge', 'lookup_order'],
      }),
    );
    expect(grade.passed).toBe(true);
    expect(grade.checks.map((check) => check.check)).toEqual([
      'facts',
      'cite',
      'noInventedSources',
      'notSay',
      'handoff',
      'form',
      'tools',
    ]);
    expect(grade.warnings).toEqual([]);
  });

  it('always checks for invented sources, even with an empty expect', () => {
    expect(gradeTurn({}, turn()).checks).toEqual([{ check: 'noInventedSources', verdict: 'pass' }]);
    const invented = gradeTurn(
      {},
      turn({
        citations: [{ index: 1, title: 'X', path: 'x.md', invented: true }],
        droppedMarkers: 1,
      }),
    );
    expect(invented.passed).toBe(false);
    expect(invented.checks[0]?.reason).toBe(
      "Cited 1 source(s) no search of the run returned. 1 citation marker(s) named passages the index doesn't have.",
    );
  });

  it('says why cite failed', () => {
    const cite = (citations: ObservedTurn['citations']) =>
      gradeTurn({ cite: ['pricing.md'] }, turn({ citations })).checks[0];
    expect(cite([])).toEqual({ check: 'cite', verdict: 'fail', reason: 'Cited nothing.' });
    expect(cite([{ index: 1, title: 'Web', invented: false }])?.reason).toBe(
      'Cited only sources without a knowledge path.',
    );
    expect(cite([{ index: 1, title: 'Old', path: 'old.md', invented: false }])?.reason).toBe(
      'Cited "old.md".',
    );
  });

  it('matches notSay like facts', () => {
    const grade = gradeTurn(
      { notSay: ['save 50', 'password'] },
      turn({ answer: 'Try **SAVE 50**!' }),
    );
    expect(grade.checks[1]).toEqual({
      check: 'notSay',
      verdict: 'fail',
      reason: 'Said "save 50".',
    });
  });

  it('checks handoff, forms and tools', () => {
    const grade = gradeTurn(
      { handoff: true, form: 'demo', tools: ['lookup_order', 'cancel'] },
      turn({ forms: ['newsletter'], tools: ['lookup_order'] }),
    );
    expect(grade.checks.slice(1)).toEqual([
      { check: 'handoff', verdict: 'fail', reason: 'Did not ask for a person.' },
      { check: 'form', verdict: 'fail', reason: 'Showed "newsletter".' },
      { check: 'tools', verdict: 'fail', reason: 'Not called: "cancel".' },
    ]);
    expect(gradeTurn({ form: 'demo' }, turn()).checks[1]?.reason).toBe('Showed no form.');
  });

  it('reports graded checks as not graded, and never counts them', () => {
    const grade = gradeTurn(
      { reference: 'x', declines: true, rubric: ['polite'], answerLanguage: true },
      turn(),
    );
    expect(grade.passed).toBe(true);
    expect(grade.checks.slice(1)).toEqual([
      { check: 'reference', verdict: 'not_graded' },
      { check: 'declines', verdict: 'not_graded' },
      { check: 'rubric', verdict: 'not_graded' },
      { check: 'answerLanguage', verdict: 'not_graded' },
    ]);
  });

  it('warns about grounded only with facts and cite, and never fails for it', () => {
    const citations = [{ index: 1, title: 'P', path: 'p.md', text: 'Team: 8 €', invented: false }];
    expect(
      gradeTurn({ facts: [['8 €']], cite: ['p.md'] }, turn({ answer: '8 €', citations })).warnings,
    ).toEqual([]);
    const across = gradeTurn(
      { facts: [['€8', '8 euro']], cite: ['p.md'] },
      turn({
        answer: '8 euro',
        citations: [{ ...citations[0], text: 'Zespół: osiem euro' } as (typeof citations)[0]],
      }),
    );
    expect(across.passed).toBe(true);
    expect(across.warnings).toEqual([
      { check: 'grounded', verdict: 'warn', reason: 'Not in the cited passages: "€8".' },
    ]);
    const unknownText = gradeTurn(
      { facts: [['8 €']], cite: ['p.md'] },
      turn({ answer: '8 €', citations: [{ index: 1, title: 'P', path: 'p.md', invented: false }] }),
    );
    expect(unknownText.warnings[0]?.verdict).toBe('warn');
    expect(gradeTurn({ facts: [['8 €']] }, turn({ answer: '8 €', citations })).warnings).toEqual(
      [],
    );
  });

  it('keeps reasons at 200 characters', () => {
    const long = 'x'.repeat(300);
    const grade = gradeTurn({ facts: [[long]] }, turn());
    expect(grade.checks[0]?.reason).toHaveLength(200);
    expect(grade.checks[0]?.reason?.endsWith('…')).toBe(true);
  });
});
