import { useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '@xyflow/react';

/** The layer of `canvas` itself that moves and zooms with its view, and not that of a canvas inside it, which comes first. */
export const layerOf = (canvas: Element): Element | undefined =>
  [...canvas.querySelectorAll('.react-flow__viewport-portal')].find((layer) => layer.closest('.react-flow') === canvas);

/**
 * React Flow's `ViewportPortal`, for a canvas that may have another inside it, as the board does while an expanded tile
 * shows a whiteboard. React Flow's own draws in the first layer it finds in its canvas, which is then the inner one's.
 */
export function CanvasLayer({ children }: { children: ReactNode }) {
  const canvas = useStore((state) => state.domNode);
  const layer = useMemo(() => (canvas === null ? undefined : layerOf(canvas)), [canvas]);
  return layer === undefined ? null : createPortal(children, layer);
}
