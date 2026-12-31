// Hidden: every control off the board but the one button that brings them back (⌘., and the View popover's third
// level). A passing state of this window alone: it saves nothing, so what the switches and levels say is never changed.
import { useEffect, useSyncExternalStore } from 'react';
import { pressed } from '../keys/registry';
import { appKeysReach } from './board-shortcuts';

let away = false;
const listeners = new Set<() => void>();

/** Whether the controls are away now. */
export const controlsAway = (): boolean => away;

export function setControlsAway(on: boolean): void {
  if (away === on) return;
  away = on;
  for (const listener of listeners) listener();
}

/** Calls `listener` each time the controls go or come back. */
export function subscribeAway(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useControlsAway = (): boolean => useSyncExternalStore(subscribeAway, controlsAway, controlsAway);

/**
 * Fades the board's islands out, and in again, by a mark on the page (`data-controls-away`, chrome.css). They stay
 * mounted, so their keys and menu items go on working. Whatever wants the controls out of the way can set the mark: it
 * is only how they look.
 */
export function followControlsAway(root: { toggleAttribute(name: string, on: boolean): unknown } = document.documentElement): () => void {
  const show = () => root.toggleAttribute('data-controls-away', away);
  show();
  return subscribeAway(show);
}

/** The popovers on the islands that ⌘. works from too: the one that offers Hidden, and those of the island that stays. */
const OWN_POPOVERS = '.view-popover, .needs-you-popover, .elsewhere-popover';

/** Whether ⌘. is the board's with the focus on `active`: not in a dialog or menu, but for the popovers above. */
export const awayKeyReaches = (active: Pick<Element, 'closest'> | null): boolean => appKeysReach(active) || active?.closest(OWN_POPOVERS) != null;

/** ⌘. puts the controls away and brings them back, a terminal's focus or a session window's included; not in a dialog or menu. */
export function useControlsAwayKey(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('move.hideControls', event)) return;
      if (!awayKeyReaches(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setControlsAway(!away);
    };
    // Before the terminal's keys, as ⌘K's.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
