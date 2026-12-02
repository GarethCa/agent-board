// New issues on a GitHub repo or a Linear team, for an intake flow's polled sources: what came in after a cursor, oldest
// first, each as the plain fields a flow's rules test. Nothing here keeps the cursor; the caller does.
import { GhError, runGh, type GhOptions } from './gh.ts';
import { isRepoName } from './github.ts';
import { linearRequest, type LinearTrackerOptions } from './linear.ts';
import { listOf, objectOf, parseJson, stringOf, unexpected } from './shape.ts';
import { RateLimitedError } from './tracker.ts';

/** An issue (or pull request) that came in, as plain fields: a stranger's text, read as data. */
export interface NewIssue {
  /** `issue`, or `pullRequest` for a GitHub pull request. */
  kind: 'issue' | 'pullRequest';
  /** The repo (`owner/name`) or team key it is on. */
  scope: string;
  /** `owner/name#12` or `ENG-12`. */
  id: string;
  title: string;
  body: string;
  /** Who opened it, by login or name; empty when the tracker doesn't say. */
  author: string;
  labels: string[];
  state: string;
  url: string;
  createdAt: string;
}

/** A GitHub issue's or pull request's number, for a cursor. */
export type GitHubNewIssue = NewIssue & { number: number };

/** How many new items one read hands back at most, the oldest; the next read carries on from the last of them. */
const TAKE = 500;
/**
 * How many pages one read goes through at most to reach its cursor, newest first: 5,000 items. Past that it hands back
 * what it read and says it fell short, so the oldest are lost and the caller can say so.
 */
const MAX_PAGES = 50;
const PAGE = 100;

// --- GitHub ------------------------------------------------------------------------------------------------------------

const GITHUB = 'GitHub';

export interface GitHubPollOptions extends GhOptions {
  /** Runs `gh`: `runGh` by default; a test passes recorded answers. */
  run?: (args: string[], options: GhOptions) => Promise<string>;
}

const refuseBadRepo = (repo: string) => {
  if (!isRepoName(repo)) throw new GhError('rejected', `${repo} is not a repo (owner/name)`, '');
};

/** gh's rate-limit refusal as a `RateLimitedError`; anything else as it was. */
function rateLimited(error: unknown): unknown {
  if (error instanceof GhError && /rate limit|HTTP 429/i.test(`${error.stderr} ${error.message}`)) {
    return new RateLimitedError("GitHub's API rate limit was reached", null);
  }
  return error;
}

const gh = async (args: string[], options: GitHubPollOptions): Promise<unknown> => {
  const { run = runGh, ...ghOptions } = options;
  try {
    return parseJson(await run(args, ghOptions), GITHUB);
  } catch (error) {
    throw rateLimited(error);
  }
};

// GitHub's own `labels` filter wants every label named, so labels are matched here, any of them.
const issuesPath = (repo: string, page: number, perPage: number) =>
  `repos/${repo}/issues?${new URLSearchParams({ state: 'all', sort: 'created', direction: 'desc', per_page: String(perPage), page: String(page) }).toString()}`;

function toGitHubIssue(repo: string, node: unknown): GitHubNewIssue {
  const issue = objectOf(node, 'an issue', GITHUB);
  const number = issue.number;
  if (typeof number !== 'number') throw unexpected('an issue number', GITHUB);
  const user = issue.user == null ? undefined : objectOf(issue.user, 'an issue author', GITHUB);
  return {
    kind: issue.pull_request == null ? 'issue' : 'pullRequest',
    scope: repo,
    id: `${repo}#${number}`,
    number,
    title: stringOf(issue, 'title', 'an issue title', GITHUB),
    body: typeof issue.body === 'string' ? issue.body : '',
    author: typeof user?.login === 'string' ? user.login : '',
    labels: listOf(issue.labels ?? [], 'an issue labels', GITHUB).map((label) =>
      typeof label === 'string' ? label : stringOf(objectOf(label, 'a label', GITHUB), 'name', 'a label name', GITHUB),
    ),
    state: stringOf(issue, 'state', 'an issue state', GITHUB),
    url: stringOf(issue, 'html_url', 'an issue url', GITHUB),
    createdAt: stringOf(issue, 'created_at', 'an issue time', GITHUB),
  };
}

/** The highest number on `repo` (its issues and pull requests share them), or 0 for none: where a new source starts. */
export async function latestGitHubNumber(repo: string, options: GitHubPollOptions = {}): Promise<number> {
  refuseBadRepo(repo);
  const nodes = listOf(await gh(['api', issuesPath(repo, 1, 1)], options), 'issues', GITHUB);
  return nodes.length === 0 ? 0 : toGitHubIssue(repo, nodes[0]).number;
}

/** What one read of new items hands back. */
interface NewIssues<T extends NewIssue> {
  /** The oldest of them, at most 500, oldest first. */
  issues: T[];
  /** The read went through as many pages as it may without reaching the cursor: older new items were not read. */
  fellShort: boolean;
}

/**
 * `repo`'s issues numbered after `after`, with any of `labels` when it names some, the oldest 500 first; its pull
 * requests too with `pulls`. Reads newest first, a page at a time, down to `after`. `latest` is where the next read
 * starts: past everything read, matched or not, or at the last issue handed back when more are waiting.
 */
export async function newGitHubIssues(
  repo: string,
  filters: { after: number; labels?: readonly string[]; pulls?: boolean },
  options: GitHubPollOptions = {},
): Promise<NewIssues<GitHubNewIssue> & { latest: number }> {
  refuseBadRepo(repo);
  const read: GitHubNewIssue[] = [];
  let fellShort = true;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const nodes = listOf(await gh(['api', issuesPath(repo, page, PAGE)], options), 'issues', GITHUB);
    const issues = nodes.map((node) => toGitHubIssue(repo, node));
    read.push(...issues.filter((issue) => issue.number > filters.after));
    if (nodes.length < PAGE || issues.some((issue) => issue.number <= filters.after)) {
      fellShort = false;
      break;
    }
  }
  const labels = filters.labels ?? [];
  const wanted = (issue: GitHubNewIssue) =>
    (filters.pulls === true || issue.kind === 'issue') && (labels.length === 0 || issue.labels.some((label) => labels.includes(label)));
  const matched = read.filter(wanted).sort((a, b) => a.number - b.number);
  const issues = matched.slice(0, TAKE);
  const latest = matched.length > TAKE ? issues.at(-1)!.number : read.reduce((latest, issue) => Math.max(latest, issue.number), filters.after);
  return { issues, latest, fellShort };
}

// --- Linear ------------------------------------------------------------------------------------------------------------

const LINEAR = 'Linear';

const NEW_ISSUES = `query NewIssues($filter: IssueFilter, $first: Int, $after: String) {
  issues(filter: $filter, first: $first, after: $after, orderBy: createdAt) {
    pageInfo { hasNextPage endCursor }
    nodes { identifier title description url createdAt state { name } team { key } creator { name displayName } labels { nodes { name } } }
  }
}`;

function toLinearIssue(node: unknown): NewIssue {
  const issue = objectOf(node, 'an issue', LINEAR);
  const creator = issue.creator == null ? undefined : objectOf(issue.creator, 'an issue creator', LINEAR);
  const named = (key: string) => (typeof creator?.[key] === 'string' && creator[key] !== '' ? (creator[key] as string) : undefined);
  const labels = issue.labels == null ? [] : listOf(objectOf(issue.labels, 'issue labels', LINEAR).nodes, 'issue labels', LINEAR);
  return {
    kind: 'issue',
    scope: stringOf(objectOf(issue.team, 'an issue team', LINEAR), 'key', 'an issue team', LINEAR),
    id: stringOf(issue, 'identifier', 'an issue identifier', LINEAR),
    title: stringOf(issue, 'title', 'an issue title', LINEAR),
    body: typeof issue.description === 'string' ? issue.description : '',
    author: named('name') ?? named('displayName') ?? '',
    labels: labels.map((label) => stringOf(objectOf(label, 'a label', LINEAR), 'name', 'a label name', LINEAR)),
    state: stringOf(objectOf(issue.state, 'an issue state', LINEAR), 'name', 'an issue state', LINEAR),
    url: stringOf(issue, 'url', 'an issue url', LINEAR),
    createdAt: stringOf(issue, 'createdAt', 'an issue time', LINEAR),
  };
}

/**
 * Team `team`'s issues made at or after `since` (an ISO time), with any of `labels` and in any of `states` when those
 * name some, the oldest 500 first. At, not after: two made in the same millisecond are both found, and the caller
 * drops the ones it has. Reads every page, whichever order Linear gives them in, so the oldest are never cut off.
 */
export async function newLinearIssues(
  team: string,
  filters: { since: string; labels?: readonly string[]; states?: readonly string[] },
  options: LinearTrackerOptions,
): Promise<NewIssues<NewIssue>> {
  const request = linearRequest(options);
  const filter = {
    team: { key: { eq: team } },
    createdAt: { gte: filters.since },
    ...(filters.labels?.length ? { labels: { some: { name: { in: filters.labels } } } } : {}),
    ...(filters.states?.length ? { state: { name: { in: filters.states } } } : {}),
  };
  const found: NewIssue[] = [];
  let after: string | undefined;
  let fellShort = true;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = objectOf(await request<unknown>(NEW_ISSUES, { filter, first: PAGE, ...(after === undefined ? {} : { after }) }), 'issues', LINEAR);
    const issues = objectOf(data.issues, 'issues', LINEAR);
    found.push(...listOf(issues.nodes, 'issues.nodes', LINEAR).map(toLinearIssue));
    const info = objectOf(issues.pageInfo, 'issues.pageInfo', LINEAR);
    if (info.hasNextPage !== true || typeof info.endCursor !== 'string') {
      fellShort = false;
      break;
    }
    after = info.endCursor;
  }
  return { issues: found.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(0, TAKE), fellShort };
}
