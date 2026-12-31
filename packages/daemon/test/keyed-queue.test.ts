// Tasks under one key, one at a time, and what a task that hangs holds up.
import { describe, expect, it, vi } from 'vitest';
import { limitedQueue } from '../src/keyed-queue.ts';

function setup(limitMs = 10_000) {
  const told: string[] = [];
  const calls: string[] = [];
  const queue = limitedQueue(limitMs, (key, seconds) => void told.push(`${key} after ${seconds} s`));
  /** Asks for a task that writes down its start, and is over once `end` or `fail` is called. */
  const ask = (key: string, name: string) => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const done = queue.run(key, () => {
      calls.push(name);
      return promise;
    });
    return { done, end: () => resolve(name), fail: () => reject(new Error(`${name} failed`)) };
  };
  return { queue, told, calls, ask };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('a queue with a limit', () => {
  it('starts the first task of a key at once, and one of another key beside it', async () => {
    const { calls, ask } = setup();
    const a = ask('a', 'first');
    const b = ask('b', 'other');
    expect(calls).toEqual(['first', 'other']);
    a.end();
    b.end();
    await expect(Promise.all([a.done, b.done])).resolves.toEqual(['first', 'other']);
  });

  it('runs the next once the one before is over, whether that one failed or not', async () => {
    const { told, calls, ask } = setup();
    const [first, second, third] = [ask('a', 'first'), ask('a', 'second'), ask('a', 'third')];
    first.fail();
    await expect(first.done).rejects.toThrow('first failed');
    await settled();
    expect(calls).toEqual(['first', 'second']);
    second.end();
    await expect(second.done).resolves.toBe('second');
    third.end();
    await expect(third.done).resolves.toBe('third');
    expect(calls).toEqual(['first', 'second', 'third']);
    expect(told).toEqual([]);
  });

  it('goes ahead of one that hangs once its time is up, and says so', async () => {
    const { told, calls, ask } = setup(20);
    ask('a', 'hung');
    const next = ask('a', 'next');
    next.end();
    await expect(next.done).resolves.toBe('next');
    expect(calls).toEqual(['hung', 'next']);
    expect(told).toEqual(['a after 0.02 s']);
  });

  it('gives each one before it that hangs its own time, and never runs beside one that does not hang', async () => {
    const { told, calls, ask } = setup(40);
    ask('a', 'hung');
    const second = ask('a', 'second');
    const third = ask('a', 'third');
    await vi.waitFor(() => expect(calls).toEqual(['hung', 'second']));
    await settled();
    expect(calls).toHaveLength(2);
    second.end();
    third.end();
    await expect(third.done).resolves.toBe('third');
    expect(told).toEqual(['a after 0.04 s']);
  });

  it('has something to wait for until the last asked for is over', async () => {
    const { queue, ask } = setup();
    expect(queue.over('a')).toBeUndefined();
    const [first, second] = [ask('a', 'first'), ask('a', 'second')];
    let over = false;
    const waiting = queue.over('a')!.then(() => (over = true));
    first.end();
    await first.done;
    await settled();
    expect(over).toBe(false);
    second.end();
    await second.done;
    await waiting;
    expect(queue.over('a')).toBeUndefined();
  });
});
