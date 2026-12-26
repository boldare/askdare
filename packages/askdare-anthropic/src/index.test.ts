import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useHostileEnvironment } from './hostile-environment';
import * as entry from './index';

/* ADR-0047, decision 12: the package's public surface. Types leave no trace at runtime, so the
 * export lines of the entry are read too. */

useHostileEnvironment();

const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');

describe('the package entry', () => {
  it('exports anthropic as its only value', () => {
    expect(Object.keys(entry)).toEqual(['anthropic']);
  });

  it('exports anthropic and the types AnthropicModel and AnthropicOptions, and nothing else', () => {
    const lines = source.split('\n').filter((line) => line.startsWith('export'));
    expect(lines.every((line) => /^export (type )?\{[^}]*\} from '\.\/[a-z-]+';$/.test(line))).toBe(
      true,
    );
    const names = lines.flatMap((line) =>
      (/\{([^}]*)\}/.exec(line)?.[1] ?? '').split(',').map((name) => name.trim()),
    );
    expect(names.sort()).toEqual(['AnthropicModel', 'AnthropicOptions', 'anthropic']);
  });
});
