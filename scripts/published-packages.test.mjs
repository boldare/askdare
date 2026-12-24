import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLISHED_PACKAGES } from './published-packages.mjs';

const repo = join(import.meta.dirname, '..');
const manifest = (dir) => JSON.parse(readFileSync(join(repo, dir, 'package.json'), 'utf8'));

/** The folders pnpm-workspace.yaml names: `site`, or every folder in `packages/*`. */
function workspaceDirs() {
  const yaml = readFileSync(join(repo, 'pnpm-workspace.yaml'), 'utf8');
  const block = /^packages:\n((?:[ \t]+.*\n)+)/m.exec(yaml)?.[1] ?? '';
  const patterns = [...block.matchAll(/^\s+- (\S+)$/gm)].map((match) => match[1]);
  return patterns
    .flatMap((pattern) => {
      if (!pattern.endsWith('/*')) return [pattern];
      const parent = pattern.slice(0, -2);
      return readdirSync(join(repo, parent)).map((name) => `${parent}/${name}`);
    })
    .filter((dir) => existsSync(join(repo, dir, 'package.json')));
}

describe('PUBLISHED_PACKAGES', () => {
  it('has every publishable package of the workspace, under its name', () => {
    const publishable = workspaceDirs()
      .map((dir) => ({ dir, ...manifest(dir) }))
      .filter((pkg) => pkg.private !== true)
      .map(({ dir, name }) => ({ dir, name }));
    // An empty or partial list would mean that this test no longer reads the workspace.
    expect(publishable).toContainEqual({ dir: 'packages/askdare', name: '@boldare/askdare' });

    const byDir = (a, b) => a.dir.localeCompare(b.dir);
    expect(PUBLISHED_PACKAGES.map(({ dir, name }) => ({ dir, name })).sort(byDir)).toEqual(
      publishable.sort(byDir),
    );
  });

  it('releases the core before the add-ons that need it', () => {
    expect(PUBLISHED_PACKAGES[0]?.name).toBe('@boldare/askdare');
  });

  it.each(['release-packages.mjs', 'verify-packs.mjs'])('is the list %s uses', (script) => {
    const source = readFileSync(join(repo, 'scripts', script), 'utf8');
    expect(source).toContain("import { PUBLISHED_PACKAGES } from './published-packages.mjs';");
  });
});
