import { NextResponse } from 'next/server';

/**
 * Whether a form post comes from this site's own pages. Browsers say so in `Sec-Fetch-Site`; under
 * `Referrer-Policy: no-referrer` they send `Origin: null`, so `Origin` only counts for clients
 * without fetch metadata. Anything else is refused. The cookie is `SameSite=Lax` as well; this
 * check doesn't rely on it.
 */
export function sameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin';
  const origin = request.headers.get('origin');
  return origin !== null && origin === new URL(request.url).origin;
}

/** Back to `/admin`, as a 303 that carries nothing but an error code the page shows. */
export function backToAdmin(request: Request, error?: 'failed' | 'unverified'): NextResponse {
  const url = new URL('/admin', request.url);
  if (error) url.searchParams.set('error', error);
  return NextResponse.redirect(url, 303);
}

/** What a sign-in error is, for the log: the library's code or the error's name, never a claim. */
export function errorKind(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === 'string') return code;
    if (typeof name === 'string') return name;
  }
  return 'unknown';
}
