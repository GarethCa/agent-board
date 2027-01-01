// The Captain (ADR-0019): one agent per board, started only by the user, in a folder of its own.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { daemonPaths } from '../src/paths.ts';
import { masterPosition } from '../src/master.ts';
import { BOARD_ERROR, TILE_SLOT, type Agent } from '../src/protocol.ts';
import { connectTestClient, insertFakeSession, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** A daemon whose agents play the `orchestrate` scenario for every message, so the master can be told to print its token. */
async function masterDaemon() {
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, repeat: true }),
  });
  const client = await connectTestClient(daemon);
  return { daemon, client, recorder: recordEvents(client), dataDir };
}

type Setup = Awaited<ReturnType<typeof masterDaemon>>;

/** The agent once `match` holds for it, as the daemon lists it. */
async function until(client: Setup['client'], sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  for (let tries = 0; tries < 200; tries++) {
    const agent = (await client.call('agent.list')).find((each) => each.sessionId === sessionId);
    if (agent !== undefined && match(agent)) return agent;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`agent ${sessionId} never matched`);
}

const atPrompt = (agent: Agent) => agent.state === 'idle' || agent.state === 'waiting';

/** Connects as the agent `sessionId`, told `Print your board identity`: its board token presented, as its CLI does. */
async function sideOf({ daemon, client, recorder }: Setup, sessionId: string) {
  await client.call('session.attach', { sessionId });
  await recorder.waitForText(sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
  const connection = await connectTestClient(daemon);
  await connection.call('board.identify', { token });
  return { token, connection };
}

/** Starts the master, lets its first turn end, then has it print its board token, and connects as it. */
async function masterSide(setup: Setup) {
  const master = await setup.client.call('master.start', SIZE);
  await until(setup.client, master.sessionId, atPrompt);
  await setup.client.call('agent.answer', { sessionId: master.sessionId, text: 'Print your board identity' });
  return { master, ...(await sideOf(setup, master.sessionId)) };
}

describe('the Captain', () => {
  it('starts loose on the board left of the zones, in a folder of its own with no repo or branch', async () => {
    const { client, dataDir } = await masterDaemon();
    await client.call('zone.add', { path: tempRepo(), x: 400, y: 200, name: 'web' });
    await client.call('zone.addUnbound', { name: 'docs', x: 1200, y: -100 });

    const master = await client.call('master.start', SIZE);

    expect(master).toMatchObject({
      master: true,
      zoneId: null,
      spawnedBy: null,
      orphanedFrom: null,
      huddle: null,
      huddleChat: false,
      ownsWorktree: false,
      branch: '',
      harness: 'claude',
      model: 'opus',
      name: 'Captain',
    });
    expect(master.position).toMatchObject({ x: 400 - TILE_SLOT.width - 80, y: -100 });
    expect(realpathSync(master.cwd)).toBe(realpathSync(join(dataDir, 'master')));
    expect(existsSync(join(dataDir, 'master', '.git'))).toBe(false);
  });

  it('loads a master tile still named from before the Captain as the same Captain, and leaves a name the user chose', async () => {
    const dataDir = tempDataDir();
    const options = { dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir() }) };
    const rename = (sessionId: string, name: string) => {
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      db.prepare('UPDATE agents SET name = ? WHERE session_id = ?').run(name, sessionId);
      db.close();
    };
    const first = await startTestDaemon(options);
    const master = await (await connectTestClient(first)).call('master.start', SIZE);
    await first.stop();
    rename(master.sessionId, 'Board master');

    const second = await startTestDaemon(options);
    const client = await connectTestClient(second);
    const renamed = (await client.call('agent.list')).filter((agent) => agent.master);
    expect(renamed.map((agent) => [agent.sessionId, agent.name])).toEqual([[master.sessionId, 'Captain']]);
    expect((await client.call('master.start', SIZE)).sessionId).toBe(master.sessionId);
    await second.stop();
    rename(master.sessionId, 'Chief');

    const third = await startTestDaemon(options);
    const kept = (await (await connectTestClient(third)).call('agent.list')).find((agent) => agent.master);
    expect(kept).toMatchObject({ sessionId: master.sessionId, name: 'Chief' });
  });

  it('is one per board: starting it again, or twice at once, gives the same agent', async () => {
    const { client } = await masterDaemon();

    const [first, second] = await Promise.all([client.call('master.start', SIZE), client.call('master.start', SIZE)]);
    const again = await client.call('master.start', { ...SIZE, harness: 'codex' });

    expect(second.sessionId).toBe(first.sessionId);
    expect(again).toMatchObject({ sessionId: first.sessionId, harness: 'claude' });
    expect((await client.call('agent.list')).filter((agent) => agent.master)).toHaveLength(1);
  });

  it('is started anew once the old one is deleted', async () => {
    const { client } = await masterDaemon();
    const first = await client.call('master.start', SIZE);

    await client.call('agent.delete', { sessionId: first.sessionId, force: true });
    const next = await client.call('master.start', SIZE);

    expect(next.sessionId).not.toBe(first.sessionId);
    expect(next.master).toBe(true);
  });

  it("is the user's to start: a board token's connection is refused it", async () => {
    const { daemon, client, recorder } = await masterDaemon();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });

    await expect(connection.call('master.start', SIZE)).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
    expect((await client.call('agent.list')).some((each) => each.master)).toBe(false);
  });

  it("can be moved into a zone, and stays the Captain there", async () => {
    const { client } = await masterDaemon();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const master = await client.call('master.start', SIZE);

    await client.call('agent.move', { sessionId: master.sessionId, zoneId: zone.id, x: 40, y: 40 });

    expect((await client.call('agent.list')).find((agent) => agent.master)).toMatchObject({ zoneId: zone.id, master: true });
  });

  it("routes a request to a zone's orchestrator: starts one in a zone with none and sends to it, and sends to one the user started too", async () => {
    const setup = await masterDaemon();
    const { client } = setup;
    const web = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const docs = await client.call('zone.add', { path: tempRepo('docs'), x: 2000, y: 0, name: 'docs' });
    const handStarted = await client.call('agent.spawn', { zoneId: web.id, role: 'orchestrator', name: 'web lead', ...SIZE });
    await until(client, handStarted.sessionId, atPrompt);
    const { master, token, connection } = await masterSide(setup);

    // A zone's lead the user started is sent the request as any other.
    await client.call('session.attach', { sessionId: handStarted.sessionId });
    await connection.call('orchestrator.send', { token, sessionId: handStarted.sessionId, text: 'Fix the flaky merge-gate test' });
    await setup.recorder.waitForText(handStarted.sessionId, 'Fix the flaky merge-gate test');

    // A zone with none: it starts one there, its own lead, and sends it the next request.
    const started = await connection.call('orchestrator.spawn', { token, zoneId: docs.id, role: 'orchestrator', prompt: 'Print your board identity' });
    // Its questions are the user's (ADR-0019), so the Captain never leads it in the status sense.
    expect(started).toMatchObject({ zoneId: docs.id, roleName: 'orchestrator', spawnedBy: master.sessionId, ledBy: null });
    await until(client, started.sessionId, atPrompt);
    await client.call('session.attach', { sessionId: started.sessionId });
    await connection.call('orchestrator.send', { token, sessionId: started.sessionId, text: 'Fix the docs build' });
    await setup.recorder.waitForText(started.sessionId, 'Fix the docs build');
  });

  it("is not woken by its crew's finishes, as nothing in the app wakes it, while another lead is", async () => {
    const setup = await masterDaemon();
    const { client } = setup;
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const { master, token, connection } = await masterSide(setup);
    const ofCaptain = await connection.call('orchestrator.spawn', { token, zoneId: zone.id, role: 'orchestrator', prompt: 'Print your board identity' });
    const captainsMember = await sideOf(setup, ofCaptain.sessionId);

    // Another lead, the user's, with a member of its own: its finish shows the crew's finishes are told.
    const lead = await client.call('agent.spawn', { zoneId: zone.id, role: 'orchestrator', name: 'web lead', ...SIZE });
    await until(client, lead.sessionId, atPrompt);
    await client.call('agent.answer', { sessionId: lead.sessionId, text: 'Print your board identity' });
    const leadSide = await sideOf(setup, lead.sessionId);
    const ofLead = await leadSide.connection.call('orchestrator.spawn', { token: leadSide.token, prompt: 'Print your board identity', name: 'lead member' });
    const leadsMember = await sideOf(setup, ofLead.sessionId);
    await until(client, ofCaptain.sessionId, atPrompt);
    await until(client, ofLead.sessionId, atPrompt);

    await captainsMember.connection.call('board.setStatus', { token: captainsMember.token, summary: 'Docs build fixed', done: true });
    await leadsMember.connection.call('board.setStatus', { token: leadsMember.token, summary: 'Login test fixed', done: true });

    await setup.recorder.waitForText(lead.sessionId, 'finished: Login test fixed');
    expect(setup.recorder.screenText(master.sessionId)).not.toMatch(/\) finished[.:]/);
  });

  it('lets an agent read the usage its status line reported', async () => {
    const setup = await masterDaemon();
    const { daemon, dataDir } = setup;
    const { token, connection } = await masterSide(setup);
    // A Claude agent's status line posts the reading.
    insertFakeSession(dataDir, { id: 'reader', hookToken: 'reader-token' });
    const posted = await fetch(`http://127.0.0.1:${daemon.hookPort}/usage`, {
      method: 'POST',
      headers: { authorization: 'Bearer reader-token' },
      body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 96, resets_at: Date.now() / 1000 + 3600 } } }),
    });
    expect(posted.status).toBe(200);
    expect(await connection.call('usage.get', { token })).toMatchObject({ fiveHour: { usedPercent: 96 }, stale: false });
  });

  it('leaves the questions and plans of the leads it starts to the user: it can neither answer nor approve them', async () => {
    const setup = await masterDaemon();
    const { client } = setup;
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const { token, connection } = await masterSide(setup);
    const startLead = async (name: string) => {
      const agent = await connection.call('orchestrator.spawn', { token, zoneId: zone.id, role: 'orchestrator', name, noTemplate: true, prompt: 'Print your board identity' });
      const side = await sideOf(setup, agent.sessionId);
      // Its token is on its screen before its turn ends, and a turn's end withdraws the question or plan it waits on.
      await until(client, agent.sessionId, atPrompt);
      return { agent, ...side };
    };
    const asker = await startLead('asker');
    const planner = await startLead('planner');

    // Held for the user, as a top-level agent's are: not a flag to the master.
    void asker.connection.call('board.ask', { token: asker.token, question: 'Rewrite the merge gate?', options: ['Yes', 'No'] }).catch(() => {});
    const asking = await until(client, asker.agent.sessionId, (agent) => agent.ask !== null);
    expect(asking.flag).toBeNull();
    void planner.connection.call('board.presentPlan', { token: planner.token, title: 'Drop the old gate', body: '1. Delete it.', format: 'markdown' }).catch(() => {});
    const planning = await until(client, planner.agent.sessionId, (agent) => agent.plan !== null);
    expect(planning.flag).toBeNull();

    // The master can't settle either: a message is kept for after the user answers, never typed into the question or
    // plan, and the user's own answer and decision are refused it.
    expect(await connection.call('orchestrator.send', { token, sessionId: asking.sessionId, text: 'Go ahead' })).toMatchObject({
      delivery: 'queued-after-turn',
      messagesWaiting: 1,
      ask: { id: asking.ask!.id },
    });
    expect(await connection.call('orchestrator.send', { token, sessionId: planning.sessionId, text: 'Go ahead' })).toMatchObject({
      delivery: 'queued-after-turn',
      messagesWaiting: 1,
      plan: { id: planning.plan!.id },
    });
    await expect(connection.call('ask.answer', { sessionId: asking.sessionId, askId: asking.ask!.id, answer: { option: 0 } })).rejects.toMatchObject({
      code: BOARD_ERROR.notAllowed,
    });
    await expect(connection.call('plan.decide', { sessionId: planning.sessionId, planId: planning.plan!.id, outcome: 'approved' })).rejects.toMatchObject({
      code: BOARD_ERROR.notAllowed,
    });
  });

  it("isn't made by a role: an agent started with the role master is an ordinary agent", async () => {
    const { client } = await masterDaemon();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });

    const agent = await client.call('agent.spawn', { zoneId: zone.id, role: 'master', ...SIZE });

    expect(agent).toMatchObject({ master: false, roleName: 'master' });
  });

  it('flags the user, not a lead, with what it asks for', async () => {
    const { client } = await masterDaemon();
    const master = await client.call('master.start', SIZE);
    await until(client, master.sessionId, atPrompt);

    await client.call('session.write', { sessionId: master.sessionId, data: 'Flag: Which PR goes first?\r' });

    const flagged = await until(client, master.sessionId, (agent) => agent.flag !== null);
    expect(flagged).toMatchObject({ master: true, flag: { to: 'user', reason: 'Which PR goes first?' } });
  });

  it('goes to the origin on a board with no zones', () => {
    expect(masterPosition([])).toEqual({ x: 0, y: 0 });
  });
});

describe('a message to the Captain', () => {
  it('comes from any agent, though the user started both, and waits for a busy Captain’s turn to end; steering it stays refused', async () => {
    const setup = await masterDaemon();
    const { client } = setup;
    const master = await client.call('master.start', SIZE);
    await until(client, master.sessionId, atPrompt);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 400, y: 200, name: 'kobo' });
    // A zone's lead the user started: the Captain never messaged it, so it has no reply path to answer by.
    const lead = await client.call('agent.spawn', { zoneId: zone.id, name: 'kobo lead', prompt: 'Print your board identity', ...SIZE });
    const { token, connection } = await sideOf(setup, lead.sessionId);
    await until(client, lead.sessionId, atPrompt);

    await client.call('session.attach', { sessionId: master.sessionId });
    await client.call('agent.answer', { sessionId: master.sessionId, text: 'Work slowly' });
    await until(client, master.sessionId, (agent) => agent.state === 'running' || agent.state === 'thinking');
    expect(await connection.call('orchestrator.send', { token, sessionId: master.sessionId, text: 'Morning summary' })).toMatchObject({
      delivery: 'queued-after-turn',
      messagesWaiting: 1,
    });
    await until(client, master.sessionId, (agent) => atPrompt(agent) && agent.messagesWaiting === 0 && /Slow work done\.[\s\S]*Morning summary/.test(setup.recorder.screenText(master.sessionId)));

    // The Captain is told who it is from: it hears from leads all over the board.
    expect(setup.recorder.screenText(master.sessionId)).toContain(`[agent-board] From “kobo lead” (agent:${lead.sessionId.slice(0, 8)})`);
    expect(await connection.call('orchestrator.send', { token, sessionId: master.sessionId, text: 'One more thing' })).toMatchObject({ delivery: 'started' });
    await until(client, master.sessionId, atPrompt);
    // It reads the Captain as any agent, and removes it only by asking the user, finished or not.
    const id = { token, sessionId: master.sessionId };
    await expect(connection.call('orchestrator.read', id)).resolves.toBeDefined();
    await expect(connection.call('orchestrator.close', { ...id, remove: true })).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message: expect.stringMatching(/was not started by you, and it is the Captain\..*--remove --ask/),
    });
  }, 60_000);
});
