// Plan usage: each harness's newest reading, which its agents' harnesses say as they run (Claude's status line, Codex's
// rollout; `codex-usage.ts`): never asked of anyone, so no tokens are spent reading it.
import type { DatabaseSync } from 'node:sqlite';
import type { BoardConnection } from './board.ts';
import {
  FIVE_HOUR_MINUTES,
  HARNESSES,
  SEVEN_DAY_MINUTES,
  USAGE_STALE_MS,
  type DaemonEvent,
  type DaemonMethods,
  type Harness,
  type HarnessUsage,
  type UsageReading,
  type UsageWindow,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';
import { figureCounts, sameUsageWindow } from './usage-pacing.ts';

type UsageMethods = Pick<DaemonMethods, 'usage.get'>;

/** How often a reading whose percentages haven't changed is written and told again: it is still the newest. */
const SAME_READING_MS = 60_000;

/** The longest wait before the time is looked at again: a timer runs late by as long as the machine slept. */
const LOOK_EVERY_MS = 60_000;

/** How much further ahead than its window's length a reset time may be, as this clock may run behind the harness's. */
const RESET_SLACK_MS = 3_600_000;

/** How much of a window is used, in percent, and when it resets, in epoch seconds. */
interface LimitWindow {
  used: number;
  resetsAt: number | null;
}

/** A reading as it is taken and kept: each window by its length, and when it was read, in epoch milliseconds. */
export interface UsageTaken {
  windows: (LimitWindow & { minutes: number })[];
  readAt: number;
}

/** A harness's newest reading as the database has it: a window a newer reading left out keeps the time it was itself read. */
interface UsageKept extends UsageTaken {
  windows: (UsageTaken['windows'][number] & { readAt: number })[];
}

export interface UsageHostOptions {
  db: DatabaseSync;
  broadcast(event: DaemonEvent): void;
  now?: () => number;
}

export interface UsageHost {
  /**
   * Takes what Claude Code passed an agent's status line (its JSON): its `rate_limits` become Claude's newest reading.
   * One without them (an API-key session, an older Claude Code) changes nothing.
   */
  record(statusLine: unknown): void;
  /** Takes the usage a Codex agent's rollout last said, unless a newer one is kept: another agent's. */
  recordCodex(taken: UsageTaken): void;
  reading(): UsageReading;
  /** An agent came or went: clients are told if that changes whose readings show. */
  agentsChanged(): void;
  handlers<Context extends BoardConnection>(): RpcHandlers<UsageMethods, Context>;
  /** Stops telling clients when a reading goes stale or a window resets. */
  close(): void;
}

export function createUsageHost(options: UsageHostOptions): UsageHost {
  const { db } = options;
  const now = options.now ?? Date.now;
  const select = db.prepare('SELECT windows, read_at FROM usage_readings WHERE harness = ?');
  const upsert = db.prepare(
    `INSERT INTO usage_readings (harness, windows, read_at) VALUES (?, ?, ?)
     ON CONFLICT (harness) DO UPDATE SET windows = excluded.windows, read_at = excluded.read_at`,
  );

  const selectOnBoard = db.prepare('SELECT DISTINCT s.harness FROM agents a JOIN sessions s ON s.id = a.session_id');
  /** The harnesses whose readings show: those with agents on a board, or all while there are no agents. */
  const showing = (): readonly Harness[] => {
    const onBoard = (selectOnBoard.all() as { harness: string }[]).map(({ harness }) => harness);
    const present = HARNESSES.filter((harness) => onBoard.includes(harness));
    return present.length === 0 ? HARNESSES : present;
  };

  const taken = (harness: Harness): UsageKept | undefined => {
    const row = select.get(harness) as { windows: string; read_at: string } | undefined;
    if (row === undefined) return undefined;
    const readAt = Date.parse(row.read_at);
    // A row from before windows had their own time has the reading's.
    return { windows: (JSON.parse(row.windows) as UsageTaken['windows']).map((window) => ({ readAt, ...window })), readAt };
  };
  /** When the reading goes stale: past the stale limit, or once one of its windows resets, as that one is back near 0. */
  const staleAt = ({ windows, readAt }: UsageTaken) =>
    Math.min(readAt + USAGE_STALE_MS + 1, ...windows.flatMap(({ resetsAt }) => (resetsAt === null ? [] : [resetsAt * 1000])));
  const usageOf = (harness: Harness): HarnessUsage | undefined => {
    const kept = taken(harness);
    return (
      kept && {
        harness,
        windows: kept.windows.map(({ minutes, used, resetsAt, readAt }) => ({
          minutes,
          ...usageWindow(used, resetsAt),
          ...(readAt < kept.readAt ? { readAt: new Date(readAt).toISOString() } : {}),
        })),
        readAt: new Date(kept.readAt).toISOString(),
        stale: staleAt(kept) <= now(),
      }
    );
  };

  const reading = (): UsageReading => {
    const latest = HARNESSES.flatMap((harness) => usageOf(harness) ?? []);
    const shown = showing();
    const harnesses = latest.filter(({ harness }) => shown.includes(harness));
    const claude = latest.find(({ harness }) => harness === 'claude');
    const window = (length: number): UsageWindow | null => {
      const found = claude?.windows.find(({ minutes }) => minutes === length);
      return found === undefined ? null : { usedPercent: found.usedPercent, remainingPercent: found.remainingPercent, resetsAt: found.resetsAt };
    };
    return { harnesses, latest, fiveHour: window(FIVE_HOUR_MINUTES), sevenDay: window(SEVEN_DAY_MINUTES), readAt: claude?.readAt ?? null, stale: claude?.stale ?? true };
  };

  const harnessesOf = ({ harnesses }: UsageReading) => harnesses.map(({ harness }) => harness).join();
  /** Whose readings clients were last told of. */
  let told = harnessesOf(reading());

  /** Tells clients once a reading goes stale or a window resets, as no newer one will. */
  let staleTimer: NodeJS.Timeout | undefined;
  const announce = () => {
    const usage = reading();
    told = harnessesOf(usage);
    options.broadcast({ type: 'usage.updated', usage });
    armStale();
  };
  /**
   * Sets the timer that tells clients once the next reading goes stale, or the next window's figure stops counting, though
   * its reading was stale already: what that window held may start. Set on each reading, and on a start with one kept.
   */
  const armStale = () => {
    clearTimeout(staleTimer);
    const next = HARNESSES.flatMap((harness) => taken(harness) ?? [])
      .flatMap((kept) => [staleAt(kept), ...kept.windows.map(({ resetsAt, readAt }) => (resetsAt === null ? readAt + USAGE_STALE_MS + 1 : resetsAt * 1000))])
      .filter((at) => at > now());
    if (next.length === 0) return;
    const at = Math.min(...next);
    const wait = () => {
      const left = at - now();
      if (left <= 0) return announce();
      staleTimer = setTimeout(wait, Math.min(left, LOOK_EVERY_MS));
      staleTimer.unref();
    };
    wait();
  };

  const keep = (harness: Harness, { windows, readAt }: UsageTaken) => {
    const was = taken(harness);
    const counting = (was?.windows ?? []).filter((window) => figureCounts(resetMs(window), window.readAt, now()));
    const fresh = windows.flatMap((window) => {
      const before = counting.find(({ minutes }) => sameUsageWindow(minutes, window.minutes));
      const resetsAt = resetMs(window);
      // Its window is over, and the kept one isn't: the figures are from before that one began.
      if (before !== undefined && resetsAt !== null && resetsAt <= now()) return [];
      // One that doesn't say when it resets is of the window already kept, which did.
      return [{ ...window, resetsAt: window.resetsAt ?? before?.resetsAt ?? null, readAt }];
    });
    if (fresh.length === 0) return;
    // A window this reading leaves out keeps its last figure while that counts: a reading of the 5 hours says nothing of the week.
    const left = counting.filter(({ minutes }) => !fresh.some((window) => sameUsageWindow(window.minutes, minutes)));
    const sorted = [...fresh, ...left].toSorted((a, b) => a.minutes - b.minutes);
    // Read every few seconds: the same figures again are written, and told, at most once a minute. That goes by each window's
    // own read time: one an earlier reading left out may be about to go stale.
    if (was !== undefined && sameWindows(was.windows, sorted) && sorted.every((window, index) => window.readAt - was.windows[index]!.readAt < SAME_READING_MS)) return;
    upsert.run(harness, JSON.stringify(sorted), new Date(readAt).toISOString());
    announce();
  };

  // A reading kept from before a restart still goes stale in its clients' eyes.
  armStale();

  return {
    record(statusLine) {
      const limits = isObject(statusLine) ? statusLine.rate_limits : undefined;
      if (!isObject(limits)) return;
      const readAt = now();
      const windows = ([[FIVE_HOUR_MINUTES, limits.five_hour], [SEVEN_DAY_MINUTES, limits.seven_day]] as const).flatMap(([minutes, value]) => {
        const window = isObject(value) ? limitWindow(value.used_percentage, value.resets_at, minutes, readAt) : undefined;
        return window === undefined ? [] : [{ minutes, ...window }];
      });
      if (windows.length > 0) keep('claude', { windows, readAt });
    },
    recordCodex(reading) {
      const was = taken('codex');
      if (was === undefined || reading.readAt > was.readAt) keep('codex', reading);
    },
    reading,
    agentsChanged() {
      if (harnessesOf(reading()) !== told) announce();
    },
    handlers: <Context extends BoardConnection>(): RpcHandlers<UsageMethods, Context> => ({ 'usage.get': () => reading() }),
    close: () => clearTimeout(staleTimer),
  };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A window `minutes` long as a harness gives it at `readAt` (epoch ms), if `used` is a percentage: what it doesn't say is
 * never read as 0. A reset further ahead than the window is long can't be true, and counts as not given: its figure
 * would hold work until then.
 */
export function limitWindow(used: unknown, resetsAt: unknown, minutes: number, readAt: number): LimitWindow | undefined {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return undefined;
  const latest = readAt + minutes * 60_000 + RESET_SLACK_MS;
  const known = typeof resetsAt === 'number' && validSeconds(resetsAt) && resetsAt * 1000 <= latest;
  return { used: Math.min(used, 100), resetsAt: known ? Math.round(resetsAt) : null };
}

/** Whether `seconds` since the epoch is a time a `Date` can hold. */
const validSeconds = (seconds: number) => !Number.isNaN(new Date(seconds * 1000).getTime());

/** When a window resets, in epoch milliseconds; null when its reading didn't say. */
const resetMs = ({ resetsAt }: LimitWindow) => (resetsAt === null ? null : resetsAt * 1000);

const sameWindows = (a: UsageTaken['windows'], b: UsageTaken['windows']) =>
  a.length === b.length && a.every((one, index) => one.minutes === b[index]!.minutes && one.used === b[index]!.used && one.resetsAt === b[index]!.resetsAt);

function usageWindow(used: number, resetsAt: number | null): UsageWindow {
  return { usedPercent: used, remainingPercent: Math.max(0, 100 - used), resetsAt: resetsAt === null ? null : new Date(resetsAt * 1000).toISOString() };
}
