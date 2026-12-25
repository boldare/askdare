import { join, resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import e2e from '../../playwright.config';

// The admin console's screenshots and video shots (console.spec.mjs), against the same servers as
// the e2e tests: the site's production build on the OpenAI mock, so every frame is reproducible
// and nothing in it is real. Run with `pnpm --filter askdare-recording record:console` after
// `pnpm build && pnpm --filter askdare-site run build`.
const ROOT = resolve(import.meta.dirname, '../..');
/** The site's default models (askdare.config.ts), which the mock accepts like any other. */
const MODEL = 'gpt-6.1-terra';
const TRANSCRIBE_MODEL = 'gpt-transcribe';
/** A made-up price, so the dashboard shows a cost. */
const PRICES = JSON.stringify({ [MODEL]: { input: 1.25, cachedInput: 0.125, output: 10 } });

const servers = Array.isArray(e2e.webServer) ? e2e.webServer : [];

export default defineConfig({
  testDir: '.',
  testMatch: /console\.spec\.mjs/,
  timeout: 300_000,
  reporter: 'list',
  workers: 1,
  use: { actionTimeout: 15_000 },
  projects: [{ name: 'record' }],
  // The e2e servers, started from the repository's root as playwright.config.ts starts them.
  webServer: servers.map((server) => {
    const env = { ...server.env };
    if (server.command.includes('mock-openai')) {
      // Brightloop's answers instead of the echo, and a doctor slow enough to watch.
      env['MOCK_OPENAI_ANSWERS'] = join(ROOT, 'tools/recording/console-answers.mjs');
      env['MOCK_OPENAI_DOCTOR_DELAY_MS'] = '250';
    }
    if (server.command.includes('next start')) {
      // The model names the site shows, instead of the tests' "mock-model".
      env['ASKDARE_MODEL'] = MODEL;
      env['ASKDARE_TRANSCRIBE_MODEL'] = TRANSCRIBE_MODEL;
      env['ASKDARE_ADMIN_PRICES'] = PRICES;
      // The site's own bots only, without the tests' live chat bot.
      env['ASKDARE_E2E_LIVE'] = '';
    }
    return { ...server, cwd: resolve(ROOT, server.cwd ?? '.'), env };
  }),
});
