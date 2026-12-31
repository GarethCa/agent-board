import { describe, expect, it } from 'vitest';
import { clampFontSize, MAX_FONT_SIZE, MIN_FONT_SIZE } from './terminal-size';

describe('terminal text size', () => {
  it('clamps to the limits', () => {
    expect(clampFontSize(2)).toBe(MIN_FONT_SIZE);
    expect(clampFontSize(99)).toBe(MAX_FONT_SIZE);
    expect(clampFontSize(14)).toBe(14);
    expect(clampFontSize(NaN)).toBe(MIN_FONT_SIZE);
  });
});
