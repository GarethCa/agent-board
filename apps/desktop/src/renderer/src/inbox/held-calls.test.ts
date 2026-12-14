import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { heldCalls } from './held-calls';

describe('calls held for Undo', () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
  afterEach(() => vi.useRealTimers());

  it('lists the keys that wait, the same set until one changes', () => {
    const calls = heldCalls(5_000);
    const before = calls.waiting();
    expect(calls.waiting()).toBe(before);
    calls.later('a', () => {});
    calls.later('b', () => {});
    const both = calls.waiting();
    expect([...both]).toEqual(['a', 'b']);
    expect(calls.waiting()).toBe(both);
    calls.undo('a');
    expect([...calls.waiting()]).toEqual(['b']);
    vi.advanceTimersByTime(5_000);
    expect(calls.waiting().size).toBe(0);
  });

  it('sends nothing when undone in time, and runs once when not', () => {
    const calls = heldCalls(5_000);
    const undone = vi.fn();
    const kept = vi.fn();
    calls.later('a', undone);
    calls.later('b', kept);
    vi.advanceTimersByTime(4_999);
    expect(calls.undo('a')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(undone).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(calls.pendingAt('b')).toBeUndefined();
  });
});
