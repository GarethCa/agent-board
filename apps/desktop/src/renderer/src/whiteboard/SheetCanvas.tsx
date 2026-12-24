import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Background, BackgroundVariant, ConnectionMode, PanOnScrollMode, ReactFlow, useNodesInitialized, useReactFlow, ViewportPortal, type Edge, type ReactFlowProps, useStore } from '@xyflow/react';
import type { Agent, WhiteboardItem, WhiteboardMark } from '@agent-board/daemon/protocol';
import { ConnectorActionsContext, type ConnectorActions } from '../board/connectors/actions';
import { ConnectorMarkers } from '../board/connectors/ConnectorEdge';
import { ItemActionsContext, type ItemActions } from '../board/items/items';
import { CompactBarContext } from '../board/items/ItemStyleBar';
import { BarsInView } from './bars-in-view';
import { markFit } from './kept-mark';
import { SHEET_EDGE_TYPES, SHEET_NODE_TYPES, SheetAgentsContext, SheetInksContext } from './SheetNodes';
import type { Inks } from './sections';
import { SheetSelection } from './SheetSelection';
import { hasDrawing, type SheetNode } from './sheet-nodes';
import { fitOptions, isNarrow, ZOOM, type SheetFit } from './sheet-view';

const GRID = 20;
/** How wide a dot is: React Flow's own 1px is lost on paper, more so once a sheet is fitted. */
const DOT = 2.4;

interface SheetCanvasProps {
  title: string;
  items: readonly WhiteboardItem[];
  nodes: SheetNode[];
  edges: Edge[];
  actions: ItemActions;
  lines: ConnectorActions;
  agents: readonly Agent[];
  onOpenAgent(agent: Agent): void;
  /** Whether the view has been put on what is drawn: once it has, it is the user's, and nothing drawn moves it. */
  framed: RefObject<boolean>;
  /** What the pointer and the keys do on it. */
  flow: ReactFlowProps<SheetNode> & { 'data-tool'?: string; 'data-own-escape'?: '' | undefined };
  /** How what is drawn is fitted to it as it opens. */
  fit: SheetFit;
  /** The colour of each who drew on it. */
  inks: Inks;
  /** Things on it are picked, with a box round several. */
  tools?: boolean;
  /** How something gets onto it, said while it is blank; without it, nothing is. */
  blank?: ReactNode;
  /** A card says who drew it, and what was kept after it was deleted says so. */
  marks?: boolean;
  /** What is over the paper, such as the tool being drawn with. */
  children?: ReactNode;
}

/** The paper and what is drawn on it, for a sheet that is drawn on and one only looked at. */
export function SheetCanvas({ title, items, nodes, edges, actions, lines, agents, onOpenAgent, framed, flow, fit, inks, tools = false, marks = true, blank, children }: SheetCanvasProps) {
  const dots = useId();
  const chips = useMemo(() => ({ agents, open: onOpenAgent }), [agents, onOpenAgent]);
  const drawn = hasDrawing(items);
  const { fitView } = useReactFlow();
  const ready = useNodesInitialized();
  const compact = useStore((state) => isNarrow(state.width));
  useEffect(() => {
    if (!drawn || !ready || framed.current) return;
    framed.current = true;
    void fitView(fitOptions(fit));
  }, [drawn, ready, framed, nodes, fitView, fit]);
  return (
    <SheetAgentsContext value={chips}>
      <SheetInksContext value={marks ? inks : undefined}>
        <ItemActionsContext value={actions}>
          <ConnectorActionsContext value={lines}>
            <CompactBarContext value={compact}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={SHEET_NODE_TYPES}
                edgeTypes={SHEET_EDGE_TYPES}
                connectionMode={ConnectionMode.Loose}
                nodesFocusable={false}
                edgesFocusable={false}
                deleteKeyCode={null}
                zoomOnDoubleClick={false}
                zoomOnScroll={false}
                panOnScrollMode={PanOnScrollMode.Free}
                minZoom={ZOOM.min}
                maxZoom={ZOOM.max}
                fitView
                fitViewOptions={fitOptions(fit)}
                proOptions={{ hideAttribution: true }}
                aria-label={title}
                {...flow}
              >
                <ConnectorMarkers />
                {/* Its own id: without one it draws the dots of the first canvas on the page, the board's. */}
                <Background id={dots} variant={BackgroundVariant.Dots} gap={GRID} size={DOT} />
                {marks && <Marks items={items} />}
                <BarsInView />
                {tools && <SheetSelection />}
                {children}
              </ReactFlow>
            </CompactBarContext>
          </ConnectorActionsContext>
        </ItemActionsContext>
        {!drawn && blank !== undefined && (
          <div className="whiteboard-says" data-testid="whiteboard-empty">
            <b>Nothing on this whiteboard yet</b>
            <p>{blank}</p>
          </div>
        )}
      </SheetInksContext>
    </SheetAgentsContext>
  );
}

const markSays = ({ what, by }: WhiteboardMark): string => {
  const who = by.kind === 'user' ? 'You' : by.name;
  return what === 'removed' ? `${who} deleted this; a later change put it back` : `${who} tried to delete this, but it had changed`;
};

/** Over each thing that was deleted and changed at once: that it was kept, who deleted it when that fits, and on hover why. */
function Marks({ items }: { items: readonly WhiteboardItem[] }) {
  // A line has no box of its own to say it over.
  const marked = items.flatMap(({ id, kind, x, y, width, mark }) => (mark === undefined || mark === null || kind === 'connector' ? [] : [{ id, x, y, width, mark }]));
  if (marked.length === 0) return null;
  return (
    <ViewportPortal>
      {marked.map(({ id, ...at }) => (
        <Mark key={id} {...at} />
      ))}
    </ViewportPortal>
  );
}

/** One mark, with as much said as `markFit` finds room for. */
function Mark({ x, y, width, mark }: Pick<WhiteboardItem, 'x' | 'y' | 'width'> & { mark: WhiteboardMark }) {
  const zoom = useStore((state) => state.transform[2]);
  const box = useRef<HTMLDivElement>(null);
  const who = useRef<HTMLSpanElement>(null);
  const [needs, setNeeds] = useState(Infinity);
  useLayoutEffect(() => {
    const [whole, rest] = [box.current!, who.current!];
    // Who deleted it is laid out even while hidden, so it is measured again as its name or the font changes.
    const measure = () => setNeeds(whole.offsetWidth + (whole.dataset['short'] === undefined ? 0 : rest.offsetWidth));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(rest);
    return () => watch.disconnect();
  }, []);
  const { short, transform } = markFit(needs, width, zoom);
  return (
    <div
      ref={box}
      className="whiteboard-mark"
      data-testid="whiteboard-mark"
      data-short={short ? '' : undefined}
      title={markSays(mark)}
      style={{ transform: `translate(${x}px, ${y}px) ${transform}` }}
    >
      Kept
      <span ref={who} className="whiteboard-mark-who">
        {` · deleted by ${mark.by.kind === 'user' ? 'you' : mark.by.name}`}
      </span>
    </div>
  );
}
