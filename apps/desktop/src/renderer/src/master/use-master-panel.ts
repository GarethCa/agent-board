import { useCallback, useEffect, useState } from 'react';
import { pressed } from '../keys/registry';
import { boardKeysBlocked } from '../board/board-shortcuts';

export interface MasterPanelState {
  open: boolean;
  /** Grows with each ⌘⇧M from outside the panel, which puts the focus in it. */
  focusRequest: number;
  /** The Captain button's click: opens the panel, or closes it if it is open. */
  toggle(): void;
  close(): void;
}

/**
 * Whether the Captain's panel is open. ⌘⇧M opens it from the board window, a focused expanded tile's terminal
 * included, and puts the focus in its message box; pressed with it open, it gives the focus to the box again, and pressed in it, it shuts it. Not while
 * a dialog, menu or session window is over the board.
 */
export function useMasterPanel(): MasterPanelState {
  const [open, setOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('move.master', event)) return;
      // A dialog, menu or session window over the board keeps the key: the panel would open under it.
      if (boardKeysBlocked()) return;
      event.preventDefault();
      event.stopPropagation();
      // Pressed in the panel, it shuts it, as Esc does: the key goes to and from the panel.
      if (document.activeElement?.closest('.master-panel')) {
        setOpen(false);
        return;
      }
      setOpen(true);
      setFocusRequest((count) => count + 1);
    };
    // Before the terminal's keys, as ⌘K's.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const close = useCallback(() => setOpen(false), []);
  return { open, focusRequest, toggle, close };
}
