// The size a queue or steps card takes as it folds and unfolds, and how far its rows are scrolled.
import type { CardSize } from '@agent-board/daemon/protocol';
import type { Rect } from '../../geometry';

export { foldTo } from '@agent-board/daemon/card-fold';

/**
 * How much bigger than its icon (`base`) a folded card is drawn: its frame's width over the icon's. A folded card is a
 * picture, sized with its shape kept, so the width says it all.
 */
export function pictureScale(frame: CardSize, base: CardSize): number {
  const scale = frame.width / base.width;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/** The least and most a folded icon is drawn, against its own size. */
const LEAST_PICTURE = 0.5;
const MOST_PICTURE = 4;

/** The frames a folded icon `base` big can be resized between, its shape kept. */
export function foldedBounds(base: CardSize): { least: CardSize; most: CardSize } {
  const times = (by: number) => ({ width: Math.round(base.width * by), height: Math.round(base.height * by) });
  return { least: times(LEAST_PICTURE), most: times(MOST_PICTURE) };
}

/**
 * Where a list scrolled to `scrollTop`, `clientHeight` tall, scrolls to so a row from `top` to `bottom` (in the list's
 * scrolled content) is in view: as little as it takes, its top first when it is taller than the list.
 */
export function scrollToShow({ scrollTop, clientHeight }: { scrollTop: number; clientHeight: number }, { top, bottom }: { top: number; bottom: number }): number {
  if (top < scrollTop) return top;
  if (bottom > scrollTop + clientHeight) return Math.min(top, bottom - clientHeight);
  return scrollTop;
}

/** A pixel or so of rounding is not a pull. */
const SLACK = 1;

/**
 * Whether a resize pulled a card's height: by more than a pixel's rounding from `from`, the height its frame had as
 * the handle was taken.
 */
export const heightPulled = (height: number, from: number): boolean => Math.abs(height - from) > SLACK;

/**
 * The frame a card keeps from a resize. One whose frame grew round what it drew while selected (`grown`, the height it
 * had then) keeps its saved height unless the resize pulled its height: widened, it is wider, not taller.
 */
export function keptFrame(frame: Rect, { grown, saved }: { grown: number | undefined; saved: number }): Rect {
  return grown !== undefined && !heightPulled(frame.height, grown) ? { ...frame, height: saved } : frame;
}
