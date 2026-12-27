import type { ShellOutput } from '@agent-board/daemon/protocol';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RUNS_EVERY_MS, ShellReads, watchInView, type ShellOutputs } from './use-shell-output';

const ok = (...lines: string[]): ShellOutput => ({ status: 'ok', lines });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const RUNNING = true;
const ENDED = false;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading the last lines of a session's shells", () => {
  const setup = (answer: (id: string) => Promise<ShellOutput> = async () => ok('ready')) => {
    const read = vi.fn(answer);
    const reads = new ShellReads(read);
    return { read, reads, asked: () => read.mock.calls.map(([id]) => id) };
  };
  /** A daemon whose answers are given by hand, the oldest unanswered read first. */
  const byHand = () => {
    const waiting: { answer(output: ShellOutput): void; fail(): void }[] = [];
    const made = setup(() => new Promise((resolve, reject) => void waiting.push({ answer: resolve, fail: () => reject(new Error('away')) })));
    return { ...made, waiting, answer: (output: ShellOutput) => waiting.shift()!.answer(output) };
  };

  test('asks only for a shell being watched', async () => {
    const { read, reads } = setup();
    await pass(5_000);
    expect(read).not.toHaveBeenCalled();
    const stop = reads.watch('dev', RUNNING);
    await pass(0);
    expect(reads.lastOf('dev')).toEqual(ok('ready'));
    stop();
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('asks once a second while it runs, and tells of each answer', async () => {
    const { read, reads } = setup();
    const heard = vi.fn();
    const unsubscribe = reads.subscribe(heard);
    reads.watch('dev', RUNNING);
    await pass(3_500);
    expect(read).toHaveBeenCalledTimes(4);
    expect(heard).toHaveBeenCalledTimes(4);
    unsubscribe();
    await pass(1_000);
    expect(heard).toHaveBeenCalledTimes(4);
  });

  test('asks what a workflow is at every two seconds, and once more when it has ended', async () => {
    const read = vi.fn(async () => ({ status: 'ok' as const, phases: [], agents: [] }));
    const reads = new ShellReads(read, RUNS_EVERY_MS);
    const stop = reads.watch('review', RUNNING);
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(3);
    reads.watch('review', ENDED);
    stop();
    await pass(10_000);
    expect(read).toHaveBeenCalledTimes(4);
  });

  test('asks one at a time, the next a second after the answer', async () => {
    const { read, reads, answer } = byHand();
    reads.watch('dev', RUNNING);
    await pass(10_000);
    expect(read).toHaveBeenCalledTimes(1);
    answer(ok('slow'));
    await pass(999);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('a row closed and opened again is not asked for sooner', async () => {
    const { read, reads } = setup();
    for (let turn = 0; turn < 10; turn++) {
      const stop = reads.watch('dev', RUNNING);
      await pass(50);
      stop();
      await pass(40);
    }
    expect(read).toHaveBeenCalledTimes(1);
    reads.watch('dev', RUNNING);
    await pass(100);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('a row closed and opened again during a slow read starts no second one, and has its answer', async () => {
    const { read, reads, answer } = byHand();
    reads.watch('dev', RUNNING)();
    const stop = reads.watch('dev', RUNNING);
    await pass(0);
    stop();
    reads.watch('dev', RUNNING);
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(1);
    answer(ok('slow'));
    await pass(0);
    expect(reads.lastOf('dev')).toEqual(ok('slow'));
  });

  test('moving between rows waits for the read under way, then a second, whichever shell it was of', async () => {
    const { reads, asked, answer } = byHand();
    const stop = reads.watch('dev', RUNNING);
    await pass(0);
    stop();
    reads.watch('tests', RUNNING);
    await pass(3_000);
    expect(asked()).toEqual(['dev']);
    answer(ok('dev'));
    await pass(999);
    expect(asked()).toEqual(['dev']);
    await pass(1);
    expect(asked()).toEqual(['dev', 'tests']);
    answer(ok('tests'));
    await pass(0);
    expect([reads.lastOf('dev'), reads.lastOf('tests')]).toEqual([ok('dev'), ok('tests')]);
  });

  test("one shell's slow retry holds up no other", async () => {
    const { reads, asked } = setup(async (id) => (id === 'dev' ? { status: 'unreadable' } : ok('ready')));
    const stop = reads.watch('dev', RUNNING);
    await pass(0);
    stop();
    reads.watch('tests', RUNNING);
    await pass(1_000);
    expect(asked()).toEqual(['dev', 'tests']);
  });

  test('several watched at once take turns, still one read a second between them', async () => {
    const { reads, asked } = setup();
    for (const id of ['dev', 'watch', 'tests']) reads.watch(id, RUNNING);
    await pass(5_500);
    expect(asked()).toEqual(['dev', 'watch', 'tests', 'dev', 'watch', 'tests']);
  });

  test('one that stops being watched, or has ended and been read, gives up its turn', async () => {
    const { reads, asked } = setup();
    const stop = reads.watch('dev', RUNNING);
    reads.watch('done', ENDED);
    reads.watch('watch', RUNNING);
    await pass(2_500);
    expect(asked()).toEqual(['dev', 'done', 'watch']);
    stop();
    await pass(2_000);
    expect(asked()).toEqual(['dev', 'done', 'watch', 'watch', 'watch']);
  });

  test("one that can't be shown takes no turn from the others while it waits", async () => {
    const { reads, asked } = setup(async (id) => (id === 'odd' ? { status: 'unreadable' } : ok('ready')));
    reads.watch('odd', RUNNING);
    reads.watch('dev', RUNNING);
    await pass(5_500);
    expect(asked()).toEqual(['odd', 'dev', 'dev', 'dev', 'dev', 'odd']);
  });

  test('asks once more as it ends, then never again, its row opened again or not', async () => {
    const { read, reads } = setup();
    reads.watch('dev', RUNNING);
    await pass(500);
    const stop = reads.watch('dev', ENDED);
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    stop();
    reads.watch('dev', ENDED);
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(reads.lastOf('dev')).toEqual(ok('ready'));
  });

  test('one that ended while its row was closed is read once more', async () => {
    const { read, reads } = setup();
    const stop = reads.watch('dev', RUNNING);
    await pass(0);
    stop();
    await pass(5_000);
    reads.watch('dev', ENDED);
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('one that ended during a read is read once more, as that read may have been too early', async () => {
    const { read, reads, answer } = byHand();
    reads.watch('dev', RUNNING);
    await pass(0);
    reads.watch('dev', ENDED);
    answer(ok('nearly'));
    await pass(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    answer(ok('done'));
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('one that runs again is read again', async () => {
    const { read, reads } = setup();
    reads.watch('dev', ENDED);
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(1);
    reads.watch('dev', RUNNING);
    await pass(1_500);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('keeps what it has while the daemon is away', async () => {
    let away = false;
    const { reads } = setup(async () => {
      if (away) throw new Error('away');
      return ok('ready');
    });
    reads.watch('dev', RUNNING);
    await pass(0);
    away = true;
    await pass(20_000);
    expect(reads.lastOf('dev')).toEqual(ok('ready'));
  });

  test('a last read that got no answer is tried again, less often, until one does', async () => {
    let away = false;
    let printed = 'building';
    const { read, reads } = setup(async () => {
      if (away) throw new Error('away');
      return ok(printed);
    });
    reads.watch('build', RUNNING);
    await pass(0);
    away = true;
    printed = 'error: no such module';
    reads.watch('build', ENDED);
    await pass(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(reads.lastOf('build')).toEqual(ok('building'));
    away = false;
    await pass(4_999);
    expect(read).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(reads.lastOf('build')).toEqual(ok('error: no such module'));
    await pass(60_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test("says of one it never read that it can't be shown, until it can", async () => {
    let away = true;
    const { reads } = setup(async () => {
      if (away) throw new Error('away');
      return ok('ready');
    });
    reads.watch('dev', ENDED);
    await pass(0);
    expect(reads.lastOf('dev')).toEqual({ status: 'unreadable' });
    away = false;
    await pass(5_000);
    expect(reads.lastOf('dev')).toEqual(ok('ready'));
  });

  test("asks less often for one that can't be shown, but not as it ends", async () => {
    const { read, reads } = setup(async () => ({ status: 'unreadable' }));
    reads.watch('dev', RUNNING);
    await pass(4_999);
    expect(read).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(read).toHaveBeenCalledTimes(2);
    reads.watch('dev', ENDED);
    await pass(1_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('goes on as before when the clock is set back', async () => {
    const { read, reads } = setup();
    reads.watch('dev', RUNNING);
    await pass(0);
    vi.setSystemTime(Date.now() - 3_600_000);
    await pass(2_000);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('watching a shell only while its lines are in view', () => {
  const setup = () => {
    let cross: (inView: boolean) => void = () => {};
    const disconnect = vi.fn();
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          cross = (inView) => tell([{ isIntersecting: inView }]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const watched: string[] = [];
    const outputs: ShellOutputs = {
      lastOf: () => undefined,
      subscribe: () => () => {},
      watch: (id, running) => {
        watched.push(`${id} ${running ? 'running' : 'ended'}`);
        return () => void watched.pop();
      },
    };
    const leave = watchInView({} as Element, outputs, 'dev', RUNNING);
    const show = (shows: boolean) => {
      page.hidden = !shows;
      page.dispatchEvent(new Event('visibilitychange'));
    };
    return { watched, leave, show, disconnect, cross: (inView: boolean) => cross(inView) };
  };

  test('not until they are on screen, and not once they are scrolled away', () => {
    const { watched, cross } = setup();
    expect(watched).toEqual([]);
    cross(true);
    expect(watched).toEqual(['dev running']);
    cross(false);
    expect(watched).toEqual([]);
  });

  test('not in a window that is hidden, and again once it shows', () => {
    const { watched, cross, show } = setup();
    cross(true);
    show(false);
    expect(watched).toEqual([]);
    show(true);
    expect(watched).toEqual(['dev running']);
    show(false);
    cross(false);
    show(true);
    expect(watched).toEqual([]);
  });

  test('not once its row is closed', () => {
    const { watched, cross, show, leave, disconnect } = setup();
    cross(true);
    leave();
    expect(watched).toEqual([]);
    expect(disconnect).toHaveBeenCalled();
    show(true);
    expect(watched).toEqual([]);
  });
});
