// What a session window's tabs drag as, and what a drag means to the window it is dropped on (slice 4
// across windows). Pure.
import type { WindowOwner } from '@agent-board/daemon/protocol';
import { isLooseSurface, OWN_SURFACE, surfaceKey, type Placement, type Surface } from '@agent-board/daemon/window-layout';
import type { SurfaceMove } from '../../../preload/api';
import { sameOwner, type TabDrag } from './shell-moves';
import { agentOfSurface, rowTabSurface } from './dropped-layout';
import { isOwn, ownHalf } from './own-halves';
import type { SessionView } from './session-view';

/**
 * What a window's tab drags as: a shell tab as its shell, which can leave the window for another or the board; a shell
 * tile's own tab while it has no other, where the board can move it, as the tile; anything else as its surface, which
 * moves among the window's panes, and a pull request, web or session tab to another window too.
 */
export function surfaceDrag(surface: Surface, owner: WindowOwner, options: { alone: boolean; canMove: boolean }): TabDrag {
  if (surface.kind === 'shell' && owner.kind !== 'tabs') return { kind: 'tab', shellId: surface.shellId, from: owner };
  if (surface.kind === 'own' && owner.kind === 'shell' && options.alone && options.canMove) return { kind: 'tab', shellId: owner.id, from: owner };
  return { kind: 'surface', surface, from: owner };
}

/** What a simulator's tab in the window of the agent `sessionId` drags as. */
export const simulatorDrag = (udid: string, sessionId: string): TabDrag => ({ kind: 'surface', surface: { kind: 'simulator', udid }, from: { kind: 'agent', id: sessionId } });

/** Whether `drag` is a simulator's tab: it goes on the board or to a side of its own window, and joins no other's tabs. */
export const isSimulatorDrag = (drag: TabDrag | undefined): boolean => drag?.kind === 'surface' && drag.surface.kind === 'simulator';

/** The whiteboard whose tab `drag` is, from a huddle's row of tabs or a side of its body. */
export const whiteboardOfDrag = (drag: TabDrag): string | undefined => (drag.kind === 'surface' && drag.surface.kind === 'whiteboard' ? drag.surface.id : undefined);

/**
 * The simulator a tab let go on the board puts there, and the agent whose tab it was. Let go over a tile too, as its
 * place is beside its huddle wherever that was; `overWindow`, over the pop-up or a window, the drag is given up.
 */
export function simulatorDrop(drag: TabDrag, overWindow: boolean): { udid: string; sessionId: string } | undefined {
  if (overWindow || drag.kind !== 'surface' || drag.surface.kind !== 'simulator' || drag.from.kind !== 'agent') return undefined;
  return { udid: drag.surface.udid, sessionId: drag.from.id };
}

/**
 * The surface a drag from `owner`'s own window moves among its panes, if it is one of its tabs: `surfaceOf` finds it by
 * key. Two are none of them yet: a word of the header's switch (`viewDrag`), the half that makes its view a tab, and one
 * of the views in the row over the panes (`rowViews`, their surfaces' keys).
 */
export function draggedWithin(drag: TabDrag, owner: WindowOwner, surfaceOf: (key: string) => Surface | undefined, rowViews: readonly string[] = []): Surface | undefined {
  if (!sameOwner(drag.from, owner)) return undefined;
  if (drag.kind === 'surface') return surfaceOf(surfaceKey(drag.surface)) ?? (drag.surface.kind === 'own-view' || rowViews.includes(surfaceKey(drag.surface)) ? drag.surface : undefined);
  if (drag.kind === 'tab') return surfaceOf(drag.shellId === owner.id ? OWN_SURFACE : surfaceKey({ kind: 'shell', shellId: drag.shellId }));
  return undefined;
}

/** What an agent's tab in a row of tabs drags as: its window's own tab, so it leaves the app as its window does. */
export const rowAgentDrag = (sessionId: string): TabDrag => ({ kind: 'surface', surface: { kind: 'own' }, from: { kind: 'agent', id: sessionId } });

/** What Chat or Terminal in the header of an agent's view drags as: that view of it, for a side of its own. */
export const viewDrag = (sessionId: string, view: SessionView): TabDrag => ({ kind: 'surface', surface: ownHalf(view), from: { kind: 'agent', id: sessionId } });

/** What a view's tab in the row over the panes of the agent `sessionId` drags as; `id` as `rowTabOf` names it. */
export const rowViewDrag = (sessionId: string, id: string): TabDrag => ({ kind: 'surface', surface: rowTabSurface(id), from: { kind: 'agent', id: sessionId }, row: true });

/** The agent whose tab a drag carries: its own or a half of it, from a row or its window, or its tab in another agent's panes. */
export function agentOfDrag(drag: TabDrag): string | undefined {
  if (drag.kind !== 'surface') return undefined;
  if (isOwn(drag.surface)) return drag.from.kind === 'agent' ? drag.from.id : undefined;
  return agentOfSurface(drag.surface);
}

/**
 * The session a drag opens in the panes of `owner`'s window: an agent of the row of tabs over them (`rowAgents`),
 * dragged as `rowAgentDrag`, that no pane has yet (`shows`). Never the window's own.
 */
export function draggedIn(drag: TabDrag, owner: WindowOwner, rowAgents: readonly string[], shows: (key: string) => boolean): Surface | undefined {
  if (drag.kind !== 'surface' || drag.surface.kind !== 'own' || drag.from.kind !== 'agent' || sameOwner(drag.from, owner) || !rowAgents.includes(drag.from.id)) return undefined;
  const surface: Surface = { kind: 'session', target: { kind: 'agent', id: drag.from.id } };
  return shows(surfaceKey(surface)) ? undefined : surface;
}

/**
 * The move a tab from another window makes, dropped in `to`'s at `placement`: a pull request, web page or session
 * moves there, unless the window already `shows` it, or it is the session whose window it is. Undefined for anything
 * else: a window's own tab stays in it, a view of the row over an agent's panes with that agent, a simulator's is its
 * huddle's alone, and shells move by `dropMove`.
 */
export function surfaceMoveInto(drag: TabDrag, to: WindowOwner, shows: (key: string) => boolean, placement?: Placement): SurfaceMove | undefined {
  if (drag.kind !== 'surface' || drag.row === true || sameOwner(drag.from, to)) return undefined;
  const { surface } = drag;
  if (!isLooseSurface(surface) || isSimulatorDrag(drag)) return undefined;
  if (surface.kind === 'session' && sameOwner(surface.target, to)) return undefined;
  if (shows(surfaceKey(surface))) return undefined;
  return { kind: 'surface', surface, from: drag.from, to: { owner: to, ...(placement === undefined ? {} : { placement }) } };
}

/**
 * What a tab that is only a place in a window does dropped on the board (slice 4): onto a tile or a window,
 * of `onto`, it joins that window as `surfaceMoveInto` says; on bare board, a session leaves its window (it is a tile
 * already), and a window's own tab, dragged from its pop-out (`popped`), pops it back in. A pull request or web page
 * has no tile to be, and stays. Shells move by `dropMove`.
 */
export function boardDrop(drag: TabDrag, onto: WindowOwner | undefined, popped: boolean): { kind: 'move'; move: SurfaceMove } | { kind: 'popIn'; owner: WindowOwner } | undefined {
  if (drag.kind !== 'surface') return undefined;
  if (onto !== undefined) {
    // The board can't see the window's tabs: one it already shows, the daemon refuses.
    const move = surfaceMoveInto(drag, onto, () => false);
    return move === undefined ? undefined : { kind: 'move', move };
  }
  if (drag.surface.kind === 'session') return { kind: 'move', move: { kind: 'surface', surface: drag.surface, from: drag.from, to: null } };
  if (isOwn(drag.surface) && popped) return { kind: 'popIn', owner: drag.from };
  return undefined;
}

/**
 * Whether a tab let go on the board dimmed behind a pop-up becomes a tile there: a shell's and a simulator's do, and a
 * whiteboard's its frame; any other goes back to the pop-up. `boardHidden`: a huddle's own board or a flow board is
 * what is behind it, which takes no whiteboard.
 */
export const becomesTile = (drag: TabDrag, boardHidden = false): boolean =>
  drag.kind !== 'surface' || isSimulatorDrag(drag) || (!boardHidden && whiteboardOfDrag(drag) !== undefined);

/**
 * Whether a tab let go on the board goes back where it was: over the board dimmed behind the pop-up it was dragged from
 * (`dimmed`), unless it becomes a tile or came from a window of its own (`popped`); or an agent's over another's
 * expanded tile (`agentTile`), which draws its own agent alone.
 */
export const goesBack = (drag: TabDrag, over: { agentTile: boolean; dimmed: boolean; popped: boolean }): boolean =>
  (over.agentTile && agentOfDrag(drag) !== undefined) || (over.dimmed && !over.popped && !becomesTile(drag));

/** Whether a pane of a split let go in the middle of the pane showing it (`shown`, its sessions) gives the drag up. */
export function givesUp(drag: TabDrag, placement: Placement, shown: readonly string[]): boolean {
  return drag.kind === 'pane' && !('edge' in placement) && shown.includes(drag.sessionId);
}
