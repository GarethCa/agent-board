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

type UsageMethods = Pick<DaemonMethods, 'usage.get'>;

/** How often a reading whose percentages haven't changed is written and told again: it is still the newest. */
const SAME_READING_MS = 60_000;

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
  /** Stops telling clients when a reading goes stale. */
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

  const taken = (harness: Harness): UsageTaken | undefined => {
    const row = select.get(harness) as { windows: string; read_at: string } | undefined;
    return row && { windows: JSON.parse(row.windows) as UsageTaken['windows'], readAt: Date.parse(row.read_at) };
  };
  /** When the reading goes stale: past the stale limit, or once one of its windows resets, as that one is back near 0. */
  const staleAt = ({ windows, readAt }: UsageTaken) =>
    Math.min(readAt + USAGE_STALE_MS + 1, ...windows.flatMap(({ resetsAt }) => (resetsAt === null ? [] : [resetsAt * 1000])));
  const usageOf = (harness: Harness): HarnessUsage | undefined => {
    const kept = taken(harness);
    return (
      kept && {
        harness,
        windows: kept.windows.map(({ minutes, used, resetsAt }) => ({ minutes, ...usageWindow(used, resetsAt) })),
        readAt: new Date(kept.readAt).toISOString(),
        stale: staleAt(kept) <= now(),
      }
    );
  };

  const reading = (): UsageReading => {
    const harnesses = showing().flatMap((harness) => usageOf(harness) ?? []);
    const claude = usageOf('claude');
    const window = (length: number): UsageWindow | null => {
      const found = claude?.windows.find(({ minutes }) => minutes === length);
      return found === undefined ? null : { usedPercent: found.usedPercent, remainingPercent: found.remainingPercent, resetsAt: found.resetsAt };
    };
    return { harnesses, fiveHour: window(FIVE_HOUR_MINUTES), sevenDay: window(SEVEN_DAY_MINUTES), readAt: claude?.readAt ?? null, stale: claude?.stale ?? true };
  };

  const harnessesOf = ({ harnesses }: UsageReading) => harnesses.map(({ harness }) => harness).join();
  /** Whose readings clients were last told of. */
  let told = harnessesOf(reading());

  /** Tells clients once a reading goes stale, as no newer one will. */
  let staleTimer: NodeJS.Timeout | undefined;
  const announce = () => {
    const usage = reading();
    told = harnessesOf(usage);
    options.broadcast({ type: 'usage.updated', usage });
    armStale();
  };
  /** Sets the timer that tells clients once the next reading goes stale: on each reading, and on a start with one kept. */
  const armStale = () => {
    clearTimeout(staleTimer);
    const next = HARNESSES.flatMap((harness) => taken(harness) ?? [])
      .map(staleAt)
      .filter((at) => at > now());
    if (next.length === 0) return;
    staleTimer = setTimeout(announce, Math.min(...next) - now());
    staleTimer.unref();
  };

  const keep = (harness: Harness, { windows, readAt }: UsageTaken) => {
    const sorted = windows.toSorted((a, b) => a.minutes - b.minutes);
    const was = taken(harness);
    // Read every few seconds: the same reading again is written, and told, at most once a minute.
    if (was !== undefined && sameWindows(was.windows, sorted) && readAt - was.readAt < SAME_READING_MS) return;
    upsert.run(harness, JSON.stringify(sorted), new Date(readAt).toISOString());
    announce();
  };

  // A reading kept from before a restart still goes stale in its clients' eyes.
  armStale();

  return {
    record(statusLine) {
      const limits = isObject(statusLine) ? statusLine.rate_limits : undefined;
      if (!isObject(limits)) return;
      const windows = ([[FIVE_HOUR_MINUTES, limits.five_hour], [SEVEN_DAY_MINUTES, limits.seven_day]] as const).flatMap(([minutes, value]) => {
        const window = isObject(value) ? limitWindow(value.used_percentage, value.resets_at) : undefined;
        return window === undefined ? [] : [{ minutes, ...window }];
      });
      if (windows.length > 0) keep('claude', { windows, readAt: now() });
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

/** A window as a harness gives it, if `used` is a percentage: what it doesn't say is never read as 0. */
export function limitWindow(used: unknown, resetsAt: unknown): LimitWindow | undefined {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return undefined;
  return { used: Math.min(used, 100), resetsAt: typeof resetsAt === 'number' && validSeconds(resetsAt) ? Math.round(resetsAt) : null };
}

/** Whether `seconds` since the epoch is a time a `Date` can hold. */
const validSeconds = (seconds: number) => !Number.isNaN(new Date(seconds * 1000).getTime());

const sameWindows = (a: UsageTaken['windows'], b: UsageTaken['windows']) =>
  a.length === b.length && a.every((one, index) => one.minutes === b[index]!.minutes && one.used === b[index]!.used && one.resetsAt === b[index]!.resetsAt);

function usageWindow(used: number, resetsAt: number | null): UsageWindow {
  return { usedPercent: used, remainingPercent: Math.max(0, 100 - used), resetsAt: resetsAt === null ? null : new Date(resetsAt * 1000).toISOString() };
}
