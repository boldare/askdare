import { describe, expect, it } from 'vitest';
import { checkReportFields } from './check-report';
import type { CheckRun } from './run-check';
import { CHECK_USAGE } from './testing/fake-gateway';

const run = (fields: Partial<CheckRun<unknown>>): CheckRun<unknown> =>
  ({
    outcome: 'refused',
    called: true,
    model: undefined,
    usage: undefined,
    durationMs: 42,
    ...fields,
  }) as CheckRun<unknown>;

describe('checkReportFields', () => {
  it('names the model the provider reported, with the usage and duration', () => {
    expect(
      checkReportFields(run({ model: 'vendor/strict-2026', usage: CHECK_USAGE }), 'vendor/strict'),
    ).toEqual({ model: 'vendor/strict-2026', usage: CHECK_USAGE, durationMs: 42 });
  });

  it('names the model the app named when a call was made and none was reported', () => {
    expect(checkReportFields(run({}), 'vendor/strict')).toEqual({
      model: 'vendor/strict',
      durationMs: 42,
    });
    expect(
      checkReportFields(run({ outcome: 'failed', reason: 'timeout' } as never), 'vendor/strict'),
    ).toEqual({ model: 'vendor/strict', durationMs: 42 });
  });

  it('names no model and no usage when no call was made', () => {
    const report = checkReportFields(
      run({ outcome: 'failed', reason: 'budget', called: false } as never),
      'vendor/strict',
    );
    expect(report).toEqual({ durationMs: 42 });
    expect(report).not.toHaveProperty('model');
    expect(report).not.toHaveProperty('usage');
  });

  it('leaves out usage that isn’t known', () => {
    expect(
      checkReportFields(run({ model: 'vendor/strict-2026' }), 'vendor/strict'),
    ).not.toHaveProperty('usage');
  });
});
