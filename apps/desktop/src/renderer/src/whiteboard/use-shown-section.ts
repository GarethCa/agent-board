// The section of a whiteboard its sheet is on, and Present, which shows one at a time as a slide.
import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useReactFlow, useStore, type Viewport } from '@xyflow/react';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { sectionsOf } from '@agent-board/daemon/whiteboard-scope';
import { contains, centreOf, type Rect } from '../geometry';
import { motionDuration, tokenNumber } from '../theme';
import { steppedSection, stillShown } from './sections';
import { FIT_OVER_TOOLS, FIT_OVER_TOOLS_NARROW, FIT_PRESENTED, fitOptions, inRoom, isNarrow, middleOf, viewOf, type SheetFit } from './sheet-view';

/** How long the sheet takes to go from one section to another. */
const moveMs = () => motionDuration(tokenNumber('--motion-base'));

export function useShownSection(items: readonly WhiteboardItem[], framed: RefObject<boolean>) {
  const { setViewport, getViewport, fitView } = useReactFlow();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const fit = isNarrow(width) ? FIT_OVER_TOOLS_NARROW : FIT_OVER_TOOLS;
  const sections = useMemo(() => sectionsOf(items), [items]);
  const [id, setId] = useState<string>();
  const [asked, setAsked] = useState(false);
  const shown = sections.find((section) => section.id === id);
  const presenting = asked && shown !== undefined;

  const look = (rect: Rect, into: SheetFit) => {
    framed.current = true;
    void setViewport(viewOf(rect, { width, height }, into), { duration: moveMs() });
  };
  const show = (section: (Rect & { id: string }) | undefined) => {
    setId(section?.id);
    if (presenting) return;
    if (section !== undefined) look(section, fit);
    else void fitView({ ...fitOptions(fit), duration: moveMs() });
  };
  // A slide fills the sheet, whatever becomes of its size or the section's.
  const slide = presenting ? shown : undefined;
  useEffect(() => {
    if (slide !== undefined) look(slide, FIT_PRESENTED);
    // Only as the slide, or the room for it, changes.
  }, [slide?.id, slide?.x, slide?.y, slide?.width, slide?.height, width, height]);
  // Deleted while it was shown: there is no slide to go on with.
  const lost = asked && shown === undefined;
  useEffect(() => {
    if (lost) setAsked(false);
  }, [lost]);

  return {
    /** How the sheet is fitted as it is drawn on. */
    fit,
    sections,
    shown,
    presenting,
    show,
    /** Goes `step` sections along; past either end it stays. */
    step: (step: 1 | -1) => {
      const next = steppedSection(sections, id, step);
      if (next !== undefined) show(next);
    },
    present: () => {
      framed.current = true;
      setId((shown ?? sections[0])?.id);
      setAsked(true);
    },
    leave: () => {
      setAsked(false);
      if (shown !== undefined) look(shown, fit);
    },
    /** Brings `rect` into view if any of it is out, no nearer than the sheet is. */
    reveal: (rect: Rect) => {
      const view = getViewport();
      if (inRoom(rect, view, { width, height }, fit)) return;
      look(rect, { ...fit, maxZoom: Math.min(view.zoom, 1) });
      if (shown !== undefined && !contains(shown, centreOf(rect))) setId(undefined);
    },
    /** The sheet was moved by hand to `view`. */
    moved: (view: Viewport) => {
      if (!stillShown(shown, middleOf(view, { width, height }, fit))) setId(undefined);
    },
  };
}
export type ShownSection = ReturnType<typeof useShownSection>;
