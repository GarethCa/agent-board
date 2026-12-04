import { describe, expect, it } from 'vitest';
import { placeMoved, type TargetZone } from '../src/board-move-placement.ts';
import { AGENT_TILE_SIZE, NORMAL_GRID, overlaps, tileSlot, ZONE_GAP, type Rect } from '../src/board-layout.ts';

const tile = (x: number, y: number): Rect => ({ x, y, ...AGENT_TILE_SIZE });

function zone(id: string, rect: Rect, repo: { root: string; folder?: string } | null = null, tiles: Rect[] = []): TargetZone {
  return { id, ...rect, repoRoot: repo?.root ?? null, folder: repo?.folder ?? '', spacing: 'normal', tiles, items: [] };
}

describe('placeMoved', () => {
  it('leaves what moves where it was when nothing on the board is in the way', () => {
    const placed = placeMoved({
      zones: [],
      loose: [],
      movingZones: [{ id: 'work', x: 100, y: 100, width: 800, height: 600 }],
      movingLoose: [{ id: 'agent:a', ...tile(2000, 0), path: null }],
    });
    expect(placed.zoneShift).toEqual({ x: 0, y: 0 });
    expect(placed.loose.get('agent:a')).toEqual({ zoneId: null, x: 2000, y: 0 });
  });

  it('moves zones as one, clear of the zones and tiles there, keeping their places to each other', () => {
    const there = { x: 0, y: 0, width: 1000, height: 800 };
    const placed = placeMoved({
      zones: [zone('there', there)],
      loose: [],
      movingZones: [
        { id: 'one', x: 0, y: 0, width: 400, height: 300 },
        { id: 'two', x: 500, y: 100, width: 400, height: 300 },
      ],
      movingLoose: [],
    });
    const one = { x: placed.zoneShift.x, y: placed.zoneShift.y, width: 400, height: 300 };
    const two = { x: 500 + placed.zoneShift.x, y: 100 + placed.zoneShift.y, width: 400, height: 300 };
    expect(overlaps(one, there) || overlaps(two, there)).toBe(false);
    expect(one.x - (there.x + there.width)).toBeGreaterThanOrEqual(ZONE_GAP);
  });

  it("puts an agent in the board's zone for its repo, at a free slot, and a shell working in it too", () => {
    const placed = placeMoved({
      zones: [zone('other', { x: 0, y: 0, width: 800, height: 600 }, { root: '/other' }), zone('site', { x: 0, y: 1000, width: 800, height: 600 }, { root: '/site' }, [{ ...tileSlot(0, 800), ...AGENT_TILE_SIZE }])],
      loose: [],
      movingZones: [],
      movingLoose: [
        { id: 'agent:a', ...tile(5000, 5000), path: '/site/.worktrees/a' },
        { id: 'shell:s', ...tile(5300, 5000), path: '/site/docs' },
      ],
    });
    expect(placed.loose.get('agent:a')).toEqual({ zoneId: 'site', ...tileSlot(1, 800, NORMAL_GRID) });
    expect(placed.loose.get('shell:s')).toEqual({ zoneId: 'site', ...tileSlot(2, 800, NORMAL_GRID) });
  });

  it('keeps the zones and the loose things that move together where they were to each other', () => {
    const placed = placeMoved({
      zones: [zone('there', { x: 0, y: 0, width: 1000, height: 800 })],
      loose: [],
      movingZones: [{ id: 'work', x: 0, y: 0, width: 400, height: 300 }],
      movingLoose: [{ id: 'item:n', x: 500, y: 40, width: 200, height: 120, path: null }],
    });
    const note = placed.loose.get('item:n')!;
    expect({ x: note.x - placed.zoneShift.x, y: note.y - placed.zoneShift.y }).toEqual({ x: 500, y: 40 });
    expect(overlaps({ x: placed.zoneShift.x, y: placed.zoneShift.y, width: 400, height: 300 }, { x: 0, y: 0, width: 1000, height: 800 })).toBe(false);
  });

    it("puts a tile loose, clear of everything, when its repo's zone has no room left for it", () => {
    const full = zone('site', { x: 0, y: 0, width: 800, height: 400 }, { root: '/site' }, [0, 1, 2, 3, 4, 5].map((index) => ({ ...tileSlot(index, 800), ...AGENT_TILE_SIZE })));
    const placed = placeMoved({ zones: [full], loose: [], movingZones: [], movingLoose: [{ id: 'agent:a', ...tile(100, 100), path: '/site' }] });
    const spot = placed.loose.get('agent:a')!;
    expect(spot.zoneId).toBeNull();
    expect(overlaps({ ...spot, ...AGENT_TILE_SIZE }, full)).toBe(false);
  });

    it("takes the zone for the repo's folder the tile works in over the zone for the whole repo", () => {
    const placed = placeMoved({
      zones: [zone('whole', { x: 0, y: 0, width: 800, height: 600 }, { root: '/site' }), zone('docs', { x: 0, y: 1000, width: 800, height: 600 }, { root: '/site', folder: 'docs' })],
      loose: [],
      movingZones: [],
      movingLoose: [{ id: 'shell:s', ...tile(0, 0), path: '/site/docs/guide' }],
    });
    expect(placed.loose.get('shell:s')?.zoneId).toBe('docs');
  });

  it('puts the rest together in the first free spot, clear of every zone and tile there and of the zones that moved, keeping their layout', () => {
    const there = tile(0, 0);
    const placed = placeMoved({
      zones: [zone('site', { x: 0, y: 400, width: 800, height: 600 }, { root: '/site' })],
      loose: [there],
      movingZones: [{ id: 'moved', x: 1000, y: 0, width: 400, height: 300 }],
      movingLoose: [
        { id: 'agent:a', ...tile(0, 0), path: '/elsewhere' },
        { id: 'item:n', x: 300, y: 50, width: 200, height: 120, path: null },
      ],
    });
    const a = placed.loose.get('agent:a')!;
    const n = placed.loose.get('item:n')!;
    expect(a.zoneId).toBeNull();
    expect({ x: n.x - a.x, y: n.y - a.y }).toEqual({ x: 300, y: 50 });
    const movedZone = { x: 1000 + placed.zoneShift.x, y: placed.zoneShift.y, width: 400, height: 300 };
    for (const rect of [{ ...a, ...AGENT_TILE_SIZE }, { ...n, width: 200, height: 120 }]) {
      for (const taken of [there, { x: 0, y: 400, width: 800, height: 600 }, movedZone]) expect(overlaps(rect, taken), JSON.stringify({ rect, taken })).toBe(false);
    }
  });
});
