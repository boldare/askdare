import { afterEach, describe, expect, it, vi } from 'vitest';

/** Makes `locale` the default, as a browser set to that language does, then loads `format.ts`. */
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
  const dateString = Date.prototype.toLocaleString;
  vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (
    this: Date,
    locales,
    options,
  ) {
    return dateString.call(this, locales ?? locale, options);
  });
  vi.resetModules();
  return import('./format');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const at = Date.UTC(2026, 10, 25, 12, 30);
const sample = (format: Awaited<ReturnType<typeof inBrowser>>) => [
  format.formatInteger(1_234_567),
  format.formatCost(1234.5),
  format.formatCost(0.0123),
  format.formatCost(null),
  format.formatRate(0.875),
  format.formatTime(at),
];

describe('the dashboard formats', () => {
  it('a Polish browser really defaults to decimal commas', async () => {
    await inBrowser('pl');
    expect(new Intl.NumberFormat().format(1234.5)).toBe('1234,5');
    expect(new Date(0).toLocaleString()).not.toMatch(/[AP]M/);
  });

  it('in English, the same in an English and a Polish browser', async () => {
    const en = sample(await inBrowser('en'));
    const pl = sample(await inBrowser('pl'));
    expect(pl).toEqual(en);
    expect(en.slice(0, 5)).toEqual(['1,234,567', '1,234.50', '0.0123', 'no price', '88%']);
    expect(en[5]).toMatch(/^Nov 2[56], 2026, \d{1,2}:30\s[AP]M$/);
  });
});
