import { useEffect, useRef, useSyncExternalStore } from 'react';

/** Per implementer, how many times its Review was asked for, and who is told when one is. */
function askCounts() {
  let counts: ReadonlyMap<string, number> = new Map();
  const listeners = new Set<() => void>();
  return {
    ask(sessionId: string) {
      counts = new Map(counts).set(sessionId, (counts.get(sessionId) ?? 0) + 1);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    now: () => counts,
  };
}

/** Asks of a session window: it opens on its Review tab when its count grows. */
const windowAsks = askCounts();
/** Asks of a pop-up already open, the board's or a popped-out window's: it goes to its Review view. */
const popUpAsks = askCounts();

/** Asks the implementer's session window, about to open, to show its Review tab. */
export function requestReviewTab(sessionId: string): void {
  windowAsks.ask(sessionId);
}

/** Implementers whose pop-up (or tile expanded in place) was asked for its Review as it opens, and hasn't shown it yet. */
let askedAtOpen: ReadonlySet<string> = new Set();

/**
 * Asks the open pop-up that shows the implementer to open its Review view, or go to it. `opening`: the pop-up (or the
 * tile expanded in place) is opening on it now, and goes to its Review once it is up.
 */
export function requestPopUpReview(sessionId: string, options?: { opening?: boolean }): void {
  if (options?.opening === true) askedAtOpen = new Set(askedAtOpen).add(sessionId);
  popUpAsks.ask(sessionId);
}

/** The one of `ids` asked for as its view opened, if any, taken so it is heard once. */
export function takeAskedAtOpen(ids: readonly string[]): string | undefined {
  const asked = ids.findLast((id) => askedAtOpen.has(id));
  if (asked === undefined) return undefined;
  const rest = new Set(askedAtOpen);
  for (const id of ids) rest.delete(id);
  askedAtOpen = rest;
  return asked;
}

/** How many times the implementer's session window was asked for its Review tab: 0 until it first is. */
export function useReviewTabRequests(sessionId: string | undefined): number {
  const count = () => (sessionId === undefined ? 0 : (windowAsks.now().get(sessionId) ?? 0));
  return useSyncExternalStore(windowAsks.subscribe, count, count);
}

/** Where a tile's Open review goes: the window the implementer is popped out in, the board's pop-up that holds it, or its session window. */
export function reviewRoute(sessionId: string, popUpHolds: readonly string[], poppedOut: boolean): 'pop-out' | 'pop-up' | 'window' {
  if (poppedOut) return 'pop-out';
  return popUpHolds.includes(sessionId) ? 'pop-up' : 'window';
}

/** Which of `ids` was asked for since `seen`: the last of them whose count grew, or undefined. */
export function newlyAsked(seen: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>, ids: readonly string[]): string | undefined {
  return ids.findLast((id) => (now.get(id) ?? 0) > (seen.get(id) ?? 0));
}

/**
 * Calls `onAsked` with the one of `ids` whose Review a pop-up is asked for, each time one is after the pop-up mounts, or
 * as it mounts when it was asked for as it opened: what else was asked before it opened is left to the window it was
 * asked of.
 */
export function useReviewTabAsked(ids: readonly string[], onAsked: (sessionId: string) => void): void {
  const now = useSyncExternalStore(popUpAsks.subscribe, popUpAsks.now, popUpAsks.now);
  const seen = useRef(now);
  const latest = useRef(onAsked);
  latest.current = onAsked;
  const key = ids.join(' ');
  useEffect(() => {
    const ids = key.split(' ');
    const atOpen = takeAskedAtOpen(ids);
    const asked = newlyAsked(seen.current, now, ids) ?? atOpen;
    seen.current = now;
    if (asked !== undefined) latest.current(asked);
  }, [now, key]);
}
