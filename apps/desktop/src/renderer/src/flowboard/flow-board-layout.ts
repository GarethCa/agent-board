// A flow board as it is drawn: each flow a lane in its own colour, its sources on the left, its steps after them in
// columns by how far they are from a source, and where its items end on the right, joined by elbow lines. A source or
// step the flow has a place for is drawn there; one without is laid out in its column, clear of everything drawn so
// far. Pure, so the rules are unit-tested; FlowBoard draws them.
import type { EdgePoint, IntakeDeciderKind, IntakeDeciderNode, IntakeFlow, IntakeLimitNode, IntakeLoose, IntakeOutcomeKind, IntakeOutcomeNode, IntakeSource } from '@agent-board/daemon/protocol';
import { lineShape, samplePath, type LineEnds } from '../board/connectors/geometry';
import { routeLine } from '../board/connectors/route';
import { answersOf, functionLine, limitLines, quickAgentChips, SOURCE_NAMES } from './flow-board-words';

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
  /** The room under it for why its change wasn't saved, part of its height: its ends sit as they would without. */
  note?: number;
  /** Each line out it has: one for a source or a limit, one per answer for a decider, none for an end. */
  outs: FlowOut[];
}

/** A line out of a step, as its out end is drawn. */
export interface FlowOut {
  /** The decider's answer it carries; null from a source or a limit. */
  answer: string | null;
  /** How far down the step its end is: level with the answer's row, else halfway. */
  y: number;
  /** The step it goes to in the flow; null when it goes nowhere yet. */
  to: string | null;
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
  /** The decider's answer that sends an item along it; null from a source or a limit. */
  answer: string | null;
  path: string;
  /** Where its answer's chip sits: on its first stretch, by the row it leaves from. */
  label: EdgePoint;
  /** Where it starts, on its step's right side, and where it ends, on the next one's left. */
  start: EdgePoint;
  end: EdgePoint;
  /** Its arrowhead at that end, a path drawn in the line's own colour. */
  arrow: string;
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

/** Each kind's width on the board, and its height with a name on one line: pills for sources and ends, cards for deciders and limits. */
const NODE_SIZES: Record<FlowNodeKind, { width: number; height: number }> = {
  source: { width: 270, height: 56 },
  rule: { width: 220, height: 116 },
  router: { width: 220, height: 116 },
  function: { width: 220, height: 116 },
  quickAgent: { width: 230, height: 140 },
  limit: { width: 220, height: 96 },
  hold: { width: 220, height: 64 },
  drop: { width: 130, height: 32 },
  queue: { width: 240, height: 56 },
  huddle: { width: 240, height: 56 },
  agent: { width: 240, height: 56 },
};

// A card's parts, top to bottom, as flowboard.css draws them: its padding, the gap between parts, the line with its
// kind, a line of its text (12px at the snug leading, rounded up), and a row for each answer, kept to the card's
// bottom so each answer's out end sits level with its row.
const CARD_PAD = 8;
const CARD_GAP = 6;
const KIND_LINE = 16;
const TEXT_LINE = 17;
/** An answer's row on a card, and so how far apart their out ends are. */
export const ANSWER_ROW = 20;
const BORDER = 1;

// A step opened to edit in place: wider, as tall as what it holds measured, and a row at its foot for each line out,
// with what it goes to, above Delete and Done. Its out ends sit level with those rows; the step draws them this tall.
export const OPEN_WIDTH = 292;
export const OPEN_ROW = 36;
export const OPEN_FOOT = 52;

/** The step opened in place, by its flow, and how tall it measured. */
export interface OpenStep {
  flowId: string;
  stepId: string;
  height: number;
}

// Why a step's change wasn't saved, in a box under what the step shows: the step is at least this wide with one, and
// taller by the box, sized here from its words as flowboard.css draws it.
export const NOTE_WIDTH = 260;
const NOTE_TEXT_WIDTH = 220;
/** How wide a character of the box's text is, about: its heading is bold, so as wide as a name's. */
const NOTE_CHAR_WIDTH = 6;
const NOTE_GAP = 6;
const NOTE_BUTTON = 26;
/** The box's padding and border, and the room kept above and below it. */
const NOTE_EDGES = 2 * (CARD_PAD + BORDER) + 12;

/** The step a box is shown on, by its flow, and how tall the box is. */
export type StepNote = OpenStep;

/** How tall a box saying `title`, then `text`, is, with `buttons` under them. */
export const noteHeight = (title: string, text: string, buttons: number): number =>
  NOTE_EDGES + wrappedLines(title, NOTE_TEXT_WIDTH) * TEXT_LINE + NOTE_GAP + wrappedLines(text, (NOTE_TEXT_WIDTH * CHAR_WIDTH) / NOTE_CHAR_WIDTH) * TEXT_LINE + buttons * (NOTE_GAP + NOTE_BUTTON);

/** Halfway down what a step shows, where the lines into it end. */
export const inEndOf = (node: { height: number; note?: number }): number => (node.height - (node.note ?? 0)) / 2;

/** How wide a name or a line of text may run on each kind, past its padding, mark and buttons. */
const TEXT_WIDTHS: Record<FlowNodeKind, number> = {
  source: 212,
  rule: 196,
  router: 196,
  function: 196,
  quickAgent: 206,
  limit: 196,
  hold: 150,
  drop: 90,
  queue: 130,
  huddle: 130,
  agent: 130,
};
/** The widest a character of a step's text is taken to be, so a name is never given fewer lines than it wraps to. */
const CHAR_WIDTH = 7;

/**
 * How many lines `text` takes wrapped at `width` pixels: at the spaces between words, and inside a word longer than a
 * line, as `overflow-wrap: anywhere` breaks it.
 */
export function wrappedLines(text: string, width: number): number {
  const perLine = Math.max(1, Math.floor(width / CHAR_WIDTH));
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter((each) => each !== '')) {
    let length = word.length;
    if (used > 0 && used + 1 + length <= perLine) {
      used += 1 + length;
      continue;
    }
    if (used > 0) lines += 1;
    while (length > perLine) {
      lines += 1;
      length -= perLine;
    }
    used = length;
  }
  return lines;
}

/** The name a step is shown by: a source or a Drop with none by its kind, Your OK always so. */
export const shownName = (node: Shown): string => (node.kind === 'source' ? node.name || SOURCE_NAMES[node.source.kind] : node.kind === 'drop' ? node.name || 'Drop' : node.kind === 'hold' ? 'Your OK' : node.name);

/** What a step's size comes from: what it is, before it has a place. */
type Shown = FlowBoardNode extends infer Node ? (Node extends FlowBoardNode ? Omit<Node, keyof Rect | 'flowId' | 'placed' | 'outs'> : never) : never;

/** A step's size: its kind's, made as tall as its name and, on a card, its text and answer rows need. */
function sizeOf(node: Shown): { width: number; height: number } {
  const { width, height } = NODE_SIZES[node.kind];
  const lines = (text: string) => wrappedLines(text, TEXT_WIDTHS[node.kind]);
  const name = lines(shownName(node));
  if (!('decider' in node) && node.kind !== 'limit') return { width, height: height + (name - 1) * TEXT_LINE };
  const parts = [KIND_LINE + name * TEXT_LINE];
  if (node.kind === 'limit') {
    const { counts } = limitLines(node.limit.config);
    parts.push(Math.min(2, lines(counts)) * TEXT_LINE, TEXT_LINE);
  } else {
    if (node.kind === 'function') parts.push(Math.min(2, lines(functionLine(node.decider))) * TEXT_LINE);
    if (node.kind === 'quickAgent') {
      const question = node.decider.config.question;
      if (typeof question === 'string' && question !== '') parts.push(Math.min(2, lines(question)) * TEXT_LINE);
      parts.push(lines(quickAgentChips(node.decider).join(' · ')) * TEXT_LINE);
    }
    parts.push(answersOf(node.decider).length * ANSWER_ROW);
  }
  const needs = 2 * (CARD_PAD + BORDER) + parts.reduce((sum, part) => sum + part, 0) + (parts.length - 1) * CARD_GAP;
  return { width, height: Math.max(height, needs) };
}

/** A step's lines out and where each leaves it, `to` its next step when the flow has one by that id. */
function outsOf(node: Shown, height: number, has: (id: string) => boolean): FlowOut[] {
  const to = (next: string | undefined) => (next !== undefined && has(next) ? next : null);
  if (node.kind === 'source') return [{ answer: null, y: height / 2, to: to(node.source.next) }];
  if (node.kind === 'limit') return [{ answer: null, y: height / 2, to: to(node.limit.next) }];
  if (!('decider' in node)) return [];
  const answers = answersOf(node.decider);
  return answers.map((answer, index) => ({
    answer,
    y: height - BORDER - CARD_PAD - (answers.length - index - 0.5) * ANSWER_ROW,
    to: to(node.decider.next[answer]),
  }));
}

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
 * The step `open` is opened in place, and each of `notes` has room for its box.
 */
export function flowBoardLayout(flows: readonly IntakeFlow[], boardColor: string, loose?: Pick<IntakeLoose, 'graph' | 'places'>, open?: OpenStep, notes: readonly StepNote[] = []): FlowBoardLayout {
  const grown: Grown[] = [];
  let at = { flows, loose };
  let layout = layOutAll(flows, boardColor, loose, grown);
  for (const grow of [...(open === undefined ? [] : [{ ...open, note: false }]), ...notes.map((note) => ({ ...note, note: true }))]) {
    const shut = layout.lanes.find((lane) => lane.flowId === grow.flowId);
    if (shut === undefined || !shut.nodes.some((node) => node.id === grow.stepId)) continue;
    grown.push(grow);
    at = madeRoom(at, layout, shut, boardColor, grown);
    layout = layOutAll(at.flows, boardColor, at.loose, grown);
  }
  return layout;
}

/** A step drawn larger than it is: opened in place, or with the room for its box. */
type Grown = OpenStep & { note: boolean };

/**
 * `at` with whatever lane `shut` would cover once its step grew (the last of `grown`), in other lanes or none, moved out
 * of its way: over, when it is to the lane's right, else down. Drawn so, never saved so.
 */
function madeRoom(at: { flows: readonly IntakeFlow[]; loose: Pick<IntakeLoose, 'graph' | 'places'> | undefined }, layout: FlowBoardLayout, shut: FlowLane, boardColor: string, grown: readonly Grown[]): typeof at {
  const before = layout.lanes.slice(0, layout.lanes.indexOf(shut));
  const lane = layOutFlow(at.flows.find((flow) => flow.id === shut.flowId)!, boardColor, before, Math.max(0, ...before.map((each) => each.y + each.height + LANE_GAP)), grown);
  // Each lane and loose step, by flow id or step id: those a move reaches move, and move on whatever they then reach.
  const boxes = new Map<string, Rect>([...layout.lanes.filter((each) => each !== shut).map((each) => [`lane:${each.flowId}`, each] as const), ...layout.loose.map((node) => [`loose:${node.id}`, node] as const)]);
  const moves = movedAway(shut, lane, boxes);
  const moved = (flow: IntakeFlow) => {
    const by = moves.get(`lane:${flow.id}`);
    return by === undefined || Object.keys(flow.places).length === 0 ? flow : { ...flow, places: shifted(flow.places, () => by) };
  };
  return { flows: at.flows.map(moved), loose: at.loose && { ...at.loose, places: shifted(at.loose.places, (id) => moves.get(`loose:${id}`) ?? null) } };
}

/** The lanes and loose steps laid out, each step of `grown` grown in its lane. */
function layOutAll(flows: readonly IntakeFlow[], boardColor: string, loose: Pick<IntakeLoose, 'graph' | 'places'> | undefined, grown: readonly Grown[]): FlowBoardLayout {
  const taken: Rect[] = [];
  let bottom = 0;
  const lanes: FlowLane[] = [];
  for (const flow of flows) {
    const lane = layOutFlow(flow, boardColor, taken, bottom, grown);
    lanes.push(lane);
    taken.push(lane);
    bottom = Math.max(bottom, lane.y + lane.height + LANE_GAP);
  }
  const looseNodes = loose === undefined ? [] : layOutLoose(loose, bottom);
  return { lanes, loose: looseNodes, bounds: union([...lanes, ...looseNodes]) };
}

type Move = { x: number; y: number };

/**
 * How far each of `boxes` moves to keep clear of lane `shut` grown to `grown`. One the grown lane reaches, with the gap
 * kept round it, moves over as far as the lane widened when it is to the lane's right, else down as far as it grew; and
 * then whatever that one would reach, moved, moves on as far the same way, and so on. The rest are not in the map.
 */
function movedAway(shut: Rect, grown: Rect, boxes: ReadonlyMap<string, Rect>): Map<string, Move> {
  const moves = new Map<string, Move>();
  // What has moved: where it was, where it is now, and how far it went that way.
  const movers: { was: Rect; now: Rect; by: Move }[] = [{ was: shut, now: grown, by: { x: grown.x + grown.width - (shut.x + shut.width), y: grown.y + grown.height - (shut.y + shut.height) } }];
  const reaches = (from: Rect, box: Rect) => box.x < from.x + from.width + LANE_GAP && from.x < box.x + box.width && box.y < from.y + from.height + LANE_GAP && from.y < box.y + box.height;
  for (let at = 0; at < movers.length; at++) {
    const { was, now, by } = movers[at]!;
    for (const [key, box] of boxes) {
      if (moves.has(key) || !reaches(now, box)) continue;
      const move = box.x >= was.x + was.width && by.x > 0 ? { x: by.x, y: 0 } : box.y >= was.y + was.height && by.y > 0 ? { x: 0, y: by.y } : null;
      if (move === null) continue;
      moves.set(key, move);
      movers.push({ was: box, now: { ...box, x: box.x + move.x, y: box.y + move.y }, by: move });
    }
  }
  return moves;
}

/** `places`, each moved as `by` says for its id. */
const shifted = (places: IntakeFlow['places'], by: (id: string) => { x: number; y: number } | null): IntakeFlow['places'] =>
  Object.fromEntries(
    Object.entries(places).map(([id, place]) => {
      const move = by(id);
      return [id, move === null ? place : { ...place, x: place.x + move.x, y: place.y + move.y }];
    }),
  );

/**
 * `nodes` with step `grow.stepId` grown: opened, as wide as an open step, as tall as it measured (never shorter than it
 * is), its out ends on its foot's rows; with a box, taller by it, its out ends where they were. The steps to its right
 * move over as far as it widened, and those below it, which it would cover, down as far as it grew.
 */
function roomFor(nodes: FlowBoardNode[], grow: Grown): FlowBoardNode[] {
  const step = nodes.find((node) => node.id === grow.stepId);
  if (step === undefined) return nodes;
  const height = grow.note ? step.height + grow.height : Math.max(step.height, grow.height);
  const width = Math.max(step.width, grow.note ? NOTE_WIDTH : OPEN_WIDTH);
  const dx = width - step.width;
  const dy = height - step.height;
  const right = step.x + step.width;
  const under = (node: FlowBoardNode) => node.y >= step.y + step.height && node.x < step.x + width && node.x + node.width > step.x;
  return nodes.map((node): FlowBoardNode => {
    if (node === step) {
      if (grow.note) return { ...node, width, height, note: grow.height };
      const outs = node.outs.map((out, index) => ({ ...out, y: height - OPEN_FOOT - (node.outs.length - index - 0.5) * OPEN_ROW }));
      return { ...node, width, height, outs };
    }
    if (node.x >= right) return { ...node, x: node.x + dx };
    if (under(node)) return { ...node, y: node.y + dy };
    return node;
  });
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

function layOutFlow(flow: IntakeFlow, boardColor: string, taken: readonly Rect[], below: number, grown: readonly Grown[]): FlowLane {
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
  let nodes = [...placed];
  const rows = new Map<number, number>();
  for (const step of unplaced) {
    const at: Rect = { x: origin.x + step.column * COLUMN_STEP, y: rows.get(step.column) ?? origin.y, ...step.size };
    at.y = clearBelow(at, [...taken, ...nodes]);
    rows.set(step.column, at.y + at.height + ROW_GAP);
    nodes.push(step.build(at, false));
  }
  for (const grow of grown) if (grow.flowId === flow.id) nodes = roomFor(nodes, grow);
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
  const steps = new Set(nodes.map((node) => node.id));
  const has = (id: string) => steps.has(id);
  const unplaced = (shown: Shown, column: number): Unplaced => {
    const size = sizeOf(shown);
    return {
      id: shown.id,
      size,
      column,
      build: (at: Rect, placed: boolean) => ({ ...shown, flowId: flow.id, placed, ...at, outs: outsOf(shown, size.height, has) }) as FlowBoardNode,
    };
  };
  return [
    ...sources.map((source) => unplaced({ id: source.id, name: source.name, kind: 'source', source }, 0)),
    ...byReach(deciders).map((decider) => unplaced({ id: decider.id, name: decider.name, kind: decider.kind, decider }, depth.get(decider.id) ?? 1)),
    ...byReach(limits).map((limit) => unplaced({ id: limit.id, name: limit.name, kind: 'limit', limit }, depth.get(limit.id) ?? 1)),
    ...byReach(outcomes).map((outcome) => unplaced({ id: outcome.id, name: outcome.name, kind: outcome.outcome, outcome }, ends)),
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

/** How far apart lines that share a stretch run, side by side: into one step, or down one gap between columns. */
export const LINE_GAP = 8;
/** A line's arrowhead: how long it is, back from its tip, and how far it spreads either side of the line. */
const ARROW_LENGTH = 9;
const ARROW_SPREAD = 4;
/** The least straight run a line keeps out of a step and into the next before it bends. */
const BEND_ROOM = 20;
/** How far apart two lines' bends may be and still share a gap between columns, so are spread side by side. */
const CHANNEL = 12;
/** The room kept clear at a step's top and bottom when lines come into its side. */
const ENTRY_MARGIN = 8;
/** How close two lines' stretches may run, along the same way, before they count as one track and are spread. */
const SAME_TRACK = LINE_GAP / 2;

/** A line as it is first worked out: its ends, and where its bend goes when it has one of its own. */
interface Laid {
  from: string;
  to: string;
  answer: string | null;
  start: FlowBoardNode;
  end: FlowBoardNode;
  source: EdgePoint;
  target: EdgePoint;
  /** The x it turns down or up at, between the columns; undefined for a line laid out by React Flow's elbow. */
  bend?: number;
}

/**
 * The elbow lines between the lane's steps, one for each answer, from a step's right side (level with its answer's
 * row on a decider) to the next one's left; a line to a step the flow lacks is left out. Lines into one step come into
 * its side a `LINE_GAP` apart, in the order they leave, and lines that turn in the same gap between columns turn a
 * `LINE_GAP` apart. A line that would cross another step, one skipping a column, goes round the steps in its way, and
 * then every stretch that runs on another line's track is moved off it, so no two share one.
 */
function linesOf(flow: IntakeFlow, nodes: readonly FlowBoardNode[]): FlowBoardLine[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const laid: Laid[] = [];
  for (const { from, to, answer } of edgesOf(flow)) {
    const start = byId.get(from);
    const end = byId.get(to);
    if (start === undefined || end === undefined) continue;
    const out = start.outs.find((each) => each.answer === answer);
    const source = { x: start.x + start.width, y: start.y + (out?.y ?? start.height / 2) };
    laid.push({ from, to, answer, start, end, source, target: { x: end.x, y: end.y + inEndOf(end) } });
  }
  spreadEntries(laid);
  spreadBends(laid);
  const corners = laid.map(({ start, end, source, target, bend }) => {
    const ends: LineEnds = { source, sourceSide: 'right', target, targetSide: 'left' };
    const bends = bend === undefined ? [] : [{ x: bend, y: source.y }, { x: bend, y: target.y }];
    const plain = lineShape('elbow', ends, bends, undefined, bends.length > 0);
    const others = nodes.filter((node) => node !== start && node !== end);
    const route = routeLine(ends, samplePath(plain.path), others, { source: start, target: end });
    return withoutRepeats([source, ...(route ?? bends).map((point) => ({ ...point })), target]);
  });
  spreadTracks(corners);
  return laid.map(({ from, to, answer, source, target }, index) => {
    const ends: LineEnds = { source, sourceSide: 'right', target, targetSide: 'left' };
    const points = corners[index]!;
    const shape = lineShape('elbow', ends, points.slice(1, -1), undefined, points.length > 2);
    // An answer's chip sits on its line's first stretch, by its own row, so chips on lines that go on side by side
    // never sit on each other.
    const first = points[1]!;
    const label = answer !== null && points.length > 2 && Math.abs(first.y - source.y) < 0.5 ? { x: (source.x + first.x) / 2, y: source.y } : shape.label;
    return { id: `${flow.id}:${from}:${answer ?? ''}:${to}`, from, to, answer, path: shape.path, label, start: source, end: target, arrow: arrowAt(target) };
  });
}

/** `points` with each point that repeats the one before it left out. */
function withoutRepeats<T extends EdgePoint>(points: T[]): T[] {
  return points.filter((point, index) => index === 0 || Math.abs(point.x - points[index - 1]!.x) >= 0.5 || Math.abs(point.y - points[index - 1]!.y) >= 0.5);
}

/** One stretch of a line, between two of its corners: which line, which corner it starts at, and where it runs. */
interface Stretch {
  line: number;
  at: number;
  /** Its x when it runs up or down, its y when it runs across. */
  level: number;
  from: number;
  to: number;
  /** The way it comes in from, and the way it goes on to: the other ends of the stretches before and after it. */
  before: number;
  after: number;
  /** Whether it runs down, or right. */
  forward: boolean;
}

/**
 * Moves the stretches of the lines (each line's corners, its ends first and last) that run on one track, the same
 * way along the same stretch of board, a `LINE_GAP` apart. A line's first and last stretches stay, as they leave and
 * reach their steps where they must; any other may move, as the stretches either side of it only grow or shrink.
 */
function spreadTracks(lines: EdgePoint[][]): void {
  for (const upright of [true, false]) {
    const stretches: Stretch[] = lines.flatMap((points, line) =>
      points.slice(1, -2).flatMap((point, index): Stretch[] => {
        const at = index + 1;
        const next = points[at + 1]!;
        const runs = upright ? Math.abs(point.x - next.x) < 0.5 && Math.abs(point.y - next.y) >= 0.5 : Math.abs(point.y - next.y) < 0.5 && Math.abs(point.x - next.x) >= 0.5;
        if (!runs) return [];
        const [a, b] = upright ? [point.y, next.y] : [point.x, next.x];
        const across = (each: EdgePoint) => (upright ? each.y : each.x);
        return [{ line, at, level: upright ? point.x : point.y, from: Math.min(a, b), to: Math.max(a, b), before: across(points[at - 1]!), after: across(points[at + 2]!), forward: b > a }];
      }),
    );
    for (const track of tracksOf(stretches)) {
      if (new Set(track.map((stretch) => stretch.line)).size < 2) continue;
      const centre = track.reduce((sum, stretch) => sum + stretch.level, 0) / track.length;
      ordered(track, upright).forEach((stretch, index) => {
        const level = centre + (index - (track.length - 1) / 2) * LINE_GAP;
        const points = lines[stretch.line]!;
        for (const corner of [points[stretch.at]!, points[stretch.at + 1]!]) {
          if (upright) corner.x = level;
          else corner.y = level;
        }
      });
    }
  }
}

/** The stretches that share a track: each within `SAME_TRACK` of another of its track, and overlapping it. */
function tracksOf(stretches: readonly Stretch[]): Stretch[][] {
  const tracks: Stretch[][] = [];
  for (const stretch of stretches) {
    const near = (other: Stretch) => Math.abs(other.level - stretch.level) < SAME_TRACK && other.from < stretch.to - 0.5 && stretch.from < other.to - 0.5;
    const joined = tracks.filter((track) => track.some(near));
    const merged = [...joined.flat(), stretch];
    for (const track of joined) tracks.splice(tracks.indexOf(track), 1);
    tracks.push(merged);
  }
  return tracks;
}

/**
 * A track's stretches in the order they lie across it, so lines going the same way don't cross. Up or down, left to
 * right: lines going down, the one coming from lowest first, then lines going up, the one coming from highest first.
 * Across, top to bottom: the one going on highest first.
 */
function ordered(track: readonly Stretch[], upright: boolean): Stretch[] {
  if (!upright) return [...track].sort((a, b) => a.after - b.after || a.before - b.before);
  const down = track.filter((stretch) => stretch.forward).sort((a, b) => b.from - a.from || a.to - b.to);
  const up = track.filter((stretch) => !stretch.forward).sort((a, b) => a.to - b.to || b.from - a.from);
  return [...down, ...up];
}

/**
 * Spreads the ends of the lines into each step along its side, a `LINE_GAP` apart, or closer when that many would
 * reach past its top or bottom, in the order they leave.
 */
function spreadEntries(laid: Laid[]): void {
  const into = Map.groupBy(laid, (line) => line.to);
  for (const lines of into.values()) {
    const sorted = [...lines].sort((a, b) => a.source.y - b.source.y || a.source.x - b.source.x);
    const gap = squeezed(sorted.length, 2 * inEndOf(sorted[0]!.end) - 2 * ENTRY_MARGIN);
    sorted.forEach((line, index) => {
      line.target = { x: line.target.x, y: line.target.y + (index - (sorted.length - 1) / 2) * gap };
    });
  }
}

/** The gap between `count` things spread side by side: `LINE_GAP`, or less so they all fit in `room`. */
function squeezed(count: number, room: number): number {
  return count < 2 ? 0 : Math.min(LINE_GAP, Math.max(0, room) / (count - 1));
}

/**
 * Gives each line that goes on to a column right of it a bend of its own halfway across the gap, spread a `LINE_GAP`
 * apart from the bends of the lines that turn in the same gap. Lines going down turn first, the lowest soonest, then
 * lines going up, the highest soonest, so lines going the same way never cross.
 */
function spreadBends(laid: Laid[]): void {
  const forward = laid.filter((line) => line.target.x - line.source.x > 2 * BEND_ROOM && Math.abs(line.target.y - line.source.y) >= 0.5);
  const middle = (line: Laid) => (line.source.x + line.target.x) / 2;
  const channels: Laid[][] = [];
  for (const line of [...forward].sort((a, b) => middle(a) - middle(b))) {
    const last = channels.at(-1);
    if (last !== undefined && middle(line) - middle(last.at(-1)!) <= CHANNEL) last.push(line);
    else channels.push([line]);
  }
  for (const channel of channels) {
    const down = channel.filter((line) => line.target.y > line.source.y).sort((a, b) => b.source.y - a.source.y);
    const up = channel.filter((line) => line.target.y < line.source.y).sort((a, b) => a.source.y - b.source.y);
    // Every bend keeps its room from both steps: the gap squeezes, and the bends move together, to fit.
    const left = Math.max(...channel.map((line) => line.source.x + BEND_ROOM));
    const right = Math.min(...channel.map((line) => line.target.x - BEND_ROOM));
    const gap = squeezed(channel.length, right - left);
    const half = ((channel.length - 1) * gap) / 2;
    const middleOf = channel.reduce((sum, line) => sum + middle(line), 0) / channel.length;
    const centre = right - left >= 2 * half ? Math.min(Math.max(middleOf, left + half), right - half) : (left + right) / 2;
    [...down, ...up].forEach((line, index) => {
      line.bend = centre + (index - (channel.length - 1) / 2) * gap;
    });
  }
}

/** The arrowhead at a line's end on a step's left side: a triangle pointing into the step, its tip on the end. */
function arrowAt(tip: EdgePoint): string {
  const back = tip.x - ARROW_LENGTH;
  return `M${back},${tip.y - ARROW_SPREAD} L${tip.x},${tip.y} L${back},${tip.y + ARROW_SPREAD} Z`;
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
