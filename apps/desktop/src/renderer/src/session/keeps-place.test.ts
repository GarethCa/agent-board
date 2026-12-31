import { describe, expect, it, vi } from 'vitest';
import { keepsPlace, onRoundDismissed } from './SessionBody';

describe("whether a chat's place is kept for the one drawn in its stead", () => {
  it("is, for the screen's own agent, whole or as a half of its own", () => {
    expect(keepsPlace(undefined)).toBe(true);
    expect(keepsPlace({ half: { view: 'chat', show: () => undefined } })).toBe(true);
  });

  it("isn't, for an agent in a side of another's", () => {
    expect(keepsPlace({})).toBe(false);
  });
});

describe("the latest round dismissed in a review's tab", () => {
  it('closes the tab in a side of an agent\'s screen, whose row hears first', () => {
    const [onReviewDismissed, close] = [vi.fn(), vi.fn()];
    onRoundDismissed('fern', { onReviewDismissed }, close)();
    expect(onReviewDismissed).toHaveBeenCalledExactlyOnceWith('fern');
    expect(close).toHaveBeenCalledOnce();
  });

  it("stays shown in a shell's window and in a tab window, which have no views of a row", () => {
    const close = vi.fn();
    onRoundDismissed('fern', undefined, close)();
    expect(close).not.toHaveBeenCalled();
  });
});
