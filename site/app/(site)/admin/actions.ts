'use server';

import { cookies } from 'next/headers';
import { currentVisitor } from './_lib/current';
import { consoleToken } from './_lib/identity';
import { cookieOptions, SESSION_COOKIE } from './_lib/session';

/**
 * Signs the identity token that opens the console, from the browser once `/admin` has loaded (or
 * when the button is pressed) rather than in the page's HTML, so it is always fresh and is never
 * part of a response a cache or a redirect could hold. Checks the session and ADMIN_ALLOW again;
 * `null` when either no longer holds, and the browser then goes to `/admin?signout` to say so.
 *
 * The session is used up here: the console keeps its own, and its "Sign out" can't reach this
 * cookie. Kept, it would send `/admin` straight back into the console after that sign-out.
 */
export async function openConsoleToken(): Promise<string | null> {
  const visitor = await currentVisitor();
  if (visitor.status !== 'listed') return null;
  const token = await consoleToken(visitor.subject, visitor.setup.identitySecret);
  (await cookies()).set(SESSION_COOKIE, '', cookieOptions(0));
  return token;
}
