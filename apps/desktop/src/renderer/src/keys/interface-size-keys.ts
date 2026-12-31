// The interface size keys: ⌘+ ⌘- ⌘0 step the Interface size setting, with the focus anywhere but in a terminal.
import type { AgentBoardApi } from '../../../preload/api';
import { steppedInterfaceSize, type SizeChange } from '../../../shared/interface-size';
import { interfaceSizePress, type PressOptions } from './registry';

/**
 * A window's handler for the keys. Each press waits for the one before it and steps from the size main then has, so quick
 * presses each count, and one made as the window opens steps from the saved size.
 */
export function interfaceSizeKeys(api: Pick<AgentBoardApi['interfaceSize'], 'get' | 'set'>, failed: (error: unknown) => void, options?: PressOptions) {
  let last = Promise.resolve();
  const step = async (change: SizeChange) => {
    const size = await api.get();
    const next = steppedInterfaceSize(size, change);
    if (next !== size) await api.set(next);
  };
  return (event: KeyboardEvent) => {
    const change = interfaceSizePress(event, options);
    // In a terminal they size its text.
    if (change === undefined || (event.target as Element | null)?.closest?.('.xterm') != null) return;
    event.preventDefault();
    event.stopPropagation();
    // A held key steps once: the whole range would go by in a blink.
    if (!event.repeat) last = last.then(() => step(change)).catch(failed);
  };
}
