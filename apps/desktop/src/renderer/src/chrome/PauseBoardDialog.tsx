import { useEffect, useState } from 'react';
import { Clock, Pause } from 'lucide-react';
import type { Board, BoardPausePreview } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { Button, Dialog, ErrorText } from '../ui';
import { pauseAgentSentences, pauseClockSentence, type PauseSentence } from './board-pause';

export interface PauseBoardDialogProps {
  board: Board;
  onClose(): void;
  /** What the pause would do, given rather than asked of the daemon: the gallery's and the tests'. */
  preview?: BoardPausePreview;
  /** Drawn in place rather than over the window: the gallery's. */
  inline?: boolean;
}

const said = ({ strong, rest }: PauseSentence) => (
  <>
    <strong className="pause-board-count">{strong}</strong>
    {rest}
  </>
);

/**
 * Pause board's confirm: what the pause would do now, counted as it opens (the agents that pause at once, at their
 * turn's end, or once you answer, and the clocks it holds), and Pause board, which pauses it.
 */
export function PauseBoardDialog({ board, onClose, preview: given, inline = false }: PauseBoardDialogProps) {
  const [preview, setPreview] = useState(given);
  const [problem, setProblem] = useState<string>();
  const [pausing, setPausing] = useState(false);
  useEffect(() => {
    if (given !== undefined) return;
    let open = true;
    window.agentBoard.boards.pausePreview(board.id).then(
      (counted) => open && setPreview(counted),
      (error: unknown) => open && setProblem(`Could not count its agents: ${errorMessage(error)}`),
    );
    return () => {
      open = false;
    };
  }, [board.id, given]);

  const pause = async () => {
    setProblem(undefined);
    setPausing(true);
    try {
      await window.agentBoard.boards.setPaused(board.id, true);
      onClose();
    } catch (error) {
      setProblem(`Could not pause the board: ${errorMessage(error)}`);
      setPausing(false);
    }
  };

  const clocks = preview === undefined ? undefined : pauseClockSentence(preview.clocks);
  return (
    <Dialog
      title={
        <span className="pause-board-title">
          <Pause aria-hidden />
          Pause {board.name}?
        </span>
      }
      aria-label="Pause board"
      inline={inline}
      data-testid="pause-board"
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        void pause();
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" icon={<Pause />} loading={pausing}>
            Pause board
          </Button>
        </>
      }
    >
      <p className="pause-board-line" data-testid="pause-board-agents">
        {preview === undefined
          ? 'Counting its agents…'
          : pauseAgentSentences(preview).map((sentence, index) => (
              <span key={sentence.rest}>
                {index > 0 && ' '}
                {said(sentence)}
              </span>
            ))}
      </p>
      {clocks !== undefined && (
        <p className="pause-board-line" data-testid="pause-board-clocks">
          <Clock className="pause-board-clock" aria-hidden /> {said(clocks)}
        </p>
      )}
      <p className="pause-board-line">A message to one of its agents still wakes that agent.</p>
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
    </Dialog>
  );
}
