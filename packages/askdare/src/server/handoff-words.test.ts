import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBot, type HandoffUnavailable, type ResolvedUnavailable } from '../bot/define-bot';
import { AVAILABILITY_TIMEOUT_MS } from './availability';
import { handoffWords } from './handoff-words';

// The site's words while nobody is available (ADR-0056, decision 3), resolved for one visitor.

/** Marked strings that must never reach a report. */
const MARKED = {
  message: 'MARKED-message-text',
  url: 'https://example.com/MARKED-url',
  label: 'MARKED-label',
  error: 'MARKED-error-message',
};

const resolved = (unavailable: HandoffUnavailable): ResolvedUnavailable => {
  const bot = createBot({
    id: 'support',
    model: 'test-model',
    instructions: 'Help.',
    handoff: { available: () => false, unavailable },
  });
  const options = bot.handoff?.unavailable;
  if (!options) throw new Error('no handoff.unavailable');
  return options;
};

const context = { bot: 'support', locale: 'pl-PL' };

async function words(unavailable: HandoffUnavailable, ms = AVAILABILITY_TIMEOUT_MS) {
  const errors: string[] = [];
  const result = await handoffWords(resolved(unavailable), context, ms, (error) =>
    errors.push(error.message),
  );
  for (const marked of Object.values(MARKED)) expect(errors.join('\n')).not.toContain(marked);
  return { result, errors };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('handoffWords', () => {
  it('gives nothing without message or link', async () => {
    expect(await words({})).toEqual({ result: {}, errors: [] });
  });

  it('resolves a static message as one string or in the visitor’s language', async () => {
    expect((await words({ message: 'We answer at 9.' })).result).toEqual({
      message: 'We answer at 9.',
    });
    expect(
      (await words({ message: { en: 'We answer at 9.', pl: 'Odpowiadamy o 9.' } })).result,
    ).toEqual({ message: 'Odpowiadamy o 9.' });
  });

  it('resolves a static link with its label in the visitor’s language', async () => {
    const link = { url: 'https://example.com/book', label: { en: 'Book', pl: 'Umów' } };
    expect((await words({ link })).result).toEqual({
      link: { url: 'https://example.com/book', label: 'Umów' },
    });
  });

  it('calls functions with the context, and trims what they return', async () => {
    const message = vi.fn(async () => ({ en: 'Back at 9.', pl: '  Wracamy o 9.  ' }));
    const link = vi.fn(() => ({ url: 'mailto:team@example.com', label: ' Write to us ' }));
    expect((await words({ message, link })).result).toEqual({
      message: 'Wracamy o 9.',
      link: { url: 'mailto:team@example.com', label: 'Write to us' },
    });
    expect(message).toHaveBeenCalledWith(context);
    expect(link).toHaveBeenCalledWith(context);
  });

  it('takes undefined from a function as the default text or no link, without a report', async () => {
    expect(await words({ message: () => undefined, link: async () => undefined })).toEqual({
      result: {},
      errors: [],
    });
  });

  it('reports a function that throws by its name and class, and keeps the other', async () => {
    const { result, errors } = await words({
      message: () => {
        throw new TypeError(MARKED.error);
      },
      link: { url: MARKED.url, label: MARKED.label },
    });
    expect(result).toEqual({ link: { url: MARKED.url, label: MARKED.label } });
    expect(errors).toEqual(['The handoff.unavailable.message function failed: TypeError.']);
    const other = await words({
      message: MARKED.message,
      link: () => Promise.reject(new RangeError(MARKED.error)),
    });
    expect(other.result).toEqual({ message: MARKED.message });
    expect(other.errors).toEqual(['The handoff.unavailable.link function failed: RangeError.']);
  });

  it('reports invalid values by name only: a bad scheme, too long a text, the wrong type', async () => {
    const cases: [HandoffUnavailable, string][] = [
      [{ link: () => ({ url: 'javascript:alert(1)', label: MARKED.label }) }, 'link'],
      [{ link: () => ({ url: 'http://example.com/', label: MARKED.label }) }, 'link'],
      [{ link: () => ({ url: MARKED.url, label: 'x'.repeat(121) }) }, 'link'],
      [{ link: () => ({ url: MARKED.url, label: `${MARKED.label}\nmore` }) }, 'link'],
      [{ link: () => MARKED.url as never }, 'link'],
      [{ message: () => 'x'.repeat(501) }, 'message'],
      [{ message: () => `${MARKED.message}\u0000` }, 'message'],
      [{ message: () => 42 as never }, 'message'],
      [{ message: () => ' ' }, 'message'],
      [{ message: () => ({ 'bad tag!': MARKED.message }) }, 'message'],
    ];
    for (const [unavailable, option] of cases) {
      const { result, errors } = await words(unavailable);
      expect(result, option).toEqual({});
      expect(errors).toEqual([
        `The handoff.unavailable.${option} function returned an invalid value.`,
      ]);
    }
  });

  it('runs both side by side within what is left of the two seconds, and fails them alone', async () => {
    vi.useFakeTimers();
    const later = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    const errors: string[] = [];
    const pending = handoffWords(
      resolved({
        message: () => later(400, MARKED.message),
        link: () => later(600, { url: MARKED.url, label: MARKED.label }),
      }),
      context,
      500,
      (error) => errors.push(error.message),
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(await pending).toEqual({ message: MARKED.message });
    expect(errors).toEqual(['The handoff.unavailable.link function failed: HandoffTimeoutError.']);
    expect(errors.join()).not.toContain(MARKED.url);
  });

  it('gives a static value with no time left, and a hanging function the default', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const pending = handoffWords(
      resolved({
        message: () => new Promise<string>(() => {}),
        link: { url: MARKED.url, label: MARKED.label },
      }),
      context,
      0,
      (error) => errors.push(error.message),
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ link: { url: MARKED.url, label: MARKED.label } });
    expect(errors).toEqual([
      'The handoff.unavailable.message function failed: HandoffTimeoutError.',
    ]);
  });
});

describe('handoffWords and DEL or C1 controls', () => {
  it("reports a function's message, label or URL with one as invalid, by name only", async () => {
    // From code points: these characters are invisible, and a stray escape could hide them.
    for (const control of [0x7f, 0x80, 0x85, 0x9f].map((code) => String.fromCharCode(code))) {
      const cases: [HandoffUnavailable, string][] = [
        [{ message: () => `Back${control} at 9.` }, 'message'],
        [{ link: () => ({ url: 'https://example.com/', label: `Bo${control}ok` }) }, 'link'],
        [{ link: () => ({ url: `https://example.com/bo${control}ok`, label: 'Book' }) }, 'link'],
      ];
      for (const [unavailable, option] of cases) {
        const { result, errors } = await words(unavailable);
        expect(result, option).toEqual({});
        expect(errors).toEqual([
          `The handoff.unavailable.${option} function returned an invalid value.`,
        ]);
      }
    }
  });
});

describe('handoffWords and a URL that is not a string', () => {
  it('reports it as invalid, though it reads as an https: URL', async () => {
    const url = { toString: () => 'https://example.com/book' } as unknown as string;
    const { result, errors } = await words({ link: () => ({ url, label: 'Book' }) });
    expect(result).toEqual({});
    expect(errors).toEqual(['The handoff.unavailable.link function returned an invalid value.']);
  });
});

describe('handoffWords once available has used up the two seconds', () => {
  it('hands no negative delay to a timer, and reports a function as late', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    try {
      const { result, errors } = await words(
        { message: () => new Promise<string>(() => {}), link: { url: MARKED.url, label: 'Book' } },
        -62,
      );
      expect(result).toEqual({ link: { url: MARKED.url, label: 'Book' } });
      expect(errors).toEqual([
        'The handoff.unavailable.message function failed: HandoffTimeoutError.',
      ]);
      const delays = timer.mock.calls.map(([, delay]) => delay ?? 0);
      expect(delays).not.toEqual([]);
      expect(Math.min(...delays)).toBe(0);
    } finally {
      timer.mockRestore();
    }
  });
});

describe("handoffWords and a link whose scheme isn't at its start", () => {
  it('reports a function’s URL that holds an allowed scheme only later as invalid', async () => {
    for (const url of [
      "javascript:alert('https://x')",
      'data:text/html,https://x',
      'javascript:alert(1)//mailto:a',
      'http://evil.example/?https://x',
      "javascript:alert('tel:1')",
      'data:text/html,tel:1',
      'javascript:alert(1)//tel:1',
      'http://evil.example/?tel:1',
    ]) {
      const { result, errors } = await words({ link: () => ({ url, label: 'Book' }) });
      expect(result, url).toEqual({});
      expect(errors, url).toEqual([
        'The handoff.unavailable.link function returned an invalid value.',
      ]);
    }
  });
});
