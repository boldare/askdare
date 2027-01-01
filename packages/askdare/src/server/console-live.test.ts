import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveChats, AdminStore } from '../admin/port';
import { type Bot, type BotDefinition, createBot } from '../bot/define-bot';
import { storedLiveNote } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import { emailHandoff, type HandoffEmail } from '../handoff/email';
import type { ChatHandoffReport, HandoffTransport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { DoctorCheck, DoctorReport } from '../protocol/doctor';
import type { ProtocolEvent } from '../protocol/events';
import type { LiveResponse } from '../protocol/live';
import { liveResponseSchema } from '../protocol/schemas';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { handoffOutput } from '../tools/handoff';
import { adminWriter } from './admin-records';
import type { AdminAllow } from './admin-roles';
import { createAvailability } from './availability';
import {
  type ChatHandlerAdminConsoleLiveOptions,
  LIVE_SETTINGS,
  liveConsole,
  livePlaces,
  placeProblem,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import { createLiveChats, type LiveChats } from './live';

// Live chat answered from the admin console (ADR-0055) through the handler: the option, the startup
// checks, the three setups of decision 1, the notice and `offer`. The gateway is a fake that does
// what the model would, as in live.test.ts. The console's API has tests of its own, so here
// replies go through a second instance's `LiveChats.reply`, as another server would.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
const ADMIN_SECRET = 'Y29uc29sZS1saXZlLWFkbWluLXNlY3JldC0xMjM0NTY3';
const URL_OF_CONSOLE = 'https://console.example.com/admin';
const TARGET = /^console:[0-9a-f]{32}$/;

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

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 28, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'Y29uc29sZS1saXZlLXRlc3RzLXNlY3JldC0xMjM0NTY3OA' });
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Setup {
  /** Absent: only the console answers. */
  readonly channel?: MemoryLiveChannel | undefined;
  /** `admin.console.live`. `false` turns it off. Default `true`. */
  readonly live?: boolean | ChatHandlerAdminConsoleLiveOptions;
  readonly onHandoff?: HandoffTransport | undefined;
  readonly onLead?: ((report: ChatLeadReport) => void) | undefined;
  readonly store?: AdminStore | undefined;
  readonly allow?: AdminAllow | undefined;
  readonly development?: boolean | undefined;
}

function config(bots: readonly Bot[], setup: Setup = {}): HandlerConfig {
  const writer = adminWriter(setup.store ?? store, {
    transcripts: false,
    retentionDays: 30,
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
  });
  return {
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
    liveChannel: setup.channel,
    onHandoff: setup.onHandoff,
    onLead: setup.onLead,
    consoleLive: resolveConsoleLive(setup.live ?? true, {
      onHandoff: setup.onHandoff,
      liveChannel: setup.channel !== undefined,
    }),
    development: setup.development,
    waitUntil: (work) => pending.push(work),
    admin: {
      retentionDays: 30,
      writer,
      console: {
        allow: setup.allow,
        secret: () => ADMIN_SECRET,
        assets: async () => {
          throw new Error('The console page is not served in these tests.');
        },
      },
    },
  };
}

const makeHandler = (bots: readonly Bot[], setup: Setup = {}): RequestHandler =>
  createRequestHandler(config(bots, setup));

/** Another server instance's live chats over the same stores: where the console's replies go. */
function otherInstance(bots: readonly Bot[], setup: Setup = {}): LiveChats {
  const writer = adminWriter(store, {
    transcripts: false,
    retentionDays: 30,
    onError: (error) => errors.push(`${error.code}: ${error.message}`),
  });
  const options = resolveConsoleLive(setup.live ?? true, {
    onHandoff: setup.onHandoff,
    liveChannel: setup.channel !== undefined,
  });
  const chats = store.liveChats;
  if (!options || !chats) throw new Error('no console');
  const onError = (error: { code: string; message: string }) =>
    errors.push(`${error.code}: ${error.message}`);
  return createLiveChats({
    channel: setup.channel,
    console: liveConsole(options, writer, chats, onError),
    conversations,
    limits: createLimits({ store: limitsStore }),
    tokens: async () => tokens,
    bots: new Map(bots.map((bot) => [bot.id, bot])),
    onError,
    waitUntil: (work) => pending.push(work),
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

const contact = defineForm({
  name: 'contact',
  model: false,
  title: 'Contact',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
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

/** Lets the work after a response finish. */
async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

/** Each visitor has an address of their own, so the daily handoff limits per IP never meet. */
let addresses = 0;

async function converse(handler: RequestHandler): Promise<Visitor> {
  addresses += 1;
  const ip = { 'x-test-ip': `198.51.100.${addresses}` };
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
  const body = (await response.json()) as {
    state: string;
    form?: { handle: string; purpose: string };
    message?: string;
    link?: { url: string };
  };
  await settled();
  return body;
}

async function submit(
  handler: RequestHandler,
  visitor: Visitor,
  handle: string,
  values: Record<string, unknown> = { email: 'visitor@example.com' },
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

/** The newest state note of the conversation, as the store has it. */
async function noted(
  conversationId: string,
): Promise<{ readonly state: string; readonly target: string | undefined } | undefined> {
  const { items } = await conversations.page(conversationId, { limit: 500 });
  for (const item of items.toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return { state: note.state, target: note.target };
  }
  return undefined;
}

const entries = async () => (await store.liveChats?.list({ limit: 100 })) ?? [];
/** Someone with the console open takes chats for three minutes. */
const attend = async (until = clock + 180_000) => {
  await store.liveChats?.attend('p_colleague', undefined, until);
};

/** The model asks for a person in the turn, as live.test.ts does. */
function modelAsks(states: string[]): void {
  script = async (request) => {
    const callId = 'call_live';
    const result = await request.handoff?.run({
      callId,
      arguments: JSON.stringify({ reason: 'visitor_asked', summary: 'Wants a person.' }),
    });
    states.push(result?.state ?? 'none');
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
}

async function doctor(handler: RequestHandler): Promise<DoctorReport> {
  const response = await handler(
    new Request(`${BASE}/doctor`, {
      method: 'POST',
      headers: { authorization: `Bearer ${(await tokens.issueDoctor()).token}` },
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as DoctorReport;
}

const checksOf = (report: DoctorReport, bot = 'support'): readonly DoctorCheck[] =>
  report.bots.find((each) => each.id === bot)?.checks ?? [];

/** An admin store whose list is replaced in part, to watch it or to make it fail. */
function withList(base: AdminStore, list: Partial<AdminLiveChats>): AdminStore {
  const chats = base.liveChats;
  if (!chats) throw new Error('no list');
  return { ...base, liveChats: { ...chats, ...list } };
}

describe('admin.console.live, the option', () => {
  it('takes every default with true, by the setup', () => {
    const onHandoff: HandoffTransport = async () => {};
    const notify: HandoffTransport = async () => {};
    const defaults = {
      role: 'reviewer',
      url: undefined,
      checkSeconds: 5,
      sessionHours: 8,
      onAction: undefined,
    };
    expect(resolveConsoleLive(undefined, { liveChannel: false })).toBeUndefined();
    expect(resolveConsoleLive(false, { liveChannel: true })).toBeUndefined();
    // Only the console, and nobody told: a person only while someone has it open.
    expect(resolveConsoleLive(true, { liveChannel: false })).toEqual({
      ...defaults,
      notice: undefined,
      offer: 'open',
    });
    expect(resolveConsoleLive(true, { onHandoff, liveChannel: false })).toEqual({
      ...defaults,
      notice: onHandoff,
      offer: 'always',
    });
    // A channel tells the team itself: no notice unless `notify` adds one.
    expect(resolveConsoleLive({}, { onHandoff, liveChannel: true })).toEqual({
      ...defaults,
      notice: undefined,
      offer: 'always',
    });
    expect(resolveConsoleLive({ notify }, { onHandoff, liveChannel: true })?.notice).toBe(notify);
    expect(resolveConsoleLive({ notify: false }, { onHandoff, liveChannel: false })).toMatchObject({
      notice: undefined,
      offer: 'open',
    });
    expect(
      resolveConsoleLive(
        {
          role: 'owner',
          url: URL_OF_CONSOLE,
          offer: 'open',
          checkSeconds: 15,
          sessionHours: false,
        },
        { onHandoff, liveChannel: true },
      ),
    ).toMatchObject({
      role: 'owner',
      url: URL_OF_CONSOLE,
      offer: 'open',
      checkSeconds: 15,
      sessionHours: false,
    });
    for (const [checkSeconds, sessionHours] of [
      [3, 1],
      [15, 24],
    ]) {
      expect(() =>
        resolveConsoleLive({ checkSeconds, sessionHours }, { liveChannel: false }),
      ).not.toThrow();
    }
  });

  it('refuses a value out of range or of the wrong type, and an unknown key, naming the option', () => {
    const cases: [unknown, string][] = [
      ['yes', 'admin.console.live'],
      [[], 'admin.console.live'],
      [null, 'admin.console.live'],
      [{ role: 'viewer' }, 'admin.console.live.role'],
      [{ role: 'admin' }, 'admin.console.live.role'],
      [{ notify: true }, 'admin.console.live.notify'],
      [{ notify: 'emailHandoff' }, 'admin.console.live.notify'],
      [{ url: 'http://console.example.com/admin' }, 'admin.console.live.url'],
      [{ url: 'https://a:b@console.example.com/admin' }, 'admin.console.live.url'],
      [{ url: 'https://a@console.example.com/admin' }, 'admin.console.live.url'],
      [{ url: 'https://console.example.com/a b' }, 'admin.console.live.url'],
      [{ url: 'mailto:team@example.com' }, 'admin.console.live.url'],
      [{ url: `https://console.example.com/${'a'.repeat(2048)}` }, 'admin.console.live.url'],
      [{ url: 42 }, 'admin.console.live.url'],
      [{ offer: 'never' }, 'admin.console.live.offer'],
      [{ checkSeconds: 2 }, 'admin.console.live.checkSeconds'],
      [{ checkSeconds: 16 }, 'admin.console.live.checkSeconds'],
      [{ checkSeconds: 4.5 }, 'admin.console.live.checkSeconds'],
      [{ checkSeconds: '5' }, 'admin.console.live.checkSeconds'],
      [{ sessionHours: 0 }, 'admin.console.live.sessionHours'],
      [{ sessionHours: 25 }, 'admin.console.live.sessionHours'],
      [{ sessionHours: 1.5 }, 'admin.console.live.sessionHours'],
      [{ sessionHours: true }, 'admin.console.live.sessionHours'],
      [{ sessionHours: null }, 'admin.console.live.sessionHours'],
      [{ onAction: 'log' }, 'admin.console.live.onAction'],
      [{ checksSeconds: 5 }, 'admin.console.live.checksSeconds'],
    ];
    for (const [value, option] of cases) {
      const run = () => resolveConsoleLive(value, { liveChannel: false });
      expect(run, JSON.stringify(value)).toThrow(TypeError);
      expect(run, JSON.stringify(value)).toThrow(`[askdare] ${option} `);
    }
  });
});

describe('admin.console.live at startup', () => {
  it('needs admin.store, with the list of live chats', () => {
    const bot = define();
    expect(() => createRequestHandler({ ...config([bot]), admin: undefined })).toThrow(
      /admin\.console\.live needs admin\.store/,
    );
    const old = { ...memoryAdminStore(), liveChats: undefined };
    expect(() => makeHandler([bot], { store: old })).toThrow(/liveChats/);
    expect(() => makeHandler([bot])).not.toThrow();
  });

  it('refuses a live bot with neither a liveChannel nor admin.console.live, naming both', () => {
    const run = () => makeHandler([define()], { live: false });
    expect(run).toThrow(/liveChannel/);
    expect(run).toThrow(/admin\.console\.live/);
    expect(() =>
      makeHandler([define()], { live: false, channel: memoryLiveChannel() }),
    ).not.toThrow();
  });

  it('needs no onHandoff for a live bot, and still asks for it for a one-way bot', () => {
    expect(() => makeHandler([define()])).not.toThrow();
    expect(() => makeHandler([define({ handoff: true })])).toThrow(/onHandoff/);
    expect(() =>
      makeHandler([define({ handoff: true })], { onHandoff: async () => {} }),
    ).not.toThrow();
  });

  it('refuses a console-only bot with a handoff form and no notice', () => {
    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const run = (setup: Setup) => () => makeHandler([formBot], setup);
    expect(run({})).toThrow(/admin\.console\.live\.notify/);
    expect(run({})).toThrow(/onHandoff/);
    // onLead hears nothing when a chat opens, so it doesn't count.
    expect(run({ onLead: () => {} })).toThrow(/admin\.console\.live\.notify/);
    expect(run({ onHandoff: async () => {}, live: { notify: false } })).toThrow(/notify/);
    expect(run({ onHandoff: async () => {} })).not.toThrow();
    expect(run({ live: { notify: async () => {} } })).not.toThrow();
    // A channel's thread shows the request: not console-only.
    expect(run({ channel: memoryLiveChannel() })).not.toThrow();
  });

  it('refuses a console-only bot whose message form nothing would receive', () => {
    const message = defineForm({
      name: 'message',
      model: false,
      title: 'Leave a message',
      fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
    });
    const messageBot = define({
      handoff: { live: true, available: () => true, unavailable: { form: 'message' } },
      forms: [message],
    });
    const run = (setup: Setup) => () => makeHandler([messageBot], setup);
    expect(run({})).toThrow(/onLead/);
    expect(run({})).toThrow(/admin\.console\.live\.notify/);
    expect(run({ onLead: () => {} })).not.toThrow();
    expect(run({ live: { notify: async () => {} } })).not.toThrow();
  });

  it('refuses a console-only bot with wholeConversation, naming liveChannel', () => {
    const whole = define({
      handoff: { content: 'transcript', live: { wholeConversation: true } },
    });
    const run = () => makeHandler([whole]);
    expect(run).toThrow(/wholeConversation/);
    expect(run).toThrow(/liveChannel/);
    expect(() => makeHandler([whole], { channel: memoryLiveChannel() })).not.toThrow();
  });

  it('refuses a live channel named console, only with admin.console.live', () => {
    const named = () => memoryLiveChannel({ name: 'console' });
    expect(() => makeHandler([define()], { channel: named() })).toThrow(/console/);
    expect(() => makeHandler([define()], { channel: named(), live: false })).not.toThrow();
  });

  it('warns once at startup and in doctor when no bot has live chat', async () => {
    const handler = makeHandler([define({ handoff: true })], { onHandoff: async () => {} });
    const warned = logged.filter((line) => line.includes('admin.console.live'));
    expect(warned).toEqual([expect.stringMatching(/no bot has handoff\.live/)]);
    const checks = checksOf(await doctor(handler));
    expect(checks).toContainEqual(
      expect.objectContaining({ status: 'warn', title: expect.stringMatching(/handoff\.live/) }),
    );
  });

  it('warns when nobody in allow may answer a live bot, and not without allow', async () => {
    const live = define();
    const other = define({ id: 'other' });
    const warning = /no user in admin\.console\.allow has the role of admin\.console\.live\.role/;
    const warnings = (setup: Setup) => {
      logged = [];
      const handler = makeHandler([live, other], setup);
      return { handler, lines: logged.filter((line) => warning.test(line)) };
    };
    const lacking = warnings({
      allow: { anna: 'viewer', tom: { role: 'owner', bots: ['missing'] } },
    });
    expect(lacking.lines).toHaveLength(1);
    expect(checksOf(await doctor(lacking.handler))).toContainEqual(
      expect.objectContaining({ status: 'warn', title: expect.stringMatching(warning) }),
    );
    expect(warnings({ allow: { anna: 'reviewer' } }).lines).toEqual([]);
    expect(warnings({ allow: { tom: { role: 'developer', bots: ['support'] } } }).lines).toEqual(
      [],
    );
    // A list gives everyone `developer`, which `role: 'owner'` doesn't reach.
    expect(warnings({ allow: ['anna'], live: { role: 'owner' } }).lines).toHaveLength(1);
    // Without allow, ADMIN_SECRET's owner may answer. A malformed one is the console's error.
    expect(warnings({}).lines).toEqual([]);
    expect(warnings({ allow: { anna: 'nobody' } as unknown as AdminAllow }).lines).toEqual([]);
  });
});

describe('the three setups of decision 1', () => {
  it('only the console: a console target, no channel and no sealed reference', async () => {
    const seal = vi.spyOn(tokens, 'sealLiveReference');
    await attend();
    const handler = makeHandler([define()]);
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const note = await noted(visitor.conversationId);
    expect(note?.state).toBe('waiting');
    expect(note?.target).toMatch(TARGET);
    expect(seal).not.toHaveBeenCalled();
    // The route of a channel isn't there.
    const inbound = await handler(post('/handoff/memory', { events: [] }));
    expect(inbound.status).toBe(404);

    // The visitor's message is stored, with no channel to send it to.
    const sent = await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: visitor.resumeToken, text: 'Are you there?' },
        visitor.auth,
      ),
    );
    expect(sent.status).toBe(200);
    const { items } = await conversations.page(visitor.conversationId, { limit: 100 });
    expect(items.some((item) => JSON.stringify(item).includes('Are you there?'))).toBe(true);
    expect(errors).toEqual([]);
  });

  it('only the console: a reply reaches the visitor, with the name only for a bot with names', async () => {
    await attend();
    for (const names of [false, true]) {
      const bot = define({ handoff: { live: { names } } });
      const handler = makeHandler([bot]);
      const visitor = await converse(handler);
      await askForPerson(handler, visitor);
      const target = (await noted(visitor.conversationId))?.target ?? '';
      const outcome = await otherInstance([bot]).reply(bot, visitor.conversationId, {
        id: `reply-${names}-0123456789`,
        target,
        text: 'Hello from the team.',
        name: 'Anna Kowalska',
        subject: 'anna',
      });
      expect(outcome).toBe('stored');
      const answer = await read(handler, visitor);
      expect(answer.state).toBe('live');
      expect(answer.messages).toEqual([
        {
          id: expect.any(String),
          role: 'assistant',
          text: 'Hello from the team.',
          citations: [],
          attachments: 0,
          author: 'person',
          ...(names ? { name: 'Anna Kowalska' } : {}),
          at: expect.any(Number),
        },
      ]);
    }
  });

  it("only a channel: as before, with no list and no report's live", async () => {
    const channel = memoryLiveChannel();
    const watched = vi.fn();
    const handler = makeHandler([define()], {
      channel,
      live: false,
      store: withList(store, { put: watched, remove: watched, desk: watched }),
    });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const [open] = channel.calls;
    expect(open).toMatchObject({ kind: 'open', target: 'memory:1' });
    expect(open?.kind === 'open' && 'live' in open.report).toBe(false);
    expect(watched).not.toHaveBeenCalled();
  });

  it('both: the channel opens the chat, its report carries live, and the list has it', async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel, live: { url: URL_OF_CONSOLE } });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    const [open] = channel.calls;
    expect(open).toMatchObject({ kind: 'open', target: 'memory:1', ref: expect.any(String) });
    expect(open?.kind === 'open' && open.report.live).toEqual({ url: URL_OF_CONSOLE });
    expect(await entries()).toEqual([
      expect.objectContaining({
        bot: 'support',
        conversationId: visitor.conversationId,
        target: 'memory:1',
        state: 'waiting',
      }),
    ]);
  });

  it("both: a handoff form's chat opens in the channel with live in its report", async () => {
    const channel = memoryLiveChannel();
    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const handler = makeHandler([formBot], { channel, live: { url: URL_OF_CONSOLE } });
    const visitor = await converse(handler);
    const asked = await askForPerson(handler, visitor);
    expect(asked.form?.purpose).toBe('handoff');
    expect(channel.calls).toEqual([]);
    expect(await submit(handler, visitor, asked.form?.handle ?? '')).toEqual({
      state: 'sent',
      handoff: 'waiting',
    });
    const [open] = channel.calls;
    expect(open).toMatchObject({ kind: 'open', target: 'memory:1', ref: expect.any(String) });
    expect(open?.kind === 'open' && open.report).toMatchObject({
      contact: { email: 'visitor@example.com' },
      live: { url: URL_OF_CONSOLE },
    });
    expect((await entries()).map((each) => each.target)).toEqual(['memory:1']);
  });

  it('both: a reply is stored, then posted once, with the name only with names', async () => {
    for (const names of [false, true]) {
      const channel = memoryLiveChannel();
      const bot = define({ handoff: { live: { names } } });
      const handler = makeHandler([bot], { channel });
      const visitor = await converse(handler);
      await askForPerson(handler, visitor);
      const target = channel.latestTarget() ?? '';
      const outcome = await otherInstance([bot], { channel }).reply(bot, visitor.conversationId, {
        id: `posted-${names}-0123456789`,
        target,
        text: 'Hello from the console.',
        name: 'Anna Kowalska',
        subject: 'anna',
      });
      expect(outcome).toBe('stored');
      await settled();
      expect(channel.calls.filter((call) => call.kind === 'post')).toEqual([
        {
          kind: 'post',
          target,
          text: 'Hello from the console.',
          ...(names ? { name: 'Anna Kowalska' } : {}),
          at: clock,
        },
      ]);
      expect((await read(handler, visitor)).messages.map((each) => each.text)).toEqual([
        'Hello from the console.',
      ]);
    }
  });

  it('both: a channel without post still works, and doctor warns', async () => {
    const channel = memoryLiveChannel({ post: false });
    expect(channel).not.toHaveProperty('post');
    const handler = makeHandler([define()], { channel, development: true });
    const visitor = await converse(handler);
    await askForPerson(handler, visitor);
    const outcome = await otherInstance([define()], { channel }).reply(
      define(),
      visitor.conversationId,
      {
        id: 'unposted-0123456789',
        target: channel.latestTarget() ?? '',
        text: 'Stored all the same.',
        subject: 'anna',
      },
    );
    expect(outcome).toBe('stored');
    await settled();
    expect((await read(handler, visitor)).messages.map((each) => each.text)).toEqual([
      'Stored all the same.',
    ]);
    expect(checksOf(await doctor(handler))).toContainEqual(
      expect.objectContaining({
        status: 'warn',
        title: expect.stringContaining("its threads won't show the console's replies"),
      }),
    );
  });

  it('both: a post that throws reaches onError, and the reply stays stored', async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel });
    const visitor = await converse(handler);
    await askForPerson(handler, visitor);
    channel.failNext('post');
    const outcome = await otherInstance([define()], { channel }).reply(
      define(),
      visitor.conversationId,
      { id: 'thrown-0123456789ab', target: 'memory:1', text: 'Still here.', subject: 'anna' },
    );
    expect(outcome).toBe('stored');
    await settled();
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to post a reply from the admin console: Error.',
    ]);
    expect((await read(handler, visitor)).messages.map((each) => each.text)).toEqual([
      'Still here.',
    ]);
  });

  it('both: a post that never settles is left after 10 seconds, and the reply stays stored', async () => {
    const base = memoryLiveChannel();
    const channel: MemoryLiveChannel = { ...base, post: () => new Promise<void>(() => {}) };
    const handler = makeHandler([define()], { channel });
    const visitor = await converse(handler);
    await askForPerson(handler, visitor);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const outcome = await otherInstance([define()], { channel }).reply(
      define(),
      visitor.conversationId,
      { id: 'hanging-0123456789a', target: 'memory:1', text: 'Waiting on Slack.', subject: 'a' },
    );
    expect(outcome).toBe('stored');
    expect(errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    await settled();
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to post a reply from the admin console: TimeoutError.',
    ]);
    vi.useRealTimers();
    expect((await read(handler, visitor)).state).toBe('live');
  });

  it("refuses a channel's open() that resolves to a console target, and its events about one", async () => {
    const base = memoryLiveChannel();
    const impostor: MemoryLiveChannel = {
      ...base,
      open: async (report, live) => {
        await base.open(report, live);
        return 'console:0123456789abcdef0123456789abcdef';
      },
    };
    const handler = makeHandler([define()], { channel: impostor });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'failed' });
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to open a live chat: TypeError.',
    ]);

    // An event about a console target is dropped before it is claimed: the same ID applies after.
    errors = [];
    const channel = memoryLiveChannel({ secret: 'memory-signing-secret' });
    const both = makeHandler([define()], { channel });
    const asking = await converse(both);
    await askForPerson(both, asking);
    const ref = channel.refOf('memory:1') ?? '';
    const send = async (target: string) => {
      const response = await both(
        await channel.inbound(INBOUND, [{ kind: 'message', ref, id: 'Ev1', text: 'Hi', target }]),
      );
      expect(response.status).toBe(200);
      await settled();
    };
    await send('console:0123456789abcdef0123456789abcdef');
    expect((await read(both, asking)).state).toBe('waiting');
    await send('memory:1');
    expect((await read(both, asking)).messages.map((each) => each.text)).toEqual(['Hi']);
  });
});

describe('the notice and the fallback (decision 5)', () => {
  it('tells the notice, with the link, before a console-only chat opens', async () => {
    const seen: { report: ChatHandoffReport; note: string | undefined }[] = [];
    const handler = makeHandler([define()], {
      live: {
        url: URL_OF_CONSOLE,
        notify: async (report) => {
          seen.push({ report, note: (await noted(report.conversationId))?.state });
        },
      },
    });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.report).toMatchObject({ available: true, live: { url: URL_OF_CONSOLE } });
    // Told before the chat counts as open: no note yet.
    expect(seen[0]?.note).toBeUndefined();
    expect((await noted(visitor.conversationId))?.target).toMatch(TARGET);
  });

  it('tells the notice of a chat that a handoff form opens, with the link, before it opens', async () => {
    const reports: ChatHandoffReport[] = [];
    const states: (string | undefined)[] = [];
    const emails: HandoffEmail[] = [];
    const mail = emailHandoff({
      to: 'team@example.com',
      from: 'bot@example.com',
      send: (email) => void emails.push(email),
    });
    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const handler = makeHandler([formBot], {
      live: {
        url: URL_OF_CONSOLE,
        notify: async (report) => {
          reports.push(report);
          states.push((await noted(report.conversationId))?.state);
          await mail(report);
        },
      },
    });
    const visitor = await converse(handler);
    const asked = await askForPerson(handler, visitor);
    expect(asked.form?.purpose).toBe('handoff');
    // The request goes out with the form's values, so showing the form tells nobody.
    expect(reports).toEqual([]);
    expect(await submit(handler, visitor, asked.form?.handle ?? '')).toEqual({
      state: 'sent',
      handoff: 'waiting',
    });
    expect(reports).toEqual([
      expect.objectContaining({
        available: true,
        contact: { email: 'visitor@example.com' },
        live: { url: URL_OF_CONSOLE },
      }),
    ]);
    expect(states).toEqual([undefined]);
    expect(emails[0]?.text.split('\n').slice(0, 2)).toEqual([
      'A visitor is waiting in a live chat now.',
      `Answer in the admin console: ${URL_OF_CONSOLE}`,
    ]);
    expect((await noted(visitor.conversationId))?.target).toMatch(TARGET);
  });

  it('opens all the same when the notice fails and someone takes chats', async () => {
    const handler = makeHandler([define()], {
      onHandoff: async () => {
        throw new Error('The mail provider is down.');
      },
    });
    await attend();
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    expect(errors).toEqual(['internal_error: The onHandoff hook failed: Error.']);
  });

  it('fails when the notice fails and nobody takes chats, saving a form through onLead', async () => {
    const failing = async () => {
      throw new Error('The mail provider is down.');
    };
    const button = makeHandler([define()], { onHandoff: failing });
    expect(await askForPerson(button, await converse(button))).toEqual({ state: 'failed' });

    const states: string[] = [];
    modelAsks(states);
    await converse(button);
    expect(states).toEqual(['failed']);
    script = async () => {};

    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    for (const withLead of [true, false]) {
      const leads: ChatLeadReport[] = [];
      const handler = makeHandler([formBot], {
        onHandoff: failing,
        onLead: withLead ? (report) => void leads.push(report) : undefined,
      });
      const visitor = await converse(handler);
      const asked = await askForPerson(handler, visitor);
      expect(asked.state).toBe('requested');
      const sent = await submit(handler, visitor, asked.form?.handle ?? '');
      expect(sent).toEqual({ state: 'sent', handoff: withLead ? 'saved' : 'failed' });
      if (withLead) {
        expect(leads[0]?.source).toMatchObject({
          kind: 'handoff',
          delivered: false,
          why: 'failed',
        });
      }
      expect(await noted(visitor.conversationId)).toBeUndefined();
    }
  });

  it("opens for the console when the channel can't, only while someone takes chats", async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel });
    const first = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, first)).toEqual({ state: 'failed' });

    await attend();
    const second = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, second)).toEqual({ state: 'waiting' });
    const target = (await noted(second.conversationId))?.target;
    expect(target).toMatch(TARGET);
    // No channel hears of the console's chat.
    const before = channel.calls.length;
    const sent = await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: second.resumeToken, text: 'Hello?' },
        second.auth,
      ),
    );
    expect(sent.status).toBe(200);
    expect(channel.calls.length).toBe(before);
  });

  it("posts the earlier messages to the channel's own threads only", async () => {
    const channel = memoryLiveChannel();
    const bot = define({ handoff: { content: 'transcript', live: { wholeConversation: true } } });
    const handler = makeHandler([bot], { channel });
    await attend();
    const threaded = await converse(handler);
    expect(await askForPerson(handler, threaded)).toEqual({ state: 'waiting' });
    const fallback = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, fallback)).toEqual({ state: 'waiting' });
    expect((await noted(fallback.conversationId))?.target).toMatch(TARGET);
    await settled();
    expect(
      channel.calls.filter((call) => call.kind === 'earlier').map((call) => call.target),
    ).toEqual(['memory:1']);
  });

  it("fails when the channel can't open a chat and the store can't say who takes chats", async () => {
    let reads = 0;
    // The check before the open finds someone. The read after the channel failed throws.
    const flaky = withList(store, {
      desk: async () => {
        reads += 1;
        if (reads > 1) throw new Error('The admin store is down.');
        return { attended: true, open: 0 };
      },
    });
    const channel = memoryLiveChannel();
    const handler = makeHandler([define()], { channel, store: flaky });
    const visitor = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'failed' });
    expect(reads).toBe(2);
    expect(errors).toEqual([
      'internal_error: The live channel "memory" failed to open a live chat: Error.',
      'internal_error: The admin store could not say who takes live chats: Error.',
    ]);
    expect(await noted(visitor.conversationId)).toBeUndefined();
  });

  it('runs a notify function beside the channel once, and its failure only reaches onError', async () => {
    const channel = memoryLiveChannel();
    const told: ChatHandoffReport[] = [];
    const handler = makeHandler([define()], {
      channel,
      live: {
        notify: async (report) => {
          told.push(report);
          throw new Error('The webhook is down.');
        },
      },
    });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    expect(told).toHaveLength(1);
    const [open] = channel.calls;
    expect(open?.kind === 'open' && open.report).toEqual(told[0]);
    expect(errors).toEqual(['internal_error: The admin.console.live.notify hook failed: Error.']);
  });

  it('tells notify of a chat that the channel then fails to open', async () => {
    const channel = memoryLiveChannel();
    const told: ChatHandoffReport[] = [];
    const handler = makeHandler([define()], {
      channel,
      live: { notify: async (report) => void told.push(report) },
    });
    const visitor = await converse(handler);
    channel.failNext('open');
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'failed' });
    expect(told).toHaveLength(1);
    expect(told[0]?.live).toBeDefined();
  });

  it('hands a message left while nobody is available to onLead, else onHandoff, else notify', async () => {
    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const leave = async (setup: Setup) => {
      const handler = makeHandler([formBot], setup);
      const visitor = await converse(handler);
      const asked = await askForPerson(handler, visitor);
      expect(asked.form?.purpose).toBe('message');
      return submit(handler, visitor, asked.form?.handle ?? '');
    };
    const leads: ChatLeadReport[] = [];
    const reports: ChatHandoffReport[] = [];
    const notices: ChatHandoffReport[] = [];
    const hook = (list: ChatHandoffReport[]) => async (report: ChatHandoffReport) => {
      list.push(report);
    };
    // `offer: 'open'` with nobody at the console: the form takes a message.
    expect(
      await leave({
        onLead: (report) => void leads.push(report),
        onHandoff: hook(reports),
        live: { offer: 'open' },
      }),
    ).toEqual({ state: 'sent', handoff: 'saved' });
    expect(leads[0]?.source).toMatchObject({ why: 'unavailable' });
    expect(reports).toEqual([]);

    expect(await leave({ onHandoff: hook(reports), live: { offer: 'open' } })).toEqual({
      state: 'sent',
      handoff: 'saved',
    });
    expect(reports).toEqual([expect.objectContaining({ available: false })]);
    expect(reports[0]).not.toHaveProperty('live');

    expect(await leave({ live: { offer: 'open', notify: hook(notices) } })).toEqual({
      state: 'sent',
      handoff: 'saved',
    });
    expect(notices).toEqual([expect.objectContaining({ available: false })]);

    // With a channel and no onHandoff, its one-way post.
    const channel = memoryLiveChannel();
    expect(await leave({ channel, live: { offer: 'open' } })).toEqual({
      state: 'sent',
      handoff: 'saved',
    });
    expect(channel.calls).toEqual([expect.objectContaining({ kind: 'open' })]);
    expect(channel.calls[0]).not.toHaveProperty('ref');
  });
});

describe('offer and availability (decision 6)', () => {
  const words = define({
    handoff: {
      live: true,
      form: 'contact',
      available: () => true,
      unavailable: {
        message: 'We answer on weekdays.',
        link: { url: 'https://example.com/book', label: 'Book a call' },
      },
    },
    forms: [contact],
  });

  it("'open' takes u1's path while nobody takes chats, and opens once someone does", async () => {
    const handler = makeHandler([words], { onHandoff: async () => {}, live: { offer: 'open' } });
    const visitor = await converse(handler);
    const asked = await askForPerson(handler, visitor);
    expect(asked).toMatchObject({
      state: 'requested',
      form: { purpose: 'message' },
      message: 'We answer on weekdays.',
      link: { url: 'https://example.com/book' },
    });

    await attend();
    const plain = makeHandler([define()], { live: { offer: 'open' } });
    const other = await converse(plain);
    expect(await askForPerson(plain, other)).toEqual({ state: 'waiting' });
  });

  it("'always' opens with nobody at the console", async () => {
    const handler = makeHandler([define()], { live: { offer: 'always' } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'waiting' });
  });

  it('defaults to open without a channel or a notice, and to always otherwise', async () => {
    const opened = async (setup: Setup) => {
      const handler = makeHandler([define()], setup);
      return (await askForPerson(handler, await converse(handler))).state;
    };
    expect(await opened({})).toBe('unavailable');
    expect(await opened({ onHandoff: async () => {} })).toBe('waiting');
    expect(await opened({ live: { notify: async () => {} } })).toBe('waiting');
    expect(await opened({ channel: memoryLiveChannel() })).toBe('waiting');
  });

  it("keeps the bot's own available: both must agree", async () => {
    await attend();
    const closed = define({ handoff: { live: true, available: () => false } });
    const handler = makeHandler([closed], { live: { offer: 'always' } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({
      state: 'unavailable',
    });
  });

  it('offers nobody when the desk fails or is late, and onError hears it', async () => {
    const failing = withList(store, {
      desk: async () => {
        throw new Error('The admin store is down.');
      },
    });
    const handler = makeHandler([define()], { store: failing, live: { offer: 'always' } });
    expect(await askForPerson(handler, await converse(handler))).toEqual({
      state: 'unavailable',
    });
    expect(errors).toEqual([
      'internal_error: The admin store could not say who takes live chats: Error.',
    ]);

    // Late: the same two seconds as `handoff.available`, also for a bot with a channel.
    errors = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = createAvailability({
      onError: (error) => errors.push(`${error.code}: ${error.message}`),
      console: {
        serves: () => true,
        offer: 'always',
        desk: () => new Promise(() => {}),
      },
    });
    const answer = late(define(), { locale: 'en', identity: undefined });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await answer).toBe(false);
    expect(errors).toEqual([
      'internal_error: The admin store could not say who takes live chats: HandoffTimeoutError.',
    ]);
  });

  it('offers nobody at 200 open chats, and onError hears it by the bot alone', async () => {
    const full = withList(store, { desk: async () => ({ attended: true, open: 200 }) });
    const handler = makeHandler([define()], { store: full });
    expect(await askForPerson(handler, await converse(handler))).toEqual({
      state: 'unavailable',
    });
    expect(errors).toEqual([
      'internal_error: Bot "support" has 200 open live chats, so nobody is offered until one ends.',
    ]);
    const almost = withList(store, { desk: async () => ({ attended: true, open: 199 }) });
    const room = makeHandler([define()], { store: almost });
    expect(await askForPerson(room, await converse(room))).toEqual({ state: 'waiting' });
  });

  it("reads no desk for a bot the console doesn't answer", async () => {
    const desk = vi.fn(async () => ({ attended: false, open: 0 }));
    const handler = makeHandler([define({ handoff: true })], {
      store: withList(store, { desk }),
      onHandoff: async () => {},
    });
    expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'sent' });
    expect(desk).not.toHaveBeenCalled();
  });

  it('keeps a handoff form sent after the console closed as a message', async () => {
    const formBot = define({ handoff: { live: true, form: 'contact' }, forms: [contact] });
    const reports: ChatHandoffReport[] = [];
    const leads: ChatLeadReport[] = [];
    for (const withLead of [false, true]) {
      const handler = makeHandler([formBot], {
        onHandoff: async (report) => {
          reports.push(report);
        },
        onLead: withLead ? (report) => void leads.push(report) : undefined,
        live: { offer: 'open' },
      });
      await attend();
      const visitor = await converse(handler);
      const asked = await askForPerson(handler, visitor);
      expect(asked.form?.purpose).toBe('handoff');
      // The colleague closes the console: their attend ends.
      await attend(clock - 1);
      expect(await submit(handler, visitor, asked.form?.handle ?? '')).toEqual({
        state: 'sent',
        handoff: 'saved',
      });
      expect(await noted(visitor.conversationId)).toBeUndefined();
    }
    expect(reports).toEqual([expect.objectContaining({ available: false })]);
    expect(leads).toEqual([
      expect.objectContaining({ source: expect.objectContaining({ why: 'unavailable' }) }),
    ]);
  });
});

describe('doctor and the playground', () => {
  it("runs the notice's own checks for the bots the console answers", async () => {
    const notify: HandoffTransport = Object.assign(async () => {}, {
      diagnose: async () => [{ status: 'ok' as const, title: 'The mailbox takes the key.' }],
    });
    const handler = makeHandler([define(), define({ id: 'other', handoff: true })], {
      onHandoff: async () => {},
      live: { notify },
      development: true,
    });
    const report = await doctor(handler);
    expect(checksOf(report)).toContainEqual({ status: 'ok', title: 'The mailbox takes the key.' });
    expect(checksOf(report)).toContainEqual({
      status: 'ok',
      title: 'Live chat is on, answered from the admin console.',
    });
    expect(checksOf(report, 'other')).not.toContainEqual(
      expect.objectContaining({ title: 'The mailbox takes the key.' }),
    );
  });

  it('names both places with a channel, and keeps the titles without admin.console.live', async () => {
    const channel = memoryLiveChannel();
    const both = await doctor(makeHandler([define()], { channel, development: true }));
    expect(checksOf(both)).toContainEqual({
      status: 'ok',
      title: 'Live chat is on, answered through the live channel "memory" and the admin console.',
    });
    const before = await doctor(makeHandler([define()], { channel, live: false }));
    expect(checksOf(before)).toContainEqual({
      status: 'ok',
      title: 'Live chat is on, through the live channel "memory".',
    });
    expect(checksOf(before).some((check) => check.title.includes('admin.console.live'))).toBe(
      false,
    );
  });

  it('fails a memory admin store outside development', async () => {
    const fails = (report: DoctorReport) =>
      checksOf(report).filter(
        (check) => check.status === 'fail' && check.title.includes('memory admin store'),
      );
    expect(fails(await doctor(makeHandler([define()])))).toHaveLength(1);
    expect(fails(await doctor(makeHandler([define()], { development: true })))).toEqual([]);
  });

  it("previews a console-served bot's request in the playground, with nobody at the console", async () => {
    const handler = makeHandler([define({ handoff: { live: true, content: 'summary' } })]);
    const session = await handler(post('/admin/api/session', { secret: ADMIN_SECRET }));
    const { token } = (await session.json()) as { token: string };
    const states: string[] = [];
    script = async (request) => {
      const result = await request.handoff?.run({
        callId: 'call_1',
        arguments: JSON.stringify({ reason: 'complaint', summary: 'Wants a refund.' }),
      });
      states.push(result?.state ?? 'none');
    };
    const text = await (
      await handler(
        post(
          '/admin/api/message',
          { botId: 'support', text: 'Hi' },
          { authorization: `Bearer ${token}` },
        ),
      )
    ).text();
    await settled();
    expect(states).toEqual(['sent']);
    const frames = new SseParser()
      .push(text)
      .filter((frame) => frame.event === 'console.handoff')
      .map((frame) => JSON.parse(frame.data) as Record<string, unknown>);
    expect(frames).toEqual([expect.objectContaining({ type: 'console.handoff', available: true })]);
    expect(await entries()).toEqual([]);
  });
});

describe('without admin.console.live', () => {
  it('calls nothing of the list, puts no live in a report, and keeps console targets and names', async () => {
    const calls: string[] = [];
    const watched = withList(store, {
      put: async () => void calls.push('put'),
      remove: async () => void calls.push('remove'),
      list: async () => {
        calls.push('list');
        return [];
      },
      attend: async () => void calls.push('attend'),
      desk: async () => {
        calls.push('desk');
        return { attended: false, open: 0 };
      },
    });
    const base = memoryLiveChannel({ name: 'console', secret: 'memory-signing-secret' });
    const target = 'console:0123456789abcdef0123456789abcdef';
    const channel: MemoryLiveChannel = {
      ...base,
      open: async (report, live) => {
        await base.open(report, live);
        return target;
      },
    };
    const reports: ChatHandoffReport[] = [];
    const handler = makeHandler([define(), define({ id: 'oneway', handoff: true })], {
      channel,
      live: false,
      store: watched,
      onHandoff: async (report) => {
        reports.push(report);
      },
    });
    const visitor = await converse(handler);
    expect(await askForPerson(handler, visitor)).toEqual({ state: 'waiting' });
    // The channel's own target, even one that starts with console:, as before.
    expect((await noted(visitor.conversationId))?.target).toBe(target);
    const [open] = channel.calls;
    expect(open?.kind === 'open' && 'live' in open.report).toBe(false);
    // The fake records the reference under its own target.
    const ref = channel.refOf('memory:1') ?? '';
    const inbound = await handler(
      await channel.inbound(`${BASE}/handoff/console`, [
        { kind: 'message', ref, id: 'Ev1', text: 'A person here.', target },
      ]),
    );
    expect(inbound.status).toBe(200);
    await settled();
    expect((await read(handler, visitor)).messages.map((each) => each.text)).toEqual([
      'A person here.',
    ]);
    await handler(
      post(
        '/live',
        { botId: 'support', resumeToken: visitor.resumeToken, text: 'Thanks.' },
        visitor.auth,
      ),
    );
    await settled();
    expect(channel.calls.filter((call) => call.kind === 'send')).toHaveLength(1);
    expect(calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  it("keeps a one-way bot's report as it was, with the option too, since it opens no chat", async () => {
    for (const live of [false, true]) {
      const reports: ChatHandoffReport[] = [];
      const handler = makeHandler([define({ handoff: true })], {
        live,
        onHandoff: async (report) => {
          reports.push(report);
        },
      });
      expect(await askForPerson(handler, await converse(handler))).toEqual({ state: 'sent' });
      expect(reports).toHaveLength(1);
      expect(Object.keys(reports[0] ?? {})).not.toContain('live');
    }
  });
});

describe('doctor and the warnings with handoff.live.answerIn (ADR-0057)', () => {
  const placed = (answerIn: 'both' | 'channel' | 'console', id = 'support'): Bot =>
    define({ id, handoff: { live: { answerIn } } });
  /** A handler with limits of its own: doctor runs only three times a minute. */
  const fresh = (bots: readonly Bot[], setup: Setup = {}): RequestHandler => {
    limitsStore = memoryStore();
    return makeHandler(bots, setup);
  };
  const titleOf = async (handler: RequestHandler, bot = 'support') =>
    checksOf(await doctor(handler), bot).find((check) => check.title.startsWith('Live chat is on'))
      ?.title;

  it('says where each bot is answered, with the titles of both as they were', async () => {
    const channel = memoryLiveChannel();
    const both = fresh([placed('both'), placed('channel', 'sales'), placed('console', 'help')], {
      channel,
      onHandoff: async () => {},
      development: true,
    });
    expect(await titleOf(both)).toBe(
      'Live chat is on, answered through the live channel "memory" and the admin console.',
    );
    expect(await titleOf(both, 'sales')).toBe(
      `Live chat is on, through the live channel "memory" only: handoff.live.answerIn is 'channel', so the admin console doesn't list or answer its chats.`,
    );
    expect(await titleOf(both, 'help')).toBe(
      `Live chat is on, answered from the admin console only: handoff.live.answerIn is 'console', so nothing reaches the live channel "memory".`,
    );
    expect(await titleOf(fresh([placed('both')], { development: true }))).toBe(
      'Live chat is on, answered from the admin console.',
    );
    expect(await titleOf(fresh([placed('console')], { development: true }))).toBe(
      'Live chat is on, answered from the admin console.',
    );
    for (const answerIn of ['both', 'channel'] as const) {
      expect(await titleOf(fresh([placed(answerIn)], { channel, live: false }))).toBe(
        'Live chat is on, through the live channel "memory".',
      );
    }
  });

  it("warns when every bot with live chat is the channel's, at startup and in doctor", async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([placed('channel'), placed('channel', 'sales')], {
      channel,
      development: true,
    });
    const warning = /every bot with handoff\.live sets handoff\.live\.answerIn to 'channel'/;
    expect(logged.filter((line) => warning.test(line))).toHaveLength(1);
    expect(logged.some((line) => line.includes('no bot has handoff.live'))).toBe(false);
    expect(checksOf(await doctor(handler))).toContainEqual(
      expect.objectContaining({ status: 'warn', title: expect.stringMatching(warning) }),
    );
    logged = [];
    makeHandler([placed('channel'), placed('both', 'sales')], { channel });
    expect(logged.filter((line) => warning.test(line))).toEqual([]);
  });

  it('counts only the bots the console answers for allow', () => {
    const channel = memoryLiveChannel();
    const warning = /no user in admin\.console\.allow has the role of admin\.console\.live\.role/;
    const warned = (allow: AdminAllow) => {
      logged = [];
      makeHandler([placed('channel'), placed('both', 'sales')], { channel, allow });
      return logged.filter((line) => warning.test(line));
    };
    expect(warned({ anna: { role: 'owner', bots: ['support'] } })).toHaveLength(1);
    expect(warned({ anna: { role: 'reviewer', bots: ['sales'] } })).toEqual([]);
    expect(warned({ anna: 'reviewer' })).toEqual([]);
  });

  it('warns of a channel without post() only with a bot both places answer', async () => {
    const channel = memoryLiveChannel({ post: false });
    const warns = async (bots: readonly Bot[]) =>
      checksOf(
        await doctor(fresh(bots, { channel, onHandoff: async () => {}, development: true })),
        bots[0]?.id,
      ).some((check) => check.title.includes("its threads won't show the console's replies"));
    expect(await warns([placed('both')])).toBe(true);
    expect(await warns([placed('channel'), placed('both', 'sales')])).toBe(true);
    expect(await warns([placed('channel'), placed('console', 'sales')])).toBe(false);
    expect(await warns([placed('console')])).toBe(false);
  });

  it("runs no checks of a notice that a 'channel' bot never sends", async () => {
    const diagnose = vi.fn(async () => [{ status: 'ok' as const, title: 'The mailbox works.' }]);
    const notify: HandoffTransport = Object.assign(async () => {}, { diagnose });
    const bots = [placed('channel'), placed('both', 'sales')];
    const options = { channel: memoryLiveChannel(), live: { notify }, development: true };
    const report = await doctor(makeHandler(bots, options));
    const mailbox = { status: 'ok', title: 'The mailbox works.' };
    expect(checksOf(report, 'sales')).toContainEqual(mailbox);
    expect(checksOf(report)).not.toContainEqual(mailbox);
  });

  it("runs the notice's checks for a 'console' bot in an app with a channel, once per transport", async () => {
    let runs = 0;
    const onHandoff: HandoffTransport = Object.assign(async () => {}, {
      diagnose: async () => {
        runs += 1;
        return [{ status: 'ok' as const, title: 'The mailbox takes the key.' }];
      },
    });
    const handler = makeHandler(
      [placed('console'), placed('console', 'help'), placed('both', 'sales')],
      { channel: memoryLiveChannel(), onHandoff, development: true },
    );
    const report = await doctor(handler);
    const mailbox = { status: 'ok', title: 'The mailbox takes the key.' };
    expect(checksOf(report)).toContainEqual(mailbox);
    expect(checksOf(report, 'help')).toContainEqual(mailbox);
    // Both places answer it, so the channel's thread tells the team, and no notice runs.
    expect(checksOf(report, 'sales')).not.toContainEqual(mailbox);
    expect(runs).toBe(1);
  });
});

describe('admin.console.live.settings, the option (ADR-0057)', () => {
  const app = { liveChannel: false };

  it("takes 'owner' and every field with true, and is off with false or nothing", () => {
    expect(resolveConsoleLive(true, app)?.settings).toBeUndefined();
    expect(resolveConsoleLive({ settings: false }, app)?.settings).toBeUndefined();
    expect(resolveConsoleLive({ settings: true }, app)?.settings).toEqual({
      role: 'owner',
      fields: ['enabled', 'answerIn', 'waitMinutes', 'idleMinutes', 'names', 'message'],
    });
    expect(LIVE_SETTINGS).toEqual([
      'enabled',
      'answerIn',
      'waitMinutes',
      'idleMinutes',
      'names',
      'message',
    ]);
    expect(
      resolveConsoleLive(
        { settings: { role: 'developer', fields: ['waitMinutes', 'enabled'] } },
        app,
      )?.settings,
    ).toEqual({ role: 'developer', fields: ['waitMinutes', 'enabled'] });
    expect(resolveConsoleLive({ settings: { fields: ['names'] } }, app)?.settings?.role).toBe(
      'owner',
    );
  });

  it.each([
    ['a value of the wrong type', 'yes', 'admin.console.live.settings must be true, false'],
    ['a list', ['enabled'], 'admin.console.live.settings must be true, false'],
    ['null', null, 'admin.console.live.settings must be true, false'],
    ['an unknown key', { roles: 'owner' }, 'admin.console.live.settings.roles is not an option'],
    ['a bad role', { role: 'admin' }, 'admin.console.live.settings.role must be'],
    ['a null role', { role: null }, 'admin.console.live.settings.role must be'],
    ['no fields', { fields: [] }, 'admin.console.live.settings.fields must be a non-empty list'],
    ['an unknown field', { fields: ['mirror'] }, 'admin.console.live.settings.fields must be'],
    ['a field twice', { fields: ['names', 'names'] }, 'admin.console.live.settings.fields must be'],
    ['fields not in a list', { fields: 'names' }, 'admin.console.live.settings.fields must be'],
  ])('refuses %s with a TypeError that names the option', (_name, settings, message) => {
    expect(() => resolveConsoleLive({ settings }, app)).toThrow(TypeError);
    expect(() => resolveConsoleLive({ settings }, app)).toThrow(message);
  });
});

describe('placeProblem, the one check of a place (ADR-0057)', () => {
  const live = (answerIn?: 'both' | 'channel' | 'console', more: Partial<BotDefinition> = {}) =>
    createBot({
      id: 'support',
      model: 'test-model',
      instructions: 'Help.',
      handoff: { live: answerIn ? { answerIn } : true },
      ...more,
    });
  const consoleLive = resolveConsoleLive(true, { liveChannel: true });
  const setup = {
    liveChannel: true,
    consoleLive,
    onHandoff: undefined,
    onLead: false,
  };

  it('finds nothing wrong with a place the app sets up', () => {
    for (const place of ['both', 'channel', 'console'] as const) {
      expect(placeProblem(live(), place, setup)).toBeUndefined();
    }
  });

  it("refuses 'channel' without a liveChannel and 'console' without the console, as at startup", () => {
    expect(placeProblem(live(), 'channel', { ...setup, liveChannel: false })).toBe(
      `[askdare] Bot "support" sets handoff.live.answerIn to 'channel', but createChatHandler has no liveChannel. Pass a liveChannel, such as slackLiveChannel(), or set handoff.live.answerIn to 'console' or 'both'.`,
    );
    expect(placeProblem(live(), 'console', { ...setup, consoleLive: undefined })).toBe(
      `[askdare] Bot "support" sets handoff.live.answerIn to 'console', but admin.console.live is off. Set admin.console.live, or set handoff.live.answerIn to 'channel' or 'both'.`,
    );
  });

  it('refuses a place where only the console answers a bot it can’t serve', () => {
    const formal = live(undefined, { handoff: { live: true, form: 'contact' }, forms: [contact] });
    expect(placeProblem(formal, 'console', setup)).toMatch(
      /asks for contact details in a handoff form, but only the admin console answers/,
    );
    expect(placeProblem(formal, 'both', setup)).toBeUndefined();
    expect(placeProblem(formal, 'channel', setup)).toBeUndefined();
  });

  it("gives livePlaces a bot's effective value, and the code's without one", () => {
    const bot = live('channel');
    const app = { liveChannel: true, consoleLive: true };
    expect(livePlaces(app)(bot)).toEqual({ channel: true, console: false, answerIn: 'channel' });
    expect(livePlaces(app, () => 'console')(bot)).toEqual({
      channel: false,
      console: true,
      answerIn: 'console',
    });
    expect(livePlaces(app, () => 'both')(bot)).toEqual({
      channel: true,
      console: true,
      answerIn: 'both',
    });
    expect(
      livePlaces(
        app,
        () => 'console',
      )(createBot({ id: 'docs', model: 'm', instructions: 'Read.' })),
    ).toBe(undefined);
  });
});
