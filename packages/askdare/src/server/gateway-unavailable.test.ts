import { describe, expect, it } from 'vitest';
import { doctorReportSchema } from '../protocol/doctor';
import { GatewayUnavailableError } from './gateway-unavailable';

describe('GatewayUnavailableError', () => {
  const checkOf = (title: string, fix: string) =>
    new GatewayUnavailableError('No key.', { status: 'fail', title, fix }).check;

  it("cuts a title and a fix to the doctor report's limit, so the report still parses", () => {
    const check = checkOf('t'.repeat(501), 'f'.repeat(2_000));
    expect(check).toEqual({
      status: 'fail',
      title: `${'t'.repeat(499)}…`,
      fix: `${'f'.repeat(499)}…`,
    });
    const report = {
      development: false,
      sharedLimits: false,
      gallery: false,
      bots: [{ id: 'support', checks: [check] }],
    };
    expect(doctorReportSchema.safeParse(report).success).toBe(true);
  });

  it('keeps texts within the limit as they are', () => {
    expect(checkOf('t'.repeat(500), 'Short.')).toEqual({
      status: 'fail',
      title: 't'.repeat(500),
      fix: 'Short.',
    });
  });
});
