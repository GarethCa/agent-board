// Event subscriptions through a real daemon: an agent subscribes from its own session, and its events come to it
// through its outbox, at its prompt or waking it.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { RPC_ERROR, type Agent, type AgentUpdatedEvent, type DaemonEvent, type HookEvent } from '../src/protocol.ts';
import { connectTestClient, git, insertFakeSession, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };
const FAKE_GATE = fileURLToPath(new URL('../../../fixtures/gate/fake-gate.sh', import.meta.url));

/** Where a daemon keeps everything, for the next one to start on. */
const place = () => ({ dataDir: tempDataDir(), worktreesDir: tempDataDir(), home: tempDataDir(), repo: tempRepo() });

async function board({ dataDir, worktreesDir, home, repo } = place(), more: { gh?: string; pullRequestPollMs?: number } = {}) {
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir,
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home, idleNotifyMs: 200, repeat: true }),
    backgroundPollMs: 200,
    ...more,
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = (await client.call('zone.list'))[0] ?? (await client.call('zone.add', { path: repo, x: 0, y: 0 }));
  const until = async (sessionId: string, match: (agent: Agent) => boolean) =>
    (await recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent))).agent;
  /** An agent at its prompt, the one given or a new one, and a connection that calls as it. */
  const agentSide = async (started?: Agent) => {
    const { sessionId } = started ?? (await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Print your board identity', ...SIZE }));
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
    await until(sessionId, (seen) => seen.state === 'idle' || seen.state === 'waiting');
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    return { sessionId, token, connection };
  };
  /** What each prompt the agent was given says. */
  const prompts = (sessionId: string) =>
    recorder.events.flatMap((e) => (e.type === 'hook' && e.sessionId === sessionId && e.event === 'UserPromptSubmit' ? [String((e as HookEvent).payload.prompt)] : []));
  const prompted = (sessionId: string, text: string) =>
    recorder.waitFor((e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'UserPromptSubmit' && String(e.payload.prompt).includes(text));
  /** Resolves once the agent's turn under way is over. */
  const settled = (sessionId: string) =>
    vi.waitFor(async () => expect((await client.call('agent.list')).find((agent) => agent.sessionId === sessionId)?.state).toMatch(/idle|waiting/), { timeout: 15_000, interval: 100 });
  return { daemon, client, zone, until, agentSide, prompts, prompted, settled };
}

describe('an agent subscribed to board events', () => {
  it('chooses its kinds from its own session, and is refused one there is not', async () => {
    const { agentSide } = await board();
    const { token, connection } = await agentSide();
    expect(await connection.call('board.subscribe', { token })).toEqual([]);
    expect(await connection.call('board.subscribe', { token, kinds: ['crew-stuck', 'pr-green'] })).toEqual(['pr-green', 'crew-stuck']);
    expect(await connection.call('board.unsubscribe', { token, kinds: ['pr-green'] })).toEqual(['crew-stuck']);
    await expect(connection.call('board.subscribe', { token, kinds: ['lunch' as never] })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(await connection.call('board.unsubscribe', { token })).toEqual([]);
  }, 20_000);

  it("is woken from its pause by its crew's flags, those raised together as one message", async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const crew: Awaited<ReturnType<typeof b.agentSide>>[] = [];
    for (const name of ['One', 'Two']) {
      const agent = await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name });
      crew.push(await b.agentSide(agent));
    }
    await b.client.call('agent.pause', { sessionId: lead.sessionId });
    await b.until(lead.sessionId, (seen) => seen.state === 'hibernated');
    await Promise.all(crew.map(({ connection, token }, index) => connection.call('board.needsYou', { token, reason: `which port, ${index}?` })));
    await b.prompted(lead.sessionId, 'which port, 0?');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const told = b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('needs you: which port, 1?');
  }, 40_000);

  it('hears nothing while its board is paused, and once it goes on, though the daemon restarted meanwhile', async () => {
    const at = place();
    const before = await board(at);
    const lead = await before.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await before.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await before.client.call('agent.pause', { sessionId: lead.sessionId });
    await before.until(lead.sessionId, (seen) => seen.hibernated !== null);
    await before.client.call('boards.setPaused', { id: before.zone.boardId, paused: true });
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(before.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);
    await before.daemon.stop();

    const after = await board(at);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(after.prompts(lead.sessionId)).toEqual([]);
    await after.client.call('boards.setPaused', { id: after.zone.boardId, paused: false });
    await after.prompted(lead.sessionId, 'which port?');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(after.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toHaveLength(1);
  }, 60_000);

  it('is still told a flag it had not heard as it handed its crew to a lead that is not subscribed, though the daemon restarted', async () => {
    const at = place();
    const before = await board(at);
    const lead = await before.agentSide();
    const next = await before.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await before.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    // Neither lead is at its prompt until the daemon stops.
    for (const { sessionId } of [lead, next]) {
      await before.client.call('agent.answer', { sessionId, text: 'Work slowly in two steps' });
      await before.until(sessionId, (seen) => seen.state === 'running');
    }
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await before.client.call('orchestrator.handover', { from: lead.sessionId, to: next.sessionId });
    await before.daemon.stop();
    for (const { sessionId } of [lead, next]) expect(before.prompts(sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);

    const after = await board(at);
    await after.client.call('agent.resume', { sessionId: lead.sessionId });
    await after.prompted(lead.sessionId, 'which port?');
  }, 60_000);

  it('is not told of a flag it answered with a message that woke its crew member', async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await b.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await b.client.call('agent.answer', { sessionId: lead.sessionId, text: 'Work slowly in two steps' });
    await b.until(lead.sessionId, (seen) => seen.state === 'running');
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await b.client.call('agent.pause', { sessionId: member.sessionId });
    await b.until(member.sessionId, (seen) => seen.hibernated !== null);
    const sent = await lead.connection.call('orchestrator.send', { token: lead.token, sessionId: member.sessionId, text: 'Port 3000' });
    expect(sent.delivery).toBe('waking');
    await b.prompted(member.sessionId, 'Port 3000');
    expect((await b.client.call('agent.list')).find((agent) => agent.sessionId === lead.sessionId)?.state).not.toMatch(/idle|waiting/);
    await b.settled(lead.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);
  }, 40_000);

  it('is not woken past the usage hold, and is once, as usage falls under it', async () => {
    const at = place();
    const b = await board(at);
    insertFakeSession(at.dataDir, { id: 'reader', hookToken: 'reader-token' });
    const usage = async (used: number) => {
      const answer = await fetch(`http://127.0.0.1:${b.daemon.hookPort}/usage`, {
        method: 'POST',
        headers: { authorization: 'Bearer reader-token' },
        body: JSON.stringify({ rate_limits: { seven_day: { used_percentage: used, resets_at: Date.now() / 1000 + 86_400 } } }),
      });
      expect(answer.ok).toBe(true);
    };
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await b.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await b.client.call('agent.pause', { sessionId: lead.sessionId });
    await b.until(lead.sessionId, (seen) => seen.state === 'hibernated');
    await b.client.call('settings.set', { crewUsageHold: 80 });
    await usage(85);
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const told = () => b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'));
    expect(told()).toEqual([]);
    await usage(40);
    await b.prompted(lead.sessionId, 'which port?');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(told()).toHaveLength(1);
  }, 40_000);

  it('is told of an event that fires mid-turn once its turn ends', async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await b.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await b.client.call('agent.answer', { sessionId: lead.sessionId, text: 'Work slowly' });
    await b.until(lead.sessionId, (seen) => seen.state === 'running');
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);
    await b.prompted(lead.sessionId, 'which port?');
  }, 40_000);

  it('is not told of a flag it answered in the turn it was raised in', async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await b.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await b.client.call('agent.answer', { sessionId: lead.sessionId, text: 'Work slowly' });
    await b.until(lead.sessionId, (seen) => seen.state === 'running');
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    await lead.connection.call('orchestrator.send', { token: lead.token, sessionId: member.sessionId, text: 'Port 3000' });
    await b.prompted(member.sessionId, 'Port 3000');
    expect((await b.client.call('agent.list')).find((agent) => agent.sessionId === lead.sessionId)?.state).not.toMatch(/idle|waiting/);
    await b.settled(lead.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);
  }, 40_000);

  it('is not told of a flag its answer reached before its own turn ended, though the answer waited for a turn', async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['crew-stuck'] });
    const member = await b.agentSide(await lead.connection.call('orchestrator.spawn', { token: lead.token, prompt: 'Print your board identity', name: 'One' }));
    await b.client.call('agent.answer', { sessionId: member.sessionId, text: 'Work slowly' });
    await b.prompted(member.sessionId, 'Work slowly');
    // The lead's turn ends well after the crew member's.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await b.client.call('agent.answer', { sessionId: lead.sessionId, text: 'Work slowly' });
    await b.prompted(lead.sessionId, 'Work slowly');
    await member.connection.call('board.needsYou', { token: member.token, reason: 'which port?' });
    const sent = await lead.connection.call('orchestrator.send', { token: lead.token, sessionId: member.sessionId, text: 'Port 3000' });
    expect(sent.delivery).toBe('queued-after-turn');
    await b.prompted(member.sessionId, 'Port 3000');
    expect((await b.client.call('agent.list')).find((agent) => agent.sessionId === lead.sessionId)?.state).not.toMatch(/idle|waiting/);
    await b.settled(lead.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(b.prompts(lead.sessionId).filter((prompt) => prompt.includes('which port?'))).toEqual([]);
  }, 40_000);

  it('is told once as the test slot frees', async () => {
    const b = await board();
    const lead = await b.agentSide();
    const worker = await b.agentSide();
    await b.client.call('zone.configure', { id: b.zone.id, gateCommand: `sh '${FAKE_GATE}' pass` });
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['test-slot-free'] });
    await b.client.call('gate.run', { sessionId: worker.sessionId });
    await b.prompted(lead.sessionId, 'The test slot is free');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(b.prompts(lead.sessionId).filter((prompt) => prompt.includes('test slot'))).toHaveLength(1);
  }, 40_000);

  it('is told once as a review of a branch in its zone is finished, and not again as its reviewer is removed', async () => {
    const b = await board();
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['review-landed'] });
    const worker = await b.client.call('agent.spawn', { zoneId: b.zone.id, prompt: 'Print your board identity', ...SIZE });
    const reviewer = await b.client.call('agent.spawn', { zoneId: b.zone.id, name: 'critic', role: 'reviewer', baseBranch: worker.branch, prompt: 'Print your board identity', ...SIZE });
    await b.agentSide(reviewer);
    mkdirSync(join(reviewer.worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(reviewer.worktree, '.agent-board/review.md'), 'VERDICT: approve\n');
    await b.client.call('agent.answer', { sessionId: reviewer.sessionId, text: 'Print your board identity' });
    await b.prompted(lead.sessionId, 'finished review round 1');
    await b.client.call('agent.delete', { sessionId: reviewer.sessionId, force: true });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const told = b.prompts(lead.sessionId).filter((prompt) => prompt.includes('finished review'));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(new RegExp(`critic .*finished review round 1 of ${worker.branch}: approve`));
  }, 40_000);

  it("is told once as a pull request of an agent in its zone is approved and green", async () => {
    const github = createFakeGitHub();
    onTestFinished(github.dispose);
    const at = place();
    git(at.repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const b = await board(at, { gh: github.gh, pullRequestPollMs: 100 });
    const lead = await b.agentSide();
    await lead.connection.call('board.subscribe', { token: lead.token, kinds: ['pr-approved', 'pr-green'] });
    const worker = await b.client.call('agent.spawn', { zoneId: b.zone.id, prompt: 'Print your board identity', ...SIZE });
    const show = (status: string, conclusion: string, reviewDecision: string) =>
      github.setState({
        ...FAKE_GITHUB_STATE,
        pullRequests: [
          { repo: 'acme/app', number: 41, title: 'Cap the retries', headRefName: worker.branch, state: 'OPEN', isDraft: false, reviewDecision, statusCheckRollup: [{ __typename: 'CheckRun', name: 'check', status, conclusion }] },
        ],
      });
    show('IN_PROGRESS', '', 'REVIEW_REQUIRED');
    await b.until(worker.sessionId, (seen) => seen.pullRequests[0]?.checks === 'pending');
    show('COMPLETED', 'SUCCESS', 'APPROVED');
    await b.prompted(lead.sessionId, 'PR #41');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const told = b.prompts(lead.sessionId).filter((prompt) => prompt.includes('PR #41'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('is approved');
    expect(told[0]).toContain('has all its checks green');
  }, 40_000);
});
