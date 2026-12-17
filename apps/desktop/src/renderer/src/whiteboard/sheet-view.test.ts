import { describe, expect, it } from 'vitest';
import { FIT, FIT_OVER_TOOLS, FIT_OVER_TOOLS_NARROW, FIT_PRESENTED, inRoom, isNarrow, middleOf, noteSide, viewOf } from './sheet-view';

const SHEET = { width: 1000, height: 700 };

describe('how a sheet shows part of itself', () => {
  it('puts a section in the middle of the room the tools leave, and says it is there', () => {
    const section = { x: 2000, y: -300, width: 1200, height: 600 };
    const view = viewOf(section, SHEET, FIT_OVER_TOOLS);
    const middle = middleOf(view, SHEET, FIT_OVER_TOOLS);
    expect(middle.x).toBeCloseTo(2600);
    expect(middle.y).toBeCloseTo(0);
    expect(inRoom(section, view, SHEET, FIT_OVER_TOOLS)).toBe(true);
  });

  it('keeps a drawing under the names in a narrow sheet, and over its tools', () => {
    const [small, section] = [{ width: 480, height: 360 }, { x: 0, y: 0, width: 1200, height: 600 }];
    expect([isNarrow(639), isNarrow(640)]).toEqual([true, false]);
    const { y, zoom } = viewOf(section, small, FIT_OVER_TOOLS_NARROW);
    expect(y).toBeGreaterThanOrEqual(84);
    expect(y + section.height * zoom).toBeLessThanOrEqual(small.height - 76);
  });

  it('never blows a small one up while it is drawn on, but does as it is presented', () => {
    const small = { x: 0, y: 0, width: 200, height: 100 };
    expect(viewOf(small, SHEET, FIT_OVER_TOOLS).zoom).toBe(1);
    expect(viewOf(small, SHEET, FIT).zoom).toBe(1);
    expect(viewOf(small, SHEET, FIT_PRESENTED).zoom).toBeGreaterThan(1);
  });

  it('knows what is out of the room, or under the tabs and the tools', () => {
    const view = { x: 0, y: 0, zoom: 1 };
    expect(inRoom({ x: 100, y: 100, width: 100, height: 100 }, view, SHEET, FIT_OVER_TOOLS)).toBe(true);
    expect(inRoom({ x: 950, y: 100, width: 100, height: 100 }, view, SHEET, FIT_OVER_TOOLS)).toBe(false);
    expect(inRoom({ x: 100, y: 10, width: 100, height: 100 }, view, SHEET, FIT_OVER_TOOLS)).toBe(false);
    expect(inRoom({ x: 100, y: 600, width: 100, height: 90 }, view, SHEET, FIT_OVER_TOOLS)).toBe(false);
  });
});

describe("where an author's note goes", () => {
  const view = { x: 0, y: 0, zoom: 1 };
  it('is right of the thing, left of it with no room there, and under it with none on either side', () => {
    expect(noteSide({ x: 100, y: 0, width: 200, height: 50 }, view, 1000)).toBe('right');
    expect(noteSide({ x: 700, y: 0, width: 250, height: 50 }, view, 1000)).toBe('left');
    expect(noteSide({ x: 50, y: 0, width: 900, height: 50 }, view, 1000)).toBe('under');
  });
});
