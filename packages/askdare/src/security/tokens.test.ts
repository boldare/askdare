import {
  type CompactJWEHeaderParameters,
  decodeProtectedHeader,
  EncryptJWT,
  jwtDecrypt,
} from 'jose';
import { describe, expect, it } from 'vitest';
import { createTokenService, newVisitorId } from './tokens';

const SECRET = 'c2VjcmV0LWZvci10ZXN0cy0xMjM0NTY3ODkwYWJjZGVm';
const OLD_SECRET = 'b2xkLXNlY3JldC1mb3ItdGVzdHMtOTg3NjU0MzIxMHh5';
const VISITOR = `v_${'a1'.repeat(16)}`;
const OTHER_VISITOR = `v_${'b2'.repeat(16)}`;

/** A token encrypted with a key the attacker chose, as in the forged-token attack. */
async function forge(typ: string, kid: string | undefined, claims: Record<string, string> = {}) {
  return new EncryptJWT(claims)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ, ...(kid === undefined ? {} : { kid }) })
    .setIssuer('askdare')
    .setAudience('support')
    .setSubject(VISITOR)
    .setIssuedAt()
    .setExpirationTime('10y')
    .encrypt(new Uint8Array(32));
}

describe('token service', () => {
  it('gives a stable pseudonym that depends on the secret, not just the ID', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const other = await createTokenService({ secret: `${SECRET}-other` });
    const pseudonym = await tokens.pseudonym('user:42');
    expect(pseudonym).toMatch(/^[0-9a-f]{64}$/);
    expect(await tokens.pseudonym('user:42')).toBe(pseudonym);
    expect(await tokens.pseudonym('user:43')).not.toBe(pseudonym);
    // A plain hash of a guessable ID could be reversed by trying IDs; this can't without the secret.
    expect(await other.pseudonym('user:42')).not.toBe(pseudonym);
  });

  it('round-trips an access token for the same bot', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token, expiresAt } = await tokens.issueAccess('support', VISITOR);
    await expect(tokens.verifyAccess(token, 'support')).resolves.toEqual({ visitorId: VISITOR });
    expect(expiresAt).toBeGreaterThan(Date.now() / 1000);
  });

  it('round-trips a resume token and keeps the conversation ID opaque', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_secret123',
    });
    expect(token).not.toContain('conv_secret123');
    const [, payload = ''] = token.split('.');
    expect(Buffer.from(payload, 'base64url').toString('latin1')).not.toContain('conv_');
    await expect(tokens.verifyResume(token, 'support')).resolves.toEqual({
      visitorId: VISITOR,
      conversationId: 'conv_secret123',
    });
  });

  it('carries the ID of any conversation store, such as a UUID (ADR-0024)', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const conversationId = '0b6f4c8e-3d2a-4f1b-9c7e-5a8d2e1f0c3b';
    const { token } = await tokens.issueResume('support', { visitorId: VISITOR, conversationId });
    await expect(tokens.verifyResume(token, 'support')).resolves.toEqual({
      visitorId: VISITOR,
      conversationId,
    });
  });

  it('rejects tokens forged with a key of the attacker’s choice, with or without a key ID', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    for (const kid of ['unknown', '', undefined]) {
      await expect(
        tokens.verifyAccess(await forge('askdare-access+jwt', kid), 'support'),
      ).rejects.toMatchObject({ code: 'unauthorized' });
      await expect(
        tokens.verifyResume(
          await forge('askdare-resume+jwt', kid, { cid: 'conv_victim' }),
          'support',
        ),
      ).rejects.toMatchObject({ code: 'not_found' });
    }
  });

  it('rejects a token issued for another bot', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueAccess('support', VISITOR);
    await expect(tokens.verifyAccess(token, 'sales')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('does not accept one token type as the other', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const access = await tokens.issueAccess('support', VISITOR);
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_1',
    });
    await expect(tokens.verifyResume(access.token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(tokens.verifyAccess(resume.token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('rejects tampered and foreign tokens', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const foreign = await createTokenService({ secret: OLD_SECRET });
    const { token } = await tokens.issueAccess('support', VISITOR);
    // Change the second-to-last character (a full 6 bits of the auth tag) to a different one.
    const target = token.at(-2) === 'A' ? 'B' : 'A';
    const tampered = `${token.slice(0, -2)}${target}${token.slice(-1)}`;
    expect(tampered).not.toBe(token);
    await expect(tokens.verifyAccess(tampered, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    const other = await foreign.issueAccess('support', VISITOR);
    await expect(tokens.verifyAccess(other.token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(tokens.verifyAccess('not-a-token', 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('reports expired access tokens as session_expired', async () => {
    let clock = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const { token } = await tokens.issueAccess('support', VISITOR);
    clock += 15 * 60 + 1;
    await expect(tokens.verifyAccess(token, 'support')).rejects.toMatchObject({
      code: 'session_expired',
    });
  });

  it('lets a renewal keep the visitor of an access token expired less than an hour ago', async () => {
    let clock = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const { token } = await tokens.issueAccess('support', VISITOR);
    clock += 15 * 60 + 30 * 60;
    await expect(tokens.verifyRenewal(token, 'support')).resolves.toEqual({ visitorId: VISITOR });
    clock += 31 * 60;
    await expect(tokens.verifyRenewal(token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_1',
    });
    await expect(tokens.verifyRenewal(resume.token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('accepts tokens from a previous secret during rotation', async () => {
    const old = await createTokenService({ secret: OLD_SECRET });
    const { token } = await old.issueAccess('support', OTHER_VISITOR);
    const rotated = await createTokenService({ secret: SECRET, previousSecrets: [OLD_SECRET] });
    await expect(rotated.verifyAccess(token, 'support')).resolves.toEqual({
      visitorId: OTHER_VISITOR,
    });
    const retired = await createTokenService({ secret: SECRET });
    await expect(retired.verifyAccess(token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('opens every sealed type of the previous secret during rotation, but not its pseudonyms', async () => {
    const old = await createTokenService({ secret: OLD_SECRET });
    const rotated = await createTokenService({ secret: SECRET, previousSecrets: [OLD_SECRET] });
    const retired = await createTokenService({ secret: SECRET });
    const conversation = { visitorId: VISITOR, conversationId: 'conv_1' };
    const admin = await old.issueAdmin({ subject: 'secret', fingerprint: 'f', role: 'owner' });
    const sealed = {
      resume: (await old.issueResume('support', conversation)).token,
      feedback: (await old.issueFeedback('support', { ...conversation, itemId: 'msg_1' })).token,
      history: (
        await old.issueHistoryCursor('support', { conversationId: 'conv_1', before: 'b', skip: 0 })
      ).token,
      doctor: (await old.issueDoctor()).token,
      eval: (await old.issueEval()).token,
      admin: admin.token,
      reference: await old.sealAdminReference('conv_1', admin.grant.session, admin.expiresAt),
    };
    const open = (tokens: typeof old) =>
      Promise.all([
        tokens.verifyResume(sealed.resume, 'support'),
        tokens.verifyFeedback(sealed.feedback, 'support'),
        tokens.verifyHistoryCursor(sealed.history, 'support'),
        tokens.verifyDoctor(sealed.doctor),
        tokens.verifyEval(sealed.eval),
        tokens.verifyAdmin(sealed.admin),
      ]);
    await expect(open(rotated)).resolves.toBeDefined();
    await expect(
      rotated.openAdminReference(sealed.reference, admin.grant.session),
    ).resolves.toEqual({ conversationId: 'conv_1' });
    // Pseudonyms use the current secret only: the same user gets a new one from the rotation on.
    expect(await rotated.pseudonym('user:42')).toBe(await retired.pseudonym('user:42'));
    expect(await rotated.pseudonym('user:42')).not.toBe(await old.pseudonym('user:42'));
    // Once the previous secret is removed, nothing it sealed opens.
    await expect(retired.verifyResume(sealed.resume, 'support')).rejects.toThrow();
    await expect(retired.verifyDoctor(sealed.doctor)).rejects.toThrow();
    await expect(retired.verifyEval(sealed.eval)).rejects.toThrow();
    await expect(
      retired.openAdminReference(sealed.reference, admin.grant.session),
    ).resolves.toBeUndefined();
  });

  it('refuses short or low-entropy secrets at startup', async () => {
    await expect(createTokenService({ secret: 'too-short' })).rejects.toThrow(/at least 32/);
    await expect(createTokenService({ secret: 'a'.repeat(64) })).rejects.toThrow(/random/);
    await expect(createTokenService({ secret: SECRET, previousSecrets: ['xx'] })).rejects.toThrow(
      /CHAT_SECRET_PREVIOUS must be/,
    );
  });
});

describe('attachment handles', () => {
  const grant = { visitorId: VISITOR, fileId: 'file-Abc123', kind: 'pdf', tokens: 4500 } as const;

  it('round-trips the file and keeps its ID opaque', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueAttachment('support', grant);
    expect(token).not.toContain('Abc123');
    await expect(tokens.verifyAttachment(token, 'support')).resolves.toEqual(grant);
  });

  it('rejects raw file IDs, other token types, other bots and expired handles', async () => {
    let clock = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const invalid = { code: 'invalid_input' };
    await expect(tokens.verifyAttachment('file-Abc123', 'support')).rejects.toMatchObject(invalid);
    const access = await tokens.issueAccess('support', VISITOR);
    await expect(tokens.verifyAttachment(access.token, 'support')).rejects.toMatchObject(invalid);
    const { token } = await tokens.issueAttachment('support', grant);
    await expect(tokens.verifyAttachment(token, 'sales')).rejects.toMatchObject(invalid);
    clock += 60 * 60 + 1;
    await expect(tokens.verifyAttachment(token, 'support')).rejects.toMatchObject(invalid);
  });

  it("round-trips a file store's file, and checks each kind of ID only for its own place", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const stored = { ...grant, fileId: 'A1b2C3d4E5f6G7h8I9j0K_', location: 'file-store' } as const;
    const { token } = await tokens.issueAttachment('support', stored);
    await expect(tokens.verifyAttachment(token, 'support')).resolves.toEqual(stored);
    const invalid = { code: 'invalid_input' };
    // An OpenAI file ID in a file store's handle, and a file store's ID in an OpenAI one.
    const mixed = await tokens.issueAttachment('support', { ...grant, location: 'file-store' });
    await expect(tokens.verifyAttachment(mixed.token, 'support')).rejects.toMatchObject(invalid);
    const { location: _, ...openai } = stored;
    const swapped = await tokens.issueAttachment('support', openai);
    await expect(tokens.verifyAttachment(swapped.token, 'support')).rejects.toMatchObject(invalid);
  });
});

describe('feedback handles', () => {
  const grant = {
    visitorId: VISITOR,
    conversationId: 'conv_Abc123',
    itemId: 'msg_Def456',
    identityKey: 'k3y',
  } as const;

  it('round-trips the answer and keeps its IDs opaque', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueFeedback('support', grant);
    expect(token).not.toContain('Abc123');
    expect(token).not.toContain('Def456');
    await expect(tokens.verifyFeedback(token, 'support')).resolves.toEqual(grant);
  });

  it("carries an item store's answer ID, and no other kind of ID", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const stored = { ...grant, itemId: `itm_${'ab'.repeat(16)}` };
    const { token } = await tokens.issueFeedback('support', stored);
    await expect(tokens.verifyFeedback(token, 'support')).resolves.toEqual(stored);
    for (const itemId of ['rs_1', 'fc_1', 'itm_', '../msg_1']) {
      const other = await tokens.issueFeedback('support', { ...grant, itemId });
      await expect(tokens.verifyFeedback(other.token, 'support')).rejects.toMatchObject({
        code: 'not_found',
      });
    }
  });

  it('rejects forged handles, other token types, other bots and expired handles', async () => {
    let clock = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const notFound = { code: 'not_found' };
    await expect(tokens.verifyFeedback('msg_Def456', 'support')).rejects.toMatchObject(notFound);
    const forged = await forge('askdare-feedback+jwt', undefined, {
      cid: 'conv_Abc123',
      iid: 'msg_Def456',
    });
    await expect(tokens.verifyFeedback(forged, 'support')).rejects.toMatchObject(notFound);
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_Abc123',
    });
    await expect(tokens.verifyFeedback(resume.token, 'support')).rejects.toMatchObject(notFound);
    const { token } = await tokens.issueFeedback('support', grant);
    await expect(tokens.verifyFeedback(token, 'sales')).rejects.toMatchObject(notFound);
    clock += 30 * 24 * 60 * 60 + 1;
    await expect(tokens.verifyFeedback(token, 'support')).rejects.toMatchObject(notFound);
  });
});

describe('history cursors (ADR-0024, decision 7)', () => {
  const grant = { conversationId: 'conv_Abc123', before: 'msg_Def456', skip: 12 } as const;
  const invalid = { code: 'invalid_input', status: 400 };

  it("round-trips the store's position and keeps it opaque", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueHistoryCursor('support', grant);
    expect(token).not.toContain('Abc123');
    expect(token).not.toContain('Def456');
    await expect(tokens.verifyHistoryCursor(token, 'support')).resolves.toEqual(grant);
  });

  it('rejects forged cursors, raw store cursors, other token types, other bots and expired ones', async () => {
    let clock = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    await expect(tokens.verifyHistoryCursor('msg_Def456', 'support')).rejects.toMatchObject(
      invalid,
    );
    const forged = await forge('askdare-history+jwt', undefined, { bfr: 'msg_Def456' });
    await expect(tokens.verifyHistoryCursor(forged, 'support')).rejects.toMatchObject(invalid);
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: 'conv_Abc123',
    });
    await expect(tokens.verifyHistoryCursor(resume.token, 'support')).rejects.toMatchObject(
      invalid,
    );
    const { token } = await tokens.issueHistoryCursor('support', grant);
    await expect(tokens.verifyResume(token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(tokens.verifyHistoryCursor(token, 'sales')).rejects.toMatchObject(invalid);
    for (const odd of [
      { ...grant, skip: -1 },
      { ...grant, skip: 1.5 },
      { ...grant, before: '' },
      { ...grant, conversationId: '../conv' },
    ]) {
      const other = await tokens.issueHistoryCursor('support', odd);
      await expect(tokens.verifyHistoryCursor(other.token, 'support')).rejects.toMatchObject(
        invalid,
      );
    }
    clock += 30 * 24 * 60 * 60 + 1;
    await expect(tokens.verifyHistoryCursor(token, 'support')).rejects.toMatchObject(invalid);
  });
});

describe('admin session tokens (ADR-0034, decision 5)', () => {
  it('carry the role and the bots, which the browser cannot read', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const scoped = await tokens.issueAdmin({
      subject: 'user:a',
      fingerprint: 'f',
      role: 'reviewer',
      bots: ['docs', 'support'],
    });
    expect(scoped.token).not.toContain('reviewer');
    expect(await tokens.verifyAdmin(scoped.token)).toMatchObject({
      session: scoped.grant.session,
      subject: 'user:a',
      fingerprint: 'f',
      role: 'reviewer',
      bots: ['docs', 'support'],
    });
    const unscoped = await tokens.issueAdmin({
      subject: 'secret',
      fingerprint: 'f',
      role: 'owner',
    });
    const verified = await tokens.verifyAdmin(unscoped.token);
    expect(verified.role).toBe('owner');
    expect(verified.bots).toBeUndefined();
  });

  it('refuses a token without a known role', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const issued = await tokens.issueAdmin({
      subject: 'user:a',
      fingerprint: 'f',
      role: 'superuser' as never,
    });
    await expect(tokens.verifyAdmin(issued.token)).rejects.toMatchObject({ code: 'unauthorized' });
  });
});

describe('admin sessions that renew (ADR-0055, decision 4)', () => {
  const START = 1_900_000_000;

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

  const claimsOf = async (token: string, at: number) =>
    (await jwtDecrypt(token, await sealingKey(), { currentDate: new Date(at * 1000) })).payload;

  /** An admin token of the service with other claims, sealed as the service seals one. */
  async function adminToken(claims: Record<string, unknown>) {
    const service = await createTokenService({ secret: SECRET, now: () => START });
    const { token } = await service.issueAdmin({
      subject: 'secret',
      fingerprint: 'f',
      role: 'owner',
    });
    const { iat: _iat, exp: _exp, ...kept } = await claimsOf(token, START);
    return new EncryptJWT({ ...kept, ...claims })
      .setProtectedHeader(decodeProtectedHeader(token) as CompactJWEHeaderParameters)
      .setIssuedAt(START)
      .setExpirationTime(START + 900)
      .encrypt(await sealingKey());
  }

  it('reads a token sealed as the service seals one', async () => {
    const tokens = await createTokenService({ secret: SECRET, now: () => START + 10 });
    expect(await tokens.verifyAdmin(await adminToken({}))).toMatchObject({
      subject: 'secret',
      startedAt: START,
    });
  });

  it('writes the start and the name, and reads them back', async () => {
    let clock = START;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const issued = await tokens.issueAdmin({
      subject: 'user:a',
      fingerprint: 'f',
      role: 'reviewer',
      name: 'Anna Kowalska',
    });
    expect(issued.grant).toMatchObject({ startedAt: START, name: 'Anna Kowalska' });
    expect(issued.token).not.toContain('Anna');
    expect(await tokens.verifyAdmin(issued.token)).toMatchObject({
      startedAt: START,
      name: 'Anna Kowalska',
    });
    const claims = await claimsOf(issued.token, START);
    expect(claims).toMatchObject({ ast: START, anm: 'Anna Kowalska' });
    clock += 60;
    const nameless = await tokens.issueAdmin({
      subject: 'secret',
      fingerprint: 'f',
      role: 'owner',
    });
    expect(await claimsOf(nameless.token, clock)).not.toHaveProperty('anm');
    expect(await tokens.verifyAdmin(nameless.token)).not.toHaveProperty('name');
  });

  it('starts a token without a start when it was issued', async () => {
    const tokens = await createTokenService({ secret: SECRET, now: () => START + 10 });
    const verified = await tokens.verifyAdmin(await adminToken({ ast: undefined }));
    expect(verified.startedAt).toBe(START);
  });

  it('refuses a start after the issue, or not a whole number, and a name personName would change', async () => {
    const tokens = await createTokenService({ secret: SECRET, now: () => START + 10 });
    for (const claims of [
      { ast: START + 1 },
      { ast: START - 0.5 },
      { ast: String(START) },
      { anm: 'Anna <b>' },
      { anm: 'Anna\nKowalska' },
      { anm: '' },
      { anm: 42 },
    ]) {
      await expect(
        tokens.verifyAdmin(await adminToken(claims)),
        JSON.stringify(claims),
      ).rejects.toMatchObject({
        code: 'unauthorized',
      });
    }
    expect((await tokens.verifyAdmin(await adminToken({ ast: START - 60 }))).startedAt).toBe(
      START - 60,
    );
  });

  it('renews with every field of the grant, for 15 minutes at most and never past the end', async () => {
    let clock = START;
    const tokens = await createTokenService({ secret: SECRET, now: () => clock });
    const issued = await tokens.issueAdmin({
      subject: 'user:a',
      fingerprint: 'f',
      role: 'reviewer',
      bots: ['support'],
      name: 'Anna',
    });
    clock += 600;
    const renewed = await tokens.renewAdmin(issued.grant, START + 8 * 3600);
    expect(renewed.expiresAt).toBe(clock + 900);
    expect(await tokens.verifyAdmin(renewed.token)).toEqual({
      ...issued.grant,
      expiresAt: clock + 900,
    });
    // Close to the end, the token ends with the session.
    clock = START + 8 * 3600 - 60;
    const last = await tokens.renewAdmin(issued.grant, START + 8 * 3600);
    expect(last.expiresAt).toBe(START + 8 * 3600);
    clock = START + 8 * 3600;
    await expect(tokens.renewAdmin(issued.grant, START + 8 * 3600)).rejects.toMatchObject({
      code: 'session_expired',
    });
    await expect(tokens.verifyAdmin(last.token)).rejects.toMatchObject({
      code: 'session_expired',
    });
  });
});

describe('newVisitorId', () => {
  it('produces unique, unguessable identifiers in the accepted format', () => {
    const ids = new Set(Array.from({ length: 100 }, newVisitorId));
    expect(ids.size).toBe(100);
    expect([...ids][0]).toMatch(/^v_[0-9a-f]{32}$/);
  });

  it('round-trips an eval token, which no other check accepts and which accepts no other token', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const other = await createTokenService({ secret: `${SECRET}-other` });
    const { token, expiresAt } = await tokens.issueEval();
    await expect(tokens.verifyEval(token)).resolves.toBeUndefined();
    expect(expiresAt - Date.now() / 1000).toBeLessThanOrEqual(300);
    await expect(tokens.verifyDoctor(token)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(tokens.verifyAdmin(token)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(tokens.verifyAccess(token, 'support')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    await expect(other.verifyEval(token)).rejects.toMatchObject({ code: 'unauthorized' });
    const doctor = await tokens.issueDoctor();
    const access = await tokens.issueAccess('support', VISITOR);
    const admin = await tokens.issueAdmin({ subject: 'secret', fingerprint: 'f', role: 'owner' });
    for (const foreign of [
      doctor.token,
      access.token,
      admin.token,
      await forge('askdare-eval+jwt', undefined),
    ]) {
      await expect(tokens.verifyEval(foreign)).rejects.toMatchObject({ code: 'unauthorized' });
    }
  });

  it('refuses an expired eval token', async () => {
    let now = 1_000_000;
    const tokens = await createTokenService({ secret: SECRET, now: () => now });
    const { token } = await tokens.issueEval();
    now += 301;
    await expect(tokens.verifyEval(token)).rejects.toMatchObject({ code: 'unauthorized' });
  });
});

describe('prompt versions in grants (ADR-0039, decision 2)', () => {
  const CONVERSATION = 'conv_123';
  /** Every part of a compact JWE, decoded: none of them may show the version. */
  const readable = (token: string): string =>
    token
      .split('.')
      .map((part) => Buffer.from(part, 'base64url').toString('latin1'))
      .join('\n');

  it('seals the version in the resume, feedback and form handles, which the client cannot read', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const resume = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      version: 'shorter-answers',
    });
    const feedback = await tokens.issueFeedback('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      itemId: 'msg_1',
      version: 'shorter-answers',
    });
    const form = await tokens.issueForm('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      callId: 'call_1',
      form: 'contact',
      purpose: 'lead',
      locale: 'en',
      version: 'shorter-answers',
    });
    await expect(tokens.verifyResume(resume.token, 'support')).resolves.toMatchObject({
      version: 'shorter-answers',
    });
    await expect(tokens.verifyFeedback(feedback.token, 'support')).resolves.toMatchObject({
      version: 'shorter-answers',
    });
    await expect(tokens.verifyForm(form.token, 'support')).resolves.toMatchObject({
      version: 'shorter-answers',
    });
    for (const { token } of [resume, feedback, form]) {
      expect(readable(token)).not.toContain('shorter');
    }
  });

  it("seals a missed chat's request in a form handle, absent when unset (ADR-0056)", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const missed = `ho_${'c3'.repeat(16)}`;
    const grant = {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      callId: `hm_${'d4'.repeat(16)}`,
      form: 'note',
      purpose: 'message',
      locale: 'pl',
      handoff: {
        id: `ho_${'e5'.repeat(16)}`,
        reason: 'cannot_help',
        trigger: 'model',
        missed,
      },
    } as const;
    const sealed = await tokens.issueForm('support', grant);
    expect(await tokens.verifyForm(sealed.token, 'support')).toEqual(grant);
    expect(readable(sealed.token)).not.toContain(missed);
    const { missed: _missed, ...plain } = grant.handoff;
    const without = await tokens.issueForm('support', { ...grant, handoff: plain });
    const read = await tokens.verifyForm(without.token, 'support');
    expect(read.handoff).toEqual(plain);
    expect(read.handoff).not.toHaveProperty('missed');
    for (const bad of ['ho_short', `hv_${'0'.repeat(32)}`, `ho_${'A'.repeat(32)}`]) {
      const refused = await tokens.issueForm('support', {
        ...grant,
        handoff: { ...grant.handoff, missed: bad },
      });
      await expect(tokens.verifyForm(refused.token, 'support'), bad).rejects.toMatchObject({
        code: 'not_found',
      });
    }
  });

  it("refuses a lead form's handle that carries a missed chat's request (ADR-0056)", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const lead = {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      callId: 'call_1',
      form: 'contact',
      purpose: 'lead',
      locale: 'en',
    } as const;
    const handoff = { id: `ho_${'e5'.repeat(16)}`, reason: 'sales', trigger: 'model' } as const;
    // The handoff's other claims are ignored on a lead's handle, so only `missed` refuses it.
    const plain = await tokens.issueForm('support', { ...lead, handoff });
    await expect(tokens.verifyForm(plain.token, 'support')).resolves.toEqual(lead);
    const carrying = await tokens.issueForm('support', {
      ...lead,
      handoff: { ...handoff, missed: `ho_${'c3'.repeat(16)}` },
    });
    await expect(tokens.verifyForm(carrying.token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('reads a handle sealed before 0.8 as having no version', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
    });
    const grant = await tokens.verifyResume(token, 'support');
    expect(grant).toEqual({ visitorId: VISITOR, conversationId: CONVERSATION });
    expect('version' in grant).toBe(false);
  });

  it('refuses an altered or forged handle, whatever version it claims', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      version: 'v1',
    });
    // A change anywhere in the ciphertext fails the authentication tag.
    const parts = token.split('.');
    const ciphertext = parts[3] ?? '';
    const flipped = `${ciphertext.slice(0, 4)}${ciphertext[4] === 'A' ? 'B' : 'A'}${ciphertext.slice(5)}`;
    const altered = [...parts.slice(0, 3), flipped, ...parts.slice(4)].join('.');
    expect(altered).not.toBe(token);
    await expect(tokens.verifyResume(altered, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
    const forged = await forge('askdare-resume+jwt', undefined, {
      cid: CONVERSATION,
      ver: 'shorter',
    });
    await expect(tokens.verifyResume(forged, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('refuses a sealed version that is not a version name', async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const { token } = await tokens.issueResume('support', {
      visitorId: VISITOR,
      conversationId: CONVERSATION,
      version: 'Not A Name',
    });
    await expect(tokens.verifyResume(token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it("keeps the playground's version in the console's conversation reference", async () => {
    const tokens = await createTokenService({ secret: SECRET });
    const expiresAt = Math.floor(Date.now() / 1000) + 600;
    const session = `s_${'c'.repeat(32)}`;
    const sealed = await tokens.sealAdminReference(CONVERSATION, session, expiresAt, 'shorter');
    const plain = await tokens.sealAdminReference(CONVERSATION, session, expiresAt);
    await expect(tokens.openAdminReference(sealed, session)).resolves.toEqual({
      conversationId: CONVERSATION,
      version: 'shorter',
    });
    await expect(tokens.openAdminReference(plain, session)).resolves.toEqual({
      conversationId: CONVERSATION,
    });
    expect(readable(sealed)).not.toContain('shorter');
  });
});

describe('approval handles (ADR-0038)', () => {
  const grant = {
    visitorId: `v_${'a'.repeat(32)}`,
    conversationId: 'conv_1',
    callId: 'call_1',
    name: 'book_call',
    hash: 'f'.repeat(64),
  };

  it('round-trips, bound to the bot, and lives ten minutes or what is left of them', async () => {
    let now = 1_000_000;
    const service = await createTokenService({ secret: SECRET_FOR_APPROVALS, now: () => now });
    const issued = await service.issueApproval('support', { ...grant, identityKey: 'k' });
    expect(issued.expiresAt).toBe(now + 600);
    expect(await service.verifyApproval(issued.token, 'support')).toEqual({
      ...grant,
      identityKey: 'k',
    });
    await expect(service.verifyApproval(issued.token, 'other')).rejects.toMatchObject({
      code: 'not_found',
    });
    // Never longer than ten minutes, whatever is asked.
    expect((await service.issueApproval('support', grant, 3600)).expiresAt).toBe(now + 600);
    expect((await service.issueApproval('support', grant, 42)).expiresAt).toBe(now + 42);
    now += 601;
    await expect(service.verifyApproval(issued.token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('is its own kind of token', async () => {
    const service = await createTokenService({ secret: SECRET_FOR_APPROVALS });
    const form = await service.issueForm('support', {
      visitorId: grant.visitorId,
      conversationId: 'conv_1',
      callId: 'call_1',
      form: 'contact',
      purpose: 'lead',
      locale: 'en',
    });
    await expect(service.verifyApproval(form.token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
    const approval = await service.issueApproval('support', grant);
    await expect(service.verifyForm(approval.token, 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(service.verifyApproval('forged', 'support')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

const SECRET_FOR_APPROVALS = 'YXBwcm92YWwtaGFuZGxlLXNlY3JldC0xMjM0NTY3ODkw';

describe('live chat references (ADR-0044, decision 5)', () => {
  const grant = {
    botId: 'support',
    conversationId: 'conv_68a1b2c3',
    handoffId: `ho_${'a'.repeat(32)}`,
  };

  it('seals the conversation for one bot, opaque to the channel, for 30 days', async () => {
    let now = 1_000_000;
    const service = await createTokenService({ secret: SECRET, now: () => now });
    const ref = await service.sealLiveReference(grant);
    expect(ref).not.toContain(grant.conversationId);
    expect(ref).not.toContain(grant.handoffId);
    expect(await service.openLiveReference(ref, ['sales', 'support'])).toEqual({
      ...grant,
      issuedAt: now * 1000,
    });
    // Another bot's handler, or no live bot at all, can't open it.
    expect(await service.openLiveReference(ref, ['sales'])).toBeUndefined();
    expect(await service.openLiveReference(ref, [])).toBeUndefined();
    now += 30 * 24 * 60 * 60 + 1;
    expect(await service.openLiveReference(ref, ['support'])).toBeUndefined();
  });

  it('opens only its own type, sealed with a key askdare derived', async () => {
    const service = await createTokenService({ secret: SECRET });
    const resume = await service.issueResume('support', {
      visitorId: VISITOR,
      conversationId: grant.conversationId,
    });
    expect(await service.openLiveReference(resume.token, ['support'])).toBeUndefined();
    const forged = await forge('askdare-live+jwt', undefined, { hid: grant.handoffId });
    expect(await service.openLiveReference(forged, ['support'])).toBeUndefined();
    expect(await service.openLiveReference('not-a-token', ['support'])).toBeUndefined();
  });

  it('opens a reference of the previous secret during rotation', async () => {
    const old = await createTokenService({ secret: OLD_SECRET });
    const ref = await old.sealLiveReference(grant);
    const rotated = await createTokenService({ secret: SECRET, previousSecrets: [OLD_SECRET] });
    expect(await rotated.openLiveReference(ref, ['support'])).toMatchObject(grant);
    const retired = await createTokenService({ secret: SECRET });
    expect(await retired.openLiveReference(ref, ['support'])).toBeUndefined();
  });
});
