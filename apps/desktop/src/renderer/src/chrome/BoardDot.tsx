import type { CSSProperties } from 'react';
import type { Board } from '@agent-board/daemon/protocol';
import { takesDarkInk } from '../../../shared/colour';

/** A board's mark: its colour, with its icon or, with none, its name's first letter. */
export function BoardDot({ board, className }: { board: Pick<Board, 'name' | 'icon' | 'color'>; className?: string }) {
  return (
    <span
      className={className === undefined ? 'board-dot' : `board-dot ${className}`}
      data-ink={takesDarkInk(board.color) ? 'dark' : undefined}
      style={{ '--board-color': board.color } as CSSProperties}
      aria-hidden
    >
      {board.icon ?? ([...board.name.trim()][0] ?? '').toUpperCase()}
    </span>
  );
}
