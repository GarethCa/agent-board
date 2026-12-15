// What GitHub shows of a pull request, read for everyone who watches it: a huddle's watches and a flow's pull request
// sources share one read a minute of each pull request, however many of them watch it. A check
// at once, after a push or a change to a huddle's watches, reads it afresh, and the others share that read.
import type { PullRequestRef, PullRequestWatchFacts } from '@agent-board/tracker';
import type { Clock } from './clock.ts';

/** How long a read pull request is reused before it is read again. */
const PULL_REQUEST_FACTS_MAX_AGE_MS = 60_000;

export interface PullRequestFactsOptions {
  clock: Clock;
  /** Reads what the pull request shows now: one `gh pr view`. */
  read(ref: PullRequestRef): Promise<PullRequestWatchFacts>;
  /** The login of the user `gh` is signed in as. */
  login(): Promise<string>;
  maxAgeMs?: number;
}

export interface PullRequestFacts {
  /**
   * What the pull request shows: read again when the last read is a minute old, the read under way when there is one.
   * With `fresh`, it is read now whatever was read before, and that read is the one the others share from then on.
   * A failed read is not kept: the next asks again.
   */
  get(ref: PullRequestRef, options?: { fresh?: boolean }): Promise<PullRequestWatchFacts>;
  /** Who `gh` is signed in as, asked once and kept; asked again after a failure. */
  viewer(): Promise<string>;
}

export function createPullRequestFacts(options: PullRequestFactsOptions): PullRequestFacts {
  const { clock } = options;
  const maxAge = options.maxAgeMs ?? PULL_REQUEST_FACTS_MAX_AGE_MS;
  const reads = new Map<string, { at: number; facts: Promise<PullRequestWatchFacts> }>();
  let login: Promise<string> | undefined;
  return {
    get(ref, { fresh = false } = {}) {
      const key = `${ref.repo.toLowerCase()}#${ref.number}`;
      const now = clock.now();
      const kept = reads.get(key);
      if (!fresh && kept !== undefined && now - kept.at < maxAge) return kept.facts;
      // Forget the reads too old to reuse, so the map holds only the last minute's.
      for (const [each, read] of reads) if (now - read.at >= maxAge) reads.delete(each);
      const facts = options.read(ref);
      const read = { at: now, facts };
      reads.set(key, read);
      facts.catch(() => {
        if (reads.get(key) === read) reads.delete(key);
      });
      return facts;
    },
    viewer() {
      login ??= options.login().catch((error: unknown) => {
        login = undefined;
        throw error;
      });
      return login;
    },
  };
}
