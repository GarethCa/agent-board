import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdReviewPlace, keepReviewPlace, reviewPlace } from './review-place';

describe('the place in a review', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it('passes to the review drawn in its stead: its round, and how far down each is', () => {
    const leave = holdReviewPlace('moss');
    keepReviewPlace('moss', 2, { picked: 'one' });
    keepReviewPlace('moss', 2, { round: 'one', down: 340 });
    leave();
    // The one in the side is drawn as the row's goes.
    const next = holdReviewPlace('moss');
    vi.runAllTimers();
    expect(reviewPlace('moss', 2)).toEqual({ rounds: 2, picked: 'one', down: new Map([['one', 340]]) });
    next();
  });

  it('starts afresh once no review of the agent is drawn', () => {
    const leave = holdReviewPlace('moss');
    keepReviewPlace('moss', 2, { picked: 'one' });
    leave();
    vi.runAllTimers();
    expect(reviewPlace('moss', 2).picked).toBeUndefined();
  });

  it('goes to the latest round once another has come', () => {
    const leave = holdReviewPlace('moss');
    keepReviewPlace('moss', 2, { picked: 'one' });
    expect(reviewPlace('moss', 3)).toEqual({ rounds: 3, down: new Map() });
    leave();
  });

  it("is each agent's own", () => {
    const leave = holdReviewPlace('moss');
    keepReviewPlace('moss', 2, { picked: 'one' });
    keepReviewPlace('fern', 2, { picked: 'one' });
    expect(reviewPlace('fern', 2).picked).toBeUndefined();
    leave();
  });
});
