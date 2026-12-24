// The reviews the daemon keeps of a branch: what each reviewer left, the commit it covered and the round it was, in the
// database and not in the reviewer's worktree, so a reviewer that is closed or removed never takes its review with it.
// A push to a pull request starts the next round of each review that still waits for one (ADR-0037, `notFollowedUp`): the
// same reviewer is woken, or a new one started in the implementer's huddle, with the review before and the commit it
// covered. Each commit starts one round at most. One whose reviewer never started is tried again, a few times; one whose reviewer stopped
// without a review waits for the next push.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { PullRequestRef, PullRequestWatchFacts } from '@agent-board/tracker';
import type { AgentHost } from './agents.ts';
import type { LandedReview } from './event-subscriptions.ts';
import { invalidParams, optionalStringParam, paramsObject } from './params.ts';
import { takesHandOn, type Agent, type DaemonMethods, type Harness, type KeptReview, type KeptReviewRound, type SpawnAgentParams } from './protocol.ts';
import { parseReviewDoc, type ReviewVerdict } from './review-doc.ts';
import { leftReview } from './review-files.ts';
import type { RpcHandlers } from './rpc.ts';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** The commit a review says it covered: `Reviewed commit: <sha>`. */
const REVIEWED_COMMIT = /^\W*reviewed commit\W*:\W*([0-9a-f]{7,40})\b/im;

/** How many times a round's reviewer is started for one commit before the round waits for the next push. */
const MAX_START_TRIES = 3;

/** How many new reviewers one commit may start, in the place of ones that are gone or can't be started again. A reviewer still there is woken, and isn't counted. */
const MAX_NEW_REVIEWERS = 3;

export interface KeptReviewHostOptions {
  db: DatabaseSync;
  agents: Pick<AgentHost, 'get' | 'list' | 'finalMessage' | 'deliver' | 'announce' | 'refusedForConfig'>;
  /** Where a review is written out for its next reviewer to read. */
  reviewsDir: string;
  /** The pull request of an agent's branch, as last seen: the open one first, and never a stranger's from a fork. */
  pullRequestOf(sessionId: string): PullRequestRef | null;
  /** What the pull request shows now; `fresh` reads it whatever was read before. */
  facts(ref: PullRequestRef, options?: { fresh?: boolean }): Promise<PullRequestWatchFacts>;
  /**
   * Whether a round of this implementer's branch may start now, its reviewers on `harnesses`: its huddle's switch and
   * Settings', no crew's, its board not paused, the week's usage under the hold crews wait at, and no harness past a usage
   * level the user set. Asked at each read, so a push held by one starts its round once it may.
   */
  startsRounds(implementer: Agent, harnesses: readonly Harness[]): boolean;
  /** Starts a reviewer of the implementer's branch as session `sessionId`, in its huddle. */
  startReviewer(implementer: Agent, sessionId: string, asked: Pick<SpawnAgentParams, 'name' | 'harness' | 'model' | 'effort' | 'prompt'>): Promise<Agent>;
  /** Told of each review as it is kept, and again each time its reviewer edits it: at once, also as the reviewer is being removed. */
  landed?(review: LandedReview): void;
  log(message: string): void;
}

export interface KeptReviewHost {
  /** Keeps the review `sessionId` has left, if it is a reviewer and has left one it had not before. */
  keep(sessionId: string): void;
  /** The agent pushed: if its branch's last review asked for changes to another commit, the next round starts. */
  pushed(sessionId: string): Promise<void>;
  /** The agent's pull requests were read: a push made any other way (by hand, on the web) starts the round too. */
  pullRequestsRead(sessionId: string): Promise<void>;
  /** The agent is being removed: its review is kept first, and stays. A round it had yet to review fails. */
  removed(sessionId: string): void;
  /** The daemon is shutting down: a round still being started is left as it is, for the next daemon to try again. */
  close(): void;
  handlers<Context>(): RpcHandlers<Pick<DaemonMethods, 'keptReview.list'>, Context>;
}

interface KeptReviewRow {
  id: string;
  /** Its place in the order the reviews were added in: a later one can be of an earlier round. */
  added: number;
  repo_root: string;
  branch: string;
  pr_repo: string | null;
  pr_number: number | null;
  round: number;
  head: string;
  pushed_head: string | null;
  reviewer_session_id: string | null;
  reviewer_name: string;
  harness: Agent['harness'];
  model: string | null;
  effort: Agent['effort'];
  verdict: ReviewVerdict | null;
  review: string | null;
  failed_because: string | null;
  start_tries: number;
  /** The review this one follows up, in the same reviewer's place on the branch. */
  follows: string | null;
  /** The session ids of the branch's other reviewers when its reviewer was removed, as JSON: none of them came to replace it. */
  others_there: string | null;
  started_at: string;
  finished_at: string | null;
}

/**
 * The reviews of a branch that nothing has followed up: the last in each reviewer's place on it, whichever round that was.
 * This is the one rule for what still waits (ADR-0037). Of these, one under way holds the next round, one that approved is
 * done, and any other (it asked for changes, or was lost with no review) waits for a push. What another reviewer of the
 * branch said, or when, never settles it. A branch name can be used again: only the reviews of `pr` count, the branch's
 * current pull request, and those added since the last review of an earlier one. Without `pr`, it is the newest review's.
 */
const notFollowedUp = (rows: readonly KeptReviewRow[], pr?: PullRequestRef): KeptReviewRow[] => {
  const newestFirst = rows.filter((row) => row.pr_number !== null).sort((a, b) => b.added - a.added);
  const current = pr ?? pullRequestOfRow(newestFirst[0]);
  const earlier = current === null ? undefined : newestFirst.find((row) => !isOf(row, current));
  return rows.filter((row) => row.added > (earlier?.added ?? 0) && !isFollowed(row, rows));
};

/** Whether a review is of `pr`; one from before its branch had a pull request is of none. */
const isOf = (row: KeptReviewRow, pr: PullRequestRef): boolean => row.pr_repo === pr.repo && row.pr_number === pr.number;

const isFollowed = (row: KeptReviewRow, rows: readonly KeptReviewRow[]): boolean => rows.some(({ follows }) => follows === row.id);

/** Whether `sessionId` can have been started to replace the reviewer of `row`: that one was removed, and it wasn't there yet. */
const cameAfter = (row: KeptReviewRow, sessionId: string): boolean =>
  row.reviewer_session_id === null && row.others_there !== null && !(JSON.parse(row.others_there) as string[]).includes(sessionId);

const pullRequestOfRow = (row: KeptReviewRow | undefined): KeptReview['pullRequest'] =>
  row === undefined || row.pr_repo === null || row.pr_number === null ? null : { repo: row.pr_repo, number: row.pr_number };

/** The round a review of `head` is, given the branch's others: that of another of the same commit, else the one after the last. */
const roundOf = (others: readonly KeptReviewRow[], head: string): number =>
  others.find((row) => row.head === head)?.round ?? Math.max(0, ...others.map((row) => row.round)) + 1;

/** Reads a branch's rounds as its implementer's record shows them (`Agent.reviewRounds`); nothing for a branch with none. */
export function createReviewRoundsReader(db: DatabaseSync): (repoRoot: string, branch: string) => { reviewRounds?: KeptReviewRound[] } {
  const select = db.prepare('SELECT *, rowid AS added FROM kept_reviews WHERE repo_root = ? AND branch = ? ORDER BY round, started_at, rowid');
  return (repoRoot, branch) => {
    const rows = select.all(repoRoot, branch) as unknown as KeptReviewRow[];
    if (rows.length === 0) return {};
    const last = new Set(notFollowedUp(rows));
    return {
      reviewRounds: rows.map((row) => {
        const { round, status, verdict, head, reviewer, failedBecause } = toKeptReview(row);
        return { round, status, verdict, head, reviewer: reviewer.name, failedBecause, started: row.start_tries === 0, followedUp: !last.has(row) };
      }),
    };
  };
}

const toKeptReview = (row: KeptReviewRow): KeptReview => ({
  id: row.id,
  repoRoot: row.repo_root,
  branch: row.branch,
  pullRequest: pullRequestOfRow(row),
  round: row.round,
  head: row.head,
  status: row.finished_at === null ? 'reviewing' : row.failed_because === null ? 'kept' : 'failed',
  verdict: row.verdict,
  review: row.review,
  failedBecause: row.failed_because,
  reviewer: { sessionId: row.start_tries > 0 ? null : row.reviewer_session_id, name: row.reviewer_name },
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export function createKeptReviewHost(options: KeptReviewHostOptions): KeptReviewHost {
  const { db, agents, log } = options;
  const selectAll = db.prepare('SELECT *, rowid AS added FROM kept_reviews ORDER BY repo_root, branch, round, started_at, rowid');
  const selectBranch = db.prepare('SELECT *, rowid AS added FROM kept_reviews WHERE repo_root = ? AND branch = ? ORDER BY round, started_at, rowid');
  const insert = db.prepare(
    `INSERT INTO kept_reviews (id, repo_root, branch, pr_repo, pr_number, round, head, reviewer_session_id, reviewer_name, harness, model, effort, follows, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW})`,
  );
  const finish = db.prepare(`UPDATE kept_reviews SET head = ?, round = ?, verdict = ?, review = ?, failed_because = NULL, finished_at = ${NOW} WHERE id = ?`);
  const insertStarted = db.prepare(
    `INSERT INTO kept_reviews (id, repo_root, branch, pr_repo, pr_number, round, head, reviewer_session_id, reviewer_name, harness, model, effort, start_tries, follows, started_at)
     SELECT ?, repo_root, branch, ?, ?, ?, ?, NULL, reviewer_name, harness, model, effort, 1, id, ${NOW} FROM kept_reviews WHERE id = ?`,
  );
  // A round that failed or was given up starts again as itself, as part of the round its new commit is: no review was left of it.
  const restart = db.prepare(
    `UPDATE kept_reviews SET start_tries = CASE WHEN head = ?1 THEN start_tries + 1 ELSE 1 END, head = ?1, round = ?3, pushed_head = NULL, reviewer_session_id = NULL,
     failed_because = NULL, started_at = ${NOW}, finished_at = NULL WHERE id = ?2`,
  );
  const setStarted = db.prepare('UPDATE kept_reviews SET start_tries = 0 WHERE id = ?');
  const setReviewer = db.prepare('UPDATE kept_reviews SET reviewer_session_id = ?, reviewer_name = ? WHERE id = ?');
  const setPushedHead = db.prepare('UPDATE kept_reviews SET pushed_head = ?, pr_repo = ?, pr_number = ? WHERE id = ? AND pushed_head IS NULL');
  // Its commit is no answer to it any more, and a start that failed is tried no more: only the next push asks again.
  const setLeftOut = db.prepare(`UPDATE kept_reviews SET pushed_head = ?, start_tries = CASE WHEN start_tries > 0 THEN ${MAX_START_TRIES} ELSE 0 END WHERE id = ?`);
  const fail = db.prepare(`UPDATE kept_reviews SET failed_because = ?, finished_at = ${NOW} WHERE id = ? AND finished_at IS NULL`);
  const failReviewer = db.prepare(`UPDATE kept_reviews SET failed_because = ?, finished_at = ${NOW} WHERE reviewer_session_id = ? AND finished_at IS NULL`);
  // As a reviewer that starts is noted, so a later one's role template counts this round and names this review.
  const noteBranchReview = db.prepare('INSERT INTO branch_reviews (repo_root, branch, head, session_id) VALUES (?, ?, ?, ?)');
  const setReviewedHead = db.prepare('UPDATE agents SET reviews_head = ? WHERE session_id = ?');
  // A round whose reviewer was still being started when the daemon stopped has none coming: the next read tries again.
  db.prepare(
    `UPDATE kept_reviews SET failed_because = ?, finished_at = ${NOW}
     WHERE finished_at IS NULL AND (reviewer_session_id IS NULL OR reviewer_session_id NOT IN (SELECT session_id FROM agents))`,
  ).run(
    'the board restarted before its reviewer had started',
  );
  const selectBrought = db.prepare('SELECT brought_reviews FROM agents WHERE session_id = ?');
  const forgetReviewer = db.prepare('UPDATE kept_reviews SET reviewer_session_id = NULL, others_there = ? WHERE reviewer_session_id = ?');

  const ofBranch = (repoRoot: string, branch: string) => selectBranch.all(repoRoot, branch) as unknown as KeptReviewRow[];

  /** The agent whose branch it is, not one that reviews it: its huddle's chat before a helper on the same branch. */
  const implementerOf = (repoRoot: string, branch: string): Agent | undefined => {
    const on = agents.list().filter((agent) => agent.reviews === null && agent.repoRoot === repoRoot && agent.branch === branch);
    return on.find((agent) => agent.huddleChat) ?? on.find((agent) => agent.ownsWorktree) ?? on[0];
  };

  /** What the reviewer wrote: its review file, else its final message if that gives a verdict. */
  const reviewLeft = (agent: Agent): string | undefined => {
    const left = leftReview(agent.worktree, agent.reviews!.head, (selectBrought.get(agent.sessionId) as { brought_reviews: string | null }).brought_reviews, log);
    if (left !== undefined) return left.text;
    const said = agents.finalMessage(agent.sessionId);
    return said !== undefined && parseReviewDoc(said).verdict !== null ? said : undefined;
  };

  const keep = (sessionId: string) => {
    const agent = agents.get(sessionId);
    if (agent === undefined || agent.reviews === null) return;
    const text = reviewLeft(agent);
    if (text === undefined) return;
    const { branch } = agent.reviews;
    const rows = ofBranch(agent.repoRoot, branch);
    const own = rows.filter((row) => row.reviewer_session_id === sessionId);
    // The file it left last time is still there: nothing new.
    if (own.some((row) => row.review === text)) return;
    const asked = own.find((row) => row.finished_at === null)?.head ?? agent.reviews.head;
    const stated = REVIEWED_COMMIT.exec(text)?.[1]?.toLowerCase();
    // A short commit that isn't the start of the one asked for can't be told from a slip: the one asked for stands.
    const head = stated?.length === 40 ? stated : asked;
    // The last review in its place, whichever commit that covers.
    const latest = own.findLast((row) => !isFollowed(row, rows));
    const implementer = implementerOf(agent.repoRoot, branch);
    const pr = implementer === undefined ? null : options.pullRequestOf(implementer.sessionId);
    // Its review of this commit so far, written over as it adds to it. One it has followed up since stands as it was, and
    // so does one of an earlier pull request.
    const again = latest?.head === head && (pr === null || latest.pr_number === null || isOf(latest, pr));
    const mine = own.find((row) => row.finished_at === null) ?? (again ? latest : undefined);
    const round = roundOf(rows.filter((row) => row !== mine), head);
    const id = mine?.id ?? randomUUID();
    if (mine === undefined) {
      // In its own place; else in that of a reviewer of its name it was started to replace.
      const before = latest ?? notFollowedUp(rows, pr ?? undefined).findLast((row) => row.reviewer_name === agent.name && cameAfter(row, sessionId));
      insert.run(id, agent.repoRoot, branch, pr?.repo ?? null, pr?.number ?? null, round, head, sessionId, agent.name, agent.harness, agent.model, agent.effort, before?.id ?? null);
    }
    const firstOfCommit = !rows.some((row) => row.review !== null && row.head === head);
    const { verdict } = parseReviewDoc(text);
    setReviewer.run(sessionId, agent.name, id);
    setStarted.run(id);
    const kept = mine?.round ?? round;
    finish.run(head, kept, verdict, text, id);
    options.landed?.({ id, sessionId, reviewer: agent.name, implementer: implementer?.sessionId, branch, round: kept, verdict });
    if (implementer === undefined) return;
    // A push held before a later commit's review is answered by it; one held since a review of this commit still waits.
    if (firstOfCommit) heldPushes.delete(implementer.sessionId);
    agents.announce(implementer.sessionId);
    if (verdict === 'changes-requested') void noteBaseline(implementer, id);
  };

  /** Reviews whose `noteBaseline` is still being read: until it is, a commit past the one covered may be from before it. */
  const baselines = new Set<string>();

  /**
   * Notes what the pull request is at as a review comes, so that what was pushed before it is no answer to it. If that
   * can't be read, any commit but the one covered is taken as the answer: a round too many, never a push missed.
   */
  const noteBaseline = async (implementer: Agent, id: string) => {
    const pr = options.pullRequestOf(implementer.sessionId);
    if (pr === null) return;
    baselines.add(id);
    try {
      const facts = await options.facts(pr, { fresh: true });
      if (closed) return;
      setPushedHead.run(facts.head, pr.repo, pr.number, id);
    } catch (error) {
      log(`could not read ${pr.repo}#${pr.number} as its review came: ${(error as Error).message}`);
    } finally {
      baselines.delete(id);
    }
  };

  let closed = false;

  /** Rounds whose reviewer is still being woken or started: at its prompt, it has yet to be asked. */
  const starting = new Set<string>();

  /** Whether a reviewer is done for now: ended, or at its prompt with its turn over, asking the user nothing. */
  const stopped = (reviewer: Agent) => reviewer.endedAt !== null || takesHandOn(reviewer);

  /** Whether a round under way has nobody at it: its reviewer ended, or its turn did, and it left no review. */
  const givenUp = (row: KeptReviewRow): boolean => {
    if (row.finished_at !== null || row.reviewer_session_id === null || starting.has(row.id)) return false;
    const reviewer = agents.get(row.reviewer_session_id);
    if (reviewer === undefined) return true;
    // Asked as the daemon stopped, the message kept for it: it is still to be woken with it.
    if (row.start_tries > 0 && reviewer.messagesWaiting > 0) return false;
    return stopped(reviewer);
  };

  /** The branch's reviews that wait for a push: they asked for changes, failed or were given up. None while one is under way. */
  const waiting = (rows: readonly KeptReviewRow[], pr: KeptReview['pullRequest']): KeptReviewRow[] => {
    const last = notFollowedUp(rows, pr ?? undefined);
    if (last.some((row) => row.finished_at === null && !givenUp(row))) return [];
    return last.filter((row) => row.finished_at === null || row.failed_because !== null || row.verdict === 'changes-requested');
  };

  /** Whether a reviewer of the branch is at work on a review it hasn't left yet, whoever started it. */
  const beingReviewed = (implementer: Agent, rows: readonly KeptReviewRow[]) =>
    agents
      .list()
      .some(
        (agent) =>
          agent.reviews?.branch === implementer.branch &&
          agent.repoRoot === implementer.repoRoot &&
          !stopped(agent) &&
          !rows.some((row) => row.reviewer_session_id === agent.sessionId && row.review !== null && row.head === agent.reviews!.head),
      );

  /** Implementers whose harness reported a push while rounds were held: the first look after that takes it as just pushed. */
  const heldPushes = new Set<string>();

  /** The commit a new reviewer was last started for in each round, by the round's id: whatever its review says it covered. */
  const newReviewerFor = new Map<string, string>();

  /** The commit each review was last logged as left out of, so that it is said once and not at every report of a push. */
  const loggedLeftOut = new Map<string, string>();

  /** The review a round follows up: itself, or for a round that left none the one it was started for. */
  const reviewBefore = (row: KeptReviewRow, all: readonly KeptReviewRow[]) => (row.review !== null ? row : all.find(({ id }) => id === row.follows));

  const needsNewReviewer = (row: KeptReviewRow, all: readonly KeptReviewRow[]) => reviewerFor(row, reviewBefore(row, all)) === undefined;

  /**
   * Those of `due` that `head` may start: each whose reviewer is still there, or whose new one is being tried again, and of
   * the others as many as make `MAX_NEW_REVIEWERS` for the commit, those whose last turn is longest ago first. The rest are
   * left out until the next push.
   */
  const withinLimit = (due: readonly KeptReviewRow[], all: readonly KeptReviewRow[], { branch, head }: { branch: string; head: string }): KeptReviewRow[] => {
    const startedNew = all.filter((row) => newReviewerFor.get(row.id) === head).length;
    const leftOut = due
      // Only a round that has no review yet can be a start tried again: one whose review names another commit is due anew.
      .filter((row) => !(row.review === null && newReviewerFor.get(row.id) === head) && needsNewReviewer(row, all))
      .toSorted((a, b) => (a.started_at === b.started_at ? a.added - b.added : a.started_at < b.started_at ? -1 : 1))
      .slice(Math.max(0, MAX_NEW_REVIEWERS - startedNew));
    for (const row of leftOut) setLeftOut.run(head, row.id);
    const unsaid = leftOut.filter((row) => loggedLeftOut.get(row.id) !== head);
    for (const row of unsaid) loggedLeftOut.set(row.id, head);
    if (unsaid.length > 0) {
      const names = unsaid.map((row) => row.reviewer_name).join(', ');
      log(`${branch} at ${head} starts ${MAX_NEW_REVIEWERS} new reviewers at most: left out until the next push: ${names}`);
    }
    return due.filter((row) => !leftOut.includes(row));
  };

  /** Looks at what an implementer's pull request is at, and starts the next round of each review that waits for it. */
  const look = async (sessionId: string, reported: boolean) => {
    // A push's report may come as the daemon stops, its database already closed.
    if (closed) return;
    const afterPush = reported || heldPushes.has(sessionId);
    const waits = (): { implementer: Agent; all: KeptReviewRow[]; rows: KeptReviewRow[] } | undefined => {
      const implementer = agents.get(sessionId);
      if (implementer === undefined || implementer.reviews !== null || implementer.branch === '') return undefined;
      const all = ofBranch(implementer.repoRoot, implementer.branch);
      const rows = waiting(all, options.pullRequestOf(sessionId));
      if (rows.length === 0) return undefined;
      if (!options.startsRounds(implementer, [...new Set(rows.map((row) => row.harness))])) {
        if (afterPush) heldPushes.add(sessionId);
        return undefined;
      }
      if (beingReviewed(implementer, all)) return undefined;
      return { implementer, all, rows };
    };
    if (waits() === undefined) return;
    const pr = options.pullRequestOf(sessionId);
    if (pr === null) return;
    let facts: PullRequestWatchFacts;
    try {
      facts = await options.facts(pr, { fresh: afterPush });
    } catch (error) {
      log(`could not read ${pr.repo}#${pr.number} for its next review round: ${(error as Error).message}`);
      return;
    }
    if (closed) return;
    if (facts.state !== 'open' && facts.state !== 'draft') {
      heldPushes.delete(sessionId);
      return;
    }
    if (facts.head === '') return;
    // Read again: another look may have started it meanwhile.
    const now = waits();
    if (now === undefined) return;
    heldPushes.delete(sessionId);
    // An answer to one review starts the round of each that waits, even one that came after the push: the commit is new to both.
    const answered = afterPush || now.rows.some((row) => row.head !== facts.head && !baselines.has(row.id) && row.pushed_head !== facts.head);
    const waitsForHead = now.rows.filter((row) =>
      row.head === facts.head
        ? // Asked for already, by a start that failed or that the daemon stopped in the middle of.
          row.review === null && row.start_tries > 0 && row.start_tries < MAX_START_TRIES
        : answered,
    );
    const due = withinLimit(waitsForHead, now.all, { branch: now.implementer.branch, head: facts.head });
    // Every row is written before the first reviewer starts, so no other look starts the same commit again.
    const round = roundOf(
      now.all.filter((row) => row.review !== null || !due.includes(row)),
      facts.head,
    );
    const started = due.map((row) => {
      const id = row.review === null ? row.id : randomUUID();
      if (needsNewReviewer(row, now.all)) newReviewerFor.set(id, facts.head);
      if (row.review === null) restart.run(facts.head, id, round);
      else insertStarted.run(id, pr.repo, pr.number, round, facts.head, row.id);
      return { id, row };
    });
    if (started.length > 0) agents.announce(sessionId);
    await Promise.all(started.map(({ id, row }) => start(now.implementer, row, id, round, facts.head)));
  };

  /**
   * Who reviews the round, if still there: the last review's reviewer; for a round that left no review, the one it had,
   * by the session id written down before its start, else the reviewer of the review it follows. Never another of the
   * branch. One that has ended and won't be started again for its checkout's project config is as good as gone.
   */
  const reviewerFor = (last: KeptReviewRow, previous: KeptReviewRow | undefined): Agent | undefined => {
    const there = (sessionId: string | null | undefined) => (sessionId == null || agents.refusedForConfig(sessionId) ? undefined : agents.get(sessionId));
    const own = there(last.reviewer_session_id);
    return own !== undefined || last.review !== null ? own : there(previous?.reviewer_session_id);
  };

  /** Wakes the round's reviewer, or starts one in its place, telling it what to review and what the last review said. */
  const start = async (implementer: Agent, last: KeptReviewRow, id: string, round: number, head: string) => {
    starting.add(id);
    try {
      const previous = reviewBefore(last, ofBranch(implementer.repoRoot, implementer.branch));
      const reviewer = reviewerFor(last, previous);
      const text = nextRoundText({ round, branch: implementer.branch, head, previous: previous && { head: previous.head, path: writtenOut(previous) } });
      if (reviewer !== undefined) {
        setReviewer.run(reviewer.sessionId, reviewer.name, id);
        setReviewedHead.run(head, reviewer.sessionId);
        agents.announce(reviewer.sessionId);
        const run = await agents.deliver(implementer.sessionId, reviewer.sessionId, `review round ${round}`, text, true);
        if (!run.started) throw new Error(run.reason);
        setStarted.run(id);
        noteBranchReview.run(implementer.repoRoot, implementer.branch, head, reviewer.sessionId);
      } else {
        // Written down first: whatever becomes of the start, the agent it makes is known as this round's.
        const sessionId = randomUUID();
        setReviewer.run(sessionId, last.reviewer_name, id);
        const made = await options.startReviewer(implementer, sessionId, {
          name: last.reviewer_name,
          harness: last.harness,
          model: last.model ?? undefined,
          effort: last.effort ?? undefined,
          prompt: text,
        });
        setReviewer.run(made.sessionId, made.name, id);
        setStarted.run(id);
      }
    } catch (error) {
      if (closed) return;
      const why = (error as Error).message;
      log(`could not start review round ${round} of ${implementer.branch}: ${why}`);
      fail.run(why, id);
    } finally {
      starting.delete(id);
    }
    if (!closed) agents.announce(implementer.sessionId);
  };

  /** The kept review as a file, for a reviewer to read from its own worktree. */
  const writtenOut = (row: KeptReviewRow): string => {
    mkdirSync(options.reviewsDir, { recursive: true, mode: 0o700 });
    const path = join(options.reviewsDir, `kept-${row.id}.md`);
    writeFileSync(path, row.review!, { mode: 0o600 });
    return path;
  };

  return {
    keep,
    pushed: (sessionId) => look(sessionId, true),
    pullRequestsRead: (sessionId) => look(sessionId, false),
    removed(sessionId) {
      keep(sessionId);
      failReviewer.run('its reviewer was removed before it left a review', sessionId);
      const gone = agents.get(sessionId);
      const others = agents.list().filter((other) => other.sessionId !== sessionId && other.repoRoot === gone?.repoRoot && other.reviews?.branch === gone.reviews?.branch);
      forgetReviewer.run(JSON.stringify(others.map((other) => other.sessionId)), sessionId);
    },
    close: () => {
      closed = true;
    },
    handlers: () => ({
      'keptReview.list': (params) => {
        const p = params === undefined ? {} : paramsObject(params);
        const sessionId = optionalStringParam(p, 'sessionId');
        if (sessionId === undefined) return (selectAll.all() as unknown as KeptReviewRow[]).map(toKeptReview);
        const agent = agents.get(sessionId);
        if (agent === undefined) throw invalidParams(`unknown agent ${sessionId}`);
        return ofBranch(agent.repoRoot, agent.reviews?.branch ?? agent.branch).map(toKeptReview);
      },
    }),
  };
}

/** What a round's reviewer is told: the commit to review, what the last review covered and where it is, and what to leave. */
function nextRoundText(asked: { round: number; branch: string; head: string; previous: { head: string; path: string } | undefined }): string {
  const { round, branch, head, previous } = asked;
  return [
    `Review round ${round} of ${branch}: it was pushed again, and is now at commit ${head}.`,
    ...(previous === undefined
      ? []
      : [
          `The last review covered commit ${previous.head} and is in ${previous.path}.`,
          `Check each thing it asked for is fixed, and that the commits since break nothing: git log ${previous.head}..${head} and git diff ${previous.head}..${head}.`,
        ]),
    'Read the new commit with git show and git diff: leave your checkout where it is. If git does not have the commit, run git fetch first.',
    `Write your review over .agent-board/review.md, its first line VERDICT: approve or VERDICT: changes-requested, and its second Reviewed commit: ${head}.`,
  ].join('\n');
}
