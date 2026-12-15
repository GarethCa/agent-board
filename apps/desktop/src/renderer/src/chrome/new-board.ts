import { DEFAULT_ZONE_SIZE, MAX_BOARD_NAME, ZONE_COLORS, type Board, type BoardKind, type CreateBoardParams, type NewZoneParams, type Zone } from '@agent-board/daemon/protocol';
import type { AddFolderResult } from '../../../preload/api';
import { iconFits, placeFromFolder, repoName } from './boards-menu';

/** What a new board starts with: nothing but its repo's zone, or a crew prefab's prompt box in that zone. */
export type NewBoardStart = { kind: 'empty' } | { kind: 'prefab'; prefab: string };

/** The New board dialog while it is open. */
export interface NewBoardDraft {
  /** A board, or a flow board: one that holds intake flows only, with no repo, zone or crew. */
  kind: BoardKind;
  name: string;
  /** Whether the user typed the name: until then it follows the repo picked. */
  named: boolean;
  /** Blank for the name's first letter. */
  icon: string;
  color: string;
  /** The folder picked, as the daemon checked it; null for no default repo or folder. */
  place: { path: string; repoRoot: string | null } | null;
  start: NewBoardStart;
}

/** The colour a new board is offered: the first of the palette no board has, else the one fewest boards have. */
export function suggestedColor(boards: readonly Pick<Board, 'color'>[]): string {
  const uses = new Map<string, number>(ZONE_COLORS.map((color) => [color, 0]));
  for (const board of boards) {
    const color = board.color.toLowerCase();
    if (uses.has(color)) uses.set(color, uses.get(color)! + 1);
  }
  let best = ZONE_COLORS[0]!;
  for (const color of ZONE_COLORS) if (uses.get(color)! < uses.get(best)!) best = color;
  return best;
}

/** A fresh draft of a board of `kind`: no name or repo, empty, in the suggested colour. */
export function newBoardDraft(boards: readonly Pick<Board, 'color'>[], kind: BoardKind = 'board'): NewBoardDraft {
  return { kind, name: '', named: false, icon: '', color: suggestedColor(boards), place: null, start: { kind: 'empty' } };
}

/** The draft with a folder picked (or none): the name follows it, unless the user typed one. */
export function withPlace(draft: NewBoardDraft, place: NewBoardDraft['place']): NewBoardDraft {
  if (draft.named) return { ...draft, place };
  return { ...draft, place, name: place === null ? '' : repoName(place.path).slice(0, MAX_BOARD_NAME) };
}

/** The draft with a name typed: a cleared name follows the repo again, its name back in the field. */
export function withName(draft: NewBoardDraft, name: string): NewBoardDraft {
  if (name.trim() === '') return withPlace({ ...draft, named: false }, draft.place);
  return { ...draft, name, named: true };
}

/** Why the draft can't be made yet, or undefined when it can. */
export function draftProblem(draft: NewBoardDraft): string | undefined {
  if (draft.name.trim() === '') return 'Give the board a name.';
  if (!iconFits(draft.icon)) return 'An icon is one emoji or up to four letters.';
  if (draft.start.kind === 'prefab' && draft.start.prefab === '') return 'Pick a crew prefab, or start empty.';
  return undefined;
}

/** What `boards.create` is sent for a draft. */
export function createParams(draft: NewBoardDraft): CreateBoardParams {
  const params: CreateBoardParams = { name: draft.name.trim(), color: draft.color };
  const icon = draft.icon.trim();
  if (icon !== '') params.icon = icon;
  if (draft.kind === 'flow') params.kind = 'flow';
  else if (draft.place !== null) Object.assign(params, placeFromFolder(draft.place));
  return params;
}

/** Where a new board's first zone goes: on the board's origin, where a board with no camera opens. */
export const NEW_BOARD_ZONE_AT = { x: -DEFAULT_ZONE_SIZE.width / 2, y: -DEFAULT_ZONE_SIZE.height / 2 };

/** The calls a new board needs, as `window.agentBoard` has them. */
export interface NewBoardApi {
  boards: { create(params: CreateBoardParams): Promise<Board>; open(id: string): Promise<Board> };
  zones: {
    addFolder(path: string, params: NewZoneParams): Promise<AddFolderResult>;
    addUnbound(params: { name: string } & NewZoneParams): Promise<Zone>;
  };
}

/**
 * A board made, whatever went wrong after: the zone made on it, if any; a problem making that zone; a problem showing
 * it. Once the board is made it stays made, so none of these is a reason to make it again.
 */
export interface MadeBoard {
  board: Board;
  zone?: Zone;
  zoneProblem?: string;
  openProblem?: string;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Makes the board, then its first zone, then shows it. With a repo the zone is the repo's; with none, a crew prefab
 * still gets a zone with no folder, as a crew starts in a zone; empty with no repo, there is none. The zone is made
 * before the switch so the board opens fitted to it. A flow board holds no zone, so it gets none.
 */
export async function makeBoard(api: NewBoardApi, draft: NewBoardDraft): Promise<MadeBoard> {
  const board = await api.boards.create(createParams(draft));
  const made: MadeBoard = { board };
  const at = { ...NEW_BOARD_ZONE_AT, boardId: board.id };
  try {
    if (draft.kind === 'flow') {
      // Nothing to make: its flows are made on it.
    } else if (draft.place !== null) {
      const added = await api.zones.addFolder(draft.place.path, at);
      if (added.status === 'added') made.zone = added.zone;
      else made.zoneProblem = added.message;
    } else if (draft.start.kind === 'prefab') made.zone = await api.zones.addUnbound({ ...at, name: board.name });
  } catch (error) {
    made.zoneProblem = messageOf(error);
  }
  try {
    await api.boards.open(board.id);
  } catch (error) {
    made.openProblem = messageOf(error);
  }
  return made;
}

/** What follows a board made: the errors to show, and the crew prefab whose prompt box opens once the board is shown. */
export interface AfterMade {
  problems: string[];
  crew?: { prefab: string; zone: Zone | undefined; boardId: string };
}

export function afterMade({ board, zone, zoneProblem, openProblem }: MadeBoard, start: NewBoardStart): AfterMade {
  const problems: string[] = [];
  if (zoneProblem !== undefined) problems.push(`Made ${board.name}, but not its first zone: ${zoneProblem}`);
  if (openProblem !== undefined) problems.push(`Made ${board.name}, but could not show it: ${openProblem}`);
  // Not shown, the board has no prompt box to open on.
  if (start.kind !== 'prefab' || openProblem !== undefined) return { problems };
  return { problems, crew: { prefab: start.prefab, zone, boardId: board.id } };
}
