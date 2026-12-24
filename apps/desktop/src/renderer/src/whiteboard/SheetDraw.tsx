import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useReactFlow, ViewportPortal } from '@xyflow/react';
import type { ConnectorSide, WhiteboardItem } from '@agent-board/daemon/protocol';
import { nearestSide } from '../board/connectors/endpoints';
import { setNearNode, useFindNear } from '../board/connectors/near';
import { useRecentShapes } from '../board/items/shapes/recents';
import { TOOL_DRAG_MIN } from '../board/ToolOverlay';
import type { Point, Rect } from '../geometry';
import { boxOp, lineOp, penOp, type AddedOp, type DrawTool } from './sheet-drawing';
import { penPath } from './sheet-nodes';
import { itemOfNode } from './use-sheet-editing';

interface Drawing {
  /** Every point passed, on the sheet; the first is where it began. */
  points: Point[];
  /** Where it began on the screen, and whether it has since gone far enough to be a drag. */
  from: Point;
  dragged: boolean;
  /** The item a line is drawn from. */
  item: WhiteboardItem | undefined;
}

const clientOf = (event: { clientX: number; clientY: number }): Point => ({ x: event.clientX, y: event.clientY });

/**
 * Takes the sheet's clicks and drags while a tool that draws is picked, over everything on it, and answers what each
 * adds. What is being drawn shows as it is. The wheel still pans and zooms the sheet under it.
 */
export function SheetDraw({ tool, items, onDraw }: { tool: DrawTool; items: readonly WhiteboardItem[]; onDraw(op: AddedOp): void }) {
  const { screenToFlowPosition } = useReactFlow();
  const findNear = useFindNear();
  const shape = useRecentShapes()[0] ?? 'rectangle';
  const [drawing, setDrawing] = useState<Drawing>();
  // Read by the end of a press, which may come before the move before it is drawn.
  const under = useRef<Drawing>(undefined);
  const put = (next: Drawing | undefined) => {
    under.current = next;
    setDrawing(next);
  };
  const itemNear = (client: Point, not?: WhiteboardItem) => {
    const near = findNear(client, (nodeId) => itemOfNode(items, nodeId)?.id !== not?.id);
    return near === undefined ? undefined : itemOfNode(items, near);
  };

  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = overlay.current!;
    // Not React's, whose wheel listeners can't prevent the page's own scroll and zoom.
    const pass = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      element.parentElement?.querySelector('.react-flow__pane')?.dispatchEvent(new WheelEvent(event.type, event));
    };
    element.addEventListener('wheel', pass, { passive: false });
    return () => {
      element.removeEventListener('wheel', pass);
      setNearNode(undefined);
    };
  }, []);

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const from = clientOf(event);
    const item = tool === 'connector' ? itemNear(from) : undefined;
    if (tool === 'connector' && item === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    put({ points: [screenToFlowPosition(from)], from, dragged: false, item });
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const now = under.current;
    const at = clientOf(event);
    if (tool === 'connector') itemNear(at, now?.item);
    if (now === undefined) return;
    // A quick stroke passes more places than there are frames.
    const passed = tool === 'pen' ? event.nativeEvent.getCoalescedEvents().map(clientOf) : [];
    put({
      ...now,
      points: [...now.points, ...(passed.length > 0 ? passed : [at]).map((each) => screenToFlowPosition(each))],
      dragged: now.dragged || Math.hypot(at.x - now.from.x, at.y - now.from.y) >= TOOL_DRAG_MIN,
    });
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const now = under.current;
    if (now === undefined) return;
    put(undefined);
    const start = now.points[0]!;
    const end = screenToFlowPosition(clientOf(event));
    if (tool === 'connector') {
      const onto = itemNear(clientOf(event), now.item);
      setNearNode(undefined);
      if (onto !== undefined && now.item !== undefined && now.dragged) onDraw(lineOp(now.item, onto));
    } else if (tool === 'pen') onDraw(penOp(now.dragged ? now.points : [start]));
    else onDraw(boxOp(tool, start, now.dragged ? end : undefined, { shape, items }));
  };
  return (
    <div
      ref={overlay}
      className="board-tool"
      data-testid="whiteboard-tool"
      data-tool={tool}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => put(undefined)}
      onPointerLeave={() => setNearNode(undefined)}
    >
      {drawing !== undefined && (
        <ViewportPortal>
          <svg className="whiteboard-drawing" data-tool={tool} aria-hidden>
            <Draft tool={tool} drawing={drawing} />
          </svg>
        </ViewportPortal>
      )}
    </div>
  );
}

/** The middle of a side, where its handle is. */
const sideMiddle = ({ x, y, width, height }: Rect, side: ConnectorSide): Point => ({
  x: side === 'left' ? x : side === 'right' ? x + width : x + width / 2,
  y: side === 'top' ? y : side === 'bottom' ? y + height : y + height / 2,
});

/** What is being drawn, on the sheet. */
function Draft({ tool, drawing: { points, dragged, item } }: { tool: DrawTool; drawing: Drawing }) {
  const from = points[0]!;
  const to = points.at(-1)!;
  if (tool === 'pen') return <path d={penPath(points.map(({ x, y }) => [x, y]))} />;
  if (!dragged) return null;
  if (item !== undefined) {
    const start = sideMiddle(item, nearestSide(item, to));
    return <line x1={start.x} y1={start.y} x2={to.x} y2={to.y} />;
  }
  if (tool === 'sticky' || tool === 'text' || tool === 'connector') return null;
  return <rect x={Math.min(from.x, to.x)} y={Math.min(from.y, to.y)} width={Math.abs(to.x - from.x)} height={Math.abs(to.y - from.y)} />;
}
