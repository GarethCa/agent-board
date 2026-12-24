// An open whiteboard as the user draws on it: what is selected, dragged and typed in, and the saves those come to. The
// sheet draws what it answers; the board's own nodes and lines ask through the actions it gives them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Edge, EdgeChange, NodeChange } from '@xyflow/react';
import type { UpdateItemParams, WhiteboardItem, WhiteboardOp, WhiteboardView } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import type { ConnectorActions, ConnectorLabelPlace } from '../board/connectors/actions';
import { CONNECTOR_EDGE_PREFIX } from '../board/connectors/endpoints';
import type { ItemActions } from '../board/items/items';
import type { Point } from '../geometry';
import { useToast } from '../ui';
import { createConverting } from './converting';
import { blockBehind, shownItems } from './mermaid-shapes';
import { createFirstDrawings } from './first-drawing';
import { lineEdit, type AddedOp } from './sheet-drawing';
import { createSheetEditing, type SheetNews } from './sheet-editing';
import { editingIds, itemIdOf, liveNodes, movesOf, nodeIdOf, NOTHING_LIVE, onlySelected, selectedIds, stillThere, withChanges, withoutBoxes, type Live } from './sheet-live';
import { fittedItems, sheetEdges, sheetNodes, withFit, type Fitted, type SheetNode } from './sheet-nodes';

/** The kinds typed in where they are, with Enter or a double-click. A line's label is too, as a line. */
const TYPED = new Set<WhiteboardItem['kind']>(['shape', 'sticky', 'text', 'section', 'mermaid', 'markdown', 'code']);

/** Opens a link on a sheet in the browser. */
export function useOpenLink(): (url: string) => void {
  const toast = useToast();
  return useCallback((url) => void window.agentBoard.trackers.openLink(url).catch((error: unknown) => toast.show({ tone: 'error', message: `Could not open the link: ${errorMessage(error)}` })), [toast]);
}

/** What the board's node asks to change, as a whiteboard's edit has it. */
function editOf({ id, x, y, width, height, z, rotation, data }: UpdateItemParams): WhiteboardOp {
  const place = Object.entries({ x, y, width, height, z, rotation }).filter(([, value]) => value !== undefined);
  return { op: 'edit', id, ...Object.fromEntries(place), ...(data !== undefined && { data }) };
}

/**
 * `view` to draw on. `focus` gives the keys back to the sheet, as what had them goes: with `lost`, only if nothing else
 * took them.
 */
export function useSheetEditing(view: WhiteboardView, focus: (lost?: 'lost') => void) {
  const toast = useToast();
  // `show` answers to the render now up; one made before the first render has nothing to draw yet.
  const shown = useRef<() => void>(() => {});
  const latest = useRef<{ put(next: Live): void; focus: typeof focus }>({ put: () => {}, focus });
  const [{ editing, converting }] = useState(() => {
    const toastId = (about: string) => `whiteboard:${view.whiteboard.id}:${about}`;
    const say = ({ message, tone, about, useMine, tryAgain, closed }: SheetNews) =>
      void toast.show({
        message,
        tone,
        ...(about !== undefined && { id: toastId(about) }),
        ...(useMine && { action: { label: 'Use mine', onClick: useMine } }),
        ...(tryAgain && { action: { label: 'Try again', onClick: tryAgain } }),
        // Whichever of its buttons was pressed goes with it, and the next key would be the board's behind the sheet.
        onDismissed: () => {
          closed?.();
          latest.current.focus();
        },
      });
    const made = createSheetEditing({
      id: view.whiteboard.id,
      api: window.agentBoard.whiteboards,
      show: () => shown.current(),
      say,
      unsay: (about) => toast.dismiss(toastId(about)),
    });
    made.take(view);
    const pick = (ids: readonly string[]) => {
      latest.current.put(onlySelected(ids));
      latest.current.focus();
    };
    return { editing: made, converting: createConverting({ editing: made, say, pick }) };
  });
  const [firstDrawings] = useState(() => createFirstDrawings(editing));
  const [saved, setSaved] = useState(() => editing.items());
  const [fitted, setFitted] = useState<Fitted>(new Map());
  const [live, setLive] = useState<Live>(NOTHING_LIVE);
  const [label, setLabel] = useState<{ id: string; place: ConnectorLabelPlace }>();
  const typedIn = editingIds(live).join(' ');
  const items = useMemo(() => shownItems(fittedItems(saved, fitted), typedIn.split(' ')), [saved, fitted, typedIn]);

  // As they are now, for what comes between renders: several changes a frame, a save from a timer.
  const now = useRef({ items, live });
  now.current.items = items;
  const put = (next: Live) => {
    if (next === now.current.live) return;
    now.current.live = next;
    setLive(next);
  };
  shown.current = () => {
    setSaved(editing.items());
    // A block that shapes now stand in for is no longer picked: a delete would take it unseen.
    put(stillThere(now.current.live, shownItems(editing.items(), editingIds(now.current.live))));
  };
  useLayoutEffect(() => editing.take(view), [editing, view]);

  // Once it is drawn: an editor that goes saves its last words as it does, which are still part of that typing.
  const typing = [...editingIds(live), ...(label === undefined ? [] : [label.id])].join(' ');
  const typed = useRef<string[]>([]);
  useEffect(() => {
    const ids = typing === '' ? [] : typing.split(' ');
    for (const id of ids) if (!typed.current.includes(id)) editing.startTyping(id);
    for (const id of typed.current) {
      if (ids.includes(id)) continue;
      editing.stopTyping(id);
      converting.typingEnded(id);
    }
    if (typed.current.length > 0 && ids.length === 0) focus('lost');
    typed.current = ids;
  }, [editing, converting, typing, focus]);

  const openLink = useOpenLink();
  latest.current = { put, focus };
  const actions = useMemo<ItemActions>(
    () => ({
      // A shape too short for its text is drawn taller, and that is not saved: it is nobody's change.
      drawsOnly: true,
      update: (params, coalesce, { silent = false } = {}) => {
        const { id, x, y, height } = params;
        if (!silent) return editing.write([editOf(params)], coalesce);
        if (x !== undefined && y !== undefined && height !== undefined) setFitted((was) => withFit(was, editing.items(), id, { x, y, height }));
      },
      remove: (id, { abandoned = false } = {}) => {
        if (abandoned) editing.abandon(id);
        else converting.remove([id]);
        latest.current.focus();
      },
      openLink,
    }),
    [editing, converting, openLink],
  );
  const lines = useMemo<ConnectorActions>(
    () => ({
      update: (params) => {
        const item = editing.items().find((each) => each.id === params.id);
        const op = item && lineEdit(item, params);
        if (op !== undefined) editing.write([op]);
      },
      remove: (id) => {
        editing.write([{ op: 'remove', id }]);
        latest.current.focus();
      },
      select: (id) => latest.current.put(onlySelected([id])),
      editing: label,
      edit: (id, place = 'label') => setLabel(id === undefined ? undefined : { id, place }),
    }),
    [editing, label],
  );

  const selected = useMemo(() => selectedIds(live), [live]);
  const madeFrom = useMemo(() => blockBehind(saved, selected), [saved, selected]);
  const nodes = useMemo(() => liveNodes(sheetNodes(items), live), [items, live]);
  const edges = useMemo(() => sheetEdges(items).map((edge): Edge => (live.get(nodeIdOf(edge.id.slice(CONNECTOR_EDGE_PREFIX.length)))?.selected === true ? { ...edge, selected: true } : edge)), [items, live]);

  /** Saves where `moved` has what it moves, as one change. */
  const saveMoves = (moved: Live, key?: string) => {
    editing.write(movesOf(moved, now.current.items, editing.items()), key);
    put(withoutBoxes(moved));
  };

  return {
    items,
    nodes,
    edges,
    actions,
    lines,
    /** The items selected, lines among them. */
    selected,
    onNodesChange: (changes: NodeChange<SheetNode>[]) => put(withChanges(now.current.live, changes, now.current.items)),
    // A line is only picked by a click on it: the canvas would pick each that joins what a marquee takes.
    onEdgesChange: (changes: EdgeChange[]) => {
      const left = new Set(changes.flatMap((change) => (change.type === 'select' && !change.selected ? [nodeIdOf(change.id.slice(CONNECTOR_EDGE_PREFIX.length))] : [])));
      if (left.size > 0) put(new Map([...now.current.live].filter(([id]) => !left.has(id))));
    },
    /** A click on a line: it alone, or with `more` held, it as well, or no longer. */
    pickLine: (edgeId: string, more: boolean) => {
      const id = edgeId.slice(CONNECTOR_EDGE_PREFIX.length);
      const was = selectedIds(now.current.live);
      put(onlySelected(!more ? [id] : was.includes(id) ? was.filter((each) => each !== id) : [...was, id]));
    },
    onDragStop: () => saveMoves(now.current.live),
    selectAll: () => put(onlySelected(now.current.items.map((item) => item.id))),
    select: (ids: readonly string[]) => put(onlySelected(ids)),
    selectNone: () => put(NOTHING_LIVE),
    /** Adds what was drawn, selected, and open to type in when `type`. */
    add: (op: AddedOp, { type = false, select = true } = {}) => {
      editing.write([op]);
      firstDrawings.added(op);
      if (select) put(onlySelected([op.id], type ? op.id : undefined));
    },
    /** The blocks still to be sized by their first drawing: the same object for as long as the sheet is shown. */
    firstDrawings,
    removeSelected: () => {
      converting.remove(selectedIds(now.current.live));
      focus();
    },
    /** The Mermaid block that what is selected was made from. */
    madeFrom,
    /** Puts shapes in place of Mermaid block `id`, all selected; one that can't be read as shapes stays, and that is said. */
    convert: converting.convert,
    /** Puts Mermaid block `id` back in place of its shapes. */
    backToMermaid: converting.back,
    /** Moves what is selected by `by`; one nudge after another is undone as one. */
    nudge: (by: Point) => {
      const { live: was, items: all } = now.current;
      const ids = selectedIds(was);
      const changes = all.flatMap((item): NodeChange<SheetNode>[] =>
        ids.includes(item.id) && item.kind !== 'connector' ? [{ type: 'position', id: nodeIdOf(item.id), position: { x: item.x + by.x, y: item.y + by.y }, dragging: true }] : [],
      );
      saveMoves(withChanges(was, changes, all), `nudge:${ids.join(' ')}`);
    },
    /** Types in the one thing selected, if it has words; false when there is none. */
    typeInSelected: (): boolean => {
      const [id, ...others] = selectedIds(now.current.live);
      const item = others.length > 0 ? undefined : now.current.items.find((each) => each.id === id);
      if (item?.kind === 'connector') setLabel({ id: item.id, place: 'label' });
      else if (item !== undefined && TYPED.has(item.kind)) put(onlySelected([item.id], item.id));
      else return false;
      return true;
    },
    undo: editing.undo,
    redo: editing.redo,
    undoOne: editing.undoOne,
  };
}
export type SheetDrawing = ReturnType<typeof useSheetEditing>;

/** The item a canvas node draws, among `items`. */
export const itemOfNode = (items: readonly WhiteboardItem[], nodeId: string): WhiteboardItem | undefined => items.find((item) => item.id === itemIdOf(nodeId));
