import { leastZoneSize, zoneGrid } from '@agent-board/daemon/board-layout';
import { MIN_ZONE_SIZE } from '@agent-board/daemon/protocol';
import type { ZoneLayout } from '@agent-board/daemon/protocol';
import type { ZoneNodeType } from './ZoneNode';

type Size = { width: number; height: number };

/**
 * How small a zone drawn at `size` may be resized: never smaller than rows of its tiles, nor than it is now if they
 * already need more, nor than this resize can go (`resizeMin`); on shelves or in clusters, than what it holds fits; and
 * never smaller than what holds the tiles expanded in it, so it stops there and saves the size it is drawn at.
 *
 * What holds the expanded tiles is measured from the zone's left and top edges, so it binds only a control that keeps
 * them where they are. One that `moves` its left or top edge goes in past it along that side, till the tiles stop
 * that edge themselves (`edgeHeld`).
 */
export function zoneResizeMin(
  { zone, tileCount = 0, resizeMin, fits, holds }: Pick<ZoneNodeType['data'], 'zone' | 'tileCount' | 'resizeMin' | 'fits' | 'holds'>,
  size: Size,
  moves: { left?: boolean; top?: boolean } = {},
): Size {
  const rows = leastZoneSize(tileCount, size, zoneGrid(zone.spacing));
  const least = {
    width: fits?.width ?? resizeMin?.width ?? Math.min(rows.width, size.width),
    height: fits?.height ?? resizeMin?.height ?? Math.min(rows.height, size.height),
  };
  return {
    width: Math.max(MIN_ZONE_SIZE.width, least.width, (moves.left !== true && holds?.width) || 0),
    height: Math.max(MIN_ZONE_SIZE.height, least.height, (moves.top !== true && holds?.height) || 0),
  };
}

/**
 * What a zone let go at `end` saves: no smaller than it is drawn (`drawn`). Round an expanded tile, the tiles pushed
 * aside of it may grow it past where the pointer stopped; it keeps the size it was let go at, as it was drawn.
 */
export function resizedTo<Layout extends Size>(end: Layout, drawn: Partial<Size>): Layout {
  return { ...end, width: Math.max(end.width, drawn.width ?? 0), height: Math.max(end.height, drawn.height ?? 0) };
}

/**
 * A zone's resize-end handler: it saves the layout the zone `id` was let go at (`resizedTo`), no smaller than
 * `drawnNow` says it is drawn as it is let go. The resizer keeps the handler it was given as the drag began, so the
 * size it is drawn at must be read then, not taken from that render: a shrunk zone would otherwise save its old size.
 */
export function savedOnRelease(id: string, save: (id: string, layout: ZoneLayout) => void, drawnNow: () => Partial<Size>) {
  return (_event: unknown, end: ZoneLayout) => save(id, resizedTo({ x: end.x, y: end.y, width: end.width, height: end.height }, drawnNow()));
}
