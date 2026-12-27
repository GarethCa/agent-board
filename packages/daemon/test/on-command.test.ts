import { chmodSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { daemonPaths } from '../src/paths.ts';
import { BOARD_ERROR, waitsForYou, type Agent, type AgentUpdatedEvent, type DaemonEvent, type Harness, type HookEvent } from '../src/protocol.ts';
import { hashToken } from '../src/tokens.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** A command that runs until `done` appears in its folder, or 30 s pass, so it never outlives a test. */
const GATE = 'for i in $(seq 1 300); do [ -e done ] && exit 0; sleep 0.1; done';

/**
 * As `GATE`, but leaves `finished` behind, which only a command nothing ended does. It ignores Ctrl-C, which the fake's
 * terminal sends to its background commands too; the real CLIs run each in a process group of its own.
 */
const GATE_TO_END = 'trap "" INT; for i in $(seq 1 300); do [ -e done ] && break; sleep 0.1; done; touch finished';

/**
 * A daemon whose agents play the fake harnesses' `background` scenario, looking at the process table every 200 ms, or as given.
 * Claude's idle prompt lands a second after its turn ends, or as given, as real Claude's does a minute after: long after the first
 * look found the command.
 */
async function backgroundDaemon(backgroundPollMs = 200, scenario: 'background' | 'orchestrate' = 'background', idleNotifyMs = 1_000) {
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario, home: tempDataDir(), idleNotifyMs }),
    backgroundPollMs,
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
  const spawn = (harness: Harness, prompt = GATE) => client.call('agent.spawn', { zoneId: zone.id, harness, prompt, ...SIZE });
  const untilAgent = async (sessionId: string, match: (agent: Agent) => boolean, after = 0) =>
    (
      await recorder.waitFor(
        (e): e is AgentUpdatedEvent =>
          e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent) && recorder.events.indexOf(e) >= after,
      )
    ).agent;
  return { dataDir, daemon, client, recorder, zone, spawn, untilAgent };
}

/** Posts hook events as the agent `sessionId`, under a token put in the database: its `Bash` calls, unless the event says otherwise. */
function hooksAs(daemon: Awaited<ReturnType<typeof backgroundDaemon>>['daemon'], dataDir: string, sessionId: string) {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  db.prepare('UPDATE sessions SET hook_token_sha256 = ? WHERE id = ?').run(hashToken('known'), sessionId);
  db.close();
  return async (fields: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${daemon.hookPort}/hooks`, {
      method: 'POST',
      headers: { authorization: 'Bearer known' },
      body: JSON.stringify({ session_id: sessionId, tool_name: 'Bash', ...fields }),
    });
    expect(response.status).toBe(200);
  };
}

/** A `ps` first on PATH for this test that fails while `broken` is set, or once, and is the machine's own otherwise. */
function breakablePs() {
  const bin = tempDataDir();
  const flag = join(bin, 'broken');
  const once = join(bin, 'once');
  writeFileSync(join(bin, 'ps'), `#!/bin/sh\n[ -e '${flag}' ] && exit 1\n[ -e '${once}' ] && rm '${once}' && exit 1\nexec /bin/ps "$@"\n`);
  chmodSync(join(bin, 'ps'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  return {
    setBroken: (broken: boolean) => (broken ? writeFileSync(flag, '') : rmSync(flag, { force: true })),
    failOnce: () => writeFileSync(once, ''),
    failedOnce: () => !existsSync(once),
  };
}

/** A `PATH` for this test with all that is on it but `ps`, as on a slim Linux image. */
function withoutPs() {
  const bin = tempDataDir();
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    if (!existsSync(folder)) continue;
    // The first of a name on `PATH` wins, as it does for a shell.
    for (const name of readdirSync(folder)) {
      if (name === 'ps') continue;
      try {
        symlinkSync(join(folder, name), join(bin, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }
  vi.stubEnv('PATH', bin);
  onTestFinished(() => void vi.unstubAllEnvs());
}

/** Lets the agent's `GATE_TO_END` go, and waits for it to end by itself: nothing ended it before. */
async function expectStillRan(agent: Agent) {
  expect(existsSync(join(agent.worktree, 'finished'))).toBe(false);
  writeFileSync(join(agent.worktree, 'done'), '');
  await vi.waitFor(() => expect(existsSync(join(agent.worktree, 'finished'))).toBe(true), { timeout: 5_000 });
}

/** The states an agent went through, as clients heard them, without repeats. */
function statesOf(events: DaemonEvent[], sessionId: string) {
  const states: string[] = [];
  for (const event of events) {
    if (event.type === 'agent.updated' && event.agent.sessionId === sessionId && states.at(-1) !== event.agent.state) states.push(event.agent.state);
  }
  return states;
}

describe('an agent on a command it left running in the background', () => {
  it("shows Claude's command and when it started, out of Needs you, until the command ends and its next turn starts", async () => {
    const { recorder, spawn, untilAgent } = await backgroundDaemon();
    const before = Date.now();
    const agent = await spawn('claude');

    const onCommand = await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    expect(onCommand.commands).toEqual([{ command: GATE, startedAt: expect.any(String) }]);
    expect(Date.parse(onCommand.commands[0]!.startedAt)).toBeGreaterThanOrEqual(before - 1_000);
    expect(waitsForYou(onCommand, 'turns')).toBe(false);

    // Its idle prompt fired after its turn: it still doesn't wait for you while the command runs.
    const idlePrompt = await recorder.waitFor(
      (e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'Notification',
    );
    const after = recorder.events.indexOf(idlePrompt);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(statesOf(recorder.events.slice(after), agent.sessionId).filter((state) => state !== 'on-command')).toEqual([]);

    // The command ends a second before Claude's turn reporting it sends a hook: idle meanwhile, never waiting for you.
    writeFileSync(join(agent.worktree, 'done'), '');
    const next = await untilAgent(agent.sessionId, (a) => a.lastMessage === 'The command finished.');
    expect(next).toMatchObject({ state: 'idle', commands: [] });
    expect(statesOf(recorder.events, agent.sessionId)).toEqual(['starting', 'thinking', 'running', 'thinking', 'on-command', 'idle']);
  });

  it("lists Claude's shell while its turn still runs, and takes it off once it has ended", async () => {
    const { client, spawn, untilAgent } = await backgroundDaemon(200, 'orchestrate');
    const agent = await spawn('claude', `Background, then work on: ${GATE}`);

    const working = await untilAgent(agent.sessionId, (a) => a.shells.length > 0);
    expect(working.shells).toEqual([{ toolUseId: expect.stringMatching(/^toolu_/), command: GATE, startedAt: expect.any(String) }]);
    // A working agent is not on a command, whatever it left running.
    expect(working.commands).toEqual([]);
    expect(['thinking', 'running']).toContain(working.state);

    writeFileSync(join(agent.worktree, 'done'), '');
    // One its hooks named in the last seconds stays listed, as it may not have started when the process table was read.
    const done = await untilAgent(agent.sessionId, (a) => a.lastMessage === 'The command finished while I worked.' && a.shells.length === 0);
    // Its idle prompt has fired by then: with nothing running, it waits for you.
    expect(done).toMatchObject({ state: 'waiting', commands: [] });

    // Its chat reads how the shell ended, in the turn it ended in.
    const { toolUseId } = working.shells[0]!;
    await vi.waitFor(async () => {
      const { entries } = await client.call('agent.transcript', { sessionId: agent.sessionId });
      expect(entries).toContainEqual(expect.objectContaining({ kind: 'notified', shell: { toolUseId, outcome: 'finished', exitCode: 0 } }));
      expect(entries).toContainEqual(expect.objectContaining({ kind: 'tool-result', id: toolUseId, background: { taskId: expect.any(String) } }));
    });
  });

  it('is never told of as idle when its next turn opens on another background command', async () => {
    const { dataDir, daemon, recorder, spawn, untilAgent } = await backgroundDaemon(200, 'background', 60_000);
    const agent = await spawn('claude');
    // Seen running by a read, not only named by its hooks.
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    await new Promise((resolve) => setTimeout(resolve, 600));

    const post = hooksAs(daemon, dataDir, agent.sessionId);
    const mark = recorder.events.length;
    // A turn that takes up a command's report has no `UserPromptSubmit`.
    await post({ hook_event_name: 'PreToolUse', tool_use_id: 'toolu_next', tool_input: { command: 'pnpm dev', run_in_background: true } });
    await untilAgent(agent.sessionId, (a) => a.shells.some((each) => each.toolUseId === 'toolu_next'), mark);
    expect(new Set(statesOf(recorder.events.slice(mark), agent.sessionId))).toEqual(new Set(['running']));
  });

  it("finds a Codex agent's command from its process tree, and falls back to idle once nothing runs, its turn long over", async () => {
    const { recorder, spawn, untilAgent } = await backgroundDaemon();
    const agent = await spawn('codex');

    const onCommand = await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    expect(onCommand.commands).toEqual([{ command: GATE, startedAt: expect.any(String) }]);

    const mark = recorder.events.length;
    writeFileSync(join(agent.worktree, 'done'), '');
    // No turn follows: the command's end alone takes it off.
    const idle = await untilAgent(agent.sessionId, (a) => a.state === 'idle', mark);
    expect(idle.commands).toEqual([]);
    expect(recorder.events.slice(mark).some((e) => e.type === 'hook' && e.sessionId === agent.sessionId)).toBe(false);
  });

  it('is not paused while the process table cannot be read, and shows its command again once it can', async () => {
    const ps = breakablePs();
    ps.setBroken(true);
    const { client, recorder, spawn, untilAgent } = await backgroundDaemon();
    const agent = await spawn('claude');
    // Its hooks' word alone shows the command, until reads have failed for a while.
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    const hidden = await untilAgent(agent.sessionId, (a) => a.commands.length === 0, recorder.events.length);
    expect(hidden.endedAt).toBeNull();
    await expect(client.call('agent.pause', { sessionId: agent.sessionId })).rejects.toMatchObject({
      message: expect.stringContaining("the list of running processes couldn't be read"),
    });

    const mark = recorder.events.length;
    ps.setBroken(false);
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command', mark);
    await expect(client.call('agent.pause', { sessionId: agent.sessionId })).rejects.toMatchObject({
      message: expect.stringContaining('a command it left running still runs'),
    });
    writeFileSync(join(agent.worktree, 'done'), '');
    await untilAgent(agent.sessionId, (a) => a.lastMessage === 'The command finished.');
  }, 20_000);

  it('is paused though the first read for its pause fails, as a second one works', async () => {
    const ps = breakablePs();
    ps.setBroken(true);
    // No poll in this test: only the ends of turns and the pause read.
    const { client, spawn, untilAgent } = await backgroundDaemon(60_000);
    const agent = await spawn('claude');
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    writeFileSync(join(agent.worktree, 'done'), '');
    await untilAgent(agent.sessionId, (a) => a.lastMessage === 'The command finished.' && a.state === 'idle');
    // Let the read its turn's end started fail first.
    await new Promise((resolve) => setTimeout(resolve, 500));
    ps.failOnce();
    ps.setBroken(false);
    expect(await client.call('agent.pause', { sessionId: agent.sessionId })).toMatchObject({ state: 'hibernated' });
    expect(ps.failedOnce()).toBe(true);
  }, 20_000);

  it('stays up as its board pauses while the process table cannot be read, and is paused once it can, with no turn of its own', async () => {
    const ps = breakablePs();
    ps.setBroken(true);
    const { client, recorder, zone, spawn, untilAgent } = await backgroundDaemon();
    const agent = await spawn('claude');
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    // Its last turn: the command's end. Its record stays, as no read has worked.
    writeFileSync(join(agent.worktree, 'done'), '');
    await untilAgent(agent.sessionId, (a) => a.lastMessage === 'The command finished.' && a.state === 'idle');
    await client.call('boards.setPaused', { id: zone.boardId, paused: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)?.state).not.toBe('hibernated');

    const mark = recorder.events.length;
    ps.setBroken(false);
    await untilAgent(agent.sessionId, (a) => a.state === 'hibernated', mark);
    expect(recorder.events.slice(mark).some((e) => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'UserPromptSubmit')).toBe(false);
  }, 20_000);
});

describe('removing an agent another did not start, unasked, with a command it left running', () => {
  /** Another agent of the user's, which removes `sessionId` as its CLI does. */
  async function remover({ daemon, client, recorder, spawn }: Awaited<ReturnType<typeof backgroundDaemon>>) {
    const agent = await spawn('claude', 'Print your board identity');
    await client.call('session.attach', { sessionId: agent.sessionId });
    const token = (await recorder.waitForMatch(agent.sessionId, /identity:([A-Za-z0-9_-]+):end/))[1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    return (sessionId: string) => connection.call('orchestrator.close', { token, sessionId, remove: true });
  }
  const UNREAD = { code: BOARD_ERROR.outOfScope, message: expect.stringMatching(/the list of running processes couldn't be read.*--remove --ask/) };

  it.each(['claude', 'codex'] as const)('is refused while the process table cannot be read, and goes once it can and nothing runs (%s)', async (harness) => {
    const ps = breakablePs();
    const setup = await backgroundDaemon(200, 'orchestrate');
    const { client, recorder, spawn, untilAgent } = setup;
    const remove = await remover(setup);
    const agent = await spawn(harness, `Background, then work until interrupted: ${GATE_TO_END}`);
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'PostToolUse');
    ps.setBroken(true);
    const mark = recorder.events.length;
    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    // Its tile shows no command, for want of a read that works.
    await untilAgent(agent.sessionId, (a) => a.state === 'idle' && a.commands.length === 0, mark);
    await expect(remove(agent.sessionId)).rejects.toMatchObject(UNREAD);

    ps.setBroken(false);
    await expect(remove(agent.sessionId)).rejects.toMatchObject({ message: expect.stringContaining('a command it left running still runs') });
    await expectStillRan(agent);
    rmSync(join(agent.worktree, 'done'));
    rmSync(join(agent.worktree, 'finished'));
    await vi.waitFor(() => expect(remove(agent.sessionId)).resolves.toBeNull(), { timeout: 10_000, interval: 300 });
    expect((await client.call('agent.list')).map((each) => each.sessionId)).not.toContain(agent.sessionId);
  }, 30_000);

  it.each(['claude', 'codex'] as const)('is refused on a machine with no ps, to be asked of the user (%s)', async (harness) => {
    withoutPs();
    const setup = await backgroundDaemon(200, 'orchestrate');
    const { client, recorder, spawn, untilAgent } = setup;
    const remove = await remover(setup);
    const agent = await spawn(harness, `Background, then work until interrupted: ${GATE_TO_END}`);
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'PostToolUse');
    const mark = recorder.events.length;
    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    await untilAgent(agent.sessionId, (a) => a.state === 'idle' && a.commands.length === 0, mark);
    await expect(remove(agent.sessionId)).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message: expect.stringMatching(/this machine has no list of running processes.*Waiting won't change that.*--remove --ask/),
    });
    await expectStillRan(agent);
  }, 30_000);
});

describe('an agent whose turn was cut short with a command it left running', () => {
  const STILL_RUNS = { message: expect.stringContaining('a command it left running still runs') };

  it('is not paused once its turn failed, shows the command while still showing the failure, and is paused once it ends', async () => {
    const { client, recorder, spawn, untilAgent } = await backgroundDaemon(200, 'orchestrate');
    const agent = await spawn('claude', `Background, then fail: ${GATE_TO_END}`);

    const failed = await untilAgent(agent.sessionId, (a) => a.state === 'failed');
    expect(failed.commands).toEqual([{ command: GATE_TO_END, startedAt: expect.any(String) }]);
    await expect(client.call('agent.pause', { sessionId: agent.sessionId })).rejects.toMatchObject(STILL_RUNS);

    const mark = recorder.events.length;
    await expectStillRan(agent);
    await untilAgent(agent.sessionId, (a) => a.commands.length === 0, mark);
    expect(statesOf(recorder.events, agent.sessionId)).not.toContain('on-command');
    expect(await client.call('agent.pause', { sessionId: agent.sessionId })).toMatchObject({ state: 'hibernated' });
  }, 20_000);

  it('shows the command while it waits out its usage limit', async () => {
    const { spawn, untilAgent } = await backgroundDaemon(200, 'orchestrate');
    const agent = await spawn('claude', `Background, then hit the rate limit: ${GATE_TO_END}`);
    const limited = await untilAgent(agent.sessionId, (a) => a.state === 'rate-limited');
    expect(limited.commands).toEqual([{ command: GATE_TO_END, startedAt: expect.any(String) }]);
    await expectStillRan(agent);
  }, 20_000);

  it.each(['claude', 'codex'] as const)('is not paused straight after an interrupt (%s)', async (harness) => {
    // No poll in this test: only what the interrupt and the pause look for.
    const { client, recorder, spawn } = await backgroundDaemon(60_000, 'orchestrate');
    const agent = await spawn(harness, `Background, then work until interrupted: ${GATE_TO_END}`);
    // Its turn goes on past the command's call, which returns at once.
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'PostToolUse');

    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    await expect(client.call('agent.pause', { sessionId: agent.sessionId })).rejects.toMatchObject(STILL_RUNS);
    await expectStillRan(agent);
  }, 20_000);

  /** A Claude agent interrupted with a command running, shown `on-command`, and hooks posted as its own. */
  async function interruptedOnCommand() {
    const setup = await backgroundDaemon(200, 'orchestrate', 60_000);
    const { dataDir, daemon, client, recorder, spawn, untilAgent } = setup;
    const agent = await spawn('claude', `Background, then work until interrupted: ${GATE_TO_END}`);
    const { payload } = await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'PostToolUse');
    const promptId = payload.prompt_id;
    expect(promptId).toEqual(expect.any(String));
    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    await untilAgent(agent.sessionId, (a) => a.state === 'on-command');
    // Seen running by a read, not only named by its hooks.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.state).toBe('on-command');

    const post = hooksAs(daemon, dataDir, agent.sessionId);
    const nextCommand = (prompt: string, toolUseId: string) =>
      post({ hook_event_name: 'PreToolUse', prompt_id: prompt, tool_use_id: toolUseId, tool_input: { command: 'pnpm dev', run_in_background: true } });
    const state = async () => (await client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.state;
    return { ...setup, agent, promptId, post, nextCommand, state };
  }

  it("is running, never idle, when a turn that takes up a command's report opens on another after an interrupt", async () => {
    const { recorder, untilAgent, agent, nextCommand } = await interruptedOnCommand();
    const mark = recorder.events.length;
    // Such a turn has no `UserPromptSubmit`, only a prompt id of its own.
    await nextCommand('report', 'toolu_next');
    await untilAgent(agent.sessionId, (a) => a.shells.some((each) => each.toolUseId === 'toolu_next'), mark);
    expect(new Set(statesOf(recorder.events.slice(mark), agent.sessionId))).toEqual(new Set(['running']));
  }, 20_000);

  it("stays on its command when a hook of the interrupted turn lands late, in a turn that took up a report too", async () => {
    const { client, recorder, agent, promptId, post, nextCommand, state } = await interruptedOnCommand();
    const late = { hook_event_name: 'PostToolUse', prompt_id: promptId, tool_use_id: 'toolu_late', tool_input: { command: 'ls' }, tool_response: {} };
    const mark = recorder.events.length;
    await post(late);
    expect(await state()).toBe('on-command');

    await nextCommand('report', 'toolu_next');
    expect(await state()).toBe('running');
    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    const cut = recorder.events.length;
    await post(late);
    await post({ ...late, prompt_id: 'report' });
    // Past a few reads of the process table: neither turn comes back.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await state()).toBe('on-command');
    expect(statesOf(recorder.events.slice(mark, cut), agent.sessionId)).not.toContain('thinking');
    expect(statesOf(recorder.events.slice(cut), agent.sessionId)).not.toContain('running');
    expect(statesOf(recorder.events.slice(cut), agent.sessionId)).not.toContain('thinking');

    await nextCommand('next report', 'toolu_third');
    expect(await state()).toBe('running');
  }, 20_000);

  it('is paused with nothing running, its turn failed or interrupted', async () => {
    const { client, recorder, spawn, untilAgent } = await backgroundDaemon(60_000, 'orchestrate');
    const failed = await spawn('claude', 'Work slowly, then fail');
    const interrupted = await spawn('codex', 'Work until interrupted');
    // Codex shows as running before its turn has started.
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === interrupted.sessionId && e.event === 'UserPromptSubmit');
    await client.call('agent.interrupt', { sessionId: interrupted.sessionId });
    expect(await client.call('agent.pause', { sessionId: interrupted.sessionId })).toMatchObject({ state: 'hibernated' });
    await untilAgent(failed.sessionId, (a) => a.state === 'failed');
    expect(await client.call('agent.pause', { sessionId: failed.sessionId })).toMatchObject({ state: 'hibernated' });
  }, 20_000);

  it('keeps a Codex agent up while the process table cannot be read, as only that names its commands', async () => {
    const ps = breakablePs();
    const { client, recorder, spawn } = await backgroundDaemon(60_000, 'orchestrate');
    const agent = await spawn('codex', 'Work until interrupted');
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'UserPromptSubmit');
    ps.setBroken(true);
    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    await expect(client.call('agent.pause', { sessionId: agent.sessionId })).rejects.toMatchObject({
      message: expect.stringContaining("the list of running processes couldn't be read"),
    });
    ps.setBroken(false);
    expect(await client.call('agent.pause', { sessionId: agent.sessionId })).toMatchObject({ state: 'hibernated' });
  }, 20_000);

  it.each([
    ['before its idle prompt', 'failed'],
    ['after its idle prompt', 'waiting'],
  ] as const)('pauses with its board once the command its failed turn left running ends, %s', async (_when, state) => {
    const { client, recorder, zone, spawn, untilAgent } = await backgroundDaemon(200, 'orchestrate', state === 'failed' ? 60_000 : 1_000);
    const agent = await spawn('claude', `Background, then fail: ${GATE_TO_END}`);
    await untilAgent(agent.sessionId, (a) => a.state === state && a.commands.length > 0);
    await client.call('boards.setPaused', { id: zone.boardId, paused: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const mark = recorder.events.length;
    await expectStillRan(agent);
    await untilAgent(agent.sessionId, (a) => a.state === 'hibernated', mark);
  }, 20_000);

  it('is not paused with its board as its command ends after a turn that ended on a question, but once its next turn ends', async () => {
    const { client, recorder, zone, spawn, untilAgent } = await backgroundDaemon(200, 'orchestrate');
    const agent = await spawn('claude', `Background, then ask: ${GATE_TO_END}`);
    await untilAgent(agent.sessionId, (a) => a.commands.length > 0);
    await client.call('boards.setPaused', { id: zone.boardId, paused: true });
    const mark = recorder.events.length;
    await expectStillRan(agent);
    await untilAgent(agent.sessionId, (a) => a.commands.length === 0, mark);
    // Claude takes up the command's end in a turn of its own, which a pause now would cut off.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(statesOf(recorder.events, agent.sessionId)).not.toContain('hibernated');

    await client.call('session.write', { sessionId: agent.sessionId, data: 'go on\r' });
    await untilAgent(agent.sessionId, (a) => a.state === 'hibernated', mark);
  }, 20_000);
});
