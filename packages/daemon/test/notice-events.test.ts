import { expect, describe, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import type { AgentUpdatedEvent, DaemonEvent, NoticeEvent, NoticeShowEvent } from '../src/protocol.ts';
import { STUCK_SWEEP_MS } from '../src/stuck-watch.ts';
import { createFakeClock } from './fake-clock.ts';
import { connectTestClient, git, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';
import { webhookSender } from './webhook-sender.ts';

const SIZE = { cols: 100, rows: 30 };

/** An app that draws the banners of a daemon, with only `event` going to them. */
async function appHearing(daemon: Awaited<ReturnType<typeof startTestDaemon>>, event: NoticeEvent) {
  const client = await connectTestClient(daemon);
  const shown: NoticeShowEvent['notification'][] = [];
  client.onEvent((each: DaemonEvent) => void (each.type === 'notice.show' && shown.push(each.notification)));
  const { events } = await client.call('notices.get', { banners: 'by-switch' });
  for (const each of events) await client.call('notices.setEvent', { event: each.event, channels: each.event === event ? ['banners'] : [] });
  return { client, shown };
}

describe('stuck items and merges, on a running daemon', () => {
  it('tells once of a pull request merged from the board, though every read after finds it merged', async () => {
    const github = createFakeGitHub();
    onTestFinished(github.dispose);
    const agentEnv = fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir(), idleNotifyMs: 200 });
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv, gh: github.gh, pullRequestPollMs: 100 });
    const { client, shown } = await appHearing(daemon, 'merged');
    const recorder = recordEvents(client);
    const repo = tempRepo();
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const zone = await client.call('zone.add', { path: repo, x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Fix the login redirect', ...SIZE });
    const headCommit = 'b'.repeat(40);
    const pullRequest = { repo: 'acme/app', number: 41, title: 'Fix the login redirect', headRefName: agent.branch, state: 'OPEN' as const, isDraft: false, statusCheckRollup: [], headRefOid: headCommit };
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest] });
    await recorder.waitFor((each: DaemonEvent): each is AgentUpdatedEvent => each.type === 'agent.updated' && each.agent.pullRequests[0]?.state === 'open');
    expect(shown).toEqual([]);

    await client.call('pullRequest.merge', { repo: 'acme/app', number: 41, headCommit });
    await vi.waitFor(() => expect(shown).toHaveLength(1), { timeout: 10_000 });
    expect(shown[0]).toMatchObject({ sessionId: agent.sessionId, kind: 'merged' });

    const asked = () => github.calls().filter((call) => call.args[0] === 'pr' && call.args.includes(agent.branch)).length;
    const before = asked();
    await expect.poll(asked, { timeout: 10_000 }).toBeGreaterThan(before + 2);
    expect(shown).toHaveLength(1);
  });

  it('tells once of a pull request whose merge took the worktree with it', async () => {
    const github = createFakeGitHub();
    onTestFinished(github.dispose);
    const agentEnv = fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir(), idleNotifyMs: 200 });
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv, gh: github.gh, pullRequestPollMs: 1_000 });
    const { client, shown } = await appHearing(daemon, 'merged');
    const recorder = recordEvents(client);
    const repo = tempRepo();
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const zone = await client.call('zone.add', { path: repo, x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Fix the login redirect', ...SIZE });
    const pullRequest = { repo: 'acme/app', number: 41, title: 'Fix the login redirect', headRefName: agent.branch, isDraft: false, statusCheckRollup: [] };
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...pullRequest, state: 'OPEN' }] });
    await recorder.waitFor((each: DaemonEvent): each is AgentUpdatedEvent => each.type === 'agent.updated' && each.agent.pullRequests[0]?.state === 'open');

    // Just after a read, so the next round finds no worktree to ask in.
    git(repo, 'worktree', 'remove', '--force', agent.worktree);
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...pullRequest, state: 'MERGED' }] });
    await vi.waitFor(() => expect(shown).toHaveLength(1), { timeout: 10_000 });
    expect(shown[0]).toMatchObject({ sessionId: agent.sessionId, kind: 'merged' });
    expect(github.calls().filter((call) => call.args[0] === 'pr' && call.args[1] === 'view')).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(shown).toHaveLength(1);
  });

  it('tells once of an agent the stuck watch finds not moving', async () => {
    const clock = createFakeClock(new Date());
    const agentEnv = fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, repeat: true });
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv, clock });
    const { client, shown } = await appHearing(daemon, 'stuck');
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Work until interrupted', ...SIZE });
    const pass = async (minutes: number) => {
      for (let left = minutes * 60_000; left > 0; left -= STUCK_SWEEP_MS) {
        clock.advance(STUCK_SWEEP_MS);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    // What it prints as it starts is a move, so the clock goes on until the watch has found it still.
    await expect.poll(async () => { await pass(5); return shown.length; }, { timeout: 15_000 }).toBe(1);
    expect(shown[0]).toMatchObject({ sessionId: agent.sessionId, kind: 'stuck', body: 'It stopped moving in the middle of its turn.' });
    await pass(30);
    expect(shown).toHaveLength(1);
  });

  it('tells once of a flow step whose zone is gone, however many items wait at it', async () => {
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir() });
    const { client, shown } = await appHearing(daemon, 'stuck');
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Bugs',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'huddle', config: {} }],
        nodes: [{ id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: { zoneId: zone.id } }],
      },
    });
    await client.call('zone.remove', { id: zone.id });
    const send = await webhookSender(client, flow.id);
    const post = async (title: string) => {
      expect((await send(JSON.stringify({ title }))).status).toBe(202);
    };
    const stuck = async () => (await client.call('intake.items', { flowId: flow.id })).items.filter((item) => item.reason?.includes('is gone')).length;
    await post('API down');
    await vi.waitFor(() => expect(shown).toMatchObject([{ flowId: flow.id, boardId: board.id, body: 'The step “Start a huddle” can’t send its items on.' }]), { timeout: 10_000 });
    await post('Login fails');
    await expect.poll(stuck, { timeout: 10_000 }).toBe(2);
    expect(shown).toHaveLength(1);
  });
});
