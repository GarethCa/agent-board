import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gathered } from './sheet-parts';

describe('gathered', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('makes one call of a burst, and another of the next one', () => {
    const call = vi.fn();
    const { soon } = gathered(call, 400);
    for (let index = 0; index < 5; index += 1) soon();
    expect(call).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(call).toHaveBeenCalledTimes(1);
    soon();
    vi.advanceTimersByTime(400);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('still calls while events never stop coming, and makes none once stopped', () => {
    const call = vi.fn();
    const { soon, stop } = gathered(call, 400);
    for (let ms = 0; ms < 1000; ms += 100) {
      soon();
      vi.advanceTimersByTime(100);
    }
    expect(call).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(1000);
    expect(call).toHaveBeenCalledTimes(2);
  });
});
