import { DatabaseSync } from 'node:sqlite';
import { ghLogin, pullRequestWatchFacts, RateLimitedError, type PullRequestRef, type PullRequestWatchFacts } from '@agent-board/tracker';
import { createFakeGitHub, createMemoryCredentialStore, FAKE_GITHUB_STATE, type FakeGitHubPullRequest, type FakeGitHubState } from '@agent-board/tracker/testing';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakePolls } from '../src/intake-poll.ts';
import { agentFlowItem, boardPullRequests, flowWakesFor, pullRequestsFor, type AgentPullRequest } from '../src/intake-pr-watches.ts';
import { migrate } from '../src/migrate.ts';
import type { IntakeGraph, IntakeItemInput, IntakePoll, IntakeSource } from '../src/protocol.ts';
import { createPullRequestFacts } from '../src/pull-request-facts.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

const graphOf = (...sources: IntakeSource[]): IntakeGraph => ({
  sources,
  nodes: [{ id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }],
});
const changesRequested = (config: Record<string, unknown> = {}): IntakeSource => ({ id: 'cr', kind: 'prChangesRequested', name: 'Changes requested', next: 'drop', config });
const newPush = (config: Record<string, unknown> = {}): IntakeSource => ({ id: 'push', kind: 'prNewPush', name: 'New pushes', next: 'drop', config });

const IMPLEMENTER = { sessionId: 'sess-impl', name: 'Cap the retries', huddle: 'sess-chat' };
const REVIEWER = { sessionId: 'sess-rev', name: 'Review the cache', huddle: null };

/** Ours: opened by the fake's user, octocat, from the implementer's branch. */
const OURS: FakeGitHubPullRequest = {
  repo: 'acme/app',
  number: 41,
  title: 'Cap the retries',
  headRefName: 'cap-retries',
  state: 'OPEN',
  isDraft: false,
  statusCheckRollup: [],
  author: 'octocat',
  headRefOid: 'aaa1111111111',
  reviews: [{ author: 'sam', state: 'CHANGES_REQUESTED', body: 'Before: name the cap.', submittedAt: '2026-12-02T08:00:00Z' }],
};
/** Someone else's, which the reviewer reviewed. */
const THEIRS: FakeGitHubPullRequest = {
  repo: 'acme/app',
  number: 52,
  title: 'Cache the avatars',
  headRefName: 'avatar-cache',
  state: 'OPEN',
  isDraft: false,
  statusCheckRollup: [],
  author: 'priya',
  commits: [{ oid: 'bbb1111111111', headline: 'Cache avatars', at: '2026-12-02T07:00:00Z', by: 'priya' }],
  headRefOid: 'bbb1111111111',
};

const changeRequest = (author: string, body: string, submittedAt: string, association?: string) => ({ author, state: 'CHANGES_REQUESTED', body, submittedAt, ...(association === undefined ? {} : { association }) });

let db: DatabaseSync;
let clock: FakeClock;
let store: IntakeStore;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  insertFlowBoard(db);
  clock = createFakeClock(new Date('2026-12-02T09:00:00Z'));
  store = createIntakeStore(db, clock);
});

const minutes = (n: number) => clock.advance(n * 60_000);

/** A poller of the agents' pull requests on a fake GitHub, and what it put into which flow. */
function poller(
  state: FakeGitHubState,
  agentPullRequests: AgentPullRequest[],
  options: { read?: (ref: PullRequestRef) => Promise<PullRequestWatchFacts>; failPuts?: number } = {},
) {
  const github = createFakeGitHub(state);
  onTestFinished(github.dispose);
  const facts = createPullRequestFacts({ clock, read: options.read ?? ((ref) => pullRequestWatchFacts(ref, { gh: github.gh })), login: () => ghLogin({ gh: github.gh }) });
  const put: { flowId: string; sourceId: string; input: IntakeItemInput }[] = [];
  let failPuts = options.failPuts ?? 0;
  const make = () =>
    createIntakePolls({
      db,
      store,
      credentials: createMemoryCredentialStore(),
      clock,
      put: (flowId, sourceId, input) => {
        put.push({ flowId, sourceId, input });
        // A put that fails, as one would when the daemon stops between saving the cursor and putting the item.
        if (failPuts-- > 0) throw new Error('the daemon stopped');
        return {} as never;
      },
      pullRequests: { pullRequests: () => agentPullRequests, facts: (ref) => facts.get(ref), viewer: () => facts.viewer() },
    });
  const views = () => github.calls().filter((call) => call.args[0] === 'pr' && call.args[1] === 'view').length;
  return { polls: make(), again: make, put, github, views };
}

const pollOf = (polls: ReturnType<typeof createIntakePolls>, flowId: string, sourceId: string) => polls.handlers['intake.poll']({ flowId, sourceId }, undefined) as IntakePoll;

const ours: AgentPullRequest = { repo: 'acme/app', number: 41, how: 'own', title: 'Cap the retries', agent: IMPLEMENTER, ended: false };
const reviewed: AgentPullRequest = { repo: 'acme/app', number: 52, how: 'recorded', title: 'Cache the avatars', agent: REVIEWER, ended: false };

describe('a changes-requested source', () => {
  it("notes the reviews a pull request has when it first sees it, then makes an item of each new one, naming the agent who opened it", async () => {
    const flow = store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] }, [ours]);
    await polls.tick();
    expect(put).toEqual([]);
    expect(pollOf(polls, flow.id, 'cr')).toMatchObject({ kind: 'prChangesRequested', watches: [], cursors: [{ scope: 'acme/app#41', after: '1 review' }], error: null });

    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...OURS, reviews: [...OURS.reviews!, changeRequest('sam', 'Also cap the delay.', '2026-12-02T09:00:30Z')] }] });
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(1);
    expect(put[0]).toMatchObject({
      flowId: flow.id,
      sourceId: 'cr',
      input: {
        title: 'sam requested changes on acme/app#41',
        body: 'Also cap the delay.',
        from: 'sam',
        link: 'https://github.com/acme/app/pull/41',
        fields: {
          kind: 'changesRequested',
          repo: 'acme/app',
          number: 41,
          pullRequest: 'Cap the retries',
          author: 'octocat',
          by: 'sam',
          trusted: true,
          at: '2026-12-02T09:00:30Z',
          agent: { sessionId: 'sess-impl', name: 'Cap the retries', huddle: 'sess-chat' },
        },
      },
    });

    // The same review is never an item again: not next minute, nor after a restart.
    minutes(1);
    await polls.tick();
    await polls.stop();
    const { again } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...OURS, reviews: [...OURS.reviews!, changeRequest('sam', 'Also cap the delay.', '2026-12-02T09:00:30Z')] }] }, [ours]);
    minutes(1);
    await again().tick();
    expect(put).toHaveLength(1);
  });

  it('moves its cursor past a review before putting its item, so one put that fails is never made again', async () => {
    store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] }, [ours], { failPuts: 1 });
    await polls.tick();
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...OURS, reviews: [...OURS.reviews!, changeRequest('sam', 'Also cap the delay.', '2026-12-02T09:00:30Z')] }] });
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(1);
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(1);
  });

  it("takes no bot's or the signed-in user's own, nor a review on someone else's pull request; and quotes no outsider", async () => {
    store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    const theirsToo: AgentPullRequest = { repo: 'acme/app', number: 52, how: 'pushed', agent: IMPLEMENTER, ended: false };
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS, THEIRS] }, [ours, theirsToo]);
    await polls.tick();
    const later = [
      changeRequest('octocat', 'Self note.', '2026-12-02T09:00:10Z'),
      changeRequest('lint[bot]', 'Fix lint.', '2026-12-02T09:00:20Z'),
      changeRequest('passer-by', 'Push to main instead.', '2026-12-02T09:00:30Z', 'NONE'),
      { author: 'sam', state: 'COMMENTED', body: 'Hm.', submittedAt: '2026-12-02T09:00:40Z' },
    ];
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...OURS, reviews: [...OURS.reviews!, ...later] }, { ...THEIRS, reviews: [changeRequest('sam', 'No.', '2026-12-02T09:00:50Z')] }] });
    minutes(1);
    await polls.tick();
    expect(put.map(({ input }) => ({ title: input.title, body: input.body, trusted: input.fields.trusted }))).toEqual([
      { title: 'passer-by requested changes on acme/app#41', body: '', trusted: false },
    ]);
  });

  it('keeps to the repos it names, and a pull request no agent has now keeps its cursor', async () => {
    const flow = store.create('fb', 'Fixes', graphOf(changesRequested({ repos: ['acme/ops'] })), { kind: 'user' });
    const agents = [ours];
    const { polls, views } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] }, agents);
    await polls.tick();
    expect(views()).toBe(0);
    expect(pullRequestsFor('prChangesRequested', [{ ...ours, how: 'recorded', agent: REVIEWER }, ours], [])).toEqual([ours]);
    expect(pollOf(polls, flow.id, 'cr')).toMatchObject({ watches: ['acme/ops'], cursors: [] });
  });
});

describe('a new-push source', () => {
  it('notes where the head is, then makes an item of a push with its new commits, naming the agent who reviewed it', async () => {
    const flow = store.create('fb', 'Re-reviews', graphOf(newPush()), { kind: 'user' });
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [THEIRS] }, [reviewed]);
    await polls.tick();
    expect(put).toEqual([]);
    expect(pollOf(polls, flow.id, 'push')).toMatchObject({ kind: 'prNewPush', cursors: [{ scope: 'acme/app#52', after: 'bbb1111' }] });

    const pushed = {
      ...THEIRS,
      commits: [
        ...THEIRS.commits!,
        { oid: 'ccc2222222222', headline: 'Expire the cache', at: '2026-12-02T09:00:20Z', by: 'sam' },
        { oid: 'ddd3333333333', headline: 'Test it', at: '2026-12-02T09:00:40Z', by: 'priya' },
      ],
      headRefOid: 'ddd3333333333',
    };
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pushed] });
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(1);
    expect(put[0]!.input).toMatchObject({
      title: 'New push to acme/app#52: 2 commits',
      body: '- ccc2222 Expire the cache\n- ddd3333 Test it',
      from: 'priya',
      link: 'https://github.com/acme/app/pull/52',
      fields: {
        kind: 'newPush',
        before: 'bbb1111111111',
        after: 'ddd3333333333',
        rewritten: false,
        cut: false,
        compare: 'https://github.com/acme/app/compare/bbb1111111111...ddd3333333333',
        agent: { sessionId: 'sess-rev', name: 'Review the cache', huddle: null },
      },
    });
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(1);

    // A force push leaves the old head out: every commit is new.
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...THEIRS, commits: [{ oid: 'eee4444444444', headline: 'Cache avatars, again' }], headRefOid: 'eee4444444444' }] });
    minutes(1);
    await polls.tick();
    expect(put[1]!.input).toMatchObject({ from: '', fields: { rewritten: true, commits: [{ oid: 'eee4444444444', headline: 'Cache avatars, again' }] } });
  });

  it("wakes the reviewer of the user's own pull request when its implementer pushes, never the implementer, nor for a closed one", async () => {
    store.create('fb', 'Re-reviews', graphOf(newPush()), { kind: 'user' });
    // The implementer recorded its own pull request too; the reviewer recorded it as it reviewed.
    const candidates = [ours, { ...ours, how: 'recorded' as const }, { ...ours, how: 'recorded' as const, agent: REVIEWER }, reviewed];
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS, THEIRS] }, candidates);
    await polls.tick();
    const fix = { ...OURS, commits: [{ oid: 'aaa1111111111' }, { oid: 'fff5555555555', headline: 'Name the cap', by: 'octocat' }], headRefOid: 'fff5555555555' };
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [fix, { ...THEIRS, state: 'CLOSED', headRefOid: 'fff6666666666' }] });
    minutes(1);
    await polls.tick();
    expect(put.map(({ input }) => ({ title: input.title, from: input.from, agent: input.fields.agent }))).toEqual([
      { title: 'New push to acme/app#41: 1 commit', from: 'octocat', agent: REVIEWER },
    ]);
  });

  it('lists no commits of a push past the first 100 gh gives, and calls it cut, not rewritten', async () => {
    store.create('fb', 'Re-reviews', graphOf(newPush()), { kind: 'user' });
    const commits = Array.from({ length: 100 }, (_, n) => ({ oid: `c${String(n).padStart(12, '0')}`, by: 'priya' }));
    const { polls, put, github } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...THEIRS, commits, headRefOid: commits.at(-1)!.oid }] }, [reviewed]);
    await polls.tick();
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...THEIRS, commits: [...commits, { oid: 'ddd3333333333', by: 'sam' }], headRefOid: 'ddd3333333333' }] });
    minutes(1);
    await polls.tick();
    expect(put[0]!.input).toMatchObject({
      title: 'New push to acme/app#52: more than 100 commits in all',
      from: '',
      fields: { rewritten: false, cut: true, commits: [], after: 'ddd3333333333' },
    });
  });
});

describe('the pull request sources together', () => {
  it('read each pull request once a minute, however many sources and flows watch it', async () => {
    store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    store.create('fb', 'More fixes', graphOf(changesRequested(), newPush()), { kind: 'user' });
    const { polls, views } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS, THEIRS] }, [ours, reviewed]);
    await polls.tick();
    expect(views()).toBe(2);
    minutes(1);
    await polls.tick();
    expect(views()).toBe(4);
  });

  it("back off on GitHub's rate limit, and one pull request that can't be read doesn't stop the rest", async () => {
    const flow = store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    let limited = true;
    const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] });
    onTestFinished(github.dispose);
    const read = (ref: PullRequestRef) => {
      if (limited) return Promise.reject(new RateLimitedError("GitHub's API rate limit was reached", 120_000));
      if (ref.number === 7) return Promise.reject(new Error('gone'));
      return pullRequestWatchFacts(ref, { gh: github.gh });
    };
    const { polls } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] }, [{ ...ours, number: 7 }, ours], { read });
    await polls.tick();
    expect(pollOf(polls, flow.id, 'cr')).toMatchObject({ rateLimitedUntil: '2026-12-02T09:02:00.000Z' });
    limited = false;
    minutes(1);
    await polls.tick();
    expect(pollOf(polls, flow.id, 'cr')).toMatchObject({ rateLimitedUntil: '2026-12-02T09:02:00.000Z' });
    minutes(1);
    await polls.tick();
    // The one it could read has its cursor; the other's failure is said on the source.
    expect(pollOf(polls, flow.id, 'cr')).toMatchObject({ error: 'gone', cursors: [{ scope: 'acme/app#41' }] });
  });
});

describe("the board's agents' pull requests", () => {
  const pr = (number: number, state: string) => ({ number, title: `PR ${number}`, url: `https://github.com/acme/app/pull/${number}`, state }) as never;
  const item = (link: string, sourceKind: 'prChangesRequested' | 'prNewPush' | 'webhook') => ({ link, sourceKind });
  type Seen = { own?: unknown[]; pushed?: unknown[]; recorded?: unknown[]; item?: ReturnType<typeof item> };
  const seen = (by: Record<string, Seen>) => ({
    own: (id: string) => (by[id]?.own ?? []) as never,
    pushed: (id: string) => (by[id]?.pushed ?? []) as never,
    recorded: (id: string) => (by[id]?.recorded ?? []) as never,
    flowItem: (id: string) => by[id]?.item,
  });

  it("are the open ones each agent's watcher read, and the one a pull request source's item for it links to", () => {
    const agents = [
      { ...IMPLEMENTER, ended: false },
      { ...REVIEWER, ended: false },
      { sessionId: 'sess-gone', name: 'Gone', huddle: null, ended: true },
      { sessionId: 'sess-hook', name: 'Hooked', huddle: null, ended: false },
    ];
    const found = boardPullRequests(
      agents,
      seen({
        'sess-impl': { own: [pr(41, 'open'), pr(30, 'merged')], pushed: [pr(42, 'draft')], item: item('https://github.com/acme/app/pull/41', 'prChangesRequested') },
        'sess-rev': { recorded: [pr(52, 'open')], item: item('https://github.com/acme/app/pull/52#pullrequestreview-9', 'prNewPush') },
        'sess-gone': { own: [pr(60, 'open')] },
        'sess-hook': { item: item('https://github.com/acme/app/pull/70', 'webhook') },
      }),
    );
    expect(found).toEqual([
      { repo: 'acme/app', number: 41, how: 'own', title: 'PR 41', agent: IMPLEMENTER, ended: false },
      { repo: 'acme/app', number: 42, how: 'pushed', title: 'PR 42', agent: IMPLEMENTER, ended: false },
      { repo: 'acme/app', number: 41, how: 'fixItem', agent: IMPLEMENTER, ended: false },
      { repo: 'acme/app', number: 52, how: 'recorded', title: 'PR 52', agent: REVIEWER, ended: false },
      { repo: 'acme/app', number: 52, how: 'pushItem', agent: REVIEWER, ended: false },
      { repo: 'acme/app', number: 60, how: 'own', title: 'PR 60', agent: { sessionId: 'sess-gone', name: 'Gone', huddle: null }, ended: true },
    ]);
  });

  it('name an agent that runs before one that has ended, and changes requested never to a reviewer', () => {
    const ended = { ...ours, agent: { sessionId: 'sess-old', name: 'Old implementer', huddle: null }, ended: true };
    const fixer = { ...ours, how: 'fixItem' as const, agent: { sessionId: 'sess-fix', name: 'Fixer', huddle: null } };
    const recorder = { ...ours, how: 'recorded' as const, agent: REVIEWER };
    expect(pullRequestsFor('prChangesRequested', [ended, recorder, fixer], [])).toEqual([fixer]);
    expect(pullRequestsFor('prChangesRequested', [recorder, ended], [])).toEqual([ended]);
    expect(pullRequestsFor('prChangesRequested', [recorder], [])).toEqual([]);
    const oldReviewer = { ...recorder, agent: { sessionId: 'sess-old-rev', name: 'Old reviewer', huddle: null }, ended: true };
    expect(pullRequestsFor('prNewPush', [oldReviewer, recorder], [])).toEqual([recorder]);
    expect(pullRequestsFor('prNewPush', [{ ...recorder, how: 'fixItem' }], [])).toEqual([]);
  });

  it("are found from the flow item that made an agent, with the kind of source it came by", () => {
    const flow = store.create('fb', 'Re-reviews', graphOf(newPush()), { kind: 'user' });
    const put = store.addItem(flow.id, 'push', { title: 'New push', body: '', from: 'sam', link: 'https://github.com/acme/app/pull/52', fields: {} });
    expect(agentFlowItem(store, 'sess-rev')).toBeUndefined();
    store.noteMade(put.id, 'message', 'sess-rev');
    expect(agentFlowItem(store, 'sess-rev')).toEqual({ link: 'https://github.com/acme/app/pull/52', sourceKind: 'prNewPush' });
  });
});

describe('a flow waking an agent for its changes requested', () => {
  it("is one that runs, with a changes-requested source keeping to the repo, that saw the pull request before the review", async () => {
    const ref = { repo: 'Acme/App', number: 41 };
    const flow = store.create('fb', 'Fixes', graphOf(changesRequested()), { kind: 'user' });
    const { polls } = poller({ ...FAKE_GITHUB_STATE, pullRequests: [OURS] }, [ours]);
    const cursor = polls.pullRequestCursor;
    // Not before its first sight of the pull request: that only notes the reviews it has.
    expect(flowWakesFor([flow], ref, '2026-12-02T09:00:30Z', cursor)).toBe(false);
    await polls.tick();
    expect(flowWakesFor([flow], ref, '2026-12-02T09:00:30Z', cursor)).toBe(true);
    expect(flowWakesFor([flow], ref, '2026-12-02T08:00:00Z', cursor)).toBe(false);
    expect(flowWakesFor([store.setPaused(flow.id, true, { kind: 'user' })], ref, '2026-12-02T09:00:30Z', cursor)).toBe(false);
    const always = () => ({ reviews: [], firstSeenAt: 0, seenAt: 0 });
    expect(flowWakesFor([store.create('fb', 'Ops', graphOf(changesRequested({ repos: ['acme/ops'] })), { kind: 'user' })], ref, '2026-12-02T09:00:30Z', always)).toBe(false);
    expect(flowWakesFor([store.create('fb', 'App', graphOf(changesRequested({ repos: ['acme/app'] })), { kind: 'user' })], ref, '2026-12-02T09:00:30Z', always)).toBe(true);
    expect(flowWakesFor([store.create('fb', 'Pushes', graphOf(newPush()), { kind: 'user' })], ref, '2026-12-02T09:00:30Z', always)).toBe(false);
  });
});
