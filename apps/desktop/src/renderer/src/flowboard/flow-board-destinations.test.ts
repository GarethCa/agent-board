import { describe, expect, it } from 'vitest';
import type { Agent, Board, BoardItem, IntakeOutcomeNode, Zone } from '@agent-board/daemon/protocol';
import { destinationOf, type FlowWorld } from './flow-board-destinations';

const board = (id: string, name: string, kind: Board['kind'] = 'board') => ({ id, name, kind }) as Board;
const zone = (id: string, boardId: string, name: string) => ({ id, boardId, name }) as Zone;
const queue = (id: string, zoneId: string, title: string, count: number) => ({ id, kind: 'queue', zoneId, data: { title, count } }) as unknown as BoardItem;
const agent = (sessionId: string, zoneId: string, more: Partial<Agent> = {}) =>
  ({ sessionId, zoneId, state: 'running', endedAt: null, flag: null, seen: false, ask: null, plan: null, permissions: [], startup: null, ledBy: null, ...more }) as unknown as Agent;
const outcome = (outcome: IntakeOutcomeNode['outcome'], config: Record<string, unknown> = {}): IntakeOutcomeNode => ({ id: 'n', kind: 'outcome', name: 'End', outcome, config });

const world: FlowWorld = {
  boardId: 'brd_flows',
  boards: [board('brd_flows', 'Intake', 'flow'), board('brd_work', 'Work')],
  zones: [zone('z1', 'brd_work', 'Web app')],
  items: [queue('q1', 'z1', 'Bugs', 4), queue('q2', 'z1', 'Docs', 0)],
  agents: [agent('a1', 'z1'), agent('a2', 'z1', { state: 'waiting', flag: { to: 'user' } } as Partial<Agent>), agent('a3', 'z1', { endedAt: '2026-12-01T00:00:00.000Z' }), agent('a9', 'z9')],
  shows: 'explicit',
};

describe('destinationOf', () => {
  it('finds a queue by its id or its title, with how many jobs wait on it and the board it is on', () => {
    expect(destinationOf(outcome('queue', { zoneId: 'z1', queue: 'q1' }), world)).toEqual({ name: 'Bugs', where: 'Web app · Work', boardId: 'brd_work', line: '4 waiting', problem: null });
    expect(destinationOf(outcome('queue', { zoneId: 'z1', queue: 'docs' }), world)).toMatchObject({ name: 'Docs', line: 'Empty' });
  });

  it('says a huddle’s zone, and its agents now, those that need you first', () => {
    expect(destinationOf(outcome('huddle', { zoneId: 'z1' }), world)).toEqual({ name: 'Web app', where: 'Work', boardId: 'brd_work', line: '2 agents · 1 needs you', problem: null });
    expect(destinationOf(outcome('huddle', { zoneId: 'z1' }), { ...world, agents: [] })).toMatchObject({ line: 'No agents yet' });
  });

  it('says the agent an agent end sends to, where it is and how it stands now', () => {
    const named = { ...world, agents: world.agents.map((each) => ({ ...each, name: `Agent ${each.sessionId}` }) as Agent) };
    expect(destinationOf(outcome('agent', { agentId: 'a1' }), named)).toEqual({ name: 'Agent a1', where: 'Web app · Work', boardId: 'brd_work', line: 'Working', problem: null });
    expect(destinationOf(outcome('agent', { agentId: 'a2' }), named)).toMatchObject({ name: 'Agent a2', line: 'Needs you' });
  });

  it('says an end that sends to the item’s own agent goes to the agent each pull request names, with no problem', () => {
    expect(destinationOf(outcome('agent', { itemAgent: true }), world)).toEqual({ name: 'End', where: '', boardId: null, line: 'The agent each pull request names', problem: null });
    expect(destinationOf({ ...outcome('agent', { itemAgent: true }), name: '' }, world)).toMatchObject({ name: 'The item’s agent', problem: null });
  });

  it('says whose agent a message end goes to, the one that wrote or reviewed each pull request', () => {
    expect(destinationOf(outcome('message', { to: 'prAuthorAgent' }), world)).toEqual({ name: 'End', where: '', boardId: null, line: 'Each pull request’s author', problem: null });
    expect(destinationOf({ ...outcome('message', { to: 'prReviewerAgent' }), name: '' }, world)).toMatchObject({ name: 'The pull request’s agent', line: 'Each pull request’s reviewer' });
  });

  it('says an agent end that names no agent, or one that has ended or gone, leaves its items stuck', () => {
    expect(destinationOf(outcome('agent'), world)).toMatchObject({ name: 'End', problem: 'Names no agent', boardId: null });
    expect(destinationOf(outcome('agent', { agentId: 'a3' }), world)).toMatchObject({ problem: 'Its agent has ended', boardId: null });
    expect(destinationOf(outcome('agent', { agentId: 'nobody' }), world)).toMatchObject({ problem: 'Its agent is gone', boardId: null });
  });

  it('says what is wrong with a destination it cannot find', () => {
    expect(destinationOf(outcome('huddle'), world)).toMatchObject({ problem: 'Names no zone', boardId: null });
    expect(destinationOf(outcome('huddle', { zoneId: 'gone' }), world)).toMatchObject({ problem: 'Its zone was deleted', boardId: null });
    expect(destinationOf(outcome('queue', { zoneId: 'z1', queue: 'Nope' }), world)).toMatchObject({ name: 'Nope', problem: 'No queue Nope in Web app', boardId: 'brd_work' });
  });

  it('says which queue it means is unclear when two in the zone have its title, as the app does when an item reaches it', () => {
    const twice = { ...world, items: [...world.items, queue('q3', 'z1', 'bugs', 1)] };
    expect(destinationOf(outcome('queue', { zoneId: 'z1', queue: 'Bugs' }), twice)).toMatchObject({ name: 'Bugs', problem: '2 queues named Bugs in Web app', line: '' });
    expect(destinationOf(outcome('queue', { zoneId: 'z1', queue: 'q3' }), twice)).toMatchObject({ name: 'bugs', problem: null });
  });
});
