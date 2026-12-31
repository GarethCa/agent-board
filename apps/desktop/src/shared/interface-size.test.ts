import { describe, expect, it } from 'vitest';
import { INTERFACE_SIZES, steppedInterfaceSize } from './interface-size';

describe('stepping the interface size', () => {
  it('goes through the five sizes up and down, and stops at each end', () => {
    expect(INTERFACE_SIZES.map((size) => steppedInterfaceSize(size, 'bigger'))).toEqual([125, 150, 175, 200, 200]);
    expect(INTERFACE_SIZES.map((size) => steppedInterfaceSize(size, 'smaller'))).toEqual([100, 100, 125, 150, 175]);
  });

  it('resets to 100%', () => {
    for (const size of INTERFACE_SIZES) expect(steppedInterfaceSize(size, 'reset')).toBe(100);
  });
});
