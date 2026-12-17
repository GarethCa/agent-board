import type { Terminal } from '@xterm/xterm';
import { holdRedrawsWhileHidden } from './hidden-redraw';
import { compensateForScale } from './zoomed-mouse';

/**
 * Opens a terminal in its element with the board's fixes to xterm, which need it open: its mouse mapping under the
 * board's zoom, and no redraws while it doesn't show (in a tab behind another, each costs seconds).
 */
export function openTerminal(terminal: Terminal, element: HTMLElement): void {
  terminal.open(element);
  // The board's zoom scales the terminal, which xterm's mouse mapping doesn't know.
  compensateForScale(terminal);
  // Behind another tab, under the chat view or out of view, it draws nothing until it shows.
  holdRedrawsWhileHidden(terminal);
}
