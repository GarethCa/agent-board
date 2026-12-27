import { useCallback, useLayoutEffect, useMemo, useRef, type FocusEvent, type RefObject } from 'react';
import { flashOnce } from './flash';

/** What the Background card and its bar are drawn with, for the keyboard to follow the card. */
export interface ShellFocus {
  card: RefObject<HTMLElement | null>;
  bar: RefObject<HTMLButtonElement | null>;
  onFocus(event: FocusEvent<HTMLElement>): void;
  onBlur(): void;
}

/** What was pressed for the Background card: the bar, which is about all of it, or one shell's badge. */
export type ShellPress = 'bar' | 'badge';

/**
 * Keeps the keyboard with the Background card: in it as a press opens it (`follow`, called with the press) and as it moves
 * between the sidebar and the bar, and on the bar as it closes, or in the message box if the bar has gone. Else the focus
 * would fall to the page, where an arrow key moves the tile. It only ever moves a focus that was in the card or on what
 * was pressed: a card that is there again with its shelf, or its window, takes none. What a press opened is flashed too,
 * the card or the badge's own shell in it, as the sidebar is some way from what was pressed.
 */
export function useShellFocus(): { focus: ShellFocus; follow(press: ShellPress): void } {
  const card = useRef<HTMLElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const pressed = useRef<ShellPress | undefined>(undefined);
  /** The view whose card has the focus. React tells of no blur as it takes the card away, so it is still set then. */
  const within = useRef<Element | null>(null);

  // After every render: the card may have come, gone or moved in any of them. Before the sidebar hands a lost focus to its rail.
  useLayoutEffect(() => {
    const lost = document.activeElement === document.body ? within.current : null;
    if (pressed.current || lost) {
      const next = card.current ?? (lost && (bar.current ?? lost.querySelector<HTMLElement>('.composer-input')));
      if (lost) within.current = null;
      next?.focus({ preventScroll: true });
    }
    const shown = pressed.current === 'badge' ? card.current?.querySelector('[data-at]') : pressed.current && card.current;
    if (shown) flashOnce(shown);
    pressed.current = undefined;
  });

  const focus = useMemo<ShellFocus>(
    () => ({
      card,
      bar,
      onFocus: (event) => {
        within.current = event.currentTarget.closest('.session-window-body, .master-panel');
      },
      onBlur: () => {
        within.current = null;
      },
    }),
    [],
  );
  const follow = useCallback((press: ShellPress) => {
    pressed.current = press;
  }, []);
  return { focus, follow };
}
