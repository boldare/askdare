import { expect, type Locator, type Page, test } from '@playwright/test';

// What the chat does while nobody is available (ADR-0056), end to end with the mock provider: the
// site's message and link under the answer, a form for a message titled with the message, and a
// bot that hides its button. Each bot's `available` always says no. The site serves these bots
// only in the end-to-end tests (app/api/e2e-unavailable), and every check holds after a reload.
const chatOf = (bot: string): string => `http://localhost:3100/api/e2e-unavailable/embed/${bot}`;
const MESSAGE = 'We are away until Monday at 9:00.';
const LINK = { url: 'https://example.com/book', label: 'Book a call' };
const DEFAULT_TEXT = 'Nobody is available right now. Please try again later.';

/** Sends a message and waits until its answer is complete, so a reload finds it stored. */
async function ask(chat: Locator, text: string): Promise<Locator> {
  const answers = chat.locator('[data-ask-part="message"][data-role="assistant"]');
  const before = await answers.count();
  await chat.locator('[data-ask-part="input"]').fill(text);
  await chat.locator('[data-ask-part="input"]').press('Enter');
  await expect(answers).toHaveCount(before + 1);
  const reply = answers.nth(before);
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

/** Counts the presses of "Talk to a person" that reach the server. */
function countPresses(page: Page): () => number {
  let count = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/e2e-unavailable/handoff')) {
      count += 1;
    }
  });
  return () => count;
}

/** Opens the bot's chat, asks a question and presses "Talk to a person". */
async function pressed(page: Page, bot: string): Promise<Locator> {
  await page.goto(chatOf(bot));
  const chat = page.locator('body');
  await ask(chat, 'Can I talk to someone?');
  await chat.getByRole('button', { name: 'Talk to a person' }).click();
  return chat;
}

/** Reloads the chat and waits for its history. */
async function reloaded(page: Page, answers = 1): Promise<Locator> {
  await page.reload();
  const chat = page.locator('body');
  await expect(chat.locator('[data-ask-part="message"][data-role="assistant"]')).toHaveCount(
    answers,
  );
  return chat;
}

async function expectLink(chat: Locator): Promise<void> {
  const link = chat.locator('[data-ask-part="handoff-link"]');
  await expect(link).toHaveText(LINK.label);
  await expect(link).toHaveAttribute('href', LINK.url);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
}

test("the site's message replaces the default text, also after a reload", async ({ page }) => {
  const presses = countPresses(page);
  let chat = await pressed(page, 'message');
  const status = chat.locator('[data-ask-part="handoff-status"]');
  await expect(status).toHaveText(MESSAGE);
  await expect(status).toHaveAttribute('data-state', 'unavailable');
  await expect(chat.locator('[data-ask-part="handoff-link"]')).toHaveCount(0);
  expect(presses()).toBe(1);

  chat = await reloaded(page);
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(MESSAGE);
});

test("the site's message with its link, also after a reload", async ({ page }) => {
  let chat = await pressed(page, 'message-link');
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(MESSAGE);
  await expectLink(chat);

  chat = await reloaded(page);
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(MESSAGE);
  await expectLink(chat);
});

test('the link with the default text, also after a reload', async ({ page }) => {
  let chat = await pressed(page, 'link');
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(DEFAULT_TEXT);
  await expectLink(chat);

  chat = await reloaded(page);
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(DEFAULT_TEXT);
  await expectLink(chat);
});

test('a form for a message is titled with the message, and a second press goes back to it', async ({
  page,
}) => {
  const presses = countPresses(page);
  let chat = await pressed(page, 'message-form');
  await expect(chat.getByRole('form', { name: MESSAGE })).toBeVisible();
  expect(presses()).toBe(1);

  chat = await reloaded(page);
  const form = chat.getByRole('form', { name: MESSAGE });
  await expect(form).toBeVisible();

  // The visitor writes again and presses again: the open form, under the older answer, gets focus,
  // and nothing is asked again.
  await ask(chat, 'One more question first.');
  const talk = chat.getByRole('button', { name: 'Talk to a person' });
  await expect(talk).not.toHaveAttribute('aria-disabled', 'true');
  await talk.click();
  await expect(form.getByRole('textbox', { name: 'Email' })).toBeFocused();
  await expect(chat.getByText(/already asked for a person/)).toHaveCount(0);
  expect(presses()).toBe(1);
  await expect(chat.locator('form[data-ask-part="form"]')).toHaveCount(1);
});

test("hide: 'button' shows no button, and a request in words still gets the message and link", async ({
  page,
}) => {
  await page.goto(chatOf('hide-button'));
  let chat = page.locator('body');
  const talk = chat.getByRole('button', { name: 'Talk to a person' });
  await ask(chat, 'What are your opening hours?');
  await expect(talk).toHaveCount(0);

  chat = await reloaded(page);
  await expect(talk).toHaveCount(0);

  // The model keeps its tool: asked in words, it hands off, and the site's words show.
  const reply = await ask(chat, 'I want to talk to a person [handoff]');
  await expect(reply.locator('[data-ask-part="handoff-status"]')).toHaveText(MESSAGE);
  await expectLink(reply);
  await expect(talk).toHaveCount(0);

  chat = await reloaded(page, 2);
  await expect(chat.locator('[data-ask-part="handoff-status"]')).toHaveText(MESSAGE);
  await expectLink(chat);
  await expect(talk).toHaveCount(0);
});
