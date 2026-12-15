// The rows picked in ⌘K, by their key, kept in this browser so what you pick lately or often rises among matches as
// good as each other (`SpotlightSources.picks`). Every window of the app hears a pick made in another.

import { useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';
import type { SpotlightPick } from './spotlight-results';

/** How many rows' picks are kept: the most recently picked, so the list never grows without end. */
export const PICKS_KEPT = 200;

const stored = storedValue('spotlight-picks');

/** `picks` with one more of `key`, at `now`, trimmed to the `PICKS_KEPT` most recently picked. */
export function withPick(picks: ReadonlyMap<string, SpotlightPick>, key: string, now: number): Map<string, SpotlightPick> {
  const count = (picks.get(key)?.count ?? 0) + 1;
  const rest = [...picks].filter(([each]) => each !== key);
  rest.sort(([, a], [, b]) => b.last - a.last);
  return new Map([[key, { count, last: now }], ...rest.slice(0, PICKS_KEPT - 1)]);
}

/** The picks a stored string holds, skipping any entry that isn't one; none for no string, or one that isn't JSON. */
export function picksOf(text: string | undefined): Map<string, SpotlightPick> {
  let read: unknown;
  try {
    read = JSON.parse(text ?? '[]');
  } catch {
    return new Map();
  }
  if (!Array.isArray(read)) return new Map();
  const picks = new Map<string, SpotlightPick>();
  for (const entry of read as unknown[]) {
    if (!Array.isArray(entry)) continue;
    const [key, pick] = entry as unknown[];
    if (typeof key !== 'string' || typeof pick !== 'object' || pick === null) continue;
    const { count, last } = pick as Record<string, unknown>;
    if (typeof count === 'number' && typeof last === 'number') picks.set(key, { count, last });
  }
  return picks;
}

// The stored string's picks, read again only when it changes, so the snapshot stays the same object between changes.
let readFrom: string | undefined;
let snapshot: ReadonlyMap<string, SpotlightPick> = new Map();
function current(): ReadonlyMap<string, SpotlightPick> {
  const text = stored.get();
  if (text !== readFrom) {
    readFrom = text;
    snapshot = picksOf(text);
  }
  return snapshot;
}

/** Counts a pick of the row `key` now. */
export function recordPick(key: string, now = Date.now()): void {
  stored.set(JSON.stringify([...withPick(current(), key, now)]));
}

/** The rows picked in ⌘K, kept current as any window of the app picks one. */
export function usePicks(): ReadonlyMap<string, SpotlightPick> {
  return useSyncExternalStore(stored.subscribe, current);
}
