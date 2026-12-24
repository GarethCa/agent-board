import type { ReactNode } from 'react';
import { Check, CircleDashed, X } from 'lucide-react';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import { chipPageOf, reviewChip, type ReviewChipFace } from '../review/review-chip';
import { useAllReviewPages } from '../review/ReviewPagesProvider';
import { Chip } from '../ui';
import { stopPropagation } from './tile-parts';

const MARKS: Record<NonNullable<ReviewChipFace['mark']>, ReactNode> = {
  sent: <CircleDashed aria-hidden />,
  done: <Check aria-hidden />,
  failed: <X className="hybrid-tile-verdict-failed" aria-hidden />,
};

/** The review a tile shows, with the agent that wrote it: the tile's own, or for a huddle's, one of its helpers. */
export interface TileReview {
  page: ReviewPage;
  author: Agent;
  face: ReviewChipFace;
}

/** The review an agent's tile shows, from every page kept: undefined while it, and its huddle's helpers, have none. */
export function useTileReview(agent: Agent, helpers: readonly Agent[] = []): TileReview | undefined {
  const members = [agent, ...helpers];
  const page = chipPageOf(
    useAllReviewPages(),
    members.map((each) => each.sessionId),
  );
  const author = members.find((each) => each.sessionId === page?.sessionId);
  return page === undefined || author === undefined ? undefined : { page, author, face: reviewChip(page) };
}

/**
 * A review page's verdict, in its colour, and what its last press came to: clicking it opens the page's Review tab. What
 * follows the verdict's word is a part of its own, which a full foot leaves out (`detailFolds`).
 */
export function ReviewVerdictChip({ face, open, foldRank, detailFolds = false }: { face: ReviewChipFace; open(): void; foldRank?: number | undefined; detailFolds?: boolean }) {
  const at = face.text.indexOf(' · ');
  const word = at === -1 ? face.text : face.text.slice(0, at);
  return (
    <Chip className="hybrid-tile-verdict nodrag" data-testid="tile-verdict" data-tone={face.tone} data-mark={face.mark} data-fold-rank={foldRank} aria-label={`Review: ${face.text}`} title={face.title} onClick={open} onDoubleClick={stopPropagation}>
      {face.mark === 'sent' && MARKS.sent}
      <span className="hybrid-tile-badge-text">
        {word}
        {at !== -1 && <span className="hybrid-tile-verdict-detail" data-fold-detail={detailFolds ? '' : undefined}>{face.text.slice(at)}</span>}
      </span>
      {face.mark !== undefined && face.mark !== 'sent' && MARKS[face.mark]}
    </Chip>
  );
}
