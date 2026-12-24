import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv, type FakeScenario } from '@agent-board/fake-harness';
import { daemonPaths } from '../src/paths.ts';
import type { Agent, AgentUpdatedEvent, DaemonEvent, HookEvent } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** A daemon whose agents run the fakes' `scenario`, with a zone on its one board. `restart` starts it again on its data, bringing back what stopped unless told not to. */
async function pauseDaemon(scenario: FakeScenario, stepDelayMs?: number) {
  const dataDir = tempDataDir();
  const options = {
    dataDir,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario, home: tempDataDir(), idleNotifyMs: 200, stepDelayMs }),
  };
  const start = async (bringBack = true) => {
    const daemon = await startTestDaemon({ ...options, resumeAfterRestart: bringBack });
    const client = await connectTestClient(daemon);
    return { daemon, client, recorder: recordEvents(client) };
  };
  const { daemon, client, recorder } = await start();
  const zone = await client.call('zone.add', { path: tempRepo(), x: 40, y: 60 });
  const [board] = await client.call('boards.list');
  const setup = { daemon, client, recorder, zone, boardId: board!.id, dataDir };
  return { ...setup, restart: async (bringBack = true) => ({ ...setup, ...(await start(bringBack)) }) };
}

type Setup = Omit<Awaited<ReturnType<typeof pauseDaemon>>, 'restart'>;

/** The agent as an update shows it once it matches, looking only at events from the `since`th on. */
const untilAgent = async (setup: Setup, sessionId: string, match: (agent: Agent) => boolean, since = 0): Promise<Agent> =>
  (await setup.recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent), since)).agent;

/** Where the events so far end: what is waited for from here on happened after now. */
const now = (setup: Setup) => setup.recorder.events.length;

const stopHook = (setup: Setup, sessionId: string) =>
  setup.recorder.waitFor((e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'Stop');

/** An agent that has finished its turn and sits at its prompt. */
async function idleAgent(setup: Setup, harness: 'claude' | 'codex' = 'claude') {
  const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, harness, prompt: 'Run the tests', ...SIZE });
  await stopHook(setup, agent.sessionId);
  return untilAgent(setup, agent.sessionId, (seen) => seen.state === 'idle' || seen.state === 'waiting');
}

/**
 * Puts a `ps` first on the PATH that lists nothing until it is let go, once `hold` has been called: `reading` says one is
 * waiting. Undone as the test ends.
 */
function heldProcessList() {
  const bin = tempDataDir();
  const [holding, started] = [join(bin, 'holding'), join(bin, 'started')];
  // Any other `ps` is the real one. A held read ends well inside the time the daemon gives it.
  writeFileSync(
    join(bin, 'ps'),
    `#!/bin/sh\ncase "$*" in\n  -axo*) if [ -e '${holding}' ]; then : > '${started}'; while [ -e '${holding}' ]; do /bin/sleep 0.02; done; fi ;;\nesac\nexec /bin/ps "$@"\n`,
  );
  chmodSync(join(bin, 'ps'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  onTestFinished(() => {
    rmSync(holding, { force: true });
    vi.unstubAllEnvs();
  });
  return { hold: () => writeFileSync(holding, ''), letGo: () => rmSync(holding), reading: () => existsSync(started) };
}

const listed = async (setup: Setup, sessionId: string) => (await setup.client.call('agent.list')).find((each) => each.sessionId === sessionId)!;

/** An agent's pause by its board, as the stopped daemon's database has it. */
function savedPause(dataDir: string, sessionId: string) {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  try {
    return { ...db.prepare('SELECT board_pause AS mark, hibernated_at AS pausedAt FROM agents WHERE session_id = ?').get(sessionId) };
  } finally {
    db.close();
  }
}

/** A board paused with its idle agent's pause still waiting for the process list, which is held. */
async function pauseWaiting() {
  const processes = heldProcessList();
  const setup = await pauseDaemon('output');
  // A Codex agent at its prompt has the process list read as any turn ends: no hook names what it left running.
  const idle = await idleAgent(setup, 'codex');
  // Another agent's turn ends, and the idle one's pause then waits for the read that starts.
  const other = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Run the tests', ...SIZE });
  processes.hold();
  await stopHook(setup, other.sessionId);
  await vi.waitFor(() => expect(processes.reading()).toBe(true), 5_000);
  await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
  return { processes, setup, idle };
}

describe('pausing a board', () => {
  it('pauses its idle agents at once, and its resume wakes them but not one paused by hand before', async () => {
    const setup = await pauseDaemon('output');
    const byHand = await idleAgent(setup);
    const idle = await idleAgent(setup);
    await setup.client.call('agent.pause', { sessionId: byHand.sessionId });
    expect(await setup.client.call('boards.pausePreview', { id: setup.boardId })).toEqual({ pausesNow: 1, midTurn: 0, waitingOnYou: 0, clocks: 0 });

    let since = now(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await untilAgent(setup, idle.sessionId, (seen) => seen.state === 'hibernated', since);

    since = now(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: false });
    await untilAgent(setup, idle.sessionId, (seen) => seen.state !== 'hibernated', since);
    expect(await listed(setup, byHand.sessionId)).toMatchObject({ state: 'hibernated' });
  }, 20_000);

  it('pauses an agent mid-turn as its turn ends', async () => {
    const setup = await pauseDaemon('output', 400);
    const working = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Run the tests', ...SIZE });
    await untilAgent(setup, working.sessionId, (seen) => seen.state === 'thinking' || seen.state === 'running');

    expect(await setup.client.call('boards.pausePreview', { id: setup.boardId })).toMatchObject({ pausesNow: 0, midTurn: 1 });
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    expect(await listed(setup, working.sessionId)).toMatchObject({ endedAt: null });

    await stopHook(setup, working.sessionId);
    await untilAgent(setup, working.sessionId, (seen) => seen.state === 'hibernated');
  }, 20_000);

  it('wakes an agent resumed while the pause still stops it, once it has stopped', async () => {
    const setup = await pauseDaemon('output');
    const idle = await idleAgent(setup);

    const since = now(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: false });

    const stopped = await untilAgent(setup, idle.sessionId, (seen) => seen.state === 'hibernated', since);
    const afterStop = setup.recorder.events.findIndex((e) => e.type === 'agent.updated' && e.agent === stopped) + 1;
    await untilAgent(setup, idle.sessionId, (seen) => seen.state !== 'hibernated' && seen.endedAt === null, afterStop);
  }, 20_000);

  it.skipIf(process.platform === 'win32')('leaves an agent awake whose pause still waits for the process list as its board resumes', async () => {
    const { processes, setup, idle } = await pauseWaiting();
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: false });
    expect(await listed(setup, idle.sessionId)).toMatchObject({ endedAt: null });
    processes.letGo();

    // Long enough for the read to end and a pause to stop the session.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await listed(setup, idle.sessionId)).toMatchObject({ endedAt: null, state: idle.state });
  }, 20_000);

  it.skipIf(process.platform === 'win32')('pauses an agent after a restart that stopped the daemon as its pause waited for the process list, and its resume wakes it', async () => {
    const { processes, setup, idle } = await pauseWaiting();
    await setup.daemon.stop();
    processes.letGo();
    expect(savedPause(setup.dataDir, idle.sessionId)).toEqual({ mark: 'rested', pausedAt: null });

    const again = await setup.restart();
    await expect(again.client.call('daemon.afterRestart')).resolves.toMatchObject({ notResumed: [] });
    await vi.waitFor(async () => expect(await listed(again, idle.sessionId)).toMatchObject({ state: 'hibernated' }), 5_000);

    const since = now(again);
    await again.client.call('boards.setPaused', { id: again.boardId, paused: false });
    await untilAgent(again, idle.sessionId, (seen) => seen.state !== 'hibernated' && seen.endedAt === null, since);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('leaves that agent awake after the restart if its board was resumed before it', async () => {
    const { processes, setup, idle } = await pauseWaiting();
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: false });
    await setup.daemon.stop();
    processes.letGo();

    const again = await setup.restart();
    await again.client.call('daemon.afterRestart');
    // Long enough for a pause to stop the session.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await listed(again, idle.sessionId)).toMatchObject({ endedAt: null });
  }, 30_000);

  it.skipIf(process.platform === 'win32')('leaves awake an agent you woke after the restart, whose pause had yet to stop it', async () => {
    const { processes, setup, idle } = await pauseWaiting();
    await setup.daemon.stop();
    processes.letGo();

    // Not brought back, as one the start has yet to reach.
    const again = await setup.restart(false);
    await again.client.call('agent.resume', { sessionId: idle.sessionId });
    await again.daemon.stop();
    expect(savedPause(setup.dataDir, idle.sessionId)).toEqual({ mark: null, pausedAt: null });
  }, 30_000);

  it('leaves awake an agent you woke after a restart that cut off its turn, as the turn it carries on ends', async () => {
    const setup = await pauseDaemon('output', 400);
    const working = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Run the tests', ...SIZE });
    await untilAgent(setup, working.sessionId, (seen) => seen.state === 'thinking' || seen.state === 'running');
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await setup.daemon.stop();
    expect(savedPause(setup.dataDir, working.sessionId)).toEqual({ mark: 'pending', pausedAt: null });

    const again = await setup.restart(false);
    await again.client.call('agent.resume', { sessionId: working.sessionId });
    await stopHook(again, working.sessionId);
    // Long enough for a pause to stop the session.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await listed(again, working.sessionId)).toMatchObject({ endedAt: null });
  }, 30_000);

  it('wakes an agent its pause had put to sleep before a restart, as the board resumes after it', async () => {
    const setup = await pauseDaemon('output');
    const idle = await idleAgent(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await untilAgent(setup, idle.sessionId, (seen) => seen.state === 'hibernated');
    await setup.daemon.stop();

    const again = await setup.restart();
    await again.client.call('daemon.afterRestart');
    expect(await listed(again, idle.sessionId)).toMatchObject({ state: 'hibernated' });
    const since = now(again);
    await again.client.call('boards.setPaused', { id: again.boardId, paused: false });
    await untilAgent(again, idle.sessionId, (seen) => seen.state !== 'hibernated' && seen.endedAt === null, since);
  }, 30_000);

  it('pauses an agent whose turn is interrupted, as a turn ending does', async () => {
    const setup = await pauseDaemon('output', 1_000);
    const working = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Run the tests', ...SIZE });
    await untilAgent(setup, working.sessionId, (seen) => seen.state === 'thinking' || seen.state === 'running');
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });

    expect(await listed(setup, working.sessionId)).toMatchObject({ endedAt: null });
    await setup.client.call('agent.interrupt', { sessionId: working.sessionId });
    await untilAgent(setup, working.sessionId, (seen) => seen.state === 'hibernated');
  }, 20_000);

  it('leaves alone an agent a message woke and you paused again: its resume wakes only the others', async () => {
    const setup = await pauseDaemon('output');
    const woken = await idleAgent(setup);
    const other = await idleAgent(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await untilAgent(setup, woken.sessionId, (seen) => seen.state === 'hibernated');
    await untilAgent(setup, other.sessionId, (seen) => seen.state === 'hibernated');

    // Woken by hand, which relaunches it as a message does, then paused by you.
    let since = now(setup);
    await setup.client.call('agent.resume', { sessionId: woken.sessionId });
    await untilAgent(setup, woken.sessionId, (seen) => seen.endedAt === null && (seen.state === 'idle' || seen.state === 'waiting'), since);
    since = now(setup);
    await setup.client.call('agent.pause', { sessionId: woken.sessionId });
    await untilAgent(setup, woken.sessionId, (seen) => seen.state === 'hibernated', since);

    since = now(setup);
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: false });
    await untilAgent(setup, other.sessionId, (seen) => seen.state !== 'hibernated', since);
    expect(await listed(setup, woken.sessionId)).toMatchObject({ state: 'hibernated' });
  }, 30_000);

  it('pauses an agent waiting on you once its flag clears, with no new turn', async () => {
    const setup = await pauseDaemon('orchestrate');
    const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Print your board identity', ...SIZE });
    await setup.client.call('session.attach', { sessionId: agent.sessionId });
    await setup.recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(setup.recorder.screenText(agent.sessionId))![1]!;
    await untilAgent(setup, agent.sessionId, (seen) => seen.state === 'idle' || seen.state === 'waiting');
    const connection = await connectTestClient(setup.daemon);
    await connection.call('board.identify', { token });
    await connection.call('board.needsYou', { token, reason: 'Decision needed on the cache' });

    expect(await setup.client.call('boards.pausePreview', { id: setup.boardId })).toMatchObject({ pausesNow: 0, waitingOnYou: 1 });
    await setup.client.call('boards.setPaused', { id: setup.boardId, paused: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await listed(setup, agent.sessionId)).toMatchObject({ endedAt: null });

    const since = now(setup);
    await connection.call('board.needsYou', { token, clear: true });
    await untilAgent(setup, agent.sessionId, (seen) => seen.state === 'hibernated', since);
  }, 20_000);
});
