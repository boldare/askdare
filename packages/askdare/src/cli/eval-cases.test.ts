import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EvalCasesError, hashCase, loadCases, selectCases } from './eval-cases';

let root: string;
const dir = () => join(root, 'evals');

async function file(name: string, content: unknown): Promise<void> {
  const path = join(dir(), name);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
}

const caseFile = (cases: unknown[], bot = 'support') => ({
  version: 1,
  bot,
  language: 'en',
  cases,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'askdare-eval-cases-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('loadCases', () => {
  it('reads every *.eval.json, in subfolders too, resolving bot and language per case', async () => {
    await file(
      'support.eval.json',
      caseFile([
        { id: 'a', turns: ['Hi'], expect: {} },
        { id: 'b', bot: 'sales', language: 'pl', turns: ['Cześć'], expect: { declines: true } },
      ]),
    );
    await file('nested/docs.eval.json', caseFile([{ id: 'c', turns: ['?'], expect: {} }], 'docs'));
    await file('baseline.json', { version: 1, cases: [] });
    await file('notes.md', '# not a case file');
    const cases = await loadCases(root, dir());
    expect(
      cases.map((item) => [item.file, item.case.id, item.bot, item.language, item.graded]),
    ).toEqual([
      ['evals/nested/docs.eval.json', 'c', 'docs', 'en', false],
      ['evals/support.eval.json', 'a', 'support', 'en', false],
      ['evals/support.eval.json', 'b', 'sales', 'pl', true],
    ]);
  });

  it('refuses an invalid file with its path and the failing field', async () => {
    await file(
      'support.eval.json',
      caseFile([{ id: 'a', turns: ['Hi'], expect: { fact: [['x']] } }]),
    );
    await expect(loadCases(root, dir())).rejects.toThrow(
      /^evals\/support\.eval\.json: cases\[0\]\.expect: /,
    );
  });

  it('refuses a file that is not JSON', async () => {
    await file('support.eval.json', '{ "version": 1,');
    await expect(loadCases(root, dir())).rejects.toThrow(
      /evals\/support\.eval\.json: not valid JSON/,
    );
  });

  it('refuses any draft case, naming it', async () => {
    await file(
      'support.eval.json',
      caseFile([{ id: 'from-thumbs-down', turns: ['Hi'], expect: {}, draft: true }]),
    );
    const error = await loadCases(root, dir()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EvalCasesError);
    expect((error as Error).message).toContain('the case "from-thumbs-down" is a draft');
  });

  it('refuses an ID used in two files', async () => {
    await file('a.eval.json', caseFile([{ id: 'same', turns: ['Hi'], expect: {} }]));
    await file('b.eval.json', caseFile([{ id: 'same', turns: ['Hi'], expect: {} }]));
    await expect(loadCases(root, dir())).rejects.toThrow(
      'The case ID "same" is in evals/a.eval.json and in evals/b.eval.json.',
    );
  });

  it('refuses a missing or empty folder', async () => {
    await expect(loadCases(root, dir())).rejects.toThrow(/No case folder/);
    await mkdir(dir());
    await expect(loadCases(root, dir())).rejects.toThrow(/No \*\.eval\.json files in evals/);
  });
});

describe('hashCase', () => {
  const base = { id: 'a', turns: ['How much?'], expect: { facts: [['€8']], cite: ['pricing.md'] } };

  it('ignores key order, notes and tags', () => {
    const reordered = {
      expect: { cite: ['pricing.md'], facts: [['€8']] },
      turns: ['How much?'],
      id: 'a',
    };
    expect(hashCase('support', 'en', reordered)).toBe(hashCase('support', 'en', base));
    expect(hashCase('support', 'en', { ...base, notes: 'Was €7', tags: ['fact'] })).toBe(
      hashCase('support', 'en', base),
    );
  });

  it('changes with the turns, the expectations, the bot or the language', () => {
    const hash = hashCase('support', 'en', base);
    expect(hashCase('support', 'en', { ...base, turns: ['How much now?'] })).not.toBe(hash);
    expect(hashCase('support', 'en', { ...base, expect: { facts: [['€9']] } })).not.toBe(hash);
    expect(hashCase('sales', 'en', base)).not.toBe(hash);
    expect(hashCase('support', 'pl', base)).not.toBe(hash);
  });

  it('keeps the value baselines were recorded with', () => {
    expect(hashCase('support', 'en', base)).toBe('111763cb3c6c5c67');
  });
});

describe('selectCases', () => {
  it('keeps the cases every given filter matches', async () => {
    await file(
      'support.eval.json',
      caseFile([
        { id: 'pricing/team', tags: ['fact'], turns: ['?'], expect: {} },
        { id: 'pricing/yearly', tags: ['multi-turn'], turns: ['?'], expect: {} },
        { id: 'refunds', tags: ['fact'], turns: ['?'], expect: {} },
      ]),
    );
    await file(
      'docs.eval.json',
      caseFile([{ id: 'install', tags: ['fact'], turns: ['?'], expect: {} }], 'docs'),
    );
    const cases = await loadCases(root, dir());
    const ids = (filter: Parameters<typeof selectCases>[1]) =>
      selectCases(cases, filter).map((item) => item.case.id);
    expect(ids({})).toHaveLength(4);
    expect(ids({ bots: ['docs'] })).toEqual(['install']);
    expect(ids({ cases: ['pricing/*'] })).toEqual(['pricing/team', 'pricing/yearly']);
    expect(ids({ cases: ['pricing'] })).toEqual([]);
    expect(ids({ tags: ['fact'], bots: ['support'] })).toEqual(['pricing/team', 'refunds']);
  });
});
