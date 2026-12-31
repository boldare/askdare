import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveChat, AdminLiveChats, AdminStore, AdminWriteOptions } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { personItems, storedLiveNote, visitorItems } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import {
  type ConversationStore,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { ModelGateway, TurnRequest } from '../gateway';
import { personName } from '../handoff/live';
import type { HandoffTransport } from '../handoff/report';
import { createLimits, type Limits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import type { LiveResponse } from '../protocol/live';
import { liveResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import { adminWriter } from './admin-records';
import {
  type ChatHandlerAdminConsoleLiveOptions,
  liveConsole,
  overdueChats,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';
import { createLiveChats, type LiveChats } from './live';
import { codeLiveSettings, type EffectiveLiveSettings } from './live-settings';

// The admin console's `reply` and `endChat` (ADR-0055, decision 1) and the upkeep of the list of
// live chats (decision 2). The visitor's side goes through the handler. The console's goes through
// a second instance's `LiveChats` over the same stores, as another server would run it.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
/** Values that must never reach a log line or an error report. */
const REPLY_TEXT = 'reply-private-words-42';
const COLLEAGUE = 'Anna Kowalska';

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

const usage = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 1,
  reasoningTokens: 0,
};

let script: (request: TurnRequest) => Promise<void>;

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    const store = request.conversations;
    await store.append(request.conversationId, [visitorItem(request)]);
    await script(request);
    await store.append(request.conversationId, [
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
let addresses = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 28, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'Y29uc29sZS1yZXBseS10ZXN0cy1zZWNyZXQtMTIzNDU2' });
  conversations = memoryConversations();
  store = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  script = async () => {};
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const onError = (error: { code: string; message: string }): void => {
  errors.push(`${error.code}: ${error.message}`);
};

interface Setup {
  /** Absent: only the console answers. */
  readonly channel?: MemoryLiveChannel | undefined;
  readonly live?: ChatHandlerAdminConsoleLiveOptions | undefined;
  readonly onHandoff?: HandoffTransport | undefined;
  readonly store?: AdminStore | undefined;
  readonly conversations?: ConversationStore | undefined;
  readonly limits?: Limits | undefined;
  readonly transcripts?: boolean | undefined;
}

const writerOf = (setup: Setup) =>
  adminWriter(setup.store ?? store, {
    transcripts: setup.transcripts ?? false,
    retentionDays: 30,
    onError,
  });

const optionsOf = (setup: Setup) => {
  const options = resolveConsoleLive(setup.live ?? { offer: 'always' }, {
    onHandoff: setup.onHandoff,
    liveChannel: setup.channel !== undefined,
  });
  if (!options) throw new Error('no console');
  return options;
};

function makeHandler(bots: readonly Bot[], setup: Setup = {}): RequestHandler {
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: setup.conversations ?? conversations,
    tokens: async () => tokens,
    limits: setup.limits ?? createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    liveChannel: setup.channel,
    onHandoff: setup.onHandoff,
    consoleLive: optionsOf(setup),
    waitUntil: (work) => pending.push(work),
    admin: { retentionDays: 30, writer: writerOf(setup) },
  });
}

/** The console's side: another instance's live chats over the same stores. */
function consoleSide(
  bots: readonly Bot[],
  setup: Setup & {
    readonly now?: (() => number) | undefined;
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
    readonly settings?: ((bot: Bot) => EffectiveLiveSettings) | undefined;
  } = {},
): LiveChats {
  const chats = (setup.store ?? store).liveChats;
  if (!chats) throw new Error('no list');
  return createLiveChats({
    channel: setup.channel,
    console: liveConsole(optionsOf(setup), writerOf(setup), chats, onError),
    conversations: setup.conversations ?? conversations,
    limits: setup.limits ?? createLimits({ store: limitsStore }),
    tokens: async () => tokens,
    bots: new Map(bots.map((bot) => [bot.id, bot])),
    onError,
    waitUntil: (work) => pending.push(work),
    now: setup.now,
    settings: setup.settings,
    sleep: setup.sleep ?? (async () => {}),
  });
}

const define = (definition: Partial<BotDefinition> = {}): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { live: true },
    ...definition,
  });

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: APP,
      host: 'app.example.com',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function streamed(response: Response): Promise<ProtocolEvent[]> {
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

async function converse(handler: RequestHandler): Promise<Visitor> {
  addresses += 1;
  const ip = { 'x-test-ip': `203.0.113.${addresses % 250}` };
  const session = (await (await handler(post('/session', { botId: 'support' }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const events = await streamed(
    await handler(post('/messages', { botId: 'support', text: 'Hi' }, auth)),
  );
  const created = events.find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(JSON.stringify(events));
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, 'support');
  return { auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

async function askForPerson(handler: RequestHandler, visitor: Visitor) {
  const response = await handler(
    post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  const body = (await response.json()) as { state: string; form?: { handle: string } };
  await settled();
  return body;
}

async function liveRequest(handler: RequestHandler, visitor: Visitor, text?: string) {
  const response = await handler(
    post(
      '/live',
      { botId: 'support', resumeToken: visitor.resumeToken, ...(text ? { text } : {}) },
      visitor.auth,
    ),
  );
  expect(response.status).toBe(200);
  const body = liveResponseSchema.parse(await response.json()) as LiveResponse;
  await settled();
  return body;
}

/** The conversation's newest state note. */
async function noted(conversationId: string, base: ConversationStore = conversations) {
  const { items } = await base.page(conversationId, { limit: 500 });
  for (const item of items.toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return { state: note.state, target: note.target ?? '' };
  }
  return undefined;
}

/** The live notes in order: state changes and who wrote. */
async function notes(conversationId: string, base: ConversationStore = conversations) {
  const { items } = await base.page(conversationId, { limit: 500 });
  return items.flatMap((item) => {
    const note = storedLiveNote(item);
    if (!note) return [];
    return [note.kind === 'state' ? note.state : note.kind];
  });
}

const entries = async (): Promise<readonly AdminLiveChat[]> =>
  (await store.liveChats?.list({ limit: 100 })) ?? [];

/** A visitor whose chat waits for a person, opened with the button. */
async function waiting(handler: RequestHandler, base: ConversationStore = conversations) {
  const visitor = await converse(handler);
  expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
  const target = (await noted(visitor.conversationId, base))?.target ?? '';
  return { ...visitor, target };
}

let replies = 0;
/** A reply with a fresh ID, as the console's page makes one. */
const replyOf = (target: string, extra: Partial<Parameters<LiveChats['reply']>[2]> = {}) => {
  replies += 1;
  return {
    id: `reply_${String(replies).padStart(12, '0')}`,
    target,
    text: REPLY_TEXT,
    name: COLLEAGUE,
    subject: 'anna',
    ...extra,
  };
};

/** For `overdue`, whose reads only its signal bounds. */
const { signal } = new AbortController();

/** An admin store whose list is replaced in part. */
function withList(base: AdminStore, list: Partial<AdminLiveChats>): AdminStore {
  const chats = base.liveChats;
  if (!chats) throw new Error('no list');
  return { ...base, liveChats: { ...chats, ...list } };
}

/** OpenAI's store, as askdare sees it: no versions, so an append never conflicts. */
function withoutVersions(base: ConversationStore): ConversationStore {
  return {
    ...base,
    info: async (id, signal) => {
      const info = await base.info(id, signal);
      return info && { ...info, version: 0 };
    },
    append: (id, items, options) =>
      base.append(id, items, options?.signal ? { signal: options.signal } : {}),
  };
}

/**
 * A store that holds its first append that `matches` until `release()`. The writer has read the
 * conversation once `reached` resolves, so whatever lands meanwhile races it.
 */
function holdFirst(base: ConversationStore, matches: (items: readonly StoredItem[]) => boolean) {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrive: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  let holding = true;
  const store: ConversationStore = {
    ...base,
    append: async (id, items, options) => {
      if (holding && matches(items)) {
        holding = false;
        arrive();
        await held;
      }
      return base.append(id, items, options);
    },
  };
  return { store, reached, release };
}

/** A reply's append: it carries a person's message. */
const aReply = (items: readonly StoredItem[]): boolean =>
  items.some((item) => storedLiveNote(item)?.kind === 'person');

/** An end's append: it carries the `ended` note. */
const anEnd = (items: readonly StoredItem[]): boolean =>
  items.some((item) => {
    const note = storedLiveNote(item);
    return note?.kind === 'state' && note.state === 'ended';
  });

/** A clock that moves with each sleep, so retries reach their deadline at once. */
function fakeTime() {
  let time = clock;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
  };
}

const errorCode = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error instanceof AskdareError ? error.code : String(error);
  }
};

describe('reply', () => {
  it('stores a reply: the chat goes live, the text counts, and the list says who answered', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const counted = async () =>
      (await limitsStore.hit(`ask:ci:${visitor.conversationId}`, 60_000, 0)).count;
    const before = await counted();
    const outcome = await consoleSide([define()]).reply(
      define(),
      visitor.conversationId,
      replyOf(visitor.target),
    );
    expect(outcome).toBe('stored');
    expect(await counted()).toBeGreaterThan(before);
    const answer = await liveRequest(handler, visitor);
    expect(answer.state).toBe('live');
    expect(answer.messages.map((each) => each.text)).toEqual([REPLY_TEXT]);
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'live', 'person']);
    await settled();
    expect(await entries()).toEqual([
      expect.objectContaining({ state: 'live', by: COLLEAGUE, target: visitor.target }),
    ]);
  });

  it('stores the same ID once, and answers stored both times', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    const reply = replyOf(visitor.target);
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
    // Another instance, the same answer.
    expect(await consoleSide([define()]).reply(define(), visitor.conversationId, reply)).toBe(
      'stored',
    );
    expect((await notes(visitor.conversationId)).filter((note) => note === 'person')).toHaveLength(
      1,
    );
  });

  it('answers busy for the same ID while the first is still on its way', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let entered: () => void = () => {};
    const appending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const slow: ConversationStore = {
      ...conversations,
      append: async (id, items, options) => {
        entered();
        await gate;
        return conversations.append(id, items, options);
      },
    };
    const side = consoleSide([define()], { conversations: slow });
    const reply = replyOf(visitor.target);
    const first = side.reply(define(), visitor.conversationId, reply);
    // The first holds the claim once it appends.
    await appending;
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('busy');
    open();
    expect(await first).toBe('stored');
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
  });

  it('stores a retry after a first attempt that failed', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    let fail = true;
    const flaky: ConversationStore = {
      ...conversations,
      append: async (id, items, options) => {
        if (fail) {
          fail = false;
          throw new Error('The database went away.');
        }
        return conversations.append(id, items, options);
      },
    };
    const side = consoleSide([define()], { conversations: flaky });
    const reply = replyOf(visitor.target);
    expect(await errorCode(side.reply(define(), visitor.conversationId, reply))).toBe(
      'internal_error',
    );
    expect(errors).toEqual([
      'internal_error: A reply from the admin console could not be stored: Error.',
    ]);
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
    expect((await liveRequest(handler, visitor)).messages.map((each) => each.text)).toEqual([
      REPLY_TEXT,
    ]);
  });

  it("answers deleted for a deleted conversation or another bot's, and drops the entry", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    expect(await entries()).toHaveLength(1);
    await conversations.delete(visitor.conversationId);
    const side = consoleSide([define()]);
    expect(await side.reply(define(), visitor.conversationId, replyOf(visitor.target))).toBe(
      'deleted',
    );
    expect(await entries()).toEqual([]);
    const theirs = await conversations.create({ botId: 'other', owner: 'visitor:v_1' });
    expect(await side.reply(define(), theirs, replyOf(visitor.target))).toBe('deleted');
  });

  it('answers ended for an ended chat, a missed chat and another target', async () => {
    const handler = makeHandler([define()]);
    const side = consoleSide([define()]);
    const ended = await waiting(handler);
    expect(await side.endChat(define(), ended.conversationId, { target: ended.target })).toBe(
      'ended',
    );
    const late = replyOf(ended.target);
    expect(await side.reply(define(), ended.conversationId, late)).toBe('ended');
    // Nothing was stored, so its ID is free: sent again, it answers the same, not busy.
    expect(await side.reply(define(), ended.conversationId, late)).toBe('ended');

    const other = await waiting(handler);
    expect(
      await side.reply(
        define(),
        other.conversationId,
        replyOf('console:ffffffffffffffffffffffffffffffff'),
      ),
    ).toBe('ended');
    // Another chat's entry stays.
    expect((await entries()).map((each) => each.target)).toEqual([other.target]);

    clock += 11 * 60_000;
    expect(await side.reply(define(), other.conversationId, replyOf(other.target))).toBe('ended');
    await settled();
    expect(await entries()).toEqual([expect.objectContaining({ state: 'missed' })]);
    expect(await notes(other.conversationId)).toEqual(['waiting', 'missed']);
  });

  it('answers busy when conflicts last past 10 seconds, and frees the ID', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    let conflicts = 0;
    const contended: ConversationStore = {
      ...conversations,
      append: async () => {
        conflicts += 1;
        throw new VersionConflictError(1, 2);
      },
    };
    const time = fakeTime();
    const reply = replyOf(visitor.target);
    const busy = consoleSide([define()], { conversations: contended, ...time });
    expect(await busy.reply(define(), visitor.conversationId, reply)).toBe('busy');
    expect(conflicts).toBeGreaterThan(3);
    expect(time.now() - clock).toBeLessThanOrEqual(10_000);
    // Nothing was stored, so the same ID is stored once the store is free.
    expect(await consoleSide([define()]).reply(define(), visitor.conversationId, reply)).toBe(
      'stored',
    );
  });

  it('answers busy when the store gives no answer within 10 seconds, and frees the ID', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    let arrive: () => void = () => {};
    const appending = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const silent: ConversationStore = {
      ...conversations,
      append: () => {
        arrive();
        return new Promise(() => {});
      },
    };
    const reply = replyOf(visitor.target);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const answer = consoleSide([define()], { conversations: silent }).reply(
        define(),
        visitor.conversationId,
        reply,
      );
      // Its deadline runs from before the first read, so only the append is left to wait for.
      await appending;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await answer).toBe('busy');
    } finally {
      vi.useRealTimers();
    }
    expect(errors).toEqual([]);
    expect(await consoleSide([define()]).reply(define(), visitor.conversationId, reply)).toBe(
      'stored',
    );
  });

  it('keeps the subject, the reply ID and the conversation ID out of its keys in the limits store', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const keys: string[] = [];
    const recording: RateLimitStore = {
      shared: false,
      hit: (key, windowMs, amount) => {
        keys.push(key);
        return limitsStore.hit(key, windowMs, amount);
      },
    };
    const subject = 'anna@example.com';
    const reply = replyOf(visitor.target, { subject });
    const side = consoleSide([define()], { limits: createLimits({ store: recording }) });
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
    expect(await side.reply(define(), visitor.conversationId, reply)).toBe('stored');
    // The claim, the "stored" mark and the limit of the replies.
    const own = keys.filter((key) => /^ask:k[cmr]:/.test(key));
    expect(own.length).toBeGreaterThanOrEqual(4);
    for (const key of own) {
      for (const value of [subject, reply.id, visitor.conversationId]) {
        expect(key).not.toContain(value);
      }
    }
  });

  it('notes a chat out of reach again with the target it is given, for a reply and an end', async () => {
    const handler = makeHandler([define()]);
    /** A chat whose state note lies further back than a scan reads. */
    const outOfReach = async () => {
      const visitor = await waiting(handler);
      const at = Date.now();
      const filler: StoredItem[] = [];
      for (let index = 0; index < 300; index += 1) {
        filler.push(...personItems(`Old ${index}`, at), ...visitorItems(`Mine ${index}`, at));
      }
      for (let index = 0; index < filler.length; index += 200) {
        await conversations.append(visitor.conversationId, filler.slice(index, index + 200));
      }
      return visitor;
    };
    const replied = await outOfReach();
    expect(
      await consoleSide([define()]).reply(
        define(),
        replied.conversationId,
        replyOf(replied.target),
      ),
    ).toBe('stored');
    expect(await noted(replied.conversationId)).toEqual({ state: 'live', target: replied.target });

    const ended = await outOfReach();
    expect(
      await consoleSide([define()]).endChat(define(), ended.conversationId, {
        target: ended.target,
      }),
    ).toBe('ended');
    expect(await noted(ended.conversationId)).toEqual({ state: 'ended', target: ended.target });
    expect((await entries()).map((each) => each.conversationId)).toEqual([replied.conversationId]);
  });

  it('allows 60 replies a minute to one subject, never counting a duplicate', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    const first = replyOf(visitor.target);
    expect(await side.reply(define(), visitor.conversationId, first)).toBe('stored');
    for (let index = 1; index < 60; index += 1) {
      expect(await side.reply(define(), visitor.conversationId, replyOf(visitor.target))).toBe(
        'stored',
      );
      expect(await side.reply(define(), visitor.conversationId, first)).toBe('stored');
    }
    expect(
      await errorCode(side.reply(define(), visitor.conversationId, replyOf(visitor.target))),
    ).toBe('rate_limited');
    expect(
      await side.reply(
        define(),
        visitor.conversationId,
        replyOf(visitor.target, { subject: 'tom' }),
      ),
    ).toBe('stored');
  });

  it('frees the ID of a reply over the rate, so sending it again is not busy', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    for (let index = 0; index < 60; index += 1) {
      await side.reply(define(), visitor.conversationId, replyOf(visitor.target));
    }
    const late = replyOf(visitor.target);
    expect(await errorCode(side.reply(define(), visitor.conversationId, late))).toBe(
      'rate_limited',
    );
    expect(await errorCode(side.reply(define(), visitor.conversationId, late))).toBe(
      'rate_limited',
    );
  });

  it('copies the state note forward once it lies 200 items back', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    const say = () => side.reply(define(), visitor.conversationId, replyOf(visitor.target));
    expect(await say()).toBe('stored');
    expect(await say()).toBe('stored');
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'live', 'person', 'person']);
    const old: StoredItem[] = [];
    while (old.length < 200) old.push(...visitorItems('Mine', Date.now()));
    await conversations.append(visitor.conversationId, old);
    expect(await say()).toBe('stored');
    expect((await notes(visitor.conversationId)).slice(-2)).toEqual(['live', 'person']);
  });

  it('refuses a malformed reply, and a bot without live chat', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define(), define({ id: 'plain', handoff: undefined })]);
    const refused = (extra: Partial<Parameters<LiveChats['reply']>[2]>, bot = define()) =>
      errorCode(side.reply(bot, visitor.conversationId, replyOf(visitor.target, extra)));
    expect(await refused({ text: '' })).toBe('invalid_input');
    expect(await refused({ text: '  \n\u0007 ' })).toBe('invalid_input');
    expect(await refused({ text: 'a'.repeat(4_001) })).toBe('invalid_input');
    // Control characters go before the length is measured, never a cut.
    expect(await refused({ text: `${'a'.repeat(4_000)}\u0000` })).toBeUndefined();
    expect(await refused({ id: 'short' })).toBe('invalid_input');
    expect(await refused({ id: 'not an id with spaces' })).toBe('invalid_input');
    expect(await refused({ target: 'console:<b>' })).toBe('invalid_input');
    expect(await refused({ target: '' })).toBe('invalid_input');
    expect(await refused({}, define({ id: 'plain', handoff: undefined }))).toBe('not_found');
  });

  it('cleans the name as personName does, for the visitor, the list and the channel', async () => {
    const channel = memoryLiveChannel();
    const bot = define({ handoff: { live: { names: true } } });
    const handler = makeHandler([bot], { channel });
    const visitor = await waiting(handler);
    const name = 'Anna <b>K</b>\nBcc: everyone';
    const cleaned = personName(name);
    expect(cleaned).not.toMatch(/[<>\n:]/);
    expect(
      await consoleSide([bot], { channel }).reply(
        bot,
        visitor.conversationId,
        replyOf(visitor.target, { name }),
      ),
    ).toBe('stored');
    await settled();
    const [shown] = (await liveRequest(handler, visitor)).messages;
    expect(shown?.name).toBe(cleaned);
    expect((await entries())[0]?.by).toBe(cleaned);
    expect(channel.calls.filter((call) => call.kind === 'post')).toEqual([
      expect.objectContaining({ name: cleaned }),
    ]);
  });

  it('stores no name for the visitor once the console turned names off (ADR-0057)', async () => {
    const bot = define({ handoff: { live: { names: true } } });
    const handler = makeHandler([bot]);
    const visitor = await waiting(handler);
    const side = consoleSide([bot], {
      settings: (each) => ({ ...codeLiveSettings(each), names: false }),
    });
    expect(await side.reply(bot, visitor.conversationId, replyOf(visitor.target))).toBe('stored');
    // Read with the code's names, which would show a stored one.
    const [shown] = (await liveRequest(handler, visitor)).messages;
    expect(shown?.text).toBe(REPLY_TEXT);
    expect(shown?.name).toBeUndefined();
    // The team's list still says who answered.
    expect((await entries())[0]?.by).toBe(COLLEAGUE);
  });

  it('answers bot_unavailable while the kill switch is on', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const off = createLimits({ store: limitsStore, disabled: () => true });
    const side = consoleSide([define()], { limits: off });
    expect(
      await errorCode(side.reply(define(), visitor.conversationId, replyOf(visitor.target))),
    ).toBe('bot_unavailable');
    expect(
      await errorCode(side.endChat(define(), visitor.conversationId, { target: visitor.target })),
    ).toBe('bot_unavailable');
    // Before anything else is checked.
    expect(
      await errorCode(
        side.reply(define(), visitor.conversationId, replyOf(visitor.target, { id: 'short' })),
      ),
    ).toBe('bot_unavailable');
    expect(
      await errorCode(side.endChat(define(), visitor.conversationId, { target: 'not a target' })),
    ).toBe('bot_unavailable');
    expect(await notes(visitor.conversationId)).toEqual(['waiting']);
  });

  it('stores two people at once, and the list names the later one', async () => {
    const bot = define({ handoff: { live: { names: true } } });
    const handler = makeHandler([bot]);
    const visitor = await waiting(handler);
    let tick = clock;
    const now = () => ++tick;
    // Anna has read the waiting chat, and her append waits until Tom's lands.
    const gate = holdFirst(conversations, aReply);
    const anna = consoleSide([bot], { conversations: gate.store, now }).reply(
      bot,
      visitor.conversationId,
      replyOf(visitor.target, { name: 'Anna' }),
    );
    await gate.reached;
    expect(
      await consoleSide([bot], { now }).reply(
        bot,
        visitor.conversationId,
        replyOf(visitor.target, { name: 'Tom' }),
      ),
    ).toBe('stored');
    gate.release();
    expect(await anna).toBe('stored');
    // Anna's append met Tom's and read the chat again: one `live` note, then both messages.
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'live', 'person', 'person']);
    await settled();
    const messages = (await liveRequest(handler, visitor)).messages;
    expect(messages.map((each) => each.name)).toEqual(['Tom', 'Anna']);
    expect((await entries())[0]?.by).toBe('Anna');
  });

  it('never stores a reply after the end on a store with versions', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    // The reply has read the waiting chat, and its append waits until the end's note lands.
    const gate = holdFirst(conversations, aReply);
    const reply = consoleSide([define()], { conversations: gate.store }).reply(
      define(),
      visitor.conversationId,
      replyOf(visitor.target),
    );
    await gate.reached;
    expect(
      await consoleSide([define()]).endChat(define(), visitor.conversationId, {
        target: visitor.target,
      }),
    ).toBe('ended');
    gate.release();
    expect(await reply).toBe('ended');
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'ended']);
    expect(errors).toEqual([]);
  });

  it('ends after a reply that lands while the end appends its note', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    // The end has read the waiting chat, and its note waits until the reply lands.
    const gate = holdFirst(conversations, anEnd);
    const end = consoleSide([define()], { conversations: gate.store }).endChat(
      define(),
      visitor.conversationId,
      { target: visitor.target },
    );
    await gate.reached;
    expect(
      await consoleSide([define()]).reply(
        define(),
        visitor.conversationId,
        replyOf(visitor.target),
      ),
    ).toBe('stored');
    gate.release();
    expect(await end).toBe('ended');
    expect(await notes(visitor.conversationId)).toEqual(['waiting', 'live', 'person', 'ended']);
    await settled();
    expect(await entries()).toEqual([]);
  });

  it('answers stored or ended on a store without versions, and throws nothing', async () => {
    const unversioned = withoutVersions(conversations);
    const handler = makeHandler([define()], { conversations: unversioned });
    const later = consoleSide([define()], { conversations: unversioned });

    // The end lands while the reply appends: with no version to meet, the reply goes after it.
    const first = await waiting(handler, unversioned);
    const replying = holdFirst(unversioned, aReply);
    const reply = consoleSide([define()], { conversations: replying.store }).reply(
      define(),
      first.conversationId,
      replyOf(first.target),
    );
    await replying.reached;
    expect(await later.endChat(define(), first.conversationId, { target: first.target })).toBe(
      'ended',
    );
    replying.release();
    expect(await reply).toBe('stored');
    expect(await notes(first.conversationId, unversioned)).toEqual([
      'waiting',
      'ended',
      'live',
      'person',
    ]);

    // The reply lands while the end appends its note.
    const second = await waiting(handler, unversioned);
    const ending = holdFirst(unversioned, anEnd);
    const end = consoleSide([define()], { conversations: ending.store }).endChat(
      define(),
      second.conversationId,
      { target: second.target },
    );
    await ending.reached;
    expect(await later.reply(define(), second.conversationId, replyOf(second.target))).toBe(
      'stored',
    );
    ending.release();
    expect(await end).toBe('ended');
    expect(await notes(second.conversationId, unversioned)).toEqual([
      'waiting',
      'live',
      'person',
      'ended',
    ]);
    expect(errors).toEqual([]);
  });
});

describe('endChat', () => {
  it('ends a console chat with its note, off the list, and the bot answers the next message', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    expect(await side.reply(define(), visitor.conversationId, replyOf(visitor.target))).toBe(
      'stored',
    );
    expect(await side.endChat(define(), visitor.conversationId, { target: visitor.target })).toBe(
      'ended',
    );
    expect(await noted(visitor.conversationId)).toEqual({
      state: 'ended',
      target: visitor.target,
    });
    expect(await entries()).toEqual([]);
    const next = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Back to the bot.', resumeToken: visitor.resumeToken },
        visitor.auth,
      ),
    );
    expect(next.status).toBe(200);
    expect((await streamed(next)).some((event) => event.type === 'message.end')).toBe(true);
  });

  it("tells a channel close(target, 'person') for its own target only", async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel });
    const side = consoleSide([define()], { channel });
    const threaded = await waiting(handler);
    expect(threaded.target).toBe('memory:1');
    expect(await side.endChat(define(), threaded.conversationId, { target: threaded.target })).toBe(
      'ended',
    );
    expect(channel.calls.filter((call) => call.kind === 'close')).toEqual([
      { kind: 'close', target: 'memory:1', reason: 'person' },
    ]);

    // The channel couldn't open one, and someone takes chats: the console's own target.
    await store.liveChats?.attend('p_colleague', undefined, clock + 180_000);
    const visitor = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const target = (await noted(visitor.conversationId))?.target ?? '';
    expect(target).toMatch(/^console:/);
    const calls = channel.calls.length;
    expect(await side.reply(define(), visitor.conversationId, replyOf(target))).toBe('stored');
    expect(await side.endChat(define(), visitor.conversationId, { target })).toBe('ended');
    await settled();
    expect(channel.calls.length).toBe(calls);
  });

  it('answers ended for a chat already over, deleted when it is gone, and busy past 10 seconds', async () => {
    const handler = makeHandler([define()]);
    const side = consoleSide([define()]);
    const visitor = await waiting(handler);
    const end = (chats: LiveChats = side) =>
      chats.endChat(define(), visitor.conversationId, { target: visitor.target });
    expect(await end()).toBe('ended');
    expect(await end()).toBe('ended');
    expect((await notes(visitor.conversationId)).filter((note) => note === 'ended')).toHaveLength(
      1,
    );

    const other = await waiting(handler);
    const contended: ConversationStore = {
      ...conversations,
      append: async () => {
        throw new VersionConflictError(1, 2);
      },
    };
    const busy = consoleSide([define()], { conversations: contended, ...fakeTime() });
    expect(await busy.endChat(define(), other.conversationId, { target: other.target })).toBe(
      'busy',
    );
    expect(await noted(other.conversationId)).toEqual({ state: 'waiting', target: other.target });

    await conversations.delete(other.conversationId);
    expect(await side.endChat(define(), other.conversationId, { target: other.target })).toBe(
      'deleted',
    );
    expect(await entries()).toEqual([]);
  });

  it("answers deleted for another bot's conversation, and leaves its chat and its entry alone", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const other = define({ id: 'other' });
    const side = consoleSide([define(), other]);
    expect(await side.endChat(other, visitor.conversationId, { target: visitor.target })).toBe(
      'deleted',
    );
    expect(await side.reply(other, visitor.conversationId, replyOf(visitor.target))).toBe(
      'deleted',
    );
    await settled();
    expect(await notes(visitor.conversationId)).toEqual(['waiting']);
    expect(await entries()).toEqual([
      expect.objectContaining({ bot: 'support', target: visitor.target, state: 'waiting' }),
    ]);
  });

  it('refuses a malformed target and a bot without live chat, and writes nothing', async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const side = consoleSide([define()]);
    for (const target of ['not a target', 'console:<b>', '']) {
      expect(await errorCode(side.endChat(define(), visitor.conversationId, { target }))).toBe(
        'invalid_input',
      );
    }
    // The bot's own conversation, with a chat waiting, once the bot has no live chat.
    const plain = define({ handoff: undefined });
    expect(
      await errorCode(side.endChat(plain, visitor.conversationId, { target: visitor.target })),
    ).toBe('not_found');
    await settled();
    expect(await notes(visitor.conversationId)).toEqual(['waiting']);
    expect(await entries()).toEqual([
      expect.objectContaining({ target: visitor.target, state: 'waiting' }),
    ]);
  });
});

describe('the list of live chats', () => {
  const contact = defineForm({
    name: 'contact',
    model: false,
    title: 'Contact',
    fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
  });

  it('writes the entry only once the waiting note is there: button, model and form', async () => {
    const seen: (string | undefined)[] = [];
    const watched = withList(store, {
      put: async (chat, options) => {
        seen.push((await noted(chat.conversationId))?.state);
        await store.liveChats?.put(chat, options);
      },
    });
    const handler = makeHandler([define()], { store: watched });
    await waiting(handler);

    script = async (request) => {
      const callId = 'call_live';
      const result = await request.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      });
      await request.conversations.append(request.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
    };
    const asking = await converse(handler);
    script = async () => {};
    expect((await noted(asking.conversationId))?.state).toBe('waiting');

    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const formHandler = makeHandler([formBot], { store: watched, onHandoff: async () => {} });
    const filling = await converse(formHandler);
    const asked = await askForPerson(formHandler, filling);
    const sent = await formHandler(
      post(
        '/forms',
        {
          botId: 'support',
          resumeToken: filling.resumeToken,
          form: asked.form?.handle,
          values: { email: 'visitor@example.com' },
        },
        filling.auth,
      ),
    );
    expect(await sent.json()).toEqual({ state: 'sent', handoff: 'waiting' });
    await settled();
    expect(seen).toEqual(['waiting', 'waiting', 'waiting']);
    expect((await entries()).map((each) => each.state)).toEqual(['waiting', 'waiting', 'waiting']);
  });

  it("writes live and who answered on a person's first message, from the console or a channel", async () => {
    const channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
    const handler = makeHandler([define()], { channel });
    const threaded = await waiting(handler);
    const ref = channel.refOf(threaded.target) ?? '';
    const inbound = await handler(
      await channel.inbound(INBOUND, [
        { kind: 'message', ref, id: 'Ev1', text: 'From Slack.', name: 'Tom Nowak' },
      ]),
    );
    expect(inbound.status).toBe(200);
    await settled();
    // Names are off for the visitor, never for the team's own list.
    expect(await entries()).toEqual([
      expect.objectContaining({ target: threaded.target, state: 'live', by: 'Tom Nowak' }),
    ]);
    const console = await waiting(handler);
    clock += 1_000;
    expect(
      await consoleSide([define()], { channel }).reply(
        define(),
        console.conversationId,
        replyOf(console.target),
      ),
    ).toBe('stored');
    const byConsole = (await entries()).find((each) => each.target === console.target);
    expect(byConsole).toMatchObject({ state: 'live', by: COLLEAGUE, activityAt: clock });
  });

  it("writes the visitor's activity, missed at the wait's end, and drops the entry at the end", async () => {
    const handler = makeHandler([define()]);
    const visitor = await waiting(handler);
    const opened = clock;
    // A read first spends this instance's one-time repair, so only the messages write activity.
    await liveRequest(handler, visitor);
    expect(await entries()).toEqual([
      expect.objectContaining({ state: 'waiting', activityAt: opened }),
    ]);
    for (const text of ['Anyone there?', 'Hello?']) {
      clock += 5_000;
      await liveRequest(handler, visitor, text);
      expect(await entries()).toEqual([
        expect.objectContaining({ state: 'waiting', activityAt: clock }),
      ]);
    }
    clock += 11 * 60_000;
    expect((await liveRequest(handler, visitor)).state).toBe('missed');
    expect(await entries()).toEqual([expect.objectContaining({ state: 'missed' })]);

    const other = await waiting(handler);
    const side = consoleSide([define()]);
    await side.reply(define(), other.conversationId, replyOf(other.target));
    expect(await side.endChat(define(), other.conversationId, { target: other.target })).toBe(
      'ended',
    );
    expect((await entries()).map((each) => each.conversationId)).toEqual([visitor.conversationId]);
  });

  it('reads at most five overdue entries a call, notes each and tells the channel once', async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel });
    const opened: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      opened.push((await waiting(handler)).target);
    }
    clock += 11 * 60_000;
    const side = consoleSide([define()], { channel });
    const reads: string[] = [];
    const overdue = overdueChats({
      live: {
        read: (bot, conversationId, options) => {
          reads.push(conversationId);
          return side.read(bot, conversationId, options);
        },
      },
      conversations,
      bots: new Map([['support', define()]]),
      list: writerOf({}),
      onError,
    });
    const first = await overdue(await entries(), signal);
    expect(reads).toHaveLength(5);
    expect(first.filter((each) => each.state === 'missed')).toHaveLength(5);
    expect(first).toHaveLength(7);
    const second = await overdue(first, signal);
    expect(reads).toHaveLength(7);
    expect(second.every((each) => each.state === 'missed')).toBe(true);
    await settled();
    expect(await overdue(await entries(), signal)).toHaveLength(7);
    expect(reads).toHaveLength(7);
    const missed = channel.calls.filter((call) => call.kind === 'close');
    expect(missed.map((call) => call.target).sort()).toEqual([...opened].sort());
    expect(missed.every((call) => call.kind === 'close' && call.reason === 'missed')).toBe(true);

    // An entry of a deleted conversation goes.
    clock += 60_000;
    const gone = await waiting(handler);
    await conversations.delete(gone.conversationId);
    clock += 11 * 60_000;
    const left = await overdue(await entries(), signal);
    expect(left.some((each) => each.conversationId === gone.conversationId)).toBe(false);
  });

  it('drops an overdue entry whose chat ended, or whose conversation has another chat now', async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel });
    const side = consoleSide([define()], { channel });
    const overdue = overdueChats({
      live: side,
      conversations,
      bots: new Map([['support', define()]]),
      list: writerOf({}),
      onError,
    });
    const quiet = await waiting(handler);
    expect(await side.reply(define(), quiet.conversationId, replyOf(quiet.target))).toBe('stored');
    await settled();
    clock += 31 * 60_000;
    const [entry] = await entries();
    expect(entry).toMatchObject({ target: quiet.target, state: 'live' });
    // Reading it ends it for being idle, once, and the entry goes.
    expect(await overdue(entry ? [entry] : [], signal)).toEqual([]);
    await settled();
    expect(await noted(quiet.conversationId)).toEqual({ state: 'ended', target: quiet.target });
    expect(channel.calls.filter((call) => call.kind === 'close')).toEqual([
      { kind: 'close', target: quiet.target, reason: 'idle' },
    ]);
    expect(await entries()).toEqual([]);

    // An entry left from an older chat of a conversation whose new chat waits.
    const current = await waiting(handler);
    const older: AdminLiveChat = {
      bot: 'support',
      conversationId: current.conversationId,
      target: 'memory:old',
      state: 'waiting',
      openedAt: clock - 20 * 60_000,
      activityAt: clock - 20 * 60_000,
    };
    expect(await overdue([older], signal)).toEqual([]);
    expect(await noted(current.conversationId)).toEqual({
      state: 'waiting',
      target: current.target,
    });
    expect(await entries()).toEqual([
      expect.objectContaining({ conversationId: current.conversationId, target: current.target }),
    ]);
  });

  it('corrects a stale entry when a reply or an end finds the chat over', async () => {
    const channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
    let failing = 0;
    const flaky = withList(store, {
      put: async (chat, options) => {
        if (failing > 0) {
          failing -= 1;
          throw new Error('The admin store is down.');
        }
        await store.liveChats?.put(chat, options);
      },
      remove: async (conversationId, target, signal) => {
        if (failing > 0) {
          failing -= 1;
          throw new Error('The admin store is down.');
        }
        await store.liveChats?.remove(conversationId, target, signal);
      },
    });
    const handler = makeHandler([define()], { channel, store: flaky });
    const side = consoleSide([define()], { channel, store: flaky });
    const stateOf = async (target: string) =>
      (await entries()).find((each) => each.target === target)?.state;

    // The timeout's own write of `missed` fails: the reply that finds the chat missed writes it.
    const missed = await waiting(handler);
    clock += 11 * 60_000;
    failing = 1;
    expect(await side.reply(define(), missed.conversationId, replyOf(missed.target))).toBe('ended');
    await settled();
    expect(await stateOf(missed.target)).toBe('missed');

    // The channel's end can't remove the entry: the end that finds the chat over removes it.
    const ended = await waiting(handler);
    failing = 1;
    const response = await handler(
      await channel.inbound(INBOUND, [
        { kind: 'end', ref: channel.refOf(ended.target) ?? '', id: 'Ev-stale' },
      ]),
    );
    expect(response.status).toBe(200);
    await settled();
    expect(await stateOf(ended.target)).toBe('waiting');
    expect(await side.endChat(define(), ended.conversationId, { target: ended.target })).toBe(
      'ended',
    );
    expect(await stateOf(ended.target)).toBeUndefined();
  });

  it("writes a channel's person, and drops the entry at a channel's end, for chats out of reach", async () => {
    const channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
    const handler = makeHandler([define()], { channel });
    /** Pushes the chat's state note further back than a scan reads. */
    const outOfReach = async (conversationId: string) => {
      const at = Date.now();
      const filler: StoredItem[] = [];
      for (let index = 0; index < 300; index += 1) {
        filler.push(...personItems(`Old ${index}`, at), ...visitorItems(`Mine ${index}`, at));
      }
      for (let index = 0; index < filler.length; index += 200) {
        await conversations.append(conversationId, filler.slice(index, index + 200));
      }
    };
    const talking = await waiting(handler);
    const ending = await waiting(handler);
    await outOfReach(talking.conversationId);
    await outOfReach(ending.conversationId);
    // A cold instance reads neither state: each event notes its chat again with its target.
    const cold = makeHandler([define()], { channel });
    const response = await cold(
      await channel.inbound(INBOUND, [
        {
          kind: 'message',
          ref: channel.refOf(talking.target) ?? '',
          id: 'Ev-talk',
          text: 'Back',
          name: 'Tom Nowak',
        },
        { kind: 'end', ref: channel.refOf(ending.target) ?? '', id: 'Ev-end' },
      ]),
    );
    expect(response.status).toBe(200);
    await settled();
    expect(await noted(talking.conversationId)).toEqual({ state: 'live', target: talking.target });
    expect(await noted(ending.conversationId)).toEqual({ state: 'ended', target: ending.target });
    expect(await entries()).toEqual([
      expect.objectContaining({ target: talking.target, state: 'live', by: 'Tom Nowak' }),
    ]);
  });

  it('removes the entry when the chat ends from the channel, or for being idle', async () => {
    const channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
    // Short, so the visitor's access token outlives the wait.
    const bot = define({ handoff: { live: { idleMinutes: 5 } } });
    const handler = makeHandler([bot], { channel });
    const ended = await waiting(handler);
    const quiet = await waiting(handler);
    expect((await entries()).map((each) => each.target).sort()).toEqual(
      [ended.target, quiet.target].sort(),
    );
    // A person ends it in the channel.
    const ref = channel.refOf(ended.target) ?? '';
    const response = await handler(
      await channel.inbound(INBOUND, [{ kind: 'end', ref, id: 'Ev-end' }]),
    );
    expect(response.status).toBe(200);
    await settled();
    expect(await noted(ended.conversationId)).toEqual({ state: 'ended', target: ended.target });
    expect((await entries()).map((each) => each.target)).toEqual([quiet.target]);
    // Nobody writes for idleMinutes: the visitor's next read ends it.
    expect(
      await consoleSide([bot], { channel }).reply(bot, quiet.conversationId, replyOf(quiet.target)),
    ).toBe('stored');
    await settled();
    clock += 6 * 60_000;
    expect((await liveRequest(handler, quiet)).state).toBe('ended');
    expect(await entries()).toEqual([]);
  });

  it("restores a missing entry on the visitor's next read, once per instance", async () => {
    let puts = 0;
    let fail = true;
    const options: (AdminWriteOptions | undefined)[] = [];
    const flaky = withList(store, {
      put: async (chat, given) => {
        puts += 1;
        options.push(given);
        if (fail) {
          fail = false;
          throw new Error('The admin store was down.');
        }
        await store.liveChats?.put(chat, given);
      },
    });
    const handler = makeHandler([define()], { store: flaky });
    const visitor = await waiting(handler);
    expect(errors).toEqual([
      'internal_error: The admin store "memory" could not write a live chat: Error.',
    ]);
    expect(await entries()).toEqual([]);
    await liveRequest(handler, visitor);
    expect(await entries()).toEqual([
      expect.objectContaining({ conversationId: visitor.conversationId, state: 'waiting' }),
    ]);
    // Each write carries the app's retention and a signal.
    expect(options).toEqual([
      { retentionDays: 30, signal: expect.any(AbortSignal) },
      { retentionDays: 30, signal: expect.any(AbortSignal) },
    ]);
    const after = puts;
    await liveRequest(handler, visitor);
    await liveRequest(handler, visitor);
    expect(puts).toBe(after);
  });

  it("reports a list write that throws, and the visitor's answer stays", async () => {
    const broken = withList(store, {
      put: async () => {
        throw new Error('The admin store is down.');
      },
    });
    const handler = makeHandler([define()], { store: broken });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    expect((await liveRequest(handler, visitor, 'Hello?')).state).toBe('waiting');
    expect(errors.length).toBeGreaterThan(0);
    expect(new Set(errors)).toEqual(
      new Set(['internal_error: The admin store "memory" could not write a live chat: Error.']),
    );
  });
});

describe('privacy', () => {
  it('keeps the text, the name, the conversation ID and the target out of reports and logs', async () => {
    const channel = memoryLiveChannel();
    const bot = define({ handoff: { live: { names: true } } });
    const broken = withList(store, {
      put: async () => {
        throw new Error(`${REPLY_TEXT} ${COLLEAGUE}`);
      },
    });
    const handler = makeHandler([bot], {
      channel,
      store: broken,
      live: {
        notify: async () => {
          throw new Error(`${REPLY_TEXT} ${COLLEAGUE}`);
        },
      },
    });
    const visitor = await waiting(handler);
    channel.failNext('post');
    const side = consoleSide([bot], { channel, store: broken });
    expect(await side.reply(bot, visitor.conversationId, replyOf(visitor.target))).toBe('stored');
    await settled();
    await side.reply(bot, 'conversation-that-does-not-exist', replyOf(visitor.target));
    await side.endChat(bot, visitor.conversationId, { target: visitor.target });
    await settled();
    expect(errors.length).toBeGreaterThan(2);
    for (const value of [REPLY_TEXT, COLLEAGUE, visitor.conversationId, visitor.target]) {
      for (const line of [...errors, ...logged]) expect(line).not.toContain(value);
    }
  });

  it('keeps no message text in the list, and writes no transcript record for a reply', async () => {
    const handler = makeHandler([define()], { transcripts: true });
    const visitor = await waiting(handler);
    const transcripts = vi.spyOn(store, 'recordTranscript');
    const turns = vi.spyOn(store, 'recordTurn');
    await liveRequest(handler, visitor, 'visitor-private-words-7');
    const side = consoleSide([define()], { transcripts: true });
    expect(await side.reply(define(), visitor.conversationId, replyOf(visitor.target))).toBe(
      'stored',
    );
    await settled();
    expect(transcripts).not.toHaveBeenCalled();
    expect(turns).not.toHaveBeenCalled();
    const list = JSON.stringify(await entries());
    expect(list).not.toContain(REPLY_TEXT);
    expect(list).not.toContain('visitor-private-words-7');
  });
});
