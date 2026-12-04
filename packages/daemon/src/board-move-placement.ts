import { AGENT_TILE_SIZE, freeTileSlot, freeZoneSpot, ZONE_GAP, zoneGrid, type Point, type Rect } from './board-layout.ts';
import type { ArrangeSpacing } from './protocol.ts';
import { folderPath } from './repo-zone.ts';

/** A zone already on the board things move to, with what is in it (relative to the zone). */
export interface TargetZone extends Rect {
  id: string;
  repoRoot: string | null;
  /** The folder of the repo it is scoped to, or '' for the whole repo. */
  folder: string;
  spacing: ArrangeSpacing;
  tiles: Rect[];
  items: Rect[];
}

/** A tile or item moving loose (out of any zone), on the board, and for a tile the folder it works in. */
export interface MovingLoose extends Rect {
  id: string;
  path: string | null;
}

export interface MovePlacementInput {
  /** The zones on the board things move to. */
  zones: TargetZone[];
  /** The tiles and items loose on that board. */
  loose: Rect[];
  /** The zones that move, whole. */
  movingZones: (Rect & { id: string })[];
  movingLoose: MovingLoose[];
}

export interface MovePlacement {
  /** How far every moving zone, and each loose thing not put in a zone, goes: all alike, keeping their places to each other. */
  zoneShift: Point;
  /** Where each loose thing goes: into a zone (its place relative to the zone), or on the board. */
  loose: Map<string, { zoneId: string | null; x: number; y: number }>;
}

/** `rect` grown by `by` on every side. */
const grown = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by });

function bounds(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return { x, y, width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x, height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y };
}

/** Whether `path` is `folder` or in it: the board keeps paths absolute and `/`-separated, as `repo-zone.ts` does. */
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/**
 * The zone a tile working in `path` belongs in: the one for the deepest folder of its repo that holds it, else the
 * first for its repo.
 */
function zoneFor(zones: readonly TargetZone[], path: string): TargetZone | undefined {
  const ofRepo = zones.filter((zone) => zone.repoRoot !== null && inside(path, zone.repoRoot));
  const holding = ofRepo.filter((zone) => inside(path, folderPath(zone.repoRoot!, zone.folder)));
  return holding.sort((a, b) => b.folder.length - a.folder.length)[0] ?? ofRepo[0];
}

/** Moves the group of `rects` (by its bounds) to the first free spot from where it is, clear of `taken` by a zone's gap. */
function groupShift(rects: readonly Rect[], taken: readonly Rect[]): Point {
  if (rects.length === 0) return { x: 0, y: 0 };
  const box = bounds(rects);
  const spot = freeZoneSpot(box, box, taken.map((rect) => grown(rect, ZONE_GAP)));
  return { x: spot.x - box.x, y: spot.y - box.y };
}

/**
 * Where things moved to a board land on it, never on top of what is there. A loose tile whose repo has a zone on the
 * board goes into it, at its first free slot, if the zone has room. The zones that move and the rest go together, as
 * they were laid out, to the first free spot from where they were, clear of every zone and tile.
 */
export function placeMoved(input: MovePlacementInput): MovePlacement {
  const taken = [...input.zones, ...input.loose];
  const loose = new Map<string, { zoneId: string | null; x: number; y: number }>();
  const zones = input.zones.map((zone) => ({ ...zone, tiles: [...zone.tiles] }));
  const rest: MovingLoose[] = [];
  for (const each of input.movingLoose) {
    const zone = each.path === null ? undefined : zoneFor(zones, each.path);
    if (zone === undefined) {
      rest.push(each);
      continue;
    }
    const size = { width: each.width || AGENT_TILE_SIZE.width, height: each.height || AGENT_TILE_SIZE.height };
    const grid = zoneGrid(zone.spacing);
    const slot = freeTileSlot(zone.width, zone.tiles, size, grid, zone.items);
    // A full zone isn't grown over what is round it: the tile goes with the rest.
    if (slot.y + size.height + grid.gaps.padding > zone.height) {
      rest.push(each);
      continue;
    }
    zone.tiles.push({ ...slot, ...size });
    loose.set(each.id, { zoneId: zone.id, ...slot });
  }
  // The zones and the rest go as one, keeping their places to each other.
  const shift = groupShift([...input.movingZones, ...rest], taken);
  for (const each of rest) loose.set(each.id, { zoneId: null, x: each.x + shift.x, y: each.y + shift.y });
  return { zoneShift: shift, loose };
}
