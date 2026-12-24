import { describe, expect, it } from 'vitest';
import type { Zone } from '@agent-board/daemon/protocol';
import { droppedLayout, withSavedLayout, withZone, withoutZone } from './zone-nodes';
import { zoneNode } from './ZoneNode';

const zone = (id: string, overrides: Partial<Zone> = {}): Zone => ({
  id,
  boardId: 'brd_test',
  kind: 'unbound',
  repoRoot: null,
  folder: '',
  name: id,
  color: '#4c6ef5',
  fillOpacity: null,
  x: 0,
  y: 0,
  width: 720,
  height: 480,
  codexBypassHookTrust: true,
  trustsFolder: false,
  boardMcp: true,
  claudeAccount: 'claude',
  codexAccount: 'codex',
  gateCommand: null,
  spacing: 'normal',
  layoutMode: 'free',
  layoutRule: 'off',
  lanes: null,
  handPlaced: [], free: [], placements: {}, clusterPlaces: { islands: { at: {}, slots: {}, order: {} }, grid: { at: {}, slots: {}, order: {} } },
  folded: false,
  sizedByHand: false,
  tracker: null,
  clone: null,
  managedClone: false,
  defaultRepo: null,
  groupFolder: null,
  userFolder: false,
  createdAt: '',
  ...overrides,
});

describe('withZone', () => {
  it('adds a new zone first, under everything else', () => {
    const nodes = withZone([{ id: 'item:a', position: { x: 0, y: 0 }, data: {} }], zone('z1'));
    expect(nodes.map((node) => node.id)).toEqual(['z1', 'item:a']);
  });

  it("updates a known zone's data and layout, keeping what was added to its node", () => {
    const known = { ...zoneNode(zone('z1')), selected: true, data: { zone: zone('z1'), tileCount: 3 } };
    const [node] = withZone([known], zone('z1', { name: 'Renamed', x: 50, width: 800 })) as (typeof known)[];
    expect(node).toMatchObject({ selected: true, position: { x: 50, y: 0 }, width: 800, data: { tileCount: 3, zone: { name: 'Renamed' } } });
  });

  it('keeps the place and size of a zone being dragged or resized', () => {
    const known = { ...zoneNode(zone('z1')), dragging: true, position: { x: 99, y: 99 } };
    const [node] = withZone([known], zone('z1', { x: 50, clone: { repo: 'acme/app', path: '/r', phase: null, percent: 10 } }));
    expect(node).toMatchObject({ position: { x: 99, y: 99 }, data: { zone: { clone: { percent: 10 } } } });
  });
});

describe('withoutZone', () => {
  it('drops the zone and the items drawn in it', () => {
    const nodes = [zoneNode(zone('z1')), { id: 'item:a', parentId: 'z1', position: { x: 0, y: 0 }, data: {} }, zoneNode(zone('z2'))];
    expect(withoutZone(nodes, 'z1').map((node) => node.id)).toEqual(['z2']);
  });
});

describe('withSavedLayout', () => {
  const node = { ...zoneNode(zone('z')), width: 900, height: 700 };
  const layout = { x: 40, y: 60, width: 500, height: 300 };

  it('draws the zone at the layout just saved, and keeps it as its saved size, which it is never drawn smaller than', () => {
    const saved = withSavedLayout(node, layout);
    expect(saved).toMatchObject({ position: { x: 40, y: 60 }, width: 500, height: 300 });
    expect(saved.data.zone).toMatchObject(layout);
    expect(saved.data.zone.name).toBe('z');
  });

  it('leaves its place be when asked to, for a resize whose node React Flow has already moved', () => {
    const resized = withSavedLayout({ ...node, position: { x: 7, y: 9 } }, layout, { move: false });
    expect(resized).toMatchObject({ position: { x: 7, y: 9 }, width: 500, height: 300 });
    expect(resized.data.zone).toMatchObject(layout);
  });
});

describe('droppedLayout', () => {
  const drawn = { ...zoneNode(zone('z', { x: 24, y: 160 })), width: 900, height: 700 };

  it("lands a dragged zone where the drag's last change put it, though the board has not drawn it there yet", () => {
    expect(droppedLayout(drawn, { x: 24, y: 280 })).toEqual({ x: 24, y: 280, width: 900, height: 700 });
  });

  it('lands it as drawn when the drag put it nowhere new', () => {
    expect(droppedLayout(drawn, undefined)).toEqual({ x: 24, y: 160, width: 900, height: 700 });
  });
});
