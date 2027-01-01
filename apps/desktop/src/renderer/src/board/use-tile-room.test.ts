import { afterEach, describe, expect, it, vi } from 'vitest';
import { aboutCut, roomSteps } from './use-tile-room';

afterEach(() => vi.unstubAllGlobals());

describe('what a tile gives up for room', () => {
  it("is the time, the line under its name, then its branch's, and never the name, with no part that never shrinks", () => {
    expect(roomSteps(false, false)).toEqual([
      [],
      ['data-no-when'],
      ['data-no-about'],
      ['data-no-when', 'data-no-about'],
      ['data-no-about', 'data-no-branch'],
      ['data-no-when', 'data-no-about', 'data-no-branch'],
    ]);
  });

  it("is the name's second line, never the branch's, where that one warns that the agent isn't isolated", () => {
    expect(roomSteps(false, true).slice(4)).toEqual([
      ['data-short-name', 'data-no-about'],
      ['data-no-when', 'data-short-name', 'data-no-about'],
    ]);
    expect(roomSteps(false, true).flat()).not.toContain('data-no-branch');
  });

  it("starts with the time and the name's second line for a part that never shrinks", () => {
    expect(roomSteps(true, false).slice(0, 5)).toEqual([[], ['data-no-when'], ['data-short-name'], ['data-no-when', 'data-short-name'], ['data-short-name', 'data-no-about']]);
  });
});

describe("the line under a tile's name", () => {
  const tileWith = (about: { textContent: string; clientHeight: number } | null, display = 'block') => {
    vi.stubGlobal('getComputedStyle', () => ({ display, lineHeight: '17.55px' }));
    return { querySelector: () => about } as unknown as Element;
  };

  it.each([
    ['whole', 'Trim the bundle', 18, false],
    ['short of the space under its letters', 'Trim the bundle', 15, false],
    ['cut through its letters', 'Trim the bundle', 12, true],
    ['with no room at all', 'Trim the bundle', 0, true],
    ['with nothing to say', '', 0, false],
  ])('%s', (_what, textContent, clientHeight, cut) => expect(aboutCut(tileWith({ textContent, clientHeight }))).toBe(cut));

  it('is not cut when it is hidden, or not there', () => {
    expect(aboutCut(tileWith({ textContent: 'Trim the bundle', clientHeight: 0 }, 'none'))).toBe(false);
    expect(aboutCut(tileWith(null))).toBe(false);
  });
});
