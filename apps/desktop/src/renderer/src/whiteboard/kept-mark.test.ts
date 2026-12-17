import { describe, expect, it } from 'vitest';
import { markFit } from './kept-mark';

describe('the mark over a kept thing', () => {
  it('says it all above the thing when the words fit its width on screen', () => {
    expect(markFit(180, 200, 1)).toEqual({ short: false, transform: 'scale(1) translateY(-100%)' });
    expect(markFit(200, 200, 1).short).toBe(false);
    expect(markFit(180, 100, 2)).toEqual({ short: false, transform: 'scale(0.5) translateY(-100%)' });
  });

  it('is one word across the top edge when they do not, however small the thing', () => {
    expect(markFit(180, 170, 1)).toEqual({ short: true, transform: 'scale(1) translateY(-50%)' });
    expect(markFit(180, 200, 0.5)).toEqual({ short: true, transform: 'scale(2) translateY(-50%)' });
    expect(markFit(80, 170, 0.36).short).toBe(true);
  });

  it('is one word until its words are measured', () => {
    expect(markFit(Infinity, 5000, 4).short).toBe(true);
  });
});
