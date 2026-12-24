import { chmodSync, mkdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { simulatorStillFile, type SimulatorViewOnly } from './protocol.ts';

/**
 * What the board shows of a simulator whose live screen doesn't work: view only, by a screenshot about once a second.
 * Each device someone wants the screen of is followed, from its first want to its last.
 *
 * While a device is live, its stream is opened every couple of seconds, until a frame arrives, and closed again. It isn't
 * kept open: serve-sim repeats the last frame on an open stream though the screen has stopped, but a new one asks the
 * simulator for a fresh frame.
 *
 * Once view only, a device stays so though its tiles leave the screen and come back, until a try of its live screen works
 * or it shuts down.
 */
export interface SimulatorFallback {
  /** Follows a device from now on, if it isn't followed already. */
  follow(udid: string): void;
  /** Follows it no more: its screenshots stop, and the last is deleted. */
  unfollow(udid: string): void;
  /** Why a booted device is view only, or null while it isn't. */
  viewOnly(udid: string): SimulatorViewOnly | null;
  /** To be called with the booted devices each time they are listed. */
  listed(booted: ReadonlySet<string>): void;
  /** To be called as the stream host's state changes. */
  hostChanged(): void;
  /**
   * Looks for a frame from every view-only device once `restart` has started the stream host again; one that sends any is
   * live again. Called again before it is done, it joins the first.
   */
  tryLive(restart: () => Promise<void>): Promise<void>;
  stop(): void;
}

export interface SimulatorFallbackOptions {
  /** Where the screenshots go, one file a device. Its own: emptied as it starts, of what an earlier daemon left. */
  folder: string;
  /** Starts the stream host, if a device is still wanted and it isn't up. */
  startHost(): void;
  /** Whether the stream host has given up. */
  hostBroken(): boolean;
  /** The device's MJPEG stream, or null while the stream host isn't up. */
  streamUrl(udid: string): string | null;
  /** Whether the device is booted, by asking `simctl`; false when that gives no answer. */
  isBooted(udid: string): Promise<boolean>;
  /** Whether this Mac is Intel, where a device is view only until its live screen has been tried and works. */
  intel: boolean;
  /** Takes a JPEG of a device's screen to `path`; whether it could. */
  takeStill(udid: string, path: string): Promise<boolean>;
  /** A device turned view only, or has a new screenshot. */
  changed(): void;
  log(line: string): void;
  noFrameMs?: number;
  firstFrameMs?: number;
  probeEveryMs?: number;
  stillEveryMs?: number;
}

/** A booted device whose stream sends no frame for this long, or only refuses, is view only. */
const NO_FRAME_MS = 5_000;
/** The same, for a device seen to boot that has sent no frame since: it may be slow to draw its first. */
const FIRST_FRAME_MS = 10_000;
/** How long after a live device's frame the next is looked for. */
const PROBE_EVERY_MS = 2_000;
/** How long after a stream refused, or wasn't up, it is opened again. */
const REOPEN_MS = 250;
/** A check that ends this long after its time was up says nothing of the stream: the Mac slept. */
const OVERSLEPT_MS = 1_000;
/** A screenshot starts this long after the one before did, or once that is done, if it took longer. */
const STILL_EVERY_MS = 1_000;

interface Followed {
  viewOnly: SimulatorViewOnly | null;
  over: AbortController;
  /** Ends the pause its loop is in. */
  wake(): void;
}

export function createSimulatorFallback(options: SimulatorFallbackOptions): SimulatorFallback {
  const noFrameMs = options.noFrameMs ?? NO_FRAME_MS;
  const firstFrameMs = Math.max(noFrameMs, options.firstFrameMs ?? FIRST_FRAME_MS);
  const probeEveryMs = options.probeEveryMs ?? PROBE_EVERY_MS;
  const stillEveryMs = options.stillEveryMs ?? STILL_EVERY_MS;
  const followed = new Map<string, Followed>();
  /** Why each device last found view only is, followed or not. */
  const verdicts = new Map<string, SimulatorViewOnly['why']>();
  /** The devices last listed as booted, null before the first list. */
  let booted: ReadonlySet<string> | null = null;
  /** Those of them that were seen to boot and have sent no frame since. */
  const fresh = new Set<string>();
  let stills = 0;
  /** Whether live screens are yet to be seen working on this Mac. */
  let unproven = options.intel;
  let trying: Promise<void> | null = null;
  const stillPath = (udid: string) => join(options.folder, simulatorStillFile(udid));

  /** Waits `ms`, or, without it, until woken. */
  const pause = (each: Followed, ms?: number) =>
    new Promise<void>((resolve) => {
      if (each.over.signal.aborted) return resolve();
      const timer = ms === undefined ? undefined : setTimeout(resolve, ms);
      timer?.unref();
      each.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  /** Takes and shows a screenshot; whether it could be taken. */
  const takeStill = async (udid: string, each: Followed): Promise<boolean> => {
    const path = stillPath(udid);
    // Swapped in whole, as the app may be reading the last one, and named apart from one still being taken for a tile that went.
    const next = `${path}.${++stills}.next`;
    const at = Date.now();
    const taken = await options.takeStill(udid, next);
    if (each.over.signal.aborted || each.viewOnly === null || !taken) {
      unlinkQuietly(next);
      return taken;
    }
    try {
      chmodSync(next, 0o600);
      renameSync(next, path);
    } catch {
      return false;
    }
    each.viewOnly = { ...each.viewOnly, stillAt: at };
    options.changed();
    return true;
  };

  /**
   * Whether a frame arrives in time (`noFrameMs`, or `firstFrameMs` for one that just booted) of the stream host being
   * up; false too once the host has given up.
   */
  const sendsFrame = async (udid: string, over: AbortSignal): Promise<boolean> => {
    let url: string | null = null;
    let since = 0;
    while (!over.aborted && !options.hostBroken()) {
      const now = options.streamUrl(udid);
      if (now !== url) since = performance.now();
      url = now;
      if (url !== null) {
        const limit = fresh.has(udid) ? firstFrameMs : noFrameMs;
        const at = performance.now();
        // Longer than a check lasts: the Mac slept through one, so it gets a fresh one, with its time over again.
        if (at - since >= limit + OVERSLEPT_MS) since = at;
        const left = limit - (at - since);
        if (left <= 0) return false;
        if (await frameArrives(url, Math.ceil(left), over)) {
          fresh.delete(udid);
          return true;
        }
      }
      await sleep(Math.min(REOPEN_MS, noFrameMs), undefined, { signal: over, ref: false }).catch(() => {});
    }
    return false;
  };

  const run = async (udid: string, each: Followed) => {
    const { signal } = each.over;
    while (!signal.aborted) {
      const started = performance.now();
      if (each.viewOnly !== null && booted?.has(udid) === false) {
        // Shut down while held: no pictures of it until it is listed as booted again (see `listed`).
        if (!(await options.isBooted(udid))) await pause(each, noFrameMs);
      } else if (each.viewOnly !== null) {
        // Refused: perhaps the device was shut down outside the app, which asking tells the app too.
        if (!(await takeStill(udid, each)) && !signal.aborted && !(await options.isBooted(udid))) await pause(each, noFrameMs);
        else await pause(each, Math.max(0, stillEveryMs - (performance.now() - started)));
      } else if (await sendsFrame(udid, signal)) {
        await pause(each, probeEveryMs);
      } else if ((await options.isBooted(udid)) && !signal.aborted && each.viewOnly === null) {
        giveUp(udid, each);
      }
    }
  };

  const giveUp = (udid: string, each: Followed) => {
    verdicts.set(udid, 'stopped');
    each.viewOnly = { why: 'stopped', stillAt: null };
    each.wake();
    options.changed();
  };

  const goLive = (udid: string, each: Followed) => {
    each.viewOnly = null;
    unproven = false;
    // Live screens work again, so a device no tile shows now is looked at afresh when one does.
    for (const other of [...verdicts.keys()]) if (other === udid || !followed.has(other)) verdicts.delete(other);
    unlinkQuietly(stillPath(udid));
    each.wake();
    options.changed();
  };

  const unfollow = (udid: string) => {
    const each = followed.get(udid);
    if (each === undefined) return;
    followed.delete(udid);
    each.over.abort();
    each.wake();
    unlinkQuietly(stillPath(udid));
  };

  /** A device view only before it booted again gets a fresh start: how its last boot went says nothing of this one. */
  const bootedAgain = (udid: string) => {
    const each = followed.get(udid);
    if (each === undefined || each.viewOnly === null || options.hostBroken()) return;
    each.viewOnly = unproven ? { why: 'intel', stillAt: null } : null;
    unlinkQuietly(stillPath(udid));
    each.wake();
    // Once the new list is in place: no host was started for a device that was view only.
    if (each.viewOnly === null) queueMicrotask(() => options.startHost());
  };

  const lookAgain = async (restart: () => Promise<void>) => {
    await restart();
    await Promise.all(
      [...followed].map(async ([udid, each]) => {
        if (each.viewOnly === null) return;
        const works = await sendsFrame(udid, each.over.signal);
        // Let go of, or booted again, meanwhile.
        if (each.over.signal.aborted || each.viewOnly === null) return;
        if (works) goLive(udid, each);
        else if (each.viewOnly.why === 'intel') {
          verdicts.set(udid, 'intel-failed');
          each.viewOnly = { ...each.viewOnly, why: 'intel-failed' };
          options.changed();
        }
      }),
    );
  };

  try {
    rmSync(options.folder, { recursive: true, force: true });
  } catch (error) {
    // Old screenshots left lying are no reason for the daemon not to start.
    options.log(`simulators: old screenshots not cleared away: ${(error as Error).message}`);
  }

  return {
    follow(udid) {
      if (followed.has(udid)) return;
      mkdirSync(options.folder, { recursive: true, mode: 0o700 });
      if (options.hostBroken() && !verdicts.has(udid)) verdicts.set(udid, 'stopped');
      const why = verdicts.get(udid) ?? (unproven ? 'intel' : null);
      const each: Followed = { viewOnly: why === null ? null : { why, stillAt: null }, over: new AbortController(), wake: () => {} };
      followed.set(udid, each);
      void run(udid, each);
    },
    unfollow,
    viewOnly(udid) {
      if (booted?.has(udid) !== true) return null;
      const each = followed.get(udid);
      if (each !== undefined) return each.viewOnly;
      const why = verdicts.get(udid);
      return why === undefined ? null : { why, stillAt: null };
    },
    listed(now) {
      const before = booted;
      booted = now;
      for (const udid of [...fresh]) if (!now.has(udid)) fresh.delete(udid);
      for (const udid of [...verdicts.keys()]) if (!now.has(udid)) verdicts.delete(udid);
      if (before === null) return;
      for (const udid of now) {
        if (before.has(udid)) continue;
        fresh.add(udid);
        bootedAgain(udid);
      }
    },
    hostChanged() {
      if (options.hostBroken()) for (const [udid, each] of followed) if (each.viewOnly === null) giveUp(udid, each);
    },
    tryLive(restart) {
      trying ??= lookAgain(restart).finally(() => {
        trying = null;
      });
      return trying;
    },
    stop() {
      for (const udid of [...followed.keys()]) unfollow(udid);
    },
  };
}

/** Opens a stream and closes it at its first bytes: serve-sim sends none before a frame. False if it refuses, or sends none in `ms`. */
async function frameArrives(url: string, ms: number, over: AbortSignal): Promise<boolean> {
  const done = new AbortController();
  // Made out here: a fault in it must show, not read as a stream with no frame.
  const signal = AbortSignal.any([over, done.signal, AbortSignal.timeout(ms)]);
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || response.body === null) return false;
    return !(await response.body.getReader().read()).done;
  } catch {
    return false;
  } finally {
    done.abort();
  }
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Gone already.
  }
}
