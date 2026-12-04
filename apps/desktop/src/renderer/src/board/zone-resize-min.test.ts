import { describe, expect, it, vi } from 'vitest';
import { leastZoneSize, zoneGrid } from '@agent-board/daemon/board-layout';
import { MIN_ZONE_SIZE, type Zone } from '@agent-board/daemon/protocol';
import { resizedTo, savedOnRelease, zoneResizeMin } from './zone-resize-min';

const zone = { spacing: 'normal' } as Zone;

describe('zoneResizeMin', () => {
  it('goes no smaller than rows of its tiles, nor than it is now if they need more', () => {
    const rows = leastZoneSize(3, { width: 900, height: 600 }, zoneGrid('normal'));
    expect(zoneResizeMin({ zone, tileCount: 3 }, { width: 900, height: 600 })).toEqual({
      width: Math.max(MIN_ZONE_SIZE.width, Math.min(rows.width, 900)),
      height: Math.max(MIN_ZONE_SIZE.height, Math.min(rows.height, 600)),
    });
  });

  it('goes no smaller than how far this resize can go, or what its shelves fit', () => {
    expect(zoneResizeMin({ zone, tileCount: 3, resizeMin: { width: 700, height: 500 } }, { width: 900, height: 600 })).toEqual({ width: 700, height: 500 });
    expect(zoneResizeMin({ zone, fits: { width: 640, height: 480 } }, { width: 900, height: 600 })).toEqual({ width: 640, height: 480 });
  });

  it('goes no smaller than what holds the tiles expanded in it', () => {
    expect(zoneResizeMin({ zone, holds: { width: 1200, height: 800 } }, { width: 1300, height: 900 })).toEqual({ width: 1200, height: 800 });
    expect(zoneResizeMin({ zone, fits: { width: 640, height: 480 }, holds: { width: 1200, height: 300 } }, { width: 1300, height: 900 })).toEqual({ width: 1200, height: 480 });
  });

  it("lets a left or top edge in past what holds the tiles expanded in it, measured from that edge, as they stop it themselves", () => {
    const data = { zone, holds: { width: 1200, height: 800 } };
    const size = { width: 1200, height: 800 };
    expect(zoneResizeMin(data, size, { left: true })).toEqual({ width: zoneResizeMin({ zone }, size).width, height: 800 });
    expect(zoneResizeMin(data, size, { top: true })).toEqual({ width: 1200, height: zoneResizeMin({ zone }, size).height });
    expect(zoneResizeMin(data, size, { left: true, top: true })).toEqual(zoneResizeMin({ zone }, size));
    // How far this resize can go still holds on every side.
    expect(zoneResizeMin({ ...data, resizeMin: { width: 900 } }, size, { left: true }).width).toBe(900);
  });
});

describe('resizedTo', () => {
  it('saves where it was let go, no smaller than it is drawn', () => {
    const end = { x: 10, y: 20, width: 800, height: 600 };
    expect(resizedTo(end, { width: 1200, height: 500 })).toEqual({ x: 10, y: 20, width: 1200, height: 600 });
    expect(resizedTo(end, { width: 700, height: 700 })).toEqual({ x: 10, y: 20, width: 800, height: 700 });
    expect(resizedTo(end, {})).toEqual(end);
  });
});

/** A flow store holding the zone `zone-1` drawn at `rect`, as the resizer's handler reads it. */
const flowAt = (rect: { x: number; y: number; width: number; height: number }) => {
  let state = { nodeLookup: new Map([['zone-1', { width: rect.width, height: rect.height, position: { x: rect.x, y: rect.y } }]]) };
  return {
    getState: () => state,
    drawAt(next: typeof rect) {
      state = flowAt(next).getState();
    },
  };
};

describe('savedOnRelease', () => {
  it('reads the size the zone is drawn at from the flow store as it is let go, not as the handler was made', () => {
    const save = vi.fn();
    const flow = flowAt({ x: 10, y: 20, width: 720, height: 480 });
    // The resizer keeps this handler from the render the drag began in.
    const onEnd = savedOnRelease('zone-1', save, flow);
    flow.drawAt({ x: 10, y: 20, width: 300, height: 260 });
    onEnd(undefined, { x: 10, y: 20, width: 300, height: 260 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 10, y: 20, width: 300, height: 260 });
  });

  it('keeps its far edge where it was when the size drawn at a left or top shrink is a step behind', () => {
    const save = vi.fn();
    // Let go with its left edge at 110 and its top at 50; it is still drawn a step before that.
    savedOnRelease('zone-1', save, flowAt({ x: 100, y: 40, width: 510, height: 410 }))(undefined, { x: 110, y: 50, width: 500, height: 400 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 100, y: 40, width: 510, height: 410 });
  });

  it('saves where a left or top grow was let go when the size drawn is a step behind', () => {
    const save = vi.fn();
    // Grown out to the left and up to 90, 30; still drawn a step before that, smaller.
    savedOnRelease('zone-1', save, flowAt({ x: 100, y: 40, width: 510, height: 410 }))(undefined, { x: 90, y: 30, width: 520, height: 420 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 90, y: 30, width: 520, height: 420 });
  });

  it('saves where it was let go when the zone is not in the flow store', () => {
    const save = vi.fn();
    savedOnRelease('zone-2', save, flowAt({ x: 0, y: 0, width: 900, height: 900 }))(undefined, { x: 5, y: 6, width: 600, height: 400 });
    expect(save).toHaveBeenCalledWith('zone-2', { x: 5, y: 6, width: 600, height: 400 });
  });

  it('keeps the size it is drawn at when that is bigger than where it was let go', () => {
    const save = vi.fn();
    savedOnRelease('zone-1', save, flowAt({ x: 0, y: 0, width: 900, height: 300 }))(undefined, { x: 0, y: 0, width: 600, height: 400 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 0, y: 0, width: 900, height: 400 });
  });
});
