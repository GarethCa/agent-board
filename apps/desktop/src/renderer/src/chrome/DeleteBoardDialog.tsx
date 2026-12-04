import { useEffect, useMemo, useState } from 'react';
import { SquareArrowRight, Trash2 } from 'lucide-react';
import { lastUsedBoard, type Agent, type Board, type BoardItem, type DeleteBoardParams, type Shell, type Zone } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { Button, Dialog, ErrorText, Field, Select, useToast } from '../ui';
import { BoardDot } from './BoardDot';
import { asksMoveOrClose, boardContents, DELETE_UNDO_SHOWN_MS, deleteLiveSentence, deletePlainSentence, deleteToastId, type BoardContents } from './board-delete';

export interface DeleteBoardDialogProps {
  board: Board;
  /** Every board: where its agents can move to. */
  boards: readonly Board[];
  /** Every board's agents, shells and zones, for what is on this one. */
  agents: readonly Agent[];
  shells: readonly Shell[];
  zones: readonly Zone[];
  onClose(): void;
  /** What is on it, given rather than counted: the gallery's and the tests'. */
  contents?: BoardContents;
  /** Drawn in place rather than over the window: the gallery's. */
  inline?: boolean;
}

/**
 * Delete…'s confirm. A board with agents or shells on it asks every time what becomes of them: Move them to another board
 * (the one used last, unless picked), then delete it; or Close them and delete, keeping their worktrees as a close does.
 * One with none says what goes with it, and its toast has Undo.
 */
export function DeleteBoardDialog({ board, boards, agents, shells, zones, onClose, contents: given, inline = false }: DeleteBoardDialogProps) {
  const toasts = useToast();
  const [items, setItems] = useState<readonly BoardItem[]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<'move' | 'close' | 'delete'>();
  const others = useMemo(() => boards.filter((each) => each.id !== board.id), [boards, board.id]);
  const [to, setTo] = useState(() => lastUsedBoard(boards, board.id)?.id);
  const target = others.find((each) => each.id === to) ?? others[0];

  useEffect(() => {
    if (given !== undefined) return;
    let open = true;
    window.agentBoard.items.list().then(
      (listed) => open && setItems(listed),
      () => open && setItems([]),
    );
    return () => {
      open = false;
    };
  }, [given]);

  const contents = given ?? boardContents(board.id, { agents, shells, zones, items: items ?? [] });
  const asks = asksMoveOrClose(contents);

  const run = async (how: 'move' | 'close' | 'delete') => {
    if (busy !== undefined) return;
    const params: DeleteBoardParams = how === 'move' ? { id: board.id, move: target!.id } : how === 'close' ? { id: board.id, close: true } : { id: board.id, undoable: true };
    setProblem(undefined);
    setBusy(how);
    try {
      const { undo } = await window.agentBoard.boards.delete(params);
      onClose();
      toasts.show({
        id: deleteToastId(board.id),
        tone: 'success',
        message: how === 'move' ? `Moved everything to ${target!.name} and deleted ${board.name}` : `Deleted ${board.name}`,
        ...(undo === null
          ? {}
          : {
              lingerMs: DELETE_UNDO_SHOWN_MS,
              action: {
                label: 'Undo',
                onClick: () =>
                  void window.agentBoard.boards.undoDelete(undo).then(
                    (back) => toasts.show({ id: deleteToastId(board.id), tone: 'success', message: `Put back ${back.name}` }),
                    (error: unknown) => toasts.show({ id: deleteToastId(board.id), tone: 'error', message: `Could not put it back: ${errorMessage(error)}` }),
                  ),
              },
            }),
      });
    } catch (error) {
      setProblem(`Could not delete the board: ${errorMessage(error)}`);
      setBusy(undefined);
    }
  };

  const sentence = asks ? deleteLiveSentence(contents) : undefined;
  return (
    <Dialog
      title={
        <span className="delete-board-title">
          <Trash2 aria-hidden />
          Delete {board.name}?
        </span>
      }
      aria-label="Delete board"
      role="alertdialog"
      inline={inline}
      wide={asks}
      data-testid="delete-board"
      onClose={onClose}
      footerStart={
        asks ? (
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        ) : undefined
      }
      footer={
        asks ? (
          <>
            <Button
              variant="danger"
              tooltip="Closes them as Close does, keeping their worktrees and branches"
              loading={busy === 'close'}
              disabled={busy !== undefined}
              onClick={() => void run('close')}
            >
              Close them and delete
            </Button>
            <Button
              variant="primary"
              className="delete-board-move"
              icon={<SquareArrowRight />}
              tooltip={target === undefined ? undefined : `Moves everything to ${target.name}, then deletes ${board.name}`}
              loading={busy === 'move'}
              disabled={busy !== undefined || target === undefined}
              onClick={() => void run('move')}
            >
              <span className="delete-board-move-label">Move them to {target?.name}</span>
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy === 'delete'} disabled={busy !== undefined} onClick={() => void run('delete')}>
              Delete board
            </Button>
          </>
        )
      }
    >
      <p className="delete-board-line" data-testid="delete-board-contents">
        {sentence === undefined ? (
          deletePlainSentence(contents)
        ) : (
          <>
            {sentence.before}
            <strong className="delete-board-count">{sentence.strong}</strong>
            {sentence.rest}
          </>
        )}
      </p>
      {asks && target !== undefined && (
        <Field label="Move everything to">
          <Select value={target.id} icon={<BoardDot board={target} />} onChange={(event) => setTo(event.target.value)} data-testid="delete-board-to">
            {others.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
    </Dialog>
  );
}
