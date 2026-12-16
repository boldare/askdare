import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, type Request, test } from '@playwright/test';
import { AXE_TAGS } from './support/axe';

// The AI SDK example (/examples/ai-sdk, ADR-0043): `useChat` with @boldare/askdare-ai-sdk on the
// demo `support` bot and the site's components in AI Elements' shape, against the mock model.
// Each test is a new visitor. The two form submissions here count against the support bot's 5 a
// minute per address, with the two of ag-ui.spec.ts and the inline lead form test of forms.spec.ts.
const PAGE = 'http://localhost:3100/examples/ai-sdk';
const CHAT = '.ai-sdk-chat';
const SUMMARY = 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com';
const MESSAGE_FIELDS = ['botId', 'text', 'locale', 'resumeToken', 'attachments', 'approval'];

async function open(page: Page): Promise<Locator> {
  await page.goto(PAGE);
  const chat = page.locator(CHAT);
  // Ready once the stored conversation (none for a new visitor) has loaded.
  await expect(chat).toHaveAttribute('data-ready', 'true');
  return chat;
}

const field = (chat: Locator): Locator => chat.getByRole('textbox', { name: 'Type your message…' });

/** Sends a message and resolves to its answer, once done. */
async function ask(chat: Locator, text: string): Promise<Locator> {
  const answers = chat.locator('[data-from="assistant"]');
  const before = await answers.count();
  await field(chat).fill(text);
  // The composer's own button: forms under answers have a Send button too.
  await expect(
    chat.locator('.aie-prompt-input').getByRole('button', { name: 'Send' }),
  ).toBeEnabled();
  await field(chat).press('Enter');
  await expect(answers).toHaveCount(before + 1);
  const reply = answers.last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

/** The next `POST /api/chat/messages`, as sent. */
const nextMessage = (page: Page): Promise<Request> =>
  page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/chat/messages'),
  );

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('shows the AI notice before the first message', async ({ page }) => {
  const chat = await open(page);
  const notice = chat.locator('[data-part="notice"]');
  await expect(notice).toHaveText('You’re chatting with an AI assistant. It can make mistakes.');
  await ask(chat, 'Hello');
  const first = chat.locator('[data-from]').first();
  const [above, below] = await Promise.all([notice.boundingBox(), first.boundingBox()]);
  expect(above?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(below?.y ?? 0);
});

test('answers with text', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'What does the Business plan include?');
  await expect(reply).toContainText('You said: What does the Business plan include?');
  // The live region reads the finished answer once.
  await expect(chat.getByRole('status')).toContainText('You said:');
});

test('shows citations: a link, and a document by its title', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'Where are your prices? [cite]');
  await expect(reply).toContainText('pricing page [1]');
  const link = reply.getByRole('link', { name: 'Brightloop pricing' });
  await expect(link).toHaveAttribute('href', 'https://example.com/pricing');
  await expect(reply.getByRole('listitem').filter({ hasText: 'plans-guide.md' })).toBeVisible();
  await expect(reply.getByRole('link', { name: 'plans-guide.md' })).toHaveCount(0);
});

test('draws a tool card by its tool’s name', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'What time is it in Warsaw? [card]');
  const card = reply.locator('[data-tool="get_current_time"][data-card="true"]');
  await expect(card).toContainText('Europe/Warsaw');
  await expect(card.getByRole('definition').last()).not.toBeEmpty();
});

test('offers reply options as plain text, and a click sends one', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'What can you do? [options]');
  const option = reply.getByRole('button', { name: '**Show** prices' });
  await expect(option).toBeVisible();
  const sent = nextMessage(page);
  await option.click();
  expect((await sent).postDataJSON()).toMatchObject({ text: '**Show** prices' });
  await expect(chat.locator('[data-from="user"]').last()).toHaveText('**Show** prices');
  await expect(chat.locator('[data-from="assistant"]').last()).toHaveAttribute(
    'data-status',
    'done',
  );
  // Options belong to the latest answer only.
  await expect(reply.getByRole('button', { name: '**Show** prices' })).toHaveCount(0);
});

test('shows a form under the answer and sends it', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'Can I get an offer for 40 people? [form]');
  const form = reply.getByRole('form', { name: 'Get an offer' });
  await form.getByLabel('Name', { exact: true }).fill('Ana');
  await form.getByLabel('Email').fill(`ana.${randomUUID().slice(0, 8)}@example.com`);
  await form.getByLabel('Brightloop may contact me about my request.').check();
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(reply).toContainText(
    'Thanks! Brightloop’s sales team will write to you. (This is a demo: nobody will.)',
  );
});

test('hands off to a person through its form, ending in a final state', async ({ page }) => {
  const chat = await open(page);
  const reply = await ask(chat, 'I want to talk to someone [handoff]');
  const state = reply.locator('[data-part="handoff"]');
  await expect(state).toHaveText('Connecting you with a person…');
  const form = reply.getByRole('form', { name: 'Talk to a person' });
  await form.getByLabel('Name', { exact: true }).fill('Ana');
  await form.getByLabel('Email').fill(`ana.${randomUUID().slice(0, 8)}@example.com`);
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(state).toHaveText('Done. A person from our team will get back to you by email.');
});

for (const [answer, button, reply, status] of [
  [true, 'Approve', 'Booked: see you on Tuesday at 10:00.', 'Approved.'],
  [false, 'Decline', 'All right, I didn’t book the call.', 'Declined.'],
] as const) {
  test(`answers an approval card: ${button.toLowerCase()}d`, async ({ page }) => {
    const chat = await open(page);
    const message = await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
    await expect(message).toContainText('Please approve it below.');
    const card = message.getByRole('group', { name: SUMMARY });
    const sent = nextMessage(page);
    await card.getByRole('button', { name: button }).click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(body).toMatchObject({ text: '', approval: { approve: answer } });
    expect(JSON.stringify(body)).not.toContain('ana@example.com');
    // The answer goes on in the card's message.
    await expect(message).toContainText(reply);
    await expect(card).toContainText(status);
    await expect(card.getByRole('button', { name: button })).toBeDisabled();
    await expect(chat.locator('[data-from="assistant"]')).toHaveCount(1);
  });
}

test('an approval lost on the way can be given again', async ({ page }) => {
  const chat = await open(page);
  const message = await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
  const card = message.getByRole('group', { name: SUMMARY });
  await page.route('**/api/chat/messages', (route) => route.abort(), { times: 1 });
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(chat.getByRole('alert')).toBeVisible();
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(message).toContainText('Booked: see you on Tuesday at 10:00.');
  await expect(chat.getByRole('alert')).toHaveCount(0);
});

test('the Send button’s label is readable while there is nothing to send', async ({ page }) => {
  const chat = await open(page);
  const send = chat.locator('.aie-prompt-input').getByRole('button', { name: 'Send' });
  await expect(send).toBeDisabled();
  // Axe skips disabled buttons.
  const { color, background } = await send.evaluate((button) => {
    const style = getComputedStyle(button);
    return { color: style.color, background: style.backgroundColor };
  });
  expect(color).not.toBe(background);
});

test('sends nothing beyond the protocol’s fields with a second message', async ({ page }) => {
  const chat = await open(page);
  await ask(chat, 'First question');
  const sent = nextMessage(page);
  await ask(chat, 'Second question');
  const body = (await sent).postDataJSON() as Record<string, unknown>;
  expect(Object.keys(body).filter((key) => !MESSAGE_FIELDS.includes(key))).toEqual([]);
  expect(body).toMatchObject({ text: 'Second question', resumeToken: expect.any(String) });
  expect(JSON.stringify(body)).not.toContain('First question');
});

test('a reload restores the messages, the card and its approval', async ({ page }) => {
  const chat = await open(page);
  await ask(chat, 'What time is it in Warsaw? [card]');
  const message = await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
  await message
    .getByRole('group', { name: SUMMARY })
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(message).toContainText('Booked: see you on Tuesday at 10:00.');

  await page.reload();
  const restored = page.locator(CHAT);
  await expect(restored.locator('[data-from="user"]')).toHaveText([
    'What time is it in Warsaw? [card]',
    'Book us a call on Tuesday at 10:00 [book]',
  ]);
  await expect(restored.locator('[data-tool="get_current_time"][data-card="true"]')).toContainText(
    'Europe/Warsaw',
  );
  const card = restored.getByRole('group', { name: SUMMARY });
  await expect(card).toContainText('Approved.');
  await expect(card.getByRole('button', { name: 'Approve' })).toBeDisabled();
  await expect(restored.locator('[data-from="assistant"]').last()).toContainText(
    'Booked: see you on Tuesday at 10:00.',
  );
});

test('renders unsafe Markdown in an answer as inert text', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const chat = await open(page);
  const reply = await ask(
    chat,
    'Look: <img src=x onerror="window.__askdareXss=1"> [x](javascript:alert(1)) ![p](https://example.com/p.png)',
  );
  await expect(reply).toContainText('<img src=x');
  await expect(chat.locator('img')).toHaveCount(0);
  await expect(chat.locator('a[href^="javascript:"]')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as { __askdareXss?: number }).__askdareXss),
  ).toBeUndefined();
  expect(dialogs).toEqual([]);
});

test('has no axe violations in the chat', async ({ page }) => {
  const chat = await open(page);
  const check = async (): Promise<string[]> => {
    // Only the chat: the page around it is the site's, checked elsewhere.
    const { violations } = await new AxeBuilder({ page })
      .withTags([...AXE_TAGS])
      .include(CHAT)
      .analyze();
    return violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
    );
  };
  expect(await check(), 'empty').toEqual([]);
  await ask(chat, 'What time is it in Warsaw? [card]');
  await ask(chat, 'Where are your prices? [cite]');
  await ask(chat, 'What can you do? [options]');
  await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
  expect(await check(), 'conversation').toEqual([]);
});
