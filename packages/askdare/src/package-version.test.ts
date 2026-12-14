import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { PACKAGE_VERSION } from './package-version';

describe('PACKAGE_VERSION', () => {
  it("is the version field of the package's package.json", async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { readonly version: string };
    expect(PACKAGE_VERSION).toBe(manifest.version);
  });
});
