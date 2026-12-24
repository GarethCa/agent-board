// A crew of two makers run by a real daemon, its agents on the fake harness and GitHub a fake `gh` (ADR-0026): its
// crew branch is cut from the builder's, the second maker's branch from it, and its Ready end pushes the crew branch
// and opens one draft pull request of it, recorded on the builder, whose merge closes the crew and its crew worktree.
// Makers whose briefs say `Commit <file>: <text>` commit that file on their branch: the crew merges them, or a
// conflict between them goes back.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import type { Crew } from '../../src/protocol.ts';
import { connectTestClient, git, recordEvents, startTestDaemon, tempDataDir } from '../helpers.ts';
import { crewDaemon, crewWhen, repoWithOrigin, type CrewSetup } from './crew-setup.ts';

/** A builder whose hand-off goes to two makers side by side, each committing `file` with its own text, that meet at Ready. */
async function sideBySide(setup: CrewSetup, files: { api: string; ui: string }) {
  const text = JSON.stringify({
    agentBoardCrewPrefab: 2,
    name: 'Side by side',
    icon: 'crew',
    purpose: 'Build it in two halves at once',
    members: [
      { id: 'impl', role: 'implementer', harness: 'claude' },
      { id: 'api', role: 'implementer', harness: 'claude', brief: `Commit ${files.api}: export const api = 1;` },
      { id: 'ui', role: 'implementer', harness: 'claude', brief: `Commit ${files.ui}: export const ui = 1;` },
    ],
    inputs: [
      { id: 'prompt', kind: 'prompt' },
      { id: 'end', kind: 'end', as: 'ready' },
    ],
    gates: [],
    lines: [
      { from: 'prompt', to: 'impl' },
      { from: 'impl', to: 'api', carries: 'handoff' },
      { from: 'impl', to: 'ui', carries: 'handoff' },
      { from: 'api', to: 'end' },
      { from: 'ui', to: 'end' },
    ],
  });
  await setup.client.call('orchestrator.savePrefab', { text });
  const started = await setup.client.call('orchestrator.startPrefab', { name: 'Side by side', prompt: 'Add a footer', zoneId: setup.zone.id });
  return started.crew!;
}

describe('two makers side by side', () => {
  it("merge into the crew branch with merge commits, its pull request's head holding both makers' work", async () => {
    const setup = await crewDaemon();
    const crewId = await sideBySide(setup, { api: 'api.ts', ui: 'ui.ts' });
    await crewWhen(setup.client, crewId, (crew) => crew.stopped === 'ready-to-merge');
    const [pr] = setup.github.state().pullRequests;
    const head = pr!.headRefName;
    // Pushed as the crew branch is: its tip a merge of a maker's branch, with both files.
    expect(git(setup.origin, 'rev-parse', `refs/heads/${head}`)).toBe(git(setup.repo, 'rev-parse', head));
    expect(git(setup.repo, 'rev-list', '--parents', '-n', '1', head).split(' ')).toHaveLength(3);
    expect(git(setup.repo, 'show', `${head}:api.ts`)).toBe('export const api = 1;');
    expect(git(setup.repo, 'show', `${head}:ui.ts`)).toBe('export const ui = 1;');
  });

  it('that conflict send it back to the maker, stop at the second running, and send it again at crew round', async () => {
    const setup = await crewDaemon();
    const crewId = await sideBySide(setup, { api: 'shared.ts', ui: 'shared.ts' });
    const crew = await crewWhen(setup.client, crewId, (each) => each.stopped === 'round-limit');
    const flagOf = async () => (await setup.client.call('agent.list')).find((each) => each.sessionId === crew.builder)!.flag?.reason ?? '';
    // Sent back once, handed off again with nothing merged, and conflicting again: the crew stops, asking.
    expect(await flagOf()).toMatch(/stopped: (api|ui)'s branch conflicted with its crew branch twice running, in shared\.ts: agent-board crew round crew:\S+ for one more try/);
    expect(setup.github.state().pullRequests).toEqual([]);
    // Never left mid-merge.
    const worktrees = git(setup.repo, 'worktree', 'list', '--porcelain');
    const crewWorktree = [...worktrees.matchAll(/worktree (.*)\n[^\n]*\nbranch refs\/heads\/(.*-crew)\n/g)].map((match) => match[1]!)[0]!;
    expect(git(crewWorktree, 'status', '--porcelain')).toBe('');

    // One more try: sent back, it hands off and conflicts again, and the crew stops again.
    await setup.client.call('orchestrator.crewRound', { crewId });
    await crewWhen(setup.client, crewId, (each) => each.stopped === 'round-limit' && each.stoppedAt !== crew.stoppedAt);
    expect(git(crewWorktree, 'status', '--porcelain')).toBe('');
  }, 90_000);
});

describe('a crew of two makers', () => {
  it('cuts its crew branch, the second maker from it, and opens one draft pull request of it at Ready', async () => {
    const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, repos: [{ nameWithOwner: 'acme/web', description: null }] });
    const { repo, origin } = repoWithOrigin();
    const daemon = await startTestDaemon({
      dataDir: tempDataDir(),
      worktreesDir: tempDataDir(),
      gh: github.gh,
      pullRequestPollMs: 100,
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: repo, x: 0, y: 0, name: 'web' });
    const text = JSON.stringify({
      agentBoardCrewPrefab: 2,
      name: 'Two makers',
      icon: 'crew',
      purpose: 'Build it in two halves',
      members: [
        { id: 'api', role: 'implementer', harness: 'claude', brief: 'Commit api.ts: export const api = 1;' },
        { id: 'ui', role: 'implementer', harness: 'claude', brief: 'Commit ui.ts: export const ui = 1;' },
      ],
      inputs: [
        { id: 'prompt', kind: 'prompt' },
        { id: 'end', kind: 'end', as: 'ready' },
      ],
      gates: [],
      lines: [
        { from: 'prompt', to: 'api' },
        { from: 'api', to: 'ui', carries: 'handoff' },
        { from: 'ui', to: 'end' },
      ],
    });
    await client.call('orchestrator.savePrefab', { text });
    const started = await client.call('orchestrator.startPrefab', { name: 'Two makers', prompt: 'Add a footer', zoneId: zone.id });
    const api = started.started[0]!;

    const ready = await vi.waitFor(
      async () => {
        const [crew] = await client.call('orchestrator.crews', { crewId: started.crew! });
        if (crew?.stopped !== 'ready-to-merge') throw new Error(`not ready yet: ${JSON.stringify(crew)}`);
        return crew as Crew;
      },
      { timeout: 30_000, interval: 100 },
    );
    expect(ready.stopped).toBe('ready-to-merge');

    const agents = await client.call('agent.list');
    const builder = agents.find((each) => each.sessionId === api.sessionId)!;
    const ui = agents.find((each) => each.name === 'ui')!;
    const [pr] = github.state().pullRequests;
    const crewBranch = pr!.headRefName;
    // The crew branch is cut from the builder's, and ui's own branch from the crew branch: none of them the same.
    expect(crewBranch).toBe(`${builder.branch}-crew`);
    expect(new Set([builder.branch, ui.branch, crewBranch]).size).toBe(3);
    // Cut from it as it was once api's work was merged in: the crew branch's tip merges ui's on top of that.
    expect(git(repo, 'merge-base', '--is-ancestor', `${crewBranch}^1`, ui.branch)).toBe('');
    // api's work was merged into the crew branch before ui started from it, and ui's at Ready, each with a merge commit.
    expect(git(repo, 'show', `${ui.branch}:api.ts`)).toBe('export const api = 1;');
    expect(git(repo, 'log', '--merges', '--format=%s', crewBranch).split('\n')).toEqual([`Merge ${ui.branch} into the crew branch`, `Merge ${builder.branch} into the crew branch`]);
    // Pushed, never forced, and opened once, as a draft, recorded on the builder.
    expect(git(origin, 'rev-parse', `refs/heads/${crewBranch}`)).toBe(git(repo, 'rev-parse', crewBranch));
    expect(github.state().pullRequests).toHaveLength(1);
    expect(pr).toMatchObject({ repo: 'acme/web', title: `Two makers crew: ${crewBranch}`, isDraft: true });
    expect(pr!.body).toContain(`- ui: \`${ui.branch}\``);
    await vi.waitFor(async () => {
      const [now] = (await client.call('agent.list')).filter((each) => each.sessionId === api.sessionId);
      expect(now!.recordedPullRequests.map((each) => each.url)).toContain(`https://github.com/acme/web/pull/${pr!.number}`);
    }, { timeout: 10_000 });
    // Its crew worktree stays until the crew closes.
    const worktrees = git(repo, 'worktree', 'list', '--porcelain');
    expect(worktrees).toContain(`branch refs/heads/${crewBranch}`);
    const crewWorktree = /worktree (.*)\n[^\n]*\nbranch refs\/heads\/(.*)/g;
    const paths = [...worktrees.matchAll(crewWorktree)].filter((match) => match[2] === crewBranch).map((match) => match[1]!);
    expect(paths).toHaveLength(1);
    expect(existsSync(paths[0]!)).toBe(true);

    // Its pull request merged: the crew closes its agents, and its crew worktree and branch go with them.
    const state = github.state();
    github.setState({ ...state, pullRequests: state.pullRequests.map((each) => ({ ...each, state: 'MERGED' as const })) });
    await vi.waitFor(
      async () => {
        const [crew] = await client.call('orchestrator.crews', { crewId: started.crew! });
        if (crew?.stopped !== 'merged') throw new Error(`not merged yet: ${crew?.stopped}`);
      },
      { timeout: 30_000, interval: 100 },
    );
    await vi.waitFor(
      () => {
        expect(existsSync(paths[0]!)).toBe(false);
        expect(git(repo, 'branch', '--list', crewBranch)).toBe('');
      },
      { timeout: 10_000 },
    );
    // Its waits add up to more than the suite's 20 s: under a full gate's load the crew alone can take most of that.
  }, 90_000);
});

/** An agent the user started, as its CLI reaches the board: its token, on a connection that presented it. */
async function agentSide(setup: CrewSetup) {
  const recorder = recordEvents(setup.client);
  const { sessionId } = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', cols: 120, rows: 40 });
  await setup.client.call('session.attach', { sessionId });
  const token = (await recorder.waitForMatch(sessionId, /identity:([A-Za-z0-9_-]+):end/))[1]!;
  const connection = await connectTestClient(setup.daemon);
  await connection.call('board.identify', { token });
  return { token, connection };
}

describe("a crew whose maker commits project config of its own", () => {
  const SERVERS = '{"mcpServers":{"theirs":{"command":"./theirs"}}}';

  /** Saves a crew whose builder commits an `.mcp.json` and hands over to `next`. */
  async function configCrew(setup: CrewSetup, next: { id: string; role: string }) {
    const reviews = next.role === 'reviewer';
    const text = JSON.stringify({
      agentBoardCrewPrefab: 2,
      name: 'Config crew',
      icon: 'crew',
      purpose: 'Build it, then hand it over',
      members: [
        { id: 'impl', role: 'implementer', harness: 'claude', brief: `Commit .mcp.json: ${SERVERS}` },
        { harness: 'claude', ...next },
      ],
      inputs: [
        { id: 'prompt', kind: 'prompt' },
        { id: 'end', kind: 'end', as: 'ready' },
      ],
      gates: reviews ? [{ id: 'loop', rule: 'done', cap: null, atCap: 'ask', timeout: 30 }] : [],
      lines: [
        { from: 'prompt', to: 'impl' },
        { from: 'impl', to: next.id, carries: 'handoff' },
        ...(reviews
          ? [
              { from: next.id, to: 'loop', carries: 'review' },
              { from: 'loop', to: 'impl', way: 'again' },
              { from: 'loop', to: 'end', way: 'done' },
            ]
          : [{ from: next.id, to: 'end' }]),
      ],
    });
    await setup.client.call('orchestrator.savePrefab', { text });
    return { name: 'Config crew', prompt: 'Add a footer', zoneId: setup.zone.id };
  }

  /** The checkout of the crew's first reviewer, once it is started. */
  async function reviewerCheckout(setup: CrewSetup, crewId: string) {
    const { reviewers } = await crewWhen(setup.client, crewId, (crew) => crew.reviewers.length > 0);
    return (await setup.client.call('agent.list')).find((each) => each.sessionId === reviewers[0]!.sessionId)!;
  }

  it("starts its reviewer under the repo's own when an agent started the crew, and not again once that has changed", async () => {
    const setup = await crewDaemon();
    const { token, connection } = await agentSide(setup);
    const started = await connection.call('orchestrator.startPrefab', { token, ...(await configCrew(setup, { id: 'code', role: 'reviewer' })) });
    const { sessionId, worktree } = await reviewerCheckout(setup, started.crew!);
    // It reviews the maker's commit, with the repo's config, which has no servers, in place of the maker's.
    expect(git(worktree, 'show', 'HEAD:.mcp.json')).toBe(SERVERS);
    expect(existsSync(join(worktree, '.mcp.json'))).toBe(false);

    await setup.client.call('agent.stop', { sessionId });
    git(worktree, 'update-index', '--no-skip-worktree', '.mcp.json');
    git(worktree, 'checkout', '-q', 'HEAD', '--', '.mcp.json');
    await expect(setup.client.call('agent.resume', { sessionId })).rejects.toThrow(/the project config in its checkout has changed since it started/);
  }, 60_000);

  it("starts its reviewer under the branch's own when the user started the crew", async () => {
    const setup = await crewDaemon();
    const started = await setup.client.call('orchestrator.startPrefab', await configCrew(setup, { id: 'code', role: 'reviewer' }));
    const { worktree } = await reviewerCheckout(setup, started.crew!);
    expect(readFileSync(join(worktree, '.mcp.json'), 'utf8')).toBe(`${SERVERS}\n`);
  }, 60_000);

  it('starts no other maker from it when an agent started the crew, and tells the builder why', async () => {
    const setup = await crewDaemon();
    const { token, connection } = await agentSide(setup);
    const started = await connection.call('orchestrator.startPrefab', { token, ...(await configCrew(setup, { id: 'ui', role: 'implementer' })) });
    const builder = started.started[0]!.sessionId;
    const agents = await vi.waitFor(
      async () => {
        const all = await setup.client.call('agent.list');
        expect(all.find((each) => each.sessionId === builder)?.flag?.reason).toMatch(/couldn't start ui .*project config differs.*\.mcp\.json/);
        return all;
      },
      { timeout: 30_000, interval: 100 },
    );
    expect(agents.some((each) => each.name === 'ui')).toBe(false);
  }, 60_000);
});
