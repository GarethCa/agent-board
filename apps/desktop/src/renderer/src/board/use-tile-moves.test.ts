import { describe, expect, it } from 'vitest';
import { arrowsReachBoard } from './use-tile-moves';

/** The focus inside elements matched by these selectors, as `closest` sees it. */
const focusIn = (...within: string[]) => ({
  tagName: 'BUTTON',
  closest: (selectors: string) => (selectors.split(',').some((one) => within.includes(one.trim())) ? ({} as Element) : null),
});

describe('the arrow keys that nudge what is selected on the board', () => {
  it('are those pressed on the board, or with nothing focused', () => {
    expect(arrowsReachBoard(focusIn('.react-flow'))).toBe(true);
    expect(arrowsReachBoard(null)).toBe(true);
    expect(arrowsReachBoard({ ...focusIn(), tagName: 'BODY' })).toBe(true);
  });

  it("are not a whiteboard's in its pop-up, though its sheet is a canvas as the board is", () => {
    expect(arrowsReachBoard(focusIn('.react-flow', '[role="dialog"]'))).toBe(false);
  });

  it("are not the sidebar's, a menu's or an expanded tile's own", () => {
    expect(arrowsReachBoard(focusIn())).toBe(false);
    expect(arrowsReachBoard(focusIn('.react-flow', '[role="menu"]'))).toBe(false);
    expect(arrowsReachBoard(focusIn('.react-flow', '.expanded-tile-body'))).toBe(false);
  });
});
