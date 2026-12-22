import { expect, type FrameLocator, type Page, test } from '@playwright/test';

// The home page's dock switches the demo bot's look in place (ADR-0041): the page doesn't load
// again, and the visitor keeps the conversation and an answer under way.
const APP = 'http://localhost:3100';
const GREETING = 'Ask me about Brightloop plans, support or security';
const CARE_GREETING = 'Hello! I can help you with:';

// The hero is a still picture, not a 3D scene that keeps a CI machine's software WebGL busy.
test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }));

// In the iframe a look shows as its preset and variants; BLDR is Halo with an avatar of its own.
const chatOf = (page: Page): FrameLocator => page.frameLocator('iframe[title="Chat"]');
const pick = (page: Page, name: string): Promise<void> =>
  page
    .getByRole('navigation', { name: 'Theme', exact: true })
    .getByRole('link', { name, exact: true })
    .click();

for (const mode of ['bubble', 'inline'] as const) {
  test(`the dock switches the look mid-answer, ${mode}`, async ({ page }) => {
    await page.goto(`${APP}/?theme=aura&mode=${mode}#top`);
    // Gone after a page load.
    await page.evaluate(() => Object.assign(window, { sameLoad: true }));
    if (mode === 'bubble') await page.locator('[part="launcher"]').click();
    const chat = chatOf(page);
    const box = chat.getByRole('textbox');
    await expect(chat.locator('html')).toHaveAttribute('data-ask-preset', 'aura');
    await box.fill('[slow] still answering while the look of this chat changes twice');
    await box.press('Enter');
    const answer = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
    await expect(answer).toContainText('You said:');
    await expect(answer).toHaveAttribute('data-status', 'streaming');

    await pick(page, 'Sage');
    await expect(chat.locator('html')).toHaveAttribute('data-ask-preset', 'sage');
    await expect(page.locator('.demo')).toHaveAttribute('data-theme', 'sage');
    await expect(answer).toContainText('while the look of this chat changes twice');
    await expect(answer).toHaveAttribute('data-status', 'done');

    // Another look keeps the finished conversation, and the address follows.
    await pick(page, 'BLDR, a custom theme');
    await expect(chat.locator('html')).toHaveAttribute('data-ask-avatar', 'initials');
    await expect(chat.locator('[data-ask-part="message"]')).toHaveCount(2);
    await expect(page).toHaveURL(`${APP}/?theme=bldr&mode=${mode}#top`);
    expect(await page.evaluate(() => 'sameLoad' in window)).toBe(true);

    // A reload opens the same look, with the conversation.
    await page.reload();
    if (mode === 'bubble') await page.locator('[part="launcher"]').click();
    await expect(chat.locator('html')).toHaveAttribute('data-ask-avatar', 'initials');
    await expect(chat.locator('[data-ask-part="message"]')).toHaveCount(2);
  });
}

test('Care greets with its own line, and the other looks with the bot’s', async ({ page }) => {
  await page.goto(`${APP}/?theme=care&mode=inline`);
  const chat = chatOf(page);
  await expect(chat.locator('html')).toHaveAttribute('data-ask-preset', 'care');
  await expect(chat.getByText(CARE_GREETING)).toBeVisible();
  await pick(page, 'Halo');
  await expect(chat.locator('html')).toHaveAttribute('data-ask-preset', 'halo');
  await expect(chat.getByText(GREETING)).toBeVisible();
  await expect(chat.getByText(CARE_GREETING)).toHaveCount(0);
});

test('a look picked before the chat is opened is the one it opens in', async ({ page }) => {
  await page.goto(`${APP}/?theme=aura&mode=bubble`);
  await expect(page.locator('[part="launcher"]')).toBeVisible();
  await pick(page, 'Care');
  await page.locator('[part="launcher"]').click();
  await expect(chatOf(page).locator('html')).toHaveAttribute('data-ask-preset', 'care');
  await expect(chatOf(page).getByText(CARE_GREETING)).toBeVisible();
  // The mode's links open the page in the look that is on now.
  await page
    .getByRole('navigation', { name: 'Show the chat' })
    .getByRole('link', { name: 'In the page' })
    .click();
  await expect(page).toHaveURL(`${APP}/?theme=care&mode=inline`);
  await expect(page.locator('.demo')).toHaveAttribute('data-theme', 'care');
});
