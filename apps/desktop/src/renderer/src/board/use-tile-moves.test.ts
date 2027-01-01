import { describe, expect, it } from 'vitest';
import { arrowsReachBoard, arrowTaker } from './use-tile-moves';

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

describe('what an arrow moves', () => {
  const onTile = focusIn('.react-flow', '.react-flow__node');

  it("is the selection, or the Agent or Shell tool's tile while it is carried", () => {
    expect(arrowTaker(onTile, { blocked: false, carrying: false })).toBe('selection');
    expect(arrowTaker(onTile, { blocked: false, carrying: true })).toBe('carried');
  });

  it('is nothing with a dialog or a window open over the board, a tile carried or not', () => {
    for (const carrying of [true, false]) expect(arrowTaker(onTile, { blocked: true, carrying })).toBe('nothing');
  });

  it('is what is focused off the board', () => {
    expect(arrowTaker(focusIn(), { blocked: false, carrying: true })).toBe('focused');
  });
});
