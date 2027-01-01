import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { BoardItemKind } from '@agent-board/daemon/protocol';
import type { PointerMode } from '../chrome/toolbar-parts';
import { inOverlay } from '../keys';
import { useEscStep, type EscPress } from '../keys/esc-ladder';
import { pressed } from '../keys/registry';
import { boardKey, CONTROLS, escapeCollapsesFront } from './board-shortcuts';
import { pickedTile } from './tile-attention';
import { OPEN_TILE_WINDOW_PATH, tileOpenAction, type ClickOpens } from './click-opens';
import type { SelectionSummary } from './editing/use-editing';
import { isItemNode } from './items/items';
import { isSessionTile } from './tiles';
import type { TileActions } from './tile';
import type { ArmedTool } from './ToolOverlay';
import { isTyping } from '../keys/typing';

interface BoardShortcutsOptions {
  loaded: boolean;
  /** The tool armed for the next click or drag, which Escape puts down. */
  tool: ArmedTool | undefined;
  setTool: Dispatch<SetStateAction<ArmedTool | undefined>>;
  /** A tool's key was pressed: arms it, or puts it down if it is the one armed. */
  toolKey(tool: ArmedTool): void;
  /** Puts the armed tool down, adding nothing. */
  cancelTool(): void;
  pickMode(mode: PointerMode): void;
  createItem(kind: BoardItemKind, centre: { x: number; y: number }): string;
  /** Where the pointer is on the screen, while it is over the board. */
  pointer: RefObject<{ x: number; y: number } | undefined>;
  boardCentre(): { x: number; y: number };
  screenToFlowPosition(point: { x: number; y: number }): { x: number; y: number };
  /** Collapses the expanded tile in front, if any. */
  collapseFrontTile(): void;
  selection(): SelectionSummary;
  clickOpens: ClickOpens;
  tileActions: TileActions;
  /** The tile F2 or the context menu asked to rename, until it opens its field: the keys are its name's meanwhile. */
  renameRequest: string | undefined;
  requestRename(nodeId: string): void;
  /** Cycles which connections are drawn. */
  cycleConnections(): void;
  /** Opens the shape palette at `at` on the screen: where the pointer is, or undefined when it is off the board. */
  openQuickInsert(at: { x: number; y: number } | undefined): void;
  /** Opens the keyboard cheat sheet. */
  openCheatSheet(): void;
  /** Arranges the board's zones and loose tiles. */
  arrangeBoard(): void;
  /** Adds a simulator tile, or flies to the one already showing the device. */
  addSimulator(): void;
  /** Starts typing in the shape with `nodeId`. */
  typeInShape(nodeId: string): void;
}

/** The board's own keys: N, the tool keys, V, B, H, ⇧E, / and Escape; F2 to rename the one tile selected; and Enter to open it, or to type in a shape. */
export function useBoardShortcuts({
  loaded,
  tool,
  setTool,
  toolKey,
  cancelTool,
  pickMode,
  createItem,
  pointer,
  boardCentre,
  screenToFlowPosition,
  collapseFrontTile,
  selection,
  clickOpens,
  tileActions,
  renameRequest,
  requestRename,
  cycleConnections,
  openQuickInsert,
  openCheatSheet,
  arrangeBoard,
  addSimulator,
  typeInShape,
}: BoardShortcutsOptions) {
  // N adds a note at the pointer (K a steps card, Q a queue; I a simulator, or flies to it), or in the middle of the board when the pointer is off it. T, S, Z, A and ` arm the
  // text, shape, zone, agent and shell tools; Escape puts the armed one down. V selects and moves, B box-selects, H pans.
  // / puts any tool down and opens the shape palette at the pointer. ? opens the cheat sheet. ⇧L arranges the board.
  // Read at each press, as it is new at each render.
  const latestToolKey = useRef(toolKey);
  useEffect(() => {
    latestToolKey.current = toolKey;
  });
  useEffect(() => {
    if (!loaded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = boardKey(event);
      if (shortcut === undefined) return;
      // Escape is the ladder's: the steps below.
      if (shortcut.kind === 'escape') return;
      // A popover or menu has the keyboard (a Needs-you button, say): its keys are its own, not the board's.
      if (inOverlay()) return;
      // F2 has asked a tile to open its name field, which is yet to take the keys: they are the name's, not a shortcut.
      if (renameRequest !== undefined) return;
      event.preventDefault();
      if (shortcut.kind === 'note' || shortcut.kind === 'steps' || shortcut.kind === 'queue') {
        const kind = shortcut.kind === 'note' ? 'sticky' : shortcut.kind;
        createItem(kind, pointer.current === undefined ? boardCentre() : screenToFlowPosition(pointer.current));
      }
      else if (shortcut.kind === 'tool') latestToolKey.current(shortcut.tool);
      else if (shortcut.kind === 'connections') cycleConnections();
      else if (shortcut.kind === 'cheatSheet') openCheatSheet();
      else if (shortcut.kind === 'arrangeBoard') arrangeBoard();
      else if (shortcut.kind === 'simulator') addSimulator();
      else if (shortcut.kind === 'insert') {
        setTool(undefined);
        openQuickInsert(pointer.current);
      }
      else pickMode(shortcut.mode);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loaded, setTool, renameRequest, createItem, pointer, boardCentre, screenToFlowPosition, pickMode, cycleConnections, openQuickInsert, openCheatSheet, arrangeBoard, addSimulator]);

  // Escape, not typing: puts the armed tool down, even with a menu taking the same press; or else, with the board (or
  // nothing) focused, not a menu or dialog (which close on their own Escape) nor the tile ⌘K gave the focus, collapses
  // the expanded tile in front.
  const boardEscape = (event: EscPress) => loaded && boardKey(event as KeyboardEvent)?.kind === 'escape';
  useEscStep('tool', (event) => boardEscape(event) && tool !== undefined, cancelTool);
  useEscStep(
    'frontTile',
    (event) => boardEscape(event) && escapeCollapsesFront(document.activeElement, pickedTile()),
    () => collapseFrontTile(),
  );

  // F2 renames the one agent or shell tile selected; its field opens where it is drawn (compact or expanded). Not from a
  // pop-up or dialog over the board: the tile is behind it.
  useEffect(() => {
    if (!loaded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('tile.rename', event) || event.metaKey || event.ctrlKey || isTyping(event) || inOverlay()) return;
      const { nodes, renamable } = selection();
      if (!renamable) return;
      event.preventDefault();
      requestRename(nodes[0]!.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loaded, selection, requestRename]);

  // Enter opens the one agent or shell tile selected, as a double-click does, or starts typing in the one shape.
  useEffect(() => {
    if (!loaded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('tile.open', event) || event.metaKey || event.ctrlKey || isTyping(event)) return;
      // A focused control (a tile's button, a menu item) takes its own Enter, and so does anything in a window or dialog
      // open over the board (the selected tile is behind it). Only the board itself, or a tile on it, opens a tile.
      const target = event.target as HTMLElement;
      if (target.closest(CONTROLS) !== null || document.querySelector('[role="dialog"]') !== null) return;
      if (target !== document.body && target.closest('.react-flow') === null) return;
      const [node, ...rest] = selection().nodes;
      // A shape takes typing; a steps card takes its own keys, for its answers, and a to-do list for its lines.
      if (node !== undefined && rest.length === 0 && isItemNode(node) && (node.data.item.kind === 'shape' || node.data.item.kind === 'steps' || node.data.item.kind === 'todo')) {
        event.preventDefault();
        return typeInShape(node.id);
      }
      if (node === undefined || rest.length > 0 || !isSessionTile(node) || node.data.expanded === true) return;
      event.preventDefault();
      const opens = tileOpenAction(clickOpens, { hasWindow: node.data.external === undefined, agent: node.data.agent !== undefined });
      if (opens === 'popup' && node.data.agent !== undefined) tileActions.popUp(node.data.agent, OPEN_TILE_WINDOW_PATH);
      else if (opens === 'window') tileActions.maximise(node.data, OPEN_TILE_WINDOW_PATH);
      else tileActions.expand(node.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loaded, selection, clickOpens, tileActions, typeInShape]);
}
