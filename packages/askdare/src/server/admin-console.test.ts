import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { memoryAdminStore } from '../admin/memory';
import type { AdminStore } from '../admin/port';
import { type Bot, createBot } from '../bot/define-bot';
import { memoryConversations } from '../conversations/memory';
import type { ConversationStore } from '../conversations/port';
import { defineForm } from '../forms/define-form';
import type { ChatLeadReport } from '../forms/lead-report';
import type { ModelGateway, TurnRequest } from '../gateway';
import type { ChatHandoffReport } from '../handoff/report';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import type { ProtocolEvent } from '../protocol/events';
import { decodeEvent, SseParser } from '../protocol/sse';
import { createIdentityVerifier } from '../security/identity';
import { createTokenService, type TokenService } from '../security/tokens';
import { defineTool } from '../tools/define-tool';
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
  ADMIN_CHUNKS: { 'shared.00112233aabb.js': 'export{}', 'markdown.44556677ccdd.js': 'export{}' },
  ADMIN_PRELOAD_FILE: 'shared.00112233aabb.js',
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
    bots: [bot, knowledgeBot, ...(options.bots ?? [])],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations,
    tokens: async () => tokens,
    limits: createLimits({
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

  it('serves the script chunks and preloads the shared one', async () => {
    const { handler } = setup();
    const html = await (await handler(new Request(`${BASE}/admin`))).text();
    expect(html).toContain(
      `<link rel="modulepreload" href="/api/chat/admin/${consoleAssets.ADMIN_PRELOAD_FILE}">`,
    );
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
        'pageContext',
        'replies',
        'security',
        'tools',
        'voice',
        'widget',
      ].sort(),
    );
    expect(support['instructions']).toBe('Be brief.');
    expect(support['tools']).toEqual(['lookup']);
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
        model: 'm',
        instructions: 'Be brief.',
        forms: [contact],
        handoff: { form: 'contact', available, content: 'summary' },
        widget: { launcherGreeting: { delaySeconds: 3 } },
      }),
    );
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
    expect(review.transcript).toMatchObject([{ input: 'Hi', answer: 'Hello!' }]);
    expect(review.transcript[0]?.conversationId).toBeUndefined();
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
    expect(turn.text).not.toContain('ho_');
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
