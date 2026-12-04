// How wide a Markdown document's text reads: in its column, capped at a width that keeps a line to read, or at the
// view's full width. Kept as a view setting, so it holds between openings and in every window.
import type { SegmentedOption } from '../ui';

export type ReadingWidth = 'column' | 'full';

/** The width control's choices, in the header of a document's view. */
export const READING_WIDTHS: readonly SegmentedOption<ReadingWidth>[] = [
  { id: 'column', label: 'Column' },
  { id: 'full', label: 'Full width' },
];

/**
 * Whether the column already fills its pane, so Column and Full width look the same: `column` is how wide the column
 * would be, `pane` how wide the pane is, in px.
 */
export function columnFills(column: number, pane: number): boolean {
  return column >= pane - 1;
}

/** The setting as saved (view state, read back untyped): the column unless full width was saved. */
export function readingWidthFrom(saved: unknown): ReadingWidth {
  return saved === 'full' ? 'full' : 'column';
}
