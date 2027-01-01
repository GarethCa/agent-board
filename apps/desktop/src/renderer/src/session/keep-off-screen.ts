// Whether a page keeps its sessions' terminals and chat views alive while they are off screen: the keep-sessions
// setting (Settings › Advanced › Terminals), or the benchmarks' and tests' override.
import { keptTerminals, type KeptEntry, type KeptTerminals } from './kept-terminals';
import { subscribe, viewSettings, viewSettingsLoaded } from '../board/view-settings';

/**
 * `?terminalCache=<bytes>`, a positive number, keeps them whatever the setting, with that budget for terminals: main sets
 * it from `AGENT_BOARD_TERMINAL_CACHE`, never in a packaged build, for the benchmarks and tests.
 */
// Unit tests import this module under node, where there is no `location`.
const asked = typeof location === 'undefined' ? 0 : Number(new URLSearchParams(location.search).get('terminalCache'));
const CACHE_BYTES = asked > 0 ? asked : null;

/** What a page's parked terminals may hold: about ten sessions with a full scrollback, at 100 columns. */
const KEPT_BYTES = CACHE_BYTES ?? 150_000_000;

/**
 * The most terminals a page keeps off screen: past it, the longest unseen is let go. With six kept, each took about 25 MB
 * of the window's memory, so about 200 MB for these.
 */
export const MOST_KEPT_TERMINALS = 8;

/** A page's store of kept terminals, with the app's limits. */
export const pageTerminals = <Entry extends KeptEntry>(): KeptTerminals<Entry> => keptTerminals<Entry>({ budget: KEPT_BYTES, most: MOST_KEPT_TERMINALS });

/** The most chat views a page keeps off screen, by the same rule. */
export const MOST_KEPT_CHATS = 12;

/** Whether a terminal or a chat view built or brought back now is kept: read at the mount, so a change of the setting re-attaches no pane. */
export function keepingOffScreen(): boolean {
  return CACHE_BYTES !== null || (viewSettingsLoaded() && viewSettings().keepTerminals);
}

/**
 * Lets go of what a store keeps when the setting is turned off, though no pane may be mounted to hear it: the returned
 * call starts following the setting, from the first one kept, and does nothing after the first time.
 */
export function letGoWhenTurnedOff(letGo: () => void): () => void {
  let following = false;
  return () => {
    if (following) return;
    following = true;
    subscribe(() => {
      if (!keepingOffScreen() && viewSettingsLoaded()) letGo();
    });
  };
}

/**
 * A User Timing measure from `start` to now, for profiles, the benchmarks and the tests: a terminal's or a chat view's
 * mount, park and let-go, and a terminal's open and fit, snapshot and fill. Cleared as soon as it is written, so the
 * page's timeline never fills with them; a `PerformanceObserver` still hears each one.
 */
export function timing(name: string, start: number, detail: unknown): void {
  performance.measure(name, { start, detail });
  performance.clearMeasures(name);
}
