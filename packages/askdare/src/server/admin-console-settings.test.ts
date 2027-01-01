import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdminStore } from '../admin/memory';
import type { AdminLiveSettingsRecord, AdminStore } from '../admin/port';
import { type Bot, createBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ModelGateway } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { memoryLiveChannel } from '../testing/memory-live-channel';
import type { ConsoleAssets } from './admin-console';
import { adminWriter } from './admin-records';
import { ACTION_ROLES, type AdminAllow, LIVE_ACTIONS } from './admin-roles';
import {
  type ChatConsoleAction,
  type ChatHandlerAdminConsoleLiveOptions,
  resolveConsoleLive,
} from './console-live';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type RequestHandler } from './handler';

// The console's API for each bot's live chat settings (ADR-0057, decisions 2 to 4): the handler
// with the memory stores and the admin console, signed in with an identity token per role.

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const CHAT_SECRET = 'c2V0dGluZ3MtY29uc29sZS10ZXN0cy1jaGF0LXNlY3JldC0xMjM';
const IDENTITY_SECRET = 'c2V0dGluZ3MtY29uc29sZS10ZXN0cy1pZGVudGl0eS0xMjM0NQ';
const ADMIN_SECRET = 'c2V0dGluZ3MtY29uc29sZS10ZXN0cy1hZG1pbi1zZWNyZXQtMTI';
/** Words that must never reach `onAction`, `onError`, a log line or the doctor report. */
const MARKED = 'marked-console-words-77';
const NAME = 'Anna Nowak';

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
const gateway: ModelGateway = {
  deleteFiles: async () => {},
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [],
  runTurn: async () => ({
    reason: 'completed',
    usage: {
      inputTokens: 1,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 1,
      reasoningTokens: 0,
    },
  }),
};

const messageFunction = vi.fn(() => 'From a function.');
const support = createBot({
  id: 'support',
  model: 'test-model',
  instructions: 'Help.',
  handoff: {
    live: { names: true, waitMinutes: 15 },
    available: () => true,
    unavailable: { message: { pl: 'Wrócimy.', en: 'Back soon.' }, form: false },
  },
});
const sales = createBot({
  id: 'sales',
  model: 'test-model',
  instructions: 'Sell.',
  handoff: { live: true },
});
const billing = createBot({
  id: 'billing',
  model: 'test-model',
  instructions: 'Bill.',
  handoff: {
    live: true,
    available: () => true,
    unavailable: { message: messageFunction, form: false },
  },
});
const docs = createBot({ id: 'docs', model: 'test-model', instructions: 'Read.' });

const ALLOW = {
  viewer: 'viewer',
  reviewer: 'reviewer',
  developer: 'developer',
  owner: 'owner',
  'support-owner': { role: 'owner', bots: ['support'] },
  'docs-owner': { role: 'owner', bots: ['docs'] },
} as const satisfies AdminAllow;

let clock: number;
let tokens: TokenService;
let store: AdminStore;
let errors: string[];
let logged: string[];
let pending: Promise<unknown>[];
let heard: ChatConsoleAction[];
let addresses = 0;

beforeEach(async () => {
  clock = Date.UTC(2026, 11, 31, 12);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  tokens = await createTokenService({ secret: CHAT_SECRET });
  store = memoryAdminStore();
  errors = [];
  logged = [];
  pending = [];
  heard = [];
  messageFunction.mockClear();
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
  readonly live?: ChatHandlerAdminConsoleLiveOptions;
  readonly store?: AdminStore;
  /** A live channel beside the console. */
  readonly channel?: boolean;
  /** Default: support, sales, billing and docs. */
  readonly bots?: readonly Bot[];
}

function makeHandler(options: Options = {}): RequestHandler {
  const onError = (error: { code: string; message: string }): void => {
    errors.push(`${error.code}: ${error.message}`);
  };
  const admin = options.store ?? store;
  const consoleLive = resolveConsoleLive(
    {
      offer: 'always',
      settings: true,
      onAction: (action: ChatConsoleAction) => void heard.push(action),
      ...options.live,
    },
    { liveChannel: options.channel === true },
  );
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots: options.bots ?? [support, sales, billing, docs],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: memoryConversations(),
    tokens: async () => tokens,
    limits: createLimits({ store: memoryStore() }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    identity: () => createIdentityVerifier({ secret: IDENTITY_SECRET, chatSecret: CHAT_SECRET }),
    waitUntil: (work) => pending.push(work),
    consoleLive,
    ...(options.channel ? { liveChannel: memoryLiveChannel() } : {}),
    admin: {
      retentionDays: 30,
      writer: adminWriter(admin, { transcripts: false, retentionDays: 30, onError }),
      console: {
        allow: ALLOW,
        secret: () => ADMIN_SECRET,
        assets: async () => consoleAssets,
      },
    },
  });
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
    body: JSON.stringify(body),
  });
}

async function settled(): Promise<void> {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0));
}

const nextIp = (): Record<string, string> => {
  addresses += 1;
  return { 'x-test-ip': `203.0.113.${addresses % 250}` };
};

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

// biome-ignore lint/suspicious/noExplicitAny: the answers' shapes are what these tests check
type Json = any;

async function signInWith(
  handler: RequestHandler,
  body: unknown,
): Promise<{ token: string; answer: Json }> {
  const response = await handler(post('/admin/api/session', body, nextIp()));
  const answer: Json = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(200);
  return { token: String(answer.token), answer };
}
const signInAs = async (handler: RequestHandler, sub: string) =>
  (
    await signInWith(handler, {
      identity: await identityToken(sub, sub === 'owner' ? NAME : undefined),
    })
  ).token;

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

const stored = async (bot = 'support'): Promise<AdminLiveSettingsRecord | undefined> =>
  (await store.liveSettings?.get([bot]))?.[0];

const saveAs = (handler: RequestHandler, token: string, body: Json) =>
  ask(handler, token, 'live-settings-save', body);

describe('who may read and save live chat settings (ADR-0057, decision 4)', () => {
  it('answers 404 to both actions without settings', async () => {
    const handler = makeHandler({ live: { settings: false } });
    const token = await signInAs(handler, 'owner');
    expect((await ask(handler, token, 'live-settings', {})).status).toBe(404);
    const save = await saveAs(handler, token, {
      bot: 'support',
      version: 0,
      changes: { names: false },
    });
    expect(save.status).toBe(404);
    expect(await stored()).toBeUndefined();
  });

  it('answers 404 to a session without a live bot in scope, and to one below live.role', async () => {
    const handler = makeHandler();
    const docsOwner = await signInAs(handler, 'docs-owner');
    expect((await ask(handler, docsOwner, 'live-settings', {})).status).toBe(404);
    expect(
      (await saveAs(handler, docsOwner, { bot: 'docs', version: 0, changes: { names: true } }))
        .status,
    ).toBe(404);
    const viewer = await signInAs(handler, 'viewer');
    expect((await ask(handler, viewer, 'live-settings', {})).status).toBe(404);
    const reviewer = await signInAs(handler, 'reviewer');
    expect((await ask(handler, reviewer, 'live-settings', {})).status).toBe(200);
  });

  it('answers 404 to a save below settings.role, and from a bot outside the scope', async () => {
    const handler = makeHandler();
    for (const sub of ['reviewer', 'developer']) {
      const token = await signInAs(handler, sub);
      const save = await saveAs(handler, token, {
        bot: 'support',
        version: 0,
        changes: { names: false },
      });
      expect(save.status, sub).toBe(404);
    }
    const scoped = await signInAs(handler, 'support-owner');
    expect(
      (await saveAs(handler, scoped, { bot: 'sales', version: 0, changes: { names: true } }))
        .status,
    ).toBe(404);
    expect(
      (await saveAs(handler, scoped, { bot: 'docs', version: 0, changes: { names: true } })).status,
    ).toBe(404);
    expect(await stored('sales')).toBeUndefined();
    expect(await stored()).toBeUndefined();
    // A lower settings.role lets a developer save.
    const lower = makeHandler({ live: { settings: { role: 'developer' } } });
    const developer = await signInAs(lower, 'developer');
    expect(
      (await saveAs(lower, developer, { bot: 'support', version: 0, changes: { names: false } }))
        .body.outcome,
    ).toBe('saved');
    expect(heard).toHaveLength(1);
  });

  it('leaves the table of roles and the live actions as they were', () => {
    expect(Object.keys(ACTION_ROLES)).not.toContain('live-settings');
    expect(LIVE_ACTIONS).toEqual([
      'live',
      'live-page',
      'live-reply',
      'live-end',
      'live-done',
      'live-attend',
      'renew',
      'live-join',
    ]);
  });

  it('says in the sign-in answer that the console keeps settings, only with the option', async () => {
    const on = await signInWith(makeHandler(), { secret: ADMIN_SECRET });
    expect(on.answer.live.settings).toBe(true);
    const off = await signInWith(makeHandler({ live: { settings: false } }), {
      secret: ADMIN_SECRET,
    });
    expect(off.answer.live).toBeDefined();
    expect(off.answer.live.settings).toBeUndefined();
  });
});

describe('live-settings: what the console reads', () => {
  it("gives each live bot in scope its version, the code's and the stored values, and who changed them", async () => {
    await store.liveSettings?.put(
      'support',
      {
        waitMinutes: { value: 5, by: 'Tom', at: clock - 60_000 },
        names: { by: 'Anna', at: clock - 30_000 },
        // This app has no live channel.
        answerIn: { value: 'channel', by: 'Tom', at: clock - 10_000 },
        mirror: { value: true, at: clock },
      },
      0,
    );
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    const { status, body } = await ask(handler, owner, 'live-settings', {});
    expect(status).toBe(200);
    expect(body.fields).toEqual([
      'enabled',
      'answerIn',
      'waitMinutes',
      'idleMinutes',
      'names',
      'message',
    ]);
    expect(body.canEdit).toBe(true);
    expect(body.bots.map((bot: Json) => bot.bot)).toEqual(['support', 'sales', 'billing']);
    const [first, second, third] = body.bots;
    expect(first).toEqual({
      bot: 'support',
      version: 1,
      fields: {
        enabled: { code: true },
        answerIn: {
          code: 'both',
          value: 'channel',
          ignored: true,
          by: 'Tom',
          at: clock - 10_000,
          allowed: ['both', 'console'],
        },
        waitMinutes: { code: 15, value: 5, ignored: false, by: 'Tom', at: clock - 60_000 },
        idleMinutes: { code: 30 },
        names: { code: true, by: 'Anna', at: clock - 30_000 },
        message: { code: { pl: 'Wrócimy.', en: 'Back soon.' } },
      },
    });
    // No message without handoff.unavailable.
    expect(second.version).toBe(0);
    expect(Object.keys(second.fields)).toEqual([
      'enabled',
      'answerIn',
      'waitMinutes',
      'idleMinutes',
      'names',
    ]);
    // A function in code is flagged, and never called.
    expect(third.fields.message).toEqual({ codeFunction: true });
    expect(messageFunction).not.toHaveBeenCalled();

    const reviewer = await signInAs(handler, 'reviewer');
    expect((await ask(handler, reviewer, 'live-settings', {})).body.canEdit).toBe(false);
    const scoped = await signInAs(handler, 'support-owner');
    expect(
      (await ask(handler, scoped, 'live-settings', {})).body.bots.map((bot: Json) => bot.bot),
    ).toEqual(['support']);
  });

  it('reads the store itself, not the last values of the instance', async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    expect((await ask(handler, owner, 'live-settings', {})).body.bots[0].version).toBe(0);
    // Another instance saves: no 30 seconds to wait for the read.
    await store.liveSettings?.put('support', { names: { value: false, at: clock } }, 0);
    const read = await ask(handler, owner, 'live-settings', {});
    expect(read.body.bots[0].version).toBe(1);
    expect(read.body.bots[0].fields.names.value).toBe(false);
  });

  it('reads more than 100 live bots in calls of at most 100, for the console and doctor', async () => {
    const many = Array.from({ length: 150 }, (_, n) =>
      createBot({
        id: `bot-${n}`,
        model: 'test-model',
        instructions: 'Help.',
        handoff: { live: true },
      }),
    );
    const base = memoryAdminStore();
    const settings = base.liveSettings;
    if (!settings) throw new Error('no settings');
    const asked: number[] = [];
    // The memory store refuses more than 100 bots, as every store does.
    const counted: AdminStore = {
      ...base,
      liveSettings: {
        ...settings,
        get: (bots, signal) => {
          asked.push(bots.length);
          return settings.get(bots, signal);
        },
      },
    };
    await settings.put('bot-120', { waitMinutes: { value: 5, at: clock } }, 0);
    const handler = makeHandler({ bots: many, store: counted });
    const secret = (await signInWith(handler, { secret: ADMIN_SECRET })).token;
    asked.length = 0;
    const read = await ask(handler, secret, 'live-settings', {});
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.bots).toHaveLength(150);
    expect(read.body.bots[120]).toMatchObject({ bot: 'bot-120', version: 1 });
    expect(read.body.bots[120].fields.waitMinutes.value).toBe(5);
    expect(asked).toEqual([100, 50]);
    const saved = await saveAs(handler, secret, {
      bot: 'bot-149',
      version: 0,
      changes: { names: true },
    });
    expect(saved.body.outcome).toBe('saved');
    asked.length = 0;
    const report = await ask(handler, secret, 'doctor', {});
    expect(report.status).toBe(200);
    expect(asked).toEqual([100, 50]);
    const checksOf = (id: string) => report.body.bots.find((bot: Json) => bot.id === id).checks;
    expect(checksOf('bot-120')).toContainEqual({
      status: 'ok',
      title: 'The admin console overrides these live chat settings of the bot: waitMinutes.',
    });
    expect(checksOf('bot-149')).toContainEqual({
      status: 'ok',
      title: 'The admin console overrides these live chat settings of the bot: names.',
    });
    expect(errors).toEqual([]);
  });

  it('answers internal_error when the store fails, reported by class name', async () => {
    const base = memoryAdminStore();
    const broken: AdminStore = {
      ...base,
      liveSettings: {
        get: async () => {
          throw new RangeError(MARKED);
        },
        put: async () => {
          throw new RangeError(MARKED);
        },
      },
    };
    const handler = makeHandler({ store: broken });
    const owner = await signInAs(handler, 'owner');
    const read = await ask(handler, owner, 'live-settings', {});
    expect(read.status).toBe(500);
    expect(read.body.error.code).toBe('internal_error');
    expect(errors).toContain(
      'internal_error: The admin store could not read or save the live chat settings: RangeError.',
    );
    expect(JSON.stringify([read.body, errors, logged])).not.toContain(MARKED);
  });
});

describe('live-settings-save: what the server refuses', () => {
  it('refuses a field outside fields, an unknown field and no changes, and writes nothing', async () => {
    const handler = makeHandler({ live: { settings: { fields: ['enabled', 'waitMinutes'] } } });
    const owner = await signInAs(handler, 'owner');
    for (const changes of [
      { names: true },
      { mirror: true },
      { enabled: false, names: true },
      {},
    ]) {
      const save = await saveAs(handler, owner, { bot: 'support', version: 0, changes });
      expect(save.status, JSON.stringify(changes)).toBe(400);
      expect(save.body.error.code).toBe('invalid_input');
    }
    expect(
      (await saveAs(handler, owner, { bot: 'support', version: 0, changes: { names: true } })).body
        .error.message,
    ).toBe('names is not a live chat setting the console may change.');
    expect(await stored()).toBeUndefined();
    expect(heard).toEqual([]);
  });

  it('refuses each invalid value with its rule, never echoing it, and writes nothing', async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    const cases: readonly [string, Json, string, string?][] = [
      ['support', { waitMinutes: 0 }, 'waitMinutes must be a whole number from 1 to 120.'],
      ['support', { waitMinutes: 121 }, 'waitMinutes must be a whole number from 1 to 120.'],
      ['support', { waitMinutes: 1.5 }, 'waitMinutes must be a whole number from 1 to 120.'],
      ['support', { idleMinutes: 241 }, 'idleMinutes must be a whole number from 1 to 240.'],
      [
        'support',
        { answerIn: 'channel' },
        'answerIn must be one of the places the code sets up: both, console.',
      ],
      ['support', { enabled: 'no' }, 'enabled must be true or false.'],
      [
        'support',
        { message: `${MARKED} ${'x'.repeat(500)}` },
        'message must be at most 500 characters.',
        MARKED,
      ],
      [
        'support',
        { message: { pl: `${MARKED}\u0007` } },
        'message must be plain text with no control character but a line feed.',
        MARKED,
      ],
      ['sales', { message: MARKED }, 'message needs handoff.unavailable on the bot.', MARKED],
    ];
    for (const [bot, changes, rule, secret] of cases) {
      const save = await saveAs(handler, owner, { bot, version: 0, changes });
      expect(save.status, JSON.stringify(changes)).toBe(400);
      expect(save.body.error).toEqual({ code: 'invalid_input', message: rule });
      if (secret) expect(JSON.stringify(save.body)).not.toContain(secret);
    }
    expect(await stored()).toBeUndefined();
    expect(await stored('sales')).toBeUndefined();
    expect(heard).toEqual([]);
    expect(JSON.stringify([errors, logged])).not.toContain(MARKED);
  });

  it("refuses a body outside the schema's bounds before any field check, and writes nothing", async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    // The schema's own refusal: a field check would name the field instead.
    const refused = {
      code: 'invalid_input',
      message: 'The request was invalid.',
      key: 'error.invalid_input',
    };
    const languages = ['en', 'pl', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'sv', 'da', 'fi'];
    const more = ['nb', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'tr', 'uk', 'ja'];
    const bodies: readonly [string, Json][] = [
      // The field's check measures the trimmed text, so only the schema bounds what is stored.
      ['a message over 4,000 characters', { changes: { message: `a${' '.repeat(4_000)}` } }],
      [
        'a language over 4,000 characters',
        { changes: { message: { pl: `a${' '.repeat(4_000)}` } } },
      ],
      [
        'more than 20 languages',
        {
          changes: {
            message: Object.fromEntries([...languages, ...more].map((tag) => [tag, 'Hi.'])),
          },
        },
      ],
      ['a language tag over 64 characters', { changes: { message: { ['x'.repeat(65)]: 'Hi.' } } }],
      ['a value of another type', { changes: { names: [true] } }],
      [
        'more than 16 changes',
        {
          changes: Object.fromEntries(
            Array.from({ length: 17 }, (_, n) => [`field${'abcdefghijklmnopq'[n]}`, true]),
          ),
        },
      ],
      ['a field name that is not letters', { changes: { 'wait-minutes': 5 } }],
      ['a field name over 32 letters', { changes: { [`names${'x'.repeat(28)}`]: true } }],
      ['an extra key', { changes: { names: false }, extra: true }],
      ['version -1', { version: -1, changes: { names: false } }],
      ['a fractional version', { version: 1.5, changes: { names: false } }],
      ['a version past the safe integers', { version: 2 ** 53, changes: { names: false } }],
      ['a bot over 64 characters', { bot: 'b'.repeat(65), changes: { names: false } }],
    ];
    for (const [name, body] of bodies) {
      const save = await saveAs(handler, owner, { bot: 'support', version: 0, ...body });
      expect(save.status, name).toBe(400);
      expect(save.body.error, name).toEqual(refused);
    }
    // The read takes an empty body, and nothing else.
    const read = await ask(handler, owner, 'live-settings', { bot: 'support' });
    expect(read.status).toBe(400);
    expect(read.body.error).toEqual(refused);
    expect(await stored()).toBeUndefined();
    expect(heard).toEqual([]);
  });

  it('answers a stale version with a conflict and the settings as they are now', async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    await store.liveSettings?.put(
      'support',
      { waitMinutes: { value: 20, by: 'Tom', at: clock } },
      0,
    );
    const save = await saveAs(handler, owner, {
      bot: 'support',
      version: 0,
      changes: { waitMinutes: 5 },
    });
    expect(save.status).toBe(200);
    expect(save.body.outcome).toBe('conflict');
    expect(save.body.settings.version).toBe(1);
    expect(save.body.settings.fields.waitMinutes).toEqual({
      code: 15,
      value: 20,
      ignored: false,
      by: 'Tom',
      at: clock,
    });
    expect((await stored())?.fields['waitMinutes']?.value).toBe(20);
    expect(heard).toEqual([]);
  });

  it('saves one of two saves at once over the same version, and answers the other a conflict', async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    const [a, b] = await Promise.all([
      saveAs(handler, owner, { bot: 'support', version: 0, changes: { waitMinutes: 5 } }),
      saveAs(handler, owner, { bot: 'support', version: 0, changes: { waitMinutes: 50 } }),
    ]);
    expect([a.body.outcome, b.body.outcome].sort()).toEqual(['conflict', 'saved']);
    const winner = a.body.outcome === 'saved' ? 5 : 50;
    expect((await stored())?.fields['waitMinutes']?.value).toBe(winner);
    expect(heard).toHaveLength(1);
  });

  it('saves with who and when, resets with null, and keeps every other stored field', async () => {
    await store.liveSettings?.put(
      'support',
      {
        names: { value: false, by: 'Tom', at: clock - 60_000 },
        idleMinutes: { value: 20, by: 'Tom', at: clock - 60_000 },
        mirror: { value: 'from a newer version', at: clock - 60_000 },
      },
      0,
    );
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    const save = await saveAs(handler, owner, {
      bot: 'support',
      version: 1,
      changes: { names: null, waitMinutes: 7 },
    });
    expect(save.body.outcome).toBe('saved');
    expect(save.body.settings.version).toBe(2);
    expect(save.body.settings.fields.names).toEqual({ code: true, by: NAME, at: clock });
    expect(await stored()).toEqual({
      bot: 'support',
      version: 2,
      fields: {
        names: { by: NAME, at: clock },
        idleMinutes: { value: 20, by: 'Tom', at: clock - 60_000 },
        mirror: { value: 'from a newer version', at: clock - 60_000 },
        waitMinutes: { value: 7, by: NAME, at: clock },
      },
    });
    // With ADMIN_SECRET there is no name.
    const secret = (await signInWith(handler, { secret: ADMIN_SECRET })).token;
    await saveAs(handler, secret, { bot: 'support', version: 2, changes: { enabled: false } });
    expect((await stored())?.fields['enabled']).toEqual({ value: false, at: clock });
  });
});

describe('onAction, onError and doctor see names, never values', () => {
  it('tells onAction who saved which fields of which bot, and nothing for a refused save', async () => {
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    await saveAs(handler, owner, { bot: 'support', version: 0, changes: { message: MARKED } });
    await saveAs(handler, owner, { bot: 'support', version: 0, changes: { waitMinutes: 0 } });
    await saveAs(handler, owner, { bot: 'support', version: 1, changes: { names: null } });
    await settled();
    expect(heard).toEqual([
      { action: 'settings', subject: 'owner', bot: 'support', fields: ['message'], at: clock },
      { action: 'settings', subject: 'owner', bot: 'support', fields: ['names'], at: clock },
    ]);
    const secret = (await signInWith(handler, { secret: ADMIN_SECRET })).token;
    await saveAs(handler, secret, { bot: 'sales', version: 0, changes: { enabled: false } });
    expect(heard.at(-1)).toEqual({
      action: 'settings',
      bot: 'sales',
      fields: ['enabled'],
      at: clock,
    });
    expect(JSON.stringify(heard)).not.toContain(MARKED);
  });

  it('tells onError the bot and the field of a stored value that no longer passes, once per read', async () => {
    await store.liveSettings?.put(
      'support',
      {
        answerIn: { value: 'channel', at: clock },
        message: { value: `${MARKED}\u0007`, at: clock },
        names: { value: false, at: clock },
        mirror: { value: MARKED, at: clock },
      },
      0,
    );
    // `names` is outside fields: ignored without a word.
    const handler = makeHandler({ live: { settings: { fields: ['answerIn', 'message'] } } });
    const owner = await signInAs(handler, 'owner');
    const view = await ask(handler, owner, 'live-settings', {});
    expect(view.body.bots[0].fields.answerIn.ignored).toBe(true);
    expect(view.body.bots[0].fields.message.ignored).toBe(true);
    const settingErrors = () => errors.filter((line) => line.includes('no longer passes'));
    expect(settingErrors()).toEqual([
      `internal_error: The live chat setting "answerIn" of bot "support" that the admin console saved no longer passes its check, so the code's value applies.`,
      `internal_error: The live chat setting "message" of bot "support" that the admin console saved no longer passes its check, so the code's value applies.`,
    ]);
    // No other read within 30 seconds, so nothing more.
    await ask(handler, owner, 'live-settings', {});
    expect(settingErrors()).toHaveLength(2);
    clock += 30_000;
    await ask(handler, owner, 'live-settings', {});
    expect(settingErrors()).toHaveLength(4);
    expect(JSON.stringify([errors, logged, heard])).not.toContain(MARKED);
  });

  it('names the fields the console overrides in doctor, and warns of one that no longer passes', async () => {
    await store.liveSettings?.put(
      'support',
      {
        waitMinutes: { value: 5, at: clock },
        names: { value: false, at: clock },
        answerIn: { value: 'channel', at: clock },
        message: { value: MARKED, at: clock },
      },
      0,
    );
    const handler = makeHandler();
    const owner = await signInAs(handler, 'owner');
    const report = await ask(handler, owner, 'doctor', {});
    expect(report.status).toBe(200);
    const checksOf = (id: string) => report.body.bots.find((bot: Json) => bot.id === id).checks;
    expect(checksOf('support')).toContainEqual({
      status: 'ok',
      title:
        'The admin console overrides these live chat settings of the bot: waitMinutes, names, message.',
    });
    expect(checksOf('support')).toContainEqual({
      status: 'warn',
      title: `The live chat setting "answerIn" that the admin console saved for the bot no longer passes its check, so the code's value applies.`,
      fix: 'Save a new value for "answerIn" in the admin console, or use the code\'s value there.',
    });
    expect(checksOf('sales')).toContainEqual({
      status: 'ok',
      title: "The admin console overrides none of the bot's live chat settings.",
    });
    expect(JSON.stringify(checksOf('docs'))).not.toContain('overrides');
    expect(JSON.stringify([report.body, errors, logged])).not.toContain(MARKED);
  });

  it("uses the stored place in doctor's title", async () => {
    await store.liveSettings?.put('support', { answerIn: { value: 'console', at: clock } }, 0);
    const handler = makeHandler({ channel: true });
    const owner = await signInAs(handler, 'owner');
    const report = await ask(handler, owner, 'doctor', {});
    const titlesOf = (id: string) =>
      report.body.bots.find((bot: Json) => bot.id === id).checks.map((check: Json) => check.title);
    expect(titlesOf('support')).toContain(
      `Live chat is on, answered from the admin console only: the setting "answerIn" saved in the admin console is 'console', so nothing reaches the live channel "memory".`,
    );
    expect(titlesOf('sales')).toContain(
      'Live chat is on, answered through the live channel "memory" and the admin console.',
    );
  });

  it("warns in doctor with the error's class name when the store can't be read", async () => {
    const base = memoryAdminStore();
    const broken: AdminStore = {
      ...base,
      liveSettings: {
        get: async () => {
          throw new TypeError(MARKED);
        },
        put: async () => ({ written: false, record: undefined }),
      },
    };
    const handler = makeHandler({ store: broken });
    const owner = await signInAs(handler, 'owner');
    const report = await ask(handler, owner, 'doctor', {});
    const checks = report.body.bots.find((bot: Json) => bot.id === 'support').checks;
    expect(checks).toContainEqual({
      status: 'warn',
      title:
        "The admin store could not read the live chat settings of the console (TypeError), so the bots follow the values read before, or the code's.",
      fix: 'Check the admin store, and that its schema is up to date.',
    });
    expect(JSON.stringify([report.body, errors, logged])).not.toContain(MARKED);
  });
});
