// What a key press does on a flow board, and whether what is picked there can be deleted, without React.
import { historyStep } from '../keys';
import { pressed } from '../keys/registry';
import { LOOSE_FLOW, type FlowBoardLayout } from './flow-board-layout';

/** What the user has picked to delete: a step, or a line by the step it leaves and the answers it carries. */
export type Picked = { flowId: string; step: string } | { flowId: string; from: string; answers: string[] };

/** `picked` while its step or line is still drawn: an undo, or someone else's save, may have taken it. */
export function stillPicked(picked: Picked | null, layout: FlowBoardLayout): Picked | null {
  if (picked === null) return null;
  const lane = layout.lanes.find(({ flowId }) => flowId === picked.flowId);
  if ('step' in picked) return (picked.flowId === LOOSE_FLOW ? layout.loose : (lane?.nodes ?? [])).some(({ id }) => id === picked.step) ? picked : null;
  const answers = picked.answers.join();
  return lane?.lines.some((line) => line.from === picked.from && line.answers.join() === answers) === true ? picked : null;
}

/** Whether Delete takes `picked` out: a line that is a source's or a limit's only one is moved, not deleted. */
const removable = (picked: Picked): boolean => 'step' in picked || picked.answers.length > 0;

/** What a key does: `explain` says why the line picked stays. */
export type FlowBoardKey = 'undo' | 'redo' | 'select' | 'hand' | 'remove' | 'explain';

/** Where a key is pressed on a flow board. */
export interface FlowBoardKeyState {
  /** The focus is in a field, or a dialog or menu is open. */
  typing: boolean;
  /** The focus is in a step's sheet, on one of its buttons. */
  sheet: boolean;
  /** What is picked; null on a board that is only read. */
  picked: Picked | null;
}

type FlowKeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'repeat'>;

/** What `event` does on a flow board, or undefined for a key that isn't the board's. */
export function flowBoardKey(event: FlowKeyPress, { typing, sheet, picked }: FlowBoardKeyState): FlowBoardKey | undefined {
  if (event.altKey || typing) return undefined;
  const step = historyStep(event);
  if (step !== undefined) return step;
  // A step's sheet keeps its keys to itself: on its buttons Backspace must not delete the step it is open on.
  if (sheet || event.repeat) return undefined;
  if (pressed('move.select', event)) return 'select';
  if (pressed('move.hand', event)) return 'hand';
  if ((event.key !== 'Backspace' && event.key !== 'Delete') || event.metaKey || event.ctrlKey || picked === null) return undefined;
  return removable(picked) ? 'remove' : 'explain';
}
