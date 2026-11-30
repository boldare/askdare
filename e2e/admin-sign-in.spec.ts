import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { sealCookie } from '../site/app/(site)/admin/_lib/session';
import { ADMIN_SESSION_SECRET, LISTED_EMAIL, MOCK_OIDC_ISSUER } from './support/admin';

// The askdare team's sign-in to the site's console at /admin (task 0.8-s1): Google, here the mock
// provider in e2e/servers/mock-oidc.mjs, then an identity token for the console. The console allows
// 5 sign-ins a minute per address and e2e/admin.spec.ts uses 4, so this file opens it once;
// another console sign-in in either file needs the budget raised for tests first.
const APP = 'http://localhost:3100';
const ADMIN = `${APP}/admin`;
const COOKIE = '__Secure-askdare-admin';

const signInButton = (page: Page) => page.getByRole('button', { name: 'Sign in with Google' });
const openButton = (page: Page) => page.getByRole('button', { name: 'Open the console' });

/** Through the provider's page as `account` (a button there), back to /admin. */
async function signInAs(page: Page, account: string): Promise<void> {
  await page.goto(ADMIN);
  await signInButton(page).click();
  await expect(page).toHaveURL(new RegExp(`^${MOCK_OIDC_ISSUER}/authorize\\?`));
  await page.getByRole('button', { name: account, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^${ADMIN}(\\?|$)`));
}

/** Every cookie the browser holds, whatever its path. */
const siteCookies = (context: BrowserContext) => context.cookies();

test('/admin signed out offers Google, sets no cookie and sends the admin headers', async ({
  page,
  context,
}) => {
  const response = await page.goto(ADMIN);
  const headers = response?.headers() ?? {};
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-robots-tag']).toContain('noindex');
  expect(headers['set-cookie']).toBeUndefined();
  await expect(page.getByRole('heading', { name: 'Admin console' })).toBeVisible();
  await expect(signInButton(page)).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
  expect(await page.locator('meta[name="robots"]').getAttribute('content')).toContain('noindex');
  expect(await siteCookies(context)).toEqual([]);
});

test('a listed Google account opens the console with no secret, then signs out', async ({
  page,
  context,
}) => {
  await page.goto(ADMIN);
  await signInButton(page).click();
  // The code flow with PKCE, asking for the email only.
  const authorize = new URL(page.url());
  expect(authorize.searchParams.get('scope')).toBe('openid email');
  expect(authorize.searchParams.get('response_type')).toBe('code');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${APP}/admin/callback`);
  await page.getByRole('button', { name: 'Listed', exact: true }).click();
  await expect(page).toHaveURL(ADMIN);
  await expect(page.getByText(`Signed in as ${LISTED_EMAIL}.`)).toBeVisible();

  // The only cookie: the session's, on /admin, HttpOnly, Secure, Lax, for at most 8 hours.
  const cookies = await siteCookies(context);
  expect(cookies.map((cookie) => cookie.name)).toEqual([COOKIE]);
  const [cookie] = cookies;
  expect(cookie).toMatchObject({ path: '/admin', httpOnly: true, secure: true, sameSite: 'Lax' });
  expect(cookie?.value).not.toContain(LISTED_EMAIL);
  expect(cookie?.expires ?? 0).toBeLessThanOrEqual(Date.now() / 1000 + 8 * 60 * 60 + 5);
  // Not sent to the chat route or the rest of the site.
  expect(await context.cookies(`${APP}/api/chat/admin`)).toEqual([]);
  expect(await context.cookies(`${APP}/`)).toEqual([]);

  // The console opens with the identity token in the fragment, which it removes at once.
  await openButton(page).click();
  await expect(page).toHaveURL(`${APP}/api/chat/admin`);
  await expect(page.getByRole('navigation', { name: 'Console', exact: true })).toBeVisible();

  await page.goto(ADMIN);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(signInButton(page)).toBeVisible();
  expect(await siteCookies(context)).toEqual([]);
});

test('an unlisted account is told it has no access, with no way to the console', async ({
  page,
  context,
}) => {
  await signInAs(page, 'Stranger');
  await expect(page.getByText('This account has no access.')).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
  await expect(page.locator('a[href^="/api/chat/admin"]')).toHaveCount(0);
  // No hint of who does have access.
  await expect(page.locator('body')).not.toContainText(LISTED_EMAIL);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(signInButton(page)).toBeVisible();
  expect(await siteCookies(context)).toEqual([]);
});

test('an unverified email is refused even when it is listed, and keeps no session', async ({
  page,
  context,
}) => {
  await signInAs(page, 'Unverified');
  await expect(page).toHaveURL(`${ADMIN}?error=unverified`);
  await expect(page.getByText('This account has no access.')).toBeVisible();
  await expect(signInButton(page)).toBeVisible();
  expect(await siteCookies(context)).toEqual([]);
});

test('a sign-in cancelled at the provider, or a callback nobody started, fails', async ({
  page,
}) => {
  await signInAs(page, 'Cancel');
  await expect(page).toHaveURL(`${ADMIN}?error=failed`);
  await expect(page.getByText("That sign-in didn't work. Try again.")).toBeVisible();

  await page.goto(`${APP}/admin/callback?code=forged&state=forged`);
  await expect(page).toHaveURL(`${ADMIN}?error=failed`);
  await expect(signInButton(page)).toBeVisible();
});

test('a session made by the test with the site key works; a forged one does not', async ({
  page,
  context,
}) => {
  const cookie = (value: string) => ({
    name: COOKIE,
    value,
    domain: 'localhost',
    path: '/admin',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax' as const,
  });
  await context.addCookies([
    cookie(await sealCookie({ kind: 'session', email: LISTED_EMAIL }, ADMIN_SESSION_SECRET)),
  ]);
  await page.goto(ADMIN);
  await expect(page.getByText(`Signed in as ${LISTED_EMAIL}.`)).toBeVisible();
  await expect(openButton(page)).toBeVisible();

  await context.clearCookies();
  await context.addCookies([
    cookie(
      await sealCookie(
        { kind: 'session', email: LISTED_EMAIL },
        'another-key-that-is-long-enough-to-seal-with',
      ),
    ),
  ]);
  await page.goto(ADMIN);
  await expect(signInButton(page)).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
});

test('sign-in and sign-out refuse posts from other origins', async ({ request }) => {
  for (const path of ['/admin/sign-in', '/admin/sign-out']) {
    const foreign = await request.post(`${APP}${path}`, {
      headers: { origin: 'http://127.0.0.1:4100' },
      maxRedirects: 0,
    });
    expect(foreign.status()).toBe(403);
    expect(foreign.headers()['set-cookie']).toBeUndefined();
  }
});
