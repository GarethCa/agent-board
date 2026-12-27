// What an agent's menu does to its tile on the board, by the tile's node id: given by the board to its tiles and to the
// views open over it. A window with no board of its own has none, so no agent is on it.
import { createContext } from 'react';
import type { Reorder } from './editing/arrange';
import type { TileData } from './tile';

/** The tiles an agent's tile is linked to: the orchestrator that started it, and for a reviewer, its implementer. */
export type TileLinks = Pick<TileData, 'from' | 'implementer'>;

/** What the board does to a tile, by its node id, for the tile's menu. */
export interface TileMenuBoard {
  /** Opens Ask Claude about the tile alone. */
  askClaude(nodeId: string): void;
  /** Brings the tile forward or to the front, or sends it back, among the tiles. */
  restack(nodeId: string, how: Reorder): void;
  /** Whether a connector can start at the tile. */
  joinable(nodeId: string): boolean;
  /** Whether the agent `sessionId` has a tile on the board. */
  onBoard(sessionId: string): boolean;
  /** The tiles the tile of the agent `sessionId` is linked to; none when it has no tile on the board. */
  linksOf(sessionId: string): TileLinks;
  /** Waits for a click on what to join the tile to. */
  connectFrom(nodeId: string): void;
  /** Whether the tile is a lead pinned top-left in its shelved zone; undefined for any other tile. */
  leadPinned(nodeId: string): boolean | undefined;
  setLeadPinned(nodeId: string, pinned: boolean): void;
  /** Whether the tile was placed by hand in a zone with a layout rule, which skips it. */
  handPlaced(nodeId: string): boolean;
  /** Puts the tile placed by hand back under its zone's layout rule. */
  followRule(nodeId: string): void;
  /** Whether the tile is an ended agent in a Spine zone, whose ticket can be folded into the zone's Done line. */
  movableToDone(nodeId: string): boolean;
  /** Folds the ticket of the agent tile into its zone's Done line. */
  moveToDone(nodeId: string): void;
}

/** A board that has no agent's tile and does nothing. */
export const NO_TILE_BOARD: TileMenuBoard = {
  askClaude: () => {},
  restack: () => {},
  joinable: () => false,
  onBoard: () => false,
  linksOf: () => ({}),
  connectFrom: () => {},
  leadPinned: () => undefined,
  setLeadPinned: () => {},
  handPlaced: () => false,
  followRule: () => {},
  movableToDone: () => false,
  moveToDone: () => {},
};

export const TileMenuBoardContext = createContext<TileMenuBoard>(NO_TILE_BOARD);
