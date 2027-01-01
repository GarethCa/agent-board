import { ReadingView } from './ReadingView';
import type { ReadingWidth } from './reading-width';
import { REVIEW } from './reading-fixture';

const TITLE = 'Review of the interface size change (PR #578), round 1';

/**
 * The views of a long document for the visual shots: wide with its rail, at the top and at its findings, narrow, and
 * wider than its column at full width. In the app's theme, as a document's tab is.
 */
const FRAMES: { name: string; width: number; height: number; column?: ReadingWidth }[] = [
  { name: 'wide-top', width: 980, height: 640 },
  { name: 'wide-findings', width: 980, height: 640 },
  { name: 'narrow', width: 600, height: 640 },
  { name: 'full', width: 1200, height: 480, column: 'full' },
];

export function ReadingGallery() {
  return (
    <section data-testid="reading-gallery" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
      {FRAMES.map(({ name, width, height, column }) => (
        <div key={name} data-page-theme="match" data-testid={`reading-${name}`} style={{ display: 'flex', width, height }}>
          <ReadingView text={REVIEW} title={TITLE} path={`gallery:${name}`} onOpenLink={() => {}} {...(column === undefined ? {} : { width: column })} />
        </div>
      ))}
    </section>
  );
}
