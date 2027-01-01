import type { Agent } from '@agent-board/daemon/protocol';
import { EmptyState } from '../ui';
import { useReviews } from './ReviewsProvider';
import { roundsOf } from './reviews';
import { ReviewViewer } from './ReviewViewer';

/**
 * An implementer's review rounds in a pane of their own, as its window's Review tab shows them, so its pull request can
 * sit beside them. `onDismissed` hears that its latest round was dismissed; the tab stays shown until it is closed.
 */
export function ReviewTab({ implementer, onDismissed }: { implementer: Agent; onDismissed(): void }) {
  const rounds = roundsOf(useReviews(), implementer.sessionId);
  if (rounds.length === 0) {
    return (
      <div className="review-none" data-page-theme="match">
        <EmptyState title="No review yet">Its rounds show here once a reviewer starts one.</EmptyState>
      </div>
    );
  }
  return <ReviewViewer key={rounds.length} implementer={implementer} rounds={rounds} onDismissed={onDismissed} />;
}
