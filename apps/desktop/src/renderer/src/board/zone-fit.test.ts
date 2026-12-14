import { describe, expect, it } from 'vitest';
import { DEFAULT_ZONE_SIZE, type Agent, type BoardItem, type Zone } from '@agent-board/daemon/protocol';
import { itemNode } from './items/items';
import { withShelves, type ShelvesChoice } from './shelves';
import type { TileNodeType } from './tile';
import type { BoardNode } from './tiles';
import { fitsToSave, overgrownZones } from './zone-fit';
import { zoneNode, type ZoneNodeType } from './ZoneNode';

const T0 = '2026-01-05T09:00:00.000Z';

const zone = (fields: Partial<Zone> = {}): Zone =>
  ({ id: 'z', kind: 'unbound', name: 'z', x: 100, y: 50, width: 7228, height: 1624, spacing: 'normal', layoutMode: 'clusters', repoRoot: null, lanes: null, placements: {}, handPlaced: [], free: [], clusterPlaces: undefined, folded: false, sizedByHand: false, ...fields }) as unknown as Zone;

const agent = (sessionId: string, fields: Partial<Agent> = {}): Agent =>
  ({ sessionId, name: sessionId, zoneId: 'z', branch: `${sessionId}-a1`, reviews: null, reviewOf: null, role: null, roleName: null, master: false, orphanedFrom: null, huddleChat: false, endedAt: null, exitCode: null, shellSessionId: null, shellHarness: null, ask: null, plan: null, flag: null, ledBy: null, seen: false, finishedAt: null, lastMessage: null, spawnedBy: null, huddle: null, issue: null, state: 'running', permissions: [], pullRequests: [], createdAt: T0, ...fields }) as unknown as Agent;

/** A tile for `id` in zone `z`, saved at `x`, `y`: far right, where the zone's layout never draws it. */
const tile = (id: string, x: number, y: number): TileNodeType => ({ id, type: 'tile', parentId: 'z', position: { x, y }, width: 256, height: 136, draggable: true, data: { label: id, harness: null } });

const sticky = (x: number, y: number): BoardNode =>
  itemNode({ id: 's1', kind: 'sticky', zoneId: 'z', x, y, width: 200, height: 200, rotation: 0, z: null, data: { text: 'mine', color: '#fff3a3' } } as unknown as BoardItem) as BoardNode;

const none: ShelvesChoice = { freed: new Set(), doneShown: new Set(), open: null };
const agents = [agent('a', { issue: { id: 'ACME-1', provider: 'linear', title: 'One', url: '' } }), agent('b', { issue: { id: 'ACME-2', provider: 'linear', title: 'Two', url: '' } }), agent('c')];
const tiles = () => [tile('agent:a', 5040, 400), tile('agent:b', 5864, 900), tile('agent:c', 7768, 200)];

const drawn = (nodes: BoardNode[]) => withShelves(nodes, { agents, links: [], shows: 'explicit', choice: none });
const zoneOf = (nodes: readonly BoardNode[]) => nodes.find((node): node is ZoneNodeType => node.id === 'z')!;

describe('overgrownZones', () => {
  it('fits a zone in clusters, saved far bigger than it draws round tiles saved far right, to its clusters', () => {
    const nodes = drawn([zoneNode(zone()), ...tiles()]);
    const [fitted] = overgrownZones(nodes);
    expect(fitted).toMatchObject({ id: 'z', layout: { x: 100, y: 50 } });
    // What it draws: its tiles laid out from its top left, nowhere near where they were saved.
    const laidOut = nodes.filter((node) => node.type === 'tile');
    const right = Math.max(...laidOut.map((node) => node.position.x + node.width!));
    const bottom = Math.max(...laidOut.map((node) => node.position.y + node.height!));
    expect(right).toBeLessThan(1200);
    expect(fitted!.layout.width).toBeGreaterThan(right);
    expect(fitted!.layout.width).toBeLessThan(right + 100);
    expect(fitted!.layout.height).toBeGreaterThan(bottom);
    expect(fitted!.layout.height).toBeLessThan(bottom + 100);
    // Saved at that size, it lays out the same and fits: it never shrinks again, nor grows back.
    const again = drawn([zoneNode(zone(fitted!.layout)), ...tiles()]);
    expect(overgrownZones(again)).toEqual([]);
    expect(zoneOf(again)).toMatchObject({ width: fitted!.layout.width, height: fitted!.layout.height });
    expect(again.filter((node) => node.type === 'tile').map((node) => node.position)).toEqual(laidOut.map((node) => node.position));
  });

  it('fits a zone on shelves to the height its shelves take: they span its width, which stays', () => {
    const [fitted] = overgrownZones(drawn([zoneNode(zone({ layoutMode: 'shelves' })), ...tiles()]));
    expect(fitted!.layout.width).toBe(7228);
    expect(fitted!.layout.height).toBeLessThan(400);
    expect(overgrownZones(drawn([zoneNode(zone({ layoutMode: 'shelves', ...fitted!.layout })), ...tiles()]))).toEqual([]);
  });

  it('never fits a zone narrower than a new zone, where its clusters wrap, so one cluster leaves room for the next beside it', () => {
    const [fitted] = overgrownZones(drawn([zoneNode(zone()), tiles()[0]!]));
    expect(fitted!.layout.width).toBe(DEFAULT_ZONE_SIZE.width);
    expect(fitted!.layout.height).toBeLessThan(400);
  });

  it('keeps a zone the user sized by hand, a folded one, a free one and an empty one', () => {
    expect(overgrownZones(drawn([zoneNode(zone({ sizedByHand: true })), ...tiles()]))).toEqual([]);
    expect(overgrownZones(drawn([zoneNode(zone({ folded: true })), ...tiles()]))).toEqual([]);
    expect(overgrownZones(drawn([zoneNode(zone({ layoutMode: 'free' })), ...tiles()]))).toEqual([]);
    // With nothing to lay out yet, it keeps the room it was given to start agents in.
    expect(overgrownZones(drawn([zoneNode(zone())]))).toEqual([]);
  });

  it('never shrinks past a sticky, which stays where it was put', () => {
    const [withSticky] = overgrownZones(drawn([zoneNode(zone()), ...tiles(), sticky(3000, 700)]));
    expect(withSticky!.layout).toMatchObject({ width: 3000 + 200 + 20, height: 700 + 200 + 20 });
  });

  it('keeps a zone with a lanes area of its own: the free area outside it, sized by its corners, is the user’s', () => {
    const lanes = { x: 0, y: 0, width: 1200, height: 500 };
    expect(overgrownZones(drawn([zoneNode(zone({ lanes })), ...tiles()]))).toEqual([]);
    expect(overgrownZones(drawn([zoneNode(zone({ lanes, free: ['agent:b'] })), ...tiles()]))).toEqual([]);
  });

  it('keeps its width while the strip beside its clusters is narrower than a new zone, so it never wraps narrower and narrower', () => {
    const [fitted] = overgrownZones(drawn([zoneNode(zone()), ...tiles()]));
    const near = { ...fitted!.layout, width: fitted!.layout.width + DEFAULT_ZONE_SIZE.width - 1, height: 1624 };
    const [kept] = overgrownZones(drawn([zoneNode(zone(near)), ...tiles()]));
    expect(kept!.layout).toEqual({ ...near, height: fitted!.layout.height });
    const [shrunk] = overgrownZones(drawn([zoneNode(zone({ ...near, width: near.width + 1 })), ...tiles()]));
    expect(shrunk!.layout.width).toBe(fitted!.layout.width);
  });
});

describe('fitsToSave', () => {
  it('sends a fit once while its save is on its way, then again when the zone is too big once more, as after a layout change', () => {
    const sent = new Map<string, string>();
    const overgrown = drawn([zoneNode(zone()), ...tiles()]);
    const [fit] = fitsToSave(overgrown, sent);
    expect(fit).toMatchObject({ id: 'z' });
    // The save not back yet: the board still draws it too big, and nothing goes again.
    expect(fitsToSave(overgrown, sent)).toEqual([]);
    // Saved at its fit, it fits, and is forgotten.
    expect(fitsToSave(drawn([zoneNode(zone({ ...fit!.layout })), ...tiles()]), sent)).toEqual([]);
    expect(sent.size).toBe(0);
    // Sized by hand back to where it was, then that cleared by a layout change: the same fit goes again.
    expect(fitsToSave(drawn([zoneNode(zone({ sizedByHand: true })), ...tiles()]), sent)).toEqual([]);
    expect(fitsToSave(overgrown, sent)).toEqual([fit]);
  });

  it('sends nothing while anything is dragged', () => {
    const sent = new Map<string, string>();
    const nodes = drawn([zoneNode(zone()), ...tiles()]).map((node) => (node.id === 'agent:a' ? { ...node, dragging: true } : node));
    expect(fitsToSave(nodes, sent)).toEqual([]);
    expect(sent.size).toBe(0);
  });
});
