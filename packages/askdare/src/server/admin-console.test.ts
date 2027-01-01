import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AdminDashboard, AdminRole } from '../admin/dashboard';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore } from '../admin/port';
import { type Bot, createBot } from '../bot/define-bot';
import { liveStateNote, personItems, visitorItems } from '../conversations/handoff-notes';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore, StoredItem } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits, type Limits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { resolveTimes } from '../times/options';
import { defineTool } from '../tools/define-tool';
import { HANDOFF, handoffOutput } from '../tools/handoff';
import {
  type AdminHandlerConfig,
  CONSOLE_HEADERS,
  type ConsoleAssets,
  consoleBotView,
} from './admin-console';
import { adminWriter } from './admin-records';
import type { EmbedAssets } from './embed-page';
import { createRequestHandler, type HandlerConfig, type RequestHandler } from './handler';
import type { ChatUsageReport } from './usage-report';

const APP = 'https://app.example.com';
const BASE = `${APP}/api/chat`;
const CHAT_SECRET = 'YWRtaW4tY29uc29sZS10ZXN0cy1zZWNyZXQtMTIzNDU2';
const IDENTITY_SECRET = 'aWRlbnRpdHktY29uc29sZS10ZXN0cy1zZWNyZXQtOTg3NjU0';
const ADMIN_SECRET = 'YWRtaW4tc2VjcmV0LWZvci10aGUtY29uc29sZS0xMjM0NTY3';

const assets: EmbedAssets = {
  loaderJs: 'console.log(`__ASKDARE_LAUNCHERS__`)',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.abc123.js',
  widgetCssFile: 'widget.def456.css',
  fontsCss: '',
  fontsCssFile: 'fonts.222.css',
  fontFiles: {},
  skinCss: '',
  skinCssFile: 'skin.333.css',
};
const consoleAssets: ConsoleAssets = {
  ADMIN_JS: 'console.log("console")',
  ADMIN_CSS: 'body{}',
  ADMIN_JS_FILE: 'console.0123456789ab.js',
  ADMIN_CSS_FILE: 'console.ba9876543210.css',
  ADMIN_CHUNKS: {
    'shared.00112233aabb.js': 'export{}',
    'common.8899aabbccdd.js': 'export{}',
    'markdown.44556677ccdd.js': 'export{}',
    'tests.0a1b2c3d4e5f.js': 'export{}',
  },
  ADMIN_PRELOAD_FILES: ['shared.00112233aabb.js', 'common.8899aabbccdd.js'],
};

const bot = createBot({
  id: 'support',
  model: 'test-model',
  instructions: 'Be brief.',
  widget: { feedback: true },
  tools: [
    defineTool({
      name: 'lookup',
      description: 'Looks up',
      input: z.object({}),
      execute: () => 1,
    }),
  ],
  onInput: async () => ({ action: 'allow' }),
});
const knowledgeBot = createBot({
  id: 'docs',
  model: 'test-model',
  instructions: 'Read.',
  knowledge: { vectorStoreId: 'vs_docs' },
});

const turns: TurnRequest[] = [];
const deletedFiles: string[] = [];
/** What the fake model does in a turn before it answers; reset by `setup()`. */
let script: (request: TurnRequest) => Promise<void> = async () => {};
const gateway: ModelGateway = {
  deleteFiles: async (fileIds) => {
    deletedFiles.push(...fileIds);
  },
  transcribe: async () => ({ text: '', seconds: 0 }),
  uploadFile: async () => 'file-1',
  diagnose: async () => [{ status: 'ok', title: 'Model is available.' }],
  runTurn: async (request) => {
    turns.push(request);
    await script(request);
    request.emit({ type: 'text.delta', messageId: request.messageId, delta: 'Hello!' });
    return {
      reason: 'completed',
      answerItemId: `msg_${turns.length}`,
      usage: {
        inputTokens: 10,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 5,
        reasoningTokens: 0,
      },
    };
  },
};

let tokens: TokenService;
beforeAll(async () => {
  tokens = await createTokenService({ secret: CHAT_SECRET });
});

interface Setup {
  readonly handler: RequestHandler;
  readonly store: AdminStore;
  readonly conversations: ConversationStore;
  readonly usage: ChatUsageReport[];
  readonly errors: string[];
  readonly settled: Promise<unknown>[];
  readonly handoffs: ChatHandoffReport[];
  readonly leads: ChatLeadReport[];
}

function setup(
  options: {
    admin?: Partial<AdminHandlerConfig> | false;
    console?: Partial<NonNullable<AdminHandlerConfig['console']>> | false;
    secret?: () => string | undefined;
    disabled?: () => boolean;
    store?: AdminStore;
    conversations?: ConversationStore;
    transcripts?: boolean;
    onFeedback?: HandlerConfig['onFeedback'];
    /** false: no IDENTITY_SECRET. */
    identity?: false;
    /** Bots besides `support` and `docs`. */
    bots?: readonly Bot[];
    eval?: HandlerConfig['eval'];
    gateway?: ModelGateway;
    limits?: Limits;
  } = {},
): Setup {
  script = async () => {};
  const handoffs: ChatHandoffReport[] = [];
  const leads: ChatLeadReport[] = [];
  const store = options.store ?? memoryAdminStore();
  const conversations = options.conversations ?? memoryConversations();
  const usage: ChatUsageReport[] = [];
  const errors: string[] = [];
  const settled: Promise<unknown>[] = [];
  const onError = (error: { message: string }) => errors.push(error.message);
  const writer = adminWriter(store, {
    transcripts: options.transcripts ?? false,
    retentionDays: 30,
    onError,
  });
  const admin: AdminHandlerConfig | undefined =
    options.admin === false
      ? undefined
      : {
          writer,
          retentionDays: 30,
          console:
            options.console === false
              ? undefined
              : {
                  allow: ['owner-1'],
                  secret: options.secret ?? (() => ADMIN_SECRET),
                  assets: async () => consoleAssets,
                  ...options.console,
                },
          ...options.admin,
        };
  const handler = createRequestHandler({
    openaiFiles: () => gateway,
    bots: [bot, knowledgeBot, ...(options.bots ?? [])],
    basePath: '/api/chat',
    assets,
    gateway: () => options.gateway ?? gateway,
    conversations,
    tokens: async () => tokens,
    limits:
      options.limits ??
      createLimits({
        store: memoryStore(),
        ...(options.disabled ? { disabled: options.disabled } : {}),
      }),
    clientIp: (request) => request.headers.get('x-test-ip') ?? 'test',
    onError,
    onUsage: (report) => {
      usage.push(report);
    },
    onFeedback: options.onFeedback,
    onHandoff: (report) => {
      handoffs.push(report);
    },
    onLead: (report) => {
      leads.push(report);
    },
    identity: () =>
      options.identity === false
        ? undefined
        : createIdentityVerifier({ secret: IDENTITY_SECRET, chatSecret: CHAT_SECRET }),
    waitUntil: (work) => settled.push(work),
    admin,
    ...(options.eval ? { eval: options.eval } : {}),
  });
  return { handler, store, conversations, usage, errors, settled, handoffs, leads };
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

async function events(response: Response): Promise<ProtocolEvent[]> {
  return new SseParser().push(await response.text()).flatMap((raw) => {
    const result = decodeEvent(raw);
    return result.ok ? [result.event] : [];
  });
}

async function signIn(handler: RequestHandler, body: unknown = { secret: ADMIN_SECRET }) {
  const response = await handler(post('/admin/api/session', body));
  return {
    response,
    token: response.ok ? ((await response.json()) as { token: string }).token : undefined,
  };
}

const bearer = (token: string | undefined) => ({ authorization: `Bearer ${token}` });

const identityToken = (sub: string, { audience = 'askdare:admin', lifetime = 300 } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience(audience)
    .setIssuedAt(now)
    .setExpirationTime(now + lifetime)
    .sign(new TextEncoder().encode(IDENTITY_SECRET));
};

const today = () => new Date().toISOString().slice(0, 10);

/** Limits that record what each turn's first call may write. */
function recordingLimits(): { readonly limits: Limits; readonly begun: (number | undefined)[] } {
  const limits = createLimits({ store: memoryStore() });
  const begun: (number | undefined)[] = [];
  return {
    limits: {
      ...limits,
      beginTurn: (target, keys) => {
        begun.push(keys.maxOutputTokens);
        return limits.beginTurn(target, keys);
      },
    },
    begun,
  };
}

/** A provider whose calls write 4,096 tokens when the bot sets no limit, as Claude's do. */
const claudeLike: ModelGateway = { ...gateway, defaultMaxOutputTokens: 4_096 };

// The admin store keys a turn by its conversation and start time in milliseconds, so two turns of
// one conversation that start in the same millisecond count once. The mocked gateway is that fast.
const nextMillisecond = async (): Promise<void> => {
  const start = Date.now();
  while (Date.now() === start) await new Promise((resolve) => setTimeout(resolve, 1));
};

describe('the admin console route', () => {
  it('answers 404 on every path while the console is off', async () => {
    const { handler } = setup({ console: false });
    expect((await handler(new Request(`${BASE}/admin`))).status).toBe(404);
    expect((await signIn(handler)).response.status).toBe(404);
  });

  it('serves the page and its assets with the console headers, and no data on GET', async () => {
    const { handler } = setup();
    const page = await handler(new Request(`${BASE}/admin`));
    expect(page.status).toBe(200);
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) {
      expect(page.headers.get(name)).toBe(value);
    }
    const html = await page.text();
    expect(html).toContain(`/api/chat/admin/${consoleAssets.ADMIN_JS_FILE}`);
    expect(html).not.toContain('Be brief.');
    const js = await handler(new Request(`${BASE}/admin/${consoleAssets.ADMIN_JS_FILE}`));
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect(js.headers.get('content-security-policy')).toBe(
      CONSOLE_HEADERS['Content-Security-Policy'],
    );
    expect((await handler(new Request(`${BASE}/admin/api/config`))).status).toBe(404);
  });

  it('serves the script chunks and preloads those it imports at once', async () => {
    const { handler } = setup();
    const html = await (await handler(new Request(`${BASE}/admin`))).text();
    for (const file of consoleAssets.ADMIN_PRELOAD_FILES) {
      expect(html).toContain(`<link rel="modulepreload" href="/api/chat/admin/${file}">`);
    }
    expect(html).not.toContain('tests.0a1b2c3d4e5f.js');
    for (const file of Object.keys(consoleAssets.ADMIN_CHUNKS)) {
      const chunk = await handler(new Request(`${BASE}/admin/${file}`));
      expect(chunk.status).toBe(200);
      expect(chunk.headers.get('content-type')).toContain('text/javascript');
      expect(chunk.headers.get('cache-control')).toContain('immutable');
    }
    expect((await handler(new Request(`${BASE}/admin/other.0123456789ab.js`))).status).toBe(404);
  });

  it('refuses every API request without an admin token, with the console headers', async () => {
    const { handler } = setup();
    for (const action of ['config', 'doctor', 'message', 'conversations', 'conversation']) {
      const response = await handler(post(`/admin/api/${action}`, {}));
      expect(response.status).toBe(401);
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
    }
    // A chat access token is no admin token.
    const access = await tokens.issueAccess('support', `v_${'a'.repeat(32)}`);
    expect((await handler(post('/admin/api/config', {}, bearer(access.token)))).status).toBe(401);
    const doctor = await tokens.issueDoctor();
    expect((await handler(post('/admin/api/config', {}, bearer(doctor.token)))).status).toBe(401);
  });

  it('signs in with ADMIN_SECRET and refuses a wrong one', async () => {
    const { handler } = setup();
    expect((await signIn(handler, { secret: `${ADMIN_SECRET}x` })).response.status).toBe(401);
    const { token } = await signIn(handler);
    expect(token).toBeDefined();
    expect((await handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(200);
  });

  it('refuses the secret path when no ADMIN_SECRET is set', async () => {
    const { handler } = setup({ secret: () => undefined });
    expect((await signIn(handler)).response.status).toBe(401);
  });

  it('ends a session when ADMIN_SECRET is rotated', async () => {
    let secret = ADMIN_SECRET;
    const { handler } = setup({ secret: () => secret });
    const { token } = await signIn(handler);
    secret = 'cm90YXRlZC1hZG1pbi1zZWNyZXQtZm9yLXRoZS1jb25zb2xl';
    expect((await handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(401);
  });

  it('ends a session when CHAT_SECRET rotates, even with CHAT_SECRET_PREVIOUS', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler);
    const before = tokens;
    try {
      tokens = await createTokenService({
        secret: 'cm90YXRlZC1jaGF0LXNlY3JldC1mb3ItdGhlLWNvbnNvbGU',
        previousSecrets: [CHAT_SECRET],
      });
      // The token still opens with the previous secret, but its fingerprint is a pseudonym, and
      // pseudonyms come from the current secret only: the session ends, and a new sign-in works.
      await expect(tokens.verifyAdmin(token ?? '')).resolves.toBeDefined();
      expect((await handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(401);
      const again = await signIn(handler);
      expect((await handler(post('/admin/api/config', {}, bearer(again.token)))).status).toBe(200);
    } finally {
      tokens = before;
    }
  });

  it('signs in an allowlisted identity and refuses others', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler, { identity: await identityToken('owner-1') });
    expect((await handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(200);

    const refused = [
      await identityToken('someone-else'),
      await identityToken('owner-1', { audience: 'support' }),
      // A chat identity token for a bot whose ID is `askdare-admin`, the audience before c5's fix.
      await identityToken('owner-1', { audience: 'askdare-admin' }),
      // Longer than the console's 10 minutes.
      await identityToken('owner-1', { lifetime: 3600 }),
    ];
    for (const identity of refused) {
      expect((await signIn(handler, { identity })).response.status).toBe(401);
    }
  });

  it('ends a session when its user is removed from allow', async () => {
    const before = setup();
    const { token } = await signIn(before.handler, {
      identity: await identityToken('owner-1'),
    });
    const after = setup({ console: { allow: ['owner-2'] } });
    expect((await after.handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(401);
  });

  it('limits sign-ins to 5 a minute per IP', async () => {
    const { handler } = setup();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await handler(
        post('/admin/api/session', { secret: 'wrong' }, { 'x-test-ip': '1.2.3.4' }),
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await signIn(handler)).response.status).toBe(200);
  });

  it('lets a right credential in, however many wrong ones came first', async () => {
    const { handler } = setup();
    const attempt = async (body: unknown, ip: string) =>
      (await handler(post('/admin/api/session', body, { 'x-test-ip': ip }))).status;
    const statuses: number[] = [];
    for (let index = 0; index < 24; index += 1) {
      // A body without a credential counts toward its address only.
      expect(await attempt({}, `10.1.0.${index}`)).toBe(400);
      statuses.push(await attempt({ secret: 'wrong' }, `10.2.0.${index}`));
    }
    expect(statuses).toEqual([...Array(20).fill(401), ...Array(4).fill(429)]);
    expect(await attempt({ secret: ADMIN_SECRET }, '10.3.0.1')).toBe(200);
    expect(await attempt({ identity: await identityToken('owner-1') }, '10.3.0.2')).toBe(200);
  });

  it('answers a setup error on first use while nobody could sign in', async () => {
    const { handler } = setup({ secret: () => undefined, console: { allow: [] } });
    expect((await handler(new Request(`${BASE}/admin`))).status).toBe(503);
    expect((await signIn(handler)).response.status).toBe(503);
    const noIdentity = setup({ secret: () => undefined, identity: false });
    expect((await noIdentity.handler(new Request(`${BASE}/admin`))).status).toBe(503);
  });

  it('says once that allow needs IDENTITY_SECRET, and still signs in with ADMIN_SECRET', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { handler } = setup({ identity: false });
      const identity = await signIn(handler, { identity: await identityToken('owner-1') });
      expect(identity.response.status).toBe(401);
      expect((await signIn(handler)).response.status).toBe(200);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('IDENTITY_SECRET');
    } finally {
      warn.mockRestore();
    }
  });

  it('is closed by the kill switch', async () => {
    let disabled = false;
    const { handler } = setup({ disabled: () => disabled });
    const { token } = await signIn(handler);
    disabled = true;
    expect((await handler(post('/admin/api/config', {}, bearer(token)))).status).toBe(503);
    expect((await signIn(handler)).response.status).toBe(503);
  });

  it('shows only allowlisted fields of each bot', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler);
    const view = (await (await handler(post('/admin/api/config', {}, bearer(token)))).json()) as {
      bots: Record<string, unknown>[];
    };
    const support = view.bots[0] as Record<string, unknown>;
    expect(Object.keys(support).sort()).toEqual(
      [
        'attachments',
        'embedPath',
        'forms',
        'guardrails',
        'handoff',
        'id',
        'instructions',
        'instructionsLocale',
        'knowledge',
        'limits',
        'model',
        'modelSettings',
        'pageContext',
        'replies',
        'security',
        'tools',
        'transparency',
        'version',
        'versions',
        'experiment',
        'voice',
        'widget',
      ].sort(),
    );
    expect(support['instructions']).toBe('Be brief.');
    // ADR-0039: one unnamed version, no experiment.
    expect(support['version']).toBe('default');
    expect(support['versions']).toEqual([
      { name: 'default', share: null, instructions: 'Be brief.' },
    ]);
    expect(support['experiment']).toBe(null);
    expect(support['tools']).toEqual(['lookup']);
    // Unset settings are not sent, so the model's own default applies (ADR-0036).
    expect(support['modelSettings']).toEqual({
      reasoningEffort: 'model default',
      verbosity: 'model default',
    });
    expect(support['transparency']).toEqual({ marking: true, selfDisclosure: true });
    // Hooks are shown as whether they are set, never as code.
    expect(support['guardrails']).toMatchObject({ onInput: true, onOutput: false });
    expect(JSON.stringify(view)).not.toContain('owner-1');
    expect(JSON.stringify(view)).not.toContain(CHAT_SECRET);
    expect(view.bots[1]?.['knowledge']).toEqual({
      kind: 'vector-store',
      vectorStoreId: 'vs_docs',
      maxResults: 5,
    });
  });

  it('shows handoff, forms and the launcher greeting as settings only', () => {
    const available = async () => true;
    const contact = defineForm({
      name: 'contact',
      model: false,
      title: 'Contact',
      fields: [
        { name: 'email', type: 'email', label: 'Email', required: true },
        { name: 'topic', type: 'text', label: 'Topic', toModel: true },
      ],
    });
    const view = consoleBotView(
      createBot({
        id: 'support',
        model: { id: 'm', reasoning: { effort: 'low' }, verbosity: 'low' },
        instructions: 'Be brief.',
        forms: [contact],
        handoff: { form: 'contact', available, content: 'summary' },
        widget: { launcherGreeting: { delaySeconds: 3 } },
      }),
    );
    expect(view['model']).toBe('m');
    expect(view['modelSettings']).toEqual({ reasoningEffort: 'low', verbosity: 'low' });
    expect(view['handoff']).toEqual({
      model: true,
      button: true,
      form: 'contact',
      availabilityCheck: true,
      content: 'summary',
      limits: { perConversation: 1, perVisitorPerDay: 3, perBotPerDay: 100 },
    });
    expect(view['forms']).toEqual({
      contact: {
        model: false,
        fields: {
          email: { type: 'email', required: true, toModel: false },
          topic: { type: 'text', required: false, toModel: true },
        },
      },
    });
    expect((view['widget'] as Record<string, unknown>)['launcherGreeting']).toEqual({
      delaySeconds: 3,
    });
    // Labels and the availability function stay out.
    expect(JSON.stringify(view)).not.toContain('Topic');
    expect(JSON.stringify(view)).not.toContain('async');
  });

  it('runs doctor, with the admin store checks', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler);
    const report = (await (await handler(post('/admin/api/doctor', {}, bearer(token)))).json()) as {
      bots: { checks: { title: string }[] }[];
    };
    expect(report.bots[0]?.checks.map((check) => check.title)).toContain(
      'The admin store "memory" keeps its retention.',
    );
  });

  it('streams doctor: the store checks, then each bot, then done', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler);
    const response = await handler(post('/admin/api/doctor', { stream: true }, bearer(token)));
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const frames = (await response.text())
      .split('\n\n')
      .filter((frame) => frame.startsWith('data:'))
      .map((frame) => JSON.parse(frame.slice(5)) as { type: string; checks?: { title: string }[] });
    expect(frames.map((frame) => frame.type)).toEqual(['stores', 'bot', 'bot', 'done']);
    expect(frames[0]?.checks?.map((check) => check.title)).toContain(
      'The admin store "memory" keeps its retention.',
    );
    // A bot's own checks, without the stores' repeated.
    expect(frames[1]?.checks?.map((check) => check.title)).not.toContain(
      'The admin store "memory" keeps its retention.',
    );
  });
});

describe('the playground', () => {
  it("holds the first call at what the bot's provider can write", async () => {
    const { limits, begun } = recordingLimits();
    const { handler } = setup({ gateway: claudeLike, limits });
    const { token } = await signIn(handler);
    await events(
      await handler(post('/admin/api/message', { botId: 'support', text: 'Hi' }, bearer(token))),
    );
    expect(begun).toEqual([4_096]);
  });

  it('holds each later call at what the turn asks for', async () => {
    const limits = createLimits({ store: memoryStore() });
    const extended: (number | undefined)[] = [];
    const { handler } = setup({
      gateway: {
        ...gateway,
        runTurn: async (request) => {
          await request.reserveCall?.(1_536);
          return gateway.runTurn(request);
        },
      },
      limits: {
        ...limits,
        beginTurn: async (target, keys) => {
          const reservation = await limits.beginTurn(target, keys);
          return {
            ...reservation,
            extend: (tokens) => {
              extended.push(tokens);
              return reservation.extend(tokens);
            },
          };
        },
      },
    });
    const { token } = await signIn(handler);
    await events(
      await handler(post('/admin/api/message', { botId: 'support', text: 'Hi' }, bearer(token))),
    );
    expect(extended).toEqual([1_536]);
  });

  it('runs real turns marked console, owned by the admin, with sealed references', async () => {
    const { handler, store, conversations, usage, settled } = setup();
    const { token } = await signIn(handler);
    const first = await events(
      await handler(post('/admin/api/message', { botId: 'support', text: 'Hi' }, bearer(token))),
    );
    await Promise.all(settled);
    const created = first.find((event) => event.type === 'conversation.created');
    const reference = created?.type === 'conversation.created' ? created.resumeToken : '';
    expect(first.some((event) => event.type === 'text.delta')).toBe(true);
    expect(usage).toHaveLength(1);

    const day = today();
    const listed = await store.conversations({
      from: day,
      to: day,
      source: 'console',
      order: 'latest',
      limit: 10,
    });
    const id = listed.items[0]?.conversationId ?? '';
    expect(id).not.toBe('');
    // The browser never gets the raw ID, and the conversation is the admin's.
    expect(reference).not.toContain(id);
    expect((await conversations.info(id))?.owner).toMatch(/^admin:[0-9a-f]{64}$/);
    expect(
      (await store.conversations({ from: day, to: day, order: 'latest', limit: 10 })).items,
    ).toEqual([]);

    // The reference continues the conversation, and only in this session.
    await events(
      await handler(
        post(
          '/admin/api/message',
          { botId: 'support', text: 'Again', conversation: reference },
          bearer(token),
        ),
      ),
    );
    expect(turns.at(-1)?.conversationId).toBe(id);
    const other = (await signIn(handler)).token;
    const foreign = await handler(
      post(
        '/admin/api/message',
        { botId: 'support', text: 'Again', conversation: reference },
        bearer(other),
      ),
    );
    expect(foreign.status).toBe(404);

    // Closing the page deletes it, with its records.
    const deleted = await handler(
      post('/admin/api/delete', { conversation: reference }, bearer(token)),
    );
    expect(deleted.status).toBe(204);
    expect(await conversations.info(id)).toBeUndefined();
    expect(await store.transcript(id)).toEqual([]);
  });

  it('counts against the bot limits', async () => {
    const { handler } = setup();
    const { token } = await signIn(handler);
    const statuses: number[] = [];
    for (let turn = 0; turn < 11; turn += 1) {
      const response = await handler(
        post('/admin/api/message', { botId: 'docs', text: 'Hi' }, bearer(token)),
      );
      statuses.push(response.status);
      await response.text();
    }
    // messagesPerVisitorPerMinute defaults to 10.
    expect(statuses.at(-1)).toBe(429);
  });

  it('lists stored conversations and reviews one by reference', async () => {
    const { handler, settled } = setup({ transcripts: true });
    const { token } = await signIn(handler);
    await events(
      await handler(post('/admin/api/message', { botId: 'support', text: 'Hi' }, bearer(token))),
    );
    await Promise.all(settled);
    const list = (await (
      await handler(post('/admin/api/conversations', { source: 'console' }, bearer(token)))
    ).json()) as { items: { reference: string; conversationId?: string }[] };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.conversationId).toBeUndefined();
    const review = (await (
      await handler(
        post('/admin/api/conversation', { conversation: list.items[0]?.reference }, bearer(token)),
      )
    ).json()) as {
      source: string;
      transcript: { input: string; answer: string; conversationId?: string }[];
    };
    expect(review.source).toBe('console');
    // The model comes from the store's daily totals (ADR-0045).
    expect(review.transcript).toMatchObject([
      { input: 'Hi', answer: 'Hello!', model: 'test-model' },
    ]);
    expect(review.transcript[0]?.conversationId).toBeUndefined();
  });
});

describe("the playground's prompt versions (ADR-0039, decision 5)", () => {
  const versioned = createBot({
    id: 'versioned',
    model: 'test-model',
    instructions: 'Own.',
    version: 'v1',
    versions: { shorter: { instructions: 'Shorter.' }, draft: { instructions: () => 'Draft.' } },
    experiment: { name: 'shorter-answers', split: { v1: 80, shorter: 20 } },
  });

  it('lists every version, its instructions and its share in the configuration view', async () => {
    const { handler } = setup({ bots: [versioned] });
    const { token } = await signIn(handler);
    const view = (await (await handler(post('/admin/api/config', {}, bearer(token)))).json()) as {
      bots: Record<string, unknown>[];
    };
    const shown = view.bots.find((each) => each['id'] === 'versioned');
    expect(shown?.['version']).toBe('v1');
    expect(shown?.['experiment']).toBe('shorter-answers');
    expect(shown?.['versions']).toEqual([
      { name: 'v1', share: 80, instructions: 'Own.' },
      { name: 'shorter', share: 20, instructions: 'Shorter.' },
      { name: 'draft', share: 0, instructions: 'Draft.' },
    ]);
  });

  it('runs the version the owner picks, keeps it for the conversation, and records it', async () => {
    const { handler, store, usage, settled } = setup({ bots: [versioned] });
    const { token } = await signIn(handler);
    const first = await events(
      await handler(
        post(
          '/admin/api/message',
          { botId: 'versioned', text: 'Hi', version: 'draft' },
          bearer(token),
        ),
      ),
    );
    await Promise.all(settled);
    expect(turns.at(-1)?.promptVersion).toBe('draft');
    const created = first.find((event) => event.type === 'conversation.created');
    const reference = created?.type === 'conversation.created' ? created.resumeToken : '';
    // The conversation keeps its version, whatever a later message names.
    await nextMillisecond();
    await events(
      await handler(
        post(
          '/admin/api/message',
          { botId: 'versioned', text: 'Again', conversation: reference, version: 'shorter' },
          bearer(token),
        ),
      ),
    );
    await Promise.all(settled);
    expect(turns.at(-1)?.promptVersion).toBe('draft');
    expect(usage.map((report) => [report.source, report.version])).toEqual([
      ['console', 'draft'],
      ['console', 'draft'],
    ]);
    const day = today();
    const { turns: rows } = await store.days({
      from: day,
      to: day,
      bot: 'versioned',
      version: 'draft',
      source: 'console',
    });
    expect(rows.map((row) => row.turns)).toEqual([2]);

    // Without a pick, the bot's own version, with no assignment.
    await events(
      await handler(post('/admin/api/message', { botId: 'versioned', text: 'Hi' }, bearer(token))),
    );
    expect(turns.at(-1)?.promptVersion).toBe('v1');
  });

  it('refuses a version the bot does not have', async () => {
    const { handler } = setup({ bots: [versioned] });
    const { token } = await signIn(handler);
    const response = await handler(
      post('/admin/api/message', { botId: 'versioned', text: 'Hi', version: 'v9' }, bearer(token)),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
      'Unknown version. This bot has: v1, shorter, draft.',
    );
  });
});

describe("the playground's handoffs and forms", () => {
  const offer = defineForm({
    name: 'offer',
    description: 'Contact details for an offer.',
    title: 'Get an offer',
    fields: [
      { name: 'email', type: 'email', label: 'Email', required: true },
      { name: 'consent', type: 'consent', label: 'You may contact me.', required: true },
    ],
  });
  const contact = defineForm({
    name: 'contact',
    model: false,
    title: 'Contact',
    fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
  });
  const sales = createBot({
    id: 'sales',
    model: 'test-model',
    instructions: 'Sell.',
    forms: [offer],
    handoff: { content: 'transcript' },
  });
  const desk = createBot({
    id: 'desk',
    model: 'test-model',
    instructions: 'Help.',
    forms: [contact],
    handoff: { form: 'contact' },
  });

  /** A playground turn's protocol events and its console-only frames, by type. */
  async function playgroundTurn(handler: RequestHandler, token: string | undefined, botId: string) {
    const text = await (
      await handler(post('/admin/api/message', { botId, text: 'Hi' }, bearer(token)))
    ).text();
    const raw = new SseParser().push(text);
    return {
      text,
      events: raw.flatMap((frame) => {
        const result = decodeEvent(frame);
        return result.ok ? [result.event] : [];
      }),
      frames: raw
        .filter((frame) => frame.event.startsWith('console.'))
        .map((frame) => JSON.parse(frame.data) as Record<string, unknown>),
    };
  }

  /** The playground's only conversation today, and the visitor ID its owner implies. */
  async function playgroundConversation(store: AdminStore, conversations: ConversationStore) {
    const day = today();
    const listed = await store.conversations({
      from: day,
      to: day,
      source: 'console',
      order: 'latest',
      limit: 10,
    });
    const id = listed.items[0]?.conversationId ?? '';
    const owner = (await conversations.info(id))?.owner ?? '';
    return { id, visitorId: `v_${owner.slice('admin:'.length, 'admin:'.length + 32)}` };
  }

  it('offers the reserved tools only to a bot that has them', async () => {
    const { handler } = setup({ bots: [sales] });
    const { token } = await signIn(handler);
    await playgroundTurn(handler, token, 'support');
    expect(turns.at(-1)?.handoff).toBeUndefined();
    expect(turns.at(-1)?.showForm).toBeUndefined();
    await playgroundTurn(handler, token, 'sales');
    expect(turns.at(-1)?.handoff?.offered).toBe(true);
    expect(turns.at(-1)?.showForm).toBeTypeOf('function');
  });

  it('shows what a handoff would send instead of calling onHandoff, counted as the console', async () => {
    const { handler, store, conversations, settled, handoffs } = setup({ bots: [sales] });
    const { token } = await signIn(handler);
    const states: string[] = [];
    script = async (request) => {
      const result = await request.handoff?.run({
        callId: 'call_1',
        arguments: JSON.stringify({ reason: 'complaint', summary: 'Wants a refund.' }),
      });
      states.push(result?.state ?? 'none');
    };
    const turn = await playgroundTurn(handler, token, 'sales');
    await Promise.all(settled);
    expect(states).toEqual(['sent']);
    expect(handoffs).toEqual([]);
    expect(turn.frames).toEqual([
      {
        type: 'console.handoff',
        trigger: 'model',
        reason: 'complaint',
        available: true,
        summary: 'Wants a refund.',
        transcript: expect.any(Number),
      },
    ]);
    // Neither the conversation's ID, the handoff's nor the visitor's pseudonym reach the page.
    const { id } = await playgroundConversation(store, conversations);
    expect(id).not.toBe('');
    expect(turn.text).not.toContain(id);
    // A whole handoff ID, not `ho_` inside one of the stream's random base64url tokens.
    expect(turn.text).not.toMatch(/(^|[^\w-])ho_[\w-]{32}/);
    const day = today();
    const counted = async (source: 'chat' | 'console') =>
      (await store.days({ from: day, to: day, source })).bots.find((row) => row.bot === 'sales')
        ?.handoffs.sent ?? 0;
    expect(await counted('console')).toBe(1);
    expect(await counted('chat')).toBe(0);

    // Without transcripts, the review comes from the conversation store, still marked console.
    const created = turn.events.find((event) => event.type === 'conversation.created');
    const reference = created?.type === 'conversation.created' ? created.resumeToken : '';
    const review = (await (
      await handler(post('/admin/api/conversation', { conversation: reference }, bearer(token)))
    ).json()) as { source: string; messages: unknown[] };
    expect(review.source).toBe('console');
  });

  it("binds a shown form's handle to the playground's visitor and conversation", async () => {
    const { handler, store, conversations, settled, leads } = setup({ bots: [sales, desk] });
    const { token } = await signIn(handler);
    let lead: { readonly handle: string } | undefined;
    script = async (request) => {
      lead = await request.showForm?.('offer', 'call_1');
    };
    await playgroundTurn(handler, token, 'sales');
    await Promise.all(settled);
    const shown = await playgroundConversation(store, conversations);
    expect(await tokens.verifyForm(lead?.handle ?? '', 'sales')).toMatchObject({
      visitorId: shown.visitorId,
      conversationId: shown.id,
      form: 'offer',
      purpose: 'lead',
    });
    // Another bot can't take it, and no lead was sent.
    await expect(tokens.verifyForm(lead?.handle ?? '', 'desk')).rejects.toThrow();
    expect(leads).toEqual([]);
  });

  it("asks for a handoff's contact form, bound the same way, with nothing sent", async () => {
    const { handler, store, conversations, settled, handoffs } = setup({ bots: [desk] });
    const { token } = await signIn(handler);
    let result: Awaited<ReturnType<NonNullable<TurnRequest['handoff']>['run']>> | undefined;
    script = async (request) => {
      result = await request.handoff?.run({
        callId: 'call_1',
        arguments: JSON.stringify({ reason: 'cannot_help' }),
      });
    };
    const turn = await playgroundTurn(handler, token, 'desk');
    await Promise.all(settled);
    expect(result).toMatchObject({ state: 'requested', form: { name: 'contact' } });
    const shown = await playgroundConversation(store, conversations);
    expect(await tokens.verifyForm(result?.form?.handle ?? '', 'desk')).toMatchObject({
      visitorId: shown.visitorId,
      conversationId: shown.id,
      purpose: 'handoff',
    });
    expect(turn.frames).toEqual([]);
    expect(handoffs).toEqual([]);
  });
});

describe('the dashboard plug-in', () => {
  it('serves its assets and calls its handlers with sealed references', async () => {
    const seen: unknown[] = [];
    const { handler } = setup({
      console: {
        dashboard: {
          script: 'export function mount(){}',
          style: '.d{}',
          handlers: {
            echo: async ({ input, seal, open }) => {
              const reference = await seal('conv_x');
              seen.push(input, await open(reference), await open('forged'));
              return { reference };
            },
            bad: async () => {
              throw Object.assign(new Error('bad range'), { code: 'invalid_input' });
            },
            broken: async () => {
              throw new RangeError('stored content');
            },
          },
        },
      },
    });
    const html = await (await handler(new Request(`${BASE}/admin`))).text();
    const script = /data-dashboard="(dashboard\.[0-9a-f]+\.js) /.exec(html)?.[1];
    expect(script).toBeDefined();
    const served = await handler(new Request(`${BASE}/admin/${script}`));
    expect(await served.text()).toBe('export function mount(){}');

    expect((await handler(post('/admin/api/dashboard/echo', { a: 1 }))).status).toBe(401);
    const { token } = await signIn(handler);
    const answer = await handler(post('/admin/api/dashboard/echo', { a: 1 }, bearer(token)));
    expect(answer.status).toBe(200);
    expect(seen).toEqual([{ a: 1 }, 'conv_x', undefined]);
    expect((await handler(post('/admin/api/dashboard/missing', {}, bearer(token)))).status).toBe(
      404,
    );
    expect(
      (await handler(post('/admin/api/dashboard/hasOwnProperty', {}, bearer(token)))).status,
    ).toBe(404);
    expect((await handler(post('/admin/api/dashboard/bad', {}, bearer(token)))).status).toBe(400);
    const broken = await handler(post('/admin/api/dashboard/broken', {}, bearer(token)));
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain('stored content');
  });
});

describe('writes to the admin store', () => {
  async function chatTurn(handler: RequestHandler, botId = 'support') {
    const session = (await (await handler(post('/session', { botId }))).json()) as {
      accessToken: string;
    };
    const stream = await events(
      await handler(post('/messages', { botId, text: 'Hi' }, bearer(session.accessToken))),
    );
    return { accessToken: session.accessToken, stream };
  }

  it('writes turns marked chat, and transcripts only with transcripts on', async () => {
    for (const transcripts of [false, true]) {
      const { handler, store, settled } = setup({ transcripts, console: false });
      await chatTurn(handler);
      await chatTurn(handler, 'docs');
      await Promise.all(settled);
      const day = today();
      const { turns: rows } = await store.days({ from: day, to: day });
      expect(rows.map((row) => [row.bot, row.turns, row.unanswered])).toEqual([
        ['docs', 1, 1], // a knowledge bot that cited nothing
        ['support', 1, 0],
      ]);
      const { items } = await store.conversations({
        from: day,
        to: day,
        order: 'latest',
        limit: 10,
      });
      expect(items).toHaveLength(2);
      expect(items.every((item) => item.transcript === transcripts)).toBe(true);
    }
  });

  it('accepts ratings with a store and no onFeedback, and records them', async () => {
    const { handler, store, settled } = setup({ console: false });
    const { accessToken, stream } = await chatTurn(handler);
    const end = stream.find((event) => event.type === 'message.end');
    const feedback = end?.type === 'message.end' ? end.feedback?.handle : undefined;
    expect(feedback).toBeDefined();
    const rated = await handler(
      post(
        '/feedback',
        { botId: 'support', feedback, rating: 'down', comment: 'Wrong' },
        bearer(accessToken),
      ),
    );
    expect(rated.status).toBe(204);
    await Promise.all(settled);
    const day = today();
    const ratings = await store.ratings({ from: day, to: day, limit: 10 });
    expect(ratings.items).toMatchObject([{ rating: 'down', comment: 'Wrong', bot: 'support' }]);
  });

  it('reports a failing write to onError by class name, never failing the turn', async () => {
    const store = memoryAdminStore();
    store.recordTurn = async () => {
      throw new TypeError('secret content');
    };
    const { handler, errors, settled } = setup({ store, console: false });
    const { stream } = await chatTurn(handler);
    await Promise.all(settled);
    expect(stream.some((event) => event.type === 'message.end')).toBe(true);
    expect(errors.join(' ')).toContain('TypeError');
    expect(errors.join(' ')).not.toContain('secret content');
  });

  it('deletes a conversation: admin records, then the conversation, then its files', async () => {
    const calls: string[] = [];
    const store = memoryAdminStore();
    const deleteRecords = store.deleteConversation.bind(store);
    store.deleteConversation = async (id, signal) => {
      calls.push('admin');
      await deleteRecords(id, signal);
    };
    const conversations = memoryConversations();
    const deleteConversation = conversations.delete.bind(conversations);
    conversations.delete = async (id, signal) => {
      calls.push('conversation');
      await deleteConversation(id, signal);
      return { fileIds: ['file-9'] };
    };
    const { handler, settled } = setup({ store, conversations, console: false });
    const { accessToken, stream } = await chatTurn(handler);
    await Promise.all(settled);
    const created = stream.find((event) => event.type === 'conversation.created');
    const resumeToken = created?.type === 'conversation.created' ? created.resumeToken : '';
    deletedFiles.length = 0;
    const originalDeleteFiles = gateway.deleteFiles;
    gateway.deleteFiles = async (ids) => {
      calls.push('files');
      await originalDeleteFiles(ids);
    };
    try {
      const response = await handler(
        new Request(`${BASE}/conversation`, {
          method: 'DELETE',
          headers: {
            'content-type': 'application/json',
            origin: APP,
            host: 'app.example.com',
            ...bearer(accessToken),
          },
          body: JSON.stringify({ botId: 'support', resumeToken }),
        }),
      );
      expect(response.status).toBe(204);
    } finally {
      gateway.deleteFiles = originalDeleteFiles;
    }
    expect(calls).toEqual(['admin', 'conversation', 'files']);
    const day = today();
    expect(
      (await store.conversations({ from: day, to: day, order: 'latest', limit: 10 })).items,
    ).toEqual([]);
  });

  it('leaves the conversation in place when the admin delete fails', async () => {
    const store = memoryAdminStore();
    store.deleteConversation = vi.fn(async () => {
      throw new Error('down');
    });
    const conversations = memoryConversations();
    const { handler, settled } = setup({ store, conversations, console: false });
    const { accessToken, stream } = await chatTurn(handler);
    await Promise.all(settled);
    const created = stream.find((event) => event.type === 'conversation.created');
    const resumeToken = created?.type === 'conversation.created' ? created.resumeToken : '';
    const verified = await tokens.verifyResume(resumeToken, 'support');
    const response = await handler(
      new Request(`${BASE}/conversation`, {
        method: 'DELETE',
        headers: {
          'content-type': 'application/json',
          origin: APP,
          host: 'app.example.com',
          ...bearer(accessToken),
        },
        body: JSON.stringify({ botId: 'support', resumeToken }),
      }),
    );
    expect(response.status).toBe(500);
    expect(await conversations.info(verified.conversationId)).toBeDefined();
  });
});

describe('roles and a bot scope (ADR-0034)', () => {
  const ALLOW = {
    viewer: 'viewer',
    reviewer: 'reviewer',
    developer: 'developer',
    owner: 'owner',
    'support-reviewer': { role: 'reviewer', bots: ['support'] },
    'two-bots': { role: 'reviewer', bots: ['support', 'docs'] },
    'docs-developer': { role: 'developer', bots: ['docs'] },
    'support-owner': { role: 'owner', bots: ['support'] },
    'docs-owner': { role: 'owner', bots: ['docs'] },
  } as const;

  /** A dashboard whose handlers show what the scoped store view gives them. */
  const dashboard = {
    script: 'export function mount(){}',
    style: '.d{}',
    roles: {
      days: 'viewer',
      conversations: 'reviewer',
      ratings: 'reviewer',
      transcript: 'reviewer',
    },
    handlers: {
      days: async ({ store, input }) => store.days(input as never),
      conversations: async ({ store, input }) =>
        (await store.conversations(input as never)).items.map((item) => item.bot),
      ratings: async ({ store, input }) =>
        (await store.ratings(input as never)).items.map((item) => item.bot),
      transcript: async ({ store, input, open }) =>
        store.transcript((await open((input as { ref: string }).ref)) ?? ''),
      // No role declared: owners only.
      purge: async ({ store }) => Object.keys(store).sort(),
    },
  } satisfies AdminDashboard;

  let ip = 0;
  /** Signs in as an allowlisted user, from an address of its own (sign-ins are limited per IP). */
  async function signInAs(handler: RequestHandler, sub: string) {
    ip += 1;
    const response = await handler(
      post(
        '/admin/api/session',
        { identity: await identityToken(sub) },
        { 'x-test-ip': `10.0.0.${ip}` },
      ),
    );
    expect(response.status, sub).toBe(200);
    return (await response.json()) as {
      token: string;
      role: string;
      bots: string[];
      scoped: boolean;
      store: { name: string; transcripts: boolean } | null;
      retentionDays: number;
      dashboard: boolean;
    };
  }

  /** A POST whose body isn't JSON: an action that reads its body answers 400, a refused one 404. */
  const unreadable = (path: string, token: string): Request =>
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: APP, ...bearer(token) },
      body: 'not json',
    });

  const DAY = '2026-11-26';
  const AT = Date.UTC(2026, 10, 26, 12);
  /** Records of a conversation of each bot, as chat turns would have left them. */
  async function seed(store: AdminStore): Promise<void> {
    for (const botId of ['support', 'docs']) {
      const key = {
        bot: botId,
        conversationId: `c_${botId}`,
        visitor: `v_${botId}`,
        at: AT,
        source: 'chat' as const,
      };
      await store.recordTurn({
        ...key,
        version: 'default',
        model: 'test-model',
        durationMs: 1,
        outcome: 'completed',
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        steps: 1,
        tools: [],
        citations: 0,
        newConversation: true,
        unanswered: false,
      });
      await store.recordRating({ ...key, itemId: 'msg_1', rating: 'down', comment: 'no' });
      await store.recordTranscript({
        ...key,
        input: `asked ${botId}`,
        attachments: 0,
        answer: 'answered',
        citations: [],
        reason: 'completed',
      });
    }
  }

  /** A reference to the conversation, sealed for the session as a list would have. */
  async function referenceFor(token: string, conversationId: string): Promise<string> {
    const session = await tokens.verifyAdmin(token);
    return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
  }

  it('answers a refused action 404 before reading its body, per role', async () => {
    const { handler } = setup({ console: { allow: ALLOW, dashboard } });
    const least: Readonly<Record<string, AdminRole>> = {
      config: 'reviewer',
      doctor: 'developer',
      message: 'developer',
      delete: 'developer',
      conversations: 'reviewer',
      conversation: 'reviewer',
      'delete-conversation': 'owner',
      cases: 'developer',
      'run-case': 'developer',
      'dashboard/days': 'viewer',
      'dashboard/conversations': 'reviewer',
      'dashboard/ratings': 'reviewer',
      'dashboard/transcript': 'reviewer',
      'dashboard/purge': 'owner',
    };
    const ranks = ['viewer', 'reviewer', 'developer', 'owner'];
    for (const role of ranks) {
      const { token } = await signInAs(handler, role);
      for (const [action, needs] of Object.entries(least)) {
        const response = await handler(unreadable(`/admin/api/${action}`, token));
        const allowed = ranks.indexOf(role) >= ranks.indexOf(needs);
        expect(response.status === 404, `${role} ${action}: ${response.status}`).toBe(!allowed);
        if (!allowed) {
          expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
            'not_found',
          );
        }
      }
    }
  });

  it('answers the sign-in with the role, the bots in scope and what the page needs', async () => {
    const { handler } = setup({ console: { allow: ALLOW, dashboard }, transcripts: true });
    const viewer = await signInAs(handler, 'viewer');
    expect(viewer).toMatchObject({
      role: 'viewer',
      bots: ['support', 'docs'],
      scoped: false,
      store: { name: 'memory', transcripts: true },
      retentionDays: 30,
      dashboard: true,
    });
    const scoped = await signInAs(handler, 'two-bots');
    // Configured bots first, in their order.
    expect(scoped).toMatchObject({ role: 'reviewer', bots: ['support', 'docs'], scoped: true });
    const secret = (await (
      await handler(post('/admin/api/session', { secret: ADMIN_SECRET }))
    ).json()) as {
      role: string;
      scoped: boolean;
    };
    expect(secret).toMatchObject({ role: 'owner', scoped: false });
  });

  it('says where and how messages show times, all of them by default (ADR-0058)', async () => {
    const timesOf = async (handler: RequestHandler): Promise<unknown> =>
      (
        (await (
          await handler(post('/admin/api/session', { secret: ADMIN_SECRET }))
        ).json()) as Record<string, unknown>
      )['times'];
    expect(await timesOf(setup().handler)).toEqual({
      show: 'all',
      messages: 'group',
      days: true,
      groupMinutes: 5,
      clock: 'auto',
    });
    const set = { show: 'live', messages: 'hover', days: false, groupMinutes: 10, clock: '24h' };
    const times = resolveTimes(set, 'admin.console.times', 'all');
    expect(await timesOf(setup({ console: { times } }).handler)).toEqual(set);
  });

  it('keeps the 0.7 allow list working, as developers', async () => {
    const { handler } = setup({ console: { allow: ['owner-1'], dashboard } });
    const user = await signInAs(handler, 'owner-1');
    expect(user).toMatchObject({ role: 'developer', scoped: false });
    expect((await handler(post('/admin/api/doctor', {}, bearer(user.token)))).status).toBe(200);
    expect(
      (await handler(post('/admin/api/dashboard/days', {}, bearer(user.token)))).status,
    ).not.toBe(404);
    // Nothing above what 0.7 allowed: an owner's action stays closed.
    expect((await handler(post('/admin/api/dashboard/purge', {}, bearer(user.token)))).status).toBe(
      404,
    );
  });

  it('signs ADMIN_SECRET in as an owner on every bot', async () => {
    const { handler } = setup({ console: { allow: ALLOW, dashboard } });
    const { token } = await signIn(handler);
    const purge = await handler(post('/admin/api/dashboard/purge', {}, bearer(token)));
    expect(purge.status).toBe(200);
    // A read-only view for owners too: nothing a handler could write or delete with.
    expect(await purge.json()).toEqual(['conversations', 'days', 'ratings', 'transcript']);
    const config = (await (await handler(post('/admin/api/config', {}, bearer(token)))).json()) as {
      bots: { id: string }[];
    };
    expect(config.bots.map((bot) => bot.id)).toEqual(['support', 'docs']);
  });

  it("ends a user's sessions when their role or bots change", async () => {
    const before = setup({
      console: { allow: { a: 'reviewer', b: { role: 'reviewer', bots: ['docs'] } } },
    });
    const a = await signInAs(before.handler, 'a');
    const b = await signInAs(before.handler, 'b');
    const config = (handler: RequestHandler, token: string) =>
      handler(post('/admin/api/config', {}, bearer(token))).then((response) => response.status);
    // The same configuration on another instance, or after a redeploy, keeps them.
    const same = setup({
      console: { allow: { a: 'reviewer', b: { role: 'reviewer', bots: ['docs'] } } },
    });
    expect(await config(same.handler, a.token)).toBe(200);
    expect(await config(same.handler, b.token)).toBe(200);
    const changed = setup({
      console: { allow: { a: 'owner', b: { role: 'reviewer', bots: ['docs', 'support'] } } },
    });
    expect(await config(changed.handler, a.token)).toBe(401);
    expect(await config(changed.handler, b.token)).toBe(401);
    const lowered = setup({ console: { allow: { a: 'viewer', b: 'reviewer' } } });
    expect(await config(lowered.handler, a.token)).toBe(401);
    expect(await config(lowered.handler, b.token)).toBe(401);
  });

  it('answers a setup error for an unknown role or empty bots, and warns of unknown bots once', async () => {
    for (const allow of [{ a: 'admin' }, { a: { role: 'reviewer', bots: [] } }]) {
      const { handler } = setup({ console: { allow: allow as never } });
      expect((await handler(new Request(`${BASE}/admin`))).status).toBe(503);
      expect((await signIn(handler)).response.status).toBe(503);
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { handler } = setup({
        console: { allow: { a: { role: 'reviewer', bots: ['support', 'retired'] } } },
      });
      await handler(new Request(`${BASE}/admin`));
      await handler(new Request(`${BASE}/admin`));
      const user = await signInAs(handler, 'a');
      // The configured bot first, so the page starts on one that exists.
      expect(user.bots).toEqual(['support', 'retired']);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('retired');
    } finally {
      warn.mockRestore();
    }
  });

  it('matches users by own keys only', async () => {
    const { handler } = setup({
      console: { allow: JSON.parse('{"__proto__":"owner","a":"viewer"}') },
    });
    expect((await signInAs(handler, '__proto__')).role).toBe('owner');
    for (const sub of ['constructor', 'toString', 'hasOwnProperty']) {
      const response = await handler(
        post('/admin/api/session', { identity: await identityToken(sub) }, { 'x-test-ip': sub }),
      );
      expect(response.status, sub).toBe(401);
    }
  });

  it('limits lists, reviews and the dashboard to the bots in scope', async () => {
    const { handler, store } = setup({
      console: { allow: ALLOW, dashboard },
      transcripts: true,
    });
    await seed(store);
    const range = { from: DAY, to: DAY };
    const { token } = await signInAs(handler, 'support-reviewer');
    const ask = async (action: string, body: unknown) => {
      const response = await handler(post(`/admin/api/${action}`, body, bearer(token)));
      return { status: response.status, body: (await response.json()) as unknown };
    };

    const config = (await ask('config', {})).body as { bots: { id: string }[] };
    expect(config.bots.map((bot) => bot.id)).toEqual(['support']);

    const days = (await ask('dashboard/days', range)).body as {
      turns: { bot: string }[];
      bots: { bot: string }[];
    };
    expect(days.bots.map((row) => row.bot)).toEqual(['support']);
    expect(days.turns.map((row) => row.bot)).toEqual(['support']);
    expect((await ask('dashboard/days', { ...range, bot: 'docs' })).body).toEqual({
      turns: [],
      bots: [],
    });
    expect(
      (await ask('dashboard/conversations', { ...range, order: 'latest', limit: 10 })).body,
    ).toEqual(['support']);
    expect(
      (await ask('dashboard/conversations', { ...range, order: 'latest', limit: 10, bot: 'docs' }))
        .body,
    ).toEqual([]);
    expect((await ask('dashboard/ratings', { ...range, limit: 10 })).body).toEqual(['support']);

    // A reference of the session to another bot's conversation opens nothing: the bot is checked
    // again, not trusted from the list.
    const docs = await referenceFor(token, 'c_docs');
    expect((await ask('dashboard/transcript', { ref: docs })).body).toEqual([]);
    expect((await ask('conversation', { conversation: docs })).status).toBe(404);
    const support = await referenceFor(token, 'c_support');
    expect(((await ask('dashboard/transcript', { ref: support })).body as unknown[]).length).toBe(
      1,
    );
    expect((await ask('conversation', { conversation: support })).status).toBe(200);
  });

  it("lists one bot at a time for a scope of several, the console's own list included", async () => {
    const { handler, store, settled } = setup({
      console: { allow: ALLOW, dashboard },
      transcripts: true,
    });
    await seed(store);
    // The console's own list reads the last 30 days, whatever day the seed is: a playground turn
    // of each bot, by an owner, is in it.
    const owner = await signIn(handler);
    for (const botId of ['support', 'docs']) {
      await events(
        await handler(post('/admin/api/message', { botId, text: 'Hi' }, bearer(owner.token))),
      );
    }
    await Promise.all(settled);
    const { token } = await signInAs(handler, 'two-bots');
    const list = async (body: Record<string, unknown>) =>
      (
        (await (
          await handler(
            post('/admin/api/conversations', { source: 'console', ...body }, bearer(token)),
          )
        ).json()) as { items: { bot: string }[] }
      ).items.map((item) => item.bot);
    expect(await list({})).toEqual([]);
    expect(await list({ bot: 'docs' })).toEqual(['docs']);
    expect(await list({ bot: 'support' })).toEqual(['support']);
    const one = await signInAs(handler, 'support-reviewer');
    const own = (await (
      await handler(post('/admin/api/conversations', { source: 'console' }, bearer(one.token)))
    ).json()) as { items: { bot: string }[] };
    expect(own.items.map((item) => item.bot)).toEqual(['support']);

    const dashboardList = async (body: Record<string, unknown>) =>
      (
        await handler(
          post(
            '/admin/api/dashboard/conversations',
            { from: DAY, to: DAY, order: 'latest', limit: 10, ...body },
            bearer(token),
          ),
        )
      ).json();
    expect(await dashboardList({})).toEqual([]);
    expect(await dashboardList({ bot: 'docs' })).toEqual(['docs']);
    const days = (await (
      await handler(post('/admin/api/dashboard/days', { from: DAY, to: DAY }, bearer(token)))
    ).json()) as { bots: { bot: string }[] };
    expect(days.bots.map((row) => row.bot)).toEqual(['docs', 'support']);
  });

  it('checks the bot of a review without transcripts against the conversation store', async () => {
    const { handler, store, settled } = setup({ console: { allow: ALLOW } });
    const owner = await signIn(handler);
    await events(
      await handler(post('/admin/api/message', { botId: 'docs', text: 'Hi' }, bearer(owner.token))),
    );
    await Promise.all(settled);
    const page = await store.conversations({
      from: today(),
      to: today(),
      source: 'all',
      order: 'latest',
      limit: 1,
    });
    const id = page.items[0]?.conversationId ?? '';
    expect(id).not.toBe('');
    expect(await store.transcript(id)).toEqual([]);
    const scoped = await signInAs(handler, 'support-reviewer');
    const refused = await handler(
      post(
        '/admin/api/conversation',
        { conversation: await referenceFor(scoped.token, id) },
        bearer(scoped.token),
      ),
    );
    expect(refused.status).toBe(404);
    const unscoped = await signInAs(handler, 'reviewer');
    const review = await handler(
      post(
        '/admin/api/conversation',
        { conversation: await referenceFor(unscoped.token, id) },
        bearer(unscoped.token),
      ),
    );
    expect(review.status, await review.clone().text()).toBe(200);
  });

  it("runs doctor and the playground on the scope's bots only", async () => {
    const { handler } = setup({ console: { allow: ALLOW } });
    const { token } = await signInAs(handler, 'docs-developer');
    const report = (await (await handler(post('/admin/api/doctor', {}, bearer(token)))).json()) as {
      bots: { id: string; checks: { title: string }[] }[];
    };
    expect(report.bots.map((bot) => bot.id)).toEqual(['docs']);
    expect(report.bots[0]?.checks.map((check) => check.title)).toContain(
      'The admin store "memory" keeps its retention.',
    );
    const streamed = await (
      await handler(post('/admin/api/doctor', { stream: true }, bearer(token)))
    ).text();
    expect(streamed).toContain('"id":"docs"');
    expect(streamed).not.toContain('"id":"support"');

    const refused = await handler(
      post('/admin/api/message', { botId: 'support', text: 'Hi' }, bearer(token)),
    );
    expect(refused.status).toBe(404);
    const turnsBefore = turns.length;
    const allowed = await handler(
      post('/admin/api/message', { botId: 'docs', text: 'Hi' }, bearer(token)),
    );
    expect(allowed.status).toBe(200);
    await allowed.text();
    expect(turns.length).toBe(turnsBefore + 1);
  });
});

describe('deleting a conversation from the console (0.8-a2)', () => {
  const ALLOW = {
    reviewer: 'reviewer',
    developer: 'developer',
    owner: 'owner',
    'support-owner': { role: 'owner', bots: ['support'] },
    'docs-owner': { role: 'owner', bots: ['docs'] },
  } as const;

  let ip = 100;
  async function signInAs(handler: RequestHandler, sub: string): Promise<string> {
    ip += 1;
    const response = await handler(
      post(
        '/admin/api/session',
        { identity: await identityToken(sub) },
        { 'x-test-ip': `10.0.1.${ip}` },
      ),
    );
    expect(response.status, sub).toBe(200);
    return ((await response.json()) as { token: string }).token;
  }

  async function referenceFor(token: string, conversationId: string): Promise<string> {
    const session = await tokens.verifyAdmin(token);
    return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
  }

  /** A visitor's conversation of `botId`, with its records written; resolves to its ID. */
  async function visitorConversation(
    { handler, store, settled }: Setup,
    botId = 'support',
  ): Promise<string> {
    const session = (await (await handler(post('/session', { botId }))).json()) as {
      accessToken: string;
    };
    await events(
      await handler(post('/messages', { botId, text: 'Hi' }, bearer(session.accessToken))),
    );
    await Promise.all(settled);
    const page = await store.conversations({
      from: today(),
      to: today(),
      order: 'latest',
      bot: botId,
      limit: 1,
    });
    const id = page.items[0]?.conversationId;
    expect(id).toBeDefined();
    return id ?? '';
  }

  const remove = (handler: RequestHandler, token: string, conversation: string) =>
    handler(post('/admin/api/delete-conversation', { conversation }, bearer(token)));

  it('deletes the admin records, then the conversation, then its files, for an owner', async () => {
    const calls: string[] = [];
    const store = memoryAdminStore();
    const deleteRecords = store.deleteConversation.bind(store);
    store.deleteConversation = async (id, signal) => {
      calls.push('admin');
      await deleteRecords(id, signal);
    };
    const conversations = memoryConversations();
    const deleteStored = conversations.delete.bind(conversations);
    conversations.delete = async (id, signal) => {
      calls.push('conversation');
      await deleteStored(id, signal);
      return { fileIds: ['file-erased'] };
    };
    const setupResult = setup({
      console: { allow: ALLOW },
      store,
      conversations,
      transcripts: true,
    });
    const { handler } = setupResult;
    const id = await visitorConversation(setupResult);
    await store.recordRating({
      bot: 'support',
      conversationId: id,
      visitor: 'v_rated',
      at: Date.now(),
      source: 'chat',
      itemId: 'msg_1',
      rating: 'down',
      comment: 'wrong',
    });
    const token = await signInAs(handler, 'owner');
    const list = async () =>
      (
        (await (await handler(post('/admin/api/conversations', {}, bearer(token)))).json()) as {
          items: { reference: string }[];
        }
      ).items;
    const [item] = await list();
    expect(item).toBeDefined();
    const reference = item?.reference ?? '';
    deletedFiles.length = 0;
    const originalDeleteFiles = gateway.deleteFiles;
    gateway.deleteFiles = async (ids) => {
      calls.push('files');
      await originalDeleteFiles(ids);
    };
    try {
      const response = await remove(handler, token, reference);
      expect(response.status, await response.clone().text()).toBe(204);
      expect(response.headers.get('cache-control')).toBe('no-store');
    } finally {
      gateway.deleteFiles = originalDeleteFiles;
    }
    expect(calls).toEqual(['admin', 'conversation', 'files']);
    expect(deletedFiles).toEqual(['file-erased']);
    expect(await conversations.info(id)).toBeUndefined();
    expect(await store.transcript(id)).toEqual([]);
    expect(
      (await store.ratings({ from: today(), to: today(), limit: 10 })).items.map(
        (rating) => rating.conversationId,
      ),
    ).not.toContain(id);
    // Gone from the list, and its review holds nothing; the daily totals still count it.
    expect(await list()).toEqual([]);
    const review = await handler(
      post('/admin/api/conversation', { conversation: reference }, bearer(token)),
    );
    expect(await review.json()).toEqual({ transcript: [] });
    expect((await store.days({ from: today(), to: today() })).turns[0]?.turns).toBe(1);
    // Twice is fine: the second finds nothing left to delete.
    expect((await remove(handler, token, reference)).status).toBe(204);
  });

  it('answers 404 below owner and outside the scope, and deletes nothing', async () => {
    const setupResult = setup({ console: { allow: ALLOW } });
    const { handler, conversations, store } = setupResult;
    // Without transcripts, the conversation store names the bot.
    const id = await visitorConversation(setupResult);
    expect(await store.transcript(id)).toEqual([]);
    for (const sub of ['reviewer', 'developer', 'docs-owner']) {
      const token = await signInAs(handler, sub);
      const response = await remove(handler, token, await referenceFor(token, id));
      expect(response.status, sub).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_found');
      expect(await conversations.info(id), sub).toBeDefined();
    }
    const token = await signInAs(handler, 'support-owner');
    expect((await remove(handler, token, await referenceFor(token, id))).status).toBe(204);
    expect(await conversations.info(id)).toBeUndefined();
  });

  it('checks every record of the conversation against the scope, not only the first', async () => {
    const store = memoryAdminStore();
    const { handler } = setup({ console: { allow: ALLOW }, store, transcripts: true });
    const key = { conversationId: 'c_mixed', visitor: 'v_mixed' } as const;
    const record = {
      input: 'asked',
      attachments: 0,
      answer: 'answered',
      citations: [],
      reason: 'completed',
    } as const;
    const at = Date.now();
    await store.recordTranscript({ ...key, ...record, at, bot: 'support', source: 'chat' });
    await store.recordTranscript({ ...key, ...record, at: at + 1, bot: 'docs', source: 'chat' });
    const token = await signInAs(handler, 'support-owner');
    expect((await remove(handler, token, await referenceFor(token, 'c_mixed'))).status).toBe(404);
    expect(await store.transcript('c_mixed')).toHaveLength(2);
  });

  it("refuses a scoped owner a conversation whose bot nothing names, and lets an unscoped one erase what's left", async () => {
    const store = memoryAdminStore();
    const { handler } = setup({ console: { allow: ALLOW }, store });
    // Only a rating is left: the conversation store has no such conversation, and no transcripts.
    await store.recordRating({
      bot: 'support',
      conversationId: 'c_left',
      visitor: 'v_left',
      at: Date.now(),
      source: 'chat',
      itemId: 'msg_1',
      rating: 'up',
    });
    const scoped = await signInAs(handler, 'support-owner');
    expect((await remove(handler, scoped, await referenceFor(scoped, 'c_left'))).status).toBe(404);
    const ratings = () => store.ratings({ from: today(), to: today(), limit: 10 });
    expect((await ratings()).items).toHaveLength(1);
    const owner = await signInAs(handler, 'owner');
    expect((await remove(handler, owner, await referenceFor(owner, 'c_left'))).status).toBe(204);
    expect((await ratings()).items).toEqual([]);
  });

  it("answers not_found for a malformed reference or another session's", async () => {
    const setupResult = setup({ console: { allow: ALLOW } });
    const { handler, conversations } = setupResult;
    const id = await visitorConversation(setupResult);
    const earlier = await signInAs(handler, 'owner');
    const stale = await referenceFor(earlier, id);
    const token = await signInAs(handler, 'owner');
    for (const reference of ['not-a-reference', stale]) {
      const response = await remove(handler, token, reference);
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
    expect(await conversations.info(id)).toBeDefined();
  });

  it('answers 404 without an admin store', async () => {
    const { handler } = setup({ console: { allow: ALLOW }, admin: { writer: undefined } });
    const token = await signInAs(handler, 'owner');
    const response = await remove(handler, token, await referenceFor(token, 'c_any'));
    expect(response.status).toBe(404);
  });
});

describe('the Tests view and drafts from 👎 (0.8-q4)', () => {
  const ALLOW = {
    reviewer: 'reviewer',
    developer: 'developer',
    'docs-developer': { role: 'developer', bots: ['docs'] },
  } as const;
  const supportCases = {
    version: 1,
    bot: 'support',
    language: 'en',
    cases: [
      { id: 'greets', tags: ['smoke'], turns: ['Hi'], expect: { facts: [['hello']] } },
      { id: 'polish', language: 'pl', turns: ['Cześć'], expect: { notSay: ['Hello'] } },
      { id: 'unreviewed', turns: ['Price?'], expect: {}, draft: true },
    ],
  };
  const docsCases = {
    version: 1,
    bot: 'docs',
    language: 'en',
    cases: [
      { id: 'docs/one', turns: ['Read?'], expect: {} },
      { id: 'also-support', bot: 'support', turns: ['Also?'], expect: {} },
    ],
  };
  const evalOptions = { cases: [supportCases, docsCases] };

  let ip = 200;
  async function signInAs(handler: RequestHandler, sub: string): Promise<string> {
    ip += 1;
    const response = await handler(
      post(
        '/admin/api/session',
        { identity: await identityToken(sub) },
        { 'x-test-ip': `10.0.2.${ip}` },
      ),
    );
    expect(response.status, sub).toBe(200);
    return ((await response.json()) as { token: string }).token;
  }
  const listCases = async (handler: RequestHandler, token: string, botId: string) =>
    handler(post('/admin/api/cases', { bot: botId }, bearer(token)));
  const runCase = (
    handler: RequestHandler,
    token: string,
    body: { bot: string; index: number; id: string; version?: string },
  ) => handler(post('/admin/api/run-case', body, bearer(token)));
  const code = async (response: Response) =>
    ((await response.json()) as { error: { code: string } }).error.code;

  it("lists a bot's cases in the order of the files, each with its language", async () => {
    const { handler } = setup({ console: { allow: ALLOW }, eval: evalOptions });
    const token = await signInAs(handler, 'developer');
    const response = await listCases(handler, token, 'support');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { cases } = (await response.json()) as { cases: { id: string; language: string }[] };
    expect(cases.map(({ id, language }) => [id, language])).toEqual([
      ['greets', 'en'],
      ['polish', 'pl'],
      ['unreviewed', 'en'],
      ['also-support', 'en'],
    ]);
    expect(cases[0]).toMatchObject({ tags: ['smoke'], expect: { facts: [['hello']] } });
  });

  it('lists no cases without eval.cases', async () => {
    const { handler } = setup({ console: { allow: ALLOW } });
    const token = await signInAs(handler, 'developer');
    expect(await (await listCases(handler, token, 'support')).json()).toEqual({ cases: [] });
    expect((await runCase(handler, token, { bot: 'support', index: 0, id: 'greets' })).status).toBe(
      404,
    );
  });

  it('runs a case through the eval path, with its answer, and records nothing', async () => {
    const setupResult = setup({ console: { allow: ALLOW }, eval: evalOptions });
    const { handler, store, usage, conversations } = setupResult;
    const created: string[] = [];
    const create = conversations.create.bind(conversations);
    conversations.create = async (owner, signal) => {
      const id = await create(owner, signal);
      created.push(id);
      return id;
    };
    const token = await signInAs(handler, 'developer');
    const response = await runCase(handler, token, { bot: 'support', index: 0, id: 'greets' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(
      CONSOLE_HEADERS['Content-Security-Policy'],
    );
    const result = (await response.json()) as {
      id: string;
      passed: boolean;
      answer: string;
      checks: { check: string; verdict: string }[];
    };
    expect(result).toMatchObject({ id: 'greets', passed: true, answer: 'Hello!' });
    expect(result.checks).toContainEqual({ check: 'facts', verdict: 'pass' });
    expect(usage.at(-1)).toMatchObject({ bot: 'support', source: 'eval' });
    // Eval turns are not visitors': no admin records, and the run's conversation is gone.
    const page = await store.conversations({
      from: today(),
      to: today(),
      source: 'all',
      order: 'latest',
      limit: 10,
    });
    expect(page.items).toEqual([]);
    expect(created).toHaveLength(1);
    expect(await conversations.info(created[0] ?? '')).toBeUndefined();
    // Another file's case for the same bot, in the case's own language.
    const polish = await runCase(handler, token, { bot: 'support', index: 1, id: 'polish' });
    expect(((await polish.json()) as { passed: boolean }).passed).toBe(false);
    expect(turns.at(-1)?.context.locale).toBe('pl');
  });

  it("holds a run's first call at what the bot's provider can write", async () => {
    const { limits, begun } = recordingLimits();
    const { handler } = setup({
      console: { allow: ALLOW },
      eval: evalOptions,
      gateway: claudeLike,
      limits,
    });
    const token = await signInAs(handler, 'developer');
    const response = await runCase(handler, token, { bot: 'support', index: 0, id: 'greets' });
    expect(response.status).toBe(200);
    expect(begun).toEqual([4_096]);
  });

  it('runs a case against the prompt version the page picks (ADR-0039, 0.8-v4)', async () => {
    const versioned = createBot({
      id: 'versioned',
      model: 'test-model',
      instructions: 'Own.',
      version: 'v1',
      versions: { draft: { instructions: 'Draft.' } },
      experiment: { name: 'all-draft', split: { v1: 0, draft: 100 } },
    });
    const { handler, usage } = setup({
      console: { allow: ALLOW },
      bots: [versioned],
      eval: {
        cases: [
          {
            version: 1,
            bot: 'versioned',
            language: 'en',
            cases: [{ id: 'hi', turns: ['Hi'], expect: {} }],
          },
        ],
      },
    });
    const token = await signInAs(handler, 'developer');
    const picked = await runCase(handler, token, {
      bot: 'versioned',
      index: 0,
      id: 'hi',
      version: 'draft',
    });
    expect(((await picked.json()) as { version: string }).version).toBe('draft');
    expect(turns.at(-1)?.promptVersion).toBe('draft');
    expect(usage.at(-1)).toMatchObject({ source: 'eval', version: 'draft' });
    // Without one, the bot's own, never the experiment's split.
    const own = await runCase(handler, token, { bot: 'versioned', index: 0, id: 'hi' });
    expect(((await own.json()) as { version: string }).version).toBe('v1');
    expect(turns.at(-1)?.promptVersion).toBe('v1');
    const unknown = await runCase(handler, token, {
      bot: 'versioned',
      index: 0,
      id: 'hi',
      version: 'v9',
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({
      error: { code: 'invalid_input', message: 'Unknown version "v9". This bot has: v1, draft.' },
    });
  });

  it('refuses a bot outside the scope, a stale case and a draft', async () => {
    const { handler } = setup({ console: { allow: ALLOW }, eval: evalOptions });
    const scoped = await signInAs(handler, 'docs-developer');
    expect((await listCases(handler, scoped, 'support')).status).toBe(404);
    const outside = await runCase(handler, scoped, { bot: 'support', index: 0, id: 'greets' });
    expect(outside.status).toBe(404);
    expect(await code(outside)).toBe('not_found');
    expect((await runCase(handler, scoped, { bot: 'docs', index: 0, id: 'docs/one' })).status).toBe(
      200,
    );
    const token = await signInAs(handler, 'developer');
    // The list the page holds is from before a deploy: nothing runs.
    expect((await runCase(handler, token, { bot: 'support', index: 0, id: 'polish' })).status).toBe(
      404,
    );
    expect((await runCase(handler, token, { bot: 'support', index: 9, id: 'greets' })).status).toBe(
      404,
    );
    expect((await runCase(handler, token, { bot: 'nobody', index: 0, id: 'greets' })).status).toBe(
      404,
    );
    const draft = await runCase(handler, token, { bot: 'support', index: 2, id: 'unreviewed' });
    expect(draft.status).toBe(400);
    expect(await code(draft)).toBe('invalid_input');
  });

  it('refuses a reviewer both actions, whatever the body', async () => {
    const { handler } = setup({ console: { allow: ALLOW }, eval: evalOptions });
    const token = await signInAs(handler, 'reviewer');
    const before = turns.length;
    expect((await listCases(handler, token, 'support')).status).toBe(404);
    const run = await runCase(handler, token, { bot: 'support', index: 0, id: 'greets' });
    expect(run.status).toBe(404);
    expect(turns.length).toBe(before);
  });

  it("counts runs against the playground's limits for the admin", async () => {
    const tight = createBot({
      id: 'tight',
      model: 'test-model',
      instructions: 'Be brief.',
      limits: { messagesPerVisitorPerMinute: 1 },
    });
    const { handler } = setup({
      console: { allow: ALLOW },
      bots: [tight],
      eval: {
        cases: [
          {
            version: 1,
            bot: 'tight',
            language: 'en',
            cases: [{ id: 'a', turns: ['A'], expect: {} }],
          },
        ],
      },
    });
    const token = await signInAs(handler, 'developer');
    expect((await runCase(handler, token, { bot: 'tight', index: 0, id: 'a' })).status).toBe(200);
    const limited = await runCase(handler, token, { bot: 'tight', index: 0, id: 'a' });
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as { error: { code: string; retryAfterMs?: number } };
    expect(body.error.code).toBe('rate_limited');
    expect(body.error.retryAfterMs).toBeGreaterThan(0);
  });

  it('refuses an invalid eval.cases as a setup error', async () => {
    const { handler } = setup({
      console: { allow: ALLOW },
      eval: { cases: [{ version: 2, bot: 'support' }] },
    });
    const token = await signInAs(handler, 'developer');
    const response = await listCases(handler, token, 'support');
    expect(response.status).toBe(503);
    expect(await code(response)).toBe('bot_unavailable');
  });

  async function referenceFor(token: string, conversationId: string): Promise<string> {
    const session = await tokens.verifyAdmin(token);
    return tokens.sealAdminReference(conversationId, session.session, session.expiresAt);
  }
  const key = (conversationId: string, at: number) =>
    ({ bot: 'support', conversationId, visitor: 'v_1', at, source: 'chat' }) as const;
  const transcript = { attachments: 0, citations: [], reason: 'completed' } as const;

  it("marks a review's 👎 answers with the visitor's comment, and only that conversation's", async () => {
    const store = memoryAdminStore();
    const { handler } = setup({ console: { allow: ALLOW }, store });
    const at = Date.now() - 60_000;
    await store.recordTranscript({
      ...key('c_rated', at),
      ...transcript,
      itemId: 'msg_1',
      input: 'What does Team cost?',
      answer: '€7.',
    });
    await store.recordTranscript({
      ...key('c_rated', at + 1),
      ...transcript,
      itemId: 'msg_2',
      input: 'Thanks',
      answer: 'You are welcome.',
    });
    await store.recordRating({
      ...key('c_rated', at + 2),
      itemId: 'msg_1',
      rating: 'down',
      comment: 'Wrong price',
    });
    // Another conversation's 👎 of an answer with the same item ID, and a 👍 here.
    await store.recordRating({ ...key('c_other', at), itemId: 'msg_2', rating: 'down' });
    await store.recordRating({ ...key('c_rated', at + 3), itemId: 'msg_2', rating: 'up' });
    const token = await signInAs(handler, 'reviewer');
    const review = (await (
      await handler(
        post(
          '/admin/api/conversation',
          { conversation: await referenceFor(token, 'c_rated') },
          bearer(token),
        ),
      )
    ).json()) as { bot: string; signedIn?: boolean; transcript: Record<string, unknown>[] };
    expect(review.bot).toBe('support');
    expect(review.transcript[0]).toMatchObject({ rated: 'down', comment: 'Wrong price' });
    expect(review.transcript[1]).not.toHaveProperty('rated');
    expect(review.signedIn).toBeUndefined();
  });

  it("marks the conversation store's history, and says when the visitor was signed in", async () => {
    const store = memoryAdminStore();
    const setupResult = setup({ console: { allow: ALLOW }, store });
    const { handler, conversations } = setupResult;
    const id = await conversations.create({ botId: 'support', owner: 'user:5f1e' });
    await conversations.append(id, [
      { id: 'msg_q', type: 'message', role: 'user', parts: [{ type: 'text', text: 'Hi' }] },
      {
        id: 'msg_a',
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        parts: [{ type: 'text', text: 'Hello!' }],
      },
    ]);
    await store.recordRating({ ...key(id, Date.now()), itemId: 'msg_a', rating: 'down' });
    const token = await signInAs(handler, 'reviewer');
    const review = (await (
      await handler(
        post(
          '/admin/api/conversation',
          { conversation: await referenceFor(token, id) },
          bearer(token),
        ),
      )
    ).json()) as { signedIn?: boolean; messages: Record<string, unknown>[] };
    expect(review.signedIn).toBe(true);
    expect(review.messages.find((message) => message['role'] === 'assistant')).toMatchObject({
      rated: 'down',
    });
  });
});

describe("a live chat's messages in a review (ADR-0055, decision 3)", () => {
  const helpdesk = createBot({
    id: 'helpdesk',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { content: 'transcript' },
  });
  const AT = Date.now() - 60_000;
  const TARGET = 'console:0123456789abcdef0123456789abcdef';
  const say = (id: string, role: 'user' | 'assistant', text: string): StoredItem => ({
    id,
    type: 'message',
    role,
    parts: [{ type: 'text', text }],
  });

  /** A conversation whose visitor asked for a person, talked to one, then to the bot again. */
  async function liveConversation(conversations: ConversationStore): Promise<string> {
    const id = await conversations.create({ botId: 'helpdesk', owner: 'visitor:v1' });
    await conversations.append(id, [
      say('itm_u1', 'user', 'I want a person'),
      {
        id: 'itm_c1',
        type: 'call',
        callId: 'call_h',
        name: HANDOFF,
        arguments: JSON.stringify({ reason: 'visitor_asked' }),
      },
      { id: 'itm_o1', type: 'call_output', callId: 'call_h', output: handoffOutput('waiting') },
      say('itm_a1', 'assistant', 'Someone will join.'),
      liveStateNote('waiting', AT, TARGET),
      ...visitorItems('Written to the team', AT + 1_000),
      liveStateNote('live', AT + 2_000, TARGET),
      ...personItems('Hello, how can I help?', AT + 2_000, 'Anna'),
      ...visitorItems('Thanks!', AT + 3_000),
      liveStateNote('ended', AT + 4_000, TARGET),
      say('itm_u2', 'user', 'Back to the bot'),
      say('itm_a2', 'assistant', 'An answer.'),
    ]);
    return id;
  }

  async function review(handler: RequestHandler, id: string) {
    const { token } = await signIn(handler);
    const session = await tokens.verifyAdmin(token ?? '');
    const reference = await tokens.sealAdminReference(id, session.session, session.expiresAt);
    const response = await handler(
      post('/admin/api/conversation', { conversation: reference }, bearer(token)),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as {
      transcript?: Record<string, unknown>[];
      messages?: Record<string, unknown>[];
    };
  }

  it("puts the visitor's messages to the team and the team's replies after the recorded answer", async () => {
    const { handler, store, conversations } = setup({ bots: [helpdesk], transcripts: true });
    const id = await liveConversation(conversations);
    for (const [index, [itemId, input, answer]] of [
      ['itm_a1', 'I want a person', 'Someone will join.'],
      ['itm_a2', 'Back to the bot', 'An answer.'],
    ].entries()) {
      await store.recordTranscript({
        bot: 'helpdesk',
        conversationId: id,
        visitor: 'v_1',
        at: AT + index * 10_000,
        source: 'chat',
        version: 'default',
        itemId,
        input: input ?? '',
        attachments: 0,
        answer,
        citations: [],
        reason: 'completed',
      });
    }
    const { transcript = [] } = await review(handler, id);
    expect(transcript.map((turn) => turn['live'])).toEqual([
      [
        { author: 'visitor', text: 'Written to the team', at: expect.any(Number) },
        {
          author: 'person',
          text: 'Hello, how can I help?',
          name: 'Anna',
          at: expect.any(Number),
        },
        { author: 'visitor', text: 'Thanks!', at: expect.any(Number) },
      ],
      undefined,
    ]);
    expect(transcript.some((turn) => 'people' in turn)).toBe(false);
  });

  it('marks them without records, beside the other markers', async () => {
    const { handler, conversations } = setup({ bots: [helpdesk] });
    const id = await liveConversation(conversations);
    const { messages = [] } = await review(handler, id);
    expect(messages.map(({ role, text, author }) => ({ role, text, author }))).toEqual([
      { role: 'user', text: 'I want a person', author: undefined },
      { role: 'assistant', text: 'Someone will join.', author: undefined },
      { role: 'user', text: 'Written to the team', author: 'visitor' },
      { role: 'assistant', text: 'Hello, how can I help?', author: 'person' },
      { role: 'user', text: 'Thanks!', author: 'visitor' },
      { role: 'user', text: 'Back to the bot', author: undefined },
      { role: 'assistant', text: 'An answer.', author: undefined },
    ]);
    expect(messages[1]).toMatchObject({ handoff: 'ended' });
    expect(JSON.stringify(messages)).not.toContain('reason');
  });

  it('sends the time the store wrote each message, in both reviews (ADR-0058)', async () => {
    const STORED = AT - 3_600_000;
    const recorded = setup({ bots: [helpdesk], transcripts: true });
    const plain = setup({ bots: [helpdesk] });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(STORED);
    const recordedId = await liveConversation(recorded.conversations);
    const id = await liveConversation(plain.conversations);
    clock.mockRestore();
    const { messages = [] } = await review(plain.handler, id);
    expect(messages.map((message) => message['at'])).toEqual(messages.map(() => STORED));
    await recorded.store.recordTranscript({
      bot: 'helpdesk',
      conversationId: recordedId,
      visitor: 'v_1',
      at: AT,
      source: 'chat',
      version: 'default',
      itemId: 'itm_a1',
      input: 'I want a person',
      attachments: 0,
      answer: 'Someone will join.',
      citations: [],
      reason: 'completed',
    });
    const { transcript = [] } = await review(recorded.handler, recordedId);
    // The record keeps its own time, and each live entry has its message's.
    expect(transcript[0]?.['at']).toBe(AT);
    const live = (transcript[0]?.['live'] ?? []) as { readonly at?: number }[];
    expect(live.map((entry) => entry.at)).toEqual([STORED, STORED, STORED]);
  });
});
