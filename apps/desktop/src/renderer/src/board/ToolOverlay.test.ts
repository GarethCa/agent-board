import { describe, expect, it } from 'vitest';
import { draggedBox } from './ToolOverlay';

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
