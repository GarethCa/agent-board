// Who reopens a window's closed tabs (closed-tabs.ts). The panes on screen do it. A pop-up shows several sessions, one
// at a time, so a tab closed in another one's panes is handed to them, and opens as they show.
import { useSyncExternalStore } from 'react';
import type { Surface } from '@agent-board/daemon/window-layout';
import type { ReviewPage } from '@agent-board/daemon/protocol';
import { hasPage } from '../review/review-page';
import type { ClosedTab } from './closed-tabs';
import { windowSurfaces, type SessionTargets, type TabOwner } from './tabs';

/** Reopens the closed tab `id`, or the last one closed: whether it had one to reopen. */
export type Reopener = (id?: string) => boolean;

/** Per window, what reopens its tabs, the last to say so last. */
const reopeners = new Map<string, readonly Reopener[]>();

/** Has `reopen` answer for `window`, until the function it returns is called. */
export function registerReopener(window: string, reopen: Reopener): () => void {
  reopeners.set(window, [...(reopeners.get(window) ?? []), reopen]);
  return () => {
    const rest = (reopeners.get(window) ?? []).filter((each) => each !== reopen);
    if (rest.length === 0) reopeners.delete(window);
    else reopeners.set(window, rest);
  };
}

/** Reopens the closed tab `id` in `window`: false when the window shows nothing that could. */
export const reopenIn = (window: string, id: string): boolean => reopeners.get(window)?.at(-1)?.(id) ?? false;

/** Per session (a `dropKey`), the closed tabs its panes are to reopen as they show, oldest first. */
let handed: ReadonlyMap<string, readonly ClosedTab[]> = new Map();
const listeners = new Set<() => void>();
const setHanded = (next: ReadonlyMap<string, readonly ClosedTab[]>) => {
  handed = next;
  for (const listener of listeners) listener();
};

/** Hands a closed tab to the panes it was in. */
export const handTab = (tab: ClosedTab): void => setHanded(new Map(handed).set(tab.owner, [...(handed.get(tab.owner) ?? []), tab]));

/** Takes the tabs handed to `owner`'s panes: each is taken once. */
export function takeHandedTabs(owner: string): readonly ClosedTab[] {
  const taken = handed.get(owner);
  if (taken === undefined) return [];
  const rest = new Map(handed);
  rest.delete(owner);
  setHanded(rest);
  return taken;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The tabs handed to `owner`'s panes and not taken yet, live. */
export function useHandedTabs(owner: string | undefined): readonly ClosedTab[] | undefined {
  const now = () => (owner === undefined ? undefined : handed.get(owner));
  return useSyncExternalStore(subscribe, now, now);
}

/** Whether a closed tab's surface can be shown again: not one whose session, simulator or review page has gone since. */
export const canShowAgain = (surface: Surface, owner: TabOwner, targets: SessionTargets, pages: readonly ReviewPage[] | undefined): boolean =>
  (surface.kind !== 'review-page' || hasPage(pages, surface)) && windowSurfaces(owner, [], [surface], targets).some((each) => each.kind !== 'tab');
