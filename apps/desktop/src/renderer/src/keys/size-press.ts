// The size keys, ⌘+ ⌘- ⌘0: a terminal's text with the focus in one (session/TerminalPane.tsx), the interface's anywhere
// else (interface-size-keys.ts). One reading of the press, so the two can't differ.
import type { SizeChange } from '../../../shared/interface-size';

/** What a key does to the size, if it is one of the size keys with the command key held. */
export function sizeKey(key: string | undefined): SizeChange | undefined {
  if (key === '+' || key === '=') return 'bigger';
  if (key === '-' || key === '_') return 'smaller';
  if (key === '0') return 'reset';
  return undefined;
}

type SizeEvent = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'> & { key?: string; code?: string };

/**
 * What a key press does to the size: ⌘+ ⌘- ⌘0 on macOS. Elsewhere Ctrl+Shift, as plain Ctrl+- is undo in Claude Code
 * and readline (Ctrl+_), so the keys are read by `code` (Shift changes `key`).
 */
export function sizePress(event: SizeEvent, mac: boolean): SizeChange | undefined {
  if (event.altKey) return undefined;
  if (mac) return event.metaKey && !event.ctrlKey ? sizeKey(event.key) : undefined;
  if (!event.ctrlKey || !event.shiftKey || event.metaKey) return undefined;
  if (event.code === 'Equal' || event.code === 'NumpadAdd') return 'bigger';
  if (event.code === 'Minus' || event.code === 'NumpadSubtract') return 'smaller';
  return event.code === 'Digit0' || event.code === 'Numpad0' ? 'reset' : undefined;
}
