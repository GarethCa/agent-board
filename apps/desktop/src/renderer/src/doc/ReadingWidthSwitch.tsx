import { Segmented, Tooltip } from '../ui';
import { setViewSetting, useViewSetting } from '../board/view-settings';
import { READING_WIDTHS } from './reading-width';

const FITS = 'The pane is narrower than the column already';

/**
 * A document view's width control: its Markdown in its column or at full width, kept as a view setting. Shown but
 * disabled while it has nothing to change, so the header doesn't jump: `fits` while the column already fills the pane,
 * `off` (why, as its tooltip) while the text isn't being read, as in Edit.
 */
export function ReadingWidthSwitch({ fits = false, off }: { fits?: boolean | undefined; off?: string | undefined }) {
  const width = useViewSetting('readingWidth');
  const why = off ?? (fits ? FITS : undefined);
  return (
    <Tooltip content={why ?? 'Text width: a reading column, or the pane’s full width'}>
      <span className="read-width" data-testid="reading-width">
        <Segmented aria-label="Text width" value={width} disabled={why !== undefined} onChange={(next) => setViewSetting('readingWidth', next)} options={READING_WIDTHS} />
      </span>
    </Tooltip>
  );
}
