import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256 } from './canonical-json';
import { useHostileEnvironment } from './hostile-environment';
import { jsonbOrder } from './test-kit';

/* ADR-0047, decision 3: the JSON the hash of a conversation is taken over. */

useHostileEnvironment();

describe('canonical JSON', () => {
  it('sorts keys at every depth, and keeps the order of lists', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('drops undefined from objects, and writes it as null in lists, as JSON does', () => {
    expect(canonicalJson({ a: undefined, b: [undefined, 1], c: null })).toBe(
      '{"b":[null,1],"c":null}',
    );
  });

  it('gives one text for a value read back from Postgres jsonb, whose keys come in another order', () => {
    const block = {
      type: 'tool_use',
      id: 'toolu_1',
      name: 'get_weather',
      input: { city: 'Oslo', days: 2 },
    };
    const readBack = jsonbOrder(block);
    expect(JSON.stringify(readBack)).not.toBe(JSON.stringify(block));
    expect(canonicalJson(readBack)).toBe(canonicalJson(block));
  });

  it('hashes with SHA-256, in hex', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
