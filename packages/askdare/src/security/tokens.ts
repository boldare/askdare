import { EncryptJWT, errors, jwtDecrypt } from 'jose';
import { ADMIN_ROLES, type AdminRole } from '../admin/dashboard';
import type { AttachmentKind } from '../attachments/files';
import { CONSENT_VERSION } from '../bot/consent';
import { VERSION_NAME } from '../bot/versions';
import { AskdareError } from '../errors';
import { isStoreFileId, OPENAI_FILE_ID } from '../files/attachments';
import { personName } from '../handoff/live';
import type { VerifiedIdentity, VisitorIdentity } from './identity';

const ISSUER = 'askdare';
const ACCESS_TYP = 'askdare-access+jwt';
const RESUME_TYP = 'askdare-resume+jwt';
const ATTACHMENT_TYP = 'askdare-attachment+jwt';
const FEEDBACK_TYP = 'askdare-feedback+jwt';
const DOCTOR_TYP = 'askdare-doctor+jwt';
const EVAL_TYP = 'askdare-eval+jwt';
const HISTORY_TYP = 'askdare-history+jwt';
const FORM_TYP = 'askdare-form+jwt';
const APPROVAL_TYP = 'askdare-approval+jwt';
/** A live chat's sealed reference, which a live channel hands back with every event (ADR-0044). */
const LIVE_TYP = 'askdare-live+jwt';
/** A live chat's reference lives 30 days, like a resume handle (ADR-0044, decision 5). */
const LIVE_TTL_SECONDS = 30 * 24 * 60 * 60;
/** An approval handle is valid for 10 minutes (ADR-0038, settled question 12). */
export const APPROVAL_TTL_SECONDS: number = 10 * 60;
/** A SHA-256, hex. */
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** A tool's name, as `defineTool` checks it. */
const TOOL_NAME_CLAIM = /^[A-Za-z0-9_-]{1,64}$/;
/** A form handle is valid for 24 hours (ADR-0031, decision 4). */
const FORM_TTL_SECONDS = 24 * 60 * 60;
/** A call's ID from the model, or one the server minted for a visitor's handoff. */
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FORM_NAME_CLAIM = /^[a-z0-9_]{1,32}$/;
const HANDOFF_ID = /^ho_[0-9a-f]{32}$/;
const LOCALE_CLAIM = /^[A-Za-z0-9-]{1,35}$/;
/** A prompt version's name (ADR-0039), as `defineBot` checks it. */
const VERSION_CLAIM = VERSION_NAME;
const HANDOFF_REASON_CLAIM = /^(visitor_asked|cannot_help|complaint|sensitive|sales)$/;
const ADMIN_TYP = 'askdare-admin+jwt';
const ADMIN_REF_TYP = 'askdare-admin-ref+jwt';
const ADMIN_AUDIENCE = 'askdare-admin';
const ADMIN_REF_AUDIENCE = 'askdare-admin-ref';
/**
 * An admin token lasts 15 minutes, and a reload signs in again (ADR-0032, decision 8). Only a user
 * who may answer live chats renews it, up to `sessionHours` (ADR-0055, decision 4).
 */
const ADMIN_TTL_SECONDS = 15 * 60;
const ADMIN_SESSION = /^s_[0-9a-f]{32}$/;
/** A store's page cursor inside a history cursor: OpenAI's item IDs, a Postgres `seq`. */
const STORE_CURSOR_MAX = 1024;
const DOCTOR_AUDIENCE = 'askdare-doctor';
const DOCTOR_TTL_SECONDS = 120;
const EVAL_AUDIENCE = 'askdare-eval';
/** Checked when a run starts; `askdare eval` mints one per request (ADR-0035, decision 4). */
const EVAL_TTL_SECONDS = 300;
const MIN_SECRET_LENGTH = 32;
const MIN_DISTINCT_CHARACTERS = 12;
const VISITOR_ID = /^v_[0-9a-f]{32}$/;
/** OpenAI's `conv_…`, or another conversation store's own ID, such as a UUID (ADR-0024). */
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/**
 * The ID of an answer a feedback handle names: OpenAI's `msg_…` in its conversations, an item
 * store's `itm_…` (`newItemId`), which stateless turns write (ADR-0024).
 */
export const ANSWER_ITEM_ID: RegExp = /^(?:msg|itm)_[A-Za-z0-9_-]{1,128}$/;
/** How long after expiry an access token still identifies its visitor for a renewal. */
const RENEWAL_GRACE_SECONDS = 60 * 60;
/** A consent text's hash: the first 16 hex digits of a SHA-256 (ADR-0050, decision 4). */
const TEXT_HASH = /^[0-9a-f]{16}$/;

/** The `ver` claim of a grant that has a prompt version. */
const versionClaim = (version: string | undefined): { ver?: string } =>
  version === undefined ? {} : { ver: version };
/** A `ver` claim is absent (a handle sealed before 0.8) or a version's name. */
const validVersion = (ver: unknown): ver is string | undefined =>
  ver === undefined || (typeof ver === 'string' && VERSION_CLAIM.test(ver));
const encoder = new TextEncoder();

export interface TokenServiceOptions {
  /** At least 32 random characters, e.g. from `crypto.randomBytes(32).toString('base64url')`. */
  readonly secret: string;
  /** Former secrets still accepted for verification during rotation. */
  readonly previousSecrets?: readonly string[];
  /** Default 15 minutes. */
  readonly accessTtlSeconds?: number;
  /** Default 30 days. */
  readonly resumeTtlSeconds?: number;
  /** How long an uploaded file can wait to be sent. Default 1 hour. */
  readonly attachmentTtlSeconds?: number;
  /** Clock in seconds, for tests. */
  readonly now?: () => number;
}

export interface IssuedToken {
  readonly token: string;
  /** Unix time in seconds. */
  readonly expiresAt: number;
}

/** A visitor's acceptance of a bot's consent text (ADR-0050, decision 3). */
export interface ConsentGrant {
  /** The text's version: the site's own, or a built-in one. */
  readonly version: string;
  /** When the server took it, in Unix seconds. */
  readonly at: number;
  /** The language of the text the visitor was shown. */
  readonly locale: string;
  /** The first 16 hex digits of a SHA-256 of that text, lowercase. */
  readonly text: string;
}

/** An access token's acceptance, bound to the signed-in user's key when there is one. */
export type AccessConsent = ConsentGrant & { readonly identityKey?: string | undefined };

/** A resume token's acceptance, and whether its note is stored in the conversation. */
export type ResumeConsent = ConsentGrant & { readonly noted: boolean };

export interface AccessGrant {
  readonly visitorId: string;
  /** The signed-in user, until the identity token's `exp` (ADR-0009). */
  readonly identity?: VerifiedIdentity | undefined;
  /** The visitor's acceptance, for a bot with `consent`; absent when there is none (ADR-0050). */
  readonly consent?: AccessConsent | undefined;
}

/** What a renewal learns from the previous access token. */
export interface RenewalGrant extends AccessGrant {
  /** When the visitor passed the bot's human check (Unix seconds); absent when never (ADR-0023). */
  readonly humanCheckedAt?: number | undefined;
}

export interface ResumeGrant {
  readonly visitorId: string;
  readonly conversationId: string;
  /** Set when the conversation started while signed in: only that user may resume it. */
  readonly identityKey?: string | undefined;
  /**
   * The conversation's prompt version (ADR-0039), sealed when it was created; absent in handles
   * issued before 0.8, which read as the bot's own version.
   */
  readonly version?: string | undefined;
  /**
   * The visitor's acceptance, for a bot with `consent` (ADR-0050). Its identity binding is
   * `identityKey`'s.
   */
  readonly consent?: ResumeConsent | undefined;
}

/** An answer a visitor may rate: its conversation and the provider's ID of the message. */
export interface FeedbackGrant {
  readonly visitorId: string;
  readonly conversationId: string;
  readonly itemId: string;
  /** Set when the conversation is bound to a signed-in user, as in `ResumeGrant`. */
  readonly identityKey?: string | undefined;
  /** The prompt version that wrote the answer, as in `ResumeGrant`. */
  readonly version?: string | undefined;
}

/**
 * A form shown under an answer (ADR-0031, decision 4): bound to the bot and to the visitor or
 * signed-in user, holding everything the submission needs, so the client names nothing itself.
 */
export interface FormGrant {
  readonly visitorId: string;
  readonly identityKey?: string | undefined;
  readonly conversationId: string;
  /** The call that showed it, or the one the server minted for a visitor's handoff. */
  readonly callId: string;
  readonly form: string;
  readonly purpose: 'lead' | 'handoff' | 'message';
  /** The visitor's language when it was shown, for the reports and the `toModel` labels. */
  readonly locale: string;
  /** The conversation's prompt version, for the reports, as in `ResumeGrant`. */
  readonly version?: string | undefined;
  /** For a handoff's form: the handoff it continues. */
  readonly handoff?:
    | {
        readonly id: string;
        readonly reason: 'visitor_asked' | 'cannot_help' | 'complaint' | 'sensitive' | 'sales';
        readonly trigger: 'model' | 'visitor';
        /** The model's note, with `content: 'summary'` or `'transcript'`. */
        readonly summary?: string | undefined;
        /**
         * The `id` of a live chat request nobody joined, for the form offered after it (ADR-0056,
         * decision 4). Set only from the server's own notes.
         */
        readonly missed?: string | undefined;
      }
    | undefined;
}

/**
 * A call that waits for the visitor's approval (ADR-0038, decision 4): bound to the bot, the
 * visitor or signed-in user, the conversation, the call and the hash of its arguments as stored,
 * so the answer can only act on that call with those arguments.
 */
export interface ApprovalGrant {
  readonly visitorId: string;
  readonly identityKey?: string | undefined;
  readonly conversationId: string;
  readonly callId: string;
  /** The tool's name. */
  readonly name: string;
  /** SHA-256 of the call's arguments as stored, hex. */
  readonly hash: string;
}

/**
 * Where the next older page of a conversation's history ends (ADR-0024, decision 7): the store's
 * own cursor and how many of the newest items before it were already shown.
 */
export interface HistoryCursorGrant {
  readonly conversationId: string;
  readonly before: string;
  readonly skip: number;
}

/** What a live chat's sealed reference holds (ADR-0044, decision 5): never sent in clear. */
export interface LiveReferenceGrant {
  /** The bot, sealed as the audience, so a reference can't be pointed at another bot. */
  readonly botId: string;
  readonly conversationId: string;
  /** The handoff it continues, `ho_…`. */
  readonly handoffId: string;
  /** When it was sealed, in epoch milliseconds; set by `openLiveReference`. */
  readonly issuedAt?: number | undefined;
}

export interface AttachmentGrant {
  readonly visitorId: string;
  readonly fileId: string;
  readonly kind: AttachmentKind;
  /** Absent for an OpenAI file; `file-store` for one in the app's file store (ADR-0037). */
  readonly location?: 'file-store' | undefined;
  /** Server estimate of the input tokens the file adds to a turn. */
  readonly tokens: number;
}

/**
 * Issues and verifies the session tokens and attachment handles (ADR-0004). All are encrypted
 * (JWE, `dir` + A256GCM), so they are tamper-proof and opaque: clients never see raw OpenAI
 * conversation or file IDs.
 */
export interface TokenService {
  issueAccess(
    botId: string,
    visitorId: string,
    identity?: VerifiedIdentity | undefined,
    /** When the visitor passed the bot's human check, in Unix seconds; carried across renewals. */
    humanCheckedAt?: number | undefined,
    /** The visitor's acceptance, for a bot with `consent` only (ADR-0050). */
    consent?: AccessConsent | undefined,
  ): Promise<IssuedToken>;
  /** Throws `unauthorized` or `session_expired`. */
  verifyAccess(token: string, botId: string): Promise<AccessGrant>;
  /**
   * For session renewal: accepts an access token up to 1 hour past its expiry, so a visitor keeps
   * their identity (and their uploaded files) before they have a conversation. Throws `unauthorized`.
   */
  verifyRenewal(token: string, botId: string): Promise<RenewalGrant>;
  /**
   * A stable pseudonym for an ID: an HMAC with a key from CHAT_SECRET, so guessing the ID doesn't
   * reveal it. It changes when the secret rotates.
   */
  pseudonym(value: string): Promise<string>;
  issueResume(botId: string, grant: ResumeGrant): Promise<IssuedToken>;
  /** Throws `not_found`, so a forged or stale handle reveals nothing. */
  verifyResume(token: string, botId: string): Promise<ResumeGrant>;
  issueAttachment(botId: string, grant: AttachmentGrant): Promise<IssuedToken>;
  /** Throws `invalid_input` for a forged, expired or foreign handle, and for raw file IDs. */
  verifyAttachment(token: string, botId: string): Promise<AttachmentGrant>;
  /** A handle for rating one answer (ADR-0012). Lives as long as a resume handle. */
  issueFeedback(botId: string, grant: FeedbackGrant): Promise<IssuedToken>;
  /** Throws `not_found`, so a forged or stale handle reveals nothing. */
  verifyFeedback(token: string, botId: string): Promise<FeedbackGrant>;
  /** A form's submission handle (ADR-0031), valid for 24 hours. */
  issueForm(botId: string, grant: FormGrant): Promise<IssuedToken>;
  /** Throws `not_found`, so a forged, expired or foreign handle reveals nothing. */
  verifyForm(token: string, botId: string): Promise<FormGrant>;
  /**
   * The handle of a call that waits for the visitor's approval (ADR-0038), valid for 10 minutes,
   * or for `ttlSeconds` when a reload issues it again for the rest of them.
   */
  issueApproval(botId: string, grant: ApprovalGrant, ttlSeconds?: number): Promise<IssuedToken>;
  /** Throws `not_found`, so a forged, expired or foreign handle reveals nothing. */
  verifyApproval(token: string, botId: string): Promise<ApprovalGrant>;
  /**
   * The `before` cursor of `POST /history`: opaque to clients, and bound to the bot and the
   * conversation, so it can't name another conversation or a store cursor the server didn't
   * return. Lives as long as a resume handle.
   */
  issueHistoryCursor(botId: string, grant: HistoryCursorGrant): Promise<IssuedToken>;
  /** Throws `invalid_input` for a forged, expired or malformed cursor. */
  verifyHistoryCursor(token: string, botId: string): Promise<HistoryCursorGrant>;
  /**
   * The sealed reference of a live chat (ADR-0044, decision 5), handed to the live channel's
   * `open()`: opaque to it and to the vendor, valid for 30 days.
   */
  sealLiveReference(grant: LiveReferenceGrant): Promise<string>;
  /**
   * The live chat behind a reference, for one of `botIds`; undefined for a forged, expired or
   * foreign one, or one of another bot.
   */
  openLiveReference(
    reference: string,
    botIds: readonly string[],
  ): Promise<LiveReferenceGrant | undefined>;
  /** A 2-minute token with which `askdare doctor` proves it knows `CHAT_SECRET`. */
  issueDoctor(): Promise<IssuedToken>;
  /** Throws `unauthorized`. */
  verifyDoctor(token: string): Promise<void>;
  /**
   * A 5-minute token with which `askdare eval` proves it knows `CHAT_SECRET` (ADR-0035): a type
   * and audience of its own, so it reaches `/eval` only and nothing else reaches `/eval`.
   */
  issueEval(): Promise<IssuedToken>;
  /** Throws `unauthorized`. */
  verifyEval(token: string): Promise<void>;
  /** A 15-minute console session token (ADR-0032), which starts the session now. */
  issueAdmin(
    grant: Omit<AdminGrant, 'session' | 'startedAt'>,
  ): Promise<IssuedToken & { readonly grant: AdminGrant }>;
  /** Throws `unauthorized`, or `session_expired` once it ran out. */
  verifyAdmin(token: string): Promise<AdminGrant & { readonly expiresAt: number }>;
  /**
   * The next token of the same session (ADR-0055, decision 4): every field of the grant, for at
   * most 15 minutes and never past `endsAt` (Unix seconds). Throws `session_expired` once
   * `endsAt` has passed.
   */
  renewAdmin(grant: AdminGrant, endsAt: number): Promise<IssuedToken>;
  /**
   * A conversation reference for the console's browser, valid until the session ends. A
   * playground conversation's carries the prompt version the owner picked (ADR-0039).
   */
  sealAdminReference(
    conversationId: string,
    session: string,
    expiresAt: number,
    version?: string | undefined,
  ): Promise<string>;
  /** The conversation behind a reference sealed for this session; undefined otherwise. */
  openAdminReference(
    reference: string,
    session: string,
  ): Promise<{ readonly conversationId: string; readonly version?: string } | undefined>;
}

/** A console session (ADR-0032, decision 8). */
export interface AdminGrant {
  /** A random ID per sign-in, which sealed references are bound to. */
  readonly session: string;
  /** Who signed in: `secret`, or `user:<sub>` for an allowlisted identity. */
  readonly subject: string;
  /**
   * A pseudonym of `ADMIN_SECRET`, or of the subject with its role and bots: a rotated secret, or
   * a changed role or scope, no longer matches (ADR-0034, decision 5).
   */
  readonly fingerprint: string;
  /** What the session may do (ADR-0034). */
  readonly role: AdminRole;
  /** The bots in the session's scope, sorted; `undefined` for every bot. */
  readonly bots?: readonly string[] | undefined;
  /** When the session signed in, in Unix seconds. A renewal keeps it. */
  readonly startedAt: number;
  /** The user's display name, cleaned by `personName` (ADR-0055, decision 4). */
  readonly name?: string | undefined;
}

interface DerivedKey {
  readonly kid: string;
  readonly key: Uint8Array;
  /** A separate key for pseudonyms, so they never share key material with token encryption. */
  readonly pseudonymKey: Uint8Array;
}

async function deriveKey(secret: string, name: string): Promise<DerivedKey> {
  if (secret.length < MIN_SECRET_LENGTH || new Set(secret).size < MIN_DISTINCT_CHARACTERS) {
    throw new TypeError(
      `[askdare] ${name} must be at least ${MIN_SECRET_LENGTH} random characters. Generate one with: node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`,
    );
  }
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  const derive = async (info: string, bits: number): Promise<Uint8Array> =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(ISSUER), info: encoder.encode(info) },
        material,
        bits,
      ),
    );
  const kid = Array.from(await derive('askdare kid v1', 64), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return {
    kid,
    key: await derive('askdare token encryption v1', 256),
    pseudonymKey: await derive('askdare pseudonym v1', 256),
  };
}

/** The identity an access token carries, while it lasts. Our own encrypted claim: no re-check needed. */
function identityOf(payload: Record<string, unknown>, now: number) {
  const { idn, ixp } = payload;
  if (typeof idn !== 'object' || idn === null || typeof ixp !== 'number' || ixp <= now) {
    return undefined;
  }
  return { identity: idn as VisitorIdentity, expiresAt: ixp };
}

/** The `cns` claim's four shared fields, by their short names. */
const consentClaim = (grant: ConsentGrant): Record<string, unknown> => ({
  v: grant.version,
  a: grant.at,
  l: grant.locale,
  t: grant.text,
});

/**
 * The shared fields of a `cns` claim with exactly the keys in `keys`, checked strictly, and the
 * claim itself; undefined when anything fails.
 */
function consentFields(
  claim: unknown,
  keys: readonly string[],
): [ConsentGrant, Readonly<Record<string, unknown>>] | undefined {
  if (typeof claim !== 'object' || claim === null || Array.isArray(claim)) return undefined;
  const fields = claim as Readonly<Record<string, unknown>>;
  if (Object.keys(fields).some((key) => !keys.includes(key))) return undefined;
  const { v, a, l, t } = fields;
  if (typeof v !== 'string' || !CONSENT_VERSION.test(v)) return undefined;
  if (typeof a !== 'number' || !Number.isSafeInteger(a) || a <= 0) return undefined;
  if (typeof l !== 'string' || !LOCALE_CLAIM.test(l)) return undefined;
  if (typeof t !== 'string' || !TEXT_HASH.test(t)) return undefined;
  return [{ version: v, at: a, locale: l, text: t }, fields];
}

/** An access token's acceptance: undefined without the claim, null for a malformed one. */
function accessConsent(claim: unknown): AccessConsent | null | undefined {
  if (claim === undefined) return undefined;
  const read = consentFields(claim, ['v', 'a', 'l', 't', 'k']);
  const key = read?.[1]['k'];
  if (!read || (key !== undefined && typeof key !== 'string')) return null;
  return key === undefined ? read[0] : { ...read[0], identityKey: key };
}

/** A resume token's acceptance: undefined without the claim, null for a malformed one. */
function resumeConsent(claim: unknown): ResumeConsent | null | undefined {
  if (claim === undefined) return undefined;
  const read = consentFields(claim, ['v', 'a', 'l', 't', 'n']);
  const noted = read?.[1]['n'];
  if (!read || typeof noted !== 'boolean') return null;
  return { ...read[0], noted };
}

export async function createTokenService(options: TokenServiceOptions): Promise<TokenService> {
  const current = await deriveKey(options.secret, 'CHAT_SECRET');
  const keys = new Map<string, Uint8Array>([[current.kid, current.key]]);
  for (const secret of options.previousSecrets ?? []) {
    const previous = await deriveKey(secret, 'CHAT_SECRET_PREVIOUS');
    keys.set(previous.kid, previous.key);
  }
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const accessTtl = options.accessTtlSeconds ?? 15 * 60;
  const resumeTtl = options.resumeTtlSeconds ?? 30 * 24 * 60 * 60;
  const attachmentTtl = options.attachmentTtlSeconds ?? 60 * 60;
  const pseudonymKey = await crypto.subtle.importKey(
    'raw',
    current.pseudonymKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  async function issue(
    typ: string,
    botId: string,
    subject: string,
    ttl: number,
    claims: Record<string, unknown> = {},
    issuedAt: number = now(),
  ): Promise<IssuedToken> {
    const expiresAt = issuedAt + ttl;
    const token = await new EncryptJWT(claims)
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ, kid: current.kid })
      .setIssuer(ISSUER)
      .setAudience(botId)
      .setSubject(subject)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .encrypt(current.key);
    return { token, expiresAt };
  }

  async function verify(token: string, typ: string, botId: string | string[], clockTolerance = 0) {
    // Never fall back to a default key: with `dir`, any fixed key would let anyone mint tokens.
    const resolveKey = (header: { kid?: string | undefined }): Uint8Array => {
      const key = header.kid === undefined ? undefined : keys.get(header.kid);
      if (!key) throw new errors.JWEDecryptionFailed();
      return key;
    };
    return jwtDecrypt(token, resolveKey, {
      requiredClaims: ['exp', 'iat', 'sub'],
      issuer: ISSUER,
      audience: botId,
      typ,
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      currentDate: new Date(now() * 1000),
      clockTolerance,
    });
  }

  const hex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

  const issueAdminToken = (grant: AdminGrant, ttl: number, issuedAt: number) =>
    issue(
      ADMIN_TYP,
      ADMIN_AUDIENCE,
      grant.session,
      ttl,
      {
        adm: grant.subject,
        afp: grant.fingerprint,
        rol: grant.role,
        ...(grant.bots === undefined ? {} : { bts: [...grant.bots] }),
        ast: grant.startedAt,
        ...(grant.name === undefined ? {} : { anm: grant.name }),
      },
      issuedAt,
    );

  return {
    issueAccess: (botId, visitorId, identity, humanCheckedAt, consent) =>
      issue(
        ACCESS_TYP,
        botId,
        visitorId,
        // A signed-in session ends with the identity token, then renews with the page's latest one.
        identity ? Math.max(1, Math.min(accessTtl, identity.expiresAt - now())) : accessTtl,
        {
          // An object, not a JSON string: escaping it twice would bloat the token.
          ...(identity ? { idn: { ...identity.identity }, ixp: identity.expiresAt } : {}),
          ...(humanCheckedAt === undefined ? {} : { hv: humanCheckedAt }),
          ...(consent
            ? {
                cns: {
                  ...consentClaim(consent),
                  ...(consent.identityKey === undefined ? {} : { k: consent.identityKey }),
                },
              }
            : {}),
        },
      ),

    async verifyAccess(token, botId) {
      try {
        const { payload } = await verify(token, ACCESS_TYP, botId);
        const consent = accessConsent(payload['cns']);
        if (typeof payload.sub !== 'string' || !VISITOR_ID.test(payload.sub) || consent === null) {
          throw new AskdareError('unauthorized');
        }
        return {
          visitorId: payload.sub,
          identity: identityOf(payload, now()),
          ...(consent ? { consent } : {}),
        };
      } catch (error) {
        if (error instanceof errors.JWTExpired) {
          throw new AskdareError('session_expired', { cause: error });
        }
        throw new AskdareError('unauthorized', { cause: error });
      }
    },

    async verifyRenewal(token, botId) {
      try {
        const { payload } = await verify(token, ACCESS_TYP, botId, RENEWAL_GRACE_SECONDS);
        const consent = accessConsent(payload['cns']);
        if (typeof payload.sub !== 'string' || !VISITOR_ID.test(payload.sub) || consent === null) {
          throw new AskdareError('unauthorized');
        }
        const { hv } = payload;
        return {
          visitorId: payload.sub,
          identity: identityOf(payload, now()),
          ...(typeof hv === 'number' && Number.isFinite(hv) ? { humanCheckedAt: hv } : {}),
          ...(consent ? { consent } : {}),
        };
      } catch (error) {
        throw new AskdareError('unauthorized', { cause: error });
      }
    },

    async pseudonym(value) {
      const digest = await crypto.subtle.sign('HMAC', pseudonymKey, encoder.encode(value));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
        '',
      );
    },

    issueResume: (botId, grant) =>
      issue(RESUME_TYP, botId, grant.visitorId, resumeTtl, {
        cid: grant.conversationId,
        ...(grant.identityKey ? { ids: grant.identityKey } : {}),
        ...versionClaim(grant.version),
        ...(grant.consent
          ? { cns: { ...consentClaim(grant.consent), n: grant.consent.noted } }
          : {}),
      }),

    async verifyResume(token, botId) {
      try {
        const { payload } = await verify(token, RESUME_TYP, botId);
        const { cid, ids, ver } = payload;
        const consent = resumeConsent(payload['cns']);
        if (
          typeof payload.sub !== 'string' ||
          !VISITOR_ID.test(payload.sub) ||
          typeof cid !== 'string' ||
          !CONVERSATION_ID.test(cid) ||
          (ids !== undefined && typeof ids !== 'string') ||
          !validVersion(ver) ||
          consent === null
        ) {
          throw new AskdareError('not_found');
        }
        return {
          visitorId: payload.sub,
          conversationId: cid,
          ...(ids === undefined ? {} : { identityKey: ids }),
          ...(ver === undefined ? {} : { version: ver }),
          ...(consent ? { consent } : {}),
        };
      } catch (error) {
        throw new AskdareError('not_found', { cause: error });
      }
    },

    issueAttachment: (botId, grant) =>
      issue(ATTACHMENT_TYP, botId, grant.visitorId, attachmentTtl, {
        fid: grant.fileId,
        knd: grant.kind,
        est: grant.tokens,
        ...(grant.location ? { loc: grant.location } : {}),
      }),

    async verifyAttachment(token, botId) {
      const invalid = (cause?: unknown): AskdareError =>
        new AskdareError('invalid_input', {
          message: 'An attachment expired or is invalid. Please attach it again.',
          key: 'error.attachmentExpired',
          cause,
        });
      let payload: Awaited<ReturnType<typeof verify>>['payload'];
      try {
        ({ payload } = await verify(token, ATTACHMENT_TYP, botId));
      } catch (error) {
        throw invalid(error);
      }
      const { fid, knd, est, loc } = payload;
      if (
        typeof payload.sub !== 'string' ||
        !VISITOR_ID.test(payload.sub) ||
        typeof fid !== 'string' ||
        (loc !== undefined && loc !== 'file-store') ||
        // Each kind of ID only for its own place (ADR-0037, decision 5).
        !(loc === 'file-store' ? isStoreFileId(fid) : OPENAI_FILE_ID.test(fid)) ||
        (knd !== 'image' && knd !== 'pdf') ||
        typeof est !== 'number' ||
        !Number.isSafeInteger(est) ||
        est < 0
      ) {
        throw invalid();
      }
      return {
        visitorId: payload.sub,
        fileId: fid,
        kind: knd,
        tokens: est,
        ...(loc === 'file-store' ? { location: loc } : {}),
      };
    },

    issueFeedback: (botId, grant) =>
      issue(FEEDBACK_TYP, botId, grant.visitorId, resumeTtl, {
        cid: grant.conversationId,
        iid: grant.itemId,
        ...(grant.identityKey ? { ids: grant.identityKey } : {}),
        ...versionClaim(grant.version),
      }),

    async verifyFeedback(token, botId) {
      try {
        const { payload } = await verify(token, FEEDBACK_TYP, botId);
        const { cid, iid, ids, ver } = payload;
        if (
          typeof payload.sub !== 'string' ||
          !VISITOR_ID.test(payload.sub) ||
          typeof cid !== 'string' ||
          !CONVERSATION_ID.test(cid) ||
          typeof iid !== 'string' ||
          !ANSWER_ITEM_ID.test(iid) ||
          (ids !== undefined && typeof ids !== 'string') ||
          !validVersion(ver)
        ) {
          throw new AskdareError('not_found');
        }
        return {
          visitorId: payload.sub,
          conversationId: cid,
          itemId: iid,
          ...(ids === undefined ? {} : { identityKey: ids }),
          ...(ver === undefined ? {} : { version: ver }),
        };
      } catch (error) {
        throw new AskdareError('not_found', { cause: error });
      }
    },

    issueForm: (botId, grant) =>
      issue(FORM_TYP, botId, grant.visitorId, FORM_TTL_SECONDS, {
        cid: grant.conversationId,
        cal: grant.callId,
        frm: grant.form,
        pur: grant.purpose,
        loc: grant.locale,
        ...(grant.identityKey ? { ids: grant.identityKey } : {}),
        ...versionClaim(grant.version),
        ...(grant.handoff
          ? {
              hid: grant.handoff.id,
              hrs: grant.handoff.reason,
              htr: grant.handoff.trigger,
              ...(grant.handoff.summary ? { hsm: grant.handoff.summary } : {}),
              ...(grant.handoff.missed ? { hms: grant.handoff.missed } : {}),
            }
          : {}),
      }),

    async verifyForm(token, botId) {
      try {
        const { payload } = await verify(token, FORM_TYP, botId);
        const { cid, cal, frm, pur, loc, ids, ver, hid, hrs, htr, hsm, hms } = payload;
        const handoff = pur === 'handoff' || pur === 'message';
        if (
          typeof payload.sub !== 'string' ||
          !VISITOR_ID.test(payload.sub) ||
          typeof cid !== 'string' ||
          !CONVERSATION_ID.test(cid) ||
          typeof cal !== 'string' ||
          !CALL_ID.test(cal) ||
          typeof frm !== 'string' ||
          !FORM_NAME_CLAIM.test(frm) ||
          (pur !== 'lead' && !handoff) ||
          typeof loc !== 'string' ||
          !LOCALE_CLAIM.test(loc) ||
          (ids !== undefined && typeof ids !== 'string') ||
          !validVersion(ver) ||
          (handoff &&
            (typeof hid !== 'string' ||
              !HANDOFF_ID.test(hid) ||
              typeof hrs !== 'string' ||
              !HANDOFF_REASON_CLAIM.test(hrs) ||
              (htr !== 'model' && htr !== 'visitor') ||
              (hsm !== undefined && typeof hsm !== 'string') ||
              (hms !== undefined && (typeof hms !== 'string' || !HANDOFF_ID.test(hms))))) ||
          (!handoff && hms !== undefined)
        ) {
          throw new AskdareError('not_found');
        }
        return {
          visitorId: payload.sub,
          conversationId: cid,
          callId: cal,
          form: frm,
          purpose: pur,
          locale: loc,
          ...(ids === undefined ? {} : { identityKey: ids as string }),
          ...(ver === undefined ? {} : { version: ver as string }),
          ...(handoff
            ? {
                handoff: {
                  id: hid as string,
                  reason: hrs as NonNullable<FormGrant['handoff']>['reason'],
                  trigger: htr as 'model' | 'visitor',
                  ...(typeof hsm === 'string' ? { summary: hsm } : {}),
                  ...(typeof hms === 'string' ? { missed: hms } : {}),
                },
              }
            : {}),
        };
      } catch (error) {
        throw new AskdareError('not_found', { cause: error });
      }
    },

    issueApproval: (botId, grant, ttlSeconds = APPROVAL_TTL_SECONDS) =>
      issue(
        APPROVAL_TYP,
        botId,
        grant.visitorId,
        Math.max(1, Math.min(APPROVAL_TTL_SECONDS, Math.ceil(ttlSeconds))),
        {
          cid: grant.conversationId,
          cal: grant.callId,
          tnm: grant.name,
          sha: grant.hash,
          ...(grant.identityKey ? { ids: grant.identityKey } : {}),
        },
      ),

    async verifyApproval(token, botId) {
      try {
        const { payload } = await verify(token, APPROVAL_TYP, botId);
        const { cid, cal, tnm, sha, ids } = payload;
        if (
          typeof payload.sub !== 'string' ||
          !VISITOR_ID.test(payload.sub) ||
          typeof cid !== 'string' ||
          !CONVERSATION_ID.test(cid) ||
          typeof cal !== 'string' ||
          !CALL_ID.test(cal) ||
          typeof tnm !== 'string' ||
          !TOOL_NAME_CLAIM.test(tnm) ||
          typeof sha !== 'string' ||
          !SHA256_HEX.test(sha) ||
          (ids !== undefined && typeof ids !== 'string')
        ) {
          throw new AskdareError('not_found');
        }
        return {
          visitorId: payload.sub,
          conversationId: cid,
          callId: cal,
          name: tnm,
          hash: sha,
          ...(ids === undefined ? {} : { identityKey: ids as string }),
        };
      } catch (error) {
        throw new AskdareError('not_found', { cause: error });
      }
    },

    issueHistoryCursor: (botId, grant) =>
      issue(HISTORY_TYP, botId, grant.conversationId, resumeTtl, {
        bfr: grant.before,
        skp: grant.skip,
      }),

    async verifyHistoryCursor(token, botId) {
      const invalid = (cause?: unknown): AskdareError =>
        new AskdareError('invalid_input', {
          message: 'The history cursor is invalid. Load the history again.',
          key: 'error.history',
          cause,
        });
      let payload: Awaited<ReturnType<typeof verify>>['payload'];
      try {
        ({ payload } = await verify(token, HISTORY_TYP, botId));
      } catch (error) {
        throw invalid(error);
      }
      const { bfr, skp } = payload;
      if (
        typeof payload.sub !== 'string' ||
        !CONVERSATION_ID.test(payload.sub) ||
        typeof bfr !== 'string' ||
        bfr.length === 0 ||
        bfr.length > STORE_CURSOR_MAX ||
        typeof skp !== 'number' ||
        !Number.isSafeInteger(skp) ||
        skp < 0 ||
        skp > 1000
      ) {
        throw invalid();
      }
      return { conversationId: payload.sub, before: bfr, skip: skp };
    },

    async sealLiveReference({ botId, conversationId, handoffId }) {
      return (
        await issue(LIVE_TYP, botId, conversationId, LIVE_TTL_SECONDS, {
          hid: handoffId,
        })
      ).token;
    },

    async openLiveReference(reference, botIds) {
      if (botIds.length === 0) return undefined;
      try {
        const { payload } = await verify(reference, LIVE_TYP, [...botIds]);
        const { aud, hid } = payload;
        if (
          typeof aud !== 'string' ||
          !botIds.includes(aud) ||
          typeof payload.sub !== 'string' ||
          !CONVERSATION_ID.test(payload.sub) ||
          typeof hid !== 'string' ||
          !HANDOFF_ID.test(hid)
        ) {
          return undefined;
        }
        return {
          botId: aud,
          conversationId: payload.sub,
          handoffId: hid,
          issuedAt: (payload.iat ?? 0) * 1000,
        };
      } catch {
        return undefined;
      }
    },

    issueDoctor: () => issue(DOCTOR_TYP, DOCTOR_AUDIENCE, 'doctor', DOCTOR_TTL_SECONDS),

    async verifyDoctor(token) {
      try {
        await verify(token, DOCTOR_TYP, DOCTOR_AUDIENCE);
      } catch {
        throw new AskdareError('unauthorized');
      }
    },

    issueEval: () => issue(EVAL_TYP, EVAL_AUDIENCE, 'eval', EVAL_TTL_SECONDS),

    async verifyEval(token) {
      try {
        const { payload } = await verify(token, EVAL_TYP, EVAL_AUDIENCE);
        if (payload.sub !== 'eval') throw new AskdareError('unauthorized');
      } catch {
        throw new AskdareError('unauthorized');
      }
    },

    async issueAdmin(grant) {
      const session = `s_${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
      const startedAt = now();
      const full: AdminGrant = { ...grant, session, startedAt };
      const issued = await issueAdminToken(full, ADMIN_TTL_SECONDS, startedAt);
      return { ...issued, grant: full };
    },

    async verifyAdmin(token) {
      try {
        const { payload } = await verify(token, ADMIN_TYP, ADMIN_AUDIENCE);
        const { adm, afp, rol, bts, exp, iat, ast, anm } = payload;
        if (
          typeof payload.sub !== 'string' ||
          !ADMIN_SESSION.test(payload.sub) ||
          typeof adm !== 'string' ||
          typeof afp !== 'string' ||
          !ADMIN_ROLES.includes(rol as AdminRole) ||
          (bts !== undefined &&
            !(Array.isArray(bts) && bts.every((bot) => typeof bot === 'string'))) ||
          typeof exp !== 'number' ||
          typeof iat !== 'number' ||
          // A token from before 0.10 has no start: its session started when it was issued.
          (ast !== undefined && !(Number.isSafeInteger(ast) && (ast as number) <= iat)) ||
          (anm !== undefined && (typeof anm !== 'string' || personName(anm) !== anm))
        ) {
          throw new AskdareError('unauthorized');
        }
        return {
          session: payload.sub,
          subject: adm,
          fingerprint: afp,
          role: rol as AdminRole,
          ...(bts === undefined ? {} : { bots: bts as string[] }),
          startedAt: (ast as number | undefined) ?? iat,
          ...(anm === undefined ? {} : { name: anm }),
          expiresAt: exp,
        };
      } catch (error) {
        if (error instanceof errors.JWTExpired) {
          throw new AskdareError('session_expired', { cause: error });
        }
        throw new AskdareError('unauthorized', { cause: error });
      }
    },

    async renewAdmin(grant, endsAt) {
      const issuedAt = now();
      const ttl = Math.min(ADMIN_TTL_SECONDS, endsAt - issuedAt);
      if (ttl <= 0) throw new AskdareError('session_expired');
      return issueAdminToken(grant, ttl, issuedAt);
    },

    async sealAdminReference(conversationId, session, expiresAt, version) {
      const ttl = Math.max(1, expiresAt - now());
      return (
        await issue(ADMIN_REF_TYP, ADMIN_REF_AUDIENCE, conversationId, ttl, {
          ses: session,
          ...versionClaim(version),
        })
      ).token;
    },

    async openAdminReference(reference, session) {
      try {
        const { payload } = await verify(reference, ADMIN_REF_TYP, ADMIN_REF_AUDIENCE);
        if (
          typeof payload.sub !== 'string' ||
          !CONVERSATION_ID.test(payload.sub) ||
          payload['ses'] !== session ||
          !validVersion(payload['ver'])
        ) {
          return undefined;
        }
        const version = payload['ver'];
        return {
          conversationId: payload.sub,
          ...(version === undefined ? {} : { version }),
        };
      } catch {
        return undefined;
      }
    },
  };
}

/** Server-generated, unguessable visitor identifier. Never accepted from clients. */
export function newVisitorId(): string {
  return `v_${crypto.randomUUID().replaceAll('-', '')}`;
}
