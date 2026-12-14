import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { DEEPWIKI_ANSWER, deepwikiCalls } from './support/deepwiki';

// The docs bot asks DeepWiki's MCP server about askdare's source when the docs don't answer
// (site/deepwiki.ts, docs/recipe-mcp.md). Here a stand-in serves DeepWiki's definition of the
// tool (e2e/servers/deepwiki.mjs); with ASKDARE_E2E_LIVE_DEEPWIKI=1 the site uses the real server,
// and only the doctor test runs: the nightly check that the pinned fingerprint still matches.
const APP = 'http://localhost:3100';
const MOCK_OPENAI = 'http://127.0.0.1:4110';
const LIVE = process.env.ASKDARE_E2E_LIVE_DEEPWIKI === '1';
/** The site's CHAT_SECRET in playwright.config.ts: doctor signs its request with it. */
const CHAT_SECRET = 'e2e-secret-that-is-long-enough-for-tests';
const FINGERPRINT = 'sha256:d8676b264e2cf481676f220907cf3d11';

test.describe('a code question', () => {
  // Before any fixture, so the nightly run needs no browser.
  test.skip(LIVE, 'Needs the stand-in and the mock model.');

  test('the docs bot asks DeepWiki about askdare and answers from it', async ({ page }) => {
    const question = `How does the handler check the token? (${randomUUID()})`;
    await page.goto(`${APP}/api/chat/embed/docs`);
    const box = page.getByRole('textbox', { name: 'Type your message…' });
    await box.fill(`${question} [deepwiki]`);
    await box.press('Enter');
    const reply = page.locator('[data-ask-part="message"][data-role="assistant"]').last();
    await expect(reply).toHaveAttribute('data-status', 'done');
    // The mock model quotes the result only when askdare wrapped it as untrusted data.
    await expect(reply).toContainText(
      `From askdare's source, through DeepWiki: ${DEEPWIKI_ANSWER}`,
    );

    // One call, about askdare's repository, with the model's question.
    const calls = (await deepwikiCalls()).filter((call) => call.args['question'] === question);
    expect(calls).toEqual([
      { name: 'ask_wiki_question', args: { repoName: 'boldare/askdare', question } },
    ]);

    // The model is told to search and cite the docs first, and that DeepWiki answers about askdare.
    const requests = (await (await fetch(`${MOCK_OPENAI}/debug/requests`)).json()) as {
      instructions: string;
      input: string;
    }[];
    const asked = requests.find((request) => request.input.includes(question));
    expect(asked?.instructions).toContain('Search the askdare documentation first');
    expect(asked?.instructions).toContain("It answers from askdare's source (boldare/askdare).");

    // DeepWiki sends its answer as text and as structuredContent: the model reads it once.
    const answered = requests.filter((request) => request.input.includes(DEEPWIKI_ANSWER));
    expect(answered.length).toBeGreaterThan(0);
    for (const request of answered) {
      expect(request.input.split(DEEPWIKI_ANSWER)).toHaveLength(2);
    }
  });
});

test("doctor's MCP checks pass, with the pinned fingerprint", async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'askdare-e2e-doctor-'));
  const envFile = join(dir, '.env');
  writeFileSync(
    envFile,
    `CHAT_SECRET=${CHAT_SECRET}\nOPENAI_API_KEY=sk-e2e-not-a-real-key\nASKDARE_MODEL=mock-model\n`,
  );
  const run = async (): Promise<string> => {
    // doctor exits 1 on any problem of the whole app; only the docs bot's MCP lines count here.
    const result = await promisify(execFile)(
      process.execPath,
      [
        join('..', 'packages', 'askdare', 'dist', 'cli.js'),
        'doctor',
        '--url',
        APP,
        '--env-file',
        envFile,
      ],
      { cwd: 'site', timeout: 90_000 },
    ).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
    return result.stdout;
  };
  // The app runs one doctor at a time, and admin.spec.ts runs one too.
  let output = await run();
  for (let attempt = 0; attempt < 3 && !output.includes('MCP server "deepwiki"'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    output = await run();
  }
  const lines = output.split('\n').filter((line) => line.includes('MCP server "deepwiki"'));
  expect(lines, output).toEqual([
    expect.stringMatching(/✓ MCP server "deepwiki" is reachable and lists \d+ tools\.$/),
    expect.stringMatching(/✓ MCP server "deepwiki" lists every tool in allow\.$/),
    expect.stringMatching(
      new RegExp(`✓ MCP server "deepwiki" fingerprints: ask_wiki_question ${FINGERPRINT}$`),
    ),
  ]);
});
