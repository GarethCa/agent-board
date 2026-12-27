import { describe, expect, it } from 'vitest';
import { AGENT_TILE_SIZE, EXPANDED_TILE_SIZE, overlaps, PERCH_ROOM, rotatedBounds, SPACING_GAPS, zoneGrid } from '../src/board-layout.ts';
import { ARRANGE_SPACINGS, CLOCK_FOLDED_SIZE, LIST_CARD_FOLDED_SIZE, placementsOf, QUEUE_CARD_SIZE, TODO_PILL_SIZE } from '../src/protocol.ts';
import type { BoardItem } from '../src/protocol.ts';
import { gridUnder, inTopRow, newRowItem, oneLineWidth, rowItemPlan, rowObstacles, zoneTileGrid, zoneTopRow, rowItemsOf, rowShift, tilesTop, topRow, topRowGap } from '../src/zone-top-row.ts';

/** The gap between a Normal zone's top-row items. */
const TOP_ROW_GAP = topRowGap('normal');

const CLOCK = { width: 256, height: 76 };
const QUEUE = { width: 280, height: 200 };
const TODO = { width: 240, height: 120 };
/** A zone that set no placements, with no free area and nothing placed by hand. */
const ZONE = { id: 'z', placements: {}, handPlaced: [] as string[] };

describe('topRow', () => {
  it("lays a zone's clocks, queues and to-do lists in one row from its top-left, inside its padding, in the order given", () => {
    const row = topRow(
      [
        { id: 'clock', ...CLOCK },
        { id: 'queue', ...QUEUE },
        { id: 'todo', ...TODO },
      ],
      2000,
      'normal',
    );
    const { padding } = SPACING_GAPS.normal;
    expect(row.positions.get('clock')).toEqual({ x: padding, y: padding });
    expect(row.positions.get('queue')).toEqual({ x: padding + CLOCK.width + TOP_ROW_GAP, y: padding });
    expect(row.positions.get('todo')).toEqual({ x: padding + CLOCK.width + QUEUE.width + 2 * TOP_ROW_GAP, y: padding });
    // The row is as tall as its tallest item.
    expect(row.bottom).toBe(padding + QUEUE.height);
  });

  it('wraps to a second line when the zone is too narrow, the line below the tallest item of the first', () => {
    const { padding } = SPACING_GAPS.normal;
    // Room for two clocks across, not three.
    const width = 2 * padding + 2 * CLOCK.width + TOP_ROW_GAP + 100;
    const row = topRow(
      [
        { id: 'a', ...CLOCK },
        { id: 'b', ...QUEUE },
        { id: 'c', ...CLOCK },
      ],
      width,
      'normal',
    );
    expect(row.positions.get('a')).toEqual({ x: padding, y: padding });
    expect(row.positions.get('b')).toEqual({ x: padding + CLOCK.width + TOP_ROW_GAP, y: padding });
    expect(row.positions.get('c')).toEqual({ x: padding, y: padding + QUEUE.height + TOP_ROW_GAP });
    expect(row.bottom).toBe(padding + QUEUE.height + TOP_ROW_GAP + CLOCK.height);
  });

  it('puts an item wider than the zone alone on its own line rather than nowhere', () => {
    const { padding } = SPACING_GAPS.normal;
    const row = topRow(
      [
        { id: 'a', ...CLOCK },
        { id: 'wide', width: 900, height: 50 },
        { id: 'b', ...CLOCK },
      ],
      400,
      'normal',
    );
    expect(row.positions.get('a')).toEqual({ x: padding, y: padding });
    expect(row.positions.get('wide')).toEqual({ x: padding, y: padding + CLOCK.height + TOP_ROW_GAP });
    expect(row.positions.get('b')).toEqual({ x: padding, y: padding + CLOCK.height + 50 + 2 * TOP_ROW_GAP });
  });

  it('is empty, with no bottom, when the zone holds none', () => {
    expect(topRow([], 1000, 'normal')).toEqual({ positions: new Map(), bottom: null });
  });

  it('steps past what stays where it is (a sticky the user put there), clear of it by the gap', () => {
    const { padding } = SPACING_GAPS.normal;
    const sticky = { x: padding + CLOCK.width + 40, y: padding + 20, width: 200, height: 200 };
    const row = topRow(
      [
        { id: 'a', ...CLOCK },
        { id: 'b', ...CLOCK },
      ],
      2000,
      'normal',
      [sticky],
    );
    expect(row.positions.get('a')).toEqual({ x: padding, y: padding });
    expect(row.positions.get('b')).toEqual({ x: sticky.x + sticky.width + TOP_ROW_GAP, y: padding });
    for (const id of ['a', 'b']) expect(overlaps({ ...row.positions.get(id)!, ...CLOCK }, sticky), id).toBe(false);
  });

  it('wraps under the line before, not under what hangs lower beside it', () => {
    const { padding } = SPACING_GAPS.normal;
    const width = 2 * padding + 2 * CLOCK.width + TOP_ROW_GAP + 100;
    // In the way of the second clock, with no room for it on the line after, and hanging well below the line.
    const sticky = { x: padding + CLOCK.width + 40, y: padding, width: 200, height: 400 };
    const row = topRow(
      [
        { id: 'a', ...CLOCK },
        { id: 'b', ...CLOCK },
      ],
      width,
      'normal',
      [sticky],
    );
    expect(row.positions.get('b')).toEqual({ x: padding, y: padding + CLOCK.height + TOP_ROW_GAP });
    expect(row.bottom).toBe(padding + 2 * CLOCK.height + TOP_ROW_GAP);
  });

  it('steps sideways past what hangs into a wrapped line', () => {
    const { padding } = SPACING_GAPS.normal;
    const width = 2 * padding + 2 * CLOCK.width + TOP_ROW_GAP;
    // Down the zone's left side, under where the first line's clock goes.
    const sticky = { x: padding, y: padding + CLOCK.height + TOP_ROW_GAP, width: 100, height: 300 };
    const items = ['a', 'b', 'c'].map((id) => ({ id, ...CLOCK }));
    const row = topRow(items, width + 200, 'normal', [sticky]);
    expect(row.positions.get('c')).toEqual({ x: sticky.x + sticky.width + TOP_ROW_GAP, y: padding + CLOCK.height + TOP_ROW_GAP });
    for (const id of ['a', 'b', 'c']) expect(overlaps({ ...row.positions.get(id)!, ...CLOCK }, sticky), id).toBe(false);
  });

  it('drops a line with no room for anything below what blocks it', () => {
    const { padding } = SPACING_GAPS.normal;
    const across = { x: padding, y: padding, width: 600, height: 120 };
    const row = topRow([{ id: 'a', ...CLOCK }], 600 + 2 * padding, 'normal', [across]);
    expect(row.positions.get('a')).toEqual({ x: padding, y: across.y + across.height + TOP_ROW_GAP });
  });

  it('places an item as wide as the zone under what is in its way, never on it', () => {
    const { padding } = SPACING_GAPS.normal;
    const sticky = { x: padding, y: padding, width: 200, height: 200 };
    const row = topRow([{ id: 'wide', width: 900, height: 50 }], 400, 'normal', [sticky]);
    expect(row.positions.get('wide')).toEqual({ x: padding, y: sticky.y + sticky.height + TOP_ROW_GAP });
  });
});

describe('oneLineWidth', () => {
  it('is the width a top row of these sizes lays out on one line in, at each spacing', () => {
    const items = [{ id: 'a', width: 300, height: 196 }, { id: 'b', width: 220, height: 80 }, { id: 'c', width: 340, height: 120 }];
    for (const spacing of ARRANGE_SPACINGS) {
      const width = oneLineWidth(items, spacing);
      expect(new Set([...topRow(items, width, spacing).positions.values()].map((at) => at.y)).size, spacing).toBe(1);
      expect([...topRow(items, width - 1, spacing).positions.values()].at(-1)!.y, spacing).toBeGreaterThan(SPACING_GAPS[spacing].padding);
    }
  });

  it('takes in the room stepped round what stays where it is', () => {
    const items = [{ id: 'a', ...CLOCK }, { id: 'b', ...CLOCK }];
    const { padding } = SPACING_GAPS.normal;
    const sticky = { x: padding + CLOCK.width + 40, y: padding, width: 200, height: 200 };
    const width = oneLineWidth(items, 'normal', [sticky]);
    expect(width).toBe(sticky.x + sticky.width + TOP_ROW_GAP + CLOCK.width + padding);
    expect(new Set([...topRow(items, width, 'normal', [sticky]).positions.values()].map((at) => at.y)).size).toBe(1);
  });

  it('is the padding either side with nothing to hold', () => {
    expect(oneLineWidth([], 'normal')).toBe(2 * SPACING_GAPS.normal.padding);
  });
});

describe('topRowGap', () => {
  it("spaces the row's items and lines as the zone's tiles are spaced, so a Roomy row is as roomy as its tiles", () => {
    for (const spacing of ARRANGE_SPACINGS) {
      const gap = topRowGap(spacing);
      expect(gap, spacing).toBe(zoneGrid(spacing).column - AGENT_TILE_SIZE.width);
      const { padding } = SPACING_GAPS[spacing];
      const row = topRow([{ id: 'a', ...CLOCK }, { id: 'b', ...CLOCK }, { id: 'c', ...CLOCK }], 2 * padding + 2 * CLOCK.width + gap, spacing);
      expect(row.positions.get('b'), spacing).toEqual({ x: padding + CLOCK.width + gap, y: padding });
      expect(row.positions.get('c'), spacing).toEqual({ x: padding, y: padding + CLOCK.height + gap });
    }
    expect(topRowGap('roomy')).toBe(32);
    expect(topRowGap('normal')).toBe(16);
  });
});

describe('tilesTop', () => {
  it("is the grid's first row when the zone has no row", () => {
    for (const spacing of ARRANGE_SPACINGS) expect(tilesTop(topRow([], 1000, spacing), spacing)).toBe(zoneGrid(spacing).origin.y);
  });

  it.each(ARRANGE_SPACINGS)('starts %s tiles a lane gap below the row, their characters\' perch clear of it', (spacing) => {
    const row = topRow([{ id: 'queue', ...QUEUE }], 1000, spacing);
    const top = tilesTop(row, spacing);
    expect(top).toBe(row.bottom! + zoneGrid(spacing).gaps.lane);
    expect(top - PERCH_ROOM).toBeGreaterThanOrEqual(row.bottom!);
  });

  it('moves down with the row when it wraps', () => {
    const items = [
      { id: 'a', ...CLOCK },
      { id: 'b', ...CLOCK },
      { id: 'c', ...CLOCK },
    ];
    expect(tilesTop(topRow(items, 600, 'normal'), 'normal')).toBeGreaterThan(tilesTop(topRow(items, 2000, 'normal'), 'normal'));
  });

  it('keeps every tile below it, expanded to a full huddle too, clear of every item in the row', () => {
    const items = [
      { id: 'clock', ...CLOCK },
      { id: 'queue', ...QUEUE },
      { id: 'todo', ...TODO },
      { id: 'clock-2', ...CLOCK },
    ];
    for (const width of [500, 900, 2000]) {
      const row = topRow(items, width, 'normal');
      const top = tilesTop(row, 'normal');
      const rects = items.map((item) => ({ ...row.positions.get(item.id)!, width: item.width, height: item.height }));
      for (const x of [20, 300, 700]) {
        for (const size of [AGENT_TILE_SIZE, EXPANDED_TILE_SIZE]) {
          const tile = { x, y: top - PERCH_ROOM, width: size.width, height: size.height + PERCH_ROOM };
          expect(rects.some((rect) => overlaps(rect, tile))).toBe(false);
        }
      }
    }
  });
});

const item = (over: Partial<BoardItem>): BoardItem => ({
  id: 'i',
  kind: 'clock',
  zoneId: 'z',
  huddle: null,
  boardId: 'main',
  x: 0,
  y: 0,
  width: 256,
  height: 76,
  z: 0,
  rotation: 0,
  data: {},
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('inTopRow', () => {
  it("takes a zone's clocks, queues and to-do lists", () => {
    for (const kind of ['clock', 'queue', 'todo'] as const) expect(inTopRow(ZONE, item({ kind }))).toBe(true);
  });

  it('leaves out other items, loose ones, and one the user dragged out of the row', () => {
    expect(inTopRow(ZONE, item({ kind: 'sticky' }))).toBe(false);
    expect(inTopRow(ZONE, item({ kind: 'steps' }))).toBe(false);
    expect(inTopRow(ZONE, item({ zoneId: null }))).toBe(false);
    expect(inTopRow(ZONE, item({ data: { placedByHand: true } }))).toBe(false);
  });
});

describe('rowItemsOf', () => {
  it("lists a zone's row items in the order they were made, two of the same millisecond by z, not by their random ids", () => {
    const items = [
      item({ id: 'late', z: 3, createdAt: '2026-12-01T12:00:00.000Z' }),
      item({ id: 'a-second', z: 2, createdAt: '2026-12-01T10:00:00.000Z' }),
      item({ id: 'b-first', z: 1, createdAt: '2026-12-01T10:00:00.000Z' }),
      item({ id: 'other-zone', zoneId: 'y' }),
      item({ id: 'note', kind: 'sticky' }),
    ];
    expect(rowItemsOf(ZONE, items).map((each) => each.id)).toEqual(['b-first', 'a-second', 'late']);
  });

  it('takes the ones dragged out of the row back for a Tidy', () => {
    const items = [item({ id: 'kept' }), item({ id: 'dragged', data: { placedByHand: true }, createdAt: '2026-12-01T09:00:00.000Z' })];
    expect(rowItemsOf(ZONE, items).map((each) => each.id)).toEqual(['kept']);
    expect(rowItemsOf(ZONE, items, { tidy: true }).map((each) => each.id)).toEqual(['dragged', 'kept']);
  });

  it("takes only the kinds its zone's placements put on top, as an arrange lays them out", () => {
    const items = [item({ id: 'clock' }), item({ id: 'queue', kind: 'queue' }), item({ id: 'todo', kind: 'todo' })];
    const zone = { ...ZONE, placements: { clocks: 'sidebar', todos: 'stay' } as const };
    expect(rowItemsOf(zone, items).map((each) => each.id)).toEqual(['queue']);
    // An arrange's own placements over the zone's, and the ones it puts in the row whatever their kind's.
    expect(rowItemsOf(zone, items, { placements: placementsOf({ queues: 'cluster' }) }).map((each) => each.id)).toEqual(['clock', 'todo']);
    expect(rowItemsOf(zone, items, { always: new Set(['item:clock']) }).map((each) => each.id)).toEqual(['clock', 'queue']);
  });

  it("leaves out one in its zone's free area, or placed by hand under its rule, a Tidy too", () => {
    const items = [item({ id: 'free' }), item({ id: 'held' }), item({ id: 'kept' })];
    const zone = { ...ZONE, lanes: { x: 0, y: 0, width: 600, height: 400 }, free: ['item:free'], handPlaced: ['item:held'] };
    expect(rowItemsOf(zone, items).map((each) => each.id)).toEqual(['kept']);
    expect(rowItemsOf(zone, items, { tidy: true }).map((each) => each.id)).toEqual(['kept']);
  });
});

describe('gridUnder', () => {
  it("is the zone's grid with its first row moved down under the top row", () => {
    const row = topRow([{ id: 'queue', ...QUEUE }], 1000, 'normal');
    const grid = gridUnder(row, 'normal');
    expect(grid.origin).toEqual({ x: zoneGrid('normal').origin.x, y: tilesTop(row, 'normal') });
    expect({ ...grid, origin: undefined }).toEqual({ ...zoneGrid('normal'), origin: undefined });
  });

  it("is the zone's own grid with no row", () => {
    expect(gridUnder(topRow([], 1000, 'roomy'), 'roomy')).toEqual(zoneGrid('roomy'));
  });
});

/** A sticky the user put along a zone's top edge, where its row's second item would go. */
const STICKY = { x: 300, y: 10, width: 200, height: 200 };
const sticky = (over: Partial<BoardItem> = {}) => item({ id: 'sticky', kind: 'sticky', ...STICKY, ...over });
/** Whether nothing in `row`, as `items` size it, lands on `rect`. */
const clearOf = (row: { positions: Map<string, { x: number; y: number }> }, items: readonly BoardItem[], rect: { x: number; y: number; width: number; height: number }) =>
  [...row.positions].every(([id, at]) => {
    const each = items.find((one) => one.id === id)!;
    return !overlaps({ ...at, width: each.width, height: each.height }, rect);
  });

describe('rowObstacles', () => {
  it("is the zone's items not in its row, at the upright box a turned one takes up", () => {
    const items = [item({ id: 'c' }), sticky(), item({ id: 'turned', x: 600, rotation: 90 }), item({ id: 'away', kind: 'sticky', zoneId: 'y' })];
    expect(rowObstacles(ZONE, items)).toEqual([STICKY, rotatedBounds({ x: 600, y: 0, ...CLOCK }, 90)]);
  });

  it('leaves out one dragged out of the row for a Tidy, which takes it back, and those that do not stay', () => {
    const dragged = item({ id: 'd', data: { placedByHand: true } });
    expect(rowObstacles(ZONE, [dragged])).toHaveLength(1);
    expect(rowObstacles(ZONE, [dragged], { tidy: true })).toEqual([]);
    expect(rowObstacles(ZONE, [sticky()], { stays: () => false })).toEqual([]);
  });
});

describe('zoneTopRow', () => {
  const zone = { ...ZONE, width: 1200, spacing: 'normal' as const };
  const items = [item({ id: 'c' }), item({ id: 'q', kind: 'queue', ...QUEUE, createdAt: '2026-12-01T10:01:00.000Z' })];

  it('steps past a sticky the user put along the top, as an arrange lays the row out', () => {
    const row = zoneTopRow(zone, [...items, sticky()]);
    expect(row).toEqual(topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 1200, 'normal', [STICKY]));
    expect(clearOf(row, items, STICKY)).toBe(true);
  });

  it('lays out as topRow alone with nothing in the way', () => {
    expect(zoneTopRow(zone, items)).toEqual(topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 1200, 'normal'));
  });

  it('is as tall as its one unfolded card, and as its folded ones again once that folds', () => {
    const folded = [item({ id: 'c', ...CLOCK_FOLDED_SIZE }), item({ id: 't', kind: 'todo', ...TODO_PILL_SIZE })];
    const queue = (size: { width: number; height: number }) => item({ id: 'q', kind: 'queue', ...size, createdAt: '2026-12-01T10:01:00.000Z' });
    const under = (size: { width: number; height: number }) => tilesTop(zoneTopRow(zone, [...folded, queue(size)]), 'normal');
    expect(under(QUEUE_CARD_SIZE) - under(LIST_CARD_FOLDED_SIZE)).toBe(QUEUE_CARD_SIZE.height - LIST_CARD_FOLDED_SIZE.height);
  });

  it('reads what stays from its origin, at the width given', () => {
    const origin = { x: 100, y: 50 };
    const row = zoneTopRow(zone, [...items, sticky({ x: STICKY.x + origin.x, y: STICKY.y + origin.y })], { width: 900, origin });
    expect(row).toEqual(topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 900, 'normal', [STICKY]));
  });
});

describe('zoneTileGrid', () => {
  it('slots the tiles under the row as it steps past a sticky along the top', () => {
    const zone = { ...ZONE, width: 700, spacing: 'normal' as const };
    const items = [item({ id: 'c' }), item({ id: 'q', kind: 'queue', ...QUEUE, createdAt: '2026-12-01T10:01:00.000Z' }), sticky()];
    // At 700 wide the queue, stepped past the sticky, wraps to a second line: the tiles start under that.
    const row = topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 700, 'normal', [STICKY]);
    expect(row.bottom).toBeGreaterThan(topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 700, 'normal').bottom!);
    expect(zoneTileGrid(zone, items)).toEqual(gridUnder(row, 'normal'));
  });

  it("slots a zone's new tiles under its top row, laid out as its row items go", () => {
    const items = [item({ id: 'q', kind: 'queue', ...QUEUE }), item({ id: 'c', x: 900, y: 600 }), item({ id: 'away', zoneId: 'y', height: 900 })];
    const zone = { ...ZONE, width: 1200, spacing: 'normal' as const };
    expect(zoneTileGrid(zone, items)).toEqual(gridUnder(topRow([{ id: 'c', ...CLOCK }, { id: 'q', ...QUEUE }], 1200, 'normal'), 'normal'));
  });

  it("is the zone's own grid with no row items", () => {
    expect(zoneTileGrid({ ...ZONE, width: 1200, spacing: 'compact' }, [item({ kind: 'sticky' })])).toEqual(zoneGrid('compact'));
    // Nor with its clocks placed in the sidebar.
    expect(zoneTileGrid({ ...ZONE, width: 1200, spacing: 'compact', placements: { clocks: 'sidebar' } }, [item({})])).toEqual(zoneGrid('compact'));
  });
});

describe('rowShift', () => {
  const row = topRow([{ id: 'queue', ...QUEUE }], 1000, 'normal');
  const clear = tilesTop(row, 'normal') - PERCH_ROOM;

  it('moves what is under the row down just far enough to clear it', () => {
    const tile = { x: 20, y: 20, width: 256, height: 160 };
    expect(rowShift(row, 'normal', [tile, { x: 400, y: 300, width: 10, height: 10 }])).toBe(clear - 20);
  });

  it('moves nothing already clear of the row, or with no row', () => {
    expect(rowShift(row, 'normal', [{ x: 20, y: clear, width: 256, height: 160 }])).toBe(0);
    expect(rowShift(topRow([], 1000, 'normal'), 'normal', [{ x: 20, y: 0, width: 10, height: 10 }])).toBe(0);
    expect(rowShift(row, 'normal', [])).toBe(0);
  });
});

describe('newRowItem', () => {
  const zone = { ...ZONE, width: 1200, spacing: 'normal' as const, layoutMode: 'free' as const, layoutRule: 'off' as const };
  const { padding } = SPACING_GAPS.normal;

  it("puts a new one after the zone's row as its items lie in it, and moves the row's items back into it", () => {
    const items = [
      item({ id: 'q', kind: 'queue', ...QUEUE, x: 400, y: 300 }),
      item({ id: 'away', zoneId: 'y' }),
      item({ id: 'dragged', data: { placedByHand: true }, x: 900, y: 600 }),
    ];
    const made = newRowItem(zone, items, CLOCK)!;
    expect(made.at).toEqual({ x: padding + QUEUE.width + TOP_ROW_GAP, y: padding });
    expect(made.moved).toEqual(new Map([['q', { x: padding, y: padding }]]));
    expect(made.row.bottom).toBe(padding + Math.max(QUEUE.height, CLOCK.height));
  });

  it('moves nothing already in its place', () => {
    expect(newRowItem(zone, [item({ id: 'q', kind: 'queue', ...QUEUE, x: padding, y: padding })], CLOCK)!.moved.size).toBe(0);
  });

  it("steps past a sticky the user put along the top, and leaves the row's items where an arrange stepped them past it", () => {
    const items = [item({ id: 'c' }), sticky()];
    const laid = topRow([{ id: 'c', ...CLOCK }], 1200, 'normal', [STICKY]).positions.get('c')!;
    const arranged = [item({ id: 'c', ...laid }), sticky()];
    for (const layoutMode of ['shelves', 'clusters'] as const) {
      const made = newRowItem({ ...zone, layoutMode }, arranged, QUEUE)!;
      expect(made.moved.size).toBe(0);
      expect(overlaps({ ...made.at, ...QUEUE }, STICKY)).toBe(false);
      expect(made.at.x).toBeGreaterThanOrEqual(STICKY.x + STICKY.width);
    }
    // In a Lanes zone of a Free one too.
    expect(newRowItem({ ...zone, layoutRule: 'lanes' }, items, QUEUE)!.at.x).toBeGreaterThanOrEqual(STICKY.x + STICKY.width);
  });

  it('puts one in a Lanes zone in its row too, and none in a Spine zone, which lays itself out', () => {
    expect(newRowItem({ ...zone, layoutRule: 'lanes' }, [], CLOCK)!.at).toEqual({ x: padding, y: padding });
    expect(newRowItem({ ...zone, layoutRule: 'spine' }, [], CLOCK)).toBeUndefined();
  });
});

describe('rowItemPlan', () => {
  const zone = { ...ZONE, width: 1200, height: 500, spacing: 'normal' as const, layoutMode: 'free' as const, layoutRule: 'off' as const };
  const { padding } = SPACING_GAPS.normal;
  const tile = { id: 'agent', x: padding, y: 40, ...AGENT_TILE_SIZE };

  it('moves a Free zone\'s tiles and other items down together clear of the row, but one dragged, and grows it to hold them', () => {
    const items = [item({ id: 'note', kind: 'sticky', x: 400, y: 60, width: 200, height: 200 }), item({ id: 'dragged', kind: 'sticky', x: 700, y: 30, data: { placedByHand: true } })];
    const plan = rowItemPlan(zone, items, [tile], QUEUE)!;
    expect(plan.at).toEqual({ x: padding, y: padding });
    const shift = tilesTop({ bottom: padding + QUEUE.height }, 'normal') - PERCH_ROOM - (tile.y - PERCH_ROOM);
    expect(plan.tiles).toEqual(new Map([['agent', { x: tile.x, y: tile.y + shift }]]));
    expect(plan.items).toEqual(new Map([['note', { x: 400, y: 60 + shift }]]));
    expect(plan.height).toBe(Math.max(tile.y + tile.height, 60 + 200) + shift + padding);
  });

  it('moves nothing already clear of the row, and nothing in a zone laid out by mode or rule', () => {
    const low = { ...tile, y: 600 };
    expect(rowItemPlan(zone, [], [low], CLOCK)).toEqual({ at: { x: padding, y: padding }, items: new Map(), tiles: new Map(), height: 500 });
    expect(rowItemPlan({ ...zone, layoutMode: 'shelves' }, [], [tile], CLOCK)!.tiles.size).toBe(0);
    expect(rowItemPlan({ ...zone, layoutRule: 'lanes' }, [], [tile], CLOCK)!.tiles.size).toBe(0);
    expect(rowItemPlan({ ...zone, layoutRule: 'spine' }, [], [tile], CLOCK)).toBeUndefined();
  });

  it('steps past a sticky the user dragged along the top of a Free zone, which stays, and moves one never dragged down', () => {
    const dragged = sticky({ data: { placedByHand: true } });
    const items = [item({ id: 'c', x: 600, y: 400 }), dragged];
    const plan = rowItemPlan(zone, items, [], QUEUE)!;
    expect(plan.items.get('sticky')).toBeUndefined();
    expect(overlaps({ ...plan.at, ...QUEUE }, STICKY)).toBe(false);
    expect(overlaps({ ...plan.items.get('c')!, ...CLOCK }, STICKY)).toBe(false);
    const moved = rowItemPlan(zone, [item({ id: 'c', x: 600, y: 400 }), sticky()], [], QUEUE)!;
    expect(moved.items.get('sticky')!.y).toBeGreaterThan(STICKY.y);
    expect(moved.at).toEqual({ x: padding + CLOCK.width + TOP_ROW_GAP, y: padding });
  });

  it('moves a clock its zone places in the sidebar down with the rest, not into the row', () => {
    const items = [item({ id: 'clock', x: 400, y: 60 })];
    const plan = rowItemPlan({ ...zone, placements: { clocks: 'sidebar' } }, items, [tile], QUEUE)!;
    expect(plan.at).toEqual({ x: padding, y: padding });
    expect(plan.items.get('clock')!.y).toBe(60 + (plan.tiles.get('agent')!.y - tile.y));
  });
});
