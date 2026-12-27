import { describe, expect, it } from 'vitest';
import { fadeEdges, keepsFoot, rowBottoms, wholeRowsHeight } from './scroll-fade';

describe('fadeEdges', () => {
  it('fades no edge of a list that fits', () => {
    expect(fadeEdges({ scrollTop: 0, clientHeight: 200, scrollHeight: 200 })).toBeUndefined();
    expect(fadeEdges({ scrollTop: 0, clientHeight: 200, scrollHeight: 201 })).toBeUndefined();
  });

  it('fades the edges with rows past them', () => {
    expect(fadeEdges({ scrollTop: 0, clientHeight: 200, scrollHeight: 500 })).toBe('bottom');
    expect(fadeEdges({ scrollTop: 120, clientHeight: 200, scrollHeight: 500 })).toBe('both');
    expect(fadeEdges({ scrollTop: 300, clientHeight: 200, scrollHeight: 500 })).toBe('top');
  });
});

describe('wholeRowsHeight', () => {
  it('cuts a list that runs past its room to the last row that shows whole, so no sliver of the next shows', () => {
    // Rows end at 30, 60, 90, 120, 150: room for 130 shows four whole rows.
    expect(wholeRowsHeight(130, [30, 60, 90, 120, 150])).toBe(120);
    // A pixel's rounding still counts as whole.
    expect(wholeRowsHeight(119.5, [30, 60, 90, 120, 150])).toBe(120);
  });

  it('leaves a list that fits, or one whose first row is taller than its room, as it is', () => {
    expect(wholeRowsHeight(200, [30, 60, 90])).toBeUndefined();
    expect(wholeRowsHeight(20, [30, 60])).toBeUndefined();
    expect(wholeRowsHeight(100, [])).toBeUndefined();
  });

  it('is never cut shorter than the least it is given', () => {
    expect(wholeRowsHeight(100, [30, 112, 160], 96)).toBeUndefined();
    expect(wholeRowsHeight(120, [30, 112, 160], 96)).toBe(112);
  });
});

describe('keepsFoot', () => {
  // A first row, then crews of 48 px under a heading: a crew and both fades need 96 px.
  const bottoms = [30, 112, 160, 208];

  it('keeps the foot in view while a crew still shows whole above it', () => {
    expect(keepsFoot(120, bottoms, 96)).toBe(true);
    expect(keepsFoot(300, bottoms, 96)).toBe(true);
  });

  it('lets it scroll with the rows when the room above it, or the cut in it, is too short for a crew', () => {
    expect(keepsFoot(70, bottoms, 96)).toBe(false);
    expect(keepsFoot(105, bottoms, 96)).toBe(false);
    expect(keepsFoot(-20, bottoms, 96)).toBe(false);
  });

  it('keeps it under a short list that fits', () => {
    expect(keepsFoot(60, [30, 60], 96)).toBe(true);
  });
});

describe('rowBottoms', () => {
  const child = (kind: string, offsetTop: number, offsetHeight: number) => ({ offsetTop, offsetHeight, matches: (rows: string) => rows === '*' || rows === kind });
  const list = { offsetTop: 10, children: [child('row', 10, 30), child('heading', 40, 20), child('row', 60, 45)] } as unknown as HTMLElement;

  it("is where each of a list's children ends, from its top", () => {
    expect(rowBottoms(list)).toEqual([30, 50, 95]);
  });

  it('is only the rows it is told to end on, so a cut list never ends on a heading', () => {
    expect(rowBottoms(list, 'row')).toEqual([30, 95]);
    expect(wholeRowsHeight(60, rowBottoms(list, 'row'))).toBe(30);
  });
});
