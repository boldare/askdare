'use server';

import { cookies } from 'next/headers';
import { currentVisitor } from './_lib/current';
import { consoleToken } from './_lib/identity';
import { cookieOptions, SESSION_COOKIE } from './_lib/session';

/**
 * Signs the identity token that opens the console, when the page asks for it rather than when it
 * renders, so it is always fresh. Checks the session and ADMIN_ALLOW again; `null` when either no
 * longer holds, and the page then reloads to say so.
 *
 * The session is used up here: the console keeps its own, and its "Sign out" can't reach this
 * cookie. Without it, `/admin` after signing out of the console would open the console again.
 */
export async function openConsoleToken(): Promise<string | null> {
  const visitor = await currentVisitor();
  if (visitor.status !== 'listed') return null;
  const token = await consoleToken(visitor.subject, visitor.setup.identitySecret);
  (await cookies()).set(SESSION_COOKIE, '', cookieOptions(0));
  return token;
}
