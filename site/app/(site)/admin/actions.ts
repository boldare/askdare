'use server';

import { currentVisitor } from './_lib/current';
import { consoleToken } from './_lib/identity';

/**
 * Signs the identity token that opens the console, when the button is pressed rather than when
 * the page renders, so it is always fresh. Checks the session and ADMIN_ALLOW again; `null` when
 * either no longer holds, and the page then reloads to say so.
 */
export async function openConsoleToken(): Promise<string | null> {
  const visitor = await currentVisitor();
  if (visitor.status !== 'listed') return null;
  return consoleToken(visitor.subject, visitor.setup.identitySecret);
}
