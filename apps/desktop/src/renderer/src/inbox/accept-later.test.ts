import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCEPT_AFTER_MS } from '../../../shared/accept';
import { acceptLater, pendingAccept, undoAccept } from './accept-later';

describe('accepting changes after a moment, with Undo', () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
  afterEach(() => vi.useRealTimers());

  it('holds the accept for ten seconds, and never accepts once undone', () => {
    const accept = vi.fn();
    acceptLater('a', accept);
    expect(pendingAccept('a')).toBe(1_000 + ACCEPT_AFTER_MS);
    vi.advanceTimersByTime(ACCEPT_AFTER_MS - 1);
    expect(accept).not.toHaveBeenCalled();
    expect(undoAccept('a')).toBe(true);
    vi.advanceTimersByTime(ACCEPT_AFTER_MS);
    expect(accept).not.toHaveBeenCalled();
    expect(pendingAccept('a')).toBeUndefined();
  });
});
