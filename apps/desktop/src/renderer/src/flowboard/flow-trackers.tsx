// Whether the trackers a flow can read are connected, for the cards that start from one and the guide that asks what to
// read; and the line that says one isn't, with the way to connect it.
import { useEffect, useState } from 'react';
import type { TrackerProvider } from '@agent-board/daemon/protocol';
import type { TrackersApi } from '../../../preload/api';
import { Button } from '../ui';
import { useRead } from './sheets/sheet-parts';

/** What the blank board and the guide ask of the trackers: the window's calls, or the gallery's fakes. */
export type TrackerReads = Pick<TrackersApi, 'status' | 'scopes'>;

const TRACKER_NAMES: Record<TrackerProvider, string> = { github: 'GitHub', linear: 'Linear' };

/**
 * When to ask the trackers again, as a number that changes: as the window is come back to, such as from `gh auth login`
 * in a terminal, and as Getting started closes, which `setUps` counts.
 */
export function useAsked(setUps: number): number {
  const [focused, setFocused] = useState(0);
  useEffect(() => {
    const onFocus = () => setFocused((count) => count + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  return setUps + focused;
}

/** Why `provider` may bring nothing in, if it may not; undefined while it is asked, and when it is connected. Asked again when `asked` changes. */
export function useTrackerProblem(reads: TrackerReads, provider: TrackerProvider, asked: number): string | undefined {
  const { value, problem } = useRead(`${provider}:${asked}`, () => reads.status(provider));
  if (problem !== undefined) return `Could not check ${TRACKER_NAMES[provider]}: ${problem}`;
  return value?.connected === false ? `${TRACKER_NAMES[provider]} isn’t connected` : undefined;
}

/** `problem`, and a button that opens Getting started, where trackers are connected. */
export function TrackerProblem({ problem, onConnect }: { problem: string; onConnect?(): void }) {
  return (
    <span className="flow-tracker-problem" role="status">
      {problem}
      {onConnect !== undefined && (
        <Button variant="ghost" size="xs" onClick={onConnect}>
          Connect in Getting started
        </Button>
      )}
    </span>
  );
}
