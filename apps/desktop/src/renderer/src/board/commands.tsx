import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type { Surface } from '@agent-board/daemon/window-layout';

/** An agent's or a shell's tile, by its agent's session id or its shell's id. */
export interface TileRef {
  kind: 'agent' | 'shell';
  id: string;
}

/** What the rest of the window can ask the board to do: the board menu's session list, and ⌘K. */
export interface BoardCommands {
  /** Brings the tile the session belongs to into view and selects it. */
  focusSession(sessionId: string): void;
  /** Makes the board node `nodeId` (a tile) the one selection, where it is: nothing moves. */
  selectNode(nodeId: string): void;
  /** Brings the board item (a clock, a queue) into view and selects it. */
  showItem(itemId: string): void;
  /** Opens the window of the tile the session belongs to; false if it belongs to none the board has. */
  openSession(sessionId: string): boolean;
  /**
   * Flies the board to the tile, centred at a size to read (jumps, with reduced motion), pulses it and selects it. Each
   * of these returns false when the board has no such tile or zone, and nothing happened. `focus`: the keyboard goes to
   * the tile once it is there, if nothing else has it then (⌘K's pick, for Esc to be the tile's, not the board's).
   */
  showTile(tile: TileRef, options?: { focus?: boolean }): boolean;
  /** Opens the tile as a double-click on it does: an agent's pop-up, its session window, or expanded in place, as the setting says. */
  openTile(tile: TileRef): boolean;
  /**
   * Pops the agent's tile up in the pop-up's place, or brings its window forward if it is popped out. False for what
   * didn't: a shell, an agent the board doesn't have, or a tile (or a helper's huddle) pinned expanded, brought to the
   * front where it is kept.
   */
  popUpIn(tile: TileRef): boolean;
  /** Closes the pop-up, if one is up. */
  closePopUp(): void;
  /** Uncovers the board: closes the pop-up, if one is up, and minimises the session window shown on the board to the dock. */
  uncover(): void;
  /**
   * Opens a pull request, page or session picked in ⌘K on the board, with nothing open: in the window of the agent whose
   * pull request it is, or `beside` (⌘↵) the agent selected, in a pane of its own there; else a pull request or page in
   * a window of its own. False for a session with nothing to be beside, for the caller to open on its own.
   */
  openSurface(surface: Surface, beside: boolean): boolean;
  /** Whether ⌘↵ on the board opens the surface beside an agent's session, in a pane of its own, rather than as ↵ does. */
  opensBeside(surface: Surface): boolean;
  /** Brings the zone into view. */
  showZone(zoneId: string): boolean;
  /** Opens the huddle's own board and shows the item on it. */
  showHuddleItem(huddle: string, itemId: string): void;
  /** Makes a whiteboard and puts it in the middle of the board. */
  newWhiteboard(): void;
  /** Whether there is a zone a new agent can start in from ⌘K. */
  canStartAgent(): boolean;
  /** Opens New agent with the name filled in: in the zone, if it can start there, else the one the board picks. */
  newAgentNamed(name: string, zoneId: string | null): void;
  /** Opens the prompt box of a crew from the prefab named, in the zone or the one in view; with no name, the library; with `describe`, Describe a crew. */
  startCrew(prefab: string | null, zoneId: string | null, describe?: boolean): void;
}

const BoardCommandsContext = createContext<RefObject<BoardCommands | undefined>>({ current: undefined });

/** Holds the board's commands for the components beside it. */
export function BoardCommandsProvider({ children }: { children: ReactNode }) {
  const commands = useRef<BoardCommands>(undefined);
  return <BoardCommandsContext value={commands}>{children}</BoardCommandsContext>;
}

/** The board's commands; each does nothing until the board has loaded. */
export function useBoardCommands(): BoardCommands {
  const commands = useContext(BoardCommandsContext);
  return useMemo(
    () => ({
      focusSession: (sessionId) => commands.current?.focusSession(sessionId),
      selectNode: (nodeId) => commands.current?.selectNode(nodeId),
      showItem: (itemId) => commands.current?.showItem(itemId),
      openSession: (sessionId) => commands.current?.openSession(sessionId) ?? false,
      showTile: (tile, options) => commands.current?.showTile(tile, options) ?? false,
      openTile: (tile) => commands.current?.openTile(tile) ?? false,
      popUpIn: (tile) => commands.current?.popUpIn(tile) ?? false,
      closePopUp: () => commands.current?.closePopUp(),
      uncover: () => commands.current?.uncover(),
      openSurface: (surface, beside) => commands.current?.openSurface(surface, beside) ?? false,
      opensBeside: (surface) => commands.current?.opensBeside(surface) ?? false,
      showZone: (zoneId) => commands.current?.showZone(zoneId) ?? false,
      showHuddleItem: (huddle, itemId) => commands.current?.showHuddleItem(huddle, itemId),
      newWhiteboard: () => commands.current?.newWhiteboard(),
      canStartAgent: () => commands.current?.canStartAgent() ?? false,
      newAgentNamed: (name, zoneId) => commands.current?.newAgentNamed(name, zoneId),
      startCrew: (prefab, zoneId, describe) => commands.current?.startCrew(prefab, zoneId, describe),
    }),
    [commands],
  );
}

/** Makes `commands` the board's, while the calling component is mounted. */
export function useProvideBoardCommands(commands: BoardCommands | undefined): void {
  const holder = useContext(BoardCommandsContext);
  useEffect(() => {
    holder.current = commands;
    return () => {
      holder.current = undefined;
    };
  }, [holder, commands]);
}
