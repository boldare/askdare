// Records the shots of the one-click deploy video as screencast frames (issue #79).
//
//   pnpm --filter askdare-recording record [shot…]   scripted shots: home, deploy, chat
//   pnpm --filter askdare-recording record:vercel    the whole flow on Vercel: you sign in,
//                                                    paste the key and the secret, and click
//                                                    Deploy; it records, then films the chat on
//                                                    the new app and runs the edit
//
// APP_URL is the freshly deployed starter for the chat shot (default: the askdare demo).
// Frames land in out/<shot>/ with their timestamps; edit.mjs turns them into the video.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import {
  caption,
  clickOn,
  HERE,
  overlay,
  pause,
  screencast,
  smoothScroll,
  speed,
  VIEWPORT,
} from './rec.mjs';

const SITE = process.env.SITE_URL ?? 'https://askdare.vercel.app';
const APP = process.env.APP_URL ?? SITE;
const QUESTION = process.env.QUESTION ?? 'What can you help me with?';

const SHOTS = {
  /** The home page hero, then the click to /deploy. */
  async home(page) {
    await page.goto(SITE, { waitUntil: 'networkidle' });
    const stop = await screencast(page, 'home');
    await pause(600);
    await caption(page, 'One click from <b>askdare.vercel.app</b>');
    await pause(900);
    await clickOn(page, page.getByRole('link', { name: 'Your chatbot in 5 minutes' }));
    await page.waitForURL('**/deploy');
    await page.waitForLoadState('networkidle');
    await pause(500);
    await stop();
  },

  /** /deploy: the three steps, copying the (blurred) secret, the Deploy button. */
  async deploy(page) {
    await page.goto(`${SITE}/deploy`, { waitUntil: 'networkidle' });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
    const stop = await screencast(page, 'deploy');
    await pause(500);
    const steps = page.getByRole('list', { name: 'Three steps' });
    const top = await steps.evaluate((el) => el.getBoundingClientRect().top + scrollY - 140);
    await smoothScroll(page, top);
    await caption(page, 'Bring your <b>OpenAI key</b>. The <b>CHAT_SECRET</b> is made for you');
    await pause(700);
    await clickOn(page, page.getByRole('button', { name: 'Copy' }));
    await pause(900);
    await caption(page, 'Then one click: <b>Deploy to Vercel</b>');
    await clickOn(page, page.getByRole('link', { name: 'Deploy to Vercel' }), { click: false });
    await page.evaluate(() => window.__rec.ripple());
    await pause(700);
    await stop();
  },

  /** The new app: open the chat, ask, and watch the answer stream in. */
  async chat(page, url = APP) {
    await page.goto(url, { waitUntil: 'networkidle' });
    const stop = await screencast(page, 'chat');
    await pause(500);
    await caption(page, 'And it <b>answers</b>');
    await pause(500);
    await clickOn(page, page.locator('[part="launcher"]'));
    const t = Date.now();
    speed(6);
    const chat = page.frameLocator('iframe[title="Chat"]');
    const input = chat.locator('[data-ask-part="input"]');
    await input.waitFor();
    await chat.locator('[data-ask-part="greeting"], [data-ask-part="welcome"]').first().waitFor();
    await pause(400);
    console.log(`chat ready after ${Date.now() - t} ms`);
    speed(1);
    await pause(500);
    await input.pressSequentially(QUESTION, { delay: 45 });
    await pause(250);
    await input.press('Enter');
    speed(5);
    const answer = chat.locator('[data-ask-part="message"][data-role="assistant"]').last();
    const error = chat.locator('[data-ask-part="error"]');
    await Promise.race([
      answer.waitFor(),
      error.waitFor().then(async () => {
        throw new Error(`The chat answered with an error: ${await error.textContent()}`);
      }),
    ]);
    await chat
      .locator('[data-ask-part="message"][data-role="assistant"] [data-ask-part="bubble"]')
      .last()
      .waitFor();
    speed(2);
    // Done when the text stops changing for a second (and the options, if any, are in).
    let last = '';
    const busy = chat.locator('[data-ask-part="typing"]');
    for (let quiet = 0; quiet < 4 || (await busy.count()) > 0; ) {
      await pause(250);
      const now = await answer.textContent().catch(() => '');
      quiet = now && now === last ? quiet + 1 : 0;
      last = now;
    }
    speed(1);
    await pause(1800);
    await stop();
  },
};

const lines = createInterface({ input: process.stdin });
/** Resolves with `fallback` when you press Enter, unless `detect` settles first. */
function untilEnterOr(detect, fallback = 'enter') {
  let off;
  const enter = new Promise((r) => {
    const on = (line) => r(line.trim() || fallback);
    lines.once('line', on);
    off = () => lines.off('line', on);
  });
  return Promise.race([enter, detect]).finally(off);
}

/** Polls `fn` until it returns a truthy value (or forever; Enter is the way out). */
async function poll(fn, every = 500) {
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await pause(every);
  }
}

const say = (text) => console.log(`\n▶ ${text}`);

/**
 * The value field next to an environment variable's name, marked so it can be focused.
 * Vercel's form isn't ours, so this guesses: the first text field after the name in the page.
 */
async function markValueField(page, name) {
  return page.evaluate((name) => {
    const fields = [...document.querySelectorAll('input, textarea')].filter(
      (f) => !['checkbox', 'radio', 'hidden', 'button', 'submit'].includes(f.type),
    );
    const isName = (el) => ('value' in el && el.value === name) || el.textContent?.trim() === name;
    let anchor = fields.find(isName);
    if (!anchor) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const el = walker.currentNode;
        if (el.children.length === 0 && el.textContent?.trim() === name) {
          anchor = el;
          break;
        }
      }
    }
    if (!anchor) return false;
    const field = fields.find(
      (f) => f !== anchor && anchor.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    if (!field) return false;
    for (const f of document.querySelectorAll(`[data-rec-field="${name}"]`))
      f.removeAttribute('data-rec-field');
    field.setAttribute('data-rec-field', name);
    return true;
  }, name);
}

/** Glides to a variable's value field and focuses it, then waits for your paste. */
async function pasteInto(page, name) {
  const found = await markValueField(page, name).catch(() => false);
  if (found) {
    const field = page.locator(`[data-rec-field="${name}"]`);
    await clickOn(page, field, { ms: 900 });
    say(`Paste ${name} (Cmd+V) into the focused field in the browser.`);
    await untilEnterOr(poll(async () => (await field.evaluate((f) => f.value.length)) >= 20));
  } else {
    say(`Click the value field of ${name}, paste it (Cmd+V), then press Enter here.`);
    await untilEnterOr(new Promise(() => {}));
  }
  await pause(600);
}

async function vercel() {
  const deployUrl = (
    await readFile(join(HERE, '../../site/app/deploy/clone-url.ts'), 'utf8')
  ).match(/https:\/\/vercel\.com\/new\/clone\?[^'"`]+/)?.[0];
  if (!deployUrl) throw new Error('No Vercel clone URL in site/app/deploy/clone-url.ts');

  // A profile of its own, so you sign in to Vercel here and never in your daily browser.
  const ctx = await chromium.launchPersistentContext(join(HERE, '.profile'), {
    headless: false,
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    locale: 'en-US',
  });
  await ctx.addInitScript(overlay);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(deployUrl);

  // 1. Sign-in, not recorded: wait until the form names the variables.
  say(
    'Sign in to Vercel in the browser window (not recorded). If Vercel asks to create the repository first, do that too.\n  Recording starts by itself when the form with OPENAI_API_KEY shows (or press Enter).',
  );
  // Vercel shows the variable names as field values, so look for them the way the paste does.
  await untilEnterOr(poll(() => markValueField(page, 'OPENAI_API_KEY'), 1000));
  await page.waitForLoadState('networkidle').catch(() => {});
  await pause(800);

  // 2. The form, recorded: you paste the two values, the script does the rest of the moving.
  const stop = await screencast(page, 'vercel');
  await caption(page, 'Paste the <b>key</b> and the <b>secret</b>');
  await pause(800);
  await pasteInto(page, 'OPENAI_API_KEY');
  await pasteInto(page, 'CHAT_SECRET');

  // 3. Deploy: point at the button, you click it.
  await caption(page, 'Then <b>Deploy</b>');
  const deploy = page.getByRole('button', { name: /^deploy$/i }).last();
  if (await deploy.isVisible().catch(() => false)) {
    await clickOn(page, deploy, { click: false, ms: 900 });
  }
  say(
    'Click Deploy in the browser. (That creates the repository and the project on your account.)',
  );
  const startUrl = page.url();
  await untilEnterOr(
    poll(
      async () =>
        page.url() !== startUrl ||
        (await page
          .getByText(/building|deploying|queued/i)
          .first()
          .isVisible()),
    ),
  );

  // 4. The build, sped up in the edit.
  await caption(page, 'Vercel builds <b>your own copy</b>');
  speed(15);
  say('Building. Waiting for Vercel to finish (or press Enter when it has).');
  await untilEnterOr(
    poll(
      async () =>
        page
          .getByText(/congratulations|your project has been deployed/i)
          .first()
          .isVisible(),
      1000,
    ),
  );
  speed(1);
  await caption(page, 'Done. <b>Your app is live</b>');
  await pause(2500);
  await stop();

  // 5. The new app: find its address on the success page, or ask for it.
  let app = await page
    .evaluate(() =>
      [...document.querySelectorAll('a[href]')]
        .map((a) => a.href)
        .find((h) => /^https:\/\/[^/]+\.vercel\.app\/?$/.test(h) && !h.includes('//vercel.app')),
    )
    .catch(() => null);
  if (!app) {
    say('Paste the address of your new app (https://….vercel.app) and press Enter:');
    app = await untilEnterOr(new Promise(() => {}), '');
  }
  app = app.trim().replace(/\/$/, '');
  say(`Recording the chat on ${app}`);
  const chatPage = await ctx.newPage();
  await chatPage.bringToFront();
  await SHOTS.chat(chatPage, app);
  await ctx.close();
  lines.close();

  // 6. The edit.
  say('Editing the video…');
  await new Promise((resolve, reject) =>
    spawn(process.execPath, [join(HERE, 'edit.mjs')], {
      stdio: 'inherit',
      env: { ...process.env, APP_URL: app },
    }).on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`edit exited with ${code}`)),
    ),
  );
  say(`All done. Tell Claude the recording is ready, and revoke the OpenAI key you pasted.`);
}

if (process.argv.includes('--vercel')) {
  await vercel();
  process.exit(0);
}
lines.close();

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const browser = await chromium.launch();
for (const name of wanted.length ? wanted : Object.keys(SHOTS)) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    colorScheme: 'light',
    locale: 'en-US',
    reducedMotion: 'no-preference',
  });
  await ctx.addInitScript(overlay);
  const page = await ctx.newPage();
  await SHOTS[name](page);
  await ctx.close();
}
await browser.close();
