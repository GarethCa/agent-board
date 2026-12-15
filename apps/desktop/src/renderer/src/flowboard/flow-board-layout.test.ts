import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import type { EdgePoint } from '@agent-board/daemon/protocol';
import { samplePath } from '../board/connectors/geometry';
import { crossesAny } from '../board/connectors/route';
import type { Rect } from '../geometry';
import { flowBoardLayout, type FlowBoardNode } from './flow-board-layout';

/** A flow with only what the layout reads filled in. */
function flow(id: string, graph: IntakeGraph, more: Partial<IntakeFlow> = {}): IntakeFlow {
  return {
    id,
    boardId: 'brd_flows',
    name: `Flow ${id}`,
    color: null,
    places: {},
    version: 1,
    paused: false,
    graph,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    savedBy: { kind: 'user' },
    savedAt: '2026-12-01T09:00:00.000Z',
    draft: null,
    ...more,
  } as IntakeFlow;
}

/** Issues come in, a rule asks whether each is a bug, bugs go to a queue and the rest wait for the user. */
const triage: IntakeGraph = {
  sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'bug', config: {} }],
  nodes: [
    { id: 'bug', kind: 'rule', name: 'Is it a bug?', config: {}, next: { yes: 'fix', no: 'ask' } },
    { id: 'fix', kind: 'outcome', name: 'Fix queue', outcome: 'queue', config: { zoneId: 'zone_web', queue: 'Fixes' } },
    { id: 'ask', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} },
  ],
};

/** Whether `point` is within `rect`. */
const inside = (point: EdgePoint, rect: Rect) => point.x > rect.x && point.x < rect.x + rect.width && point.y > rect.y && point.y < rect.y + rect.height;

const byId = (nodes: readonly FlowBoardNode[]) => new Map(nodes.map((node) => [node.id, node]));

describe('flowBoardLayout', () => {
  it('lays a limit out as a step in its own column, one line in and one line out', () => {
    const limited: IntakeGraph = {
      sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'all-agents', config: {} }],
      nodes: [
        { id: 'all-agents', kind: 'limit', name: 'All agents', config: { atATime: 6, perHour: 3, freesWhen: 'finished' }, next: 'fix' },
        { id: 'fix', kind: 'outcome', name: 'Fix it', outcome: 'huddle', config: {} },
      ],
    };
    const lane = flowBoardLayout([flow('a', limited)], '#3b5bdb').lanes[0]!;
    const nodes = byId(lane.nodes);
    const limit = nodes.get('all-agents')!;
    expect(limit).toMatchObject({ kind: 'limit', limit: limited.nodes[0], width: 220, height: 96 });
    expect(nodes.get('issues')!.x + nodes.get('issues')!.width).toBeLessThan(limit.x);
    expect(limit.x + limit.width).toBeLessThan(nodes.get('fix')!.x);
    expect(lane.lines.map(({ from, to, answer }) => ({ from, to, answer }))).toEqual([
      { from: 'issues', to: 'all-agents', answer: null },
      { from: 'all-agents', to: 'fix', answer: null },
    ]);
  });

  it('lays a flow with no places out left to right: its sources, then its steps, then where items end', () => {
    const { lanes } = flowBoardLayout([flow('a', triage)], '#3b5bdb');
    expect(lanes).toHaveLength(1);
    const nodes = byId(lanes[0]!.nodes);
    expect(nodes.get('issues')!.kind).toBe('source');
    expect(nodes.get('bug')!.kind).toBe('rule');
    expect(nodes.get('fix')!.kind).toBe('queue');
    expect(nodes.get('ask')!.kind).toBe('hold');
    const right = (id: string) => nodes.get(id)!.x + nodes.get(id)!.width;
    expect(right('issues')).toBeLessThan(nodes.get('bug')!.x);
    expect(right('bug')).toBeLessThan(nodes.get('fix')!.x);
    expect(nodes.get('fix')!.x).toBe(nodes.get('ask')!.x);
  });

  it('draws a step where the flow placed it, and one it has no place for in its column, clear of the rest', () => {
    // The rule is placed exactly where the app would put the queue, so the queue has to go below it.
    const placed = flow('a', triage, { places: { issues: { x: 0, y: 0 }, bug: { x: 660, y: 0 } } });
    const nodes = byId(flowBoardLayout([placed], '#3b5bdb').lanes[0]!.nodes);
    expect(nodes.get('bug')).toMatchObject({ x: 660, y: 0, placed: true });
    expect(nodes.get('issues')).toMatchObject({ x: 0, y: 0, placed: true });
    const queue = nodes.get('fix')!;
    expect(queue.placed).toBe(false);
    expect(queue.x).toBe(660);
    expect(queue.y).toBeGreaterThanOrEqual(nodes.get('bug')!.y + nodes.get('bug')!.height);
  });

  it('stacks the lanes of flows with no places one under another, each in its own colour or else the board\'s', () => {
    const { lanes, bounds } = flowBoardLayout([flow('a', triage, { color: '#0b7285' }), flow('b', triage, { paused: true })], '#3b5bdb');
    expect(lanes.map((lane) => [lane.name, lane.color, lane.paused])).toEqual([
      ['Flow a', '#0b7285', false],
      ['Flow b', '#3b5bdb', true],
    ]);
    const [first, second] = lanes;
    expect(second!.y).toBeGreaterThan(first!.y + first!.height);
    for (const lane of lanes) {
      for (const node of lane.nodes) {
        expect(node.x).toBeGreaterThanOrEqual(lane.x);
        expect(node.y).toBeGreaterThanOrEqual(lane.y);
        expect(node.x + node.width).toBeLessThanOrEqual(lane.x + lane.width);
        expect(node.y + node.height).toBeLessThanOrEqual(lane.y + lane.height);
      }
    }
    expect(bounds).toEqual({ x: first!.x, y: first!.y, width: Math.max(first!.width, second!.width), height: second!.y + second!.height - first!.y });
  });

  it('joins each source to its first step, and each decider to where each answer goes, with the answer on its line', () => {
    const { lines } = flowBoardLayout([flow('a', triage)], '#3b5bdb').lanes[0]!;
    expect(lines.map((line) => [line.from, line.to, line.answer])).toEqual([
      ['issues', 'bug', null],
      ['bug', 'fix', 'yes'],
      ['bug', 'ask', 'no'],
    ]);
    for (const line of lines) expect(line.path).toMatch(/^M/);
  });

  it('puts a step one more column right than the furthest step that leads to it', () => {
    const graph: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'first', config: {} }],
      nodes: [
        { id: 'first', kind: 'rule', name: 'First', config: {}, next: { a: 'second', b: 'last' } },
        { id: 'second', kind: 'quickAgent', name: 'Second', config: {}, next: { yes: 'last', no: 'gone' } },
        { id: 'last', kind: 'function', name: 'Last', config: {}, next: { ok: 'gone' } },
        { id: 'gone', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const nodes = byId(flowBoardLayout([flow('a', graph)], '#3b5bdb').lanes[0]!.nodes);
    expect(nodes.get('second')!.x).toBeGreaterThan(nodes.get('first')!.x);
    expect(nodes.get('last')!.x).toBeGreaterThan(nodes.get('second')!.x);
    expect(nodes.get('gone')!.x).toBeGreaterThan(nodes.get('last')!.x);
  });

  it('takes a line that skips a column round the steps in between, never behind one', () => {
    const graph: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'first', config: {} }],
      nodes: [
        { id: 'first', kind: 'rule', name: 'First', config: {}, next: { a: 'second', b: 'last' } },
        { id: 'second', kind: 'quickAgent', name: 'Second', config: {}, next: { yes: 'last', no: 'gone' } },
        { id: 'last', kind: 'function', name: 'Last', config: {}, next: { ok: 'gone' } },
        { id: 'gone', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const { nodes, lines } = flowBoardLayout([flow('a', graph)], '#3b5bdb').lanes[0]!;
    for (const line of lines) {
      const others = nodes.filter((node) => node.id !== line.from && node.id !== line.to);
      expect(crossesAny(samplePath(line.path), others), `${line.from} → ${line.to}`).toBe(false);
      expect(others.some((node) => inside(line.label, node)), `${line.from} → ${line.to}'s answer`).toBe(false);
    }
  });

  it('draws two answers that go to the same step as one line, carrying both', () => {
    const both: IntakeGraph = { ...triage, nodes: [{ ...triage.nodes[0]!, next: { yes: 'fix', no: 'fix' } } as IntakeGraph['nodes'][number], triage.nodes[1]!] };
    const { lines } = flowBoardLayout([flow('a', both)], '#3b5bdb').lanes[0]!;
    expect(lines.map((line) => [line.from, line.to, line.answer])).toEqual([
      ['issues', 'bug', null],
      ['bug', 'fix', 'yes · no'],
    ]);
  });

  it('makes a rule\'s card as tall as its answers need', () => {
    const answers = (count: number) => Array.from({ length: count }, (_, index) => ({ answer: `a${index}`, when: { field: 'title', op: 'contains', value: 'x' } }));
    const rule = (id: string, count: number): IntakeGraph => ({
      sources: [{ id: `${id}-in`, kind: 'webhook', name: 'Hook', next: id, config: {} }],
      nodes: [{ id, kind: 'rule', name: 'Sort', config: { answers: answers(count), otherwise: 'rest' }, next: { rest: `${id}-out` } }, { id: `${id}-out`, kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }],
    });
    const [short, long] = flowBoardLayout([flow('a', rule('short', 1)), flow('b', rule('long', 5))], '#3b5bdb').lanes.map((lane) => byId(lane.nodes));
    expect(long!.get('long')!.height).toBeGreaterThan(short!.get('short')!.height);
  });

  it('draws a router as a rule is drawn, a card as tall as its rows, with a line to each destination it picks', () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ answer: `r${index}`, when: { field: 'team', test: 'is', value: `t${index}` } }));
    const routed = (id: string, count: number): IntakeGraph => ({
      sources: [{ id: `${id}-in`, kind: 'linear', name: 'Tickets', next: id, config: {} }],
      nodes: [
        { id, kind: 'router', name: 'By team', config: { answers: rows(count), otherwise: 'rest' }, next: { r0: `${id}-web`, rest: `${id}-ok` } },
        { id: `${id}-web`, kind: 'outcome', name: 'Web lead', outcome: 'agent', config: { agentId: 'web-lead' } },
        { id: `${id}-ok`, kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} },
      ],
    });
    const [short, long] = flowBoardLayout([flow('a', routed('short', 1)), flow('b', routed('long', 5))], '#3b5bdb').lanes;
    const nodes = byId(short!.nodes);
    expect(nodes.get('short')!.kind).toBe('router');
    expect(byId(long!.nodes).get('long')!.height).toBeGreaterThan(nodes.get('short')!.height);
    const asRule: IntakeGraph = { ...triage, nodes: [{ id: 'bug', kind: 'rule', name: 'Sort', config: { answers: rows(1), otherwise: 'rest' }, next: {} }] };
    expect(nodes.get('short')!.height).toBe(byId(flowBoardLayout([flow('c', asRule)], '#3b5bdb').lanes[0]!.nodes).get('bug')!.height);
    expect(short!.lines.map(({ from, to, answer }) => ({ from, to, answer }))).toEqual([
      { from: 'short-in', to: 'short', answer: null },
      { from: 'short', to: 'short-web', answer: 'r0' },
      { from: 'short', to: 'short-ok', answer: 'rest' },
    ]);
  });

  it('draws an agent end as a pill in the ends column, its outcome kept for the card', () => {
    const sent: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'lead', config: {} }],
      nodes: [
        { id: 'lead', kind: 'quickAgent', name: 'Urgent?', config: {}, next: { yes: 'agent', no: 'queue' } },
        { id: 'agent', kind: 'outcome', name: 'Web lead', outcome: 'agent', config: { agentId: 'web-lead' } },
        { id: 'queue', kind: 'outcome', name: 'Later', outcome: 'queue', config: {} },
      ],
    };
    const nodes = byId(flowBoardLayout([flow('a', sent)], '#3b5bdb').lanes[0]!.nodes);
    const agent = nodes.get('agent')!;
    expect(agent.kind).toBe('agent');
    expect('outcome' in agent && agent.outcome.config.agentId).toBe('web-lead');
    expect(agent.x).toBe(nodes.get('queue')!.x);
    expect({ width: agent.width, height: agent.height }).toEqual({ width: nodes.get('queue')!.width, height: nodes.get('queue')!.height });
  });

  it('leaves out a line to a step the flow does not have', () => {
    const broken: IntakeGraph = { sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'nowhere', config: {} }], nodes: [] };
    const [lane] = flowBoardLayout([flow('a', broken)], '#3b5bdb').lanes;
    expect(lane!.nodes.map((node) => node.id)).toEqual(['in']);
    expect(lane!.lines).toEqual([]);
  });

  it('has nothing to draw for a board with no flows', () => {
    expect(flowBoardLayout([], '#3b5bdb')).toEqual({ lanes: [], loose: [], bounds: null });
  });

  it('draws loose steps where they were placed, in no lane and with no lines, and one with no place below every lane', () => {
    const loose: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Webhook', next: '', config: {} }],
      nodes: [
        { id: 'sort', kind: 'rule', name: 'Rule', config: {}, next: { otherwise: '' } },
        { id: 'end', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const layout = flowBoardLayout([flow('a', triage)], '#3b5bdb', { graph: loose, places: { in: { x: -500, y: -400 }, sort: { x: 900, y: 40 } } });
    const nodes = byId(layout.loose);
    expect(nodes.get('in')).toMatchObject({ flowId: '', kind: 'source', x: -500, y: -400, placed: true });
    expect(nodes.get('sort')).toMatchObject({ flowId: '', kind: 'rule', x: 900, y: 40, placed: true });
    const lane = layout.lanes[0]!;
    expect(nodes.get('end')).toMatchObject({ placed: false });
    expect(nodes.get('end')!.y).toBeGreaterThan(lane.y + lane.height);
    expect(lane.nodes.map((node) => node.id)).not.toContain('in');
    expect(layout.bounds).toMatchObject({ x: -500, y: -400 });
  });

  it('gives the lanes the same places with loose steps or without', () => {
    const without = flowBoardLayout([flow('a', triage)], '#3b5bdb');
    const withLoose = flowBoardLayout([flow('a', triage)], '#3b5bdb', { graph: { sources: [], nodes: [{ id: 'x', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }] }, places: { x: { x: 40, y: 80 } } });
    expect(withLoose.lanes).toEqual(without.lanes);
  });
});
