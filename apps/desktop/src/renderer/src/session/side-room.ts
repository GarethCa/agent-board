// How many sides an agent's screen may have, and how small one may be made: up to four, each with room to read. Asked
// only as a new side would be made, so a split kept from a bigger window, or a smaller text size, is drawn as it was left.
// A shell's window has a limit of its own (`split-room.ts`). Pure, so it is unit-tested; `side-measure.ts` measures.
import { placeSurface, windowPanes, type Edge, type Placement, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { paneGeometry, type Direction, type Rect } from './pane-geometry';

const MOST_SIDES = 4;
const SIDE_COLS = 40;
const SIDE_ROWS = 10;

/** Why no side can be made, as the app says it. */
export const NO_ROOM = {
  sides: 'Four sides is the most.',
  columns: `No room: a side needs ${SIDE_COLS} columns.`,
  lines: `No room: a side needs ${SIDE_ROWS} lines.`,
} as const;

export type NoRoom = (typeof NO_ROOM)[keyof typeof NO_ROOM];

/** Why a key for the sides does nothing, where it isn't for want of room. */
export const NO_SPLIT = 'No split: this is the only tab here.';
export const ONE_SIDE = 'There is only one side here.';

/** An agent's screen, in px: the part its sides share, a terminal's cell, and what a side spends on other than text. */
export interface ScreenRoom {
  width: number;
  height: number;
  cell: { width: number; height: number };
  /** A side's padding and scrollbar across, and its row of tabs and padding down. */
  inset: { width: number; height: number };
}

/** Rounding slack, so a side left as it was isn't taken for one cut. */
const EPSILON = 1e-6;

/** Whether a side is new, or has been cut to make room for one. */
const cut = (was: Rect | undefined, { width, height }: Rect) => was === undefined || width < was.width - EPSILON || height < was.height - EPSILON;

/**
 * Why `before` can't become `after`, or undefined when it can: a change that makes no side always can. Sides not drawn
 * (`drawnOf` leaves them out) count towards the four; only the sides made or cut are measured, by the same cell whatever
 * they show. A `room` that can't be measured (nothing drawn yet) is only counted.
 */
export function noRoomForSide(before: WindowLayout, after: WindowLayout, drawnOf: (layout: WindowLayout) => WindowLayout, room: ScreenRoom | undefined): NoRoom | undefined {
  const had = windowPanes(before).map((pane) => pane.id);
  const has = windowPanes(after).map((pane) => pane.id);
  if (has.every((id) => had.includes(id))) return undefined;
  if (has.length > MOST_SIDES && has.length > had.length) return NO_ROOM.sides;
  if (room === undefined) return undefined;
  const was = new Map(paneGeometry(drawnOf(before), (pane) => pane.id).panes.map((pane) => [pane.id, pane.rect]));
  const changed = paneGeometry(drawnOf(after), (pane) => pane.id).panes.filter((pane) => cut(was.get(pane.id), pane.rect));
  const { cell, inset } = room;
  if (changed.some(({ rect }) => rect.width * room.width - inset.width < SIDE_COLS * cell.width)) return NO_ROOM.columns;
  if (changed.some(({ rect }) => rect.height * room.height - inset.height < SIDE_ROWS * cell.height)) return NO_ROOM.lines;
  return undefined;
}

/**
 * `layout` with a shell made for a side of its own at `placement`. Asked again as it lands, since the layout may have
 * moved on while it was made (a second split, pressed at once): with no room by then, `why`, and it is a tab in that side.
 */
export function placeMade(layout: WindowLayout, surface: Surface, placement: Placement, newId: () => string, noRoom: (after: WindowLayout) => NoRoom | undefined): { layout: WindowLayout; why: NoRoom | undefined } {
  const asked = placeSurface(layout, surface, placement, newId);
  const why = 'edge' in placement ? noRoom(asked) : undefined;
  return { layout: why === undefined ? asked : placeSurface(layout, surface, { pane: placement.pane }, newId), why };
}

/** The edges a tab's menu splits at, in its order. */
export const SIDE_EDGES = ['right', 'left', 'bottom', 'top'] as const satisfies readonly Edge[];

/** The way the key that splits a tab off at each edge points. */
export const WAY_TO = { left: 'left', right: 'right', top: 'up', bottom: 'down' } as const satisfies Record<Edge, Direction>;

/** What a tab's menu offers to do with the sides of an agent's screen. */
export interface SideChoices {
  /**
   * A side of its own for the tab at each edge; `why` not: 'only' for one alone in its side. Its key does the same, unless
   * (`moves`) there is a side that way for the key to move the tab to.
   */
  splits: readonly { edge: Edge; why: NoRoom | 'only' | undefined; moves: boolean; open(): void }[];
  /** On the agent's own tab while it has both: its other view in a side beside. */
  half: { why: NoRoom | undefined; open(): void } | undefined;
  /** With more than one side: makes the tab's bigger, or (`on`) shows them all. */
  bigger: { on: boolean; toggle(): void } | undefined;
  /** Called as the menu closes, which leaves the typing nowhere: the side with the keyboard takes it back. */
  menuClosed(): void;
}
