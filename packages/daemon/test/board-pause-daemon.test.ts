import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv, type FakeScenario } from '@agent-board/fake-harness';
import type { Agent, AgentUpdatedEvent, DaemonEvent, HookEvent } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** A daemon whose agents run the fakes' `scenario`, with a zone on its one board. */
async function pauseDaemon(scenario: FakeScenario, stepDelayMs?: number) {
  const daemon = await startTestDaemon({
    dataDir: tempDataDir(),
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario, home: tempDataDir(), idleNotifyMs: 200, stepDelayMs }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 40, y: 60 });
  const [board] = await client.call('boards.list');
  return { daemon, client, recorder, zone, boardId: board!.id };
}

type Setup = Awaited<ReturnType<typeof pauseDaemon>>;

/** The agent as an update shows it once it matches, looking only at events from the `since`th on. */
const untilAgent = async (setup: Setup, sessionId: string, match: (agent: Agent) => boolean, since = 0): Promise<Agent> =>
  (await setup.recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent), since)).agent;

/** Where the events so far end: what is waited for from here on happened after now. */
const now = (setup: Setup) => setup.recorder.events.length;

const stopHook = (setup: Setup, sessionId: string) =>
  setup.recorder.waitFor((e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.event === 'Stop');

/** An agent that has finished its turn and sits at its prompt. */
async function idleAgent(setup: Setup) {
  const agent = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, prompt: 'Run the tests', ...SIZE });
  await stopHook(setup, agent.sessionId);
  return untilAgent(setup, agent.sessionId, (seen) => seen.state === 'idle' || seen.state === 'waiting');
}

const listed = async (setup: Setup, sessionId: string) => (await setup.client.call('agent.list')).find((each) => each.sessionId === sessionId)!;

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
