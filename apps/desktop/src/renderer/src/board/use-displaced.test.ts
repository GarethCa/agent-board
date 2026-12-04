import { describe, expect, it } from 'vitest';
import { withEasing } from './use-displaced';
import type { BoardNode } from './tiles';

const node = (id: string, extra: Partial<BoardNode> = {}) => ({ id, type: 'zone', position: { x: 0, y: 0 }, width: 100, height: 100, data: {}, ...extra }) as unknown as BoardNode;

describe('withEasing', () => {
  it('marks each one given to ease, keeping its own classes', () => {
    const shown = [node('a', { className: 'mine' }), node('b')];
    expect(withEasing(shown, new Set(['a', 'b'])).map((one) => one.className)).toEqual(['mine displaced', 'displaced']);
  });

  it('leaves the rest as they are', () => {
    const shown = [node('a'), node('b')];
    const marked = withEasing(shown, new Set(['a']));
    expect(marked[1]).toBe(shown[1]);
    expect(withEasing(shown, new Set())).toBe(shown);
  });

  it('never marks one being resized: its edge stays under the pointer', () => {
    const shown = [node('z', { resizing: true }), node('t')];
    expect(withEasing(shown, new Set(['z', 't'])).map((one) => one.className)).toEqual([undefined, 'displaced']);
  });
});
