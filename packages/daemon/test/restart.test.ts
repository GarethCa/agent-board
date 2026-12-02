import { fakeHarnessEnv, type FakeScenario } from '@agent-board/fake-harness';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { connectDaemon } from '../src/client.ts';
import { detachedDaemonLaunch, RESTART_FROM_INSIDE, runAgentBoardCli } from '../src/cli.ts';
import type { DaemonOptions } from '../src/daemon.ts';
import { paneIds } from '../src/pane-layout.ts';
import { daemonPaths } from '../src/paths.ts';
import type { AgentUpdatedEvent, BuildInfo, DaemonEvent } from '../src/protocol.ts';
import { restartDaemon } from '../src/restart.ts';
import { createFakeClock } from './fake-clock.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const OLD_BUILD: BuildInfo = { sha: 'aaaaaaa', date: '2026-10-01T12:00:00Z' };
const NEW_BUILD: BuildInfo = { sha: 'bbbbbbb', date: '2026-10-02T12:00:00Z' };
const SIZE = { cols: 100, rows: 30 };

/**
 * A daemon on `dataDir` whose agents run the fake claude's `scenario`, its conversations kept under `home`, whose start
 * brings back what the restart before it stopped.
 */
function daemonOptions(dataDir: string, home: string, scenario: FakeScenario, extra: Partial<DaemonOptions> = {}): Partial<DaemonOptions> {
  return {
    dataDir,
    worktreesDir: home,
    resumeAfterRestart: true,
    agentEnv: fakeHarnessEnv({ scenario, home, idleNotifyMs: 200, hangTool: scenario === 'output' }),
    ...extra,
  };
}

async function untilState(recorder: ReturnType<typeof recordEvents>, sessionId: string, state: string) {
  await recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && e.agent.state === state,
  );
}

describe('restartDaemon', () => {
  it('starts nothing when no daemon is running', async () => {
    const start = vi.fn();

    await expect(restartDaemon(tempDataDir(), { start })).resolves.toEqual({ status: 'not-running' });
    expect(start).not.toHaveBeenCalled();
  });

  it('restarts the daemon as this build and resumes the agents and panes it stopped, but not those an earlier restart stopped', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const first = await startTestDaemon(daemonOptions(dataDir, home, 'waiting', { build: OLD_BUILD }));
    const firstClient = await connectTestClient(first);
    const zone = await firstClient.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const earlier = await firstClient.call('agent.spawn', { zoneId: zone.id, prompt: 'Left stopped', name: 'Left stopped', ...SIZE });
    await untilState(recordEvents(firstClient), earlier.sessionId, 'waiting');
    await first.stop();

    // A start that brings nothing back, as an older build's: it is left stopped, and the restart below leaves it so.
    const old = await startTestDaemon(daemonOptions(dataDir, home, 'waiting', { build: OLD_BUILD, resumeAfterRestart: false }));
    const client = await connectTestClient(old);
    const recorder = recordEvents(client);
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', name: 'Pick a database', ...SIZE });
    await untilState(recorder, agent.sessionId, 'waiting');
    const shell = await client.call('shell.create', { zoneId: zone.id });

    const result = await restartDaemon(dataDir, {
      start: () => void startTestDaemon(daemonOptions(dataDir, home, 'waiting', { build: NEW_BUILD })),
    });

    expect(result).toMatchObject({
      status: 'restarted',
      from: { build: OLD_BUILD },
      to: { build: NEW_BUILD },
      agents: ['Pick a database'],
      panes: 1,
      midTurn: [],
      notResumed: [],
    });
    const after = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => after.close());
    const states = Object.fromEntries((await after.call('agent.list')).map((a) => [a.name, { state: a.state, ended: a.endedAt !== null }]));
    expect(states).toEqual({ 'Left stopped': { state: 'stopped-by-restart', ended: true }, 'Pick a database': { state: 'idle', ended: false } });
    const [restored] = await after.call('shell.list');
    expect(restored!.stoppedPanes).toEqual([]);
    expect((await after.call('session.list')).map((s) => s.id).sort()).toEqual([agent.sessionId, ...paneIds(shell.layout)].sort());
  });

  it('resumes the Captain and an agent a clock messages, which their clocks would not relaunch until they next fire', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const old = await startTestDaemon(daemonOptions(dataDir, home, 'waiting'));
    const client = await connectTestClient(old);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const captain = await client.call('master.start', SIZE);
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Watch the gate', name: 'Watcher', ...SIZE });
    await untilState(recorder, captain.sessionId, 'waiting');
    await untilState(recorder, agent.sessionId, 'waiting');
    // Once a year: a morning round-up's, its day gone by.
    for (const { sessionId } of [captain, agent]) {
      await client.call('agent.setSchedule', { sessionId, schedule: { cron: '0 7 30 10 *', prompt: 'Morning round-up' } });
    }

    const result = await restartDaemon(dataDir, { start: () => void startTestDaemon(daemonOptions(dataDir, home, 'waiting')) });

    expect(result).toMatchObject({ status: 'restarted', notResumed: [] });
    expect(result.status === 'restarted' && [...result.agents].sort()).toEqual(['Captain', 'Watcher']);
    const after = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => after.close());
    expect((await after.call('agent.list')).map((a) => [a.name, a.endedAt === null])).toEqual(
      expect.arrayContaining([
        ['Captain', true],
        ['Watcher', true],
      ]),
    );
  });

  it('counts an agent its clock relaunched while the others were resumed as resumed, not as one it could not resume', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const old = await startTestDaemon(daemonOptions(dataDir, home, 'waiting'));
    const client = await connectTestClient(old);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const first = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go first', name: 'First', ...SIZE });
    const clocked = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Watch the gate', name: 'Clocked', ...SIZE });
    await untilState(recorder, first.sessionId, 'waiting');
    await untilState(recorder, clocked.sessionId, 'waiting');
    await client.call('agent.setSchedule', { sessionId: clocked.sessionId, schedule: { cron: '0 9 * * *', prompt: 'Watch tick' } });

    const clock = createFakeClock(new Date(2026, 9, 10, 8, 59, 59));
    const result = await restartDaemon(dataDir, {
      start: () =>
        void startTestDaemon(
          daemonOptions(dataDir, home, 'waiting', {
            clock,
            // Its clock fires as the first agent is resumed: it is live before the restart gets to it.
            log: (message) => {
              if (message.includes(`relaunched claude agent ${first.sessionId}`)) clock.advanceTo(new Date(2026, 9, 10, 9, 0));
            },
          }),
        ),
    });

    expect(result).toMatchObject({ status: 'restarted', agents: ['First', 'Clocked'], notResumed: [] });
  });

  it('names the agents it cut off mid-turn, and resumes them too, typing them nothing', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const old = await startTestDaemon(daemonOptions(dataDir, home, 'output'));
    const client = await connectTestClient(old);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Build it', name: 'Build it', ...SIZE });
    await untilState(recorder, agent.sessionId, 'running');

    const result = await restartDaemon(dataDir, { start: () => void startTestDaemon(daemonOptions(dataDir, home, 'waiting')) });

    expect(result).toMatchObject({ status: 'restarted', agents: ['Build it'], midTurn: ['Build it'] });
    const after = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => after.close());
    const [back] = await after.call('agent.list');
    // Back at its prompt, its cut-off turn kept for the user's Carry on.
    expect(back).toMatchObject({ endedAt: null, cutOffMidTurn: true, backAfterRestart: true });
  });

  it('names none it cut off mid-turn when the daemon it stopped kept no note of that turn, as an older build does', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const old = await startTestDaemon(daemonOptions(dataDir, home, 'output'));
    const client = await connectTestClient(old);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Build it', name: 'Build it', ...SIZE });
    await untilState(recorder, agent.sessionId, 'running');

    const result = await restartDaemon(dataDir, {
      start: () => {
        // Between the stop and the start: as an older build's daemon leaves it, with no cut-off turn noted.
        const db = new DatabaseSync(daemonPaths(dataDir).database);
        db.prepare('UPDATE agents SET turn_cut_off = 0').run();
        db.close();
        void startTestDaemon(daemonOptions(dataDir, home, 'waiting'));
      },
    });

    expect(result).toMatchObject({ status: 'restarted', agents: ['Build it'], midTurn: [] });
  });
});

describe("a crew member's finish, across a restart", () => {
  /** Connects as the agent `sessionId`, told `Print your board identity`: its board token presented, as its CLI does. */
  async function sideOf(daemon: Awaited<ReturnType<typeof startTestDaemon>>, client: Awaited<ReturnType<typeof connectTestClient>>, recorder: ReturnType<typeof recordEvents>, sessionId: string) {
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    return { token, connection };
  }

  it('is not told its orchestrator again once the daemon is back', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    // Every message plays the scenario again, so an agent resumed can be asked for its new token.
    const options = () => daemonOptions(dataDir, home, 'orchestrate', { agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home, idleNotifyMs: 200, repeat: true }) });
    const first = await startTestDaemon(options());
    const client = await connectTestClient(first);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const lead = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Print your board identity', name: 'lead', ...SIZE });
    const leadSide = await sideOf(first, client, recorder, lead.sessionId);
    const member = await leadSide.connection.call('orchestrator.spawn', { token: leadSide.token, prompt: 'Print your board identity', name: 'fixer' });
    const memberSide = await sideOf(first, client, recorder, member.sessionId);
    // A second member, not finished: its flag after the restart is the marker.
    const helper = await leadSide.connection.call('orchestrator.spawn', { token: leadSide.token, prompt: 'Print your board identity', name: 'helper' });
    const helperBefore = await sideOf(first, client, recorder, helper.sessionId);
    await untilState(recorder, member.sessionId, 'idle');
    await memberSide.connection.call('board.setStatus', { token: memberSide.token, summary: 'PR #12 is open', done: true });
    await recorder.waitForText(lead.sessionId, 'finished: PR #12 is open');

    await restartDaemon(dataDir, { start: () => void startTestDaemon(options()) });
    const after = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => after.close());
    const afterRecorder = recordEvents(after);
    for (let tries = 0; tries < 200; tries++) {
      const back = (await after.call('agent.list')).filter((each) => each.endedAt === null && (each.state === 'idle' || each.state === 'waiting'));
      if (back.length === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const resumed = (await after.call('agent.list')).find((each) => each.sessionId === member.sessionId)!;
    expect(resumed.workFinishedAt).not.toBeNull();
    await after.call('session.attach', { sessionId: lead.sessionId });
    await after.call('session.attach', { sessionId: helper.sessionId });

    // The helper, asked for its new token, raises a flag: it comes alone, the finish told before the restart.
    await after.call('agent.answer', { sessionId: helper.sessionId, text: 'Print your board identity' });
    let token: string | undefined;
    for (let tries = 0; tries < 200 && token === undefined; tries++) {
      token = [...afterRecorder.screenText(helper.sessionId).matchAll(/identity:(.*?):end\r\n/g)].map((m) => m[1]!).find((each) => each !== helperBefore.token);
      if (token === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const helperAfter = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => helperAfter.close());
    await helperAfter.call('board.identify', { token: token! });
    await untilState(afterRecorder, helper.sessionId, 'idle');
    await helperAfter.call('board.needsYou', { token: token!, reason: 'one more thing' });
    await afterRecorder.waitForText(lead.sessionId, 'needs you: one more thing');
    expect(afterRecorder.screenText(lead.sessionId)).not.toMatch(/\) finished[.:]/);
  });
});

describe('restartDaemon, when something goes wrong', () => {
  it('says so when another build answers after the stop, as an app still open on it would start', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const client = await connectTestClient(await startTestDaemon(daemonOptions(dataDir, home, 'waiting', { build: OLD_BUILD })));
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    await client.call('shell.create', { zoneId: zone.id });

    await expect(
      // As an older build's daemon, which brings nothing back.
      restartDaemon(dataDir, {
        build: NEW_BUILD,
        start: () => void startTestDaemon(daemonOptions(dataDir, home, 'waiting', { build: OLD_BUILD, resumeAfterRestart: false })),
      }),
    ).rejects.toThrow('stopped the old daemon, but one from build aaaaaaa · 2026-10-01 started in its place, not this build\'s bbbbbbb · 2026-10-02, which may bring back nothing');
    const after = await connectDaemon(daemonPaths(dataDir).socket);
    onTestFinished(() => after.close());
    expect((await after.call('shell.list'))[0]!.stoppedPanes).toHaveLength(1);
  });

  it('says the old daemon was stopped when this build\'s does not start', async () => {
    const dataDir = tempDataDir();
    await startTestDaemon({ dataDir });

    await expect(restartDaemon(dataDir, { start: () => Promise.reject(new Error('daemon exited with code 1')) })).rejects.toThrow(
      /^stopped the old daemon, but this build's did not start: .*daemon exited with code 1/,
    );
  });

  it('carries on past an agent it cannot resume, and names it', async () => {
    const [dataDir, home] = [tempDataDir(), tempDataDir()];
    const client = await connectTestClient(await startTestDaemon(daemonOptions(dataDir, home, 'waiting')));
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Lost', name: 'Lost', ...SIZE });
    await untilState(recorder, agent.sessionId, 'waiting');
    await client.call('shell.create', { zoneId: zone.id });
    // Its worktree removed by hand: there is nowhere to resume it.
    rmSync(agent.cwd, { recursive: true, force: true });

    const result = await restartDaemon(dataDir, { start: () => void startTestDaemon(daemonOptions(dataDir, home, 'waiting')) });

    expect(result).toMatchObject({ status: 'restarted', agents: [], panes: 1, notResumed: [{ name: 'Lost', message: expect.any(String) }] });
  });
});

describe('detachedDaemonLaunch', () => {
  it('runs the same executable and script as this command, as the daemon, with the env cleaned', () => {
    expect(detachedDaemonLaunch('/data', '/App/MacOS/agent-board', ['/App/MacOS/agent-board', '/App/out/main/daemon.js', 'restart-daemon'], {
      PATH: '/repo/node_modules/.bin:/usr/bin',
      AGENT_BOARD_SOCKET: '/tmp/board.sock',
    })).toEqual({
      command: '/App/MacOS/agent-board',
      args: ['/App/out/main/daemon.js', 'daemon', '--data-dir', '/data'],
      env: { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' },
    });
  });
});

describe('agent-board restart-daemon', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('says what it restarted and resumed, and exits 0', async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir, build: OLD_BUILD }));
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    await client.call('shell.create', { zoneId: zone.id });

    const code = await runAgentBoardCli(['restart-daemon', '--data-dir', dataDir], {
      startDaemon: () => void startTestDaemon({ dataDir, build: NEW_BUILD, resumeAfterRestart: true }),
    });

    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^restarted the daemon: aaaaaaa · 2026-10-01 \(pid \d+\) → bbbbbbb · 2026-10-02 \(pid \d+\)\nresumed 1 shell pane$/),
    );
  });

  it('says there was nothing to restart when no daemon is running', async () => {
    await expect(runAgentBoardCli(['restart-daemon', '--data-dir', tempDataDir()], { startDaemon: () => {} })).resolves.toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no daemon is running'));
  });

  it('refuses, stopping nothing, inside a session of the daemon it would restart', async () => {
    const dataDir = tempDataDir();
    mkdirSync(dataDir, { recursive: true });
    // As in a board shell: the daemon owning the data dir is an ancestor of this process.
    writeFileSync(daemonPaths(dataDir).lock, String(process.ppid));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const start = vi.fn();

    await expect(runAgentBoardCli(['restart-daemon', '--data-dir', dataDir], { startDaemon: start })).resolves.toBe(1);
    expect(error).toHaveBeenCalledWith(RESTART_FROM_INSIDE);
    expect(start).not.toHaveBeenCalled();
  });

  it('exits 2 with usage without --data-dir', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(runAgentBoardCli(['restart-daemon'])).resolves.toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('agent-board restart-daemon --data-dir'));
  });
});
