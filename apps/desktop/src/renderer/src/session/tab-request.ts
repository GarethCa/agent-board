import { useEffect, useRef, useSyncExternalStore } from 'react';
import { surfaceKey, type Surface } from '@agent-board/daemon/window-layout';

/**
 * A tab a window is asked to show: `beside` in a pane of its own right of the focused one (⇧↵ in ⌘K), or of
 * `besideOf` once that is shown; else where it is or in the focused pane. `unasked` is one the app opens by itself, a
 * review as it is written, which gives way to a tab the user asked for; `besideUnasked` says the same of `besideOf`.
 */
export interface TabRequest {
  surface: Surface;
  beside: boolean;
  besideOf?: Surface;
  besideUnasked?: true;
  unasked?: true;
}

/** Per agent, the tabs its session window was asked to show and hasn't yet, oldest first, each surface once. */
let pending: ReadonlyMap<string, readonly TabRequest[]> = new Map();
/** Per agent, how many tabs were asked for: its window shows its Terminal tab, over Review or Activity, as this grows. */
let counts: ReadonlyMap<string, number> = new Map();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/**
 * Asks the agent's session window, open or about to open, to show the tab (a row of its tile's shells chip),
 * or a pull request's, opening it in the focused pane if it isn't open (its tile's PR chip). Asked for while
 * the window is closed, every one is shown as it opens, the last asked for on top.
 */
export function requestTab(agentId: string, surface: Surface, options?: { beside?: boolean; besideOf?: Surface; unasked?: boolean }): void {
  const besideOf = options?.besideOf;
  const request: TabRequest = { surface, beside: options?.beside === true || besideOf !== undefined, ...(besideOf === undefined ? {} : { besideOf }) };
  // Asked for again, a tab moves to the end, but keeps the tab it was to go beside.
  const key = surfaceKey(surface);
  const before = pending.get(agentId) ?? [];
  const same = before.find((each) => surfaceKey(each.surface) === key);
  const placed: TabRequest = same?.besideOf !== undefined && besideOf === undefined ? { ...request, beside: true, besideOf: same.besideOf } : request;
  // One the user asked for stays theirs, whatever opens it again.
  const asked: TabRequest = options?.unasked === true && (same === undefined || same.unasked === true) ? { ...placed, unasked: true } : placed;
  // So does the one it goes beside: the app's only if the app asked for it so, and the user hasn't asked for it since.
  const anchorKey = placed.besideOf === undefined ? undefined : surfaceKey(placed.besideOf);
  const anchorAsked = before.some((each) => surfaceKey(each.surface) === anchorKey && each.unasked !== true);
  const byApp = besideOf === undefined ? same?.besideUnasked === true : options?.unasked === true;
  const next: TabRequest = byApp && !anchorAsked ? { ...asked, besideUnasked: true } : asked;
  pending = new Map(pending).set(agentId, [...before.filter((each) => each !== same), next]);
  counts = new Map(counts).set(agentId, (counts.get(agentId) ?? 0) + 1);
  notify();
}

/** The tab the agent's window was last asked to show and hasn't yet, if any. */
export const pendingTab = (agentId: string | undefined): Surface | undefined => (agentId === undefined ? undefined : pending.get(agentId)?.at(-1)?.surface);

/** Whether the user asked the agent's window for a tab it hasn't shown yet, rather than the app by itself. */
export const askedForTab = (agentId: string): boolean => (pending.get(agentId) ?? []).some((each) => each.unasked !== true);

/** Takes the tabs the agent's window was asked to show and hasn't yet, oldest first: each is taken once. */
export function takeTabRequests(agentId: string): readonly TabRequest[] {
  const taken = pending.get(agentId);
  if (taken === undefined) return [];
  const rest = new Map(pending);
  rest.delete(agentId);
  pending = rest;
  notify();
  return taken;
}

/** How many tabs the agent's window has been asked for: 0 until it first is. */
export function useTabRequestCount(agentId: string | undefined): number {
  const count = () => (agentId === undefined ? 0 : (counts.get(agentId) ?? 0));
  return useSyncExternalStore(subscribe, count, count);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Hears the tabs the agent's window is asked to show: those asked for before it opened as it opens, and each later one
 * as it is asked. Each is heard once, by the first window to take it, so a window opened later shows its first tab.
 */
export function useTabRequest(agentId: string | undefined, onRequests: (requests: readonly TabRequest[]) => void): void {
  const requested = useSyncExternalStore(subscribe, () => (agentId === undefined ? undefined : pending.get(agentId)));
  const latest = useRef(onRequests);
  latest.current = onRequests;
  useEffect(() => {
    if (agentId === undefined || requested === undefined) return;
    const taken = takeTabRequests(agentId);
    if (taken.length > 0) latest.current(taken);
  }, [agentId, requested]);
}
