import { TILE_SIZES_VIEW_KEY, UNFOLDED_VIEW_KEY, unfoldedFrom } from './board-layout.ts';
import type { BoardLook, DaemonEvent, DaemonMethods } from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

/** The view state key the app keeps its picks of how the board is drawn under (`BoardLook`): its tile design, characters and appearance. */
export const BOARD_LOOK_VIEW_KEY = 'boardLook';

const KEYS: readonly string[] = [BOARD_LOOK_VIEW_KEY, TILE_SIZES_VIEW_KEY, UNFOLDED_VIEW_KEY];

/** A pick's id, as the app names its designs, styles and themes: nothing else saved under the key is told. */
const ID = /^[a-z][a-z0-9-]{0,39}$/;
/** The longest a tile's or an agent's id may be, in characters. */
const MAX_TILE_ID = 128;
/** The largest side a tile may have, in px: far over what the app lets one be resized to. */
const MAX_SIDE = 4096;

const fieldsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const idOf = (value: unknown): string | undefined => (typeof value === 'string' && ID.test(value) ? value : undefined);
const isSide = (value: unknown): value is number => typeof value === 'number' && value > 0 && value <= MAX_SIDE;
const isTileId = (id: string): boolean => /^(agent|shell|external):[A-Za-z0-9_:-]+$/.test(id) && id.length <= MAX_TILE_ID;

/** The board's look from the values saved for it, which any client may have written: only what is well formed is told. */
export function boardLookFrom(saved: { look: unknown; sizes: unknown; unfolded: unknown }): BoardLook {
  const { tileDesign, characters, appearance } = fieldsOf(saved.look);
  const { mode, theme } = fieldsOf(appearance);
  const [design, style, themeId] = [idOf(tileDesign), idOf(characters), idOf(theme)];
  return {
    ...(design === undefined ? {} : { tileDesign: design }),
    ...(style === undefined ? {} : { characters: style }),
    ...((mode === 'light' || mode === 'dark' || mode === 'system') && themeId !== undefined ? { appearance: { mode, theme: themeId } } : {}),
    tileSizes: Object.entries(fieldsOf(saved.sizes)).flatMap(([tile, size]) => {
      const { width, height } = fieldsOf(size);
      return isTileId(tile) && isSide(width) && isSide(height) ? [{ tile, width, height }] : [];
    }),
    unfolded: unfoldedFrom(saved.unfolded).filter(isTileId),
  };
}

export interface BoardLookHost {
  handlers<Context>(): RpcHandlers<Pick<DaemonMethods, 'look.get'>, Context>;
  /** Tells every client if saving `key` changed the look. */
  viewSaved(key: string): void;
}

/**
 * `look.get`: how the app draws the board, for a client that draws it too and may not read the rest of the view state.
 * `saved` reads one of its values. It answers at once, as `remote.snapshot` needs.
 */
export function createBoardLook(saved: (key: string) => unknown, broadcast: (event: DaemonEvent) => void): BoardLookHost {
  const look = () => boardLookFrom({ look: saved(BOARD_LOOK_VIEW_KEY), sizes: saved(TILE_SIZES_VIEW_KEY), unfolded: saved(UNFOLDED_VIEW_KEY) });
  let told = JSON.stringify(look());
  return {
    handlers: () => ({ 'look.get': look }),
    viewSaved(key) {
      if (!KEYS.includes(key)) return;
      const now = look();
      const text = JSON.stringify(now);
      if (text === told) return;
      told = text;
      broadcast({ type: 'boardLook.updated', look: now });
    },
  };
}
