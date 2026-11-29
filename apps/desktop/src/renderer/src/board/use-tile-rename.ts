import { useRenaming, useSlowClickRename, type Renaming } from '../ui';
import type { NameClicks } from '../ui/slow-click';
import { useRenameRequest } from './rename';

/**
 * A tile's name, renamed in place: its field's state, saved with `save`; opened when the board asks for this tile
 * (`nodeId`) to be renamed, from F2 or its context menu; and opened by a slow click on the name of a tile that is
 * `selected`, as in Finder; a tile that can't be selected (a start tile) passes false. Its ⋯ menu's Rename opens it
 * with `renaming.startSoon`.
 */
export function useTileRename(nodeId: string, name: string, save: (name: string) => unknown, selected: boolean): { renaming: Renaming; clicks: NameClicks } {
  const renaming = useRenaming(name, save);
  useRenameRequest(nodeId, renaming);
  const clicks = useSlowClickRename(renaming, selected);
  return { renaming, clicks };
}
