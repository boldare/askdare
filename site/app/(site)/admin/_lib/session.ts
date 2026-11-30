import { hkdfSync } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import type { NextResponse } from 'next/server';

/**
 * The console sign-in's one cookie. It is the only cookie the site sets, and only on `/admin`
 * (the page, the sign-in and sign-out routes and Google's callback): the chat and the rest of the
 * site set none (ADR-0004). `__Secure-` makes browsers refuse it without `Secure`.
 */
export const SESSION_COOKIE = '__Secure-askdare-admin';
export const COOKIE_PATH = '/admin';

/** A signed-in account: 8 hours at most, then Google again. */
export const SESSION_SECONDS = 8 * 60 * 60;
/** A sign-in on its way through Google. */
export const FLOW_SECONDS = 10 * 60;

/** What the cookie holds: while signing in, the checks for Google's answer; then the email only. */
export type CookieState =
  | {
      readonly kind: 'flow';
      readonly state: string;
      readonly nonce: string;
      readonly verifier: string;
    }
  | { readonly kind: 'session'; readonly email: string };

export const cookieOptions = (maxAge: number) =>
  ({
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: COOKIE_PATH,
    maxAge,
  }) as const;

/** A 256-bit key of its own from `ADMIN_SESSION_SECRET`, for A256GCM. */
function key(secret: string): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', secret, '', 'askdare-site admin session', 32));
}

/** The cookie's value: encrypted, so the browser can read neither the email nor the checks. */
export async function sealCookie(state: CookieState, secret: string): Promise<string> {
  const seconds = state.kind === 'session' ? SESSION_SECONDS : FLOW_SECONDS;
  const claims =
    state.kind === 'session'
      ? { kind: state.kind, email: state.email }
      : { kind: state.kind, state: state.state, nonce: state.nonce, verifier: state.verifier };
  return new EncryptJWT(claims)
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'askdare-site-admin' })
    .setIssuedAt()
    .setExpirationTime(`${seconds}s`)
    .encrypt(key(secret));
}

/** The cookie's state, or `undefined` for anything expired, tampered with or sealed with another key. */
export async function openCookie(
  value: string | undefined,
  secret: string,
): Promise<CookieState | undefined> {
  if (!value) return undefined;
  try {
    const { payload, protectedHeader } = await jwtDecrypt(value, key(secret), {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      typ: 'askdare-site-admin',
      maxTokenAge: `${SESSION_SECONDS}s`,
    });
    if (protectedHeader.typ !== 'askdare-site-admin') return undefined;
    const { kind } = payload;
    if (kind === 'session' && typeof payload['email'] === 'string') {
      return { kind, email: payload['email'] };
    }
    const { state, nonce, verifier } = payload as Record<string, unknown>;
    if (
      kind === 'flow' &&
      typeof state === 'string' &&
      typeof nonce === 'string' &&
      typeof verifier === 'string'
    ) {
      return { kind, state, nonce, verifier };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Drops the cookie. `__Secure-` needs `Secure` on the removal too, or browsers ignore it. */
export function clearCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, '', cookieOptions(0));
}
