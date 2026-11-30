import { describe, expect, it } from 'vitest';
import { readSetup } from './config';

const ENV = {
  GOOGLE_CLIENT_ID: 'client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  ADMIN_SESSION_SECRET: 'session-secret-for-unit-tests-only-32++',
  IDENTITY_SECRET: 'identity-secret-for-unit-tests-only-32+',
  ADMIN_SECRET: 'admin-secret-for-unit-tests-only-32+++',
};

describe('readSetup', () => {
  it('uses Google with the client and both secrets', () => {
    const setup = readSetup(ENV);
    expect(typeof setup).toBe('object');
    expect(typeof setup === 'object' && setup.issuer.href).toBe('https://accounts.google.com/');
  });

  it('is off without the Google client or either secret', () => {
    for (const name of Object.keys(ENV).filter((key) => key !== 'ADMIN_SECRET')) {
      expect(readSetup({ ...ENV, [name]: undefined })).toBe('missing');
    }
  });

  it('refuses short secrets and secrets shared with another', () => {
    expect(readSetup({ ...ENV, ADMIN_SESSION_SECRET: 'short' })).toBe(
      'ADMIN_SESSION_SECRET too short',
    );
    expect(readSetup({ ...ENV, IDENTITY_SECRET: 'short' })).toBe('IDENTITY_SECRET too short');
    expect(readSetup({ ...ENV, IDENTITY_SECRET: ENV.ADMIN_SESSION_SECRET })).toBe(
      'secrets not distinct',
    );
    expect(readSetup({ ...ENV, ADMIN_SESSION_SECRET: ENV.ADMIN_SECRET })).toBe(
      'secrets not distinct',
    );
    expect(readSetup({ ...ENV, IDENTITY_SECRET: ENV.ADMIN_SECRET })).toBe('secrets not distinct');
    expect(readSetup({ ...ENV, CHAT_SECRET: ENV.IDENTITY_SECRET })).toBe('secrets not distinct');
  });

  it('replaces Google only with a provider on this machine', () => {
    const local = readSetup({ ...ENV, ADMIN_OIDC_ISSUER: 'http://127.0.0.1:4120' });
    expect(typeof local === 'object' && local.issuer.href).toBe('http://127.0.0.1:4120/');
    for (const issuer of [
      'https://evil.example',
      'http://10.0.0.1',
      'not a url',
      'https://127.0.0.1',
    ]) {
      expect(readSetup({ ...ENV, ADMIN_OIDC_ISSUER: issuer })).toBe(
        'ADMIN_OIDC_ISSUER not a loopback http URL',
      );
    }
  });
});
