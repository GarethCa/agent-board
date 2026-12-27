import { useEffect, useState } from 'react';
import type { Board } from '@agent-board/daemon/protocol';
import { Button, Hint, Readout } from '../ui';

type OnError = (action: string) => (error: unknown) => void;

/** The flow boards, each with a button that shows it: what Settings › Intake offers, as flows are edited on a board. */
export function FlowBoardList({ boards, onOpen }: { boards: readonly Board[]; onOpen(id: string): void }) {
  const flows = boards.filter((board) => board.kind === 'flow');
  if (flows.length === 0) return <Hint>No flow board yet. Make one with New flow board on the Boards home.</Hint>;
  return (
    <>
      {flows.map((board) => (
        <Readout
          key={board.id}
          label={board.name}
          end={
            <Button size="sm" aria-label={`Open ${board.name}`} onClick={() => onOpen(board.id)}>
              Open
            </Button>
          }
        >
          Flow board
        </Readout>
      ))}
    </>
  );
}

/** Settings › Intake › Flow boards: opening one shows it in the board's window, which comes to the front, and closes this one. */
export function FlowBoardsSetting({ onError }: { onError: OnError }) {
  const [boards, setBoards] = useState<readonly Board[]>();
  useEffect(() => {
    window.agentBoard.boards.list().then(setBoards, onError('list the boards'));
    return window.agentBoard.boards.onChanged((change) => setBoards(change.boards));
  }, [onError]);

  const open = (id: string) => {
    window.agentBoard.boards
      .open(id)
      // Recording it shows nothing by itself: the board's window may be closed, minimised or hidden.
      .then(() => window.agentBoard.windows.requestBoard({ kind: 'board' }))
      .then(() => window.close(), onError('open the flow board'));
  };

  return (
    <>
      <Hint>A flow board decides what happens to work as it arrives. Its flows are made and changed on the board itself.</Hint>
      {boards !== undefined && <FlowBoardList boards={boards} onOpen={open} />}
    </>
  );
}
