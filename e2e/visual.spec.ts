import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { ADMIN_SECRET, IDENTITY_SECRET } from './support/admin';

// Every preset in both schemes and every state the gallery renders (ADR-0008).
const APP = 'http://localhost:3100/api/chat/embed/demo';
const PRESETS = ['halo', 'aura', 'sage', 'care'] as const;
const SCHEMES = ['light', 'dark'] as const;
const STATES = [
  'welcome',
  'conversation',
  'streaming',
  'attachments',
  'error',
  'listening',
  'feedback',
  'replies',
  'replies-composer',
  'handoff',
  'form',
  'form-errors',
  'approval',
  'approval-answered',
  'live-waiting',
  'live',
  'live-ended',
  'times',
  'live-missed-form',
  'live-missed-message',
  'handoff-message',
  'handoff-message-link',
  'handoff-form-message',
  'handoff-link',
  'handoff-hidden',
];

async function render(page: Page, query: Record<string, string>): Promise<void> {
  await page.goto(`${APP}?${new URLSearchParams(query)}`);
  await page.locator('[data-ask-part="panel"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
}

for (const preset of PRESETS) {
  for (const scheme of SCHEMES) {
    test(`${preset} ${scheme} in the panel`, async ({ page }) => {
      await page.setViewportSize({ width: 400, height: 640 });
      for (const state of STATES) {
        await render(page, { gallery: state, preset, scheme });
        await expect(page).toHaveScreenshot(`${preset}-${scheme}-${state}.png`);
      }
    });
  }

  test(`${preset} on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const scheme of SCHEMES) {
      await render(page, { gallery: 'welcome', preset, scheme });
      await expect(page).toHaveScreenshot(`${preset}-${scheme}-welcome-mobile.png`);
    }
  });
}

// The same look inside a page, without the iframe (ADR-0011): the theme, fonts and skin arrive as
// stylesheets of the page. (That a CSS reset on the page changes nothing in the chat is checked on
// computed styles in inline.spec.ts: a reset's text-size-adjust on <html> alone moves a few
// hundred antialiasing pixels.)
test('the chat inside a page', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto('http://localhost:3100/inline');
  const chat = page.locator('.inline-chat');
  await expect(chat.getByRole('textbox')).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  // On whole pixels, wherever the page's own text put the chat.
  await page.addStyleTag({
    content: '.inline-chat { position: fixed; top: 0; left: 0; width: 832px; }',
  });
  await expect(chat).toHaveScreenshot('inline-welcome.png');
});

// A tool card (ADR-0017) under an answer inside a page: the site's component, spaced by the skin.
test('a tool card inside a page', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto('http://localhost:3100/inline');
  const chat = page.locator('.inline-chat');
  await chat.getByRole('textbox').fill('What time is it? [card]');
  await chat.getByRole('textbox').press('Enter');
  const reply = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  await expect(reply.locator('[data-ask-part="tool-result"]')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  // The answer's width follows its text, whose conversation ID and time change on every run. The
  // card's masked date fills its line on some days ("Wednesday 30 December"), and the clock's digits
  // then decide whether it wraps, so it stays on one line while it is captured.
  await page.addStyleTag({
    content: `.inline-chat { position: fixed; top: 0; left: 0; width: 832px; }
      .inline-chat [data-role="assistant"] [data-ask-part="message-body"] { width: 420px; }
      .inline-chat [data-card-time] { overflow: hidden; white-space: nowrap; }`,
  });
  await expect(reply).toHaveScreenshot('inline-tool-card.png', {
    mask: [reply.locator('[data-card-time]'), reply.locator('[data-ask-part="bubble"]')],
  });
});

// A tool call to approve (ADR-0038) inside a page, in each of its states: the React entry's look
// of the card the gallery shows in the iframe.
test('approval cards inside a page', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await page.goto('http://localhost:3100/inline');
  const chat = page.locator('.inline-chat');
  const answers = chat.locator('[data-ask-part="message"][data-role="assistant"]');
  /** Sends a message and waits for its answer. */
  const send = async (text: string): Promise<void> => {
    const before = await answers.count();
    await chat.getByRole('textbox').fill(text);
    await chat.getByRole('textbox').press('Enter');
    await expect(answers).toHaveCount(before + 1);
    await expect(answers.last()).toHaveAttribute('data-status', 'done');
  };
  const latest = () => chat.locator('[data-ask-part="tool-approval"]').last();
  await page.evaluate(() => document.fonts.ready);
  await send('Book us a call on Tuesday at 10:00 [book]');
  await expect(latest()).toHaveScreenshot('inline-approval-pending.png');
  let before = await answers.count();
  await latest().getByRole('button', { name: 'Approve' }).click();
  await expect(latest()).toHaveAttribute('data-state', 'approved');
  await expect(answers).toHaveCount(before + 1);
  await expect(answers.last()).toHaveAttribute('data-status', 'done');
  await expect(latest()).toHaveScreenshot('inline-approval-approved.png');
  await send('And another one [book]');
  before = await answers.count();
  await latest().getByRole('button', { name: 'Decline' }).click();
  await expect(latest()).toHaveAttribute('data-state', 'declined');
  await expect(answers).toHaveCount(before + 1);
  await expect(answers.last()).toHaveAttribute('data-status', 'done');
  await expect(latest()).toHaveScreenshot('inline-approval-declined.png');
  await send('One more [book]');
  await send('Never mind.');
  await expect(latest()).toHaveAttribute('data-state', 'expired');
  await expect(latest()).toHaveScreenshot('inline-approval-expired.png');
});

// The owners' console (ADR-0032) as it opens, before sign-in: the page the site's ADMIN_SECRET
// turns on, in light and dark.
test('the admin console sign-in', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('http://localhost:3100/api/chat/admin');
    await expect(page.getByLabel('Admin secret')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(
      colorScheme === 'light' ? 'admin-console-sign-in.png' : 'admin-console-sign-in-dark.png',
    );
  }
});

// Signed in: the bots' configuration (the same on every run) on a laptop and a phone, and a doctor
// run against the mock. Conversations and the dashboard show dates and live counts, which
// e2e/admin.spec.ts checks instead. One sign-in, under the console's limit of 5 a minute.
test('the admin console views', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://localhost:3100/api/chat/admin');
  await page.getByLabel('Admin secret').fill(ADMIN_SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('admin-console-bots.png');

  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page).toHaveScreenshot('admin-console-bots-phone.png');

  // The handoff and the forms, opened: settings, then a form's fields as a table.
  await page.setViewportSize({ width: 1280, height: 900 });
  const section = (name: string) =>
    page.locator('details').filter({ has: page.locator('summary', { hasText: name }) });
  for (const name of ['Handoff', 'Forms']) {
    await section(name).locator('summary').click();
    await expect(section(name)).toHaveScreenshot(`admin-console-bots-${name.toLowerCase()}.png`);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await page
    .getByRole('navigation', { name: 'Console', exact: true })
    .getByRole('button', { name: 'Doctor', exact: true })
    .click();
  await page.getByRole('button', { name: 'Run doctor' }).click();
  await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveScreenshot('admin-console-doctor.png');
});

// The console's Live view (ADR-0055), on the e2e console route (site/app/api/e2e-console) as the
// reviewer of its `console-visual` bot: a chat with the visitor's message, a reply and a draft, on
// a laptop in light and dark and on a phone. Waits and times move with the clock, so
// their text is hidden: the console gives every <time> one width, and a row's wait goes with the
// rest of its line, whose text moves with it. No masks, which would also cover the controls above
// the thread for a time scrolled out of it. One sign-in, under the route's limit of 5 a minute.
test('the admin console Live view', async ({ browser, page }) => {
  test.setTimeout(120_000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: 'e2e-visual', name: 'Tom', aud: 'askdare:admin', iat: now, exp: now + 300 };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  const identity = `${unsigned}.${createHmac('sha256', IDENTITY_SECRET).update(unsigned).digest('base64url')}`;
  const route = 'http://localhost:3100/api/e2e-console';
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${route}/admin#identity=${identity}`);

  // A chat an earlier attempt left would change the picture: end it, or take it off the list.
  const rows = page.locator('.ac-live-row');
  await expect(page.getByText('Nobody is waiting').or(rows.first())).toBeVisible({
    timeout: 20_000,
  });
  for (let left = await rows.count(); left > 0; left = await rows.count()) {
    await rows.first().click();
    const end = page.getByRole('button', { name: 'End chat', exact: true });
    const done = page.getByRole('button', { name: 'Done', exact: true });
    await expect(end.or(done)).toBeVisible();
    if (await end.isVisible()) {
      await end.click();
      await expect(page.getByText('This chat ended. The bot is back.')).toBeVisible();
      await page.getByRole('button', { name: 'Back to the list' }).click();
    } else {
      await done.click();
    }
    await expect(rows).toHaveCount(left - 1, { timeout: 20_000 });
  }
  await page.getByRole('switch', { name: 'Taking chats' }).check();

  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await visitor.goto(`${route}/embed/console-visual`);
  const field = visitor.getByRole('textbox', { name: 'Type your message…' });
  await field.fill('Hello');
  await field.press('Enter');
  await expect(
    visitor.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toHaveAttribute('data-status', 'done');
  await visitor.getByRole('button', { name: 'Talk to a person' }).click();
  await expect(visitor.locator('[data-ask-part="notice"][data-state="waiting"]')).toBeVisible();
  await field.fill('My order hasn’t arrived yet.');
  await field.press('Enter');

  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await rows.first().click();
  const thread = page.getByRole('list', { name: 'Messages' });
  await expect(thread.getByText('My order hasn’t arrived yet.')).toBeVisible();
  const reply = page.getByRole('textbox', { name: 'Reply to the visitor' });
  await reply.fill('Hi, I’m Tom. Let me look into it.');
  await reply.press('Enter');
  await expect(thread.getByText('Hi, I’m Tom. Let me look into it.')).toBeVisible();
  await expect(page.getByText('In a live chat · Tom')).toBeVisible({ timeout: 20_000 });
  await reply.fill('Your order left our warehouse');
  await visitorContext.close();
  // The console's CSP blocks a style element, so also `stylePath`, but not a constructed sheet.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('time, .ac-live-row-meta { visibility: hidden }');
    document.adoptedStyleSheets.push(sheet);
  });
  await expect(thread.locator('time').first()).toBeHidden();
  await page.evaluate(() => document.fonts.ready);

  await expect(page).toHaveScreenshot('admin-console-live.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page).toHaveScreenshot('admin-console-live-dark.png');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page).toHaveScreenshot('admin-console-live-phone.png');
});

// The Live view's Settings (ADR-0057), on the e2e settings route (site/app/api/e2e-settings) as the
// owner of its `settings-visual` bot, with two saved values: on a laptop in light and dark and on a
// phone. A retry finds them saved and Save changes nothing, so Settings close and open again before
// the pictures, which then show the stored state with no status line. The times of the changes are
// hidden: the console gives each of them one width. One sign-in, under the route's limit of 5 a
// minute.
test('the admin console live chat settings', async ({ page }) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: 'e2e-settings-visual',
    name: 'Tom',
    aud: 'askdare:admin',
    iat: now,
    exp: now + 300,
  };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  const identity = `${unsigned}.${createHmac('sha256', IDENTITY_SECRET).update(unsigned).digest('base64url')}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`http://localhost:3100/api/e2e-settings/admin#identity=${identity}`);

  const toggle = page.getByRole('button', { name: 'Settings', exact: true });
  const form = page.locator('.ac-ls form');
  await toggle.click();
  await expect(form).toBeVisible();
  await page.getByLabel('Minutes a visitor waits').fill('5');
  await page.getByRole('checkbox', { name: 'Show colleagues’ names to visitors' }).uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(form.getByRole('status')).toHaveText(
    /^(Saved\. New requests use it within 30 seconds\.|Nothing has changed\.)$/,
  );
  await toggle.click();
  await expect(page.getByText('Nobody is waiting')).toBeVisible({ timeout: 20_000 });
  await toggle.click();
  await expect(form).toBeVisible();
  await expect(page.locator('[data-field="waitMinutes"]')).toContainText(
    'Saved in the console: 5.',
  );
  // The console's CSP blocks a style element, so also `stylePath`, but not a constructed sheet.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('time { visibility: hidden }');
    document.adoptedStyleSheets.push(sheet);
  });
  await expect(form.locator('time').first()).toBeHidden();
  await page.evaluate(() => document.fonts.ready);

  await expect(page).toHaveScreenshot('admin-console-live-settings.png');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page).toHaveScreenshot('admin-console-live-settings-dark.png');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page).toHaveScreenshot('admin-console-live-settings-phone.png');
});

// The public demo console (0.8-e1): signed in from the site as its reviewer, the Bots view and
// the dashboard on the made-up records (site/demo-console/seed.ts), which are the same every day.
// Only the dates in the table by day move with the date, so they are masked.
test('the demo console', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://localhost:3100/demo-console');
  await expect(page.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('demo-console-bots.png');

  await page
    .getByRole('navigation', { name: 'Console', exact: true })
    .getByRole('button', { name: 'Dashboard', exact: true })
    .click();
  const dashboard = page.locator('.askdare-dashboard');
  await expect(dashboard.locator('.ad-tile').first()).toBeVisible();
  await expect(dashboard.locator('tbody th[scope="row"]').first()).toBeVisible();
  await expect(page).toHaveScreenshot('demo-console-dashboard.png', {
    mask: [dashboard.locator('tbody th[scope="row"]')],
  });
});

// Mission Control (/examples/space): the page, and its three cards on the recorded API answers of
// e2e/servers/space-apis.mjs. Times move with the clock, so they are masked. The launch card's dates
// follow today's date too ("9 Dec", "12 Dec"), and a mask is as wide as the text under it, so the
// launch card's masked parts get a fixed width while it is captured.
// `toHaveScreenshot` takes a file (`stylePath`); it ignores the `style` of `screenshot`.
const FIXED_TIMES = fileURLToPath(new URL('./visual-fixed-times.css', import.meta.url));
test('Mission Control and its cards', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('http://localhost:3100/examples/space');
  const chat = page.locator('.space-chat');
  await expect(chat.getByRole('textbox')).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('space-page.png');

  for (const [trigger, tool, name] of [
    ['[space:iss]', 'get_iss_position', 'space-iss.png'],
    ['[space:launches]', 'get_next_launches', 'space-launches.png'],
    ['[space:apod]', 'get_space_picture', 'space-picture.png'],
  ] as const) {
    const answers = chat.locator('[data-ask-part="message"][data-role="assistant"]');
    const before = await answers.count();
    await chat.getByRole('textbox').fill(`Show me ${trigger}`);
    await chat.getByRole('textbox').press('Enter');
    await expect(answers).toHaveCount(before + 1);
    await expect(answers.last()).toHaveAttribute('data-status', 'done');
    const card = answers.last().locator(`[data-ask-tool="${tool}"]`);
    await expect(card).toHaveCount(1);
    await expect(card).toHaveScreenshot(name, {
      mask: [card.locator('time, [role="timer"]')],
      stylePath: FIXED_TIMES,
    });
  }
});
