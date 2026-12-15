// A flow board's edits (`flow-edits.ts`) for React: drawn again as they change, with errors as toasts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IntakeFlow, IntakeGraph, IntakeLogLine } from '@agent-board/daemon/protocol';
import { ipcErrorMessage } from '../../../shared/errors';
import { useToast } from '../ui';
import { newFlowName } from './flow-board-edit';
import { FlowEdits, type UnsavedEdit } from './flow-edits';

/** What a flow board edits its flows with. */
export interface FlowEditor {
  /** Each flow's change that wasn't saved, by its flow: drawn in place of the flow's graph. */
  unsaved: ReadonlyMap<string, UnsavedEdit>;
  canUndo: boolean;
  canRedo: boolean;
  /** Makes a change to flow `flowId`'s graph (its unsaved one, if it has one) and saves it; `make` returns null for none. */
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null): void;
  /** Makes a new flow, with nothing in it yet, and resolves with it. */
  addFlow(): Promise<IntakeFlow | undefined>;
  undo(): void;
  redo(): void;
  /** Keeps or discards a draft an agent made. */
  keep(flowId: string): void;
  discard(flowId: string): void;
  /** Who made, saved and kept each of a flow's versions, newest first. */
  versions(flowId: string): Promise<IntakeLogLine[]>;
}

// Who made a version: made, drafted, saved or kept. Read from the newest of the flow's log lines the daemon gives.
const VERSION_KINDS = new Set(['created', 'drafted', 'saved', 'kept']);
const VERSION_LINES = 200;

/** Edits flow board `boardId`'s `flows` (null while they are read) through the daemon. */
export function useFlowEditing(boardId: string, flows: readonly IntakeFlow[] | null): FlowEditor {
  const toasts = useToast();
  const [, setDrawn] = useState(0);
  const flowsRef = useRef(flows);
  flowsRef.current = flows;
  const fail = useCallback((message: string) => toasts.show({ id: 'flow-board-edit', tone: 'error', message }), [toasts]);
  const failRef = useRef(fail);
  failRef.current = fail;
  const [edits] = useState(
    () =>
      new FlowEdits({
        save: (change) =>
          window.agentBoard.intake.save(change).catch((error: unknown) => {
            throw new Error(ipcErrorMessage(error));
          }),
        listed: (flowId) => flowsRef.current?.find((flow) => flow.id === flowId),
        fail: (message) => failRef.current(message),
        changed: () => setDrawn((count) => count + 1),
      }),
  );
  // A flow saved by someone else takes the place of an unsaved change made to the version before it.
  useEffect(() => edits.dropStale(), [edits, flows]);

  const addFlow = useCallback(async () => {
    try {
      return await window.agentBoard.intake.save({ boardId, name: newFlowName(flowsRef.current ?? []), graph: { sources: [], nodes: [] } });
    } catch (error) {
      fail(`The flow wasn't made: ${ipcErrorMessage(error)}`);
      return undefined;
    }
  }, [boardId, fail]);

  const decide = useCallback(
    (flowId: string, how: 'keep' | 'discard') => {
      const call = how === 'keep' ? window.agentBoard.intake.keep(flowId) : window.agentBoard.intake.discard(flowId);
      call.catch((error: unknown) => fail(`The draft wasn't ${how === 'keep' ? 'kept' : 'discarded'}: ${ipcErrorMessage(error)}`));
    },
    [fail],
  );

  const versions = useCallback(async (flowId: string) => {
    const { lines } = await window.agentBoard.intake.log(flowId, VERSION_LINES);
    return lines.filter((line) => VERSION_KINDS.has(line.kind));
  }, []);

  const { unsaved, history } = edits;
  return useMemo(
    () => ({
      unsaved,
      canUndo: history.undo.length > 0 || unsaved.size > 0,
      canRedo: history.redo.length > 0,
      change: (flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null) => void edits.change(flowId, make),
      addFlow,
      undo: () => void edits.undo(),
      redo: () => void edits.redo(),
      keep: (flowId: string) => decide(flowId, 'keep'),
      discard: (flowId: string) => decide(flowId, 'discard'),
      versions,
    }),
    [edits, unsaved, history, addFlow, decide, versions],
  );
}
