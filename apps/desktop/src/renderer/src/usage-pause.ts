// What usage pacing holds now, for what shows it: a queue's card and a flow's lane. The daemon decides by the same rule.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Harness, UsagePacingSettings, UsageReading } from '@agent-board/daemon/protocol';
import { usagePause, type UsagePause } from '@agent-board/daemon/usage-pacing';
import { followedSetting } from './followed-setting';
import { shortWhen } from './when';

/** How often a pause is worked out again, so it goes as its window resets. */
const TICK_MS = 30_000;

const usePacing = followedSetting('usagePacing', { fiveHour: null, week: null, boards: {} });

let reading: UsageReading | undefined;
let following = false;
const listeners = new Set<() => void>();
const take = (usage: UsageReading) => {
  reading = usage;
  for (const listener of listeners) listener();
};
/** The newest reading for the whole window: read once, as the first listener subscribes, then followed. */
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  // A gallery's window has no API.
  if (!following && window.agentBoard?.orchestrators !== undefined) {
    following = true;
    window.agentBoard.orchestrators.onUsage((event) => take(event.usage));
    window.agentBoard.orchestrators.usage().then(
      (first) => reading === undefined && take(first),
      () => {},
    );
  }
  return () => listeners.delete(listener);
};

/** What `look` finds held now by the levels and the newest reading, looked at again while it is held; null for nothing. */
function usePause(look: (pacing: UsagePacingSettings, usage: UsageReading, now: number) => UsagePause | null): UsagePause | null {
  const pacing = usePacing();
  const usage = useSyncExternalStore(subscribe, () => reading);
  const [, tick] = useState(0);
  const pause = usage === undefined ? null : look(pacing, usage, Date.now());
  const paused = pause !== null;
  useEffect(() => {
    if (!paused) return;
    const timer = setInterval(() => tick((count) => count + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [paused]);
  return pause;
}

/** Whether new work that uses all of `harnesses` on board `boardId` is held for usage now; null when it isn't. */
export const useUsagePause = (boardId: string, harnesses: readonly Harness[]): UsagePause | null =>
  usePause((pacing, usage, now) => usagePause(pacing, boardId, harnesses, usage, now));

/** Whether a queue on board `boardId` is held for usage now, its jobs taken on `takers`: only while every one of them is. */
export const useQueuePause = (boardId: string, takers: readonly Harness[]): UsagePause | null =>
  usePause((pacing, usage, now) => firstToResume(takers.map((harness) => usagePause(pacing, boardId, [harness], usage, now))));

/** Of the pauses of all that can take work, the one that ends first, one with no time last; null when any may start, or there is none. */
export function firstToResume(pauses: readonly (UsagePause | null)[]): UsagePause | null {
  const held = pauses.filter((pause) => pause !== null);
  if (held.length < pauses.length) return null;
  const at = ({ resumesAt }: UsagePause) => (resumesAt === null ? Number.MAX_VALUE : Date.parse(resumesAt));
  return held.toSorted((a, b) => at(a) - at(b))[0] ?? null;
}

/** "Paused for usage, resumes at 17:40"; "resumes Fri 09:00" on another day; no time when the reading didn't say. */
export function usagePauseText({ resumesAt }: UsagePause): string {
  if (resumesAt === null) return 'Paused for usage';
  const when = shortWhen(resumesAt);
  return `Paused for usage, resumes ${/^\d/.test(when) ? `at ${when}` : when}`;
}
