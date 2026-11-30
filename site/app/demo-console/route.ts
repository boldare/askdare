import {
  DEMO_CONSOLE_PATH,
  demoClientIp,
  demoSignInWait,
  signDemoIdentity,
} from '@/demo-console/handler';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
};

/**
 * "Open the demo console" (0.8-e1): signs a two-minute identity token for the demo's one user and
 * sends the browser to the demo console with it in the fragment, as docs/admin.md shows for an
 * app's own sign-in. Anyone may: the demo console is public, read-only and made up. Limited like
 * any sign-in, 5 a minute per address; the console then limits its own sign-ins as well.
 */
export async function GET(request: Request): Promise<Response> {
  const wait = await demoSignInWait(demoClientIp(request));
  if (wait > 0) {
    return new Response('Too many sign-ins to the demo console. Try again in a minute.\n', {
      status: 429,
      headers: {
        ...HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Retry-After': String(wait),
      },
    });
  }
  const token = signDemoIdentity();
  if (!token) return new Response(null, { status: 404, headers: HEADERS });
  return new Response(null, {
    status: 303,
    headers: { ...HEADERS, Location: `${DEMO_CONSOLE_PATH}#identity=${token}` },
  });
}
