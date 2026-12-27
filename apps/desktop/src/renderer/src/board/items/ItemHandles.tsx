// The handles of a picked thing, drawn over everything on the board. Each thing is its own stack, so a handle drawn
// inside one is covered by whatever is stacked above it. These are drawn in a layer over all of them instead, and the
// thing keeps its place in the stack.
import { createContext, useContext, useRef, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { NodeResizer, useNodeId, useStore, type ReactFlowState } from '@xyflow/react';
import type { Rect } from '../../geometry';
import { useTabPressesThrough } from '../zone-tab-presses';
import { CanvasLayer } from './CanvasLayer';

/** The angle the item round this is drawn at, as it is turned too: its handles are drawn at it. */
export const ItemAngleContext = createContext(0);

interface HandlesBox extends Rect {
  kind: string | undefined;
}

/** Where the node `id` is drawn on the board, before it is turned; undefined until it is measured. */
export function handlesBox({ nodeLookup }: Pick<ReactFlowState, 'nodeLookup'>, id: string): HandlesBox | undefined {
  const node = nodeLookup.get(id);
  const { width, height } = node?.measured ?? {};
  if (node === undefined || width === undefined || height === undefined) return undefined;
  return { ...node.internals.positionAbsolute, width, height, kind: node.type };
}

const sameBox = (a: HandlesBox | undefined, b: HandlesBox | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.kind === b.kind);

/**
 * Draws the handles in `children` round the node this is in, over everything on the board. They are still that node's:
 * React Flow's resize controls and React's events find it as if they were inside. `nopan`: nor does a drag on one pan.
 */
export function ItemHandles({ children }: { children: ReactNode }) {
  const id = useNodeId()!;
  const angle = useContext(ItemAngleContext);
  const box = useStore((state) => handlesBox(state, id), sameBox);
  // They may cross a zone's tab, whose buttons keep their presses.
  const ref = useRef<HTMLDivElement>(null);
  useTabPressesThrough(ref);
  if (box === undefined) return null;
  return (
    <CanvasLayer>
      <div
        ref={ref}
        className="item-handles nopan"
        data-node={id}
        data-kind={box.kind}
        data-rotated={angle !== 0 ? '' : undefined}
        style={{ '--box-x': `${box.x}px`, '--box-y': `${box.y}px`, '--box-width': `${box.width}px`, '--box-height': `${box.height}px`, rotate: `${angle}deg` } as CSSProperties}
      >
        {children}
      </div>
    </CanvasLayer>
  );
}

/** React Flow's `NodeResizer`, its handles and lines over everything on the board. */
export function ItemResizer({ isVisible = true, ...resizer }: ComponentProps<typeof NodeResizer>) {
  if (!isVisible) return null;
  return (
    <ItemHandles>
      <NodeResizer {...resizer} />
    </ItemHandles>
  );
}

/** `ItemResizer` in a sticky note's colour, as most items' is. */
export const StickyResizer = (resizer: Omit<ComponentProps<typeof ItemResizer>, 'color'>) => <ItemResizer color="var(--sticky-resizer)" {...resizer} />;
