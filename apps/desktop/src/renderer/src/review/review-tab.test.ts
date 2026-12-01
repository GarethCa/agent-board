import { describe, expect, it } from 'vitest';
import { newlyAsked, requestPopUpReview, reviewRoute, takeAskedAtOpen } from './review-tab';

describe('newlyAsked', () => {
  const seen = new Map([['coder', 1]]);
  it('is the one of the ids whose count grew', () => {
    expect(newlyAsked(seen, new Map([['coder', 2]]), ['coder', 'helper'])).toBe('coder');
    expect(newlyAsked(seen, new Map([['coder', 1], ['helper', 1]]), ['coder', 'helper'])).toBe('helper');
  });
  it('is undefined when none of the ids was asked for again', () => {
    expect(newlyAsked(seen, seen, ['coder'])).toBeUndefined();
    expect(newlyAsked(seen, new Map([['coder', 1], ['other', 3]]), ['coder'])).toBeUndefined();
  });
});

describe('reviewRoute', () => {
  it('goes to the window the implementer is popped out in first, a helper of the pop-up too', () => {
    expect(reviewRoute('coder', ['chat', 'coder'], true)).toBe('pop-out');
  });

  it("goes to the board's pop-up when it holds the implementer, else to its session window", () => {
    expect(reviewRoute('coder', ['chat', 'coder'], false)).toBe('pop-up');
    expect(reviewRoute('coder', ['chat'], false)).toBe('window');
  });
});

describe('a Review asked for as the pop-up opens', () => {
  it('is heard once, by the view that opens on one of its ids', () => {
    requestPopUpReview('coder', { opening: true });
    expect(takeAskedAtOpen(['chat'])).toBeUndefined();
    expect(takeAskedAtOpen(['chat', 'coder'])).toBe('coder');
    expect(takeAskedAtOpen(['chat', 'coder'])).toBeUndefined();
  });

  it('is not kept for an ask of a pop-up already open', () => {
    requestPopUpReview('coder');
    expect(takeAskedAtOpen(['coder'])).toBeUndefined();
  });
});
