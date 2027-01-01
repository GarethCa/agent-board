import { describe, expect, it } from 'vitest';
import { draggedBox, keepsKeys } from './ToolOverlay';

describe('a box dragged out with a tool', () => {
  const least = { width: 40, height: 30 };

  it('is the same whichever corner it was dragged from', () => {
    const box = { centre: { x: 200, y: 150 }, size: { width: 200, height: 100 } };
    expect(draggedBox({ x: 100, y: 100 }, { x: 300, y: 200 }, least)).toEqual(box);
    expect(draggedBox({ x: 300, y: 200 }, { x: 100, y: 100 }, least)).toEqual(box);
  });

  it('is never smaller than it can be resized to', () => {
    expect(draggedBox({ x: 0, y: 0 }, { x: 10, y: 60 }, least)).toEqual({ centre: { x: 5, y: 30 }, size: { width: 40, height: 60 } });
  });
});

describe('↵ and the arrows while a tile is carried', () => {
  const focusIn = (...within: string[]) => ({ closest: (selector: string) => (within.includes(selector) ? ({} as Element) : null) }) as unknown as Element;

  it("are a toolbar control's own once Tab goes to it, but not the armed tool's button, which puts the tile down", () => {
    expect(keepsKeys(focusIn('.ui-island'))).toBe(true);
    expect(keepsKeys(focusIn('.ui-island', '[data-armed]'))).toBe(false);
    expect(keepsKeys(focusIn('.react-flow__node'))).toBe(false);
    expect(keepsKeys(null)).toBe(false);
  });
});
