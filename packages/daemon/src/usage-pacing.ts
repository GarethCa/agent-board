// Usage pacing: past a level the user sets of the 5-hour or weekly window, queues, flows and review rounds start no new
// work until it resets. `usagePause` is the rule by itself, which the app reads too, to say what is paused;
// `createUsagePacing` keeps what was held in the daemon, and has it ask again. It never pauses or nudges an agent.
import type { Clock } from './clock.ts';
import { FIVE_HOUR_MINUTES, SEVEN_DAY_MINUTES, USAGE_STALE_MS, intakeHuddlePrefab, usageWindowLength, type Harness, type HarnessUsage, type HarnessUsageWindow, type IntakeGraph, type UsagePacingSettings, type UsageReading } from './protocol.ts';

/** New work held for usage: when the window resets, or null when its reading didn't say. */
export interface UsagePause {
  resumesAt: string | null;
}

/** Whether two windows are the same one by their lengths: Codex may give one a minute short. */
export function sameUsageWindow(a: number, b: number): boolean {
  const [one, other] = [usageWindowLength(a), usageWindowLength(b)];
  return one.count === other.count && one.unit === other.unit;
}

/**
 * Whether the figure of a window that resets at `resetsAt`, read at `readAt`, still counts at `now` (all epoch ms): until
 * it resets, however old, as use only grows within a window, and with nothing running no newer reading comes. One with no
 * reset time counts only until it is stale by its own age: nothing else would say when it is over.
 */
export function figureCounts(resetsAt: number | null, readAt: number, now: number): boolean {
  return resetsAt === null ? now - readAt <= USAGE_STALE_MS : resetsAt > now;
}

/** The window of `usage` that is `length` minutes long, while its figure still counts at `now` (epoch ms). Every hold by usage goes by this. */
export function countedWindow(usage: HarnessUsage | undefined, length: number, now: number): HarnessUsageWindow | undefined {
  const window = usage?.windows.find(({ minutes }) => sameUsageWindow(minutes, length));
  if (usage === undefined || window === undefined) return undefined;
  const resetsAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
  return figureCounts(resetsAt, Date.parse(window.readAt ?? usage.readAt), now) ? window : undefined;
}

/** Claude's usage of the week in percent, which the weekly usage hold goes by; null when no reading of it counts at `now`. */
export function countedWeek(reading: UsageReading, now: number): number | null {
  return countedWindow(reading.latest.find(({ harness }) => harness === 'claude'), SEVEN_DAY_MINUTES, now)?.usedPercent ?? null;
}

/**
 * Whether new work that uses `harnesses` is held on board `boardId` at `now` (epoch ms), by the board's own levels or
 * else everyone's; null when it may start. Any one of them past its level holds it, for as
 * long as that figure counts (`countedWindow`). With no reading nothing is held.
 */
export function usagePause(pacing: UsagePacingSettings, boardId: string, harnesses: readonly Harness[], reading: UsageReading, now: number): UsagePause | null {
  const levels = pacing.boards[boardId] ?? pacing;
  const resets: (number | null)[] = [];
  for (const usage of reading.latest) {
    if (!harnesses.includes(usage.harness)) continue;
    for (const [minutes, level] of [[FIVE_HOUR_MINUTES, levels.fiveHour], [SEVEN_DAY_MINUTES, levels.week]] as const) {
      const window = countedWindow(usage, minutes, now);
      if (level === null || window === undefined || window.usedPercent < level) continue;
      resets.push(window.resetsAt === null ? null : Date.parse(window.resetsAt));
    }
  }
  if (resets.length === 0) return null;
  // Several held: the last to reset lets work start. One that doesn't say when leaves the time unknown.
  return { resumesAt: resets.includes(null) ? null : new Date(Math.max(...(resets as number[]))).toISOString() };
}

/**
 * The harnesses flow `graph` uses: Claude for its quick agents, and those of the members of each prefab its huddles
 * start, from the library's `prefabs`. None for a flow that only sorts items into queues or sends them to agents.
 */
export function flowHarnesses(graph: Pick<IntakeGraph, 'nodes'>, prefabs: readonly { name: string; members: readonly { harness: Harness }[] }[]): Harness[] {
  const used = new Set<Harness>();
  for (const node of graph.nodes) {
    if (node.kind === 'quickAgent') used.add('claude');
    if (node.kind !== 'outcome' || node.outcome !== 'huddle') continue;
    const name = intakeHuddlePrefab(node).toLowerCase();
    for (const member of prefabs.find((prefab) => prefab.name.toLowerCase() === name)?.members ?? []) used.add(member.harness);
  }
  return [...used];
}

/** The longest wait before what is held asks again: a timer runs late by as long as the machine slept. */
const LOOK_EVERY_MS = 60_000;

/** New work about to start on board `boardId`, using `harnesses`. */
export interface UsagePacingWork {
  boardId: string;
  harnesses: readonly Harness[];
  /** What starts it, such as a queue: held twice, it asks again once. */
  key: string;
  /** Asks again whether it may start. */
  again(): void;
}

export interface UsagePacing {
  /** Whether `work` is held for usage now. One held is asked again as its window resets, or the usage or levels change. */
  holds(work: UsagePacingWork): boolean;
  /** The usage or the levels changed: everything held asks again. */
  changed(): void;
  stop(): void;
}

export function createUsagePacing(options: { levels(): UsagePacingSettings; reading(): UsageReading; clock: Clock }): UsagePacing {
  const { clock } = options;
  const held = new Map<string, () => void>();
  let timer: { at: number; cancel(): void } | undefined;
  let stopped = false;

  const askAgain = () => {
    timer?.cancel();
    timer = undefined;
    const waiting = [...held.values()];
    held.clear();
    for (const again of waiting) again();
  };

  return {
    holds({ boardId, harnesses, key, again }) {
      if (stopped) return false;
      const now = clock.now();
      const pause = usagePause(options.levels(), boardId, harnesses, options.reading(), now);
      if (pause === null) {
        held.delete(key);
        return false;
      }
      held.set(key, again);
      const at = Math.min(now + LOOK_EVERY_MS, pause.resumesAt === null ? Infinity : Date.parse(pause.resumesAt));
      if (timer === undefined || at < timer.at) {
        timer?.cancel();
        timer = { at, cancel: clock.setTimer(askAgain, at - now) };
      }
      return true;
    },
    changed: askAgain,
    stop() {
      stopped = true;
      timer?.cancel();
      timer = undefined;
      held.clear();
    },
  };
}
