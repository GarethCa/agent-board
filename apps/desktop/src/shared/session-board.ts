import type { Zone } from '@agent-board/daemon/protocol';

/**
 * The board rule, for the canvas, the lists and the Needs-you counts alike: a thing in a zone is on its zone's board
 * (`zoneBoard`), whatever its own board says; a loose one is on its own (`own`); one with neither is on `shown`, as it
 * shows on every board.
 */
export function boardOf(zoneBoard: string | undefined, own: string | null | undefined, shown: string): string {
  return zoneBoard ?? own ?? shown;
}

/**
 * The board a session (an agent or a shell) is on, by `boardOf`, its zone's board read from `zones`: the one helper for
 * the board lists, ⌘K, the Needs-you counts and anything else that asks which board a session is on.
 */
export function sessionBoard(session: { zoneId: string | null; boardId?: string | null }, zones: readonly Pick<Zone, 'id' | 'boardId'>[], shown: string): string {
  const zoneBoard = session.zoneId === null ? undefined : zones.find((zone) => zone.id === session.zoneId)?.boardId;
  return boardOf(zoneBoard, session.boardId, shown);
}
