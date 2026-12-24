import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import type { EdgePoint } from '@agent-board/daemon/protocol';
import { samplePath } from '../board/connectors/geometry';
import { crossesAny } from '../board/connectors/route';
import type { Rect } from '../geometry';
import { FLOW_STARTERS } from './flow-starters';
import { ANSWER_ROW, flowBoardLayout, inEndOf, labelBox, LINE_GAP, NOTE_WIDTH, noteHeight, OPEN_FOOT, OPEN_ROW, OPEN_WIDTH, wrappedLines, type FlowBoardNode } from './flow-board-layout';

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
    { id: 'ask', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
  ],
};

/** Whether `point` is within `rect`. */
const inside = (point: EdgePoint, rect: Rect) => point.x > rect.x && point.x < rect.x + rect.width && point.y > rect.y && point.y < rect.y + rect.height;

const byId = (nodes: readonly FlowBoardNode[]) => new Map(nodes.map((node) => [node.id, node]));

/** The points a path of straight stretches goes through, in order. */
const corners = (path: string): EdgePoint[] => [...path.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));

/** Whether two paths of square stretches run along the same track for any length. */
function sharedStretch(a: string, b: string): boolean {
  const stretches = (path: string) => corners(path).slice(1).map((to, index, all) => [index === 0 ? corners(path)[0]! : all[index - 1]!, to] as const);
  const overlap = (a1: number, a2: number, b1: number, b2: number) => Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2)) > 0.5;
  return stretches(a).some(([p, q]) =>
    stretches(b).some(([r, s]) => {
      const flat = Math.abs(p.y - q.y) < 0.5 && Math.abs(r.y - s.y) < 0.5;
      const upright = Math.abs(p.x - q.x) < 0.5 && Math.abs(r.x - s.x) < 0.5;
      if (flat) return Math.abs(p.y - r.y) < 1 && overlap(p.x, q.x, r.x, s.x);
      if (upright) return Math.abs(p.x - r.x) < 1 && overlap(p.y, q.y, r.y, s.y);
      return false;
    }),
  );
}

/** A flow whose rules' answers go on as `next` says, each other step an outcome with no way on. */
function rules(next: Record<string, string[]>): IntakeGraph {
  const steps = [...new Set([...Object.keys(next), ...Object.values(next).flat()])].sort();
  return {
    sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 's0', config: {} }],
    nodes: steps.map((id) =>
      next[id] === undefined
        ? { id, kind: 'outcome', name: id, outcome: 'hold', config: {} }
        : { id, kind: 'rule', name: id, config: {}, next: Object.fromEntries(next[id].map((to, index) => [`a${index}`, to])) },
    ),
  };
}

/**
 * What is wrong with a flow's lines: each two on one track, each that runs within 12 of a step it neither leaves nor
 * reaches, and each that runs through one of its own two, or along its top or bottom edge.
 */
function tangles(graph: IntakeGraph, places: IntakeFlow['places'] = {}): string[] {
  const { nodes, lines } = flowBoardLayout([flow('a', graph, { places })], '#3b5bdb').lanes[0]!;
  return lines.flatMap((line, index) => {
    const others = nodes.filter((node) => node.id !== line.from && node.id !== line.to);
    // A hair inside the 12, as a line may run right on its edge.
    const close = others.filter((node) => crossesAny(samplePath(line.path), [{ x: node.x - 11.5, y: node.y - 11.5, width: node.width + 23, height: node.height + 23 }]));
    const shared = lines.slice(index + 1).filter((other) => sharedStretch(line.path, other.path));
    const through = nodes.filter((node) => (node.id === line.from || node.id === line.to) && crossesAny(samplePath(line.path), [{ x: node.x + 1, y: node.y - 1, width: node.width - 2, height: node.height + 2 }]));
    return [...shared.map((other) => `${line.id} and ${other.id} share a track`), ...through.map((node) => `${line.id} runs through ${node.id}`), ...close.map((node) => `${line.id} is close to ${node.id}`)];
  });
}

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
    expect(limit).toMatchObject({ kind: 'limit', limit: limited.nodes[0], width: 220 });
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

  it('draws two answers that go to the same step as two lines, each from its own answer and with its own chip', () => {
    const both: IntakeGraph = { ...triage, nodes: [{ ...triage.nodes[0]!, next: { yes: 'fix', no: 'fix' } } as IntakeGraph['nodes'][number], triage.nodes[1]!] };
    const { nodes, lines } = flowBoardLayout([flow('a', both)], '#3b5bdb').lanes[0]!;
    expect(lines.map((line) => [line.from, line.to, line.answer])).toEqual([
      ['issues', 'bug', null],
      ['bug', 'fix', 'yes'],
      ['bug', 'fix', 'no'],
    ]);
    const bug = byId(nodes).get('bug')!;
    const [yes, no] = lines.slice(1);
    for (const [line, out] of [[yes!, bug.outs[0]!], [no!, bug.outs[1]!]] as const) expect(samplePath(line.path)[0]!.y).toBeCloseTo(bug.y + out.y);
    expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);
    // Each chip by its own line's start, clear of the other's.
    expect(Math.abs(yes!.label.y - no!.label.y)).toBeGreaterThanOrEqual(ANSWER_ROW);
  });

  it('draws three lines into one step side by side, a few pixels apart, never on one track', () => {
    const three: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'sort', config: {} }],
      nodes: [
        { id: 'sort', kind: 'rule', name: 'Sort', config: {}, next: { a: 'end', b: 'end', c: 'end' } },
        { id: 'end', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
      ],
    };
    const { nodes, lines } = flowBoardLayout([flow('a', three)], '#3b5bdb').lanes[0]!;
    const into = lines.filter((line) => line.to === 'end');
    expect(into.map((line) => line.answer)).toEqual(['a', 'b', 'c']);
    for (const [index, line] of into.entries()) {
      for (const other of into.slice(index + 1)) {
        expect(sharedStretch(line.path, other.path), `${line.answer} and ${other.answer}`).toBe(false);
      }
    }
    // Each comes square into the step's left side, a gap from the next.
    const end = byId(nodes).get('end')!;
    const ends = into.map((line) => line.end);
    for (const point of ends) expect(point.x).toBeCloseTo(end.x);
    const ys = ends.map((point) => point.y).sort((a, b) => a - b);
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(LINE_GAP);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(LINE_GAP);
  });

  it('spreads lines that go round a step in their way off one track, with their chips clear of the step they leave', () => {
    const skip: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'sort', config: {} }],
      nodes: [
        { id: 'sort', kind: 'rule', name: 'Sort', config: {}, next: { yes: 'mid', no: 'end', maybe: 'end' } },
        { id: 'mid', kind: 'rule', name: 'Then', config: {}, next: { go: 'end' } },
        { id: 'end', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
      ],
    };
    const { nodes, lines } = flowBoardLayout([flow('a', skip)], '#3b5bdb').lanes[0]!;
    const sort = byId(nodes).get('sort')!;
    expect(byId(nodes).get('end')!.x).toBeGreaterThan(byId(nodes).get('mid')!.x);
    for (const [index, line] of lines.entries()) {
      for (const other of lines.slice(index + 1)) {
        expect(sharedStretch(line.path, other.path), `${line.from}:${line.answer} and ${other.from}:${other.answer}`).toBe(false);
      }
    }
    for (const line of lines.filter((each) => each.from === 'sort')) {
      expect(line.label.x - (sort.x + sort.width), `${line.answer}'s chip`).toBeGreaterThanOrEqual(10);
    }
  });

  it.each<[string, Record<string, string[]>]>([
    ['a line moved off one track onto the next', { s0: ['s5', 's1', 's4', 's3'], s1: ['s4'], s5: ['s4'] }],
    ['two lines that loop back to one step', { s0: ['s3'], s1: ['s2', 's4', 's2'], s2: ['s4', 's4'] }],
    ['a line moved onto the end of another', { s0: ['s4', 's3', 's2'], s1: ['s4', 's4', 's3'], s2: ['s4', 's3'] }],
    ['a line that leaves one step level with where another reaches the next', { s0: ['s1', 's3'], s1: ['s4', 's2', 's3', 's3'], s2: ['s3', 's4'] }],
  ])('never leaves two lines on one track, and keeps each clear of the steps it passes: %s', (_, next) => {
    expect(tangles(rules(next))).toEqual([]);
  });

  it.each<[string, Record<string, string[]>, IntakeFlow['places']]>([
    [
      'four lines turning up in a narrow gap',
      { s0: ['s1', 's1', 's1', 's3'], s1: ['s2'] },
      { in: { x: -75, y: 211 }, s0: { x: 358, y: 64 }, s1: { x: 583, y: -172 }, s3: { x: 593, y: -43 }, s2: { x: 688, y: 248 } },
    ],
    [
      'two lines back to a step above the one they leave',
      { s0: ['s1'], s1: ['s3', 's2', 's2'] },
      { in: { x: 28, y: 64 }, s0: { x: 358, y: 64 }, s1: { x: 688, y: 64 }, s3: { x: 1018, y: 64 }, s2: { x: 881, y: -87 } },
    ],
  ])('keeps lines apart, and out of the steps they join, once steps are dragged: %s', (_, next, places) => {
    expect(tangles(rules(next), places).filter((wrong) => !wrong.includes('is close to'))).toEqual([]);
  });

  it('keeps a line on the same way as its step is dragged through a fraction of a pixel', () => {
    const pointsAt = (x: number) => {
      const { lines } = flowBoardLayout([flow('a', rules({ s0: ['s1'] }), { places: { in: { x: 28, y: 64 }, s0: { x, y: 235 }, s1: { x: 688, y: 64 } } })], '#3b5bdb').lanes[0]!;
      return corners(lines.find(({ to }) => to === 's1')!.path);
    };
    const [whole, part] = [pointsAt(43), pointsAt(43.3334)];
    expect(part).toHaveLength(whole.length);
    part.forEach((point, index) => {
      expect(Math.abs(point.x - whole[index]!.x)).toBeLessThan(1);
      expect(Math.abs(point.y - whole[index]!.y)).toBeLessThan(1);
    });
  });

  /** Made-up flows, the same each run, and a way to pick a number below another. */
  function* madeUp(count: number) {
    let seed = 7;
    const below = (count: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * count);
    };
    for (let made = 0; made < count; made++) {
      const steps = 4 + below(6);
      const next = Object.fromEntries(
        Array.from({ length: 1 + below(steps - 2) }, (_, index) => [`s${index}`, Array.from({ length: 1 + below(4) }, () => `s${index + 1 + below(steps - index - 1)}`)]),
      );
      yield { next, below };
    }
  }

  it('never leaves two lines on one track in any of 300 made-up flows', () => {
    for (const { next } of madeUp(300)) expect(tangles(rules(next)), JSON.stringify(next)).toEqual([]);
  });

  it('never leaves two lines on one track in made-up flows with one to three steps dragged', () => {
    let laid = 0;
    for (const { next, below } of madeUp(600)) {
      const graph = rules(next);
      const { nodes } = flowBoardLayout([flow('a', graph)], '#3b5bdb').lanes[0]!;
      const places = Object.fromEntries(nodes.map(({ id, x, y }) => [id, { x, y }]));
      for (let moved = 1 + below(3); moved > 0; moved--) {
        const place = places[nodes[below(nodes.length)]!.id]!;
        place.x += below(700) - 350;
        place.y += below(500) - 250;
      }
      // Steps left on or right against each other leave no way between them.
      const boxes = nodes.map((node) => ({ ...node, ...places[node.id]! }));
      const tight = boxes.some((a, index) => boxes.slice(index + 1).some((b) => a.x < b.x + b.width + 16 && b.x < a.x + a.width + 16 && a.y < b.y + b.height + 16 && b.y < a.y + a.height + 16));
      if (tight) continue;
      laid++;
      expect(tangles(graph, places).filter((wrong) => !wrong.includes('is close to')), JSON.stringify({ next, places })).toEqual([]);
    }
    expect(laid).toBeGreaterThan(150);
  });

  it('takes a line round a step it would pass close under, and keeps its chip clear of every step', () => {
    const { nodes, lines } = flowBoardLayout([flow('a', FLOW_STARTERS[0]!.graph)], '#3b5bdb').lanes[0]!;
    const unsure = lines.find((line) => line.answer === 'unsure')!;
    const limit = nodes.find((node) => node.kind === 'limit')!;
    // Straight across from its row, the line would run 5 under the limit's card.
    const around = { x: limit.x - 12, y: limit.y - 12, width: limit.width + 24, height: limit.height + 24 };
    expect(crossesAny(samplePath(unsure.path), [around])).toBe(false);
    // The chip is about 50 by 16.
    const chip = { x: unsure.label.x - 25, y: unsure.label.y - 8, width: 50, height: 16 };
    for (const node of nodes) {
      const apart = chip.x >= node.x + node.width || node.x >= chip.x + chip.width || chip.y >= node.y + node.height || node.y >= chip.y + chip.height;
      expect(apart, `${node.id}, limit at ${limit.x},${limit.y}`).toBe(true);
    }
    for (const line of lines.filter((each) => each !== unsure)) expect(crossesAny(samplePath(line.path), [chip]), `${line.from}:${line.answer}`).toBe(false);
  });

  it('gives a limit room for how many are running with all its caps, and for two lines of what waits', () => {
    const limitOf = (config: Record<string, unknown>) =>
      flowBoardLayout([flow('a', { sources: triage.sources, nodes: [{ id: 'bug', kind: 'limit', name: 'Cap', config, next: 'fix' }, triage.nodes[1]!] } as IntakeGraph)], '#3b5bdb').lanes[0]!.nodes.find((node) => node.kind === 'limit')!;
    const one = limitOf({ atATime: 1 });
    // "2 at a time · 10 an hour" fits on a line by itself, but not after "Running now: 2".
    const two = limitOf({ atATime: 2, perHour: 10 });
    expect(two.height).toBeGreaterThan(one.height);
  });

  it('fits many lines into one step within its side, none on one track', () => {
    const next = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`a${index}`, 'end']));
    const many: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'sort', config: {} }],
      nodes: [
        { id: 'sort', kind: 'rule', name: 'Sort', config: {}, next },
        { id: 'end', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
      ],
    };
    const { nodes, lines } = flowBoardLayout([flow('a', many)], '#3b5bdb').lanes[0]!;
    const end = byId(nodes).get('end')!;
    const into = lines.filter((line) => line.to === 'end');
    expect(into).toHaveLength(12);
    for (const line of into) {
      expect(line.end.y).toBeGreaterThan(end.y);
      expect(line.end.y).toBeLessThan(end.y + end.height);
    }
    for (const [index, line] of into.entries()) {
      for (const other of into.slice(index + 1)) {
        expect(sharedStretch(line.path, other.path), `${line.answer} and ${other.answer}`).toBe(false);
      }
    }
  });

  it('ends every line in an arrowhead at its end, pointing into the step', () => {
    const { lines } = flowBoardLayout([flow('a', triage)], '#3b5bdb').lanes[0]!;
    for (const line of lines) {
      const tip = corners(line.arrow).reduce((most, point) => (point.x > most.x ? point : most));
      expect(tip).toEqual({ x: line.end.x, y: line.end.y });
      const last = corners(line.path).at(-1)!;
      expect(last).toEqual({ x: line.end.x, y: line.end.y });
    }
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
        { id: `${id}-ok`, kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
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

  it("puts each of a decider's out ends level with its answer's row, a row apart, and starts each line there", () => {
    const { nodes, lines } = flowBoardLayout([flow('a', triage)], '#3b5bdb').lanes[0]!;
    const bug = byId(nodes).get('bug')!;
    expect(bug.outs.map(({ answer, to }) => ({ answer, to }))).toEqual([
      { answer: 'yes', to: 'fix' },
      { answer: 'no', to: 'ask' },
    ]);
    const [yes, no] = bug.outs;
    expect(no!.y - yes!.y).toBe(ANSWER_ROW);
    expect(no!.y).toBeLessThan(bug.height);
    for (const out of bug.outs) {
      const line = lines.find((each) => each.from === 'bug' && each.answer === out.answer)!;
      expect(samplePath(line.path)[0]!.y).toBeCloseTo(bug.y + out.y);
    }
    // A source's one line out leaves from halfway down it; an end has none.
    const issues = byId(nodes).get('issues')!;
    expect(issues.outs).toEqual([{ answer: null, y: issues.height / 2, to: 'bug' }]);
    expect(byId(nodes).get('fix')!.outs).toEqual([]);
  });

  it('marks a line out that goes to no step of the flow as going nowhere yet', () => {
    const loose: IntakeGraph = { ...triage, nodes: [{ ...triage.nodes[0]!, next: { yes: 'fix', no: 'gone' } } as IntakeGraph['nodes'][number], triage.nodes[1]!] };
    const bug = byId(flowBoardLayout([flow('a', loose)], '#3b5bdb').lanes[0]!.nodes).get('bug')!;
    expect(bug.outs.map(({ answer, to }) => ({ answer, to }))).toEqual([
      { answer: 'yes', to: 'fix' },
      { answer: 'no', to: null },
    ]);
  });

  it("keeps a function's answer, going nowhere, once its line is removed", () => {
    const check: IntakeGraph = { ...triage, nodes: [{ id: 'bug', kind: 'function', name: 'Looks like instructions?', config: { builtin: 'looksLikeInstructions' }, next: { yes: 'fix' } }, triage.nodes[1]!] };
    const bug = byId(flowBoardLayout([flow('a', check)], '#3b5bdb').lanes[0]!.nodes).get('bug')!;
    expect(bug.outs.map(({ answer, to }) => ({ answer, to }))).toEqual([
      { answer: 'yes', to: 'fix' },
      { answer: 'no', to: null },
    ]);
  });

  it('makes a step and a source with a long name taller, so the name wraps and is never cut short', () => {
    const long = 'Send every new bug report from the support inbox to triage';
    expect(long.length).toBeGreaterThanOrEqual(58);
    const named: IntakeGraph = {
      sources: [{ ...triage.sources[0]!, name: long }],
      nodes: triage.nodes.map((node) => (node.id === 'bug' || node.id === 'fix' ? { ...node, name: long } : node)),
    };
    const short = byId(flowBoardLayout([flow('a', triage)], '#3b5bdb').lanes[0]!.nodes);
    const wrapped = byId(flowBoardLayout([flow('a', named)], '#3b5bdb').lanes[0]!.nodes);
    for (const id of ['issues', 'bug', 'fix']) expect(wrapped.get(id)!.height).toBeGreaterThan(short.get(id)!.height);
    // The answer rows stay at the card's bottom, so their ends keep their place on it.
    const bottom = (nodes: Map<string, FlowBoardNode>) => nodes.get('bug')!.height - nodes.get('bug')!.outs.at(-1)!.y;
    expect(bottom(wrapped)).toBe(bottom(short));
  });
});

describe('an open step', () => {
  const lanes = (open?: { height: number }, graph = triage, more: Partial<IntakeFlow> = {}) => flowBoardLayout([flow('a', graph, more), flow('b', graph)], '#888', undefined, open === undefined ? undefined : { flowId: 'a', stepId: 'bug', height: open.height }).lanes;

  it('is drawn wide, and as tall as it measured', () => {
    const closed = byId(lanes()[0]!.nodes).get('bug')!;
    const open = byId(lanes({ height: 400 })[0]!.nodes).get('bug')!;
    expect(open.width).toBe(OPEN_WIDTH);
    expect(open.height).toBe(400);
    expect({ x: open.x, y: open.y }).toEqual({ x: closed.x, y: closed.y });
  });

  it('is never drawn shorter than it is closed', () => {
    const closed = byId(lanes()[0]!.nodes).get('bug')!;
    expect(byId(lanes({ height: 10 })[0]!.nodes).get('bug')!.height).toBe(closed.height);
  });

  it('moves the steps to its right over by as much as it widened, and leaves those to its left', () => {
    const closed = byId(lanes()[0]!.nodes);
    const open = byId(lanes({ height: 300 })[0]!.nodes);
    const widened = OPEN_WIDTH - closed.get('bug')!.width;
    for (const id of ['fix', 'ask']) expect(open.get(id)!.x).toBe(closed.get(id)!.x + widened);
    expect(open.get('issues')).toMatchObject({ x: closed.get('issues')!.x, y: closed.get('issues')!.y });
  });

  it('moves a step below it down by as much as it grew, so it covers no step', () => {
    const below = { ...triage, nodes: [...triage.nodes, { id: 'more', kind: 'rule', name: 'More', config: {}, next: {} } as IntakeGraph['nodes'][number]] };
    const places = { bug: { x: 400, y: 100 }, more: { x: 400, y: 300 } };
    const closed = byId(lanes(undefined, below, { places })[0]!.nodes);
    const open = byId(lanes({ height: 500 }, below, { places })[0]!.nodes);
    const bug = open.get('bug')!;
    expect(open.get('more')!.y).toBe(closed.get('more')!.y + (500 - closed.get('bug')!.height));
    expect(open.get('more')!.y).toBeGreaterThanOrEqual(bug.y + bug.height);
  });

  describe('moves what it would cover in other lanes and none of what it would not', () => {
    /** Each of the triage flow's steps placed in a row from `x`, `y`, so its lane sits where it is put. */
    const placedAt = (x: number, y: number) => ({ issues: { x, y }, bug: { x: x + 330, y }, fix: { x: x + 660, y }, ask: { x: x + 660, y: y + 120 } });
    const A = placedAt(0, 0);
    const opening = { flowId: 'a', stepId: 'bug', height: 600 };
    const both = (b: IntakeFlow['places'], bFirst = false, open = true) => {
      const flows = [flow('a', triage, { places: A }), flow('b', triage, { places: b })];
      const layout = flowBoardLayout(bFirst ? flows.reverse() : flows, '#888', undefined, open ? opening : undefined);
      const lane = (id: string) => layout.lanes.find((each) => each.flowId === id)!;
      return { a: lane('a'), b: lane('b') };
    };
    const overlaps = (one: Rect, two: Rect) => one.x < two.x + two.width && two.x < one.x + one.width && one.y < two.y + two.height && two.y < one.y + one.height;

    it('moves a lane placed below down as far as the open lane grew', () => {
      const closed = both(placedAt(0, 400), false, false);
      const open = both(placedAt(0, 400));
      const grew = open.a.y + open.a.height - (closed.a.y + closed.a.height);
      expect(grew).toBeGreaterThan(0);
      expect(open.b.y).toBe(closed.b.y + grew);
      expect(overlaps(open.a, open.b)).toBe(false);
    });

    it('moves a lane placed below down whatever order the flows come in', () => {
      const closed = both(placedAt(0, 400), true, false);
      const open = both(placedAt(0, 400), true);
      expect(open.b.y).toBeGreaterThan(closed.b.y);
      expect(overlaps(open.a, open.b)).toBe(false);
    });

    it('moves a lane placed alongside over as far as the open lane widened', () => {
      const closed = both(placedAt(1000, 0), false, false);
      expect(overlaps(closed.a, closed.b)).toBe(false);
      const open = both(placedAt(1000, 0));
      const widened = open.a.x + open.a.width - (closed.a.x + closed.a.width);
      expect(widened).toBeGreaterThan(0);
      expect(open.b.x).toBe(closed.b.x + widened);
      expect(open.b.y).toBe(closed.b.y);
      expect(overlaps(open.a, open.b)).toBe(false);
    });

    it('moves on down what a moved lane would then cover: three lanes stacked stay apart', () => {
      const three = (open: boolean) => {
        const flows = [flow('a', triage, { places: A }), flow('b', triage, { places: placedAt(0, 400) }), flow('c', triage, { places: placedAt(0, 800) })];
        return flowBoardLayout(flows, '#888', undefined, open ? opening : undefined).lanes;
      };
      const [a, b, c] = three(true);
      const closed = three(false);
      expect(b!.y).toBeGreaterThan(closed[1]!.y);
      expect(c!.y - closed[2]!.y).toBe(b!.y - closed[1]!.y);
      expect([overlaps(a!, b!), overlaps(b!, c!), overlaps(a!, c!)]).toEqual([false, false, false]);
    });

    it('moves on a loose step under a lane that moved down, and one beside a lane that moved over', () => {
      const loose: IntakeGraph = { sources: [], nodes: [{ id: 'under', kind: 'rule', name: 'Under', config: {}, next: {} }, { id: 'beside', kind: 'rule', name: 'Beside', config: {}, next: {} }] };
      const at = (b: IntakeFlow['places'], places: Record<string, { x: number; y: number }>, open: boolean) =>
        flowBoardLayout([flow('a', triage, { places: A }), flow('b', triage, { places: b })], '#888', { graph: loose, places }, open ? opening : undefined);
      const below = { under: { x: 330, y: 760 }, beside: { x: 5000, y: 5000 } };
      const shutBelow = at(placedAt(0, 400), below, false);
      const openBelow = at(placedAt(0, 400), below, true);
      const under = byId(openBelow.loose).get('under')!;
      expect(under.y - byId(shutBelow.loose).get('under')!.y).toBe(openBelow.lanes[1]!.y - shutBelow.lanes[1]!.y);
      expect(overlaps(under, openBelow.lanes[1]!)).toBe(false);
      const right = { under: { x: 5000, y: 5000 }, beside: { x: 1950, y: 40 } };
      const shutRight = at(placedAt(1000, 0), right, false);
      const openRight = at(placedAt(1000, 0), right, true);
      expect(overlaps(byId(shutRight.loose).get('beside')!, shutRight.lanes[1]!)).toBe(false);
      const beside = byId(openRight.loose).get('beside')!;
      expect(beside.x - byId(shutRight.loose).get('beside')!.x).toBe(openRight.lanes[1]!.x - shutRight.lanes[1]!.x);
      expect(overlaps(beside, openRight.lanes[1]!)).toBe(false);
    });

    it('leaves a lane the open one does not reach where it is', () => {
      const far = placedAt(3000, 2000);
      expect(both(far).b).toEqual(both(far, false, false).b);
    });

    it('moves a loose step placed below down, and leaves one out of its way', () => {
      const loose: IntakeGraph = { sources: [], nodes: [{ id: 'near', kind: 'rule', name: 'Near', config: {}, next: {} }, { id: 'far', kind: 'rule', name: 'Far', config: {}, next: {} }] };
      const places = { near: { x: 330, y: 400 }, far: { x: 3000, y: 2000 } };
      const at = (open?: typeof opening) => byId(flowBoardLayout([flow('a', triage, { places: A })], '#888', { graph: loose, places }, open).loose);
      const closed = at();
      const open = at(opening);
      expect(open.get('near')!.y).toBeGreaterThan(closed.get('near')!.y);
      expect(open.get('far')).toEqual(closed.get('far'));
    });
  });

  it('starts each of its lines out level with its answer\'s row, at its foot above Done', () => {
    const open = byId(lanes({ height: 400 })[0]!.nodes).get('bug')!;
    expect(open.outs.map((out) => out.y)).toEqual([400 - OPEN_FOOT - 1.5 * OPEN_ROW, 400 - OPEN_FOOT - 0.5 * OPEN_ROW]);
    const yes = lanes({ height: 400 })[0]!.lines.find((line) => line.from === 'bug' && line.answer === 'yes')!;
    expect(yes.start).toEqual({ x: open.x + OPEN_WIDTH, y: open.y + open.outs[0]!.y });
  });

  it('changes nothing for a step the flow does not have', () => {
    const graph = flowBoardLayout([flow('a', triage)], '#888', undefined, { flowId: 'a', stepId: 'gone', height: 400 });
    expect(graph).toEqual(flowBoardLayout([flow('a', triage)], '#888'));
  });
});

describe('a step with a box saying why its change was not saved', () => {
  const flows = [flow('a', triage), flow('b', triage)];
  const shown = (notes: readonly { flowId: string; stepId: string; height: number; width?: number }[], open?: { flowId: string; stepId: string; height: number }) => flowBoardLayout(flows, '#888', undefined, open, notes);
  const bug = { flowId: 'a', stepId: 'bug', height: 150 };
  const was = byId(shown([]).lanes[0]!.nodes);

  it('is taller by the box and wide enough for it, its out ends where they were', () => {
    const noted = byId(shown([bug]).lanes[0]!.nodes).get('bug')!;
    expect(noted).toMatchObject({ height: was.get('bug')!.height + 150, width: Math.max(was.get('bug')!.width, NOTE_WIDTH), note: 150 });
    expect(noted.outs.map(({ y }) => y)).toEqual(was.get('bug')!.outs.map(({ y }) => y));
  });

  it('is as wide as a box says it needs to be', () => {
    expect(byId(shown([{ ...bug, width: 320 }]).lanes[0]!.nodes).get('bug')!.width).toBe(320);
  });

  it('still takes its lines in halfway down what it shows, not halfway down the box', () => {
    const lane = shown([bug]).lanes[0]!;
    const noted = byId(lane.nodes).get('bug')!;
    expect(inEndOf(noted)).toBe(was.get('bug')!.height / 2);
    const end = corners(lane.lines.find((line) => line.to === 'bug')!.path).at(-1)!;
    expect(end.y).toBeCloseTo(noted.y + inEndOf(noted), 0);
  });

  it('moves the lane below clear of it, and has room beside another step that is open', () => {
    for (const layout of [shown([{ ...bug, height: 600 }]), shown([bug, { ...bug, flowId: 'b' }]), shown([{ ...bug, flowId: 'b' }], { ...bug, height: 500 })]) {
      const [a, b] = layout.lanes;
      expect(b!.y).toBeGreaterThanOrEqual(a!.y + a!.height);
      expect(layout.lanes.flatMap((lane) => lane.nodes).some((node) => node.note !== undefined)).toBe(true);
    }
  });

  it('counts the lines its words take as drawn, leaving no empty line under them', () => {
    const text = 'The step that came next is gone. Join to Your approval, and issues that get this far wait for you there. Your change is saved once this is fixed.';
    expect(noteHeight('Short', text, 0) - noteHeight('Short', 'Short', 0)).toBe(4 * 17);
  });

  it('is sized from its words and its buttons', () => {
    expect(noteHeight('Short', 'Short', 2)).toBeGreaterThan(noteHeight('Short', 'Short', 0));
    expect(noteHeight('Short', 'long words '.repeat(12), 0)).toBeGreaterThan(noteHeight('Short', 'Short', 0));
  });
});

describe('wrappedLines', () => {
  it('wraps at the spaces between words', () => {
    expect(wrappedLines('Is it a bug?', 196)).toBe(1);
    expect(wrappedLines('one two three four', 70)).toBe(2);
    expect(wrappedLines('', 70)).toBe(1);
  });

  it('breaks a word longer than a line inside it', () => {
    expect(wrappedLines('a'.repeat(25), 70)).toBe(3);
  });
});

describe('where a flow says its name', () => {
  const steps = triage.nodes.map((node) => node.id);
  const headOf = (places: IntakeFlow['places']) => flowBoardLayout([flow('a', triage, { places })], '#888').lanes[0]!;

  it('is just above its first step, at its left edge', () => {
    const lane = headOf({});
    const first = byId(lane.nodes).get('issues')!;
    expect(lane.head.x).toBe(first.x);
    expect(first.y - (lane.head.y + lane.head.height)).toBe(8);
  });

  it('stays by the first step however far up another one is, clear of any step in the way', () => {
    const far = headOf({ issues: { x: 0, y: 900 }, bug: { x: 400, y: 0 }, ...Object.fromEntries(steps.slice(1).map((id, index) => [id, { x: 800, y: index * 200 }])) });
    expect(far.head).toMatchObject({ x: 0, y: 900 - 8 - far.head.height });
    const under = headOf({ issues: { x: 0, y: 900 }, bug: { x: 40, y: 770 }, ...Object.fromEntries(steps.slice(1).map((id, index) => [id, { x: 800, y: index * 200 }])) });
    expect(under.head.y + under.head.height).toBeLessThanOrEqual(770);
  });

  it('is clear of a step just above it with its words wrapped too, as a pause for usage is long', () => {
    const rest = Object.fromEntries(steps.slice(1).map((id, index) => [id, { x: 800, y: index * 200 }]));
    const height = byId(headOf({}).nodes).get('bug')!.height;
    // Room for the name on one line between the two steps, and not on two.
    const lane = headOf({ ...rest, issues: { x: 0, y: 900 }, bug: { x: 40, y: 900 - 45 - height } });
    const above = byId(lane.nodes).get('bug')!;
    expect(lane.head.y + lane.head.height).toBeLessThanOrEqual(above.y);
  });
});

describe('a draft', () => {
  const draft = (...texts: string[]) => ({ draft: { assumptions: texts.map((text) => ({ text })), drafter: { tileId: 't', name: 'Drafter' } } }) as unknown as Partial<IntakeFlow>;
  const top = (more: Partial<IntakeFlow>) => {
    const lane = flowBoardLayout([flow('a', triage, more)], '#888').lanes[0]!;
    return { draft: lane.draft, room: Math.min(...lane.nodes.map((node) => node.y)) - lane.y, lane };
  };

  it('keeps room at its top for its banner, more for each thing its agent guessed', () => {
    const [live, plain, guessed] = [top({}), top(draft()), top(draft('Mail comes in by a webhook.', 'Upset customers wait for you.'))];
    expect([live.draft, plain.draft]).toEqual([false, true]);
    expect(plain.room).toBeGreaterThan(live.room);
    expect(guessed.room).toBeGreaterThan(plain.room);
  });

  it('still starts below the lane above it', () => {
    const [above, below] = flowBoardLayout([flow('a', triage), flow('b', triage, draft('A guess.'))], '#888').lanes;
    expect(below!.y).toBeGreaterThan(above!.y + above!.height);
  });
});

describe('the label on a line', () => {
  const label = { x: 100, y: 50 };

  it('grows on from its step as a count joins its answer, so the dot at the line’s start stays clear', () => {
    const alone = labelBox({ answer: 'yes', label }, 0)!;
    const counted = labelBox({ answer: 'yes', label }, 13)!;
    expect(alone.x + alone.width / 2).toBe(100);
    expect(counted.x).toBe(alone.x);
    expect(counted.width).toBeGreaterThan(alone.width);
  });

  it('is a count alone, in its place, on a line with no answer, and nothing with neither', () => {
    const { x, width } = labelBox({ answer: null, label }, 6)!;
    expect(x + width / 2).toBe(100);
    expect(labelBox({ answer: null, label }, 0)).toBeNull();
  });
});
