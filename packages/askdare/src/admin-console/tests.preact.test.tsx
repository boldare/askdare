/** @jsxImportSource preact */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tests } from './tests';

// The Tests view (ADR-0035, decision 6; 0.8-q4): a bot's cases, run one at a time or all, with the
// answer and every check side by side; drafts can't run; without cases it says how to add them.

let root: HTMLElement;
let calls: { action: string; body: Record<string, unknown> }[];
let cases: unknown[];
/** Answers to `run-case`, in order; the last one repeats. */
let answers: (() => Response)[];

const result = (passed: boolean, version = 'default') =>
  Response.json({
    protocol: 1,
    id: 'x',
    bot: 'support',
    version,
    passed,
    checks: [
      passed
        ? { check: 'facts', verdict: 'pass' }
        : { check: 'facts', verdict: 'fail', reason: 'Missing: "€8".' },
      { check: 'reference', verdict: 'not_graded' },
    ],
    warnings: [{ check: 'grounded', verdict: 'warn', reason: 'Not in the cited text.' }],
    outcome: 'answered',
    turns: 1,
    citations: [{ index: 1, title: 'Pricing', path: 'pricing.md' }],
    tools: ['lookup'],
    usage: { inputTokens: 1200, outputTokens: 34 },
    model: 'test-model',
    durationMs: 2300,
    grading: { model: 'grader-model', usage: { inputTokens: 300, outputTokens: 20 } },
    answer: 'It costs **€7**.',
  });

beforeEach(() => {
  calls = [];
  cases = [
    {
      id: 'pricing/team',
      language: 'en',
      tags: ['fact'],
      turns: ['Team price?'],
      expect: { facts: [['€8']] },
    },
    { id: 'draft/1', language: 'en', turns: ['Unchecked'], expect: {}, draft: true },
    { id: 'polish', language: 'pl', turns: ['Cena?', 'A rocznie?'], expect: { notSay: ['x'] } },
  ];
  answers = [() => result(true)];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const action = url.slice(url.lastIndexOf('/api/') + 5);
      calls.push({ action, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      if (action === 'cases') return Response.json({ cases });
      if (action === 'run-case') return (answers.length > 1 ? answers.shift() : answers[0])?.();
      return Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 });
    }),
  );
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const button = (name: RegExp, within: ParentNode = root): HTMLButtonElement | undefined =>
  [...within.querySelectorAll('button')].find((candidate) =>
    name.test(candidate.textContent ?? ''),
  );

async function show(bots = ['support'], versions?: readonly string[]): Promise<void> {
  const view = (id: string) => ({
    id,
    model: 'm',
    instructions: '',
    ...(versions
      ? { versions: versions.map((name) => ({ name, share: null, instructions: name })) }
      : {}),
  });
  await act(() => {
    render(<Tests bots={bots.map(view)} />, root);
  });
  await settle();
}

const card = (index: number): HTMLElement =>
  root.querySelectorAll<HTMLElement>('.ac-case')[index] as HTMLElement;

describe('the Tests view', () => {
  it("lists the bot's cases with their turns and what they expect", async () => {
    await show();
    expect(calls).toEqual([{ action: 'cases', body: { bot: 'support' } }]);
    expect(root.querySelectorAll('.ac-case')).toHaveLength(3);
    expect(card(0).textContent).toContain('pricing/team');
    expect(card(0).textContent).toContain('Team price?');
    expect(card(0).textContent).toContain('Expects: facts');
    expect(card(2).querySelectorAll('.ac-case-turns li')).toHaveLength(2);
    // A draft can't run until a person reviews it.
    expect(card(1).textContent).toContain('Draft');
    expect(button(/^Run/, card(1))?.disabled).toBe(true);
  });

  it('runs one case, by its place and ID, and shows the answer beside every check', async () => {
    answers = [() => result(false)];
    await show();
    await act(() => button(/^Run/, card(0))?.click());
    await settle();
    expect(calls.at(-1)).toEqual({
      action: 'run-case',
      body: { bot: 'support', index: 0, id: 'pricing/team' },
    });
    const text = card(0).textContent ?? '';
    expect(text).toContain('Failed');
    expect(text).toContain('Missing: "€8".');
    expect(text).toContain('Not graded');
    expect(text).toContain('Not in the cited text.');
    expect(text).toContain('€7');
    expect(text).toContain('pricing.md');
    expect(text).toContain('lookup');
    expect(text).toContain('1,234 tokens');
    expect(text).toContain('graded by grader-model, 320 tokens');
    expect(button(/^Run again/, card(0))).toBeDefined();
  });

  it('runs all but drafts, one at a time, and sums them up', async () => {
    answers = [() => result(true), () => result(false)];
    await show();
    await act(() => button(/^Run all 3/)?.click());
    for (let tries = 0; tries < 10; tries += 1) await settle();
    expect(
      calls.filter((call) => call.action === 'run-case').map((call) => call.body['id']),
    ).toEqual(['pricing/team', 'polish']);
    expect(root.querySelector('.ac-toolbar [role="status"]')?.textContent).toBe(
      '1 passed · 1 failed · 1 not run',
    );
  });

  it('sits out a short rate limit while running all, then carries on', async () => {
    answers = [
      () =>
        Response.json(
          { error: { code: 'rate_limited', message: 'Slow down.', retryAfterMs: 20 } },
          { status: 429 },
        ),
      () => result(true),
    ];
    await show();
    await act(() => button(/^Run all/)?.click());
    await settle();
    expect(card(0).textContent).toContain('Waiting for the playground’s limit');
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    for (let tries = 0; tries < 10; tries += 1) await settle();
    expect(calls.filter((call) => call.action === 'run-case')).toHaveLength(3);
    expect(card(0).textContent).toContain('OK');
  });

  it('shows a failed run in its case', async () => {
    answers = [
      () =>
        Response.json(
          {
            error: {
              code: 'invalid_input',
              message: 'This bot’s conversations have at most 1 turns.',
            },
          },
          { status: 400 },
        ),
    ];
    await show();
    await act(() => button(/^Run/, card(2))?.click());
    await settle();
    expect(card(2).querySelector('[role="alert"]')?.textContent).toContain('at most 1 turns');
  });

  it('says how to add cases when the bot has none', async () => {
    cases = [];
    await show();
    expect(root.textContent).toContain('No test cases for this bot yet');
    expect(root.textContent).toContain('eval: { cases: [support] }');
    expect(button(/^Run all/)).toBeUndefined();
  });

  it('runs the cases against the prompt version picked, as the playground does', async () => {
    answers = [() => result(true)];
    await show(['support'], ['v1', 'shorter']);
    const select = root.querySelector('select') as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "v1 (the bot's own)",
      'shorter',
    ]);
    // The bot's own sends no version.
    await act(() => button(/^Run/, card(0))?.click());
    await settle();
    expect(calls.at(-1)?.body).toEqual({ bot: 'support', index: 0, id: 'pricing/team' });
    expect(card(0).textContent).toContain('OK');
    // Another version clears the results: they belong to the version that ran.
    select.value = 'shorter';
    await act(() => {
      select.dispatchEvent(new Event('change'));
    });
    expect(card(0).textContent).not.toContain('OK');
    answers = [() => result(true, 'shorter')];
    await act(() => button(/^Run/, card(0))?.click());
    await settle();
    expect(calls.at(-1)?.body).toEqual({
      bot: 'support',
      index: 0,
      id: 'pricing/team',
      version: 'shorter',
    });
    expect(card(0).textContent).toContain('test-model · version shorter');
  });

  it('shows no version picker for a bot with one version', async () => {
    await show(['support'], ['default']);
    expect(root.querySelector('select')).toBeNull();
  });

  it('asks for the cases of the bot picked', async () => {
    await show(['support', 'docs']);
    const select = root.querySelector('select') as HTMLSelectElement;
    select.value = 'docs';
    await act(() => {
      select.dispatchEvent(new Event('change'));
    });
    await settle();
    expect(calls.map((call) => call.body)).toEqual([{ bot: 'support' }, { bot: 'docs' }]);
  });
});
