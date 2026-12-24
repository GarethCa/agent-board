// A flow board as it is drawn: each flow a lane, its name above its first step, its sources on the left, its steps after them in
// columns by how far they are from a source, and where its items end on the right, joined by elbow lines. A source or
// step the flow has a place for is drawn there; one without is laid out in its column, clear of everything drawn so
// far. Pure, so the rules are unit-tested; FlowBoard draws them.
import type { EdgePoint, IntakeDeciderKind, IntakeDeciderNode, IntakeFlow, IntakeGraph, IntakeLimitNode, IntakeLoose, IntakeOutcomeKind, IntakeOutcomeNode, IntakeSource } from '@agent-board/daemon/protocol';
import { lineShape, samplePath, type LineEnds } from '../board/connectors/geometry';
import { crossesAny, routeAround } from '../board/connectors/route';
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
  boardId: string;
  name: string;
  /** The flow's colour, else the board's. */
  color: string;
  paused: boolean;
  /** Its steps, as saved. */
  graph: IntakeGraph;
  /** Whether an agent drafted it and the user hasn't kept it: not live, and drawn in an outline with a banner. */
  draft: boolean;
  /** Where its name goes: above its first step, clear of its other steps. */
  head: Rect;
  /** The room at its top for its name, or a draft's banner. */
  room: number;
  /** The room it takes on the board, round its steps and that: only a draft's is drawn. */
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
  limit: { width: 220, height: 116 },
  hold: { width: 220, height: 64 },
  drop: { width: 130, height: 32 },
  queue: { width: 240, height: 56 },
  huddle: { width: 240, height: 56 },
  agent: { width: 240, height: 56 },
  message: { width: 240, height: 56 },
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

/** The step a box is shown on, by its flow, how tall the box is, and how wide the step must be for it (`NOTE_WIDTH` without). */
export interface StepNote extends OpenStep {
  width?: number;
}

/** How many lines `text` takes in `width` pixels at the small size: a box's text, a held item's reason. */
export const smallLines = (text: string, width: number): number => wrappedLines(text, (width * CHAR_WIDTH) / NOTE_CHAR_WIDTH);

/** How tall a box saying `title`, then `text`, is, with `buttons` under them. */
export const noteHeight = (title: string, text: string, buttons: number): number =>
  NOTE_EDGES + wrappedLines(title, NOTE_TEXT_WIDTH) * TEXT_LINE + NOTE_GAP + smallLines(text, NOTE_TEXT_WIDTH) * TEXT_LINE + buttons * (NOTE_GAP + NOTE_BUTTON);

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
  message: 130,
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

/** A step's stored name as it is read now: a flow saved before the hold was renamed still stores the old one. */
export const stepName = (name: string): string => (name === 'Your OK' ? 'Your approval' : name);

/** The name a step is shown by: a source or a Drop with none by its kind, Your approval always so. */
export const shownName = (node: Shown): string => (node.kind === 'source' ? node.name || SOURCE_NAMES[node.source.kind] : node.kind === 'drop' ? node.name || 'Drop' : node.kind === 'hold' ? 'Your approval' : node.name);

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
    // What waits, with the name of what goes next, may take two lines: kept free, so the card never grows as items move.
    // Its caps also have room after how many are running, which is no more digits than its cap on them.
    const { atATime } = node.limit.config;
    const running = `Running now: ${typeof atATime === 'number' ? atATime : 99} · ${counts}`;
    parts.push(lines(running) * TEXT_LINE, 2 * TEXT_LINE);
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
/** Between a lane's steps and its edge; its name takes `LANE_HEAD` more along the top, a draft's banner `draftRoom`. */
const LANE_PAD = 28;
const LANE_HEAD = 36;
/** A flow's name: how tall it is, on one line and at most with its words wrapped, how far it sits above its first step, and the width kept clear for it. */
const HEAD = { width: 320, height: 28, wrapped: 64, above: 8 } as const;

// A draft's banner, as flowboard.css draws it: in from its dashed outline, with its padding and border, its name's row, what it
// says, a row for each thing its agent guessed under a heading, and its buttons.
const OUTLINE = 2;
const BANNER_INSET = 12;
const BANNER_EDGES = 2 * (12 + BORDER);
const BANNER_GAP = 6;
const BANNER_NAME = 24;
const BANNER_BUTTONS = 26;
const GUESS_INDENT = 16;
const GUESS_GAP = 2;
/** What a draft's banner says. */
export const DRAFT_LINE = 'An agent drafted this. Nothing comes in until you keep it.';

/** The room a draft's banner takes at the top of its lane, `width` wide, with what its agent guessed unfolded. */
function draftRoom(draft: NonNullable<IntakeFlow['draft']>, width: number): number {
  const inner = ((width - 2 * (OUTLINE + BANNER_INSET) - BANNER_EDGES) * CHAR_WIDTH) / NOTE_CHAR_WIDTH;
  const guesses = draft.assumptions.map(({ text }) => GUESS_GAP + wrappedLines(text, inner - GUESS_INDENT) * TEXT_LINE);
  const list = guesses.length === 0 ? 0 : BANNER_GAP + TEXT_LINE + guesses.reduce((sum, each) => sum + each, 0);
  // The outline's foot counts here too: the space under the banner is the lane's height less this room.
  return 2 * OUTLINE + BANNER_INSET + BANNER_EDGES + BANNER_NAME + BANNER_GAP + wrappedLines(DRAFT_LINE, inner) * TEXT_LINE + list + BANNER_GAP + BANNER_BUTTONS;
}

/**
 * Where a flow's name goes over `nodes`: above the first, the topmost of those furthest left, and above any it would
 * cover there, wrapped or not: so it stays put as a pause for usage comes and goes.
 */
function headOver(nodes: readonly Rect[]): Rect {
  const first = nodes.reduce((best, node) => (node.x < best.x || (node.x === best.x && node.y < best.y) ? node : best));
  const over = (step: Rect): Rect => ({ x: first.x, y: step.y - HEAD.above - HEAD.height, width: HEAD.width, height: HEAD.height });
  let head = over(first);
  const covered = () =>
    nodes.find((node) => node.x < head.x + head.width && head.x < node.x + node.width && node.y < head.y + head.height && head.y + head.height - HEAD.wrapped < node.y + node.height);
  for (let step = covered(); step !== undefined; step = covered()) head = over(step);
  return head;
}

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
type Grown = StepNote & { note: boolean };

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
  const width = Math.max(step.width, grow.note ? (grow.width ?? NOTE_WIDTH) : OPEN_WIDTH);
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

function layOutFlow(flow: IntakeFlow, boardColor: string, taken: readonly Rect[], below: number, grown: readonly Grown[], room?: number): FlowLane {
  const top = room ?? LANE_HEAD;
  const steps = stepsOf(flow);
  const placed: FlowBoardNode[] = [];
  const unplaced: Unplaced[] = [];
  for (const step of steps) {
    const place = flow.places[step.id];
    if (place === undefined) unplaced.push(step);
    else placed.push(step.build({ x: place.x, y: place.y, ...step.size }, true));
  }
  // The columns start at the placed steps' top left, else below every lane so far.
  const origin = placed.length === 0 ? { x: LANE_PAD, y: below + top + LANE_PAD } : { x: Math.min(...placed.map((node) => node.x)), y: Math.min(...placed.map((node) => node.y)) };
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
  // A draft's banner is as tall as its words need at the width its steps give it: laid out again with that room.
  if (flow.draft != null && room === undefined) return layOutFlow(flow, boardColor, taken, below, grown, draftRoom(flow.draft, box.width + 2 * LANE_PAD));
  return {
    flowId: flow.id,
    boardId: flow.boardId,
    name: flow.name,
    color: flow.color ?? boardColor,
    paused: flow.paused,
    graph: flow.graph,
    draft: flow.draft != null,
    head: headOver(nodes.length === 0 ? [box] : nodes),
    room: top,
    x: box.x - LANE_PAD,
    y: box.y - LANE_PAD - top,
    width: box.width + 2 * LANE_PAD,
    height: box.height + 2 * LANE_PAD + top,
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
/** An answer's chip on its line, as flowboard.css draws it: a character's width, its padding and border, its height. */
const CHIP_CHAR = 6;
const CHIP_EDGES = 14;
const CHIP_HEIGHT = 16;
/** The gap between the answer and the count on one chip: `--space-1-5`. */
const COUNT_GAP = 6;
/** How close a line may pass a step before it goes round it: half its answer's chip, and a little more. */
const PASSING = 12;
/** The least straight run a line keeps out of a step and into the next before it bends. */
const BEND_ROOM = 20;
/** How far apart two lines' bends may be and still share a gap between columns, so are spread side by side. */
const CHANNEL = 12;
/** The room kept clear at a step's top and bottom when lines come into its side. */
const ENTRY_MARGIN = 8;
/** How close two lines' stretches may run, along the same way, before they count as one track and are spread. */
const SAME_TRACK = LINE_GAP / 2;
/** The nearest two lines come side by side where there is no more room. */
const CLOSEST = 2;
/** The furthest a track moves over to keep off the lines' first and last stretches. */
const MOST_SHIFT = 60;
/** The ways a stretch may move over, nearest first. */
const SHIFTS = Array.from({ length: MOST_SHIFT }, (_, index) => index + 1).flatMap((by) => [by, -by]);
/** The most times the lines are spread over again. Two or three settle nearly every flow. */
const MOST_ROUNDS = 6;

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
 * `LINE_GAP` apart. A line that would cross another step, or pass close by it, goes round the steps in its way, and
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
    const close = others.map((node) => ({ x: node.x - PASSING, y: node.y - PASSING, width: node.width + 2 * PASSING, height: node.height + 2 * PASSING }));
    // It touches the sides of its own two steps, where it leaves and arrives, but never runs through them, nor along
    // their top or bottom edges. The path's points are rounded and a step's place mid-drag isn't, so its sides are a
    // hair in, or its own line's end could count as inside it.
    const own = [start, end].map((node) => ({ x: node.x + 1, y: node.y - 1, width: node.width - 2, height: node.height + 2 }));
    const route = crossesAny(samplePath(plain.path), [...close, ...own]) ? routeAround(ends, others, { source: start, target: end }) : undefined;
    return route === undefined ? cornersOf(samplePath(plain.path)) : withoutRepeats([source, ...route.map(({ x, y }) => ({ x, y })), target]);
  });
  spreadTracks(corners, nodes);
  return laid.map(({ from, to, answer, source, target }, index) => {
    const ends: LineEnds = { source, sourceSide: 'right', target, targetSide: 'left' };
    const points = corners[index]!;
    const shape = lineShape('elbow', ends, points.slice(1, -1), undefined, points.length > 2);
    // An answer's chip sits on its line's first stretch, by its own row, so chips on lines that go on side by side
    // never sit on each other.
    const first = points[1]!;
    const byRow = answer !== null && points.length > 2 && Math.abs(first.y - source.y) < 0.5 ? { x: (source.x + first.x) / 2, y: source.y } : shape.label;
    const label = answer === null ? byRow : clearLabel(answer, byRow, points, nodes, corners.filter((_, other) => other !== index));
    return { id: `${flow.id}:${from}:${answer ?? ''}:${to}`, from, to, answer, path: shape.path, label, start: source, end: target, arrow: arrowAt(target) };
  });
}

/**
 * Where an answer's chip goes: at `at`, unless it would sit on one of `steps`, as one wider than the room by its row
 * does. Then it goes halfway along its line's next stretch where it is clear of every step and other line, else stays.
 */
function clearLabel(answer: string, at: EdgePoint, points: readonly EdgePoint[], steps: readonly Rect[], lines: readonly (readonly EdgePoint[])[]): EdgePoint {
  const width = answer.length * CHIP_CHAR + CHIP_EDGES;
  const chip = (centre: EdgePoint): Rect => ({ x: centre.x - width / 2, y: centre.y - CHIP_HEIGHT / 2, width, height: CHIP_HEIGHT });
  const onStep = (centre: EdgePoint) => steps.some((step) => overlaps(chip(centre), step, 0));
  if (!onStep(at)) return at;
  const stretches = lines.flatMap((line) => line.slice(1).map((to, index) => between(line[index]!, to)));
  const middles = points.slice(1).map((to, index) => ({ x: (points[index]!.x + to.x) / 2, y: (points[index]!.y + to.y) / 2 }));
  return middles.slice(1).find((middle) => !onStep(middle) && !stretches.some((stretch) => overlaps(chip(middle), stretch, 0))) ?? at;
}

/**
 * The box of the label on `line`: its answer, and beside it how many items took it in the last hour, if any did. The
 * count grows it on from the step, so it never covers the dot the line starts at. Null for a line with neither.
 */
export function labelBox({ answer, label }: Pick<FlowBoardLine, 'answer' | 'label'>, count: number): Rect | null {
  if (answer === null && count === 0) return null;
  const counted = count === 0 ? 0 : `${count}/h`.length * CHIP_CHAR;
  const alone = (answer === null ? counted : answer.length * CHIP_CHAR) + CHIP_EDGES;
  const width = alone + (answer === null || count === 0 ? 0 : COUNT_GAP + counted);
  return { x: label.x - alone / 2, y: label.y - CHIP_HEIGHT / 2, width, height: CHIP_HEIGHT };
}

/** The box round a stretch from `a` to `b`. */
const between = (a: EdgePoint, b: EdgePoint): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

/** `points` with each point that repeats the one before it left out. */
function withoutRepeats<T extends EdgePoint>(points: T[]): T[] {
  return points.filter((point, index) => index === 0 || Math.abs(point.x - points[index - 1]!.x) >= 0.5 || Math.abs(point.y - points[index - 1]!.y) >= 0.5);
}

/** The corners of the square line through `samples`, with its two ends: the points where it turns. */
function cornersOf(samples: readonly EdgePoint[]): EdgePoint[] {
  const points = withoutRepeats(samples.map(({ x, y }) => ({ x, y })));
  const straight = (a: EdgePoint, b: EdgePoint, c: EdgePoint) => (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
  return points.filter((point, index) => index === 0 || index === points.length - 1 || !straight(points[index - 1]!, point, points[index + 1]!));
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
  /** Whether it is the first its line may move, straight after the one out of its step, and the last, before the one in. */
  first: boolean;
  last: boolean;
}

/**
 * Moves the stretches of the lines (each line's corners, its ends first and last) that run on one track, the same
 * way along the same stretch of board, a `LINE_GAP` apart, or closer when `steps` leave less room. Tracks that would
 * then run onto each other are spread as one. A line's first and last stretches stay, as they leave and reach their
 * steps where they must, and the others keep off them; any other may move, as the stretches either side of it only
 * grow or shrink.
 */
function spreadTracks(lines: EdgePoint[][], steps: readonly Rect[]): void {
  // Moving one line's stretches across makes others longer, which can put them beside a line they weren't beside before.
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const down = spreadOneWay(lines, steps, true);
    const across = spreadOneWay(lines, steps, false);
    if (!down && !across) break;
  }
  // What had no room to spread as one goes stretch by stretch to the nearest place that is free.
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const down = freeOneWay(lines, steps, true);
    const across = freeOneWay(lines, steps, false);
    if (!down && !across) return;
  }
}

/** Puts the stretch of `points` that starts at corner `at`, running up and down (`upright`) or across, at `level`. */
function moveStretch(points: readonly EdgePoint[], at: number, upright: boolean, level: number): void {
  for (const corner of [points[at]!, points[at + 1]!]) {
    if (upright) corner.x = level;
    else corner.y = level;
  }
}

/** Moves each stretch that still shares its track with another to the nearest place in its own room that is free. Whether any moved. */
function freeOneWay(lines: EdgePoint[][], steps: readonly Rect[], upright: boolean): boolean {
  let moved = false;
  const all = lines.flatMap((points, line) => stretchesOf(points, line, upright));
  for (const stretch of all) {
    const points = lines[stretch.line]!;
    if (stretch.at === 0 || stretch.at === points.length - 2) continue;
    const others = all.filter((other) => other.line !== stretch.line);
    const beside = others.filter((other) => alongside(other, stretch));
    // The lines it must turn left of, and right of, or their stretches across lie on each other.
    const leftOf = others.filter((other) => upright && turnsFirst(stretch, other) && stretch.before < other.after);
    const rightOf = others.filter((other) => upright && turnsFirst(other, stretch) && other.before < stretch.after);
    const apart = (level: number) =>
      Math.min(...beside.map((other) => Math.abs(other.level - level)), ...leftOf.map((other) => other.level - level), ...rightOf.map((other) => level - other.level));
    if (apart(stretch.level) >= CLOSEST) continue;
    // Nearer the steps than lines should come, where the gap between them is too narrow for the lines to be apart otherwise.
    const places = [PASSING, PASSING / 2, CLOSEST].flatMap((clearance) => {
      const [low, high] = roomAcross([stretch], steps, upright, clearance);
      const levels = SHIFTS.map((by) => stretch.level + by).filter((level) => level >= low && level <= high);
      return [LINE_GAP, SAME_TRACK, CLOSEST].map((gap) => levels.find((level) => apart(level) >= gap));
    });
    const free = places.find((level) => level !== undefined);
    if (free === undefined) continue;
    moveStretch(points, stretch.at, upright, free);
    stretch.level = free;
    moved = true;
  }
  return moved;
}

/** Spreads the stretches that run up and down (`upright`), or across. Whether any moved. */
function spreadOneWay(lines: EdgePoint[][], steps: readonly Rect[], upright: boolean): boolean {
  const all = lines.flatMap((points, line) => stretchesOf(points, line, upright));
  const ends = (stretch: Stretch) => stretch.at === 0 || stretch.at === lines[stretch.line]!.length - 2;
  const levels = spreadLevels(all.filter((stretch) => !ends(stretch)), all.filter(ends), steps, upright);
  for (const [stretch, level] of levels) {
    moveStretch(lines[stretch.line]!, stretch.at, upright, level);
  }
  return [...levels].some(([stretch, level]) => Math.abs(level - stretch.level) >= 0.5);
}

/** The stretches of a line through `points` that run up and down (`upright`), or across. */
function stretchesOf(points: readonly EdgePoint[], line: number, upright: boolean): Stretch[] {
  const along = (point: EdgePoint) => (upright ? point.y : point.x);
  const across = (point: EdgePoint) => (upright ? point.x : point.y);
  return points.slice(1).flatMap((next, at): Stretch[] => {
    const point = points[at]!;
    if (Math.abs(across(point) - across(next)) >= 0.5 || Math.abs(along(point) - along(next)) < 0.5) return [];
    const [a, b] = [along(point), along(next)];
    return [{ line, at, level: across(point), from: Math.min(a, b), to: Math.max(a, b), before: across(points[at - 1] ?? point), after: across(points[at + 2] ?? next), forward: b > a, first: at === 1, last: at === points.length - 3 }];
  });
}

/** Whether two stretches run beside each other for some of their way. */
const alongside = (a: Stretch, b: Stretch) => b.from < a.to - 0.5 && a.from < b.to - 0.5;

/** Where each of `stretches` goes so that no two share a track, and none is on one of the `fixed`. */
function spreadLevels(stretches: readonly Stretch[], fixed: readonly Stretch[], steps: readonly Rect[], upright: boolean): Map<Stretch, number> {
  const levels = new Map<Stretch, number>();
  const near = (a: Stretch, b: Stretch) => Math.abs(levels.get(a)! - levels.get(b)!) < SAME_TRACK && alongside(a, b);
  // Up or down, two in the wrong order are spread as one track too, which puts them right, where no step is between.
  const wrongWay = (a: Stretch, b: Stretch) => upright && turnsFirst(a, b) && levels.get(a)! > levels.get(b)!;
  const fit = (track: readonly Stretch[]) => {
    const [low, high] = roomAcross(track, steps, upright);
    return high - low >= (track.length - 1) * SAME_TRACK;
  };
  const joins = (track: readonly Stretch[], other: readonly Stretch[]) =>
    other.some((a) => track.some((b) => near(a, b) || wrongWay(a, b) || wrongWay(b, a))) && fit([...track, ...other]);
  let tracks: Stretch[][] = stretches.map((stretch) => [stretch]);
  // Every pass but the last joins two tracks or more, so this ends.
  for (;;) {
    for (const track of tracks) placeTrack(track, fixed, steps, upright, levels);
    const joined: Stretch[][] = [];
    for (const track of tracks) {
      const shared = joined.filter((other) => joins(track, other));
      for (const other of shared) joined.splice(joined.indexOf(other), 1);
      joined.push([...shared.flat(), ...track]);
    }
    if (joined.length === tracks.length) return levels;
    tracks = joined;
  }
}

/** Sets the `levels` of one track's stretches: side by side about their middle, moved over as little as keeps them off the `fixed`. */
function placeTrack(track: readonly Stretch[], fixed: readonly Stretch[], steps: readonly Rect[], upright: boolean, levels: Map<Stretch, number>): void {
  const middle = track.reduce((sum, stretch) => sum + stretch.level, 0) / track.length;
  const [low, high] = roomAcross(track, steps, upright);
  const { centre, gap } = track.length === 1 ? { centre: middle, gap: 0 } : fitted(track.length, middle, low, high);
  const placed = ordered(track, upright).map((stretch, index) => ({ stretch, offset: (index - (track.length - 1) / 2) * gap }));
  const half = ((track.length - 1) * gap) / 2;
  const clear = (by: number) =>
    placed.every(({ stretch, offset }) => !fixed.some((other) => other.line !== stretch.line && alongside(other, stretch) && Math.abs(other.level - (centre + by + offset)) < SAME_TRACK));
  const by = clear(0) ? 0 : (SHIFTS.find((shift) => centre + shift - half >= low && centre + shift + half <= high && clear(shift)) ?? 0);
  for (const { stretch, offset } of placed) levels.set(stretch, centre + by + offset);
}

/** How far a track's stretches may move each way and stay a `clearance` off the steps they pass, leave and reach. */
function roomAcross(track: readonly Stretch[], steps: readonly Rect[], upright: boolean, clearance = PASSING): [number, number] {
  let low = -Infinity;
  let high = Infinity;
  for (const { level, from, to, before, after, first, last } of track) {
    // It stays right of the step its line leaves, and left of the one it reaches.
    if (upright && first) low = Math.max(low, before + clearance);
    if (upright && last) high = Math.min(high, after - clearance);
    for (const step of steps) {
      const [start, length, near, depth] = upright ? [step.y, step.height, step.x, step.width] : [step.x, step.width, step.y, step.height];
      if (start - clearance >= to || start + length + clearance <= from) continue;
      if (near + depth / 2 < level) low = Math.max(low, near + depth + clearance);
      else high = Math.min(high, near - clearance);
    }
  }
  return [low, high];
}

/** Where `count` things spread side by side go between `low` and `high`: their middle, as near `middle` as fits, and the gap between them. */
function fitted(count: number, middle: number, low: number, high: number): { centre: number; gap: number } {
  const gap = squeezed(count, high - low);
  const half = ((count - 1) * gap) / 2;
  return { centre: high - low >= 2 * half ? Math.min(Math.max(middle, low + half), high - half) : (low + high) / 2, gap };
}

/**
 * A track's stretches in the order they lie across it, so lines going the same way don't cross. Up or down, left to
 * right: lines going down, the one coming from lowest first, then lines going up, the one coming from highest first.
 * Across, top to bottom: the one going on highest first. `unblocked` then has the last word.
 */
function ordered(track: readonly Stretch[], upright: boolean): Stretch[] {
  if (!upright) return [...track].sort((a, b) => a.after - b.after || a.before - b.before);
  const down = track.filter((stretch) => stretch.forward).sort((a, b) => b.from - a.from || a.to - b.to);
  const up = track.filter((stretch) => !stretch.forward).sort((a, b) => a.to - b.to || b.from - a.from);
  return unblocked([...down, ...up], turnsFirst);
}

/** Whether `a`, running up or down, must be left of `b`: `a`'s line leaves its step at the height `b`'s reaches its own, so the two would lie on each other. */
function turnsFirst(a: Stretch, b: Stretch): boolean {
  return a.first && b.last && Math.abs((a.forward ? a.from : a.to) - (b.forward ? b.to : b.from)) < SAME_TRACK;
}

/**
 * `sorted`, left to right, changed as little as puts `a` before `b` wherever `goesFirst(a, b)`. Where that goes
 * round in a ring, `sorted` decides.
 */
function unblocked<T>(sorted: readonly T[], goesFirst: (a: T, b: T) => boolean): T[] {
  const left = [...sorted];
  const order: T[] = [];
  while (left.length > 0) {
    const free = left.findIndex((each) => !left.some((other) => other !== each && goesFirst(other, each)));
    order.push(...left.splice(Math.max(free, 0), 1));
  }
  return order;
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
 * lines going up, the highest soonest, so lines going the same way don't cross unless `unblocked` must swap them.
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
    const { centre, gap } = fitted(channel.length, channel.reduce((sum, line) => sum + middle(line), 0) / channel.length, left, right);
    unblocked([...down, ...up], (a, b) => Math.abs(a.source.y - b.target.y) < SAME_TRACK).forEach((line, index) => {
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

export function overlaps(a: Rect, b: Rect, gap: number): boolean {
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
