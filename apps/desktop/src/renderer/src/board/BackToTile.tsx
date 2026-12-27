import type { RefObject } from 'react';
import { X } from 'lucide-react';
import { leaveToTile } from '../keys/escape-hatch';
import { IconButton } from '../ui';
import { useBoardCommands } from './commands';

/** What × says, on every view bigger than a tile: it must not read as ending the session. */
const BACK_TO_TILE_TIP = 'Back to its tile; the session keeps running';

/**
 * The × of a view bigger than a tile (an expanded tile, a session window): back to the tile, which is left the board's
 * one selection, with the focus on it so the board's keys reach it after. It means that one thing everywhere, sits last
 * in its view's header, and no tile has one, so it has one name everywhere. `leave` collapses or closes the view.
 * `label` and `tooltip` are for a view with no one tile to go back to.
 */
export function BackToTileButton({ from, leave, label = 'Back to its tile', tooltip = BACK_TO_TILE_TIP }: { from: RefObject<HTMLElement | null>; leave: () => void; label?: string; tooltip?: string }) {
  const board = useBoardCommands();
  return (
    <IconButton
      icon={<X />}
      size="sm"
      className="back-to-tile"
      data-testid="back-to-tile"
      aria-label={label}
      tooltip={tooltip}
      onClick={() => leaveToTile(from.current, leave, board.selectNode)}
    />
  );
}
