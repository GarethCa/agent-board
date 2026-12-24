import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ReviewPage } from '@agent-board/daemon/protocol';
import { followReviewPages } from './follow-review-pages';
import { newlyWritten } from './review-page';

/** Undefined until the pages are read, and outside a provider: most galleries have no review pages. */
const ReviewPagesContext = createContext<readonly ReviewPage[] | undefined>(undefined);

/** Every agent's review pages, as the daemon has them and every window hears them change. */
export function ReviewPagesProvider({ children }: { children: ReactNode }) {
  const [pages, setPages] = useState<readonly ReviewPage[]>();
  useEffect(() => followReviewPages(window.agentBoard.reviews, setPages), []);
  return <GivenReviewPages pages={pages}>{children}</GivenReviewPages>;
}

/** The pages handed down as given, with no daemon to read them from: a gallery's, or a test's. */
export function GivenReviewPages({ pages, children }: { pages: readonly ReviewPage[] | undefined; children?: ReactNode }) {
  return <ReviewPagesContext value={pages}>{children}</ReviewPagesContext>;
}

/** Every agent's review pages, or undefined until they are read. */
export function useAllReviewPages(): readonly ReviewPage[] | undefined {
  return use(ReviewPagesContext);
}

/** Calls `onWritten` for each review page an agent writes while the window is open, and for each new round of one. */
export function useWrittenReviewPages(onWritten: (page: ReviewPage) => void): void {
  const pages = useAllReviewPages();
  const seen = useRef<ReadonlyMap<string, number | null>>(undefined);
  const latest = useRef(onWritten);
  latest.current = onWritten;
  useEffect(() => {
    if (pages === undefined) return;
    const next = newlyWritten(seen.current, pages);
    seen.current = next.seen;
    for (const page of next.opened) latest.current(page);
  }, [pages]);
}
