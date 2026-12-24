// Every review page, read once and followed. Apart from its provider, so it is tested with no window.
import type { ReviewPage, ReviewPageUpdatedEvent } from '@agent-board/daemon/protocol';
import { withPageChange } from './review-page';

/** How long after a failed read the pages are read again. */
export const REREAD_MS = 3000;

interface ReviewPagesSource {
  pages(): Promise<ReviewPage[]>;
  onPagesChanged(hear: (change: ReviewPageUpdatedEvent) => void): () => void;
}

/**
 * Tells `show` the pages once they are read, and again at each change, until the function it returns is called. A
 * failed read is tried again until one succeeds; nothing is shown before, as a page missing from a part of them would
 * pass for one cleared, and close its tab.
 */
export function followReviewPages(source: ReviewPagesSource, show: (pages: readonly ReviewPage[]) => void): () => void {
  let pages: readonly ReviewPage[] | undefined;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // Subscribed before the read: a change that crossed it is applied again on top.
  const early: ReviewPageUpdatedEvent[] = [];
  const unsubscribe = source.onPagesChanged((change) => {
    if (pages === undefined) {
      early.push(change);
      return;
    }
    pages = withPageChange(pages, change);
    show(pages);
  });
  const read = () =>
    source.pages().then(
      (listed) => {
        if (stopped) return;
        pages = early.reduce<readonly ReviewPage[]>(withPageChange, listed);
        show(pages);
      },
      () => {
        if (!stopped) retry = setTimeout(() => void read(), REREAD_MS);
      },
    );
  void read();
  return () => {
    stopped = true;
    clearTimeout(retry);
    unsubscribe();
  };
}
