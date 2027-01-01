import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import {
  ADMIN_SECRET,
  ADMIN_SESSION_SECRET,
  ADMIN_USER,
  CRON_SECRET,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  IDENTITY_SECRET,
  LISTED_EMAIL,
  MOCK_ACCOUNTS,
  MOCK_OIDC_ISSUER,
  MOCK_OIDC_PORT,
  REVIEWER_USER,
} from './e2e/support/admin';
import { E2E_DATABASE_URL } from './e2e/support/database';
import {
  DEEPWIKI_ANSWER,
  DEEPWIKI_DEBUG,
  DEEPWIKI_PORT,
  DEEPWIKI_URL,
} from './e2e/support/deepwiki';
import { SPACE_APIS, SPACE_APIS_PORT } from './e2e/support/space';
import {
  WEBHOOK_CERT_DIR,
  WEBHOOK_DEBUG,
  WEBHOOK_PORT,
  WEBHOOK_SECRET,
  WEBHOOK_URL,
} from './e2e/support/webhook';

const APP_ORIGIN = 'http://localhost:3100';
// Ports differ from the dev preview (.claude/launch.json) so both can run at once.
const ALLOWED_HOST = 'http://127.0.0.1:4100';

// Runs against a production build of site/ (`pnpm e2e` builds it first). OpenAI is
// replaced by e2e/servers/mock-openai.mjs, so no key or network access is needed.

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      testIgnore: /visual\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        // A fake microphone (a steady tone) for the dictation test, granted without a prompt.
        permissions: ['microphone'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
    {
      // A phone (touch, a narrow viewport, the full-screen panel): the embedding, accessibility, the
      // chat inside a page, forms, handoff, live chat, its Live view in the console, the live chat
      // settings there and approving a call. Part of `pnpm e2e`.
      name: 'mobile',
      testMatch:
        /(embed|a11y|inline|replies|space|forms|handoff|live-chat|console-live|console-settings|approval)\.spec\.ts/,
      use: {
        ...devices['Pixel 7'],
        // The fake microphone of the chromium project, for dictation.
        permissions: ['microphone'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
    // The embedding, the page API, switching the look, accessibility, the chat inside a page, forms, handoff and
    // approving a call in the other engines (`pnpm e2e:browsers`).
    {
      name: 'firefox',
      testMatch:
        /(embed|embed-root|host-api|look-switch|a11y|inline|feedback|history|replies|tool-cards|space|forms|handoff|approval)\.spec\.ts/,
      use: {
        ...devices['Desktop Firefox'],
        // A fake microphone without a prompt, like Chromium's flags above.
        launchOptions: {
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
          },
        },
      },
    },
    {
      name: 'webkit',
      testMatch:
        /(embed|embed-root|host-api|look-switch|a11y|inline|feedback|history|replies|tool-cards|space|forms|handoff|approval)\.spec\.ts/,
      use: { ...devices['Desktop Safari'] },
    },
    {
      // Safari on an iPhone: WebKit with touch, a narrow viewport and the full-screen panel. It
      // replaces the manual check in Safari on iOS before a release (`pnpm e2e:browsers`).
      name: 'iphone',
      testMatch: /(embed|a11y|inline|replies)\.spec\.ts/,
      use: { ...devices['iPhone 15'] },
    },
    {
      // Pixel baselines of the theme gallery (`pnpm test:visual`). They depend on the OS's font
      // rendering, so baselines are kept per platform (the file name ends in -darwin or -linux).
      name: 'visual',
      testMatch: /visual\.spec\.ts/,
      // UTC: a live chat's lines show times, which would follow the machine's time zone.
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1, timezoneId: 'UTC' },
      expect: { toHaveScreenshot: { maxDiffPixels: 250, animations: 'disabled' } },
    },
  ],
  webServer: [
    {
      command: 'node e2e/servers/mock-openai.mjs',
      url: 'http://127.0.0.1:4110/health',
      reuseExistingServer: false,
      env: { MOCK_OPENAI_PORT: '4110' },
    },
    {
      command: 'node e2e/servers/host-page.mjs',
      url: `${ALLOWED_HOST}/`,
      reuseExistingServer: false,
      // The host page signs visitors in like a site's backend would, with the app's IDENTITY_SECRET.
      env: { APP_ORIGIN, HOST_PORT: '4100', FOREIGN_PORT: '4101', IDENTITY_SECRET },
    },
    {
      // wheretheiss.at, Launch Library 2 and NASA's APOD for Mission Control (e2e/space.spec.ts).
      command: 'node e2e/servers/space-apis.mjs',
      url: `${SPACE_APIS}/health`,
      reuseExistingServer: false,
      env: { SPACE_APIS_PORT: String(SPACE_APIS_PORT) },
    },
    {
      // Google's place for the console's sign-in on /admin (e2e/admin-sign-in.spec.ts).
      command: 'node e2e/servers/mock-oidc.mjs',
      url: `${MOCK_OIDC_ISSUER}/health`,
      reuseExistingServer: false,
      env: {
        MOCK_OIDC_PORT: String(MOCK_OIDC_PORT),
        MOCK_OIDC_CLIENT_ID: GOOGLE_CLIENT_ID,
        MOCK_OIDC_CLIENT_SECRET: GOOGLE_CLIENT_SECRET,
        MOCK_OIDC_REDIRECT_URI: `${APP_ORIGIN}/admin/callback`,
        MOCK_OIDC_ACCOUNTS: JSON.stringify(MOCK_ACCOUNTS),
      },
    },
    {
      // Before the site: it makes the certificate the site is started to trust.
      command: 'node e2e/servers/webhook.mjs',
      url: `${WEBHOOK_DEBUG}/health`,
      reuseExistingServer: false,
      env: {
        WEBHOOK_PORT: String(WEBHOOK_PORT),
        WEBHOOK_DEBUG_PORT: new URL(WEBHOOK_DEBUG).port,
        WEBHOOK_SECRET,
        WEBHOOK_CERT_DIR,
      },
    },
    {
      // DeepWiki's MCP server for the docs bot (site/deepwiki.ts), over HTTPS with the webhook's
      // certificate, so after it. ASKDARE_E2E_LIVE_DEEPWIKI=1 leaves the site on the real server,
      // for the nightly check of the pinned fingerprint (e2e/mcp.spec.ts, canary.yml).
      command: 'node e2e/servers/deepwiki.mjs',
      url: `${DEEPWIKI_DEBUG}/health`,
      reuseExistingServer: false,
      env: {
        DEEPWIKI_PORT: String(DEEPWIKI_PORT),
        DEEPWIKI_DEBUG_PORT: new URL(DEEPWIKI_DEBUG).port,
        DEEPWIKI_ANSWER,
        WEBHOOK_CERT_DIR,
      },
    },
    {
      command: './node_modules/.bin/next start --port 3100',
      cwd: 'site',
      url: `${APP_ORIGIN}/api/chat/widget.js`,
      reuseExistingServer: false,
      timeout: 120_000,
      // Every variable is set explicitly: Next.js lets process env win over the site's own
      // .env files, so a developer's local secrets never leak into the run.
      env: {
        OPENAI_API_KEY: 'sk-e2e-not-a-real-key',
        OPENAI_BASE_URL: 'http://127.0.0.1:4110/v1',
        CHAT_SECRET: 'e2e-secret-that-is-long-enough-for-tests',
        IDENTITY_SECRET,
        ASKDARE_MODEL: 'mock-model',
        ASKDARE_TRANSCRIBE_MODEL: 'mock-transcribe',
        // Lets the visual tests render fixture states; it never changes a live conversation.
        ASKDARE_GALLERY: '1',
        // All tests chat from one address; see the limits in site/askdare.config.ts.
        ASKDARE_E2E_LIMITS: '1',
        KB_VECTOR_STORE_ID: '',
        // No docs chat: it needs a synced vector store.
        DOCS_VECTOR_STORE_ID: '',
        ASKDARE_ALLOWED_ORIGINS: ALLOWED_HOST,
        CHAT_SECRET_PREVIOUS: '',
        ASKDARE_DISABLED: '',
        // Turns on the chat kept in Postgres (site/app/api/e2e-postgres) for e2e/postgres.spec.ts.
        ASKDARE_E2E_DATABASE_URL: E2E_DATABASE_URL ?? '',
        // Turns on the chat with its own file store (site/app/api/e2e-files) for e2e/files.spec.ts.
        ASKDARE_E2E_FILES: '1',
        // Turns on the live chat bot (site/e2e-live.ts, site/app/api/e2e-live) for e2e/live-chat.spec.ts.
        ASKDARE_E2E_LIVE: '1',
        // Turns on the bots for a time when nobody is available (site/app/api/e2e-unavailable)
        // for e2e/nobody-available.spec.ts.
        ASKDARE_E2E_UNAVAILABLE: '1',
        // Turns on the console with live chat (site/app/api/e2e-console) for
        // e2e/console-live.spec.ts and the Live view in e2e/visual.spec.ts, and the one with live
        // chat settings (site/app/api/e2e-settings) for e2e/console-settings.spec.ts and the
        // settings in e2e/visual.spec.ts.
        ASKDARE_E2E_CONSOLE: '1',
        // Handoffs go to the test webhook (e2e/servers/webhook.mjs), over HTTPS it trusts.
        HANDOFF_WEBHOOK_URL: WEBHOOK_URL,
        HANDOFF_WEBHOOK_SECRET: WEBHOOK_SECRET,
        NODE_EXTRA_CA_CERTS: join(WEBHOOK_CERT_DIR, 'cert.pem'),
        // The admin console with the memory store and the dashboard (e2e/admin.spec.ts).
        ADMIN_SECRET,
        // A developer, a reviewer of one bot (e2e/admin.spec.ts) and the Google account /admin
        // signs in (e2e/admin-sign-in.spec.ts), listed with a role as ADR-0034's format allows.
        ADMIN_ALLOW: `${ADMIN_USER},${REVIEWER_USER}:reviewer:docs,${LISTED_EMAIL}:owner`,
        // The console's Google sign-in on /admin, against the mock provider above.
        GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET,
        ADMIN_SESSION_SECRET,
        ADMIN_OIDC_ISSUER: MOCK_OIDC_ISSUER,
        // The daily sweep route (e2e/cron.spec.ts).
        CRON_SECRET,
        // The docs bot asks the DeepWiki stand-in above (e2e/mcp.spec.ts), never the real one.
        ASKDARE_E2E_DEEPWIKI_URL: process.env.ASKDARE_E2E_LIVE_DEEPWIKI === '1' ? '' : DEEPWIKI_URL,
        // Mission Control's APIs, from recorded JSON: no test calls the real ones.
        SPACE_WHERETHEISS_URL: `${SPACE_APIS}/wheretheiss`,
        SPACE_LAUNCH_LIBRARY_URL: `${SPACE_APIS}/launch-library`,
        SPACE_APOD_URL: `${SPACE_APIS}/apod`,
        SPACEDEVS_API_KEY: '',
        UPSTASH_REDIS_REST_URL: '',
        KV_REST_API_URL: '',
      },
    },
  ],
});
