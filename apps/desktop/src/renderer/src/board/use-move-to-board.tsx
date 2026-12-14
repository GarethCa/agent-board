// Moving things to another board from the board's menus and from a drop on the board menu: a dry run first, a
// confirmation when the move takes a crew or leaves lines behind, then the move and a toast that goes there or undoes it.
import { createContext, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Agent, Board, MoveToBoardParams } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { Button, Dialog, useToast } from '../ui';
import type { ModelEntry } from './menu-model';
import { moveConfirmation, movedMessage, moveToBoardRow, undoToast, type MoveAsk, type MoveConfirmation, type MoveRequest, type UndoOutcome } from './move-to-board';

export interface MoveToBoard {
  /** Move to board ▸ for what `request` names. */
  row(request: MoveRequest): ModelEntry;
  /** Moves it to `to`, or to a new board, asking first if it takes a crew or leaves lines behind. */
  move(request: MoveRequest, to: Board | 'new'): void;
  /** The board shown. */
  shown: string | undefined;
}

/** Undefined where nothing can be moved to another board, as on a huddle's own board. */
export const MoveToBoardContext = createContext<MoveToBoard | undefined>(undefined);

/**
 * The board whose row in the open board menu is at `point` on the screen, for a drag let go over it; undefined over
 * anything else. Looks under what is dragged, which the pointer holds.
 */
export function boardRowAt(point: { x: number; y: number } | undefined): string | undefined {
  if (point === undefined) return undefined;
  const row = document.elementsFromPoint(point.x, point.y).find((element) => element.closest('[data-testid="board-row"]') !== null);
  return row?.closest<HTMLElement>('[data-testid="board-row"]')?.dataset.id;
}

const TOAST = 'move-to-board';
/** Long enough to reach Undo after reading where it went. */
const LINGER_MS = 10_000;

interface Pending {
  params: MoveToBoardParams;
  confirmation: MoveConfirmation;
}

/** How many agents a move takes: those picked, those in the zones picked, and the crew. */
function movingAgents(request: MoveAsk, crew: readonly string[], agents: readonly Agent[]): number {
  const zones = new Set(request.zones ?? []);
  const ids = new Set([...(request.agents ?? []), ...crew, ...agents.filter((agent) => agent.zoneId !== null && zones.has(agent.zoneId)).map((agent) => agent.sessionId)]);
  return ids.size;
}

/**
 * Move to board for the board shown: the context value its menus read, and the confirmation dialog to draw. `open`
 * shows a board, for the toast's Go there.
 */
export function useMoveToBoard({
  boards,
  shown,
  agents,
  open,
}: {
  boards: readonly Board[];
  shown: string | undefined;
  agents: readonly Agent[];
  open(id: string): unknown;
}): { value: MoveToBoard; dialog: ReactNode } {
  const toasts = useToast();
  const [pending, setPending] = useState<Pending>();
  const latest = useRef({ agents, open });
  latest.current = { agents, open };

  const failed = useCallback((what: string) => (error: unknown) => void toasts.show({ id: TOAST, tone: 'error', message: `Could not ${what}: ${errorMessage(error)}` }), [toasts]);

  /**
   * Undo for `undo`: kept on the toast when the daemon refuses it, as for a line drawn since, to try again once it's gone;
   * not once the undo is too old or was already used.
   */
  const undoAction = useCallback(
    (undo: string): { label: string; onClick(): void } => ({
      label: 'Undo',
      onClick: () =>
        void window.agentBoard.boards
          .undoMove(undo)
          .then(
            (outcome): UndoOutcome => outcome,
            (error: unknown): UndoOutcome => ({ status: 'failed', message: errorMessage(error) }),
          )
          .then((outcome) => toasts.show({ id: TOAST, ...undoToast(outcome, undoAction(undo)) })),
    }),
    [toasts],
  );

  const run = useCallback(
    async (params: MoveToBoardParams) => {
      const done = await window.agentBoard.boards.moveItems(params);
      const { undo, to: target } = done;
      toasts.show({
        id: TOAST,
        tone: 'success',
        message: movedMessage(done.moved, target.name),
        lingerMs: LINGER_MS,
        secondary: { label: 'Go there', onClick: () => void latest.current.open(target.id) },
        ...(undo === null ? {} : { action: undoAction(undo) }),
      });
    },
    [toasts, undoAction],
  );

  const move = useCallback(
    (request: MoveRequest, to: Board | 'new') => {
      const { name, ...ask } = request;
      void (async () => {
        // A new board is made by the move itself, so a cancel leaves none behind.
        const asked: MoveToBoardParams = { ...(to === 'new' ? { newBoard: 'New board' } : { to: to.id }), ...ask, crew: true, prune: true };
        const dry = await window.agentBoard.boards.moveItems({ ...asked, dryRun: true });
        // The move is refused if it would take or remove other than the user was told.
        const params: MoveToBoardParams = { ...asked, expect: { crew: dry.crew, pruned: dry.pruned } };
        const known = latest.current.agents;
        const crewNames = dry.crew.flatMap((id) => known.find((agent) => agent.sessionId === id)?.name ?? []);
        const confirmation = moveConfirmation({ name, to: dry.to.name, agents: movingAgents(ask, dry.crew, known), crewNames, dry });
        if (confirmation === undefined) await run(params);
        else setPending({ params, confirmation });
      })().catch(failed('move it'));
    },
    [run, failed],
  );

  const value = useMemo<MoveToBoard>(
    () => ({ shown, move, row: (request) => moveToBoardRow(boards, shown, (to) => move(request, to)) }),
    [boards, shown, move],
  );

  const settle = () => setPending(undefined);
  const dialog =
    pending === undefined ? null : (
      <Dialog
        role="alertdialog"
        title={pending.confirmation.title}
        onClose={settle}
        footer={
          <>
            <Button variant="ghost" onClick={settle}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                settle();
                run(pending.params).catch(failed('move it'));
              }}
            >
              {pending.confirmation.confirm}
            </Button>
          </>
        }
      >
        {pending.confirmation.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </Dialog>
    );
  return { value, dialog };
}
