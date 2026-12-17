import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { DEFAULT_STUCK_WATCH, type Agent, type AgentUpdatedEvent, type DaemonEvent, type HookEvent } from '../src/protocol.ts';
import { CREW_FLAG_GATHER_MS } from '../src/crew-flags.ts';
import { STUCK_SWEEP_MS } from '../src/stuck-watch.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';

const SIZE = { cols: 120, rows: 40 };
const MIN = 60_000;

/** A daemon on a fake clock whose agents play the fakes' `orchestrate` scenario, each prompt of theirs. */
async function stuckDaemon(options: { loseStopHooks?: number; backgroundPollMs?: number } = {}) {
  const clock = createFakeClock(new Date());
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, repeat: true, loseStopHooks: options.loseStopHooks }),
    backgroundPollMs: options.backgroundPollMs ?? 200,
    clock,
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  return { daemon, client, recorder, zone, clock };
}

type Setup = Awaited<ReturnType<typeof stuckDaemon>>;

async function untilAgent(setup: Setup, sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  const event = await setup.recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent),
  );
  return event.agent;
}

/** It shows as working: a turn under way. */
const atWork = (agent: Agent) => agent.state === 'running' || agent.state === 'thinking';

/**
 * Waits until an agent on `Work until interrupted` has gone still: its turn under way, and all it has to say in its chat.
 * It shows as working before that line is written, and the watch takes the line for a move, so a test that moved the
 * clock on at once would start the stall over.
 */
async function untilStill(setup: Setup, sessionId: string) {
  await untilAgent(setup, sessionId, atWork);
  const { payload } = await setup.recorder.waitFor(
    (e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && typeof e.payload.transcript_path === 'string',
  );
  await vi.waitFor(() => expect(readFileSync(String(payload.transcript_path), 'utf8')).toContain('Working until interrupted.'), { timeout: 10_000 });
}

/** The longest a read of the process table may take: `ps` is given 2 s. */
const SLOWEST_READ_MS = 2_000;

/**
 * Waits until the process table has shown the agent's background run at its prompt. The tile says `on-command` from the
 * hooks alone, before the table is read, and a run that ends in between was never seen running, so the watch is not told
 * it ended. Nothing is announced when the read finds it, but a pause reads the table first and is refused only for a run
 * found there. The daemon must poll less often than `SLOWEST_READ_MS`: a poll due during a read asks for another, and the
 * pause waits for them all.
 */
async function untilRunSeen(setup: Setup, sessionId: string) {
  await untilAgent(setup, sessionId, (seen) => seen.state === 'on-command');
  await expect(setup.client.call('agent.pause', { sessionId })).rejects.toThrow('a command it left running still runs');
}

const listed = async (setup: Setup, sessionId: string) => (await setup.client.call('agent.list')).find((each) => each.sessionId === sessionId)!;

/** Moves the fake clock on by `ms`, a sweep at a time, letting each settle as real time passes. */
async function pass(clock: FakeClock, ms: number) {
  for (let left = ms; left > 0; left -= STUCK_SWEEP_MS) {
    clock.advance(Math.min(STUCK_SWEEP_MS, left));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Starts a lead that prints its board token, connects as it, and has it start a crew member on `prompt`. */
async function crewMember(setup: Setup, prompt: string) {
  const lead = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
  await setup.client.call('session.attach', { sessionId: lead.sessionId });
  await setup.recorder.waitForText(lead.sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(setup.recorder.screenText(lead.sessionId))![1]!;
  await untilAgent(setup, lead.sessionId, (seen) => seen.state === 'idle' || seen.state === 'waiting');
  const connection = await connectTestClient(setup.daemon);
  await connection.call('board.identify', { token });
  const member = await connection.call('orchestrator.spawn', { token, prompt, name: 'crew member' });
  return { lead, member, token, connection };
}

describe('the stuck watch, on a running daemon', () => {
  it('flags a crew member working but not moving to its lead, once, and lowers it once the member moves', async () => {
    const setup = await stuckDaemon();
    const { lead, member } = await crewMember(setup, 'Work until interrupted');
    await untilStill(setup, member.sessionId);
    await pass(setup.clock, 19 * MIN);
    expect((await listed(setup, member.sessionId)).flag).toBeNull();
    await pass(setup.clock, 2 * MIN);
    const flagged = await untilAgent(setup, member.sessionId, (seen) => seen.flag !== null);
    expect(flagged.flag).toMatchObject({ to: 'orchestrator', reason: expect.stringMatching(/^Not moving for 2\d min: it shows as working/) });
    // It reaches the lead as a crew member's own flag does, once the burst it may start is gathered.
    await pass(setup.clock, CREW_FLAG_GATHER_MS);
    await setup.recorder.waitForText(lead.sessionId, 'needs you: Not moving for');
    await pass(setup.clock, 20 * MIN);
    expect((await listed(setup, member.sessionId)).flag?.id).toBe(flagged.flag!.id);

    // Its turn interrupted, it is back at its prompt: the stall is over.
    await setup.client.call('agent.interrupt', { sessionId: member.sessionId });
    await untilAgent(setup, member.sessionId, (seen) => !atWork(seen));
    await pass(setup.clock, STUCK_SWEEP_MS);
    await untilAgent(setup, member.sessionId, (seen) => seen.flag === null);
  });

  it('flags an agent with no lead to the user', async () => {
    const setup = await stuckDaemon();
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Work until interrupted', ...SIZE });
    await untilStill(setup, agent.sessionId);
    await pass(setup.clock, 21 * MIN);
    const flagged = await untilAgent(setup, agent.sessionId, (seen) => seen.flag !== null);
    expect(flagged.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/Look at its terminal, or interrupt it\.$/) });
  });

  it('keeps its flag when the user opens its session, drops it when they dismiss it, and raises none again for that stall', async () => {
    const setup = await stuckDaemon();
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Work until interrupted', ...SIZE });
    await untilStill(setup, agent.sessionId);
    await pass(setup.clock, 21 * MIN);
    const flagged = await untilAgent(setup, agent.sessionId, (seen) => seen.flag !== null);
    expect((await setup.client.call('agent.markSeen', { sessionId: agent.sessionId, opened: true })).flag).toEqual(flagged.flag);

    expect((await setup.client.call('agent.dismissFlag', { sessionId: agent.sessionId, flagId: flagged.flag!.id })).flag).toBeNull();
    await pass(setup.clock, 30 * MIN);
    expect((await listed(setup, agent.sessionId)).flag).toBeNull();
  });

  it('never flags a quiet agent at its prompt with its turn over, its Stop lost or not', async () => {
    for (const loseStopHooks of [0, 1]) {
      const setup = await stuckDaemon({ loseStopHooks });
      const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
      await setup.client.call('session.attach', { sessionId: agent.sessionId });
      await setup.recorder.waitForText(agent.sessionId, ':end\r\n');
      await pass(setup.clock, 3 * 60 * MIN);
      expect((await listed(setup, agent.sessionId)).flag).toBeNull();
      expect(setup.recorder.events.some((e) => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId && e.agent.flag !== null)).toBe(false);
    }
  });

  it('flags nothing of a kind turned off in Settings', async () => {
    const setup = await stuckDaemon();
    await setup.client.call('settings.set', { stuckWatch: { ...DEFAULT_STUCK_WATCH, notMoving: { on: false, minutes: 20 } } });
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Work until interrupted', ...SIZE });
    await untilStill(setup, agent.sessionId);
    await pass(setup.clock, 60 * MIN);
    expect((await listed(setup, agent.sessionId)).flag).toBeNull();
  });

  it('flags a permission prompt left waiting, and lowers the flag once it is answered', async () => {
    const setup = await stuckDaemon();
    const { member } = await crewMember(setup, 'Ask permission');
    const asking = await untilAgent(setup, member.sessionId, (seen) => seen.permissions.length > 0);
    await pass(setup.clock, 16 * MIN);
    const flagged = await untilAgent(setup, member.sessionId, (seen) => seen.flag !== null);
    expect(flagged.flag).toMatchObject({
      to: 'orchestrator',
      reason: expect.stringMatching(/^A permission prompt has waited 1\d min: Bash rm -rf dist\. Only the user can answer it/),
    });
    await setup.client.call('agent.decidePermission', { sessionId: member.sessionId, requestId: asking.permissions[0]!.id, behavior: 'deny' });
    await untilAgent(setup, member.sessionId, (seen) => seen.flag === null);
  });

  it('flags a background run that ended at the prompt, unseen, and lowers the flag once a turn begins', async () => {
    const setup = await stuckDaemon({ backgroundPollMs: SLOWEST_READ_MS + 500 });
    const gate = 'for i in $(seq 1 300); do [ -e done ] && exit 0; sleep 0.1; done';
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: `Background: ${gate}`, ...SIZE });
    // Seen running at its prompt; then it ends, and the agent is told of nothing.
    await untilRunSeen(setup, agent.sessionId);
    writeFileSync(join(agent.worktree, 'done'), '');
    // The run ends in real time, as the process table is read, so time moves a sweep at a time, waiting a little at each.
    let flag: Agent['flag'] = null;
    for (let sweeps = 0; flag === null && sweeps < 200; sweeps++) {
      await pass(setup.clock, STUCK_SWEEP_MS);
      await new Promise((resolve) => setTimeout(resolve, 100));
      flag = (await listed(setup, agent.sessionId)).flag;
    }
    // Flagged at the first sweep 5 minutes after the run was seen to end, not before.
    expect(flag).toMatchObject({ to: 'user', reason: expect.stringContaining(`A background run ended 5 min ago and it hasn't picked it up: ${gate} (ran `) });
    await setup.client.call('session.write', { sessionId: agent.sessionId, data: 'Print your board identity\r' });
    await untilAgent(setup, agent.sessionId, (seen) => seen.flag === null);
  }, 30_000);

  it('flags nothing for a tile put to sleep: a run that had ended is no stall, and a pause that would cut one is refused', async () => {
    const setup = await stuckDaemon();
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Background: true', ...SIZE });
    await untilAgent(setup, agent.sessionId, (seen) => seen.lastMessage === 'The command is running in the background.' && seen.state !== 'running');
    const paused = await setup.client.call('agent.pause', { sessionId: agent.sessionId });
    expect(paused.hibernated).not.toBeNull();
    await pass(setup.clock, 60 * MIN);
    expect((await listed(setup, agent.sessionId)).flag).toBeNull();
  });
});
