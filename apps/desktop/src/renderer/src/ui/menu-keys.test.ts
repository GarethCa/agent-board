import { describe, expect, it } from 'vitest';
import { rowAt, rowTyped } from './menu-keys';

describe('the row a key moves to', () => {
  it('is the next or the one before, wrapping round', () => {
    expect([0, 1, 2].map((at) => rowAt('ArrowDown', at, 3))).toEqual([1, 2, 0]);
    expect([0, 1, 2].map((at) => rowAt('ArrowUp', at, 3))).toEqual([2, 0, 1]);
  });

  it('is the first or the last', () => {
    expect(['Home', 'PageUp', 'End', 'PageDown'].map((key) => rowAt(key, 1, 3))).toEqual([0, 0, 2, 2]);
  });

  it('is none for another key, or in a menu with no row to go to', () => {
    expect(['Enter', ' ', 'ArrowRight', 'a'].map((key) => rowAt(key, 1, 3))).toEqual([undefined, undefined, undefined, undefined]);
    expect(rowAt('ArrowDown', -1, 0)).toBeUndefined();
  });
});

describe('the row typing goes to', () => {
  const rows = ['Ask Claude', 'Duplicate', 'Align', 'Delete', ''];

  it('is the next that starts with the letter, whatever its case, wrapping round', () => {
    expect([-1, 0, 2].map((at) => rowTyped('a', at, rows))).toEqual([0, 2, 0]);
    expect(rowTyped('D', 3, rows)).toBe(1);
  });

  it('is the first that starts with all of the letters, or the one it is on', () => {
    expect([-1, 0, 2].map((at) => rowTyped('al', at, rows))).toEqual([2, 2, 2]);
    expect(rowTyped('ask c', 2, rows)).toBe(0);
  });

  it('is each such row in turn as one letter is typed again and again', () => {
    expect([1, 3].map((at) => rowTyped('dd', at, rows))).toEqual([3, 1]);
    expect(rowTyped('ddd', 1, rows)).toBe(3);
  });

  it('is the row it is on for the only one with the letter, and none for a letter no row has', () => {
    expect(rowTyped('a', 0, ['Ask Claude', 'Delete'])).toBe(0);
    expect(rowTyped('x', 0, rows)).toBeUndefined();
    expect(rowTyped('a', -1, [])).toBeUndefined();
  });
});
