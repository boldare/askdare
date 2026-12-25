import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const APP = 'http://localhost:3100';

// The docs pages, rendered from docs/*.md at build time (ADR-0010).
test('renders a guide with its contents, code and links to other guides', async ({ page }) => {
  await page.goto(`${APP}/docs/getting-started`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Getting started');
  await expect(page.getByRole('complementary', { name: 'On this page' })).toBeVisible();
  await expect(page.locator('.code pre').first()).toContainText('npm install');
  // A link between guides stays on the site; one out of docs/ goes to GitHub.
  await page.getByRole('link', { name: 'going-public checklist' }).first().click();
  await expect(page).toHaveURL(/\/docs\/going-public$/);
});

test('finds a section by its words and opens it', async ({ page }) => {
  await page.goto(`${APP}/docs`);
  await page.getByRole('button', { name: 'Search the docs' }).click();
  await page.getByRole('searchbox', { name: 'Search the docs' }).fill('frame ancestors');
  const first = page.locator('.d-hits a').first();
  await expect(first).toBeVisible();
  // Guides come before decision records.
  await expect(first).not.toHaveAttribute('href', /\/docs\/adr\//);
  await first.click();
  await expect(page).toHaveURL(/\/docs\/[a-z-]+#/);
});

test('the examples lead to a recipe, whose code links to GitHub', async ({ page }) => {
  await page.goto(`${APP}/docs/examples`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Examples');
  // The sidebar has the recipes in their own group (collapsed on phones, so no role queries).
  const group = page.locator('.d-side-group', { hasText: 'Examples' });
  await expect(group.locator('a[href="/docs/recipe-booking"]')).toHaveCount(1);
  await expect(group.locator('a[href="/docs/recipe-travel-desk"]')).toHaveCount(1);

  await page
    .locator('.d-article')
    .getByRole('link', { name: 'Order status for a signed-in customer', exact: true })
    .click();
  await expect(page).toHaveURL(/\/docs\/recipe-order-status$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Order status for a signed-in customer',
  );
  // The tool's code, highlighted.
  await expect(page.locator('.code pre', { hasText: "name: 'get_order_status'" })).toHaveCount(1);
  // The recipe's code lives in site/recipes/, outside docs/: its links go to GitHub.
  await expect(
    page.locator('.d-article').getByRole('link', { name: 'tools.ts', exact: true }).first(),
  ).toHaveAttribute(
    'href',
    'https://github.com/boldare/askdare/blob/main/site/recipes/order-status/tools.ts',
  );
});

test('the examples page links to every live example and recipe', async ({ page, request }) => {
  await page.goto(`${APP}/examples`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Examples to try and to copy');
  const links = await page
    .getByRole('main')
    .locator('a[href^="/"]')
    .evaluateAll((all) => [...new Set(all.map((link) => link.getAttribute('href') ?? ''))]);
  for (const path of ['/examples/space', '/examples/ai-sdk', '/examples/ag-ui', '/demo-console']) {
    expect(links).toContain(path);
  }
  for (const path of links) {
    // The demo console allows five visits a minute; e2e/demo-console.spec.ts opens it.
    if (path === '/demo-console') continue;
    expect((await request.get(`${APP}${path}`)).status(), path).toBe(200);
  }
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('a guide has no axe violations', async ({ page }) => {
  await page.goto(`${APP}/docs/configuration`);
  const results = await new AxeBuilder({ page }).include('.docs').analyze();
  expect(results.violations).toEqual([]);
});
