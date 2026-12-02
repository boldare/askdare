import { adminUsers, readAdminAllow } from '../../../../admin-allow';

/**
 * The users on `ADMIN_ALLOW`, read by the same code as the console's `admin.console.allow` in
 * `site/chat.ts`: an entry with a role and bots (`ana@boldare.com:owner`,
 * `bob@boldare.com:reviewer:support+sage`) is its email part here, exactly what askdare matches
 * the identity token's `sub` against. The role and bots stay the console's to check.
 */
export function parseAllow(raw: string | undefined): readonly string[] {
  return adminUsers(readAdminAllow(raw));
}

/**
 * The email to keep in the session, from the identity provider's verified ID token claims: only a
 * verified one, lowercased. Anything else (no email, an unverified one, `email_verified` as a
 * string) is refused.
 */
export function sessionEmail(claims: Record<string, unknown>): string | undefined {
  const { email, email_verified: verified } = claims;
  if (verified !== true || typeof email !== 'string') return undefined;
  const normalized = email.trim().toLowerCase();
  return normalized.includes('@') ? normalized : undefined;
}

/**
 * The console subject for a signed-in email: the `ADMIN_ALLOW` user it matches, ignoring case,
 * or `undefined` when the account isn't listed. The user is returned as written, without its role
 * or bots, because askdare compares `sub` with `allow` exactly; write the emails lowercase and
 * the two are the same.
 */
export function consoleSubject(allow: readonly string[], email: string): string | undefined {
  const wanted = email.trim().toLowerCase();
  if (!wanted) return undefined;
  return allow.find((entry) => entry.toLowerCase() === wanted);
}
