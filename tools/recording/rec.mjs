// What every recording script shares: the screencast, the drawn pointer, captions and speeds.
// record.mjs (the deploy video) and console.spec.mjs (the console video) use it; edit.mjs reads
// what it writes to out/<shot>/.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = join(HERE, 'out');
export const VIEWPORT = { width: 1280, height: 800 };
/** Draws the pointer and blurs secrets; add it to a context with addInitScript. */
export const overlay = await readFile(join(HERE, 'overlay.js'), 'utf8');

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Captions of the shot being recorded, with their start times; edit.mjs draws them. */
let marks = [];
/** Playback speeds from a moment on (waiting is sped up in the edit). */
let speeds = [];

/** Records every painted frame of `page` (JPEG, 2x) until the returned stop() is called. */
export async function screencast(page, shot) {
  const dir = join(OUT, shot);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const writes = [];
  marks = [];
  speeds = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `${String(frames.length).padStart(5, '0')}.jpg`;
    frames.push({ file, t: metadata.timestamp });
    writes.push(writeFile(join(dir, file), Buffer.from(data, 'base64')));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 92,
    maxWidth: VIEWPORT.width * 2,
    maxHeight: VIEWPORT.height * 2,
  });
  return async () => {
    const end = Date.now() / 1000;
    await cdp.send('Page.stopScreencast').catch(() => {});
    await Promise.all(writes);
    await writeFile(
      join(dir, 'frames.json'),
      JSON.stringify({ frames, end, captions: marks, speeds }, null, 1),
    );
    console.log(`${shot}: ${frames.length} frames`);
  };
}

/** Glides the drawn pointer to an element's centre, then clicks it there. */
export async function clickOn(page, locator, { ms = 800, click = true } = {}) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Not visible: ${locator}`);
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.evaluate(([x, y, ms]) => window.__rec.moveTo(x, y, ms), [x, y, ms]);
  await pause(150);
  if (click) await page.mouse.click(x, y, { delay: 90 });
}

/** Starts a caption under the window from now on (null ends it). */
export const caption = (_page, html) => marks.push({ t: Date.now() / 1000, html });
/** From now on, the edit plays the shot `factor` times faster than its base speed. */
export const speed = (factor) => speeds.push({ t: Date.now() / 1000, factor });

/** Scrolls the window (or `selector`'s element) to `y` over `ms`, eased. */
export async function smoothScroll(page, y, ms = 900, selector = null) {
  await page.evaluate(
    ([y, ms, selector]) =>
      new Promise((done) => {
        const el = selector ? document.querySelector(selector) : null;
        const from = el ? el.scrollTop : scrollY;
        const start = performance.now();
        const step = (now) => {
          const k = Math.min(1, (now - start) / ms);
          const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
          const to = from + (y - from) * e;
          if (el) el.scrollTop = to;
          else scrollTo(0, to);
          if (k < 1) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      }),
    [y, ms, selector],
  );
}
