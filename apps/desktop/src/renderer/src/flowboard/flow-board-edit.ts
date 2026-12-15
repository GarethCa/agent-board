// What the user's edits do to a flow's graph: add a step, join two with a line, take a line or a step out; the undo
// and redo of saved changes; and where a refused save points. Pure, so the rules are unit-tested; FlowBoard saves each
// edit as a new version of its flow.
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph, IntakeNode, IntakeOutcomeKind } from '@agent-board/daemon/protocol';
import { quickAgentAnswers, ruleLines } from './flow-board-words';

/** What the toolbar adds to a flow. */
export type AddKind = 'source' | 'rule' | 'quickAgent' | 'router' | 'limit' | Exclude<IntakeOutcomeKind, 'huddle'>;

/** Each kind the toolbar adds, by its name there; a new step is called that too. */
export const ADD_NAMES: Record<AddKind, string> = {
  source: 'Source',
  rule: 'Rule',
  quickAgent: 'Agent rule',
  router: 'Router',
  limit: 'Limit',
  queue: 'Queue',
  agent: 'Agent',
  hold: 'Your OK',
  drop: 'Drop',
};

const ID_BASES: Record<AddKind, string> = { source: 'source', rule: 'rule', quickAgent: 'agent-rule', router: 'router', limit: 'limit', queue: 'queue', agent: 'agent', hold: 'your-ok', drop: 'drop' };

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

/**
 * `graph` with a new step of `kind`, and its id. A step with lines out starts with each of them to the flow's Drop
 * (made if it has none), so the flow still saves; the user joins them where they should go.
 */
export function addStep(before: IntakeGraph, kind: AddKind): { graph: IntakeGraph; id: string } {
  const name = ADD_NAMES[kind];
  if (kind === 'queue' || kind === 'agent' || kind === 'hold' || kind === 'drop') {
    const id = freshId(before, ID_BASES[kind]);
    return { graph: { ...before, nodes: [...before.nodes, { id, kind: 'outcome', name, outcome: kind, config: {} }] }, id };
  }
  const { graph, drop } = withDrop(before);
  const id = freshId(graph, ID_BASES[kind]);
  switch (kind) {
    case 'source':
      return { graph: { ...graph, sources: [...graph.sources, { id, kind: 'webhook', name, next: drop, config: {} }] }, id };
    case 'limit':
      return { graph: { ...graph, nodes: [...graph.nodes, { id, kind: 'limit', name, config: { atATime: 1 }, next: drop }] }, id };
    case 'rule':
    case 'router':
      return { graph: { ...graph, nodes: [...graph.nodes, { id, kind, name, config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: drop } }] }, id };
    case 'quickAgent': {
      const step: IntakeDeciderNode = { id, kind, name, config: {}, next: {} };
      step.next = Object.fromEntries(quickAgentAnswers(step).map((answer) => [answer, drop]));
      return { graph: { ...graph, nodes: [...graph.nodes, step] }, id };
    }
  }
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

/** One saved change to a flow: its graph before and after. */
export interface FlowChange {
  flowId: string;
  before: IntakeGraph;
  after: IntakeGraph;
}

/** The saved changes undo takes back, newest last, and those redo puts back. */
export interface EditHistory {
  undo: FlowChange[];
  redo: FlowChange[];
}

export const NO_HISTORY: EditHistory = { undo: [], redo: [] };
const MAX_HISTORY = 50;

/** `history` with `change` saved: the newest to undo, and nothing left to redo. */
export function recorded(history: EditHistory, change: FlowChange): EditHistory {
  return { undo: [...history.undo, change].slice(-MAX_HISTORY), redo: [] };
}

/**
 * What `way` saves, as a new version: undo the newest change's before, redo the last undone change's after. Undefined
 * when there is nothing to take that way.
 */
export function historyStep(history: EditHistory, way: 'undo' | 'redo'): { flowId: string; graph: IntakeGraph } | undefined {
  const change = (way === 'undo' ? history.undo : history.redo).at(-1);
  if (change === undefined) return undefined;
  return { flowId: change.flowId, graph: way === 'undo' ? change.before : change.after };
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
  const other = (change: FlowChange) => change.flowId !== flowId;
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
