import { cookies } from 'next/headers';
import { consoleSubject, parseAllow } from './allow';
import { readSetup, type SignInSetup } from './config';
import { openCookie, SESSION_COOKIE } from './session';

let warned = false;

/** The sign-in's setup from the environment, or `undefined` when it is off (said once in the log). */
export function signInSetup(): SignInSetup | undefined {
  const setup = readSetup(process.env);
  if (typeof setup !== 'string') return setup;
  if (setup !== 'missing' && !warned) {
    warned = true;
    console.warn(`[site] The console's Google sign-in is off: ${setup}.`);
  }
  return undefined;
}

/** Who is at `/admin`, read again on every request: removing someone from ADMIN_ALLOW takes effect at once. */
export type Visitor =
  | { readonly status: 'off' }
  | { readonly status: 'signed-out' }
  | { readonly status: 'no-access'; readonly email: string }
  | {
      readonly status: 'listed';
      readonly email: string;
      readonly subject: string;
      readonly setup: SignInSetup;
    };

export async function currentVisitor(): Promise<Visitor> {
  const setup = signInSetup();
  if (!setup) return { status: 'off' };
  const state = await openCookie((await cookies()).get(SESSION_COOKIE)?.value, setup.sessionSecret);
  if (state?.kind !== 'session') return { status: 'signed-out' };
  const subject = consoleSubject(parseAllow(process.env.ADMIN_ALLOW), state.email);
  return subject
    ? { status: 'listed', email: state.email, subject, setup }
    : { status: 'no-access', email: state.email };
}
