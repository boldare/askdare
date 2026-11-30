import { SignJWT } from 'jose';

/** The audience askdare's console accepts, which no bot ID can have (ADR-0032, decision 8). */
export const CONSOLE_AUDIENCE = 'askdare:admin';
/** askdare accepts at most 10 minutes; the console is opened right after this is signed. */
export const CONSOLE_TOKEN_SECONDS = 5 * 60;

/**
 * The identity token that opens the console for `subject`, an `ADMIN_ALLOW` entry, signed with
 * `IDENTITY_SECRET` as `docs/admin.md` shows. It travels only in the URL's fragment
 * (`/api/chat/admin#identity=…`), never in a redirect.
 */
export function consoleToken(
  subject: string,
  identitySecret: string,
  now: Date = new Date(),
): Promise<string> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(subject)
    .setAudience(CONSOLE_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + CONSOLE_TOKEN_SECONDS)
    .sign(new TextEncoder().encode(identitySecret));
}
