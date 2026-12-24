import { describe, expect, it } from 'vitest';
import type { IntakeLiveItem } from '@agent-board/daemon/protocol';
import { goingChip, itemsAtRest } from './flow-item-chip';

const card = (x: number, y = 0) => ({ x, y, width: 200, height: 100 });
const straight = (from: number, to: number) => `M ${from} 50 L ${to} 50`;

describe('an item’s chip on its line', () => {
  it('goes only along the part of its line that is clear of the steps', () => {
    const { dot, from, to } = goingChip(straight(200, 1000), 'Slow login', [card(0), card(1000)]);
    expect(dot).toBe(false);
    // Its middle keeps half its width from either step.
    expect(200 + from * 800).toBeGreaterThan(230);
    expect(200 + to * 800).toBeLessThan(970);
  });

  it('goes the whole way as a dot on a short line', () => {
    expect(goingChip(straight(200, 300), 'Slow login', [card(0), card(300)])).toEqual({ dot: true, from: 0, to: 1 });
  });

  it('is measured along the bends of its line', () => {
    const { dot, from, to } = goingChip('M 200 50 L 250 50 L 250 -40 L 950 -40 L 950 50 L 1000 50', 'Slow login', [card(0), card(400), card(1000)]);
    expect(dot).toBe(false);
    expect(from).toBeLessThan(0.2);
    expect(to).toBeGreaterThan(0.8);
  });
});

describe('the items at rest on their steps', () => {
  const item = (itemId: string, nodeId: string | null, place: IntakeLiveItem['place'] = 'running'): IntakeLiveItem => ({ itemId, title: itemId.toUpperCase(), place, nodeId, why: null, since: null });

  it('are the ones being worked on, each on the step that works on it', () => {
    expect(itemsAtRest([item('a', 'sort'), item('b', 'cap', 'waiting'), item('c', null, 'held'), item('d', 'cap')], new Set())).toEqual([
      { nodeId: 'sort', itemId: 'a', title: 'A', more: [] },
      { nodeId: 'cap', itemId: 'd', title: 'D', more: [] },
    ]);
  });

  it('share one place when several are at a step: the first by its title, the rest counted', () => {
    expect(itemsAtRest([item('a', 'sort'), item('b', 'sort'), item('c', 'sort')], new Set())).toEqual([{ nodeId: 'sort', itemId: 'a', title: 'A', more: [{ itemId: 'b', title: 'B' }, { itemId: 'c', title: 'C' }] }]);
  });

  it('leave out one still on its way', () => {
    expect(itemsAtRest([item('a', 'sort'), item('b', 'sort')], new Set(['a']))).toEqual([{ nodeId: 'sort', itemId: 'b', title: 'B', more: [] }]);
  });
});
