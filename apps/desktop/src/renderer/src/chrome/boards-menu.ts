import { MAX_BOARD_ICON, type Board, type UpdateBoardParams } from '@agent-board/daemon/protocol';
import { chordPressed, type KeyPress } from '../keys/registry';

/** The boards in the user's order, as the board menu lists them and ⌘1–9 count them. */
export function boardsInOrder(boards: readonly Board[]): Board[] {
  return [...boards].sort((a, b) => a.position - b.position);
}

/**
 * The boards a board-menu search finds, in the order given: those whose name, or whose repo's name as its chip shows it,
 * holds the search, case ignored. A blank search finds every board.
 */
export function boardsMatching(boards: readonly Board[], search: string): Board[] {
  const wanted = search.trim().toLowerCase();
  if (wanted === '') return [...boards];
  return boards.filter((board) => board.name.toLowerCase().includes(wanted) || (board.defaultRepo !== null && repoName(board.defaultRepo).toLowerCase().includes(wanted)));
}

/**
 * The boards' ids with `dragged` moved to where `target` is, every board named once as reordering asks; undefined when
 * the drop changes nothing.
 */
export function movedOrder(ids: readonly string[], dragged: string, target: string): string[] | undefined {
  const from = ids.indexOf(dragged);
  const to = ids.indexOf(target);
  if (from === -1 || to === -1 || from === to) return undefined;
  const order = ids.filter((id) => id !== dragged);
  order.splice(to, 0, dragged);
  return order;
}

/** The board ⌘1–9 (Ctrl elsewhere) presses, the nth in the user's order; undefined for any other press or past the last. */
export function boardDigit(boards: readonly Board[], event: KeyPress, isMac?: boolean): Board | undefined {
  for (let digit = 1; digit <= 9; digit += 1) {
    if (chordPressed({ mod: 'command', code: `Digit${digit}` }, event, isMac)) return boardsInOrder(boards)[digit - 1];
  }
  return undefined;
}

/**
 * A board's default repo and folder from a folder picked: the repo it is in and its path inside it, or the folder
 * itself when it is in no repo. The folder is split from the repo at a `/`, or a `\` on Windows.
 */
export function placeFromFolder(folder: { path: string; repoRoot: string | null }): Required<Pick<UpdateBoardParams, 'defaultRepo' | 'defaultFolder'>> {
  const root = folder.repoRoot;
  if (root === null || !(folder.path.startsWith(`${root}/`) || folder.path.startsWith(`${root}\\`))) return { defaultRepo: root ?? folder.path, defaultFolder: null };
  return { defaultRepo: root, defaultFolder: folder.path.slice(root.length + 1) };
}

/** Whether a board icon as typed is short enough for the daemon, which counts characters, not UTF-16 units. */
export function iconFits(icon: string): boolean {
  return [...icon.trim()].length <= MAX_BOARD_ICON;
}

/** What a board's settings sheet holds while it is open: its icon as typed, blank for none. */
export interface BoardDraft {
  name: string;
  icon: string;
  color: string;
  defaultRepo: string | null;
  defaultFolder: string | null;
}

/** The update a settings sheet's Save sends: only what differs from the board, or undefined when nothing does. */
export function settingsChanges(board: Board, draft: BoardDraft): UpdateBoardParams | undefined {
  const changes: UpdateBoardParams = { id: board.id };
  const name = draft.name.trim();
  if (name !== '' && name !== board.name) changes.name = name;
  const icon = draft.icon.trim() || null;
  if (icon !== board.icon) changes.icon = icon;
  if (draft.color !== board.color) changes.color = draft.color;
  if (draft.defaultRepo !== board.defaultRepo) changes.defaultRepo = draft.defaultRepo;
  if (draft.defaultFolder !== board.defaultFolder) changes.defaultFolder = draft.defaultFolder;
  return Object.keys(changes).length === 1 ? undefined : changes;
}

/** The last part of a repo's path or URL: its name, as the board's chip shows it. */
export function repoName(repo: string): string {
  return repo.replace(/[/\\]+$/, '').split(/[/\\:]/).pop()?.replace(/\.git$/, '') ?? repo;
}
