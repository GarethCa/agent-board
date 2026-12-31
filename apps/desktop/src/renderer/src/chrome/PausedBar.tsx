import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { Agent, Board } from '@agent-board/daemon/protocol';
import { Button } from '../ui';
import { pausedBarText, restingOn } from './board-pause';

export interface PausedBarProps {
  /** The board shown, which is paused. */
  board: Board;
  /** Every agent, of every board: its own resting ones are counted. */
  agents: readonly Agent[];
  /** Resumes the board; the bar goes once the board is running again. */
  onResume(board: Board): Promise<unknown>;
  /** How many of its clocks hold, given rather than asked of the daemon: the gallery's and the tests'. */
  clocks?: number;
}

/**
 * A paused board's bar, under the top islands, centred: "Board paused", how many of its agents rest and how many of its
 * clocks hold, and Resume.
 */
export function PausedBar({ board, agents, onResume, clocks: given }: PausedBarProps) {
  const [counted, setCounted] = useState(0);
  const [resuming, setResuming] = useState(false);
  useEffect(() => {
    if (given !== undefined) return;
    let shown = true;
    // Only for the count: the bar shows without it.
    window.agentBoard.boards.pausePreview(board.id).then(
      (preview) => shown && setCounted(preview.clocks),
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [board.id, board.pausedAt, given]);

  return (
    <div className="paused-bar board-control" role="status" data-testid="paused-bar">
      <Pause className="paused-bar-icon" aria-hidden />
      <span className="paused-bar-text">{pausedBarText(restingOn(agents, board.id), given ?? counted)}</span>
      <Button
        size="sm"
        variant="primary"
        icon={<Play />}
        loading={resuming}
        onClick={() => {
          setResuming(true);
          void onResume(board).finally(() => setResuming(false));
        }}
      >
        Resume
      </Button>
    </div>
  );
}
