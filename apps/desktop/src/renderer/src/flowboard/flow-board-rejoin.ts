import type { IntakeGraph, IntakeNode } from '@agent-board/daemon/protocol';
import { joinSteps } from './flow-board-edit';
import type { FlowBoardLine, FlowBoardNode, FlowLane } from './flow-board-layout';
import type { FlowEditor } from './use-flow-editing';

/** The steps the lines out of `step` go to. */
const linesOut = (step: IntakeNode): string[] => (step.kind === 'outcome' ? [] : step.kind === 'limit' ? [step.next] : Object.values(step.next));

/** Whether step `from` is step `to`, or leads to it by the lines of `graph`. */
function leadsTo(graph: IntakeGraph, from: string, to: string): boolean {
  const steps = new Map(graph.nodes.map((step) => [step.id, step]));
  // Grows as it is walked, each step in it once.
  const reached = new Set([from]);
  for (const id of reached) {
    if (id === to) return true;
    const step = steps.get(id);
    if (step !== undefined) for (const next of linesOut(step)) reached.add(next);
  }
  return false;
}

/** Whether a line out of step `from` of `graph` may end on `node`: any step but a source, or one that leads to `from`, as a flow can't loop. */
export const takesLineFrom = (node: Pick<FlowBoardNode, 'id' | 'kind'>, from: string, graph: IntakeGraph): boolean => node.kind !== 'source' && !leadsTo(graph, node.id, from);

/** A picked line whose end is being dragged, and the node its ring is over, if it is over a step's. */
export interface LineDrag {
  flowId: string;
  /** Its flow's steps and lines, as they are drawn. */
  graph: IntakeGraph;
  line: Pick<FlowBoardLine, 'from' | 'to' | 'answer'>;
  over: string | null;
}

/** Whether `node` is one the dragged line would join if dropped on it: a step of its flow a line may end on, not the one it ends on now. */
export const takesDrop = (node: Pick<FlowBoardNode, 'flowId' | 'id' | 'kind'>, { flowId, graph, line }: Pick<LineDrag, 'flowId' | 'graph' | 'line'>): boolean =>
  node.flowId === flowId && node.id !== line.to && takesLineFrom(node, line.from, graph);

/**
 * Joins `line`'s answer to the step whose node is `nodeId` (its flow's id, a colon, its own) instead, as one change that
 * one undo puts back: when that is another step of its flow a line may end on, not the one it ends on now. Anything
 * else, the board beneath or a step of another flow, leaves it.
 */
export function rejoin(edit: Pick<FlowEditor, 'change'>, lane: Pick<FlowLane, 'flowId' | 'graph' | 'nodes'>, line: Pick<FlowBoardLine, 'from' | 'to' | 'answer'>, nodeId: string): void {
  const to = lane.nodes.find((node) => `${lane.flowId}:${node.id}` === nodeId);
  if (to === undefined || !takesDrop(to, { flowId: lane.flowId, graph: lane.graph, line })) return;
  edit.change(lane.flowId, (graph) => joinSteps(graph, line.from, to.id, line.answer));
}
