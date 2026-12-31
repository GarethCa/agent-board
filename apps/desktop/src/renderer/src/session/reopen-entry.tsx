// "Reopen closed tab" in a tab's right-click menu: the way to it without the key.
import { createContext, useContext } from 'react';
import { Undo2 } from 'lucide-react';
import { keysText } from '../keys/registry';
import type { MenuEntry } from '../ui';
import type { Reopen } from './use-reopening';

/** For a row drawn before its panes, or in a gallery. */
export const NOTHING_TO_REOPEN: Reopen = { can: false, reopen: () => {} };

/** The closed tabs of the window a row of tabs is in. */
export const ReopenContext = createContext<Reopen>(NOTHING_TO_REOPEN);

/** The row that reopens the last closed tab: dimmed with none to reopen, its key beside it where it has one. */
export function useReopenEntry(): MenuEntry {
  const { can, reopen } = useContext(ReopenContext);
  const key = keysText('window.reopenTab')[0];
  return { label: 'Reopen closed tab', icon: <Undo2 />, disabled: !can, ...(key === undefined ? {} : { shortcut: key }), onSelect: reopen };
}

/** A menu's rows with those `added` in a group of their own above the last, where what removes things is. */
export function aboveLastGroup(entries: readonly MenuEntry[], ...added: MenuEntry[]): MenuEntry[] {
  if (entries.length === 0 || added.length === 0) return [...entries, ...added];
  const last = entries.lastIndexOf('separator');
  return last === -1 ? [...entries, 'separator', ...added] : [...entries.slice(0, last), 'separator', ...added, ...entries.slice(last)];
}
