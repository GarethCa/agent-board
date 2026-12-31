// What a tab dropped on an agent's screen does to its panes, and the words its two halves show before it is let go
//. Pure.
import { paneOfSurface, placeSurface, removeSurface, selectSurface, surfaceKey, windowPanes, type Placement, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { joinHalves, layoutTabs, ownShows } from './own-halves';
import { isViewSurface } from './tabs';
import type { SessionView } from './session-view';
import type { TabDrag } from './shell-moves';

/** The tabs each pane has shown, by the pane's id: their keys, the one showing last. */
export type ShownTabs = Readonly<Record<string, readonly string[]>>;

/** `seen` with the tab each pane of `layout` shows now as its last; panes that have gone are forgotten. */
export function noteShown(seen: ShownTabs, layout: WindowLayout): ShownTabs {
  return Object.fromEntries(
    windowPanes(layout).map(({ id, active }) => {
      const before = seen[id] ?? [];
      return [id, before.at(-1) === active ? before : [...before.filter((key) => key !== active), active]];
    }),
  );
}

/** The tab of pane `id` shown last of those it still has (`seen`); undefined when that isn't known. */
function shownBefore(layout: WindowLayout, id: string, seen: ShownTabs): string | undefined {
  const pane = windowPanes(layout).find((each) => each.id === id);
  return pane && seen[id]?.findLast((shown) => pane.tabs.some((tab) => surfaceKey(tab) === shown));
}

/**
 * The layout as it is drawn: without the tabs and sides not drawn here (`popped`, as `rowTabOf` names them), which the
 * saved layout keeps. Those are the agents in windows of their own, until these close, in an expanded tile every other
 * agent, and the views this screen can't draw now. A pane that was showing one shows the tab it showed before.
 */
export function drawnLayout(layout: WindowLayout, popped: readonly string[], seen: ShownTabs = {}): WindowLayout {
  return popped.reduce((current, id) => {
    const key = surfaceKey(rowTabSurface(id));
    const holder = paneOfSurface(current, key);
    const without = holder && removeSurface(current, key);
    if (!without) return current;
    const before = holder.active === key ? shownBefore(without, holder.id, seen) : undefined;
    return before === undefined ? without : selectSurface(without, before);
  }, layout);
}

/** `placement` in the whole layout: a place in a strip as drawn, before the same tab with the tabs not drawn (`popped`) counted too. */
export function wholePlacement(layout: WindowLayout, placement: Placement, popped: readonly string[]): Placement {
  if ('edge' in placement || placement.index === undefined) return placement;
  const tabs = windowPanes(layout).find((pane) => pane.id === placement.pane)?.tabs ?? [];
  const before = tabs.filter((tab) => !popped.includes(rowTabOf(tab) ?? ''))[placement.index];
  return { pane: placement.pane, index: before === undefined ? tabs.length : tabs.indexOf(before) };
}

/**
 * The layout once `surface` is dropped at `placement`, showing it. The pane it leaves, if it showed it, shows the tab it
 * showed before (`seen`), or the one next to it when that isn't known. Dropped at an edge of its own pane while it is the
 * only tab drawn there, `fill` (`fillFor`) takes the side it leaves; with nothing to fill it, nothing changes. `popped` as
 * in `drawnLayout`.
 */
export function droppedLayout(
  layout: WindowLayout,
  surface: Surface,
  placement: Placement,
  fill: Surface | undefined,
  newId: () => string,
  seen: ShownTabs = {},
  popped: readonly string[] = [],
): WindowLayout {
  const key = surfaceKey(surface);
  const holder = paneOfSurface(drawnLayout(layout, popped), key);
  const alone = 'edge' in placement && holder?.id === placement.pane && holder.tabs.length === 1;
  if (alone && (fill === undefined || surfaceKey(fill) === key)) return layout;
  const filled = alone ? placeSurface(layout, fill!, { pane: placement.pane }, newId) : layout;
  const placed = selectSurface(placeSurface(filled, surface, wholePlacement(filled, placement, popped), newId), key);
  const from = paneOfSurface(layout, key);
  if (from?.active !== key || paneOfSurface(placed, key)!.id === from.id) return placed;
  const before = shownBefore(drawnLayout(placed, popped), from.id, seen);
  return before === undefined ? placed : selectSurface(placed, before);
}

/** The tabs a row over the panes has, agents and views, as `rowTabOf` names them, and those not drawn now (`drawnLayout`). */
export interface RowTabs {
  tabs: readonly string[];
  popped: readonly string[];
}

/** The surface an agent is shown as in another agent's panes. */
export const agentSurface = (id: string): Surface => ({ kind: 'session', target: { kind: 'agent', id } });

/** The agent a tab of another agent's panes shows; undefined for any other tab. */
export const agentOfSurface = (surface: Surface): string | undefined => (surface.kind === 'session' && surface.target.kind === 'agent' ? surface.target.id : undefined);

const WHITEBOARD_ROW_TAB = 'whiteboard:';
const REVIEW_ROW_TAB = 'review:';

/** What names a tab of the row over the panes, dropped in one: an agent by its session, a view by its surface's key. Undefined for a tab no row has. */
export function rowTabOf(surface: Surface): string | undefined {
  return isViewSurface(surface) || surface.kind === 'review' ? surfaceKey(surface) : agentOfSurface(surface);
}

/** The surface a tab of the row is in the panes, by what `rowTabOf` names it. */
export function rowTabSurface(id: string): Surface {
  if (id === 'board' || id === 'activity') return { kind: id };
  if (id.startsWith(WHITEBOARD_ROW_TAB)) return { kind: 'whiteboard', id: id.slice(WHITEBOARD_ROW_TAB.length) };
  if (id.startsWith(REVIEW_ROW_TAB)) return { kind: 'review', sessionId: id.slice(REVIEW_ROW_TAB.length) };
  return agentSurface(id);
}

/**
 * Whether the tab is one an agent's screen would keep and not draw (`drawnLayout`), so that it can't be asked for there:
 * an agent in a window of its own (`popped`), in an expanded tile (`ownAgentOnly`) any agent, and a view that isn't one
 * of those the screen has now (`views`). One that may only not have been read yet (`unread`) is drawn: a split tidied
 * without it would be kept without its side.
 */
export function keptUndrawn(
  surface: Surface,
  { ownAgentOnly, popped, views = [], unread = () => false }: { ownAgentOnly: boolean; popped: readonly string[]; views?: readonly string[]; unread?: ((view: string) => boolean) | undefined },
): boolean {
  if (isViewSurface(surface)) return !views.includes(surfaceKey(surface)) && !unread(surfaceKey(surface));
  const agent = agentOfSurface(surface);
  return agent !== undefined && (ownAgentOnly || popped.includes(agent));
}

/**
 * The panes with no tab of the row twice. One not drawn now (`popped`) keeps its place in them (`drawnLayout`), behind
 * the tab drawn there, so that it takes no side over as it comes back. With one pane drawn, the row's agents and views
 * have their tabs in the row alone: `left` are the ones that went, and `pick` the one that pane was showing, for the row
 * to show in its place.
 */
export function tidyRow(layout: WindowLayout, { tabs, popped }: RowTabs, seen?: ShownTabs): { layout: WindowLayout; left: string[]; pick: string | undefined } {
  const drawn = drawnLayout(layout, popped, seen);
  const showing = windowPanes(drawn).reduce((current, pane) => selectSurface(current, pane.active), layout);
  if (drawn.type !== 'pane') return { layout: showing, left: [], pick: undefined };
  const keyOf = (id: string) => surfaceKey(rowTabSurface(id));
  const left = tabs.filter((id) => paneOfSurface(showing, keyOf(id)) !== undefined);
  return {
    layout: left.reduce((current, id) => removeSurface(current, keyOf(id)) ?? current, showing),
    left,
    pick: left.find((id) => keyOf(id) === drawn.active),
  };
}

/** A row as its panes settle: it hears which tabs `left` them for it, and shows the one the last pane was showing (`pick`). */
export interface SettledRow extends RowTabs {
  left?: ((ids: readonly string[]) => void) | undefined;
  pick(id: string): void;
  /** After a drop under a view that is over every pane: the row has nothing to show in the view's place, so it only goes. */
  uncovered?: (() => void) | undefined;
}

/** Keeps `layout` tidied for its row, however the panes came to be one. */
export function settleRow(layout: WindowLayout, row: SettledRow, keep: (tidied: WindowLayout) => void, seen?: ShownTabs): WindowLayout {
  const tidied = tidyRow(layout, row, seen);
  keep(tidied.layout);
  if (tidied.left.length > 0) row.left?.(tidied.left);
  if (tidied.pick !== undefined) row.pick(tidied.pick);
  else row.uncovered?.();
  return tidied.layout;
}

/** Whether a kept layout opens with another agent beside its own. */
export const opensBeside = (layout: WindowLayout | null | undefined, popped: readonly string[]): boolean =>
  layout != null && windowPanes(drawnLayout(layout, popped)).some((pane, _, panes) => panes.length > 1 && pane.active.startsWith(surfaceKey(agentSurface(''))));

/**
 * The layout a drop on pane `pane` starts from while the view `cover` is over every pane: the view is what that pane is
 * seen to show, so it is its tab on. Unless it is the view that is dropped (`surface`), or a pane has it.
 */
export function underCover(layout: WindowLayout, cover: string | undefined, surface: Surface, pane: string, newId: () => string): WindowLayout {
  if (cover === undefined || cover === rowTabOf(surface)) return layout;
  const covering = rowTabSurface(cover);
  const key = surfaceKey(covering);
  return paneOfSurface(layout, key) === undefined ? selectSurface(placeSurface(layout, covering, { pane }, newId), key) : layout;
}

/** What the halves of a pane say while a tab is over it: what is dropped, and what the side it leaves will show. */
export interface DropWords {
  dropped: string;
  /** Undefined for a tab dropped in the middle, into the pane's own tabs. */
  stays: string | undefined;
}

/** Whether a drop that makes `next` of `layout` changes nothing drawn: a side's only tab, put at an edge of that side. */
export function sameSides(layout: WindowLayout, next: WindowLayout, popped: readonly string[] = [], seen?: ShownTabs): boolean {
  return JSON.stringify(drawnLayout(joinHalves(next).layout, popped, seen)) === JSON.stringify(drawnLayout(layout, popped, seen));
}

/** What the halves say for `surface` dropped at `placement`; undefined when that would change nothing. `wordsOf` a tab, among the `tabs` there are then. */
export function dropWords(layout: WindowLayout, surface: Surface, placement: Placement, fill: Surface | undefined, wordsOf: (surface: Surface, tabs: readonly Surface[]) => string, seen?: ShownTabs, popped: readonly string[] = []): DropWords | undefined {
  let made = 0;
  const next = droppedLayout(layout, surface, placement, fill, () => `dropped-${(made += 1)}`, seen, popped);
  const tabs = layoutTabs(next);
  if (sameSides(layout, next, popped, seen)) return undefined;
  const drawn = drawnLayout(joinHalves(next).layout, popped, seen);
  const left = 'edge' in placement ? windowPanes(drawn).find((pane) => pane.id === placement.pane) : undefined;
  const shows = left?.tabs.find((tab) => surfaceKey(tab) === left.active);
  return { dropped: wordsOf(surface, tabs), stays: shows === undefined ? undefined : wordsOf(shows, tabs) };
}

/** The tab a drag brings, as the panes hold it: a shell, or a pane of one, is a shell's tab. */
export function surfaceOfDrag(drag: TabDrag): Surface {
  if (drag.kind === 'surface') return drag.surface;
  return { kind: 'shell', shellId: drag.kind === 'tab' ? drag.shellId : drag.sessionId };
}

/** A tab, among the `tabs` of its layout, in the words of a half: an agent's by its name and the view it is on, anything else by its kind. */
export function surfaceWords(
  surface: Surface,
  { ownId, view, tabs, nameOf }: { ownId: string; view: SessionView; tabs: readonly Surface[]; nameOf: (agentId: string) => string | undefined },
): string {
  const agent = (id: string, on = view) => {
    const name = nameOf(id);
    return name === undefined ? `the ${on}` : `${name}’s ${on}`;
  };
  switch (surface.kind) {
    case 'own':
      return agent(ownId, ownShows(tabs, view));
    case 'own-view':
      return agent(ownId, surface.view);
    case 'session':
      return surface.target.kind === 'agent' ? agent(surface.target.id) : 'the shell';
    case 'shell':
      return 'the shell';
    case 'pr':
      return 'the pull request';
    case 'web':
      return surface.name ?? 'the web page';
    case 'plan':
      return 'the plans';
    case 'todo':
      return 'the to-do list';
    case 'review':
    case 'review-page':
      return 'the review';
    case 'doc':
    case 'document':
      return 'the document';
    case 'gate':
      return 'the merge gate';
    case 'simulator':
      return 'the simulator';
    case 'board':
      return 'the board';
    case 'activity':
      return 'the activity';
    case 'whiteboard':
      return 'the whiteboard';
  }
}
