'use server';

import { currentVisitor } from './_lib/current';
import { consoleToken } from './_lib/identity';

/**
 * Signs the identity token that opens the console, from the browser once `/admin` has loaded (or
 * when the button is pressed) rather than in the page's HTML, so it is always fresh and is never
 * part of a response a cache or a redirect could hold. Checks the session and ADMIN_ALLOW again;
 * `null` when either no longer holds, and the browser then goes to `/admin?signout` to say so.
 */
export async function openConsoleToken(): Promise<string | null> {
  const visitor = await currentVisitor();
  if (visitor.status !== 'listed') return null;
  return consoleToken(visitor.subject, visitor.setup.identitySecret);
}
