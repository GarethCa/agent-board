// How an open whiteboard gets the keys back once what had them has gone.

interface FocusBackParts {
  /** Gives the sheet the focus. */
  take(): void;
  /** Whether the focus fell to something round the sheet (the pop-up, or the page) and nothing else took it. */
  isLost(): boolean;
  /** Runs `act` once the press under way is over. */
  later(act: () => void): void;
}

export function createFocusBack({ take, isLost, later }: FocusBackParts) {
  // Esc or Enter ends a text's typing and moves the focus nowhere itself.
  let byKey = false;
  const takeLost = () => {
    if (isLost()) take();
  };
  return {
    /** Hears each key and press, before the text typed in does. */
    pressed: (event: { type: string; key?: string }) => {
      byKey = event.type === 'keydown' && (event.key === 'Escape' || event.key === 'Enter');
    },
    /** Gives the sheet the focus: with `lost`, as a text's typing ends, only if nothing else took it. */
    give: (lost?: 'lost') => {
      if (lost === undefined) return take();
      // At once, or a key pressed right after would be the page's: an arrow lost, an Esc that closes the pop-up.
      if (byKey) takeLost();
      // A mouse press or Tab is still moving the focus: taken in the middle of a press, the browser drops the press, and
      // the tab pressed can't be dragged.
      later(takeLost);
    },
  };
}
