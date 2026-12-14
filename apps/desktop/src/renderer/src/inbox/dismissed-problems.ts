import { useSyncExternalStore } from 'react';

const KEY = 'needs-you-dismissed-problems';
/** How many dismissals are kept: the newest, so the list never grows without end. */
const KEPT = 200;

function read(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((each): each is string => typeof each === 'string') : [];
  } catch {
    return [];
  }
}

let keys: string[] | undefined;
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function current(): ReadonlySet<string> {
  if (keys === undefined) {
    keys = read();
    snapshot = new Set(keys);
  }
  return snapshot;
}

/**
 * Dismisses a failed agent's problem (by `problemKey`) for every list in this window, and keeps it in this browser.
 * A plain function, so a dismissal held for Undo still lands once the list that started it has closed.
 */
export function dismissProblem(key: string): void {
  current();
  keys = [...keys!.filter((each) => each !== key), key].slice(-KEPT);
  snapshot = new Set(keys);
  try {
    localStorage.setItem(KEY, JSON.stringify(keys));
  } catch {
    // Only a convenience: it is dismissed until the window is opened again.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The failed agents' problems the user dismissed from the Needs-you list (by `problemKey`), kept in this browser: a
 * convenience only, so with nothing kept every failure is listed again.
 */
export function useDismissedProblems(): [ReadonlySet<string>, (key: string) => void] {
  return [useSyncExternalStore(subscribe, current, current), dismissProblem];
}
