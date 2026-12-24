import type { ReviewPage, ReviewPageUpdatedEvent } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followReviewPages, REREAD_MS } from './follow-review-pages';

const page = (pr: string, round = 1): ReviewPage => ({ sessionId: 's1', pr, verdict: 'none', round, tabs: [], buttons: [], writtenAt: '2026-01-01T09:00:00.000Z', commit: null, presses: [] });
const change = (review: ReviewPage): ReviewPageUpdatedEvent => ({ type: 'reviewPage.updated', sessionId: review.sessionId, pr: review.pr, review });

function source(...reads: (() => Promise<ReviewPage[]>)[]) {
  let hear: ((change: ReviewPageUpdatedEvent) => void) | undefined;
  return {
    pages: vi.fn(() => reads.shift()!()),
    onPagesChanged: (listener: (change: ReviewPageUpdatedEvent) => void) => {
      hear = listener;
      return () => (hear = undefined);
    },
    send: (event: ReviewPageUpdatedEvent) => hear?.(event),
  };
}

describe('following the review pages', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reads them again after a failed read, showing nothing until one succeeds, then every change', async () => {
    const from = source(
      () => Promise.reject(new Error('the daemon is restarting')),
      () => Promise.resolve([page('acme/app#7')]),
    );
    const show = vi.fn();
    followReviewPages(from, show);
    await vi.advanceTimersByTimeAsync(0);
    from.send(change(page('acme/app#8')));
    expect(show).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REREAD_MS);
    expect(show).toHaveBeenLastCalledWith([page('acme/app#7'), page('acme/app#8')]);
    from.send(change(page('acme/app#7', 2)));
    expect(show).toHaveBeenLastCalledWith([page('acme/app#7', 2), page('acme/app#8')]);
  });

  it('stops reading once it is stopped', async () => {
    const from = source(() => Promise.reject(new Error('gone')));
    const stop = followReviewPages(from, () => {});
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(REREAD_MS * 2);
    expect(from.pages).toHaveBeenCalledTimes(1);
  });
});
