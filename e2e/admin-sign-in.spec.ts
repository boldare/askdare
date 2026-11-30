import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { sealCookie } from '../site/app/(site)/admin/_lib/session';
import { ADMIN_SESSION_SECRET, LISTED_EMAIL, MOCK_OIDC_ISSUER } from './support/admin';

// The askdare team's sign-in to the site's console at /admin (task 0.8-s1): Google, here the mock
// provider in e2e/servers/mock-oidc.mjs, then straight on to the console with an identity token.
// The console allows 5 sign-ins a minute per address and e2e/admin.spec.ts uses 4, so this file
// opens it once; the other opens go to a stand-in (`standInConsole`). Another console sign-in in
// either file needs the budget raised for tests first.
const APP = 'http://localhost:3100';
const ADMIN = `${APP}/admin`;
const STAY = `${ADMIN}?signout`;
const CONSOLE = `${APP}/api/chat/admin`;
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

/** Serves a blank page for the console, so opening it uses none of its sign-ins and keeps the fragment. */
const standInConsole = (page: Page) =>
  page.route(CONSOLE, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Stand-in</title>' }),
  );

/** The identity token's claims, from the stand-in console's fragment. */
function identityClaims(url: string): Record<string, unknown> {
  const match = /^#identity=([^.]+)\.([^.]+)\.[^.]+$/.exec(new URL(url).hash);
  expect(match, 'an identity token in the fragment').not.toBeNull();
  return JSON.parse(Buffer.from(match?.[2] ?? '', 'base64url').toString('utf8'));
}

/** A session cookie for `email`, sealed with `secret` as the site would. */
async function sessionCookie(context: BrowserContext, email: string, secret: string) {
  await context.addCookies([
    {
      name: COOKIE,
      value: await sealCookie({ kind: 'session', email }, secret),
      domain: 'localhost',
      path: '/admin',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
  ]);
}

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

test('a listed Google account lands in the console with no secret, and signs in again after', async ({
  page,
  context,
}) => {
  // Every URL the browser asks for and every redirect: the identity token is in none of them.
  const seen: string[] = [];
  page.on('request', (request) => seen.push(request.url()));
  page.on('response', (response) => seen.push(response.headers()['location'] ?? ''));

  await page.goto(ADMIN);
  await signInButton(page).click();
  // The code flow with PKCE, asking for the email only.
  const authorize = new URL(page.url());
  expect(authorize.searchParams.get('scope')).toBe('openid email');
  expect(authorize.searchParams.get('response_type')).toBe('code');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${APP}/admin/callback`);
  const callback = page.waitForResponse((response) =>
    response.url().startsWith(`${APP}/admin/callback`),
  );
  await page.getByRole('button', { name: 'Listed', exact: true }).click();

  // The callback sets the only cookie: the session's, on /admin, HttpOnly, Secure, Lax, for at
  // most 8 hours, with the email encrypted.
  const setCookie = (await (await callback).headerValue('set-cookie')) ?? '';
  expect(setCookie).toMatch(new RegExp(`^${COOKIE}=`));
  expect(setCookie).toContain('Path=/admin');
  expect(setCookie).toMatch(/HttpOnly/i);
  expect(setCookie).toMatch(/Secure/i);
  expect(setCookie).toMatch(/SameSite=Lax/i);
  expect(setCookie).not.toContain(LISTED_EMAIL);
  expect(Number(/Max-Age=(\d+)/i.exec(setCookie)?.[1])).toBeLessThanOrEqual(8 * 60 * 60);

  // Straight on to the console, which takes the token off the address bar at once.
  await expect(page).toHaveURL(CONSOLE);
  await expect(page.getByRole('navigation', { name: 'Console', exact: true })).toBeVisible();
  expect(seen.filter((url) => /identity=|eyJ[\w-]*\.eyJ/.test(url))).toEqual([]);

  // Opening the console used the session up: the console's own Sign out then really signs out,
  // and /admin asks for Google again instead of opening the console.
  expect(await siteCookies(context)).toEqual([]);
  await page.goto(ADMIN);
  await expect(signInButton(page)).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
  await expect(page).toHaveURL(ADMIN);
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

test('a session opens the console once, then is gone; a forged session does not', async ({
  page,
  context,
}) => {
  await standInConsole(page);
  await sessionCookie(context, LISTED_EMAIL, ADMIN_SESSION_SECRET);
  await page.goto(ADMIN);
  await expect(page).toHaveURL(new RegExp(`^${CONSOLE}#identity=`));
  // A fresh 5-minute token for the listed account, for the console only.
  const claims = identityClaims(page.url());
  expect(claims).toMatchObject({ sub: LISTED_EMAIL, aud: 'askdare:admin' });
  expect(Number(claims['exp']) - Number(claims['iat'])).toBe(5 * 60);
  expect(await siteCookies(context)).toEqual([]);
  // /admin replaced itself with the console: Back leaves rather than opening the console again.
  await page.goBack();
  expect(page.url()).toBe('about:blank');

  await context.clearCookies();
  await sessionCookie(context, LISTED_EMAIL, 'another-key-that-is-long-enough-to-seal-with');
  await page.goto(ADMIN);
  await expect(signInButton(page)).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);
  await expect(page).toHaveURL(ADMIN);
});

test('/admin?signout opens nothing by itself; its button opens the console', async ({
  page,
  context,
}) => {
  await standInConsole(page);
  await sessionCookie(context, LISTED_EMAIL, ADMIN_SESSION_SECRET);
  await page.goto(STAY);
  await expect(page.getByText(`Signed in as ${LISTED_EMAIL}.`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page).toHaveURL(STAY);
  await openButton(page).click();
  await expect(page).toHaveURL(new RegExp(`^${CONSOLE}#identity=`));
  expect(identityClaims(page.url())).toMatchObject({ sub: LISTED_EMAIL });
  expect(await siteCookies(context)).toEqual([]);
});

test('an unlisted session stays on /admin, with or without ?signout', async ({ page, context }) => {
  await standInConsole(page);
  await sessionCookie(context, 'stranger@example.test', ADMIN_SESSION_SECRET);
  for (const url of [ADMIN, STAY]) {
    await page.goto(url);
    await expect(page.getByText('This account has no access.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(openButton(page)).toHaveCount(0);
    await expect(page).toHaveURL(url);
  }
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
