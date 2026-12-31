/**
 * Runs tasks given the same key one at a time, in the order given; tasks for different keys run concurrently. A
 * failing task fails only its own caller.
 */
export function keyedQueue(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<void>>();
  return (key, task) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail = run.then(
      () => {},
      () => {},
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

export interface LimitedQueue {
  /** Runs `task` once the one asked for before it under `key` is over, at once if none is. */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** While a task runs or waits under `key`, what resolves once the last asked for is over, or has run past the limit. */
  over(key: string): Promise<void> | undefined;
}

/**
 * As `keyedQueue`, but none is waited for past `limitMs` from its own start, as it may hang: the next then runs beside it,
 * and `tooLong` is told. Waits for one task don't add up, as all of them end at its limit; two that hang one after the other
 * are waited for in turn, as a task that waited and does not hang must not have the next beside it.
 */
export function limitedQueue(limitMs: number, tooLong: (key: string, seconds: number) => void): LimitedQueue {
  interface Turn {
    over: Promise<void>;
    hangs: boolean;
  }
  const last = new Map<string, Turn>();
  return {
    async run(key, task) {
      const before = last.get(key);
      let release = () => {};
      const turn: Turn = { over: new Promise((resolve) => (release = resolve)), hangs: false };
      last.set(key, turn);
      if (before !== undefined) {
        await before.over;
        if (before.hangs) tooLong(key, limitMs / 1000);
      }
      const limit = setTimeout(() => {
        turn.hangs = true;
        release();
      }, limitMs);
      try {
        return await task();
      } finally {
        clearTimeout(limit);
        release();
        if (last.get(key) === turn) last.delete(key);
      }
    },
    over: (key) => last.get(key)?.over,
  };
}
