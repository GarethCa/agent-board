import { describe, expect, it } from 'vitest';
import { cutTooShort } from './use-icon-when-cut';

describe('cutTooShort', () => {
  // Twenty letters, ten wide each.
  const words = { whole: 200, letters: 20, least: 8 };

  it('keeps words that fit, and ones cut with enough letters left', () => {
    expect(cutTooShort({ ...words, shown: 200 })).toBe(false);
    expect(cutTooShort({ ...words, shown: 90 })).toBe(false);
  });

  it('folds words cut to a few letters', () => {
    expect(cutTooShort({ ...words, shown: 89 })).toBe(true);
    expect(cutTooShort({ ...words, shown: 0 })).toBe(true);
  });

  it('folds a short name, or one that must be whole, as soon as it is cut', () => {
    expect(cutTooShort({ whole: 50, letters: 5, least: 8, shown: 49 })).toBe(true);
    expect(cutTooShort({ ...words, least: 20, shown: 199 })).toBe(true);
  });

  it('leaves a chip that is not drawn as it is', () => {
    expect(cutTooShort({ ...words, whole: 0, shown: 0 })).toBe(false);
  });
});
