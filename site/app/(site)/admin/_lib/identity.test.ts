import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { CONSOLE_AUDIENCE, CONSOLE_TOKEN_SECONDS, consoleToken } from './identity';

const SECRET = 'identity-secret-for-unit-tests-only-32+';
const key = new TextEncoder().encode(SECRET);

describe('consoleToken', () => {
  it('signs the subject for the console: HS256, audience askdare:admin, 5 minutes', async () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const token = await consoleToken('ana@boldare.com', SECRET, now);
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256', typ: 'JWT' });
    const claims = decodeJwt(token);
    const iat = now.getTime() / 1000;
    expect(claims).toEqual({ sub: 'ana@boldare.com', aud: 'askdare:admin', iat, exp: iat + 300 });
    expect(CONSOLE_AUDIENCE).toBe('askdare:admin');
    // askdare refuses more than 10 minutes between iat and exp (ADR-0032, decision 8).
    expect(CONSOLE_TOKEN_SECONDS).toBeLessThanOrEqual(600);
  });

  it('verifies with IDENTITY_SECRET and no other key', async () => {
    const token = await consoleToken('ana@boldare.com', SECRET);
    const { payload } = await jwtVerify(token, key, { audience: 'askdare:admin' });
    expect(payload.sub).toBe('ana@boldare.com');
    await expect(jwtVerify(token, new TextEncoder().encode(`${SECRET}-other`))).rejects.toThrow();
    await expect(jwtVerify(token, key, { audience: 'sage' })).rejects.toThrow();
  });
});
