import { afterEach, describe, expect, it, vi } from 'vitest';

/** Makes `locale` the default, as a browser set to that language does, then loads `ui.tsx`. */
async function inBrowser(locale: string) {
  const { NumberFormat, DateTimeFormat } = Intl;
  const browser = Object.create(Intl) as typeof Intl;
  Object.assign(browser, {
    NumberFormat: class extends NumberFormat {
      constructor(locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
        super(locales ?? locale, options);
      }
    },
    DateTimeFormat: class extends DateTimeFormat {
      constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
        super(locales ?? locale, options);
      }
    },
  });
  vi.stubGlobal('Intl', browser);
  vi.resetModules();
  const { formatDate, formatNumber } = await import('./ui');
  return [formatNumber(1_234_567.5), formatDate(Date.UTC(2026, 10, 25, 12, 30))];
}

afterEach(() => vi.unstubAllGlobals());

describe('the console formats', () => {
  it('in English, the same in an English and a Polish browser', async () => {
    const en = await inBrowser('en');
    expect(await inBrowser('pl')).toEqual(en);
    expect(en[0]).toBe('1,234,567.5');
    // Some time zones are half an hour off.
    const minutes = String(new Date(Date.UTC(2026, 10, 25, 12, 30)).getMinutes()).padStart(2, '0');
    expect(en[1]).toMatch(new RegExp(`^Nov 2[56], 2026, \\d{1,2}:${minutes}\\s[AP]M$`));
  });
});
