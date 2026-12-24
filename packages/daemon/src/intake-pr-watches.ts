// An intake flow's pull request sources: changes requested on the pull requests the board's agents opened, and new
// pushes to the pull requests they reviewed, whoever opened them. Each reads its pull requests through the facts a huddle's watches read
// too, one read a minute of each, and keeps a cursor per pull request: the reviews it has made items of, or the commit
// its head was at. A pull request it sees for the first time is only noted, so nothing from before comes in.
import {
  isRepoName,
  pullRequestOfUrl,
  pullRequestUrl,
  RateLimitedError,
  type PullRequest,
  type PullRequestRef,
  type PullRequestWatchFacts,
} from '@agent-board/tracker';
import type { IntakeStore } from './intake-flows.ts';
import type { IntakeFlow, IntakeSourceKind } from './protocol.ts';

export type PullRequestSourceKind = 'prChangesRequested' | 'prNewPush';

const PULL_REQUEST_SOURCE_KINDS: readonly PullRequestSourceKind[] = ['prChangesRequested', 'prNewPush'];

export const isPullRequestSourceKind = (kind: string): kind is PullRequestSourceKind => (PULL_REQUEST_SOURCE_KINDS as readonly string[]).includes(kind);

/** How long a pull request no agent has any more keeps its cursor, so one missed for a while is not seen afresh. */
const PULL_REQUEST_CURSOR_KEEP_MS = 7 * 24 * 60 * 60_000;

/** An agent's pull request, and how it has it. */
export interface AgentPullRequest extends PullRequestRef {
  /**
   * Its own branch's (`own`), one it pushed to (`pushed`), one it recorded (`recorded`), or the one a flow's item it
   * was started or sent with links to: an item of changes requested (`fixItem`) or of a new push (`pushItem`).
   */
  how: 'own' | 'pushed' | 'recorded' | 'fixItem' | 'pushItem';
  /** Its title, when the board has read it. */
  title?: string;
  /** `huddle`: its huddle's chat, by session id (its own, when it is the chat); null for none. Kept for once the agent is gone. */
  agent: { sessionId: string; name: string; huddle: string | null };
  /** Whether the agent has ended: one that runs is named first. */
  ended: boolean;
}

/**
 * A pull request's cursor, and when last seen: the changes-requested reviews it holds (made items of, or seen at its
 * first sight, `firstSeenAt`), or the commit its head was at.
 */
export type PullRequestCursor = { reviews: string[]; firstSeenAt?: number; seenAt: number } | { head: string; seenAt: number };

/**
 * Which agent's a pull request is, for each kind: of changes requested, the one who opened it or works on it; of a
 * new push, the one who reviewed it. Never a reviewer to fix, nor the agent that pushed to look again.
 */
const RANK: Record<PullRequestSourceKind, AgentPullRequest['how'][]> = {
  prChangesRequested: ['own', 'pushed', 'fixItem'],
  prNewPush: ['pushItem', 'recorded'],
};

/** All `gh pr view` gives of a pull request's commits: its first 100. */
const COMMITS_GIVEN = 100;

/** A source's pull requests' key: `owner/repo#n`, the repo in lower case. */
const pullRequestCursorKey = (ref: PullRequestRef): string => `${ref.repo.toLowerCase()}#${ref.number}`;

/** The repos a pull request source keeps to (none: every repo), or why its config is wrong. */
export function pullRequestReposOf(config: Record<string, unknown>): string[] | string {
  if (config.repos === undefined) return [];
  if (!Array.isArray(config.repos) || !config.repos.every((each) => typeof each === 'string')) return 'its repos are not a list of names';
  const repos = config.repos.map((each: string) => each.trim()).filter((each) => each !== '');
  const bad = repos.find((repo) => !isRepoName(repo));
  if (bad !== undefined) return `${bad} is not a repo (owner/name)`;
  return [...new Set(repos.map((repo) => repo.toLowerCase()))];
}

/**
 * The pull requests a kind of source asks about, each once with the agent its items name: an agent that runs before
 * one that has ended, then by `kind`'s ways of having one, then the first. A new push never names an agent whose own
 * the pull request is, or that pushed to it. Only those in `repos` when it names any.
 */
export function pullRequestsFor(kind: PullRequestSourceKind, candidates: readonly AgentPullRequest[], repos: readonly string[]): AgentPullRequest[] {
  const rank = RANK[kind];
  const builders = new Set(candidates.filter((each) => each.how === 'own' || each.how === 'pushed').map((each) => `${pullRequestCursorKey(each)} ${each.agent.sessionId}`));
  const order = (each: AgentPullRequest) => (each.ended ? rank.length : 0) + rank.indexOf(each.how);
  const chosen = new Map<string, AgentPullRequest>();
  for (const candidate of candidates) {
    const key = pullRequestCursorKey(candidate);
    if (!rank.includes(candidate.how)) continue;
    if (repos.length > 0 && !repos.includes(candidate.repo.toLowerCase())) continue;
    if (kind === 'prNewPush' && builders.has(`${key} ${candidate.agent.sessionId}`)) continue;
    const kept = chosen.get(key);
    if (kept === undefined || order(candidate) < order(kept)) chosen.set(key, candidate);
  }
  return [...chosen.values()];
}

/** A review's key: who and when, which GitHub never gives two of one pull request's reviews. */
const reviewKey = (review: { login: string; at: string }) => `${review.login}@${review.at}`;

const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a pull request shows a source now: the items it makes, and its cursor after them. */
export interface PullRequestNews {
  cursor: PullRequestCursor;
  /** Each item's fields, oldest first: what the source's field map reads. */
  items: Record<string, unknown>[];
}

/** What a pull request's item says of it and its agent, whatever kind of source made it. */
function about(pullRequest: AgentPullRequest, facts: PullRequestWatchFacts) {
  return {
    repo: pullRequest.repo,
    number: pullRequest.number,
    url: facts.url || pullRequestUrl(pullRequest),
    pullRequest: pullRequest.title ?? '',
    author: facts.author,
    agent: { sessionId: pullRequest.agent.sessionId, name: pullRequest.agent.name, huddle: pullRequest.agent.huddle },
  };
}

/**
 * The items one pull request makes for a source of `kind`, given what it showed last (`cursor`), and the cursor to
 * keep. A source makes items only of an open (or draft) pull request:
 * - `prChangesRequested`, of one the signed-in user (`viewer`) opened: an item per review that requests changes, by a
 *   person who is not the viewer. One the repo's own people did not write gives no body, as a huddle's watch does.
 * - `prNewPush`, of any: an item when its head moves to another commit, with the commits after the one it was at (all
 *   of them, `rewritten`, when that one is no longer in it: a force push), from the last one's author; or none, `cut`,
 *   when they are past the first 100 that gh gives.
 * The first time (no cursor), it only notes what it sees.
 */
function pullRequestNews(
  kind: PullRequestSourceKind,
  cursor: PullRequestCursor | undefined,
  pullRequest: AgentPullRequest,
  facts: PullRequestWatchFacts,
  viewer: string,
  now: number,
): PullRequestNews {
  const live = facts.state === 'open' || facts.state === 'draft';
  if (kind === 'prChangesRequested') {
    const requested = facts.reviews.filter((review) => review.state === 'CHANGES_REQUESTED' && !review.bot && !sameLogin(review.login, viewer));
    const seen = cursor !== undefined && 'reviews' in cursor ? cursor.reviews : undefined;
    const firstSeenAt = cursor !== undefined && 'reviews' in cursor ? (cursor.firstSeenAt ?? 0) : now;
    const next: PullRequestCursor = { reviews: [...new Set([...(seen ?? []), ...requested.map(reviewKey)])], firstSeenAt, seenAt: now };
    if (seen === undefined || !live || !sameLogin(facts.author, viewer)) return { cursor: next, items: [] };
    const items = requested
      .filter((review) => !seen.includes(reviewKey(review)))
      .map((review) => ({
        ...about(pullRequest, facts),
        kind: 'changesRequested',
        title: `${review.login} requested changes on ${pullRequest.repo}#${pullRequest.number}`,
        body: review.trusted ? review.body : '',
        by: review.login,
        trusted: review.trusted,
        at: review.at,
      }));
    return { cursor: next, items };
  }
  const was = cursor !== undefined && 'head' in cursor ? cursor.head : undefined;
  const next: PullRequestCursor = { head: facts.head || (was ?? ''), seenAt: now };
  if (was === undefined || was === '' || facts.head === '' || facts.head === was || !live) return { cursor: next, items: [] };
  // gh gives only the first commits: when its head is not the last of them, the new ones are past what it gives.
  const cut = facts.commits.length >= COMMITS_GIVEN && facts.commits.at(-1)?.oid !== facts.head;
  const from = facts.commits.findIndex((commit) => commit.oid === was);
  // Its old head gone from all its commits is a force push.
  const commits = cut ? [] : from === -1 ? facts.commits : facts.commits.slice(from + 1);
  const count = cut ? `more than ${COMMITS_GIVEN} commits in all` : commits.length === 1 ? '1 commit' : `${commits.length} commits`;
  return {
    cursor: next,
    items: [
      {
        ...about(pullRequest, facts),
        kind: 'newPush',
        title: `New push to ${pullRequest.repo}#${pullRequest.number}: ${count}`,
        body: cut ? 'Its commits are past the first 100 GitHub lists: see the compare link.' : commits.map((commit) => `- ${commit.oid.slice(0, 7)} ${commit.headline}`).join('\n'),
        by: commits.at(-1)?.by ?? '',
        before: was,
        after: facts.head,
        commits,
        rewritten: from === -1 && !cut,
        cut,
        compare: `https://github.com/${pullRequest.repo}/compare/${was}...${facts.head}`,
      },
    ],
  };
}

export interface PullRequestSourceReadOptions {
  /** The board's agents' pull requests now. */
  pullRequests(): readonly AgentPullRequest[];
  /** What a pull request shows: the facts a huddle's watches read, shared. */
  facts(ref: PullRequestRef): Promise<PullRequestWatchFacts>;
  /** Who `gh` is signed in as. */
  viewer(): Promise<string>;
}

/**
 * Reads each pull request a source of `kind` asks about, and puts each item it makes (`take`), its cursor moved past
 * it and saved first (`save`), so a restart makes none twice. A cursor of a pull request no agent has now is kept for
 * a week. One pull request that can't be read doesn't stop the rest: the first failure is thrown once they are read,
 * and a rate limit at once.
 */
export async function readPullRequestSource(
  kind: PullRequestSourceKind,
  repos: readonly string[],
  cursors: Record<string, PullRequestCursor>,
  options: PullRequestSourceReadOptions & { now(): number; save(): void; take(fields: Record<string, unknown>): void; stopped(): boolean },
): Promise<void> {
  const now = options.now();
  for (const [key, cursor] of Object.entries(cursors)) if (now - cursor.seenAt > PULL_REQUEST_CURSOR_KEEP_MS) delete cursors[key];
  const pullRequests = pullRequestsFor(kind, options.pullRequests(), repos);
  if (pullRequests.length === 0) return options.save();
  const viewer = await options.viewer();
  let failed: Error | undefined;
  for (const pullRequest of pullRequests) {
    let facts: PullRequestWatchFacts;
    try {
      facts = await options.facts(pullRequest);
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
      failed ??= error as Error;
      continue;
    }
    const key = pullRequestCursorKey(pullRequest);
    const news = pullRequestNews(kind, cursors[key], pullRequest, facts, viewer, options.now());
    if (news.items.length === 0) {
      cursors[key] = news.cursor;
      continue;
    }
    // Moved past each item before it is put: a restart between two puts makes neither again.
    for (const [at, item] of news.items.entries()) {
      if (options.stopped()) throw new Error('the daemon is stopping');
      cursors[key] = kind === 'prChangesRequested' ? withReviews(news, at) : news.cursor;
      options.save();
      options.take(item);
    }
  }
  options.save();
  if (failed !== undefined) throw failed;
}

/** The changes-requested cursor once the items up to `at` are put: all it saw but the reviews of the items still to put. */
function withReviews(news: PullRequestNews, at: number): PullRequestCursor {
  const pending = new Set(news.items.slice(at + 1).map((item) => `${item.by as string}@${item.at as string}`));
  const cursor = news.cursor as Extract<PullRequestCursor, { reviews: string[] }>;
  return { ...cursor, reviews: cursor.reviews.filter((key) => !pending.has(key)) };
}

/** The flow item that made an agent or last messaged it: its link, and the kind of source it came in by. */
export interface AgentFlowItem {
  link: string | null;
  sourceKind: IntakeSourceKind | undefined;
}

/** What the board knows of an agent's pull requests: as its pull request watcher last read them, and its flow item. */
export interface AgentPullRequestsSeen {
  own(sessionId: string): readonly PullRequest[];
  pushed(sessionId: string): readonly PullRequest[];
  recorded(sessionId: string): readonly PullRequest[];
  flowItem(sessionId: string): AgentFlowItem | undefined;
}

/** The flow item that made agent `sessionId`, or last messaged it, while its flow is there. */
export function agentFlowItem(store: Pick<IntakeStore, 'origin' | 'item' | 'flow'>, sessionId: string): AgentFlowItem | undefined {
  const made = store.origin(sessionId);
  const item = made === null ? undefined : store.item(made.itemId);
  if (made === null || item === undefined) return undefined;
  return { link: item.link, sourceKind: store.flow(made.flowId)?.graph.sources.find((source) => source.id === item.sourceId)?.kind };
}

const ITEM_HOW: Partial<Record<IntakeSourceKind, AgentPullRequest['how']>> = { prChangesRequested: 'fixItem', prNewPush: 'pushItem' };

/**
 * The board's agents' pull requests, for the pull request sources: each open (or draft) one its watcher read, and the
 * one a pull request source's item for it links to.
 */
export function boardPullRequests(agents: readonly { sessionId: string; name: string; huddle: string | null; ended: boolean }[], seen: AgentPullRequestsSeen): AgentPullRequest[] {
  return agents.flatMap((each) => {
    const agent = { sessionId: each.sessionId, name: each.name, huddle: each.huddle };
    const read = (how: AgentPullRequest['how'], pullRequests: readonly PullRequest[]): AgentPullRequest[] =>
      pullRequests.flatMap((pr) => {
        const ref = pr.state === 'open' || pr.state === 'draft' ? pullRequestOfUrl(pr.url) : undefined;
        return ref === undefined ? [] : [{ repo: ref.repo, number: ref.number, how, title: pr.title, agent, ended: each.ended }];
      });
    const item = seen.flowItem(each.sessionId);
    const how = item?.sourceKind === undefined ? undefined : ITEM_HOW[item.sourceKind];
    const linked = how === undefined || item?.link == null ? undefined : pullRequestOfUrl(item.link);
    return [
      ...read('own', seen.own(each.sessionId)),
      ...read('pushed', seen.pushed(each.sessionId)),
      ...read('recorded', seen.recorded(each.sessionId)),
      ...(linked === undefined || how === undefined ? [] : [{ repo: linked.repo, number: linked.number, how, agent, ended: each.ended }]),
    ];
  });
}

/**
 * Whether a flow makes an item of a review that requests changes on pull request `ref`, submitted `at`: one that runs
 * (kept, not paused) with a changes-requested source keeping to its repo, or to none, that has seen the pull request
 * since before the review. A review from before its first sight it only noted, so the huddle's watch tells it.
 */
export function flowWakesFor(
  flows: readonly IntakeFlow[],
  ref: PullRequestRef,
  at: string,
  cursorOf: (flowId: string, sourceId: string, key: string) => PullRequestCursor | undefined,
): boolean {
  const submitted = Date.parse(at);
  return flows.some(
    (flow) =>
      flow.draft === null &&
      !flow.paused &&
      flow.graph.sources.some((source) => {
        if (source.kind !== 'prChangesRequested') return false;
        const repos = pullRequestReposOf(source.config);
        if (typeof repos === 'string' || (repos.length > 0 && !repos.includes(ref.repo.toLowerCase()))) return false;
        const cursor = cursorOf(flow.id, source.id, pullRequestCursorKey(ref));
        return cursor !== undefined && 'reviews' in cursor && (cursor.firstSeenAt ?? 0) <= submitted;
      }),
  );
}
