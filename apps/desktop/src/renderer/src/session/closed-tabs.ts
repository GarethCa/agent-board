import { useSyncExternalStore } from 'react';
import type { Placement, Surface } from '@agent-board/daemon/window-layout';

/** How many closed tabs a window keeps. */
export const KEPT_CLOSED_TABS = 10;

/** A tab closed in a window, as reopening it needs it. */
export interface ClosedTab {
  id: string;
  /** The session whose panes it was in, as a `dropKey`: a pop-up shows several, each with its own. */
  owner: string;
  /** Where it was: undefined for one whose place isn't known. */
  at: Extract<Placement, { index?: number }> | undefined;
  tab:
    | { kind: 'surface'; surface: Surface }
    /** A shell, which ended as it closed: a new one opens in the folder it was last in. `paneName` is its terminal's own name. */
    | { kind: 'shell'; folder: string; name: string; paneName?: string }
    /** A tab of a pop-up's row itself: a view, or a helper. The row keeps its own order, so it goes back to its place. */
    | { kind: 'row'; key: string };
}

/**
 * Per window, its closed tabs, the last closed first. Only ever in memory, and never logged: what someone had open is
 * theirs, and it goes as the app quits.
 */
let closed: ReadonlyMap<string, readonly ClosedTab[]> = new Map();
const listeners = new Set<() => void>();
const NONE: readonly ClosedTab[] = [];

const keep = (window: string, tabs: readonly ClosedTab[]) => {
  closed = new Map(closed).set(window, tabs);
  for (const listener of listeners) listener();
};

/** The tabs closed in `window`, the last closed first. */
export const closedTabs = (window: string): readonly ClosedTab[] => closed.get(window) ?? NONE;

/** Keeps a tab the user closed in `window`, for reopening: undefined for a private web tab, whose address is forgotten. */
export function noteClosedTab(window: string, tab: Omit<ClosedTab, 'id'>): ClosedTab | undefined {
  if (tab.tab.kind === 'surface' && tab.tab.surface.kind === 'web' && tab.tab.surface.private === true) return undefined;
  const noted: ClosedTab = { ...tab, id: crypto.randomUUID() };
  keep(window, [noted, ...closedTabs(window)].slice(0, KEPT_CLOSED_TABS));
  return noted;
}

/** Whether `window` has a closed tab that `can` be reopened. */
export const hasClosedTab = (window: string, can: (tab: ClosedTab) => boolean): boolean => closedTabs(window).some(can);

/** Takes the last tab closed in `window` that `can` be reopened, or the one `id` names: each is taken once. */
export function takeClosedTab(window: string, can: (tab: ClosedTab) => boolean, id?: string): ClosedTab | undefined {
  const tabs = closedTabs(window);
  const taken = tabs.find((tab) => (id === undefined || tab.id === id) && can(tab));
  if (taken !== undefined) keep(window, tabs.filter((tab) => tab !== taken));
  return taken;
}

/** Forgets every window's, for tests. */
export function forgetClosedTabs(): void {
  closed = new Map();
}

/** Hears each change to any window's closed tabs, until the function it returns is called. */
export function onClosedTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The tabs closed in `window`, live. */
export function useClosedTabs(window: string | undefined): readonly ClosedTab[] {
  const now = () => (window === undefined ? NONE : closedTabs(window));
  return useSyncExternalStore(onClosedTabs, now, now);
}
