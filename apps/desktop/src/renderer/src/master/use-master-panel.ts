import { useCallback, useEffect, useReducer, useState } from 'react';
import { pressed } from '../keys/registry';
import { setPart, usePart } from '../board/board-parts';
import { useControlsAway } from '../board/controls-away';
import { boardKeysBlocked } from '../board/board-shortcuts';
import { useToast } from '../ui';

export interface MasterPanelState {
  open: boolean;
  /** Grows with each ⌘⇧M from outside the panel, which puts the focus in it. */
  focusRequest: number;
  /** The Captain button's click: opens the panel, or closes it if it is open. */
  toggle(): void;
  close(): void;
}

/** `reopens`: it was open as the controls went away, and comes back with them. */
interface Shown {
  open: boolean;
  reopens: boolean;
}

/** What `step` makes of the panel. Opened or closed by hand, it no longer comes back by itself. */
export function panelAfter({ open, reopens }: Shown, step: 'open' | 'close' | 'toggle' | 'away' | 'back'): Shown {
  switch (step) {
    case 'open':
      return { open: true, reopens: false };
    case 'close':
      return { open: false, reopens: false };
    case 'toggle':
      return { open: !open, reopens: false };
    case 'away':
      return { open: false, reopens: open || reopens };
    case 'back':
      return { open: open || reopens, reopens: false };
  }
}

/**
 * What ⌘⇧M does: opens the panel, or pressed in it, shuts it, as Esc does. With the Captain turned off it offers to
 * turn it on, and never does so itself.
 */
export const captainKeyDoes = (on: boolean, inPanel: boolean): 'offer' | 'open' | 'close' => (!on ? 'offer' : inPanel ? 'close' : 'open');

/**
 * Whether the Captain's panel is open. ⌘⇧M opens it from the board window, a focused expanded tile's terminal
 * included, and puts the focus in its message box; pressed with it open, it gives the focus to the box again, and pressed in it, it shuts it. Not while
 * a dialog, menu or session window is over the board. It closes as the controls are put away (⌘.), and opens again with them.
 * With the Captain turned off there is no panel, and ⌘⇧M only offers to turn it on.
 */
export function useMasterPanel(): MasterPanelState {
  const [{ open }, step] = useReducer(panelAfter, { open: false, reopens: false });
  const on = usePart('captain');
  const toasts = useToast();
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('move.master', event)) return;
      // A dialog, menu or session window over the board keeps the key: the panel would open under it.
      if (boardKeysBlocked()) return;
      event.preventDefault();
      event.stopPropagation();
      const does = captainKeyDoes(on, document.activeElement?.closest('.master-panel') != null);
      if (does === 'offer') {
        const turnOn = () => {
          setPart('captain', true);
          step('open');
        };
        toasts.show({ id: 'captain off', message: 'The Captain is off', action: { label: 'Turn on', onClick: turnOn } });
        return;
      }
      step(does);
      if (does === 'open') setFocusRequest((count) => count + 1);
    };
    // Before the terminal's keys, as ⌘K's.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [on, toasts]);
  // Turned off, it is shut, not kept to open by itself when the Captain is on again.
  useEffect(() => {
    if (!on) step('close');
  }, [on]);
  const away = useControlsAway();
  useEffect(() => step(away ? 'away' : 'back'), [away]);
  const toggle = useCallback(() => step('toggle'), []);
  const close = useCallback(() => step('close'), []);
  return { open: open && on, focusRequest, toggle, close };
}
