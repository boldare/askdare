import { expect, type Locator, type Page, test } from '@playwright/test';

// Approving a tool call in the chat (ADR-0038): the demo bots' `book_call` waits for the visitor.
// The mock model calls it for a message with "[book]", and answers the visitor's approval or
// decline as the model would. Every test starts a new visitor, so each card is its own.
const APP = 'http://localhost:3100';
const SUMMARY = 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com';

async function ask(chat: Locator, text: string): Promise<Locator> {
  await chat.getByRole('textbox', { name: 'Type your message…' }).fill(text);
  await chat.getByRole('textbox', { name: 'Type your message…' }).press('Enter');
  const reply = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

const card = (scope: Locator): Locator => scope.getByRole('group', { name: SUMMARY });

async function lastAnswer(chat: Locator): Promise<Locator> {
  const reply = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

for (const [where, url, scope] of [
  ['in the iframe widget', `${APP}/api/chat/embed/demo?theme=halo`, 'body'],
  ['inside a page', `${APP}/inline`, '[data-askdare-root]'],
] as const) {
  test.describe(`a card ${where}`, () => {
    const open = async (page: Page): Promise<Locator> => {
      await page.goto(url);
      return page.locator(scope);
    };

    test('approved: the tool runs, and the card keeps it after a reload', async ({ page }) => {
      const chat = await open(page);
      const reply = await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
      await expect(reply).toContainText('Please approve it below.');
      await expect(card(reply)).toBeVisible();
      // The only card of the conversation; `reply` moves to the next answer once it comes.
      const pending = card(chat);
      await expect(pending).toHaveAttribute('data-ask-part', 'tool-approval');
      await expect(pending).toHaveAttribute('data-state', 'pending');
      const answered = page.waitForResponse((response) =>
        response.url().endsWith('/api/chat/messages'),
      );
      await pending.getByRole('button', { name: 'Approve' }).click();
      const request = (await answered).request().postDataJSON() as Record<string, unknown>;
      expect(request).toMatchObject({ text: '', approval: { approve: true } });
      expect(JSON.stringify(request)).not.toContain('ana@example.com');
      await expect(await lastAnswer(chat)).toContainText('Booked: see you on Tuesday at 10:00.');
      await expect(pending).toHaveAttribute('data-state', 'approved');
      await expect(pending.getByRole('status')).toHaveText('Approved.');
      await expect(pending.getByRole('button', { name: 'Approve' })).toBeDisabled();
      // No message of the visitor's for an answer to a card.
      await expect(chat.locator('[data-ask-part="message"][data-role="user"]')).toHaveCount(1);

      await page.reload();
      const restored = card(chat);
      await expect(restored).toHaveAttribute('data-state', 'approved');
      await expect(chat.getByText('Booked: see you on Tuesday at 10:00.')).toBeVisible();
    });

    test('declined: the bot answers, and nothing is booked', async ({ page }) => {
      const chat = await open(page);
      const reply = await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
      await card(reply).getByRole('button', { name: 'Decline' }).click();
      await expect(await lastAnswer(chat)).toContainText('All right, I didn’t book the call.');
      await expect(card(chat)).toHaveAttribute('data-state', 'declined');
      await expect(card(chat).getByRole('status')).toHaveText('Declined.');
    });

    test('expired: a message written instead leaves it unapproved', async ({ page }) => {
      const chat = await open(page);
      await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
      await ask(chat, 'Actually, what are your prices?');
      await expect(card(chat)).toHaveAttribute('data-state', 'expired');
      await expect(card(chat).getByRole('status')).toHaveText(
        'This request expired. Ask again if you still want it.',
      );
      await page.reload();
      await expect(card(chat)).toHaveAttribute('data-state', 'expired');
      await expect(card(chat).getByRole('button', { name: 'Approve' })).toBeDisabled();
    });

    test('pending after a reload, and answered once', async ({ page }) => {
      const chat = await open(page);
      await ask(chat, 'Book us a call on Tuesday at 10:00 [book]');
      await page.reload();
      const pending = card(chat);
      await expect(pending).toHaveAttribute('data-state', 'pending');
      const answered = page.waitForRequest((request) =>
        request.url().endsWith('/api/chat/messages'),
      );
      await pending.getByRole('button', { name: 'Approve' }).click();
      const sent = await answered;
      await expect(await lastAnswer(chat)).toContainText('Booked');
      // The same answer again, as a second tab or a replay would send it.
      const headers = await sent.allHeaders();
      const again = await page.request.post(sent.url(), {
        headers: {
          authorization: headers['authorization'] ?? '',
          'content-type': 'application/json',
          origin: APP,
        },
        data: sent.postData() ?? '',
      });
      expect(again.status()).toBe(409);
      expect(await again.json()).toMatchObject({
        error: { code: 'invalid_input', key: 'error.approvalAnswered' },
      });
    });
  });
}
