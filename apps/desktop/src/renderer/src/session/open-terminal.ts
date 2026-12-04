import type { Terminal } from '@xterm/xterm';
import { holdSelectionWhilePaused } from './paused-selection';
import { compensateForScale } from './zoomed-mouse';

/**
 * Opens a terminal in its element with the board's fixes to xterm, which need it open: its mouse mapping under the
 * board's zoom, and no selection redraws while it is out of view (under the chat view, they cost seconds a frame).
 */
export function openTerminal(terminal: Terminal, element: HTMLElement): void {
  terminal.open(element);
  // The board's zoom scales the terminal, which xterm's mouse mapping doesn't know.
  compensateForScale(terminal);
  // Hidden under the chat view, or out of view, it draws nothing until it shows: its selection neither.
  holdSelectionWhilePaused(terminal);
}
