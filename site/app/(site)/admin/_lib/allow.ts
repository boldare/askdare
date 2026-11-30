/**
 * `ADMIN_ALLOW` as `site/chat.ts` reads it: comma-separated, each entry trimmed, empty ones
 * dropped. The same list is the console's `admin.console.allow`, so an entry here is exactly what
 * askdare matches the identity token's `sub` against.
 */
export function parseAllow(raw: string | undefined): readonly string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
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
 * The console subject for a signed-in email: the `ADMIN_ALLOW` entry it matches, ignoring case,
 * or `undefined` when the account isn't listed. The entry is returned as written, because askdare
 * compares `sub` with `allow` exactly; write the entries lowercase and the two are the same.
 */
export function consoleSubject(allow: readonly string[], email: string): string | undefined {
  const wanted = email.trim().toLowerCase();
  if (!wanted) return undefined;
  return allow.find((entry) => entry.toLowerCase() === wanted);
}
