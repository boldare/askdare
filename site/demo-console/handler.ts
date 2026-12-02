import { createHmac } from 'node:crypto';
import { type AdminStore, memoryAdminStore, memoryConversations } from '@boldare/askdare';
import { type ChatHandlers, createChatHandler } from '@boldare/askdare/next';
import { adminDashboard } from '@boldare/askdare-admin';
import { upstashStore } from '@boldare/askdare-upstash';
import { DEMO_PRICES, demoBots } from './bots';
import { seedDemoStore } from './seed';

/*
 * The public demo console (0.8-e1, ADR-0034 decision 7): a chat handler of its own at /api/demo,
 * which serves only its console (app/api/demo), to one user, `demo`, as a `reviewer`. Its records
 * are made up (seed.ts), in a memory admin store of its own; it never reaches the site's chat, its
 * admin store or its conversations (chat.ts), and it has no OpenAI key, so nothing in it can spend.
 *
 * Its secrets are derived from CHAT_SECRET, so a demo token works nowhere else and the site's own
 * tokens don't work here. Each instance seeds its own store when it first serves the demo.
 */

export const DEMO_BASE_PATH = '/api/demo';
export const DEMO_CONSOLE_PATH = `${DEMO_BASE_PATH}/admin`;
/** The one user the demo signs in, and their role. */
export const DEMO_USER = 'demo';

/** With Upstash connected, counters are shared across instances, under keys of the demo's own. */
const shared = Boolean(process.env['UPSTASH_REDIS_REST_URL'] || process.env['KV_REST_API_URL']);
// Outside the site's own `askdare:` keys, so nothing of the site's ever reads or sweeps them.
const DEMO_PREFIX = 'askdare-demo:';

/** A secret of the demo's own, derived from CHAT_SECRET: undefined when that isn't set. */
function derive(purpose: string): string | undefined {
  const chatSecret = process.env['CHAT_SECRET'];
  if (!chatSecret) return undefined;
  return createHmac('sha256', chatSecret)
    .update(`askdare-site:demo-console:${purpose}`)
    .digest('base64url');
}

const DAY_MS = 86_400_000;
/** The handlers and the UTC day they were seeded on. */
let current:
  | { readonly day: number; readonly handlers: Promise<ChatHandlers | undefined> }
  | undefined;

async function create(): Promise<ChatHandlers | undefined> {
  const secret = derive('chat');
  const identitySecret = derive('identity');
  // Without them the handler would fall back to the site's own secrets: no demo instead.
  if (!secret || !identitySecret) return undefined;
  const store: AdminStore = memoryAdminStore();
  await seedDemoStore(store, Date.now());
  return createChatHandler({
    basePath: DEMO_BASE_PATH,
    bots: demoBots,
    // No key: should anything here ever reach OpenAI, it is refused there, and nothing is spent.
    openaiApiKey: 'sk-demo-console-has-no-key',
    // A store of its own, never OpenAI's: reviews read the conversation store for markers.
    conversations: memoryConversations(),
    secret,
    previousSecrets: [],
    identitySecret,
    // The console's limits per instance, apart from the site's own console: shared, its sign-in
    // limit of 20 an hour across the app would close the public demo after 20 visitors. Its one
    // user's way in is public anyway; the site's route limits sign-ins per address.
    // Required by the bots' handoff and forms; the demo's route never serves the chat.
    onHandoff: () => {
      throw new Error('The demo console takes no handoffs.');
    },
    onLead: () => {},
    admin: {
      store,
      transcripts: true,
      console: {
        allow: { [DEMO_USER]: 'reviewer' },
        dashboard: adminDashboard({ prices: DEMO_PRICES }),
      },
    },
  });
}

/**
 * The demo's handlers, made and seeded on first use (`next build` needs no secret), and again on
 * an instance's first request of each UTC day, so the records always end today; undefined without
 * CHAT_SECRET. Sessions carry on: the secrets stay the same.
 */
export function demoHandlers(): Promise<ChatHandlers | undefined> {
  const day = Math.floor(Date.now() / DAY_MS);
  if (current?.day !== day) {
    const handlers = create().catch((error: unknown) => {
      if (current?.handlers === handlers) current = undefined;
      throw error;
    });
    current = { day, handlers };
  }
  return current.handlers;
}

/**
 * A short-lived identity token for `demo` (audience `askdare:admin`), as an app's own admin page
 * signs one (docs/admin.md, "Sign in"); undefined without CHAT_SECRET.
 */
export function signDemoIdentity(now = Date.now()): string | undefined {
  const secret = derive('identity');
  if (!secret) return undefined;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const claims = { sub: DEMO_USER, aud: 'askdare:admin', iat, exp: iat + 120 };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

/** Where the sign-in route counts its sign-ins: Upstash under the demo's keys, else memory. */
interface Counter {
  hit(key: string, windowMs: number, amount: number): Promise<{ count: number; resetMs: number }>;
}

/** Per instance, bounded: windows that ended are dropped, and at most 10 000 keys are kept. */
function memoryCounter(): Counter {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    async hit(key, windowMs, amount) {
      const now = Date.now();
      let window = windows.get(key);
      if (!window || window.resetAt <= now) {
        if (windows.size >= 10_000) {
          for (const [stale, value] of windows) if (value.resetAt <= now) windows.delete(stale);
          if (windows.size >= 10_000) windows.clear();
        }
        window = { count: 0, resetAt: now + windowMs };
        windows.set(key, window);
      }
      window.count += amount;
      return { count: window.count, resetMs: window.resetAt - now };
    },
  };
}

let counter: Counter | undefined;

/**
 * The sign-in route's limit, as the console's own: 5 a minute per address. Resolves to the
 * seconds to wait, or 0 when the sign-in may go ahead.
 */
export async function demoSignInWait(clientIp: string): Promise<number> {
  counter ??= shared ? upstashStore({ prefix: DEMO_PREFIX }) : memoryCounter();
  const { count, resetMs } = await counter.hit(`sign-in:${clientIp}`, 60_000, 1);
  return count > 5 ? Math.max(1, Math.ceil(resetMs / 1000)) : 0;
}

/**
 * The client's address for the limit, as askdare reads it by default: on Vercel, `x-real-ip`;
 * elsewhere the last `x-forwarded-for` entry, which the one proxy in front added. IPv6 is cut to
 * its first four groups, roughly a /64, which one client often holds whole.
 */
export function demoClientIp(request: Request): string {
  const forwarded = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const ip =
    (process.env['VERCEL']
      ? (request.headers.get('x-real-ip') ?? forwarded[0])
      : forwarded[forwarded.length - 1]) ?? 'unknown';
  return (ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip).slice(0, 64);
}
