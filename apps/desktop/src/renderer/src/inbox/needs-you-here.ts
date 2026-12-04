import { useMemo } from 'react';
import type { Agent, Board, Zone } from '@agent-board/daemon/protocol';
import { needsYouAcrossBoards, type NeedsYouAcrossBoards } from '../../../shared/needs-you-boards';
import { useNeedsYouShows } from '../needs-you-setting';

/** Who needs you, board by board (`needsYouAcrossBoards`), with the board shown's name. */
export interface NeedsYouHere extends NeedsYouAcrossBoards {
  /** The board shown's name, for the inbox's heading, when there are other boards to tell it from. */
  boardName?: string;
}

/** `NeedsYouHere` for `board` among `boards`, over every board's `agents` and `zones`. */
export function useNeedsYouHere(agents: readonly Agent[], zones: readonly Zone[], board: Board | undefined, boards: readonly Board[]): NeedsYouHere {
  const shows = useNeedsYouShows();
  return useMemo(
    () => ({
      ...needsYouAcrossBoards(boards, agents, shows, board?.id, zones),
      ...(board !== undefined && boards.length > 1 ? { boardName: board.name } : {}),
    }),
    [agents, zones, board, boards, shows],
  );
}
