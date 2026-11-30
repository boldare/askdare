import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { backToAdmin, sameOrigin } from '../_lib/http';
import { clearCookie } from '../_lib/session';

/** "Sign out" on `/admin`: drops the cookie. A console already open keeps its own 15-minute session. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const response = backToAdmin(request);
  clearCookie(response);
  return response;
}
