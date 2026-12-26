import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { rowId } from './conversation-id';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('rowId', () => {
  it('maps an ID the same way every time', () => {
    const id = 'conv_6950f1a2b3c4d5e6f708192a3b4c5d6e';
    expect(rowId(id)).toBe(rowId(id));
    expect(rowId(id)).toMatch(UUID);
    expect(rowId('conv_other')).not.toBe(rowId(id));
    // SHA-256 of "conv_abc" starts e04a76640a60e94cfede5d5ba6a42cb1: version and variant bits set.
    expect(rowId('conv_abc')).toBe('e04a7664-0a60-894c-bede-5d5ba6a42cb1');
  });

  it('gives a UUID of version 8 with the RFC 9562 variant', () => {
    for (const id of ['conv_abc', 'conv_6950f1a2b3c4d5e6f708192a3b4c5d6e', 'A', 'x'.repeat(128)]) {
      const uuid = rowId(id) ?? '';
      expect(uuid[14]).toBe('8');
      expect(['8', '9', 'a', 'b']).toContain(uuid[19]);
    }
  });

  it('never gives a UUID that create() could have made, which is version 4', () => {
    for (let n = 0; n < 1_000; n += 1) {
      const created = randomUUID();
      expect(created[14]).toBe('4');
      expect(rowId(created)).toBe(created);
      expect(rowId(`conv_${created.replaceAll('-', '')}`)?.[14]).toBe('8');
    }
  });

  it('passes a lowercase UUID through unchanged', () => {
    const created = randomUUID();
    expect(rowId(created)).toBe(created);
    // An uppercase one is any other ID, so it maps.
    expect(rowId(created.toUpperCase())).not.toBe(created);
  });

  it('knows no ID that a resume token refuses', () => {
    const refused = ['', '_conv', '-conv', 'conv 123', 'conv.123', "'; drop", 'x'.repeat(129)];
    for (const id of refused) {
      expect(rowId(id)).toBeUndefined();
    }
  });
});
