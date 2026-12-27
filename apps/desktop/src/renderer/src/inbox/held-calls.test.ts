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

  it("keeps each key's apart, and a second call before the first fires doesn't run twice", () => {
    const calls = heldCalls(5_000);
    const first = vi.fn();
    const again = vi.fn();
    const other = vi.fn();
    calls.later('a', first);
    calls.later('a', again);
    calls.later('b', other);
    calls.undo('b');
    vi.advanceTimersByTime(5_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(again).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
  });

  it('waits as long as it is told to, where a test shortens the moment', () => {
    const calls = heldCalls(5_000);
    const call = vi.fn();
    calls.later('a', call, 500);
    expect(calls.pendingAt('a')).toBe(1_500);
    vi.advanceTimersByTime(500);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('tells its listeners when one starts, is undone and fires', () => {
    const calls = heldCalls(5_000);
    const heard = vi.fn();
    const stop = calls.onChange(heard);
    calls.later('a', () => {});
    calls.undo('a');
    calls.later('a', () => {});
    vi.advanceTimersByTime(5_000);
    expect(heard).toHaveBeenCalledTimes(4);
    stop();
    calls.later('a', () => {});
    expect(heard).toHaveBeenCalledTimes(4);
  });
});
