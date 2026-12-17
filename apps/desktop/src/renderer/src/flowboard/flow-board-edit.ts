// What the user's edits do to a flow's graph: add a step, join two with a line, take a line or a step out; the undo
// and redo of saved changes; and where a refused save points. Pure, so the rules are unit-tested; FlowBoard saves each
// edit as a new version of its flow.
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph, IntakeLoose, IntakeNode, IntakeOutcomeKind, IntakePlace, IntakeSource } from '@agent-board/daemon/protocol';
import { quickAgentAnswers, ruleLines } from './flow-board-words';

/** What the toolbar adds to a flow. */
export type AddKind = 'source' | 'rule' | 'quickAgent' | 'router' | 'limit' | Exclude<IntakeOutcomeKind, 'huddle'>;

/** Each kind the toolbar adds, by its name there; a new step is called that too. */
export const ADD_NAMES: Record<AddKind, string> = {
  source: 'Source',
  rule: 'Rule',
  quickAgent: 'Quick agent',
  router: 'Router',
  limit: 'Limit',
  queue: 'Queue',
  agent: 'Agent',
  hold: 'Your OK',
  drop: 'Drop',
};

/** What each kind does, in a line: its hint where it is picked. */
export const ADD_HINTS: Record<AddKind, string> = {
  source: 'Where items come in: GitHub, Linear, a webhook…',
  rule: 'Sorts items by plain tests, free and instant',
  quickAgent: 'Asks Claude one question about each item',
  router: 'Sends each item to a place by its fields',
  limit: 'Lets only so many items through at a time',
  queue: 'Adds the item to a queue as a job',
  agent: 'Messages an agent you pick about the item',
  hold: 'Holds the item until you say it can go on',
  drop: 'Ends the item here, and starts nothing',
};

const ID_BASES: Record<AddKind, string> = { source: 'source', rule: 'rule', quickAgent: 'quick-agent', router: 'router', limit: 'limit', queue: 'queue', agent: 'agent', hold: 'your-ok', drop: 'drop' };

/** An id no source or step of `graph` has yet: `base`, else `base-2`, `base-3`… */
export function freshId(graph: IntakeGraph, base: string): string {
  const taken = new Set([...graph.sources.map((source) => source.id), ...graph.nodes.map((node) => node.id)]);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** The flow's Drop, made when it has none: where a new step's lines go until the user joins them elsewhere. */
function withDrop(graph: IntakeGraph): { graph: IntakeGraph; drop: string } {
  const drop = graph.nodes.find((node) => node.kind === 'outcome' && node.outcome === 'drop');
  if (drop !== undefined) return { graph, drop: drop.id };
  const id = freshId(graph, 'drop');
  return { graph: { ...graph, nodes: [...graph.nodes, { id, kind: 'outcome', name: ADD_NAMES.drop, outcome: 'drop', config: {} }] }, drop: id };
}

/** A new step of `kind` called `id`, each of its lines out (if it has any) to `to`. */
function newStep(kind: AddKind, id: string, to: string): IntakeSource | IntakeNode {
  const name = ADD_NAMES[kind];
  switch (kind) {
    case 'queue':
    case 'agent':
    case 'hold':
    case 'drop':
      return { id, kind: 'outcome', name, outcome: kind, config: {} };
    case 'source':
      return { id, kind: 'webhook', name, next: to, config: {} };
    case 'limit':
      return { id, kind: 'limit', name, config: { atATime: 1 }, next: to };
    case 'rule':
    case 'router':
      return { id, kind, name, config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: to } };
    case 'quickAgent': {
      const step: IntakeDeciderNode = { id, kind, name, config: {}, next: {} };
      step.next = Object.fromEntries(quickAgentAnswers(step).map((answer) => [answer, to]));
      return step;
    }
  }
}

/** A source's one line out is a string, as a limit's is; a step's are a record, and an end has none. */
const isSource = (step: IntakeSource | IntakeNode): step is IntakeSource => step.kind !== 'limit' && 'next' in step && typeof step.next === 'string';

/** `graph` with `step` in it: with its sources if it is one, else with its steps. */
const withStep = (graph: IntakeGraph, step: IntakeSource | IntakeNode): IntakeGraph =>
  isSource(step) ? { ...graph, sources: [...graph.sources, step] } : { ...graph, nodes: [...graph.nodes, step as IntakeNode] };

/** Whether a step of `kind` has lines out. */
const hasLines = (kind: AddKind) => kind !== 'queue' && kind !== 'agent' && kind !== 'hold' && kind !== 'drop';

/**
 * `graph` with a new step of `kind`, and its id. A step with lines out starts with each of them to the flow's Drop
 * (made if it has none), so the flow still saves; the user joins them where they should go.
 */
export function addStep(before: IntakeGraph, kind: AddKind): { graph: IntakeGraph; id: string } {
  if (!hasLines(kind)) {
    const id = freshId(before, ID_BASES[kind]);
    return { graph: withStep(before, newStep(kind, id, '')), id };
  }
  const { graph, drop } = withDrop(before);
  const id = freshId(graph, ID_BASES[kind]);
  return { graph: withStep(graph, newStep(kind, id, drop)), id };
}

/** A flow board's loose steps and where each sits: in no flow, their lines out going nowhere (''). */
export type LooseSteps = Pick<IntakeLoose, 'graph' | 'places'>;

/** `loose` with a new step of `kind` at `at`, and its id. */
export function addLoose(loose: LooseSteps, kind: AddKind, at: IntakePlace): { loose: LooseSteps; id: string } {
  const id = freshId(loose.graph, ID_BASES[kind]);
  return { loose: { graph: withStep(loose.graph, newStep(kind, id, '')), places: { ...loose.places, [id]: at } }, id };
}

/** `loose` with `step`, taken out of it before, at `at`: under its own id, else one near it if that is taken since. */
export function insertLoose(loose: LooseSteps, step: IntakeSource | IntakeNode, at: IntakePlace): { loose: LooseSteps; id: string } {
  const id = freshId(loose.graph, step.id);
  return { loose: { graph: withStep(loose.graph, { ...step, id }), places: { ...loose.places, [id]: at } }, id };
}

/** `loose` without step `id` and its place, and the step taken; undefined when it has no such step. */
export function takeLoose(loose: LooseSteps, id: string): { loose: LooseSteps; step: IntakeSource | IntakeNode | undefined } {
  const step = loose.graph.sources.find((source) => source.id === id) ?? loose.graph.nodes.find((node) => node.id === id);
  const places = Object.fromEntries(Object.entries(loose.places).filter(([each]) => each !== id));
  return { loose: { graph: { sources: loose.graph.sources.filter((source) => source.id !== id), nodes: loose.graph.nodes.filter((node) => node.id !== id) }, places }, step };
}

/**
 * `graph` with loose step `step` joined into it, under an id none of its steps has, and that id. Each of its lines out,
 * which went nowhere, goes to the flow's Drop (made if it has none), as a new step's do.
 */
export function joinLoose(before: IntakeGraph, step: IntakeSource | IntakeNode): { graph: IntakeGraph; id: string } {
  const out = isSource(step) || step.kind === 'limit' ? [step.next] : step.kind === 'outcome' ? [] : Object.values(step.next);
  const { graph, drop } = out.includes('') ? withDrop(before) : { graph: before, drop: '' };
  const id = freshId(graph, step.id);
  const to = (next: string) => (next === '' ? drop : next);
  const joined: IntakeSource | IntakeNode = isSource(step)
    ? { ...step, id, next: to(step.next) }
    : step.kind === 'outcome'
      ? { ...step, id }
      : step.kind === 'limit'
        ? { ...step, id, next: to(step.next) }
        : { ...step, id, next: Object.fromEntries(Object.entries(step.next).map(([answer, next]) => [answer, to(next)])) };
  return { graph: withStep(graph, joined), id };
}

/** A decider's answers, each a line out it may have: its rows and otherwise, or an agent's answers, then any other line it has. */
export function answersOf(step: IntakeDeciderNode): string[] {
  const named = step.kind === 'rule' || step.kind === 'router' ? ruleLines(step).map((line) => line.answer) : step.kind === 'quickAgent' ? quickAgentAnswers(step) : [];
  return [...new Set([...named, ...Object.keys(step.next)])];
}

/**
 * `graph` with a line from `from` to `to`, in place of the one it had: a source's or a limit's only line, or a
 * decider's line for `answer` (its first answer when null). Null when no such line can be drawn: into a source, from an
 * outcome, from a step to itself, or to or from a step the flow hasn't.
 */
export function joinSteps(graph: IntakeGraph, from: string, to: string, answer: string | null): IntakeGraph | null {
  if (from === to || !graph.nodes.some((node) => node.id === to)) return null;
  if (graph.sources.some((source) => source.id === from)) {
    return { ...graph, sources: graph.sources.map((source) => (source.id === from ? { ...source, next: to } : source)) };
  }
  const step = graph.nodes.find((node) => node.id === from);
  if (step === undefined || step.kind === 'outcome') return null;
  const node: IntakeNode = step.kind === 'limit' ? { ...step, next: to } : { ...step, next: { ...step.next, [answer ?? answersOf(step)[0]!]: to } };
  return { ...graph, nodes: graph.nodes.map((each) => (each.id === from ? node : each)) };
}

/**
 * `graph` without a decider's line for `answer`. Null for a line the user can't take out but only move, a source's or
 * a limit's (their one line out), or one the step hasn't.
 */
export function removeLine(graph: IntakeGraph, from: string, answer: string | null): IntakeGraph | null {
  const step = graph.nodes.find((node) => node.id === from);
  if (step === undefined || step.kind === 'outcome' || step.kind === 'limit' || answer === null || !Object.hasOwn(step.next, answer)) return null;
  const next = Object.fromEntries(Object.entries(step.next).filter(([each]) => each !== answer));
  return { ...graph, nodes: graph.nodes.map((each) => (each.id === from ? { ...step, next } : each)) };
}

/**
 * `graph` without the source or step `id`, and the lines into it: a decider's go; a source's or a limit's, its only line
 * out, is left naming the step, so the save says which one needs a line.
 */
export function removeStep(graph: IntakeGraph, id: string): IntakeGraph {
  const nodes = graph.nodes
    .filter((node) => node.id !== id)
    .map((node): IntakeNode => (node.kind === 'outcome' || node.kind === 'limit' ? node : { ...node, next: Object.fromEntries(Object.entries(node.next).filter(([, to]) => to !== id)) }));
  return { sources: graph.sources.filter((source) => source.id !== id), nodes };
}

/** Why a save was refused, and where. */
export interface SaveProblem {
  text: string;
  /** Someone saved the flow after the version the change was made to: it is read again, not overwritten. */
  conflict: boolean;
  /** The source or step the refusal is about, when it names one of the graph's; else it is the flow's. */
  stepId: string | null;
}

// The daemon's refusal of a save made to an older version. Its error code doesn't cross IPC, only its words: the
// daemon's own test pins them.
const CONFLICT = /is at version \d+, not \d+/;
/** The daemon names a step `step <id>`, `source <id>`, or the first on a loop's path. */
const NAMED = /\b(?:step|source) ([A-Za-z0-9][A-Za-z0-9_-]*)|the flow loops: ([A-Za-z0-9][A-Za-z0-9_-]*)/;

/** What a refused save of `graph` says, as the step it is about and the words to show there. */
export function saveProblem(message: string, graph: IntakeGraph): SaveProblem {
  if (CONFLICT.test(message)) return { text: 'Someone else saved this flow first: it shows their version now, and your change was not saved.', conflict: true, stepId: null };
  const match = NAMED.exec(message);
  const id = match?.[1] ?? match?.[2];
  const known = id !== undefined && (graph.sources.some((source) => source.id === id) || graph.nodes.some((node) => node.id === id));
  return { text: message, conflict: false, stepId: known ? id : null };
}

/**
 * What a change did besides a flow's graph: where steps sit, or the loose steps. Neither has versions: each way sets
 * them whole.
 */
export interface Aside {
  undo(): Promise<unknown>;
  redo(): Promise<unknown>;
}

/** One saved change to a flow: its graph before and after, and what else it did. */
export interface FlowChange {
  flowId: string;
  before: IntakeGraph;
  after: IntakeGraph;
  aside?: Aside;
}

/** A change to no graph: steps moved (in flow `flowId`), or loose steps (null) added, moved or taken out. */
export interface AsideChange {
  flowId: string | null;
  aside: Aside;
}

export type HistoryEntry = FlowChange | AsideChange;

/** The saved changes undo takes back, newest last, and those redo puts back. */
export interface EditHistory {
  undo: HistoryEntry[];
  redo: HistoryEntry[];
}

export const NO_HISTORY: EditHistory = { undo: [], redo: [] };
const MAX_HISTORY = 50;

/** `history` with `change` saved: the newest to undo, and nothing left to redo. */
export function recorded(history: EditHistory, change: HistoryEntry): EditHistory {
  return { undo: [...history.undo, change].slice(-MAX_HISTORY), redo: [] };
}

/**
 * What `way` does: undo saves the newest change's before as a new version, redo the last undone change's after, then
 * each does the rest of it that way. Undefined when there is nothing to take that way.
 */
export function historyStep(history: EditHistory, way: 'undo' | 'redo'): { flowId: string | null; graph: IntakeGraph | null; aside: Aside | null } | undefined {
  const change = (way === 'undo' ? history.undo : history.redo).at(-1);
  if (change === undefined) return undefined;
  const aside = change.aside ?? null;
  if (!('before' in change)) return { flowId: change.flowId, graph: null, aside };
  return { flowId: change.flowId, graph: way === 'undo' ? change.before : change.after, aside };
}

/** `history` once `way`'s step is saved: its change moved to the other stack. */
export function historyMoved(history: EditHistory, way: 'undo' | 'redo'): EditHistory {
  const from = way === 'undo' ? history.undo : history.redo;
  const change = from.at(-1);
  if (change === undefined) return history;
  const rest = from.slice(0, -1);
  return way === 'undo' ? { undo: rest, redo: [...history.redo, change] } : { undo: [...history.undo, change], redo: rest };
}

/** `history` without the changes to flow `flowId`: once it was saved by someone else, or deleted, they would undo theirs. */
export function forgetFlow(history: EditHistory, flowId: string): EditHistory {
  const other = (change: HistoryEntry) => change.flowId !== flowId;
  return { undo: history.undo.filter(other), redo: history.redo.filter(other) };
}

const NEW_FLOW = 'New flow';

/** A name none of `flows` has: New flow, else New flow 2, 3… */
export function newFlowName(flows: readonly IntakeFlow[]): string {
  const taken = new Set(flows.map((flow) => flow.name));
  let n = 1;
  while (taken.has(n === 1 ? NEW_FLOW : `${NEW_FLOW} ${n}`)) n++;
  return n === 1 ? NEW_FLOW : `${NEW_FLOW} ${n}`;
}
