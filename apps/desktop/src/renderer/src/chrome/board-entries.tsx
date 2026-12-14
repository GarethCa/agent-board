import type { Board } from '@agent-board/daemon/protocol';
import { Bell, BellOff, Layers, Pause, Pencil, Play, Trash2 } from 'lucide-react';
import { useToast, type MenuEntry } from '../ui';
import { errorMessage } from '../../../shared/errors';

/** Why the only board's Delete… is greyed. */
export const ONLY_BOARD = 'You need at least one board';

/**
 * A board's ⋯ menu, the same on its row in the board menu and its card on the Boards home: rename, mute or unmute, pause
 * (which asks first) or resume, its settings, and delete, which asks first (never the `only` board: there is always one
 * to be on). A flow board has no pause: it holds no agents, and each of its flows pauses on its own.
 */
export function boardEntries(board: Board, only: boolean, act: { rename(): void; mute(): void; pause(): void; settings(): void; delete(): void }): MenuEntry[] {
  return [
    { label: 'Rename', icon: <Pencil />, onSelect: act.rename },
    board.muted ? { label: 'Unmute', icon: <Bell />, onSelect: act.mute } : { label: 'Mute', icon: <BellOff />, onSelect: act.mute, hint: 'Its agents still run' },
    ...(board.kind === 'flow'
      ? []
      : [
          board.pausedAt === null
            ? { label: 'Pause board…', icon: <Pause />, onSelect: act.pause, hint: 'Its agents rest, its clocks hold' }
            : { label: 'Resume board', icon: <Play />, onSelect: act.pause },
        ]),
    { label: 'Board settings…', icon: <Layers />, onSelect: act.settings },
    'separator',
    only
      ? { label: 'Delete…', icon: <Trash2 />, danger: true, disabled: true, onSelect: () => undefined, hint: ONLY_BOARD }
      : { label: 'Delete…', icon: <Trash2 />, danger: true, onSelect: act.delete },
  ];
}

/** What the board menu and the Boards home do to a board, each saying in a toast when it fails. */
export function useBoardActions() {
  const toasts = useToast();
  const failed = (action: string) => (error: unknown) => void toasts.show({ id: `board ${action}`, tone: 'error', message: `Could not ${action}: ${errorMessage(error)}` });
  return {
    /** Renames it; a failure is thrown on too, so the name's field keeps what was typed. */
    rename: (board: Board, name: string) =>
      window.agentBoard.boards.update({ id: board.id, name }).catch((error: unknown) => {
        failed('rename the board')(error);
        throw error;
      }),
    mute: (board: Board, muted: boolean) => void window.agentBoard.boards.setMuted(board.id, muted).catch(failed(muted ? 'mute the board' : 'unmute the board')),
    reorder: (ids: string[]) => void window.agentBoard.boards.reorder(ids).catch(failed('reorder the boards')),
    /** Resumes a paused board: it settles either way, a failure said in a toast. */
    resume: (board: Board) => window.agentBoard.boards.setPaused(board.id, false).catch(failed('resume the board')),
  };
}
