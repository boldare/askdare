import { expect, type Locator, type Page, test } from '@playwright/test';
import { SPACE_APIS } from './support/space';

// Mission Control (/examples/space, 0.9-d2): three tools on public APIs, each with a card and reply
// options. The mocked OpenAI API calls a tool for "[space:iss]", "[space:launches]",
// "[space:apod]" and "[space:apod-down]"; the tools reach e2e/servers/space-apis.mjs, which answers
// from recorded JSON, never the real APIs.
const APP = 'http://localhost:3100';
const HOST = 'http://127.0.0.1:4100/';

const answers = (chat: Locator) => chat.locator('[data-ask-part="message"][data-role="assistant"]');

async function ask(chat: Locator, text: string): Promise<Locator> {
  const before = await answers(chat).count();
  await chat.getByRole('textbox', { name: /Type your message|Napisz wiadomość/ }).fill(text);
  await chat.getByRole('textbox', { name: /Type your message|Napisz wiadomość/ }).press('Enter');
  await expect(answers(chat)).toHaveCount(before + 1);
  const reply = answers(chat).last();
  await expect(reply).toHaveAttribute('data-status', 'done');
  return reply;
}

const card = (scope: Locator, tool: string) =>
  scope.locator(`[data-ask-part="tool-result"][data-ask-tool="${tool}"]`);

async function openPage(page: Page): Promise<Locator> {
  await page.goto(`${APP}/examples/space`);
  const chat = page.locator('[data-askdare-root]');
  await expect(chat.getByRole('textbox')).toBeEnabled();
  return chat;
}

test('the page explains the cards and links to the docs and the source', async ({ page }) => {
  await openPage(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mission Control on live data');
  await expect(page.getByRole('link', { name: 'the source on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/boldare/askdare/tree/main/site/examples/space',
  );
  await expect(page.getByRole('link', { name: 'the Mission Control example' })).toHaveAttribute(
    'href',
    'https://github.com/boldare/askdare/tree/main/examples/mission-control',
  );
  await expect(page.getByRole('link', { name: 'Tools', exact: true }).first()).toHaveAttribute(
    'href',
    /^\/docs\/tools/,
  );
});

test('the ISS shows on a map, with its numbers, its source and options', async ({ page }) => {
  const chat = await openPage(page);
  const reply = await ask(chat, 'Where is the ISS? [space:iss]');
  const iss = card(reply, 'get_iss_position');
  await expect(iss.locator('figcaption')).toHaveText('International Space Station · over Poland');
  await expect(iss.getByRole('img', { name: 'World map with the ISS over Poland' })).toBeVisible();
  await expect(iss.locator('dd')).toHaveText(['50.06° N', '19.94° E', '417 km', '27,608 km/h']);
  await expect(iss.getByRole('link', { name: 'wheretheiss.at' })).toHaveAttribute(
    'href',
    'https://wheretheiss.at/',
  );
  // Only what `ui` picked reaches the page: the model's English country name stays on the server.
  await expect(iss.locator('[data-space-stale]')).toHaveCount(0);

  const options = reply.getByRole('group', { name: 'Suggested replies' });
  await expect(options.getByRole('button')).toHaveText([
    'Where is it now?',
    'When is the next launch?',
  ]);
  await options.getByRole('button', { name: 'When is the next launch?' }).click();
  await expect(chat.locator('[data-ask-part="message"][data-role="user"]').last()).toHaveText(
    'When is the next launch?',
  );
  await expect(answers(chat).last()).toContainText('You said: When is the next launch?');
});

test('the next launch counts down, with the ones after it and no images', async ({
  page,
  request,
}) => {
  const chat = await openPage(page);
  const reply = await ask(chat, 'When is the next launch? [space:launches]');
  const launches = card(reply, 'get_next_launches');
  await expect(launches.locator('figcaption')).toHaveText('Next launches');
  await expect(launches.locator('.tool-card-value')).toHaveText('Falcon 9 Block 5 | NROL-132');
  await expect(launches.locator('.space-launch-where')).toHaveText(
    'SpaceX · Space Launch Complex 4E, Vandenberg SFB, CA, USA',
  );
  await expect(launches.locator('.space-status')).toHaveText('Go');
  const countdown = launches.getByRole('timer');
  await expect(countdown).toHaveText(/^T− 1 d 0[12]:\d\d:\d\d$/);
  const first = await countdown.textContent();
  await expect(countdown).not.toHaveText(first ?? '');
  await expect(launches.locator('.space-more li')).toHaveCount(2);
  await expect(launches.getByRole('link', { name: 'The Space Devs' })).toHaveAttribute(
    'href',
    'https://thespacedevs.com/llapi',
  );
  await expect(launches.locator('img')).toHaveCount(0);
  await expect(
    reply.getByRole('group', { name: 'Suggested replies' }).getByRole('button'),
  ).toHaveText(['Show the next one', 'Where is that pad?', 'Alert me about launches']);

  // The list is cached for 10 minutes for the whole site: asking again sends no request.
  const before = (await (await request.get(`${SPACE_APIS}/debug/requests`)).json()) as Record<
    string,
    number
  >;
  await ask(chat, 'And SpaceX? [space:launches]');
  const after = (await (await request.get(`${SPACE_APIS}/debug/requests`)).json()) as Record<
    string,
    number
  >;
  const path = '/launch-library/2.3.0/launches/upcoming/';
  expect(before[path]).toBeGreaterThan(0);
  expect(after[path]).toBe(before[path]);
});

test('the picture of the day is a link with its credit, never the image', async ({ page }) => {
  const chat = await openPage(page);
  const reply = await ask(chat, 'Show me today’s space picture [space:apod]');
  const picture = card(reply, 'get_space_picture');
  await expect(picture.locator('figcaption')).toHaveText(
    'Astronomy Picture of the Day · 4 December 2026',
  );
  await expect(picture.locator('.tool-card-value')).toHaveText('Northern Mercury from BepiColombo');
  await expect(picture.locator('.space-credit')).toHaveText(
    'Credit: ESA/BepiColombo/MTM; License: CC BY-SA 3.0 IGO',
  );
  await expect(picture.getByRole('link', { name: 'CC BY-SA 3.0 IGO' })).toHaveAttribute(
    'href',
    'https://creativecommons.org/licenses/by-sa/3.0/igo/',
  );
  await expect(
    picture.getByRole('link', { name: 'Astronomy Picture of the Day, NASA' }),
  ).toHaveAttribute(
    'href',
    'https://science.nasa.gov/image-article/apod-2026-december-4-northern-mercury-from-bepicolombo/',
  );
  await expect(picture.locator('img, video, iframe')).toHaveCount(0);
  await expect(
    reply.getByRole('group', { name: 'Suggested replies' }).getByRole('button'),
  ).toHaveText(['The picture of 3 December 2026', 'What am I looking at?']);
});

test('a reload brings the cards back', async ({ page }) => {
  const chat = await openPage(page);
  await ask(chat, 'Where is the ISS? [space:iss]');
  await ask(chat, 'Next launch? [space:launches]');
  await ask(chat, 'Today’s picture? [space:apod]');
  await page.reload();
  await expect(chat.locator('[data-ask-part="tool-result"]')).toHaveCount(3);
  for (const tool of ['get_iss_position', 'get_next_launches', 'get_space_picture']) {
    await expect(card(chat, tool)).toHaveCount(1);
  }
  await expect(card(chat, 'get_space_picture').locator('.tool-card-value')).toHaveText(
    'Northern Mercury from BepiColombo',
  );
});

test('an API that fails gives the “unavailable” answer and no card', async ({ page }) => {
  const chat = await openPage(page);
  const reply = await ask(chat, 'The picture of 1 January 2000? [space:apod-down]');
  await expect(reply).toContainText('Sorry, that data is unavailable right now.');
  await expect(reply.locator('[data-ask-part="tool-result"]')).toHaveCount(0);
  await expect(reply.getByRole('group', { name: 'Suggested replies' })).toHaveCount(0);
});

test('the page’s chat speaks Polish with ?lang=pl', async ({ page }) => {
  await page.goto(`${APP}/examples/space?lang=pl`);
  const chat = page.locator('[data-askdare-root]');
  const reply = await ask(chat, 'Następny start? [space:launches]');
  const launches = card(reply, 'get_next_launches');
  await expect(launches.locator('figcaption')).toHaveText('Najbliższe starty');
  await expect(launches.locator('.space-status')).toHaveText('Potwierdzony');
  await expect(
    reply.getByRole('group', { name: 'Proponowane odpowiedzi' }).getByRole('button'),
  ).toHaveText(['Pokaż kolejny', 'Gdzie jest ta wyrzutnia?', 'Powiadamiaj mnie o startach']);
});

test('the widget speaks Polish on a Polish page, cards and options included', async ({ page }) => {
  await page.goto(`${HOST}?bot=space&lang=pl`);
  await page.getByRole('button', { name: /Otwórz czat|Open chat/ }).click();
  await expect(page.locator('[part="launcher"]')).toHaveAttribute('data-ready', '');
  const chat = page.frameLocator('iframe[title]').locator('body');
  const reply = await ask(chat, 'Gdzie jest ISS? [space:iss]');
  const iss = card(reply, 'get_iss_position');
  await expect(iss.locator('figcaption')).toHaveText(
    'Międzynarodowa Stacja Kosmiczna · nad: Polska',
  );
  await expect(iss.locator('dt')).toHaveText(['Szerokość', 'Długość', 'Wysokość', 'Prędkość']);
  await expect(
    reply.getByRole('group', { name: 'Proponowane odpowiedzi' }).getByRole('button'),
  ).toHaveText(['Gdzie jest teraz?', 'Kiedy najbliższy start?']);
});
