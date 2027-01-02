import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../bot/define-bot';
import { fakeConversations } from '../conversations/testing/fake-store';
import type { ModelGateway } from '../gateway';
import { createLimits } from '../limits/limits';
import { memoryStore } from '../limits/store';
import { embedPageHeaders } from '../next/get-embed-config';
import { createTokenService } from '../security/tokens';
import type { EmbedAssets } from '../server/embed-page';
import { createRequestHandler, type HandlerConfig } from '../server/handler';
import { doctor } from './doctor';

const SECRET = 'ZG9jdG9yLWNsaS10ZXN0cy1zZWNyZXQtMTIzNDU2Nzg5MA';
const URL_BASE = 'http://localhost:3000';

const assets: EmbedAssets = {
  loaderJs: 'console.log(JSON.parse(`__ASKDARE_LAUNCHERS__`))',
  widgetJs: '',
  widgetCss: '',
  widgetJsFile: 'widget.abc123.js',
  widgetCssFile: 'widget.def456.css',
  fontsCss: '',
  fontsCssFile: 'fonts.222.css',
  fontFiles: {},
  skinCss: '[data-ask-part="panel"]{display:flex}',
  skinCssFile: 'skin.333.css',
};

const gateway = {
  diagnose: async ({ model }) => [{ status: 'ok', title: `Model ${model} is available.` }],
} as Pick<ModelGateway, 'diagnose'> as ModelGateway;

function app(overrides: Partial<HandlerConfig> = {}) {
  return createRequestHandler({
    openaiFiles: () => gateway,
    bots: [
      createBot({
        id: 'support',
        model: 'gpt-test',
        instructions: 'x',
        security: { allowedOrigins: ['https://www.example.com'] },
      }),
    ],
    basePath: '/api/chat',
    assets,
    gateway: () => gateway,
    conversations: fakeConversations(),
    tokens: () => createTokenService({ secret: SECRET }),
    limits: createLimits({ store: memoryStore() }),
    clientIp: () => 'ip',
    ...overrides,
  });
}

let root: string;
let output: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'askdare-doctor-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, 'app/api/chat/[...path]'), { recursive: true });
  const installed = { next: '16.4.3', react: '19.3.1', zod: '4.6.7', '@boldare/askdare': '0.1.0' };
  await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: installed }));
  for (const [name, version] of Object.entries(installed)) {
    await mkdir(join(root, 'node_modules', name), { recursive: true });
    await writeFile(
      join(root, 'node_modules', name, 'package.json'),
      JSON.stringify({ name, version }),
    );
  }
  await writeFile(
    join(root, 'app/api/chat/[...path]/route.ts'),
    'export const maxDuration = 300;\nexport const { GET, POST, DELETE } = createChatHandler({ bots });\n',
  );
  await writeFile(join(root, '.gitignore'), '.env*\n');
  await writeFile(join(root, '.env.local'), `OPENAI_API_KEY=sk-test\nCHAT_SECRET=${SECRET}\n`);
  output = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function run(
  handle: (request: Request) => Promise<Response>,
  options: { envFile?: string; url?: string; shell?: NodeJS.ProcessEnv } = {},
): Promise<{ failures: number; text: string }> {
  const failures = await doctor({
    root,
    url: options.url ?? URL_BASE,
    basePath: '/api/chat',
    envFile: options.envFile,
    shell: options.shell ?? {},
    fetch: async (input, init) => handle(new Request(input, init)),
    print: (line) => output.push(line),
  });
  return { failures, text: output.join('\n') };
}

describe('askdare doctor', () => {
  it('passes a healthy app and reports what it checked', async () => {
    const { failures, text } = await run(app({ development: true }));
    expect(failures).toBe(0);
    expect(text).toContain('✓ next 16.4.3, react 19.3.1, zod 4.6.7, @boldare/askdare 0.1.0');
    expect(text).toContain('✓ app/api/chat/[...path]/route.ts (maxDuration 300 s)');
    expect(text).toContain('Environment (.env.local)');
    expect(text).toContain('✓ CHAT_SECRET is strong.');
    expect(text).toContain('Bot "support"');
    expect(text).toContain('✓ Model gpt-test is available.');
    expect(text).toContain("✓ Sites that may embed the chat: 'self' https://www.example.com");
    expect(text).toContain('All good.');
    // Never echoes secrets.
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('sk-test');
  });

  it("prints a model's shutdown date as a warning, not a problem", async () => {
    const retiring = {
      diagnose: async ({ model }) => [
        {
          status: 'warn',
          title: `Model ${model} is scheduled to shut down on 2099-12-11.`,
          fix: 'Change model in createBot to the replacement OpenAI recommends: https://developers.openai.com/api/docs/deprecations',
        },
      ],
    } as Pick<ModelGateway, 'diagnose'> as ModelGateway;
    const { failures, text } = await run(app({ development: true, gateway: () => retiring }));
    expect(failures).toBe(0);
    expect(text).toContain('! Model gpt-test is scheduled to shut down on 2099-12-11.');
    expect(text).toContain('→ Change model in createBot to the replacement OpenAI recommends');
    expect(text).toContain('0 problems, 1 warning.');
  });

  it('mentions a bot without the AI notice as information, not a problem', async () => {
    const quiet = createBot({
      id: 'quiet',
      model: 'gpt-test',
      instructions: 'x',
      widget: { disclosure: false },
    });
    const { failures, text } = await run(app({ development: true, bots: [quiet] }));
    expect(failures).toBe(0);
    expect(text).toContain('i The AI notice is off (widget.disclosure: false).');
    expect(text).toContain('art. 50');
    expect(text).toContain('All good.');
    // A bot that keeps the notice gets no such line.
    output = [];
    expect((await run(app({ development: true }))).text).not.toContain('AI notice');
  });

  it('mentions each transparency setting that is off as information (ADR-0045)', async () => {
    const of = (transparency: { marking?: boolean; selfDisclosure?: boolean }) =>
      run(
        app({
          development: true,
          bots: [createBot({ id: 'quiet', model: 'gpt-test', instructions: 'x', transparency })],
        }),
      );
    const MARKING = "i Answers aren't marked as AI-generated (transparency.marking: false).";
    const RULE =
      "i The bot isn't told to say it is an AI when asked (transparency.selfDisclosure: false).";
    const unmarked = await of({ marking: false });
    expect(unmarked.failures).toBe(0);
    expect(unmarked.text).toContain(MARKING);
    expect(unmarked.text).not.toContain(RULE);
    expect(unmarked.text).toContain('All good.');
    output = [];
    const silent = await of({ selfDisclosure: false });
    expect(silent.text).toContain(RULE);
    expect(silent.text).not.toContain(MARKING);
    output = [];
    expect((await of({})).text).not.toContain('transparency.');
  });

  it('warns about consent without a controller or a privacy link, and notes record: false (ADR-0050)', async () => {
    const of = (consent: true | { controller?: string; privacyUrl?: string; record?: boolean }) =>
      run(
        app({
          development: true,
          bots: [createBot({ id: 'asking', model: 'gpt-test', instructions: 'x', consent })],
        }),
      );
    const CONTROLLER =
      '! The consent question names no controller: its text says "The operator of this website", which identifies nobody.';
    const LINK = '! The consent question links no privacy policy.';
    const RECORD = "i Visitors' consent isn't recorded (consent.record: false).";
    const bare = await of(true);
    expect(bare.failures).toBe(0);
    expect(bare.text).toContain(CONTROLLER);
    expect(bare.text).toContain(
      '→ Set consent.controller to whoever processes what visitors write',
    );
    expect(bare.text).toContain(LINK);
    expect(bare.text).not.toContain(RECORD);
    output = [];
    const unrecorded = await of({ controller: 'Acme Ltd.', privacyUrl: '/privacy', record: false });
    expect(unrecorded.text).not.toContain(CONTROLLER);
    expect(unrecorded.text).not.toContain(LINK);
    expect(unrecorded.text).toContain(RECORD);
    expect(unrecorded.text).toContain('GDPR Art. 7(1)');
    expect(unrecorded.text).toContain('All good.');
    output = [];
    expect((await run(app({ development: true }))).text).not.toContain('consent');
  });

  it('warns about production settings that only fit one instance', async () => {
    const { text } = await run(app({ gallery: true }));
    expect(text).toContain('! The state gallery is on.');
    expect(text).toContain('! Rate limits and budgets are kept in memory, per instance.');
  });

  it('spots a proxy that redirects and headers that block embedding', async () => {
    const redirecting = async (request: Request) =>
      new URL(request.url).pathname.endsWith('/doctor')
        ? app()(request)
        : new Response(null, { status: 307, headers: { location: '/login' } });
    const redirected = await run(redirecting);
    expect(redirected.failures).toBe(2);
    expect(redirected.text).toContain(
      `✗ ${URL_BASE}/api/chat/widget.js?bot=support redirects to /login.`,
    );
    expect(redirected.text).toContain('matcher');

    output = [];
    const framed = async (request: Request) => {
      const response = await app()(request);
      const headers = new Headers(response.headers);
      headers.set('x-frame-options', 'DENY');
      headers.append('set-cookie', 'session=1');
      return new Response(response.body, { status: response.status, headers });
    };
    const blocked = await run(framed);
    expect(blocked.text).toContain(
      '✗ X-Frame-Options on the chat page stops sites from embedding it.',
    );
    expect(blocked.text).toContain("! Something sets cookies on askdare's responses.");
  });

  describe("a bot's own page in the iframe (ADR-0018)", () => {
    const bots = [
      createBot({
        id: 'support',
        model: 'gpt-test',
        instructions: 'x',
        security: { allowedOrigins: ['https://www.example.com'] },
        embedPath: '/askdare/support',
      }),
    ];
    const GOOD_HTML = '<html><body><div data-askdare-embed="">…</div></body></html>';
    /** The app, with the page at embedPath answered as `page` says. */
    const withPage =
      (page: (request: Request) => Response) =>
      (request: Request): Promise<Response> =>
        new URL(request.url).pathname === '/askdare/support'
          ? Promise.resolve(page(request))
          : app({ bots, development: true })(request);
    const headersOf = (entries: readonly { key: string; value: string }[]) =>
      Object.fromEntries(entries.map(({ key, value }) => [key, value]));

    it('follows the redirect and passes a page with EmbedRoot and the headers', async () => {
      const handle = withPage(
        () =>
          new Response(GOOD_HTML, {
            headers: {
              'content-type': 'text/html',
              ...headersOf(embedPageHeaders({ bots, bot: 'support' })),
            },
          }),
      );
      output = [];
      const { failures, text } = await run(handle);
      expect(failures).toBe(0);
      expect(text).toContain('✓ The widget opens /askdare/support.');
      expect(text).toContain('✓ /askdare/support renders the chat.');
      expect(text).toContain(
        "✓ Sites that may frame /askdare/support: 'self' https://www.example.com",
      );
    });

    it('fails a page behind a login, without EmbedRoot, framable by anyone or with the microphone on', async () => {
      const login = await run(
        withPage(() => new Response(null, { status: 307, headers: { location: '/login' } })),
      );
      expect(login.text).toContain(`✗ ${URL_BASE}/askdare/support redirects to /login.`);
      expect(login.text).toContain('proxy.ts');

      output = [];
      const bare = await run(withPage(() => new Response('<html></html>', { headers: {} })));
      expect(bare.text).toContain("✗ /askdare/support doesn't render EmbedRoot.");
      expect(bare.text).toContain(
        '✗ Any site can frame /askdare/support: it has no frame-ancestors policy.',
      );
      expect(bare.text).toContain(
        "✗ /askdare/support doesn't keep the microphone off for a bot without voice input.",
      );
      expect(bare.text).toContain("embedPageHeaders({ bots, bot: 'support' })");

      output = [];
      const wide = await run(
        withPage(
          () =>
            new Response(GOOD_HTML, {
              headers: {
                'content-security-policy': "frame-ancestors 'self' https://www.example.com *",
                'permissions-policy': 'microphone=()',
              },
            }),
        ),
        { url: URL_BASE },
      );
      expect(wide.text).toContain(
        '✗ /askdare/support may be framed by more than the bot allows: *',
      );

      output = [];
      const narrow = await run(
        withPage(
          () =>
            new Response(GOOD_HTML, {
              headers: {
                'content-security-policy': "frame-ancestors 'self'",
                'permissions-policy': 'microphone=()',
              },
            }),
        ),
      );
      expect(narrow.text).toContain(
        "✗ https://www.example.com may not frame /askdare/support, so the widget can't open there.",
      );

      output = [];
      const withoutSelf = await run(
        withPage(
          () =>
            new Response(GOOD_HTML, {
              headers: {
                'content-security-policy': 'frame-ancestors https://www.example.com',
                'permissions-policy': 'microphone=()',
              },
            }),
        ),
      );
      expect(withoutSelf.text).toContain(
        `✗ ${URL_BASE} may not frame /askdare/support, so the widget can't open there.`,
      );

      output = [];
      const denied = await run(
        withPage(
          () =>
            new Response(GOOD_HTML, {
              headers: {
                ...headersOf(embedPageHeaders({ bots, bot: 'support' })),
                'x-frame-options': 'DENY',
              },
            }),
        ),
      );
      expect(denied.text).toContain(
        '✗ X-Frame-Options on /askdare/support stops sites from embedding it.',
      );
    });

    it('checks --origin against the page, and that the route redirects at all', async () => {
      const good = withPage(
        () =>
          new Response(GOOD_HTML, {
            headers: headersOf(embedPageHeaders({ bots, bot: 'support' })),
          }),
      );
      const failures = await doctor({
        root,
        url: URL_BASE,
        basePath: '/api/chat',
        origin: 'https://evil.example',
        shell: {},
        fetch: async (input, init) => good(new Request(input, init)),
        print: (line) => output.push(line),
      });
      expect(failures).toBe(1);
      expect(output.join('\n')).toContain(
        "✗ https://evil.example may not embed the chat: it isn't in the bot's security.allowedOrigins.",
      );

      output = [];
      // Something in front of the route answers the chat page itself, so the iframe never moves.
      const stuck = await run(async (request) =>
        new URL(request.url).pathname === '/api/chat/embed/support'
          ? new Response('<html></html>', { status: 200 })
          : good(request),
      );
      expect(stuck.text).toContain(
        `✗ ${URL_BASE}/api/chat/embed/support doesn't send the widget to /askdare/support.`,
      );
    });

    it('accepts any microphone rule that keeps the app for a bot with voice, and warns without one', async () => {
      const voiceBots = [
        createBot({
          id: 'support',
          model: 'gpt-test',
          instructions: 'x',
          voice: { model: 'transcribe-test' },
          embedPath: '/askdare/support',
        }),
      ];
      const page = (microphone: string) => async (request: Request) =>
        new URL(request.url).pathname === '/askdare/support'
          ? new Response(GOOD_HTML, {
              headers: {
                'content-security-policy': "frame-ancestors 'self'",
                'permissions-policy': `camera=(), microphone=${microphone}`,
              },
            })
          : app({ bots: voiceBots, development: true })(request);
      for (const allowed of ['(self)', '(self "https://www.example.com")', '*']) {
        output = [];
        expect((await run(page(allowed))).text).not.toContain('dictation');
      }
      output = [];
      expect((await run(page('()'))).text).toContain(
        "! /askdare/support doesn't allow the microphone, so dictation won't start.",
      );
    });
  });

  it('explains a CHAT_SECRET that differs from the app, and an app that is down', async () => {
    const other = app({
      tokens: () => createTokenService({ secret: 'b3RoZXItYXBwLXNlY3JldC0xMjM0NTY3ODkwYWJjZA' }),
    });
    const mismatch = await run(other);
    expect(mismatch.text).toContain(
      "✗ The app rejected the doctor's token: its CHAT_SECRET differs from yours.",
    );

    output = [];
    const down = await run(async () => {
      throw new TypeError('fetch failed');
    });
    expect(down.text).toContain(`✗ Could not reach ${URL_BASE}/api/chat/doctor.`);
    expect(down.text).toContain('Start the app (npm run dev)');
  });

  it('checks a deployed app with only its CHAT_SECRET, which wins over the shell', async () => {
    await writeFile(join(root, '.env.production.local'), `CHAT_SECRET=${SECRET}\n`);
    const { failures, text } = await run(app(), {
      url: 'https://chat.example.com',
      envFile: './.env.production.local',
      shell: { CHAT_SECRET: 'c2hlbGwtc2VjcmV0LXRoYXQtaXMtbm90LXRoZS1hcHBz' },
    });
    expect(text).toContain('Environment (./.env.production.local)');
    expect(text).not.toContain('OPENAI_API_KEY');
    expect(text).toContain('✓ Model gpt-test is available.');
    expect(failures).toBe(0);
  });

  it('reports packages that are declared but not installed', async () => {
    await rm(join(root, 'node_modules/next'), { recursive: true });
    const { text } = await run(app());
    expect(text).toContain('✗ next is not installed.');
    expect(text).toContain('→ Run npm install.');
  });

  it.each([
    ['OPENROUTER_API_KEY', 'openRouter()'],
    ['ANTHROPIC_API_KEY', 'anthropic()'],
  ])('takes %s in place of the OpenAI key, and guards it the same', async (key, provider) => {
    await writeFile(join(root, '.gitignore'), 'node_modules\n');
    await writeFile(join(root, '.env.local'), `${key}=sk-test\n`);
    const { text } = await run(app());
    expect(text).toContain(`! OPENAI_API_KEY is not set, but ${key} is.`);
    expect(text).toContain(`provider: ${provider}`);
    expect(text).not.toContain('✗ OPENAI_API_KEY');
    expect(text).toContain('✗ .env.local holds secrets but is not in .gitignore.');
  });

  it.each([
    "export { DELETE, GET, POST } from '../../../../lib/chat';",
    "import { chat } from '../../../../lib/chat';\nexport const { GET, POST, DELETE } = chat;",
  ])('takes a route whose handlers come from another module: %s', async (source) => {
    const route = join(root, 'app/api/chat/[...path]/route.ts');
    await writeFile(route, `export const maxDuration = 300;\n${source}\n`);
    expect((await run(app())).text).toContain(
      '✓ app/api/chat/[...path]/route.ts (maxDuration 300 s)',
    );
    await writeFile(route, 'export const maxDuration = 300;\n');
    expect((await run(app())).text).toContain("route.ts doesn't export askdare's handlers.");
  });

  it('checks the local files and environment without the app', async () => {
    await writeFile(
      join(root, 'app/api/chat/[...path]/route.ts'),
      "export const runtime = 'edge';\ncreateChatHandler",
    );
    await writeFile(join(root, '.gitignore'), 'node_modules\n');
    await writeFile(
      join(root, '.env.local'),
      'CHAT_SECRET=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nASKDARE_MODEL=\nIDENTITY_SECRET=short\n',
    );
    const { failures, text } = await run(app());
    expect(text).toContain('✗ app/api/chat/[...path]/route.ts uses the Edge runtime.');
    expect(text).toContain('✗ OPENAI_API_KEY is not set.');
    expect(text).toContain('✗ CHAT_SECRET must be at least 32 random characters');
    expect(text).toContain('✗ ASKDARE_MODEL is empty.');
    expect(text).toContain('✗ IDENTITY_SECRET must be at least 32 random characters');
    expect(text).toContain('✗ .env.local holds secrets but is not in .gitignore.');
    expect(text).toContain('! Skipped: the live checks need CHAT_SECRET.');
    expect(failures).toBe(6);
  });
});
