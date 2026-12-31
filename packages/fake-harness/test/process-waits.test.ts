import { afterEach, describe, expect, it, vi } from 'vitest';

/** Longer than the 1 s Vitest gives a wait by default, as a process on a busy machine can take. */
const SLOW_MS = 1300;

afterEach(() => {
  vi.useRealTimers();
});

/** Something that is ready only after `SLOW_MS`. */
function slowStart(): () => boolean {
  const start = performance.now();
  return () => performance.now() - start > SLOW_MS;
}

describe('waits in tests of real processes', () => {
  it('outlast the 1 s default, with other options or none, and return the value', async () => {
    const waitFor = (options?: { interval?: number; timeout?: number }) => {
      const ready = slowStart();
      return vi.waitFor(() => {
        if (!ready()) throw new Error('not started yet');
        return 'started';
      }, options);
    };
    const waits = [waitFor(), waitFor({ interval: 20 }), waitFor({ timeout: undefined }), vi.waitUntil(slowStart()), vi.waitUntil(slowStart(), { interval: 20 })];
    await expect(Promise.all(waits)).resolves.toEqual(['started', 'started', 'started', true, true]);
  });

  it('keep a limit of their own', async () => {
    const never = () => {
      throw new Error('never');
    };
    const start = performance.now();
    await Promise.all([
      expect(vi.waitFor(never, 30)).rejects.toThrow('never'),
      expect(vi.waitFor(never, { timeout: 30, interval: 10 })).rejects.toThrow('never'),
      expect(vi.waitUntil(() => false, 30)).rejects.toThrow('Timed out in waitUntil!'),
      expect(vi.waitUntil(() => false, { timeout: 30, interval: 10 })).rejects.toThrow('Timed out in waitUntil!'),
    ]);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('still move fake timers on', async () => {
    vi.useFakeTimers();
    let rang = false;
    setTimeout(() => {
      rang = true;
    }, 200);
    await vi.waitFor(() => expect(rang).toBe(true));
  });
});
