import { expect, type Locator, test } from '@playwright/test';

// Attachments in the app's own file store (ADR-0037), with memoryFiles() and an item store: the
// widget uploads as before, every turn sends the files inline to the mocked OpenAI API, and
// nothing goes to OpenAI Files. The site serves this bot only in the end-to-end tests
// (app/api/e2e-files).
const CHAT = 'http://localhost:3100/api/e2e-files/embed/files';
const MOCK_OPENAI = 'http://127.0.0.1:4110';
// 1×1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n%%EOF\n');

async function ask(chat: Locator, text: string): Promise<Locator> {
  await chat.getByRole('textbox').fill(text);
  await chat.getByRole('textbox').press('Enter');
  const reply = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

test('sends files from its own store inline on every turn, never to OpenAI Files', async ({
  page,
  request,
}) => {
  const openaiFiles = async () =>
    (await (await request.get(`${MOCK_OPENAI}/debug/files`)).json()) as string[];
  const filesBefore = await openaiFiles();
  await page.goto(CHAT);
  const chat = page.locator('body');
  await expect(chat.getByRole('heading', { name: 'Files in your own storage' })).toBeVisible();

  await chat.locator('input[type="file"]').setInputFiles([
    { name: 'IMG_0042.png', mimeType: 'image/png', buffer: PNG },
    { name: 'offer.pdf', mimeType: 'application/pdf', buffer: PDF },
  ]);
  await expect(chat.locator('[data-ask-part="attachments"] [data-status="ready"]')).toHaveCount(2);
  const first = await ask(chat, 'What is in these?');
  await expect(first).toContainText(
    'You said: What is in these? (stateless, visitor message 1) [2 inline files]',
  );
  await expect(chat.locator('[data-ask-part="message-attachments"] li')).toHaveCount(2);

  // The next turn replays both files, read back from the store.
  const next = await ask(chat, 'And now?');
  await expect(next).toContainText('(stateless, visitor message 2) [2 inline files]');
  const requests = (await (await request.get(`${MOCK_OPENAI}/debug/requests`)).json()) as {
    input: string;
  }[];
  // The mock's log is shared by every worker: find this turn's request, not the latest one.
  const last = requests.findLast((sent) => sent.input.includes('And now?'))?.input ?? '';
  expect(last).toContain('data:image/jpeg;base64,');
  expect(last).toContain('data:application/pdf;base64,');
  expect(last).not.toContain('file_id');
  expect(await openaiFiles()).toEqual(filesBefore);

  // The conversation holds three files at most: one more is refused, with a clear message.
  await chat.locator('input[type="file"]').setInputFiles([
    { name: 'a.png', mimeType: 'image/png', buffer: PNG },
    { name: 'b.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await expect(chat.locator('[data-ask-part="attachments"] [data-status="ready"]')).toHaveCount(2);
  await chat.getByRole('textbox').fill('Two more');
  await chat.getByRole('textbox').press('Enter');
  await expect(
    chat.getByText('This conversation can have up to 3 files. Start a new one to attach more.'),
  ).toBeVisible();

  await chat.getByRole('button', { name: 'Start a new conversation' }).click();
  await chat.getByRole('alertdialog').getByRole('button', { name: 'Start new' }).click();
  await expect(chat.locator('[data-ask-part="message"]')).toHaveCount(0);
  expect(await openaiFiles()).toEqual(filesBefore);
});
