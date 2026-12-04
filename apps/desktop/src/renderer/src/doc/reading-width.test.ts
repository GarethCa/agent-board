import { describe, expect, it } from 'vitest';
import { READING_WIDTHS, columnFills, readingWidthFrom } from './reading-width';

describe('the reading width', () => {
  it('is the column unless full width was saved', () => {
    expect(readingWidthFrom(undefined)).toBe('column');
    expect(readingWidthFrom('nonsense')).toBe('column');
    expect(readingWidthFrom('full')).toBe('full');
  });

  it('fills its pane when the pane is no wider than the column', () => {
    expect(columnFills(715, 600)).toBe(true);
    expect(columnFills(715, 715.5)).toBe(true);
    expect(columnFills(715, 1200)).toBe(false);
  });

  it('offers the column and full width, in that order', () => {
    expect(READING_WIDTHS.map((option) => option.id)).toEqual(['column', 'full']);
  });
});
