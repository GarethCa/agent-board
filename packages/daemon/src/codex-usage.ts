// Codex's plan usage and the limits it reaches, read from its agents' rollouts: each reply adds a `token_count` line
// with the plan's `rate_limits`. Codex fires no hook when a limit stops a turn, so the rollout is the only word of it.
import type { Clock } from './clock.ts';
import { readTranscriptTail, transcriptSizeSync } from './quiet-turns.ts';
import { limitWindow, type UsageTaken } from './usage.ts';
import { isObject } from './json.ts';

/** The limit of the plan itself. Others (a model with a limit of its own) are not what the plan has left. */
const PLAN_LIMIT = 'codex';

/** How far ahead of this clock a line's time may be and still be believed. */
const CLOCK_SLACK_MS = 60_000;

/** The events that end a turn in a rollout. */
const TURN_ENDS: ReadonlySet<unknown> = new Set(['task_complete', 'turn_aborted', 'error']);

/** How long after its output a working agent's rollout is read: at most this often, however much it prints. */
const CODEX_READ_MS = 2000;

/** The longest wait for a limit's reset before the rollout is read again: a plan's window can outlast a timer's limit. */
const RESET_WAIT_MS = 24 * 60 * 60_000;

/** A limit the newest `token_count` says was reached, with nothing after it to say the turn went on. */
export interface CodexLimit {
  /**
   * Whether the rollout says the turn ended. Without that it may still be on: Codex writes a reply's usage after the
   * result of the tool the reply called, so a limit there is one the reply only just reached.
   */
  turnOver: boolean;
  /** Whether the account has credits, which pay for what comes after the limit. */
  onCredits: boolean;
  /** When it is over, in ms since the epoch: the windows it filled have reset. */
  until: number;
}

export interface CodexRolloutReading {
  usage?: UsageTaken;
  /** `none` when the newest usage names no limit, or one not known to be still on. Absent when the lines don't say. */
  limit?: CodexLimit | 'none';
}

/**
 * What the last `lines` of a Codex rollout say of the plan: the newest usage in them, as old as its line, and the limit
 * it names, if it was written since `since` (when the agent's last turn began). A line that is malformed, has no time or
 * carries no usage is passed over for an older one. One whose time is still to come was written before the clock was set
 * back, and so was all above it, which may be older than its times now say: none of it counts.
 */
export function readCodexRollout(lines: readonly string[], { now, since = 0 }: { now: number; since?: number }): CodexRolloutReading {
  const entries = lines.flatMap((line) => entryOf(line) ?? []);
  const setBack = entries.findLastIndex(({ at }) => at > now + CLOCK_SLACK_MS);
  const counts = entries.flatMap((entry, index) => {
    const limits = entry.payload.type === 'token_count' ? entry.payload.rate_limits : undefined;
    const at = Math.min(entry.at, now);
    return isObject(limits) && index > setBack ? [{ index, at, limits, windows: windowsOf(limits, at) }] : [];
  });
  const newest = counts.findLast(({ limits, windows }) => windows.length > 0 && (limits.limit_id ?? PLAN_LIMIT) === PLAN_LIMIT);
  const usage = newest && { windows: newest.windows, readAt: newest.at };

  const last = counts.at(-1);
  if (last === undefined || last.at < since) return { usage };
  const until = overAt(last);
  if (typeof last.limits.rate_limit_reached_type !== 'string' || until <= now) return { usage, limit: 'none' };
  const after = entries.slice(last.index + 1);
  if (after.some(({ type, payload }) => payload.type === 'task_started' || (type === 'response_item' && !asksTheModel(payload)))) return { usage };
  const { credits } = last.limits;
  const onCredits = isObject(credits) && (credits.has_credits === true || credits.unlimited === true);
  return { usage, limit: { turnOver: after.some(({ payload }) => TURN_ENDS.has(payload.type)), onCredits, until } };
}

/** When the limit a line names is over: the windows it filled have all reset. With no reset given, it isn't taken as on. */
function overAt({ windows }: { windows: UsageTaken['windows'] }): number {
  const full = windows.filter(({ used }) => used >= 100);
  const resets = (full.length > 0 ? full : windows).flatMap(({ resetsAt }) => resetsAt ?? []);
  return resets.length === 0 ? 0 : Math.max(...resets) * 1000;
}

/** Whether a conversation item is one the model answers, not one of its own: a prompt, or a tool's result. */
function asksTheModel(item: Record<string, unknown>): boolean {
  return item.type === 'message' ? item.role !== 'assistant' : typeof item.type === 'string' && item.type.endsWith('_output');
}

function entryOf(line: string): { at: number; type: unknown; payload: Record<string, unknown> } | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isObject(entry) || !isObject(entry.payload) || typeof entry.timestamp !== 'string') return undefined;
  const at = Date.parse(entry.timestamp);
  return Number.isNaN(at) ? undefined : { at, type: entry.type, payload: entry.payload };
}

/** The windows of a line's `rate_limits`, read at `readAt`, each by its length: one with no usage or no length is left out, never 0. */
function windowsOf(limits: Record<string, unknown>, readAt: number): UsageTaken['windows'] {
  return [limits.primary, limits.secondary].flatMap((value) => {
    if (!isObject(value)) return [];
    const minutes = value.window_minutes;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return [];
    const window = limitWindow(value.used_percent, value.resets_at, minutes, readAt);
    return window === undefined ? [] : [{ minutes, ...window }];
  });
}

export interface CodexUsageWatchOptions {
  clock: Clock;
  /** The rollout of the agent if it is a live Codex one, else undefined. */
  rollout(sessionId: string): string | undefined;
  /** An agent's rollout was read: what it says. */
  read(sessionId: string, reading: CodexRolloutReading): void;
}

/**
 * Reads each Codex agent's rollout as it works: after each of its hooks, and soon after it prints. One that says a limit
 * was reached is read again when that limit is over, as an agent at its prompt writes no more.
 */
export function createCodexUsageWatch({ clock, rollout, read }: CodexUsageWatchOptions) {
  /** When each agent's last turn began: a limit reached before it was an earlier turn's. */
  const turnBegan = new Map<string, number>();
  const timers = new Map<string, NodeJS.Timeout>();
  /** Each agent's wait for the reset of the last limit its rollout named, kept while later lines don't say if it is over. */
  const resets = new Map<string, { until: number; cancel: () => void }>();
  /** The size of each agent's rollout when it was last read: one that hasn't grown says nothing new. */
  const sizes = new Map<string, number>();

  let closed = false;

  const stopWaiting = (sessionId: string) => {
    resets.get(sessionId)?.cancel();
    resets.delete(sessionId);
  };

  const look = async (sessionId: string, path: string) => {
    sizes.set(sessionId, transcriptSizeSync(path) ?? 0);
    const lines = await readTranscriptTail(path);
    // It may have ended, or been given another rollout, meanwhile.
    if (closed || rollout(sessionId) !== path) return;
    const reading = readCodexRollout(lines, { now: clock.now(), since: turnBegan.get(sessionId) });
    const until = typeof reading.limit === 'object' ? reading.limit.until : reading.limit === 'none' ? undefined : resets.get(sessionId)?.until;
    stopWaiting(sessionId);
    if (until !== undefined && until <= clock.now()) reading.limit = 'none';
    else if (until !== undefined) {
      const cancel = clock.setTimer(() => {
        const current = rollout(sessionId);
        if (current !== undefined) void look(sessionId, current);
      }, Math.min(until - clock.now(), RESET_WAIT_MS));
      resets.set(sessionId, { until, cancel });
    }
    read(sessionId, reading);
  };

  return {
    /** One of the agent's own hooks came, and has had its effect. */
    onHook(sessionId: string, event: unknown) {
      // A resumed agent's session starts as its turn does, before the prompt's own hook.
      if (event === 'SessionStart' || event === 'UserPromptSubmit') turnBegan.set(sessionId, clock.now());
      const path = rollout(sessionId);
      if (path !== undefined) void look(sessionId, path);
    },

    /** The agent printed something: its rollout is read soon, if it grew. */
    outputSeen(sessionId: string) {
      if (timers.has(sessionId) || rollout(sessionId) === undefined) return;
      const timer = setTimeout(() => {
        timers.delete(sessionId);
        const path = rollout(sessionId);
        if (path !== undefined && transcriptSizeSync(path) !== sizes.get(sessionId)) void look(sessionId, path);
      }, CODEX_READ_MS);
      timer.unref();
      timers.set(sessionId, timer);
    },

    /** The agent's process ended. */
    forget(sessionId: string) {
      clearTimeout(timers.get(sessionId));
      timers.delete(sessionId);
      stopWaiting(sessionId);
      turnBegan.delete(sessionId);
      sizes.delete(sessionId);
    },

    /** The daemon is stopping: nothing more is read. */
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      for (const sessionId of [...resets.keys()]) stopWaiting(sessionId);
    },
  };
}
