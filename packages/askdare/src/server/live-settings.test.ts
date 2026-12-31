import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveSettings, AdminLiveSettingsRecord, AdminStore } from '../admin/port';
import { type Bot, type BotDefinition, createBot, type HandoffConfig } from '../bot/define-bot';
import { storedLiveNote } from '../conversations/handoff-notes';
import { newItemId, visitorItem } from '../conversations/items';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { AskdareError } from '../errors';
import { defineForm } from '../forms/define-form';
import type { ModelGateway } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore, type RateLimitStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createTokenService, type TokenService } from '../security/tokens';
import { type MemoryLiveChannel, memoryLiveChannel } from '../testing/memory-live-channel';
import { adminWriter } from './admin-records';
import { AVAILABILITY_TIMEOUT_MS } from './availability';
import {
  type ChatConsoleAction,
  type ChatHandlerAdminConsoleLiveOptions,
  type PlaceSetup,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';
import {
  codeLiveSettings,
  createLiveSettings,
  LIVE_SETTINGS_FRESH_MS,
  overlayLiveSettings,
} from './live-settings';

// Each bot's live chat settings kept by the console (ADR-0057, decisions 2 to 4): the overlay on
// the code's values, its 30-second read, and each field in effect on another instance, which is a
// second handler over the same stores.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const INBOUND = `${BASE}/handoff/memory`;
const ADMIN_SECRET = 'bGl2ZS1zZXR0aW5ncy1hZG1pbi1zZWNyZXQtMTIzNDU2Nzg5';
const COLLEAGUE = 'Tom Nowak';
/** Words the console saves: they must never reach a log line or an error report. */
const CONSOLE_WORDS = 'console-private-words-31';
const SECOND = 1_000;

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

const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async (request) => {
    await request.conversations.append(request.conversationId, [
      visitorItem(request),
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

const contact = defineForm({
  name: 'contact',
  model: false,
  title: 'Contact',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
});

let clock: number;
let tokens: TokenService;
let conversations: ConversationStore;
let store: AdminStore;
let limitsStore: RateLimitStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let heard: ChatConsoleAction[];
let leads: number;
let addresses = 0;
let events = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 31, 10);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: 'bGl2ZS1zZXR0aW5ncy10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg' });
  conversations = memoryConversations();
  store = memoryAdminStore();
  limitsStore = memoryStore();
  errors = [];
  logged = [];
  pending = [];
  heard = [];
  leads = 0;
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
  readonly channel?: MemoryLiveChannel | undefined;
  readonly live?: ChatHandlerAdminConsoleLiveOptions;
  readonly store?: AdminStore;
  readonly onLead?: boolean;
}

function makeHandler(bots: readonly Bot[], setup: Setup = {}): RequestHandler {
  const onError = (error: { code: string; message: string }): void => {
    errors.push(`${error.code}: ${error.message}`);
  };
  const consoleLive = resolveConsoleLive(
    {
      offer: 'always',
      settings: true,
      onAction: (action: ChatConsoleAction) => void heard.push(action),
      ...setup.live,
    },
    { liveChannel: setup.channel !== undefined },
  );
  const admin = setup.store ?? store;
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
    onError,
    liveChannel: setup.channel,
    consoleLive,
    ...(setup.onLead
      ? {
          onLead: async () => {
            leads += 1;
          },
        }
      : {}),
    waitUntil: (work) => pending.push(work),
    admin: {
      retentionDays: 30,
      writer: adminWriter(admin, { transcripts: false, retentionDays: 30, onError }),
      console: {
        secret: () => ADMIN_SECRET,
        assets: async () => {
          throw new Error('The console page is not served in these tests.');
        },
      },
    },
  });
}

const define = (
  handoff: Partial<HandoffConfig> & Record<string, unknown>,
  more: Partial<BotDefinition> = {},
): Bot =>
  createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: handoff as BotDefinition['handoff'],
    ...more,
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

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

const nextIp = (): Record<string, string> => {
  addresses += 1;
  return { 'x-test-ip': `198.51.100.${addresses % 250}` };
};

interface Visitor {
  readonly auth: Record<string, string>;
  readonly resumeToken: string;
  readonly conversationId: string;
}

/** A visitor's first turn: a turn always succeeds, whatever the settings' store does. */
async function converse(handler: RequestHandler): Promise<Visitor> {
  const ip = nextIp();
  const session = (await (await handler(post('/session', { botId: 'support' }, ip))).json()) as {
    accessToken: string;
  };
  const auth = { authorization: `Bearer ${session.accessToken}`, ...ip };
  const text = await (
    await handler(post('/messages', { botId: 'support', text: 'Hi' }, auth))
  ).text();
  const created = new SseParser()
    .push(text)
    .flatMap((raw): ProtocolEvent[] => {
      const result = decodeEvent(raw);
      return result.ok ? [result.event] : [];
    })
    .find((event) => event.type === 'conversation.created');
  if (created?.type !== 'conversation.created') throw new Error(text);
  await settled();
  const grant = await tokens.verifyResume(created.resumeToken, 'support');
  return { auth, resumeToken: created.resumeToken, conversationId: grant.conversationId };
}

// biome-ignore lint/suspicious/noExplicitAny: the answers' shapes are what these tests check
type Json = any;

async function press(handler: RequestHandler, visitor: Visitor): Promise<Json> {
  const response = await handler(
    post('/handoff', { botId: 'support', resumeToken: visitor.resumeToken }, visitor.auth),
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  await settled();
  return body;
}

async function submit(handler: RequestHandler, visitor: Visitor, handle: string): Promise<Json> {
  const response = await handler(
    post(
      '/forms',
      {
        botId: 'support',
        resumeToken: visitor.resumeToken,
        form: handle,
        values: { email: 'visitor@example.com' },
      },
      visitor.auth,
    ),
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  await settled();
  return body;
}

async function live(handler: RequestHandler, visitor: Visitor, text?: string): Promise<Json> {
  const response = await handler(
    post(
      '/live',
      { botId: 'support', resumeToken: visitor.resumeToken, ...(text ? { text } : {}) },
      visitor.auth,
    ),
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  await settled();
  return body;
}

async function signIn(handler: RequestHandler): Promise<string> {
  const response = await handler(post('/admin/api/session', { secret: ADMIN_SECRET }, nextIp()));
  const answer = (await response.json()) as { token?: string };
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return String(answer.token);
}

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
  await settled();
  return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
}

/** Saves through the console of `handler`, over the version it reads first. */
async function save(handler: RequestHandler, changes: Record<string, unknown>): Promise<Json> {
  const token = await signIn(handler);
  const read = await ask(handler, token, 'live-settings', {});
  expect(read.status).toBe(200);
  const version = read.body.bots[0].version;
  const saved = await ask(handler, token, 'live-settings-save', {
    bot: 'support',
    version,
    changes,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect(saved.body.outcome).toBe('saved');
  return saved.body;
}

/** The newest state note of the conversation. */
async function newest(conversationId: string) {
  const { items } = await conversations.page(conversationId, { limit: 1_000 });
  for (const item of items.toReversed()) {
    const note = storedLiveNote(item);
    if (note?.kind === 'state') return note;
  }
  return undefined;
}

async function fromChannel(handler: RequestHandler, channel: MemoryLiveChannel, target: string) {
  events += 1;
  const response = await handler(
    await channel.inbound(INBOUND, [
      {
        kind: 'message',
        ref: channel.refOf(target) ?? '',
        id: `Ev-${events}`,
        text: 'Hello from the team.',
        name: COLLEAGUE,
      },
    ]),
  );
  expect(response.status).toBe(200);
  await settled();
}

const opens = (channel: MemoryLiveChannel) =>
  channel.calls.filter((call) => call.kind === 'open' && call.ref).length;

/**
 * Makes `other` read the settings now, so its next read is 30 seconds away: a request of any kind
 * but a file.
 */
async function readNow(other: RequestHandler): Promise<void> {
  await other(post('/session', { botId: 'support' }, nextIp()));
}

// ─── The overlay and its read, alone ───────────────────────────────────────────────────────────

const setupWith = (consoleLive = true, liveChannel = true): PlaceSetup => ({
  liveChannel,
  consoleLive: consoleLive ? resolveConsoleLive({ settings: true }, { liveChannel }) : undefined,
  onHandoff: undefined,
  onLead: false,
});
const unitBot = define({
  live: { waitMinutes: 10, idleMinutes: 30, names: false },
  available: () => true,
  unavailable: { message: 'Code words.' },
});
const ALL = ['enabled', 'answerIn', 'waitMinutes', 'idleMinutes', 'names', 'message'] as const;
const record = (
  fields: AdminLiveSettingsRecord['fields'],
  version = 1,
): AdminLiveSettingsRecord => ({
  bot: 'support',
  version,
  fields,
});

describe('the overlay of stored values on the code (ADR-0057)', () => {
  it("gives the code's values without a record", () => {
    expect(overlayLiveSettings(unitBot, undefined, ALL, setupWith())).toEqual(
      codeLiveSettings(unitBot),
    );
    expect(codeLiveSettings(unitBot)).toEqual({
      enabled: true,
      answerIn: 'both',
      waitMinutes: 10,
      idleMinutes: 30,
      names: false,
      message: 'Code words.',
    });
  });

  it('applies each valid stored value, and a message through normalizeFormText', () => {
    const stored = record({
      enabled: { value: false, at: 1 },
      answerIn: { value: 'console', at: 1 },
      waitMinutes: { value: 2, at: 1 },
      idleMinutes: { value: 240, at: 1 },
      names: { value: true, at: 1 },
      message: { value: { 'PL-pl': '  Wrócimy.  ', en: 'Back soon.' }, at: 1 },
    });
    expect(overlayLiveSettings(unitBot, stored, ALL, setupWith())).toEqual({
      enabled: false,
      answerIn: 'console',
      waitMinutes: 2,
      idleMinutes: 240,
      names: true,
      message: { 'pl-PL': 'Wrócimy.', en: 'Back soon.' },
    });
  });

  it('ignores per field a value that fails its check, and tells onError the bot and the field only', () => {
    const invalid: string[] = [];
    const stored = record({
      // No live channel in this app.
      answerIn: { value: 'channel', at: 1 },
      waitMinutes: { value: 121, at: 1 },
      idleMinutes: { value: 1.5, at: 1 },
      enabled: { value: 'no', at: 1 },
      message: { value: `${CONSOLE_WORDS}\u0007`, at: 1 },
      names: { value: true, at: 1 },
    });
    const effective = overlayLiveSettings(unitBot, stored, ALL, setupWith(true, false), (field) =>
      invalid.push(field),
    );
    expect(effective).toEqual({ ...codeLiveSettings(unitBot), names: true });
    expect(invalid).toEqual(['enabled', 'answerIn', 'waitMinutes', 'idleMinutes', 'message']);
  });

  it('ignores silently an unknown field, a field outside fields and a reset field', () => {
    const invalid: string[] = [];
    const stored = record({
      mirror: { value: true, at: 1 },
      waitMinutes: { value: 999, at: 1 },
      idleMinutes: { value: 5, at: 1 },
      names: { by: 'Anna', at: 1 },
    });
    const effective = overlayLiveSettings(
      unitBot,
      stored,
      ['idleMinutes', 'names'],
      setupWith(),
      (field) => invalid.push(field),
    );
    expect(effective).toEqual({ ...codeLiveSettings(unitBot), idleMinutes: 5 });
    expect(invalid).toEqual([]);
  });

  it('takes a message only for a bot with handoff.unavailable', () => {
    const plain = define({ live: true });
    const invalid: string[] = [];
    const stored = record({ message: { value: 'Words.', at: 1 } });
    expect(overlayLiveSettings(plain, stored, ALL, setupWith(), (f) => invalid.push(f))).toEqual(
      codeLiveSettings(plain),
    );
    expect(invalid).toEqual(['message']);
  });
});

describe('createLiveSettings, its read every 30 seconds', () => {
  const spyStore = (get: AdminLiveSettings['get']) => {
    const calls: (readonly string[])[] = [];
    const live: AdminLiveSettings = {
      get: (bots, signal) => {
        calls.push(bots);
        return get(bots, signal);
      },
      put: async () => {
        throw new Error('not in these tests');
      },
    };
    return { live, calls };
  };
  const options = { role: 'owner', fields: ALL } as const;

  it('reads at most once per 30 seconds, and callers at the same time share one read', async () => {
    let time = 0;
    const { live, calls } = spyStore(async () => [record({ names: { value: true, at: 1 } })]);
    const settings = createLiveSettings({
      bots: [unitBot],
      store: live,
      options,
      setup: setupWith(),
      onError: () => {},
      now: () => time,
    });
    expect(settings.of(unitBot).names).toBe(false);
    await Promise.all([settings.refresh(), settings.refresh(), settings.refresh()]);
    expect(calls).toEqual([['support']]);
    expect(settings.of(unitBot).names).toBe(true);
    time = LIVE_SETTINGS_FRESH_MS - 1;
    await settings.refresh();
    expect(calls).toHaveLength(1);
    time = LIVE_SETTINGS_FRESH_MS;
    await settings.refresh();
    expect(calls).toHaveLength(2);
  });

  it('reads the bots with live chat only, in chunks of 100', async () => {
    const bots = Array.from({ length: 150 }, (_, n) =>
      createBot({ id: `bot-${n}`, model: 'm', instructions: 'Help.', handoff: { live: true } }),
    );
    const { live, calls } = spyStore(async () => []);
    const settings = createLiveSettings({
      bots: [...bots, createBot({ id: 'plain', model: 'm', instructions: 'Help.' })],
      store: live,
      options,
      setup: setupWith(),
      onError: () => {},
    });
    await settings.refresh();
    expect(calls.map((chunk) => chunk.length)).toEqual([100, 50]);
    expect(calls.flat()).not.toContain('plain');
  });

  it('keeps the last values when the store rejects, and counts the failed read', async () => {
    let time = 0;
    let fail = false;
    const heardErrors: string[] = [];
    const { live, calls } = spyStore(async () => {
      if (fail) throw new RangeError(CONSOLE_WORDS);
      return [record({ waitMinutes: { value: 3, at: 1 } })];
    });
    const settings = createLiveSettings({
      bots: [unitBot],
      store: live,
      options,
      setup: setupWith(),
      onError: (error) => heardErrors.push(error.message),
      now: () => time,
    });
    await settings.refresh();
    fail = true;
    time = LIVE_SETTINGS_FRESH_MS;
    await expect(settings.refresh()).resolves.toBeUndefined();
    expect(settings.of(unitBot).waitMinutes).toBe(3);
    expect(heardErrors).toEqual([
      'The admin store could not read the live chat settings: RangeError.',
    ]);
    // The failed read counts: no other read for 30 seconds.
    time = LIVE_SETTINGS_FRESH_MS * 2 - 1;
    await settings.refresh();
    expect(calls).toHaveLength(2);
  });

  it("gives the code's values when the first read fails", async () => {
    const { live } = spyStore(async () => {
      throw new TypeError('down');
    });
    const settings = createLiveSettings({
      bots: [unitBot],
      store: live,
      options,
      setup: setupWith(),
      onError: () => {},
    });
    await settings.refresh();
    expect(settings.of(unitBot)).toEqual(codeLiveSettings(unitBot));
  });

  it('waits at most two seconds for a store that hangs, aborts its read, and keeps the values', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let time = 0;
    let hang = false;
    let signalOfRead: AbortSignal | undefined;
    const heardErrors: string[] = [];
    const { live } = spyStore((_bots, signal) => {
      signalOfRead = signal;
      return hang
        ? new Promise(() => {})
        : Promise.resolve([record({ idleMinutes: { value: 7, at: 1 } })]);
    });
    const settings = createLiveSettings({
      bots: [unitBot],
      store: live,
      options,
      setup: setupWith(),
      onError: (error) => heardErrors.push(error.message),
      now: () => time,
    });
    await settings.refresh();
    hang = true;
    time = LIVE_SETTINGS_FRESH_MS;
    let done = false;
    const refreshed = settings.refresh().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(AVAILABILITY_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await refreshed;
    expect(signalOfRead?.aborted).toBe(true);
    expect(settings.of(unitBot).idleMinutes).toBe(7);
    expect(heardErrors).toEqual([
      'The admin store could not read the live chat settings: HandoffTimeoutError.',
    ]);
  });

  it('never reads without settings, or without a store', async () => {
    const { live, calls } = spyStore(async () => []);
    for (const config of [
      { store: live, options: undefined },
      { store: undefined, options },
    ]) {
      const settings = createLiveSettings({
        bots: [unitBot],
        ...config,
        setup: setupWith(),
        onError: () => {},
      });
      await settings.refresh();
      settings.apply(record({ names: { value: true, at: 1 } }));
      expect(settings.of(unitBot)).toEqual(codeLiveSettings(unitBot));
    }
    expect(calls).toEqual([]);
  });

  it('applies a saved record at once, and an older read never replaces it', async () => {
    const { live, calls } = spyStore(async () => [record({ names: { value: false, at: 1 } }, 1)]);
    const settings = createLiveSettings({
      bots: [unitBot],
      store: live,
      options,
      setup: setupWith(),
      onError: () => {},
    });
    settings.apply(record({ names: { value: true, at: 2 } }, 2));
    expect(settings.of(unitBot).names).toBe(true);
    expect(calls).toEqual([]);
    await settings.refresh();
    expect(calls).toHaveLength(1);
    expect(settings.of(unitBot).names).toBe(true);
  });
});

// ─── Each field, on another instance within 30 seconds ─────────────────────────────────────────

describe('a saved value on another instance (ADR-0057, decision 2)', () => {
  it('enabled: false ends a press as nobody available, keeps a form shown before as a message, and lets an open chat go on', async () => {
    const channel = memoryLiveChannel();
    const available = vi.fn(() => true);
    // The channel answers this bot, so the form isn't asked about availability again by default.
    const bot = define(
      { live: { answerIn: 'channel' }, form: 'contact', available },
      { forms: [contact] },
    );
    const other = makeHandler([bot], { channel, onLead: true });
    const open = await converse(other);
    const requested = await press(other, open);
    expect(requested.form.purpose).toBe('handoff');
    expect((await submit(other, open, requested.form.handle)).handoff).toBe('waiting');
    const shown = await converse(other);
    const form = (await press(other, shown)).form;
    expect(form.purpose).toBe('handoff');
    await readNow(other);
    const read = clock;

    clock = read + SECOND;
    const saver = makeHandler([bot], { channel, onLead: true });
    await save(saver, { enabled: false });
    // The saving instance applies it at once.
    const calls = available.mock.calls.length;
    expect((await press(saver, await converse(saver))).form.purpose).toBe('message');
    expect(available.mock.calls.length).toBe(calls);

    clock = read + 29 * SECOND;
    expect((await press(other, await converse(other))).form.purpose).toBe('handoff');
    const before = available.mock.calls.length;
    expect(before).toBeGreaterThan(calls);

    clock = read + 30 * SECOND;
    const late = await converse(other);
    expect((await press(other, late)).form.purpose).toBe('message');
    expect(available.mock.calls.length).toBe(before);
    const opened = opens(channel);
    expect(await submit(other, shown, form.handle)).toEqual({ state: 'sent', handoff: 'saved' });
    expect(opens(channel)).toBe(opened);
    expect(leads).toBe(1);
    // The chat that opened before goes on.
    expect((await live(other, open, 'Still there?')).state).toBe('waiting');
  });

  it("answerIn: 'console' opens a console chat with no channel call, and 'channel' keeps a chat off the list", async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: true });
    const other = makeHandler([bot], { channel });
    const before = await converse(other);
    expect((await press(other, before)).state).toBe('waiting');
    const inThread = (await newest(before.conversationId))?.target ?? '';
    expect(inThread.startsWith('console:')).toBe(false);
    await readNow(other);
    let read = clock;

    clock = read + SECOND;
    const saver = makeHandler([bot], { channel });
    await save(saver, { answerIn: 'console' });
    clock = read + 29 * SECOND;
    const early = await converse(other);
    await press(other, early);
    expect((await newest(early.conversationId))?.target?.startsWith('console:')).toBe(false);

    clock = read + 30 * SECOND;
    const opened = opens(channel);
    const inConsole = await converse(other);
    expect((await press(other, inConsole)).state).toBe('waiting');
    expect((await newest(inConsole.conversationId))?.target).toMatch(/^console:[0-9a-f]{32}$/);
    expect(opens(channel)).toBe(opened);
    // The chat that opened before keeps its thread.
    expect((await newest(before.conversationId))?.target).toBe(inThread);

    read = clock;
    clock = read + SECOND;
    await save(saver, { answerIn: 'channel' });
    clock = read + 29 * SECOND;
    const stillInConsole = await converse(other);
    await press(other, stillInConsole);
    expect((await newest(stillInConsole.conversationId))?.target).toMatch(/^console:/);
    clock = read + 30 * SECOND;
    const inChannel = await converse(other);
    expect((await press(other, inChannel)).state).toBe('waiting');
    expect(opens(channel)).toBe(opened + 1);
    const listed = (await store.liveChats?.list({ limit: 100 })) ?? [];
    expect(listed.map((entry) => entry.conversationId)).not.toContain(inChannel.conversationId);
    expect(listed.map((entry) => entry.conversationId)).toContain(inConsole.conversationId);
  });

  it('waitMinutes: an open waiting chat turns missed by the new value', async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: { waitMinutes: 10 } });
    const other = makeHandler([bot], { channel });
    const visitor = await converse(other);
    await press(other, visitor);
    clock += 70 * SECOND;
    await readNow(other);
    const read = clock;
    clock = read + SECOND;
    await save(makeHandler([bot], { channel }), { waitMinutes: 1 });

    clock = read + 29 * SECOND;
    expect((await live(other, visitor)).state).toBe('waiting');
    clock = read + 30 * SECOND;
    expect((await live(other, visitor)).state).toBe('missed');
  });

  it('idleMinutes: an open live chat ends by the new value', async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: { idleMinutes: 30 } });
    const other = makeHandler([bot], { channel });
    const visitor = await converse(other);
    await press(other, visitor);
    await fromChannel(other, channel, (await newest(visitor.conversationId))?.target ?? '');
    expect((await live(other, visitor)).state).toBe('live');
    clock += 70 * SECOND;
    await readNow(other);
    const read = clock;
    clock = read + SECOND;
    await save(makeHandler([bot], { channel }), { idleMinutes: 1 });

    clock = read + 29 * SECOND;
    expect((await live(other, visitor)).state).toBe('live');
    clock = read + 30 * SECOND;
    expect((await live(other, visitor)).state).toBe('ended');
  });

  it("names: the colleague's name is hidden in POST /live by the new value", async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: { names: true } });
    const other = makeHandler([bot], { channel });
    const visitor = await converse(other);
    await press(other, visitor);
    await fromChannel(other, channel, (await newest(visitor.conversationId))?.target ?? '');
    const named = (body: Json) => body.messages.some((message: Json) => message.name === COLLEAGUE);
    expect(named(await live(other, visitor))).toBe(true);
    await readNow(other);
    const read = clock;
    clock = read + SECOND;
    await save(makeHandler([bot], { channel }), { names: false });

    clock = read + 29 * SECOND;
    expect(named(await live(other, visitor))).toBe(true);
    clock = read + 30 * SECOND;
    expect(named(await live(other, visitor))).toBe(false);
  });

  it('names: POST /history and the embed page follow the new value', async () => {
    const pictures = 'https://avatars.example.com';
    const channel = memoryLiveChannel({ avatarOrigins: [pictures] });
    const bot = define({ live: { names: true } });
    const handler = makeHandler([bot], { channel });
    const visitor = await converse(handler);
    await press(handler, visitor);
    const target = (await newest(visitor.conversationId))?.target ?? '';
    await fromChannel(handler, channel, target);
    const names = async (): Promise<unknown[]> => {
      const body = { botId: 'support', resumeToken: visitor.resumeToken };
      const page = (await (await handler(post('/history', body, visitor.auth))).json()) as Json;
      return page.messages
        .filter((message: Json) => message.author === 'person')
        .map((message: Json) => message.name);
    };
    const policy = async (): Promise<string> => {
      const page = await handler(new Request(`${BASE}/embed/support`));
      return page.headers.get('content-security-policy') ?? '';
    };
    expect(await names()).toEqual([COLLEAGUE]);
    expect(await policy()).toContain(pictures);

    await save(handler, { names: false });
    expect(await names()).toEqual([undefined]);
    expect(await policy()).not.toContain(pictures);
  });

  it("waitMinutes: the console's list marks an overdue chat missed by the new value", async () => {
    const channel = memoryLiveChannel();
    const handler = makeHandler([define({ live: { waitMinutes: 10 } })], { channel });
    const visitor = await converse(handler);
    await press(handler, visitor);
    const states = async (): Promise<string[]> =>
      (await ask(handler, await signIn(handler), 'live', {})).body.chats.map(
        (chat: Json) => chat.state,
      );
    clock += 2 * 60 * SECOND;
    expect(await states()).toEqual(['waiting']);
    await save(handler, { waitMinutes: 1 });
    expect(await states()).toEqual(['missed']);
  });

  it('message: the words of the offer after a missed chat', async () => {
    const bot = define({
      live: { waitMinutes: 1 },
      available: () => true,
      unavailable: { message: 'Code words.', form: false, afterMissed: true },
    });
    const handler = makeHandler([bot], { channel: memoryLiveChannel() });
    const visitor = await converse(handler);
    await press(handler, visitor);
    await save(handler, { message: CONSOLE_WORDS });
    clock += 61 * SECOND;
    expect((await live(handler, visitor)).state).toBe('missed');
    const { items } = await conversations.page(visitor.conversationId, { limit: 100 });
    expect(JSON.stringify(items)).toContain(CONSOLE_WORDS);
    expect(JSON.stringify(items)).not.toContain('Code words.');
  });

  it('message: the words of the handoff answer and its note', async () => {
    const channel = memoryLiveChannel();
    const bot = define({
      live: true,
      available: () => false,
      unavailable: { message: 'Code words.', form: false },
    });
    const other = makeHandler([bot], { channel });
    expect((await press(other, await converse(other))).message).toBe('Code words.');
    await readNow(other);
    const read = clock;
    clock = read + SECOND;
    const saver = makeHandler([bot], { channel });
    await save(saver, { message: { pl: CONSOLE_WORDS, en: CONSOLE_WORDS } });
    expect((await press(saver, await converse(saver))).message).toBe(CONSOLE_WORDS);

    clock = read + 29 * SECOND;
    expect((await press(other, await converse(other))).message).toBe('Code words.');
    clock = read + 30 * SECOND;
    const visitor = await converse(other);
    const answer = await press(other, visitor);
    expect(answer).toEqual({ state: 'unavailable', message: CONSOLE_WORDS });
    const { items } = await conversations.page(visitor.conversationId, { limit: 100 });
    expect(JSON.stringify(items)).toContain(CONSOLE_WORDS);
    for (const line of [...logged, ...errors]) expect(line).not.toContain(CONSOLE_WORDS);
    expect(JSON.stringify(heard)).not.toContain(CONSOLE_WORDS);
  });
});

// ─── When the store can't answer, and without the option ───────────────────────────────────────

describe('a store that is down (ADR-0057, decision 3)', () => {
  const failing = (get: AdminLiveSettings['get']): AdminStore => {
    const base = memoryAdminStore();
    const settings = base.liveSettings;
    if (!settings) throw new Error('no settings');
    return { ...base, liveSettings: { ...settings, get } };
  };

  it("still serves a turn, a press and POST /live with the code's values when the store rejects", async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: { names: true } });
    const reads = vi.fn(async () => {
      throw new RangeError(CONSOLE_WORDS);
    });
    const handler = makeHandler([bot], { channel, store: failing(reads) });
    const visitor = await converse(handler);
    expect((await press(handler, visitor)).state).toBe('waiting');
    expect((await live(handler, visitor, 'Hello?')).state).toBe('waiting');
    // One read for all of them: a failed read counts toward the 30 seconds.
    expect(reads).toHaveBeenCalledTimes(1);
    expect(errors).toContain(
      'internal_error: The admin store could not read the live chat settings: RangeError.',
    );
    for (const line of [...logged, ...errors]) expect(line).not.toContain(CONSOLE_WORDS);
  });

  it("serves a turn, a press and POST /live with the code's values when the first read hangs", async () => {
    const reads = vi.fn(() => new Promise<never>(() => {}));
    const handler = makeHandler([define({ live: { names: true } })], {
      channel: memoryLiveChannel(),
      store: failing(reads),
    });
    const visitor = await converse(handler);
    expect((await press(handler, visitor)).state).toBe('waiting');
    expect((await live(handler, visitor, 'Hello?')).state).toBe('waiting');
    // Only the first request waited: the read counts toward the 30 seconds.
    expect(reads).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('keeps the values read before when the store later hangs past two seconds', async () => {
    const channel = memoryLiveChannel();
    const bot = define({ live: { names: false } });
    const healthy = memoryAdminStore();
    await healthy.liveSettings?.put('support', { names: { value: true, at: clock } }, 0);
    let hang = false;
    const store = failing((bots, signal) =>
      hang
        ? new Promise(() => {})
        : (healthy.liveSettings?.get(bots, signal) ?? Promise.resolve([])),
    );
    const handler = makeHandler([bot], { channel, store });
    const visitor = await converse(handler);
    await press(handler, visitor);
    await fromChannel(handler, channel, (await newest(visitor.conversationId))?.target ?? '');
    hang = true;
    clock += 30 * SECOND;
    const started = performance.now();
    const body = await live(handler, visitor);
    expect(performance.now() - started).toBeGreaterThanOrEqual(AVAILABILITY_TIMEOUT_MS - 50);
    expect(body.state).toBe('live');
    expect(body.messages.some((message: Json) => message.name === COLLEAGUE)).toBe(true);
    expect(errors).toContain(
      'internal_error: The admin store could not read the live chat settings: HandoffTimeoutError.',
    );
  }, 10_000);
});

describe("the widget's files", () => {
  it('never wait for the settings', async () => {
    const base = memoryAdminStore();
    const get = vi.fn(async () => [] as AdminLiveSettingsRecord[]);
    const settings = base.liveSettings;
    if (!settings) throw new Error('no settings');
    const handler = makeHandler([define({ live: true })], {
      channel: memoryLiveChannel(),
      store: { ...base, liveSettings: { ...settings, get } },
    });
    for (const path of ['/widget.js', '/assets/widget.a.js', '/theme/support.css']) {
      await handler(new Request(`${BASE}${path}`));
    }
    expect(get).not.toHaveBeenCalled();
    await readNow(handler);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('an app without admin.console.live.settings', () => {
  it('never reads the settings: not for a turn, a press, POST /live or a console poll', async () => {
    const channel = memoryLiveChannel();
    const base = memoryAdminStore();
    const get = vi.fn(async () => [] as AdminLiveSettingsRecord[]);
    const spied: AdminStore = {
      ...base,
      liveSettings: {
        get,
        put: base.liveSettings?.put ?? (async () => ({ written: false, record: undefined })),
      },
    };
    const bot = define({ live: true });
    const handler = makeHandler([bot], { channel, store: spied, live: { settings: false } });
    const visitor = await converse(handler);
    expect((await press(handler, visitor)).state).toBe('waiting');
    await live(handler, visitor, 'Hello?');
    const token = await signIn(handler);
    expect((await ask(handler, token, 'live', {})).status).toBe(200);
    expect((await ask(handler, token, 'live-settings', {})).status).toBe(404);
    clock += 60 * SECOND;
    await live(handler, visitor);
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses settings with an admin store that keeps none, naming the option and the store', () => {
    const { liveSettings: _liveSettings, ...older } = memoryAdminStore();
    expect(() => makeHandler([define({ live: true })], { store: older })).toThrow(
      'admin.console.live.settings needs an admin store with liveSettings, and the admin store "memory" has none.',
    );
    expect(() =>
      makeHandler([define({ live: true })], { store: older, live: { settings: false } }),
    ).not.toThrow();
  });
});

describe('a read the admin store refuses', () => {
  it('reports it by class name, as any failed read', async () => {
    const heardErrors: string[] = [];
    const settings = createLiveSettings({
      bots: [unitBot],
      store: {
        get: async () => {
          throw new AskdareError('invalid_input', { message: CONSOLE_WORDS });
        },
        put: async () => ({ written: false, record: undefined }),
      },
      options: { role: 'owner', fields: ALL },
      setup: setupWith(),
      onError: (error) => heardErrors.push(error.message),
    });
    await settings.refresh();
    expect(heardErrors).toEqual([
      'The admin store could not read the live chat settings: AskdareError.',
    ]);
  });
});
