import { describe, expect, it } from 'vitest';
import { Bounded } from './bounded';

describe('Bounded', () => {
  it('forgets its oldest entry past its size, and counts a set as new', () => {
    const map = new Bounded<number>(2);
    map.set('a', 1);
    map.set('b', 2);
    map.set('a', 3);
    map.set('c', 4);
    expect(map.has('b')).toBe(false);
    expect(map.get('a')).toBe(3);
    expect(map.get('c')).toBe(4);
  });
});
