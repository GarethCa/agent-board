// Renaming a tab where it is: the menu a right-click on it opens, and the name field that stands in for its label.
import { Pencil, X } from 'lucide-react';
import { useContext, useEffect, useRef } from 'react';
import { NO_TILE_ACTIONS, TileActionsContext } from '../board/tile';
import { errorMessage } from '../../../shared/errors';
import { ContextMenu, EditableName, useRenaming, useToast, type MenuEntry } from '../ui';
import { useReopenEntry } from './reopen-entry';
import { useSideEntries } from './side-entries';
import type { TabName } from './tab-name';

/** The menu of a tab with none of its own: Rename, where it has a name to change, what an agent's screen does with its sides, then Reopen closed tab, and Close, where it closes. */
export function TabMenu({ id, label, at, onRename, onCloseTab, onClose }: { id: string; label: string; at: { x: number; y: number }; onRename?: (() => void) | undefined; onCloseTab?: (() => void) | undefined; onClose(): void }) {
  const rename: MenuEntry[] = onRename === undefined ? [] : [{ label: 'Rename', icon: <Pencil />, onSelect: onRename }];
  const close: MenuEntry[] = onCloseTab === undefined ? [] : [{ label: 'Close', icon: <X />, onSelect: onCloseTab }];
  const sides = useSideEntries(id);
  const group = (rows: MenuEntry[]): MenuEntry[] => (rows.length > 0 ? [...rows, 'separator'] : []);
  return <ContextMenu at={at} entries={[...group(rename), ...group(sides.entries), useReopenEntry(), ...close]} label={`${label}'s menu`} onClose={onClose} onCloseFocus={sides.onCloseFocus} />;
}

/** A tab's name, in place of its label while it is renamed: Enter or clicking away saves, Escape leaves it. `onDone` once the field closes. */
export function TabNameField({ name: { field, value, automatic }, maxLength, save, onDone }: { name: Pick<TabName, 'field' | 'value' | 'automatic'>; maxLength?: number; save(name: string): unknown; onDone(): void }) {
  const renaming = useRenaming(value, save, automatic !== undefined);
  const opened = useRef(false);
  useEffect(() => {
    if (renaming.editing) opened.current = true;
    else if (opened.current) onDone();
    else renaming.startSoon();
    // Only the field opening and closing matters.
  }, [renaming.editing]);
  return <EditableName className="session-tab-rename" value={value} renaming={renaming} label={field} placeholder={automatic} maxLength={maxLength} />;
}

/**
 * Saves a tab's name on what it names: a web page's through `nameWeb`, its window's own. The field is gone by the time a
 * save fails, so a toast says why, but for one through the board, which says so itself.
 */
export function useSaveTabName(nameWeb?: (id: string, name: string) => void): (target: TabName['target'], name: string) => Promise<void> {
  const { rename } = useContext(TileActionsContext);
  const toast = useToast();
  return async (target, name) => {
    if (target.kind === 'web') return nameWeb?.(target.id, name);
    try {
      await rename(target, name);
    } catch (error) {
      if (rename === NO_TILE_ACTIONS.rename) toast.show({ tone: 'error', message: `Could not rename: ${errorMessage(error)}` });
    }
  };
}
