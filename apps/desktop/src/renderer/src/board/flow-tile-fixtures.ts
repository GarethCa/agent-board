// A flow tile's facts in each of its states, for its gallery and its tests: one flow, "Product signals", fed by six
// sources, and a draft of a second. Times are local and fixed, so the tile reads the same on every machine.
import type { IntakeFlow, IntakeNode, IntakeSource } from '@agent-board/daemon/protocol';
import type { FlowTileFacts, FlowTileState } from './flow-tile';

/** The moment every fixture is read at: 15:30 local time. */
export const FLOW_TILE_NOW = new Date(2026, 10, 30, 15, 30).getTime();

const minutesAgo = (minutes: number) => new Date(FLOW_TILE_NOW - minutes * 60_000).toISOString();

const source = (id: string, kind: IntakeSource['kind'], name: string): IntakeSource => ({ id, kind, name, next: 'triage', config: {} });

const SOURCES: IntakeSource[] = [
  source('bugs', 'slack', 'bugs'),
  source('incident', 'incidentio', 'incident.io'),
  source('github', 'github', 'github'),
  source('linear', 'linear', 'linear'),
  source('feedback', 'slack', 'feedback'),
  source('hook', 'webhook', 'support form'),
];

const step = (id: string): IntakeNode => ({ id, kind: 'rule', name: id, config: {}, next: { yes: 'hold' } });

function flow(name: string, sources: IntakeSource[], steps: number, paused = false): IntakeFlow {
  const stamp = minutesAgo(600);
  return {
    id: 'flow-1',
    boardId: 'board-1',
    name,
    color: null,
    places: {},
    version: 3,
    paused,
    graph: { sources, nodes: Array.from({ length: steps }, (_, n) => step(`step-${n + 1}`)) },
    createdAt: stamp,
    updatedAt: stamp,
    savedBy: { kind: 'user' },
    savedAt: stamp,
    draft: null,
  };
}

const counts = (held: number) => ({ since: minutesAgo(15 * 60 + 30), in: 41, routed: 17, held, dropped: 20, waiting: 23, stuck: 0 });

/** The facts a flow tile in `state` draws from, as the design draws each. */
export function flowTileFixture(state: FlowTileState): FlowTileFacts {
  const base: FlowTileFacts = {
    flow: flow('Product signals', SOURCES, 12),
    counts: counts(4),
    down: {},
    lastItemAt: minutesAgo(2),
    draft: null,
    ticketsThisHour: { used: 2, cap: 3 },
  };
  switch (state) {
    case 'running':
      return { ...base, counts: counts(0) };
    case 'held':
      return base;
    case 'down':
      // Down since 15:02, the fixtures' now being 15:30.
      return { ...base, down: { incident: minutesAgo(28) } };
    case 'paused':
      return { ...base, flow: flow('Product signals', SOURCES, 12, true) };
    case 'draft':
      return { ...base, flow: flow('Bugs and incidents', SOURCES.slice(0, 2), 9), counts: null, lastItemAt: null, draft: { yesterday: 38 }, ticketsThisHour: undefined };
  }
}
