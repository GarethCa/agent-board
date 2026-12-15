import { describe, expect, it } from 'vitest';
import type { Agent, BoardItem, ClusterPlaces, Zone } from '@agent-board/daemon/protocol';
import { itemNode } from './items/items';
import { clusterMoved, clusterTileDrops, clusterTileMoved, foldedStack, islandJoins, laidOutTile, pinnedLead, withClusterDraft, withShelves, type ShelfView, type ShelvesChoice } from './shelves';
import type { TileNodeType } from './tile';
import type { BoardNode } from './tiles';
import { freedFrom, withFreed } from './use-shelves';
import { nudgedTiles } from './use-tile-moves';
import { zoneNode, type ZoneNodeType } from './ZoneNode';

const T0 = '2026-01-05T09:00:00.000Z';

const zone = (id: string, layoutMode: Zone['layoutMode']): Zone =>
  ({ id, kind: 'unbound', name: id, x: 0, y: 0, width: 720, height: 480, spacing: 'normal', layoutMode, repoRoot: null, lanes: null, placements: {}, handPlaced: [] }) as unknown as Zone;

function agent(sessionId: string, fields: Partial<Agent> = {}): Agent {
  return {
    sessionId,
    name: sessionId,
    zoneId: 'z',
    branch: `${sessionId}-a1b2c3`,
    reviews: null,
    reviewOf: null,
    role: null,
    roleName: null,
    master: false,
    spawnedBy: null,
    orphanedFrom: null,
    huddle: null,
    huddleChat: false,
    issue: null,
    state: 'running',
    endedAt: null,
    exitCode: null,
    shellSessionId: null,
    shellHarness: null,
    permissions: [],
    ask: null,
    plan: null,
    flag: null,
    ledBy: null,
    seen: false,
    pullRequests: [],
    finishedAt: null,
    lastMessage: null,
    createdAt: T0,
    ...fields,
  } as Agent;
}

/** A tile node for `id` (`agent:…`, `shell:…`) in zone `z`, saved at `x`, `y`. */
const tile = (id: string, x: number, y: number, parentId = 'z'): TileNodeType => ({ id, type: 'tile', parentId, position: { x, y }, width: 256, height: 136, draggable: true, data: { label: id, harness: null } });

const note = (id: string, about: string): BoardNode =>
  itemNode({ id, kind: 'agent-note', zoneId: 'z', x: 900, y: 40, width: 240, height: 96, rotation: 0, z: null, data: { text: 'hi', agent: { sessionId: 'lead', name: 'lead' }, about } } as unknown as BoardItem) as BoardNode;

const none: ShelvesChoice = { freed: new Set(), doneShown: new Set(), open: null };
const agents = [agent('lead', {}), agent('worker', { spawnedBy: 'lead' }), agent('other', { zoneId: 'free-zone' })];
const board = (): BoardNode[] => [
  zoneNode(zone('z', 'shelves')),
  zoneNode(zone('free-zone', 'free')),
  tile('agent:lead', 600, 300),
  tile('agent:worker', 40, 40),
  tile('shell:s1', 400, 400),
  tile('agent:other', 40, 40, 'free-zone'),
  note('n1', 'worker'),
];

const byId = (nodes: readonly BoardNode[], id: string) => nodes.find((node) => node.id === id)!;
const shelvesOf = (nodes: readonly BoardNode[]) => (byId(nodes, 'z') as ZoneNodeType).data.shelves as ShelfView;

describe('withShelves', () => {
  it('pins the lead and the shells in the head row and folds every other agent, and its notes, into its card', () => {
    const drawn = withShelves(board(), { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'agent:lead')).toMatchObject({ position: { x: 20, y: 44 }, draggable: false });
    expect(byId(drawn, 'shell:s1')).toMatchObject({ position: { x: 20 + 256 + 16, y: 44 }, draggable: false });
    expect(byId(drawn, 'agent:worker').hidden).toBe(true);
    expect(byId(drawn, 'item:n1').hidden).toBe(true);
    const view = shelvesOf(drawn);
    expect(view.stacks).toMatchObject([{ key: 'agent:worker', stage: 'doing', notes: 1, agents: [{ sessionId: 'worker' }] }]);
    // The zone is drawn as big as its shelves, never smaller than it was saved.
    const node = byId(drawn, 'z');
    expect(node.width).toBe(Math.max(720, view.size.width));
    expect(node.height).toBe(Math.max(480, view.size.height));
  });

  it('lays its shelves out at the width it is being resized to, and says the least size they fit', () => {
    const resizing = (width: number) =>
      board().map((node) => (node.id === 'z' ? ({ ...node, width, resizing: true } as BoardNode) : node));
    const wide = shelvesOf(withShelves(resizing(1600), { agents, links: [], shows: 'explicit', choice: none }));
    const narrow = shelvesOf(withShelves(resizing(720), { agents, links: [], shows: 'explicit', choice: none }));
    // Wide, the four shelves sit in one row; narrower, they stack in two.
    expect(new Set(wide.shelves.map((shelf) => shelf.y)).size).toBe(1);
    expect(new Set(narrow.shelves.map((shelf) => shelf.y)).size).toBe(2);
    // Let go, it lays out at its saved width again.
    const saved = shelvesOf(withShelves(board(), { agents, links: [], shows: 'explicit', choice: none }));
    expect(saved.shelves).toEqual(narrow.shelves);
    // As narrow as its shelves go, and as tall as they are at that width.
    const drawn = byId(withShelves(resizing(1600), { agents, links: [], shows: 'explicit', choice: none }), 'z') as ZoneNodeType;
    expect(drawn.data.fits).toEqual({ width: expect.any(Number), height: wide.size.height });
    expect(drawn.data.fits!.width).toBeLessThanOrEqual(narrow.size.width);
    expect(drawn.width).toBe(1600);
  });

  it('let go, is drawn from its saved size, not from a size the resizer left on its node after the size it saved', () => {
    const left = board().map((node) => (node.id === 'z' ? ({ ...node, width: 1500, height: 2000, measured: { width: 1500, height: 2000 } } as BoardNode) : node));
    const drawn = byId(withShelves(left, { agents, links: [], shows: 'explicit', choice: none }), 'z') as ZoneNodeType;
    const saved = byId(withShelves(board(), { agents, links: [], shows: 'explicit', choice: none }), 'z') as ZoneNodeType;
    expect({ width: drawn.width, height: drawn.height }).toEqual({ width: saved.width, height: saved.height });
    expect(drawn.width).toBeLessThan(1500);
    // Measured at it too: React Flow resizes from the measured size it is handed, and one edge keeps the other side's.
    expect(drawn.measured).toEqual({ width: drawn.width, height: drawn.height });
    // Neither selected nor being resized, its resizer doesn't show: no second layout for its least size.
    expect(drawn.data.fits).toBeUndefined();
    const selected = board().map((node) => (node.id === 'z' ? ({ ...node, selected: true } as BoardNode) : node));
    expect((byId(withShelves(selected, { agents, links: [], shows: 'explicit', choice: none }), 'z') as ZoneNodeType).data.fits).toBeDefined();
  });

  it('lays its clusters out at the width it is being resized to too', () => {
    const clustered = (width: number) =>
      board().map((node) => (node.id === 'z' ? ({ ...zoneNode(zone('z', 'clusters')), width, resizing: true } as BoardNode) : node));
    const drawn = byId(withShelves(clustered(1400), { agents, links: [], shows: 'explicit', choice: none }), 'z') as ZoneNodeType;
    expect(drawn.data.clusters).toBeDefined();
    expect(drawn.width).toBe(1400);
    expect(drawn.data.fits!.height).toBe(drawn.data.clusters!.size.height);
  });

  it('leaves a free zone, and every saved place, as they were', () => {
    const before = board();
    const drawn = withShelves(before, { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'agent:other')).toBe(byId(before, 'agent:other'));
    expect(byId(drawn, 'free-zone')).toBe(byId(before, 'free-zone'));
    // What is saved for each tile is its agent's, never the node's drawn place.
    expect(byId(before, 'agent:lead').position).toEqual({ x: 600, y: 300 });
  });

  it('fans the open stack out below the shelves, and puts a freed lead on the shelves', () => {
    const open = withShelves(board(), { agents, links: [], shows: 'explicit', choice: { ...none, open: { zoneId: 'z', key: 'agent:worker' } } });
    const card = shelvesOf(open).stacks[0]!;
    // Below the shelves, from its card's left: over no card.
    expect(byId(open, 'agent:worker')).toMatchObject({ position: { x: card.x, y: shelvesOf(open).fanTop }, draggable: false, zIndex: 6 });
    expect(byId(open, 'agent:worker').hidden).toBeUndefined();
    expect(shelvesOf(open).open).toBe('agent:worker');

    const freed = withShelves(board(), { agents, links: [], shows: 'explicit', choice: { ...none, freed: new Set(['lead']) } });
    expect(byId(freed, 'agent:lead').hidden).toBe(true);
    expect(shelvesOf(freed).stacks.map((stack) => stack.key).sort()).toEqual(['agent:lead', 'agent:worker']);
  });
});

describe('a lanes area of its own', () => {
  const lanes = { x: 100, y: 50, width: 720, height: 480 };
  /** Zone `z` 1400 wide with its lanes area, the shell put in its free area (`free`) and the rest in its lanes. */
  const withLanes = (fields: Partial<ZoneNodeType> = {}, free = ['shell:s1']): BoardNode[] =>
    board().map((node) => {
      if (node.id === 'z') return { ...zoneNode({ ...zone('z', 'shelves'), width: 1400, height: 700, lanes, free }), ...fields } as BoardNode;
      if (node.id === 'shell:s1') return tile('shell:s1', 1000, 600);
      if (node.id === 'agent:worker') return tile('agent:worker', 200, 200);
      return node;
    });
  const draw = (nodes: BoardNode[], lanesDraft: { zoneId: string; lanes: typeof lanes } | null = null) =>
    withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none, lanesDraft });

  it('lays its lanes out inside it, from its corner, and leaves a tile in the free area where it was put', () => {
    const drawn = draw(withLanes());
    expect(byId(drawn, 'agent:lead')).toMatchObject({ position: { x: 100 + 20, y: 50 + 44 }, draggable: false });
    expect(shelvesOf(drawn).origin).toEqual({ x: 100, y: 50 });
    // The shell keeps its place, draggable, in no lane.
    expect(byId(drawn, 'shell:s1')).toMatchObject({ position: { x: 1000, y: 600 }, draggable: true });
    expect(shelvesOf(drawn).head.map((place) => place.key)).not.toContain('shell:s1');
    // Its lanes are as wide as its lanes area, not the zone.
    expect(shelvesOf(drawn).shelves).toEqual(shelvesOf(draw(board())).shelves);
    expect(laidOutTile(byId(drawn, 'shell:s1') as TileNodeType, drawn)).toBe(false);
    expect(laidOutTile(byId(drawn, 'agent:lead') as TileNodeType, drawn)).toBe(true);
  });

  it('lays out a tile it was never told is free, wherever it was saved or slotted: a new one, say', () => {
    // Saved outside the lanes area, left of it where a new tile is slotted, or right of it, but never put there.
    for (const at of [{ x: 20, y: 44 }, { x: 1000, y: 600 }]) {
      const drawn = draw(withLanes({}, []).map((node) => (node.id === 'shell:s1' ? tile('shell:s1', at.x, at.y) : node)));
      expect(shelvesOf(drawn).head.map((place) => place.key)).toContain('shell:s1');
      expect(laidOutTile(byId(drawn, 'shell:s1') as TileNodeType, drawn)).toBe(true);
    }
    // Marked free, it stays where it was put, even inside where the lanes area has grown to since.
    const swallowed = draw(withLanes({}, ['shell:s1']).map((node) => (node.id === 'shell:s1' ? tile('shell:s1', 300, 200) : node)));
    expect(byId(swallowed, 'shell:s1')).toMatchObject({ position: { x: 300, y: 200 }, draggable: true });
    // And the lanes filling the zone again lay it out.
    const filled = draw(withLanes().map((node) => (node.id === 'z' ? ({ ...zoneNode({ ...zone('z', 'shelves'), width: 1400, height: 700, free: ['shell:s1'] }) } as BoardNode) : node)));
    expect(shelvesOf(filled).head.map((place) => place.key)).toContain('shell:s1');
  });

  it('selected, says where its lanes area is drawn and the least it can go, and holds it in the zone', () => {
    const drawn = byId(draw(withLanes({ selected: true })), 'z') as ZoneNodeType;
    const view = drawn.data.shelves!;
    expect(drawn.data.lanesArea).toEqual({
      area: { ...lanes, width: Math.max(720, view.size.width), height: Math.max(480, view.size.height) },
      fits: { width: expect.any(Number), height: view.size.height },
    });
    expect(drawn.data.fits!.width).toBeGreaterThanOrEqual(lanes.x + drawn.data.lanesArea!.area.width);
    expect(drawn.data.fits!.height).toBeGreaterThanOrEqual(lanes.y + drawn.data.lanesArea!.area.height);
    // Filling the zone, its lanes area is the zone.
    const plain = byId(draw(board().map((node) => (node.id === 'z' ? ({ ...node, selected: true } as BoardNode) : node))), 'z') as ZoneNodeType;
    expect(plain.data.lanesArea!.area).toEqual({ x: 0, y: 0, width: plain.width, height: plain.height });
  });

  it('reflows its lanes as its lanes area is dragged', () => {
    const wide = draw(withLanes(), { zoneId: 'z', lanes: { x: 0, y: 0, width: 1400, height: 480 } });
    expect(new Set(shelvesOf(wide).shelves.map((shelf) => shelf.y)).size).toBe(1);
    expect(shelvesOf(wide).origin).toEqual({ x: 0, y: 0 });
    expect(new Set(shelvesOf(draw(withLanes())).shelves.map((shelf) => shelf.y)).size).toBe(2);
  });
});

describe('foldedStack', () => {
  it("finds a folded agent's stack, and where its card and fanned tiles go on the board; nothing for a tile drawn as itself", () => {
    const drawn = withShelves(board(), { agents, links: [], shows: 'explicit', choice: none });
    const card = shelvesOf(drawn).stacks[0]!;
    // From its card down to its tiles, fanned out below the shelves.
    const { fanTop } = shelvesOf(drawn);
    expect(foldedStack(drawn, 'worker', 136)).toEqual({ zoneId: 'z', key: 'agent:worker', showDone: false, fan: true, rect: { x: card.x, y: card.y, width: Math.max(card.width, 256), height: fanTop + 136 - card.y } });
    // The lead is in the head row, drawn as itself; one in a free zone too.
    expect(foldedStack(drawn, 'lead', 136)).toBeUndefined();
    // A stack of two is brought into view two tiles wide, as it fans out.
    const pair = [...agents, agent('rev', { reviewOf: 'worker', spawnedBy: 'lead' })];
    const two = withShelves([...board(), tile('agent:rev', 0, 0)], { agents: pair, links: [], shows: 'explicit', choice: none });
    expect(foldedStack(two, 'rev', 136)?.rect.width).toBe(2 * 256 + 16);
    expect(foldedStack(drawn, 'other', 136)).toBeUndefined();
    // Closed, in a folded Done: Done is shown first.
    const closing = [...agents, agent('gone', { endedAt: T0, exitCode: 0, state: 'done', spawnedBy: 'lead' })];
    const done = withShelves([...board(), tile('agent:gone', 0, 0)], { agents: closing, links: [], shows: 'explicit', choice: none });
    expect(foldedStack(done, 'gone', 136)).toMatchObject({ zoneId: 'z', key: 'agent:gone', showDone: true });
  });
});

describe('withShelves in clusters', () => {
  const clustered = (): BoardNode[] => [zoneNode(zone('z', 'clusters')), tile('agent:lead', 600, 300), tile('agent:worker', 40, 40), tile('agent:closed', 300, 300), note('n1', 'worker')];
  const crew = [...agents, agent('closed', { endedAt: T0, exitCode: 0, state: 'done', spawnedBy: 'lead' })];

  it("draws each unit of work's tiles together under the pinned lead, folds Done behind its line, and moves no saved place", () => {
    const before = clustered();
    const drawn = withShelves(before, { agents: crew, links: [], shows: 'explicit', choice: none });
    const view = (byId(drawn, 'z') as ZoneNodeType).data.clusters!;
    const worker = view.clusters.find((cluster) => cluster.key === 'agent:worker')!;
    expect(byId(drawn, 'agent:lead')).toMatchObject({ position: { x: 20, y: 44 }, draggable: false });
    expect(byId(drawn, 'agent:worker')).toMatchObject({ position: { x: worker.tiles[0]!.x, y: worker.tiles[0]!.y }, draggable: true });
    expect(byId(drawn, 'agent:worker').hidden).toBeUndefined();
    expect(worker.notes).toBe(1);
    expect(byId(drawn, 'item:n1').hidden).toBe(true);
    // Closed, it is in Done, folded behind its line until shown.
    expect(byId(drawn, 'agent:closed').hidden).toBe(true);
    expect(view.doneLine).toMatchObject({ count: 1, shown: false });
    expect(foldedStack(drawn, 'closed', 136)).toMatchObject({ zoneId: 'z', key: 'agent:closed', showDone: true, fan: false });
    const shown = withShelves(before, { agents: crew, links: [], shows: 'explicit', choice: { ...none, doneShown: new Set(['z']) } });
    expect(byId(shown, 'agent:closed').hidden).toBeUndefined();
    expect(byId(before, 'agent:worker').position).toEqual({ x: 40, y: 40 });
  });

  describe('a huddle holding its helpers in its card', () => {
    // Its chat holds them while no row waits on the user's click (`holdsHelpers`).
    const card = { startup: null, undelivered: [], trustFolder: null, untypedPrompt: null, unsent: null, hooksSilent: false } as unknown as Partial<Agent>;
    const chat = agent('chat', { ...card, huddleChat: true });
    const helper = (id: string, fields: Partial<Agent> = {}) => agent(id, { huddle: 'chat', role: 'reviewer', reviewOf: 'chat', ...fields });
    const huddle = [chat, helper('rev'), helper('design')];
    // The helpers it holds have no tiles of their own: only the chat's is on the board, with a note about one helper.
    // Sized by hand, so its clusters wrap at its width, not one worked out from them.
    const board = (): BoardNode[] => [zoneNode({ ...zone('z', 'clusters'), width: 1400, height: 900, sizedByHand: true } as Zone), tile('agent:chat', 40, 40), note('n1', 'rev')];
    const draw = (nodes: BoardNode[], crew: Agent[] = huddle) => withShelves(nodes, { agents: crew, links: [], shows: 'explicit', choice: none });
    const viewOf = (nodes: readonly BoardNode[]) => (byId(nodes, 'z') as ZoneNodeType).data.clusters!;
    const unitOf = (nodes: readonly BoardNode[]) => viewOf(nodes).clusters.find((cluster) => cluster.members.includes('chat'))!;

    it('draws as one tile, with no outline or label, never the slots of the helpers it holds', () => {
      const drawn = draw(board());
      const unit = unitOf(drawn);
      expect([...unit.members].sort()).toEqual(['chat', 'design', 'rev']);
      expect(unit.slots).toEqual([{ u: 0, v: 0 }]);
      expect(unit.tiles.map((each) => each.key)).toEqual(['agent:chat']);
      // Its helpers show on its card: it is drawn as any lone tile is.
      expect(unit.solo).toBe(true);
      expect(byId(drawn, 'agent:chat')).toMatchObject({ position: { x: unit.tiles[0]!.x, y: unit.tiles[0]!.y } });
      // A held helper's note is folded into its unit, as a lone tile's is.
      expect(unit.notes).toBe(1);
      expect(byId(drawn, 'item:n1').hidden).toBe(true);
    });

    it('takes its stage and needs-you from the helpers it holds too: a helper asking, or running after its chat ended', () => {
      const asking = unitOf(draw(board(), [{ ...chat, state: 'waiting' } as Agent, helper('rev', { ask: { question: 'Redis?' } as Agent['ask'] }), helper('design')]));
      // Still drawn as one tile: its card shows the ask in orange itself.
      expect(asking).toMatchObject({ needsYou: true, solo: true });
      const ended = unitOf(draw(board(), [{ ...chat, endedAt: T0, exitCode: 0, state: 'done' } as Agent, helper('rev'), helper('design')]));
      expect(ended.stage).not.toBe('done');
      expect(ended.placed).toBe(true);
    });

    it('moves its cluster when its card is dragged, as a lone tile does', () => {
      const drawn = draw(board());
      const unit = unitOf(drawn);
      const tile = unit.tiles[0]!;
      const zoneNodeDrawn = byId(drawn, 'z') as ZoneNodeType;
      const moved = clusterTileMoved(zoneNodeDrawn, 'agent:chat', { x: tile.x + 200, y: tile.y });
      expect(moved).not.toBeNull();
      expect(moved).not.toBe('outside');
      expect((moved as ClusterPlaces).at[unit.key]).toMatchObject({ x: unit.x + 200 - viewOf(drawn).start.x, byHand: true });
    });

    it('leaves no gaps for its helpers when its card is in the free area', () => {
      const nodes = board().map((node) => (node.id === 'z' ? ({ ...zoneNode({ ...zone('z', 'clusters'), width: 1400, height: 900, lanes: { x: 0, y: 0, width: 1000, height: 900 }, free: ['agent:chat'] } as Zone) } as BoardNode) : node));
      expect(viewOf(draw(nodes)).clusters).toEqual([]);
    });

    it('frames its helpers too once they have tiles of their own, while a row waits on the user', () => {
      const waiting = [{ ...chat, trustFolder: '/repo' } as Agent, helper('rev'), helper('design')];
      const nodes = [...board(), tile('agent:rev', 300, 40), tile('agent:design', 600, 40)];
      const unit = unitOf(draw(nodes, waiting));
      expect([...unit.members].sort()).toEqual(['chat', 'design', 'rev']);
      expect(unit.tiles).toHaveLength(3);
      expect(unit.solo).toBe(false);
    });

    it('lines its card up with the lone tiles beside it, at one pitch with no frame room', () => {
      const crew = [...huddle, agent('lone-a', { createdAt: T0 }), agent('lone-b', { createdAt: T0 })];
      const drawn = draw([...board(), tile('agent:lone-a', 300, 40), tile('agent:lone-b', 600, 40)], crew);
      const cards = viewOf(drawn).clusters.map((cluster) => cluster.tiles[0]!);
      expect(cards).toHaveLength(3);
      expect(new Set(cards.map((card) => card.y)).size).toBe(1);
      const xs = cards.map((card) => card.x).sort((a, b) => a - b);
      expect(xs[1]! - xs[0]!).toBe(xs[2]! - xs[1]!);
    });
  });

  it('makes room for an expanded tile, in its cluster or the head row: no tile over another, and the zone holds them all', () => {
    const expanded = (node: TileNodeType): TileNodeType => ({ ...node, width: 900, height: 600, data: { ...node.data, expanded: true } });
    const crew2 = [...crew, agent('other', { spawnedBy: 'lead', createdAt: T0 })];
    for (const which of ['agent:worker', 'agent:lead']) {
      const board: BoardNode[] = [zoneNode(zone('z', 'clusters')), tile('agent:lead', 600, 300), tile('agent:worker', 40, 40), tile('agent:other', 300, 40), tile('agent:closed', 300, 300)].map((node) =>
        node.id === which ? expanded(node as TileNodeType) : node,
      );
      const drawn = withShelves(board, { agents: crew2, links: [], shows: 'explicit', choice: none });
      const zoneDrawn = byId(drawn, 'z');
      const rects = drawn
        .filter((node) => node.type === 'tile' && node.hidden !== true)
        .map((node) => ({ id: node.id, x: node.position.x, y: node.position.y, width: node.width!, height: node.height! }));
      expect(rects.map((rect) => rect.id).sort()).toEqual(['agent:lead', 'agent:other', 'agent:worker']);
      for (const [at, a] of rects.entries()) {
        for (const b of rects.slice(at + 1)) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} and ${b.id}`).toBe(true);
        expect(a.x + a.width).toBeLessThanOrEqual(zoneDrawn.width!);
        expect(a.y + a.height).toBeLessThanOrEqual(zoneDrawn.height!);
      }
      // Its cluster's outline holds it too.
      const view = (zoneDrawn as ZoneNodeType).data.clusters!;
      for (const cluster of view.clusters.filter((each) => each.placed)) {
        for (const id of cluster.members) {
          const rect = rects.find((each) => each.id === `agent:${id}`)!;
          expect(rect.x + rect.width).toBeLessThanOrEqual(cluster.x + cluster.width);
          expect(rect.y + rect.height).toBeLessThanOrEqual(cluster.y + cluster.height);
        }
      }
    }
  });

  it('brings a jump into a deep, folded Done to where that agent is drawn once Done is shown', () => {
    // Eight closed, one after another: Done runs several rows deep, the first closed last.
    const ids = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `closed-${n}`);
    const closedCrew = [...agents, ...ids.map((id, n) => agent(id, { endedAt: new Date(Date.parse(T0) + n * 60_000).toISOString(), exitCode: 0, state: 'done', spawnedBy: 'lead' }))];
    const board = (): BoardNode[] => [zoneNode(zone('z', 'clusters')), tile('agent:lead', 600, 300), tile('agent:worker', 40, 40), ...ids.map((id, n) => tile(`agent:${id}`, 40 * n, 400))];
    const folded = withShelves(board(), { agents: closedCrew, links: [], shows: 'explicit', choice: none });
    const jump = foldedStack(folded, 'closed-1', 136)!;
    expect(jump).toMatchObject({ key: 'agent:closed-1', showDone: true, fan: false });
    const shown = withShelves(board(), { agents: closedCrew, links: [], shows: 'explicit', choice: { ...none, doneShown: new Set(['z']) } });
    const zonePlace = byId(shown, 'z').position;
    const tilePlace = byId(shown, 'agent:closed-1').position;
    // Its tile, once drawn, is inside the box flown to.
    expect(zonePlace.x + tilePlace.x).toBeGreaterThanOrEqual(jump.rect.x);
    expect(zonePlace.y + tilePlace.y).toBeGreaterThanOrEqual(jump.rect.y);
    expect(zonePlace.x + tilePlace.x).toBeLessThan(jump.rect.x + jump.rect.width);
    expect(zonePlace.y + tilePlace.y).toBeLessThan(jump.rect.y + jump.rect.height);
    // Below the first rows of Done, where the old guess stopped.
    const view = (byId(shown, 'z') as ZoneNodeType).data.clusters!;
    expect(jump.rect.y - zonePlace.y).toBeGreaterThan(view.doneLine!.y + 2 * 136);
  });
});

describe('clusters the user arranges', () => {
  const pair = [agent('lead', {}), agent('builder', { spawnedBy: 'lead', role: 'implementer' }), agent('rev', { spawnedBy: 'lead', role: 'reviewer', reviewOf: 'builder' })];
  const arranged = (places?: Zone['clusterPlaces']): BoardNode[] => [
    // Sized by hand, so its clusters wrap at its width, not one worked out from them.
    zoneNode({ ...zone('z', 'clusters'), width: 1400, height: 900, sizedByHand: true, ...(places === undefined ? {} : { clusterPlaces: places }) } as Zone),
    tile('agent:lead', 600, 300),
    tile('agent:builder', 40, 40),
    tile('agent:rev', 300, 40),
  ];
  const viewOf = (nodes: readonly BoardNode[]) => (byId(nodes, 'z') as ZoneNodeType).data.clusters!;
  const draw = (nodes: BoardNode[], fields: Partial<Parameters<typeof withShelves>[1]> = {}) => withShelves(nodes, { agents: pair, links: [], shows: 'explicit', choice: none, ...fields });
  const unit = (nodes: readonly BoardNode[]) => viewOf(nodes).clusters.find((cluster) => cluster.members.includes('builder'))!;

  it("lets a cluster's tiles be dragged, never the head row's, and leaves a tile being dragged where the pointer has it", () => {
    const drawn = draw(arranged());
    expect(byId(drawn, 'agent:lead').draggable).toBe(false);
    expect(byId(drawn, 'agent:builder').draggable).toBe(true);
    const dragging = draw(arranged().map((node) => (node.id === 'agent:rev' ? { ...node, position: { x: 999, y: 888 }, dragging: true } : node)));
    expect(byId(dragging, 'agent:rev').position).toEqual({ x: 999, y: 888 });
  });

  it("draws each cluster style from the zone's own places for it: islands keep theirs, a grid its own", () => {
    const islands = { at: { 'agent:builder': { x: 500, y: 60, byHand: true } }, slots: {}, order: {} };
    const nodes = arranged({ islands, grid: { at: {}, slots: {}, order: {} } });
    const placed = draw(nodes);
    const view = viewOf(placed);
    expect(view.style).toBe('islands');
    expect(view.arranged).toBe(true);
    expect(unit(placed)).toMatchObject({ x: view.start.x + 500, y: view.start.y + 60, mark: 'placed' });
    const grid = draw(nodes, { clusterStyle: 'grid' });
    expect(viewOf(grid)).toMatchObject({ style: 'grid', arranged: false });
    expect(unit(grid).x).toBe(viewOf(grid).start.x);
    // A zone from a daemon that kept no places draws as nothing placed.
    expect(viewOf(draw(arranged())).arranged).toBe(false);
  });

  it("moves a cluster being dragged by its label, its tiles with it, until it is let go", () => {
    const before = draw(arranged());
    const was = unit(before);
    // Drawn moved from the board as laid out, without laying the zone out again at each move of the pointer.
    const moving = withClusterDraft(before, { zoneId: 'z', key: was.key, dx: 120, dy: 40 });
    expect(viewOf(moving).draft).toEqual({ key: was.key, dx: 120, dy: 40 });
    // The cluster keeps its place in the view, drawn moved; its tiles move with it.
    expect(unit(moving).x).toBe(was.x);
    expect(byId(moving, 'agent:builder').position).toEqual({ x: byId(before, 'agent:builder').position.x + 120, y: byId(before, 'agent:builder').position.y + 40 });
    expect(byId(moving, 'agent:lead').position).toEqual(byId(before, 'agent:lead').position);
  });

  it("works out what a cluster let go, or one of its tiles dropped, places, from the zone as drawn", () => {
    const drawn = draw(arranged());
    const zoneDrawn = byId(drawn, 'z') as ZoneNodeType;
    const was = unit(drawn);
    expect(clusterMoved(zoneDrawn, was.key, { x: 300, y: 80 })?.at[was.key]).toEqual({ x: was.x + 300 - viewOf(drawn).start.x, y: was.y + 80 - viewOf(drawn).start.y, byHand: true });
    expect(clusterMoved(zoneDrawn, 'agent:nobody', { x: 300, y: 80 })).toBeNull();
    // A tile dropped below its partner, in the zone: the cluster laid out by hand.
    const builder = byId(drawn, 'agent:builder').position;
    const dropped = clusterTileMoved(zoneDrawn, 'agent:rev', { x: builder.x, y: builder.y + 200 });
    expect(dropped).not.toBeNull();
    expect(dropped).not.toBe('outside');
    expect((dropped as ClusterPlaces).slots[was.key]).toBeDefined();
    // Dropped out past the zone, it leaves the clusters: the board's own drop takes it.
    expect(clusterTileMoved(zoneDrawn, 'agent:rev', { x: 5000, y: 40 })).toBe('outside');
    // Back where it was, nothing changes.
    expect(clusterTileMoved(zoneDrawn, 'agent:rev', byId(drawn, 'agent:rev').position)).toBeNull();
  });

  it('keeps a cluster let go past the right edge of a zone fitted to its clusters, and grows the zone to hold it', () => {
    const fitted = (places?: Zone['clusterPlaces']): BoardNode[] => [
      zoneNode({ ...zone('z', 'clusters'), width: 720, height: 480, ...(places === undefined ? {} : { clusterPlaces: places }) } as Zone),
      ...arranged().filter((node) => node.id !== 'z'),
    ];
    const drawn = draw(fitted());
    const { size, start } = viewOf(drawn);
    const was = unit(drawn);
    // Its left edge let go at the zone's right edge: kept there, not pushed back inside.
    const kept = clusterMoved(byId(drawn, 'z') as ZoneNodeType, was.key, { x: size.width - was.x, y: 0 })!;
    expect(kept.at[was.key]).toMatchObject({ x: size.width - start.x, byHand: true });
    const grown = draw(fitted({ islands: kept, grid: { at: {}, slots: {}, order: {} } }));
    expect(unit(grown).x).toBe(size.width);
    expect(viewOf(grown).size.width).toBeGreaterThanOrEqual(size.width + was.width);
  });

  it('keeps a cluster let go past the right edge of a fitted zone with a zone beside it at the edge of the room left, where it is drawn', () => {
    // The zone beside it starts 200 past its right edge: 880 of room, less the gap between zones.
    const beside = (places?: Zone['clusterPlaces']): BoardNode[] => [
      zoneNode({ ...zone('z', 'clusters'), width: 720, height: 480, ...(places === undefined ? {} : { clusterPlaces: places }) } as Zone),
      zoneNode({ ...zone('next', 'free'), x: 920, y: 0, width: 640, height: 480 }),
      ...arranged().filter((node) => node.id !== 'z'),
    ];
    const room = 920 - 40;
    const drawn = draw(beside());
    const { size, start, reach } = viewOf(drawn);
    expect(start.x + reach + start.x).toBeLessThanOrEqual(room);
    const was = unit(drawn);
    // Let go well past the room, over the zone beside it: kept at the room's edge.
    const kept = clusterMoved(byId(drawn, 'z') as ZoneNodeType, was.key, { x: size.width + 400, y: 0 })!;
    expect(kept.at[was.key]).toMatchObject({ x: reach - was.width, byHand: true });
    const relaid = draw(beside({ islands: kept, grid: { at: {}, slots: {}, order: {} } }));
    // Drawn where it was kept, not moved under the others, and the zone stays clear of the one beside it.
    expect(unit(relaid)).toMatchObject({ x: start.x + reach - was.width, y: unit(drawn).y });
    expect(viewOf(relaid).size.width).toBeLessThanOrEqual(room);
  });

  it('checks the room beside a fitted zone at the height it is fitted to, not the height it was saved at', () => {
    const beside = (height: number, nextY: number): BoardNode[] => [
      zoneNode({ ...zone('z', 'clusters'), width: 720, height } as Zone),
      zoneNode({ ...zone('next', 'free'), x: 920, y: nextY, width: 640, height: 480 }),
      ...arranged().filter((node) => node.id !== 'z'),
    ];
    const room = 920 - 40;
    const alone = viewOf(draw(beside(480, 5000)));
    const fitted = (byId(draw(beside(480, 5000)), 'z') as ZoneNodeType).data.fit!.height;
    expect(alone.start.x + alone.reach + alone.start.x).toBeGreaterThan(room);
    // Saved far taller than it fits: the zone below its fitted outline leaves its room as it is, and a cluster let go
    // well past it is kept at that reach, past the room the saved height would leave.
    const tall = draw(beside(fitted + 2000, fitted + 200));
    const { reach, size } = viewOf(tall);
    expect(reach).toBe(alone.reach);
    const was = unit(tall);
    const kept = clusterMoved(byId(tall, 'z') as ZoneNodeType, was.key, { x: size.width + 1000, y: 0 })!;
    expect(kept.at[was.key]).toMatchObject({ x: reach - was.width, byHand: true });
    expect(viewOf(tall).start.x + reach).toBeGreaterThan(room);
    // A second quick drop, worked out from what the first placed (laid out again at that room), goes on past it: never
    // pulled back inside the room the saved height would leave.
    const again = clusterMoved(byId(tall, 'z') as ZoneNodeType, was.key, { x: 1000, y: 0 }, kept)!;
    expect(again.at[was.key]!.x).toBeGreaterThan(reach - was.width);
    // Saved shorter than it fits: the zone its fitted outline reaches stops it, and a cluster let go past it too.
    const shortDrawn = draw(beside(fitted - 100, fitted - 50));
    const short = viewOf(shortDrawn);
    expect(short.start.x + short.reach + short.start.x).toBeLessThanOrEqual(room);
    const held = clusterMoved(byId(shortDrawn, 'z') as ZoneNodeType, unit(shortDrawn).key, { x: short.size.width + 1000, y: 0 })!;
    expect(short.start.x + held.at[unit(shortDrawn).key]!.x + unit(shortDrawn).width + short.start.x).toBeLessThanOrEqual(room);
  });

  it('settles the room beside a fitted zone when a narrower room lays it out taller and that reaches a second zone', () => {
    const solos = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => agent(id, {}));
    // Saved short, it clears both zones; fitted wide (about 408 high) it reaches the first, whose room (960) wraps it
    // taller (about 616), which reaches the second, nearer one.
    const nodes: BoardNode[] = [
      zoneNode({ ...zone('z', 'clusters'), width: 600, height: 300 } as Zone),
      zoneNode({ ...zone('first', 'free'), x: 1000, y: 350, width: 640, height: 480 }),
      zoneNode({ ...zone('second', 'free'), x: 850, y: 500, width: 640, height: 480 }),
      ...solos.map((solo, i) => tile(`agent:${solo.sessionId}`, 40 + i * 10, 40)),
    ];
    const view = viewOf(draw(nodes, { agents: solos }));
    expect(view.start.x + view.reach + view.start.x).toBeLessThanOrEqual(850 - 40);
  });

  it('keeps both of two quick drops: a second one is worked out from what the first placed, not the zone as drawn', () => {
    const three = [...pair, agent('solo', { spawnedBy: 'lead' })];
    const drawn = draw([...arranged(), tile('agent:solo', 40, 400)], { agents: three });
    const zoneDrawn = byId(drawn, 'z') as ZoneNodeType;
    const was = unit(drawn);
    const solo = viewOf(drawn).clusters.find((cluster) => cluster.members.includes('solo'))!;
    const first = clusterMoved(zoneDrawn, was.key, { x: 600, y: 0 })!;
    const second = clusterMoved(zoneDrawn, solo.key, { x: 0, y: 300 }, first)!;
    expect(second.at[was.key]).toEqual(first.at[was.key]);
    expect(second.at[solo.key]?.byHand).toBe(true);
  });

  it('decides what a drag of tiles in clusters keeps: each tile back at its own place, and one write per zone with every drop in it', () => {
    const three = [...pair, agent('solo', { spawnedBy: 'lead' })];
    const nodes = [...arranged(), tile('agent:solo', 40, 400), zoneNode({ ...zone('free', 'free') } as Zone), tile('agent:loose', 40, 40, 'free')];
    const drawn = draw(nodes, { agents: three });
    const was = unit(drawn);
    const solo = viewOf(drawn).clusters.find((cluster) => cluster.members.includes('solo'))!;
    const builder = byId(drawn, 'agent:builder').position;
    const soloAt = byId(drawn, 'agent:solo').position;
    const drops = clusterTileDrops(drawn, [
      { id: 'agent:rev', parentId: 'z', position: { x: builder.x, y: builder.y + 200 } },
      { id: 'agent:solo', parentId: 'z', position: { x: soloAt.x, y: soloAt.y + 300 } },
      { id: 'agent:lead', parentId: 'z', position: { x: 5000, y: 40 } },
      { id: 'agent:loose', parentId: 'free', position: { x: 90, y: 90 } },
    ]);
    // Dropped in their zone's clusters, they go back to their own places; the rest go where the board puts any tile.
    expect([...drops.back].sort()).toEqual(['agent:rev', 'agent:solo']);
    expect([...drops.places.keys()]).toEqual(['z']);
    const kept = drops.places.get('z')!;
    expect(kept.slots[was.key]).toBeDefined();
    expect(kept.at[solo.key]).toMatchObject({ byHand: true });
    // Laid out from what was last sent, while the zone as drawn has yet to catch up.
    const sent: ClusterPlaces = { at: {}, slots: {}, order: { [was.key]: ['rev', 'builder'] } };
    const after = clusterTileDrops(drawn, [{ id: 'agent:solo', parentId: 'z', position: { x: soloAt.x, y: soloAt.y + 300 } }], (id) => (id === 'z' ? sent : undefined));
    expect(after.places.get('z')!.order).toEqual(sent.order);
    // Back where it was: back at its place, and nothing to keep.
    const still = clusterTileDrops(drawn, [{ id: 'agent:rev', parentId: 'z', position: byId(drawn, 'agent:rev').position }]);
    expect([...still.back]).toEqual(['agent:rev']);
    expect(still.places.size).toBe(0);
  });

  it('moves a lone tile\'s cluster with it: the tile is its cluster', () => {
    const alone = [agent('lead', {}), agent('builder', { spawnedBy: 'lead' })];
    const drawn = draw(arranged().filter((node) => node.id !== 'agent:rev'), { agents: alone });
    const zoneDrawn = byId(drawn, 'z') as ZoneNodeType;
    const was = unit(drawn);
    expect(was.solo).toBe(true);
    const builder = byId(drawn, 'agent:builder').position;
    const moved = clusterTileMoved(zoneDrawn, 'agent:builder', { x: builder.x + 400, y: builder.y + 30 }) as ClusterPlaces;
    expect(moved.at[was.key]).toEqual({ x: was.x + 400 - viewOf(drawn).start.x, y: was.y + 30 - viewOf(drawn).start.y, byHand: true });
    expect(clusterTileMoved(zoneDrawn, 'agent:builder', builder)).toBeNull();
  });
});

describe('laidOutTile', () => {
  it('tells a session tile drawn where its zone lays it out (shelves, clusters) from one at its own place', () => {
    const nodes: BoardNode[] = [
      zoneNode(zone('z', 'shelves')),
      zoneNode(zone('c', 'clusters')),
      zoneNode(zone('free-zone', 'free')),
      tile('agent:a', 0, 0),
      tile('agent:b', 0, 0, 'c'),
      tile('agent:c', 0, 0, 'free-zone'),
      { ...tile('agent:d', 0, 0), parentId: undefined },
      note('n1', 'a'),
    ];
    const by = (id: string) => nodes.find((node) => node.id === id)!;
    expect(laidOutTile(by('agent:a'), nodes)).toBe(true);
    expect(laidOutTile(by('agent:b'), nodes)).toBe(true);
    expect(laidOutTile(by('agent:c'), nodes)).toBe(false);
    expect(laidOutTile(by('agent:d'), nodes)).toBe(false);
    // A user's note in the zone stays where it was put, and moves as ever.
    expect(laidOutTile(nodes.at(-1)!, nodes)).toBe(false);
  });
});

describe('nudgedTiles', () => {
  it('nudges a selected or focused tile at its own place, never one a zone lays out on shelves or in clusters', () => {
    const selected = (node: TileNodeType): TileNodeType => ({ ...node, selected: true });
    const shown: BoardNode[] = [
      zoneNode(zone('z', 'shelves')),
      zoneNode(zone('c', 'clusters')),
      zoneNode(zone('free-zone', 'free')),
      selected(tile('agent:shelved', 0, 0)),
      selected(tile('agent:clustered', 0, 0, 'c')),
      selected(tile('agent:free', 0, 0, 'free-zone')),
      tile('agent:focused', 0, 0, 'free-zone'),
      tile('agent:focused-clustered', 0, 0, 'c'),
      tile('agent:idle', 0, 0, 'free-zone'),
    ];
    expect(nudgedTiles(shown, 'agent:focused').map((node) => node.id)).toEqual(['agent:free', 'agent:focused']);
    expect(nudgedTiles(shown, 'agent:focused-clustered').map((node) => node.id)).toEqual(['agent:free']);
  });
});

describe('pinnedLead', () => {
  it('pins a lead (its crew, its role, the Captain) until the user frees it, never an agent with no crew or role', () => {
    const crew = [agent('lead'), agent('builder', { spawnedBy: 'lead' })];
    expect(pinnedLead(crew[0]!, crew, new Set())).toBe(true);
    expect(pinnedLead(crew[0]!, crew, new Set(['lead']))).toBe(false);
    expect(pinnedLead(agent('planner', { roleName: 'orchestrator' }), [], new Set())).toBe(true);
    expect(pinnedLead(agent('captain', { master: true }), [], new Set())).toBe(true);
    expect(pinnedLead(agent('solo'), crew, new Set())).toBe(false);
    // An implementer that started a helper and its own reviewer is no lead: they are in its stack, not over it.
    const own = [agent('impl', { role: 'implementer' }), agent('helper', { role: 'implementer', spawnedBy: 'impl' })];
    expect(pinnedLead(own[0]!, own, new Set())).toBe(false);
    const reviewed = [agent('solo'), agent('rev', { role: 'reviewer', reviewOf: 'solo', spawnedBy: 'solo' })];
    expect(pinnedLead(reviewed[0]!, reviewed, new Set())).toBe(false);
    // With no role, starting any agent but its own reviewer leads; with a custom role, the helper is in its stack.
    const helped = [agent('fix'), agent('helper', { spawnedBy: 'fix' })];
    expect(pinnedLead(helped[0]!, helped, new Set())).toBe(true);
    const custom = [agent('des', { role: 'custom', roleName: 'designer' }), agent('helper', { spawnedBy: 'des', branch: 'acme-7-login' })];
    expect(pinnedLead(custom[0]!, custom, new Set())).toBe(false);
  });
});

describe('freedFrom', () => {
  it('reads the freed leads stored, once each, and nothing from what is not a list of strings', () => {
    expect(freedFrom('["a","b","a",3]')).toEqual(['a', 'b']);
    expect(freedFrom(undefined)).toEqual([]);
    expect(freedFrom('{')).toEqual([]);
    expect(freedFrom('{"a":1}')).toEqual([]);
  });
});

describe('withFreed', () => {
  it('frees a lead or pins it again, and forgets the agents no longer on the board', () => {
    const live = new Set(['a', 'b']);
    expect(withFreed(['gone', 'a'], 'b', false, live)).toEqual(['a', 'b']);
    expect(withFreed(['a', 'b', 'gone'], 'a', true, live)).toEqual(['b']);
  });
});

describe("withShelves and the zone's top row", () => {
  const rowItem = (id: string, kind: BoardItem['kind'], x: number, y: number, fields: Partial<BoardItem> = {}): BoardNode =>
    itemNode({ id, kind, zoneId: 'z', x, y, width: 256, height: 76, rotation: 0, z: null, data: {}, createdAt: T0, ...fields } as unknown as BoardItem) as BoardNode;

  it.each(['shelves', 'clusters'] as const)('draws a %s zone\'s clocks, queues and to-do lists in its top row, and everything else under it', (mode) => {
    const nodes: BoardNode[] = [
      zoneNode(zone('z', mode)),
      tile('agent:lead', 600, 300),
      tile('agent:worker', 40, 40),
      rowItem('c1', 'clock', 500, 400),
      rowItem('q1', 'queue', 30, 30, { width: 340, height: 244, createdAt: '2026-01-05T09:01:00.000Z' }),
      rowItem('dragged', 'clock', 700, 10, { data: { placedByHand: true } }),
    ];
    const drawn = withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'item:c1').position).toEqual({ x: 20, y: 20 });
    expect(byId(drawn, 'item:q1').position).toEqual({ x: 20 + 256 + 16, y: 20 });
    // One the user dragged out of the row stays where it was put.
    expect(byId(drawn, 'item:dragged').position).toEqual({ x: 700, y: 10 });
    // The lead's tile, its character's perch with it, starts under the row: the queue, 244 tall, ends it.
    expect(byId(drawn, 'agent:lead').position).toEqual({ x: 20, y: 20 + 244 + 40 });
    // No saved place moves.
    expect(nodes.find((node) => node.id === 'item:c1')!.position).toEqual({ x: 500, y: 400 });
  });

  it.each(['shelves', 'clusters'] as const)("steps a %s zone's row past a sticky the user put along the top", (mode) => {
    const nodes: BoardNode[] = [
      zoneNode(zone('z', mode)),
      tile('agent:lead', 600, 300),
      rowItem('c1', 'clock', 500, 400),
      rowItem('q1', 'queue', 30, 30, { width: 340, height: 244, createdAt: '2026-01-05T09:01:00.000Z' }),
      rowItem('sticky', 'sticky', 310, 10, { width: 200, height: 200 }),
    ];
    const drawn = withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'item:c1').position).toEqual({ x: 20, y: 20 });
    // The queue would go at 292, on the sticky. Past it the line has no room, nor has the next beside it: it goes
    // under the sticky, a gap clear.
    expect(byId(drawn, 'item:q1').position).toEqual({ x: 20, y: 10 + 200 + 16 });
    expect(byId(drawn, 'item:sticky').position).toEqual({ x: 310, y: 10 });
  });

  /** An agent note of `owner`'s along the zone's top-left, where its row's first item goes. */
  const ownNote = (owner: string): BoardNode =>
    itemNode({ id: 'n1', kind: 'agent-note', zoneId: 'z', x: 20, y: 20, width: 240, height: 96, rotation: 0, z: null, data: { text: 'hi', agent: { sessionId: owner, name: owner } }, createdAt: T0 } as unknown as BoardItem) as BoardNode;

  it.each(['shelves', 'clusters'] as const)("lays a %s zone's row over a note folded into its stack, which isn't drawn", (mode) => {
    // The worker's note: folded into the stack or cluster it is in.
    const nodes: BoardNode[] = [zoneNode(zone('z', mode)), tile('agent:lead', 600, 300), tile('agent:worker', 40, 300), rowItem('c1', 'clock', 500, 400), ownNote('worker')];
    const drawn = withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'item:n1').hidden).toBe(true);
    expect(byId(drawn, 'item:c1').position).toEqual({ x: 20, y: 20 });
  });

  it.each(['shelves', 'clusters'] as const)("steps a %s zone's row past a pinned lead's note, which is drawn", (mode) => {
    // The lead, pinned in the head row with its crew under it, has no stack to fold its note into.
    const nodes: BoardNode[] = [zoneNode(zone('z', mode)), tile('agent:lead', 600, 300), tile('agent:worker', 40, 300), rowItem('c1', 'clock', 500, 400), ownNote('lead')];
    const drawn = withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none });
    expect(byId(drawn, 'item:n1').hidden).not.toBe(true);
    expect(byId(drawn, 'item:c1').position).toEqual({ x: 20 + 240 + 16, y: 20 });
  });

  it('leaves a free zone\'s clocks where they were saved', () => {
    const nodes: BoardNode[] = [zoneNode(zone('z', 'free')), rowItem('c1', 'clock', 500, 400)];
    expect(byId(withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none }), 'item:c1').position).toEqual({ x: 500, y: 400 });
  });
});

describe('islandJoins', () => {
  it("joins an island's tiles side by side across and those a row apart and overlapping down, never those only corner to corner", () => {
    // Two over one: each of the top two joins the other across, and the one under it down.
    expect(
      islandJoins([
        { u: 0, v: 0 },
        { u: 1, v: 0 },
        { u: 0.5, v: 1 },
      ]),
    ).toEqual([
      { from: 0, to: 1, way: 'across' },
      { from: 0, to: 2, way: 'down' },
      { from: 1, to: 2, way: 'down' },
    ]);
    // A square: no join corner to corner; a gap left by hand: no join across it.
    expect(
      islandJoins([
        { u: 0, v: 0 },
        { u: 1, v: 0 },
        { u: 0, v: 1 },
        { u: 1, v: 1 },
      ]).map(({ from, to }) => [from, to]),
    ).toEqual([
      [0, 1],
      [0, 2],
      [1, 3],
      [2, 3],
    ]);
    expect(
      islandJoins([
        { u: 0, v: 0 },
        { u: 2, v: 0 },
      ]),
    ).toEqual([]);
  });
});
