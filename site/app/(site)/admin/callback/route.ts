import type { NextRequest, NextResponse } from 'next/server';
import { signInSetup } from '../_lib/current';
import { backToAdmin, errorKind } from '../_lib/http';
import { finishSignIn } from '../_lib/oidc';
import {
  clearCookie,
  cookieOptions,
  openCookie,
  SESSION_COOKIE,
  SESSION_SECONDS,
  sealCookie,
} from '../_lib/session';

/**
 * Google's redirect back. Only a verified email becomes a session, whether or not it is on
 * ADMIN_ALLOW: `/admin` checks the list on every request and tells an unlisted account it has no
 * access. Every way back is a 303 to `/admin` without a token in it.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const setup = signInSetup();
  if (!setup) return backToAdmin(request);
  const flow = await openCookie(request.cookies.get(SESSION_COOKIE)?.value, setup.sessionSecret);
  // No sign-in started in this browser (or it expired): nothing to finish, and a session stays.
  if (flow?.kind !== 'flow') return backToAdmin(request, 'failed');

  let email: string | undefined;
  try {
    email = await finishSignIn(setup, new URL(request.url), flow);
  } catch (error) {
    console.warn(`[site] The console's Google sign-in failed: ${errorKind(error)}.`);
    const response = backToAdmin(request, 'failed');
    clearCookie(response);
    return response;
  }
  if (!email) {
    const response = backToAdmin(request, 'unverified');
    clearCookie(response);
    return response;
  }
  const response = backToAdmin(request);
  response.cookies.set(
    SESSION_COOKIE,
    await sealCookie({ kind: 'session', email }, setup.sessionSecret),
    cookieOptions(SESSION_SECONDS),
  );
  return response;
}
