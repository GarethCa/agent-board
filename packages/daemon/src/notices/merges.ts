// Which agents' pull requests merging is news to the user: each is told of once, however many agents have it and
// however it is read. What each last was is kept, so one that merged while no daemon ran is told of too. One last seen
// open that no watched agent has any more, as a merge often takes the branch's worktree with it, is asked about by its number.
import { pullRequestKey, pullRequestOfUrl, TrackerError, type PullRequest, type PullRequestRef } from '@agent-board/tracker';
import type { Agent } from '../protocol.ts';
import type { Seen } from './seen.ts';
import type { ToldNotice } from './store.ts';

/** An agent's pull requests as last read: its own branch's, and all of its that aren't a stranger's. */
export interface HeldPullRequests {
  own: readonly PullRequest[];
  trusted: readonly PullRequest[];
}

interface MergesOptions {
  seen: Seen;
  agents(): Agent[];
  held(sessionId: string): HeldPullRequests;
  /** The pull request as GitHub has it now; undefined if it has none such. */
  view(ref: PullRequestRef): Promise<PullRequest | undefined>;
  alerting(agent: Agent): boolean;
  /** Whether the board may tell the user anything. */
  boardAlerting(boardId: string | null): boolean;
  /** The notification, led by the name of its agent's board if that isn't the one shown. */
  onBoard<T extends { title: string }>(notification: T, boardId: string | null): T;
  tell(key: string, notice: ToldNotice): void;
  now(): number;
  log(line: string): void;
}

/** Whose pull request it is, kept as the agent may be gone by the time it merges, and whether it was muted. */
type Holder = Pick<Agent, 'sessionId' | 'name' | 'boardId' | 'muted'>;

/** What is kept of a pull request, as JSON: its last state, and whose it was. */
interface SeenPullRequest {
  state: PullRequest['state'];
  by?: Holder;
}

/** How long one that no watched agent has, found still open, is left before it is asked about again. */
export const ASK_AGAIN_MS = 10 * 60_000;
/** How long one that could not be read is left, doubled with each failure in a row up to the longest. */
const FIRST_RETRY_MS = 60_000;
export const LONGEST_RETRY_MS = 30 * 60_000;
/** At most this many are asked about in one pass, one gh call each. */
export const MAX_ASKED = 10;

/** What is waited for before asking again: failures in a row, and why the last, logged once. */
interface Wait {
  until: number;
  failures: number;
  why?: string;
}
const NO_WAIT: Wait = { until: -Infinity, failures: 0 };

const keyOf = ({ url }: PullRequest): string | undefined => {
  const ref = pullRequestOfUrl(url);
  return ref === undefined ? undefined : pullRequestKey(ref);
};

const refOf = (key: string): PullRequestRef => {
  const at = key.lastIndexOf('#');
  return { repo: key.slice(0, at), number: Number(key.slice(at + 1)) };
};

export function createMerges({ seen, agents, held, view, alerting, boardAlerting, onBoard, tell, now, log }: MergesOptions) {
  /** Until when each that no watched agent has is left alone. */
  const waits = new Map<string, Wait>();
  /** Until when none is asked about, as gh or GitHub answered nothing at all. */
  let waitAll = NO_WAIT;
  let passing = false;

  const failed = (was: Wait, what: string, error: unknown): Wait => {
    const why = (error as Error).message;
    if (was.why !== why) log(`could not read ${what}: ${why}`);
    return { until: now() + Math.min(FIRST_RETRY_MS * 2 ** was.failures, LONGEST_RETRY_MS), failures: was.failures + 1, why };
  };

  const last = (key: string): SeenPullRequest | undefined => {
    const value = seen.get(key);
    return value === undefined ? undefined : (JSON.parse(value) as SeenPullRequest);
  };

  /** The agents that have it, one with it from its own branch before one that pushed to another's. */
  const holdersOf = (key: string, reader: string, read: HeldPullRequests): Agent[] => {
    const has = (pullRequests: readonly PullRequest[]) => pullRequests.some((each) => keyOf(each) === key);
    const of = (agent: Agent) => (agent.sessionId === reader ? read : held(agent.sessionId));
    const holders = agents().filter((agent) => has(of(agent).trusted));
    const own = (agent: Agent) => has(of(agent).own);
    return [...holders.filter(own), ...holders.filter((agent) => !own(agent))];
  };

  /** Whether it may be told of now: one gone from the board by its mute as last seen. */
  const mayTell = (by: Holder): boolean => {
    const agent = agents().find(({ sessionId }) => sessionId === by.sessionId);
    return agent === undefined ? !by.muted && boardAlerting(by.boardId) : alerting(agent);
  };

  const found = (key: string, pullRequest: PullRequest, holders: Holder[]): void => {
    const was = last(key);
    // Merged is for good: an answer that says otherwise was asked for before.
    if (was?.state === 'merged') return;
    const { state } = pullRequest;
    // Whose it was last counts after those that have it now. All muted, it is kept all the same: a mute may be lifted before it merges.
    const before = was?.by && (agents().find(({ sessionId }) => sessionId === was.by!.sessionId) ?? was.by);
    const candidates = before === undefined ? holders : [...holders, before];
    const by = candidates.find(mayTell) ?? candidates[0];
    if (was !== undefined && state === 'merged' && by !== undefined && mayTell(by)) {
      const { sessionId, name, boardId } = by;
      const notification = { sessionId, kind: 'merged' as const, name, title: `${name}’s pull request merged`, body: `#${pullRequest.number} ${pullRequest.title}`, url: pullRequest.url };
      // Written down before the state is, under a key of its own: stopped between the two, it is not sent twice.
      tell(`merged:${key}`, { event: 'merged', about: `merged:${key}`, at: undefined, notification: onBoard(notification, boardId) });
    }
    const next: SeenPullRequest = { state, ...(state !== 'merged' && by !== undefined && { by: { sessionId: by.sessionId, name: by.name, boardId: by.boardId, muted: by.muted } }) };
    if (JSON.stringify(next) !== JSON.stringify(was)) seen.set(key, JSON.stringify(next));
  };

  /** Those last seen open that no watched agent has and whose wait is over, the longest left first. */
  const due = (): string[] => {
    const watched = new Set(agents().flatMap(({ sessionId }) => held(sessionId).trusted.map(keyOf)));
    const unheld = seen.keys().filter((key) => {
      const state = last(key)?.state;
      return !watched.has(key) && (state === 'open' || state === 'draft');
    });
    const known = new Set(unheld);
    for (const key of waits.keys()) if (!known.has(key)) waits.delete(key);
    const until = (key: string) => waits.get(key)?.until ?? -Infinity;
    return unheld.filter((key) => until(key) <= now()).sort((a, b) => (until(a) === until(b) ? 0 : until(a) - until(b)));
  };

  /** The pull request asked for by `key`, as GitHub has it now. */
  const answered = (key: string, pullRequest: PullRequest | undefined): void => {
    // One GitHub doesn't have any more, as its repo was deleted, will never merge.
    if (pullRequest === undefined) return seen.forget(key);
    // Its repo was renamed or moved: it goes on under its new key alone, or its merge would be told of under each.
    const newKey = keyOf(pullRequest) ?? key;
    const row = seen.get(key);
    if (newKey !== key) {
      if (row !== undefined && seen.get(newKey) === undefined) seen.set(newKey, row);
      seen.forget(key);
      waits.delete(key);
    }
    waits.set(newKey, { until: now() + ASK_AGAIN_MS, failures: 0 });
    found(newKey, pullRequest, []);
  };

  const pass = async (stopped: () => boolean): Promise<void> => {
    for (const key of due().slice(0, MAX_ASKED)) {
      try {
        const pullRequest = await view(refOf(key));
        if (stopped()) return;
        waitAll = NO_WAIT;
        answered(key, pullRequest);
      } catch (error) {
        if (stopped()) return;
        const all = error instanceof TrackerError && (error.kind === 'unavailable' || error.kind === 'unauthorized');
        const was = waits.get(key) ?? NO_WAIT;
        if (!all) {
          waits.set(key, failed(was, `${key}, last seen open`, error));
          continue;
        }
        // The others would fail the same way. This one goes behind them, in case it was its own fault.
        waitAll = failed(waitAll, 'pull requests last seen open', error);
        waits.set(key, { ...was, until: waitAll.until });
        return;
      }
    }
  };

  return {
    /** Hears the agent's pull requests as just read. One never seen before is taken as it is: merged already, it is no news. */
    read(sessionId: string, read: HeldPullRequests): void {
      for (const pullRequest of read.trusted) {
        const key = keyOf(pullRequest);
        if (key !== undefined) found(key, pullRequest, holdersOf(key, sessionId, read));
      }
    },
    /** Asks about those last seen open that no watched agent has, once every watched agent's have been read. One pass at a time, which nobody waits for; `stopped` ends it. */
    readUnheld(stopped: () => boolean): void {
      if (passing || now() < waitAll.until) return;
      passing = true;
      void pass(stopped)
        .catch((error: unknown) => log(`could not go through the pull requests last seen open: ${(error as Error).message}`))
        .finally(() => (passing = false));
    },
  };
}
