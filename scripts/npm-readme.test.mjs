import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { npmReadme, OUTPUT, SOURCE } from './npm-readme.mjs';

describe('the npm page', () => {
  it('is up to date with README.md (run node scripts/npm-readme.mjs)', () => {
    expect(readFileSync(OUTPUT, 'utf8')).toBe(npmReadme(readFileSync(SOURCE, 'utf8')));
  });

  it('has no relative links, which npm would break', () => {
    const page = npmReadme(readFileSync(SOURCE, 'utf8'));
    const hrefs = [...page.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)].map(
      (match) => match[1] ?? match[2],
    );
    expect(hrefs.length).toBeGreaterThan(30);
    expect(hrefs.filter((href) => !/^(https:|#)/.test(href))).toEqual([]);
  });
});
