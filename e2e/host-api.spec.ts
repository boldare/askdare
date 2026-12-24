import { expect, test } from '@playwright/test';

// The host-page JavaScript API (ADR-0008, level 3) and the visitor's language.
const HOST = 'http://127.0.0.1:4100/';
const MOCK_OPENAI = 'http://127.0.0.1:4110';

test('a page opens the chat from its own button and gets focus back on close', async ({
  page,
  browserName,
}) => {
  // Playwright's WebKit reports the page as inactive after a cross-origin iframe had focus, though
  // the element is the page's active element. Checked by hand in Safari instead.
  test.fixme(browserName === 'webkit', 'focus after a cross-origin iframe, in WebKit');
  await page.goto(`${HOST}?variant=custom`);
  await expect(page.locator('[part="launcher"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chat with us' }).click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await expect(chat.getByRole('textbox')).toBeVisible();
  await chat.getByRole('button', { name: 'Close chat' }).click();
  await expect(page.locator('iframe[title="Chat"]')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Chat with us' })).toBeFocused();
});

test('the chat can sit inside an element of the page', async ({ page }) => {
  await page.goto(`${HOST}?variant=inline`);
  const chat = page.frameLocator('#chat iframe');
  await expect(chat.getByRole('textbox')).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Close chat' })).toHaveCount(0);
  // It fills its element exactly: none of the bubble's offsets carry over.
  const target = await page.locator('#chat').boundingBox();
  const frame = await page.locator('#chat iframe').boundingBox();
  expect(Math.abs((frame?.x ?? 0) - (target?.x ?? 0))).toBeLessThanOrEqual(2);
  expect(Math.abs((frame?.y ?? 0) - (target?.y ?? 0))).toBeLessThanOrEqual(2);
  expect(Math.abs((frame?.width ?? 0) - (target?.width ?? 0))).toBeLessThanOrEqual(2);
  await chat.getByRole('textbox').fill('Inline hello');
  await chat.getByRole('textbox').press('Enter');
  await expect(
    chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toContainText('You said: Inline hello');
});

test('an inline chat waits for its element when the script runs first', async ({ page }) => {
  await page.goto(`${HOST}?variant=early`);
  await expect(page.frameLocator('#chat iframe').getByRole('textbox')).toBeVisible();
  await expect(page.locator('[part="launcher"]')).toHaveCount(0);
});

test('calls made while an inline chat waits for its element still apply', async ({ page }) => {
  await page.goto(`${HOST}?variant=early-queued`);
  await expect(
    page.frameLocator('#chat iframe').getByText('Configured while the page loaded.'),
  ).toBeVisible();
});

test('the page sets the greeting, suggestions and its context, and nothing else', async ({
  page,
  request,
}) => {
  await page.goto(`${HOST}?variant=configure`);
  await page.locator('[part="launcher"]').click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await expect(chat.getByText('Questions about our prices?')).toBeVisible();
  await chat.getByRole('button', { name: 'How much is the Business plan?' }).click();
  await expect(
    chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toContainText('You said: How much is the Business plan?');
  // Tests run in parallel, so find this test's request among all the model saw.
  const all = (await (await request.get(`${MOCK_OPENAI}/debug/requests`)).json()) as {
    instructions: string;
    input: string;
  }[];
  const ours = all.find((sent) => sent.input.includes('[askdare:page-context]'));
  // In the visitor's turn, never in the bot's instructions.
  expect(ours?.input).toContain('Pricing page listing the Free, Team and Business plans.');
  expect(ours?.instructions).not.toContain('Pricing page');
  expect(JSON.stringify(ours)).not.toContain('not-allowed');
});

test('the launcher follows the page’s dark-mode switch before the chat is opened', async ({
  page,
}) => {
  await page.goto(`${HOST}?variant=dark-mode`);
  const launcher = page.locator('[part="launcher"]');
  await expect(launcher).toBeVisible();
  // The demo's bot is light, with the orb launcher on the panel's background.
  const background = () =>
    launcher.evaluate((element) => getComputedStyle(element).backgroundColor);
  const light = await background();
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('[data-askdare]')).toHaveAttribute('data-askdare-scheme', 'dark');
  await expect.poll(background).not.toBe(light);
  await expect(page.locator('iframe[title="Chat"]')).toHaveCount(0);
  // A chat opened now loads in the dark scheme.
  await launcher.click();
  await expect(page.locator('iframe[title="Chat"]')).toHaveAttribute('src', /[?&]scheme=dark/);
  const chat = page.frameLocator('iframe[title="Chat"]');
  await expect(chat.locator('html')).toHaveAttribute('data-ask-scheme', 'dark');
  await expect(chat.getByRole('textbox')).toBeVisible();
});

for (const [variant, signedIn] of [
  ['identity', true],
  ['forged', false],
] as const) {
  test(`identify(): ${signedIn ? 'a signed-in visitor reaches the assistant as themselves' : 'a forged identity reaches nothing'}`, async ({
    page,
    request,
  }) => {
    const warnings: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'warning') warnings.push(message.text());
    });
    await page.goto(`${HOST}?variant=${variant}`);
    await page.locator('[part="launcher"]').click();
    const chat = page.frameLocator('iframe[title="Chat"]');
    const text = `Who am I? (${variant})`;
    await chat.getByRole('textbox').fill(text);
    // The button waits for the visitor's session; Enter before that sends nothing.
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
    ).toContainText(`You said: ${text}`);
    const all = (await (await request.get(`${MOCK_OPENAI}/debug/requests`)).json()) as {
      instructions: string;
      input: string;
    }[];
    const ours = all.find((sent) => sent.input.includes(text));
    if (signedIn) {
      expect(ours?.instructions).toContain('signed in as "Ada Lovelace"');
    } else {
      expect(ours?.instructions).not.toContain('Ada');
      expect(warnings.join('\n')).toContain("askdare('identify') was refused (signature)");
    }
  });
}

test('a bot set to auto speaks the language of the page', async ({ page }) => {
  await page.goto(`${HOST}?lang=pl`);
  await page.getByRole('button', { name: 'Otwórz czat' }).click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await expect(chat.getByRole('textbox')).toHaveAttribute('placeholder', 'Napisz wiadomość…');
  await expect(chat.getByRole('button', { name: 'Wyślij' })).toBeVisible();
  await expect(chat.getByText('Rozmawiasz z asystentem AI. Może popełniać błędy.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zamknij czat' })).toBeVisible();
});

test('the chat follows the page into another language and keeps the conversation', async ({
  page,
  request,
}) => {
  await page.goto(`${HOST}?variant=follow-lang`);
  await page.getByRole('button', { name: 'Open chat' }).click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  const answers = chat.locator('[data-ask-part="message"][data-role="assistant"]');
  await chat.getByRole('textbox').fill('Before the switch');
  await chat.getByRole('textbox').press('Enter');
  await expect(answers.last()).toContainText('You said: Before the switch');
  await chat.getByRole('textbox').fill('A draft');
  const entries = await page.evaluate(() => history.length);
  // A mark in the chat's own window: a reload would wipe it.
  const frame = page.frames().find((candidate) => candidate.url().includes('/embed/'));
  await frame?.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });

  // The page switches its language in place, as a single-page app's language menu does.
  await page.evaluate(() => {
    document.documentElement.lang = 'pl';
  });
  await expect(page.getByRole('button', { name: 'Zamknij czat' })).toBeVisible();
  await expect(chat.getByRole('textbox')).toHaveAttribute('placeholder', 'Napisz wiadomość…');
  await expect(chat.locator('html')).toHaveAttribute('lang', 'pl');
  // In place (ADR-0014, step 2): no reload, so the conversation and the draft stay.
  expect(await frame?.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  await expect(chat.getByRole('textbox')).toHaveValue('A draft');
  await expect(answers.first()).toContainText('You said: Before the switch');
  // The visitor's Back button still leaves the page.
  expect(await page.evaluate(() => history.length)).toBe(entries);

  await chat.getByRole('textbox').fill('Po zmianie języka');
  await chat.getByRole('textbox').press('Enter');
  await expect(answers.last()).toContainText('You said: Po zmianie języka');
  const all = (await (await request.get(`${MOCK_OPENAI}/debug/requests`)).json()) as {
    instructions: string;
    input: string;
  }[];
  const before = all.find((sent) => sent.input.includes('Before the switch'));
  const after = all.find((sent) => sent.input.includes('Po zmianie języka'));
  expect(before?.instructions).toContain('default to en');
  expect(after?.instructions).toContain('default to pl');
});

test('a switch mid-answer lets the answer finish', async ({ page }) => {
  await page.goto(`${HOST}?variant=follow-lang`);
  await page.getByRole('button', { name: 'Open chat' }).click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  const answer = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
  await chat.getByRole('textbox').fill('[slow] still streaming during a switch');
  await chat.getByRole('textbox').press('Enter');
  await expect(answer).toContainText('You said:');
  await page.evaluate(() =>
    (window as unknown as { askdare: (...call: unknown[]) => void }).askdare('configure', {
      locale: 'pl',
    }),
  );
  await expect(chat.getByRole('textbox')).toHaveAttribute('placeholder', 'Napisz wiadomość…');
  await expect(answer).toContainText('You said: [slow] still streaming during a switch');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { events: unknown[] }).events))
    .toContainEqual(expect.objectContaining({ type: 'message.received', outcome: 'completed' }));
  expect(
    await page.evaluate(() => (window as unknown as { events: unknown[] }).events),
  ).not.toContainEqual(expect.objectContaining({ outcome: 'stopped' }));
});

test('calls made before the script loads are queued and run', async ({ page }) => {
  await page.goto(`${HOST}?variant=queued`);
  await page.locator('[part="launcher"]').click();
  await expect(
    page.frameLocator('iframe[title="Chat"]').getByText('Queued before the script loaded.'),
  ).toBeVisible();
});

test('an inline chat neither takes focus nor scrolls the page when it loads', async ({ page }) => {
  await page.goto(`${HOST}?variant=tall`);
  const chat = page.frameLocator('#chat iframe');
  await expect(chat.getByRole('textbox')).toBeAttached();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
});

test.describe('in a Polish browser', () => {
  test.use({ locale: 'pl-PL' });

  test('the launcher follows the browser on a page without a language', async ({ page }) => {
    await page.goto(`${HOST}?lang=none`);
    await expect(page.getByRole('button', { name: 'Otwórz czat' })).toBeVisible();
  });
});

test('the page hears what happens in the chat, without its text', async ({ page }) => {
  await page.goto(`${HOST}?variant=events`);
  await page.locator('[part="launcher"]').click();
  const chat = page.frameLocator('iframe[title="Chat"]');
  await chat.getByRole('textbox').fill('A private question');
  await chat.getByRole('textbox').press('Enter');
  await expect(
    chat.locator('[data-ask-part="message"][data-role="assistant"]').last(),
  ).toContainText('You said: A private question');
  await chat.getByRole('button', { name: 'Close chat' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { events: { type: string }[] }).events.map((event) => event.type),
      ),
    )
    .toEqual(['open', 'ready', 'message.sent', 'message.received', 'close']);
  const events = await page.evaluate(() => (window as unknown as { events: unknown[] }).events);
  expect(events).toContainEqual({
    type: 'message.sent',
    bot: 'demo',
    length: 18,
    attachments: 0,
    source: 'typed',
  });
  expect(events).toContainEqual(
    expect.objectContaining({ type: 'message.received', bot: 'demo', outcome: 'completed' }),
  );
  expect(JSON.stringify(events)).not.toContain('private');
});
