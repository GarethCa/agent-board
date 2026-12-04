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

describe('savedOnRelease', () => {
  // The resizer keeps the handler it had as the drag began, so the size it is drawn at is read as it is let go.
  it('saves no smaller than the zone is drawn as it is let go, not as the drag began', () => {
    const save = vi.fn();
    let drawn = { width: 720, height: 480 };
    const onEnd = savedOnRelease('zone-1', save, () => drawn);
    drawn = { width: 300, height: 260 };
    onEnd(undefined, { x: 10, y: 20, width: 300, height: 260 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 10, y: 20, width: 300, height: 260 });
  });

  it('keeps the size it is drawn at when that is bigger than where it was let go', () => {
    const save = vi.fn();
    savedOnRelease('zone-1', save, () => ({ width: 900, height: undefined }))(undefined, { x: 0, y: 0, width: 600, height: 400 });
    expect(save).toHaveBeenCalledWith('zone-1', { x: 0, y: 0, width: 900, height: 400 });
  });
});
