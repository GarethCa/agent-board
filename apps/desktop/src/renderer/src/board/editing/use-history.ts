import { useCallback, useMemo, useRef } from 'react';
import type { ArrangeItemKind, ArrangePlacement, ArrangeSpacing, BoardItem, CleanUpUndo, Connector, FlowEdge, PaneLayout, ShellPlace, TileMove, UpdateItemParams, WindowOwner, Zone, ZoneLayout, ZoneLayoutChoice, ZoneSnapshot } from '@agent-board/daemon/protocol';
import type { Placement, Surface } from '@agent-board/daemon/window-layout';
import type { RenameTarget } from '../rename';
import { emptyHistory, merged, record, redo, undo, withoutLastCreation, type History, type States, type Step } from './history';

/**
 * What one board object was or became, for the undo history: an item, a connector or a flow edge whole, a zone's
 * layout or look, a zone as it was before it was deleted, a tile's place or size or whether it is unfolded from its chip, a tile's or pane's name, or where a shell or a pane of one is: a tab of
 * whose, at what order, or a tile on the board; a pane in a split as laid out, or alone in a shell; a pull request,
 * web or session tab in which window and where, or in none, with the window it is in at the other end of the
 * step, which it leaves when put back (`from`). Sessions
 * themselves are never in it: undo never starts, stops or sends to one, and moving a shell leaves its processes be.
 */
export type BoardState =
  | { type: 'item'; item: BoardItem }
  | { type: 'connector'; connector: Connector }
  | { type: 'flowEdge'; edge: FlowEdge }
  // `byHand`: whether the user had sized it (`Zone.sizedByHand`), put back with its size. Undefined from before that.
  | { type: 'zone'; layout: ZoneLayout; byHand?: boolean }
  | { type: 'zoneLook'; look: ZoneLook }
  | { type: 'zoneSpacing'; spacing: ArrangeSpacing }
  | { type: 'zoneLayoutChoice'; choice: ZoneLayoutChoice }
  // Where a zone's arrange puts its items of `kind`.
  | { type: 'zonePlacement'; kind: ArrangeItemKind; placement: ArrangePlacement }
  | { type: 'zoneGroup'; group: DissolvedGroup }
  // A Spine zone's tidy: before it, what puts the zone back as it was (`undo`); after it, the zone tidied (`null`).
  // `sessionId`: a Move to Done of that agent's ticket alone, done again as one.
  | { type: 'cleanUp'; undo: CleanUpUndo | null; sessionId?: string }
  // `handPlaced`: for the place a drag left, whether the tile was placed by hand there (undone, a tile that was not is
  // put back under its zone's layout rule). `free`: whether it was free in its zone's free area there. `putDown`: for
  // a drop, the expanded tiles open then (`PutDown`), so a redo puts it down beside them again.
  | { type: 'tile'; move: TileMove; handPlaced?: boolean; free?: boolean; putDown?: readonly string[] }
  | { type: 'tileSize'; size: { width: number; height: number } }
  | { type: 'unfolded'; open: boolean }
  | { type: 'name'; target: RenameTarget; name: string }
  | { type: 'shellPlace'; to: ShellPlace; order: number | null }
  | { type: 'panePlace'; in: { shellId: string; layout: PaneLayout } }
  | { type: 'panePlace'; alone: { shellId: string; to: ShellPlace } }
  | { type: 'surfacePlace'; surface: Surface; in: { owner: WindowOwner; placement?: Placement } | null; from: WindowOwner | null }
  // The huddle a whiteboard is a tab of, by its chat's session, or none; `from`, the one it is taken out of for it.
  | { type: 'whiteboardHuddle'; huddle: string | null; from: string | null }
  // Beside the making of a whiteboard's frame from its tab: the item and its whiteboard.
  | { type: 'whiteboardFrame'; itemId: string; whiteboardId: string };

/** What a zone's colour and fill opacity (null for the theme's own) were or became. */
export type ZoneLook = Pick<Zone, 'color' | 'fillOpacity'>;

/**
 * A zone before it was deleted: the zone itself, and where each of its tiles and items stood in it, so
 * that undoing the dissolve makes it again, under its own id, and puts them back, with the connectors it had. Nothing in it is a session: the tiles
 * are only moved.
 */
export interface DissolvedGroup {
  zone: ZoneSnapshot;
  tiles: { nodeId: string; at: { x: number; y: number } }[];
  items: { id: string; x: number; y: number }[];
  /** The connectors on the group itself, which go with it (the daemon deletes them with the zone). */
  connectors: Connector[];
}

/** The history's key for each kind of object. */
export const historyKey = {
  item: (id: string) => `item:${id}`,
  connector: (id: string) => `connector:${id}`,
  flowEdge: (id: string) => `flow-edge:${id}`,
  zone: (id: string) => `zone:${id}`,
  zoneLook: (id: string) => `zone-look:${id}`,
  zoneSpacing: (id: string) => `zone-spacing:${id}`,
  zoneLayoutChoice: (id: string) => `zone-layout-choice:${id}`,
  zonePlacement: (id: string, kind: ArrangeItemKind) => `zone-placement:${kind}:${id}`,
  zoneGroup: (id: string) => `zone-group:${id}`,
  cleanUp: (id: string) => `zone-clean-up:${id}`,
  tile: (nodeId: string) => `tile:${nodeId}`,
  tileSize: (nodeId: string) => `tile-size:${nodeId}`,
  unfolded: (nodeId: string) => `unfolded:${nodeId}`,
  shell: (id: string) => `shell:${id}`,
  pane: (sessionId: string) => `pane:${sessionId}`,
  surface: (key: string) => `surface:${key}`,
  whiteboardHuddle: (id: string) => `whiteboard-huddle:${id}`,
  whiteboardFrame: (itemId: string) => `whiteboard-frame:${itemId}`,
};

/** One object's change: its key, and what it was and became. */
export type Change = [key: string, before: BoardState | null, after: BoardState | null];

/** `item` with the change in `patch` made, as the daemon will make it: its data merged, not replaced. */
export function patched(item: BoardItem, patch: UpdateItemParams): BoardItem {
  return { ...item, ...patch, data: patch.data === undefined ? item.data : { ...item.data, ...patch.data } };
}

/** An item's change by `patch`, such as a restyle or a new kind of shape, for the undo history. */
export const itemChange = (item: BoardItem, patch: UpdateItemParams): Change => [
  historyKey.item(item.id),
  { type: 'item', item },
  { type: 'item', item: patched(item, patch) },
];

/** An item's delete, with the connectors that went with it, for the undo history: undone, it is made again with them. */
export const deleteChanges = (item: BoardItem, connectors: readonly Connector[]): Change[] => [
  [historyKey.item(item.id), { type: 'item', item }, null],
  ...connectors.map((connector): Change => [historyKey.connector(connector.id), { type: 'connector', connector }, null]),
];

/**
 * The undo step for an item an agent deleted (`item.removed` with `undo`), on the main board: one step, as the user's
 * own Delete is. None for any other removal, or one on a huddle's board, which has a history of its own.
 */
export function agentDeleteChanges(change: { type: string; undo?: { item: BoardItem; connectors: Connector[] } }): Change[] {
  if (change.type !== 'item.removed' || change.undo === undefined || change.undo.item.huddle !== null) return [];
  return deleteChanges(change.undo.item, change.undo.connectors);
}

/** The Undo of a delete the daemon holds for a while: not a step of the history, as the session is the daemon's to put back. */
export interface HeldUndo {
  id: string;
  /** How long it is good for. */
  heldMs: number;
  press(): void;
}

export interface BoardHistory {
  /**
   * Records changes the user made. Everything recorded in one task (one drop, one delete of a selection) is one step;
   * with `coalesce`, it merges into the last step with the same key made a moment before (the saves of one typing).
   * Changes made while undoing or redoing are not recorded.
   */
  record(changes: readonly Change[], coalesce?: string): void;
  /** Takes back the last step, or does the last undone one again; false if there was none. A held Undo comes first. */
  undo(): boolean;
  redo(): boolean;
  /** Takes back the last step past any held Undo, which stays ⌘Z's: what a step's own Undo presses. */
  undoStep(): boolean;
  /** The keys of the objects the last step changed, which `undoStep` would take back: none when there is none. */
  undoKeys(): ReadonlySet<string>;
  /** Forgets the last step if all it did was make `key`'s object, for one made and at once taken away; true if it did. */
  forgetCreation(key: string): boolean;
  /** ⌘Z presses this delete's Undo, once, while it is good and nothing on the board has been edited since. */
  holdUndo(held: HeldUndo): void;
  /** The held Undo with this id is no longer ⌘Z's: it was pressed in its message, or its delete was refused. */
  dropUndo(id: string): void;
}

/**
 * The board's undo history: in this window only, kept in memory. `apply` puts the objects back as given, by
 * calling the board's own actions, whose records are ignored meanwhile.
 */
export function useHistory(apply: (states: States<BoardState>) => void): BoardHistory {
  const history = useRef<History<BoardState>>(emptyHistory());
  /** What this task has recorded so far, recorded as one step once the task is over. */
  const pending = useRef<Step<BoardState>>(undefined);
  const replaying = useRef(false);
  /** The deletes ⌘Z can put back, the last one last: emptied by any board edit since. */
  const held = useRef<readonly (HeldUndo & { until: number })[]>([]);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  const flush = useCallback(() => {
    if (pending.current === undefined) return;
    history.current = record(history.current, pending.current);
    pending.current = undefined;
  }, []);

  return useMemo<BoardHistory>(() => {
    const lastHeld = () => {
      held.current = held.current.filter(({ until }) => until > performance.now());
      return held.current.at(-1);
    };
    const dropUndo = (id: string) => void (held.current = held.current.filter((each) => each.id !== id));
    const replay = (result: ReturnType<typeof undo<BoardState>>) => {
      if (result === undefined) return false;
      history.current = result.history;
      replaying.current = true;
      try {
        applyRef.current(result.apply);
      } finally {
        replaying.current = false;
      }
      return true;
    };
    const undoStep = () => {
      flush();
      return replay(undo(history.current));
    };
    return {
      record(changes, coalesce) {
        if (replaying.current || changes.length === 0) return;
        held.current = [];
        const step: Step<BoardState> = {
          before: new Map(changes.map(([key, before]) => [key, before])),
          after: new Map(changes.map(([key, , after]) => [key, after])),
          coalesce,
          at: performance.now(),
        };
        if (pending.current === undefined) queueMicrotask(flush);
        pending.current = pending.current === undefined ? step : merged(pending.current, step);
      },
      undo() {
        const last = lastHeld();
        if (last !== undefined) {
          dropUndo(last.id);
          last.press();
          return true;
        }
        return undoStep();
      },
      undoStep,
      redo() {
        flush();
        const redone = replay(redo(history.current));
        if (redone) held.current = [];
        return redone;
      },
      undoKeys() {
        const last = pending.current ?? history.current.done.at(-1);
        return new Set(last === undefined ? [] : last.before.keys());
      },
      forgetCreation(key) {
        flush();
        const before = history.current;
        history.current = withoutLastCreation(before, key);
        return history.current !== before;
      },
      holdUndo: (undo) => void (held.current = [...held.current, { ...undo, until: performance.now() + undo.heldMs }]),
      dropUndo,
    };
  }, [flush]);
}
