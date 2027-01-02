import {
  type CompactJWEHeaderParameters,
  decodeProtectedHeader,
  EncryptJWT,
  jwtDecrypt,
} from 'jose';
import { describe, expect, it } from 'vitest';
import { createTokenService } from './tokens';

const SECRET = 'c2VjcmV0LWZvci10ZXN0cy0xMjM0NTY3ODkwYWJjZGVm';
const VISITOR = `v_${'a1'.repeat(16)}`;
const START = 1_798_110_000;
const GRANT = { version: '2026-12', at: START - 60, locale: 'pl-PL', text: '3f9a1c0be2d47a65' };

/** The key the service seals with, derived from the secret as the service derives it. */
async function sealingKey(): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', encoder.encode(SECRET), 'HKDF', false, [
    'deriveBits',
  ]);
  const info = encoder.encode('askdare token encryption v1');
  const salt = encoder.encode('askdare');
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, material, 256),
  );
}

/** The service's token with its `cns` claim replaced, sealed as the service seals one. */
async function withClaim(token: string, cns: unknown): Promise<string> {
  const { payload } = await jwtDecrypt(token, await sealingKey(), {
    currentDate: new Date(START * 1000),
  });
  return new EncryptJWT({ ...payload, cns } as Record<string, unknown>)
    .setProtectedHeader(decodeProtectedHeader(token) as CompactJWEHeaderParameters)
    .encrypt(await sealingKey());
}

const service = () => createTokenService({ secret: SECRET, now: () => START });

describe('the acceptance sealed in the tokens (ADR-0050, decision 3)', () => {
  it('round-trips through issueAccess, verifyAccess and verifyRenewal, with and without a key', async () => {
    const tokens = await service();
    const bound = { ...GRANT, identityKey: 'key-of-user' };
    for (const consent of [GRANT, bound]) {
      const { token } = await tokens.issueAccess('support', VISITOR, undefined, undefined, consent);
      expect(token).not.toContain('2026-12');
      await expect(tokens.verifyAccess(token, 'support')).resolves.toEqual({
        visitorId: VISITOR,
        consent,
      });
      await expect(tokens.verifyRenewal(token, 'support')).resolves.toEqual({
        visitorId: VISITOR,
        consent,
      });
    }
  });

  it('round-trips through issueResume and verifyResume with its flag', async () => {
    const tokens = await service();
    for (const noted of [false, true]) {
      const grant = { visitorId: VISITOR, conversationId: 'conv_1', consent: { ...GRANT, noted } };
      const { token } = await tokens.issueResume('support', grant);
      await expect(tokens.verifyResume(token, 'support')).resolves.toEqual(grant);
    }
  });

  it('writes no claim without an acceptance', async () => {
    const tokens = await service();
    const access = await tokens.issueAccess('support', VISITOR);
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_1',
    });
    for (const { token } of [access, resume]) {
      const { payload } = await jwtDecrypt(token, await sealingKey(), {
        currentDate: new Date(START * 1000),
      });
      expect(payload).not.toHaveProperty('cns');
    }
    await expect(tokens.verifyAccess(access.token, 'support')).resolves.toEqual({
      visitorId: VISITOR,
    });
  });

  const claim = { v: GRANT.version, a: GRANT.at, l: GRANT.locale, t: GRANT.text };
  /** Each shared field malformed in turn, the rest of `valid` as it is. */
  const malformed = (valid: Record<string, unknown>): [string, unknown][] => [
    ['an invalid version', { ...valid, v: 'not a version' }],
    ['a version too long', { ...valid, v: 'x'.repeat(33) }],
    ['a time that is no whole number', { ...valid, a: 1.5 }],
    ['a time of 0', { ...valid, a: 0 }],
    ['a time as text', { ...valid, a: String(GRANT.at) }],
    ['an invalid locale', { ...valid, l: 'p l' }],
    ['a short hash', { ...valid, t: '3f9a1c0be2d47a6' }],
    ['an uppercase hash', { ...valid, t: '3F9A1C0BE2D47A65' }],
    ['an unknown key', { ...valid, x: 1 }],
    ['not an object', 'accepted'],
    ['null', null],
  ];

  it.each([
    ...malformed(claim),
    ['an identity key that is no string', { ...claim, k: 42 }],
    ["a resume token's flag", { ...claim, n: true }],
  ])('makes an access token with %s unauthorized, also for a renewal', async (_name, cns) => {
    const tokens = await service();
    const { token } = await tokens.issueAccess('support', VISITOR, undefined, undefined, GRANT);
    const altered = await withClaim(token, cns);
    await expect(tokens.verifyAccess(altered, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(tokens.verifyRenewal(altered, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it.each([
    ...malformed({ ...claim, n: false }),
    ['a flag that is no boolean', { ...claim, n: 'yes' }],
    ['no flag', claim],
    ["an access token's identity key", { ...claim, n: false, k: 'key' }],
  ])('makes a resume token with %s not_found', async (_name, cns) => {
    const tokens = await service();
    const { token } = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_1',
      consent: { ...GRANT, noted: false },
    });
    const altered = await withClaim(token, cns);
    await expect(tokens.verifyResume(altered, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
