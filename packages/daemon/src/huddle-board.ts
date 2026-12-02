// A free spot on a huddle's own board, for something new the daemon puts there.
import { freeZoneSpot, type Size } from './board-layout.ts';
import type { BoardPlace, DaemonCall } from './protocol.ts';

/** The first spot on the huddle chat `huddle`'s own board, from its top left, where something of `size` is clear of what is there. */
export async function spotOnHuddleBoard(call: DaemonCall, huddle: string, size: Size): Promise<BoardPlace> {
  const there = await call('item.list', { huddle });
  const spot = freeZoneSpot({ x: 0, y: 0 }, size, there);
  return { zoneId: null, huddle, x: spot.x, y: spot.y };
}
