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
/** The notice under the message field while a person writes, and the AI notice otherwise. */
const LIVE_NOW = 'You’re chatting with a person from our team.';
const AI_NOTICE = /AI assistant/;
/** The lines in the conversation, without their time. */
const ASKED = 'You asked to talk to a person from our team.';
const JOINED = 'Anna joined the chat.';
const LEFT = 'Anna left the chat. The assistant is back.';
/** A picture host the tests answer for, which the e2e channel lists in its avatarOrigins. */
const PICTURES = 'https://avatars.e2e.test';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
/** Long enough for a read every 3 s to bring a reply, with room for a slow CI machine. */
const READ = { timeout: 10_000 };

/** A message no other test (or project) sends, to find this visitor's live chat by. */
const unique = (text: string): string => `${text} (${randomUUID().slice(0, 8)})`;

/** The person writes in the live chat where the visitor sent `to`; without `text`, ends it. */
async function person(
  page: Page,
  to: string,
  text?: string,
  name = 'Anna',
  avatar?: string,
): Promise<void> {
  const response = await page.request.post(`${APP}/api/e2e-live/person`, {
    data: text === undefined ? { to } : { to, text, name, ...(avatar ? { avatar } : {}) },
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

/**
 * Asks the bot something, then for a person, and waits until a person is asked. `answered` runs
 * once the bot's answer is done, before the request.
 */
async function askForPerson(
  chat: Locator | FrameLocator,
  answered?: () => Promise<void>,
): Promise<void> {
  await write(chat, 'Hello');
  await expect(
    chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toHaveAttribute('data-status', 'done');
  await answered?.();
  await chat.getByRole('button', { name: 'Talk to a person' }).click();
  // A line in the conversation says so, and the message field.
  await expect(chat.locator('[data-ask-part="notice"][data-state="waiting"]')).toContainText(ASKED);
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

/** The conversation as it reads: each message's bubble, and each line as `(its text)`. */
async function timeline(chat: Locator | FrameLocator): Promise<string[]> {
  return chat
    .locator('[data-ask-part="message"], [data-ask-part="notice"]')
    .evaluateAll((items) =>
      items.map((item) =>
        item.getAttribute('data-ask-part') === 'notice'
          ? `(${item.firstChild?.firstChild?.textContent ?? ''})`
          : (item.querySelector('[data-ask-part="bubble"]')?.textContent ?? '').trim(),
      ),
    );
}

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
  const footer = chat.locator('[data-ask-part="disclosure"]');
  await expect(footer).toHaveText(AI_NOTICE);
  await askForPerson(chat);
  // The AI notice stays until a person writes.
  await expect(footer).toHaveText(AI_NOTICE);

  // While waiting, the visitor's message goes to the person, with no turn of the bot.
  const order = unique('My order is late');
  await write(chat, order);
  expect(turns.bodies).toHaveLength(1);
  expect(live.bodies.filter((body) => body['text'] === order)).toHaveLength(1);

  // The person joins: a line, then their reply with their name and initials, and the notice
  // under the field says a person writes.
  await person(page, order, 'Hi, I’m **Anna**. Let me check your order.');
  await expect(replies(chat)).toHaveCount(1, READ);
  await expect(replies(chat).locator('[data-ask-part="author"]')).toHaveText('Anna');
  await expect(replies(chat).locator('strong')).toHaveText('Anna');
  // Only the bot's answers are marked as generated by AI (ADR-0045).
  await expect(chat.locator('[ai-disclosure="ai-autonomous"]')).toHaveCount(1);
  await expect(replies(chat)).not.toHaveAttribute('ai-disclosure');
  const face = replies(chat).locator('[data-ask-part="avatar"]');
  await expect(face).toHaveAttribute('data-kind', 'initials');
  await expect(face).toHaveText('A');
  await expect(footer).toHaveText(LIVE_NOW);
  await expect(footer).toHaveAttribute('data-state', 'live');
  await expect(chat.getByRole('textbox', { name: PLACEHOLDER })).toHaveAttribute(
    'placeholder',
    PLACEHOLDER,
  );

  // The full date over a time hides on Escape, with the pointer still there, before the chat
  // closes; it shows again once the pointer comes back.
  const time = replies(chat).locator('[data-ask-part="message-time"]');
  const date = () => time.evaluate((element) => getComputedStyle(element, '::after').content);
  await time.hover();
  await expect.poll(date).toContain('20');
  await page.keyboard.press('Escape');
  await expect.poll(date).toBe('none');
  await expect(footer).toBeVisible();
  await footer.hover();
  await time.hover();
  await expect.poll(date).toContain('20');
  await footer.hover();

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

  // The person ends the chat: a line after the last message, the AI notice is back, and the bot
  // answers again.
  await person(page, thanks);
  await expect(chat.locator('[data-ask-part="notice"][data-state="ended"]')).toContainText(
    LEFT,
    READ,
  );
  await expect(footer).toHaveText(AI_NOTICE);
  expect(await timeline(chat)).toEqual([
    'Hello',
    expect.any(String),
    `(${ASKED})`,
    order,
    `(${JOINED})`,
    'Hi, I’m Anna. Let me check your order.',
    'It ships tomorrow.',
    thanks,
    `(${LEFT})`,
  ]);
  await write(chat, 'Back to the bot');
  await expect.poll(() => turns.bodies.length).toBe(2);
  await expect(chat.getByRole('button', { name: 'Talk to a person' })).toBeVisible();
});

test.describe('inside a page', () => {
  const PAGE = `${APP}/inline/live`;

  test('shows a reply and the lines once after a reload, in the same places', async ({ page }) => {
    await page.goto(PAGE);
    const chat = page.locator('.inline-chat');
    // By default only a live chat's messages show times (ADR-0058): none before the request.
    const times = chat.locator('[data-ask-part="message-time"]');
    await askForPerson(chat, () => expect(times).toHaveCount(0));
    const question = unique('Can someone call me?');
    await write(chat, question);
    await person(page, question, 'Sure, what’s your number?');
    await expect(replies(chat)).toHaveCount(1, READ);
    // The line and the reply, read together and in order.
    await expect(chat.locator('[data-ask-part="announcement"]')).toHaveText(
      `${JOINED}\nAnna: Sure, what’s your number?`,
    );
    const before = await timeline(chat);
    expect(before.filter((item) => item.startsWith('('))).toEqual([`(${ASKED})`, `(${JOINED})`]);
    const timed = await times.count();
    expect(timed).toBeGreaterThan(0);
    for (const time of await times.all()) {
      expect(Number.isNaN(Date.parse((await time.getAttribute('datetime')) ?? ''))).toBe(false);
    }

    // After a reload the history has the reply, and the first read, without a cursor, brings it
    // again: it shows once.
    const live = requests(page, LIVE);
    await page.reload();
    await expect(chat.getByText(LIVE_NOW, { exact: true })).toBeVisible();
    await expect.poll(() => live.bodies.length, READ).toBeGreaterThan(0);
    expect(live.bodies[0]).not.toHaveProperty('after');
    await expect(replies(chat)).toHaveCount(1);
    expect(await timeline(chat)).toEqual(before);
    // The store's times in place of the page's, in the same places.
    await expect(times).toHaveCount(timed);
    await expect(chat.locator('[data-ask-part="disclosure"]')).toHaveText(LIVE_NOW);
    // Restored, so not announced again.
    await expect(chat.locator('[data-ask-part="announcement"]')).toHaveText('');

    // The person writes again: only that reply is new.
    await person(page, question, 'Or should I email you?');
    await expect(replies(chat)).toHaveCount(2, READ);
    await expect(replies(chat).last()).toContainText('Or should I email you?');
    await expect(chat.locator('[data-ask-part="notice"]')).toHaveCount(2);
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

test("shows the person's picture from the channel's host, and initials when it fails", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const loaded: string[] = [];
  await page.route(`${PICTURES}/**`, (route) => {
    const request = route.request();
    loaded.push(`${request.url()} ${request.headers()['referer'] ?? 'no referrer'}`);
    return request.url().endsWith('/anna.png')
      ? route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
      : route.fulfill({ status: 404 });
  });
  await page.goto(HOST);
  await page.locator('[part="launcher"]').click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await askForPerson(chat);
  const question = unique('Who is there?');
  await write(chat, question);

  await person(page, question, 'Anna here.', 'Anna', `${PICTURES}/anna.png`);
  await expect(replies(chat)).toHaveCount(1, READ);
  const picture = replies(chat).first().locator('[data-ask-part="avatar"]');
  await expect(picture).toHaveAttribute('data-kind', 'image');
  await expect(picture.locator('img')).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect
    .poll(() => picture.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(1);

  // A picture that doesn't load gives way to the initials.
  await person(page, question, 'Ola too.', 'Ola', `${PICTURES}/missing.png`);
  await expect(replies(chat)).toHaveCount(2, READ);
  const broken = replies(chat).last().locator('[data-ask-part="avatar"]');
  await expect(broken).toHaveAttribute('data-kind', 'initials');
  await expect(broken).toHaveText('O');
  expect(loaded).toEqual([
    `${PICTURES}/anna.png no referrer`,
    `${PICTURES}/missing.png no referrer`,
  ]);
});
