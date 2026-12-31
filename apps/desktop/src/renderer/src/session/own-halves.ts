// An agent's own session in two sides, its chat in one and its terminal in the other. They are one tab, `own`,
// until they are put in two; then `own-view` is the second, and `own` shows the view that one doesn't. Pure.
import { OWN_SURFACE, OWN_VIEW_SURFACE, paneOfSurface, placeSurface, removeSurface, selectSurface, windowPanes, type Placement, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import type { SessionView } from './session-view';

/** The view an agent's session isn't on. */
export const otherView = (view: SessionView): SessionView => (view === 'chat' ? 'terminal' : 'chat');

/** The half of an agent's own session that shows `view`, as a tab of its own. */
export const ownHalf = (view: SessionView): Surface => ({ kind: 'own-view', view });

/** What `own` shows: its half's view while the session is in two sides (`tabs` has its other half), else `picked`. */
export function ownShows(tabs: readonly Surface[], picked: SessionView): SessionView {
  const half = tabs.find((tab) => tab.kind === 'own-view');
  return half === undefined ? picked : otherView(half.view);
}

/** Every tab of a layout, side after side. */
export const layoutTabs = (layout: WindowLayout): Surface[] => windowPanes(layout).flatMap((pane) => pane.tabs);

/** A layout whose halves became one tab again, and the view that tab shows; undefined while nothing was joined. */
export interface Joined {
  layout: WindowLayout;
  view: SessionView | undefined;
}

/** The layout with the two halves one tab again if one side holds both: on the view that was showing there, else `own`'s. */
export function joinHalves(layout: WindowLayout): Joined {
  const holder = paneOfSurface(layout, OWN_VIEW_SURFACE);
  const half = holder?.tabs.find((tab) => tab.kind === 'own-view');
  if (holder === undefined || half === undefined || !holder.tabs.some((tab) => tab.kind === 'own')) return { layout, view: undefined };
  const showing = holder.active === OWN_VIEW_SURFACE;
  return {
    layout: removeSurface(showing ? selectSurface(layout, OWN_SURFACE) : layout, OWN_VIEW_SURFACE)!,
    view: showing ? half.view : otherView(half.view),
  };
}

/** The layout with the half `key` closed: the other is the whole tab again, where it is and on its view. */
export function closeHalf(layout: WindowLayout, key: string): Joined {
  const holder = paneOfSurface(layout, OWN_VIEW_SURFACE);
  const half = holder?.tabs.find((tab) => tab.kind === 'own-view');
  if (holder === undefined || half === undefined || (key !== OWN_SURFACE && key !== OWN_VIEW_SURFACE)) return { layout, view: undefined };
  if (key === OWN_VIEW_SURFACE) return { layout: removeSurface(layout, key)!, view: otherView(half.view) };
  // `own` is the tab that stays, so it takes the place of the half that does. No side is made, so no id is asked for.
  const moved = placeSurface(layout, { kind: 'own' }, { pane: holder.id, index: holder.tabs.indexOf(half) }, () => '');
  return { layout: removeSurface(holder.active === OWN_VIEW_SURFACE ? selectSurface(moved, OWN_SURFACE) : moved, OWN_VIEW_SURFACE)!, view: half.view };
}

/**
 * What takes the side `surface` leaves, dropped at `placement` while it is that side's only tab, in the layout as
 * `drawn`: with one side, the row's agent (`tab`), else the agent's own other view; with more, the other view alone.
 * `view` is what `own` shows, undefined where it isn't an agent's.
 */
export function fillFor(drawn: WindowLayout, surface: Surface, placement: Placement, { tab, view }: { tab: Surface | undefined; view: SessionView | undefined }): Surface | undefined {
  const rowTab = drawn.type === 'pane' ? tab : undefined;
  if (rowTab !== undefined || surface.kind !== 'own' || view === undefined || !('edge' in placement)) return rowTab;
  return paneOfSurface(drawn, OWN_VIEW_SURFACE) === undefined ? ownHalf(otherView(view)) : undefined;
}

/** What the tabs of the two halves are called: by their view, after the agent's name with `another` agent in the screen. */
export const halfLabel = (view: SessionView, name: string, another: boolean): string => {
  const word = view === 'chat' ? 'Chat' : 'Terminal';
  return another ? `${name} ${word.toLowerCase()}` : word;
};

/** Whether the surface is the window's own session: its tab, or the other half of it. */
export const isOwn = (surface: Surface): boolean => surface.kind === 'own' || surface.kind === 'own-view';

/** Whether the tab of this key is the window's own session, or the other half of it. */
export const isOwnKey = (key: string): boolean => key === OWN_SURFACE || key === OWN_VIEW_SURFACE;
