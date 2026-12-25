// The admin console's screenshots (for docs/admin.md and the home page) and the shots of its video
// (edit.mjs console), from a fixed script: fictional Brightloop visitors chat with the demo bots
// on the e2e mock, then the console is shown signed in with the e2e ADMIN_SECRET, which is never
// visible (an empty field in the screenshots, masked and blurred in the video).
//
//   pnpm --filter askdare-recording record:console [-g screenshots|video]
//
// Screenshots land in site/public/console/, the video's frames in out/console-*/.
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { ADMIN_SECRET } from '../../e2e/support/admin';
import {
  caption,
  clickOn,
  HERE,
  overlay,
  pause,
  screencast,
  smoothScroll,
  speed,
  VIEWPORT,
} from './rec.mjs';

const APP = 'http://localhost:3100';
const CONSOLE = `${APP}/api/chat/admin`;
const SHOTS = join(HERE, '../../site/public/console');
const CONTEXT = { locale: 'en-US', timezoneId: 'Europe/Warsaw', reducedMotion: 'no-preference' };

test.describe.configure({ mode: 'serial' });

/** One fictional visitor of `bot`, in a browser of their own, doing `steps` in the chat. */
async function visit(browser, bot, steps) {
  const context = await browser.newContext({ ...CONTEXT, colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto(`${APP}/api/chat/embed/${bot}`);
  const chat = {
    page,
    async ask(text) {
      const answers = page.locator('[data-ask-part="message"][data-role="assistant"]');
      const before = await answers.count();
      const field = page.getByRole('textbox', { name: 'Type your message…' });
      await field.fill(text);
      await field.press('Enter');
      // This question's answer, not the one before it.
      await expect(answers).toHaveCount(before + 1);
      const reply = answers.nth(before);
      await expect(reply).toHaveAttribute('data-status', 'done');
      return reply;
    },
    // Each waits for the server's answer, so closing the browser next doesn't cancel it.
    async rate(reply, rating, comment) {
      const sent = () => page.waitForResponse((r) => r.url().endsWith('/api/chat/feedback'));
      let accepted = sent();
      await reply
        .getByRole('button', { name: rating === 'up' ? 'Helpful' : 'Not helpful', exact: true })
        .click();
      expect((await accepted).ok()).toBe(true);
      if (comment) {
        accepted = sent();
        await page.getByLabel('What went wrong?').fill(comment);
        await page.getByRole('button', { name: 'Send feedback' }).click();
        expect((await accepted).ok()).toBe(true);
      }
    },
    async lead(reply, name, email) {
      const form = reply.getByRole('form', { name: 'Get an offer' });
      await form.getByLabel('Name').fill(name);
      await form.getByLabel('Email').fill(email);
      await form.getByLabel('Topic').selectOption('demo');
      await form.getByLabel('Brightloop may contact me about my request.').check();
      await form.getByRole('button', { name: 'Send' }).click();
      await expect(reply.locator('[data-ask-part="form-done"]')).toBeVisible();
    },
    async handoff(name, email, message) {
      await page.getByRole('button', { name: 'Talk to a person' }).click();
      const form = page.getByRole('form', { name: 'Talk to a person' });
      await form.getByLabel('Name').fill(name);
      await form.getByLabel('Email').fill(email);
      await form.getByLabel('How can we help?').fill(message);
      await form.getByRole('button', { name: 'Send' }).click();
      await expect(page.locator('[data-ask-part="form-done"]').last()).toContainText('Done.');
    },
  };
  await steps(chat);
  await context.close();
}

/** The console signed in, `colorScheme` and `width` as asked; no pointer, for still screenshots. */
async function signedIn(
  browser,
  { colorScheme = 'light', width = VIEWPORT.width, height = VIEWPORT.height } = {},
) {
  const context = await browser.newContext({
    ...CONTEXT,
    colorScheme,
    viewport: { width, height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(CONSOLE);
  await page.getByLabel('Admin secret').fill(ADMIN_SECRET);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(tabs(page)).toBeVisible();
  return page;
}

/** Between shots: the console keeps the scroll position from one view to the next. */
const toTop = (page) => page.evaluate(() => scrollTo(0, 0));
const tabs = (page) => page.getByRole('navigation', { name: 'Console', exact: true });
const tab = (page, name) => tabs(page).getByRole('button', { name, exact: true });
const shot = (page, name, options = {}) =>
  page.screenshot({ path: join(SHOTS, `${name}.png`), ...options });

/** The conversation of the visitor who asked for a demo, then for a person. */
async function openReview(page, click = (locator) => locator.click()) {
  const rows = page.getByRole('row').filter({ has: page.getByText('demo', { exact: true }) });
  await expect(rows.first()).toBeVisible();
  await click(rows.first().getByRole('button', { name: /Review/ }));
  const review = page.getByRole('region', { name: /Conversation with demo/ });
  await expect(review.getByText(/^Handoff /)).toBeVisible();
  return review;
}

test('visitors chat with the demo bots', async ({ browser }) => {
  // Six visitors: answers rated 👍 and 👎, two leads and two handoffs for the dashboard. All
  // names and addresses are made up (example.com), and the webhook is the e2e test receiver.
  await visit(browser, 'demo', async (chat) => {
    await chat.rate(await chat.ask('What does the Business plan include?'), 'up');
    await chat.rate(await chat.ask('How do I cancel?'), 'up');
  });
  await visit(browser, 'demo', async (chat) => {
    await chat.rate(
      await chat.ask('Can you import our boards from another tool?'),
      'down',
      'I wanted to know if boards can be imported.',
    );
    await chat.handoff('Robin Test', 'robin@example.com', 'How do we move our boards over?');
  });
  await visit(browser, 'demo', async (chat) => {
    await chat.rate(await chat.ask('Is there a discount for schools?'), 'up');
  });
  await visit(browser, 'demo', async (chat) => {
    await chat.ask('What are your support hours?');
  });
  await visit(browser, 'demo', async (chat) => {
    await chat.lead(
      await chat.ask('Can we get a demo for our team?'),
      'Sam Placeholder',
      'sam@example.com',
    );
  });
  // Last, so it is the first row of the conversations (openReview).
  await visit(browser, 'demo', async (chat) => {
    await chat.lead(
      await chat.ask('Can we get a demo for our team?'),
      'Jordan Sample',
      'jordan@example.com',
    );
    await chat.rate(await chat.ask('Where is our data stored?'), 'up');
    await chat.handoff(
      'Jordan Sample',
      'jordan@example.com',
      'We need SSO for about 40 people. Can someone call us?',
    );
  });
});

test('screenshots', async ({ browser }) => {
  // Sign-in, light and dark, with the field empty.
  for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ ...CONTEXT, colorScheme, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto(CONSOLE);
    await expect(page.getByLabel('Admin secret')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await shot(page, colorScheme === 'light' ? 'sign-in' : 'sign-in-dark');
    await context.close();
  }

  const page = await signedIn(browser);
  // Bots: the resolved configuration of the bot the review shows, a section open.
  await page
    .getByRole('navigation', { name: 'Bots' })
    .getByRole('button', { name: /^demo/ })
    .click();
  await expect(page.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  await shot(page, 'bots');

  // Doctor: mid-run (the mock answers slowly here), then finished.
  await tab(page, 'Doctor').click();
  await page.getByRole('button', { name: 'Run doctor' }).click();
  await expect(page.getByText(/^Checked 1 of \d+ bots, now/)).toBeVisible({ timeout: 60_000 });
  await shot(page, 'doctor-running');
  await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'doctor');

  // Playground: an answer in Markdown.
  await tab(page, 'Playground').click();
  await page.getByRole('button', { name: 'What does the Business plan include?' }).click();
  await expect(page.locator('.ac-msg-assistant').last().locator('li')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await shot(page, 'playground');

  // A conversation with a lead form and a handoff.
  await tab(page, 'Conversations').click();
  await openReview(page);
  await shot(page, 'review');

  // The dashboard's overview.
  await tab(page, 'Dashboard').click();
  const dashboard = page.locator('.askdare-dashboard');
  await expect(
    dashboard.locator('.ad-tile').filter({ hasText: 'Handoffs' }).locator('strong'),
  ).toHaveText('2');
  await expect(dashboard.locator('.ad-tile').filter({ hasText: 'Ratings' })).toHaveText(
    /👍\s*4\s*·\s*👎\s*1/,
  );
  await shot(page, 'dashboard');
  await page.context().close();

  // Bots on a phone, shown as a phone on a backdrop as wide as the other screenshots, so it isn't
  // twice their height where images take the page's width (GitHub).
  const phone = await signedIn(browser, { width: 360, height: 720 });
  await expect(phone.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  const screen = (await phone.screenshot()).toString('base64');
  // A blank page of its own: the console's CSP would block the inline image and styles.
  const frame = await phone.context().newPage();
  await frame.setViewportSize(VIEWPORT);
  await frame.setContent(`<!doctype html><body style="margin:0;height:100vh;display:grid;place-items:center;
    background:radial-gradient(60% 70% at 8% 0%,#ffd9ec 0%,transparent 60%),
      radial-gradient(55% 65% at 100% 100%,#d9dcff 0%,transparent 60%),#fbf8fc">
    <img src="data:image/png;base64,${screen}" width="360" height="720" alt=""
      style="border-radius:28px;box-shadow:0 0 0 8px #17121c,0 30px 60px -20px rgb(60 20 90 / .45)">`);
  await shot(frame, 'bots-phone');
  await phone.context().close();
});

test('video', async ({ browser }) => {
  const context = await browser.newContext({
    ...CONTEXT,
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
  });
  await context.addInitScript(overlay);
  const page = await context.newPage();

  // 1. Sign in: the secret is typed into a password field the overlay blurs as well.
  await page.goto(CONSOLE);
  await page.evaluate(() => document.fonts.ready);
  let stop = await screencast(page, 'console-sign-in');
  await pause(500);
  caption(page, 'The <b>admin console</b>: a page your chat route serves');
  await pause(1200);
  await clickOn(page, page.getByLabel('Admin secret'));
  await page.getByLabel('Admin secret').pressSequentially(ADMIN_SECRET.slice(0, 24), { delay: 25 });
  await page.getByLabel('Admin secret').fill(ADMIN_SECRET);
  caption(page, 'For you and your team, <b>never for visitors</b>');
  await pause(500);
  await clickOn(page, page.getByRole('button', { name: 'Sign in' }));
  await expect(tabs(page)).toBeVisible();
  await pause(900);
  await stop();

  // 2. Bots: one bot's resolved configuration.
  stop = await screencast(page, 'console-bots');
  caption(page, 'Each bot’s <b>resolved configuration</b>');
  await pause(500);
  await clickOn(
    page,
    page.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /^demo/ }),
  );
  await expect(page.getByRole('heading', { name: 'demo', exact: true })).toBeVisible();
  await pause(900);
  // Down to its instructions and settings.
  await smoothScroll(page, 280, 1100);
  await pause(1400);
  await stop();

  // 3. Doctor, watched as it checks bot after bot.
  await toTop(page);
  stop = await screencast(page, 'console-doctor');
  await clickOn(page, tab(page, 'Doctor'));
  caption(page, '<b>Doctor</b> checks every bot with your OpenAI key');
  await pause(700);
  await clickOn(page, page.getByRole('button', { name: 'Run doctor' }));
  speed(2);
  await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible({ timeout: 60_000 });
  speed(1);
  await pause(1500);
  await stop();

  // 4. The playground: a question, answered in Markdown.
  await toTop(page);
  stop = await screencast(page, 'console-playground');
  await clickOn(page, tab(page, 'Playground'));
  caption(page, 'Try a bot in the <b>playground</b>');
  await pause(700);
  const field = page.getByLabel('Message to demo');
  await clickOn(page, field);
  await field.pressSequentially('What does the Business plan include?', { delay: 40 });
  await pause(250);
  await field.press('Enter');
  await expect(page.locator('.ac-msg-assistant').last().locator('li')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await pause(1800);
  await stop();

  // 5. A visitor's conversation: the lead form and the handoff.
  await toTop(page);
  stop = await screencast(page, 'console-review');
  await clickOn(page, tab(page, 'Conversations'));
  caption(page, 'Review <b>conversations</b>, with their forms and handoffs');
  await pause(700);
  await openReview(page, (locator) => clickOn(page, locator));
  await pause(900);
  const thread = page.getByRole('region', { name: /Conversation with demo/ });
  const handoff = thread.getByText(/^Handoff /);
  const top = await handoff.evaluate(
    (el) => el.getBoundingClientRect().top + scrollY - innerHeight / 2,
  );
  if (top > 0) await smoothScroll(page, top);
  await pause(1600);
  await stop();

  // 6. The dashboard.
  await toTop(page);
  stop = await screencast(page, 'console-dashboard');
  await clickOn(page, tab(page, 'Dashboard'));
  caption(page, 'And a <b>dashboard</b>: cost, ratings, leads and handoffs');
  await expect(page.locator('.askdare-dashboard .ad-tile').first()).toBeVisible();
  await pause(2600);
  await stop();
  await context.close();
});
