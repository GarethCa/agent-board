import { describe, expect, it } from 'vitest';
import { FOLDED_ZONE_SIZE, type Agent, type BoardItem, type Shell, type TilePosition, type Zone } from '@agent-board/daemon/protocol';
import { rotatedBounds, type Rect } from '../geometry';
import { apart, clearOfExpanded, displaced, droppedOnto, heldFrom, pushedAside, type Movable } from './displace';
import { bringToFront, EXPANDED_SIZE, expandTile, resizeExpanded } from './expanded';
import { AGENT_TILE_SIZE, CREW_GAP, PERCH_ROOM, TILE_GAP, ZONE_PADDING } from '@agent-board/daemon/board-layout';
import { crewFrames } from './crews';
import type { TileNodeType } from './tile';
import { itemNode } from './items/items';
import { isSessionTile, tileNodeId, withTiles, type BoardNode } from './tiles';
import type { ZoneNodeType } from './ZoneNode';
import { zoneNode } from './ZoneNode';
import { resizedTo, zoneResizeMin } from './zone-resize-min';

const tile = (id: string, x: number, y: number, width = 100, height = 100): Movable => ({ id, rect: { x, y, width, height } });

/** Whether `a` and `b` come nearer each other than the gap, or overlap. */
const crowded = (a: Rect, b: Rect) =>
  a.x < b.x + b.width + TILE_GAP &&
  b.x < a.x + a.width + TILE_GAP &&
  a.y < b.y + b.height + TILE_GAP &&
  b.y < a.y + a.height + TILE_GAP;

/** `movables` where `clearOfExpanded` puts them. */
function after(fixed: readonly Rect[], movables: readonly Movable[], bounds?: Parameters<typeof clearOfExpanded>[2]): Movable[] {
  const moved = clearOfExpanded(fixed, movables, bounds);
  return movables.map((movable) => ({ id: movable.id, rect: { ...movable.rect, ...moved.get(movable.id) } }));
}

/** Nothing is near an expanded rect, and nothing moved is near anything else. */
function expectClear(fixed: readonly Rect[], before: readonly Movable[], placed: readonly Movable[]): void {
  for (const movable of placed) {
    for (const rect of fixed) expect(crowded(movable.rect, rect), `${movable.id} under an expanded tile`).toBe(false);
  }
  const moved = placed.filter((movable, index) => movable.rect.x !== before[index]!.rect.x || movable.rect.y !== before[index]!.rect.y);
  for (const movable of moved) {
    for (const other of placed) {
      if (other.id !== movable.id) expect(crowded(movable.rect, other.rect), `${movable.id} on ${other.id}`).toBe(false);
    }
  }
}

describe('clearOfExpanded', () => {
  it('moves nothing that is clear of every expanded rect', () => {
    const movables = [tile('a', 500, 0), tile('b', 0, 500)];
    expect(clearOfExpanded([{ x: 0, y: 0, width: 300, height: 300 }], movables).size).toBe(0);
  });

  it('pushes each neighbour out along its shortest axis, away from the expanded rect', () => {
    const expanded = { x: 0, y: 0, width: 400, height: 400 };
    const movables = [
      tile('right', 350, 150),
      tile('left', -50, 150),
      tile('below', 150, 350),
      tile('above', 150, -50),
    ];
    const moved = clearOfExpanded([expanded], movables);
    expect(moved.get('right')).toEqual({ x: 400 + TILE_GAP, y: 150 });
    expect(moved.get('left')).toEqual({ x: -100 - TILE_GAP, y: 150 });
    expect(moved.get('below')).toEqual({ x: 150, y: 400 + TILE_GAP });
    expect(moved.get('above')).toEqual({ x: 150, y: -100 - TILE_GAP });
  });

  it('cascades: a pushed neighbour pushes the one beyond it the same way', () => {
    const expanded = { x: 0, y: 0, width: 300, height: 100 };
    const movables = [tile('a', 250, 0), tile('b', 250 + 100 + TILE_GAP, 0), tile('c', 250 + 2 * (100 + TILE_GAP), 0)];
    const moved = clearOfExpanded([expanded], movables);
    expect(moved.get('a')).toEqual({ x: 300 + TILE_GAP, y: 0 });
    expect(moved.get('b')).toEqual({ x: 300 + TILE_GAP + 100 + TILE_GAP, y: 0 });
    expect(moved.get('c')).toEqual({ x: 300 + TILE_GAP + 2 * (100 + TILE_GAP), y: 0 });
    expectClear([expanded], movables, after([expanded], movables));
  });

  it('works against several expanded rects at once', () => {
    const fixed = [
      { x: 0, y: 0, width: 400, height: 300 },
      { x: 600, y: 0, width: 400, height: 300 },
    ];
    // Between the two, and touching both.
    const movables = [tile('between', 380, 100, 240, 100), tile('under', 450, 250)];
    expectClear(fixed, movables, after(fixed, movables));
  });

  it('keeps the moves inside the hard bounds, preferring spots inside the soft ones', () => {
    const expanded = { x: 20, y: 20, width: 400, height: 300 };
    // Pushing it left or up would take it past the zone's padding; there is room below, inside the zone.
    const movables = [tile('a', 20, 20)];
    const bounds = { left: 20, top: 20, right: 600, bottom: 600 };
    const placed = after([expanded], movables, bounds);
    expect(placed[0]!.rect.x).toBeGreaterThanOrEqual(20);
    expect(placed[0]!.rect.y).toBeGreaterThanOrEqual(20);
    expect(placed[0]!.rect.x + 100).toBeLessThanOrEqual(600);
    expect(placed[0]!.rect.y + 100).toBeLessThanOrEqual(600);
    expectClear([expanded], movables, placed);
  });

  it('goes past the soft bounds, never the hard ones, when there is no room inside', () => {
    const expanded = { x: 20, y: 20, width: 400, height: 300 };
    const movables = [tile('a', 40, 40), tile('b', 200, 40)];
    const bounds = { left: 20, top: 20, right: 440, bottom: 340 };
    const placed = after([expanded], movables, bounds);
    for (const movable of placed) {
      expect(movable.rect.x).toBeGreaterThanOrEqual(20);
      expect(movable.rect.y).toBeGreaterThanOrEqual(20);
    }
    expectClear([expanded], movables, placed);
  });

  it('moves one hanging over the hard bounds back inside them', () => {
    // Over the zone's top-left corner, as a tile may hang over a zone's edge, and under the expanded tile.
    const expanded = { x: 20, y: 44, width: 960, height: 600 };
    const movables = [tile('a', 5, -14, 256, 160)];
    const placed = after([expanded], movables, { left: 20, top: 20, right: 700, bottom: 460 });
    expect(Number.isFinite(placed[0]!.rect.x) && Number.isFinite(placed[0]!.rect.y)).toBe(true);
    expect(placed[0]!.rect.x).toBeGreaterThanOrEqual(20);
    expect(placed[0]!.rect.y).toBeGreaterThanOrEqual(20);
    expectClear([expanded], movables, placed);
  });

  it('is deterministic, whatever order the neighbours come in', () => {
    const fixed = [{ x: 0, y: 0, width: 500, height: 400 }];
    const movables = [tile('a', 100, 100), tile('b', 300, 100), tile('c', 100, 300), tile('d', 450, 350)];
    const forward = clearOfExpanded(fixed, movables);
    const backward = clearOfExpanded(fixed, movables.toReversed());
    expect(new Map([...backward].toSorted())).toEqual(new Map([...forward].toSorted()));
    expect(clearOfExpanded(fixed, movables)).toEqual(forward);
  });

  it('leaves nothing under anything, over many random boards', () => {
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 200; run++) {
      const fixed = Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
        x: Math.round(random() * 1200),
        y: Math.round(random() * 800),
        width: 400 + Math.round(random() * 600),
        height: 300 + Math.round(random() * 300),
      }));
      // A grid of tiles, as a board has, each clear of the others.
      const movables: Movable[] = [];
      for (let row = 0; row < 6; row++) {
        for (let column = 0; column < 8; column++) {
          if (random() < 0.4) movables.push(tile(`t${row}-${column}`, column * (256 + TILE_GAP), row * (160 + TILE_GAP), 256, 160));
        }
      }
      expectClear(fixed, movables, after(fixed, movables));
    }
  });

  it('leaves nothing under anything and nothing past the hard bounds, in many random zones', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 200; run++) {
      const bounds = { left: 20, top: 20, right: 400 + Math.round(random() * 800), bottom: 300 + Math.round(random() * 500) };
      const fixed = [{ x: 20 + Math.round(random() * 300), y: 20 + Math.round(random() * 200), width: 640, height: 360 }];
      // Some hanging over the zone's edges, as tiles may.
      const movables = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, index) =>
        tile(`t${index}`, Math.round(random() * 900) - 100, Math.round(random() * 700) - 100, 256, 160),
      );
      const placed = after(fixed, movables, bounds);
      for (const [index, movable] of placed.entries()) {
        const was = movables[index]!.rect;
        if (movable.rect.x === was.x && movable.rect.y === was.y) continue;
        expect(movable.rect.x).toBeGreaterThanOrEqual(bounds.left);
        expect(movable.rect.y).toBeGreaterThanOrEqual(bounds.top);
      }
      for (const movable of placed) for (const rect of fixed) expect(crowded(movable.rect, rect)).toBe(false);
    }
  });
});

describe('pushedAside', () => {
  // A 3×3 grid as an arrange lays it out: tiles with the room above them for their subagents, a tile gap apart. The
  // middle tile (B2) opens from 256 × 136 to 600 × 380, which is 344 wider and 244 taller.
  const step = { x: AGENT_TILE_SIZE.width + TILE_GAP, y: PERCH_ROOM + AGENT_TILE_SIZE.height + TILE_GAP };
  const cell = (id: string, jitter = { x: 0, y: 0 }) => {
    const column = 'ABC'.indexOf(id[0]!);
    const row = Number(id[1]) - 1;
    return tile(id, column * step.x + jitter.x, row * step.y + jitter.y, AGENT_TILE_SIZE.width, PERCH_ROOM + AGENT_TILE_SIZE.height);
  };
  const grid = ['A1', 'B1', 'C1', 'A2', 'C2', 'A3', 'B3', 'C3'].map((id) => cell(id));
  const compact = { x: step.x, y: step.y + PERCH_ROOM, ...AGENT_TILE_SIZE };
  const open = { ...compact, width: 600, height: 380 };
  const grown = [{ compact, open }];
  const grow = { x: 600 - AGENT_TILE_SIZE.width, y: 380 - AGENT_TILE_SIZE.height };
  const shift = (moved: Map<string, { x: number; y: number }>, movables: readonly Movable[], id: string) => {
    const was = movables.find((each) => each.id === id)!.rect;
    return { dx: (moved.get(id)?.x ?? was.x) - was.x, dy: (moved.get(id)?.y ?? was.y) - was.y };
  };

  it('moves the tiles right of the tile, and the rows below it, as blocks, and leaves the rest', () => {
    const moved = pushedAside(grown, grid);
    for (const id of ['C1', 'C2']) expect(shift(moved, grid, id), id).toEqual({ dx: grow.x, dy: 0 });
    // Whole rows below it: C3 goes down only.
    for (const id of ['A3', 'B3', 'C3']) expect(shift(moved, grid, id), id).toEqual({ dx: 0, dy: grow.y });
    for (const id of ['A1', 'B1', 'A2']) expect(moved.has(id), id).toBe(false);
  });

  it('keeps a row that is a little out of line one row, and moves it down whole', () => {
    for (const lift of [20, 40, 60]) {
      const row = [cell('A3', { x: 0, y: -lift }), cell('B3', { x: 0, y: 0 }), cell('C3', { x: 0, y: -lift / 2 })];
      const movables = [...grid.filter((each) => each.id[1] !== '3'), ...row];
      const moved = pushedAside(grown, movables);
      const dys = row.map(({ id }) => shift(moved, movables, id));
      for (const each of dys) expect(each.dx, `lift ${lift}`).toBe(0);
      expect(new Set(dys.map((each) => each.dy)).size, `lift ${lift}`).toBe(1);
      expect(dys[0]!.dy).toBeGreaterThan(0);
    }
  });

  it('moves by the largest shift of the tiles grown, not the sum, so two grown in a column keep column C whole', () => {
    // B3 expanded too, already moved down clear of B2 as the zone keeps expanded tiles apart.
    const lower = { compact: { ...compact, y: compact.y + step.y + grow.y }, open: { ...open, y: open.y + step.y + grow.y } };
    const movables = ['A1', 'C1', 'C2', 'C3'].map((id) => cell(id));
    const moved = pushedAside([...grown, lower], movables);
    const xs = ['C1', 'C2', 'C3'].map((id) => shift(moved, movables, id).dx);
    expect(xs).toEqual([grow.x, grow.x, grow.x]);
  });

  it('moves only by what is needed, so a layout already made for the expanded size is not pushed twice', () => {
    const roomy = grid.map(({ id, rect }) => ({
      id,
      rect: { ...rect, x: rect.x + (id[0] === 'C' ? grow.x : 0), y: rect.y + (id[1] === '3' ? grow.y : 0) },
    }));
    expect(pushedAside(grown, roomy).size).toBe(0);
  });

  it('moves a crew frame, framed as one movable, and any far-off tile below as part of its row', () => {
    const far = tile('far', 5000, step.y * 2, 100, 100);
    const frame = tile('\0block crew', 0, step.y * 2, 2 * step.x, 180);
    const movables = [...grid, far, frame];
    const moved = pushedAside(grown, movables);
    expect(shift(moved, movables, 'far')).toEqual({ dx: 0, dy: grow.y });
    expect(shift(moved, movables, '\0block crew')).toEqual({ dx: 0, dy: grow.y });
  });

  it('moves nothing when the tile has not grown past its neighbours', () => {
    expect(pushedAside([{ compact, open: compact }], grid).size).toBe(0);
  });
});

const zone = (id: string, x: number, y: number, width = 800, height = 300) =>
  zoneNode({ id, x, y, width, height, repoRoot: null, folder: '', name: id, color: '#4c6ef5', spacing: 'normal', placements: {}, handPlaced: [] } as unknown as Zone);
const shell = (id: string, zoneId: string | null, position: TilePosition) =>
  ({ id, zoneId, position, name: id, cwd: '/', layout: { type: 'pane', sessionId: `${id}-pane` }, endedPanes: [] }) as unknown as Shell;
const at = (x: number, y: number): TilePosition => ({ x, y, z: 0 });

/** A node's rect on the board, a tile's with the room above it for its subagents. */
function boardRect(nodes: BoardNode[], node: BoardNode): Rect {
  const parent = nodes.find((known) => known.id === node.parentId);
  const x = node.position.x + (parent?.position.x ?? 0);
  const y = node.position.y + (parent?.position.y ?? 0);
  const perch = node.type === 'tile' && node.data.expanded !== true ? PERCH_ROOM : 0;
  return { x, y: y - perch, width: node.width!, height: node.height! + perch };
}

describe('displaced', () => {
  const s = (id: string) => tileNodeId('shell', id);

  it('is the same nodes when nothing is expanded', () => {
    const nodes = withTiles([], [], [shell('a', null, at(0, 0))], []);
    expect(displaced(nodes, [])).toBe(nodes);
  });

  it('moves loose neighbours on every side clear of an expanded tile, and changes none of the nodes it was given', () => {
    const middle = { x: 1000, y: 1000 };
    const shells = [
      shell('middle', null, at(middle.x, middle.y)),
      shell('right', null, at(middle.x + AGENT_TILE_SIZE.width + TILE_GAP, middle.y)),
      shell('left', null, at(middle.x - AGENT_TILE_SIZE.width - TILE_GAP, middle.y)),
      shell('below', null, at(middle.x, middle.y + AGENT_TILE_SIZE.height + PERCH_ROOM + TILE_GAP)),
      shell('far', null, at(5000, 5000)),
    ];
    const expanded = expandTile([], s('middle'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const before = structuredClone(nodes);
    const shown = displaced(nodes, expanded);

    expect(nodes).toEqual(before);
    const open = boardRect(shown, shown.find((node) => node.id === s('middle'))!);
    expect(open).toEqual({ ...middle, ...EXPANDED_SIZE });
    for (const id of ['right', 'left', 'below']) {
      const rect = boardRect(shown, shown.find((node) => node.id === s(id))!);
      const clear = rect.x >= open.x + open.width || rect.x + rect.width <= open.x || rect.y >= open.y + open.height || rect.y + rect.height <= open.y;
      expect(clear, id).toBe(true);
    }
    // The one on the left was already clear of it.
    expect(shown.find((node) => node.id === s('left'))).toBe(nodes.find((node) => node.id === s('left')));
    expect(shown.find((node) => node.id === s('far'))).toBe(nodes.find((node) => node.id === s('far')));
  });

  it("rearranges a zone's own tiles within it, growing it only when they don't fit, and pushes other zones clear", () => {
    const zones = [zone('z', 0, 0, 1200, 400), zone('next', 1240, 0)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = [
      shell('a', 'z', at(first.x, first.y)),
      shell('b', 'z', at(first.x + AGENT_TILE_SIZE.width + TILE_GAP, first.y)),
      shell('c', 'z', at(first.x + 2 * (AGENT_TILE_SIZE.width + TILE_GAP), first.y)),
    ];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);

    const open = boardRect(shown, shown.find((node) => node.id === s('a'))!);
    const grown = shown.find((node) => node.id === 'z')!;
    for (const id of ['b', 'c']) {
      const node = shown.find((known) => known.id === s(id))!;
      expect(node.parentId).toBe('z');
      const rect = boardRect(shown, node);
      expect(rect.x + rect.width + ZONE_PADDING, `${id} inside its zone`).toBeLessThanOrEqual(grown.width! + 1e-6);
      const clear = rect.x >= open.x + open.width || rect.x + rect.width <= open.x || rect.y >= open.y + open.height || rect.y + rect.height <= open.y;
      expect(clear, id).toBe(true);
    }
    // The next zone is clear of the expanded tile and of its grown zone.
    const next = boardRect(shown, shown.find((node) => node.id === 'next')!);
    for (const rect of [open, boardRect(shown, grown)]) {
      const clear = next.x >= rect.x + rect.width || next.x + next.width <= rect.x || next.y >= rect.y + rect.height || next.y + next.height <= rect.y;
      expect(clear).toBe(true);
    }
  });

  it('grows a zone to hold a lone expanded tile in it, and nothing else changes', () => {
    const zones = [zone('z', 0, 0, 720, 480)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const expanded = expandTile([], s('a'));
    const shown = displaced(withTiles(zones, [], [shell('a', 'z', at(first.x, first.y))], [], new Map(), expanded), expanded);
    const grown = shown.find((node) => node.id === 'z') as ZoneNodeType;
    expect({ width: grown.width, height: grown.height }).toEqual({
      width: first.x + EXPANDED_SIZE.width + ZONE_PADDING,
      height: first.y + EXPANDED_SIZE.height + TILE_GAP + ZONE_PADDING,
    });
    expect(grown.data.grown).toBe(true);
    expect(grown.position).toEqual({ x: 0, y: 0 });
  });

  it("holds the expanded tile and every one of the zone's tiles in the grown zone", () => {
    const zones = [zone('z', 100, 100, 720, 480)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const step = AGENT_TILE_SIZE.width + TILE_GAP;
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'z', at(first.x + step, first.y)), shell('c', 'z', at(first.x, first.y + 200))];
    const expanded = expandTile([], s('a'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const holder = boardRect(shown, shown.find((node) => node.id === 'z')!);
    for (const id of ['a', 'b', 'c']) {
      const rect = boardRect(shown, shown.find((node) => node.id === s(id))!);
      expect(rect.x + rect.width + ZONE_PADDING, id).toBeLessThanOrEqual(holder.x + holder.width + 1e-6);
      expect(rect.y + rect.height + ZONE_PADDING, id).toBeLessThanOrEqual(holder.y + holder.height + 1e-6);
    }
  });

  it("pushes a zone's 3×3 grid as blocks when the middle tile expands: the rows right of it right, the rows below it down", () => {
    const zones = [zone('z', 0, 0, 1400, 1200)];
    const step = { x: AGENT_TILE_SIZE.width + TILE_GAP, y: PERCH_ROOM + AGENT_TILE_SIZE.height + TILE_GAP };
    const origin = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const cells = ['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3'];
    const place = (cell: string) => ({ x: origin.x + 'ABC'.indexOf(cell[0]!) * step.x, y: origin.y + (Number(cell[1]) - 1) * step.y });
    const shells = cells.map((cell) => shell(cell, 'z', at(place(cell).x, place(cell).y)));
    const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);

    const grew = { x: 640 - AGENT_TILE_SIZE.width, y: 380 - AGENT_TILE_SIZE.height };
    const expectedAt = (cell: string) => {
      const { x, y } = place(cell);
      return { x: cell === 'C1' || cell === 'C2' ? x + grew.x : x, y: cell[1] === '3' ? y + grew.y : y };
    };
    for (const cell of cells) expect(shown.find((node) => node.id === s(cell))!.position, cell).toEqual(expectedAt(cell));
    // The zone had room for them, so it keeps its size, and collapsing puts everything back: nothing was saved.
    const holder = shown.find((node) => node.id === 'z')!;
    expect({ width: holder.width, height: holder.height }).toEqual({ width: 1400, height: 1200 });
    expect(displaced(nodes, []).map((node) => node.position)).toEqual(nodes.map((node) => node.position));

    // In a zone too tight for the blocks, what they would push past its edges goes into its empty space instead: it
    // grows no more than the blocks would have grown it, and less one way, with nothing crowded.
    const tight = withTiles([zone('z', 0, 0, 900, 700)], [], shells, [], new Map(), expanded);
    const packed = displaced(tight, expanded);
    const blocks = { width: place('C1').x + grew.x + AGENT_TILE_SIZE.width + ZONE_PADDING, height: place('A3').y + grew.y + AGENT_TILE_SIZE.height + TILE_GAP + ZONE_PADDING };
    const z = packed.find((node) => node.id === 'z')!;
    expect(z.width!).toBeLessThanOrEqual(blocks.width);
    expect(z.height!).toBeLessThanOrEqual(blocks.height);
    expect(z.width! * z.height!).toBeLessThan(blocks.width * blocks.height);
    const rects = cells.map((cell) => boardRect(packed, packed.find((node) => node.id === s(cell))!));
    for (const [i, a] of rects.entries()) {
      expect(a.x + a.width + ZONE_PADDING, cells[i]).toBeLessThanOrEqual(z.width! + 1e-6);
      for (const [j, b] of rects.entries()) if (j > i) expect(crowded(a, b), `${cells[i]} on ${cells[j]}`).toBe(false);
    }
  });

  it('moves a block it pushed onto a tile that stayed clear of it: the pushed tile gives way', () => {
    // A sparse layout found by search: pushing t0's neighbours as blocks lands one on another that stayed; without the
    // give-way step two end up crowded.
    const places = { t0: at(136, 270), t1: at(408, 270), t2: at(408, 90), t3: at(952, 270) };
    const expanded = resizeExpanded(expandTile([], s('t0')), s('t0'), { width: 640, height: 380 });
    const nodes = withTiles([], [], Object.entries(places).map(([id, place]) => shell(id, null, place)), [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    const rects = Object.keys(places).map((id) => boardRect(shown, shown.find((node) => node.id === s(id))!));
    for (const [i, a] of rects.entries()) for (const [j, b] of rects.entries()) if (j > i) expect(crowded(a, b), `t${i} on t${j}`).toBe(false);
  });

  describe.each(['in a zone', 'loose on the board'] as const)('in a 3×3 grid %s', (where) => {
    const loose = where !== 'in a zone';
    const parent = loose ? null : 'z';
    // Roomy enough to hold the blocks pushed, so they stay whole (a tighter zone fills its empty space first).
    const zoneList = () => (loose ? [] : [zone('z', 0, 0, 1800, 1200)]);
    const step = { x: AGENT_TILE_SIZE.width + TILE_GAP, y: PERCH_ROOM + AGENT_TILE_SIZE.height + TILE_GAP };
    const origin = loose ? { x: 1000, y: 1000 + PERCH_ROOM } : { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const cells = ['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3'];
    const grid = (jitter: Record<string, number> = {}) =>
      cells.map((cell) => shell(cell, parent, at(origin.x + 'ABC'.indexOf(cell[0]!) * step.x, origin.y + (Number(cell[1]) - 1) * step.y - (jitter[cell] ?? 0))));
    const shifts = (shown: BoardNode[], nodes: BoardNode[]) =>
      Object.fromEntries(
        cells.map((cell) => {
          const was = nodes.find((node) => node.id === s(cell))!.position;
          const now = shown.find((node) => node.id === s(cell))!.position;
          return [cell, { dx: now.x - was.x, dy: now.y - was.y }];
        }),
      );
    const s = (id: string) => tileNodeId('shell', id);
    const place = (cell: string) => ({ x: origin.x + 'ABC'.indexOf(cell[0]!) * step.x, y: origin.y + (Number(cell[1]) - 1) * step.y });

    it('moves a row placed a little high as a whole row, C3 included, and none of it sideways', () => {
      const zones = zoneList();
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
      const nodes = withTiles(zones, [], grid({ A3: 20, B3: 0, C3: 40 }), [], new Map(), expanded);
      const moved = shifts(displaced(nodes, expanded), nodes);
      expect(new Set(['A3', 'B3', 'C3'].map((cell) => moved[cell]!.dy)).size).toBe(1);
      for (const cell of ['A3', 'B3', 'C3']) expect(moved[cell]!.dx, cell).toBe(0);
      expect(moved.A3!.dy).toBeGreaterThan(0);
    });

    it('pushes column C once, not twice, with B2 and B3 both expanded', () => {
      const zones = zoneList();
      const expanded = ['B2', 'B3'].reduce((open, cell) => resizeExpanded(expandTile(open, s(cell)), s(cell), { width: 640, height: 360 }), [] as ReturnType<typeof expandTile>);
      const nodes = withTiles(zones, [], grid(), [], new Map(), expanded);
      const moved = shifts(displaced(nodes, expanded), nodes);
      expect([moved.C1!.dx, moved.C2!.dx, moved.C3!.dx]).toEqual([384, 384, 384]);
    });

    it('moves a tall tile beside the expanded one right, not down, and its row below only as far as it needs', () => {
      const zones = zoneList();
      const sizes = { [s('A2')]: { width: 256, height: 300 }, [s('C2')]: { width: 256, height: 300 } };
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
      const nodes = withTiles(zones, [], grid(), [], new Map(), expanded, sizes);
      const moved = shifts(displaced(nodes, expanded, new Map(), new Map(), [], sizes), nodes);
      expect(moved.A2).toEqual({ dx: 0, dy: 0 });
      expect(moved.C2).toEqual({ dx: 384, dy: 0 });
      expect(moved.C1).toEqual({ dx: 384, dy: 0 });
      expect(new Set(['A3', 'B3', 'C3'].map((cell) => moved[cell]!.dy)).size).toBe(1);
    });

    it('keeps column C whole with A2 and B2 expanded side by side', () => {
      const zones = zoneList();
      const expanded = ['A2', 'B2'].reduce((open, cell) => resizeExpanded(expandTile(open, s(cell)), s(cell), { width: 640, height: 380 }), [] as ReturnType<typeof expandTile>);
      const nodes = withTiles(zones, [], grid(), [], new Map(), expanded);
      const shown = displaced(nodes, expanded);
      const moved = shifts(shown, nodes);
      expect(moved.C1!.dx).toBe(moved.C2!.dx);
      expect(moved.C1!.dy).toBe(0);
      expect(moved.C2!.dy).toBe(0);
      const rects = cells.map((cell) => boardRect(shown, shown.find((node) => node.id === s(cell))!));
      for (const [i, a] of rects.entries()) for (const [j, b] of rects.entries()) if (j > i) expect(crowded(a, b), `${cells[i]} on ${cells[j]}`).toBe(false);
    });

    it('grows a tile from the size it was resized to while compact', () => {
      const zones = zoneList();
      // B2 is 256 × 300 compact, so a tile beside its lower half is in its row, and moves right.
      const sizes = { [s('B2')]: { width: 256, height: 300 } };
      const shells = grid().map((each) => (each.id === 'C2' ? { ...each, position: at(origin.x + 2 * step.x, origin.y + step.y + 100) } : each));
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 600 });
      const nodes = withTiles(zones, [], shells, [], new Map(), expanded, sizes);
      const moved = shifts(displaced(nodes, expanded, new Map(), new Map(), [], sizes), nodes);
      expect(moved.C2!.dx).toBeGreaterThan(0);
      expect(moved.C2!.dy).toBe(0);
    });
    it.runIf(loose)('keeps two grids far apart from pushing each other', () => {
      const other = (cell: string) => shell(`q${cell}`, parent, at(origin.x + 4000 + 'ABC'.indexOf(cell[0]!) * step.x, origin.y + (Number(cell[1]) - 1) * step.y));
      const q = (cell: string) => s(`q${cell}`);
      const expanded = ['B2', 'qB2'].reduce((open, cell) => resizeExpanded(expandTile(open, s(cell)), s(cell), { width: 640, height: 380 }), [] as ReturnType<typeof expandTile>);
      const nodes = withTiles(zoneList(), [], [...grid(), ...cells.map(other)], [], new Map(), expanded);
      const shown = displaced(nodes, expanded);
      const moved = (id: string) => {
        const was = nodes.find((node) => node.id === id)!.position;
        const now = shown.find((node) => node.id === id)!.position;
        return { dx: now.x - was.x, dy: now.y - was.y };
      };
      // Each grid moves the same: the second is the first, 4000 px along.
      for (const cell of cells) expect(moved(q(cell)), cell).toEqual(moved(s(cell)));
    });

    it.runIf(loose)('pushes the plain B2 layout: column C right, row 3 down, the rest where they were', () => {
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
      const nodes = withTiles([], [], grid(), [], new Map(), expanded);
      const moved = shifts(displaced(nodes, expanded), nodes);
      const grew = { x: 640 - AGENT_TILE_SIZE.width, y: 380 - AGENT_TILE_SIZE.height };
      for (const cell of cells) expect(moved[cell], cell).toEqual({ dx: cell === 'C1' || cell === 'C2' ? grew.x : 0, dy: cell[1] === '3' ? grew.y : 0 });
    });

    it.runIf(loose)('leaves a stray tile far from the grid alone', () => {
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
      const nodes = withTiles([], [], [...grid(), shell('far', null, at(origin.x + 2 * step.x + 900, origin.y + step.y))], [], new Map(), expanded);
      const shown = displaced(nodes, expanded);
      expect(shown.find((node) => node.id === s('far'))).toBe(nodes.find((node) => node.id === s('far')));
      expect(shown.find((node) => node.id === s('C2'))!.position.x).toBeGreaterThan(place('C2').x);
    });

    it.runIf(loose)('does not push a note or a zone near the grid with its rows: only tiles form the grid', () => {
      const expanded = resizeExpanded(expandTile([], s('B2')), s('B2'), { width: 640, height: 380 });
      // Beside A3, within a tile gap or two: in row 3's block, it would go down with it.
      const left = { x: origin.x - TILE_GAP - 200, y: origin.y + 2 * step.y };
      const note = { id: 'note', kind: 'sticky', zoneId: null, ...left, width: 200, height: 200, z: 0, rotation: 0, data: {}, createdAt: '', updatedAt: '' } as BoardItem;
      const beside = zone('beside', left.x, left.y + 300, 200, 200);
      const nodes = withTiles([itemNode(note), beside], [], grid(), [], new Map(), expanded);
      const shown = displaced(nodes, expanded);
      expect(shown.find((node) => node.id === itemNode(note).id)).toBe(nodes.find((node) => node.id === itemNode(note).id));
      expect(shown.find((node) => node.id === 'beside')).toBe(nodes.find((node) => node.id === 'beside'));
    });
  });

  it('keeps a tile pinned expanded where it is, loose or in a zone, and moves the other expanded tile round it', () => {
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const zones = [zone('z', 0, 0, 1600, 900)];
    // Two expanded tiles over each other, on the board and in a zone: the first in reading order would stay.
    const shells = [
      shell('a', null, at(5000, 0)),
      shell('b', null, at(5300, 0)),
      shell('c', 'z', at(first.x, first.y)),
      shell('d', 'z', at(first.x + 300, first.y)),
    ];
    const expanded = ['a', 'b', 'c', 'd'].reduce((open, id) => expandTile(open, s(id)), [] as ReturnType<typeof expandTile>);
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const where = (shown: BoardNode[], id: string) => shown.find((node) => node.id === s(id))!.position;

    const unpinned = displaced(nodes, expanded);
    expect(where(unpinned, 'a')).toEqual({ x: 5000, y: 0 });
    expect(where(unpinned, 'c')).toEqual(first);
    const shown = displaced(nodes, expanded, new Map(), new Map(), [], {}, new Set([s('b'), s('d')]));
    expect(where(shown, 'b')).toEqual({ x: 5300, y: 0 });
    expect(where(shown, 'd')).toEqual({ x: first.x + 300, y: first.y });
    expect(where(shown, 'a')).not.toEqual({ x: 5000, y: 0 });
    expect(where(shown, 'c')).not.toEqual(first);
    // The zone it is in stays where it is too.
    expect(shown.find((node) => node.id === 'z')!.position).toEqual({ x: 0, y: 0 });
    const rect = (id: string) => boardRect(shown, shown.find((node) => node.id === s(id))!);
    expect(crowded(rect('a'), rect('b'))).toBe(false);
    expect(crowded(rect('c'), rect('d'))).toBe(false);
  });

  it('rearranges first: a zone with room for its tiles beside the expanded one does not grow', () => {
    const zones = [zone('z', 0, 0, 1600, 900)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'z', at(first.x + AGENT_TILE_SIZE.width + TILE_GAP, first.y))];
    const expanded = expandTile([], s('a'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const z = shown.find((node) => node.id === 'z') as ZoneNodeType;
    expect({ width: z.width, height: z.height, grown: z.data.grown }).toEqual({ width: 1600, height: 900, grown: undefined });
    expect(shown.find((node) => node.id === s('b'))!.position).not.toEqual({ x: first.x + AGENT_TILE_SIZE.width + TILE_GAP, y: first.y });
  });

  it('grows a zone with a tile expanded and resized mid-drag, live', () => {
    const zones = [zone('z', 0, 0, 1600, 900)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const expanded = expandTile([], s('a'));
    const nodes = withTiles(zones, [], [shell('a', 'z', at(first.x, first.y))], [], new Map(), expanded).map((node) =>
      node.id === s('a') ? { ...node, resizing: true, width: 2000, height: 1000 } : node,
    );
    const z = displaced(nodes, expanded).find((node) => node.id === 'z')!;
    expect({ width: z.width, height: z.height }).toEqual({ width: first.x + 2000 + ZONE_PADDING, height: first.y + 1000 + TILE_GAP + ZONE_PADDING });
  });

  it('marks a zone it grows, and no other', () => {
    const zones = [zone('z', 0, 0, 720, 480), zone('far', 5000, 0)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'z', at(first.x + AGENT_TILE_SIZE.width + TILE_GAP, first.y))];
    const expanded = expandTile([], s('a'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const grown = shown.find((node) => node.id === 'z') as ZoneNodeType;
    expect(grown.height).toBeGreaterThan(480);
    expect(grown.data.grown).toBe(true);
    expect((shown.find((node) => node.id === 'far') as ZoneNodeType).data.grown).toBeUndefined();
  });

  it("moves a zone's notes and cards clear of an expanded tile in it, as its tiles", () => {
    const item = (id: string, x: number, y: number): BoardItem =>
      ({ id, kind: 'sticky', zoneId: 'z', x, y, width: 200, height: 200, z: 0, rotation: 0, data: {}, createdAt: '', updatedAt: '' }) as BoardItem;
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const expanded = expandTile([], s('a'));
    const nodes = withTiles(
      [zone('z', 0, 0, 1600, 900), itemNode(item('beside', 400, 100)), itemNode(item('below', 40, 500))],
      [],
      [shell('a', 'z', at(first.x, first.y))],
      [],
      new Map(),
      expanded,
    );
    const shown = displaced(nodes, expanded);
    const open = boardRect(shown, shown.find((node) => node.id === s('a'))!);
    for (const id of ['item:beside', 'item:below']) {
      const node = shown.find((known) => known.id === id)!;
      expect(node.parentId).toBe('z');
      const rect = boardRect(shown, node);
      const clear = rect.x >= open.x + open.width || rect.x + rect.width <= open.x || rect.y >= open.y + open.height || rect.y + rect.height <= open.y;
      expect(clear, id).toBe(true);
      expect(rect.x).toBeGreaterThanOrEqual(ZONE_PADDING);
    }
  });

  it("moves nothing in a zone's top row and covers nothing in it, its clocks, queues and to-do lists fixed where they are", () => {
    const item = (id: string, kind: BoardItem['kind'], x: number, y: number, data = {}): BoardItem =>
      ({ id, kind, zoneId: 'z', x, y, width: 256, height: 76, z: 0, rotation: 0, data, createdAt: '', updatedAt: '' }) as BoardItem;
    // A tile put by hand just under the row, and a clock beside it where it would grow, so it would cover the clock.
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + 76 + 10 + PERCH_ROOM };
    const row = [item('clock', 'clock', ZONE_PADDING, ZONE_PADDING), item('queue', 'queue', 300, ZONE_PADDING), item('todo', 'todo', 600, ZONE_PADDING)];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([zone('z', 0, 0, 1600, 900), ...row.map(itemNode)], [], [shell('a', 'z', at(first.x, first.y))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    const open = boardRect(shown, shown.find((node) => node.id === s('a'))!);
    const perched = { ...open, y: open.y - PERCH_ROOM, height: open.height + PERCH_ROOM };
    for (const { id } of row) {
      const node = shown.find((known) => known.id === `item:${id}`)!;
      expect(node.position, id).toEqual(nodes.find((known) => known.id === `item:${id}`)!.position);
      expect(crowded(boardRect(shown, node), perched), `${id} under the expanded tile`).toBe(false);
    }
  });

  it("covers no row item beside a tile at the row's height as the tile grows across it", () => {
    const item = (id: string, x: number): BoardItem =>
      ({ id, kind: 'clock', zoneId: 'z', x, y: ZONE_PADDING, width: 256, height: 76, z: 0, rotation: 0, data: {}, createdAt: '', updatedAt: '' }) as BoardItem;
    // The tile put by hand level with the row, the clocks right of it where it grows.
    const row = [item('near', ZONE_PADDING + 256 + 40), item('far', ZONE_PADDING + 2 * (256 + 40))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([zone('z', 0, 0, 1600, 900), ...row.map(itemNode)], [], [shell('a', 'z', at(ZONE_PADDING, ZONE_PADDING + PERCH_ROOM))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    const open = boardRect(shown, shown.find((node) => node.id === s('a'))!);
    for (const { id } of row) {
      const node = shown.find((known) => known.id === `item:${id}`)!;
      expect(node.position, id).toEqual({ x: row.find((each) => each.id === id)!.x, y: ZONE_PADDING });
      expect(crowded(boardRect(shown, node), open), `${id} under the expanded tile`).toBe(false);
    }
  });

  it("keeps the tiles it pushes aside under a zone's top row, never in the room beside the row", () => {
    const item = (id: string, kind: BoardItem['kind'], x: number, y: number, width: number, height: number): BoardItem =>
      ({ id, kind, zoneId: 'z', x, y, width, height, z: 0, rotation: 0, data: {}, createdAt: '', updatedAt: '' }) as BoardItem;
    // A row wrapped onto two lines: a clock and a tall queue, then a to-do list; room to the queue's right.
    const row = [item('clock', 'clock', ZONE_PADDING, ZONE_PADDING, 256, 76), item('queue', 'queue', ZONE_PADDING + 256 + TILE_GAP, ZONE_PADDING, 330, 240), item('todo', 'todo', ZONE_PADDING, ZONE_PADDING + 240 + TILE_GAP, 300, 196)];
    const rowBottom = Math.max(...row.map(({ y, height }) => y + height));
    const top = rowBottom + PERCH_ROOM + TILE_GAP;
    // Two tiles in a column under it, in a zone just big enough to hold them.
    const width = 2 * ZONE_PADDING + 256 + TILE_GAP + 330 + 400;
    const height = top + 2 * (AGENT_TILE_SIZE.height + PERCH_ROOM + TILE_GAP) + ZONE_PADDING;
    const expanded = expandTile([], s('a'));
    const nodes = withTiles(
      [zone('z', 0, 0, width, height), ...row.map(itemNode)],
      [],
      [shell('a', 'z', at(ZONE_PADDING, top)), shell('b', 'z', at(ZONE_PADDING, top + AGENT_TILE_SIZE.height + PERCH_ROOM + TILE_GAP))],
      [],
      new Map(),
      expanded,
    );
    const shown = displaced(nodes, expanded);
    const pushed = shown.find((node) => node.id === s('b'))!;
    expect(pushed.position).not.toEqual(nodes.find((node) => node.id === s('b'))!.position);
    expect(pushed.position.y, 'pushed tile under the row').toBeGreaterThanOrEqual(top);
  });

  it("moves a note in an expanded tile's way to a spot under the zone's top row, never into the room beside the row", () => {
    const item = (id: string, kind: BoardItem['kind'], x: number, y: number, width: number, height: number, data = {}): BoardItem =>
      ({ id, kind, zoneId: 'z', x, y, width, height, z: 0, rotation: 0, data, createdAt: '', updatedAt: '' }) as BoardItem;
    const row = [item('clock', 'clock', ZONE_PADDING, ZONE_PADDING, 256, 76), item('queue', 'queue', ZONE_PADDING + 256 + TILE_GAP, ZONE_PADDING, 330, 240), item('todo', 'todo', ZONE_PADDING, ZONE_PADDING + 240 + TILE_GAP, 300, 196)];
    const top = Math.max(...row.map(({ y, height }) => y + height)) + PERCH_ROOM + TILE_GAP;
    // A note just right of the tile, where it grows: the nearest clear spot is beside the row, up and to the right.
    const note = item('note', 'sticky', ZONE_PADDING + AGENT_TILE_SIZE.width + TILE_GAP, top, 180, 136, { text: 'Found it', color: '#fff3a3' });
    const width = 2 * ZONE_PADDING + 256 + TILE_GAP + 330 + 400;
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([zone('z', 0, 0, width, top + 400), ...[...row, note].map(itemNode)], [], [shell('a', 'z', at(ZONE_PADDING, top))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    const moved = shown.find((node) => node.id === 'item:note')!;
    expect(moved.position).not.toEqual({ x: note.x, y: note.y });
    // A note has no character above it: it may come up to the row's gap, where a tile's character would perch.
    expect(moved.position.y, 'note under the row').toBeGreaterThanOrEqual(top - PERCH_ROOM);
  });

  it("moves a clock its zone places in the sidebar clear of an expanded tile, as it is not in the row", () => {
    const clock = { id: 'side', kind: 'clock', zoneId: 'z', x: 400, y: 100, width: 256, height: 76, z: 0, rotation: 0, data: {}, createdAt: '', updatedAt: '' } as unknown as BoardItem;
    const expanded = expandTile([], s('a'));
    const sidebar = zoneNode({ ...zone('z', 0, 0, 1600, 900).data.zone, placements: { clocks: 'sidebar' } });
    const nodes = withTiles([sidebar, itemNode(clock)], [], [shell('a', 'z', at(ZONE_PADDING, ZONE_PADDING + PERCH_ROOM))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(shown.find((node) => node.id === 'item:side')!.position).not.toEqual({ x: 400, y: 100 });
  });

  it("moves a clock the user dragged out of the row clear of an expanded tile, as any free item", () => {
    const dragged = { id: 'dragged', kind: 'clock', zoneId: 'z', x: 400, y: 100, width: 256, height: 76, z: 0, rotation: 0, data: { placedByHand: true }, createdAt: '', updatedAt: '' } as unknown as BoardItem;
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([zone('z', 0, 0, 1600, 900), itemNode(dragged)], [], [shell('a', 'z', at(first.x, first.y))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(shown.find((node) => node.id === 'item:dragged')!.position).not.toEqual({ x: 400, y: 100 });
  });

  it("moves a rotated note clear by the box round it, not its straight one", () => {
    const middle = { x: 1000, y: 1000 };
    // Straight, it would be clear of the expanded tile by more than the gap; turned 45°, its corners reach under it.
    const note = {
      id: 'tilted', kind: 'sticky', zoneId: null, huddle: null, boardId: 'brd_test', x: middle.x + EXPANDED_SIZE.width + 30, y: middle.y, width: 200, height: 200, z: 0,
      rotation: 45, data: {}, createdAt: '', updatedAt: '',
    } satisfies BoardItem;
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([itemNode(note)], [], [shell('a', null, at(middle.x, middle.y))], [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    const open = boardRect(shown, shown.find((node) => node.id === s('a'))!);
    const moved = shown.find((node) => node.id === 'item:tilted')!;
    const bounds = rotatedBounds({ ...moved.position, width: 200, height: 200 }, 45);
    expect(bounds.x).toBeGreaterThanOrEqual(open.x + open.width + TILE_GAP - 1e-6);
  });

  it('reflows live from the size React Flow gives an expanded tile as it is resized', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(2000, 0))];
    const expanded = expandTile([], s('a'));
    // Mid-resize, well past the neighbour: it moves out of the way at once, not when the resize ends.
    const nodes = withTiles([], [], shells, [], new Map(), expanded).map((node) =>
      node.id === s('a') ? { ...node, resizing: true, width: 2400 } : node,
    );
    const shown = displaced(nodes, expanded);
    const rect = boardRect(shown, shown.find((node) => node.id === s('b'))!);
    expect(crowded(rect, { x: 0, y: 0, width: 2400, height: EXPANDED_SIZE.height })).toBe(false);
  });

  it('leaves what is being dragged where it is', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(AGENT_TILE_SIZE.width + TILE_GAP, 0))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded).map((node) => (node.id === s('b') ? { ...node, dragging: true } : node));
    expect(displaced(nodes, expanded)).toBe(nodes);
  });
});

describe('apart', () => {
  it('leaves rects that are already clear of each other where they are', () => {
    expect(apart([tile('a', 0, 0, 400, 300), tile('b', 600, 0, 400, 300)]).size).toBe(0);
  });

  it('keeps the first in reading order where it is and moves a later one to the clear spot nearest where it was', () => {
    const moves = apart([tile('b', 200, 100, 400, 300), tile('a', 0, 0, 400, 300)]);
    expect(moves.has('a')).toBe(false);
    expect(moves.get('b')).toEqual({ x: 400 + TILE_GAP, y: 100 });
  });

  it('puts the anchored ones first, whatever their place in reading order', () => {
    const moves = apart([tile('a', 0, 0, 400, 300), tile('b', 100, 200, 400, 300)], undefined, new Set(['b']));
    expect(moves.has('b')).toBe(false);
    expect(moves.get('a')).toEqual({ x: 0, y: 200 - TILE_GAP - 300 });
  });

  it('keeps the moves inside the hard bounds', () => {
    const moves = apart([tile('a', 20, 20, 400, 300), tile('b', 30, 30, 400, 300)], { left: 20, top: 20, right: 900, bottom: 400 });
    const b = moves.get('b')!;
    expect(b.x).toBeGreaterThanOrEqual(20);
    expect(b.y).toBeGreaterThanOrEqual(20);
  });

  it('is deterministic, and nothing crowds anything, over many random boards', () => {
    let seed = 3;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 200; run++) {
      const rects = Array.from({ length: 2 + Math.floor(random() * 4) }, (_, index) =>
        tile(`e${index}`, Math.round(random() * 1500), Math.round(random() * 1000), 640 + Math.round(random() * 600), 360 + Math.round(random() * 300)),
      );
      const bounds = random() < 0.5 ? undefined : { left: 0, top: 0, right: 1600, bottom: 1200 };
      const moves = apart(rects, bounds);
      expect(apart(rects.toReversed(), bounds)).toEqual(moves);
      const placed = rects.map(({ id, rect }) => ({ ...rect, ...moves.get(id) }));
      for (const [index, rect] of placed.entries()) {
        for (const other of placed.slice(index + 1)) expect(crowded(rect, other)).toBe(false);
      }
    }
  });
});

describe('displaced, with a zone folded', () => {
  const s = (id: string) => tileNodeId('shell', id);
  const folded = (id: string, x: number, y: number, width = 800, height = 300): ZoneNodeType => {
    const node = zone(id, x, y, width, height);
    return { ...node, data: { zone: { ...node.data.zone, folded: true } } };
  };

  it('keeps a folded zone clear of an expanded tile by its chip, not by the size it opens to', () => {
    // The expanded tile is below the chip, but inside where the zone would open.
    const zones = [folded('chip', 0, 0)];
    const shells = [shell('open', null, at(40, FOLDED_ZONE_SIZE.height + 80))];
    const expanded = expandTile([], s('open'));
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(shown.find((node) => node.id === 'chip')).toBe(nodes.find((node) => node.id === 'chip'));
  });

  it("doesn't push a neighbour off a folded zone by the expanded tile hidden in it", () => {
    // Expanded before its zone folded: it stays expanded, out of sight, and the chip beside it is where it was dropped.
    const zones = [folded('a', 0, 0), folded('b', FOLDED_ZONE_SIZE.width + 20, 0)];
    const shells = [shell('in-a', 'a', at(ZONE_PADDING, ZONE_PADDING + PERCH_ROOM))];
    const expanded = expandTile([], s('in-a'));
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    for (const id of ['a', 'b']) expect(shown.find((node) => node.id === id), id).toBe(nodes.find((node) => node.id === id));
  });
});

describe('displaced, with several tiles expanded', () => {
  const s = (id: string) => tileNodeId('shell', id);
  const step = AGENT_TILE_SIZE.width + TILE_GAP;
  /** Each expanded or compact tile's rect on the board, as drawn. */
  const drawn = (shown: BoardNode[], ids: readonly string[]) => ids.map((id) => boardRect(shown, shown.find((node) => node.id === s(id))!));
  /** No two of `rects` crowd each other. */
  const expectApart = (rects: readonly Rect[]) => {
    for (const [index, rect] of rects.entries()) {
      for (const [offset, other] of rects.slice(index + 1).entries()) expect(crowded(rect, other), `${index} and ${index + 1 + offset}`).toBe(false);
    }
  };

  it('keeps two expanded loose tiles clear of each other, and of the tiles round them', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(step, 0)), shell('c', null, at(2 * step, 0)), shell('d', null, at(0, 400))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const shown = displaced(withTiles([], [], shells, [], new Map(), expanded), expanded);
    expectApart(drawn(shown, ['a', 'b', 'c', 'd']));
    // The first in reading order stays where it is.
    expect(shown.find((node) => node.id === s('a'))!.position).toEqual({ x: 0, y: 0 });
  });

  it('lays them out the same whichever is in front: bringing one forward moves nothing', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(step, 0)), shell('c', null, at(0, 300))];
    const expanded = expandTile(expandTile(expandTile([], s('a')), s('b')), s('c'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const places = (order: typeof expanded) => displaced(nodes, order).map((node) => [node.id, node.position]);
    expect(places(expanded.toReversed())).toEqual(places(expanded));
    expect(places(bringToFront(expanded, s('a')))).toEqual(places(expanded));
  });

  it('keeps two expanded tiles in a zone clear of each other and of its other tiles, the zone grown to hold them all', () => {
    const zones = [zone('z', 0, 0, 1200, 400), zone('next', 1240, 0)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = ['a', 'b', 'c', 'd'].map((id, index) => shell(id, 'z', at(first.x + index * step, first.y)));
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const rects = drawn(shown, ['a', 'b', 'c', 'd']);
    expectApart(rects);
    const holder = boardRect(shown, shown.find((node) => node.id === 'z')!);
    for (const rect of rects) {
      expect(rect.x).toBeGreaterThanOrEqual(holder.x + ZONE_PADDING);
      expect(rect.y).toBeGreaterThanOrEqual(holder.y + ZONE_PADDING);
      expect(rect.x + rect.width + ZONE_PADDING).toBeLessThanOrEqual(holder.x + holder.width + 1e-6);
      expect(rect.y + rect.height + ZONE_PADDING).toBeLessThanOrEqual(holder.y + holder.height + 1e-6);
    }
    expect(crowded(holder, boardRect(shown, shown.find((node) => node.id === 'next')!))).toBe(false);
  });

  it('keeps two zones, each grown round an expanded tile, clear of each other', () => {
    const zones = [zone('z', 0, 0, 720, 480), zone('y', 760, 0, 720, 480)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'y', at(first.x, first.y))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const [z, y] = ['z', 'y'].map((id) => boardRect(shown, shown.find((node) => node.id === id)!));
    expect(crowded(z!, y!)).toBe(false);
    expectApart(drawn(shown, ['a', 'b']));
    // The one first in reading order stays.
    expect(z!.x).toBe(0);
  });

  it('keeps a loose expanded tile and a zone grown round another clear of each other', () => {
    const zones = [zone('z', 0, 0, 720, 480)];
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', null, at(800, 100))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const shown = displaced(withTiles(zones, [], shells, [], new Map(), expanded), expanded);
    const [z] = ['z'].map((id) => boardRect(shown, shown.find((node) => node.id === id)!));
    expect(crowded(z!, drawn(shown, ['b'])[0]!)).toBe(false);
  });

  it('leaves a tile dragged onto an expanded one there, and the expanded one where it is', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    expect(displaced(nodes, expanded, new Map([[s('b'), s('a')]]))).toBe(nodes);
  });

  it('leaves a compact tile an expanded one was dragged onto under it', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    expect(displaced(nodes, expanded, new Map([[s('a'), s('b')]]))).toBe(nodes);
  });

  it('leaves a loose tile dropped onto an expanded one in a zone there, and the zone where it is', () => {
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const zones = [zone('z', 0, 0, 720, 480)];
    for (const open of [['a'], ['a', 'b']]) {
      const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', null, at(300, 200))];
      const expanded = open.reduce((tiles, id) => expandTile(tiles, s(id)), [] as ReturnType<typeof expandTile>);
      const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
      const shown = displaced(nodes, expanded, new Map([[s('b'), s('a')]]));
      expect(shown.find((node) => node.id === s('b'))!.position, open.join()).toEqual({ x: 300, y: 200 });
      expect(shown.find((node) => node.id === 'z')!.position, open.join()).toEqual({ x: 0, y: 0 });
    }
  });

  it('lets a dropped tile overlap only the tile it was dropped onto: another expanded tile still moves it clear', () => {
    // b was dropped onto a; c, expanded later beside b, is not a.
    const shells = [shell('a', null, at(-2000, 0)), shell('b', null, at(300, 200)), shell('c', null, at(0, 0))];
    const expanded = expandTile(expandTile([], s('a')), s('c'));
    const shown = displaced(withTiles([], [], shells, [], new Map(), expanded), expanded, new Map([[s('b'), s('a')]]));
    const [b, c] = drawn(shown, ['b', 'c']);
    expect(crowded(b!, c!)).toBe(false);
  });

  it('keeps a dropped expanded tile apart from every expanded tile but the one it was dropped onto', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200)), shell('c', null, at(600, 400))];
    const expanded = expandTile(expandTile(expandTile([], s('a')), s('b')), s('c'));
    const shown = displaced(withTiles([], [], shells, [], new Map(), expanded), expanded, new Map([[s('b'), s('a')]]));
    const [a, b, c] = drawn(shown, ['a', 'b', 'c']);
    expect(crowded(a!, b!)).toBe(true);
    expect(crowded(c!, a!) || crowded(c!, b!)).toBe(false);
  });

  it('leaves an expanded tile dragged onto another there, and the other where it is, while what else it covers moves', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200)), shell('c', null, at(300 + 900, 300))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded, new Map([[s('b'), s('a')]]));
    expect(shown.find((node) => node.id === s('a'))).toBe(nodes.find((node) => node.id === s('a')));
    expect(shown.find((node) => node.id === s('b'))).toBe(nodes.find((node) => node.id === s('b')));
    const [a, b, c] = drawn(shown, ['a', 'b', 'c']);
    expect(crowded(c!, a!) || crowded(c!, b!)).toBe(false);
  });

  it('moves no compact tile out of the way of an expanded one being dragged over it, so it can be dropped there', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded).map((node) => (node.id === s('a') ? { ...node, dragging: true } : node));
    expect(displaced(nodes, expanded)).toBe(nodes);
  });

  it('leaves an expanded tile being dragged over another where it is, and the other too, until it is dropped', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded).map((node) => (node.id === s('b') ? { ...node, dragging: true } : node));
    expect(displaced(nodes, expanded)).toBe(nodes);
  });

  it('leaves no tile under another, whatever is expanded, over many random boards, the same every time', () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 100; run++) {
      const ids: string[] = [];
      const shells: Shell[] = [];
      for (let row = 0; row < 5; row++) {
        for (let column = 0; column < 6; column++) {
          if (random() < 0.5) continue;
          const id = `t${row}-${column}`;
          ids.push(id);
          shells.push(shell(id, null, at(column * step, row * (AGENT_TILE_SIZE.height + PERCH_ROOM + TILE_GAP))));
        }
      }
      let expanded = expandTile([], s(ids[0] ?? 'none'));
      for (const id of ids) if (random() < 0.25) expanded = expandTile(expanded, s(id));
      const nodes = withTiles([], [], shells, [], new Map(), expanded);
      const shown = displaced(nodes, expanded);
      expectApart(drawn(shown, ids));
      expect(displaced(nodes, expanded.toReversed())).toEqual(shown);
    }
  });
});

describe('droppedOnto', () => {
  const s = (id: string) => tileNodeId('shell', id);

  it('is the tile a tile was dropped over, if one of the two is expanded', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200)), shell('c', null, at(2000, 0)), shell('d', null, at(2100, 50))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    expect(droppedOnto(nodes, s('b'), expanded)).toBe(s('a'));
    expect(droppedOnto(nodes, s('a'), expanded)).toBe(s('b'));
  });

  it('is the expanded one, then the one covered most, of several under it', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(100, 100)), shell('c', null, at(500, 100)), shell('d', null, at(700, 150))];
    const expanded = expandTile(expandTile([], s('a')), s('d'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    expect(droppedOnto(nodes, s('a'), expanded)).toBe(s('d'));
    // d now compact and moved off to cover least.
    const alone = expandTile([], s('a'));
    const moved = shells.map((known) => (known.id === 'd' ? { ...known, position: at(850, 150) } : known));
    expect(droppedOnto(withTiles([], [], moved, [], new Map(), alone), s('a'), alone)).toBe(s('b'));
  });

  it('is none for a tile dropped clear of every expanded tile, or over a compact one with nothing expanded', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(2000, 0)), shell('c', null, at(2100, 50))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    expect(droppedOnto(nodes, s('b'), expanded)).toBeUndefined();
    expect(droppedOnto(nodes, s('c'), expanded)).toBeUndefined();
  });

  it('reckons a tile in a zone where it is on the board', () => {
    const zones = [zone('z', 1000, 1000, 720, 480)];
    const shells = [shell('a', null, at(1100, 1100)), shell('b', 'z', at(ZONE_PADDING, ZONE_PADDING + PERCH_ROOM))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    expect(droppedOnto(nodes, s('b'), expanded)).toBe(s('a'));
  });
});

describe('displaced, as a drag or a resize begins', () => {
  const s = (id: string) => tileNodeId('shell', id);
  const places = (nodes: BoardNode[]) => Object.fromEntries(nodes.map((node) => [node.id, { ...node.position, width: node.width, height: node.height }]));
  /**
   * `nodes` with `id` dragged, as React Flow starts a drag: flagged, at where it is drawn in `shown`; or resized from its
   * bottom-right, flagged at its stored place (a resize from there sends no position).
   */
  const begin = (nodes: BoardNode[], shown: BoardNode[], id: string, change: 'dragging' | 'resizing') =>
    nodes.map((node) => (node.id !== id ? node : change === 'dragging' ? { ...node, dragging: true, position: shown.find((known) => known.id === id)!.position } : { ...node, resizing: true }));

  it('keeps a resized expanded tile, moved clear of another, where it is drawn, and the other too (review r1, 1)', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const rest = displaced(nodes, expanded);
    expect(rest.find((node) => node.id === s('b'))!.position).not.toEqual({ x: 300, y: 200 });
    const resizing = begin(nodes, rest, s('b'), 'resizing');
    expect(places(displaced(resizing, expanded, new Map(), heldFrom(nodes, rest)))).toEqual(places(rest));
  });

  it("moves nothing as an expanded tile's drag begins, the one moved clear of it included (review r1, 2)", () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(300, 200))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const rest = displaced(nodes, expanded);
    const dragging = begin(nodes, rest, s('a'), 'dragging');
    expect(places(displaced(dragging, expanded, new Map(), heldFrom(nodes, rest)))).toEqual(places(rest));
  });

  it("moves no zone as a drag of a compact tile in one begins (review r1, 2)", () => {
    const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
    const zones = [zone('z', 0, 0, 720, 480), zone('y', 400, 100, 720, 480)];
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'y', at(first.x, first.y)), shell('c', 'y', at(first.x, first.y + 200))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles(zones, [], shells, [], new Map(), expanded);
    const rest = displaced(nodes, expanded);
    const dragging = begin(nodes, rest, s('c'), 'dragging');
    expect(places(displaced(dragging, expanded, new Map(), heldFrom(nodes, rest)))).toEqual(places(rest));
  });

  it('moves the others clear of a resized tile as it grows, from where they were drawn', () => {
    const shells = [shell('a', null, at(0, 0)), shell('b', null, at(1100, 0)), shell('c', null, at(0, 800))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const rest = displaced(nodes, expanded);
    const grown = begin(nodes, rest, s('a'), 'resizing').map((node) => (node.id === s('a') ? { ...node, width: 1400, height: 900 } : node));
    const shown = displaced(grown, expanded, new Map(), heldFrom(nodes, rest));
    expect(shown.find((node) => node.id === s('a'))!.position).toEqual({ x: 0, y: 0 });
    const [a, b, c] = ['a', 'b', 'c'].map((id) => boardRect(shown, shown.find((node) => node.id === s(id))!));
    expect(crowded({ ...a!, width: 1400, height: 900 }, b!)).toBe(false);
    expect(crowded({ ...a!, width: 1400, height: 900 }, c!)).toBe(false);
  });

  // Left for a ruling (handover): at rest, expanded tiles are kept apart in reading order, so once a resize that grew
  // into one earlier in that order ends, that one goes back and the resized one makes way instead.
  it('lays out again in reading order once the resize ends: the resized tile then makes way for the one it grew into', () => {
    const shells = [shell('a', null, at(0, 300)), shell('b', null, at(1100, 0))];
    const expanded = expandTile(expandTile([], s('a')), s('b'));
    const nodes = withTiles([], [], shells, [], new Map(), expanded);
    const rest = displaced(nodes, expanded);
    const size = { width: 1400, height: 600 };
    const grown = begin(nodes, rest, s('a'), 'resizing').map((node) => (node.id === s('a') ? { ...node, ...size } : node));
    const during = displaced(grown, expanded, new Map(), heldFrom(nodes, rest));
    expect(during.find((node) => node.id === s('a'))!.position).toEqual({ x: 0, y: 300 });
    const ended = resizeExpanded(expanded, s('a'), size);
    const after = displaced(withTiles([], [], shells, [], new Map(), ended), ended);
    expect(after.find((node) => node.id === s('b'))!.position).toEqual({ x: 1100, y: 0 });
    expect(after.find((node) => node.id === s('a'))!.position).not.toEqual({ x: 0, y: 300 });
  });

  it('moves no node as any node begins to be dragged, or an expanded tile resized, over many random boards with zones', () => {
    let seed = 23;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 60; run++) {
      const { nodes, expanded, overlaps, ids } = randomBoard(random);
      const rest = displaced(nodes, expanded, overlaps);
      const held = heldFrom(nodes, rest);
      for (const node of nodes) {
        const label = `run ${run}, ${node.id}`;
        expect(places(displaced(begin(nodes, rest, node.id, 'dragging'), expanded, overlaps, held)), `${label} dragged`).toEqual(places(rest));
        if (expanded.some((entry) => entry.id === node.id)) {
          expect(places(displaced(begin(nodes, rest, node.id, 'resizing'), expanded, overlaps, held)), `${label} resized`).toEqual(places(rest));
        }
      }
      // At rest: nothing under anything but a dropped tile over its own, and the same layout every time.
      const paired = (a: string, b: string) => overlaps.get(s(a)) === s(b) || overlaps.get(s(b)) === s(a);
      const rects = ids.map((id) => boardRect(rest, rest.find((known) => known.id === s(id))!));
      for (const [i, a] of ids.entries()) {
        for (const [j, b] of ids.entries()) {
          if (j > i && !paired(a, b)) expect(crowded(rects[i]!, rects[j]!), `run ${run}: ${a} on ${b}`).toBe(false);
        }
      }
      expect(displaced(nodes, expanded.toReversed(), overlaps)).toEqual(rest);
    }
  });
});

/**
 * A random board: up to three zones in a row, each with a few tiles in its slots, and tiles loose below them; about a
 * quarter expanded, and now and then a tile dropped onto an expanded one. Nothing overlaps as laid out.
 */
function randomBoard(random: () => number) {
  const s = (id: string) => tileNodeId('shell', id);
  const step = AGENT_TILE_SIZE.width + TILE_GAP;
  const row = AGENT_TILE_SIZE.height + PERCH_ROOM + TILE_GAP;
  const zones = Array.from({ length: Math.floor(random() * 3) + 1 }, (_, index) =>
    zone(`z${index}`, index * 900, 0, 600 + Math.round(random() * 200), 400 + Math.round(random() * 200)),
  );
  const shells: Shell[] = [];
  for (const node of zones) {
    for (let slot = 0; slot < 4; slot++) {
      if (random() < 0.4) continue;
      shells.push(shell(`${node.id}-${slot}`, node.id, at(ZONE_PADDING + (slot % 2) * step, ZONE_PADDING + PERCH_ROOM + Math.floor(slot / 2) * row)));
    }
  }
  for (let column = 0; column < 6; column++) if (random() < 0.5) shells.push(shell(`loose-${column}`, null, at(column * step, 1000 + PERCH_ROOM)));
  const ids = shells.map((known) => known.id);
  let expanded = expandTile([], s(ids[0]!));
  for (const id of ids) if (random() < 0.25) expanded = expandTile(expanded, s(id));
  const overlaps = new Map<string, string>();
  for (const id of ids) {
    if (random() >= 0.1 || expanded.some((entry) => entry.id === s(id))) continue;
    const onto = expanded[Math.floor(random() * expanded.length)]!.id;
    if (![...overlaps].flat().includes(onto)) overlaps.set(s(id), onto);
  }
  return { nodes: withTiles(zones, [], shells, [], new Map(), expanded), expanded, overlaps, ids };
}

describe('displaced, with a crew in the way', () => {
  const agent = (sessionId: string, zoneId: string | null, position: TilePosition, spawnedBy: string | null = null) =>
    ({ sessionId, zoneId, position, spawnedBy, repoRoot: '/code/app', name: sessionId, harness: 'claude' }) as Agent;
  const a = (id: string) => tileNodeId('agent', id);
  const { width, height } = AGENT_TILE_SIZE;
  const boss = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
  const column = (n: number) => boss.x + width + CREW_GAP + n * (width + TILE_GAP);
  const row = (n: number) => boss.y + n * (PERCH_ROOM + height + TILE_GAP);
  /** A boss with an L of three crew a row down, under a stranger beside it, in a roomy zone. */
  const board = () => {
    const agents = [
      agent('boss', 'z', at(boss.x, boss.y)),
      agent('stranger', 'z', at(column(0), row(0))),
      agent('w1', 'z', at(column(0), row(1)), 'boss'),
      agent('w2', 'z', at(column(1), row(1)), 'boss'),
      agent('w3', 'z', at(column(0), row(2)), 'boss'),
    ];
    return (expanded: ReturnType<typeof expandTile>) => withTiles([zone('z', 0, 0, 2400, 1600)], agents, [], [], new Map(), expanded);
  };
  const crew = [a('w1'), a('w2'), a('w3')];
  const crews = [crew];
  const shift = (nodes: BoardNode[], shown: BoardNode[], id: string) => {
    const was = nodes.find((node) => node.id === id)!.position;
    const now = shown.find((node) => node.id === id)!.position;
    return { dx: now.x - was.x, dy: now.y - was.y };
  };
  const clear = (rect: Rect, of: Rect) =>
    rect.x >= of.x + of.width || rect.x + rect.width <= of.x || rect.y >= of.y + of.height || rect.y + rect.height <= of.y;

  it('moves a crew a stranger expanded over as one block, by one shift down or right, every member clear and in its zone', () => {
    const expanded = expandTile([], a('stranger'));
    const nodes = board()(expanded);
    const shown = displaced(nodes, expanded, new Map(), new Map(), crews);

    const [first, ...rest] = crew.map((id) => shift(nodes, shown, id));
    expect(first!.dx === 0 && first!.dy > 0).toBe(true);
    for (const each of rest) expect(each).toEqual(first);
    const open = boardRect(shown, shown.find((node) => node.id === a('stranger'))!);
    const z = shown.find((node) => node.id === 'z')!;
    for (const id of crew) {
      const member = boardRect(shown, shown.find((node) => node.id === id)!);
      expect(clear(member, open), `${id} clear of the open tile`).toBe(true);
      // The zone grows to hold the crew.
      expect(member.y + member.height, `${id} inside its zone`).toBeLessThanOrEqual(z.position.y + z.height! - ZONE_PADDING);
    }
  });

  it('moves the crew as one block clear of its own orchestrator expanded', () => {
    const expanded = expandTile([], a('boss'));
    const nodes = board()(expanded);
    const shown = displaced(nodes, expanded, new Map(), new Map(), crews);
    const [first, ...rest] = crew.map((id) => shift(nodes, shown, id));
    expect(first).not.toEqual({ dx: 0, dy: 0 });
    for (const each of rest) expect(each).toEqual(first);
  });

  it('moves the rest of a crew on their own when one of them is expanded', () => {
    const expanded = expandTile([], a('w1'));
    const nodes = board()(expanded);
    const shown = displaced(nodes, expanded, new Map(), new Map(), crews);
    expect(shown.find((node) => node.id === a('w1'))!.position).toEqual(nodes.find((node) => node.id === a('w1'))!.position);
    const open = boardRect(shown, shown.find((node) => node.id === a('w1'))!);
    for (const id of [a('w2'), a('w3')]) expect(clear(boardRect(shown, shown.find((node) => node.id === id)!), open), id).toBe(true);
  });

  it('leaves a crew member dropped onto an expanded stranger there, and moves the rest of its crew on their own', () => {
    const expanded = expandTile([], a('stranger'));
    const nodes = board()(expanded);
    const shown = displaced(nodes, expanded, new Map([[a('w1'), a('stranger')]]), new Map(), crews);
    expect(shift(nodes, shown, a('w1'))).toEqual({ dx: 0, dy: 0 });
    const open = boardRect(shown, shown.find((node) => node.id === a('stranger'))!);
    for (const id of [a('w2'), a('w3')]) expect(clear(boardRect(shown, shown.find((node) => node.id === id)!), open), id).toBe(true);
  });

  describe('a crew laid out in lanes far from its lead', () => {
    /** The crew blocks the board pushes as one: each part of each crew frame, where the tiles are saved. */
    const blocksOf = (nodes: BoardNode[]) => crewFrames(nodes.filter(isSessionTile) as TileNodeType[]).map((frame) => frame.members.map(a));
    const lanes = (extra: Agent[]) => {
      const agents = [
        agent('boss', 'z', at(20, 44)),
        agent('w-beside', 'z', at(316, 44), 'boss'),
        agent('w-wide', 'z', at(2000, 900), 'boss'),
        agent('w-lane1', 'z', at(20, 1400), 'boss'),
        agent('w-lane2', 'z', at(20, 3000), 'boss'),
        ...extra,
      ];
      return (expanded: ReturnType<typeof expandTile>) => withTiles([zone('z', 0, 0, 5000, 5000)], agents, [], [], new Map(), expanded);
    };
    const far = [a('w-wide'), a('w-lane1'), a('w-lane2')];

    it('leaves the lanes where they are when a stranger between them is expanded', () => {
      const expanded = expandTile([], a('stranger'));
      const nodes = lanes([agent('stranger', 'z', at(700, 2000))])(expanded);
      const shown = displaced(nodes, expanded, new Map(), new Map(), blocksOf(nodes));
      for (const id of far) expect(shift(nodes, shown, id), id).toEqual({ dx: 0, dy: 0 });
    });

    it('leaves a member far along a row where it is when a stranger is expanded over only the gap before it', () => {
      const agents = [agent('boss', 'z', at(20, 44)), agent('c1', 'z', at(300, 800), 'boss'), agent('c2', 'z', at(3000, 800), 'boss'), agent('stranger', 'z', at(700, 500))];
      const expanded = expandTile([], a('stranger'));
      const nodes = withTiles([zone('z', 0, 0, 5000, 5000)], agents, [], [], new Map(), expanded);
      const shown = displaced(nodes, expanded, new Map(), new Map(), blocksOf(nodes));
      expect(shift(nodes, shown, a('c2'))).toEqual({ dx: 0, dy: 0 });
    });

    it('moves only the crew beside its lead when the lead is expanded, not lanes clear of it', () => {
      const expanded = expandTile([], a('boss'));
      const nodes = lanes([])(expanded);
      const shown = displaced(nodes, expanded, new Map(), new Map(), blocksOf(nodes));
      expect(shift(nodes, shown, a('w-beside'))).not.toEqual({ dx: 0, dy: 0 });
      for (const id of [a('w-lane1'), a('w-lane2')]) expect(shift(nodes, shown, id), id).toEqual({ dx: 0, dy: 0 });
    });
  });

  it('pushes a group zone clear of a loose expanded tile as one block, its tiles with it', () => {
    const shells = [shell('loose', null, at(0, 0)), shell('in', 'g', at(ZONE_PADDING, ZONE_PADDING + PERCH_ROOM))];
    const expanded = expandTile([], tileNodeId('shell', 'loose'));
    const nodes = withTiles([zone('g', 400, 300)], [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(shift(nodes, shown, 'g')).not.toEqual({ dx: 0, dy: 0 });
    expect(shift(nodes, shown, tileNodeId('shell', 'in'))).toEqual({ dx: 0, dy: 0 });
  });
});

describe('displaced, growing a zone only by what does not fit', () => {
  const s = (id: string) => tileNodeId('shell', id);
  const first = { x: ZONE_PADDING, y: ZONE_PADDING + PERCH_ROOM };
  const step = { x: AGENT_TILE_SIZE.width + TILE_GAP, y: PERCH_ROOM + AGENT_TILE_SIZE.height + TILE_GAP };
  /** A 2×2 grid of shells in zone `z`, from its top-left. */
  const grid = ['A1', 'B1', 'A2', 'B2'].map((cell) =>
    shell(cell, 'z', at(first.x + 'AB'.indexOf(cell[0]!) * step.x, first.y + (Number(cell[1]) - 1) * step.y)),
  );
  const perchedOf = (shown: BoardNode[], ids: readonly string[]) => ids.map((id) => boardRect(shown, shown.find((node) => node.id === s(id))!));
  const expectHeld = (shown: BoardNode[], ids: readonly string[]) => {
    const rects = perchedOf(shown, ids);
    for (const [index, rect] of rects.entries()) {
      for (const [offset, other] of rects.slice(index + 1).entries()) expect(crowded(rect, other), `${ids[index]} and ${ids[index + 1 + offset]}`).toBe(false);
    }
    const holder = boardRect(shown, shown.find((node) => node.id === 'z')!);
    for (const [index, rect] of rects.entries()) {
      expect(rect.x + rect.width + ZONE_PADDING, `${ids[index]} inside`).toBeLessThanOrEqual(holder.x + holder.width + 1e-6);
      expect(rect.y + rect.height + TILE_GAP + ZONE_PADDING, `${ids[index]} inside`).toBeLessThanOrEqual(holder.y + holder.height + 1e-6);
    }
  };
  const sizeOf = (shown: BoardNode[]) => {
    const z = shown.find((node) => node.id === 'z') as ZoneNodeType;
    return { width: z.width, height: z.height, grown: z.data.grown };
  };

  it('leaves a roomy zone its size when the rows below have room beside the expanded tile, and moves them clear', () => {
    const expanded = expandTile([], s('A1'));
    const nodes = withTiles([zone('z', 0, 0, 2000, 700)], [], grid, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(sizeOf(shown)).toEqual({ width: 2000, height: 700, grown: undefined });
    expectHeld(shown, ['A1', 'B1', 'A2', 'B2']);
  });

  it('keeps rows whole where the block push fits: a wide zone moves only B1 right', () => {
    const expanded = expandTile([], s('A1'));
    const nodes = withTiles([zone('z', 0, 0, 2000, 1000)], [], grid, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    expect(sizeOf(shown)).toEqual({ width: 2000, height: 1000, grown: undefined });
    const a2 = shown.find((node) => node.id === s('A2'))!.position;
    const b2 = shown.find((node) => node.id === s('B2'))!.position;
    expect(a2.y).toBe(b2.y);
    expect(a2.x).toBe(first.x);
  });

  it('grows a zone only by the overflow, in the one direction that needs it', () => {
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'z', at(first.x + step.x, first.y))];
    const expanded = expandTile([], s('a'));
    const nodes = withTiles([zone('z', 0, 0, 1000, 1200)], [], shells, [], new Map(), expanded);
    const shown = displaced(nodes, expanded);
    // The tall zone has room for b under the expanded tile, so it doesn't grow right.
    expect(sizeOf(shown)).toEqual({ width: 1000, height: 1200, grown: undefined });
    expectHeld(shown, ['a', 'b']);

    const short = displaced(withTiles([zone('z', 0, 0, 1000, 300)], [], shells, [], new Map(), expanded), expanded);
    const grown = sizeOf(short);
    // Grown to hold the expanded tile; then b, pushed right past its edge, would make it taller under the expanded
    // tile, so it stays right of it and the zone grows only that way.
    const room = { width: first.x + EXPANDED_SIZE.width + ZONE_PADDING, height: first.y + EXPANDED_SIZE.height + TILE_GAP + ZONE_PADDING };
    expect(grown).toMatchObject({ width: room.width + step.x, height: room.height });
    expectHeld(short, ['a', 'b']);
  });

  it('never grows a zone in a direction the block push would not grow it', () => {
    // Side by side in a zone just tall enough for the expanded tile: the push grows it right only, so b may not go
    // under the expanded tile, which would grow it down too.
    const shells = [shell('a', 'z', at(first.x, first.y)), shell('b', 'z', at(first.x + step.x, first.y))];
    const expanded = expandTile([], s('a'));
    const shown = displaced(withTiles([zone('z', 0, 0, 900, 700)], [], shells, [], new Map(), expanded), expanded);
    const pushed = { width: first.x + EXPANDED_SIZE.width + TILE_GAP + AGENT_TILE_SIZE.width + ZONE_PADDING, height: 700 };
    const grown = sizeOf(shown);
    expect(grown.height).toBe(pushed.height);
    expect(grown.width).toBeLessThanOrEqual(pushed.width);
    expectHeld(shown, ['a', 'b']);
  });

  it('keeps two expanded tiles, and one resized live, to the same rule', () => {
    const two = expandTile(expandTile([], s('A1')), s('B2'));
    const nodes = withTiles([zone('z', 0, 0, 3000, 1400)], [], grid, [], new Map(), two);
    const shown = displaced(nodes, two);
    expect(sizeOf(shown)).toEqual({ width: 3000, height: 1400, grown: undefined });
    expectHeld(shown, ['A1', 'B1', 'A2', 'B2']);

    const one = expandTile([], s('A1'));
    const resizing = withTiles([zone('z', 0, 0, 2000, 700)], [], grid, [], new Map(), one).map((node) =>
      node.id === s('A1') ? { ...node, resizing: true, width: 1000, height: 560 } : node,
    );
    const live = displaced(resizing, one);
    expect(sizeOf(live)).toEqual({ width: 2000, height: 700, grown: undefined });
    expectHeld(live, ['A1', 'B1', 'A2', 'B2']);
  });

  it('gives the size back on collapse: nothing about the zone was saved', () => {
    const expanded = expandTile([], s('A1'));
    const nodes = withTiles([zone('z', 0, 0, 1000, 400)], [], grid, [], new Map(), expanded);
    const saved = JSON.stringify(nodes);
    const shown = displaced(nodes, expanded);
    expect(sizeOf(shown).grown).toBe(true);
    // Only drawn: the zone and tiles it was given keep their saved size and places, which collapsing draws again.
    expect(JSON.stringify(nodes)).toBe(saved);
    const collapsed = withTiles([zone('z', 0, 0, 1000, 400)], [], grid, [], new Map(), []);
    expect(sizeOf(displaced(collapsed, []))).toMatchObject({ width: 1000, height: 400 });
  });

  it('draws a zone the user resizes while a tile is open at the size they give it, its tiles clear', () => {
    const expanded = expandTile([], s('A1'));
    const nodes = withTiles([zone('z', 0, 0, 1000, 400)], [], grid, [], new Map(), expanded).map((node) =>
      node.id === 'z' ? { ...node, resizing: true, width: 2200, height: 800 } : node,
    );
    const shown = displaced(nodes, expanded);
    expect(sizeOf(shown)).toMatchObject({ width: 2200, height: 800 });
    expectHeld(shown, ['A1', 'B1', 'A2', 'B2']);
  });

  it('tells a zone being resized the least size that holds its expanded tile, however far it is dragged', () => {
    const expanded = expandTile([], s('A1'));
    const resized = (width: number, height: number) =>
      displaced(
        withTiles([zone('z', 0, 0, 2000, 1000)], [], grid.slice(0, 1), [], new Map(), expanded).map((node) => (node.id === 'z' ? { ...node, resizing: true, width, height } : node)),
        expanded,
      );
    const holds = (shown: BoardNode[]) => (shown.find((node) => node.id === 'z') as ZoneNodeType).data.holds;
    const open = resized(2400, 1200).find((node) => node.id === s('A1'))!;
    // Its padding past the expanded tile's right edge, and its tile gap and padding under it.
    expect(holds(resized(2400, 1200))).toEqual({
      width: open.position.x + open.width! + ZONE_PADDING,
      height: open.position.y + open.height! + TILE_GAP + ZONE_PADDING,
    });
    // Dragged in past it, the same: its least size doesn't follow the drag.
    expect(holds(resized(400, 300))).toEqual(holds(resized(2400, 1200)));
    // At rest it is told nothing.
    expect((displaced(withTiles([zone('z', 0, 0, 2000, 1000)], [], grid.slice(0, 1), [], new Map(), expanded), expanded).find((node) => node.id === 'z') as ZoneNodeType).data.holds).toBeUndefined();
  });

  it('never holds or grows a zone in clusters or on shelves by where its expanded tile was saved: its layout draws it elsewhere', () => {
    const expanded = expandTile([], s('far'));
    // Saved far right, from before the zone was laid out; its layout draws it at the zone's left.
    const far = shell('far', 'z', at(3828, ZONE_PADDING + PERCH_ROOM));
    for (const layoutMode of ['clusters', 'shelves'] as const) {
      const laidOut = withTiles([zone('z', 0, 0, 5028, 1000)], [], [far], [], new Map(), expanded).map((node) =>
        node.id === 'z' ? ({ ...node, data: { ...node.data, zone: { ...(node as ZoneNodeType).data.zone, layoutMode } } } as BoardNode) : node,
      );
      const shown = displaced(
        laidOut.map((node) => (node.id === 'z' ? { ...node, resizing: true, width: 1200, height: 1000 } : node)),
        expanded,
      );
      const z = shown.find((node) => node.id === 'z') as ZoneNodeType;
      expect(z.data.holds, layoutMode).toBeUndefined();
      expect(z.width, layoutMode).toBe(1200);
    }
  });

  it('draws a zone being resized round an expanded tile no bigger than its handles let it go, the tiles pushed aside of it held too, and that is the size it saves', () => {
    const expanded = expandTile([], s('A1'));
    const resting = withTiles([zone('z', 0, 0, 2000, 1000)], [], grid, [], new Map(), expanded);
    const resized = (width: number, height: number) =>
      displaced(
        resting.map((node) => (node.id === 'z' ? { ...node, resizing: true, width, height } : node)),
        expanded,
      );
    const z = (shown: BoardNode[]) => shown.find((node) => node.id === 'z') as ZoneNodeType;
    // Out, in a little, and in past its tiles, in one side, the other or both.
    for (const [width, height] of [[2400, 1200], [1100, 900], [400, 900], [1100, 300], [400, 300]] as const) {
      const shown = resized(width, height);
      const least = zoneResizeMin(z(shown).data, { width, height });
      // Drawn where the pointer is, or where its handles stop: never past both.
      expect({ width: z(shown).width, height: z(shown).height }, `${width}×${height}`).toEqual({ width: Math.max(width, least.width), height: Math.max(height, least.height) });
      expectHeld(shown, ['A1', 'B1', 'A2', 'B2']);
      // Let go where its handles stop, it is drawn at that size, and saves it.
      const stopped = resized(Math.max(width, least.width), Math.max(height, least.height));
      const drawn = { width: z(stopped).width!, height: z(stopped).height! };
      expect(drawn, `${width}×${height} stopped`).toEqual({ width: Math.max(width, least.width), height: Math.max(height, least.height) });
      expect(resizedTo({ x: 0, y: 0, ...drawn }, drawn)).toEqual({ x: 0, y: 0, ...drawn });
    }
  });
});
