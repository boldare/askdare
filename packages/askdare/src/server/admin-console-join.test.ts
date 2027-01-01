import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminRole } from '../admin/dashboard';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore } from '../admin/port';
import { type Bot, createBot } from '../bot/define-bot';
import { personItems, storedLiveNote, visitorItems } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import type { ModelGateway, TurnRequest } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { memoryLiveChannel } from '../testing/memory-live-channel';
import type { ConsoleAssets } from './admin-console';
import { adminWriter } from './admin-records';
import { type AdminAllow, hasRole } from './admin-roles';
import {
  type ChatConsoleAction,
  type ChatHandlerAdminConsoleLiveOptions,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// The console's API for joining a conversation nobody asked about (ADR-0055, decision 8): the
// `live-join` action, and Join chat in the review. The handler with the memory stores and the
// admin console, as in the tests of the other live actions.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const CHAT_SECRET = 'am9pbi1jb25zb2xlLWFwaS10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg=';
const IDENTITY_SECRET = 'aWRlbnRpdHktam9pbi1jb25zb2xlLXRlc3RzLTk4NzY1NDMy';
const ADMIN_SECRET = 'YWRtaW4tc2VjcmV0LWpvaW4tY29uc29sZS10ZXN0cy0xMjM0';
/** Values that must never reach a log line, an error report or `onAction`. */
const JOIN_TEXT = 'join-private-words-17';
const NAME = 'Tom Nowak';
const MINUTE = 60_000;

const assets: EmbedAssets = {
  loaderJs: '',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.a.js',
  widgetCssFile: 'widget.b.css',
  fontsCss: '',
  fontsCssFile: 'fonts.c.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.d.css',
};
const consoleAssets: ConsoleAssets = {
  ADMIN_JS: '',
  ADMIN_CSS: '',
  ADMIN_JS_FILE: 'console.0123456789ab.js',
  ADMIN_CSS_FILE: 'console.ba9876543210.css',
  ADMIN_CHUNKS: {},
  ADMIN_PRELOAD_FILES: [],
};

const support = createBot({
  id: 'support',
  model: 'test-model',
  instructions: 'Help.',
  handoff: { live: { names: true, join: true } },
});
const sales = createBot({
  id: 'sales',
  model: 'test-model',
  instructions: 'Sell.',
  handoff: { live: true },
});
const docs = createBot({ id: 'docs', model: 'test-model', instructions: 'Read.' });

const ALLOW = {
  viewer: 'viewer',
  reviewer: 'reviewer',
  developer: 'developer',
  owner: 'owner',
  'support-reviewer': { role: 'reviewer', bots: ['support'] },
  'sales-reviewer': { role: 'reviewer', bots: ['sales'] },
  'docs-developer': { role: 'developer', bots: ['docs'] },
} as const satisfies AdminAllow;
const ROLES: readonly AdminRole[] = ['viewer', 'reviewer', 'developer', 'owner'];

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request: TurnRequest) => {
    const base = request.conversations;
    await base.append(request.conversationId, [visitorItem(request)]);
    await base.append(request.conversationId, [
      {
        id: newItemId(),
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        parts: [{ type: 'text', text: 'Answer.' }],
      },
    ]);
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Answer.' });
    return { reason: 'completed', usage };
  },
};

let clock: number;
let tokens: TokenService;
let conversations: ConversationStore;
let store: AdminStore;
let limitsStore: RateLimitStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let heard: ChatConsoleAction[];
let answers: string[];
let addresses = 0;
let joins = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 31, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: CHAT_SECRET });
  conversations = memoryConversations();
  store = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  heard = [];
  answers = [];
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface Options {
  /** `false`: no `admin.console.live`, and a live channel for the bots with live chat. */
  readonly live?: ChatHandlerAdminConsoleLiveOptions | false;
  readonly conversations?: ConversationStore;
  readonly transcripts?: boolean;
  /** A live channel beside the console. */
  readonly channel?: boolean;
  readonly bots?: readonly Bot[];
}

function makeHandler(options: Options = {}): RequestHandler {
  const onError = (error: { code: string; message: string }): void => {
    errors.push(`${error.code}: ${error.message}`);
  };
  const writer = adminWriter(store, {
    transcripts: options.transcripts ?? false,
    retentionDays: 30,
    onError,
  });
  const consoleLive =
    options.live === false
      ? undefined
      : resolveConsoleLive(
          {
            offer: 'always',
            onAction: (action: ChatConsoleAction) => {
              heard.push(action);
            },
            ...options.live,
          },
          { liveChannel: options.channel === true },
        );
  const bots = options.bots ?? [support, sales, docs];
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots: options.live === false ? bots.map(withoutJoin) : bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: options.conversations ?? conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    identity: () => createIdentityVerifier({ secret: IDENTITY_SECRET, chatSecret: CHAT_SECRET }),
    waitUntil: (work) => pending.push(work),
    ...(consoleLive ? { consoleLive } : {}),
    ...(options.channel || !consoleLive ? { liveChannel: memoryLiveChannel() } : {}),
    admin: {
      retentionDays: 30,
      writer,
      console: { allow: ALLOW, secret: () => ADMIN_SECRET, assets: async () => consoleAssets },
    },
  });
}

/** The same bot without `handoff.live.join`, for an app without `admin.console.live`. */
function withoutJoin(bot: Bot): Bot {
  const live = bot.handoff?.live;
  if (!live?.join || !bot.handoff) return bot;
  return { ...bot, handoff: { ...bot.handoff, live: { ...live, join: undefined } } };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const nextIp = (): Record<string, string> => {
  addresses += 1;
  return { 'x-test-ip': `10.8.${Math.floor(addresses / 250)}.${addresses % 250}` };
};

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly botId: string;
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

async function converse(handler: RequestHandler, botId = 'support'): Promise<Visitor> {
  const ip = nextIp();
  const session = (await (await handler(post('/session', { botId }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const text = await (await handler(post('/messages', { botId, text: 'Hi' }, auth))).text();
  const events = new SseParser().push(text).flatMap((raw): ProtocolEvent[] => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(text);
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, botId);
  return { botId, auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

async function press(handler: RequestHandler, visitor: Visitor): Promise<void> {
  const response = await handler(
    post('/handoff', { botId: visitor.botId, resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(await response.json()).toEqual({ state: 'waiting' });
  await settled();
}

const identityToken = (sub: string, name?: string): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(name === undefined ? {} : { name })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('askdare:admin')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(new TextEncoder().encode(IDENTITY_SECRET));
};

async function signInAs(handler: RequestHandler, sub: string, name?: string): Promise<string> {
  const response = await handler(
    post('/admin/api/session', { identity: await identityToken(sub, name) }, nextIp()),
  );
  const answer = (await response.json()) as Record<string, unknown>;
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return String(answer['token']);
}

// biome-ignore lint/suspicious/noExplicitAny: the answers' shapes are what these tests check
type Json = any;

async function ask(
  handler: RequestHandler,
  token: string,
  action: string,
  body: unknown,
): Promise<{ readonly status: number; readonly body: Json }> {
  const response = await handler(
    post(`/admin/api/${action}`, body, { authorization: `Bearer ${token}` }),
  );
  const text = await response.text();
  answers.push(text);
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

/** A reference to the conversation, sealed for the token's session as a list would seal it. */
async function referenceOf(token: string, conversationId: string): Promise<string> {
  const session = await tokens.verifyAdmin(token);
  return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
}

const joinBody = (reference: string, text = JOIN_TEXT) => {
  joins += 1;
  return { reference, id: `join_${String(joins).padStart(12, '0')}`, text };
};

/** The live notes in order: state changes and who wrote. */
async function notes(conversationId: string): Promise<string[]> {
  const { items } = await conversations.page(conversationId, { limit: 1_000 });
  return items.flatMap((item) => {
    const note = storedLiveNote(item);
    if (!note) return [];
    return [note.kind === 'state' ? note.state : note.kind];
  });
}

describe('live-join', () => {
  it('stores the first message, answers the chat as the Live view lists it, and a resend alone', async () => {
    const handler = makeHandler();
    const visitor = await converse(handler);
    const token = await signInAs(handler, 'reviewer', NAME);
    const reference = await referenceOf(token, visitor.conversationId);
    const body = joinBody(reference);
    const first = await ask(handler, token, 'live-join', body);
    expect(first).toEqual({
      status: 200,
      body: {
        outcome: 'stored',
        chat: {
          reference,
          target: expect.stringMatching(/^console:[0-9a-f]{32}$/),
          bot: 'support',
          state: 'live',
          openedAt: clock,
          activityAt: clock,
          by: NAME,
        },
      },
    });
    expect(await notes(visitor.conversationId)).toEqual(['live', 'person']);
    const resent = await ask(handler, token, 'live-join', body);
    expect(resent).toEqual({ status: 200, body: { outcome: 'stored' } });
    expect(await notes(visitor.conversationId)).toEqual(['live', 'person']);
    await settled();
    // The chat is on the list, and the poll lists it.
    const poll = await ask(handler, token, 'live', {});
    expect(poll.body.chats).toEqual([
      expect.objectContaining({ target: first.body.chat.target, state: 'live', by: NAME }),
    ]);
    // `onAction` hears a join and a reply after each `stored`, never the text.
    expect(heard.map((action) => action.action)).toEqual(['join', 'reply', 'join', 'reply']);
    for (const action of heard) {
      expect(action).toEqual({
        action: expect.any(String),
        subject: 'reviewer',
        bot: 'support',
        conversationId: visitor.conversationId,
        at: clock,
      });
    }
    expect(JSON.stringify(heard)).not.toContain(JOIN_TEXT);
    for (const line of [...logged, ...errors]) {
      expect(line).not.toContain(JOIN_TEXT);
      expect(line).not.toContain(visitor.conversationId);
    }
  });

  it('answers open while a chat waits or goes on, deleted for a gone conversation, and no by without a name', async () => {
    const handler = makeHandler();
    const token = await signInAs(handler, 'reviewer');
    const waiting = await converse(handler);
    await press(handler, waiting);
    const open = await ask(
      handler,
      token,
      'live-join',
      joinBody(await referenceOf(token, waiting.conversationId)),
    );
    expect(open.body).toEqual({ outcome: 'open' });
    expect(await notes(waiting.conversationId)).toEqual(['waiting']);
    const gone = await referenceOf(token, 'conv_gone');
    expect((await ask(handler, token, 'live-join', joinBody(gone))).body).toEqual({
      outcome: 'deleted',
    });
    const fresh = await converse(handler);
    const stored = await ask(
      handler,
      token,
      'live-join',
      joinBody(await referenceOf(token, fresh.conversationId)),
    );
    expect(stored.body.outcome).toBe('stored');
    expect(stored.body.chat).not.toHaveProperty('by');
    expect(heard.map((action) => action.action)).toEqual(['join', 'reply']);
    expect(heard[0]).toMatchObject({ subject: 'reviewer', conversationId: fresh.conversationId });
  });

  it('refuses a body with an unknown key or past a bound, with 400', async () => {
    const handler = makeHandler();
    const visitor = await converse(handler);
    const token = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, visitor.conversationId);
    for (const body of [
      { ...joinBody(reference), target: 'console:abc' },
      { reference, id: 'short', text: 'Hi' },
      { reference, id: 'i'.repeat(65), text: 'Hi' },
      { reference, id: 'i'.repeat(16), text: 'x'.repeat(16_001) },
      { reference: '', id: 'i'.repeat(16), text: 'Hi' },
      { reference: 'r'.repeat(4_097), id: 'i'.repeat(16), text: 'Hi' },
      { id: 'i'.repeat(16), text: 'Hi' },
    ]) {
      expect(
        (await ask(handler, token, 'live-join', body)).status,
        JSON.stringify(body).slice(0, 60),
      ).toBe(400);
    }
    // Past cleaning, the server's own bounds.
    for (const text of ['   ', 'x'.repeat(4_001)]) {
      const { status, body } = await ask(handler, token, 'live-join', joinBody(reference, text));
      expect(status).toBe(400);
      expect(body.error.code).toBe('invalid_input');
    }
    expect(await notes(visitor.conversationId)).toEqual([]);
  });

  describe.each(['reviewer', 'developer'] as const)('with role %s', (liveRole) => {
    it('answers 404 below the role and outside the scope, before reading the body', async () => {
      const handler = makeHandler({ live: { role: liveRole } });
      const visitor = await converse(handler);
      for (const role of ROLES) {
        const token = await signInAs(handler, role);
        const reference = await referenceOf(token, visitor.conversationId);
        const { status } = await ask(handler, token, 'live-join', joinBody(reference));
        expect(status, role).toBe(hasRole(role, liveRole) ? 200 : 404);
        expect((await ask(handler, token, 'live-join', 'not json')).status, role).toBe(
          hasRole(role, liveRole) ? 400 : 404,
        );
      }
      // A scope without a live bot, and one whose live bot isn't the conversation's.
      const other = await converse(handler);
      for (const sub of ['docs-developer', 'sales-reviewer']) {
        const token = await signInAs(handler, sub);
        const reference = await referenceOf(token, other.conversationId);
        expect((await ask(handler, token, 'live-join', joinBody(reference))).status, sub).toBe(404);
      }
      expect(await notes(other.conversationId)).toEqual([]);
    });
  });

  it("answers 404 for a bot without join, and for the playground's and eval's conversations", async () => {
    const handler = makeHandler();
    const token = await signInAs(handler, 'owner');
    const theirs = await converse(handler, 'sales');
    expect(
      (
        await ask(
          handler,
          token,
          'live-join',
          joinBody(await referenceOf(token, theirs.conversationId)),
        )
      ).status,
    ).toBe(404);
    // Before the text is checked: an empty one says nothing about the bot either.
    const blank = joinBody(await referenceOf(token, theirs.conversationId), '   ');
    expect((await ask(handler, token, 'live-join', blank)).status).toBe(404);
    for (const owner of ['admin:playground', 'eval:run']) {
      const id = await conversations.create({ botId: 'support', owner });
      const { status } = await ask(
        handler,
        token,
        'live-join',
        joinBody(await referenceOf(token, id)),
      );
      expect(status, owner).toBe(404);
      expect(await notes(id)).toEqual([]);
    }
    expect(heard).toEqual([]);
  });

  it("answers 404 while the console's settings leave the console out, or turn live chat off", async () => {
    for (const fields of [
      { answerIn: { value: 'channel', at: clock } },
      { enabled: { value: false, at: clock } },
    ]) {
      store = memoryAdminStore();
      await store.liveSettings?.put('support', fields, 0);
      const handler = makeHandler({ live: { settings: true }, channel: true });
      const visitor = await converse(handler);
      const token = await signInAs(handler, 'owner');
      const reference = await referenceOf(token, visitor.conversationId);
      expect(
        (await ask(handler, token, 'live-join', joinBody(reference))).status,
        Object.keys(fields)[0],
      ).toBe(404);
      const review = await ask(handler, token, 'conversation', { conversation: reference });
      expect(review.status).toBe(200);
      expect(review.body).not.toHaveProperty('join');
    }
  });
});

describe('the review offers Join chat', () => {
  it('for a visitor’s conversation of a bot that can join, active in the last 10 minutes, with no chat', async () => {
    for (const transcripts of [false, true]) {
      store = memoryAdminStore();
      const handler = makeHandler({ transcripts });
      const visitor = await converse(handler);
      const token = await signInAs(handler, 'reviewer');
      const reference = await referenceOf(token, visitor.conversationId);
      const review = () => ask(handler, token, 'conversation', { conversation: reference });
      const offered = await review();
      expect(offered.status).toBe(200);
      expect(offered.body.join, String(transcripts)).toBe(true);
      expect(offered.body[transcripts ? 'transcript' : 'messages']).toHaveLength(
        transcripts ? 1 : 2,
      );
      const start = clock;
      clock = start + 9 * MINUTE + 59_000;
      expect((await review()).body.join, String(transcripts)).toBe(true);
      clock = start + 10 * MINUTE + 1_000;
      expect((await review()).body, String(transcripts)).not.toHaveProperty('join');
      // A message brings it back: the last activity is the newest of the reads.
      const again = await handler(
        post(
          '/messages',
          { botId: 'support', text: 'Still here', resumeToken: visitor.resumeToken },
          visitor.auth,
        ),
      );
      await again.text();
      await settled();
      expect((await review()).body.join, String(transcripts)).toBe(true);
    }
  });

  it('never while a chat waits, goes on or is out of reach, nor for a user who may not answer', async () => {
    const handler = makeHandler({ live: { role: 'developer' } });
    const visitor = await converse(handler);
    const developer = await signInAs(handler, 'developer');
    const reviewer = await signInAs(handler, 'reviewer');
    const review = async (token: string) =>
      (
        await ask(handler, token, 'conversation', {
          conversation: await referenceOf(token, visitor.conversationId),
        })
      ).body;
    expect((await review(developer)).join).toBe(true);
    // A reviewer reads the conversation, but doesn't answer live chats here.
    expect(await review(reviewer)).not.toHaveProperty('join');
    await press(handler, visitor);
    expect(await review(developer)).not.toHaveProperty('join');
    const reference = await referenceOf(developer, visitor.conversationId);
    const poll = await ask(handler, developer, 'live', {});
    const target = poll.body.chats[0].target;
    await ask(handler, developer, 'live-reply', {
      reference,
      target,
      id: `reply_${'0'.repeat(12)}`,
      text: 'Hi.',
    });
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'live', 'person']);
    expect(await review(developer)).not.toHaveProperty('join');
    await ask(handler, developer, 'live-end', { reference, target });
    expect((await review(developer)).join).toBe(true);
    // A chat whose state note lies further back than a scan reads may be going on.
    const far = await converse(handler);
    await press(handler, far);
    const filler = Array.from({ length: 300 }, (_, index) => [
      ...personItems(`Old ${index}`, clock),
      ...visitorItems(`Mine ${index}`, clock),
    ]).flat();
    for (let index = 0; index < filler.length; index += 200) {
      await conversations.append(far.conversationId, filler.slice(index, index + 200));
    }
    const distant = await ask(handler, developer, 'conversation', {
      conversation: await referenceOf(developer, far.conversationId),
    });
    expect(distant.status).toBe(200);
    expect(distant.body).not.toHaveProperty('join');
  });

  it('never when the read of the chat’s state fails, and shows the review all the same', async () => {
    let down = false;
    const handler = makeHandler({
      transcripts: true,
      conversations: {
        ...conversations,
        page: async (...args) => {
          if (down) throw new Error('down');
          return conversations.page(...args);
        },
      },
    });
    const visitor = await converse(handler);
    const token = await signInAs(handler, 'reviewer');
    const reference = await referenceOf(token, visitor.conversationId);
    const review = () => ask(handler, token, 'conversation', { conversation: reference });
    expect((await review()).body.join).toBe(true);
    down = true;
    const failed = await review();
    expect(failed.status).toBe(200);
    expect(failed.body.transcript).toHaveLength(1);
    expect(failed.body).not.toHaveProperty('join');
  });

  it("never for a bot without join, or the playground's or eval's conversations", async () => {
    const handler = makeHandler();
    const token = await signInAs(handler, 'owner');
    const theirs = await converse(handler, 'sales');
    const review = async (id: string) =>
      (await ask(handler, token, 'conversation', { conversation: await referenceOf(token, id) }))
        .body;
    expect(await review(theirs.conversationId)).not.toHaveProperty('join');
    for (const owner of ['admin:playground', 'eval:run']) {
      const id = await conversations.create({ botId: 'support', owner });
      await conversations.append(id, [
        { id: newItemId(), type: 'message', role: 'user', parts: [{ type: 'text', text: 'Hi' }] },
      ]);
      expect(await review(id), owner).not.toHaveProperty('join');
    }
  });

  it('reads the conversation store no more often for a bot without join than an app without live chat', async () => {
    const counts = async (options: Options): Promise<{ info: number; page: number }> => {
      let info = 0;
      let page = 0;
      const counting: ConversationStore = {
        ...conversations,
        info: async (id, signal) => {
          info += 1;
          return conversations.info(id, signal);
        },
        page: async (id, request) => {
          page += 1;
          return conversations.page(id, request);
        },
      };
      const handler = makeHandler({ ...options, conversations: counting });
      const visitor = await converse(handler, 'sales');
      const token = await signInAs(handler, 'owner');
      const reference = await referenceOf(token, visitor.conversationId);
      info = 0;
      page = 0;
      expect((await ask(handler, token, 'conversation', { conversation: reference })).status).toBe(
        200,
      );
      return { info, page };
    };
    for (const transcripts of [false, true]) {
      const withJoin = await counts({ transcripts });
      const without = await counts({ transcripts, live: false });
      expect(withJoin, String(transcripts)).toEqual(without);
    }
  });
});
