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
 * aside of it may grow it past where the pointer stopped; it keeps the size it was let go at, as it was drawn. A side
 * that keeps its drawn size keeps its drawn left or top edge too, when `drawn` has one, so a left or top shrink whose
 * drawn size is a step behind never pushes its far edge out.
 */
export function resizedTo(end: ZoneLayout, drawn: Partial<ZoneLayout>): ZoneLayout {
  const wider = (drawn.width ?? 0) > end.width;
  const taller = (drawn.height ?? 0) > end.height;
  return {
    x: wider ? (drawn.x ?? end.x) : end.x,
    y: taller ? (drawn.y ?? end.y) : end.y,
    width: wider ? (drawn.width ?? end.width) : end.width,
    height: taller ? (drawn.height ?? end.height) : end.height,
  };
}

/** The part of the flow store a zone's resize-end handler reads: where each node is drawn now, in the resizer's terms. */
export interface DrawnNodes {
  getState(): { nodeLookup: { get(id: string): { width?: number; height?: number; position: { x: number; y: number } } | undefined } };
}

/**
 * A zone's resize-end handler: it saves the layout the zone `id` was let go at (`resizedTo`), no smaller than `flow`
 * says it is drawn as it is let go. The resizer keeps the handler it was given as the drag began, so the size it is
 * drawn at must be read from the store then, not taken from that render: a shrunk zone would otherwise save its old size.
 */
export function savedOnRelease(id: string, save: (id: string, layout: ZoneLayout) => void, flow: DrawnNodes) {
  return (_event: unknown, end: ZoneLayout) => {
    const node = flow.getState().nodeLookup.get(id);
    const drawn = node && { ...node.position, width: node.width, height: node.height };
    save(id, resizedTo(end, drawn ?? {}));
  };
}
