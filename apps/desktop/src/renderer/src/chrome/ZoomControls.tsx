import { MiniMap, MiniMapNode, useReactFlow, useStore, useStoreApi, type MiniMapNodeProps, type Node } from '@xyflow/react';
import { memo, useCallback } from 'react';
import { Grid3x3, Map as MapIcon, Minus, Plus } from 'lucide-react';
import { expandedTrace } from '../board/expanded-trace';
import type { MinimapLook } from '../board/minimap';
import { fitBelowChrome } from '../board/view-follow';
import { useSimplified } from '../design';
import { useMenuBarAction } from '../keys/menu-bar-bridge';
import { Button, Island, IslandSeparator, ToolButton } from '../ui';
import { useMinimapShown } from './minimap-shown';
import { UsagePill } from './UsagePill';
import { useUsageOnBoard } from './usage-on-board';
import { ViewPopover, type ViewPopoverProps } from './ViewPopover';

/**
 * The bottom-right island (chrome C): zoom out, the zoom (a click fits the board), zoom in, snapping to the grid, and
 * the minimap's toggle, with the minimap over it, and the usage pill first when Settings › Usage shows it here. The View button opens the popover of view settings.
 * Under the Simplified design the grid and the minimap move into the View menu, the minimap is off until turned on, and the usage goes to the top right, before Needs you.
 */
export function ZoomControls({
  look,
  grid,
  onGrid,
  ...view
}: {
  look: MinimapLook;
  grid: boolean;
  onGrid(): void;
} & ViewPopoverProps) {
  const flow = useReactFlow();
  // Noted for the expanded-tile trace: these are the user's, though the board makes the move.
  const zoomIn = () => {
    expandedTrace.noteView('zoomIn');
    return flow.zoomIn();
  };
  const zoomOut = () => {
    expandedTrace.noteView('zoomOut');
    return flow.zoomOut();
  };
  const store = useStoreApi();
  // Fitted below the toolbar along the board's top, so a tall zone's header isn't drawn under it.
  const fitView = (options: { maxZoom: number }) => {
    expandedTrace.noteView('zoomToFit');
    return fitBelowChrome(flow, store.getState(), options);
  };
  const simplified = useSimplified();
  // Shown by default under Classic and hidden under the Simplified design, until it is turned on or off here.
  const [minimap, setMinimap] = useMinimapShown();
  const [usageOnBoard] = useUsageOnBoard();
  // View's zoom, snapping and minimap items do what these do.
  useMenuBarAction('zoomIn', () => void zoomIn());
  useMenuBarAction('zoomOut', () => void zoomOut());
  useMenuBarAction('zoomToFit', () => void fitView({ maxZoom: 1 }));
  useMenuBarAction('snapToGrid', onGrid, grid);
  useMenuBarAction('minimap', () => setMinimap(!minimap), minimap);
  useMenuBarAction('tethers', () => view.onTethers(!view.tethers), view.tethers);
  useMenuBarAction('whiteboardMarks', () => view.onMarks(!view.marks), view.marks);
  return (
    <>
      {minimap && (
        <BoardMinimap look={look} label="Minimap" />
      )}
      <Island className="zoom-controls island-bottom-right" role="group" aria-label="Zoom">
        {usageOnBoard && !simplified && <UsagePill separated />}
        <ToolButton size="sm" icon={<Minus />} label="Zoom out" onClick={() => void zoomOut()} />
        <ZoomLevel onFit={() => void fitView({ maxZoom: 1 })} />
        <ToolButton size="sm" icon={<Plus />} label="Zoom in" onClick={() => void zoomIn()} />
        <IslandSeparator />
        {simplified ? (
          <ViewPopover {...view} toggles={{ grid, onGrid, minimap, onMinimap: () => setMinimap(!minimap) }} />
        ) : (
          <>
            <ViewPopover {...view} />
            <ToolButton size="sm" icon={<Grid3x3 />} label="Snap to grid" hint={grid ? 'Stop snapping to the grid' : 'Snap what you drag to the grid'} pressed={grid} onClick={onGrid} />
            <ToolButton size="sm" icon={<MapIcon />} label="Minimap" hint={minimap ? 'Hide the minimap' : 'Show the minimap'} pressed={minimap} onClick={() => setMinimap(!minimap)} />
          </>
        )}
      </Island>
    </>
  );
}

/** The zoom, which fits the board in view when clicked: alone, it is the one part that draws again at every step of a zoom. */
function ZoomLevel({ onFit }: { onFit(): void }) {
  const percent = useStore((state) => Math.round(state.transform[2] * 100));
  return (
    <Button size="sm" variant="ghost" className="zoom-level" aria-label={`Fit view (${percent}%)`} tooltip="Fit the board in view" onClick={onFit}>
      {percent}%
    </Button>
  );
}

/**
 * A board's minimap, the same on every level: the main board's and each huddle's own. A see-through island: the board
 * shows behind it, its nodes drawn as `look` says and the view as an outline.
 */
export const BoardMinimap = memo(function BoardMinimap({ look, label }: { look: MinimapLook; label: string }) {
  // The same function while what marks a node is: a new one draws every node on the minimap again.
  const nodeClassName = useCallback((node: Node) => (look.marked(node) ? MARKED : ''), [look]);
  return (
    <MiniMap
      className="board-minimap"
      style={MINIMAP_SIZE}
      pannable
      zoomable
      nodeColor={look.fill}
      nodeStrokeColor={look.edge}
      nodeClassName={nodeClassName}
      nodeComponent={MarkedNode}
      maskStrokeColor="var(--accent-ink)"
      maskStrokeWidth={VIEW_EDGE_PX}
      ariaLabel={label}
    />
  );
});

/**
 * `--size-minimap-width` and `--size-minimap-height`, which React Flow must know: it fits the board to this shape. Worked
 * out for another, the outer edge of the view's mask, stroked like the view, shows as lines inside the frame.
 */
const MINIMAP_SIZE = { width: 184, height: 118 };

/** How thick the view's outline is, px on the screen. */
const VIEW_EDGE_PX = 1.5;

/** The class of a node on the minimap that carries the mark of its own board inside. */
const MARKED = 'board-minimap-marked';

/** A node on the minimap: its box, and for a tile with its own board inside, a small board in its top-right corner. */
function MarkedNode(props: MiniMapNodeProps) {
  if (!props.className.split(' ').includes(MARKED)) return <MiniMapNode {...props} />;
  const { x, y, width, height } = props;
  const side = Math.min(width, height) * MARK_SHARE;
  const inset = side / 3;
  return (
    <g data-testid="minimap-huddle-mark">
      <MiniMapNode {...props} />
      <rect className="board-minimap-mark" x={x + width - side - inset} y={y + inset} width={side} height={side} rx={side / 4} ry={side / 4} />
    </g>
  );
}

/** How big the mark is, as a share of the node's shorter side. */
const MARK_SHARE = 0.4;
