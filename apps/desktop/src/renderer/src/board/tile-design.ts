// Which design draws an agent's tile, a Settings choice kept in localStorage so every window hears it change: Porthole,
// the default, Classic or Shelf. The glance designs draw
// the same facts (glance-tile.ts) and differ only in how they look.
import { useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';

export const TILE_DESIGNS = ['current', 'porthole', 'shelf'] as const;
export type TileDesign = (typeof TILE_DESIGNS)[number];

/** The designs Settings offers, in its order: the default first. */
export const TILE_DESIGN_CHOICES: readonly TileDesign[] = ['porthole', 'current', 'shelf'];

/** The design a window draws before one is picked. */
const DEFAULT_TILE_DESIGN: TileDesign = 'porthole';

const offered = (value: string | null | undefined): TileDesign | undefined => TILE_DESIGN_CHOICES.find((design) => design === value);

/**
 * The design before one is picked: Porthole, unless the window's query names another. Only an unpackaged build's main
 * process puts one there, so the end-to-end specs written for today's tile keep it.
 */
export const defaultTileDesign = (search: string): TileDesign => offered(new URLSearchParams(search).get('tileDesign')) ?? DEFAULT_TILE_DESIGN;

const WINDOW_DEFAULT = defaultTileDesign(typeof location === 'undefined' ? '' : location.search);

/** The stored design, or the default for none or one Settings doesn't offer (the switch would show nothing picked). */
export const tileDesignOf = (value: string | undefined, fallback: TileDesign = WINDOW_DEFAULT): TileDesign => offered(value) ?? fallback;

const stored = storedValue('agent-board.tile-design');

/** Keeps the pick, today's design too, so it sticks whatever the default is. */
export function setTileDesign(design: TileDesign): void {
  stored.set(design);
}

/** The design now, and its changes here or in another window, for what outlives every component. */
export const tileDesignNow = (): TileDesign => tileDesignOf(stored.get());
export const onTileDesign = stored.subscribe;

/** The design picked, heard in every window as it changes. With no window (a server render, as tests do), today's. */
export function useTileDesign(): TileDesign {
  // The server snapshot is today's design, not the default, on purpose: tiles rendered to markup with no window (the
  // unit tests) keep drawing today's tile. The app itself never renders on a server, so it always reads the default.
  return useSyncExternalStore(stored.subscribe, () => tileDesignOf(stored.get()), () => 'current');
}
