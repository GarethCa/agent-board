import { describe, expect, it } from 'vitest';
import { zoneGrid } from '@agent-board/daemon/board-layout';
import { resizeStep, type Resizing } from './use-zone-resize';

const zone = { x: 0, y: 0, width: 1000, height: 600 };

/** A zone at `zone` resized with a compact tile at (400, 100) and an expanded one whose padding starts at (300, 60). */
const resizing = (): Resizing => ({
  id: 'zone',
  last: zone,
  tiles: new Map([['tile', { x: 400, y: 100 }]]),
  sizes: new Map(),
  obstacles: [],
  grid: zoneGrid('normal'),
  reach: { left: 300, top: 60, right: 900, bottom: 500 },
  held: {},
  packed: {},
});

describe('resizeStep', () => {
  it('takes a step that holds its tiles', () => {
    const state = resizing();
    const next = { x: 300, y: 0, width: 700, height: 600 };
    expect(resizeStep(state, next)).toBeUndefined();
    expect(state.last).toEqual(next);
  });

  it('refuses a left edge carried past its expanded tiles, and stops it there', () => {
    const state = resizing();
    expect(resizeStep(state, { x: 400, y: 0, width: 600, height: 600 })).toEqual({ width: 700, height: undefined });
    expect(state.last).toEqual(zone);
    expect(state.tiles.get('tile')).toEqual({ x: 400, y: 100 });
  });

  it('keeps that stop for the rest of the resize when its tiles can be packed no tighter', () => {
    const state = resizing();
    resizeStep(state, { x: 400, y: 0, width: 600, height: 600 });
    const least = resizeStep(state, { x: 0, y: 0, width: 1000, height: 40 });
    expect(least?.width).toBe(700);
    expect(least?.height).toBeGreaterThan(40);
    expect(least?.height).toBeLessThan(600);
  });

  it('stops a top edge carried past its expanded tiles', () => {
    expect(resizeStep(resizing(), { x: 0, y: 100, width: 1000, height: 500 })).toEqual({ width: undefined, height: 540 });
  });
});
