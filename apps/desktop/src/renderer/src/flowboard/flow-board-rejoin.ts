import { joinSteps } from './flow-board-edit';
import type { FlowBoardLine, FlowBoardNode, FlowLane } from './flow-board-layout';
import type { FlowEditor } from './use-flow-editing';

/** Whether a line out of step `from` may end on `node`: any other step of its flow but a source. */
export const takesLineFrom = (node: Pick<FlowBoardNode, 'id' | 'kind'>, from: string): boolean => node.kind !== 'source' && node.id !== from;

/**
 * Joins `line`'s answer to the step whose node is `nodeId` (its flow's id, a colon, its own) instead, as one change that
 * one undo puts back: when that is another step of its flow a line may end on, not the one it ends on now. Anything
 * else, the board beneath or a step of another flow, leaves it.
 */
export function rejoin(edit: Pick<FlowEditor, 'change'>, lane: Pick<FlowLane, 'flowId' | 'nodes'>, line: Pick<FlowBoardLine, 'from' | 'to' | 'answer'>, nodeId: string): void {
  const to = lane.nodes.find((node) => `${lane.flowId}:${node.id}` === nodeId);
  if (to === undefined || to.id === line.to || !takesLineFrom(to, line.from)) return;
  edit.change(lane.flowId, (graph) => joinSteps(graph, line.from, to.id, line.answer));
}
