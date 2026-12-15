// A flow board's edits (`flow-edits.ts`) for React: drawn again as they change, with errors as toasts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IntakeFlow, IntakeGraph, IntakeLogLine, IntakePlace } from '@agent-board/daemon/protocol';
import { ipcErrorMessage } from '../../../shared/errors';
import { useToast } from '../ui';
import { newFlowName, type AddKind, type LooseSteps } from './flow-board-edit';
import { LOOSE_FLOW } from './flow-board-layout';
import { FlowEdits, type UnsavedEdit } from './flow-edits';
import { FlowPlaces, type DrawnPlaces, type StepAt } from './flow-places';

/** What a flow board edits its flows with. */
export interface FlowEditor {
  /** Each flow's change that wasn't saved, by its flow: drawn in place of the flow's graph. */
  unsaved: ReadonlyMap<string, UnsavedEdit>;
  canUndo: boolean;
  canRedo: boolean;
  /** Makes a change to flow `flowId`'s graph (its unsaved one, if it has one) and saves it; `make` returns null for none. */
  change(flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null): void;
  /** Moves a step to `at`, saved and kept to undo; whether it was saved. */
  move(step: StepAt, at: IntakePlace, drawn: DrawnPlaces): Promise<boolean>;
  /** Adds a step in no flow at `at`, or deletes one. */
  addLoose(kind: AddKind, at: IntakePlace): void;
  removeLoose(step: StepAt): void;
  /** Joins two steps, one or both in no flow: into the other's flow, or a new one, which it resolves with. */
  join(ends: readonly [StepAt, StepAt], answer: string | null, drawn: DrawnPlaces): Promise<IntakeFlow | undefined>;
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

/** An IPC error again, in the daemon's own words. */
const rethrown = (error: unknown): never => {
  throw new Error(ipcErrorMessage(error));
};

/** Edits flow board `boardId`'s `flows` and `loose` steps (each null while they are read) through the daemon. */
export function useFlowEditing(boardId: string, flows: readonly IntakeFlow[] | null, loose: LooseSteps | null): FlowEditor {
  const toasts = useToast();
  const [, setDrawn] = useState(0);
  const flowsRef = useRef(flows);
  flowsRef.current = flows;
  const fail = useCallback((message: string) => toasts.show({ id: 'flow-board-edit', tone: 'error', message }), [toasts]);
  const failRef = useRef(fail);
  failRef.current = fail;
  const create = useCallback((graph: IntakeGraph) => window.agentBoard.intake.save({ boardId, name: newFlowName(flowsRef.current ?? []), graph }).catch(rethrown), [boardId]);
  const [places] = useState(
    () =>
      new FlowPlaces({
        listed: (flowId) => flowsRef.current?.find((flow) => flow.id === flowId)?.places,
        arrange: (flowId, after) => window.agentBoard.intake.arrange(flowId, after).catch(rethrown),
        setLoose: (after) => window.agentBoard.intake.setLoose(boardId, after.graph, after.places).catch(rethrown),
      }),
  );
  // Heard as it comes, not once drawn: an edit queued behind another starts from what that one saved.
  useEffect(() => {
    const offFlows = window.agentBoard.intake.onChanged((change) => change.live === undefined && places.heardFlow(change.flowId, change.flow?.places ?? null));
    const offLoose = window.agentBoard.intake.onLoose((event) => event.loose.boardId === boardId && places.heardLoose(event.loose));
    return () => {
      offFlows();
      offLoose();
    };
  }, [boardId, places]);
  // Only the first read comes this way: what is saved or heard since is newer than what is drawn.
  const read = loose !== null;
  const looseRef = useRef(loose);
  looseRef.current = loose;
  useEffect(() => {
    if (read) places.heardLoose(looseRef.current!);
  }, [read, places]);
  const [edits] = useState(
    () =>
      new FlowEdits({
        save: (change) => window.agentBoard.intake.save(change).catch(rethrown),
        create,
        listed: (flowId) => flowsRef.current?.find((flow) => flow.id === flowId),
        fail: (message) => failRef.current(message),
        changed: () => setDrawn((count) => count + 1),
      }),
  );
  // A flow saved by someone else takes the place of an unsaved change made to the version before it.
  useEffect(() => edits.dropStale(), [edits, flows]);

  const addFlow = useCallback(async () => {
    try {
      const made = await create({ sources: [], nodes: [] });
      // Changed at once, before the list has it.
      edits.made(made);
      return made;
    } catch (error) {
      fail(`The flow wasn't made: ${ipcErrorMessage(error)}`);
      return undefined;
    }
  }, [create, fail, edits]);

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

  const join = useCallback(
    async (ends: readonly [StepAt, StepAt], answer: string | null, drawn: DrawnPlaces) => {
      const flowId = ends.find((end) => end.flowId !== LOOSE_FLOW)?.flowId;
      if (flowId === undefined) return edits.create(() => places.join({ sources: [], nodes: [] }, ends, answer, drawn));
      await edits.change(flowId, (graph) => {
        const joined = places.join(graph, ends, answer, drawn);
        return joined && { graph: joined.graph, aside: joined.aside(flowId) };
      });
      return undefined;
    },
    [edits, places],
  );

  const { unsaved, history } = edits;
  return useMemo(
    () => ({
      unsaved,
      canUndo: history.undo.length > 0 || unsaved.size > 0,
      canRedo: history.redo.length > 0,
      change: (flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null) => void edits.change(flowId, make),
      move: (step: StepAt, at: IntakePlace, drawn: DrawnPlaces) => edits.aside(step.flowId === LOOSE_FLOW ? null : step.flowId, places.move(step, at, drawn)),
      addLoose: (kind: AddKind, at: IntakePlace) => void edits.aside(null, places.add(kind, at)),
      removeLoose: (step: StepAt) => void edits.aside(null, places.remove(step)),
      join,
      addFlow,
      undo: () => void edits.undo(),
      redo: () => void edits.redo(),
      keep: (flowId: string) => decide(flowId, 'keep'),
      discard: (flowId: string) => decide(flowId, 'discard'),
      versions,
    }),
    [edits, unsaved, history, addFlow, decide, versions, places, join],
  );
}
