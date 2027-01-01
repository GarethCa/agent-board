import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent, BoardItem, Zone } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../../../packages/daemon/test/agent-fixture';
import { asDrawn, handoffLinks, withWorkLaidOut } from './drawn-board';
import { withItem } from './items/items';
import { withTiles, type BoardNode } from './tiles';
import { zoneFixture } from './zone-fixture';
import { withZone } from './zone-nodes';

const T = '2026-01-05T09:00:00.000Z';
const at = (x: number, y: number) => ({ x, y, z: 0 });
const agent = (id: string, fields: Partial<Agent> = {}): Agent => ({ ...agentFixture({}), sessionId: id, name: id, zoneId: 'shop', state: 'running', ...fields });
const ended = { state: 'done', endedAt: T } as const;
const card = (id: string, kind: BoardItem['kind'], data: object) => ({ id, boardId: 'b', zoneId: 'shop', huddle: null, kind, x: 580, y: 44, z: 0, width: 340, height: 244, rotation: 0, data, createdAt: T, updatedAt: T }) as unknown as BoardItem;

/** A board drawn from its records, as the app draws one. */
function draw(zone: Partial<Zone>, agents: Agent[], items: BoardItem[] = [], edges: { from: string; to: string }[] = []): Map<string, BoardNode> {
  const zones = withZone([], zoneFixture('shop', { width: 1800, height: 1200, ...zone }));
  const nodes = items.reduce((made, item) => withItem(made, item), withTiles(zones, agents, [], []));
  const laid = withWorkLaidOut(nodes, { agents, links: handoffLinks(edges), shows: 'explicit', choice: { freed: new Set(), doneShown: new Set(), open: null } });
  return new Map(asDrawn(laid).map((node) => [node.id, node]));
}

describe('a board as drawn', () => {
  it('hides what a done line holds', () => {
    const line = card('d', 'done-line', { tickets: [{ key: 'agent:old', issue: null, title: 'Old', pr: null, members: ['agent:old'], notes: [], doneAt: T }] });
    const drawn = draw({ layoutRule: 'spine' }, [agent('new', { position: at(20, 44) }), agent('old', { ...ended, position: at(300, 300) })], [line]);
    expect([drawn.get('agent:old')!.hidden, drawn.get('agent:new')!.hidden ?? false]).toEqual([true, false]);
  });

  it('folds the clocks a zone set aside into one chip', () => {
    const clock = (id: string) => card(id, 'clock', { cron: '0 9 * * *', enabled: true, does: 'message', agent: 'a', prompt: 'go', fresh: {}, tucked: true });
    const drawn = draw({ layoutRule: 'spine' }, [agent('a', { position: at(20, 200) })], [clock('c1'), clock('c2'), clock('c3')]);
    expect(['c1', 'c2', 'c3'].map((id) => drawn.get(`item:${id}`)!.hidden ?? false)).toEqual([false, true, true]);
    expect(drawn.get('item:c1')!.width).toBe(56);
  });

  it('puts a stage board’s agents on its block', () => {
    const crew = ['1', '2', '3'].map((id, index) => agent(id, { spawnedBy: 'lead', position: at(20 + 270 * index, 44), ...(index === 2 ? ended : {}) }));
    const drawn = draw({}, [agent('lead', { position: at(20, 900) }), ...crew], [card('sb', 'stages', { joined: [], left: [], showDone: false })]);
    expect(drawn.get('item:sb')!.width).toBe(1140);
    expect(['1', '2'].map((id) => drawn.get(`agent:${id}`)!.position)).toEqual([{ x: 882, y: 146 }, { x: 882, y: 334 }]);
    expect(drawn.get('agent:3')!.hidden).toBe(true);
  });

  it('lays agents joined by a hand-off out together in clusters', () => {
    const agents = ['a', 'b', 'c'].map((id, index) => agent(id, { createdAt: `2026-01-04T1${index}:00:00.000Z` }));
    const places = (edges: { from: string; to: string }[]) => {
      const drawn = draw({ layoutMode: 'clusters' }, agents, [], edges);
      return agents.map(({ sessionId }) => drawn.get(`agent:${sessionId}`)!.position);
    };
    expect(places([{ from: 'a', to: 'c' }])).not.toEqual(places([]));
  });

  it('draws a folded zone as a chip with nothing of its inside, and each zone’s tab over its tiles', () => {
    expect(draw({ folded: true }, [agent('a')]).get('agent:a')?.hidden ?? true).toBe(true);
    expect(draw({}, [agent('a')]).get('shop')!.style).toMatchObject({ transform: 'none', zIndex: 'auto' });
  });
});

it('is laid out here alone: Board.tsx has no step beside these but a cluster as it is dragged', () => {
  const board = readFileSync(join(import.meta.dirname, 'Board.tsx'), 'utf8');
  const steps = (from: string) => {
    const start = board.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    return [...board.slice(start, board.indexOf('\n  );', start)).matchAll(/\b(with\w+|asDrawn)\(/g)].map(([, name]) => name);
  };
  expect(steps('const shelved = useMemo(')).toEqual(['withWorkLaidOut']);
  expect(steps('const drawn = useMemo(')).toEqual(['asDrawn', 'withClusterDraft']);
});
