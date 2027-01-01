import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminCountEvent, AdminStore } from '../admin/port';
import { type Bot, createBot } from '../bot/define-bot';
import {
  liveStateNote,
  personItems,
  storedHandoffNote,
  storedLiveNote,
} from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import {
  type ConversationStore,
  type StoredItem,
  VersionConflictError,
} from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import type { HistoryMessage, HistoryResponse } from '../protocol/history';
import type { LiveResponse } from '../protocol/live';
import { historyResponseSchema, liveResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import { adminWriter } from './admin-records';
import { resolveConsoleLive } from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// What follows a live chat nobody joined (ADR-0056, decision 4), through the handler: the request's
// facts on the `waiting` note, the offer in the `missed` note's append, its entry in the history,
// its form's grant and the message's reports. The gateway is a fake, as in live.test.ts.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
const ADMIN_SECRET = 'bWlzc2VkLW9mZmVyLWFkbWluLXNlY3JldC0xMjM0NTY3';
const IDENTITY_SECRET = 'bWlzc2VkLW9mZmVyLWlkZW50aXR5LXNlY3JldC0xMjM0';
const HANDOFF_ID = /^ho_[0-9a-f]{32}$/;
/** Values that must never reach a log line or an error report. */
const WORDS = 'Our team is back on Monday at 9:00.';
const POLISH = 'Wracamy w poniedziałek o 9:00.';
const LINK_URL = 'https://example.com/book-secret';
const VALUE = 'visitor-private-message-42';
const EMAIL = 'visitor-private@example.com';
const SUB = 'visitor-private-sub-31';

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
let base: ConversationStore;
/** The store the handler sees: `base`, unless a test wraps it. */
let conversations: ConversationStore;
let admin: AdminStore;
let limitsStore: RateLimitStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let reports: ChatHandoffReport[];
let leads: ChatLeadReport[];
let counts: AdminCountEvent[];
/** Every append, with the version it expected. */
let appends: { readonly items: readonly StoredItem[]; readonly expect: number | undefined }[];
let availableNow: boolean;
let availableCalls: number;

/** The real time when the test started, before the clock is mocked. */
let started: number;

beforeEach(async () => {
  started = Date.now();
  clock = Date.UTC(2026, 11, 29, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'bWlzc2VkLW9mZmVyLXRlc3RzLXNlY3JldC0xMjM0NTY3OA' });
  base = memoryConversations();
  conversations = recording(base);
  admin = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  reports = [];
  leads = [];
  counts = [];
  appends = [];
  availableNow = true;
  availableCalls = 0;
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

/** The store, with every append recorded. */
function recording(store: ConversationStore): ConversationStore {
  return {
    ...store,
    append: async (id, items, options) => {
      appends.push({ items, expect: options?.expect });
      return store.append(id, items, options);
    },
  };
}

type Answered = 'channel' | 'console' | 'both';

interface Setup {
  readonly answered?: Answered;
  /** Default: `onHandoff` takes every report. */
  readonly onLead?: boolean;
}

/** A channel for the setups that have one. */
let channel: MemoryLiveChannel | undefined;

function makeHandler(bots: readonly Bot[], setup: Setup = {}): RequestHandler {
  const answered = setup.answered ?? 'channel';
  channel = answered === 'console' ? undefined : memoryLiveChannel({ secret: 'memory-secret' });
  const writer = adminWriter(admin, {
    transcripts: false,
    retentionDays: 30,
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
  });
  const onHandoff = (report: ChatHandoffReport) => {
    reports.push(report);
  };
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots,
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({ store: limitsStore }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
    identity: () => createIdentityVerifier({ secret: IDENTITY_SECRET }),
    liveChannel: channel,
    onHandoff,
    ...(setup.onLead
      ? {
          onLead: (report: ChatLeadReport) => {
            leads.push(report);
          },
        }
      : {}),
    consoleLive:
      answered === 'channel'
        ? undefined
        : resolveConsoleLive(true, { onHandoff, liveChannel: channel !== undefined }),
    waitUntil: (work) => pending.push(work),
    admin: {
      retentionDays: 30,
      writer: {
        ...writer,
        count: async (event) => {
          counts.push(event);
          await writer.count(event);
        },
      },
      console: {
        secret: () => ADMIN_SECRET,
        assets: async () => {
          throw new Error('The console page is not served in these tests.');
        },
      },
    },
  });
}

const note = defineForm({
  name: 'note',
  model: false,
  title: 'Leave a message',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'text', type: 'textarea', label: 'Message', required: true },
  ],
});
const contact = defineForm({
  name: 'contact',
  model: false,
  title: 'Contact',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'email', type: 'email', label: 'Email' },
  ],
});

type Options = Readonly<Record<string, unknown>>;

/** A bot whose live chat waits two minutes, with `afterMissed` and the form, words and link. */
const define = (unavailable: Options = {}, handoff: Options = {}): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    widget: { locale: 'en', locales: ['en', 'pl'] },
    forms: [note, contact],
    handoff: {
      live: { waitMinutes: 2 },
      limits: { perConversation: 3 },
      available: () => {
        availableCalls += 1;
        return availableNow;
      },
      unavailable: {
        afterMissed: true,
        form: 'note',
        message: { en: WORDS, pl: POLISH },
        link: { url: LINK_URL, label: { en: 'Book a call', pl: 'Umów rozmowę' } },
        ...unavailable,
      },
      ...handoff,
    },
  } as Parameters<typeof createBot>[0]);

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

let addresses = 0;

/** An identity token. The verifier reads the real clock, so the test's clock follows it. */
async function signedIn(claims: Record<string, unknown>): Promise<string> {
  clock = started;
  const { SignJWT } = await import('jose');
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('support')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode(IDENTITY_SECRET));
}

/** The identity the visitor's access token carries. */
const identityOf = async (visitor: Visitor) =>
  (
    await tokens.verifyAccess(
      (visitor.auth['authorization'] ?? '').slice('Bearer '.length),
      'support',
    )
  ).identity;

async function converse(handler: RequestHandler, identityToken?: string): Promise<Visitor> {
  addresses += 1;
  const ip = { 'x-test-ip': `198.51.100.${addresses}` };
  const session = (await (
    await handler(
      post('/session', { botId: 'support', ...(identityToken ? { identityToken } : {}) }, ip),
    )
  ).json()) as { accessToken: string };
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

interface Pressed {
  readonly state: string;
  readonly form?: { readonly handle: string; readonly name: string; readonly purpose: string };
  readonly message?: string;
  readonly link?: { readonly url: string; readonly label: string };
}

async function press(handler: RequestHandler, visitor: Visitor, locale?: string) {
  const response = await handler(
    post(
      '/handoff',
      { botId: 'support', resumeToken: visitor.resumeToken, ...(locale ? { locale } : {}) },
      visitor.auth,
    ),
  );
  const body = (await response.json()) as Pressed;
  await settled();
  return body;
}

async function submit(
  handler: RequestHandler,
  visitor: Visitor,
  handle: string,
  values: Record<string, unknown> = { email: EMAIL, text: VALUE },
) {
  const response = await handler(
    post(
      '/forms',
      { botId: 'support', resumeToken: visitor.resumeToken, form: handle, values },
      visitor.auth,
    ),
  );
  const body = (await response.json()) as { state: string; handoff?: string };
  await settled();
  return body;
}

async function read(handler: RequestHandler, visitor: Visitor): Promise<LiveResponse> {
  const response = await handler(
    post('/live', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(response.status).toBe(200);
  const body = liveResponseSchema.parse(await response.json()) as LiveResponse;
  await settled();
  return body;
}

async function history(handler: RequestHandler, visitor: Visitor): Promise<HistoryResponse> {
  const response = await handler(
    post('/history', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(response.status).toBe(200);
  return historyResponseSchema.parse(await response.json()) as HistoryResponse;
}

async function everything(conversationId: string): Promise<readonly StoredItem[]> {
  return (await base.page(conversationId, { limit: 1_000 })).items;
}

const states = (items: readonly StoredItem[]) =>
  items.flatMap((item) => {
    const live = storedLiveNote(item);
    return live?.kind === 'state' ? [live.state] : [];
  });

/** The stored offer notes: the handoff notes that carry a missed chat's request. */
const offers = (items: readonly StoredItem[]) =>
  items.filter((item) => {
    const stored = storedHandoffNote(item);
    return stored?.kind === 'handoff' && stored.missed !== undefined;
  });

/** The message the newest `missed` line follows, and the entry after it. */
function afterMissed(page: HistoryResponse): {
  readonly before: HistoryMessage | undefined;
  readonly entry: HistoryMessage | undefined;
} {
  const at = page.messages.findLastIndex((message) =>
    message.notices?.some((notice) => notice.state === 'missed'),
  );
  return { before: page.messages[at], entry: at === -1 ? undefined : page.messages[at + 1] };
}

/** The report of the request that opened the chat, whoever heard of it. */
const requestReport = (): ChatHandoffReport | undefined => {
  const opened = channel?.calls.find((call) => call.kind === 'open');
  return opened?.kind === 'open' ? opened.report : reports.find((report) => report.live);
};

const closes = () => channel?.calls.filter((call) => call.kind === 'close') ?? [];
const entries = async () => (await admin.liveChats?.list({ limit: 100 })) ?? [];

/** A visitor whose chat waited past `waitMinutes`, still unread. */
async function overdue(handler: RequestHandler, locale?: string, identityToken?: string) {
  const visitor = await converse(handler, identityToken);
  expect((await press(handler, visitor, locale)).state).toBe('waiting');
  clock += 3 * 60_000;
  return visitor;
}

function expectNoValues(...values: string[]): void {
  for (const value of values) {
    for (const line of [...logged, ...errors]) expect(line).not.toContain(value);
  }
}

const VARIANTS: readonly [string, Options, { form: boolean; message: boolean; link: boolean }][] = [
  ['form, message and link', {}, { form: true, message: true, link: true }],
  [
    'the form alone',
    { message: undefined, link: undefined },
    { form: true, message: false, link: false },
  ],
  [
    'the message alone',
    { form: false, link: undefined },
    { form: false, message: true, link: false },
  ],
  [
    'the link alone',
    { form: false, message: undefined },
    { form: false, message: false, link: true },
  ],
];
const SETUPS: readonly Answered[] = ['channel', 'console', 'both'];

describe('the offer after a missed chat (ADR-0056, decision 4)', () => {
  for (const answered of SETUPS) {
    for (const [name, options, shown] of VARIANTS) {
      it(`offers ${name} in the missed note's append, answered by the ${answered}`, async () => {
        const handler = makeHandler([define(options)], { answered });
        const visitor = await overdue(handler);
        const opened = requestReport();
        expect(opened?.id).toMatch(HANDOFF_ID);
        appends.length = 0;
        const size = async () =>
          (await limitsStore.hit(`ask:ci:${visitor.conversationId}`, 60_000, 0)).count;
        const sizeBefore = await size();
        const version = (await base.info(visitor.conversationId))?.version;
        expect((await read(handler, visitor)).state).toBe('missed');

        // One append, against the version read, with the note and the offer.
        const written = appends.filter((append) => states(append.items).includes('missed'));
        expect(written).toHaveLength(1);
        const [append] = written;
        expect(append?.expect).toBe(version);
        expect(states(append?.items ?? [])).toEqual(['missed']);
        expect(offers(append?.items ?? [])).toHaveLength(1);
        const notes = (append?.items ?? []).map(storedHandoffNote);
        expect(notes.filter((each) => each?.kind === 'form')).toHaveLength(shown.form ? 1 : 0);
        const offer = notes.find((each) => each?.kind === 'handoff');
        expect(offer).toMatchObject({
          state: shown.form ? 'requested' : 'unavailable',
          missed: { id: opened?.id, reason: 'visitor_asked', trigger: 'visitor' },
        });

        // Counted toward the conversation's size, since the next turn's model reads it.
        expect(await size()).toBeGreaterThan(sizeBefore);

        // Told once, and the console's list keeps its `missed` entry.
        await read(handler, visitor);
        await settled();
        if (answered === 'console') expect(closes()).toEqual([]);
        else expect(closes()).toEqual([expect.objectContaining({ reason: 'missed' })]);
        if (answered !== 'channel') {
          expect(await entries()).toEqual([
            expect.objectContaining({ conversationId: visitor.conversationId, state: 'missed' }),
          ]);
        }

        // The history shows it right after the missed line.
        const { before, entry } = afterMissed(await history(handler, visitor));
        expect(before?.handoff?.state).toBe('missed');
        expect(entry).toMatchObject({ role: 'assistant', text: '' });
        expect(entry?.handoff).toEqual({
          state: shown.form ? 'requested' : 'unavailable',
          ...(shown.message ? { message: WORDS } : {}),
          ...(shown.link ? { link: { url: LINK_URL, label: 'Book a call' } } : {}),
        });
        expect(
          entry?.forms?.map(({ name: form, purpose, state }) => ({ form, purpose, state })),
        ).toEqual(shown.form ? [{ form: 'note', purpose: 'message', state: 'open' }] : undefined);
        if (shown.form) expect(entry?.forms?.[0]?.handle).toBeTypeOf('string');
      });
    }
  }

  it('offers nothing without the option, and the waiting note stays as it was', async () => {
    const plain = createBot({
      id: 'support',
      model: 'test-model',
      instructions: 'Help.',
      forms: [note],
      handoff: { live: { waitMinutes: 2 }, available: () => true, unavailable: { form: 'note' } },
    });
    const handler = makeHandler([plain]);
    const visitor = await overdue(handler);
    const waiting = (await everything(visitor.conversationId)).find(
      (item) => storedLiveNote(item)?.kind === 'state',
    );
    const text =
      waiting?.type === 'message' && waiting.parts[0]?.type === 'text' ? waiting.parts[0].text : '';
    expect(text.split('\n')).toHaveLength(2);
    expect(text).not.toContain('[askdare:live-request]');
    appends.length = 0;
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(appends.map((append) => append.items.length)).toEqual([1]);
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
    const page = await history(handler, visitor);
    expect(page.messages.at(-1)?.handoff).toEqual({ state: 'missed' });
  });

  it('offers nothing for a chat opened before the option was on', async () => {
    const before = makeHandler([define({ afterMissed: false })]);
    const visitor = await overdue(before);
    const after = makeHandler([define()]);
    expect((await read(after, visitor)).state).toBe('missed');
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
  });

  it('offers nothing when the option is off by the time the chat is missed', async () => {
    const before = makeHandler([define()]);
    const visitor = await overdue(before);
    const facts = (await everything(visitor.conversationId)).flatMap((item) => {
      const live = storedLiveNote(item);
      return live?.kind === 'state' && live.facts ? [live.facts] : [];
    });
    expect(facts).toHaveLength(1);
    const after = makeHandler([define({ afterMissed: false })]);
    appends.length = 0;
    expect((await read(after, visitor)).state).toBe('missed');
    expect(appends.map((append) => append.items.length)).toEqual([1]);
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
  });

  it('offers nothing when the facts on the waiting note fail a check', async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    const target = 'memory:forged';
    const forged: StoredItem = {
      id: newItemId(),
      type: 'message',
      role: 'developer',
      parts: [
        {
          type: 'text',
          text: `[askdare:live] waiting ${clock} ${target}\nSentence.\n[askdare:live-request] {"id":"ho_1","locale":"pl","reason":"sales","trigger":"model","email":false}`,
        },
      ],
    };
    await base.append(visitor.conversationId, [forged]);
    clock += 3 * 60_000;
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
  });

  it("keeps the facts on the waiting note's copy a long chat writes forward", async () => {
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    expect((await press(handler, visitor)).state).toBe('waiting');
    const [waiting] = (await everything(visitor.conversationId)).flatMap((item) => {
      const live = storedLiveNote(item);
      return live?.kind === 'state' ? [live] : [];
    });
    expect(waiting?.facts).toMatchObject({ id: requestReport()?.id, email: false });
    // Enough of the visitor's own items to put the note past the depth where it comes forward.
    const filler = Array.from(
      { length: 210 },
      (_, index): StoredItem => ({
        id: newItemId(),
        type: 'message',
        role: 'developer',
        parts: [{ type: 'text', text: `Filler ${index}` }],
      }),
    );
    await base.append(visitor.conversationId, filler);
    const response = await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: visitor.resumeToken, text: 'Anyone there?' },
        visitor.auth,
      ),
    );
    expect(response.status).toBe(200);
    await settled();
    const copies = (await everything(visitor.conversationId)).flatMap((item) => {
      const live = storedLiveNote(item);
      return live?.kind === 'state' && live.state === 'waiting' ? [live] : [];
    });
    expect(copies).toHaveLength(2);
    expect(copies[1]?.facts).toEqual(waiting?.facts);
    clock += 3 * 60_000;
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(offers(await everything(visitor.conversationId))).toHaveLength(1);
  });
});

describe('a request that carried an email (ADR-0056, decision 4)', () => {
  it('gets the words and the link without the form, for an email in the handoff form', async () => {
    const handler = makeHandler([define({}, { form: 'contact' })]);
    const visitor = await converse(handler);
    const shown = await press(handler, visitor);
    expect(shown).toMatchObject({ state: 'requested', form: { name: 'contact' } });
    expect(
      await submit(handler, visitor, shown.form?.handle ?? '', { name: 'Anna', email: EMAIL }),
    ).toEqual({ state: 'sent', handoff: 'waiting' });
    clock += 3 * 60_000;
    await read(handler, visitor);
    const { entry } = afterMissed(await history(handler, visitor));
    expect(entry?.handoff).toEqual({
      state: 'unavailable',
      message: WORDS,
      link: { url: LINK_URL, label: 'Book a call' },
    });
    expect(entry?.forms).toBeUndefined();
  });

  it('gets the form when the handoff form left its email empty', async () => {
    const handler = makeHandler([define({}, { form: 'contact' })]);
    const visitor = await converse(handler);
    const shown = await press(handler, visitor);
    await submit(handler, visitor, shown.form?.handle ?? '', { name: 'Anna', email: '' });
    clock += 3 * 60_000;
    await read(handler, visitor);
    const { entry } = afterMissed(await history(handler, visitor));
    expect(entry?.forms?.map((form) => form.name)).toEqual(['note']);
  });

  it("counts the signed-in visitor's email, and then offers nothing without words", async () => {
    const identityToken = await signedIn({ sub: SUB, email: EMAIL });
    const handler = makeHandler([define()]);
    const visitor = await overdue(handler, undefined, identityToken);
    expect((await identityOf(visitor))?.identity).toMatchObject({ id: SUB, email: EMAIL });
    await read(handler, visitor);
    const { entry } = afterMissed(await history(handler, visitor));
    expect(entry?.handoff?.state).toBe('unavailable');
    expect(entry?.forms).toBeUndefined();

    const bare = makeHandler([define({ message: undefined, link: undefined })]);
    const other = await overdue(bare, undefined, identityToken);
    appends.length = 0;
    expect((await read(bare, other)).state).toBe('missed');
    expect(appends.map((append) => append.items.length)).toEqual([1]);
    expect(offers(await everything(other.conversationId))).toEqual([]);
    expectNoValues(SUB, EMAIL);
  });
});

describe('the race for a missed chat (ADR-0056, decision 4)', () => {
  /** Runs `before` once, right before the first append that holds the `missed` note. */
  const interject = (before: () => Promise<void>): void => {
    let hook: (() => Promise<void>) | undefined = before;
    const inner = conversations;
    conversations = {
      ...inner,
      append: async (id, items, options) => {
        const run = hook;
        if (run && states(items).includes('missed')) {
          hook = undefined;
          await run();
        }
        return inner.append(id, items, options);
      },
    };
  };

  it("leaves the chat live with nothing offered when a person's first message lands first", async () => {
    const opener = makeHandler([define()]);
    const visitor = await overdue(opener);
    const target = channel?.latestTarget() ?? '';
    interject(async () => {
      await base.append(visitor.conversationId, [
        liveStateNote('live', Date.now(), target),
        ...personItems('Just joined', Date.now()),
      ]);
    });
    const handler = makeHandler([define()]);
    const state = await read(handler, visitor);
    expect(state.state).toBe('live');
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
    expect(states(await everything(visitor.conversationId))).toEqual(['waiting', 'live']);
  });

  it("answers a person's late event gone once the note and the offer landed", async () => {
    const handler = makeHandler([define()]);
    const visitor = await overdue(handler);
    const target = channel?.latestTarget() ?? '';
    expect((await read(handler, visitor)).state).toBe('missed');
    const ref = channel?.refOf(target) ?? '';
    await handler(
      await (channel as MemoryLiveChannel).inbound(INBOUND, [
        { kind: 'message', ref, id: 'Ev-late', text: 'Sorry, I am here' },
      ]),
    );
    await settled();
    expect(closes().map((call) => call.kind === 'close' && call.reason)).toEqual([
      'missed',
      'gone',
    ]);
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(offers(await everything(visitor.conversationId))).toHaveLength(1);
  });

  it('writes the offer once on a store without versions', async () => {
    const opener = makeHandler([define()]);
    const visitor = await overdue(opener);
    const inner = conversations;
    conversations = {
      ...inner,
      info: async (id, signal) => {
        const info = await inner.info(id, signal);
        return info && { ...info, version: 0 };
      },
      append: (id, items, options) => inner.append(id, items, { ...options, expect: undefined }),
    };
    const handler = makeHandler([define()]);
    const results = await Promise.all([
      read(handler, visitor),
      read(handler, visitor),
      history(handler, visitor),
    ]);
    expect(results.slice(0, 2).map((result) => (result as LiveResponse).state)).toEqual([
      'missed',
      'missed',
    ]);
    const items = await everything(visitor.conversationId);
    expect(states(items)).toEqual(['waiting', 'missed']);
    expect(offers(items)).toHaveLength(1);
  });

  it('releases the claim when the append fails, and a later read writes the note and offer once', async () => {
    const opener = makeHandler([define()]);
    const visitor = await overdue(opener);
    let failures = 1;
    const inner = conversations;
    conversations = {
      ...inner,
      append: async (id, items, options) => {
        if (failures > 0 && states(items).includes('missed')) {
          failures -= 1;
          throw new Error('The store is down.');
        }
        return inner.append(id, items, options);
      },
    };
    const handler = makeHandler([define()]);
    const failed = await handler(
      post('/live', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
    );
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(offers(await everything(visitor.conversationId))).toEqual([]);
    expect((await read(handler, visitor)).state).toBe('missed');
    await read(handler, visitor);
    const items = await everything(visitor.conversationId);
    expect(states(items)).toEqual(['waiting', 'missed']);
    expect(offers(items)).toHaveLength(1);
    expect(closes()).toHaveLength(1);
  });

  it('retries a conflict, so the words run again after the claim is taken again', async () => {
    const message = vi.fn(() => WORDS);
    const opener = makeHandler([define({ message })]);
    const visitor = await overdue(opener);
    let conflicts = 1;
    const inner = conversations;
    conversations = {
      ...inner,
      append: async (id, items, options) => {
        if (conflicts > 0 && states(items).includes('missed')) {
          conflicts -= 1;
          throw new VersionConflictError(1, 2);
        }
        return inner.append(id, items, options);
      },
    };
    const handler = makeHandler([define({ message })]);
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(message).toHaveBeenCalledTimes(2);
    expect(offers(await everything(visitor.conversationId))).toHaveLength(1);
  });
});

describe("the offer's words (ADR-0056, decision 4)", () => {
  it("get the request's language and no identity, and available isn't asked", async () => {
    const message = vi.fn(() => ({ en: WORDS, pl: POLISH }));
    const link = vi.fn(() => ({ url: LINK_URL, label: { en: 'Book', pl: 'Umów' } }));
    const identityToken = await signedIn({ sub: SUB, email: EMAIL });
    const handler = makeHandler([define({ message, link })]);
    const visitor = await overdue(handler, 'pl', identityToken);
    expect((await identityOf(visitor))?.identity).toMatchObject({ id: SUB, email: EMAIL });
    const asked = availableCalls;
    await read(handler, visitor);
    expect(availableCalls).toBe(asked);
    expect(message).toHaveBeenCalledWith({ bot: 'support', locale: 'pl' });
    expect(link).toHaveBeenCalledWith({ bot: 'support', locale: 'pl' });
    // A reload in another language shows what was stored.
    const { entry } = afterMissed(await history(handler, visitor));
    expect(entry?.handoff).toMatchObject({ message: POLISH, link: { label: 'Umów' } });
    expectNoValues(SUB, EMAIL);
  });

  it('reports a function that throws, runs late or returns something invalid by name only', async () => {
    const failing: [string, Options][] = [
      [
        'throws',
        {
          message: () => {
            throw new Error(`Leaked ${WORDS}`);
          },
          link: () => {
            throw new Error(`Leaked ${LINK_URL}`);
          },
        },
      ],
      [
        'invalid',
        {
          message: () => 'x'.repeat(501),
          link: () => ({ url: 'javascript:alert(1)', label: 'X' }),
        },
      ],
      ['http', { message: () => 42, link: () => ({ url: 'http://example.com/', label: 'X' }) }],
    ];
    for (const [name, options] of failing) {
      errors = [];
      const handler = makeHandler([define(options)]);
      const visitor = await overdue(handler);
      await read(handler, visitor);
      const { entry } = afterMissed(await history(handler, visitor));
      // The defaults: no words and no link, and the form still offered.
      expect(entry?.handoff, name).toEqual({ state: 'requested' });
      expect(
        entry?.forms?.map((form) => form.name),
        name,
      ).toEqual(['note']);
      expect(
        errors.some((line) => line.includes('handoff.unavailable.message')),
        name,
      ).toBe(true);
      expect(
        errors.some((line) => line.includes('handoff.unavailable.link')),
        name,
      ).toBe(true);
    }
    expectNoValues(WORDS, LINK_URL, 'javascript:');
  });

  it('leaves the default for a function that runs past two seconds', async () => {
    const message = () => new Promise<string>((resolve) => setTimeout(() => resolve(WORDS), 2_500));
    const handler = makeHandler([define({ message, form: false })]);
    const visitor = await overdue(handler);
    await read(handler, visitor);
    const { entry } = afterMissed(await history(handler, visitor));
    expect(entry?.handoff).toEqual({
      state: 'unavailable',
      link: { url: LINK_URL, label: 'Book a call' },
    });
    expect(errors.some((line) => line.includes('handoff.unavailable.message'))).toBe(true);
  }, 10_000);

  it('appends the missed note alone when every function fails and there is no form', async () => {
    const handler = makeHandler([
      define({
        form: false,
        message: () => {
          throw new Error('down');
        },
        link: () => undefined,
      }),
    ]);
    const visitor = await overdue(handler);
    appends.length = 0;
    expect((await read(handler, visitor)).state).toBe('missed');
    expect(appends.map((append) => append.items.length)).toEqual([1]);
    expect(afterMissed(await history(handler, visitor)).entry).toBeUndefined();
  });
});

describe("the offer's form (ADR-0056, decision 4)", () => {
  /** A missed chat with its offer read, and the entry's form handle. */
  async function offered(handler: RequestHandler) {
    const visitor = await overdue(handler);
    await read(handler, visitor);
    const page = await history(handler, visitor);
    const { entry } = afterMissed(page);
    const handle = entry?.forms?.[0]?.handle;
    if (!handle) throw new Error(JSON.stringify(page));
    return { visitor, handle, request: requestReport() };
  }

  it('carries the request in its handle, issued again after a reload and on a press', async () => {
    const handler = makeHandler([define()]);
    const { visitor, handle, request } = await offered(handler);
    const grant = await tokens.verifyForm(handle, 'support');
    expect(grant).toMatchObject({
      purpose: 'message',
      form: 'note',
      handoff: { reason: 'visitor_asked', trigger: 'visitor', missed: request?.id },
    });
    expect(grant.handoff?.id).toMatch(HANDOFF_ID);
    expect(grant.handoff?.id).not.toBe(request?.id);
    const again = afterMissed(await history(handler, visitor)).entry?.forms?.[0]?.handle ?? '';
    expect((await tokens.verifyForm(again, 'support')).handoff?.missed).toBe(request?.id);
    // A press while it is open answers with it, and asks nobody.
    const asked = availableCalls;
    const pressed = await press(handler, visitor);
    expect(pressed).toMatchObject({
      state: 'requested',
      form: { name: 'note', purpose: 'message' },
      message: WORDS,
    });
    expect(availableCalls).toBe(asked);
    expect((await tokens.verifyForm(pressed.form?.handle ?? '', 'support')).handoff?.missed).toBe(
      request?.id,
    );
  });

  it('goes to onHandoff with available: false, an id of its own and missedId, counted once', async () => {
    for (const answered of SETUPS) {
      reports = [];
      counts = [];
      const handler = makeHandler([define()], { answered });
      const { visitor, handle, request } = await offered(handler);
      const handoffs = counts.filter((count) => count.kind === 'handoff');
      expect(handoffs, answered).toHaveLength(1);
      reports = [];
      expect(await submit(handler, visitor, handle)).toEqual({ state: 'sent', handoff: 'saved' });
      expect(reports, answered).toHaveLength(1);
      const [report] = reports;
      expect(report).toMatchObject({
        available: false,
        missedId: request?.id,
        reason: request?.reason,
        trigger: request?.trigger,
        conversationId: visitor.conversationId,
        contact: { email: EMAIL, text: VALUE },
      });
      expect(report?.id).toMatch(HANDOFF_ID);
      expect(report?.id).not.toBe(request?.id);
      expect(report).not.toHaveProperty('live');
      expect(
        counts.filter((count) => count.kind === 'handoff'),
        answered,
      ).toHaveLength(1);
      if (answered !== 'channel') {
        const [entry] = await entries();
        expect(entry?.conversationId).toBe(report?.conversationId);
      }
      const after = afterMissed(await history(handler, visitor)).entry;
      expect(after?.handoff?.state).toBe('saved');
      expect(after?.handoff?.message).toBe(WORDS);
      expect(after?.forms?.[0]?.state).toBe('sent');
    }
  });

  it('goes to onLead with why: missed and missedId, and shows failed when it fails', async () => {
    const handler = makeHandler([define()], { answered: 'both', onLead: true });
    const { visitor, handle, request } = await offered(handler);
    reports = [];
    expect(await submit(handler, visitor, handle)).toEqual({ state: 'sent', handoff: 'saved' });
    expect(reports).toEqual([]);
    expect(leads).toHaveLength(1);
    expect(leads[0]?.source).toEqual({
      kind: 'handoff',
      reason: request?.reason,
      trigger: request?.trigger,
      delivered: false,
      why: 'missed',
      missedId: request?.id,
    });
    expect(leads[0]?.source).toHaveProperty('missedId', request?.id);
    expect(counts.filter((count) => count.kind === 'handoff')).toHaveLength(1);
    expectNoValues(VALUE, EMAIL);
  });

  it('is delivered while someone is available again: no chat opens and available is not asked', async () => {
    const handler = makeHandler([define()]);
    const { visitor, handle } = await offered(handler);
    availableNow = true;
    const asked = availableCalls;
    const opens = channel?.calls.filter((call) => call.kind === 'open').length;
    reports = [];
    expect(await submit(handler, visitor, handle)).toEqual({ state: 'sent', handoff: 'saved' });
    expect(availableCalls).toBe(asked);
    expect(channel?.calls.filter((call) => call.kind === 'open').length).toBe(opens);
    expect(reports).toEqual([expect.objectContaining({ available: false })]);
    expect(states(await everything(visitor.conversationId))).toEqual(['waiting', 'missed']);
  });

  it('is delivered while a newer live chat goes on, and stays in place as the bot answers on', async () => {
    const handler = makeHandler([define()]);
    const { visitor, handle, request } = await offered(handler);
    // The bot answers again, and its next turn asks for a person.
    script = async (turn) => {
      const callId = 'call_again';
      const result = await turn.handoff?.run({
        callId,
        arguments: JSON.stringify({ reason: 'cannot_help' }),
      });
      await turn.conversations.append(turn.conversationId, [
        { id: newItemId(), type: 'call', callId, name: 'handoff', arguments: '{}' },
        {
          id: newItemId(),
          type: 'call_output',
          callId,
          output: handoffOutput(result?.state ?? 'failed'),
        },
      ]);
    };
    const turn = await handler(
      post(
        '/messages',
        { botId: 'support', text: 'Try again', resumeToken: visitor.resumeToken },
        visitor.auth,
      ),
    );
    expect(turn.status).toBe(200);
    await streamed(turn);
    await settled();
    expect((await read(handler, visitor)).state).toBe('waiting');
    reports = [];
    expect(await submit(handler, visitor, handle)).toEqual({ state: 'sent', handoff: 'saved' });
    expect(reports).toEqual([expect.objectContaining({ available: false, missedId: request?.id })]);
    expect((await read(handler, visitor)).state).toBe('waiting');
    const page = await history(handler, visitor);
    const { before, entry } = afterMissed(page);
    expect(before?.text).toBe('Answer.');
    expect(entry?.handoff?.state).toBe('saved');
    expect(page.messages.at(-1)?.handoff?.state).toBe('waiting');
  });
});

describe('a live chat asked for after the offer (ADR-0056, decision 4)', () => {
  const VARIANTS = [
    ['the words alone', { form: false }, false],
    ['its form, once sent', {}, true],
  ] as const;

  for (const [name, options, send] of VARIANTS) {
    it(`shows on the offer after ${name} and a reload, where the chat put it`, async () => {
      const handler = makeHandler([define(options)]);
      const visitor = await overdue(handler);
      expect((await read(handler, visitor)).state).toBe('missed');
      if (send) {
        const handle = afterMissed(await history(handler, visitor)).entry?.forms?.[0]?.handle;
        expect(await submit(handler, visitor, handle ?? '')).toEqual({
          state: 'sent',
          handoff: 'saved',
        });
      }
      expect((await press(handler, visitor)).state).toBe('waiting');
      const page = await history(handler, visitor);
      const { before, entry } = afterMissed(page);
      // The missed chat stays on the answer that asked, and the newer one is on the offer: the
      // newest message with a handoff, so a client reads `POST /live` for it.
      expect(before?.handoff).toEqual({ state: 'missed' });
      expect(entry?.handoff).toEqual({ state: 'waiting' });
      expect(entry?.notices?.map((notice) => notice.state)).toEqual(['waiting']);
      expect(page.messages.findLast((message) => message.handoff)?.id).toBe(entry?.id);
      if (send) expect(entry?.forms?.map((form) => form.state)).toEqual(['sent']);
      // A person joins: their reply follows, and the offer shows the chat going on.
      const target = channel?.latestTarget() ?? '';
      await handler(
        await (channel as MemoryLiveChannel).inbound(INBOUND, [
          { kind: 'message', ref: channel?.refOf(target) ?? '', id: 'Ev-join', text: 'Hi there' },
        ]),
      );
      await settled();
      expect((await read(handler, visitor)).state).toBe('live');
      const joined = await history(handler, visitor);
      expect(afterMissed(joined).entry?.handoff).toEqual({ state: 'live' });
      expect(afterMissed(joined).before?.handoff).toEqual({ state: 'missed' });
      expect(joined.messages.at(-1)).toMatchObject({ author: 'person', text: 'Hi there' });
    });
  }

  it('follows a second missed chat with a second offer, right after the first', async () => {
    const handler = makeHandler([define({ form: false })]);
    const visitor = await overdue(handler);
    expect((await read(handler, visitor)).state).toBe('missed');
    expect((await press(handler, visitor)).state).toBe('waiting');
    clock += 3 * 60_000;
    expect((await read(handler, visitor)).state).toBe('missed');
    const { before, entry } = afterMissed(await history(handler, visitor));
    expect(before).toMatchObject({ text: '', handoff: { state: 'missed' } });
    expect(before?.notices?.map((notice) => notice.state)).toEqual(['waiting', 'missed']);
    expect(entry?.handoff).toEqual({
      state: 'unavailable',
      message: WORDS,
      link: { url: LINK_URL, label: 'Book a call' },
    });
    expect(offers(await everything(visitor.conversationId))).toHaveLength(2);
  });
});
