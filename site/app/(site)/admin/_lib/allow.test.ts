import { describe, expect, it } from 'vitest';
import { adminUsers, readAdminAllow } from '../../../../admin-allow';
import { consoleSubject, parseAllow, sessionEmail } from './allow';

describe('parseAllow', () => {
  it('reads ADMIN_ALLOW as site/chat.ts does: trimmed, empty entries dropped', () => {
    expect(parseAllow(' a@boldare.com , ,b@boldare.com,')).toEqual([
      'a@boldare.com',
      'b@boldare.com',
    ]);
    expect(parseAllow(undefined)).toEqual([]);
    expect(parseAllow('')).toEqual([]);
  });

  it('reads the email part of an entry with a role, and of one with a role and bots', () => {
    expect(parseAllow('ana@boldare.com:owner')).toEqual(['ana@boldare.com']);
    expect(
      parseAllow(' ana@boldare.com:owner , bob@boldare.com:reviewer:support+sage,cy@boldare.com'),
    ).toEqual(['ana@boldare.com', 'bob@boldare.com', 'cy@boldare.com']);
  });

  it('lists exactly the users chat.ts hands to the console', () => {
    const raw = 'ana@boldare.com:owner,bob@boldare.com:reviewer:support+sage,cy@boldare.com';
    expect(readAdminAllow(raw)).toEqual({
      'ana@boldare.com': { role: 'owner' },
      'bob@boldare.com': { role: 'reviewer', bots: ['support', 'sage'] },
      'cy@boldare.com': { role: 'developer' },
    });
    expect(parseAllow(raw)).toEqual(adminUsers(readAdminAllow(raw)));
    expect(readAdminAllow('ana@boldare.com, bob@boldare.com')).toEqual([
      'ana@boldare.com',
      'bob@boldare.com',
    ]);
  });
});

describe('sessionEmail', () => {
  it('keeps a verified email, lowercased and trimmed', () => {
    expect(sessionEmail({ email: ' Ana@Boldare.com ', email_verified: true })).toBe(
      'ana@boldare.com',
    );
  });

  it('refuses an unverified, unproven or missing email', () => {
    expect(sessionEmail({ email: 'ana@boldare.com', email_verified: false })).toBeUndefined();
    expect(sessionEmail({ email: 'ana@boldare.com', email_verified: 'true' })).toBeUndefined();
    expect(sessionEmail({ email: 'ana@boldare.com' })).toBeUndefined();
    expect(sessionEmail({ email_verified: true })).toBeUndefined();
    expect(sessionEmail({ email: 42, email_verified: true })).toBeUndefined();
    expect(sessionEmail({ email: 'not-an-email', email_verified: true })).toBeUndefined();
  });
});

describe('consoleSubject', () => {
  const allow = parseAllow('ana@boldare.com, Bob@Boldare.com');

  it('matches an email on the list, ignoring case and whitespace', () => {
    expect(consoleSubject(allow, 'ana@boldare.com')).toBe('ana@boldare.com');
    expect(consoleSubject(allow, ' ANA@boldare.com ')).toBe('ana@boldare.com');
  });

  it('returns the entry as written, since askdare compares `sub` with `allow` exactly', () => {
    expect(consoleSubject(allow, 'bob@boldare.com')).toBe('Bob@Boldare.com');
  });

  it('matches an entry with a role, or with a role and bots, by its email', () => {
    const withRoles = parseAllow('ana@boldare.com:owner,Bob@Boldare.com:reviewer:support+sage');
    expect(consoleSubject(withRoles, 'ana@boldare.com')).toBe('ana@boldare.com');
    expect(consoleSubject(withRoles, 'bob@boldare.com')).toBe('Bob@Boldare.com');
    expect(consoleSubject(withRoles, 'owner')).toBeUndefined();
    expect(consoleSubject(withRoles, 'ana@boldare.com:owner')).toBeUndefined();
    expect(consoleSubject(withRoles, 'sage')).toBeUndefined();
  });

  it('refuses whoever is not listed, and every email when the list is empty', () => {
    expect(consoleSubject(allow, 'eve@boldare.com')).toBeUndefined();
    expect(consoleSubject(allow, 'ana@boldare.com.evil.test')).toBeUndefined();
    expect(consoleSubject(allow, '')).toBeUndefined();
    expect(consoleSubject([], 'ana@boldare.com')).toBeUndefined();
  });
});
