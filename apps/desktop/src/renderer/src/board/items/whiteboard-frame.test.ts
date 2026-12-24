import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { frameLook, itemsText, onceStill, STILL_MS, whiteboardMarksFrom } from './whiteboard-frame';

describe("a whiteboard's frame on the board", () => {
  it('is drawn in full, then with its name over a faint canvas, then as its icon', () => {
    expect([2, 1, 0.6, 0.59, 0.35, 0.2, 0.19, 0.05].map(frameLook)).toEqual(['full', 'full', 'full', 'named', 'named', 'named', 'icon', 'icon']);
  });

  it('says how much is on it', () => {
    expect([0, 1, 14].map(itemsText)).toEqual(['Empty', '1 item', '14 items']);
  });

  it('shows who drew what only once that is turned on', () => {
    expect([undefined, 'yes', false, true].map(whiteboardMarksFrom)).toEqual([false, false, false, true]);
  });
});

describe('waiting for the camera to be still', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A camera to move, and how many follow it. */
  function board() {
    const followers = new Set<() => void>();
    let transform = [0, 0, 1];
    return {
      followers,
      set(next: number[]) {
        transform = next;
        for (const follower of [...followers]) follower();
      },
      getState: () => ({ transform }),
      subscribe(onChange: () => void) {
        followers.add(onChange);
        return () => void followers.delete(onChange);
      },
    };
  }

  it('goes ahead on a board that is still, and then follows it no more', () => {
    const camera = board();
    const run = vi.fn();
    onceStill(camera, run);
    vi.advanceTimersByTime(STILL_MS);
    expect(run).toHaveBeenCalledOnce();
    expect(camera.followers.size).toBe(0);
  });

  it('waits out a pan or a pinch, however long', () => {
    const camera = board();
    const run = vi.fn();
    onceStill(camera, run);
    for (let step = 1; step <= 20; step++) {
      vi.advanceTimersByTime(STILL_MS - 1);
      camera.set([step, 0, 1]);
    }
    vi.advanceTimersByTime(STILL_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledOnce();
  });

  it('is not held up by other changes to the board', () => {
    const camera = board();
    const run = vi.fn();
    onceStill(camera, run);
    vi.advanceTimersByTime(STILL_MS - 1);
    camera.set([0, 0, 1]);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledOnce();
  });

  it('is called off', () => {
    const camera = board();
    const run = vi.fn();
    onceStill(camera, run)();
    vi.advanceTimersByTime(STILL_MS);
    expect(run).not.toHaveBeenCalled();
    expect(camera.followers.size).toBe(0);
  });
});
