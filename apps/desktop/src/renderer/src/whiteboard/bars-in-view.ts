import { useLayoutEffect, useRef } from 'react';
import { useStore } from '@xyflow/react';

/** Every bar there is over a picked thing. */
const BARS = '.item-bar, .sticky-toolbar, .connector-bar';
/** How far a bar is kept from the sheet's edges. */
const EDGE = 8;
/** How far under a thing its bar goes when there is no room over it: clear of the handle that turns it. */
const UNDER = 48;
/** The same for a section, which is never turned: clear of the dots a line is drawn from. */
const UNDER_SECTION = 12;

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

const meet = (one: Box, other: Box): boolean => one.left < other.right && one.right > other.left && one.top < other.bottom && one.bottom > other.top;

/** How far along one axis brings start..end within from..to; one too long for it keeps its start in. */
const nudge = (start: number, end: number, from: number, to: number): number => Math.max(from - start, Math.min(0, to - end));

/**
 * How far to move a picked thing's bar for all of it to show on the sheet: nowhere once the thing itself is out of
 * sight. With no room over the thing it goes under it, where it can still be dragged, if there is room there. Under a
 * `section` it always goes, as low as it can: over it, it would cover the title and what is drawn at its top. `foot` is
 * where the room ends: at the tools, which would cover a bar; `head` where it starts, under the sections' tabs.
 */
export function intoView(bar: Box, picked: Box, sheet: Box, { head = sheet.top, foot = sheet.bottom, section = false }: { head?: number | undefined; foot?: number | undefined; section?: boolean } = {}): { x: number; y: number } {
  if (!meet(picked, sheet)) return { x: 0, y: 0 };
  const lowest = foot - EDGE - bar.bottom;
  const under = picked.bottom + (section ? UNDER_SECTION : UNDER) - bar.top;
  const highest = head + EDGE - bar.top;
  const flips = bar.top < head + EDGE && (section || under <= lowest);
  const x = nudge(bar.left, bar.right, sheet.left + EDGE, sheet.right - EDGE);
  return { x, y: flips ? Math.max(highest, Math.min(under, lowest)) : nudge(bar.top, bar.bottom, head + EDGE, foot - EDGE) };
}

/**
 * Keeps a picked item's or line's bar on the sheet, which cuts off what is past its edges. They are the board's own
 * bars, placed by React Flow with `transform`; this moves them with `translate`, which it leaves alone.
 */
export function BarsInView() {
  const pane = useStore((state) => state.domNode);
  // Whatever can move a bar, or bring one up.
  const nodes = useStore((state) => state.nodes);
  const edges = useStore((state) => state.edges);
  const transform = useStore((state) => state.transform);
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const moved = useRef(new WeakMap<Element, { x: number; y: number }>());
  useLayoutEffect(() => {
    if (pane === null) return;
    const place = () => {
      const picked = pane.querySelector('.react-flow__node.selected, .react-flow__edge.selected');
      if (picked === null) return;
      const sheet = pane.getBoundingClientRect();
      const around = pane.closest('.whiteboard-sheet');
      const foot = around?.querySelector('.whiteboard-toolbar, .whiteboard-history')?.getBoundingClientRect().top;
      const head = around?.querySelector('.whiteboard-sections')?.getBoundingClientRect().bottom;
      const section = picked.matches('.react-flow__node-section');
      for (const bar of pane.querySelectorAll<HTMLElement>(BARS)) {
        const was = moved.current.get(bar) ?? { x: 0, y: 0 };
        // A line's bar is drawn at the sheet's zoom, an item's always at its own size.
        const zoom = bar.classList.contains('connector-bar') ? transform[2] : 1;
        const { left, top, right, bottom } = bar.getBoundingClientRect();
        const [x, y] = [was.x * zoom, was.y * zoom];
        const by = intoView({ left: left - x, right: right - x, top: top - y, bottom: bottom - y }, picked.getBoundingClientRect(), sheet, { head, foot, section });
        const now = { x: by.x / zoom, y: by.y / zoom };
        moved.current.set(bar, now);
        bar.style.translate = `${now.x}px ${now.y}px`;
      }
    };
    place();
    // A bar can grow while nothing on the sheet changes, as one that asks something does.
    const grown = new ResizeObserver(place);
    for (const bar of pane.querySelectorAll(BARS)) grown.observe(bar);
    return () => grown.disconnect();
  }, [pane, nodes, edges, transform, width, height]);
  return null;
}
