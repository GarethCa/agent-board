// Huddles: a huddle's chat starts its helpers into its huddle, `ls` lists them under it, their asks go to the chat,
// an arrange and a stage board leave them to the huddle, removing a huddle asks about them, and closing one closes them.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../src/board-env.ts';
import { runBoardCommand } from '../src/board-cli.ts';
import { BUILT_IN_PREFABS, parsePrefab, prefabFile } from '../src/crew-prefabs.ts';
import { stageBoardMembers } from '../src/stage-board.ts';
import { flagLeadOf, helpersOf, isHelper } from '../src/huddles.ts';
import { AGENT_ERROR, type Agent, type AgentUpdatedEvent, type DaemonEvent, type NewAgentsOn, type RemoveAsk } from '../src/protocol.ts';
import { connectTestClient, git, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/** A daemon on the fake harness, whose agents take more than their first prompt with `repeat`. */
async function setUp({ repeat = false }: { repeat?: boolean } = {}) {
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, ...(repeat ? { repeat } : {}) }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  return { daemon, client, recorder, zone };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

async function untilAgent(setup: Setup, sessionId: string, match: (agent: Agent) => boolean): Promise<Agent> {
  const event = await setup.recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent),
  );
  return event.agent;
}

/** The board token `agent` printed, its first prompt having been `Print your board identity`. */
async function tokenOf(setup: Setup, sessionId: string): Promise<string> {
  await setup.client.call('session.attach', { sessionId });
  // Its echo can come in the attach's snapshot, which draws the line break as a cursor move: the token alone is matched.
  return (await setup.recorder.waitForMatch(sessionId, /identity:([A-Za-z0-9_-]+):end/))[1]!;
}

/** A huddle started from the Huddle prefab, as the user's side starts it: its chat, with its board token. */
async function huddle(setup: Setup) {
  const started = await setup.client.call('orchestrator.startPrefab', { name: 'huddle', zoneId: setup.zone.id, prompt: 'Print your board identity' });
  const chat = started.started[0]!;
  return { started, chat, token: await tokenOf(setup, chat.sessionId) };
}

/** A helper the huddle's chat starts, as `agent-board new` from the chat does. */
const helper = async (setup: Setup, token: string, name: string, prompt = '') =>
  (await asAgent(setup)).call('orchestrator.spawn', { token, zoneId: setup.zone.id, name, prompt });

/** A connection of its own for a call with an agent's token, which binds the connection to that agent. */
const asAgent = (setup: Setup) => connectTestClient(setup.daemon);

const agentNamed = async (setup: Setup, name: string) => (await setup.client.call('agent.list')).find((agent) => agent.name === name)!;

describe('a huddle', () => {
  it('starts from the Huddle prefab as its chat, the implementer, with its reviewer for the chat to start', async () => {
    const setup = await setUp();
    const { started, chat } = await huddle(setup);
    expect(started.prefab).toBe('Huddle');
    expect(started.crew).toBeNull();
    expect(started.started.map((each) => each.member)).toEqual(['chat']);
    expect(chat).toMatchObject({ huddleChat: true, huddle: null, role: 'implementer' });
    expect(started.later).toEqual([{ member: 'review', starts: 'lead', command: expect.stringContaining("--base <chat's ref>") }]);
  });

  it('puts the agents its chat starts in its huddle, and theirs too; never an agent started elsewhere', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder', 'Print your board identity');
    expect(builder).toMatchObject({ huddle: chat.sessionId, huddleChat: false, spawnedBy: chat.sessionId, ledBy: chat.name });
    const deeper = await helper(setup, await tokenOf(setup, builder.sessionId), 'deeper');
    expect(deeper).toMatchObject({ huddle: chat.sessionId, spawnedBy: builder.sessionId });
    const loose = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'loose', ...SIZE });
    expect(loose.huddle).toBeNull();
  });

  it('starts as a huddle chat from the app too, and puts the agents named into it', async () => {
    const setup = await setUp();
    const chat = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'chat', huddleChat: true, ...SIZE });
    expect(chat).toMatchObject({ huddleChat: true, huddle: null });
    const named = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'named', huddle: chat.sessionId, ...SIZE });
    expect(named.huddle).toBe(chat.sessionId);
    await expect(setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'bad', huddle: named.sessionId, ...SIZE })).rejects.toThrow(
      /named is not a huddle's chat/,
    );
    await expect(setup.client.call('agent.spawn', { zoneId: setup.zone.id, huddleChat: true, huddle: chat.sessionId, ...SIZE })).rejects.toThrow(
      /a huddle's chat belongs to no other huddle/,
    );
  });

  it('keeps its helpers across a restart, and the app’s Delete of its chat takes them with it', async () => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const chat = await client.call('agent.spawn', { zoneId: zone.id, name: 'chat', huddleChat: true, ...SIZE });
    const named = await client.call('agent.spawn', { zoneId: zone.id, name: 'named', huddle: chat.sessionId, ...SIZE });
    await daemon.stop();
    const again = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) });
    const after = await connectTestClient(again);
    const list = await after.call('agent.list');
    expect(list.find((agent) => agent.sessionId === chat.sessionId)?.huddleChat).toBe(true);
    expect(list.find((agent) => agent.sessionId === named.sessionId)?.huddle).toBe(chat.sessionId);
    await after.call('agent.delete', { sessionId: chat.sessionId });
    expect((await after.call('agent.list')).map((agent) => agent.name)).toEqual([]);
  });

  it('reads a helper whose chat is gone, as an older daemon may leave it, as in no huddle', async () => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const chat = await client.call('agent.spawn', { zoneId: zone.id, name: 'chat', huddleChat: true, ...SIZE });
    const named = await client.call('agent.spawn', { zoneId: zone.id, name: 'named', huddle: chat.sessionId, ...SIZE });
    await daemon.stop();
    const db = new DatabaseSync(join(dataDir, 'agent-board.db'));
    db.prepare("UPDATE agents SET huddle = 'gone' WHERE session_id = ?").run(named.sessionId);
    db.close();
    const again = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) });
    const read = (await (await connectTestClient(again)).call('agent.list')).find((agent) => agent.sessionId === named.sessionId)!;
    expect(read).toMatchObject({ huddle: null, ledBy: null });
  });
});

describe('a new agent', () => {
  /** `agent-board new` with `args`, run from the user's own shell, or as the agent whose token is `token`. */
  async function runNew(setup: Setup, args: string[], token?: string, zoneId = setup.zone.id): Promise<Agent> {
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, ...(token === undefined ? {} : { [BOARD_TOKEN_ENV]: token }) };
    let out = '';
    const io = { out: (text: string) => (out += text), err: (text: string) => (out += text), env };
    expect(await runBoardCommand('new', [...args, '--zone', zoneId, '--json'], io), out).toBe(0);
    return agentNamed(setup, (JSON.parse(out) as { name: string }).name);
  }

  it('the user starts is a huddle of its own, titled from its prompt, with no issue', async () => {
    const setup = await setUp();
    const started = await runNew(setup, ['Fix the login redirect\n\nIt loops on Safari.']);
    expect(started).toMatchObject({ huddleChat: true, huddle: null, name: 'Fix the login redirect', issue: null });
  });

  it('the user starts solo is a plain tile; with a role or from a base it is a huddle, an orchestrator’s putting its starts on the board', async () => {
    const setup = await setUp();
    expect(await runNew(setup, ['Tidy the docs', '--solo'])).toMatchObject({ huddleChat: false, huddle: null });
    const reviewer = await runNew(setup, ['Look at it', '--role', 'reviewer', '--base', 'main']);
    expect(reviewer).toMatchObject({ huddleChat: true, huddle: null, newAgentsOn: 'huddle' });
    expect(reviewer.ledBy).toBeNull();
    expect(await runNew(setup, ['Plan it', '--role', 'orchestrator'])).toMatchObject({ huddleChat: true, huddle: null, newAgentsOn: 'board' });
    expect(await runNew(setup, ['Plan it again', '--on-board'])).toMatchObject({ huddleChat: true, huddle: null });
  });

  it('a new huddle puts its starts where Settings says, and keeps that once Settings changes', async () => {
    const setup = await setUp();
    expect(await setup.client.call('settings.set', { newAgentsOn: 'board' })).toMatchObject({ newAgentsOn: 'board' });
    const first = await runNew(setup, ['Fix the login redirect']);
    expect(first).toMatchObject({ huddleChat: true, newAgentsOn: 'board' });
    await setup.client.call('settings.set', { newAgentsOn: 'huddle' });
    expect(await runNew(setup, ['Fix the logout'])).toMatchObject({ huddleChat: true, newAgentsOn: 'huddle' });
    expect((await agentNamed(setup, first.name)).newAgentsOn).toBe('board');
    await expect(setup.client.call('settings.set', { newAgentsOn: 'shelf' as NewAgentsOn })).rejects.toThrow(/huddle|board/);
  });

  it('a huddle given the orchestrator role puts its starts on the board, and one that loses it goes back to Settings', async () => {
    const setup = await setUp();
    const chat = await runNew(setup, ['Fix the login redirect']);
    expect(chat.newAgentsOn).toBe('huddle');
    await setup.client.call('agent.setRole', { sessionId: chat.sessionId, role: 'orchestrator' });
    expect((await agentNamed(setup, chat.name)).newAgentsOn).toBe('board');
    // Another role keeps what it has; leaving the orchestrator role goes back to Settings' default.
    await setup.client.call('settings.set', { newAgentsOn: 'huddle' });
    await setup.client.call('agent.setRole', { sessionId: chat.sessionId, role: 'designer' });
    expect((await agentNamed(setup, chat.name)).newAgentsOn).toBe('huddle');
    // A huddle's own choice outlives a change between other roles.
    await setup.client.call('huddle.setNewAgentsOn', { sessionId: chat.sessionId, on: 'board' });
    await setup.client.call('agent.setRole', { sessionId: chat.sessionId, role: 'reviewer' });
    expect((await agentNamed(setup, chat.name)).newAgentsOn).toBe('board');
  });

  it('an empty start from the app is a huddle named huddle-N with huddleChat, and a plain new-agent-N without it, so the name tells which was sent', async () => {
    const setup = await setUp();
    // Its tile is a start until the agent is made, which says from the first whether it is a huddle; then the agent's.
    const started = async (params: { huddleChat?: true }) => {
      const { sessionId } = await setup.client.call('agent.start', { zoneId: setup.zone.id, prompt: '', ...params, ...SIZE });
      const agent = await untilAgent(setup, sessionId, () => true);
      const starts = setup.recorder.events.flatMap((event) => (event.type === 'agent.starting' && event.start.sessionId === sessionId ? [event.start] : []));
      return { agent, starts: starts.map((start) => start.huddleChat) };
    };
    const plain = await started({});
    expect(plain.agent).toMatchObject({ name: 'new-agent-1', huddleChat: false, huddle: null });
    expect(new Set(plain.starts)).toEqual(new Set([false]));
    const chat = await started({ huddleChat: true });
    expect(chat.agent).toMatchObject({ name: 'huddle-1', huddleChat: true, huddle: null });
    expect(new Set(chat.starts)).toEqual(new Set([true]));
  });

  it('an agent starts is a huddle on the board from an agent in none, else goes inside its huddle, one level deep', async () => {
    const setup = await setUp();
    const lead = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
    const leadToken = await tokenOf(setup, lead.sessionId);
    expect(await runNew(setup, ['Build the page'], leadToken)).toMatchObject({ huddleChat: true, huddle: null, spawnedBy: lead.sessionId });
    expect(await runNew(setup, ['Build the footer', '--solo'], leadToken)).toMatchObject({ huddleChat: false, huddle: null });

    const { chat, token } = await huddle(setup);
    const form = await runNew(setup, ['Print your board identity', '--name', 'form', '--role', 'designer', '--no-template'], token);
    expect(form).toMatchObject({ huddleChat: false, huddle: chat.sessionId, ledBy: chat.name });
    // A helper's start goes into the same huddle, never a huddle inside a huddle.
    const field = await runNew(setup, ['Build the field', '--name', 'field'], await tokenOf(setup, form.sessionId));
    expect(field).toMatchObject({ huddleChat: false, huddle: chat.sessionId, spawnedBy: form.sessionId });
    // Asked into another zone, it still sits with its chat: it is on the huddle's board.
    const docs = await setup.client.call('zone.add', { path: tempRepo(), x: 2000, y: 0, name: 'docs' });
    expect(await runNew(setup, ['Build the label', '--name', 'label'], token, docs.id)).toMatchObject({ huddle: chat.sessionId, zoneId: chat.zoneId });
    expect(await runNew(setup, ['Build the menu', '--on-board'], token)).toMatchObject({ huddleChat: true, huddle: null, spawnedBy: chat.sessionId });
    expect(await runNew(setup, ['Build the icon', '--solo'], token)).toMatchObject({ huddleChat: false, huddle: null });
  });

  it('a huddle set to the board starts huddles of their own there, and a helper’s starts follow its huddle’s setting', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder', 'Print your board identity');
    const builderToken = await tokenOf(setup, builder.sessionId);
    const run = async (args: string[], as: string) => {
      const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: as };
      let out = '';
      const io = { out: (text: string) => (out += text), err: (text: string) => (out += text), env };
      return { code: await runBoardCommand('new-agents-on', args, io), out };
    };
    expect(await run(['me'], builderToken)).toMatchObject({ code: 0, out: expect.stringContaining('inside it, on its own board (huddle)') });
    // A helper sets its huddle's, which is its chat's.
    expect(await run(['me', 'board'], builderToken)).toMatchObject({ code: 0, out: expect.stringContaining('on the main board, each a huddle of its own (board)') });
    expect((await agentNamed(setup, chat.name)).newAgentsOn).toBe('board');
    expect(await runNew(setup, ['Build the form'], token)).toMatchObject({ huddleChat: true, huddle: null, spawnedBy: chat.sessionId });
    expect(await runNew(setup, ['Build the field'], builderToken)).toMatchObject({ huddleChat: true, huddle: null, spawnedBy: builder.sessionId });
    expect(await run(['me', 'everywhere'], token)).toMatchObject({ code: 2, out: expect.stringContaining('huddle or board, not everywhere') });
    const loose = await runNew(setup, ['Tidy', '--solo'], token);
    expect((await run([`agent:${loose.sessionId}`, 'board'], token)).out).toContain('is in no huddle');
    // The app's ⋯ menu sets it back.
    expect(await setup.client.call('huddle.setNewAgentsOn', { sessionId: builder.sessionId, on: 'huddle' })).toMatchObject({ agent: { sessionId: chat.sessionId, newAgentsOn: 'huddle' } });
    await expect(setup.client.call('huddle.setNewAgentsOn', { sessionId: chat.sessionId, on: 'shelf' as NewAgentsOn })).rejects.toThrow(/huddle|board/);
    expect(await runNew(setup, ['Build the button', '--name', 'button'], token)).toMatchObject({ huddleChat: false, huddle: chat.sessionId });
  });

  it('every start over the socket that names no place follows the rule, an old client’s and the user’s too, and no param turns it off', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    await setup.client.call('huddle.setNewAgentsOn', { sessionId: chat.sessionId, on: 'board' });
    const asChat = await asAgent(setup);
    const bare = await asChat.call('orchestrator.spawn', { token, zoneId: setup.zone.id, name: 'bare', prompt: 'Build the page' });
    expect(bare).toMatchObject({ huddleChat: true, huddle: null, spawnedBy: chat.sessionId });
    // The flag an earlier build of this rule read is no way round it now.
    const asked = { token, zoneId: setup.zone.id, name: 'kept', prompt: 'Build the footer', huddleRule: false };
    expect(await asChat.call('orchestrator.spawn', asked as never)).toMatchObject({ huddleChat: true, huddle: null });
    expect(await asChat.call('orchestrator.spawn', { token, zoneId: setup.zone.id, name: 'plain', prompt: 'Build the label', solo: true })).toMatchObject({ huddleChat: false, huddle: null });
    // The user's side, as a pre-rule CLI asks (its `ticketChat` read as nothing): a huddle of its own.
    const users = { zoneId: setup.zone.id, name: 'users', prompt: 'Build the icon', ticketChat: true };
    expect(await setup.client.call('orchestrator.spawn', users as never)).toMatchObject({ huddleChat: true, huddle: null });
  });

  it('a reviewer on a huddle agent’s branch goes inside that huddle, whoever starts it, with no edge; its flags go to its starter', async () => {
    const setup = await setUp();
    const { chat } = await huddle(setup);
    const master = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'master', prompt: 'Print your board identity', ...SIZE });
    const masterToken = await tokenOf(setup, master.sessionId);
    const ref = `agent:${chat.sessionId}`;
    const review = await runNew(setup, ['Flag: the review is in', '--role', 'reviewer', '--base', ref, '--name', 'review', '--no-template'], masterToken);
    expect(review).toMatchObject({ huddleChat: false, huddle: chat.sessionId, spawnedBy: master.sessionId, reportsToStarter: true, zoneId: chat.zoneId, ledBy: 'master' });
    expect(await setup.client.call('flowEdge.list')).toEqual([]);
    // Its flag goes to the agent that started it, the Master that relays reviews, not to the huddle's chat.
    expect((await untilAgent(setup, review.sessionId, (seen) => seen.flag !== null)).flag).toMatchObject({ to: 'orchestrator' });
    await setup.recorder.waitForText(master.sessionId, 'the review is in');
    expect(setup.recorder.screenText(chat.sessionId)).not.toContain('the review is in');
    // The user's own reviewer goes in too, and its flags go to the user who started it, never to the chat it reviews.
    const users = await runNew(setup, ['Flag: the user review is in', '--role', 'reviewer', '--base', ref, '--name', 'users', '--no-template']);
    expect(users).toMatchObject({ huddle: chat.sessionId, spawnedBy: null, reportsToStarter: true, ledBy: null });
    expect((await untilAgent(setup, users.sessionId, (seen) => seen.flag !== null)).flag).toMatchObject({ to: 'user' });
    expect(setup.recorder.screenText(chat.sessionId)).not.toContain('the user review is in');
    // Asked onto the board, it is a huddle of its own.
    expect(await runNew(setup, ['Look again', '--role', 'reviewer', '--base', ref, '--on-board', '--no-template'], masterToken)).toMatchObject({ huddleChat: true, huddle: null });
  });
  it('a reviewer the Captain starts on a huddle agent’s branch goes inside, and its flags wait for the user, as the Captain leads no one', async () => {
    // The Captain prints its token at its second prompt.
    const setup = await setUp({ repeat: true });
    const { chat } = await huddle(setup);
    const captain = await setup.client.call('master.start', SIZE);
    await setup.client.call('session.attach', { sessionId: captain.sessionId });
    await setup.recorder.waitForText(captain.sessionId, 'STATUS: done');
    await setup.client.call('agent.answer', { sessionId: captain.sessionId, text: 'Print your board identity' });
    const review = await runNew(setup, ['Flag: the captain review is in', '--role', 'reviewer', '--base', `agent:${chat.sessionId}`, '--name', 'review', '--no-template'], await tokenOf(setup, captain.sessionId));
    expect(review).toMatchObject({ huddle: chat.sessionId, spawnedBy: captain.sessionId, reportsToStarter: true, zoneId: chat.zoneId, ledBy: null });
    expect((await untilAgent(setup, review.sessionId, (seen) => seen.flag !== null)).flag).toMatchObject({ to: 'user' });
    expect(setup.recorder.screenText(chat.sessionId)).not.toContain('the captain review is in');
  });

  it('a reviewer the New agent sheet starts on a huddle agent’s branch goes inside that huddle, as from the CLI, its flags to the user', async () => {
    const setup = await setUp();
    const { chat } = await huddle(setup);
    // The sheet asks for a huddle and names the agent it reviews.
    const asked = { zoneId: setup.zone.id, role: 'reviewer', baseBranch: chat.branch, baseAgent: chat.sessionId, noTemplate: true, ...SIZE };
    const review = await setup.client.call('agent.spawn', { ...asked, name: 'review', prompt: 'Flag: the sheet review is in', huddleChat: true });
    expect(review).toMatchObject({ huddleChat: false, huddle: chat.sessionId, spawnedBy: null, reportsToStarter: true, zoneId: chat.zoneId, ledBy: null });
    expect((await untilAgent(setup, review.sessionId, (seen) => seen.flag !== null)).flag).toMatchObject({ to: 'user' });
    expect(setup.recorder.screenText(chat.sessionId)).not.toContain('the sheet review is in');
    // Plain on the sheet, it stays a plain tile, as `--solo` does; another role from the same base is a huddle of its own.
    expect(await setup.client.call('agent.spawn', { ...asked, name: 'plain', prompt: 'Look' })).toMatchObject({ huddleChat: false, huddle: null });
    const builder = { ...asked, role: 'implementer', name: 'builder', prompt: 'Build', huddleChat: true };
    expect(await setup.client.call('agent.spawn', builder)).toMatchObject({ huddleChat: true, huddle: null });
  });
});

describe('ls', () => {
  it('lists a huddle’s helpers under its chat, and as the chat’s in --json', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    await helper(setup, token, 'builder');
    await helper(setup, token, 'designer');
    await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'loose', ...SIZE });
    const env = { [BOARD_SOCKET_ENV]: setup.daemon.socketPath, [BOARD_TOKEN_ENV]: token };
    let out = '';
    const io = { out: (text: string) => (out += text), err: (text: string) => (out += text), env };
    expect(await runBoardCommand('ls', [], io)).toBe(0);
    const lines = out.trimEnd().split('\n');
    const at = lines.findIndex((line) => line.includes(`  ${chat.name}  `));
    expect(lines[at]).toContain('(huddle, 2 helpers)');
    expect(lines.slice(at + 1, at + 3).map((line) => /^ {2}└ agent:[0-9a-f]+ {2}(\S+)/.exec(line)?.[1])).toEqual(['builder', 'designer']);
    expect(lines.filter((line) => line.includes('loose'))).toEqual([expect.stringMatching(/^agent:/)]);

    out = '';
    expect(await runBoardCommand('ls', ['--json'], io)).toBe(0);
    const json = JSON.parse(out) as { name: string; huddle: string | null; huddleChat: boolean }[];
    const chatRef = json.find((each) => each.name === chat.name)!;
    expect(chatRef).toMatchObject({ huddleChat: true, huddle: null });
    expect(json.find((each) => each.name === 'builder')).toMatchObject({ huddleChat: false, huddle: expect.stringMatching(/^agent:/) });
  });
});

describe("a helper's asks", () => {
  it('go to its huddle’s chat, as one message for the flags raised together; none reach the user', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const [a, b] = await Promise.all([helper(setup, token, 'builder', 'Flag: the tests need a key'), helper(setup, token, 'designer', 'Flag: which colour?')]);
    for (const each of [a, b]) {
      expect((await untilAgent(setup, each.sessionId, (seen) => seen.flag !== null)).flag).toMatchObject({ to: 'orchestrator' });
    }
    await setup.recorder.waitForText(chat.sessionId, 'which colour?');
    const screen = setup.recorder.screenText(chat.sessionId);
    expect(screen).toContain('builder');
    expect(screen).toContain('the tests need a key');
  });

  it('go to its huddle’s chat though another agent started it, which answers, clears and passes them on as its own', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    // The user's side starts one into the huddle, as a crew loop starts a reviewer into its builder's; another agent the other.
    const asker = await setup.client.call('orchestrator.spawn', { zoneId: setup.zone.id, name: 'asker', huddle: chat.sessionId, prompt: 'Ask: which colour? | red | blue' });
    const lead = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
    const flagger = await (await asAgent(setup)).call('orchestrator.spawn', {
      token: await tokenOf(setup, lead.sessionId),
      zoneId: setup.zone.id,
      name: 'flagger',
      huddle: chat.sessionId,
      prompt: 'Flag: look here',
    });
    expect([asker.spawnedBy, flagger.spawnedBy]).toEqual([null, lead.sessionId]);
    for (const each of [asker, flagger]) {
      expect(await untilAgent(setup, each.sessionId, (seen) => seen.flag !== null)).toMatchObject({ ledBy: chat.name, flag: { to: 'orchestrator' } });
    }
    expect((await agentNamed(setup, 'asker')).flag?.reason).toContain('which colour?');
    await setup.recorder.waitForText(chat.sessionId, 'which colour?');
    await setup.recorder.waitForText(chat.sessionId, 'look here');

    // The chat passes one on to the user as its own, and answers it, which clears its flag.
    const passed = await (await asAgent(setup)).call('board.needsYou', { token, reason: 'the user should look', via: flagger.sessionId });
    expect(passed.flag).toMatchObject({ reason: 'the user should look', via: 'flagger' });
    await (await asAgent(setup)).call('orchestrator.send', { token, sessionId: flagger.sessionId, text: 'carry on' });
    expect((await agentNamed(setup, 'flagger')).flag).toBeNull();
  });
});

describe('an arrange', () => {
  it('lays out a huddle’s chat but never its helpers, which the huddle holds', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder');
    await setup.client.call('agent.move', { sessionId: builder.sessionId, zoneId: setup.zone.id, x: 900, y: 600 });
    await setup.client.call('agent.move', { sessionId: chat.sessionId, zoneId: setup.zone.id, x: 40, y: 900 });
    const result = await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id });
    expect(result.moved.map((each) => each.target.id)).toContain(chat.sessionId);
    expect(result.moved.map((each) => each.target.id)).not.toContain(builder.sessionId);
    expect((await agentNamed(setup, 'builder')).position).toMatchObject({ x: 900, y: 600 });
  });
});

describe('removing a huddle', () => {
  it('asks about its helpers, as about a reviewer: one left out holds it back, and allowed, it goes with its helpers', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder');
    for (const each of [builder, chat]) {
      await setup.client.call('agent.stop', { sessionId: each.sessionId });
      await untilAgent(setup, each.sessionId, (seen) => seen.endedAt !== null);
    }
    const asker = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'tidier', prompt: 'Print your board identity', ...SIZE });
    const askerToken = await tokenOf(setup, asker.sessionId);
    const answer = (await asAgent(setup)).call('orchestrator.askRemove', { token: askerToken, sessionIds: [chat.sessionId] });
    const ask: RemoveAsk = (await untilAgent(setup, asker.sessionId, (seen) => seen.removeAsk !== null)).removeAsk!;
    expect(ask.tiles).toEqual([{ sessionId: chat.sessionId, name: chat.name, held: 'its helper builder would go with it' }]);
    await setup.client.call('removeAsk.decide', { sessionId: asker.sessionId, askId: ask.id, allow: true, include: [chat.sessionId] });
    expect(await answer).toEqual({
      outcome: 'allowed',
      removed: [
        { sessionId: chat.sessionId, name: chat.name },
        { sessionId: builder.sessionId, name: 'builder' },
      ],
      kept: [],
    });
    expect((await setup.client.call('agent.list')).map((agent) => agent.name)).toEqual(['tidier']);
  });

  it('removes a chat it started with a helper it did not start itself only once that helper holds nothing unsaved', async () => {
    const setup = await setUp();
    const lead = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
    const leadToken = await tokenOf(setup, lead.sessionId);
    const chat = await (await asAgent(setup)).call('orchestrator.spawn', {
      token: leadToken,
      zoneId: setup.zone.id,
      name: 'chat',
      huddleChat: true,
      prompt: 'Print your board identity',
    });
    const builder = await helper(setup, await tokenOf(setup, chat.sessionId), 'builder');
    await untilAgent(setup, builder.sessionId, (agent) => agent.state === 'idle');
    writeFileSync(join(builder.worktree!, 'draft.txt'), 'unsaved');
    await expect((await asAgent(setup)).call('orchestrator.close', { token: leadToken, sessionId: chat.sessionId, remove: true })).rejects.toThrow(
      /^chat is a huddle's chat with a helper you did not start \(builder\), and its worktree has 1 uncommitted file: .*--remove --ask/,
    );
    expect((await setup.client.call('agent.list')).map((agent) => agent.name).sort()).toEqual(['builder', 'chat', 'lead']);

    // Saved, it goes with its chat, unasked.
    rmSync(join(builder.worktree!, 'draft.txt'));
    await expect((await asAgent(setup)).call('orchestrator.close', { token: leadToken, sessionId: chat.sessionId, remove: true })).resolves.toBeNull();
    expect((await setup.client.call('agent.list')).map((agent) => agent.name)).toEqual(['lead']);
  });

  it('removes nothing when the app deletes a chat whose helper has unsaved work', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder');
    writeFileSync(join(builder.worktree!, 'draft.txt'), 'unsaved');
    await expect(setup.client.call('agent.delete', { sessionId: chat.sessionId })).rejects.toMatchObject({
      code: AGENT_ERROR.unsavedWork,
      message: expect.stringMatching(/^builder: /),
    });
    expect((await setup.client.call('agent.list')).map((agent) => agent.name).sort()).toEqual(['builder', chat.name].sort());
  });
});

describe('closing a huddle', () => {
  it('takes its helpers with it, as removing it does: none is left on the board without a huddle', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    await helper(setup, token, 'builder');
    await helper(setup, token, 'designer');
    await expect(setup.client.call('orchestrator.close', { sessionId: chat.sessionId })).resolves.toBeNull();
    expect((await setup.client.call('agent.list')).map((agent) => agent.name)).toEqual([]);
  });

  it('refuses an agent’s close of a chat with a helper it did not start, and closes one whose helpers it started', async () => {
    const setup = await setUp();
    const lead = await setup.client.call('agent.spawn', { zoneId: setup.zone.id, name: 'lead', prompt: 'Print your board identity', ...SIZE });
    const leadToken = await tokenOf(setup, lead.sessionId);
    const asLead = await asAgent(setup);
    const chat = await asLead.call('orchestrator.spawn', { token: leadToken, zoneId: setup.zone.id, name: 'chat', huddleChat: true, prompt: 'Print your board identity' });
    await helper(setup, await tokenOf(setup, chat.sessionId), 'builder');
    await expect(asLead.call('orchestrator.close', { token: leadToken, sessionId: chat.sessionId })).rejects.toThrow(
      /chat is a huddle's chat with a helper you did not start \(builder\).*--remove --ask/,
    );
    expect((await setup.client.call('agent.list')).map((agent) => agent.name).sort()).toEqual(['builder', 'chat', 'lead']);

    const other = await asLead.call('orchestrator.spawn', { token: leadToken, zoneId: setup.zone.id, name: 'other', huddleChat: true });
    await asLead.call('orchestrator.spawn', { token: leadToken, zoneId: setup.zone.id, name: 'mine', huddle: other.sessionId });
    await expect(asLead.call('orchestrator.close', { token: leadToken, sessionId: other.sessionId })).resolves.toBeNull();
    expect((await setup.client.call('agent.list')).map((agent) => agent.name).sort()).toEqual(['builder', 'chat', 'lead']);
  });

  it('closes nothing when a helper has unsaved work', async () => {
    const setup = await setUp();
    const { chat, token } = await huddle(setup);
    const builder = await helper(setup, token, 'builder');
    writeFileSync(join(builder.worktree!, 'draft.txt'), 'unsaved');
    await expect(setup.client.call('orchestrator.close', { sessionId: chat.sessionId })).rejects.toMatchObject({
      code: AGENT_ERROR.unsavedWork,
      message: expect.stringMatching(/^builder: /),
    });
    const left = await setup.client.call('agent.list');
    expect(left.map((agent) => agent.name).sort()).toEqual(['builder', chat.name].sort());
    expect(left.find((agent) => agent.name === 'builder')).toMatchObject({ huddle: chat.sessionId, endedAt: null });
  });

  it('closes its helpers with its chat when a crew the chat builds for is merged, and none while a helper holds unsaved work', async () => {
    /** A crew whose builder is a huddle's chat with a helper; its pull request merged on the fake GitHub. */
    const mergedCrew = async (unsaved: boolean) => {
      const github = createFakeGitHub();
      onTestFinished(github.dispose);
      const dataDir = tempDataDir();
      const start = () =>
        startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir() }), gh: github.gh, pullRequestPollMs: 100 });
      const first = await start();
      const repo = tempRepo();
      git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
      const firstClient = await connectTestClient(first);
      const zone = await firstClient.call('zone.add', { path: repo, x: 0, y: 0, name: 'web' });
      const started = await firstClient.call('orchestrator.startPrefab', { name: 'Implementer + reviewer', zoneId: zone.id, prompt: 'Fix the login redirect' });
      expect(started.crew).not.toBeNull();
      const chat = started.started[0]!;
      await first.stop();
      // No prefab yet builds a crew around a huddle's chat: one is made so here, as a later step may.
      const db = new DatabaseSync(join(dataDir, 'agent-board.db'));
      db.prepare('UPDATE agents SET huddle_chat = 1 WHERE session_id = ?').run(chat.sessionId);
      db.close();
      const daemon = await start();
      const client = await connectTestClient(daemon);
      // Live again, so the crew can flag it.
      await client.call('agent.resume', { sessionId: chat.sessionId });
      const builder = await client.call('agent.spawn', { zoneId: zone.id, name: 'builder', huddle: chat.sessionId, ...SIZE });
      if (unsaved) writeFileSync(join(builder.worktree, 'draft.txt'), 'unsaved');
      const pr = { repo: 'acme/app', number: 41, title: 'Fix the login redirect', headRefName: chat.branch, state: 'MERGED' as const, isDraft: false, statusCheckRollup: [] };
      github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pr] });
      return { client, chat, builder };
    };

    /** The board's agents once the crew loop is done with the merge: none, or the flagged chat with its helper. */
    const settled = async ({ client }: Awaited<ReturnType<typeof mergedCrew>>) => {
      for (let tries = 0; ; tries++) {
        const left = await client.call('agent.list');
        if (left.length === 0 || left.some((agent) => agent.flag !== null) || tries === 100) return left;
        await new Promise((done) => setTimeout(done, 100));
      }
    };

    expect(await settled(await mergedCrew(false))).toEqual([]);

    const held = await mergedCrew(true);
    const left = await settled(held);
    expect(left.map((agent) => agent.name).sort()).toEqual(['builder', held.chat.name].sort());
    expect(left.find((agent) => agent.sessionId === held.chat.sessionId)?.flag?.reason).toMatch(/couldn't close .*\(builder: .*\) after the merge/);
  });
});

/** An agent as these rules read it. */
const agent = (sessionId: string, fields: Partial<Agent> = {}): Agent =>
  ({ sessionId, zoneId: 'z', spawnedBy: null, orphanedFrom: null, huddle: null, huddleChat: false, roleName: null, master: false, ...fields }) as Agent;

describe('the huddle rules', () => {
  it('reads a helper by its huddle, and sends its flags to that huddle’s chat before the agent that started it', () => {
    const chat = agent('chat', { huddleChat: true, spawnedBy: 'master' });
    const builder = agent('builder', { huddle: 'chat', spawnedBy: 'chat' });
    const helper = agent('helper', { huddle: 'chat', spawnedBy: 'master' });
    expect([chat, builder, helper].map(isHelper)).toEqual([false, true, true]);
    expect(helpersOf([chat, builder, helper], 'chat').map((each) => each.sessionId)).toEqual(['builder', 'helper']);
    expect([chat, builder, helper].map(flagLeadOf)).toEqual(['master', 'chat', 'chat']);
  });

  it('sends the flags of a reviewer the huddle rule put in a huddle to whoever started it: the Master that relays reviews, or the user', () => {
    const reviewer = agent('reviewer', { huddle: 'chat', spawnedBy: 'master', reportsToStarter: true });
    expect(flagLeadOf(reviewer)).toBe('master');
    // The user's own start answers to the user, never to the chat it may review.
    expect(flagLeadOf({ ...reviewer, spawnedBy: null })).toBeNull();
  });

  it('keeps helpers off a stage board, which holds their huddle’s chat', () => {
    const chat = agent('chat', { huddleChat: true, spawnedBy: 'master' });
    const builder = agent('builder', { huddle: 'chat', spawnedBy: 'chat' });
    expect(stageBoardMembers([chat, builder], 'z', { joined: ['builder'], left: [] })).toEqual(['chat']);
  });

  it('lays out a helper moved to another zone than its chat’s as any agent there', () => {
    const chat = agent('chat', { huddleChat: true, spawnedBy: 'master' });
    const builder = agent('builder', { huddle: 'chat', spawnedBy: 'chat', zoneId: 'y' });
    expect(stageBoardMembers([chat, builder], 'y', { joined: ['builder'], left: [] })).toEqual(['builder']);
  });

  it('reads and writes a huddle prefab', () => {
    const prefab = BUILT_IN_PREFABS.find((each) => each.name === 'Huddle')!;
    expect(prefab.onBoard).toBe('huddle');
    expect(parsePrefab(prefabFile(prefab))).toEqual(prefab);
  });
});
