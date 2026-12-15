// A flow board as it is drawn: each flow a lane in its own colour, its sources on the left, its steps after them in
// columns by how far they are from a source, and where its items end on the right, joined by elbow lines. A source or
// step the flow has a place for is drawn there; one without is laid out in its column, clear of everything drawn so
// far. Pure, so the rules are unit-tested; FlowBoard draws them.
import type { EdgePoint, IntakeDeciderKind, IntakeDeciderNode, IntakeFlow, IntakeLimitNode, IntakeLoose, IntakeOutcomeKind, IntakeOutcomeNode, IntakeSource } from '@agent-board/daemon/protocol';
import { lineShape, samplePath, type LineEnds } from '../board/connectors/geometry';
import { routeLine } from '../board/connectors/route';
import { ruleLines } from './flow-board-words';

/** What a step is drawn as: a source's pill, a decider's or a limit's card, or one of the ends an item reaches. */
export type FlowNodeKind = 'source' | IntakeDeciderKind | 'limit' | IntakeOutcomeKind;

interface NodeBase {
  id: string;
  flowId: string;
  name: string;
  /** Its top left on the board, and its size. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Whether it is where the flow's places put it, not laid out by the app. */
  placed: boolean;
}

export type FlowBoardNode =
  | (NodeBase & { kind: 'source'; source: IntakeSource })
  | (NodeBase & { kind: IntakeDeciderKind; decider: IntakeDeciderNode })
  | (NodeBase & { kind: 'limit'; limit: IntakeLimitNode })
  | (NodeBase & { kind: IntakeOutcomeKind; outcome: IntakeOutcomeNode });

/** A line from a source or step to the step its items go to next: a decider's says which answer it carries. */
export interface FlowBoardLine {
  id: string;
  from: string;
  to: string;
  /** The decider's answers that send an item along it, as they are shown; null from a source or a limit. */
  answer: string | null;
  /** Each of those answers. */
  answers: string[];
  path: string;
  /** Where its answer sits: halfway along it. */
  label: EdgePoint;
}

export interface FlowLane {
  flowId: string;
  name: string;
  /** The flow's colour, else the board's. */
  color: string;
  paused: boolean;
  /** The band behind its steps, its name along the top. */
  x: number;
  y: number;
  width: number;
  height: number;
  nodes: FlowBoardNode[];
  lines: FlowBoardLine[];
}

export interface FlowBoardLayout {
  lanes: FlowLane[];
  /** The board's loose steps: in no lane, with no lines, each where it was placed. */
  loose: FlowBoardNode[];
  /** Round every lane and loose step; null with none. */
  bounds: Rect | null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A rule's or router's card: its head, then a row for each answer it tests for and one for where the rest go; three rows
 * fill its size in `NODE_SIZES`.
 */
const RULE_ROW = 20;
const rowsSize = (step: IntakeDeciderNode) => {
  const { width, height } = NODE_SIZES[step.kind];
  return { width, height: height + RULE_ROW * (Math.max(1, ruleLines(step).length) - 3) };
};

/** Each kind's size on the board: pills for sources and the ends that go elsewhere, cards for deciders and limits. */
const NODE_SIZES: Record<FlowNodeKind, { width: number; height: number }> = {
  source: { width: 270, height: 56 },
  rule: { width: 220, height: 116 },
  router: { width: 220, height: 116 },
  function: { width: 220, height: 96 },
  quickAgent: { width: 230, height: 120 },
  limit: { width: 220, height: 96 },
  hold: { width: 220, height: 64 },
  drop: { width: 130, height: 32 },
  queue: { width: 240, height: 56 },
  huddle: { width: 240, height: 56 },
  agent: { width: 240, height: 56 },
};

/** From one column's left to the next's. */
const COLUMN_STEP = 330;
/** Between two steps one above the other, and the least room kept round a step laid out by the app. */
const ROW_GAP = 28;
/** Between a lane's steps and its edge; its name takes `LANE_HEAD` more along the top. */
const LANE_PAD = 28;
const LANE_HEAD = 36;
/** Between one lane and the next. */
const LANE_GAP = 40;

/** The flow id a loose step is drawn with: it is in none. */
export const LOOSE_FLOW = '';

interface Unplaced {
  id: string;
  build: (at: Rect, placed: boolean) => FlowBoardNode;
  size: { width: number; height: number };
  column: number;
}

/**
 * The board's lanes, one per flow in the order given (oldest first), each in the flow's colour or else `boardColor`.
 * A lane with no step placed goes below every lane before it; one with any is round its steps wherever they are.
 */
export function flowBoardLayout(flows: readonly IntakeFlow[], boardColor: string, loose?: Pick<IntakeLoose, 'graph' | 'places'>): FlowBoardLayout {
  const taken: Rect[] = [];
  let bottom = 0;
  const lanes: FlowLane[] = [];
  for (const flow of flows) {
    const lane = layOutFlow(flow, boardColor, taken, bottom);
    lanes.push(lane);
    taken.push(lane);
    bottom = Math.max(bottom, lane.y + lane.height + LANE_GAP);
  }
  const looseNodes = loose === undefined ? [] : layOutLoose(loose, bottom);
  return { lanes, loose: looseNodes, bounds: union([...lanes, ...looseNodes]) };
}

/**
 * The loose steps, each at its place; one with none (a place the app hasn't saved yet) in a row below every lane. They
 * are laid out after the lanes and never move them: a lane's steps keep their places as loose ones come and go.
 */
function layOutLoose(loose: Pick<IntakeLoose, 'graph' | 'places'>, below: number): FlowBoardNode[] {
  const steps = stepsOf({ id: LOOSE_FLOW, graph: loose.graph, places: loose.places } as IntakeFlow);
  const nodes: FlowBoardNode[] = [];
  let x = LANE_PAD;
  for (const step of steps) {
    const place = loose.places[step.id];
    if (place !== undefined) {
      nodes.push(step.build({ x: place.x, y: place.y, ...step.size }, true));
      continue;
    }
    nodes.push(step.build({ x, y: below + LANE_PAD, ...step.size }, false));
    x += step.size.width + ROW_GAP;
  }
  return nodes;
}

function layOutFlow(flow: IntakeFlow, boardColor: string, taken: readonly Rect[], below: number): FlowLane {
  const steps = stepsOf(flow);
  const placed: FlowBoardNode[] = [];
  const unplaced: Unplaced[] = [];
  for (const step of steps) {
    const place = flow.places[step.id];
    if (place === undefined) unplaced.push(step);
    else placed.push(step.build({ x: place.x, y: place.y, ...step.size }, true));
  }
  // The columns start at the placed steps' top left, else below every lane so far.
  const origin = placed.length === 0 ? { x: LANE_PAD, y: below + LANE_HEAD + LANE_PAD } : { x: Math.min(...placed.map((node) => node.x)), y: Math.min(...placed.map((node) => node.y)) };
  const nodes = [...placed];
  const rows = new Map<number, number>();
  for (const step of unplaced) {
    const at: Rect = { x: origin.x + step.column * COLUMN_STEP, y: rows.get(step.column) ?? origin.y, ...step.size };
    at.y = clearBelow(at, [...taken, ...nodes]);
    rows.set(step.column, at.y + at.height + ROW_GAP);
    nodes.push(step.build(at, false));
  }
  // A flow with nothing in it yet keeps a source's room, for its name and what is added to it.
  const box = union(nodes) ?? { x: origin.x, y: origin.y, ...NODE_SIZES.source };
  return {
    flowId: flow.id,
    name: flow.name,
    color: flow.color ?? boardColor,
    paused: flow.paused,
    x: box.x - LANE_PAD,
    y: box.y - LANE_PAD - LANE_HEAD,
    width: box.width + 2 * LANE_PAD,
    height: box.height + 2 * LANE_PAD + LANE_HEAD,
    nodes,
    lines: linesOf(flow, nodes),
  };
}

/** The flow's sources and steps in the order they are laid out, each with its column. */
function stepsOf(flow: IntakeFlow): Unplaced[] {
  const { sources, nodes } = flow.graph;
  const depth = depths(flow);
  const deciders = nodes.filter((node): node is IntakeDeciderNode => node.kind !== 'outcome' && node.kind !== 'limit');
  const limits = nodes.filter((node): node is IntakeLimitNode => node.kind === 'limit');
  const outcomes = nodes.filter((node): node is IntakeOutcomeNode => node.kind === 'outcome');
  const ends = Math.max(0, ...[...deciders, ...limits].map((node) => depth.get(node.id) ?? 1)) + 1;
  const order = reachOrder(flow);
  const byReach = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  const base = (flowId: string, id: string, name: string, at: Rect, placed: boolean): NodeBase => ({ id, flowId, name, placed, ...at });
  return [
    ...sources.map((source) => ({
      id: source.id,
      size: NODE_SIZES.source,
      column: 0,
      build: (at: Rect, placed: boolean): FlowBoardNode => ({ ...base(flow.id, source.id, source.name, at, placed), kind: 'source', source }),
    })),
    ...byReach(deciders).map((decider) => ({
      id: decider.id,
      size: decider.kind === 'rule' || decider.kind === 'router' ? rowsSize(decider) : NODE_SIZES[decider.kind],
      column: depth.get(decider.id) ?? 1,
      build: (at: Rect, placed: boolean): FlowBoardNode => ({ ...base(flow.id, decider.id, decider.name, at, placed), kind: decider.kind, decider }),
    })),
    ...byReach(limits).map((limit) => ({
      id: limit.id,
      size: NODE_SIZES.limit,
      column: depth.get(limit.id) ?? 1,
      build: (at: Rect, placed: boolean): FlowBoardNode => ({ ...base(flow.id, limit.id, limit.name, at, placed), kind: 'limit', limit }),
    })),
    ...byReach(outcomes).map((outcome) => ({
      id: outcome.id,
      size: NODE_SIZES[outcome.outcome],
      column: ends,
      build: (at: Rect, placed: boolean): FlowBoardNode => ({ ...base(flow.id, outcome.id, outcome.name, at, placed), kind: outcome.outcome, outcome }),
    })),
  ];
}

/** Each decider's column: one more than the furthest of the steps whose lines reach it, sources being 0. */
function depths(flow: IntakeFlow): Map<string, number> {
  const depth = new Map<string, number>();
  for (const source of flow.graph.sources) depth.set(source.id, 0);
  const edges = edgesOf(flow);
  // A graph has no loop, so each pass settles at least one more step; a bad one stops after as many passes as steps.
  for (let pass = 0; pass <= flow.graph.nodes.length; pass += 1) {
    let changed = false;
    for (const { from, to } of edges) {
      const reached = depth.get(from);
      if (reached === undefined) continue;
      if ((depth.get(to) ?? -1) < reached + 1) {
        depth.set(to, reached + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

/** The order steps are first reached in, walking from each source along its lines in turn: so a column reads top to bottom as the lines leave. */
function reachOrder(flow: IntakeFlow): Map<string, number> {
  const order = new Map<string, number>();
  const edges = edgesOf(flow);
  const queue = flow.graph.sources.map((source) => source.id);
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const { from, to } of edges) {
      if (from !== at || order.has(to)) continue;
      order.set(to, order.size);
      queue.push(to);
    }
  }
  return order;
}

function edgesOf(flow: IntakeFlow): { from: string; to: string; answer: string | null }[] {
  const edges: { from: string; to: string; answer: string | null }[] = flow.graph.sources.map((source) => ({ from: source.id, to: source.next, answer: null }));
  for (const node of flow.graph.nodes) {
    if (node.kind === 'outcome') continue;
    // A limit has one line out, with no answer on it.
    if (node.kind === 'limit') edges.push({ from: node.id, to: node.next, answer: null });
    else for (const [answer, to] of Object.entries(node.next)) edges.push({ from: node.id, to, answer });
  }
  return edges;
}

/**
 * The elbow lines between the lane's steps, from a step's right side to the next one's left; a line to a step the flow
 * lacks is left out. Answers that go to the same step share one line, carrying them all. A line that would cross
 * another step, one skipping a column, goes round the steps in its way.
 */
function linesOf(flow: IntakeFlow, nodes: readonly FlowBoardNode[]): FlowBoardLine[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const joined = new Map<string, { from: string; to: string; answers: string[] }>();
  for (const { from, to, answer } of edgesOf(flow)) {
    const key = `${from}:${to}`;
    const line = joined.get(key) ?? { from, to, answers: [] };
    if (answer !== null) line.answers.push(answer);
    joined.set(key, line);
  }
  const lines: FlowBoardLine[] = [];
  for (const { from, to, answers } of joined.values()) {
    const start = byId.get(from);
    const end = byId.get(to);
    if (start === undefined || end === undefined) continue;
    const ends: LineEnds = { source: { x: start.x + start.width, y: start.y + start.height / 2 }, sourceSide: 'right', target: { x: end.x, y: end.y + end.height / 2 }, targetSide: 'left' };
    const plain = lineShape('elbow', ends, []);
    const others = nodes.filter((node) => node !== start && node !== end);
    const route = routeLine(ends, samplePath(plain.path), others, { source: start, target: end });
    const shape = route === undefined ? plain : lineShape('elbow', ends, route, undefined, true);
    const answer = answers.length === 0 ? null : answers.join(' · ');
    lines.push({ id: `${flow.id}:${from}:${answers.join(',')}:${to}`, from, to, answer, answers, path: shape.path, label: shape.label });
  }
  return lines;
}

/** The highest `at.y` can go from where it is, moving down only, with `ROW_GAP` clear of every rect in `others`. */
function clearBelow(at: Rect, others: readonly Rect[]): number {
  let y = at.y;
  for (;;) {
    const hit = others.find((other) => overlaps({ ...at, y }, other, ROW_GAP));
    if (hit === undefined) return y;
    y = hit.y + hit.height + ROW_GAP;
  }
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

function union(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const end = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: end - top };
}
