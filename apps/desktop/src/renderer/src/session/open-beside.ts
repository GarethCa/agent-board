// Opening a tab beside the focused pane (⌘↵ in ⌘K): in a pane of its own on the right, or below where there is no room
// for two side by side, the divider between them where what each side shows wants it. Pure, so it is unit-tested.
import { setSplitRatio } from '@agent-board/daemon/pane-layout';
import { OWN_SURFACE, paneOfSurface, placeSurface, selectSurface, surfaceKey, windowPanes, type Surface, type WindowLayout, type WindowPane } from '@agent-board/daemon/window-layout';
import { isOwn } from './own-halves';
import { besideEdge, restingRatio, type PaneSide } from './split-room';
import type { TabRequest } from './tab-request';

/** Whether a surface is a terminal, sized in columns (a session or a shell), or a page that takes the room left. */
export function sideOf(surface: Surface): PaneSide {
  return isOwn(surface) || surface.kind === 'shell' || surface.kind === 'session' ? 'terminal' : 'page';
}

/** Where a tab opened beside a pane goes: to its right, or below it in a narrow window. */
export type BesideEdge = 'right' | 'bottom';

/**
 * How a pane `width` px wide (0 where it isn't drawn) is split for `surface` to go beside it: the edge it goes to, always
 * the right for a simulator, and where the divider rests between what the two sides show.
 */
export function splitBeside(surface: Surface, width: number, fontSize: number): { edge: BesideEdge; ratioOf: (first: Surface, second: Surface) => number } {
  const edge = width === 0 ? 'right' : besideEdge(width, fontSize, surface.kind === 'simulator');
  const ratioOf = (first: Surface, second: Surface) => (width === 0 || edge === 'bottom' ? 0.5 : restingRatio({ width, fontSize, first: sideOf(first), second: sideOf(second) }));
  return { edge, ratioOf };
}

/**
 * The layout with `surface` shown in a new pane at the `edge` of pane `paneId` (moved there if it is in that pane), the split
 * between them at `ratioOf` what the pane then shows and the surface. A surface already in another pane is only shown
 * there, and a pane's only tab stays in it, shown: it is beside something already, or has nothing to be beside. With no
 * room beside the pane (`'tab'`), it is shown among the pane's own tabs.
 */
export function placeBeside(
  layout: WindowLayout,
  surface: Surface,
  paneId: string,
  newId: () => string,
  ratioOf: (first: Surface, second: Surface) => number,
  edge: BesideEdge | 'tab' = 'right',
): WindowLayout {
  const key = surfaceKey(surface);
  const from = paneOfSurface(layout, key);
  if (edge === 'tab') return selectSurface(from === undefined ? placeSurface(layout, surface, { pane: paneId }, newId) : layout, key);
  if (from !== undefined && (from.id !== paneId || from.tabs.length === 1)) return selectSurface(layout, key);
  // `placeSurface` names the new pane, then its split.
  const named: string[] = [];
  const placed = placeSurface(layout, surface, { pane: paneId, edge }, () => {
    const id = newId();
    named.push(id);
    return id;
  });
  const left = windowPanes(placed).find((pane) => pane.id === paneId)!;
  return selectSurface(setSplitRatio(placed, named[1]!, ratioOf(showing(left), surface)), key);
}

/**
 * The layout with `anchor` shown, where it is or else in pane `paneId`, and `surface` beside it as `placeBeside` puts
 * it: a review's findings with its pull request on their right. An anchor not shown yet leaves a pane that holds only
 * `surface` to it, and goes to another where there is one: the two are beside each other with no pane more.
 */
export function placeBesideOf(
  layout: WindowLayout,
  anchor: Surface,
  surface: Surface,
  paneId: string,
  newId: () => string,
  ratioOf: (first: Surface, second: Surface) => number,
  edge: BesideEdge | 'tab' = 'right',
): WindowLayout {
  const key = surfaceKey(anchor);
  const alone = paneOfSurface(layout, surfaceKey(surface));
  const pane = alone?.id === paneId && alone.tabs.length === 1 ? (windowPanes(layout).find((each) => each.id !== paneId)?.id ?? paneId) : paneId;
  const shown = selectSurface(paneOfSurface(layout, key) === undefined ? placeSurface(layout, anchor, { pane }, newId) : layout, key);
  return placeBeside(shown, surface, paneOfSurface(shown, key)!.id, newId, ratioOf, edge);
}

/** Where a request is placed: the focused pane, what splits a pane, and whether the window's agent waits on the user. */
interface RequestPlace {
  paneId: string;
  newId: () => string;
  ratioOf: (first: Surface, second: Surface) => number;
  edge?: BesideEdge | 'tab';
  /** Whether the agent waits on the user, so no review opened by itself may cover it. */
  waiting: boolean;
  /** Whether the tab was asked for before the window opened. */
  opening: boolean;
}

/**
 * The layout with the tab a request asks for, and the pane the keyboard goes to, undefined to leave it where it is.
 * While the agent waits, what the app opens by itself goes behind what is shown. The agent's own tab and a shell's are
 * only ever shown where they are.
 */
export function placeRequest(layout: WindowLayout, request: TabRequest, place: RequestPlace): { layout: WindowLayout; focused: string | undefined } {
  const { surface, beside, besideOf, unasked, besideUnasked } = request;
  const { paneId, newId, ratioOf, edge, waiting } = place;
  const key = surfaceKey(surface);
  const open = paneOfSurface(layout, key) !== undefined;
  if (waiting && ((unasked === true && surface.kind !== 'own') || besideUnasked === true)) {
    const placed = placeBehind(layout, request, place);
    return { layout: placed, focused: unasked === true ? undefined : paneOfSurface(placed, key)!.id };
  }
  if (!open && (surface.kind === 'own' || surface.kind === 'shell')) return { layout, focused: undefined };
  let placed: WindowLayout;
  if (!beside || surface.kind === 'own') placed = selectSurface(open ? layout : placeSurface(layout, surface, { pane: paneId }, newId), key);
  else if (besideOf === undefined) placed = placeBeside(layout, surface, paneId, newId, ratioOf, edge);
  else placed = placeBesideOf(layout, besideOf, surface, paneId, newId, ratioOf, edge);
  return { layout: placed, focused: paneOfSurface(placed, key)!.id };
}

/**
 * `placeRequest` where a side needs room (`fits`): on the edge it asks for, else on the other, else as a tab of the pane it
 * would have been beside, so what was asked for is always shown. A simulator is never put below: a phone is tall.
 */
export function placeWhereRoom(layout: WindowLayout, request: TabRequest, place: RequestPlace, fits: (after: WindowLayout) => boolean): ReturnType<typeof placeRequest> {
  const asked = placeRequest(layout, request, place);
  if (fits(asked.layout)) return asked;
  if (request.surface.kind !== 'simulator') {
    const other = placeRequest(layout, request, { ...place, edge: place.edge === 'bottom' ? 'right' : 'bottom', ratioOf: () => 0.5 });
    if (fits(other.layout)) return other;
  }
  return placeRequest(layout, request, { ...place, edge: 'tab' });
}

/**
 * The layout with a review the app opens as a tab behind the one shown, and its pull request, if it isn't open yet, in
 * a pane of its own beside it. A tab the user asked for is still shown. As the window opens, one left on a review the
 * app opens again shows the agent's own tab instead, where the review covers it.
 */
function placeBehind(layout: WindowLayout, { surface, besideOf, besideUnasked, unasked }: TabRequest, { paneId, newId, ratioOf, edge, opening }: RequestPlace): WindowLayout {
  const key = surfaceKey(surface);
  const behind = besideOf ?? surface;
  const behindKey = surfaceKey(behind);
  const behindUnasked = besideOf === undefined ? unasked : besideUnasked;
  let next = paneOfSurface(layout, behindKey) === undefined ? placeSurface(layout, behind, { pane: paneId }, newId) : layout;
  const covered = paneOfSurface(next, OWN_SURFACE);
  if (opening && behindUnasked === true && covered?.active === behindKey) next = selectSurface(next, OWN_SURFACE);
  if (paneOfSurface(next, key) === undefined) {
    const pane = paneOfSurface(next, behindKey)!.id;
    next = edge === 'tab' ? placeSurface(next, surface, { pane }, newId) : placeBeside(next, surface, pane, newId, ratioOf, edge);
  }
  return unasked === true ? next : selectSurface(next, key);
}

const showing = (pane: WindowPane): Surface => pane.tabs.find((tab) => surfaceKey(tab) === pane.active) ?? pane.tabs[0]!;

/** What the panes either side of split `splitId`'s divider show, nearest it first; undefined for no such split. */
export function splitSurfaces(layout: WindowLayout, splitId: string): { first: Surface; second: Surface } | undefined {
  if (layout.type === 'pane') return undefined;
  if (layout.id === splitId) return { first: showing(windowPanes(layout.first).at(-1)!), second: showing(windowPanes(layout.second)[0]!) };
  return splitSurfaces(layout.first, splitId) ?? splitSurfaces(layout.second, splitId);
}
