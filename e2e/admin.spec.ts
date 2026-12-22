import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { ADMIN_SECRET, IDENTITY_SECRET, REVIEWER_USER } from './support/admin';

// The owners' console at /api/chat/admin (ADR-0032) with the memory admin store and the
// @boldare/askdare-admin dashboard: who gets in and who doesn't, an owner's delete (0.8-a2), the
// Tests view and a reviewer's draft of a test case from a 👎 answer (0.8-q4). The Tests view runs
// in the owner's session, which holds every developer's action, rather than in a sign-in of its
// own: the sign-in budget below is spent (the roles themselves are unit-tested per action).
// Sign-ins are limited to 5 a minute per address, and the files can run in the same minute: this
// file signs in four times and e2e/admin-sign-in.spec.ts once, five in all. Keep it at that.
const APP = 'http://localhost:3100';
const CONSOLE = `${APP}/api/chat/admin`;

/** An identity token as the app's own admin page would sign it (ADR-0009, audience `askdare:admin`). */
function adminToken(user: string, audience = 'askdare:admin'): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: user, aud: audience, iat: now, exp: now + 300 };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${unsigned}.${createHmac('sha256', IDENTITY_SECRET).update(unsigned).digest('base64url')}`;
}

async function signInWithSecret(page: Page, secret: string): Promise<void> {
  await page.getByLabel('Admin secret').fill(secret);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** The console's views, there only once signed in. */
const consoleHeader = (page: Page): Locator =>
  page.getByRole('navigation', { name: 'Console', exact: true });
const view = (page: Page, name: string): Promise<void> =>
  consoleHeader(page).getByRole('button', { name, exact: true }).click();

/** axe's findings up to WCAG 2.2 AA (as e2e/a11y.spec.ts), in light and dark. */
async function axe(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    found.push(
      ...violations.map(
        (violation) =>
          `${colorScheme} ${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
      ),
    );
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: null });
  return found;
}

test('the console page and its API refuse what has no session', async ({ page, request }) => {
  const response = await page.goto(CONSOLE);
  const headers = response?.headers() ?? {};
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-robots-tag']).toBe('noindex');
  await expect(page.getByRole('heading', { name: 'askdare Admin console' })).toBeVisible();

  // Every API request needs the admin token: there is no GET that returns data.
  const config = await request.post(`${CONSOLE}/api/config`, {
    headers: { origin: APP, 'content-type': 'application/json' },
    data: {},
  });
  expect(config.status()).toBe(401);
  const dashboard = await request.post(`${CONSOLE}/api/dashboard/days`, {
    headers: { origin: APP, 'content-type': 'application/json' },
    data: {},
  });
  expect(dashboard.status()).toBe(401);
});

test('a wrong ADMIN_SECRET is refused; the right one opens the console and its dashboard', async ({
  page,
}) => {
  // Something for the dashboard to count: a turn and a handoff, on Mission Control, which few other
  // tests chat with, so the conversation is easy to find below.
  await page.goto(`${APP}/api/chat/embed/space`);
  await page.getByRole('textbox', { name: 'Type your message…' }).fill('Is there a free plan?');
  await page.getByRole('textbox', { name: 'Type your message…' }).press('Enter');
  await expect(
    page.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toHaveAttribute('data-status', 'done');
  await page.getByRole('button', { name: 'Talk to a person' }).click();
  const form = page.getByRole('form', { name: 'Talk to a person' });
  await form.getByLabel('Name').fill('Eve');
  await form.getByLabel('Email').fill('eve.admin-test@example.com');
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('[data-ask-part="form-done"]')).toContainText('Done.');

  await page.goto(CONSOLE);
  // The eye shows what was typed, and hides it again.
  const secret = page.getByLabel('Admin secret');
  const reveal = page.getByRole('button', { name: 'Show secret' });
  await secret.fill('typed');
  await reveal.click();
  await expect(secret).toHaveAttribute('type', 'text');
  await expect(reveal).toHaveAttribute('aria-pressed', 'true');
  await reveal.click();
  await expect(secret).toHaveAttribute('type', 'password');
  await signInWithSecret(page, 'not-the-admin-secret-but-just-as-long-1234');
  // Says what to check, and nothing about the secret itself.
  await expect(page.getByRole('alert')).toHaveText(/That secret didn’t work\. Check ADMIN_SECRET/);
  await expect(consoleHeader(page)).toHaveCount(0);
  // The field is emptied, so the secret doesn't stay on the page.
  await expect(page.getByLabel('Admin secret')).toHaveValue('');

  await signInWithSecret(page, ADMIN_SECRET);
  await expect(consoleHeader(page)).toBeVisible();
  // The resolved configuration, one bot at a time: the first, then another from the bot list.
  await expect(page.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Bots' })
    .getByRole('button', { name: /^space/ })
    .click();
  await expect(page.getByRole('heading', { name: 'space', exact: true })).toBeVisible();
  const limits = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^Limits/ }) });
  await expect(limits.getByText('Max output tokens')).toBeHidden();
  await limits.locator('summary').click();
  await expect(limits.getByText('Max output tokens')).toBeVisible();
  // A form's fields read as a table, one row per field.
  const forms = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^Forms/ }) });
  await forms.locator('summary').click();
  await expect(forms.getByRole('rowheader', { name: 'email' }).first()).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // Doctor shows each bot as it is checked, then a summary.
  await view(page, 'Doctor');
  await page.getByRole('button', { name: 'Run doctor' }).click();
  await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^Checked (\d+) of \1 bots$/)).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: /checks out|need attention/ }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // The playground renders answers as the chat does: Markdown, never HTML (the mock echoes).
  await view(page, 'Playground');
  await page.getByLabel('Message to demo').fill('Is **this** bold? <b>raw</b>');
  await page.getByLabel('Message to demo').press('Enter');
  const answer = page.locator('.ac-msg-assistant').last();
  await expect(answer.locator('strong')).toHaveText('this');
  await expect(answer).toContainText('raw');
  await expect(answer.locator('b')).toHaveCount(0);
  expect(await axe(page)).toEqual([]);

  // The Tests view runs site/console-cases/demo.eval.json through the eval path (0.8-q4). The mock
  // echoes, so the first case passes and the second fails on its facts.
  await view(page, 'Tests');
  const cases = page.locator('.ac-case');
  await expect(cases).toHaveCount(2);
  await expect(cases.first()).toContainText('console/free-plan');
  await page.getByRole('button', { name: 'Run all 2' }).click();
  await expect(page.getByRole('status').filter({ hasText: /passed ·/ })).toHaveText(
    '1 passed · 1 failed · 0 not run',
    { timeout: 30_000 },
  );
  await expect(cases.first().locator('.ac-status-ok')).toBeVisible();
  await expect(cases.first().locator('.ac-case-answer')).toContainText(
    'You said: Is there a free plan?',
  );
  const failing = cases.nth(1);
  await expect(failing.locator('.ac-status-fail')).toBeVisible();
  await expect(failing.getByRole('row', { name: /facts/ })).toContainText('Failed');
  expect(await axe(page)).toEqual([]);

  // The visitor's conversation above, with where the handoff happened.
  await view(page, 'Conversations');
  const rows = page.getByRole('row').filter({ has: page.getByText('space', { exact: true }) });
  await expect(rows.first()).toBeVisible();
  const review = page.getByRole('region', { name: /Conversation with space/ });
  for (let index = 0; index < (await rows.count()); index += 1) {
    await rows
      .nth(index)
      .getByRole('button', { name: /Review/ })
      .click();
    await expect(review.getByRole('list', { name: 'Transcript' })).toBeVisible();
    if ((await review.getByText('Is there a free plan?', { exact: true }).count()) > 0) break;
  }
  await expect(review.getByText('Is there a free plan?', { exact: true })).toBeVisible();
  await expect(review.getByText(/^Handoff /)).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // An owner deletes it for a deletion request (0.8-a2): asked first, and Cancel keeps it.
  const listed = page.getByRole('table', { name: 'Conversations' }).locator('tbody tr');
  const before = await listed.count();
  const remove = review.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  const confirm = page.getByRole('dialog', { name: 'Delete this conversation?' });
  await expect(confirm).toContainText('This can’t be undone.');
  await expect(confirm).toContainText('the files the visitor attached');
  expect(await axe(page)).toEqual([]);
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();
  await expect(remove).toBeFocused();
  await remove.click();
  await confirm.getByRole('button', { name: 'Delete conversation' }).click();
  await expect(
    page.getByText('The conversation was deleted, with its records and files.'),
  ).toBeFocused();
  await expect(review).toBeHidden();
  await expect(listed).toHaveCount(before - 1);

  await view(page, 'Dashboard');
  const dashboard = page.locator('.askdare-dashboard');
  await expect(dashboard.getByRole('navigation', { name: 'Dashboard views' })).toBeVisible();
  const tile = (label: string) =>
    dashboard.locator('.ad-tile').filter({ has: page.getByText(label, { exact: true }) });
  await expect(tile('Handoffs').locator('strong')).not.toHaveText('0');
  await expect(tile('Turns').locator('strong')).not.toHaveText('0');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Admin secret')).toBeVisible();
});

test('an identity token signs in a listed user only, with their role and bots', async ({
  page,
  request,
}) => {
  // Someone the app signed in, but not in `admin.console.allow`.
  await page.goto(`${CONSOLE}#identity=${adminToken('someone-else')}`);
  await expect(page.getByRole('alert')).toHaveText(/This sign-in link didn’t work/);
  await expect(consoleHeader(page)).toHaveCount(0);
  // The token leaves the address bar at once.
  expect(new URL(page.url()).hash).toBe('');

  // A visitor rates a `docs` answer 👎, with personal data in their question and a comment.
  await page.goto(`${APP}/api/chat/embed/docs`);
  const box = page.getByRole('textbox', { name: 'Type your message…' });
  await box.fill('I am eve.draft@example.com, order 12345678. Can I pay yearly?');
  await box.press('Enter');
  const rated = page.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await expect(rated).toHaveAttribute('data-status', 'done');
  await rated.getByRole('button', { name: 'Not helpful' }).click();
  await page.getByLabel('What went wrong?').fill('It never said whether yearly billing exists.');
  const rating = page.waitForResponse((response) => response.url().endsWith('/feedback'));
  await page.getByRole('button', { name: 'Send feedback' }).click();
  expect((await rating).status()).toBe(204);

  // A new page load: a change of the fragment alone isn't one. A reviewer limited to `docs`
  // (ADR-0034): what only reads, of that bot only.
  await page.goto('about:blank');
  const config = page.waitForRequest(`${CONSOLE}/api/config`);
  await page.goto(`${CONSOLE}#identity=${adminToken(REVIEWER_USER)}`);
  await expect(consoleHeader(page)).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  const views = consoleHeader(page).getByRole('button');
  await expect(views).toHaveText(['Bots', 'Conversations', 'Dashboard']);
  const bots = page.getByRole('navigation', { name: 'Bots' }).getByRole('button');
  await expect(bots).toHaveCount(1);
  await expect(bots).toContainText('docs');
  await expect(page.getByRole('heading', { name: 'docs', exact: true })).toBeVisible();

  // The server refuses what the page hides, as if the action didn't exist.
  const authorization = (await config).headers()['authorization'] ?? '';
  for (const action of ['doctor', 'message', 'delete-conversation']) {
    const refused = await request.post(`${CONSOLE}/api/${action}`, {
      headers: { origin: APP, 'content-type': 'application/json', authorization },
      data: { botId: 'demo', text: 'Hi' },
    });
    expect(refused.status(), action).toBe(404);
  }

  await view(page, 'Conversations');
  const table = page.getByRole('table', { name: 'Conversations' });
  const empty = page.getByText('No conversations here yet');
  await expect(table.or(empty)).toBeVisible();
  if (await table.isVisible()) {
    await expect(table.locator('tbody .ac-chip')).toHaveText(
      new Array(await table.locator('tbody tr').count()).fill('docs'),
    );
  }
  // One bot: nothing to pick.
  await expect(page.getByRole('combobox', { name: 'Bot', exact: true })).toHaveCount(0);
  // A reviewer reads a review, and can't delete it.
  // Each wait below is for the response of the request the step itself sends: the page opens a
  // review in an effect after the click, so a review still on its way would otherwise land later,
  // while the draft is open.
  const review = () =>
    page.waitForResponse((response) => response.url().endsWith('/api/conversation'));
  if (await table.isVisible()) {
    const opened = review();
    await table
      .getByRole('button', { name: /Review/ })
      .first()
      .click();
    await opened;
    await expect(page.getByRole('region', { name: /Conversation with docs/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  }

  // A reviewer drafts a test case from the 👎 answer above (ADR-0035, decision 2): scrubbed, with
  // the comment and the answer beside the draft, never in it; copied or downloaded, never sent.
  // The list's references are sealed per fetch, so the filtered list's row opens the review again.
  const listed = page.waitForResponse((response) => response.url().endsWith('/api/conversations'));
  await page.getByRole('combobox', { name: 'Show' }).selectOption('down');
  await listed;
  const loaded = review();
  await table
    .getByRole('button', { name: /Review/ })
    .first()
    .click();
  await loaded;
  const reviewed = page.getByRole('region', { name: /Conversation with docs/ });
  await expect(reviewed.getByText('Rated 👎 by the visitor')).toBeVisible();
  await expect(reviewed).toContainText('It never said whether yearly billing exists.');
  const requests: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST') requests.push(new URL(sent.url()).pathname);
  });
  await reviewed.getByRole('button', { name: 'Draft a test case' }).click();
  const draft = page.getByRole('dialog', { name: 'Draft a test case' });
  await expect(draft).toBeVisible();
  const json = draft.locator('pre');
  await expect(json).toContainText('"draft": true');
  await expect(json).toContainText('I am [email], order [number]. Can I pay yearly?');
  await expect(json.locator('mark')).toHaveText(['[email]', '[number]']);
  for (const leaked of ['eve.draft', '12345678', 'yearly billing exists', 'You said']) {
    await expect(json).not.toContainText(leaked);
  }
  await expect(draft.locator('.ac-draft-ref')).toContainText(
    'It never said whether yearly billing exists.',
  );
  expect(await axe(page)).toEqual([]);
  const download = page.waitForEvent('download');
  await draft.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('docs-draft.eval.json');
  const saved = JSON.parse(await readFile((await file.path()) ?? '', 'utf8')) as {
    bot: string;
    cases: { turns: string[]; expect: object; draft: boolean }[];
  };
  expect(saved.bot).toBe('docs');
  expect(saved.cases[0]).toEqual(
    expect.objectContaining({
      turns: ['I am [email], order [number]. Can I pay yearly?'],
      expect: {},
      draft: true,
    }),
  );
  await draft.getByRole('button', { name: 'Close' }).click();
  await expect(draft).toBeHidden();
  // Nothing about the draft reached the server.
  expect(requests).toEqual([]);

  await view(page, 'Dashboard');
  const dashboard = page.locator('.askdare-dashboard');
  await expect(dashboard.locator('label', { hasText: /^Bot/ }).locator('option')).toHaveText([
    'All bots',
    'docs',
  ]);
  expect(await axe(page)).toEqual([]);
});
