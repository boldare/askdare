import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { signInSetup } from '../_lib/current';
import { backToAdmin, errorKind, sameOrigin } from '../_lib/http';
import { startSignIn } from '../_lib/oidc';
import { cookieOptions, FLOW_SECONDS, SESSION_COOKIE, sealCookie } from '../_lib/session';

/** "Sign in with Google" on `/admin`: keeps the flow's checks in the cookie and sends the browser to Google. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const setup = signInSetup();
  if (!setup) return backToAdmin(request);
  try {
    const { url, flow } = await startSignIn(setup, new URL(request.url).origin);
    const response = NextResponse.redirect(url, 303);
    response.cookies.set(
      SESSION_COOKIE,
      await sealCookie(flow, setup.sessionSecret),
      cookieOptions(FLOW_SECONDS),
    );
    return response;
  } catch (error) {
    console.warn(`[site] The console's Google sign-in could not start: ${errorKind(error)}.`);
    return backToAdmin(request, 'failed');
  }
}
