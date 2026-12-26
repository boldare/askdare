import { describe, expect, it } from 'vitest';
import { cookieOptions, openCookie, SESSION_SECONDS, sealCookie } from './session';

const SECRET = 'session-secret-for-unit-tests-only-32++';

describe('the admin cookie', () => {
  it('round-trips a session and a sign-in flow', async () => {
    const session = await sealCookie({ kind: 'session', email: 'ana@boldare.com' }, SECRET);
    expect(await openCookie(session, SECRET)).toEqual({
      kind: 'session',
      email: 'ana@boldare.com',
    });
    const flow = { kind: 'flow', state: 's', nonce: 'n', verifier: 'v' } as const;
    expect(await openCookie(await sealCookie(flow, SECRET), SECRET)).toEqual(flow);
  });

  it('is encrypted: the email is not in the value', async () => {
    const value = await sealCookie({ kind: 'session', email: 'ana@boldare.com' }, SECRET);
    const readable = value
      .split('.')
      .map((part) => Buffer.from(part, 'base64url').toString('latin1'))
      .join('');
    expect(readable).not.toContain('ana@boldare.com');
  });

  it('refuses another key, a tampered value and garbage', async () => {
    const value = await sealCookie({ kind: 'session', email: 'ana@boldare.com' }, SECRET);
    expect(await openCookie(value, `${SECRET}-other`)).toBeUndefined();
    const parts = value.split('.');
    // The first character: the last one's spare bits don't reach the bytes, so changing the end
    // could leave the value as it was.
    const sealed = parts[3] ?? '';
    parts[3] = `${sealed.startsWith('A') ? 'B' : 'A'}${sealed.slice(1)}`;
    expect(await openCookie(parts.join('.'), SECRET)).toBeUndefined();
    expect(await openCookie('not-a-cookie', SECRET)).toBeUndefined();
    expect(await openCookie(undefined, SECRET)).toBeUndefined();
  });

  it('is HttpOnly, Secure, SameSite=Lax, on /admin only, for at most 8 hours', () => {
    expect(cookieOptions(SESSION_SECONDS)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/admin',
      maxAge: 8 * 60 * 60,
    });
  });
});
