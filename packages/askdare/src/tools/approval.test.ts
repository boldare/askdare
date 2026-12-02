import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApprovalSummaryError, approvalSummary, defineTool, needsApproval } from './define-tool';
import { APPROVAL_OUTPUTS, isApprovalOutput, isFailedOutput } from './outputs';

// `approval` in `defineTool` (ADR-0038, decision 4): its shape at definition, and the summary.
const input = z.object({ day: z.string() });
const tool = (summary: (value: { day: string }) => string) =>
  defineTool({
    name: 'book',
    description: 'Books.',
    input,
    approval: { summary },
    execute: () => 1,
  });

describe('approval in defineTool', () => {
  it('takes a summary, false or nothing, and refuses anything else at definition', () => {
    expect(needsApproval(tool(({ day }) => day))).toBe(true);
    for (const approval of [false, undefined] as const) {
      expect(
        needsApproval(
          defineTool({ name: 'x', description: 'd', input, approval, execute: () => 1 }),
        ),
      ).toBe(false);
    }
    for (const approval of [true, {}, { summary: 'Book it' }, null]) {
      expect(() =>
        // @ts-expect-error -- not a summary function
        defineTool({ name: 'x', description: 'd', input, approval, execute: () => 1 }),
      ).toThrow(/approval must be \{ summary: \(input\) => string \}/);
    }
  });

  it('writes the summary from valid arguments as one line of plain text', () => {
    const book = tool(({ day }) => `Book  a call\non ${day}​ `);
    expect(approvalSummary(book, '{"day":"Tuesday"}')).toBe('Book a call on Tuesday');
    // Arguments that don't fit write none, and the summary never runs.
    const summary = vi.fn(() => 'x');
    expect(approvalSummary(tool(summary), '{"day":3}')).toBeUndefined();
    expect(approvalSummary(tool(summary), 'not json')).toBeUndefined();
    expect(summary).not.toHaveBeenCalled();
  });

  it('refuses a summary that is empty, too long, not text or throws, and says so without it', () => {
    const errors: unknown[] = [];
    const onError = (error: unknown) => errors.push(error);
    expect(
      approvalSummary(
        tool(() => ' '),
        '{"day":"a"}',
        onError,
      ),
    ).toBeUndefined();
    expect(
      approvalSummary(
        tool(() => 'x'.repeat(201)),
        '{"day":"a"}',
        onError,
      ),
    ).toBeUndefined();
    expect(
      approvalSummary(
        tool(() => 'é'.repeat(200)),
        '{"day":"a"}',
        onError,
      ),
    ).toBe('é'.repeat(200));
    expect(
      approvalSummary(
        tool(() => 42 as unknown as string),
        '{"day":"a"}',
        onError,
      ),
    ).toBeUndefined();
    const thrown = new Error('secret arguments');
    expect(
      approvalSummary(
        tool(() => {
          throw thrown;
        }),
        '{"day":"a"}',
        onError,
      ),
    ).toBeUndefined();
    expect(errors.slice(0, 3).every((error) => error instanceof ApprovalSummaryError)).toBe(true);
    expect(errors[3]).toBe(thrown);
  });

  it('keeps askdare’s own outputs apart from the tool’s', () => {
    for (const output of Object.values(APPROVAL_OUTPUTS)) {
      expect(isApprovalOutput(output)).toBe(true);
      expect(isFailedOutput(output)).toBe(false);
    }
    expect(isApprovalOutput('{"status":"declined","by":"tool"}')).toBe(false);
  });
});
