import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { IDENTITY_SECRET } from './support/admin';
import { AXE_TAGS } from './support/axe';

// Live chat settings in the console's Live view (ADR-0057), on the route of their own
// (site/app/api/e2e-settings): each project has its own bot. One test per project and at most two
// sign-ins in each: both projects sign in from one address, and the route allows 5 a minute. Each
// test first resets what an earlier attempt saved on its bot. The mobile project runs on a phone.
const APP = 'http://localhost:3100';
const ROUTE = `${APP}/api/e2e-settings`;
const CODE_MESSAGE = 'We answer on weekdays from 9:00.';
const SAVED = 'Saved. New requests use it within 30 seconds.';
/** A poll every 15 s without an open chat, with room for a slow machine. */
const LIST = { timeout: 20_000 };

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

/** Signs in with an identity token and opens Settings in the Live view. */
async function openSettings(page: Page, user: string, name: string): Promise<void> {
  await page.goto(`${ROUTE}/admin#identity=${adminToken(user, name)}`);
  const nav = page.getByRole('navigation', { name: 'Console', exact: true });
  await expect(nav.getByRole('button', { name: /^Live/ })).toHaveAttribute('aria-current', 'page');
  const toggle = page.getByRole('button', { name: 'Settings', exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const heading = page.getByRole('heading', { name: 'Live chat settings' });
  await expect(heading).toBeFocused();
  await expect(page.locator('.ac-ls form, .ac-ls dl').first()).toBeVisible();
}

/** Drops every saved value an earlier attempt left, one field at a time. */
async function resetAll(page: Page): Promise<void> {
  const reset = page.getByRole('button', { name: 'Use the code’s value' });
  for (let left = await reset.count(); left > 0; left = await reset.count()) {
    await reset.first().click();
    await expect(reset).toHaveCount(left - 1);
  }
}

const rowOf = (page: Page, field: string): Locator => page.locator(`[data-field="${field}"]`);

async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('form').getByRole('status')).toHaveText(SAVED);
}

test('owners save and reset each field, meet a conflict, and turn live chat off for a visitor', async ({
  browser,
  page,
}) => {
  test.skip(test.info().project.name !== 'chromium', 'The phone has its own test below.');
  test.setTimeout(180_000);
  await openSettings(page, 'e2e-settings-a', 'Anna');

  await test.step('reset what an earlier attempt saved', () => resetAll(page));

  const FIELDS: readonly {
    readonly field: string;
    readonly change: () => Promise<void>;
    readonly saved: string;
    readonly isCode: () => Promise<void>;
  }[] = [
    {
      field: 'enabled',
      change: () => page.getByRole('checkbox', { name: 'Live chat on' }).uncheck(),
      saved: 'Saved in the console: off.',
      isCode: () => expect(page.getByRole('checkbox', { name: 'Live chat on' })).toBeChecked(),
    },
    {
      field: 'answerIn',
      change: () => page.getByRole('radio', { name: 'Only in this console' }).check(),
      saved: 'Saved in the console: Only in this console.',
      isCode: () =>
        expect(page.getByRole('radio', { name: 'Wherever the app has set up' })).toBeChecked(),
    },
    {
      field: 'waitMinutes',
      change: () => page.getByLabel('Minutes a visitor waits').fill('7'),
      saved: 'Saved in the console: 7.',
      isCode: () => expect(page.getByLabel('Minutes a visitor waits')).toHaveValue('10'),
    },
    {
      field: 'idleMinutes',
      change: () => page.getByLabel('Minutes before a quiet chat ends').fill('45'),
      saved: 'Saved in the console: 45.',
      isCode: () => expect(page.getByLabel('Minutes before a quiet chat ends')).toHaveValue('30'),
    },
    {
      field: 'names',
      change: () =>
        page.getByRole('checkbox', { name: 'Show colleagues’ names to visitors' }).uncheck(),
      saved: 'Saved in the console: off.',
      isCode: () =>
        expect(
          page.getByRole('checkbox', { name: 'Show colleagues’ names to visitors' }),
        ).toBeChecked(),
    },
    {
      field: 'message',
      change: () => page.getByRole('textbox', { name: 'Text', exact: true }).fill('Back on Monday'),
      saved: 'Saved in the console: Back on Monday.',
      isCode: () =>
        expect(page.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue(CODE_MESSAGE),
    },
  ];
  for (const { field, change, saved, isCode } of FIELDS) {
    await test.step(`${field} is saved, then reset to the code’s value`, async () => {
      const row = rowOf(page, field);
      await change();
      await save(page);
      await expect(row).toContainText(saved);
      await expect(row).toContainText('Changed by Anna, ');
      await expect(row.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/);
      await row.getByRole('button', { name: 'Use the code’s value' }).click();
      await expect(row).toContainText('Reset to the code’s value by Anna, ');
      await expect(row.getByRole('button', { name: 'Use the code’s value' })).toHaveCount(0);
      await isCode();
    });
  }

  await test.step('a stale save shows the other owner’s change and saves nothing', async () => {
    const otherContext = await browser.newContext();
    const other = await otherContext.newPage();
    await openSettings(other, 'e2e-settings-b', 'Tom');
    await other.getByLabel('Minutes a visitor waits').fill('20');
    await save(other);
    await otherContext.close();

    const minutes = page.getByLabel('Minutes a visitor waits');
    await minutes.fill('7');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const notice = page.locator('.ac-ls .ac-live-warn', { hasText: 'Nothing was saved.' });
    await expect(notice).toBeFocused();
    await expect(notice.locator('li')).toHaveText(/^Minutes a visitor waits: 20, by Tom, /);
    await expect(rowOf(page, 'waitMinutes')).toContainText('Saved in the console: 20.');
    await expect(minutes).toHaveValue('7');

    await save(page);
    await expect(rowOf(page, 'waitMinutes')).toContainText(
      'Saved in the console: 7. Changed by Anna',
    );
    await expect(notice).toHaveCount(0);
    await rowOf(page, 'waitMinutes').getByRole('button', { name: 'Use the code’s value' }).click();
    await expect(minutes).toHaveValue('10');
  });

  await test.step('live chat off with a saved message reaches a visitor', async () => {
    const taking = page.getByRole('switch', { name: 'Taking chats' });
    await taking.check();
    await expect(taking).toBeChecked();
    await page.getByRole('checkbox', { name: 'Live chat on' }).uncheck();
    await expect(page.getByText('While live chat is off, visitors who ask')).toBeVisible();
    await page.getByRole('textbox', { name: 'Text', exact: true }).fill('Back on Monday at 9:00.');
    await save(page);

    const visitorContext = await browser.newContext();
    const visitor = await visitorContext.newPage();
    await visitor.goto(`${ROUTE}/embed/settings-desktop`);
    const field = visitor.getByRole('textbox', { name: 'Type your message…' });
    await field.fill('Hello');
    await field.press('Enter');
    await expect(
      visitor.locator('[data-ask-part="message"][data-role="assistant"]').last(),
    ).toHaveAttribute('data-status', 'done');
    await visitor.getByRole('button', { name: 'Talk to a person' }).click();
    await expect(visitor.locator('[data-ask-part="handoff-status"]')).toHaveText(
      'Back on Monday at 9:00.',
    );
    await visitorContext.close();

    const polled = page.waitForResponse((response) => response.url().endsWith('/admin/api/live'));
    const toggle = page.getByRole('button', { name: 'Settings', exact: true });
    await toggle.click();
    await expect(toggle).toBeFocused();
    expect((await polled).ok()).toBe(true);
    await expect(page.getByText('Nobody is waiting')).toBeVisible(LIST);
    await toggle.click();
    await expect(page.locator('.ac-ls form')).toBeVisible();
    await resetAll(page);
    await expect(page.getByRole('checkbox', { name: 'Live chat on' })).toBeChecked();
  });

  await test.step('Settings pass axe in light and dark', async () => {
    expect(await axe(page)).toEqual([]);
  });
});

test('on a phone, an owner saves by keyboard, nothing scrolls sideways, and a reviewer reads only', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'mobile', 'The desktop has its own test above.');
  test.setTimeout(120_000);
  await openSettings(page, 'e2e-settings-phone', 'Pia');

  await test.step('reset what an earlier attempt saved', () => resetAll(page));

  const minutes = page.getByLabel('Minutes a visitor waits');
  const saveButton = page.getByRole('button', { name: 'Save', exact: true });

  await test.step('a field saved by keyboard only', async () => {
    for (let step = 0; step < 10; step += 1) {
      if (await minutes.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(minutes).toBeFocused();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('12');
    for (let step = 0; step < 20; step += 1) {
      if (await saveButton.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(saveButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('form').getByRole('status')).toHaveText(SAVED);
    await expect(saveButton).toBeFocused();
    await expect(rowOf(page, 'waitMinutes')).toContainText(
      'Saved in the console: 12. Changed by Pia',
    );
  });

  await test.step('no sideways scrolling at 360 × 780 and at 640 × 450', async () => {
    // Two languages, so the rows of the message editor show with Remove.
    await page.getByRole('button', { name: 'Add a language' }).click();
    for (const size of [
      { width: 360, height: 780 },
      { width: 640, height: 450 },
    ]) {
      await page.setViewportSize(size);
      const fits = await page.evaluate(() => {
        const root = document.scrollingElement;
        return root !== null && root.scrollWidth <= root.clientWidth;
      });
      expect(fits, `${size.width} × ${size.height}`).toBe(true);
      await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
      await saveButton.scrollIntoViewIfNeeded();
      await expect(saveButton).toBeInViewport();
    }
    await page.getByRole('button', { name: 'Remove the language in row 2' }).click();
    await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
    await page.setViewportSize({ width: 412, height: 839 });
  });

  await test.step('Settings pass axe in light and dark', async () => {
    expect(await axe(page)).toEqual([]);
  });

  await test.step('a reviewer reads the values, with no control', async () => {
    // A load of its own: the console takes the identity token only when it starts.
    await page.goto('about:blank');
    await openSettings(page, 'e2e-settings-reader', 'Rita');
    await expect(
      page.getByText('Your role can read these settings but not change them.'),
    ).toBeVisible();
    const settings = page.locator('.ac-ls');
    await expect(settings.locator('input, textarea, select')).toHaveCount(0);
    await expect(settings.getByRole('button')).toHaveCount(0);
    const wait = settings.locator('dl > div', { hasText: 'Minutes a visitor waits' });
    await expect(wait.locator('dd')).toContainText('In use: 12');
    await expect(wait.locator('dd')).toContainText('Saved in the console: 12. Changed by Pia');
    await expect(settings.locator('dl > div', { hasText: 'Message while nobody' })).toContainText(
      `In use: ${CODE_MESSAGE}`,
    );
    expect(await axe(page)).toEqual([]);
  });
});
