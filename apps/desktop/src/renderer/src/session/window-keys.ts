// A session window's own keys for its panes and tabs, read from a key press. Pure, so both platforms are tested.
import type { SplitDirection } from '@agent-board/daemon/pane-layout';
import { isMac as mac, paneFocusShortcut, paneMoveShortcut } from '../keys';
import { digitPressed, keyText, pressed, type KeyPress as RegistryKeyPress } from '../keys/registry';
import type { Direction } from './pane-geometry';

export type WindowPaneKey =
  | { kind: 'newTab' }
  | { kind: 'reopen' }
  | { kind: 'close' }
  | { kind: 'split'; direction: SplitDirection }
  | { kind: 'tab'; digit: number }
  | { kind: 'focus'; direction: Direction }
  | { kind: 'move'; direction: Direction }
  | { kind: 'bigger' };

type KeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'> & Pick<RegistryKeyPress, 'key'>;

/**
 * What a key press asks of the window's panes: ⌘T a new tab in the focused pane, ⇧⌘T the last closed tab back (macOS only), ⌘W close its tab, ⌘D split it beside
 * (⇧⌘D below), ⌘1–9 pick its tabs, ⌘⌥ and an arrow move to the pane that way. Off macOS the same with Ctrl+Shift, and
 * Ctrl+Shift+Alt+D below and Ctrl+Shift+Alt and an arrow, as Shift is already the chord's. In an agent's screen (`sides`),
 * ⌃⌘ (Shift+Alt off macOS) and an arrow moves the tab that way, and ⇧⌘↵ (Ctrl+Shift+Enter) makes the side bigger; in any
 * other window those are the terminal's. Undefined for any other key.
 */
export function windowPaneKey(event: KeyPress, isMac = mac, sides = false): WindowPaneKey | undefined {
  const direction = paneFocusShortcut(event, isMac);
  if (direction !== undefined) return { kind: 'focus', direction };
  const on = { isMac };
  if (sides) {
    const way = paneMoveShortcut(event, isMac);
    if (way !== undefined) return { kind: 'move', direction: way };
    if (pressed('window.biggerSide', event, on)) return { kind: 'bigger' };
  }
  if (pressed('window.splitBelow', event, on)) return { kind: 'split', direction: 'vertical' };
  if (pressed('window.newTab', event, on)) return { kind: 'newTab' };
  if (pressed('window.reopenTab', event, on)) return { kind: 'reopen' };
  if (pressed('window.closeTab', event, on)) return { kind: 'close' };
  if (pressed('window.splitBeside', event, on)) return { kind: 'split', direction: 'horizontal' };
  const digit = digitPressed('window', event, on);
  return digit === undefined ? undefined : { kind: 'tab', digit };
}

/** Whether a key press runs the agent's gate: ⌘⇧G on macOS, Ctrl+Shift+G elsewhere, where Ctrl+Shift is the window's chord. */
export function isRunGateKey(event: KeyPress, isMac = mac): boolean {
  return pressed('window.runGate', event, { isMac });
}

/** Run gate's shortcut as the platform writes it. */
export const runGateShortcut = (isMac = mac): string => keyText('window.runGate', isMac);

/** A press as the board's window hears it, once whatever has the focus has had it. */
type HeardPress = KeyPress & Pick<KeyboardEvent, 'defaultPrevented' | 'repeat'>;

/**
 * Whether ⌘W (Ctrl+Shift+W off macOS) closes the session window shown on the board: a press nothing took first, as a
 * tab's close in the window's panes takes it when the focus is there. From the board, the window's header or anywhere
 * else in the board's window, it closes the session window rather than the board's. A held key closes it once.
 */
export function closesShownWindow(event: HeardPress, isMac = mac): boolean {
  return !event.defaultPrevented && !event.repeat && pressed('window.closeTab', event, { isMac });
}

/** A tab that can't be closed: the tile's own, which is its agent or its shell's only tab, or a view that stays (a huddle's Board, a whiteboard). */
export type KeptTab = 'agent' | 'shell' | 'view';

const KEPT_NOTICES: Record<KeptTab, string> = {
  agent: "An agent's own tab can't be closed.",
  shell: "A shell's only tab can't be closed.",
  view: "This tab can't be closed.",
};

/** What the window says when the close key meets a tab that can't be closed. */
export const ownTabNotice = (kept: KeptTab): string => KEPT_NOTICES[kept];
