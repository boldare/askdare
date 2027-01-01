import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { IDENTITY_SECRET } from './support/admin';
import { AXE_TAGS } from './support/axe';

// Live chat answered from the console's Live view (ADR-0055), in two browser contexts: a colleague
// in the console at /api/e2e-console/admin, and a visitor in that route's chat. Each project has
// its own bot and reviewer (site/app/api/e2e-console), so it sees only its own chats and count.
// One test per project, so each signs in once: the route allows 5 sign-ins a minute, and CI
// retries once. The mobile project runs it on a phone, where the list and the chat take turns.
// After the chat the visitor asked for, the colleague joins the same conversation from its review,
// though nobody asked (decision 8).
const APP = 'http://localhost:3100';
const ROUTE = `${APP}/api/e2e-console`;
const PLACEHOLDER = 'Type your message…';
const DESKS: Readonly<Record<string, { readonly bot: string; readonly user: string }>> = {
  chromium: { bot: 'console-desktop', user: 'e2e-desk' },
  mobile: { bot: 'console-phone', user: 'e2e-phone' },
};
/** A message to the team long enough that six make a thread taller than the window. */
const LONG =
  'I ordered a desk lamp two weeks ago, and the tracking page has said that the label was created ever since. Nobody answers the phone number on the receipt, and the email I sent last Monday came back. Could you check where it is, or send another one?';
/** A poll every 15 s without an open chat, every 5 s with one, with room for a slow machine. */
const LIST = { timeout: 20_000 };
const READ = { timeout: 15_000 };

/** An identity token as the app's own admin page would sign it, with the colleague's name. */
function adminToken(user: string, name: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: user, name, aud: 'askdare:admin', iat: now, exp: now + 300 };
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${unsigned}.${createHmac('sha256', IDENTITY_SECRET).update(unsigned).digest('base64url')}`;
}

/** axe's findings up to WCAG 2.2 AA, in light and dark. */
async function axe(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { violations } = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).analyze();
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

/** The visitor writes a message, which waits for nothing else. */
async function write(visitor: Page, text: string): Promise<void> {
  const field = visitor.getByRole('textbox', { name: PLACEHOLDER });
  await field.fill(text);
  await field.press('Enter');
}

/** Ends or marks done every chat on the list, one at a time. */
async function clearList(page: Page): Promise<void> {
  const rows = page.locator('.ac-live-row');
  await expect(page.getByText('Nobody is waiting').or(rows.first())).toBeVisible(LIST);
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
    await expect(rows).toHaveCount(left - 1, LIST);
  }
}

test('a colleague answers a visitor from the Live view, across a renewal, and the bot comes back, then joins from the review', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const desk = DESKS[test.info().project.name];
  if (!desk) throw new Error(`No bot for the project ${test.info().project.name}`);
  // Before the console loads, so that the renewal's 12 minutes can pass in a moment.
  await page.clock.install();
  await page.goto(`${ROUTE}/admin#identity=${adminToken(desk.user, 'Tom')}`);
  const nav = page.getByRole('navigation', { name: 'Console', exact: true });
  const liveTab: Locator = nav.getByRole('button', { name: /^Live/ });
  await expect(liveTab).toHaveAttribute('aria-current', 'page');

  await test.step('end any chat an earlier attempt left', () => clearList(page));

  await test.step('turn Taking chats on', async () => {
    const taking = page.getByRole('switch', { name: 'Taking chats' });
    const attended = page.waitForResponse((response) =>
      response.url().endsWith('/admin/api/live-attend'),
    );
    await taking.check();
    expect((await attended).ok()).toBe(true);
    await expect(taking).toBeChecked();
  });

  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  const fromTeam = visitor.locator('[data-ask-part="message"][data-author="person"]');
  const thread = page.getByRole('list', { name: 'Messages' });
  const reply = page.getByRole('textbox', { name: 'Reply to the visitor' });

  await test.step('the visitor asks for a person, and the chat waits', async () => {
    await visitor.goto(`${ROUTE}/embed/${desk.bot}`);
    // Told before writing that the team may read along and join (ADR-0054, decision 1).
    await expect(visitor.locator('[data-ask-part="disclosure"]')).toContainText(
      'People from our team can read this chat and join it.',
    );
    await write(visitor, 'Hello');
    await expect(
      visitor.locator('[data-ask-part="message"][data-role="assistant"]').last(),
    ).toHaveAttribute('data-status', 'done');
    await visitor.getByRole('button', { name: 'Talk to a person' }).click();
    await expect(visitor.locator('[data-ask-part="notice"][data-state="waiting"]')).toBeVisible();
  });

  await test.step('the Live tab counts it, and so does the title', async () => {
    await expect(liveTab).toHaveAccessibleName('Live 1 waiting', LIST);
    await expect(page).toHaveTitle(/^\(1\) /);
  });

  await test.step('the visitor writes more to the team while the chat waits', async () => {
    const sent = visitor.locator('[data-ask-part="message"][data-role="user"]');
    for (let index = 1; index <= 6; index += 1) {
      await write(visitor, `${index}. ${LONG}`);
      await expect(sent).toHaveCount(index + 1);
    }
  });

  await test.step('the chat opens with the thread, and the reply field shows without scrolling the page', async () => {
    await page.locator('.ac-live-row').first().click();
    await expect(page.getByRole('heading', { name: `Chat on ${desk.bot}` })).toBeVisible();
    await expect(thread.getByText('Hello', { exact: true })).toBeVisible();
    await expect(thread.getByText(/^6\. I ordered/)).toBeVisible();
    const conversation = page.getByRole('region', { name: 'Conversation' });
    expect(await conversation.evaluate((element) => element.scrollHeight > innerHeight)).toBe(true);
    await expect(reply).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({
      ratio: 1,
    });
    // Escape hides the full date over a time, with the pointer still there (WCAG 1.4.13).
    const time = thread.locator('.ac-msg-time time').last();
    const date = () =>
      time.locator('.ac-msg-full').evaluate((element) => getComputedStyle(element).clipPath);
    const hidden = await date();
    await time.hover();
    await expect.poll(date).toBe('none');
    await page.keyboard.press('Escape');
    await expect.poll(date).toBe(hidden);
    await reply.hover();
    // A taller reply field leaves less room for the thread, which stays at its last message.
    const height = await conversation.evaluate((element) => element.clientHeight);
    await reply.fill('One\nTwo\nThree\nFour');
    const room = () => conversation.evaluate((element) => element.clientHeight);
    await expect.poll(room).toBeLessThan(height);
    const below = () =>
      conversation.evaluate(
        (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
      );
    await expect.poll(below).toBeLessThan(2);
    await reply.fill('');
  });

  await test.step('a reply reaches the visitor under the colleague’s name', async () => {
    await reply.fill('Hi, I’m Tom. How can I help?');
    await reply.press('Enter');
    await expect(reply).toHaveValue('');
    await expect(fromTeam).toHaveCount(1, READ);
    await expect(fromTeam.locator('[data-ask-part="author"]')).toHaveText('Tom');
    await expect(fromTeam).toContainText('How can I help?');
    // The chat is live now, so nobody waits.
    await expect(liveTab).toHaveAccessibleName('Live');
  });

  await test.step('the visitor writes to the team, and the console shows it', async () => {
    await write(visitor, 'My order is late');
    await expect(thread.getByText('My order is late')).toBeVisible(READ);
  });

  await test.step('the open chat passes axe in light and dark', async () => {
    expect(await axe(page)).toEqual([]);
  });

  await test.step('a draft stays in the field across a renewal, and is stored after it', async () => {
    await reply.fill('Let me check that for you.');
    const renewed = page.waitForResponse((response) => response.url().endsWith('/admin/api/renew'));
    await page.clock.fastForward('13:00');
    expect((await renewed).ok()).toBe(true);
    await expect(reply).toHaveValue('Let me check that for you.');
    await reply.press('Enter');
    await expect(reply).toHaveValue('');
    await expect(fromTeam).toHaveCount(2, READ);
    await expect(fromTeam.last()).toContainText('Let me check that for you.');
  });

  await test.step('End chat brings the bot back for the visitor', async () => {
    await page.getByRole('button', { name: 'End chat', exact: true }).click();
    await expect(page.getByText('This chat ended. The bot is back.')).toBeVisible();
    await expect(visitor.locator('[data-ask-part="notice"][data-state="ended"]')).toBeVisible(READ);
    const answers = visitor.locator(
      '[data-ask-part="message"][data-role="assistant"]:not([data-author="person"])',
    );
    const before = await answers.count();
    await write(visitor, 'Thanks, that’s all.');
    await expect(answers).toHaveCount(before + 1);
    await expect(answers.last()).toHaveAttribute('data-status', 'done');
    await expect(liveTab).toHaveAccessibleName('Live');
    await expect(page).toHaveTitle('askdare console');
  });

  // Joining a conversation nobody asked about, from its review (ADR-0055, decision 8).
  const joinField = page.getByRole('textbox', { name: 'Your first message to the visitor' });
  const joined = visitor.locator('[data-ask-part="notice"][data-state="live"]');
  const ended = visitor.locator('[data-ask-part="notice"][data-state="ended"]');

  await test.step('the colleague opens the conversation’s review and presses Join chat', async () => {
    await nav.getByRole('button', { name: /^Conversations/ }).click();
    await page
      .getByRole('button', { name: /^Review/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Join chat', exact: true }).click();
    await expect(joinField).toBeFocused();
    await expect(page.getByText('Sending it joins the chat.')).toBeVisible();
  });

  await test.step('the review with the field open passes axe in light and dark', async () => {
    expect(await axe(page)).toEqual([]);
  });

  await test.step('the first message joins, and the console shows the Live view', async () => {
    await joinField.fill('Hi again, it’s Tom. Anything else I can do?');
    await joinField.press('Enter');
    // An answer that is still ending holds it back for a moment: it goes again every 3 s.
    await expect(liveTab).toHaveAttribute('aria-current', 'page', LIST);
    await expect(page.getByRole('heading', { name: `Chat on ${desk.bot}` })).toBeVisible();
    await expect(reply).toBeVisible();
  });

  await test.step('without writing, the visitor reads that Tom joined, and the message', async () => {
    await expect(joined).toHaveCount(2, READ);
    await expect(joined.last()).toHaveText(/Tom joined the chat\./);
    await expect(fromTeam).toHaveCount(3);
    await expect(fromTeam.last()).toContainText('Anything else I can do?');
  });

  await test.step('End chat brings the bot back once more', async () => {
    await page.getByRole('button', { name: 'End chat', exact: true }).click();
    await expect(page.getByText('This chat ended. The bot is back.')).toBeVisible();
    await expect(ended).toHaveCount(2, READ);
    const answers = visitor.locator(
      '[data-ask-part="message"][data-role="assistant"]:not([data-author="person"])',
    );
    const before = await answers.count();
    await write(visitor, 'No, thank you.');
    await expect(answers).toHaveCount(before + 1);
    await expect(answers.last()).toHaveAttribute('data-status', 'done');
  });

  await visitorContext.close();
});
