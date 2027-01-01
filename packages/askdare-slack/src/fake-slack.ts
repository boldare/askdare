// A fake Slack for the tests, written from Slack's Web API and Events API docs (checked on
// 2026-12-20): chat.postMessage, conversations.history and conversations.replies with metadata,
// users.info, users.getPresence and dnd.info (from Slack's method pages as found on 2026-12-25),
// and signed event requests. Not exported by the package.
import { createHmac } from 'node:crypto';
import { type HttpHandler, HttpResponse, http } from 'msw';

export const BOT_TOKEN = 'xoxb-test-4f9a1c';
export const SIGNING_SECRET = 'slack-signing-secret-8e1d';
/** This app, as Slack names it in every event and on its own messages. */
export const APP_ID = 'A0APP00001';
export const BOT_ID = 'B0BOT00001';
export const CHANNEL = 'C0SUPPORT1';

export type ScriptedAnswer =
  | {
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: unknown;
    }
  | 'hang'
  | 'network';

export type FakeMethod =
  | 'chat.postMessage'
  | 'conversations.history'
  | 'conversations.replies'
  | 'users.info'
  | 'users.getPresence'
  | 'dnd.info';

/** What `dnd.info` answers for a user other than the token's own: no `snooze_*` fields. */
export interface FakeDnd {
  readonly dnd_enabled: boolean;
  readonly next_dnd_start_ts?: number;
  readonly next_dnd_end_ts?: number;
}

export interface RecordedCall {
  readonly method: FakeMethod;
  readonly headers: Headers;
  readonly body: string;
  /** The JSON body or the form's fields. */
  readonly params: Readonly<Record<string, unknown>>;
  /** When the request arrived, in epoch milliseconds. */
  readonly at: number;
}

export interface FakeMessage {
  readonly channel: string;
  readonly ts: string;
  readonly text: string;
  readonly threadTs?: string | undefined;
  readonly appId?: string | undefined;
  readonly metadata?: unknown;
}

export interface FakeSlack {
  readonly handlers: readonly HttpHandler[];
  readonly calls: RecordedCall[];
  /** Every message in every channel, oldest first: the app's posts and those a test adds. */
  readonly messages: FakeMessage[];
  /** Answers the next calls of the method with these, in order, then behaves again. */
  readonly script: (method: FakeMethod, ...answers: ScriptedAnswer[]) => void;
  /** A message posted by someone else, such as another app's metadata or a person's message. */
  readonly add: (message: Omit<FakeMessage, 'ts'>) => FakeMessage;
  /** Users `users.info` knows. */
  readonly users: Map<string, Readonly<Record<string, unknown>>>;
  /** Users `users.getPresence` and `dnd.info` know, and their presence. */
  readonly presence: Map<string, 'active' | 'away'>;
  /** `dnd.info`'s answer per user. A known user without one gets `{ dnd_enabled: false }`. */
  readonly dnd: Map<string, FakeDnd>;
  readonly callsOf: (method: FakeMethod) => RecordedCall[];
}

async function hang(request: Request): Promise<Response> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    request.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
  return HttpResponse.error();
}

export function fakeSlack(): FakeSlack {
  const calls: RecordedCall[] = [];
  const messages: FakeMessage[] = [];
  const scripts = new Map<FakeMethod, ScriptedAnswer[]>();
  const users = new Map<string, Readonly<Record<string, unknown>>>();
  const presence = new Map<string, 'active' | 'away'>();
  const dnd = new Map<string, FakeDnd>();
  let clock = 1_790_000_000;

  const nextTs = (): string => {
    clock += 1;
    return `${clock}.000100`;
  };

  const add = (message: Omit<FakeMessage, 'ts'>): FakeMessage => {
    const stored = { ...message, ts: nextTs() };
    messages.push(stored);
    return stored;
  };

  const handler = (
    method: FakeMethod,
    answer: (params: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>,
  ): HttpHandler =>
    http.post(`https://slack.com/api/${method}`, async ({ request }) => {
      const body = await request.text();
      const json = request.headers.get('content-type')?.startsWith('application/json') ?? false;
      const params: Record<string, unknown> = json
        ? (JSON.parse(body) as Record<string, unknown>)
        : Object.fromEntries(new URLSearchParams(body));
      calls.push({ method, headers: request.headers, body, params, at: Date.now() });
      const scripted = scripts.get(method)?.shift();
      if (scripted === 'network') return HttpResponse.error();
      if (scripted === 'hang') return hang(request);
      if (scripted) {
        return HttpResponse.json(scripted.body ?? null, {
          status: scripted.status,
          ...(scripted.headers ? { headers: scripted.headers } : {}),
        });
      }
      if (request.headers.get('authorization') !== `Bearer ${BOT_TOKEN}`) {
        return HttpResponse.json({ ok: false, error: 'invalid_auth' });
      }
      return HttpResponse.json(answer(params));
    });

  const handlers = [
    handler('chat.postMessage', (params) => {
      const channel = params['channel'];
      if (typeof channel !== 'string' || !/^[CG]/.test(channel)) {
        return { ok: false, error: 'channel_not_found' };
      }
      const threadTs = typeof params['thread_ts'] === 'string' ? params['thread_ts'] : undefined;
      const message = add({
        channel,
        text: String(params['text']),
        threadTs,
        appId: APP_ID,
        metadata: params['metadata'],
      });
      return {
        ok: true,
        channel,
        ts: message.ts,
        message: { type: 'message', text: message.text, bot_id: BOT_ID, app_id: APP_ID },
      };
    }),
    handler('conversations.history', (params) => {
      const latest = Number(params['latest'] ?? Number.POSITIVE_INFINITY);
      const inclusive = params['inclusive'] === 'true';
      const metadata = params['include_all_metadata'] === 'true';
      const limit = Number(params['limit'] ?? 100);
      // Top-level messages only, newest first, as Slack returns a channel's history.
      const found = messages
        .filter(
          (message) =>
            message.channel === params['channel'] &&
            (message.threadTs === undefined || message.threadTs === message.ts) &&
            (inclusive ? Number(message.ts) <= latest : Number(message.ts) < latest),
        )
        .reverse()
        .slice(0, limit)
        .map((message) => ({
          type: 'message',
          ts: message.ts,
          text: message.text,
          ...(message.appId ? { app_id: message.appId, bot_id: BOT_ID } : { user: 'U0PERSON01' }),
          ...(metadata && message.metadata ? { metadata: message.metadata } : {}),
        }));
      return { ok: true, messages: found, has_more: false };
    }),
    handler('conversations.replies', (params) => {
      const metadata = params['include_all_metadata'] === 'true';
      const limit = Number(params['limit'] ?? 1000);
      const inChannel = messages.filter((message) => message.channel === params['channel']);
      const found = inChannel.find((message) => message.ts === params['ts']);
      if (!found) return { ok: false, error: 'thread_not_found' };
      // The thread of a parent or of any reply in it: the parent first, then its replies.
      const root = found.threadTs ?? found.ts;
      const thread = inChannel.filter((message) => (message.threadTs ?? message.ts) === root);
      const replies = thread.length > 1;
      return {
        ok: true,
        messages: thread.slice(0, limit).map((message) => ({
          type: 'message',
          ts: message.ts,
          text: message.text,
          ...(replies ? { thread_ts: root } : {}),
          ...(message.appId ? { app_id: message.appId, bot_id: BOT_ID } : { user: 'U0PERSON01' }),
          ...(metadata && message.metadata ? { metadata: message.metadata } : {}),
        })),
        has_more: thread.length > limit,
      };
    }),
    handler('users.info', (params) => {
      const user = users.get(String(params['user']));
      return user ? { ok: true, user } : { ok: false, error: 'user_not_found' };
    }),
    handler('users.getPresence', (params) => {
      const known = presence.get(String(params['user']));
      return known ? { ok: true, presence: known } : { ok: false, error: 'user_not_found' };
    }),
    handler('dnd.info', (params) => {
      const user = String(params['user']);
      if (!presence.has(user)) return { ok: false, error: 'user_not_found' };
      return { ok: true, ...(dnd.get(user) ?? { dnd_enabled: false }) };
    }),
  ];

  return {
    handlers,
    calls,
    messages,
    users,
    presence,
    dnd,
    add,
    script: (method, ...answers) => {
      scripts.set(method, [...(scripts.get(method) ?? []), ...answers]);
    },
    callsOf: (method) => calls.filter((call) => call.method === method),
  };
}

let eventCounter = 0;

/** An Events API envelope for this app, with a fresh `event_id`. */
export function envelope(
  event: Readonly<Record<string, unknown>>,
  fields: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  eventCounter += 1;
  return {
    token: 'deprecated-verification-token',
    team_id: 'T0TEAM0001',
    api_app_id: APP_ID,
    type: 'event_callback',
    event_id: `Ev0TEST${String(eventCounter).padStart(5, '0')}`,
    event_time: 1_790_000_000,
    event,
    ...fields,
  };
}

/** A request as Slack sends it to the Request URL, signed with `secret` at `at` (epoch ms). */
export function signedRequest(
  url: string,
  payload: unknown,
  options: {
    readonly secret?: string;
    readonly at?: number;
    readonly retryNum?: number;
    readonly raw?: string;
  } = {},
): Request {
  const body = options.raw ?? JSON.stringify(payload);
  const timestamp = String(Math.floor((options.at ?? Date.now()) / 1000));
  const signature = `v0=${createHmac('sha256', options.secret ?? SIGNING_SECRET)
    .update(`v0:${timestamp}:${body}`)
    .digest('hex')}`;
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': signature,
      ...(options.retryNum === undefined
        ? {}
        : {
            'x-slack-retry-num': String(options.retryNum),
            'x-slack-retry-reason': 'http_timeout',
          }),
    },
    body,
  });
}
