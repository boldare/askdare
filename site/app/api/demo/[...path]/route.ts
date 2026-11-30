import { DEMO_CONSOLE_PATH, demoHandlers } from '@/demo-console/handler';

/**
 * The public demo console (0.8-e1): only `/api/demo/admin` and what is under it. Every other path
 * of the demo's handler, the chat itself included, answers 404, so no visitor can chat with its
 * bots or put a real conversation among its made-up records. The console's sign-in takes the
 * demo's identity token only, never ADMIN_SECRET: the demo has one user, a `reviewer`.
 */

const notFound = (): Response => new Response(null, { status: 404 });

const isConsole = (request: Request): boolean => {
  const { pathname } = new URL(request.url);
  return pathname === DEMO_CONSOLE_PATH || pathname.startsWith(`${DEMO_CONSOLE_PATH}/`);
};

/** A sign-in body is at most a few kilobytes: read no more than that. */
const MAX_SIGN_IN_BYTES = 8 * 1024;

async function readCapped(request: Request): Promise<string | undefined> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SIGN_IN_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Lets an identity sign-in through, with its body read once; refuses the admin secret. */
async function identitySignIn(request: Request): Promise<Request | Response> {
  const text = await readCapped(request);
  let body: unknown;
  try {
    body = text === undefined ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  const keys = body && typeof body === 'object' ? Object.keys(body) : [];
  if (keys.length !== 1 || keys[0] !== 'identity') {
    // The answer a wrong secret gets, so the page says the sign-in didn't work.
    return Response.json(
      { error: { code: 'unauthorized', message: 'The demo console signs in from the site only.' } },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  // From its parts: on some Node versions, Next's request isn't a Request that `new Request()` takes.
  // Without the original length: the body is the decoded text, which may differ in bytes.
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  headers.delete('transfer-encoding');
  return new Request(request.url, {
    method: request.method,
    headers,
    body: text,
    signal: request.signal,
  });
}

export async function GET(request: Request): Promise<Response> {
  if (!isConsole(request)) return notFound();
  const handlers = await demoHandlers();
  return handlers ? handlers.GET(request) : notFound();
}

export async function POST(request: Request): Promise<Response> {
  if (!isConsole(request)) return notFound();
  const handlers = await demoHandlers();
  if (!handlers) return notFound();
  if (new URL(request.url).pathname !== `${DEMO_CONSOLE_PATH}/api/session`) {
    return handlers.POST(request);
  }
  const signIn = await identitySignIn(request);
  return signIn instanceof Response ? signIn : handlers.POST(signIn);
}
