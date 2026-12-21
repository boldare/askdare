import { randomUUID } from 'node:crypto';
import { expect, type FrameLocator, type Locator, type Page, test } from '@playwright/test';

// Live chat after a handoff (ADR-0044), against the memory live channel of the e2e bot
// (site/e2e-live.ts): the visitor asks for a person, writes to them through `POST /live`, and the
// test writes back as the person through `POST /api/e2e-live/person`. The chat reads every 3 s.
const APP = 'http://localhost:3100';
const HOST = 'http://127.0.0.1:4100/?bot=live';
const LIVE = `${APP}/api/e2e-live/live`;
const PLACEHOLDER = 'Type your message…';
const WAITING = 'Waiting for a person to join. You can write to them here.';
const LIVE_NOW = 'You’re chatting with a person from our team.';
const ENDED = 'The chat with our team has ended. I’m back to help.';
/** Long enough for a read every 3 s to bring a reply, with room for a slow CI machine. */
const READ = { timeout: 10_000 };

/** A message no other test (or project) sends, to find this visitor's live chat by. */
const unique = (text: string): string => `${text} (${randomUUID().slice(0, 8)})`;

/** The person writes in the live chat where the visitor sent `to`; without `text`, ends it. */
async function person(page: Page, to: string, text?: string, name = 'Anna'): Promise<void> {
  const response = await page.request.post(`${APP}/api/e2e-live/person`, {
    data: text === undefined ? { to } : { to, text, name },
  });
  expect(response.ok()).toBe(true);
}

/** Sends a message and waits for it in the list. */
async function write(chat: Locator | FrameLocator, text: string): Promise<void> {
  const field = chat.getByRole('textbox', { name: PLACEHOLDER });
  await field.fill(text);
  await field.press('Enter');
  await expect(
    chat.locator('[data-ask-part="message"][data-role="user"]').filter({ hasText: text }),
  ).toHaveCount(1);
}

/** Asks the bot something, then for a person, and waits until a person is asked. */
async function askForPerson(chat: Locator | FrameLocator): Promise<void> {
  await write(chat, 'Hello');
  await expect(
    chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toHaveAttribute('data-status', 'done');
  await chat.getByRole('button', { name: 'Talk to a person' }).click();
  await expect(chat.getByText(WAITING, { exact: true })).toBeVisible();
  // Asked once: the button is gone while a person is asked or writing.
  await expect(chat.getByRole('button', { name: 'Talk to a person' })).toHaveCount(0);
  await expect(chat.getByRole('textbox', { name: PLACEHOLDER })).toHaveAttribute(
    'placeholder',
    WAITING,
  );
}

/** The person's messages, in order. */
const replies = (chat: Locator | FrameLocator): Locator =>
  chat.locator('[data-ask-part="message"][data-author="person"]');

/** Every request the page makes to a path, as it makes them. */
function requests(page: Page, url: string): { readonly bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  page.on('request', (request) => {
    if (request.url() === url && request.method() === 'POST') {
      bodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
    }
  });
  return { bodies };
}

test('in the widget: a person joins, writes, the badge counts a reply, and the chat ends', async ({
  page,
}) => {
  // Five reads of a live chat, each up to 3 s apart.
  test.setTimeout(60_000);
  const live = requests(page, LIVE);
  const turns = requests(page, `${APP}/api/e2e-live/messages`);
  await page.goto(HOST);
  const launcher = page.locator('[part="launcher"]');
  await launcher.click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await askForPerson(chat);

  // While waiting, the visitor's message goes to the person, with no turn of the bot.
  const order = unique('My order is late');
  await write(chat, order);
  expect(turns.bodies).toHaveLength(1);
  expect(live.bodies.filter((body) => body['text'] === order)).toHaveLength(1);

  // The person joins: their reply, with their name, and the chat's state.
  await person(page, order, 'Hi, I’m **Anna**. Let me check your order.');
  await expect(replies(chat)).toHaveCount(1, READ);
  await expect(replies(chat).locator('[data-ask-part="author"]')).toHaveText('Anna');
  await expect(replies(chat).locator('strong')).toHaveText('Anna');
  await expect(chat.getByText(LIVE_NOW, { exact: true })).toBeVisible();
  await expect(chat.getByRole('textbox', { name: PLACEHOLDER })).toHaveAttribute(
    'placeholder',
    PLACEHOLDER,
  );

  // With the panel closed, the next reply counts on the launcher's badge. Closed from inside: on a
  // phone the panel covers the launcher.
  await chat.getByRole('button', { name: 'Close chat' }).click();
  await expect(launcher).not.toHaveAttribute('data-unread');
  await person(page, order, 'It ships tomorrow.');
  await expect(launcher).toHaveAttribute('data-unread', '1', READ);
  await launcher.click();
  await expect(launcher).not.toHaveAttribute('data-unread');
  await expect(replies(chat)).toHaveCount(2);

  // While live, a message goes to the person too.
  const thanks = unique('Thank you');
  await write(chat, thanks);
  expect(live.bodies.filter((body) => body['text'] === thanks)).toHaveLength(1);
  expect(turns.bodies).toHaveLength(1);

  // The person ends the chat: the bot answers again.
  await person(page, thanks);
  await expect(chat.getByText(ENDED, { exact: true })).toBeVisible(READ);
  await write(chat, 'Back to the bot');
  await expect.poll(() => turns.bodies.length).toBe(2);
  await expect(chat.getByRole('button', { name: 'Talk to a person' })).toBeVisible();
});

test.describe('inside a page', () => {
  const PAGE = `${APP}/inline/live`;

  test('shows a reply once after a reload', async ({ page }) => {
    await page.goto(PAGE);
    const chat = page.locator('.inline-chat');
    await askForPerson(chat);
    const question = unique('Can someone call me?');
    await write(chat, question);
    await person(page, question, 'Sure, what’s your number?');
    await expect(replies(chat)).toHaveCount(1, READ);
    await expect(chat.locator('[data-ask-part="announcement"]')).toHaveText(
      'Anna: Sure, what’s your number?',
    );

    // After a reload the history has the reply, and the first read, without a cursor, brings it
    // again: it shows once.
    const live = requests(page, LIVE);
    await page.reload();
    await expect(chat.getByText(LIVE_NOW, { exact: true })).toBeVisible();
    await expect.poll(() => live.bodies.length, READ).toBeGreaterThan(0);
    expect(live.bodies[0]).not.toHaveProperty('after');
    await expect(replies(chat)).toHaveCount(1);
    // Restored, so not announced again.
    await expect(chat.locator('[data-ask-part="announcement"]')).toHaveText('');

    // The person writes again: only that reply is new.
    await person(page, question, 'Or should I email you?');
    await expect(replies(chat)).toHaveCount(2, READ);
    await expect(replies(chat).last()).toContainText('Or should I email you?');
  });

  test("doesn't read while the page is hidden, and reads at once when it shows again", async ({
    page,
  }) => {
    await page.goto(PAGE);
    const chat = page.locator('.inline-chat');
    await askForPerson(chat);
    const live = requests(page, LIVE);
    await expect.poll(() => live.bodies.length, READ).toBeGreaterThan(0);

    const visibility = (hidden: boolean) =>
      page.evaluate((hide) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hide });
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (hide ? 'hidden' : 'visible'),
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);

    await visibility(true);
    // A read already under way may still finish; none starts after it.
    await page.waitForTimeout(500);
    const before = live.bodies.length;
    await page.waitForTimeout(7_000);
    expect(live.bodies.length).toBe(before);

    await visibility(false);
    await expect.poll(() => live.bodies.length, { timeout: 1_500 }).toBe(before + 1);
  });
});
