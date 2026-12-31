// The platform's command key: ⌘ on macOS, Ctrl elsewhere, for the app's own shortcuts and how they are written.
import { chordPressed, isMac as mac, pressed } from './registry';

export { isMac } from './registry';

/** Whether the platform's command key is held in `event`. */
export function commandKey(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean {
  return mac ? event.metaKey : event.ctrlKey;
}

/** Whether `event` asks to undo (⌘Z) or redo (⇧⌘Z, or ⌘Y): the board's history keys, wherever they are pressed. */
export function historyStep(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'>): 'undo' | 'redo' | undefined {
  if (pressed('edit.undo', event)) return 'undo';
  return pressed('edit.redo', event) ? 'redo' : undefined;
}

/** A dialog or a menu, whose keys are their own. */
export const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** Whether the focus is in a dialog or a menu, whose keys are their own. */
export function inOverlay(): boolean {
  return document.activeElement?.closest(OVERLAYS) != null;
}

/** The key that turns the wheel into a zoom on the board, as React Flow names it: the command key. */
export const ZOOM_KEY = mac ? 'Meta' : 'Control';

type ShortcutEvent = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'>;

/** A session window's shortcut as the platform writes it: `⌘T`, or `Ctrl+Shift+T`. */
export function withWindowShortcut(key: string, isMac = mac): string {
  return isMac ? `⌘${key}` : `Ctrl+Shift+${key}`;
}

type Arrow = 'left' | 'right' | 'up' | 'down';

const ARROWS: Partial<Record<string, Arrow>> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

/**
 * Which way a session window's focus moves between its panes: ⌘⌥ and an arrow on macOS; elsewhere
 * Ctrl+Shift+Alt and an arrow, as Ctrl+arrow and Ctrl+Shift+arrow move and select by word in a terminal. Undefined for
 * any other key.
 */
export function paneFocusShortcut(event: ShortcutEvent, isMac = mac): Arrow | undefined {
  const direction = ARROWS[event.code];
  if (direction === undefined || !event.altKey) return undefined;
  const held = isMac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey && !event.metaKey;
  return held ? direction : undefined;
}

/**
 * Which way the tab shown moves between the sides of an agent's screen: ⌃⌘ and an arrow on macOS; elsewhere Shift+Alt and
 * an arrow, as Ctrl+Alt and Super with one are the desktop's. Undefined for any other key.
 */
export function paneMoveShortcut(event: ShortcutEvent, isMac = mac): Arrow | undefined {
  const direction = ARROWS[event.code];
  return direction !== undefined && chordPressed({ mod: 'move', code: event.code }, event, isMac) ? direction : undefined;
}

/** The pane focus shortcut as the platform writes it: `⌘⌥←`, or `Ctrl+Shift+Alt+←`. */
export function withPaneFocusShortcut(arrow: string, isMac = mac): string {
  return isMac ? `⌘⌥${arrow}` : `Ctrl+Shift+Alt+${arrow}`;
}
