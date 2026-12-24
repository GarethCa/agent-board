// A line of a pull request's diff that a review page's chip asked for, for the PR tab beside it to scroll to and mark.
// Kept for the window it was asked in, where the two tabs are; the mark stays until another line is asked for.
import { useSyncExternalStore } from 'react';
import { pullRequestKey, type PullRequestRef } from '@agent-board/tracker/pull-request-ref';
import type { DiffPlace } from './pr-diff';

/** A place asked for in a pull request's diff; a new object each time, so asking for one line twice scrolls twice. */
export interface DiffJump extends DiffPlace {
  pr: string;
  /** A tab has scrolled to it: one shown later only marks it. */
  shown: boolean;
}

let current: DiffJump | undefined;
const listeners = new Set<() => void>();

const set = (jump: DiffJump) => {
  current = jump;
  for (const listener of listeners) listener();
};

/** Asks the tab of `pr` to show this place of its diff. */
export function requestDiffJump(pr: PullRequestRef, place: DiffPlace): void {
  set({ ...place, pr: pullRequestKey(pr), shown: false });
}

/** Notes that a tab has scrolled to the place, unless another was asked for since. */
export function diffJumpShown(jump: DiffJump): void {
  if (current === jump) set({ ...jump, shown: true });
}

/** The place last asked for in `pr`'s diff, if the last one asked for was in it. */
export function diffJumpOf(pr: PullRequestRef): DiffJump | undefined {
  return current?.pr === pullRequestKey(pr) ? current : undefined;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useDiffJump(pr: PullRequestRef): DiffJump | undefined {
  return useSyncExternalStore(subscribe, () => diffJumpOf(pr));
}
