import { createHash } from 'node:crypto';

/**
 * JSON with its keys sorted and `undefined` left out. Postgres `jsonb` doesn't keep the order of
 * keys, and Claude's prefix check doesn't compare it, so a hash over plain JSON would change after
 * a round trip through a store.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((each: unknown) => (each === undefined ? 'null' : canonicalJson(each))).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, each]) => each !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${canonicalJson(each)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** SHA-256 in hex. */
export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
