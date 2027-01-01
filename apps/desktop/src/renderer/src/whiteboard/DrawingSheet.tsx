import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { SelectionMode, useNodesInitialized, useReactFlow, useStore, useStoreApi, type FinalConnectionState, type ReactFlowProps } from '@xyflow/react';
import { MAX_WHITEBOARD_IMAGE_BYTES, type Agent, type ConnectorSide, type WhiteboardChange, type WhiteboardView } from '@agent-board/daemon/protocol';
import { inSection, sectionTitleOf } from '@agent-board/daemon/whiteboard-scope';
import { errorMessage } from '../../../shared/errors';
import { ConnectionLine } from '../board/ConnectionLine';
import { CONNECTOR_EDGE_PREFIX } from '../board/connectors/endpoints';
import { setNearNode, useFindNear } from '../board/connectors/near';
import { SeveralSelectedContext } from '../board/items/items';
import { imageBoardSize, imageProblem } from '../board/items/paste';
import { DRAG_THRESHOLD } from '../board/use-tile-moves';
import { boundsOf, type Point } from '../geometry';
import { useEscStep } from '../keys/esc-ladder';
import { isTyping } from '../keys/typing';
import { useToast } from '../ui';
import { AuthorOutlines, SignatureCorner } from './Authors';
import { ExportContextMenu } from './export/ExportMenu';
import { showSheet } from './export/shown-sheets';
import { createFocusBack } from './focus-back';
import { hasHistory, HistoryStrip, useHistory } from './HistoryStrip';
import { backWarning, standIns } from './mermaid-shapes';
import { FirstDrawingContext } from './MermaidCard';
import { ConvertContext, MermaidShapes } from './MermaidShapes';
import { PresentBar, SectionTabs } from './SectionTabs';
import { SheetCanvas } from './SheetCanvas';
import { SheetDraw } from './SheetDraw';
import { SheetToolbar, type SheetTool } from './SheetToolbar';
import { authorInks, inkOf, nextSectionAt, outlineOf } from './sections';
import { SheetStarts } from './SheetStarts';
import { boxOp, chipOp, imageOp, lineOp, mermaidOp, SECTION_SIZE, type AddedOp } from './sheet-drawing';
import { edgeIdOf, hasDrawing, isDrawnOf, nodeIdOf, ringed, type SheetNode } from './sheet-nodes';
import { takeStart, useAskedStart, type StartKind } from './sheet-starts';
import { FIT_PRESENTED, isNarrow, LOOKED_AT_PRESENTED } from './sheet-view';
import { itemOfNode, useSheetEditing, type SheetDrawing } from './use-sheet-editing';
import { useHeldKeys, useSheetKeys } from './use-sheet-keys';
import { useShownSection } from './use-shown-section';

/** What opens to be typed in as it is drawn. */
const TYPED_AT_ONCE: ReadonlySet<SheetTool> = new Set(['sticky', 'text', 'section', 'mermaid', 'markdown', 'code']);

/** Whether `target` is in one of the things `selected`, or in the box React Flow lays over what a marquee picked. */
function isOnPicked(target: Element, selected: readonly string[]): boolean {
  const on = target.closest<HTMLElement | SVGElement>('.react-flow__node, .react-flow__edge, .react-flow__nodesselection');
  if (on === null || selected.length === 0) return false;
  const id = on.dataset['id'];
  return id === undefined ? on.matches('.react-flow__nodesselection') : isDrawnOf(id, selected);
}

/** How far apart several images added together are. */
const APART = 24;

interface DrawingSheetProps {
  view: WhiteboardView;
  agents: readonly Agent[];
  /** The board it is on, for one in no huddle. */
  boardId?: string | undefined;
  onOpenAgent(agent: Agent): void;
  root: RefObject<HTMLDivElement | null>;
}

/** A whiteboard drawn on: its paper, its sections, its tools, its history, its keys, and what is dropped or pasted on it. */
export function DrawingSheet({ view, agents, boardId, onOpenAgent, root }: DrawingSheetProps) {
  const [{ give: focus, pressed: focusPressed }] = useState(() =>
    createFocusBack({
      take: () => root.current?.focus({ preventScroll: true }),
      isLost: () => document.activeElement?.contains(root.current) !== false,
      later: (act) => void setTimeout(act),
    }),
  );
  useEffect(() => {
    window.addEventListener('keydown', focusPressed, true);
    window.addEventListener('pointerdown', focusPressed, true);
    return () => {
      window.removeEventListener('keydown', focusPressed, true);
      window.removeEventListener('pointerdown', focusPressed, true);
    };
  }, [focusPressed]);
  const drawing = useSheetEditing(view, focus);
  const [tool, setTool] = useState<SheetTool>('select');
  const framed = useRef(false);
  const { screenToFlowPosition } = useReactFlow();
  const on = useShownSection(drawing.items, framed);
  const { presenting, shown } = on;
  // What its export menus offer, wherever they are.
  const { id } = view.whiteboard;
  useEffect(() => showSheet(id, { items: drawing.items, selected: drawing.selected, drawnOn: true }), [id, drawing.items, drawing.selected]);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  const history = useHistory(view.whiteboard.id);
  const inks = useMemo(() => authorInks(drawing.items, history.changes), [drawing.items, history.changes]);
  const inShown = useMemo(() => (shown === undefined ? drawing.items : inSection(shown, drawing.items)), [shown, drawing.items]);
  const [hovered, setHovered] = useState<string>();
  const [picked, setPicked] = useState<WhiteboardChange>();
  // A narrow sheet's history is folded to its icon among the tools, and has their place once that is pressed.
  const narrow = useStore((state) => isNarrow(state.width));
  const [unfolded, setUnfolded] = useState(false);
  const historyShown = hasHistory(history) && (!narrow || unfolded);
  const foldPressed = useRef(false);
  useEffect(() => {
    // The icon pressed has gone: the focus goes to the one in its place, which does the opposite.
    if (!foldPressed.current) return;
    foldPressed.current = false;
    root.current?.querySelector<HTMLElement>('.whiteboard-history-fold, .whiteboard-history-unfold')?.focus({ preventScroll: true });
  }, [unfolded, root]);
  useEffect(() => {
    // A sheet made narrow with a tool in hand shows its tools, so it is seen which.
    if (!narrow || tool === 'select') return;
    setUnfolded(false);
    setPicked(undefined);
  }, [narrow, tool]);

  const pickTool = (next: SheetTool) => {
    setTool(next);
    // The bar of what was picked would be in the way of drawing.
    if (next !== 'select') drawing.selectNone();
    focus();
  };
  const add = (op: AddedOp, options?: { type?: boolean; select?: boolean }) => {
    // Drawn where the user is looking: the first thing on a blank sheet doesn't move it.
    framed.current = true;
    drawing.add(op, options);
  };
  const centre = (): Point => {
    const { x, y, width, height } = root.current!.getBoundingClientRect();
    return screenToFlowPosition({ x: x + width / 2, y: y + height / 2 });
  };
  const startWith = (kind: StartKind) => {
    setTool('select');
    add(boxOp(kind, centre(), undefined, { shape: 'rectangle', items: drawing.items }), { type: true, select: true });
  };
  const drawn = hasDrawing(drawing.items);
  useStartAsked(view.whiteboard.id, drawing.nodes.length === 0, (kind) => {
    if (!drawn && !presenting) startWith(kind);
  });
  const addImages = useAddImages(add);
  const joining = useJoining(drawing, add);
  const onImages = (files: File[], at?: Point) => {
    if (presenting) return;
    setTool('select');
    void addImages(files, at === undefined ? centre() : screenToFlowPosition(at));
  };
  const onMermaid = (source: string) => {
    if (presenting) return;
    setTool('select');
    add(mermaidOp(source, centre()), { select: true });
  };
  useSheetKeys(root, drawing, on, { onImages, onMermaid });
  /** Whether Esc has something to leave here, before it closes what the sheet is in. */
  const escapes = presenting || tool !== 'select' || drawing.selected.length > 0;
  useEscStep(
    'tool',
    (event) => root.current?.contains(event.target as Node | null) === true && !isTyping(event) && escapes,
    () => (presenting ? on.leave() : tool === 'select' ? drawing.selectNone() : setTool('select')),
  );

  const held = useHeldKeys(root);
  const canvas = useStoreApi();
  // React Flow hears no key in the pop-up, which keeps its keys from the board behind it.
  useEffect(() => canvas.setState({ multiSelectionActive: held === 'Shift' }), [canvas, held]);

  const picks = tool !== 'pan' && held !== 'Space';
  const flow: ReactFlowProps<SheetNode> & { 'data-tool': string; 'data-own-escape': '' | undefined } = {
    'data-own-escape': escapes ? '' : undefined,
    'data-tool': held === 'Space' ? 'pan' : tool,
    className: joining.active || tool === 'connector' ? 'board-connecting' : '',
    nodesDraggable: picks,
    nodesConnectable: picks,
    elementsSelectable: picks,
    selectionOnDrag: picks,
    selectionMode: SelectionMode.Full,
    multiSelectionKeyCode: null,
    selectionKeyCode: null,
    elevateNodesOnSelect: false,
    nodeDragThreshold: DRAG_THRESHOLD,
    nodeClickDistance: DRAG_THRESHOLD,
    panOnDrag: picks ? [1] : true,
    panOnScroll: true,
    panActivationKeyCode: null,
    onNodesChange: drawing.onNodesChange,
    onEdgesChange: drawing.onEdgesChange,
    onNodeDragStop: drawing.onDragStop,
    onSelectionDragStop: drawing.onDragStop,
    onNodeMouseEnter: (_event, node) => setHovered(itemOfNode(drawing.items, node.id)?.id),
    onNodeMouseLeave: () => setHovered(undefined),
    onEdgeMouseEnter: (_event, edge) => setHovered(edge.id.slice(CONNECTOR_EDGE_PREFIX.length)),
    onEdgeMouseLeave: () => setHovered(undefined),
    onContextMenu: (event) => {
      if (presenting || isTyping(event.nativeEvent) || !isOnPicked(event.target as Element, drawing.selected)) return;
      event.preventDefault();
      setMenuAt({ x: event.clientX, y: event.clientY });
    },
    // Null for a move the sheet made itself.
    onMoveEnd: (event, moved) => {
      if (event !== null) on.moved(moved);
    },
    onEdgeClick: (event, edge) => {
      if (picks) drawing.pickLine(edge.id, event.shiftKey);
    },
    connectionLineComponent: ConnectionLine,
    onConnectStart: joining.start,
    onConnectEnd: joining.end,
  };
  // Presented, only what is in the section, and nothing to change it with.
  const slide = useMemo(() => {
    if (!presenting) return undefined;
    const items = [shown!, ...inShown];
    const ids = new Set(items.flatMap((item) => [nodeIdOf(item.id), edgeIdOf(item.id)]));
    const shownOf = <T extends { id: string }>(all: readonly T[]) => all.filter(({ id }) => ids.has(id)).map((each) => ({ ...each, selected: false }));
    return { items, nodes: shownOf(drawing.nodes), edges: shownOf(drawing.edges), flow: LOOKED_AT_PRESENTED, fit: FIT_PRESENTED, tools: false };
  }, [presenting, shown, inShown, drawing.nodes, drawing.edges]);

  const addSection = () => {
    const at = nextSectionAt(drawing.items, SECTION_SIZE);
    const op = boxOp('section', at, undefined, { shape: 'rectangle', items: drawing.items });
    setTool('select');
    add(op, { type: true });
    on.show({ id: op.id, x: at.x - SECTION_SIZE.width / 2, y: at.y - SECTION_SIZE.height / 2, ...SECTION_SIZE });
  };
  const touchedBy = (change: WhiteboardChange) => drawing.items.filter(({ id }) => change.touched.some((each) => each.id === id));
  const pick = (change: WhiteboardChange) => {
    const again = change.change === picked?.change;
    setPicked(again ? undefined : change);
    // A sheet made narrow still says what is outlined on it. On a narrow one only its icon folds it.
    setUnfolded(narrow || !again);
    const box = again ? undefined : boundsOf(touchedBy(change).flatMap((item) => outlineOf(item, drawing.items) ?? []));
    if (box !== undefined) on.reveal(box);
  };
  const overItem = picks && !presenting && !drawing.selected.includes(hovered ?? '') ? drawing.items.filter(({ id }) => id === hovered) : [];
  const { madeFrom } = drawing;
  const shapes = madeFrom === undefined ? [] : standIns(drawing.items, madeFrom.id).map(({ id }) => id);
  const rings = new Map(overItem.map((item) => [item.id, inkOf(inks, item.madeBy)]));
  if (picked !== undefined && !presenting) for (const { id } of touchedBy(picked)) rings.set(id, inkOf(inks, picked.by));
  return (
    <SeveralSelectedContext value={drawing.selected.length > 1}>
      <ConvertContext value={drawing.convert}>
        <FirstDrawingContext value={drawing.firstDrawings}>
        <SheetCanvas
          title={view.whiteboard.title}
          items={drawing.items}
          nodes={drawing.nodes}
          edges={ringed(drawing.edges, rings)}
          actions={drawing.actions}
          lines={drawing.lines}
          agents={agents}
          onOpenAgent={onOpenAgent}
          framed={framed}
          flow={flow}
          fit={on.fit}
          inks={inks}
          tools
          {...slide}
        >
          {picked !== undefined && !presenting && <AuthorOutlines outlined={touchedBy(picked)} items={drawing.items} inks={inks} ink={inkOf(inks, picked.by)} />}
          <AuthorOutlines outlined={overItem} items={drawing.items} inks={inks} />
          {madeFrom !== undefined && !presenting && (
            <MermaidShapes
              key={madeFrom.id}
              block={madeFrom}
              shapes={shapes}
              warning={backWarning(drawing.items, madeFrom.id)}
              onPickAll={() => {
                drawing.select([...shapes, ...drawing.items.flatMap(({ id, kind, parent }) => (kind === 'connector' && parent === madeFrom.id ? [id] : []))]);
                focus();
              }}
              onKeep={focus}
              onBack={() => drawing.backToMermaid(madeFrom.id)}
            />
          )}
          {tool !== 'select' && tool !== 'pan' && picks && !presenting && (
            <SheetDraw
              key={tool}
              tool={tool}
              items={drawing.items}
              onDraw={(op) => {
                add(op, { type: TYPED_AT_ONCE.has(tool), select: tool !== 'pen' });
                if (tool !== 'pen') setTool('select');
              }}
            />
          )}
        </SheetCanvas>
        </FirstDrawingContext>
      </ConvertContext>
      {presenting ? (
        <PresentBar on={on} onDone={focus} />
      ) : (
        <>
          <SheetStarts whiteboard={view.whiteboard} agents={agents} boardId={boardId} drawn={drawn} busy={tool !== 'select' || !picks} onStart={startWith} />
          <SignatureCorner items={inShown} section={shown === undefined ? undefined : sectionTitleOf(shown)} inks={inks} picked={drawing.selected.length > 0} />
          <SectionTabs on={on} onAdd={addSection} onDone={focus} />
          {(!narrow || !historyShown) && (
            <SheetToolbar
              narrow={narrow}
              tool={tool}
              onTool={pickTool}
              onShapePicked={focus}
              agents={agents}
              onImages={(files) => {
                pickTool('select');
                void addImages(files, centre());
              }}
              onAgent={(agent) => {
                pickTool('select');
                add(chipOp(agent.sessionId, centre()));
              }}
              onHistory={
                narrow && hasHistory(history)
                  ? () => {
                      // No tool stays in hand while none shows.
                      setTool('select');
                      foldPressed.current = true;
                      setUnfolded(true);
                    }
                  : undefined
              }
            />
          )}
          {historyShown && (
            <HistoryStrip
              history={history}
              inks={inks}
              picked={picked?.change}
              onPick={pick}
              onUndo={(change) => {
                // It stays the one shown, now undone, so a second press doesn't undo the undo.
                setPicked(change);
                return drawing.undoOne(change.change, change.touched.map(({ id }) => id));
              }}
              onFold={
                narrow
                  ? () => {
                      foldPressed.current = true;
                      setUnfolded(false);
                      setPicked(undefined);
                    }
                  : undefined
              }
            />
          )}
        </>
      )}
      {menuAt !== undefined && <ExportContextMenu id={id} at={menuAt} onClose={() => setMenuAt(undefined)} onCloseFocus={focus} />}
    </SeveralSelectedContext>
  );
}

/** Starts the sheet as was asked before it opened, from its frame on the board: once, when what is on it has been fitted. */
function useStartAsked(id: string, bare: boolean, start: (kind: StartKind) => void) {
  const asked = useAskedStart();
  const fitted = useNodesInitialized() || bare;
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    const kind = asked === undefined || !fitted ? undefined : takeStart(id);
    if (kind !== undefined) latest.current(kind);
  }, [asked, fitted, id]);
}

/** Puts image files on the sheet round a place, each once it is kept; one that can't be says why. */
function useAddImages(add: (op: AddedOp) => void) {
  const toast = useToast();
  const latest = useRef(add);
  latest.current = add;
  return async (files: readonly File[], at: Point) => {
    for (const [n, file] of files.entries()) {
      try {
        const problem = file.size > MAX_WHITEBOARD_IMAGE_BYTES ? `the image is over ${MAX_WHITEBOARD_IMAGE_BYTES / 1024 / 1024} MB` : imageProblem(file);
        if (problem !== undefined) throw new Error(problem);
        const bitmap = await createImageBitmap(file);
        const size = imageBoardSize(bitmap);
        bitmap.close();
        const image = await window.agentBoard.items.importImage(await file.arrayBuffer());
        latest.current(imageOp(image, size, { x: at.x + n * APART, y: at.y + n * APART }));
      } catch (error) {
        toast.show({ tone: 'error', message: `Could not add ${file.name || 'the image'}: ${errorMessage(error)}` });
      }
    }
  };
}

/** Joining two things from a handle of one, as on the board: let go on or near another, it makes a line; elsewhere, nothing. */
function useJoining(drawing: SheetDrawing, add: (op: AddedOp) => void) {
  const findNear = useFindNear();
  const [from, setFrom] = useState<string>();
  useEffect(() => {
    if (from === undefined) return;
    const onMove = (event: PointerEvent) => void findNear({ x: event.clientX, y: event.clientY }, (nodeId) => nodeId !== from);
    window.addEventListener('pointermove', onMove, { capture: true });
    return () => {
      window.removeEventListener('pointermove', onMove, { capture: true });
      setNearNode(undefined);
    };
  }, [from, findNear]);
  return {
    active: from !== undefined,
    start: (_event: unknown, { nodeId }: { nodeId: string | null }) => setFrom(nodeId ?? undefined),
    end: (event: MouseEvent | TouchEvent, { fromNode, fromHandle, toNode, toHandle }: FinalConnectionState) => {
      setFrom(undefined);
      const at = 'changedTouches' in event ? event.changedTouches[0] : event;
      if (fromNode === null || at === undefined) return;
      const onto = toNode?.id ?? findNear({ x: at.clientX, y: at.clientY }, (nodeId) => nodeId !== fromNode.id);
      setNearNode(undefined);
      const source = itemOfNode(drawing.items, fromNode.id);
      const target = onto === undefined || onto === fromNode.id ? undefined : itemOfNode(drawing.items, onto);
      if (source === undefined || target === undefined) return;
      const side = (id: string | null | undefined) => (id == null ? {} : { side: id as ConnectorSide });
      add(lineOp({ ...source, ...side(fromHandle?.id) }, { ...target, ...side(toHandle?.id) }));
    },
  };
}
