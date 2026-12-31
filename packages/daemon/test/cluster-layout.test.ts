import { describe, expect, it } from 'vitest';
import { CLUSTER_PADDING, clusterWidth, droppedCluster, droppedTile, gridShape, islandShape, ISLAND_LABEL_ROOM, ISLAND_OUTSET, layoutClusters, unpinned, type ClusterInput, type ClusterLayout } from '../src/cluster-layout.ts';
import { DEFAULT_ZONE_SIZE, NO_CLUSTER_PLACES, type Agent, type ClusterPlaces } from '../src/protocol.ts';
import { CARD_GAP } from '../src/shelf-layout.ts';
import { agent, at, closed, crew, input, pr } from './shelf-fixtures.ts';

const clusters = (agents: Agent[], fields: Partial<ClusterInput> = {}) => layoutClusters({ ...input(agents, { pinned: new Set(['lead']) }), ...fields });
const find = (layout: ClusterLayout, key: string) => layout.clusters.find((cluster) => cluster.key === key)!;
/** Each drawn cluster's top-left, by key. */
const places = (layout: ClusterLayout) => Object.fromEntries(layout.clusters.filter((cluster) => cluster.placed).map((cluster) => [cluster.key, { x: cluster.x, y: cluster.y }]));
const apart = (layout: ClusterLayout, gap: number) => {
  const drawn = layout.clusters.filter((cluster) => cluster.placed);
  for (const [index, a] of drawn.entries()) {
    for (const b of drawn.slice(index + 1)) expect(a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x || a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y).toBe(true);
  }
};
const placed = (fields: Partial<ClusterPlaces>): ClusterPlaces => ({ ...NO_CLUSTER_PLACES, ...fields });
// Where clusters start in a crew's zone: inside its padding, under the head row and its gap.
const START = { x: 20, y: 44 + 136 + 40 };
// An island's first tile, from its top-left: its label, its outline's outset and the room for what perches.
const ISLAND_TOP = ISLAND_LABEL_ROOM + ISLAND_OUTSET + 24;
// The gap between islands: twice the gap between the tiles inside one.
const GAP = 48;
// A lone tile's block: inset as an island's tiles are.
const SOLO = ISLAND_OUTSET + 256 + ISLAND_OUTSET;

describe('islandShape and gridShape', () => {
  it('lays an island out in centred rows: 3 two over one, 4 a square, 5 three over two, 7 two, three, two', () => {
    const rows = (n: number) => Object.values(Object.groupBy(islandShape(n), (slot) => slot.v)).map((row) => row!.map((slot) => slot.u));
    expect(rows(1)).toEqual([[0]]);
    expect(rows(2)).toEqual([[0, 1]]);
    expect(rows(3)).toEqual([[0, 1], [0.5]]);
    expect(rows(4)).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(rows(5)).toEqual([
      [0, 1, 2],
      [0.5, 1.5],
    ]);
    expect(rows(7)).toEqual([
      [0.5, 1.5],
      [0, 1, 2],
      [0.5, 1.5],
    ]);
    expect(rows(10).map((row) => row.length)).toEqual([3, 3, 3, 1]);
  });

  it('lays a grid block out at most three across, 4 a square, 7 three, three and one', () => {
    const across = (n: number) => Object.values(Object.groupBy(gridShape(n), (slot) => slot.v)).map((row) => row!.length);
    expect(across(3)).toEqual([3]);
    expect(across(4)).toEqual([2, 2]);
    expect(across(5)).toEqual([3, 2]);
    expect(across(7)).toEqual([3, 3, 1]);
    expect(gridShape(7).at(-1)).toEqual({ u: 0, v: 2 });
  });
});

describe('layoutClusters as islands', () => {
  it("draws each unit of work's tiles as an island, what needs the user first, then Doing, Waiting and To do, under the head row", () => {
    const layout = clusters(crew());
    expect(layout.style).toBe('islands');
    expect(layout.head).toEqual([{ key: 'agent:lead', x: 20, y: 44 }]);
    expect(layout.start).toEqual(START);
    expect(layout.clusters.filter((cluster) => cluster.placed).map((cluster) => cluster.key)).toEqual(['issue:ACME-2', 'issue:ACME-1', 'agent:impl-3', 'agent:impl-4']);
    // In one row, a gap apart, in a wide zone.
    expect(places(layout)).toEqual({
      'issue:ACME-2': START,
      'issue:ACME-1': { x: START.x + SOLO + GAP, y: START.y },
      'agent:impl-3': { x: START.x + SOLO + GAP + 564 + GAP, y: START.y },
      'agent:impl-4': { x: START.x + SOLO + GAP + 564 + GAP + SOLO + GAP, y: START.y },
    });
    // Its implementer and reviewer side by side, room between them for the chip on the edge joining them, the outline
    // standing out round them, the label over it.
    const redirect = find(layout, 'issue:ACME-1');
    expect(redirect).toMatchObject({ solo: false, cell: { width: 256, height: 136 }, slots: [{ u: 0, v: 0 }, { u: 1, v: 0 }], mark: null });
    expect(redirect.tiles).toEqual([
      { key: 'agent:impl-1', x: redirect.x + ISLAND_OUTSET, y: redirect.y + ISLAND_TOP },
      { key: 'agent:rev-1', x: redirect.x + ISLAND_OUTSET + 256 + 24, y: redirect.y + ISLAND_TOP },
    ]);
    expect(redirect).toMatchObject({ width: 2 * ISLAND_OUTSET + 2 * 256 + 24, height: ISLAND_TOP + 136 + ISLAND_OUTSET });
    // A lone tile is its own group: no outline round it, nor label over it, but inset as an island's tiles are, so a
    // column's tiles share one left edge.
    const alone = find(layout, 'agent:impl-3');
    expect(alone.solo).toBe(true);
    expect(alone.tiles).toEqual([{ key: 'agent:impl-3', x: alone.x + ISLAND_OUTSET, y: alone.y + 24 }]);
    expect(alone).toMatchObject({ width: SOLO, height: 24 + 136 });
    expect(layout.arranged).toBe(false);
  });

  it("draws a unit whose other members are held in its tile as one tile, a huddle's helpers its card holds, yet counts them in its unit", () => {
    const ticket = { id: 'ACME-7', title: 'Huddle' } as Agent['issue'];
    const agents = [
      agent('chat-7', { issue: ticket, state: 'waiting', createdAt: at(1) }),
      agent('rev-7', { reviewOf: 'chat-7', state: 'running', ask: { question: 'Redis?' } as Agent['ask'], createdAt: at(2) }),
    ];
    const layout = layoutClusters({ ...input(agents), held: new Set(['rev-7']) });
    const [huddle] = layout.clusters;
    // Solo, as a lone tile is: no outline or label, so no frame round it; still its held helper's ask and stage.
    expect(huddle).toMatchObject({ solo: true, members: ['chat-7', 'rev-7'], slots: [{ u: 0, v: 0 }], needsYou: true });
    expect(huddle!.tiles).toEqual([{ key: 'agent:chat-7', x: huddle!.x + ISLAND_OUTSET, y: huddle!.y + 24 }]);
    expect(huddle).toMatchObject({ width: SOLO, height: 24 + 136 });
    // A unit with no tile drawn here at all takes no place.
    expect(layoutClusters({ ...input(agents), held: new Set(['chat-7', 'rev-7']) }).clusters).toEqual([]);
  });

  it.each(['islands', 'grid'] as const)('lines up a huddle holding its helpers with the lone tiles beside it, in %s', (style) => {
    const agents = [
      agent('chat-8', { issue: { id: 'ACME-8', title: 'Huddle' } as Agent['issue'], createdAt: at(1) }),
      agent('rev-8', { reviewOf: 'chat-8', createdAt: at(2) }),
      agent('lone-9', { createdAt: at(3) }),
      agent('lone-10', { createdAt: at(4) }),
    ];
    const layout = layoutClusters({ ...input(agents), style, held: new Set(['rev-8']), width: 4000 });
    const tiles = layout.clusters.map((cluster) => cluster.tiles[0]!);
    expect(layout.clusters.map((cluster) => cluster.solo)).toEqual([true, true, true]);
    // One row, every card at the same height, at one pitch.
    expect(new Set(tiles.map((tile) => tile.y)).size).toBe(1);
    const xs = tiles.map((tile) => tile.x).sort((a, b) => a - b);
    expect(xs[1]! - xs[0]!).toBe(xs[2]! - xs[1]!);
  });

  it('packs islands tight from the top left within the zone, a short one leaving room under it for the next', () => {
    const layout = clusters(crew(), { width: 960 });
    expect(places(layout)).toMatchObject({
      'issue:ACME-2': START,
      'issue:ACME-1': { x: START.x + SOLO + GAP, y: START.y },
      // Under the lone tile, which is shorter than the island beside it.
      'agent:impl-3': { x: START.x, y: START.y + 160 + GAP },
      'agent:impl-4': { x: START.x + SOLO + GAP, y: START.y + find(layout, 'issue:ACME-1').height + GAP },
    });
    apart(layout, GAP);
    for (const cluster of layout.clusters) expect(cluster.x + cluster.width).toBeLessThanOrEqual(960 - 20);
    expect(layout.size.width).toBeLessThanOrEqual(960);
  });

  it('gives every tile in an island one size, its largest', () => {
    const ticket = { id: 'ACME-9', title: 'Rate limits' } as Agent['issue'];
    const agents = [agent('impl-9', { issue: ticket, state: 'running', createdAt: at(1) }), agent('rev-9', { reviewOf: 'impl-9', state: 'running', createdAt: at(2) })];
    const layout = layoutClusters({ ...input(agents), sizeOf: (key) => (key === 'agent:rev-9' ? { width: 300, height: 180 } : { width: 256, height: 136 }) });
    const [island] = layout.clusters;
    expect(island!.cell).toEqual({ width: 300, height: 180 });
    expect(island!.tiles[1]!.x - island!.tiles[0]!.x).toBe(300 + 24);
  });

  it('keeps each island the user placed where it is, and new work takes the nearest free spot to the top left, moving nothing', () => {
    const kept = placed({ at: { 'agent:impl-4': { x: 1276, y: 0, byHand: true }, 'issue:ACME-2': { x: 0, y: 0 }, 'issue:ACME-1': { x: 332, y: 0 }, 'agent:impl-3': { x: 944, y: 0 } } });
    const before = clusters(crew(), { places: kept });
    expect(find(before, 'agent:impl-4')).toMatchObject({ x: START.x + 1276, y: START.y, mark: 'placed' });
    expect(find(before, 'issue:ACME-1').mark).toBeNull();
    expect(before.arranged).toBe(true);
    const after = clusters([...crew(), agent('impl-6', { state: 'needs-permission', createdAt: at(20) })], { places: kept });
    // Needs the user, but nothing shifts for it: it takes the free spot nearest the top left, under the first island.
    expect(places(after)).toEqual({ ...places(before), 'agent:impl-6': { x: START.x, y: START.y + 160 + GAP } });
  });

  it('moves a kept island that no longer fits, or now runs into another, to the nearest free spot', () => {
    // ACME-1 was kept where it now runs into ACME-2; impl-4 past the zone's edge.
    const layout = clusters(crew(), { places: placed({ at: { 'issue:ACME-2': { x: 0, y: 0 }, 'issue:ACME-1': { x: 100, y: 0 }, 'agent:impl-4': { x: 5000, y: 0 } } }) });
    expect(find(layout, 'issue:ACME-2')).toMatchObject(START);
    apart(layout, GAP);
    for (const cluster of layout.clusters) expect(cluster.x + cluster.width).toBeLessThanOrEqual(1600 - 20);
  });

  it('keeps an island the user placed by hand where it is when one only kept grows into it: the kept one steps aside', () => {
    const before = clusters(crew());
    const redirect = find(before, 'issue:ACME-1');
    const under = { x: redirect.x - START.x, y: redirect.y - START.y + redirect.height + GAP };
    const kept = placed({ at: { ...Object.fromEntries(Object.entries(places(before)).map(([key, point]) => [key, { x: point.x - START.x, y: point.y - START.y }])), 'agent:impl-3': { ...under, byHand: true } } });
    // Two more reviewers join the redirect, and its island grows down into impl-3's.
    const grown = [...crew(), agent('rev-1b', { reviewOf: 'impl-1', state: 'idle', createdAt: at(7) }), agent('rev-1c', { reviewOf: 'impl-1', state: 'idle', createdAt: at(8) })];
    const after = clusters(grown, { places: kept });
    expect(find(after, 'agent:impl-3')).toMatchObject({ x: START.x + under.x, y: START.y + under.y, mark: 'placed' });
    expect(find(after, 'issue:ACME-1').height).toBeGreaterThan(redirect.height);
    apart(after, GAP);
  });

  it('keeps an island laid out by hand as it was laid, a tile that left leaving its gap and one that joined taking a free slot', () => {
    const layout = clusters(crew(), { places: placed({ slots: { 'issue:ACME-1': { 'impl-1': { u: 2, v: 0 }, gone: { u: 3, v: 0 }, 'rev-1': { u: 4, v: 0 } } } }) });
    const redirect = find(layout, 'issue:ACME-1');
    // From its first column again, the gap kept.
    expect(redirect.slots).toEqual([
      { u: 0, v: 0 },
      { u: 2, v: 0 },
    ]);
    expect(redirect.mark).toBe('by-hand');
    expect(redirect.width).toBe(2 * ISLAND_OUTSET + 2 * 280 + 256);
    const joined = clusters([...crew(), agent('rev-1b', { reviewOf: 'impl-1', state: 'idle', createdAt: at(8) })], { places: placed({ slots: { 'issue:ACME-1': { 'impl-1': { u: 0, v: 0 }, 'rev-1': { u: 2, v: 0 } } } }) });
    expect(find(joined, 'issue:ACME-1').slots).toEqual([
      { u: 0, v: 0 },
      { u: 2, v: 0 },
      { u: 1, v: 0 },
    ]);
  });

  it("folds Done's clusters behind one line under the rest until shown, and keeps nothing placed for them", () => {
    const folded = clusters(crew(), { width: 900, places: placed({ at: { 'agent:closed-5': { x: 0, y: 0, byHand: true } } }) });
    expect(folded.doneLine).toMatchObject({ count: 1, shown: false, x: START.x });
    const bottom = Math.max(...folded.clusters.filter((cluster) => cluster.placed).map((cluster) => cluster.y + cluster.height));
    expect(folded.doneLine!.y).toBe(bottom + GAP);
    expect(find(folded, 'agent:closed-5').placed).toBe(false);
    expect(folded.arranged).toBe(false);
    expect(folded.size.height).toBe(folded.doneLine!.y + folded.doneLine!.height + 20);
    const shown = clusters(crew(), { width: 900, doneShown: true });
    const done = find(shown, 'agent:closed-5');
    expect(done).toMatchObject({ placed: true, x: START.x, y: shown.doneLine!.y + shown.doneLine!.height + CARD_GAP, mark: null });
    expect(done.tiles).toEqual([{ key: 'agent:closed-5', x: START.x, y: done.y + 24 }]);
  });

  it('lists Done newest first and keeps its places while folded, so a jump knows where each goes', () => {
    const agents = [1, 2, 3, 4, 5, 6].map((n) => agent(`closed-${n}`, { ...closed, endedAt: at(30 + n), createdAt: at(n) }));
    const folded = layoutClusters(input(agents, { width: 500 }));
    const shown = layoutClusters(input(agents, { width: 500, doneShown: true }));
    expect(shown.clusters.map((cluster) => cluster.key)).toEqual(['agent:closed-6', 'agent:closed-5', 'agent:closed-4', 'agent:closed-3', 'agent:closed-2', 'agent:closed-1']);
    expect(new Set(shown.clusters.map((cluster) => cluster.y)).size).toBe(3);
    expect(folded.clusters.map(({ x, y, tiles }) => ({ x, y, tiles }))).toEqual(shown.clusters.map(({ x, y, tiles }) => ({ x, y, tiles })));
  });

  it('lays out the same board the same way, whatever order it is listed in', () => {
    const kept = placed({ at: { 'agent:impl-3': { x: 0, y: 0, byHand: true } } });
    expect(clusters(crew().toReversed(), { places: kept })).toEqual(clusters(crew(), { places: kept }));
  });
});

describe('a cluster whose pull request merged', () => {
  const merged = { finishedAt: at(3), pullRequests: [pr('merged')] };

  it('stays drawn while its agent is stopped mid-turn, at a permission prompt or on a question', () => {
    const asking = clusters([agent('a', { ...merged, state: 'needs-permission' })]);
    expect(find(asking, 'agent:a')).toMatchObject({ stage: 'doing', needsYou: true, placed: true });
    expect(asking.doneLine).toBeNull();

    const question = clusters([agent('a', { ...merged, state: 'waiting', askingMidTurn: true })]);
    expect(find(question, 'agent:a')).toMatchObject({ stage: 'doing', placed: true });
    expect(question.doneLine).toBeNull();
  });

  it('folds into Done once its agent waits at its prompt, its turn over', () => {
    const over = clusters([agent('a', { ...merged, state: 'waiting' })]);
    expect(find(over, 'agent:a')).toMatchObject({ stage: 'done', placed: false });
    expect(over.doneLine).toMatchObject({ count: 1 });
  });
});

describe('layoutClusters as a grid', () => {
  it('packs blocks in rows by status, in a dashed outline, 40 apart', () => {
    const layout = clusters(crew(), { style: 'grid' });
    const redirect = find(layout, 'issue:ACME-1');
    expect(places(layout)).toEqual({
      'issue:ACME-2': START,
      'issue:ACME-1': { x: START.x + 256 + 40, y: START.y },
      'agent:impl-3': { x: START.x + 256 + 40 + redirect.width + 40, y: START.y },
      'agent:impl-4': { x: START.x + 256 + 40 + redirect.width + 40 + 256 + 40, y: START.y },
    });
    expect(redirect.tiles[0]).toEqual({ key: 'agent:impl-1', x: redirect.x + CLUSTER_PADDING, y: redirect.y + CLUSTER_PADDING + 16 + 24 });
    expect(redirect.width).toBe(2 * CLUSTER_PADDING + 2 * 256 + 24);
  });

  it('keeps a pinned block where it was pinned and packs the rest round it, by status', () => {
    const layout = clusters(crew(), { style: 'grid', places: placed({ at: { 'agent:impl-4': { x: 0, y: 0, byHand: true } } }) });
    expect(find(layout, 'agent:impl-4')).toMatchObject({ ...START, mark: 'pinned' });
    expect(find(layout, 'issue:ACME-2')).toMatchObject({ x: START.x + 256 + 40, y: START.y });
    apart(layout, 40);
    expect(layout.arranged).toBe(true);
  });

  it('steps a pinned block that another pinned one grows into aside, to the nearest free cell of the tile grid', () => {
    const before = clusters(crew(), { style: 'grid', places: placed({ at: { 'issue:ACME-1': { x: 0, y: 0, byHand: true } } }) });
    const beside = { x: find(before, 'issue:ACME-1').width + 40, y: 0 };
    const pins = placed({ at: { 'issue:ACME-1': { x: 0, y: 0, byHand: true }, 'agent:impl-3': { ...beside, byHand: true } } });
    const grown = [...crew(), agent('rev-1b', { reviewOf: 'impl-1', state: 'idle', createdAt: at(7) })];
    const after = clusters(grown, { style: 'grid', places: pins });
    expect(find(after, 'issue:ACME-1')).toMatchObject(START);
    const stepped = find(after, 'agent:impl-3');
    expect(stepped.mark).toBe('pinned');
    expect((stepped.x - START.x) % 280).toBe(0);
    expect((stepped.y - START.y) % 184).toBe(0);
    apart(after, 40);
  });

  it("lays a block's tiles out in the user's order, a tile not in it after", () => {
    const layout = clusters(crew(), { style: 'grid', places: placed({ order: { 'issue:ACME-1': ['rev-1', 'gone'] } }) });
    const redirect = find(layout, 'issue:ACME-1');
    expect(redirect.tiles.map((tile) => tile.key)).toEqual(['agent:rev-1', 'agent:impl-1']);
    expect(redirect.mark).toBe('order');
  });

  it("keeps each style's places to itself: a grid ignores an island's slots", () => {
    const layout = clusters(crew(), { style: 'grid', places: placed({ slots: { 'issue:ACME-1': { 'impl-1': { u: 0, v: 1 } } } }) });
    expect(find(layout, 'issue:ACME-1').slots).toEqual(gridShape(2));
  });
});

describe('droppedCluster', () => {
  it('as islands, keeps the island where it is dropped, inside the zone, and every other where it is, from then on', () => {
    const layout = clusters(crew());
    const after = droppedCluster(layout, NO_CLUSTER_PLACES, 'agent:impl-4', { x: START.x + 1300.4, y: START.y - 50 })!;
    expect(after.at).toEqual({ 'agent:impl-4': { x: 1276, y: 0, byHand: true }, 'issue:ACME-2': { x: 0, y: 0 }, 'issue:ACME-1': { x: 332, y: 0 }, 'agent:impl-3': { x: 944, y: 0 } });
    expect(find(clusters(crew(), { places: after }), 'agent:impl-4')).toMatchObject({ x: START.x + 1276, y: START.y });
  });

  it('as islands, steps an island in the way aside to the nearest free spot, and keeps the drop inside the zone', () => {
    const layout = clusters(crew());
    const after = droppedCluster(layout, NO_CLUSTER_PLACES, 'agent:impl-4', START)!;
    expect(after.at['agent:impl-4']).toEqual({ x: 0, y: 0, byHand: true });
    expect(after.at['issue:ACME-2']).toEqual({ x: 0, y: 160 + GAP });
    expect(after.at['issue:ACME-1']).toEqual({ x: 332, y: 0 });
    apart(clusters(crew(), { places: after }), GAP);
    expect(droppedCluster(layout, NO_CLUSTER_PLACES, 'agent:impl-4', { x: 9000, y: 0 })!.at['agent:impl-4']).toEqual({ x: 1560 - SOLO, y: 0, byHand: true });
  });

  it('as islands, moves only the islands the drop lands on, each once to the nearest free spot, and the rest stay put', () => {
    const lone = Array.from({ length: 8 }, (_, n) => agent(`solo-${n}`, { state: 'running', createdAt: at(n) }));
    const layout = clusters(lone, { width: 700 });
    const drawn = layout.clusters.filter((cluster) => cluster.placed);
    const dropped = drawn[0]!;
    const to = { x: dropped.x + 140, y: dropped.y + 90 };
    const after = droppedCluster(layout, NO_CLUSTER_PLACES, dropped.key, to)!;
    const box = { x: to.x, y: to.y, width: dropped.width, height: dropped.height };
    const near = (other: { x: number; y: number; width: number; height: number }) =>
      other.x < box.x + box.width + GAP && box.x < other.x + other.width + GAP && other.y < box.y + box.height + GAP && box.y < other.y + other.height + GAP;
    const inTheWay = drawn.filter((cluster) => cluster !== dropped && near(cluster));
    expect(inTheWay.length).toBeGreaterThan(0);
    for (const cluster of drawn) {
      if (cluster === dropped || inTheWay.includes(cluster)) continue;
      expect(after.at[cluster.key]).toEqual({ x: cluster.x - layout.start.x, y: cluster.y - layout.start.y });
    }
    apart(clusters(lone, { width: 700, places: after }), GAP);
  });

  it('in a grid, snaps the block to the tile grid and pins it; unpinning lets it pack again', () => {
    const layout = clusters(crew(), { style: 'grid' });
    const after = droppedCluster(layout, NO_CLUSTER_PLACES, 'agent:impl-4', { x: START.x + 300, y: START.y + 150 })!;
    expect(after.at).toEqual({ 'agent:impl-4': { x: 280, y: 184, byHand: true } });
    expect(unpinned(after, 'agent:impl-4')).toEqual(NO_CLUSTER_PLACES);
  });

  it('in a grid, pins a block dropped on another pin in the nearest free cell, so pins never overlap', () => {
    const first = droppedCluster(clusters(crew(), { style: 'grid' }), NO_CLUSTER_PLACES, 'agent:impl-4', { x: START.x + 600, y: START.y + 400 })!;
    const layout = clusters(crew(), { style: 'grid', places: first });
    const pin = find(layout, 'agent:impl-4');
    const after = droppedCluster(layout, first, 'agent:impl-3', { x: pin.x, y: pin.y })!;
    expect(after.at['agent:impl-4']).toEqual(first.at['agent:impl-4']);
    expect(after.at['agent:impl-3']).not.toEqual(first.at['agent:impl-4']);
    expect(after.at['agent:impl-3']!.x % 280).toBe(0);
    expect(after.at['agent:impl-3']!.y % 184).toBe(0);
    apart(clusters(crew(), { style: 'grid', places: after }), 40);
  });

  it("places none of Done's", () => {
    expect(droppedCluster(clusters(crew(), { doneShown: true }), NO_CLUSTER_PLACES, 'agent:closed-5', START)).toBeNull();
  });
});

describe('droppedTile', () => {
  it('as islands, puts the tile in the free slot along its island nearest the drop, the island growing to hug it, nothing else moving', () => {
    const layout = clusters(crew());
    const redirect = find(layout, 'issue:ACME-1');
    const after = droppedTile(layout, NO_CLUSTER_PLACES, 'agent:rev-1', { x: redirect.tiles[0]!.x + 150, y: redirect.tiles[0]!.y + 170 })!;
    expect(after.slots).toEqual({ 'issue:ACME-1': { 'impl-1': { u: 0, v: 0 }, 'rev-1': { u: 0.5, v: 1 } } });
    const relaid = clusters(crew(), { places: after });
    const hugging = find(relaid, 'issue:ACME-1');
    expect(hugging.mark).toBe('by-hand');
    expect(hugging.tiles).toEqual([redirect.tiles[0], { key: 'agent:rev-1', x: redirect.tiles[0]!.x + 140, y: redirect.tiles[0]!.y + 24 + 136 + 24 }]);
    for (const key of ['issue:ACME-2', 'agent:impl-3', 'agent:impl-4']) expect(find(relaid, key)).toMatchObject(places(layout)[key]!);
  });

  it('as islands, keeps every tile where it is when one goes left of the rest: the island grows to the left', () => {
    const layout = clusters(crew());
    const redirect = find(layout, 'issue:ACME-1');
    const after = droppedTile(layout, NO_CLUSTER_PLACES, 'agent:impl-1', { x: redirect.tiles[1]!.x - 140, y: redirect.tiles[1]!.y + 184 })!;
    const relaid = find(clusters(crew(), { places: after }), 'issue:ACME-1');
    expect(relaid.tiles.find((tile) => tile.key === 'agent:rev-1')).toEqual(redirect.tiles[1]);
    expect(droppedTile(layout, NO_CLUSTER_PLACES, 'agent:impl-1', redirect.tiles[0]!)).toBeNull();
    expect(droppedTile(layout, NO_CLUSTER_PLACES, 'agent:impl-3', START)).toBeNull();
  });

  it("as islands, at the zone's left edge, takes the nearest slot that keeps the island's other tiles where they are", () => {
    const edge = placed({ at: { 'issue:ACME-1': { x: 0, y: 0, byHand: true } } });
    const layout = clusters(crew(), { places: edge });
    const redirect = find(layout, 'issue:ACME-1');
    expect(redirect.x).toBe(START.x);
    // Left of and under impl-1: past the zone's edge, so it goes under it instead.
    const after = droppedTile(layout, edge, 'agent:rev-1', { x: redirect.tiles[0]!.x - 140, y: redirect.tiles[0]!.y + 184 })!;
    expect(after.slots['issue:ACME-1']).toEqual({ 'impl-1': { u: 0, v: 0 }, 'rev-1': { u: 0, v: 1 } });
    const relaid = find(clusters(crew(), { places: after }), 'issue:ACME-1');
    expect(relaid.tiles[0]).toEqual(redirect.tiles[0]);
  });

  it("in a grid, moves the tile to the slot nearest the drop and keeps the block's order", () => {
    const layout = clusters(crew(), { style: 'grid' });
    const redirect = find(layout, 'issue:ACME-1');
    const after = droppedTile(layout, NO_CLUSTER_PLACES, 'agent:rev-1', { x: redirect.tiles[0]!.x + 30, y: redirect.tiles[0]!.y })!;
    expect(after.order).toEqual({ 'issue:ACME-1': ['rev-1', 'impl-1'] });
    expect(after.at).toEqual({});
  });
});

describe("clusters under the zone's top row", () => {
  // A zone's clocks, queues and to-do lists: one line ends 116 px down at normal spacing, two lines 228.
  const oneLine = 116;
  const twoLines = oneLine + 16 + 96;

  it('starts the head row under it and the islands under that', () => {
    const layout = clusters(crew(), { rowBottom: oneLine });
    expect(layout.head).toEqual([{ key: 'agent:lead', x: 20, y: oneLine + 40 }]);
    expect(layout.start).toEqual({ x: 20, y: oneLine + 40 + 136 + 40 });
    expect(Math.min(...layout.clusters.filter((cluster) => cluster.placed).map((cluster) => cluster.y))).toBe(layout.start.y);
    const headless = layoutClusters(input(crew(), { rowBottom: oneLine }));
    expect(headless.start.y).toBe(oneLine + 40);
  });

  it('keeps an island placed by hand under it as it wraps to a second line, moved down with the rest', () => {
    const before = clusters(crew(), { rowBottom: oneLine });
    const kept = droppedCluster(before, NO_CLUSTER_PLACES, 'agent:impl-4', { x: before.start.x + 300, y: before.start.y + 150 })!;
    const was = find(clusters(crew(), { rowBottom: oneLine, places: kept }), 'agent:impl-4');
    const after = clusters(crew(), { rowBottom: twoLines, places: kept });
    expect(after.start.y - before.start.y).toBe(twoLines - oneLine);
    expect(find(after, 'agent:impl-4')).toMatchObject({ x: was.x, y: was.y + twoLines - oneLine });
    for (const cluster of after.clusters.filter((each) => each.placed)) expect(cluster.y, cluster.key).toBeGreaterThanOrEqual(twoLines + 40);
  });

  it('puts an island dropped over the row back under it', () => {
    const layout = clusters(crew(), { rowBottom: twoLines });
    const kept = droppedCluster(layout, NO_CLUSTER_PLACES, 'agent:impl-4', { x: layout.start.x + 300, y: 0 })!;
    expect(find(clusters(crew(), { rowBottom: twoLines, places: kept }), 'agent:impl-4').y).toBe(layout.start.y);
  });

  it('draws as before with no row', () => {
    expect(clusters(crew(), { rowBottom: null })).toEqual(clusters(crew()));
  });
});

describe('clusterWidth', () => {
  /** `n` lone agents, each its own unit of work. */
  const lone = (n: number) => Array.from({ length: n }, (_, at) => agent(`a${at}`));
  const solo = (n: number, style: 'islands' | 'grid') => input(lone(n), { width: 0, style } as Partial<ClusterInput>) as ClusterInput;
  /** The clusters laid out at the width worked out from them, and how many share the top row. */
  const fitted = (n: number, style: 'islands' | 'grid') => {
    const width = clusterWidth(solo(n, style));
    const layout = layoutClusters({ ...solo(n, style), width });
    const across = layout.clusters.filter((cluster) => cluster.y === layout.clusters[0]!.y).length;
    return { width, layout, across };
  };

  for (const style of ['islands', 'grid'] as const) {
    it(`never narrows as units are added one by one, so the zone never creeps towards one column (${style})`, () => {
      let before = fitted(1, style);
      for (let n = 2; n <= 16; n += 1) {
        const now = fitted(n, style);
        expect(now.width).toBeGreaterThanOrEqual(before.width);
        expect(now.across).toBeGreaterThanOrEqual(before.across);
        before = now;
      }
      expect(before.across).toBeGreaterThanOrEqual(4);
    });

    it(`wraps its clusters within that width, short of room for another unit, so a fit to them leaves no strip (${style})`, () => {
      for (let n = 1; n <= 16; n += 1) {
        const { width, layout } = fitted(n, style);
        const widest = Math.max(...layout.clusters.map((cluster) => cluster.width));
        expect(layout.size.width).toBeLessThanOrEqual(width);
        if (n > 4) expect(width - layout.size.width).toBeLessThan(widest + layout.gap);
      }
    });

    it(`fills a new zone's width before it wraps a cluster to a second row, so the zone it is fitted to leaves no strip (${style})`, () => {
      for (let n = 1; n <= 16; n += 1) {
        const { layout } = fitted(n, style);
        const rows = new Set(layout.clusters.map((cluster) => cluster.y)).size;
        if (rows > 1) expect(layout.size.width, `${n} units`).toBeGreaterThanOrEqual(DEFAULT_ZONE_SIZE.width);
      }
    });

    it(`never draws a whole unit narrower as units of mixed sizes and states join, in whatever order they sort (${style})`, () => {
      const states = ['running', 'idle', 'needs-permission', 'running', 'waiting', 'idle', 'running'] as const;
      /** A unit of `size`: an implementer and its reviewers. */
      const unit = (u: number, size: number, state: Agent['state']): Agent[] => [
        agent(`i${u}`, { role: 'implementer', issue: { id: `X-${u}`, title: `Unit ${u}` } as Agent['issue'], state, createdAt: at(7 - u) }),
        ...Array.from({ length: size - 1 }, (_, r) => agent(`r${u}-${r}`, { role: 'reviewer', reviewOf: `i${u}`, state: 'idle', createdAt: at(7 - u) })),
      ];
      // The second: units of 2, 1 and 2, all running, newest first. The width it wraps at steps back on the third
      // (the widening that filled a new zone's width for two gives way to the width from their room), but what it
      // draws does not.
      const joins = [
        { sizes: [3, 2, 2, 3, 1, 1, 1], state: (u: number) => states[u % states.length]! },
        { sizes: [2, 1, 2], state: () => 'running' as const },
      ];
      for (const { sizes, state } of joins) {
        let before: number | undefined;
        for (let n = 1; n <= sizes.length; n += 1) {
          const crewOf = input(sizes.slice(0, n).flatMap((size, u) => unit(u, size, state(u))), { width: 0, style } as Partial<ClusterInput>) as ClusterInput;
          const layout = layoutClusters({ ...crewOf, width: clusterWidth(crewOf) });
          const widest = Math.max(...layout.clusters.map((cluster) => cluster.width));
          // What it draws may wrap a little sooner as the order changes, but never by a whole unit.
          if (before !== undefined) expect(before - layout.size.width, `${sizes.slice(0, n)}`).toBeLessThan(widest + layout.gap);
          before = layout.size.width;
        }
      }
    });

    it(`grows back and shrinks again as a unit comes and goes, the same every way round (${style})`, () => {
      expect(clusterWidth(solo(8, style))).toBe(fitted(8, style).width);
      expect(clusterWidth(solo(7, style))).toBeLessThanOrEqual(clusterWidth(solo(8, style)));
      expect(clusterWidth(solo(9, style))).toBeGreaterThanOrEqual(clusterWidth(solo(8, style)));
    });

    it(`is laid out landscape, a few units across rather than one long row (${style})`, () => {
      const { layout } = fitted(9, style);
      expect(layout.size.width).toBeGreaterThan(layout.size.height);
      expect(fitted(9, style).across).toBeLessThan(9);
    });
  }

  it('keeps an island the user placed where it was put, however far right', () => {
    const agents = lone(3);
    const kept = placed({ at: { 'agent:a2': { x: 1400, y: 0, byHand: true } } });
    const width = clusterWidth({ ...solo(3, 'islands'), agents, places: kept });
    const layout = layoutClusters({ ...solo(3, 'islands'), agents, places: kept, width });
    // Inside the zone's padding, where it was put.
    expect(find(layout, 'agent:a2').x).toBe(20 + 1400);
    expect(width).toBeGreaterThanOrEqual(layout.size.width);
  });

  it('is never narrower than a new zone, nor than its head row', () => {
    expect(clusterWidth(solo(1, 'islands'))).toBe(DEFAULT_ZONE_SIZE.width);
    const heads = Array.from({ length: 5 }, (_, at) => `shell:${at}`);
    expect(clusterWidth({ ...solo(1, 'islands'), heads })).toBeGreaterThanOrEqual(5 * 256);
  });
});
