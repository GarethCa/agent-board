import { describe, expect, it } from 'vitest';
import { clamp } from '../src/board-layout.ts';

describe('clamp', () => {
  it('keeps a value between its bounds', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(12, 0, 10)).toBe(10);
  });

  it('lets the high bound win when the low one is over it', () => {
    expect(clamp(5, 10, 4)).toBe(4);
    expect(clamp(0, 10, 4)).toBe(4);
    expect(clamp(20, 10, 4)).toBe(4);
  });
});
