import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { ADMIN_SECRET, IDENTITY_SECRET } from './support/admin';

// The public demo console (0.8-e1, ADR-0034 decision 7): one click from the home page signs in
// as `demo`, a reviewer on made-up records, in a handler of its own at /api/demo. Its sign-ins
// are limited to 5 a minute per address, by the site's route and by the console: this file signs
// in twice, and the last test runs the route's limit out.
const APP = 'http://localhost:3100';
const DEMO = `${APP}/api/demo`;
const CONSOLE = `${DEMO}/admin`;
const JSON_HEADERS = { origin: APP, 'content-type': 'application/json' };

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

/** Comments the seed gives 👎 answers (site/demo-console/seed.ts). */
const DOWN_COMMENTS =
  /It didn’t say how long|Expected a yes or no|We are on Team|PLN invoices|a person, not a form/;

test('one click on the home page opens the demo console as a reviewer', async ({
  page,
  request,
}) => {
  await page.goto(APP);
  const config = page.waitForRequest(`${CONSOLE}/api/config`);
  await page.getByRole('link', { name: 'Open the demo console' }).first().click();
  await expect(consoleHeader(page)).toBeVisible();
  expect(page.url()).toBe(CONSOLE);
  // A reviewer's views: what only reads.
  await expect(consoleHeader(page).getByRole('button')).toHaveText([
    'Bots',
    'Conversations',
    'Dashboard',
  ]);
  const bots = page.getByRole('navigation', { name: 'Bots' }).getByRole('button');
  await expect(bots).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'support', exact: true })).toBeVisible();
  await expect(page.getByText('gpt-6.1-terra').first()).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // Doctor and the playground would spend: the server refuses them as if they didn't exist.
  const authorization = (await config).headers()['authorization'] ?? '';
  for (const action of ['doctor', 'message', 'delete']) {
    const refused = await request.post(`${CONSOLE}/api/${action}`, {
      headers: { ...JSON_HEADERS, authorization },
      data: { botId: 'support', text: 'Hi', conversation: 'x' },
    });
    expect(refused.status(), action).toBe(404);
  }

  // The made-up conversations, each with its transcript.
  await view(page, 'Conversations');
  const table = page.getByRole('table', { name: 'Conversations' });
  await expect(table.locator('tbody tr').first()).toBeVisible();
  await table
    .locator('tbody tr')
    .first()
    .getByRole('button', { name: /Review/ })
    .click();
  const review = page.getByRole('region', { name: /Conversation with / });
  await expect(review.getByRole('list', { name: 'Transcript' })).toBeVisible();
  await expect(review.getByRole('listitem').first()).not.toBeEmpty();
  // Nothing to change: no delete, no playground.
  await expect(page.getByRole('button', { name: /Delete/ })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);

  await view(page, 'Dashboard');
  const dashboard = page.locator('.askdare-dashboard');
  const tile = (label: string) =>
    dashboard.locator('.ad-tile').filter({ has: page.getByText(label, { exact: true }) });
  for (const label of ['Turns', 'New conversations', 'Leads', 'Handoffs']) {
    await expect(tile(label).locator('strong'), label).not.toHaveText('0');
  }
  await expect(tile('Cost').locator('strong')).not.toHaveText(/no price/);
  await dashboard.getByRole('button', { name: '👎 answers' }).click();
  await expect(dashboard.getByText(DOWN_COMMENTS).first()).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // Prompt versions (ADR-0039) compare within one bot. The demo's bots name none: one row, `default`.
  await dashboard.getByRole('button', { name: 'Versions' }).click();
  await expect(dashboard.getByText('Pick a bot to compare its prompt versions.')).toBeVisible();
  await dashboard.locator('label', { hasText: /^Bot/ }).locator('select').selectOption('support');
  const versions = dashboard.getByRole('table');
  await expect(versions.getByRole('rowheader')).toHaveText(['default']);
  await expect(versions.getByRole('row').nth(1)).toContainText(/n=[1-9]/);
  await expect(dashboard.locator('label', { hasText: /^Version/ }).locator('option')).toHaveText([
    'All versions',
    'default',
  ]);
  expect(await axe(page)).toEqual([]);
});

test('the demo handler serves its console only, to its own user only', async ({ request }) => {
  // No chat: nobody can talk to the demo's bots or add a real conversation to its records.
  for (const path of ['/widget.js?bot=support', '/embed/support', '/config?bot=support']) {
    expect((await request.get(`${DEMO}${path}`)).status(), path).toBe(404);
  }
  const session = await request.post(`${DEMO}/session`, {
    headers: JSON_HEADERS,
    data: { botId: 'support' },
  });
  expect(session.status()).toBe(404);

  // ADMIN_SECRET doesn't sign in here: the demo has one user, a reviewer.
  const secret = await request.post(`${CONSOLE}/api/session`, {
    headers: JSON_HEADERS,
    data: { secret: ADMIN_SECRET },
  });
  expect(secret.status()).toBe(401);

  // The demo's token is signed with a secret of its own, not the site's IDENTITY_SECRET, so the
  // site's console can't take it. Checked here rather than by signing in there: e2e/admin.spec.ts
  // and e2e/admin-sign-in.spec.ts, running alongside, use up that console's 5 sign-ins a minute.
  const redirect = await request.get(`${APP}/demo-console`, { maxRedirects: 0 });
  expect(redirect.status()).toBe(303);
  expect(redirect.headers()['cache-control']).toContain('no-store');
  const location = redirect.headers()['location'] ?? '';
  expect(location).toMatch(/^\/api\/demo\/admin#identity=[\w-]+\.[\w-]+\.[\w-]+$/);
  const [header = '', payload = '', signature] = location
    .slice(location.indexOf('=') + 1)
    .split('.');
  expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({
    sub: 'demo',
    aud: 'askdare:admin',
  });
  expect(signature).not.toBe(
    createHmac('sha256', IDENTITY_SECRET).update(`${header}.${payload}`).digest('base64url'),
  );

  // And a token the site's own IDENTITY_SECRET signs for `demo` doesn't open the demo.
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'demo', aud: 'askdare:admin', iat: now, exp: now + 60 })}`;
  const siteToken = `${unsigned}.${createHmac('sha256', IDENTITY_SECRET).update(unsigned).digest('base64url')}`;
  const forged = await request.post(`${CONSOLE}/api/session`, {
    headers: JSON_HEADERS,
    data: { identity: siteToken },
  });
  expect(forged.status()).toBe(401);
});

test('the sign-in route is limited like any sign-in', async ({ request }) => {
  // The two tests above used two of the 5 a minute.
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    statuses.push((await request.get(`${APP}/demo-console`, { maxRedirects: 0 })).status());
  }
  expect(statuses).toContain(429);
  expect(statuses.filter((status) => status === 303).length).toBeLessThanOrEqual(5);
});
