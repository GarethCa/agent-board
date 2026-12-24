// What part of a whiteboard its sheet shows, clear of what floats over it. No React here, so it is unit-tested.
import type { Viewport } from '@xyflow/react';
import { centreOf, clamp, type Point, type Rect, type Size } from '../geometry';

/** How a drawing is fitted: no nearer than `maxZoom`, with room left round it in the sheet's own pixels. */
export interface SheetFit {
  maxZoom: number;
  x: number;
  top: number;
  bottom: number;
}

/** The furthest a sheet is zoomed, out and in. */
export const ZOOM = { min: 0.1, max: 4 } as const;
/** Whether a sheet this wide is narrow: what floats over it is made smaller. `whiteboard.css` has the same width. */
export const isNarrow = (width: number): boolean => width < 640;
/** Only looked at: a small drawing at its own size, never blown up. */
export const FIT: SheetFit = { maxZoom: 1, x: 24, top: 24, bottom: 24 };
/** The same, clear of the sections' names over it and who drew it under it. */
export const FIT_SIGNED: SheetFit = { maxZoom: 1, x: 24, top: 40, bottom: 40 };
/** Drawn on: clear of the sections' tabs at its head, and the tools and the history at its foot, with three names signed and room for a section's bar. */
export const FIT_OVER_TOOLS: SheetFit = { maxZoom: 1, x: 40, top: 64, bottom: 188 };
/** The same in a narrow sheet, where who drew it is under the tabs, and the tools or the history at its foot. */
export const FIT_OVER_TOOLS_NARROW: SheetFit = { maxZoom: 1, x: 24, top: 84, bottom: 76 };
/** A section as a slide: as big as it goes over the bar that steps them. */
export const FIT_PRESENTED: SheetFit = { maxZoom: 2, x: 32, top: 32, bottom: 80 };

const px = (size: number) => `${size}px` as const;
/** `fit` as React Flow takes it. */
export const fitOptions = ({ maxZoom, x, top, bottom }: SheetFit) => ({ maxZoom, padding: { x: px(x), top: px(top), bottom: px(bottom) } });

/** The view with `rect` in the middle of the room `fit` leaves on a sheet of `size`. */
export function viewOf(rect: Rect, { width, height }: Size, { maxZoom, x, top, bottom }: SheetFit): Viewport {
  const zoom = clamp(Math.min((width - 2 * x) / rect.width, (height - top - bottom) / rect.height), ZOOM.min, maxZoom);
  const middle = centreOf(rect);
  return { x: width / 2 - middle.x * zoom, y: (top + height - bottom) / 2 - middle.y * zoom, zoom };
}

/** The place on the paper in the middle of that room. */
export const middleOf = ({ x, y, zoom }: Viewport, { width, height }: Size, { top, bottom }: SheetFit): Point => ({
  x: (width / 2 - x) / zoom,
  y: ((top + height - bottom) / 2 - y) / zoom,
});

/** Whether all of `rect` is in that room. */
export function inRoom(rect: Rect, { x, y, zoom }: Viewport, { width, height }: Size, { top, bottom }: SheetFit): boolean {
  const [left, head] = [rect.x * zoom + x, rect.y * zoom + y];
  // One fitted exactly is in it, however its sums round.
  const slack = 0.5;
  return left >= -slack && left + rect.width * zoom <= width + slack && head >= top - slack && head + rect.height * zoom <= height - bottom + slack;
}

/** The room an author's note is given beside what it is of. */
const NOTE_ROOM = 200;

/** Where the note saying who drew what is in `rect` goes, on a sheet `width` wide: beside it where there is room. */
export function noteSide(rect: Rect, { x, zoom }: Pick<Viewport, 'x' | 'zoom'>, width: number): 'right' | 'left' | 'under' {
  if ((rect.x + rect.width) * zoom + x + NOTE_ROOM <= width) return 'right';
  return rect.x * zoom + x >= NOTE_ROOM ? 'left' : 'under';
}

/** Neither panned nor zoomed, and nothing on it picked: a tile's picture of a sheet, and a section presented. */
export const LOOKED_AT = {
  nodesDraggable: false,
  nodesConnectable: false,
  elementsSelectable: false,
  zoomOnPinch: false,
  panOnDrag: false,
  preventScrolling: false,
  panActivationKeyCode: null,
} as const;
/** A section presented: Esc ends that first. */
export const LOOKED_AT_PRESENTED = { ...LOOKED_AT, 'data-own-escape': '' } as const;
