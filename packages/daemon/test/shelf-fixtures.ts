// What the layout tests of a zone on shelves and in clusters share: agents and a zone's input.
import { CHIP_SIZE } from '../src/board-layout.ts';
import type { Agent } from '../src/protocol.ts';
import type { ShelfInput } from '../src/shelf-layout.ts';

const T0 = '2026-01-05T09:00:00.000Z';
export const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();

/** An agent in zone `z`, idle and never started, with what a test says. */
export function agent(sessionId: string, fields: Partial<Agent> = {}): Agent {
  return {
    sessionId,
    name: sessionId,
    zoneId: 'z',
    repoRoot: '/repo',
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
    state: 'idle',
    endedAt: null,
    exitCode: null,
    shellSessionId: null,
    shellHarness: null,
    permissions: [],
    commands: [],
    shells: [],
    workflows: [],
    ask: null,
    removeAsk: null,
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

export const pr = (state: 'open' | 'draft' | 'merged' | 'closed') => ({ number: 7, title: 'Fix it', url: 'https://example.com/pr/7', state, checks: 'none' as const });
export const closed = { endedAt: at(30), exitCode: 0, state: 'done' as const };

export function input(agents: Agent[], fields: Partial<ShelfInput> = {}): ShelfInput {
  return {
    agents,
    zoneId: 'z',
    spacing: 'normal',
    width: 1600,
    pinned: new Set(),
    heads: [],
    links: [],
    shows: 'explicit',
    sizeOf: (key) => (key.startsWith('agent:closed') ? CHIP_SIZE : { width: 256, height: 136 }),
    footOf: () => false,
    doneShown: false,
    ...fields,
  };
}

export const crew = () => [
  agent('lead', { state: 'running' }),
  agent('impl-1', { role: 'implementer', issue: { id: 'ACME-1', title: 'Login redirect' } as Agent['issue'], state: 'running', createdAt: at(1) }),
  agent('rev-1', { role: 'reviewer', reviewOf: 'impl-1', state: 'idle', createdAt: at(2) }),
  agent('impl-2', { role: 'implementer', issue: { id: 'ACME-2', title: 'Export CSV' } as Agent['issue'], state: 'needs-permission', createdAt: at(3) }),
  agent('impl-3', { role: 'implementer', finishedAt: at(9), pullRequests: [pr('open')], createdAt: at(4) }),
  agent('impl-4', { role: 'implementer', state: 'scheduled', createdAt: at(5) }),
  agent('closed-5', { role: 'implementer', ...closed, createdAt: at(6) }),
  agent('elsewhere', { zoneId: 'other', state: 'running' }),
];
