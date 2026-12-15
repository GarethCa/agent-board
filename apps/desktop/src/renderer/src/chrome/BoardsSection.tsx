import { useState, type DragEvent } from 'react';
import { MAX_BOARD_NAME, type Board } from '@agent-board/daemon/protocol';
import { BellOff, Check, GripVertical, LayoutGrid, Layers, Pause, Plus, Workflow } from 'lucide-react';
import { keyText } from '../keys/registry';
import { MoreMenu } from '../board/MoreMenu';
import { Badge, Button, EditableName, EmptyState, Kbd, Tag, useRenaming } from '../ui';
import { boardEntries } from './board-entries';
import { BoardDot } from './BoardDot';
import { boardsMatching, movedOrder } from './boards-menu';
import { heldLine, type FlowBoardSummary, type HeldTally } from '../flowboard/flow-board-data';

/** The drag's type: a board row moved within the list, and nothing dropped from outside it. */
const BOARD_DRAG = 'application/x-agent-board-board';

export interface BoardsSectionProps {
  /** The boards, in the user's order. */
  boards: readonly Board[];
  /** The board shown. */
  current: Board | undefined;
  /** The board menu's search: only the boards it finds are listed, and while it holds anything the rows can't be dragged. */
  search: string;
  /** How many agents need you on each board, by id. */
  counts: ReadonlyMap<string, number>;
  /** Each flow board's flows and what waits at its Your OK, by id. */
  flowBoards?: ReadonlyMap<string, FlowBoardSummary>;
  /** Shows the board; the menu closes. */
  onOpen(board: Board): void;
  onRename(board: Board, name: string): Promise<unknown>;
  onMute(board: Board, muted: boolean): void;
  /** Asks to pause a board, or resumes a paused one; the menu closes. */
  onPause(board: Board): void;
  /** Puts the boards in this order of their ids. */
  onReorder(ids: string[]): void;
  /** Opens a board's settings sheet. */
  onSettings(board: Board): void;
  /** Asks to delete a board; the menu closes. */
  onDelete(board: Board): void;
  /** Makes a board and opens it. */
  onNew(): void;
  /** Makes a flow board and opens it. */
  onNewFlow(): void;
  /** Opens the Boards home, with every board; the menu closes. */
  onAllBoards(): void;
}

/**
 * The board menu's first section: a row per board the search finds (its mark, its name and how many agents need you on
 * it, a tick on the board shown), each with a ⋯ menu and dragged to reorder when there is no search, then New board…, New
 * flow board… and All boards…. A flow board's row says so, and how many items wait at its Your OK.
 */
/** Nothing at Your OK: a board that isn't a flow board, or one not read yet. */
const NONE_HELD: HeldTally = { count: 0, more: false };

export function BoardsSection({ boards, current, search, counts, flowBoards, onOpen, onRename, onMute, onPause, onReorder, onSettings, onDelete, onNew, onNewFlow, onAllBoards }: BoardsSectionProps) {
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const ids = boards.map((board) => board.id);
  const shown = boardsMatching(boards, search);
  const reorderable = search.trim() === '';
  const drop = (target: string) => {
    const order = dragging === undefined ? undefined : movedOrder(ids, dragging, target);
    setDragging(undefined);
    setOver(undefined);
    if (order !== undefined) onReorder(order);
  };
  return (
    <section className="board-menu-boards" aria-label="Boards" data-testid="board-menu-boards">
      <div className="board-menu-boards-head">
        <Layers className="board-menu-boards-icon" aria-hidden />
        <span className="ui-section-label">Boards</span>
        <button type="button" className="board-menu-all-boards" title="Every board, as a card" onClick={onAllBoards}>
          All boards <Kbd>{keyText('move.allBoards')}</Kbd>
        </button>
      </div>
      {shown.length === 0 && <EmptyState framed={false} title="No boards match" />}
      <ul className="board-menu-list" onDragLeave={(event) => event.currentTarget.contains(event.relatedTarget as Node | null) || setOver(undefined)}>
        {shown.map((board) => (
          <BoardRow
            key={board.id}
            board={board}
            index={ids.indexOf(board.id)}
            reorderable={reorderable}
            current={board.id === current?.id}
            count={counts.get(board.id) ?? 0}
            held={flowBoards?.get(board.id)?.held ?? NONE_HELD}
            dragging={dragging === board.id}
            over={over === board.id && dragging !== board.id}
            onOpen={() => onOpen(board)}
            onRename={(name) => onRename(board, name)}
            onMute={() => onMute(board, !board.muted)}
            onPause={() => onPause(board)}
            onSettings={() => onSettings(board)}
            only={boards.length === 1}
            onDelete={() => onDelete(board)}
            onDragStart={(event) => {
              event.dataTransfer.setData(BOARD_DRAG, board.id);
              event.dataTransfer.effectAllowed = 'move';
              setDragging(board.id);
            }}
            onDragOver={(event) => {
              if (dragging === undefined || !event.dataTransfer.types.includes(BOARD_DRAG)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setOver(board.id);
            }}
            onDrop={(event) => {
              event.preventDefault();
              drop(board.id);
            }}
            onDragEnd={() => {
              setDragging(undefined);
              setOver(undefined);
            }}
          />
        ))}
      </ul>
      <div className="board-menu-actions">
        <Button size="sm" variant="ghost" icon={<Plus />} onClick={onNew}>
          New board…
        </Button>
        <Button size="sm" variant="ghost" icon={<Workflow />} onClick={onNewFlow} data-testid="new-flow-board">
          New flow board…
        </Button>
        <Button size="sm" variant="ghost" icon={<LayoutGrid />} onClick={onAllBoards}>
          All boards…
        </Button>
      </div>
    </section>
  );
}

interface BoardRowProps {
  board: Board;
  index: number;
  current: boolean;
  count: number;
  /** For a flow board: how many items wait at its Your OK. */
  held: HeldTally;
  dragging: boolean;
  /** Whether the row can be dragged to reorder: not while a search filters the list. */
  reorderable: boolean;
  /** A row dragged over this one, which a drop puts here. */
  over: boolean;
  onOpen(): void;
  onRename(name: string): Promise<unknown>;
  onMute(): void;
  onPause(): void;
  onSettings(): void;
  /** Whether it is the only board, which can't be deleted. */
  only: boolean;
  onDelete(): void;
  onDragStart(event: DragEvent<HTMLLIElement>): void;
  onDragOver(event: DragEvent<HTMLLIElement>): void;
  onDrop(event: DragEvent<HTMLLIElement>): void;
  onDragEnd(): void;
}

function BoardRow({ board, index, current, count, held, dragging, reorderable, over, onOpen, onRename, onMute, onPause, onSettings, only, onDelete, ...drag }: BoardRowProps) {
  const renaming = useRenaming(board.name, onRename);
  const entries = boardEntries(board, only, { rename: renaming.startSoon, mute: onMute, pause: onPause, settings: onSettings, delete: onDelete });
  const paused = board.pausedAt !== null;
  const name = <EditableName value={board.name} renaming={renaming} label="Board name" maxLength={MAX_BOARD_NAME} className="board-menu-board-name" />;
  return (
    <li
      className="board-menu-board-row"
      data-testid="board-row"
      data-id={board.id}
      data-current={current || undefined}
      data-muted={board.muted || undefined}
      data-paused={paused || undefined}
      data-dragging={dragging || undefined}
      data-over={over || undefined}
      draggable={reorderable && !renaming.editing}
      {...drag}
    >
      {reorderable && <GripVertical className="board-menu-grip" aria-hidden />}
      {renaming.editing ? (
        <div className="ui-row board-menu-board-open">
          <BoardDot board={board} />
          {name}
        </div>
      ) : (
        <button
          type="button"
          className="ui-row board-menu-board-open"
          aria-current={current ? 'page' : undefined}
          title={index < 9 ? `Show this board  ${keyText('move.board').replace('1–9', String(index + 1))}` : 'Show this board'}
          onClick={onOpen}
        >
          <BoardDot board={board} />
          <span className="ui-row-name">{name}</span>
          <span className="ui-row-end">
            {board.kind === 'flow' && (
              <>
                {held.count > 0 && <span className="board-menu-held">{heldLine(held)}</span>}
                <Tag className="board-menu-flow">Flow board</Tag>
              </>
            )}
            {paused ? (
              <Tag className="board-menu-paused">
                <Pause aria-hidden /> Paused
              </Tag>
            ) : (
              <>
                {board.muted && <BellOff className="board-menu-muted" aria-label="Muted" />}
                {count > 0 && (
                  <Badge tone={board.muted ? 'neutral' : 'attention'} aria-label={`${count} need${count === 1 ? 's' : ''} you`}>
                    {count}
                  </Badge>
                )}
              </>
            )}
            {current && <Check className="board-menu-tick" aria-label="Shown" />}
          </span>
        </button>
      )}
      <MoreMenu entries={entries} size="xs" aria-label={`More for ${board.name}`} className="board-menu-board-more" />
    </li>
  );
}
