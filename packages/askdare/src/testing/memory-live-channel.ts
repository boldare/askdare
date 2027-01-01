import type {
  LiveChannel,
  LiveEarlierConversation,
  LiveEarlierMessage,
  LiveEndReason,
  LiveEvent,
} from '../handoff/live';
import type { ChatHandoffReport } from '../handoff/report';

/** One call askdare made to a {@link memoryLiveChannel}, in order. */
export type MemoryLiveCall =
  | {
      readonly kind: 'open';
      readonly report: ChatHandoffReport;
      /** The sealed reference of a live chat; absent for a one-way post. */
      readonly ref?: string | undefined;
      readonly target: string;
    }
  | { readonly kind: 'send'; readonly target: string; readonly text: string; readonly at: number }
  | { readonly kind: 'close'; readonly target: string; readonly reason: LiveEndReason }
  | {
      /** The conversation before the request, for a bot with `handoff.live.wholeConversation`. */
      readonly kind: 'earlier';
      readonly target: string;
      readonly messages: readonly LiveEarlierMessage[];
      readonly omitted: LiveEarlierConversation['omitted'];
    }
  | {
      /** A reply written in the admin console, once it was stored (ADR-0055). */
      readonly kind: 'post';
      readonly target: string;
      readonly text: string;
      readonly name?: string | undefined;
      readonly at: number;
    };

type MemoryLiveMethod = 'open' | 'send' | 'close' | 'earlier' | 'post';

export interface MemoryLiveChannelOptions {
  /** The route segment. Default `memory`. */
  readonly name?: string;
  /** Signs inbound requests, as a vendor's signing secret would. Default: a random one. */
  readonly secret?: string;
  /** Clock in milliseconds, for the 5-minute timestamp window. Default `Date.now`. */
  readonly now?: () => number;
  /** Where people's pictures may come from, as `LiveChannel.avatarOrigins`. Default none. */
  readonly avatarOrigins?: readonly string[];
  /** Whether it has `post()`, for the replies written in the admin console. Default `true`. */
  readonly post?: boolean;
}

/** An inbound event as a test writes it: `target` defaults to the one its `ref` was opened with. */
export type MemoryLiveEvent =
  | (Omit<Extract<LiveEvent, { kind: 'message' }>, 'target'> & { readonly target?: string })
  | (Omit<Extract<LiveEvent, { kind: 'end' }>, 'target'> & { readonly target?: string });

/** A live channel kept in memory, for tests: see {@link memoryLiveChannel}. */
export interface MemoryLiveChannel extends LiveChannel {
  /** Every call askdare made, oldest first. */
  readonly calls: readonly MemoryLiveCall[];
  /** The sealed reference a live chat was opened with, by its target. */
  refOf(target: string): string | undefined;
  /** The newest target opened, if any. */
  latestTarget(): string | undefined;
  /** Makes the next call of `method` throw, as a vendor's outage would. */
  failNext(method: 'open' | 'send' | 'close' | 'earlier' | 'post'): void;
  /**
   * A signed inbound request for `POST <basePath>/handoff/<name>` at `url`, as the vendor would
   * send it. `at` signs it at another time (epoch ms), to test the timestamp window; `secret`
   * signs it with another secret, to test a forged request.
   */
  inbound(
    url: string,
    events: readonly MemoryLiveEvent[],
    options?: { readonly at?: number; readonly secret?: string },
  ): Promise<Request>;
}

const SIGNATURE = 'x-askdare-memory-signature';
const TIMESTAMP = 'x-askdare-memory-timestamp';
/** The window of an inbound request's timestamp, as Slack's. */
const WINDOW_MS = 5 * 60 * 1000;

const encoder = new TextEncoder();

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings in time that depends on their length only. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * A live channel kept in memory (ADR-0044), for an app's tests and askdare's own: it records what
 * askdare asked of it and builds signed inbound requests, verified by `receive` as a vendor's
 * adapter would (an HMAC-SHA256 of the timestamp and the body, in a 5-minute window).
 */
export function memoryLiveChannel(options: MemoryLiveChannelOptions = {}): MemoryLiveChannel {
  const name = options.name ?? 'memory';
  const secret = options.secret ?? crypto.randomUUID();
  const now = options.now ?? Date.now;
  const calls: MemoryLiveCall[] = [];
  const refs = new Map<string, string>();
  const failing = new Set<MemoryLiveMethod>();
  let opened = 0;
  let latest: string | undefined;

  const check = (method: MemoryLiveMethod): void => {
    if (!failing.delete(method)) return;
    throw new Error(`memoryLiveChannel: ${method} failed`);
  };

  return {
    name,
    ...(options.avatarOrigins ? { avatarOrigins: options.avatarOrigins } : {}),
    calls,
    refOf: (target) => refs.get(target),
    latestTarget: () => latest,
    failNext: (method) => {
      failing.add(method);
    },

    async open(report, live) {
      check('open');
      opened += 1;
      const target = `memory:${opened}`;
      calls.push({ kind: 'open', report, ...(live ? { ref: live.ref } : {}), target });
      if (live) {
        refs.set(target, live.ref);
        latest = target;
      }
      return target;
    },

    async send(target, message) {
      check('send');
      calls.push({ kind: 'send', target, text: message.text, at: message.at });
    },

    async close(target, reason) {
      check('close');
      calls.push({ kind: 'close', target, reason });
    },

    // Posts nothing, so it never asks `active()`: the whole call is recorded at once.
    async earlier(target, conversation) {
      check('earlier');
      const { messages, omitted } = conversation;
      calls.push({ kind: 'earlier', target, messages, omitted });
    },

    ...(options.post === false
      ? {}
      : {
          async post(target: string, message: Parameters<NonNullable<LiveChannel['post']>>[1]) {
            check('post');
            const { text, name, at } = message;
            calls.push({ kind: 'post', target, text, ...(name === undefined ? {} : { name }), at });
          },
        }),

    async receive(request) {
      const signature = request.headers.get(SIGNATURE) ?? '';
      const timestamp = Number(request.headers.get(TIMESTAMP));
      if (!Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp * 1000) > WINDOW_MS) {
        throw new Error('memoryLiveChannel: stale request');
      }
      const body = await request.text();
      if (!same(signature, await hmac(secret, `${timestamp}.${body}`))) {
        throw new Error('memoryLiveChannel: bad signature');
      }
      const parsed = JSON.parse(body) as { events?: unknown };
      const events = Array.isArray(parsed.events) ? (parsed.events as LiveEvent[]) : [];
      return { response: new Response(null, { status: 200 }), events };
    },

    async inbound(url, events, signing = {}) {
      const resolved = events.map((event) => {
        if (event.target !== undefined) return event;
        let target: string | undefined;
        for (const [each, ref] of refs) if (ref === event.ref) target = each;
        return { ...event, target: target ?? 'memory:unknown' };
      });
      const body = JSON.stringify({ events: resolved });
      const timestamp = Math.floor((signing.at ?? now()) / 1000);
      return new Request(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SIGNATURE]: await hmac(signing.secret ?? secret, `${timestamp}.${body}`),
          [TIMESTAMP]: String(timestamp),
        },
        body,
      });
    },
  };
}
