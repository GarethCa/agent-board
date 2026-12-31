import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv, type FakeHarnessEnvOptions, type FakeScenario } from '@agent-board/fake-harness';
import type { CredentialStore } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { DaemonRpcError, type DaemonClient } from '../src/client.ts';
import { claudeSettings } from '../src/agent-spawns.ts';
import { CONTINUE_LINE, LAUNCH_SETTINGS_IN_DATABASE_NOTICE } from '../src/agent-lifecycle.ts';
import { ANSWERS_DROPPED_FLAG } from '../src/agents.ts';
import { HOOK_TOKEN_ENV, HOOK_URL_ENV } from '../src/hook-forwarder.ts';
import { daemonPaths } from '../src/paths.ts';
import { isProcessAlive } from '../src/pid.ts';
import {
  AGENT_ERROR,
  MAX_NAME_LENGTH,
  RPC_ERROR,
  type Agent,
  type AgentState,
  type AgentUpdatedEvent,
  type DaemonEvent,
  type Harness,
  type HookEvent,
  type PermissionPrompt,
  type SessionExitedEvent,
} from '../src/protocol.ts';
import type { DaemonOptions } from '../src/daemon.ts';
import { QUIET_TURN_MS, readTranscriptTail, turnEndedInTranscript } from '../src/quiet-turns.ts';
import { readSender } from '../src/sender-marker.ts';
import { createFakeClock } from './fake-clock.ts';
import { newestPromptRecording, recordingBytes } from './startup-recordings.ts';
import { connectTestClient, git, isHook, recordEvents, startTestDaemon, tempDataDir, tempRepo, untilHook } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** A daemon whose agents run the fake claude with `scenario`, with their worktrees under a temp dir. */
async function agentDaemon(
  scenario: FakeScenario,
  options: Partial<Omit<FakeHarnessEnvOptions, 'scenario'>> &
    Pick<DaemonOptions, 'permissionHoldMs' | 'dialogTakeMs' | 'clock' | 'log' | 'credentials'> & { dataDir?: string } = {},
) {
  const { dataDir = tempDataDir(), permissionHoldMs, dialogTakeMs, clock, log, credentials, home = tempDataDir(), ...fakes } = options;
  const worktreesDir = tempDataDir();
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir,
    agentEnv: fakeHarnessEnv({ ...fakes, scenario, home, idleNotifyMs: fakes.idleNotifyMs ?? 200 }),
    permissionHoldMs,
    dialogTakeMs,
    clock,
    ...(log === undefined ? {} : { log }),
    ...(credentials === undefined ? {} : { credentials }),
  });
  const client = await connectTestClient(daemon);
  return { daemon, client, recorder: recordEvents(client), worktreesDir, dataDir, home };
}

const isAgentUpdate = (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated';

/** The states an agent's tile went through, as clients heard them, without repeats. */
function statesOf(events: DaemonEvent[], sessionId: string): AgentState[] {
  const states: AgentState[] = [];
  for (const event of events) {
    if (isAgentUpdate(event) && event.agent.sessionId === sessionId && states.at(-1) !== event.agent.state) {
      states.push(event.agent.state);
    }
  }
  return states;
}

/** Waits for the agent to reach `state` in an update after the first `after` events the recorder saw. */
async function untilState(
  recorder: ReturnType<typeof recordEvents>,
  sessionId: string,
  state: AgentState,
  after = 0,
): Promise<Agent> {
  const event = await recorder.waitFor(
    (e): e is AgentUpdatedEvent =>
      isAgentUpdate(e) && e.agent.sessionId === sessionId && e.agent.state === state && recorder.events.indexOf(e) >= after,
  );
  return event.agent;
}

async function addZone(client: DaemonClient, path: string) {
  return client.call('zone.add', { path, x: 0, y: 0 });
}

describe('Claude agents', () => {
  it('spawns claude in a new worktree and branch outside the repo', async () => {
    const { client, worktreesDir } = await agentDaemon('waiting');
    const repo = tempRepo('monorepo');
    const zone = await addZone(client, repo);

    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Fix the flaky tests', ...SIZE });

    expect(agent).toMatchObject({
      zoneId: zone.id,
      harness: 'claude',
      name: 'Fix the flaky tests',
      description: 'Fix the flaky tests',
      endedAt: null,
    });
    expect(agent.branch).toMatch(/^fix-the-flaky-tests-[0-9a-f]{6}$/);
    expect(dirname(dirname(agent.worktree))).toBe(worktreesDir);
    expect(basename(dirname(agent.worktree))).toMatch(/^monorepo-[0-9a-f]{8}$/);
    expect(basename(agent.worktree)).toBe(agent.branch);
    expect(agent.cwd).toBe(agent.worktree);
    expect(git(agent.worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(agent.branch);
    expect(git(repo, 'worktree', 'list')).toContain(agent.worktree);
    expect(await client.call('agent.list')).toEqual([expect.objectContaining({ sessionId: agent.sessionId })]);
    expect(await client.call('session.list')).toEqual([expect.objectContaining({ id: agent.sessionId, harness: 'claude', cwd: agent.cwd })]);
  });

  it('drives the tile state from its hooks: running → waiting → running → done', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });

    await untilState(recorder, agent.sessionId, 'waiting');
    const answered = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'SQLite\r' });
    await untilState(recorder, agent.sessionId, 'idle', answered);
    // EOF at the prompt ends the session, as Ctrl-D does in the real TUI.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    const done = await untilState(recorder, agent.sessionId, 'done');

    expect(statesOf(recorder.events, agent.sessionId)).toEqual([
      'starting', // spawned with its first prompt, whose turn has not begun; its SessionStart leaves it so
      'thinking', // the first prompt, typed at its prompt
      'idle',
      'waiting',
      'thinking', // the answer
      'running', // PreToolUse
      'thinking',
      'idle',
      'done',
    ]);
    // Each running came from a hook: the update follows the hook that caused it.
    const first = recorder.events.findIndex((e) => isAgentUpdate(e) && e.agent.state === 'running');
    expect(recorder.events.slice(0, first).some((e) => e.type === 'hook' && e.event === 'SessionStart')).toBe(true);
    // The tile keeps the task it was given, not the answer to its question.
    expect(done.description).toBe('Pick a database');
    await recorder.waitFor((e): e is SessionExitedEvent => e.type === 'session.exited' && e.sessionId === agent.sessionId);
    expect(await client.call('agent.list')).toEqual([expect.objectContaining({ state: 'done', endedAt: expect.any(String) })]);
  });

  it('shows the subagents its hooks report, from SubagentStart until SubagentStop finishes them with their result', async () => {
    const { client, recorder } = await agentDaemon('subagent');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Map the code', ...SIZE });
    expect(agent.subagents).toEqual([]);

    const started = await recorder.waitForAgent(agent.sessionId, (a) => a.subagents.length > 0);
    expect(started.subagents).toEqual([
      { id: expect.any(String), type: 'Explore', state: 'running', startedAt: expect.any(String), endedAt: null, result: null },
    ]);
    const finished = await recorder.waitForAgent(agent.sessionId, (a) => a.subagents[0]?.endedAt != null);
    expect(finished.subagents).toEqual([
      expect.objectContaining({ state: 'done', result: 'Sessions are created in src/daemon/sessions.ts.' }),
    ]);
    // Its parent kept the state its own hooks gave it.
    expect(finished.state).toBe('running');
    // It stays listed as it finished. What its transcript tells of it, its description and call, may be read just after.
    expect((await client.call('agent.list'))[0]!.subagents).toEqual(finished.subagents.map((each) => expect.objectContaining(each)));
  });

  it('authenticates its hooks with a token from its environment, never its command line', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });

    const start = await untilHook(recorder, agent.sessionId, 'SessionStart');

    expect(start.payload).toMatchObject({ session_id: agent.sessionId, cwd: agent.cwd });
    const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String((await client.call('session.list'))[0]!.pid)], {
      encoding: 'utf8',
    });
    expect(command).toContain('--settings');
    expect(command).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/);
  });

  it("keeps a Claude agent's task off its command line, typing it at its prompt once, before any message sent to it", async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const task = 'Run the vitest suite\n\nthen stop the vite dev server';
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: task, ...SIZE });
    // Sent before its session is up: queued, so nothing goes before the task.
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Also lint');
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual([task, 'Also lint']);
    const command = await commandLine(client, agent.sessionId);
    expect(command).toContain(agent.sessionId);
    expect(command).not.toMatch(/vite|dev server/);
  });

  it("offers a Claude agent's task on its tile, never typing it, while its session never says it is up, and types it on Send", async () => {
    const home = tempDataDir();
    // Its hooks never run, as with Claude Code's `disableAllHooks`: nothing says its session is up.
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: true }));
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { home, clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'starting', untypedPrompt: null });

    // Given up on as starting: its tile offers the task, still untyped.
    clock.advance(60_000);
    const offered = await recorder.waitForAgent(agent.sessionId, (a) => a.untypedPrompt === 'Tidy the docs' && a.state === 'idle');
    expect(offered.startup).toBeNull();
    // No hook ever came: the board can't follow its turns, and its tile says so.
    expect(offered.hooksSilent).toBe(true);
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');

    expect((await client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId })).untypedPrompt).toBeNull();
    await recorder.waitForText(agent.sessionId, '> Tidy the docs');
    await expect(client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId })).rejects.toThrow('has no first prompt waiting to be typed');
  });

  it('types a command at a clear prompt without Enter, and nothing after words the user typed there', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id);
    await recorder.waitForAgent(sessionId, (a) => a.state === 'idle');
    const type = (command: string) => client.call('agent.typeCommand', { sessionId, command });

    await client.call('session.write', { sessionId, data: 'fix the' });
    const refused = { typed: false, reason: 'something is already typed at its prompt, in its terminal' };
    expect(await type('/config')).toEqual(refused);
    await client.call('session.write', { sessionId, data: '\x15' });
    expect(await type('/config')).toEqual({ typed: true });
    // The command is a line of the user's now: a second is not typed after it.
    expect(await type('/usage')).toEqual(refused);
    for (const command of ['config', '/', '/config\r', '/config now']) await expect(type(command)).rejects.toThrow('command must be');
    expect(recorder.events.some(isHook(sessionId, 'UserPromptSubmit'))).toBe(false);
  });

  it('types a command at an agent in the middle of a turn', async () => {
    const { client, recorder } = await agentDaemon('output', { hangTool: true });
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id, 'Tidy the docs');
    await untilState(recorder, sessionId, 'running');
    expect(await client.call('agent.typeCommand', { sessionId, command: '/config' })).toEqual({ typed: true });
    await recorder.waitForText(sessionId, '/config');
  });

  it('types no command while a message is being typed at the agent, nor after it', async () => {
    const { client, recorder } = await agentDaemon('output', { hangTool: true });
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id);
    // Up, so a message sent now is typed now.
    await untilHook(recorder, sessionId, 'SessionStart');

    // Both reach the daemon together: the message is typed and waits to be entered, and the prompt reads as free.
    const [, command] = await Promise.all([
      client.call('agent.answer', { sessionId, text: 'Tidy the docs' }),
      client.call('agent.typeCommand', { sessionId, command: '/config' }),
    ]);
    expect(command).toEqual({ typed: false, reason: 'a message is being typed at its prompt. Try again in a moment' });
    await untilState(recorder, sessionId, 'running');
    const prompts = recorder.events.filter(isHook(sessionId, 'UserPromptSubmit')) as HookEvent[];
    expect(prompts.map((each) => each.payload.prompt)).toEqual(['Tidy the docs']);
    expect(recorder.screenText(sessionId)).not.toContain('/config');
  });

  it('types a command at a Codex agent at its prompt', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id, 'Tidy the docs', 'codex');
    await recorder.waitForAgent(sessionId, (a) => a.state === 'waiting' || a.state === 'idle');
    expect(await client.call('agent.typeCommand', { sessionId, command: '/status' })).toEqual({ typed: true });
    // As a paste, which a prompt of Codex's own that comes up just then drops: the terminal echoes its markers.
    await recorder.waitForText(sessionId, '[200~/status^[[201~');
  });

  it('types no command at a Codex agent whose session is not up yet, where a startup screen may take its keys', async () => {
    const { client, recorder } = await agentDaemon('output', { startScreen: 'folder-trust' });
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id, undefined, 'codex');
    await recorder.waitForText(sessionId, 'Trust this folder?');
    expect(await client.call('agent.typeCommand', { sessionId, command: '/status' })).toEqual({ typed: false, reason: "its session isn't up yet. Try again in a moment" });
  });

  it("answers no prompt of Codex's own, that no hook told of, with a message sent to it", async () => {
    const { client, recorder } = await agentDaemon('patch-permission', { losePermissionHooks: 1, rawInput: true });
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id, 'Change two files', 'codex');
    await recorder.waitForText(sessionId, 'esc to cancel');
    // Typed as keys its `a` would allow the files for the session, and its Enter allow the edit.
    await expect(client.call('agent.answer', { sessionId, text: 'Also tidy up' })).rejects.toThrow('has a prompt up in its terminal, to be answered there first');
    expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'running', permissions: [] });
    await client.call('session.write', { sessionId, data: 'y' });
    await recorder.waitForAgent(sessionId, (a) => a.permissions.length === 1);
    expect(recorder.screenText(sessionId)).not.toContain('Allowed these files for the session');
  });

  it("types no command into a prompt of Codex's own that no hook told of", async () => {
    const { client, recorder } = await agentDaemon('patch-permission', { losePermissionHooks: 1 });
    const zone = await addZone(client, tempRepo());
    const { sessionId } = await spawnAttached(client, zone.id, 'Change two files', 'codex');
    await recorder.waitForText(sessionId, 'esc to cancel');
    // As far as the board knows, it works on.
    expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'running', permissions: [] });
    expect(await client.call('agent.typeCommand', { sessionId, command: '/status' })).toEqual({ typed: false, reason: 'it is asking you something in its terminal' });

    // Still up, for the user to answer: the /status would have allowed its files for the session, with its `a`.
    await client.call('session.write', { sessionId, data: 'y' });
    await recorder.waitForAgent(sessionId, (a) => a.permissions.length === 1);
    expect(recorder.screenText(sessionId)).not.toContain('Allowed these files for the session');
  });

  it('says the board hears nothing from an agent given up on as starting with no hook, until its first hook', async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, noSessionStart: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'starting', hooksSilent: false });

    clock.advance(60_000);
    await recorder.waitForAgent(agent.sessionId, (a) => a.hooksSilent);

    const silentAt = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'Say hi\r' });
    await recorder.waitForAgent(agent.sessionId, (a) => !a.hooksSilent, silentAt);
    expect((await client.call('agent.list'))[0]!.hooksSilent).toBe(false);
  });

  it('keeps saying the board hears nothing from an agent with its hooks off through its Restart and a daemon restart', async () => {
    const home = tempDataDir();
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: true }));
    const dataDir = tempDataDir();
    const clock = createFakeClock(new Date());
    const first = await agentDaemon('output', { home, dataDir, clock });
    const zone = await addZone(first.client, tempRepo());
    const agent = await spawnAttached(first.client, zone.id, 'Tidy the docs');
    clock.advance(60_000);
    await first.recorder.waitForAgent(agent.sessionId, (a) => a.hooksSilent);

    // The warning's Restart, which stops it first: its hooks are still off, so it still says so, however long it runs.
    await first.client.call('agent.stop', { sessionId: agent.sessionId });
    const restarted = await first.client.call('agent.resume', { sessionId: agent.sessionId });
    expect(restarted).toMatchObject({ endedAt: null, hooksSilent: true });
    clock.advance(60_000);
    expect((await first.client.call('agent.list'))[0]!.hooksSilent).toBe(true);

    await first.daemon.stop();
    const second = await agentDaemon('output', { home, dataDir });
    const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });
    expect(resumed).toMatchObject({ endedAt: null, hooksSilent: true });
  });

  it('starts an agent with launch settings of its own, keeps them through a restart, and shows only their names', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const marks = tempDataDir();
    const first = join(marks, 'first');
    const agent = await client.call('agent.spawn', {
      zoneId: zone.id,
      prompt: 'Tidy the docs',
      launchSettings: { env: { FAKE_HARNESS_WRITE_ON_STOP: first }, settings: { outputStyle: 'Explanatory' } },
      ...SIZE,
    });
    const other = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the tests', ...SIZE });
    // Its values may be secrets: the board shows their names alone.
    expect(agent.launchSettings).toEqual({ env: ['FAKE_HARNESS_WRITE_ON_STOP'], settings: ['outputStyle'] });
    expect(JSON.stringify(await client.call('agent.list'))).not.toContain(first);
    expect(other.launchSettings).toBeNull();
    // A first turn ended, so its harness is up to catch the stop.
    await untilState(recorder, agent.sessionId, 'idle');
    await untilState(recorder, other.sessionId, 'idle');

    // New settings on a running agent stop it, its old env still in its process, and resume its conversation.
    const second = join(marks, 'second');
    const before = recorder.events.length;
    const restarted = await client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: { FAKE_HARNESS_WRITE_ON_STOP: second } } });
    expect(readFileSync(first, 'utf8')).toBe('written as it stopped\n');
    // Back at its prompt, its harness up again to catch the next stop.
    await untilState(recorder, agent.sessionId, 'waiting', before);
    expect(restarted).toMatchObject({ sessionId: agent.sessionId, endedAt: null, launchSettings: { env: ['FAKE_HARNESS_WRITE_ON_STOP'], settings: ['outputStyle'] } });

    // A plain restart launches it with the new env again; the other agent never had it.
    await client.call('agent.stop', { sessionId: agent.sessionId });
    await client.call('agent.stop', { sessionId: other.sessionId });
    // The harness writes its marker as it goes down, which can land just after the stop answers.
    await expect.poll(() => (existsSync(second) ? readFileSync(second, 'utf8') : undefined)).toBe('written as it stopped\n');
    expect(readdirSync(marks).sort()).toEqual(['first', 'second']);
    expect((await client.call('agent.resume', { sessionId: agent.sessionId })).launchSettings).toMatchObject({ env: ['FAKE_HARNESS_WRITE_ON_STOP'] });

    // `keepEnv` keeps a kept var the user can't see under a new one.
    const kept = await client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: { DISABLE_TELEMETRY: '1' } }, keepEnv: ['FAKE_HARNESS_WRITE_ON_STOP'] });
    expect(kept.launchSettings).toEqual({ env: ['FAKE_HARNESS_WRITE_ON_STOP', 'DISABLE_TELEMETRY'], settings: ['outputStyle'] });
    // Never past the size cap, with the ones it keeps: refused before anything is stored.
    await expect(client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { settings: { outputStyle: 'x'.repeat(2_000) } } })).rejects.toThrow(
      /with the ones it keeps/,
    );

    // An empty part clears it.
    const cleared = await client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: {}, settings: {} } });
    expect(cleared.launchSettings).toBeNull();
  });

  it('keeps launch settings in the keychain, never in the database, through a daemon restart, and deletes them with the agent', async () => {
    const credentials = createMemoryCredentialStore();
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir, credentials });
    const zone = await addZone(first.client, tempRepo());
    const marker = join(tempDataDir(), 'marker');
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the docs', launchSettings: { env: { FAKE_HARNESS_WRITE_ON_STOP: marker } }, ...SIZE });
    await untilState(first.recorder, agent.sessionId, 'idle');
    expect([...credentials.secrets.keys()]).toEqual([`launch-settings.${agent.sessionId}`]);
    await first.daemon.stop();
    await expect.poll(() => existsSync(marker)).toBe(true);
    rmSync(marker);
    const database = daemonPaths(dataDir).database;
    const files = readdirSync(dirname(database)).filter((name) => name.startsWith(basename(database)));
    expect(files.map((name) => readFileSync(join(dirname(database), name), 'latin1')).join('')).not.toContain(marker);

    // The next daemon reads them from the keychain, and launches it with them.
    const second = await agentDaemon('output', { dataDir, credentials });
    expect((await second.client.call('agent.resume', { sessionId: agent.sessionId })).launchSettings).toEqual({ env: ['FAKE_HARNESS_WRITE_ON_STOP'], settings: [] });
    await untilState(second.recorder, agent.sessionId, 'waiting');
    await second.client.call('agent.stop', { sessionId: agent.sessionId });
    await expect.poll(() => existsSync(marker)).toBe(true);

    await second.client.call('agent.delete', { sessionId: agent.sessionId, force: true });
    await expect.poll(() => credentials.secrets.size).toBe(0);
  });

  it("replaces or clears launch settings while the keychain can't give the old ones, and keeps them otherwise", async () => {
    const credentials = createMemoryCredentialStore();
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir, credentials });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the docs', launchSettings: { env: { DISABLE_TELEMETRY: '1' } }, ...SIZE });
    await untilState(first.recorder, agent.sessionId, 'idle');
    await first.daemon.stop();

    const unreadable: CredentialStore = { ...credentials, get: () => Promise.reject(new Error('the keychain is locked')) };
    const second = await agentDaemon('output', { dataDir, credentials: unreadable });
    // Its names stay, and what keeps part of the old ones can't go ahead.
    expect((await second.client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)?.launchSettings).toEqual({ env: ['DISABLE_TELEMETRY'], settings: [] });
    await expect(second.client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: { DISABLE_AUTOUPDATER: '1' } } })).rejects.toThrow(/the keychain is locked\. Try again/);
    // Replacing both parts needs nothing of the old ones.
    const cleared = await second.client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: {}, settings: {} } });
    expect(cleared.launchSettings).toBeNull();
    expect(credentials.secrets.size).toBe(0);
  });

  it("says so on the tile of an agent whose launch settings' values are still in the database", async () => {
    const credentials = createMemoryCredentialStore();
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir, credentials });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the docs', ...SIZE });
    await untilState(first.recorder, agent.sessionId, 'idle');
    await first.daemon.stop();
    // An older build's, too long to move.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.prepare('UPDATE agents SET launch_settings = ? WHERE session_id = ?').run(JSON.stringify({ env: { DISABLE_TELEMETRY: 'x'.repeat(3_000) } }), agent.sessionId);
    db.close();

    const second = await agentDaemon('output', { dataDir, credentials });
    const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });
    expect(resumed.notice).toBe(LAUNCH_SETTINGS_IN_DATABASE_NOTICE);
    expect(credentials.secrets.size).toBe(0);
  });

  it('restarts a mid-turn agent with new launch settings from the app, and tells it to carry on', async () => {
    const { client, recorder } = await agentDaemon('output', { hangTool: true });
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the docs', ...SIZE });
    await untilState(recorder, agent.sessionId, 'running');
    const before = recorder.events.length;
    await client.call('agent.restartWith', { sessionId: agent.sessionId, launchSettings: { env: { DISABLE_TELEMETRY: '1' } } });
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => (e.payload as { prompt?: string }).prompt === CONTINUE_LINE && recorder.events.indexOf(e) >= before);
  });

  it("refuses launch settings that would cut an agent off from the board", async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    await expect(
      client.call('agent.spawn', { zoneId: zone.id, prompt: 'x', launchSettings: { env: { AGENT_BOARD_SOCKET: '/tmp/s' } }, ...SIZE }),
    ).rejects.toThrow(/AGENT_BOARD_/);
    await expect(
      client.call('agent.spawn', { zoneId: zone.id, prompt: 'x', launchSettings: { settings: { hooks: {} } }, ...SIZE }),
    ).rejects.toThrow(/hooks/);
    expect(await client.call('agent.list')).toEqual([]);
  });

  it("raises needs-you for a Claude agent's untyped task, and never types it into a prompt the user typed by hand", async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, noSessionStart: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');

    clock.advance(60_000);
    const offered = await recorder.waitForAgent(agent.sessionId, (a) => a.untypedPrompt === 'Tidy the docs');
    expect(offered.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/first prompt.*Send.*Its terminal shows: \S/) });

    // The user types at its terminal: that turn's hooks say nothing of its session being up, so the task waits.
    await client.call('session.write', { sessionId: agent.sessionId, data: 'Say hi\r' });
    await untilHook(recorder, agent.sessionId, 'Stop');
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
    expect((await client.call('agent.list'))[0]).toMatchObject({ untypedPrompt: 'Tidy the docs', flag: { to: 'user' } });

    const sent = await client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId });
    expect(sent).toMatchObject({ untypedPrompt: null, flag: null });
    await recorder.waitForText(agent.sessionId, '> Tidy the docs');
  });

  it('holds a message to a Claude agent started with no task until its session is up, never typing it into its trust screen', async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id);
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
    expect(asking).toMatchObject({ untypedPrompt: null, queuedUntilUp: 1, flag: { to: 'user' } });
    expect(recorder.screenText(agent.sessionId)).not.toContain('Also lint');

    await client.call('agent.trustFolder', { sessionId: agent.sessionId });
    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor(submitted);
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual(['Also lint']);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustFolder: null, flag: null, unsent: null, queuedUntilUp: 0 });
  });

  it('flags a Claude agent started with no task whose session never says it is up, and lets its first hook release what waits', async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, noSessionStart: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id);
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    clock.advance(60_000);
    const flagged = await recorder.waitForAgent(agent.sessionId, (a) => a.flag !== null);
    expect(flagged.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/never said it was up.*messages to it wait.*Its terminal shows: \S/) });
    expect(flagged.flag!.reason).not.toContain('Send');
    expect(flagged.untypedPrompt).toBeNull();
    expect(recorder.screenText(agent.sessionId)).not.toContain('Also lint');

    // The user's own turn is its session up: what waited goes after it.
    await client.call('session.write', { sessionId: agent.sessionId, data: 'Say hi\r' });
    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Also lint');
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual(['Say hi', 'Also lint']);
    expect((await client.call('agent.list'))[0]).toMatchObject({ flag: null, unsent: null, queuedUntilUp: 0 });
  });

  it('keeps a message queued for a Claude agent with no task whose session ends before it is up, never typing it', async () => {
    // It still reads what is typed for a while after its `SessionEnd`: long enough for a message to be taken up there.
    const { client, recorder } = await agentDaemon('output', { noSessionStart: true, sessionEndExitMs: 3_000 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id);
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    // Ctrl-C twice in a row at its prompt quits Claude: its `SessionEnd` says it is going, never that it is up. Pressed
    // until it does, as a loaded machine may start reading keys late.
    for (let press = 0; press < 50 && (await client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)!.endedAt === null; press += 1) {
      await client.call('session.write', { sessionId: agent.sessionId, data: '\x03' });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const kept = await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt !== null && a.messagesWaiting === 1);
    expect(kept.undelivered).toEqual([]);
    expect(recorder.screenText(agent.sessionId)).not.toContain('Also lint');
    expect(recorder.events.some(isHook(agent.sessionId, 'UserPromptSubmit'))).toBe(false);
  });

  it('pauses a Claude agent with no task before its session is up only while nothing waits to be typed at it', async () => {
    const { client, recorder } = await agentDaemon('output', { noSessionStart: true });
    const zone = await addZone(client, tempRepo());
    const holding = await client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
    expect(await client.call('agent.answer', { sessionId: holding.sessionId, text: 'Also lint' })).toEqual({ queued: true });
    await expect(client.call('agent.pause', { sessionId: holding.sessionId })).rejects.toThrow("can't be paused: its session isn't up yet");

    const empty = await client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
    await client.call('agent.pause', { sessionId: empty.sessionId });
    await recorder.waitForAgent(empty.sessionId, (a) => a.state === 'hibernated');
  });

  it("answers Claude's trust screen by itself in a zone that trusts its folder, and types the task once", async () => {
    const logs: string[] = [];
    const { client, recorder } = await agentDaemon('output', { trustScreen: true, log: (message) => void logs.push(message) });
    const zone = await addZone(client, tempRepo());
    expect(zone.trustsFolder).toBe(false);
    await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');

    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor(submitted);
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual(['Tidy the docs']);
    // Never flagged to the user, never offered Trust folder: the zone's setting answered, and the tile says so.
    expect(recorder.events.some((e) => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId && (e.agent.trustFolder !== null || e.agent.flag !== null))).toBe(false);
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustedByZone);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustedByZone: true, trustFolder: null, flag: null, untypedPrompt: null });
    expect(logs.filter((line) => line.includes("by its zone's setting"))).toHaveLength(1);
  });

  it("holds a trust screen that stays drawn after the zone's setting answers it as answered: the user is never flagged", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: 'slow-redraw' });
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit');
    expect(recorder.events.some((e) => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId && (e.agent.flag !== null || e.agent.trustFolder !== null))).toBe(false);
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustedByZone);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustedByZone: true, flag: null });
  });

  it("types the task of an agent its zone's setting answered when Claude's prompt is drawn before its SessionStart comes", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: 'late-start' });
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustedByZone);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustFolder: null, flag: null, untypedPrompt: null });
  });

  it("leaves a trust screen to the user when the zone's setting can't move its pointer to the yes row", async () => {
    const logs: string[] = [];
    const { client, recorder } = await agentDaemon('output', { trustScreen: 'stuck-pointer', log: (message) => void logs.push(message) });
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
    expect(asking).toMatchObject({ trustedByZone: false, flag: { to: 'user' } });
    expect(logs.some((line) => line.includes('left to the user'))).toBe(true);
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
  });

  describe("a zone's setting answers only for agents in its own folder", () => {
    it('flags an agent of the same repo running outside a folder zone, though its tile sits in that zone', async () => {
      const clock = createFakeClock(new Date());
      const { client, recorder } = await agentDaemon('output', { clock, trustScreen: true });
      const repo = tempRepo();
      const whole = await addZone(client, repo);
      const folder = await client.call('zone.add', { path: join(repo, 'apps', 'web'), x: 400, y: 0 });
      await client.call('zone.configure', { id: folder.id, trustsFolder: true });
      const agent = await spawnAttached(client, whole.id, 'Tidy the docs');
      await client.call('agent.move', { sessionId: agent.sessionId, zoneId: folder.id, x: 0, y: 0 });
      const ticking = setInterval(() => clock.advance(100), 20);
      try {
        const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
        expect(asking).toMatchObject({ trustedByZone: false, flag: { to: 'user' } });
        expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
      } finally {
        clearInterval(ticking);
      }
    });

    it("flags an agent of another repo whose tile sits in a trusting zone", async () => {
      const clock = createFakeClock(new Date());
      const { client, recorder } = await agentDaemon('output', { clock, trustScreen: true });
      const trusting = await addZone(client, tempRepo());
      await client.call('zone.configure', { id: trusting.id, trustsFolder: true });
      const other = await client.call('zone.add', { path: tempRepo('other'), x: 400, y: 0 });
      const agent = await spawnAttached(client, other.id, 'Tidy the docs');
      await client.call('agent.move', { sessionId: agent.sessionId, zoneId: trusting.id, x: 0, y: 0 });
      const ticking = setInterval(() => clock.advance(100), 20);
      try {
        const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
        expect(asking).toMatchObject({ trustedByZone: false, flag: { to: 'user' } });
      } finally {
        clearInterval(ticking);
      }
    });

    it("answers for an agent in a folder zone's own folder, in its worktree", async () => {
      const { client, recorder } = await agentDaemon('output', { trustScreen: true });
      const repo = tempRepo();
      const folder = await client.call('zone.add', { path: join(repo, 'apps', 'web'), x: 0, y: 0 });
      await client.call('zone.configure', { id: folder.id, trustsFolder: true });
      const agent = await spawnAttached(client, folder.id, 'Tidy the docs');
      await untilHook(recorder, agent.sessionId, 'UserPromptSubmit');
      await recorder.waitForAgent(agent.sessionId, (a) => a.trustedByZone);
      expect((await client.call('agent.list'))[0]).toMatchObject({ trustedByZone: true, trustFolder: null, flag: null });
    });
  });

  it("leaves Claude's trust screen to the user in a zone that doesn't trust its folder", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: true });
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    await client.call('zone.configure', { id: zone.id, trustsFolder: false });
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
    expect(asking).toMatchObject({ trustedByZone: false, flag: { to: 'user' } });
  });

  it("flags Claude's trust screen to the user, never typing into it, and types the task once Trust folder answers it", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
    expect(asking).toMatchObject({
      trustFolder: agent.cwd,
      untypedPrompt: null,
      flag: { to: 'user', reason: `Claude is asking whether to trust this folder: ${agent.cwd}` },
    });
    // Its Send never types into the trust screen, where Enter picks `No, exit`; what is sent waits.
    await expect(client.call('agent.typeFirstPrompt', { sessionId: agent.sessionId })).rejects.toThrow('no first prompt waiting');
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
    // Looking at it answers nothing: its flag stays until it is answered.
    expect((await client.call('agent.markSeen', { sessionId: agent.sessionId })).flag).toEqual(asking.flag);

    const trusted = await client.call('agent.trustFolder', { sessionId: agent.sessionId });
    expect(trusted.endedAt).toBeNull();
    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Also lint');
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual(['Tidy the docs', 'Also lint']);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustFolder: null, flag: null, untypedPrompt: null, queuedUntilUp: 0 });
    await expect(client.call('agent.trustFolder', { sessionId: agent.sessionId })).rejects.toThrow('is not asking whether to trust its folder');
  });

  it('keeps what was queued for an agent whose session ended before it was up for its next session, flagging nothing', async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    // Enter on the trust screen picks `No, exit`: Claude quits before it was ever up.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
    // Its tile says why the message waits, for once it has waited longer than expected.
    const kept = await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt !== null && a.messagesWaiting === 1 && a.messageWait?.why != null);
    expect(kept).toMatchObject({ undelivered: [], flag: null, messageWait: { since: expect.any(String), why: 'it waits for its next session' } });
    // An ISO time the app reads to say how long it has waited.
    expect(Math.abs(Date.now() - Date.parse(kept.messageWait!.since))).toBeLessThan(60_000);
    await expect(client.call('agent.resendUndelivered', { sessionId: agent.sessionId })).rejects.toThrow('nothing undelivered to resend');
  });

  it("types the task once at Claude's prompt after its trust screen is answered, though no SessionStart says it is up", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: true, noSessionStart: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);

    // Answered by hand in its terminal, as the user may: Down, then Enter.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x1b[B' });
    await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Tidy the docs');
    await untilHook(recorder, agent.sessionId, 'Stop');
    expect(recorder.events.filter(submitted)).toHaveLength(1);
    expect((await client.call('agent.list'))[0]).toMatchObject({ trustFolder: null, flag: null, untypedPrompt: null });
  });

  it("sends the task typed at Claude's prompt once its trust screen is answered, its SessionStart landing as it is typed", async () => {
    const { client, recorder } = await agentDaemon('output', { trustScreen: 'late-start' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);

    await client.call('agent.trustFolder', { sessionId: agent.sessionId });
    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    const typed = await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Tidy the docs');
    await untilHook(recorder, agent.sessionId, 'Stop');
    const started = recorder.events.findIndex(isHook(agent.sessionId, 'SessionStart'));
    expect(started).toBeGreaterThan(-1);
    expect(started).toBeLessThan(recorder.events.indexOf(typed));
    expect(recorder.events.filter(submitted)).toHaveLength(1);
    expect((await client.call('agent.list'))[0]).toMatchObject({ unsent: null, untypedPrompt: null, flag: null });
  });

  it("raises no stall flag while Claude redraws after a stalled agent's trust screen is answered, and types the task at its prompt", async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, trustScreen: 'slow-prompt', noSessionStart: true });
    // The daemon's reads of the screen wait on its clock: it runs on, a little at a time.
    const ticking = setInterval(() => clock.advance(100), 20);
    try {
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
      await recorder.waitForAgent(agent.sessionId, (a) => a.trustFolder !== null);
      // Given up on while it waits there: still the trust flag, no other.
      const before = recorder.events.length;
      clock.advance(60_000);
      const stalled = await recorder.waitForAgent(agent.sessionId, (a) => a.state !== 'starting', before);
      expect(stalled.flag?.reason).toMatch(/^Claude is asking whether to trust this folder/);

      await client.call('session.write', { sessionId: agent.sessionId, data: '\x1b[B' });
      // Its screen read after Down, before Enter: the read after Enter finds Claude's own line, not its prompt yet.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
      await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
      const flagged = recorder.events.filter((e) => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId && e.agent.flag !== null);
      expect(flagged.map((e) => (e as AgentUpdatedEvent).agent.flag!.reason)).not.toContainEqual(expect.stringContaining('never said it was up'));
    } finally {
      clearInterval(ticking);
    }
  });

  it("types a stalled Claude agent's task at the prompt the real Claude Code draws as it starts", async () => {
    // Claude's start-up screen as its TUI drew it (`fixtures/claude/tui/`), with no `SessionStart` to say it is up: only
    // reading that screen as its prompt types the task.
    const recording = newestPromptRecording();
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, noSessionStart: true, startupScreen: recordingBytes(recording) });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    // Given up on only once the whole recording is drawn, at its own pace: the screen read then is the one Claude shows.
    await recorder.waitForText(agent.sessionId, readFileSync(recordingBytes(recording), 'utf8').slice(-24));
    clock.advance(60_000);
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
    const flagged = recorder.events.filter((e) => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId && e.agent.flag !== null);
    expect(flagged).toEqual([]);
  });

  it("never types a Claude agent's task on a SessionStart after a compaction, which can come mid-turn", async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, sessionStartSource: 'compact' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await untilHook(recorder, agent.sessionId, 'SessionStart');

    clock.advance(60_000);
    await recorder.waitFor(
      (e): e is AgentUpdatedEvent => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId && e.agent.untypedPrompt === 'Tidy the docs',
    );
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
  });

  it('keeps waiting at its prompt, not running, when Claude compacts its conversation while idle', async () => {
    const { client, recorder } = await agentDaemon('output', { idleNotifyMs: 100, idleCompactMs: 400 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    await untilState(recorder, agent.sessionId, 'waiting');
    const compacted = await untilHook(recorder, agent.sessionId, 'SessionStart', (e) => e.payload.source === 'compact');

    const after = statesOf(recorder.events.slice(recorder.events.indexOf(compacted)), agent.sessionId);
    expect(after).not.toContain('running');
    const [listed] = await client.call('agent.list');
    expect(listed).toMatchObject({ sessionId: agent.sessionId, state: 'waiting' });
  });

  it('takes a message at its prompt after Claude says another session needs input, its turn ended', async () => {
    const { client, recorder } = await agentDaemon('output', { idleNeedsInputMs: 100, idleNotifyMs: 300 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    const ended = await recorder.waitForAgent(agent.sessionId, (a) => a.finishedAt !== null);
    await recorder.waitFor(
      (e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.payload.notification_type === 'agent_needs_input',
    );
    await recorder.waitFor(
      (e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.payload.notification_type === 'idle_prompt',
    );
    const [listed] = await client.call('agent.list');
    expect(listed).toMatchObject({ state: 'waiting', lastMessage: ended.lastMessage });

    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' });
    await recorder.waitForText(agent.sessionId, 'Done: Also lint.');
  });

  it.each([
    ['before its idle prompt', { idleNeedsInputMs: 100, idleNotifyMs: 600_000 }],
    ['after its idle prompt', { idleNeedsInputMs: 400, idleNotifyMs: 100 }],
  ])("refuses a message while a dialog of Claude's own is up at its prompt (%s), quoting it, and types nothing", async (_when, timing) => {
    const notice = 'Auto mode has a classifier billing notice to acknowledge';
    const { client, recorder } = await agentDaemon('output', { ...timing, idleNeedsInputMessage: notice });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
    const waiting = await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'waiting' && a.lastMessage === notice);
    expect(waiting.seen).toBe(false);

    await expect(client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).rejects.toThrow(
      `is waiting on a question or dialog of its own, "${notice}": answer it in its terminal`,
    );
    expect(recorder.screenText(agent.sessionId)).not.toContain('Also lint');
  });

  describe('stopped mid-turn on an ask dismissed in its terminal, which no hook tells of', () => {
    it("moves to idle from Claude's ask to use the computer at its idle prompt, and takes a message", async () => {
      const { client, recorder } = await agentDaemon('computer-use');
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Check the window');
      await untilState(recorder, agent.sessionId, 'needs-permission');
      // The fake takes Ctrl-C at its dialog as Claude takes Esc there.
      await client.call('session.write', { sessionId: agent.sessionId, data: '\x03' });
      await untilState(recorder, agent.sessionId, 'idle');
      await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Check it again' });
      await recorder.waitForAgent(agent.sessionId, (a) => a.lastMessage === 'Done: Check it again.');
    });

    it("moves to idle from Claude's ask to use the computer with its idle prompt lost too, once it is quiet for long enough", async () => {
      const clock = createFakeClock(new Date());
      const { client, recorder } = await agentDaemon('computer-use', { clock, idleNotifyMs: 600_000 });
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Check the window');
      await untilState(recorder, agent.sessionId, 'needs-permission');
      await client.call('session.write', { sessionId: agent.sessionId, data: '\x03' });
      await recorder.waitForText(agent.sessionId, 'Interrupted');
      clock.advance(QUIET_TURN_MS);
      await untilState(recorder, agent.sessionId, 'idle');
    });

    it('moves to idle from a question, which holds merged work out of Done no longer', async () => {
      const clock = createFakeClock(new Date());
      // Its Stop lost, word that it needs input comes in what the daemon takes for its turn.
      const { client, recorder } = await agentDaemon('output', { clock, idleNotifyMs: 600_000, loseStopHooks: 1, idleNeedsInputMs: 100 });
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Tidy the docs');
      await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'waiting' && a.askingMidTurn === true);
      const path = String((await untilHook(recorder, agent.sessionId, 'SessionStart')).payload.transcript_path);
      await vi.waitFor(async () => expect(turnEndedInTranscript(await readTranscriptTail(path))).toBe(true), { timeout: 10_000 });
      const interruption = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } };
      appendFileSync(path, `${JSON.stringify(interruption)}\n`);
      clock.advance(QUIET_TURN_MS);
      const idle = await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'idle');
      expect(idle.askingMidTurn).toBeUndefined();
    });
  });

  describe('whose Stop was lost', () => {
    /** An agent of the fake claude on `clock`, with what the daemon logs, its quiet net's lines among them. */
    const quietAgent = async (scenario: FakeScenario, fakes: Parameters<typeof agentDaemon>[1]) => {
      const clock = createFakeClock(new Date());
      const logged: string[] = [];
      // No idle prompt: every hook after the turn's work is lost, the net's premise.
      const daemon = await agentDaemon(scenario, { clock, idleNotifyMs: 600_000, log: (line) => logged.push(line), ...fakes });
      const zone = await addZone(daemon.client, tempRepo());
      const agent = await spawnAttached(daemon.client, zone.id, 'Tidy the docs');
      // The net reads the transcript and the screen before it logs, which under a loaded full run takes longer than waitFor's 1 s default.
      const netSaid = (said: RegExp) =>
        vi.waitFor(() => expect(logged).toContainEqual(expect.stringMatching(new RegExp(`^agent ${agent.sessionId} ${said.source}`))), { timeout: 10_000 });
      const stateNow = async () => (await daemon.client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)!.state;
      // The fake prints a reply before it writes it to its transcript: the clock moves on only once the turn's end is in it, or the net reads a turn under way.
      const turnWritten = async () => {
        const start = await untilHook(daemon.recorder, agent.sessionId, 'SessionStart');
        const path = String(start.payload.transcript_path);
        await vi.waitFor(async () => expect(turnEndedInTranscript(await readTranscriptTail(path))).toBe(true), { timeout: 10_000 });
      };
      return { ...daemon, clock, logged, agent, netSaid, stateNow, turnWritten };
    };

    it('moves to idle when word of another session left it waiting, its turn over, and then takes a message', async () => {
      const { clock, client, recorder, agent, netSaid, turnWritten } = await quietAgent('output', { loseStopHooks: 1, promptBox: true, idleNeedsInputMs: 100 });
      await untilState(recorder, agent.sessionId, 'waiting');
      await vi.waitFor(() => expect(recorder.screenText(agent.sessionId)).toContain('❯'));
      await turnWritten();

      clock.advance(QUIET_TURN_MS);
      await untilState(recorder, agent.sessionId, 'idle');
      await netSaid(/was waiting with no hook or output for 5 min, .*moved to idle, nothing of its own up/);
      await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' });
      await recorder.waitForText(agent.sessionId, 'Done: Also lint.');
    });

    it("leaves a dialog of Claude's own up while its screen shows no prompt, saying so once, and frees it once closed in its terminal", async () => {
      const notice = 'Auto mode has a classifier billing notice to acknowledge';
      const { clock, recorder, agent, logged, stateNow, netSaid } = await quietAgent('output', {
        idleNeedsInputMs: 100,
        idleNeedsInputMessage: notice,
        dialogCloseMs: 5_000,
      });
      await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'waiting' && a.lastMessage === notice);

      const left = new RegExp(`^agent ${agent.sessionId} was waiting with no hook or output for 5 min, but its screen shows no prompt of Claude's between turns: left waiting$`);
      clock.advance(QUIET_TURN_MS);
      await vi.waitFor(() => expect(logged).toContainEqual(expect.stringMatching(left)));
      // Looked at again, the dialog still up: nothing more to say.
      clock.advance(QUIET_TURN_MS);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(logged.filter((line) => left.test(line))).toHaveLength(1);
      expect(await stateNow()).toBe('waiting');

      // The user closes it in its terminal: no hook comes, but its prompt is back.
      await recorder.waitForText(agent.sessionId, '❯');
      const closed = recorder.events.length;
      clock.advance(QUIET_TURN_MS);
      await untilState(recorder, agent.sessionId, 'idle', closed);
      await netSaid(/was waiting with no hook or output for 5 min, .*moved to idle, nothing of its own up/);
      expect(logged.filter((line) => left.test(line))).toHaveLength(1);
    });

    it("moves to idle once it has sat quiet at Claude's prompt, its transcript ended, and the log says why", async () => {
      const { clock, recorder, agent, netSaid, stateNow, turnWritten } = await quietAgent('output', { loseStopHooks: 1, promptBox: true });
      await vi.waitFor(() => expect(recorder.screenText(agent.sessionId)).toContain('❯'));
      await turnWritten();
      expect(await stateNow()).toBe('thinking');

      clock.advance(QUIET_TURN_MS);
      await untilState(recorder, agent.sessionId, 'idle');
      await netSaid(/was thinking with no hook or output for 5 min, its transcript says its turn ended and its screen shows Claude's prompt: moved to idle/);
    });

    it('moves to idle when a permission denied on the board was the last its turn showed: that state is timed too', async () => {
      const { clock, client, recorder, agent, netSaid, turnWritten } = await quietAgent('permission', { loseStopHooks: 1, promptBox: true });
      const { permissions } = await untilState(recorder, agent.sessionId, 'needs-permission');
      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: permissions[0]!.id, behavior: 'deny', message: 'Keep dist' });
      await untilState(recorder, agent.sessionId, 'running');
      await recorder.waitForText(agent.sessionId, '❯');
      await turnWritten();

      clock.advance(QUIET_TURN_MS);
      await untilState(recorder, agent.sessionId, 'idle');
      await netSaid(/was running with no hook or output for 5 min, .*moved to idle/);
    });

    it("stays at work while a silent tool call holds its turn, though its screen shows only Claude's prompt box (reduced motion)", async () => {
      const { clock, recorder, agent, netSaid, stateNow } = await quietAgent('output', { hangTool: true, promptBox: true });
      await untilHook(recorder, agent.sessionId, 'PreToolUse');
      await recorder.waitForText(agent.sessionId, '❯');

      clock.advance(QUIET_TURN_MS);
      await netSaid(/was running with no hook or output for 5 min, but its transcript shows its turn under way: left at work$/);
      expect(await stateNow()).toBe('running');
    });

    it("stays at work while Claude's spinner line is still drawn over its prompt box, its transcript ended", async () => {
      const { clock, recorder, agent, netSaid, stateNow, turnWritten } = await quietAgent('output', { loseStopHooks: 1, promptBox: 'spinner' });
      await recorder.waitForText(agent.sessionId, '❯');
      await turnWritten();

      clock.advance(QUIET_TURN_MS);
      await netSaid(/was thinking with no hook or output for 5 min, but its screen shows no prompt of Claude's between turns: left at work$/);
      expect(await stateNow()).toBe('thinking');
    });

    it("stays at work when Claude's screen shows no prompt, and is looked at again a spell later", async () => {
      const { clock, logged, recorder, agent, netSaid, stateNow, turnWritten } = await quietAgent('output', { loseStopHooks: 1 });
      await recorder.waitForText(agent.sessionId, 'All tests pass.');
      await turnWritten();

      clock.advance(QUIET_TURN_MS);
      await netSaid(/.*but its screen shows no prompt of Claude's between turns: left at work$/);
      clock.advance(QUIET_TURN_MS);
      await vi.waitFor(() => expect(logged.filter((line) => line.includes('left at work'))).toHaveLength(2), { timeout: 10_000 });
      expect(await stateNow()).toBe('thinking');
    });
  });

  it('starts a folder zone agent in that folder of its worktree', async () => {
    const { client, recorder } = await agentDaemon('output');
    const repo = tempRepo();
    const zone = await addZone(client, join(repo, 'apps', 'web'));

    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Tidy the web app', ...SIZE });

    expect(agent.cwd).toBe(join(agent.worktree, 'apps', 'web'));
    const start = await untilHook(recorder, agent.sessionId, 'SessionStart');
    expect(start.payload.cwd).toBe(agent.cwd);
  });

  it('marks a rate-limited turn, and a crash as failed', async () => {
    const limited = await agentDaemon('rate-limit');
    const zone = await addZone(limited.client, tempRepo());
    const agent = await limited.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    await untilState(limited.recorder, agent.sessionId, 'rate-limited');

    const crashing = await agentDaemon('crash');
    const crashZone = await addZone(crashing.client, tempRepo());
    const crashed = await crashing.client.call('agent.spawn', { zoneId: crashZone.id, prompt: 'Go', ...SIZE });
    await untilState(crashing.recorder, crashed.sessionId, 'failed');
  });

  it('takes a name, and refuses an unknown zone', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());

    const named = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Do it', name: 'Ada', ...SIZE });
    expect(named).toMatchObject({ name: 'Ada', description: 'Do it' });
    expect(named.branch).toMatch(/^ada-[0-9a-f]{6}$/);

    await expect(client.call('agent.spawn', { zoneId: 'nope', prompt: 'x', ...SIZE })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'no zone nope',
    });
  });

  it('mutes and unmutes its notifications, kept across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    expect(agent.muted).toBe(false);

    const muted = await first.client.call('agent.setMuted', { sessionId: agent.sessionId, muted: true });

    expect(muted.muted).toBe(true);
    await first.recorder.waitForAgent(agent.sessionId, (known) => known.muted);
    await first.daemon.stop();
    const second = await agentDaemon('output', { dataDir });
    expect((await second.client.call('agent.list'))[0]?.muted).toBe(true);
    expect((await second.client.call('agent.setMuted', { sessionId: agent.sessionId, muted: false })).muted).toBe(false);
  });

  it('times how long an agent has been in its state, and a paused one from its pause across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const clock = createFakeClock(new Date('2026-01-05T09:00:00.000Z'));
    const first = await agentDaemon('waiting', { dataDir, clock });
    const zone = await addZone(first.client, tempRepo());
    const agent = await spawnAttached(first.client, zone.id, 'Set up the app');
    const waiting = await untilState(first.recorder, agent.sessionId, 'waiting');
    const read = async (client: DaemonClient) => (await client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)!;

    // Read again in the same state, it keeps its time.
    clock.advance(5 * 60_000);
    expect((await read(first.client)).stateSince).toBe(waiting.stateSince);

    // Paused, its time is its pause's.
    await first.client.call('agent.pause', { sessionId: agent.sessionId });
    const paused = await first.recorder.waitForAgent(agent.sessionId, (a) => a.state === 'hibernated');
    expect(paused.stateSince).toBe(new Date(clock.now()).toISOString());
    await first.daemon.stop();

    // A fresh daemon reads it from its row: when it was paused, not when it was first read again.
    clock.advance(60 * 60_000);
    const second = await agentDaemon('waiting', { dataDir, home: first.home, clock });
    const again = await read(second.client);
    expect(again.state).toBe('hibernated');
    expect(again.stateSince).toBe(again.hibernated!.at);
    expect(again.stateSince).not.toBe(new Date(clock.now()).toISOString());
  });

  it('marks an ask seen when its session is opened, until the agent works and asks again', async () => {
    const { client, recorder } = await agentDaemon('waiting', { repeat: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the app');
    const waiting = await untilState(recorder, agent.sessionId, 'waiting');
    expect(waiting.seen).toBe(false);

    const seen = await client.call('agent.markSeen', { sessionId: agent.sessionId });

    expect(seen).toMatchObject({ state: 'waiting', seen: true });
    await recorder.waitForAgent(agent.sessionId, (known) => known.seen);
    expect((await client.call('agent.list'))[0]?.seen).toBe(true);

    const answered = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });
    const worked = await recorder.waitForAgent(agent.sessionId, (known) => known.state !== 'waiting', answered);
    expect(worked.seen).toBe(false);
    const asking = await recorder.waitForAgent(agent.sessionId, (known) => known.state === 'waiting', answered);
    expect(asking.seen).toBe(false);
  });

  it('clears seen when another permission prompt arrives while it still needs permission', async () => {
    const { client, recorder } = await agentDaemon('subagent-permission', { stepDelayMs: 1000 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const first = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length >= 1);
    // The second subagent has not asked yet: this is the first ask, and it is seen.
    expect(first.permissions).toHaveLength(1);
    expect((await client.call('agent.markSeen', { sessionId: agent.sessionId })).seen).toBe(true);

    // Its sibling's prompt lands in the same needs-permission state: a new ask all the same.
    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 2);
    expect(asking).toMatchObject({ state: 'needs-permission', seen: false });
  });

  it('reports no seen on an agent that has ended', async () => {
    const { client, recorder } = await agentDaemon('waiting', { repeat: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the app');
    await untilState(recorder, agent.sessionId, 'waiting');
    await client.call('agent.markSeen', { sessionId: agent.sessionId });

    await client.call('session.kill', { sessionId: agent.sessionId });

    const ended = await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt !== null);
    expect(ended.seen).toBe(false);
    expect((await client.call('agent.list'))[0]?.seen).toBe(false);
  });

  it('does not mark an agent that is not asking, and refuses an unknown agent', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });

    expect((await client.call('agent.markSeen', { sessionId: agent.sessionId })).seen).toBe(false);
    await expect(client.call('agent.markSeen', { sessionId: 'nope' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it('pins and unpins it expanded, kept across a daemon restart; never an unknown agent, nor without a boolean', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    expect(agent.pinnedExpanded).toBe(false);

    expect((await first.client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: true })).pinnedExpanded).toBe(true);
    await first.recorder.waitForAgent(agent.sessionId, (known) => known.pinnedExpanded);
    await first.daemon.stop();
    const second = await agentDaemon('output', { dataDir });
    expect((await second.client.call('agent.list'))[0]?.pinnedExpanded).toBe(true);
    expect((await second.client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: false })).pinnedExpanded).toBe(false);
    const refused = { code: RPC_ERROR.invalidParams };
    await expect(second.client.call('agent.setPinnedExpanded', { sessionId: 'nope', pinned: true })).rejects.toMatchObject(refused);
    await expect(
      second.client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: 'yes' as unknown as boolean }),
    ).rejects.toMatchObject(refused);
  });

  it('refuses to mute an unknown agent, or without a boolean', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const refused = { code: RPC_ERROR.invalidParams };

    await expect(client.call('agent.setMuted', { sessionId: 'nope', muted: true })).rejects.toMatchObject(refused);
    await expect(
      client.call('agent.setMuted', { sessionId: agent.sessionId, muted: 'yes' as unknown as boolean }),
    ).rejects.toMatchObject(refused);
  });

  it('renames an agent, keeping its worktree, branch and session, across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });

    const renamed = await first.client.call('agent.setName', { sessionId: agent.sessionId, name: '  Fix the login  ' });

    expect(renamed).toMatchObject({ name: 'Fix the login', sessionId: agent.sessionId, branch: agent.branch, worktree: agent.worktree });
    await first.recorder.waitForAgent(agent.sessionId, (known) => known.name === 'Fix the login');
    await first.daemon.stop();
    const second = await agentDaemon('output', { dataDir });
    expect((await second.client.call('agent.list'))[0]?.name).toBe('Fix the login');
  });

  it('refuses to rename an unknown agent, to a blank or over-long name, or without a string', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const refused = { code: RPC_ERROR.invalidParams };
    const rename = (name: unknown, sessionId = agent.sessionId) =>
      client.call('agent.setName', { sessionId, name: name as string });

    await expect(rename('New', 'nope')).rejects.toMatchObject(refused);
    await expect(rename('   ')).rejects.toMatchObject(refused);
    await expect(rename('x'.repeat(MAX_NAME_LENGTH + 1))).rejects.toMatchObject(refused);
    await expect(rename(7)).rejects.toMatchObject(refused);
    expect((await rename('x'.repeat(MAX_NAME_LENGTH))).name).toHaveLength(MAX_NAME_LENGTH);
  });

  it('places its tile where asked, and moves it within its zone and into another, kept across a restart', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const repo = tempRepo();
    const zone = await addZone(first.client, repo);
    const other = await first.client.call('zone.add', { path: repo, x: 900, y: 0 });
    const placed = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', position: { x: 20, y: 44 }, ...SIZE });
    const slotted = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go too', ...SIZE });
    expect(placed.position).toMatchObject({ x: 20, y: 44, z: expect.any(Number) });
    expect(slotted.position).toBeNull();

    const within = await first.client.call('agent.move', { sessionId: slotted.sessionId, zoneId: zone.id, x: 300, y: 50, z: 9 });
    expect(within).toMatchObject({ zoneId: zone.id, position: { x: 300, y: 50, z: 9 } });
    await first.recorder.waitForAgent(slotted.sessionId, (known) => known.position?.x === 300);
    const across = await first.client.call('agent.move', { sessionId: placed.sessionId, zoneId: other.id, x: 5, y: 6 });
    expect(across).toMatchObject({ zoneId: other.id, position: { x: 5, y: 6, z: placed.position!.z } });
    await first.daemon.stop();

    const second = await agentDaemon('output', { dataDir });
    const agents = await second.client.call('agent.list');
    expect(agents.map(({ zoneId, position }) => ({ zoneId, position }))).toEqual([
      { zoneId: other.id, position: across.position },
      { zoneId: zone.id, position: within.position },
    ]);
  });

  it('saves the slot the board worked out for a tile with no place only while it has none: a place given meanwhile stays', async () => {
    const first = await agentDaemon('output');
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const slot = { sessionId: agent.sessionId, zoneId: zone.id, x: 1020, y: 44, ifUnplaced: true };
    // Placed (by an arrange) before the board's slot is saved: the slot is not saved over it.
    await first.client.call('agent.move', { sessionId: agent.sessionId, zoneId: zone.id, x: 292, y: 748 });
    expect((await first.client.call('agent.move', slot)).position).toMatchObject({ x: 292, y: 748 });
    const other = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go too', ...SIZE });
    expect((await first.client.call('agent.move', { ...slot, sessionId: other.sessionId })).position).toMatchObject({ x: 1020, y: 44 });
  });

  it('moves anywhere: into another repo\'s zone, an unbound zone or loose on the board, keeping its own repo, across a restart', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const repo = tempRepo();
    const zone = await addZone(first.client, repo);
    const elsewhere = await addZone(first.client, tempRepo());
    const unbound = await first.client.call('zone.addUnbound', { name: 'Ideas', x: 0, y: 900 });
    const foreign = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const loose = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go too', ...SIZE });
    const idea = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'And go', ...SIZE });
    expect(foreign.repoRoot).toBe(repo);

    const inForeign = await first.client.call('agent.move', { sessionId: foreign.sessionId, zoneId: elsewhere.id, x: 1, y: 2 });
    const onBoard = await first.client.call('agent.move', { sessionId: loose.sessionId, zoneId: null, x: -300, y: 40 });
    const inUnbound = await first.client.call('agent.move', { sessionId: idea.sessionId, zoneId: unbound.id, x: 3, y: 4 });
    expect(inForeign).toMatchObject({ zoneId: elsewhere.id, repoRoot: repo, worktree: foreign.worktree, branch: foreign.branch });
    expect(onBoard).toMatchObject({ zoneId: null, position: { x: -300, y: 40 }, repoRoot: repo });
    expect(inUnbound).toMatchObject({ zoneId: unbound.id, repoRoot: repo });
    await first.daemon.stop();

    const second = await agentDaemon('output', { dataDir });
    const agents = await second.client.call('agent.list');
    expect(agents.map(({ zoneId, position, repoRoot }) => ({ zoneId, position, repoRoot }))).toEqual([
      { zoneId: elsewhere.id, position: inForeign.position, repoRoot: repo },
      { zoneId: null, position: onBoard.position, repoRoot: repo },
      { zoneId: unbound.id, position: inUnbound.position, repoRoot: repo },
    ]);
  });

  it('refuses to move into an unknown zone, or an unknown agent', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const refused = { code: RPC_ERROR.invalidParams };
    const move = (zoneId: unknown) => client.call('agent.move', { sessionId: agent.sessionId, zoneId: zoneId as string, x: 0, y: 0 });

    await expect(move('nope')).rejects.toMatchObject(refused);
    await expect(move(7)).rejects.toMatchObject(refused);
    await expect(client.call('agent.move', { sessionId: 'nope', zoneId: zone.id, x: 0, y: 0 })).rejects.toMatchObject(refused);
    expect((await client.call('agent.list'))[0]).toMatchObject({ zoneId: zone.id, position: null });
  });

  it('refuses to remove a zone that still has agents', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });

    await expect(client.call('zone.remove', { id: zone.id })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  describe('deleting', () => {
    it('takes the connectors on the agent with it', async () => {
      const { client, recorder } = await agentDaemon('waiting');
      const zone = await addZone(client, tempRepo());
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');
      const note = await client.call('item.create', {
        kind: 'sticky',
        zoneId: null,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        data: { text: '', color: '#ffd43b' },
      });
      await client.call('connector.create', {
        from: { type: 'item', id: note.id, side: 'right' },
        to: { type: 'agent', id: agent.sessionId, side: 'left' },
      });

      await client.call('agent.delete', { sessionId: agent.sessionId });

      expect(await client.call('connector.list')).toEqual([]);
    });

    it('with keepWorktree ends the agent and leaves its worktree, branch and unsaved work', async () => {
      const { client, recorder } = await agentDaemon('waiting');
      const repo = tempRepo();
      const zone = await addZone(client, repo);
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');
      writeFileSync(join(agent.worktree, 'notes.md'), 'work in progress\n');

      await client.call('agent.delete', { sessionId: agent.sessionId, keepWorktree: true });

      expect(await client.call('agent.list')).toEqual([]);
      expect(existsSync(join(agent.worktree, 'notes.md'))).toBe(true);
      expect(git(repo, 'branch', '--list', agent.branch)).toContain(agent.branch);
    });

    it("goes with its worktree where the repo's config is a link, and its branch stays", async () => {
      const { client, recorder } = await agentDaemon('waiting');
      const repo = tempRepo();
      const zone = await addZone(client, repo);
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');
      const theirs = join(tempDataDir(), 'config');
      renameSync(join(repo, '.git', 'config'), theirs);
      symlinkSync(theirs, join(repo, '.git', 'config'));

      await client.call('agent.delete', { sessionId: agent.sessionId });

      expect(await client.call('agent.list')).toEqual([]);
      expect(existsSync(agent.worktree)).toBe(false);
      expect(git(repo, 'branch', '--list', agent.branch)).toContain(agent.branch);
    });

    it('kills a clean agent and removes its worktree and branch', async () => {
      const { client, recorder } = await agentDaemon('waiting');
      const repo = tempRepo();
      const zone = await addZone(client, repo);
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');
      const [session] = await client.call('session.list');

      await client.call('agent.delete', { sessionId: agent.sessionId });

      expect(isProcessAlive(session!.pid)).toBe(false);
      expect(existsSync(agent.worktree)).toBe(false);
      expect(git(repo, 'branch', '--list', agent.branch)).toBe('');
      expect(git(repo, 'worktree', 'list')).not.toContain(agent.worktree);
      expect(await client.call('agent.list')).toEqual([]);
      await recorder.waitFor((e): e is DaemonEvent => e.type === 'agent.removed' && e.sessionId === agent.sessionId);
      // The zone is free to go now.
      await client.call('zone.remove', { id: zone.id });
    });

    it("removes its own repo's worktree when it sits in another repo's zone or loose on the board", async () => {
      const { client } = await agentDaemon('output');
      const repo = tempRepo();
      const other = tempRepo('other');
      const zone = await addZone(client, repo);
      const elsewhere = await addZone(client, other);
      const foreign = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      const loose = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go too', ...SIZE });
      await client.call('agent.move', { sessionId: foreign.sessionId, zoneId: elsewhere.id, x: 0, y: 0 });
      await client.call('agent.move', { sessionId: loose.sessionId, zoneId: null, x: 0, y: 0 });

      await client.call('agent.delete', { sessionId: foreign.sessionId, force: true });
      await client.call('agent.delete', { sessionId: loose.sessionId, force: true });

      for (const agent of [foreign, loose]) {
        expect(existsSync(agent.worktree)).toBe(false);
        expect(git(repo, 'branch', '--list', agent.branch)).toBe('');
      }
      expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
      expect(git(other, 'worktree', 'list').split('\n')).toHaveLength(1);
      await client.call('zone.remove', { id: elsewhere.id });
    });

    it('asks for confirmation when the worktree has uncommitted changes or unmerged commits', async () => {
      const { client } = await agentDaemon('waiting');
      const repo = tempRepo();
      const zone = await addZone(client, repo);
      const edited = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Edit', ...SIZE });
      const committed = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Commit', ...SIZE });
      const detached = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Detach', ...SIZE });
      const commit = (worktree: string, file: string) => {
        writeFileSync(join(worktree, file), 'finished\n');
        git(worktree, 'add', '.');
        git(worktree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'work');
      };
      writeFileSync(join(edited.worktree, 'notes.md'), 'work in progress\n');
      commit(committed.worktree, 'done.md');
      // As after a rebase or bisect: the commit is on the worktree's HEAD but on no branch.
      git(detached.worktree, 'checkout', '--quiet', '--detach');
      commit(detached.worktree, 'detached.md');

      for (const agent of [edited, committed, detached]) {
        const refusal = await client.call('agent.delete', { sessionId: agent.sessionId }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(DaemonRpcError);
        expect(refusal).toMatchObject({ code: AGENT_ERROR.unsavedWork });
        expect(existsSync(agent.worktree)).toBe(true);
      }

      await client.call('agent.delete', { sessionId: edited.sessionId, force: true });
      await client.call('agent.delete', { sessionId: committed.sessionId, force: true });
      await client.call('agent.delete', { sessionId: detached.sessionId, force: true });
      expect(existsSync(edited.worktree)).toBe(false);
      expect(existsSync(detached.worktree)).toBe(false);
      expect(git(repo, 'branch', '--list', committed.branch)).toBe('');
      expect(await client.call('agent.list')).toEqual([]);
    });

    it("judges unsaved work as a close does: the board's own files lose nothing, and go with it", async () => {
      const { client, recorder } = await agentDaemon('waiting');
      const zone = await addZone(client, tempRepo());
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');
      mkdirSync(join(agent.worktree, '.agent-board'), { recursive: true });
      writeFileSync(join(agent.worktree, '.agent-board', 'handover.md'), 'done\n');

      await client.call('agent.delete', { sessionId: agent.sessionId });

      expect(existsSync(agent.worktree)).toBe(false);
      expect(await client.call('agent.list')).toEqual([]);
    });

    it('refuses an unknown agent', async () => {
      const { client } = await agentDaemon('output');
      await expect(client.call('agent.delete', { sessionId: 'nope' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    });
  });

  describe('across restarts', () => {
    it('gives a client that reconnects the agent and its current state', async () => {
      const { daemon, client, recorder } = await agentDaemon('waiting');
      const zone = await addZone(client, tempRepo());
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(recorder, agent.sessionId, 'waiting');

      client.close();
      await client.closed;
      const later = await connectTestClient(daemon);

      expect(await later.call('agent.list')).toEqual([expect.objectContaining({ sessionId: agent.sessionId, state: 'waiting' })]);
      expect(await later.call('session.list')).toEqual([expect.objectContaining({ id: agent.sessionId })]);
    });

    it('keeps a finished agent after the daemon restarts, and marks one whose process the daemon ended as stopped by restart', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const finished = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Finish', ...SIZE });
      await untilState(first.recorder, finished.sessionId, 'waiting');
      const answered = first.recorder.events.length;
      await first.client.call('session.write', { sessionId: finished.sessionId, data: 'ok\r' });
      await untilState(first.recorder, finished.sessionId, 'idle', answered);
      await first.client.call('session.write', { sessionId: finished.sessionId, data: '\x04' });
      await untilState(first.recorder, finished.sessionId, 'done');
      const running = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Keep going', ...SIZE });
      await untilState(first.recorder, running.sessionId, 'waiting');

      await first.daemon.stop();
      const second = await agentDaemon('waiting', { dataDir });

      expect(await second.client.call('agent.list')).toEqual([
        expect.objectContaining({ sessionId: finished.sessionId, state: 'done' }),
        expect.objectContaining({ sessionId: running.sessionId, state: 'stopped-by-restart', endedAt: expect.any(String) }),
      ]);
    });

    it('keeps a message queued for an agent not yet up when the daemon shuts down in its outbox, however many restarts come', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir, noSessionStart: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      expect(await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });
      await first.daemon.stop();

      for (let restart = 0; restart < 2; restart += 1) {
        const next = await agentDaemon('output', { dataDir });
        expect((await next.client.call('agent.list'))[0]).toMatchObject({ sessionId: agent.sessionId, state: 'stopped-by-restart', messagesWaiting: 1, undelivered: [], flag: null });
        await next.daemon.stop();
      }
    });

    it.each([
      ['', false],
      [', what its only-if script printed with it', true],
    ])('keeps a clock run queued for an agent not yet up when the daemon shuts down in its outbox, its run open, and types it to its next session%s', async (_with, onlyIf) => {
      const dataDir = tempDataDir();
      const clock = createFakeClock(new Date(2026, 9, 10, 7, 30));
      const first = await agentDaemon('output', { dataDir, clock, noSessionStart: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      const made = await first.client.call('clock.add', { place: { beside: agent.sessionId }, data: { cron: '0 * * * *', prompt: 'Check Slack', hibernate: false } });
      if (onlyIf) {
        writeFileSync(join(agent.cwd, 'check.sh'), 'echo "PR 12 waits for review"\n');
        await first.client.call('clock.setOnlyIf', { id: made.id, command: 'sh check.sh' });
      }
      clock.advance(30 * 60_000);
      await first.recorder.waitFor((e): e is DaemonEvent => e.type === 'clock.updated' && e.status.id === made.id && e.status.runs.length > 0);
      await vi.waitFor(async () => expect((await first.client.call('agent.list'))[0]!.queuedUntilUp).toBe(1));
      await first.daemon.stop();

      // Back a few minutes later, its next fire an hour off: the run under test is its only one.
      const second = await agentDaemon('output', { dataDir, clock: createFakeClock(new Date(2026, 9, 10, 8, 5)) });
      expect((await second.client.call('agent.list'))[0]).toMatchObject({
        state: 'stopped-by-restart',
        messagesWaiting: 1,
        undelivered: [],
        flag: null,
      });
      // Its run goes on, its message still to be typed: nothing fails it, nor runs it again over it.
      const [status] = await second.client.call('clock.list');
      expect(status!.runs).toEqual([expect.objectContaining({ outcome: 'started', finishedAt: null })]);

      // The user starts its next session: the run is typed there, once, under its clock's mark.
      await second.client.call('agent.resume', { sessionId: agent.sessionId });
      await second.client.call('session.attach', { sessionId: agent.sessionId });
      await vi.waitFor(() => expect(second.recorder.screenText(agent.sessionId)).toContain('Check Slack'), { timeout: 10_000 });
      if (onlyIf) expect(second.recorder.screenText(agent.sessionId)).toContain('PR 12 waits for review');
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ messagesWaiting: 0, undelivered: [] }), { timeout: 10_000 });
      // Its turn over, its run is too.
      await vi.waitFor(async () => {
        const [after] = await second.client.call('clock.list');
        expect(after!.runs).toEqual([expect.objectContaining({ outcome: 'done', result: 'All tests pass.', finishedAt: expect.any(String) })]);
      }, { timeout: 10_000 });
    });

    it.each([
      ['its rollout shows it taken up', 'before', 0],
      ['its rollout never shows it', 'after', 1],
    ])('delivers a message typed at a Codex agent as the daemon stopped exactly once, after its restart, when %s', async (_how, markAt, typedAgain) => {
      const dataDir = tempDataDir();
      const home = tempDataDir();
      const first = await agentDaemon('output', { dataDir, home });
      const zone = await addZone(first.client, tempRepo());
      const agent = await spawnAttached(first.client, zone.id, 'Fix the tests', 'codex');
      const start = await untilHook(first.recorder, agent.sessionId, 'SessionStart');
      await untilHook(first.recorder, agent.sessionId, 'Stop');
      const rollout = String(start.payload.transcript_path);
      const before = readFileSync(rollout).length;
      await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' });
      await first.recorder.waitForText(agent.sessionId, 'Done: Also lint.');
      await vi.waitFor(() => expect(readFileSync(rollout, 'utf8').slice(before)).toContain('Also lint'));
      await first.daemon.stop();

      // As if the daemon stopped between typing it and seeing its turn start: typed, its rollout marked where it stood.
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      try {
        db.prepare("UPDATE outbox SET state = 'delivered', delivered_at = ? WHERE session_id = ?").run(new Date().toISOString(), agent.sessionId);
        db.prepare(
          "INSERT INTO outbox (key, session_id, text, what, state, transcript_path, transcript_at, typed_at, at) VALUES ('typed-as-it-stopped', ?, 'Also lint', 'A message', 'typed', ?, ?, ?, ?)",
        ).run(agent.sessionId, rollout, markAt === 'before' ? before : readFileSync(rollout).length, new Date().toISOString(), new Date().toISOString());
      } finally {
        db.close();
      }

      const second = await agentDaemon('output', { dataDir, home });
      await second.client.call('agent.resume', { sessionId: agent.sessionId });
      await second.client.call('session.attach', { sessionId: agent.sessionId });
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ endedAt: null, messagesWaiting: 0, undelivered: [] }), {
        timeout: 10_000,
      });
      const typed = () =>
        second.recorder.events.filter((e) => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'UserPromptSubmit' && e.payload.prompt === 'Also lint');
      await vi.waitFor(() => expect(typed()).toHaveLength(typedAgain));
      // A message after it is typed once its turn is over: by then it would have been typed again, were it to be.
      await second.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Then format' });
      await untilHook(second.recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Then format');
      expect(typed()).toHaveLength(typedAgain);
    });

    it('keeps a message for an agent stopped before it was up, across a restart, flagging nothing', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir, noSessionStart: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      expect(await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });
      await first.client.call('agent.stop', { sessionId: agent.sessionId });
      await first.recorder.waitForAgent(agent.sessionId, (a) => a.endedAt !== null && a.messagesWaiting === 1);
      await first.daemon.stop();

      const second = await agentDaemon('output', { dataDir });
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ messagesWaiting: 1, undelivered: [], flag: null });
    });

    it('keeps a message still waiting behind a first prompt being sent as the daemon shuts down, in its outbox', async () => {
      const dataDir = tempDataDir();
      // Its Enters are lost: the daemon is still pressing Enter on its task when it stops, the message behind it.
      const first = await agentDaemon('output', { dataDir, loseEnters: 10 });
      const zone = await addZone(first.client, tempRepo());
      const agent = await spawnAttached(first.client, zone.id, 'Tidy the docs');
      expect(await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });
      await vi.waitFor(() => expect(first.recorder.screenText(agent.sessionId)).toContain('Tidy the docs'), { timeout: 10_000 });
      await first.daemon.stop();

      const second = await agentDaemon('output', { dataDir });
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ messagesWaiting: 1, undelivered: [], flag: null });
    });

    it('forgets what was not delivered to an agent for good once the user clears it', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir, noSessionStart: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' });
      await first.daemon.stop();

      const second = await agentDaemon('output', { dataDir });
      await second.client.call('agent.clearUndelivered', { sessionId: agent.sessionId });
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ undelivered: [], flag: null });
      await second.daemon.stop();
      const third = await agentDaemon('output', { dataDir });
      expect((await third.client.call('agent.list'))[0]).toMatchObject({ undelivered: [], flag: null });
    });

    it('tells stopped by restart apart from stopped by the user and from a crash, after a shutdown and a hard kill', async () => {
      const dataDir = tempDataDir();
      // The crash first, on its own daemon over the same data: the fake runs one scenario per daemon.
      const crashing = await agentDaemon('crash', { dataDir });
      const zone = await addZone(crashing.client, tempRepo());
      const crashed = await crashing.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
      await untilState(crashing.recorder, crashed.sessionId, 'failed');
      await crashing.daemon.stop();

      const first = await agentDaemon('waiting', { dataDir });
      const stopped = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Stop me', ...SIZE });
      await untilState(first.recorder, stopped.sessionId, 'waiting');
      await first.client.call('agent.stop', { sessionId: stopped.sessionId });
      const shutDown = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Shut down under me', ...SIZE });
      const lost = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Keep going', ...SIZE });
      await untilState(first.recorder, shutDown.sessionId, 'waiting');
      await untilState(first.recorder, lost.sessionId, 'waiting');
      await first.daemon.stop();
      // As a daemon killed hard leaves it: the session still live, and the agent's last state a failed turn's.
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      db.prepare('UPDATE sessions SET ended_at = NULL, exit_code = NULL, stopped_by_restart = 0 WHERE id = ?').run(lost.sessionId);
      db.prepare("UPDATE agents SET state = 'failed' WHERE session_id = ?").run(lost.sessionId);
      db.close();
      const second = await agentDaemon('waiting', { dataDir });

      const states = Object.fromEntries((await second.client.call('agent.list')).map((agent) => [agent.sessionId, agent.state]));
      expect(states).toEqual({
        [crashed.sessionId]: 'failed',
        [stopped.sessionId]: 'done',
        [shutDown.sessionId]: 'stopped-by-restart',
        [lost.sessionId]: 'stopped-by-restart',
      });
      await second.daemon.stop();

      // And again across one more restart: nothing it marked changes, and nothing else is marked.
      const third = await agentDaemon('waiting', { dataDir });
      const again = Object.fromEntries((await third.client.call('agent.list')).map((agent) => [agent.sessionId, agent.state]));
      expect(again).toEqual(states);
    });

    it('resumes a Claude agent stopped by restart in its conversation, with no new prompt', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'waiting');
      await first.daemon.stop();
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed).toMatchObject({ sessionId: agent.sessionId, endedAt: null, state: 'idle' });
      await second.client.call('session.attach', { sessionId: agent.sessionId });
      await second.recorder.waitForText(agent.sessionId, 'Which database should I use');
      const sessionStart = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(sessionStart.payload).toMatchObject({ source: 'resume', session_id: agent.sessionId });
      await second.client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });
      await second.recorder.waitForText(agent.sessionId, 'Done: SQLite.');
      await expect(second.client.call('agent.resume', { sessionId: agent.sessionId })).rejects.toMatchObject({
        code: RPC_ERROR.invalidParams,
        message: expect.stringContaining('is still running'),
      });
      await expect(second.client.call('agent.resume', { sessionId: 'nope' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    });

    it('tells a Claude agent its daemon stopped mid-turn to carry on once resumed, and says nothing of the restart', async () => {
      const dataDir = tempDataDir();
      // Its turn's tool call never returns: it is still at work when the daemon shuts down.
      const first = await agentDaemon('output', { dataDir, hangTool: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'running');
      await first.daemon.stop();
      const second = await agentDaemon('output', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed.notice).toBeNull();
      const told = await untilHook(second.recorder, agent.sessionId, 'UserPromptSubmit');
      expect(told.payload.prompt).toBe('The app restarted; carry on from where you were.');
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ state: 'idle', notice: null }));
      await second.daemon.stop();

      // Told once: resumed again after a restart that found it idle, it stays idle.
      const third = await agentDaemon('output', { dataDir, home: first.home });
      await third.client.call('agent.resume', { sessionId: agent.sessionId });
      // At its prompt for its idle spell: anything typed at it would have come before.
      await untilHook(third.recorder, agent.sessionId, 'Notification', (e) => e.payload.notification_type === 'idle_prompt');
      expect(third.recorder.events.some(isHook(agent.sessionId, 'UserPromptSubmit'))).toBe(false);
      expect((await third.client.call('agent.list'))[0]).toMatchObject({ notice: null });
    });

    it('shows a resumed agent whose process then dies as failed, with no notice to soften it', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir, hangTool: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'running');
      await first.daemon.stop();
      const second = await agentDaemon('output', { dataDir, home: first.home });
      await second.client.call('agent.resume', { sessionId: agent.sessionId });
      const pid = (await second.client.call('session.list')).find((session) => session.id === agent.sessionId)!.pid;

      process.kill(pid, 'SIGKILL');

      await untilState(second.recorder, agent.sessionId, 'failed');
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ state: 'failed', notice: null });
    });

    it('tells it again, once, when the daemon restarts before its line could be typed', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir, hangTool: true });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'running');
      await first.daemon.stop();
      // Its session never says it is up, as a long conversation still loading: the line waits, and the daemon stops.
      const loading = await agentDaemon('output', { dataDir, home: first.home, noSessionStart: true });
      await loading.client.call('agent.resume', { sessionId: agent.sessionId });
      await loading.daemon.stop();
      const third = await agentDaemon('output', { dataDir, home: first.home });

      expect(await third.client.call('agent.resume', { sessionId: agent.sessionId })).toMatchObject({ cutOffMidTurn: true });

      const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
      expect((await third.recorder.waitFor(submitted)).payload.prompt).toBe('The app restarted; carry on from where you were.');
      await vi.waitFor(async () => expect((await third.client.call('agent.list'))[0]).toMatchObject({ state: 'idle', cutOffMidTurn: false }));
      expect(loading.recorder.events.filter(submitted)).toEqual([]);
      expect(third.recorder.events.filter(submitted)).toHaveLength(1);
    });

    it('tells a Codex agent cut off mid-turn to carry on in its own conversation', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Pick a database', ...SIZE });
      const stop = await untilHook(first.recorder, agent.sessionId, 'Stop');
      const thread = stop.payload.session_id;
      await first.daemon.stop();
      // As a daemon killed hard mid-turn leaves it: the session still live, the agent at work.
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      db.prepare('UPDATE sessions SET ended_at = NULL, exit_code = NULL, stopped_by_restart = 0 WHERE id = ?').run(agent.sessionId);
      db.prepare("UPDATE agents SET state = 'running' WHERE session_id = ?").run(agent.sessionId);
      db.close();
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      await second.client.call('agent.resume', { sessionId: agent.sessionId });
      await second.client.call('session.attach', { sessionId: agent.sessionId });

      const told = await untilHook(second.recorder, agent.sessionId, 'UserPromptSubmit');
      expect(told.payload).toMatchObject({ prompt: 'The app restarted; carry on from where you were.', session_id: thread });
      expect(await commandLine(second.client, agent.sessionId)).toContain(`resume ${thread}`);
    });

    it('tells a Claude agent a crashed daemon left mid-turn to carry on once resumed', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Run the tests', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'idle');
      await first.daemon.stop();
      // As a daemon killed hard mid-turn leaves it: the session still live, the agent at work.
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      db.prepare('UPDATE sessions SET ended_at = NULL, exit_code = NULL, stopped_by_restart = 0 WHERE id = ?').run(agent.sessionId);
      db.prepare("UPDATE agents SET state = 'running' WHERE session_id = ?").run(agent.sessionId);
      db.close();
      const second = await agentDaemon('output', { dataDir, home: first.home });

      await second.client.call('agent.resume', { sessionId: agent.sessionId });

      const told = await untilHook(second.recorder, agent.sessionId, 'UserPromptSubmit');
      expect(told.payload.prompt).toBe('The app restarted; carry on from where you were.');
    });

    it('holds a message to a Claude agent resumed with no new prompt until its session is up, then sends it', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'waiting');
      await first.daemon.stop();
      // Its session never says it is up by a hook: only its prompt, drawn on its screen once it is given up on, does.
      const clock = createFakeClock(new Date());
      const second = await agentDaemon('waiting', { dataDir, home: first.home, clock, noSessionStart: true, promptBox: true });

      await second.client.call('agent.resume', { sessionId: agent.sessionId });
      await second.client.call('session.attach', { sessionId: agent.sessionId });
      expect(await second.client.call('agent.answer', { sessionId: agent.sessionId, text: 'MariaDB' })).toEqual({ queued: true });
      await second.recorder.waitForText(agent.sessionId, 'Which database should I use');
      expect(second.recorder.screenText(agent.sessionId)).not.toContain('MariaDB');

      clock.advance(60_000);
      await second.recorder.waitForText(agent.sessionId, 'Done: MariaDB.');
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ unsent: null, queuedUntilUp: 0 });
    });

    it('starts a Claude agent that never had a turn fresh under the same id, instead of failing to resume it', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      await first.daemon.stop();
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed).toMatchObject({ sessionId: agent.sessionId, endedAt: null, notice: null });
      const sessionStart = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(sessionStart.payload).toMatchObject({ source: 'startup', session_id: agent.sessionId });
    });

    it('starts a Claude agent whose transcript is gone fresh on its task', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
      await untilState(first.recorder, agent.sessionId, 'waiting');
      await first.daemon.stop();
      rmSync(join(first.home, '.claude', 'projects'), { recursive: true, force: true });
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed.notice).toBe('No earlier conversation: started fresh');
      const sessionStart = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(sessionStart.payload).toMatchObject({ source: 'startup', session_id: agent.sessionId });
      // Its task goes again as its first message.
      await second.client.call('session.attach', { sessionId: agent.sessionId });
      await second.recorder.waitForText(agent.sessionId, 'Which database should I use');
      // Its first turn in the new conversation has begun: the notice is over.
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ notice: null }));
    });

    it('keeps the notice of a Claude agent with a lost conversation and no task until a turn begins', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('output', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
      // Its one turn is typed at its prompt, so it has had a turn but has no task to retype.
      await first.client.call('agent.answer', { sessionId: agent.sessionId, text: 'Pick a database' });
      await untilHook(first.recorder, agent.sessionId, 'Stop');
      await first.daemon.stop();
      rmSync(join(first.home, '.claude', 'projects'), { recursive: true, force: true });
      const second = await agentDaemon('output', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed.notice).toBe('No earlier conversation: started fresh');
      // Up and at its prompt, with no turn begun: it is still there.
      await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ state: 'idle' }));
      expect((await second.client.call('agent.list'))[0]).toMatchObject({ notice: 'No earlier conversation: started fresh' });
      // Its next turn begins: it is over.
      await second.client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });
      await vi.waitFor(async () => expect((await second.client.call('agent.list'))[0]).toMatchObject({ notice: null }));
    });

    /** Types a message at the resumed Codex agent once its composer is up, as the user would. */
    async function carryOn({ client, recorder }: Awaited<ReturnType<typeof agentDaemon>>, sessionId: string) {
      await client.call('session.attach', { sessionId });
      await recorder.waitForText(sessionId, 'default · ');
      await client.call('session.write', { sessionId, data: 'Carry on\r' });
    }

    it('starts a Codex agent that has no session id fresh, saying nothing', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', ...SIZE });
      await first.daemon.stop();
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      const resumed = await second.client.call('agent.resume', { sessionId: agent.sessionId });

      expect(resumed).toMatchObject({ endedAt: null, notice: null });
      // Codex fires its `SessionStart` with its first prompt, typed here by the user.
      await carryOn(second, agent.sessionId);
      const sessionStart = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(sessionStart.payload).toMatchObject({ source: 'startup' });
    });

    it('resumes a Codex agent in its own conversation, by the id Codex gave it', async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Pick a database', ...SIZE });
      const started = await untilHook(first.recorder, agent.sessionId, 'SessionStart');
      const thread = started.payload.session_id as string;
      expect(thread).not.toBe(agent.sessionId);
      await untilHook(first.recorder, agent.sessionId, 'Stop');
      await first.daemon.stop();
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      await second.client.call('agent.resume', { sessionId: agent.sessionId });

      await second.client.call('session.attach', { sessionId: agent.sessionId });
      await second.recorder.waitForText(agent.sessionId, 'Which database should I use');
      await carryOn(second, agent.sessionId);
      const resumed = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(resumed.payload).toMatchObject({ source: 'resume', session_id: thread });
      expect(await commandLine(second.client, agent.sessionId)).toContain(`resume ${thread}`);
    });

    it("starts a Codex agent afresh when Codex can't resume its conversation, and says so", async () => {
      const dataDir = tempDataDir();
      const first = await agentDaemon('waiting', { dataDir });
      const zone = await addZone(first.client, tempRepo());
      const agent = await first.client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Pick a database', ...SIZE });
      await untilHook(first.recorder, agent.sessionId, 'Stop');
      await first.daemon.stop();
      // Its conversation is gone: Codex pruned it, or the user deleted it.
      rmSync(join(first.home, '.codex', 'sessions'), { recursive: true, force: true });
      const second = await agentDaemon('waiting', { dataDir, home: first.home });

      await second.client.call('agent.resume', { sessionId: agent.sessionId });

      // Said once it has started afresh; a resume after a restart says nothing.
      const live = await second.recorder.waitForAgent(agent.sessionId, (a) => a.endedAt === null && a.notice !== null);
      expect(live.notice).toContain('started a new conversation');
      expect(live.state).not.toBe('failed');
      await carryOn(second, agent.sessionId);
      const fresh = await untilHook(second.recorder, agent.sessionId, 'SessionStart');
      expect(fresh.payload).toMatchObject({ source: 'startup' });
    });
  });
});

describe('an agent that exited', () => {
  /** Spawns an agent, waits for its turn to end on a question, and quits it as the user would (EOF at its prompt). */
  async function exitedAgent(harness: Harness = 'claude') {
    const daemon = await agentDaemon('waiting');
    const zone = await addZone(daemon.client, tempRepo());
    const agent = await daemon.client.call('agent.spawn', { zoneId: zone.id, harness, prompt: 'Pick a database', ...SIZE });
    await untilHook(daemon.recorder, agent.sessionId, 'Stop');
    await daemon.client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    const ended = await daemon.recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId !== null);
    return { ...daemon, agent: ended };
  }

  it('drops its pane into a shell in its folder, under its last output', async () => {
    const { client, recorder, agent } = await exitedAgent();

    expect(agent).toMatchObject({ exitCode: 0, endedAt: expect.any(String) });
    const shellId = agent.shellSessionId!;
    expect((await client.call('session.list')).find((session) => session.id === shellId)).toMatchObject({ harness: null, cwd: agent.cwd });
    await client.call('session.attach', { sessionId: shellId });
    await recorder.waitForText(shellId, 'Which database should I use');
    await client.call('session.write', { sessionId: shellId, data: 'pwd\r' });
    await recorder.waitForText(shellId, agent.cwd);
    // It is no shell tile of its own.
    expect(await client.call('shell.list')).toEqual([]);
  });

  it('restarts in its own conversation, ending its shell', async () => {
    const { client, recorder, agent } = await exitedAgent();
    const shellId = agent.shellSessionId!;

    const restarted = await client.call('agent.resume', { sessionId: agent.sessionId });

    expect(restarted).toMatchObject({ sessionId: agent.sessionId, endedAt: null, shellSessionId: null });
    const sessionStart = await untilHook(recorder, agent.sessionId, 'SessionStart', (e) => e.payload.source === 'resume');
    expect(sessionStart.payload).toMatchObject({ session_id: agent.sessionId });
    expect((await client.call('session.list')).map((session) => session.id)).not.toContain(shellId);
  });

  it('restarts one that never had a turn fresh under the same id', async () => {
    const daemon = await agentDaemon('waiting');
    const zone = await addZone(daemon.client, tempRepo());
    const agent = await daemon.client.call('agent.spawn', { zoneId: zone.id, ...SIZE });
    await daemon.client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    await daemon.recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId !== null);

    const restarted = await daemon.client.call('agent.resume', { sessionId: agent.sessionId });

    expect(restarted).toMatchObject({ sessionId: agent.sessionId, endedAt: null, notice: null });
    const sessionStart = await untilHook(daemon.recorder, agent.sessionId, 'SessionStart', (e) => e.payload.source === 'startup');
    expect(sessionStart.payload).toMatchObject({ session_id: agent.sessionId });
  });

  it('starts a Codex agent afresh when Codex can\'t resume its conversation', async () => {
    const { client, recorder, agent, home } = await exitedAgent('codex');
    rmSync(join(home, '.codex', 'sessions'), { recursive: true, force: true });

    await client.call('agent.resume', { sessionId: agent.sessionId });

    const live = await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt === null && a.notice !== null);
    expect(live.notice).toContain('started a new conversation');
  });

  it('asks before ending a shell that is running something', async () => {
    const { client, recorder, agent } = await exitedAgent();
    const shellId = agent.shellSessionId!;
    await client.call('session.attach', { sessionId: shellId });
    // A subshell: it is in the foreground before it says so. Typed, the word is split, so only its output matches.
    await client.call('session.write', { sessionId: shellId, data: '(echo bu""sy; sleep 30)\r' });
    await recorder.waitForText(shellId, 'busy');

    await expect(client.call('agent.resume', { sessionId: agent.sessionId })).rejects.toMatchObject({ code: AGENT_ERROR.shellBusy });
    await expect(client.call('agent.resume', { sessionId: agent.sessionId, force: true })).resolves.toMatchObject({ endedAt: null });
  });

  it('shows its own ended session again once its shell exits, keeping no screen of that shell', async () => {
    const { client, recorder, agent, dataDir } = await exitedAgent();
    const shellId = agent.shellSessionId!;
    const screen = join(dataDir, 'scrollback', `${shellId}.json`);
    await client.call('session.attach', { sessionId: shellId });
    await recorder.waitForText(shellId, 'Which database should I use');

    await client.call('session.write', { sessionId: shellId, data: 'exit\r' });

    await recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId === null);
    await expect.poll(() => existsSync(screen)).toBe(false);
    // Nor is it written back once the exit has finished.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(screen)).toBe(false);
    expect((await client.call('session.list')).map((session) => session.id)).not.toContain(shellId);
  });

  it('keeps its pin expanded while its shell is open, and drops it once the shell exits: a closed agent can be pinned no more', async () => {
    const { client, agent } = await exitedAgent();
    const shellId = agent.shellSessionId!;
    expect((await client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: true })).pinnedExpanded).toBe(true);

    await client.call('session.write', { sessionId: shellId, data: 'exit\r' });

    const now = async () => (await client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!;
    await expect.poll(async () => { const a = await now(); return { shell: a.shellSessionId, pinned: a.pinnedExpanded }; }).toEqual({ shell: null, pinned: false });
    await expect(client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: true })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringContaining('is closed'),
    });
    // Unpinning one is no harm.
    expect((await client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: false })).pinnedExpanded).toBe(false);
  });

  it('drops its pin when it is closed paused, or exits with no folder for a shell to open in', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const spawnIdle = async () => {
      const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
      await untilHook(recorder, agent.sessionId, 'Stop');
      expect((await client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: true })).pinnedExpanded).toBe(true);
      return agent;
    };

    // Paused, it keeps its pin; closed paused, it never settles an exit, and drops it.
    const paused = await spawnIdle();
    await client.call('agent.pause', { sessionId: paused.sessionId });
    expect((await recorder.waitForAgent(paused.sessionId, (a) => a.state === 'hibernated')).pinnedExpanded).toBe(true);
    await client.call('agent.stop', { sessionId: paused.sessionId });
    await recorder.waitForAgent(paused.sessionId, (a) => a.state !== 'hibernated' && !a.pinnedExpanded);

    // Its folder gone, its pane drops into no shell, which nothing else would announce.
    const homeless = await spawnIdle();
    rmSync(homeless.cwd, { recursive: true, force: true });
    await client.call('session.write', { sessionId: homeless.sessionId, data: '\x04' });
    const closed = await recorder.waitForAgent(homeless.sessionId, (a) => a.endedAt !== null && !a.pinnedExpanded);
    expect(closed.shellSessionId).toBeNull();
  });

  it('drops the pin of an agent that closed as the daemon stopped, when it starts again', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('waiting', { dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
    await untilHook(first.recorder, agent.sessionId, 'Stop');
    await first.client.call('agent.setPinnedExpanded', { sessionId: agent.sessionId, pinned: true });
    await first.daemon.stop();
    // As an exit that landed while the daemon closed leaves it: ended by itself, its pane never settled into a shell.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.prepare('UPDATE sessions SET stopped_by_restart = 0 WHERE id = ?').run(agent.sessionId);
    db.close();

    const second = await agentDaemon('waiting', { dataDir, home: first.home });
    expect((await second.client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)).toMatchObject({ pinnedExpanded: false, shellSessionId: null });
  });

  it('ends its shell with it when it is deleted', async () => {
    const { client, agent } = await exitedAgent();

    await client.call('agent.delete', { sessionId: agent.sessionId, force: true });

    expect((await client.call('session.list')).map((session) => session.id)).not.toContain(agent.shellSessionId);
  });

  it("doesn't count its shell as a live session: the daemon stops without asking, ending the shell", async () => {
    const { daemon, client, agent } = await exitedAgent();
    const shell = (await client.call('session.list')).find((session) => session.id === agent.shellSessionId)!;

    expect(await client.call('daemon.health')).toMatchObject({ liveSessions: 0 });
    expect(await client.call('daemon.stop', {})).toEqual({ stopped: true, liveSessions: 0 });

    await daemon.closed;
    await expect.poll(() => isProcessAlive(shell.pid)).toBe(false);
  });
});

/** Spawns an agent and attaches to its session, so the recorder sees its screen. */
async function spawnAttached(client: DaemonClient, zoneId: string, prompt?: string, harness: Harness = 'claude'): Promise<Agent> {
  const agent = await client.call('agent.spawn', { zoneId, prompt, harness, ...SIZE });
  await client.call('session.attach', { sessionId: agent.sessionId });
  return agent;
}

describe("the daemon's log of how an agent's session ended", () => {
  /** A daemon whose log is kept, with a fake claude agent sitting at its prompt after its first turn. */
  async function idleAgent() {
    const logs: string[] = [];
    const daemon = await agentDaemon('waiting', { log: (message) => void logs.push(message) });
    const zone = await addZone(daemon.client, tempRepo());
    const agent = await daemon.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Pick a database', ...SIZE });
    await untilHook(daemon.recorder, agent.sessionId, 'Stop');
    const pid = (await daemon.client.call('session.list')).find((session) => session.id === agent.sessionId)!.pid;
    return { ...daemon, agent, pid, logs };
  }

  /** The line the daemon logged when the session `sessionId` ended. */
  async function exitLine(logs: string[], sessionId: string): Promise<string> {
    let line: string | undefined;
    await vi.waitFor(() => {
      line = logs.find((message) => message.startsWith(`claude session ${sessionId} `) && message.includes(' exited '));
      expect(line).toBeDefined();
    }, { timeout: 5_000 });
    return line!;
  }

  it('names the signal, and that the daemon did not send it, when something outside the daemon ends the agent', async () => {
    // As a `pkill -f <word>` run anywhere on the machine does to every process whose argv, prompt included, names the word.
    const { agent, pid, logs } = await idleAgent();

    process.kill(pid, 'SIGTERM');

    expect(await exitLine(logs, agent.sessionId)).toBe(
      `claude session ${agent.sessionId} (pid ${pid}) exited on SIGTERM, not ended by the daemon`,
    );
  });

  it('names the exit code when the agent quits by itself', async () => {
    const { client, agent, pid, logs } = await idleAgent();

    await client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });

    expect(await exitLine(logs, agent.sessionId)).toBe(
      `claude session ${agent.sessionId} (pid ${pid}) exited with code 0, not ended by the daemon`,
    );
  });

  it('names who had the daemon end it', async () => {
    const { client, agent, pid, logs } = await idleAgent();

    await client.call('agent.stop', { sessionId: agent.sessionId });

    expect(await exitLine(logs, agent.sessionId)).toMatch(
      new RegExp(`^claude session ${agent.sessionId} \\(pid ${pid}\\) exited .*, ended by the daemon for the app's agent\\.stop$`),
    );
  });

  it('names its shutdown when the daemon stops', async () => {
    const { daemon, agent, pid, logs } = await idleAgent();

    await daemon.stop();

    expect(await exitLine(logs, agent.sessionId)).toMatch(
      new RegExp(`^claude session ${agent.sessionId} \\(pid ${pid}\\) exited .*, ended by the daemon for its shutdown$`),
    );
  });

  it("names the app's delete, for the session and for the agent", async () => {
    const { client, agent, pid, logs } = await idleAgent();

    await client.call('agent.delete', { sessionId: agent.sessionId, force: true });

    expect(await exitLine(logs, agent.sessionId)).toMatch(
      new RegExp(`^claude session ${agent.sessionId} \\(pid ${pid}\\) exited .*, ended by the daemon for its delete for the app's agent\\.delete$`),
    );
    expect(logs.find((message) => message.startsWith(`deleted agent ${agent.sessionId} `))).toMatch(/ for the app's agent\.delete$/);
  });

  it("names the app's restart, and ends the shell its pane dropped into for it", async () => {
    const { client, recorder, agent, logs } = await idleAgent();
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    const ended = await recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId !== null);

    await client.call('agent.resume', { sessionId: agent.sessionId });

    await vi.waitFor(() => expect(logs).toContain(`relaunched claude agent ${agent.sessionId} to restart it, for the app's agent.resume`), {
      timeout: 5_000,
    });
    await vi.waitFor(() => expect(logs.find((message) => message.startsWith(`shell session ${ended.shellSessionId} `))).toMatch(
      /, ended by the daemon for its agent's restart for the app's agent\.resume$/,
    ), { timeout: 5_000 });
  });
});

describe('the needs-you inbox', () => {
  it("answers a waiting agent: its last message is the context, and the answer resumes it", async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Pick a database');
    expect(agent).toMatchObject({ lastMessage: null, permissions: [] });

    const waiting = await untilState(recorder, agent.sessionId, 'waiting');
    expect(waiting.lastMessage).toBe('Which database should I use, Postgres or SQLite?');
    const answered = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });

    await recorder.waitForText(agent.sessionId, 'Going with SQLite.');
    const resumed = await untilState(recorder, agent.sessionId, 'idle', answered);
    expect(statesOf(recorder.events.slice(answered), agent.sessionId)).toEqual(['thinking', 'running', 'thinking', 'idle']);
    expect(resumed.lastMessage).toBe('Going with SQLite.');
    // While it worked on the answer, the old question was not its last word.
    const working = recorder.events.slice(answered).filter(isAgentUpdate).find((e) => e.agent.state === 'running')!;
    expect(working.agent.lastMessage).toBeNull();
  });

  it('says when its own turn last ended, each time it ends, and keeps it through its next turn', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Pick a database');
    expect(agent.finishedAt).toBeNull();

    const first = await recorder.waitForAgent(agent.sessionId, (a) => a.finishedAt !== null);
    const answered = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });
    const working = await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'running', answered);
    expect(working.finishedAt).toBe(first.finishedAt);
    const second = await recorder.waitForAgent(agent.sessionId, (a) => a.finishedAt !== first.finishedAt, answered);
    expect(second.finishedAt! > first.finishedAt!).toBe(true);
  });

  it('types answers sent at once one after the other, never run together', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Pick a database');
    await untilState(recorder, agent.sessionId, 'waiting');

    await Promise.all([
      client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' }),
      client.call('agent.answer', { sessionId: agent.sessionId, text: 'Ship it' }),
    ]);

    await recorder.waitForText(agent.sessionId, 'Going with SQLite.');
    await recorder.waitForText(agent.sessionId, 'Done: Ship it.');
  });

  it('sends a multi-line answer as one message, its lines kept, pasted as a terminal pastes it', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Pick a database');
    await untilState(recorder, agent.sessionId, 'waiting');
    const answered = recorder.events.length;

    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite,\r\nfor now\n' });

    await untilState(recorder, agent.sessionId, 'idle', answered);
    const { entries } = await client.call('agent.transcript', { sessionId: agent.sessionId });
    expect(entries.filter((entry) => entry.kind === 'user')).toMatchObject([
      { kind: 'user', text: 'Pick a database' },
      { kind: 'user', text: 'SQLite,\nfor now' },
    ]);
  });

  it('pastes a one-line answer when asked to, as a dropped file is pasted', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Pick a database');
    await untilState(recorder, agent.sessionId, 'waiting');

    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'See /tmp/shot.png', paste: true });

    await recorder.waitForText(agent.sessionId, 'Going with See /tmp/shot.png.');
  });

  it('refuses an empty answer, an unknown or ended agent, and an agent that needs permission', async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    await untilState(recorder, agent.sessionId, 'needs-permission');

    const refused = { code: RPC_ERROR.invalidParams };
    await expect(client.call('agent.answer', { sessionId: agent.sessionId, text: 'yes' })).rejects.toMatchObject(refused);
    await expect(client.call('agent.answer', { sessionId: agent.sessionId, text: ' \n ' })).rejects.toMatchObject(refused);
    await expect(client.call('agent.answer', { sessionId: 'nope', text: 'hi' })).rejects.toMatchObject(refused);
    await client.call('session.kill', { sessionId: agent.sessionId });
    await expect(client.call('agent.answer', { sessionId: agent.sessionId, text: 'hi' })).rejects.toMatchObject(refused);
  });

  it('holds its PermissionRequest open and allows the tool call through it', async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    expect(asking.state).toBe('needs-permission');
    expect(asking.permissions).toEqual([
      {
        id: expect.any(String),
        toolName: 'Bash',
        toolInput: { command: 'rm -rf dist', description: 'Remove build output' },
        subagent: null,
        requestedAt: expect.any(String),
        heldUntil: expect.any(String),
        asksInTerminal: true,
        sessionGrant: null,
        questions: null,
        dialog: null,
        plan: null,
      },
    ]);
    // Claude asks in its terminal too while the hook is held, and says so with its permission_prompt notification:
    // the decision is marked once that notification's own update has landed.
    await recorder.waitForText(agent.sessionId, '(y/n)');
    const notified = await recorder.waitFor(
      (e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.payload.notification_type === 'permission_prompt',
    );
    await recorder.waitForAgent(agent.sessionId, () => true, recorder.events.indexOf(notified) + 1);
    const decided = recorder.events.length;
    const requestId = asking.permissions[0]!.id;
    await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId, behavior: 'allow' });

    await recorder.waitForText(agent.sessionId, 'Removed dist.');
    await untilState(recorder, agent.sessionId, 'idle', decided);
    const after = recorder.events.slice(decided).filter(isAgentUpdate);
    expect(after[0]!.agent).toMatchObject({ state: 'running', permissions: [] });
    expect(after.every((e) => e.agent.permissions.length === 0)).toBe(true);
  });

  it("answers at once a request only a person may allow, holding and listing nothing: Claude's own dialog then flags it", async () => {
    const logged: string[] = [];
    const { client, recorder } = await agentDaemon('permission', { personOnlyPermissions: true, log: (line) => logged.push(line) });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');

    // The fake draws its dialog only once its hook has answered: no hold, so it comes at once.
    await recorder.waitForText(agent.sessionId, '(y/n)');
    const notified = await recorder.waitFor(
      (e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.payload.notification_type === 'permission_prompt',
    );
    const asked = recorder.events.find((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.payload.hook_event_name === 'PermissionRequest');
    expect(asked!.payload).not.toHaveProperty('permission_suggestions');
    const before = recorder.events.slice(0, recorder.events.indexOf(notified)).filter(isAgentUpdate).filter((e) => e.agent.sessionId === agent.sessionId);
    expect(before.every((e) => e.agent.permissions.length === 0 && e.agent.state !== 'needs-permission')).toBe(true);
    expect(logged.some((line) => line.includes('Claude asks a person, not the board, to allow Bash'))).toBe(true);

    // Its dialog is real, so its notification flags the agent, with nothing for the inbox to answer.
    const flagged = await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'needs-permission', recorder.events.indexOf(notified));
    expect(flagged.permissions).toEqual([]);
    const typed = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await recorder.waitForText(agent.sessionId, 'Removed dist.');
    await untilState(recorder, agent.sessionId, 'idle', typed);
  });

  it('denies the tool call through its PermissionRequest, and refuses a second decision', async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const { permissions } = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);

    const decision = { sessionId: agent.sessionId, requestId: permissions[0]!.id };
    await client.call('agent.decidePermission', { ...decision, behavior: 'deny', message: 'Keep dist' });

    await recorder.waitForText(agent.sessionId, 'Okay, I left dist alone.');
    await expect(client.call('agent.decidePermission', { ...decision, behavior: 'allow' })).rejects.toMatchObject({
      code: AGENT_ERROR.permissionGone,
    });
    await expect(
      client.call('agent.decidePermission', { ...decision, behavior: 'maybe' as 'allow' }),
    ).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it("keeps the agent's own prompt answerable from the inbox past the short hold, as its terminal asks too", async () => {
    const { client, recorder } = await agentDaemon('permission', { permissionHoldMs: 300 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const [prompt] = (await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0)).permissions;
    await recorder.waitForText(agent.sessionId, '(y/n)');

    await new Promise((resolve) => setTimeout(resolve, 900));
    const now = (await client.call('agent.list')).find((a) => a.sessionId === agent.sessionId);
    expect(now).toMatchObject({ state: 'needs-permission', permissions: [{ id: prompt!.id, heldUntil: expect.any(String) }] });

    await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: prompt!.id, behavior: 'allow' });
    await recorder.waitForText(agent.sessionId, 'Removed dist.');
    await recorder.waitForAgent(agent.sessionId, (a) => a.state !== 'needs-permission' && a.permissions.length === 0);
  });

  it("clears the agent's own held prompt once it is answered in its terminal instead", async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const [prompt] = (await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0)).permissions;
    await recorder.waitForText(agent.sessionId, '(y/n)');

    const typed = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await recorder.waitForText(agent.sessionId, 'Removed dist.');
    const moved = await recorder.waitForAgent(agent.sessionId, (a) => a.state !== 'needs-permission', typed);
    expect(moved.permissions).toEqual([]);
    await expect(
      client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: prompt!.id, behavior: 'allow' }),
    ).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });
  });

  it("clears the agent's own held prompt once a call allowed in its terminal fails", async () => {
    const { client, recorder } = await agentDaemon('permission', { toolFails: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const [prompt] = (await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0)).permissions;
    await recorder.waitForText(agent.sessionId, '(y/n)');

    const typed = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await recorder.waitForText(agent.sessionId, 'Error: Bash failed');
    const moved = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0, typed);
    expect(moved.state).not.toBe('needs-permission');
    await expect(
      client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: prompt!.id, behavior: 'deny' }),
    ).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });
  });

  it("lists Claude's question tool call as its questions, holds it, and sends the answers kept on it to Claude's dialog on Send", async () => {
    const { client, recorder } = await agentDaemon('ask-questions');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the build');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    await recorder.waitForText(agent.sessionId, '3. Other');
    const now = (await client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)!;
    expect(now.state).toBe('waiting');
    expect(now.permissions).toEqual([
      expect.objectContaining({
        toolName: 'AskUserQuestion',
        heldUntil: expect.any(String),
        sessionGrant: null,
        questions: [expect.objectContaining({ question: 'Which cache should the build use?', header: 'Cache' })],
        dialog: { answers: [null], sentAt: null, keptOpen: false },
      }),
    ]);
    const ref = { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    // Only its answers answer it: an allow would answer none of its questions, and keys typed at it would pick one.
    await expect(client.call('agent.decidePermission', { ...ref, behavior: 'allow' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('agent.answer', { sessionId: agent.sessionId, text: 'Redis' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('agent.sendAnswers', ref)).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 7 } })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { pick: 0 } as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });

    // An answer is kept, and every window hears it, but nothing reaches Claude until Send.
    const picked = recorder.events.length;
    await client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 0 } });
    await recorder.waitForAgent(agent.sessionId, (a) => a.permissions[0]?.dialog?.answers[0] !== null, picked);
    expect(recorder.screenText(agent.sessionId)).not.toContain('Going with');

    const sent = recorder.events.length;
    await client.call('agent.sendAnswers', ref);
    await recorder.waitForText(agent.sessionId, 'Going with Redis.');
    await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0 && a.state !== 'waiting', sent);
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 1 } })).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });
  });

  it("clears Claude's questions once answered in its terminal, refusing an answer from the board after", async () => {
    const logged: string[] = [];
    const { client, recorder } = await agentDaemon('ask-questions', { log: (line) => logged.push(line) });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the build');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    await recorder.waitForText(agent.sessionId, '3. Other');
    const typed = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: '2\r' });
    await recorder.waitForText(agent.sessionId, 'Going with In memory.');
    await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0 && a.state !== 'waiting', typed);
    const ref = { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 0 } })).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });
    await expect(client.call('agent.sendAnswers', ref)).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });
    // Its dialog closing hung up the hook too, yet its call ran: no decline is read into that.
    await new Promise((resolve) => setTimeout(resolve, 3_200));
    expect(logged.filter((line) => line.includes('declined'))).toEqual([]);
  });

  it("clears Claude's questions, and moves the agent to idle, once they are declined in its terminal (Esc), which ends its turn with no hook", async () => {
    const { client, recorder } = await agentDaemon('ask-questions');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the build');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    await recorder.waitForText(agent.sessionId, '3. Other');
    const declined = recorder.events.length;
    // The fake takes Ctrl-C at its dialog as Claude takes Esc there; written as keys, not the board's interrupt.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x03' });
    await recorder.waitForText(agent.sessionId, 'User declined to answer questions');
    const idle = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0 && a.state === 'idle', declined);
    expect(idle.flag).toBeNull();
    const ref = { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 0 } })).rejects.toMatchObject({ code: AGENT_ERROR.permissionGone });

    // Back at its prompt: its next turn runs as any other.
    const next = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'carry on\r' });
    await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'idle' && a.lastMessage?.includes('carry on') === true, next);
  });

  it("says Claude kept its dialog open when its call doesn't run after the answers were sent, until its terminal answers", async () => {
    const { client, recorder } = await agentDaemon('ask-questions', { questionsKeepDialog: true, dialogTakeMs: 300 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the build');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    await recorder.waitForText(agent.sessionId, '3. Other');
    const ref = { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    await client.call('agent.answerQuestion', { ...ref, index: 0, answer: { text: 'Memcached' } });
    await client.call('agent.sendAnswers', ref);

    // Sent already: another answer says so, rather than that the terminal answered.
    await expect(client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 1 } })).rejects.toMatchObject({
      code: AGENT_ERROR.permissionGone,
      message: expect.stringContaining('answers were already sent from the board'),
    });

    const kept = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions[0]?.dialog?.keptOpen === true);
    expect(kept.state).toBe('waiting');
    expect(kept.permissions[0]).toMatchObject({ heldUntil: null, dialog: { sentAt: expect.any(String) } });

    const typed = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: '1\r' });
    await recorder.waitForText(agent.sessionId, 'Going with Redis.');
    await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0, typed);
  });

  it('flags the user when Claude runs its questions without the answers sent from the board', async () => {
    const { client, recorder } = await agentDaemon('ask-questions', { questionsDropAnswers: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the build');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
    await recorder.waitForText(agent.sessionId, '3. Other');
    const ref = { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    await client.call('agent.answerQuestion', { ...ref, index: 0, answer: { option: 0 } });
    const sent = recorder.events.length;
    await client.call('agent.sendAnswers', ref);
    await recorder.waitForText(agent.sessionId, 'No answer came.');
    const flagged = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0 && a.flag !== null, sent);
    expect(flagged.flag).toMatchObject({ reason: ANSWERS_DROPPED_FLAG, to: 'user', via: null });
  });

  /** A Claude agent whose every PostToolUse also sends a late permission_prompt notification. */
  async function withLatePrompt(scenario: FakeScenario) {
    const { client, recorder, home } = await agentDaemon(scenario, { permissionHoldMs: 300, stepDelayMs: 1500 });
    // A permission_prompt Notification that reaches the daemon 1 s after each PostToolUse, as one still in flight when
    // the prompt was answered would.
    const notification = JSON.stringify({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    const late = `cat > /dev/null; sleep 1; curl -s -o /dev/null -X POST -H "Authorization: Bearer $${HOOK_TOKEN_ENV}" -H 'Content-Type: application/json' --data '${notification}' "$${HOOK_URL_ENV}"`;
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: late }] }] } }));
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    return { client, recorder, agent };
  }

  it('ignores a permission_prompt notification that lands after its prompt was answered in the terminal', async () => {
    const { client, recorder, agent } = await withLatePrompt('permission');
    await untilState(recorder, agent.sessionId, 'needs-permission');
    await recorder.waitForText(agent.sessionId, '(y/n)');
    const answered = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await untilState(recorder, agent.sessionId, 'thinking', answered);

    const notifications = () => recorder.events.filter((e) => e.type === 'hook' && e.event === 'Notification' && e.payload.notification_type === 'permission_prompt').length;
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.event === 'Notification' && notifications() >= 2);
    // The fake's own notification came with the prompt; the second is the late copy. Let the daemon handle it, then check it didn't put the agent back to needs-permission.
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The turn is still going on: the answered prompt left it thinking, and the late notification must not change that.
    const states = statesOf(recorder.events.slice(answered), agent.sessionId);
    expect(states.slice(states.indexOf('thinking'))).not.toContain('needs-permission');
    expect((await client.call('agent.list'))[0]!.state).not.toBe('needs-permission');
  }, 20_000);

  it('still shows a genuine second permission prompt after a late notification of the first was ignored', async () => {
    const { client, recorder, agent } = await withLatePrompt('two-permissions');
    const asks = (command: string) => (a: Agent) => a.state === 'needs-permission' && a.permissions.some((p) => (p.toolInput as { command?: string }).command === command);
    await recorder.waitForAgent(agent.sessionId, asks('rm -rf dist'));
    await recorder.waitForText(agent.sessionId, '(y/n)');
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });

    // The first prompt's late notification is ignored (dropped), then the second prompt is a new one and must show.
    const second = await recorder.waitForAgent(agent.sessionId, asks('rm -rf build'));
    expect(second.permissions).toHaveLength(1);
    await recorder.waitForText(agent.sessionId, '(y/n)');
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await recorder.waitForText(agent.sessionId, 'Removed build.');
  }, 30_000);

  describe("Claude's plan approval", () => {
    it('holds it as a permission with its plan to read, and its first yes leaves plan mode for auto mode, its row kept till Claude moves on', async () => {
      const { client, recorder } = await agentDaemon('plan-mode');
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Add a cache');

      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
      expect(asking.state).toBe('needs-permission');
      expect(asking.permissions[0]).toMatchObject({ toolName: 'ExitPlanMode', plan: expect.stringContaining('# Add a cache'), sessionGrant: 'auto mode', questions: null });
      const sent = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id, behavior: 'allow', scope: 'session' });
      // Sent, not yet taken: the row stays, read only, and the agent still waits on it.
      const answered = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0 || a.permissions[0]!.planSent !== undefined, sent);
      expect(answered.state).toBe('needs-permission');
      expect(answered.permissions[0]).toMatchObject({ id: asking.permissions[0]!.id, heldUntil: null, planSent: { keptOpen: false } });
      await recorder.waitForText(agent.sessionId, 'Starting on the plan.');
      await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0, sent);
      expect(recorder.screenText(agent.sessionId)).toContain('Auto mode on');
      expect(recorder.screenText(agent.sessionId)).not.toContain('Still in plan mode');
      expect(recorder.screenText(agent.sessionId)).not.toContain('Accepting edits');
    });

    it('approving each edit takes it out of plan mode, so it starts', async () => {
      const { client, recorder } = await agentDaemon('plan-mode');
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Add a cache');

      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id, behavior: 'allow' });
      await recorder.waitForText(agent.sessionId, 'Starting on the plan.');
      expect(recorder.screenText(agent.sessionId)).not.toContain('Still in plan mode');
      expect(recorder.screenText(agent.sessionId)).not.toContain('Accepting edits');
      expect(recorder.screenText(agent.sessionId)).not.toContain('Auto mode on');
    });

    it("keeps planning with what to change, when it's denied with a message", async () => {
      const { client, recorder } = await agentDaemon('plan-mode');
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Add a cache');

      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id, behavior: 'deny', message: 'Use the LRU first' });
      await recorder.waitForText(agent.sessionId, 'Keeping on planning: Use the LRU first.');
    });
  });

  describe("allowing a Codex edit's files for the session", () => {
    const EVERY = { behavior: 'allow', scope: 'session' } as const;
    const EDIT_PROMPT = 'Would you like to make the following edits?';

    /** A fake Codex whose first edit the board holds, its session choice on offer. */
    async function askingToEdit(options: Parameters<typeof agentDaemon>[1] = {}) {
      const { client, recorder } = await agentDaemon('patch-permission', options);
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Change two files', 'codex');
      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0);
      expect(asking.permissions[0]).toMatchObject({ toolName: 'apply_patch', sessionGrant: 'edits to src/deploy.ts', heldUntil: expect.any(String) });
      return { client, recorder, sessionId: agent.sessionId, requestId: asking.permissions[0]!.id };
    }

    it("picks that choice in Codex's own prompt, and leaves later edits of the same files to it", async () => {
      const { client, recorder, sessionId, requestId } = await askingToEdit();
      expect(recorder.screenText(sessionId)).not.toContain(EDIT_PROMPT);

      const decided = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId, requestId, ...EVERY });
      await recorder.waitForText(sessionId, 'Allowed these files for the session');

      // The next one asked about is of the other file: the second edit of the first went through with no prompt.
      const next = await recorder.waitForAgent(sessionId, (a) => a.permissions.some((prompt) => prompt.id !== requestId), decided);
      expect(next.permissions).toEqual([expect.objectContaining({ sessionGrant: 'edits to src/notes.ts' })]);
      const edits = recorder.events.filter((e): e is HookEvent => e.type === 'hook' && e.sessionId === sessionId && e.payload.hook_event_name === 'PermissionRequest');
      expect(edits).toHaveLength(3);
      await client.call('agent.decidePermission', { sessionId, requestId: next.permissions[0]!.id, behavior: 'allow' });
      await recorder.waitForText(sessionId, 'Edits made: 3 of 3.');
      expect(recorder.screenText(sessionId).split(EDIT_PROMPT)).toHaveLength(2);
    });

    it('is not offered while a subagent waits on a permission of its own, and is again once that one is done', async () => {
      const { client, recorder } = await agentDaemon('patch-beside-subagent');
      const zone = await addZone(client, tempRepo());
      const { sessionId } = await spawnAttached(client, zone.id, 'Change a file', 'codex');
      const both = await recorder.waitForAgent(sessionId, (a) => a.permissions.length === 2);
      const own = both.permissions.find((prompt) => prompt.subagent === null)!;
      const other = both.permissions.find((prompt) => prompt.subagent !== null)!;
      expect(own).toMatchObject({ toolName: 'apply_patch', sessionGrant: null });
      await expect(client.call('agent.decidePermission', { sessionId, requestId: own.id, ...EVERY })).rejects.toThrow(/nothing to allow for the session/);
      // Still held, so Codex has drawn no prompt and nothing was typed.
      expect(recorder.screenText(sessionId)).not.toContain(EDIT_PROMPT);

      const decided = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId, requestId: other.id, behavior: 'deny' });
      await recorder.waitForAgent(sessionId, (a) => a.permissions.some((prompt) => prompt.id === own.id && prompt.sessionGrant !== null), decided);
      await client.call('agent.decidePermission', { sessionId, requestId: own.id, ...EVERY });
      await recorder.waitForText(sessionId, 'Allowed these files for the session');
    });

    it.each(['before the click', 'after it'])('types nothing where the user pressed a key in the terminal just %s, and keeps no grant', async (when) => {
      const { client, recorder, sessionId, requestId } = await askingToEdit();
      // An arrow key, which answers nothing.
      const press = () => client.call('session.write', { sessionId, data: '\x1b[B' });
      if (when === 'before the click') await press();
      const picking = client.call('agent.decidePermission', { sessionId, requestId, ...EVERY });
      const refused = expect(picking).rejects.toThrow(/you typed in .+'s terminal just now/);
      if (when === 'after it') await press();
      await refused;
      await recorder.waitForText(sessionId, EDIT_PROMPT);

      // Answered in the terminal, for this edit alone: the next of the same file is held as before.
      const answered = recorder.events.length;
      await client.call('session.write', { sessionId, data: 'y' });
      const next = await recorder.waitForAgent(sessionId, (a) => a.permissions.some((prompt) => prompt.id !== requestId), answered);
      expect(next.permissions).toEqual([expect.objectContaining({ sessionGrant: 'edits to src/deploy.ts', heldUntil: expect.any(String) })]);
      expect(recorder.screenText(sessionId)).not.toContain('Allowed these files for the session');
    });

    it('allows only the one edit with a plain allow: the next of the same file asks again', async () => {
      const { client, recorder, sessionId, requestId } = await askingToEdit();
      const decided = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId, requestId, behavior: 'allow' });
      const next = await recorder.waitForAgent(sessionId, (a) => a.permissions.some((prompt) => prompt.id !== requestId), decided);
      expect(next.permissions).toEqual([expect.objectContaining({ sessionGrant: 'edits to src/deploy.ts' })]);
      expect(recorder.screenText(sessionId)).not.toContain(EDIT_PROMPT);
    });

    it('lists an edit of those files Codex asks about all the same, for its terminal to answer', async () => {
      const { client, recorder, sessionId, requestId } = await askingToEdit({ patchAsksAgain: true });
      const decided = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId, requestId, ...EVERY });
      // Until the board reads its screen the agent shows as working: a command picked then would answer the prompt.
      await untilHook(recorder, sessionId, 'PermissionRequest', (e) => recorder.events.indexOf(e) >= decided);
      const early = await client.call('agent.typeCommand', { sessionId, command: '/status' });
      // Its second reason: on a slow machine the screen was read first, and the prompt is listed.
      expect(['it is making an edit it may ask you about. Try again in a moment', 'it is not at its prompt']).toContain(early.typed ? 'typed' : early.reason);
      const again = await recorder.waitForAgent(sessionId, (a) => a.permissions.some((prompt) => prompt.id !== requestId), decided);
      expect(again).toMatchObject({ state: 'needs-permission', permissions: [{ toolName: 'apply_patch', heldUntil: null }] });
      const typed = recorder.events.length;
      await client.call('session.write', { sessionId, data: 'y' });
      const moved = await recorder.waitForAgent(sessionId, (a) => a.permissions.every((prompt) => prompt.id !== again.permissions[0]!.id), typed);
      expect(moved.permissions.every((prompt) => prompt.sessionGrant === 'edits to src/notes.ts')).toBe(true);
    });
  });

  describe('with two subagents asking at once', () => {
    const commandOf = (prompt: PermissionPrompt) => (prompt.toolInput as { command: string }).command;

    it('holds both, each answered from the inbox on its own', async () => {
      const { client, recorder } = await agentDaemon('subagent-permission');
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Clean up');

      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 2);
      expect(asking.state).toBe('needs-permission');
      const [dist, build] = ['rm -rf dist', 'rm -rf build'].map((command) => asking.permissions.find((p) => commandOf(p) === command)!);
      expect(dist!.subagent).toEqual({ id: expect.any(String), type: 'general-purpose' });
      expect(build!.subagent!.id).not.toBe(dist!.subagent!.id);

      const first = recorder.events.length;
      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: build!.id, behavior: 'deny' });
      await recorder.waitForText(agent.sessionId, 'Left build alone.');
      // The other is still held, and still needs the user, whatever its sibling's hooks did meanwhile.
      const afterFirst = recorder.events.slice(first).filter(isAgentUpdate).filter((e) => e.agent.sessionId === agent.sessionId);
      expect(afterFirst.every((e) => e.agent.state === 'needs-permission')).toBe(true);
      expect(afterFirst.at(-1)!.agent.permissions).toEqual([expect.objectContaining({ id: dist!.id, heldUntil: expect.any(String) })]);

      await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: dist!.id, behavior: 'allow' });
      await recorder.waitForText(agent.sessionId, 'Both workers are done.');
      expect(recorder.screenText(agent.sessionId)).toContain('Removed dist.');
      expect(recorder.screenText(agent.sessionId)).not.toContain('(y/n)');
      const done = await recorder.waitForAgent(agent.sessionId, (a) => a.state === 'waiting' || a.state === 'idle');
      expect(done.permissions).toEqual([]);
    });

    it('keeps both listed after their holds lapse, until each is answered in the terminal', async () => {
      const { client, recorder } = await agentDaemon('subagent-permission', { permissionHoldMs: 300 });
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Clean up');

      const lapsed = await recorder.waitForAgent(
        
        agent.sessionId,
        (a) => a.permissions.length === 2 && a.permissions.every((p) => p.heldUntil === null),
      );
      expect(lapsed.state).toBe('needs-permission');

      // The fake asks for both in its terminal; each typed line answers one.
      const typed = recorder.events.length;
      await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
      const one = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 1, typed);
      expect(one.state).toBe('needs-permission');
      await client.call('session.write', { sessionId: agent.sessionId, data: 'n\r' });
      await recorder.waitForText(agent.sessionId, 'Both workers are done.');
      const settled = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 0, typed);
      expect(settled.state).not.toBe('needs-permission');
    });
  });

  it('asks claude to wait on its PermissionRequest hook a little longer than the daemon holds it', () => {
    const settings = claudeSettings('http://127.0.0.1:1/hooks', 110_000);
    const timeoutOf = (event: string) => settings.hooks[event]![0]!.hooks[0]!.timeout;
    expect(timeoutOf('PermissionRequest')).toBe(120);
    expect(timeoutOf('PreToolUse')).toBe(5);
  });
});

/** The command line of the agent's process, as `ps` shows it to any local user. */
async function commandLine(client: DaemonClient, sessionId: string): Promise<string> {
  const session = (await client.call('session.list')).find((s) => s.id === sessionId)!;
  return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(session.pid)], { encoding: 'utf8' });
}

describe('long-lived agents', () => {
  /** A Saturday morning, local time. */
  const start = new Date(2026, 9, 10, 7, 30, 15);
  const nineOClock = new Date(2026, 9, 10, 9, 0);
  const isRunPrompt = (prompt: string) => (e: DaemonEvent): e is HookEvent =>
    e.type === 'hook' && e.event === 'UserPromptSubmit' && isClockRun(String(e.payload.prompt), prompt);
  /** Whether `typed` is a run of a clock whose prompt is `prompt`: the clock's mark, then the prompt. */
  const isClockRun = (typed: string, prompt: string) => {
    const { text, from } = readSender(typed);
    return from?.kind === 'clock' && text === prompt;
  };
  /** Waits for the agent's first turn to end. */
  const untilFirstStop = (recorder: ReturnType<typeof recordEvents>, sessionId: string) =>
    untilHook(recorder, sessionId, 'Stop');

  it('runs on its cron schedule: the prompt goes to the agent at each fire time, and it waits for the next one', async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Fix the tests');
    await untilFirstStop(recorder, agent.sessionId);

    const scheduled = await client.call('agent.setSchedule', {
      sessionId: agent.sessionId,
      schedule: { cron: '0 9 * * *', prompt: 'Check the nightly build' },
    });
    expect(scheduled).toMatchObject({
      state: 'scheduled',
      schedule: { cron: '0 9 * * *', prompt: 'Check the nightly build', enabled: true, nextRunAt: nineOClock.toISOString(), lastRun: null },
    });
    expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'scheduled' });

    clock.advanceTo(new Date(nineOClock.getTime() - 1_000));
    // Long enough for a prompt typed early to have reached the agent.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(recorder.events.some(isRunPrompt('Check the nightly build'))).toBe(false);
    const fired = recorder.events.length;
    clock.advance(1_000);
    await recorder.waitFor(isRunPrompt('Check the nightly build'));
    // The fake answers `Done: <prompt>.`, the clock's mark heading the prompt.
    await recorder.waitForText(agent.sessionId, ' Check the nightly build.');
    await untilState(recorder, agent.sessionId, 'thinking', fired);
    // The run settles just after the turn's end is saved: wait for its own update rather than the first `scheduled`.
    const after = await recorder.waitForAgent(agent.sessionId, (a) => a.schedule?.lastRun?.outcome === 'done', fired);
    expect(statesOf(recorder.events.slice(fired), agent.sessionId)).toEqual(['scheduled', 'thinking', 'scheduled']);
    expect(after).toMatchObject({ state: 'scheduled' });
    expect(after.schedule).toMatchObject({
      nextRunAt: new Date(2026, 9, 11, 9, 0).toISOString(),
      lastRun: { dueAt: nineOClock.toISOString(), firedAt: nineOClock.toISOString(), outcome: 'done', reason: null },
    });
  });

  it("stays scheduled, not waiting for you, when Claude says it's idle at its prompt", async () => {
    const { client, recorder } = await agentDaemon('output', { idleNotifyMs: 100 });
    const zone = await addZone(client, tempRepo());
    const plain = await spawnAttached(client, zone.id, 'Plain');
    const scheduled = await spawnAttached(client, zone.id, 'Scheduled');
    await client.call('agent.setSchedule', { sessionId: scheduled.sessionId, schedule: { cron: '@daily', prompt: 'Sweep' } });

    await untilState(recorder, plain.sessionId, 'waiting');
    const idlePrompts = (sessionId: string) =>
      recorder.events.filter((e) => e.type === 'hook' && e.sessionId === sessionId && e.payload.notification_type === 'idle_prompt');
    await recorder.waitFor((e): e is HookEvent => idlePrompts(scheduled.sessionId).includes(e));
    const [agent] = (await client.call('agent.list')).filter((a) => a.sessionId === scheduled.sessionId);
    expect(agent).toMatchObject({ state: 'scheduled' });
  });

  it('skips a fire time while the agent waits for you, and puts a run that needs permission in the inbox', async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('permission', { clock, repeat: true, permissionHoldMs: 60_000 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up');
    const asking = await untilState(recorder, agent.sessionId, 'needs-permission');
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 * * * *', prompt: 'Clean up again' } });

    // 08:00: still waiting on its first permission prompt.
    clock.advanceTo(new Date(2026, 9, 10, 8, 0));
    const skipped = await recorder.waitForAgent(agent.sessionId, (a) => (a.schedule?.lastRun ?? null) !== null);
    expect(skipped).toMatchObject({ state: 'needs-permission', schedule: { lastRun: { outcome: 'skipped', reason: 'it was waiting for you' } } });
    expect(recorder.events.some(isRunPrompt('Clean up again'))).toBe(false);

    const decided = recorder.events.length;
    await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id, behavior: 'allow' });
    await untilState(recorder, agent.sessionId, 'scheduled', decided);

    // 09:00: the run asks for permission, so it waits for you in the inbox.
    clock.advanceTo(nineOClock);
    await recorder.waitFor(isRunPrompt('Clean up again'));
    const waiting = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length > 0 && a.schedule?.lastRun?.outcome === 'started', decided);
    expect(waiting).toMatchObject({
      state: 'needs-permission',
      permissions: [{ toolName: 'Bash' }],
      schedule: { lastRun: { outcome: 'started' } },
    });

    const allowed = recorder.events.length;
    await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: waiting.permissions[0]!.id, behavior: 'allow' });
    await untilState(recorder, agent.sessionId, 'scheduled', allowed);
  });

  it('can be disabled, keeping its settings, or have its schedule taken away', async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Fix the tests');
    await untilFirstStop(recorder, agent.sessionId);
    const schedule = { cron: '0 9 * * *', prompt: 'Sweep' };
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule });

    const disabled = await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { ...schedule, enabled: false } });
    expect(disabled).toMatchObject({ state: 'idle', schedule: { ...schedule, enabled: false, nextRunAt: null } });
    clock.advanceTo(new Date(2026, 9, 11));
    const removed = await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: null });
    expect(removed).toMatchObject({ state: 'idle', schedule: null });
    expect(recorder.events.some(isRunPrompt('Sweep'))).toBe(false);
  });

  it('refuses a bad cron expression, an empty prompt or an unknown agent', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const set = (sessionId: string, schedule: unknown) => client.call('agent.setSchedule', { sessionId, schedule } as never);

    await expect(set(agent.sessionId, { cron: '0 25 * * *', prompt: 'Sweep' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringContaining('hour'),
    });
    await expect(set(agent.sessionId, { cron: '@daily', prompt: '' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(set(agent.sessionId, { cron: 5, prompt: 'Sweep' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(set(agent.sessionId, 'daily')).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(set('nope', { cron: '@daily', prompt: 'Sweep' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect((await client.call('agent.list'))[0]!.schedule).toBeNull();
  });

  it('waits for you in the inbox when a run ends on a question, skipping fire times until you answer', async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('waiting', { clock, repeat: true });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Set up the app');
    await untilFirstStop(recorder, agent.sessionId);
    const set = await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 * * * *', prompt: 'Set it up again' } });
    expect(set).toMatchObject({ state: 'waiting', lastMessage: 'Which database should I use, Postgres or SQLite?' });

    // 08:00: its question is still unanswered.
    clock.advanceTo(new Date(2026, 9, 10, 8, 0));
    const skipped = await recorder.waitForAgent(agent.sessionId, (a) => (a.schedule?.lastRun ?? null) !== null);
    expect(skipped).toMatchObject({ state: 'waiting', schedule: { lastRun: { outcome: 'skipped', reason: 'it was waiting for you' } } });

    const answered = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'SQLite' });
    await recorder.waitForText(agent.sessionId, 'Going with SQLite.');
    await untilState(recorder, agent.sessionId, 'scheduled', answered);

    // 09:00: the run asks the same question, and waits for you in the inbox.
    const ran = recorder.events.length;
    clock.advanceTo(nineOClock);
    await recorder.waitFor(isRunPrompt('Set it up again'));
    const waiting = await recorder.waitForAgent(agent.sessionId, (a) => a.lastMessage?.endsWith('?') === true, ran);
    expect(waiting).toMatchObject({ state: 'waiting', schedule: { lastRun: { outcome: 'started' } } });
    clock.advanceTo(new Date(2026, 9, 10, 10, 0));
    await recorder.waitForAgent(agent.sessionId, (a) => a.schedule?.lastRun?.outcome === 'skipped', ran);
  });

  it('skips a fire time while the agent is rate-limited', async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('rate-limit', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Go');
    await untilState(recorder, agent.sessionId, 'rate-limited');
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 8 * * *', prompt: 'Sweep' } });

    clock.advanceTo(new Date(2026, 9, 10, 8, 0));
    const skipped = await recorder.waitForAgent(agent.sessionId, (a) => (a.schedule?.lastRun ?? null) !== null);
    expect(skipped.schedule!.lastRun).toMatchObject({ outcome: 'skipped', reason: 'it was rate-limited' });
  });

  it("skips a fire time while you are typing in its terminal, so it never adds to your draft", async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Go');
    await untilFirstStop(recorder, agent.sessionId);
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 * * * *', prompt: 'Sweep' } });

    await client.call('session.write', { sessionId: agent.sessionId, data: 'half a tho' });
    clock.advanceTo(new Date(2026, 9, 10, 8, 0));
    const skipped = await recorder.waitForAgent(agent.sessionId, (a) => (a.schedule?.lastRun ?? null) !== null);
    expect(skipped.schedule!.lastRun).toMatchObject({ outcome: 'skipped', reason: 'you were typing in its terminal' });

    const submitted = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'ught\r' });
    await recorder.waitForAgent(agent.sessionId, (a) => a.lastMessage === 'Done: half a thought.' && a.state === 'scheduled', submitted);
    clock.advanceTo(nineOClock);
    await recorder.waitFor(isRunPrompt('Sweep'));
  });

  it.each<Harness>(['claude', 'codex'])('relaunches an ended %s agent in its worktree at its next fire time', async (harness) => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Fix the tests', harness);
    await untilFirstStop(recorder, agent.sessionId);
    await client.call('agent.stop', { sessionId: agent.sessionId });
    // Its pane drops into a shell as it stops.
    const shellId = (await recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId !== null)).shellSessionId!;

    const ended = await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 9 * * *', prompt: 'Check the nightly build' } });
    expect(ended).toMatchObject({ state: 'done', schedule: { nextRunAt: nineOClock.toISOString() } });

    const fired = recorder.events.length;
    clock.advanceTo(nineOClock);
    const relaunched = await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt === null && a.schedule?.lastRun != null, fired);
    expect(relaunched).toMatchObject({ cwd: agent.cwd, schedule: { lastRun: { outcome: 'started', reason: null } } });
    const sessionStart = await untilHook(recorder, agent.sessionId, 'SessionStart', (e) => recorder.events.indexOf(e) >= fired);
    // Claude carries on the same conversation; Codex starts a new one in the same worktree.
    expect(sessionStart.payload.source).toBe(harness === 'claude' ? 'resume' : 'startup');
    await recorder.waitFor(isRunPrompt('Check the nightly build'));
    await untilState(recorder, agent.sessionId, 'scheduled', fired);
    // The shell its pane dropped into when it was stopped goes as it relaunches: ended, not just hidden. It exits in
    // its own time (later still on a busy machine), so wait for that rather than for a fixed time.
    await recorder.waitFor((e): e is SessionExitedEvent => e.type === 'session.exited' && e.sessionId === shellId);
    expect(await client.call('session.list')).toEqual([expect.objectContaining({ id: agent.sessionId })]);
  });

  /**
   * An ended agent whose pane's shell runs something, and a clock hourly from nine that messages it: its run at nine is
   * kept in its outbox, the wake its clock makes turned away. `ctrlC` ends the shell's command; `untilWoken` lets a
   * minute pass at a time, up to half an hour, until the agent is up again, and returns it, or undefined.
   */
  const keptBehindBusyShell = async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Fix the tests');
    await untilFirstStop(recorder, agent.sessionId);
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    const shellId = (await recorder.waitForAgent(agent.sessionId, (a) => a.shellSessionId !== null)).shellSessionId!;
    // Its own echo of the line never reads "running": only the command's output does, as it starts its sleep.
    await client.call('session.attach', { sessionId: shellId });
    await client.call('session.write', { sessionId: shellId, data: 'echo run""ning; sleep 300\r' });
    // Bash 5.1 and later end a control sequence with a carriage return just before it.
    await recorder.waitForMatch(shellId, /[\r\n]running/);
    // Hourly from nine, its first fire at nine.
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 9-11 * * *', prompt: 'Check the nightly build' } });
    const fired = recorder.events.length;
    clock.advanceTo(nineOClock);
    const kept = await recorder.waitForAgent(agent.sessionId, (a) => a.messagesWaiting === 1 && a.messageWait?.why?.startsWith("it can't be woken") === true, fired);
    const listed = async () => (await client.call('agent.list')).find((a) => a.sessionId === agent.sessionId)!;
    // A try at its wake just after, looking at the shell over real time, is turned away too: none is under way now.
    await vi.waitFor(async () => expect((await listed()).messageWait?.why).toBe("it can't be woken: its shell is running something"));
    return {
      clock,
      client,
      recorder,
      agent,
      shellId,
      fired,
      kept,
      listed,
      // Its schedule is the board's one clock.
      runs: async () => (await client.call('clock.list'))[0]!.runs,
      ctrlC: () => client.call('session.write', { sessionId: shellId, data: '\x03' }),
      untilWoken: async () => {
        for (let minute = 0; minute < 30; minute++) {
          clock.advance(60_000);
          const now = await listed();
          if (now.endedAt === null) return now;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return undefined;
      },
    };
  };

  it('starts nothing over the shell its pane dropped into while that shell runs something, keeping one run in its outbox until the command ends, its later fires skipped', async () => {
    const { clock, client, recorder, agent, shellId, fired, kept, listed, runs, ctrlC, untilWoken } = await keptBehindBusyShell();
    expect(kept).toMatchObject({ endedAt: expect.any(String), shellSessionId: shellId, undelivered: [], flag: null });
    expect(kept.messageWait?.why).toBe("it can't be woken: its shell is running something");
    expect(kept.schedule!.lastRun).toMatchObject({ outcome: 'started' });

    // Its next two fires find that run still kept: each skips, keeping nothing more, and the first run goes on.
    for (const count of [2, 3]) {
      clock.advance(60 * 60_000);
      await vi.waitFor(async () => expect(await runs()).toHaveLength(count));
    }
    expect(await runs()).toEqual([
      expect.objectContaining({ outcome: 'skipped', reason: 'its last run still waits to be typed' }),
      expect.objectContaining({ outcome: 'skipped', reason: 'its last run still waits to be typed' }),
      expect.objectContaining({ outcome: 'started', finishedAt: null }),
    ]);
    expect(await listed()).toMatchObject({ messagesWaiting: 1, endedAt: expect.any(String) });
    expect(recorder.events.some(isRunPrompt('Check the nightly build'))).toBe(false);

    // The user's command ends: the next try, within a few minutes, starts it again in its pane and types the run, once.
    await ctrlC();
    const woken = await untilWoken();
    expect(woken).toMatchObject({ endedAt: null, undelivered: [] });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitFor(isRunPrompt('Check the nightly build'), fired);
    await recorder.waitForAgent(agent.sessionId, (a) => a.messagesWaiting === 0, fired);
    // Its turn over, its run is done: typed, not failed for being kept so long.
    await vi.waitFor(async () => expect((await runs()).at(-1)).toMatchObject({ outcome: 'done', finishedAt: expect.any(String) }), { timeout: 10_000 });
    expect(recorder.events.filter(isRunPrompt('Check the nightly build'))).toHaveLength(1);
  });

  it('holds a kept run that would start its ended agent while its board is paused, and starts it once the board goes on', async () => {
    const { client, recorder, agent, fired, runs, ctrlC, untilWoken, listed } = await keptBehindBusyShell();
    const [board] = await client.call('boards.list');
    await client.call('boards.setPaused', { id: board!.id, paused: true });
    await ctrlC();
    expect(await untilWoken()).toBeUndefined();
    expect(await listed()).toMatchObject({ messagesWaiting: 1, messageWait: { why: "it can't be woken: board paused" } });
    expect(recorder.events.some(isRunPrompt('Check the nightly build'))).toBe(false);

    // Resuming its board tries it again at once, not at a retry its wait while held has pushed back. The clock stands
    // still from here, so its next fire can't be what starts it.
    await client.call('boards.setPaused', { id: board!.id, paused: false });
    expect((await listed()).messageWait?.why).toBe('it is being woken for it');
    await vi.waitFor(async () => expect(await listed()).toMatchObject({ endedAt: null }), { timeout: 10_000 });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitFor(isRunPrompt('Check the nightly build'), fired);
    await vi.waitFor(async () => expect((await runs()).at(-1)).toMatchObject({ outcome: 'done' }), { timeout: 10_000 });
  });

  it.each([
    ['deleted', 'its clock was deleted'],
    ['turned off', 'its clock was turned off'],
  ])('drops a kept run that would start its ended agent once its clock is %s, its run skipped', async (how, why) => {
    const { client, recorder, runs, ctrlC, untilWoken, listed } = await keptBehindBusyShell();
    const [status] = await client.call('clock.list');
    if (how === 'deleted') await client.call('item.delete', { id: status!.id });
    else await client.call('item.update', { id: status!.id, data: { enabled: false } });
    await ctrlC();
    expect(await untilWoken()).toBeUndefined();
    expect(await listed()).toMatchObject({ messagesWaiting: 0, undelivered: [], endedAt: expect.any(String) });
    expect(recorder.events.some(isRunPrompt('Check the nightly build'))).toBe(false);
    if (how === 'turned off') expect((await runs()).at(-1)).toMatchObject({ outcome: 'skipped', reason: `${why} before its run was typed`, finishedAt: expect.any(String) });
  });

  it("keeps the Codex setting it last started with when its repo's last zone has gone", async () => {
    const clock = createFakeClock(start);
    const { client, recorder } = await agentDaemon('output', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Fix the tests', 'codex');
    await untilFirstStop(recorder, agent.sessionId);
    await client.call('agent.stop', { sessionId: agent.sessionId });
    await client.call('agent.move', { sessionId: agent.sessionId, zoneId: null, x: -400, y: 0 });
    await client.call('zone.remove', { id: zone.id });
    await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 9 * * *', prompt: 'Check the nightly build' } });

    const fired = recorder.events.length;
    clock.advanceTo(nineOClock);
    await recorder.waitForAgent(agent.sessionId, (a) => a.endedAt === null && a.schedule?.lastRun != null, fired);
    await client.call('session.attach', { sessionId: agent.sessionId });
    // Started unattended, it never stops at Codex's hook review.
    expect(await commandLine(client, agent.sessionId)).toContain('--dangerously-bypass-hook-trust');
  });

  it('shows its agent stopped by restart after a daemon restart, to resume, and relaunches it if it is still stopped when it fires', async () => {
    const dataDir = tempDataDir();
    const first = await agentDaemon('output', { dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    await first.client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '0 9 * * *', prompt: 'Sweep' } });
    await first.daemon.stop();

    const clock = createFakeClock(start);
    const second = await agentDaemon('output', { dataDir, clock });
    expect(await second.client.call('agent.list')).toEqual([
      expect.objectContaining({ state: 'stopped-by-restart', schedule: expect.objectContaining({ nextRunAt: nineOClock.toISOString() }) }),
    ]);
    clock.advanceTo(nineOClock);
    await second.recorder.waitFor(isRunPrompt('Sweep'));
    await untilState(second.recorder, agent.sessionId, 'scheduled');
  });

  it("leaves its clock on the board, joined to nothing, when it is deleted", async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });
    const { schedule } = await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: { cron: '@hourly', prompt: 'Sweep' } });

    await client.call('agent.delete', { sessionId: agent.sessionId, force: true });

    await expect
      .poll(async () => (await client.call('item.list')).find((item) => item.id === schedule!.clockId)?.data)
      .toMatchObject({ agent: null, cron: '@hourly', prompt: 'Sweep' });
    expect((await client.call('clock.list')).find((status) => status.id === schedule!.clockId)).toMatchObject({ nextRunAt: null });
  });
});

/** Commits `files` to the repo, so every new worktree of it has them. */
function commit(repo: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'add files');
}

describe.each<Harness>(['claude', 'codex'])('the session window controls, for a %s agent', (harness) => {
  it('interrupts its turn: it goes idle at its prompt, and takes the next message', async () => {
    const { client, recorder } = await agentDaemon('output', { stepDelayMs: 300 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Run the tests', harness);
    await untilState(recorder, agent.sessionId, 'thinking');

    const interrupted = await client.call('agent.interrupt', { sessionId: agent.sessionId });

    expect(interrupted).toMatchObject({ state: 'idle', endedAt: null });
    await recorder.waitForText(agent.sessionId, 'Interrupted');
    const after = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'carry on' });
    await recorder.waitForText(agent.sessionId, 'Done: carry on.');
    await untilState(recorder, agent.sessionId, 'idle', after);
    expect(recorder.events.some((e) => e.type === 'hook' && e.event === 'Stop' && e.payload.last_assistant_message === 'All tests pass.')).toBe(false);
  });

  it('stays idle when a hook from the interrupted turn lands after the interrupt, until the next prompt', async () => {
    const { client, recorder, home } = await agentDaemon('output', { stepDelayMs: 300 });
    // A copy of each PostToolUse that reaches the daemon 2 s late, through its hook ingress, as a hook still in
    // flight when the turn is interrupted would.
    const late = `body=$(cat); sleep 2; curl -s -o /dev/null -X POST -H "Authorization: Bearer $${HOOK_TOKEN_ENV}" -H 'Content-Type: application/json' --data "$body" "$${HOOK_URL_ENV}"`;
    const configDir = harness === 'claude' ? join(home, '.claude') : join(home, '.codex');
    mkdirSync(configDir, { recursive: true });
    const hooks = { PostToolUse: [{ hooks: [{ type: 'command', command: late }] }] };
    writeFileSync(join(configDir, harness === 'claude' ? 'settings.json' : 'hooks.json'), JSON.stringify({ hooks }));
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Run the tests', harness);
    const posts = () => recorder.events.filter((e) => e.type === 'hook' && e.event === 'PostToolUse').length;
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.event === 'PostToolUse');

    await client.call('agent.interrupt', { sessionId: agent.sessionId });
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.event === 'PostToolUse' && posts() === 2);

    // At its prompt: idle, or waiting once Claude's idle_prompt has fired. Not back mid-turn.
    const landed = (await client.call('agent.list'))[0]!;
    // Under Codex the late hook is itself a shell the process table shows, so it can count as a command left running.
    if (harness === 'codex' && landed.state === 'on-command') expect(landed.commands).toEqual([{ command: expect.stringMatching(/sleep 2; curl/), startedAt: expect.any(String) }]);
    else expect(['idle', 'waiting']).toContain(landed.state);
    const after = recorder.events.length;
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'carry on' });
    await untilState(recorder, agent.sessionId, 'thinking', after);
  }, 15_000);

  it.runIf(harness === 'claude')("leaves a running workflow's subagents running past an interrupt, until the workflow ends", async () => {
    const { client, recorder, home } = await agentDaemon('output', { stepDelayMs: 300 });
    const told = join(home, 'hook-address');
    mkdirSync(join(home, '.claude'), { recursive: true });
    const tell = `printf '%s\\n%s' "$${HOOK_URL_ENV}" "$${HOOK_TOKEN_ENV}" > '${told}'`;
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: tell }] }] } }));
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Run the tests', harness);
    await untilState(recorder, agent.sessionId, 'thinking');
    await expect.poll(() => (existsSync(told) ? readFileSync(told, 'utf8').split('\n').length : 0)).toBe(2);
    const [url, token] = readFileSync(told, 'utf8').split('\n') as [string, string];
    const post = (event: string, fields: object) =>
      fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name: event, ...fields }) });
    const launched = { status: 'async_launched', taskType: 'local_workflow', taskId: 'w1', runId: 'wf_1a2b-c', workflowName: 'Sweep' };
    await post('PostToolUse', { tool_name: 'Workflow', tool_use_id: 't1', tool_response: launched });
    await post('SubagentStart', { agent_id: 'a1', agent_type: 'workflow-subagent' });
    await post('SubagentStart', { agent_id: 'a2', agent_type: 'Explore' });

    const { subagents } = await client.call('agent.interrupt', { sessionId: agent.sessionId });
    expect(subagents.map(({ id, state, stopped }) => [id, state, stopped])).toEqual([['a1', 'running', undefined], ['a2', 'done', true]]);
    await post('PostToolUse', { tool_name: 'TaskStop', tool_input: { task_id: 'w1' } });
    await expect.poll(async () => (await client.call('agent.list'))[0]!.subagents[0]).toMatchObject({ id: 'a1', state: 'done', stopped: true });
  }, 15_000);

  it('interrupts a turn waiting on a permission prompt, releasing its held hook', async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up', harness);
    await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 1);

    const interrupted = await client.call('agent.interrupt', { sessionId: agent.sessionId });

    expect(interrupted).toMatchObject({ state: 'idle', permissions: [] });
    await recorder.waitForText(agent.sessionId, 'Interrupted');
  });

  it('refuses to interrupt an agent with no turn under way, or one that has ended', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Run the tests', harness);
    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.event === 'Stop');
    await untilState(recorder, agent.sessionId, 'idle');

    const refused = { code: RPC_ERROR.invalidParams };
    await expect(client.call('agent.interrupt', { sessionId: agent.sessionId })).rejects.toMatchObject(refused);
    await expect(client.call('agent.interrupt', { sessionId: 'nope' })).rejects.toMatchObject(refused);
    await client.call('agent.stop', { sessionId: agent.sessionId });
    await expect(client.call('agent.interrupt', { sessionId: agent.sessionId })).rejects.toMatchObject(refused);
  });

  it('stops it mid-turn: its session ends as done, not failed, and its worktree stays', async () => {
    const { client, recorder } = await agentDaemon('output', { stepDelayMs: 300 });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Run the tests', harness);
    await untilState(recorder, agent.sessionId, 'thinking');

    const stopped = await client.call('agent.stop', { sessionId: agent.sessionId });

    expect(stopped).toMatchObject({ state: 'done', endedAt: expect.any(String) });
    // Its pane may have dropped into a shell already: no harness is left running.
    expect((await client.call('session.list')).filter((session) => session.harness !== null)).toEqual([]);
    expect(existsSync(agent.worktree)).toBe(true);
    await expect(client.call('agent.stop', { sessionId: agent.sessionId })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });
});

describe('Codex agents', () => {
  it('spawns codex in its own worktree, with its state live from hooks forwarded to the daemon', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());

    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Run the tests', ...SIZE });

    expect(agent).toMatchObject({ harness: 'codex', name: 'Run the tests', state: 'starting' });
    expect(agent.notice).toBeNull();
    expect(git(agent.worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(agent.branch);
    expect(await client.call('session.list')).toEqual([expect.objectContaining({ id: agent.sessionId, harness: 'codex' })]);
    const command = await commandLine(client, agent.sessionId);
    expect(command).toContain('--dangerously-bypass-hook-trust');
    expect(command).toContain('shell_environment_policy.exclude=["AGENT_BOARD_HOOK_*"]');
    expect(command).not.toMatch(/AGENT_BOARD_HOOK_TOKEN|Bearer/);

    await recorder.waitFor((e): e is HookEvent => e.type === 'hook' && e.event === 'Stop');
    await client.call('session.write', { sessionId: agent.sessionId, data: '\x04' });
    await untilState(recorder, agent.sessionId, 'done');

    expect(statesOf(recorder.events, agent.sessionId)).toEqual([
      'starting', // spawned, its first prompt queued
      'running', // SessionStart
      'thinking', // UserPromptSubmit
      'running', // PreToolUse
      'thinking', // PostToolUse
      'idle', // Stop
      'done', // SessionEnd
    ]);
    const start = recorder.events.find((e): e is HookEvent => e.type === 'hook' && e.event === 'SessionStart')!;
    expect(start).toMatchObject({ sessionId: agent.sessionId, payload: { cwd: agent.cwd, model: expect.any(String) } });
  });

  it("marks a Codex agent whose plan's limit ended its turn rate-limited, and shows the usage it read", async () => {
    const { client, recorder } = await agentDaemon('rate-limit');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });

    await untilState(recorder, agent.sessionId, 'rate-limited');

    expect(await client.call('usage.get', undefined)).toMatchObject({ harnesses: [{ harness: 'codex', windows: [{ minutes: 300, usedPercent: 100 }], stale: false }] });
    expect(recorder.events.some((event) => event.type === 'hook' && event.event === 'Stop')).toBe(false);
  });

  it("marks a Codex agent rate-limited once its turn ends, when its last reply reached the plan's limit", async () => {
    const resets_at = Math.round(Date.now() / 1000) + 3600;
    const { client, recorder } = await agentDaemon('output', {
      codexRateLimits: { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at }, secondary: null, rate_limit_reached_type: 'rate_limit_reached' },
    });
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });

    await untilState(recorder, agent.sessionId, 'rate-limited');

    // Its usage line after its tool's result says so too, mid-turn: the turn carries on to its `Stop`.
    expect(statesOf(recorder.events, agent.sessionId)).toEqual(['starting', 'running', 'thinking', 'running', 'thinking', 'idle', 'rate-limited']);
  });

  it("leaves a Codex agent at its prompt when its last reply reached the plan's limit and credits pay for the next", async () => {
    const resets_at = Math.round(Date.now() / 1000) + 3600;
    const credits = { has_credits: true, unlimited: false, balance: '10' };
    const { client, recorder } = await agentDaemon('output', {
      codexRateLimits: { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at }, secondary: null, credits, rate_limit_reached_type: 'rate_limit_reached' },
    });
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });

    await untilState(recorder, agent.sessionId, 'idle');
    await vi.waitFor(async () => expect(await client.call('usage.get', undefined)).toMatchObject({ harnesses: [{ harness: 'codex' }] }));
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(statesOf(recorder.events, agent.sessionId)).not.toContain('rate-limited');
  });

  it("puts a Codex agent back at its prompt when the plan's limit resets", async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('rate-limit', { clock });
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });
    await untilState(recorder, agent.sessionId, 'rate-limited');

    // The fake's limit resets an hour on.
    clock.advance(50 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(statesOf(recorder.events, agent.sessionId).at(-1)).toBe('rate-limited');
    clock.advance(11 * 60_000);
    await untilState(recorder, agent.sessionId, 'idle');
  });

  it("shows a Codex agent's limit again once resumed after a daemon restart, until it resets", async () => {
    const clock = createFakeClock(new Date());
    const dataDir = tempDataDir();
    const first = await agentDaemon('rate-limit', { clock, dataDir });
    const zone = await addZone(first.client, tempRepo());
    const agent = await first.client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });
    await untilState(first.recorder, agent.sessionId, 'rate-limited');
    await first.daemon.stop();

    const second = await agentDaemon('rate-limit', { clock, dataDir, home: first.home });
    await second.client.call('agent.resume', { sessionId: agent.sessionId });
    await untilState(second.recorder, agent.sessionId, 'rate-limited');
    clock.advance(61 * 60_000);
    await untilState(second.recorder, agent.sessionId, 'idle');
  });

  it("keeps a Codex agent's task off its command line, typing it once its composer is up, before any message sent to it", async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    const task = 'Run the vitest suite\n\nthen stop the vite dev server';
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: task, ...SIZE });
    // Sent before its session is up: queued, so nothing goes before the task.
    expect(await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Also lint' })).toEqual({ queued: true });

    const submitted = isHook(agent.sessionId, 'UserPromptSubmit');
    await recorder.waitFor((e): e is HookEvent => submitted(e) && e.payload.prompt === 'Also lint');
    expect(recorder.events.filter(submitted).map((e) => e.payload.prompt)).toEqual([task, 'Also lint']);
    const command = await commandLine(client, agent.sessionId);
    expect(command).toContain('--dangerously-bypass-hook-trust');
    expect(command).not.toMatch(/vite|dev server/);
  });

  it.each(['folder-trust', 'hooks-review'] as const)(
    "never types a Codex agent's task over its %s screen: offers it on its tile, and types it once the user answers that screen",
    async (startScreen) => {
      const clock = createFakeClock(new Date());
      const { client, recorder } = await agentDaemon('output', { clock, startScreen });
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Tidy the docs', 'codex');
      await recorder.waitForText(agent.sessionId, 'enter ');

      clock.advance(60_000);
      const offered = await recorder.waitForAgent(agent.sessionId, (a) => a.untypedPrompt === 'Tidy the docs');
      expect(offered.flag).toMatchObject({ to: 'user', reason: expect.stringMatching(/first prompt.*Send/) });
      expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');

      // The user answers the screen in its terminal: its composer comes up, and the task is typed there.
      await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
      await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
      expect(await recorder.waitForAgent(agent.sessionId, (a) => a.untypedPrompt === null)).toMatchObject({ flag: null });
    },
  );

  it("types a Codex agent's task by itself once the user answers its trust screen with a row's number and Enter", async () => {
    const { client, recorder } = await agentDaemon('output', { startScreen: 'folder-trust' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs', 'codex');
    await recorder.waitForText(agent.sessionId, 'enter continue');

    // Its number is typed, not a draft at its composer, which is not up yet.
    await client.call('session.write', { sessionId: agent.sessionId, data: '1\r' });
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
    const updates = recorder.events.filter((e): e is AgentUpdatedEvent => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId);
    expect(updates.filter((e) => e.agent.untypedPrompt !== null)).toEqual([]);
  });

  it("never types a Codex agent's task over the user's draft, nor into or after a turn the user began by hand: it offers it on its tile", async () => {
    const { client, recorder } = await agentDaemon('output', { startScreen: 'folder-trust' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs', 'codex');
    await recorder.waitForText(agent.sessionId, 'enter continue');

    // The user answers its trust screen and starts typing at once: its composer comes up holding their draft.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\rSay hi' });
    await recorder.waitForText(agent.sessionId, 'default · ');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');

    // They send it: a turn of theirs, whose composer stays drawn under it. The task waits on the tile for Send.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
    const offered = await recorder.waitForAgent(agent.sessionId, (a) => a.untypedPrompt === 'Tidy the docs');
    expect(offered.flag).toMatchObject({ reason: expect.stringMatching(/first prompt.*Send/) });
    await untilHook(recorder, agent.sessionId, 'Stop');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const submitted = recorder.events.filter(isHook(agent.sessionId, 'UserPromptSubmit'));
    expect(submitted.map((e) => e.payload.prompt)).toEqual(['Say hi']);
    expect(recorder.screenText(agent.sessionId)).not.toContain('Tidy the docs');
  });

  it("raises no flag for a Codex agent whose start takes longer than a Claude one's hooks are waited for", async () => {
    const clock = createFakeClock(new Date());
    const { client, recorder } = await agentDaemon('output', { clock, startScreen: 'folder-trust' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Tidy the docs', 'codex');
    await recorder.waitForText(agent.sessionId, 'enter continue');

    // Its composer comes up 10 s in, with output all the while, its hooks silent as Codex's are before a prompt.
    clock.advance(10_000);
    await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
    await untilHook(recorder, agent.sessionId, 'UserPromptSubmit', (e) => e.payload.prompt === 'Tidy the docs');
    const updates = recorder.events.filter((e): e is AgentUpdatedEvent => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId);
    expect(updates.filter((e) => e.agent.flag !== null || e.agent.untypedPrompt !== null)).toEqual([]);
  });

  it('raises no flag for a Codex agent with no task that the user types into by hand before its composer settles', async () => {
    const { client, recorder } = await agentDaemon('output', { startScreen: 'folder-trust' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, undefined, 'codex');
    await recorder.waitForText(agent.sessionId, 'enter continue');

    // The user answers its trust screen and starts typing at once: its composer comes up holding their draft, and they send it.
    await client.call('session.write', { sessionId: agent.sessionId, data: '\rSay hi' });
    await recorder.waitForText(agent.sessionId, 'default · ');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await client.call('session.write', { sessionId: agent.sessionId, data: '\r' });
    await untilHook(recorder, agent.sessionId, 'Stop');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const updates = recorder.events.filter((e): e is AgentUpdatedEvent => isAgentUpdate(e) && e.agent.sessionId === agent.sessionId);
    expect(updates.filter((e) => e.agent.flag !== null)).toEqual([]);
    expect((await client.call('agent.list'))[0]).toMatchObject({ queuedUntilUp: 0, flag: null });
  });

  it('holds its PermissionRequest for the inbox, and its forwarder carries the decision back to Codex', async () => {
    const { client, recorder } = await agentDaemon('permission');
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up', 'codex');

    const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 1);
    expect(asking).toMatchObject({ state: 'needs-permission', permissions: [{ toolName: 'Bash', heldUntil: expect.any(String) }] });
    const decided = recorder.events.length;
    await client.call('agent.decidePermission', { sessionId: agent.sessionId, requestId: asking.permissions[0]!.id, behavior: 'allow' });

    await recorder.waitForText(agent.sessionId, 'Removed dist.');
    const idle = await untilState(recorder, agent.sessionId, 'idle', decided);
    expect(idle).toMatchObject({ permissions: [], lastMessage: 'Removed dist.' });
    expect(recorder.screenText(agent.sessionId)).not.toContain('(y/n)');
  });

  describe('asking for permission past the short hold', () => {
    /** A Codex agent asking to run a command, held for longer than `permissionHoldMs`, with what its rollout says came of it. */
    const askingCodex = async (options: Parameters<typeof agentDaemon>[1] = {}) => {
      const started = await agentDaemon('permission', { permissionHoldMs: 300, ...options });
      const { client, recorder } = started;
      const zone = await addZone(client, tempRepo());
      const agent = await spawnAttached(client, zone.id, 'Clean up', 'codex');
      const asking = await recorder.waitForAgent(agent.sessionId, (a) => a.permissions.length === 1);
      const request = await untilHook(recorder, agent.sessionId, 'PermissionRequest');
      const rollout = request.payload.transcript_path as string;
      await new Promise((resolve) => setTimeout(resolve, 900));
      return { ...started, sessionId: agent.sessionId, prompt: asking.permissions[0]!, ran: () => readFileSync(rollout, 'utf8').includes('exit_code=0') };
    };

    it('keeps the request in Needs you until it is answered, and carries on from an allow or a deny', async () => {
      for (const [behavior, said, runs] of [['allow', 'Removed dist.', true], ['deny', 'Okay, I left dist alone.', false]] as const) {
        const { client, recorder, sessionId, prompt, ran } = await askingCodex();
        const [held] = await client.call('agent.list');
        expect(held).toMatchObject({ state: 'needs-permission', permissions: [{ id: prompt.id, untilAnswered: true, asksInTerminal: false, heldUntil: expect.any(String) }] });
        expect(recorder.screenText(sessionId)).not.toContain('(y/n)');
        expect(ran()).toBe(false);

        const answered = recorder.events.length;
        await client.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior });
        await recorder.waitForText(sessionId, said);
        expect(await untilState(recorder, sessionId, 'idle', answered)).toMatchObject({ permissions: [] });
        expect(ran()).toBe(runs);
      }
    });

    it('asks in the terminal as soon as the user says to answer there, with nothing allowed', async () => {
      const { client, recorder, sessionId, prompt, ran } = await askingCodex();
      await client.call('agent.releasePermission', { sessionId, requestId: prompt.id });
      await recorder.waitForText(sessionId, '(y/n)');
      expect((await client.call('agent.list'))[0]).toMatchObject({ state: 'needs-permission', permissions: [{ id: prompt.id, heldUntil: null }] });
      expect(ran()).toBe(false);
      await client.call('session.write', { sessionId, data: 'n\r' });
      await recorder.waitForText(sessionId, 'Okay, I left dist alone.');
      expect(ran()).toBe(false);
    });

    it('takes one answer: a second, the other way, is refused', async () => {
      const { client, recorder, sessionId, prompt, ran } = await askingCodex();
      await client.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior: 'deny' });
      await expect(client.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior: 'allow' })).rejects.toThrow();
      await recorder.waitForText(sessionId, 'Okay, I left dist alone.');
      expect(ran()).toBe(false);
    });

    it('keeps the request through the app closing, for the app opened next to answer', async () => {
      const { daemon, client, sessionId, prompt, ran } = await askingCodex();
      client.close();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(ran()).toBe(false);

      const next = await connectTestClient(daemon);
      const recorder = recordEvents(next);
      expect((await next.call('agent.list'))[0]).toMatchObject({ state: 'needs-permission', permissions: [{ id: prompt.id, untilAnswered: true, heldUntil: prompt.heldUntil }] });
      await next.call('session.attach', { sessionId });
      await next.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior: 'deny' });
      await recorder.waitForText(sessionId, 'Okay, I left dist alone.');
      expect(ran()).toBe(false);
    });

    it('allows nothing when its session is stopped, and drops the request', async () => {
      const { client, recorder, sessionId, prompt, ran } = await askingCodex();
      await client.call('session.kill', { sessionId });
      await recorder.waitForAgent(sessionId, (a) => a.permissions.length === 0);
      await expect(client.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior: 'allow' })).rejects.toThrow();
      expect(ran()).toBe(false);
    });

    it('allows nothing when the daemon stops, and is not left waiting by the daemon that comes next', async () => {
      const dataDir = tempDataDir();
      const { daemon, home, sessionId, prompt, ran } = await askingCodex({ dataDir });
      await daemon.stop();
      const { client } = await agentDaemon('permission', { dataDir, home });
      const [agent] = await client.call('agent.list');
      expect(agent!.permissions).toEqual([]);
      expect(agent!.state).not.toBe('needs-permission');
      await expect(client.call('agent.decidePermission', { sessionId, requestId: prompt.id, behavior: 'allow' })).rejects.toThrow();
      expect(ran()).toBe(false);
    });
  });

  it("asks in the terminal once the short hold lapses where Codex's own reviewer answers its approvals", async () => {
    const { client, recorder } = await agentDaemon('permission', { permissionHoldMs: 300, codexApprovalsReviewer: 'auto_review' });
    const zone = await addZone(client, tempRepo());
    const agent = await spawnAttached(client, zone.id, 'Clean up', 'codex');

    await untilState(recorder, agent.sessionId, 'needs-permission');
    // The hold lapsed with no decision, so Codex asks in its terminal.
    await recorder.waitForText(agent.sessionId, '(y/n)');
    const answered = recorder.events.length;
    await client.call('session.write', { sessionId: agent.sessionId, data: 'y\r' });
    await untilState(recorder, agent.sessionId, 'idle', answered);
    await recorder.waitForText(agent.sessionId, 'Removed dist.');
  });

  it('drops the bypass flag when the zone turns it off', async () => {
    const { client, recorder } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, codexBypassHookTrust: false });

    const agent = await spawnAttached(client, zone.id, 'Go', 'codex');
    expect(await commandLine(client, agent.sessionId)).not.toContain('--dangerously-bypass-hook-trust');
    expect(agent.notice).toBeNull();
    // The fake codex has no review screen: untrusted hooks never run.
    await recorder.waitForText(agent.sessionId, 'untrusted hook group(s)');
  });

  it.each([
    ['a repo zone', '', '.codex/hooks.json'],
    ['a repo zone', '', '.codex/config.toml'],
    ['a folder zone', 'apps/web', 'apps/web/.codex/config.toml'],
    ['a folder zone', 'apps/web', '.codex/hooks.json'],
  ])('in %s, asks first and then launches without the bypass flag when the worktree brings Codex config (%s, %s)', async (_, folder, file) => {
    const { client } = await agentDaemon('output');
    const repo = tempRepo();
    commit(repo, { [file]: '{}\n' });
    const zone = await addZone(client, join(repo, folder));
    const params = { zoneId: zone.id, harness: 'codex' as const, prompt: 'Go', ...SIZE };

    const refused = await client.call('agent.spawn', params).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: AGENT_ERROR.projectCodexConfig, message: expect.stringContaining(dirname(file)) });
    expect((refused as Error).message).toMatch(/trusting all of them trusts both/);
    // Nothing was left behind: no agent, no worktree, no branch.
    expect(await client.call('agent.list')).toEqual([]);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);

    const agent = await client.call('agent.spawn', { ...params, allowProjectCodexConfig: true });
    expect(await commandLine(client, agent.sessionId)).not.toContain('--dangerously-bypass-hook-trust');
  });

  it('counts a committed .codex symlink whose target is missing', async () => {
    const { client } = await agentDaemon('output');
    const repo = tempRepo();
    symlinkSync('.cache/cx', join(repo, '.codex'));
    git(repo, 'add', '.codex');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'link');
    const zone = await addZone(client, repo);

    await expect(client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE })).rejects.toMatchObject({
      code: AGENT_ERROR.projectCodexConfig,
    });
  });

  it('ignores Codex config deeper than the agent starts, which Codex would not load', async () => {
    const { client } = await agentDaemon('output');
    const repo = tempRepo();
    commit(repo, { 'apps/web/.codex/hooks.json': '{}\n' });
    const zone = await addZone(client, repo);

    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });

    expect(await commandLine(client, agent.sessionId)).toContain('--dangerously-bypass-hook-trust');
  });

  it('stops a flagged agent once Codex config appears in its worktree, and says why on the agent', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Pick a database', ...SIZE });
    await untilHook(recorder, agent.sessionId, 'Stop');

    // What the agent could do with a shell command; a /new in its TUI would then load it with the flag still on.
    mkdirSync(join(agent.cwd, '.codex'));
    writeFileSync(join(agent.cwd, '.codex', 'hooks.json'), '{}');

    const stopped = await untilState(recorder, agent.sessionId, 'failed');
    expect(stopped.notice).toContain(join(agent.cwd, '.codex'));
    expect(stopped.notice).toMatch(/stopped this agent/);
    await recorder.waitFor((e): e is SessionExitedEvent => e.type === 'session.exited' && e.sessionId === agent.sessionId);
    expect((await client.call('agent.list'))[0]!.notice).toBe(stopped.notice);
  });

  it('leaves an agent started without the flag alone when Codex config appears', async () => {
    const { client, recorder } = await agentDaemon('waiting');
    const zone = await addZone(client, tempRepo());
    await client.call('zone.configure', { id: zone.id, codexBypassHookTrust: false });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE });

    mkdirSync(join(agent.cwd, '.codex'));
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(await client.call('session.list')).toEqual([expect.objectContaining({ id: agent.sessionId })]);
    expect((await client.call('agent.list'))[0]!.notice).toBeNull();
    expect(recorder.events.some((e) => e.type === 'session.exited')).toBe(false);
  });

  it("refuses a Codex agent when its hook launcher can't be written, while Claude agents still start", async () => {
    const blocked = join(tempDataDir(), 'file');
    writeFileSync(blocked, 'not a folder');
    const home = tempDataDir();
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      hookShimPath: join(blocked, 'bin', 'agent-board-hook'),
      agentEnv: fakeHarnessEnv({ scenario: 'output', home }),
    });
    const client = await connectTestClient(daemon);
    const zone = await addZone(client, tempRepo());

    await expect(client.call('agent.spawn', { zoneId: zone.id, harness: 'codex', prompt: 'Go', ...SIZE })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringContaining("can't write the Codex hook launcher"),
    });
    await expect(client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE })).resolves.toMatchObject({ harness: 'claude' });
  });

  it('refuses a harness it does not know', async () => {
    const { client } = await agentDaemon('output');
    const zone = await addZone(client, tempRepo());
    await expect(
      client.call('agent.spawn', { zoneId: zone.id, harness: 'gemini' as never, prompt: 'Go', ...SIZE }),
    ).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(await client.call('agent.list')).toEqual([]);
  });
});

