import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { BOARD_HELP, COMMAND_HELP, HELP_TOPICS } from '../src/board-cli.ts';
import type { DaemonClient } from '../src/client.ts';
import { BOARD_MCP_TOOLS, ORCHESTRATOR_MCP_TOOLS } from '../src/board-mcp.ts';
import { runAgentBoardCli } from '../src/cli.ts';
import { paneIds } from '../src/pane-layout.ts';
import { daemonPaths, defaultDataDir } from '../src/paths.ts';
import { AGENT_NOTE_SIZE, MAX_PURPOSE_LENGTH, newShapeData, type AgentUpdatedEvent, type DaemonEvent } from '../src/protocol.ts';
import { codexModel, connectTestClient, git, recordEvents, retryNone, startTestDaemon, tempDataDir, tempRepo, writeCodexModels, runCli } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/**
 * A board with a repo zone `web` holding an agent `fix-tests` and a shell, a group `Ideas` holding a sticky note, a
 * loose agent also called `web`, a loose shell, and an edge from `fix-tests` to `web`.
 */
async function board() {
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir(), idleNotifyMs: 200 }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const repo = tempRepo('webapp');
  const web = await client.call('zone.add', { path: repo, x: 0, y: 0, name: 'web' });
  const ideas = await client.call('zone.addUnbound', { name: 'Ideas', x: 1000, y: 0 });
  const fixTests = await client.call('agent.spawn', { zoneId: web.id, prompt: 'Fix the flaky tests', name: 'fix-tests', ...SIZE });
  const webAgent = await client.call('agent.spawn', {
    zoneId: null,
    repo: { path: repo },
    position: { x: 3000, y: 0 },
    prompt: 'Polish the web app',
    name: 'web',
    ...SIZE,
  });
  for (const agent of [fixTests, webAgent]) {
    await recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent =>
        event.type === 'agent.updated' && event.agent.sessionId === agent.sessionId && event.agent.state === 'waiting',
    );
  }
  const shell = await client.call('shell.create', { zoneId: web.id });
  const loose = await client.call('shell.create', { zoneId: null, position: { x: 4000, y: 0 } });
  const note = await client.call('item.create', {
    kind: 'sticky',
    zoneId: ideas.id,
    x: 10,
    y: 20,
    width: 200,
    height: 180,
    data: { text: 'Ship by Friday', color: '#fff3a3' },
  });
  const edge = await client.call('flowEdge.create', { from: fixTests.sessionId, to: webAgent.sessionId });
  const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
  return { daemon, client, recorder, repo, web, ideas, fixTests, webAgent, shell, loose, note, edge, env };
}

/** A usage error: the CLI, given `argv`, says `message` and exits 2. */
async function usage(argv: string[], message: string) {
  expect(await runCli(argv, {})).toMatchObject({ code: 2, err: expect.stringContaining(message) });
}

/** An agent note in the zone `zoneId` saying `text`, written by `agent` as fix-tests. */
function agentNote(client: DaemonClient, zoneId: string, agent: { sessionId: string }, text: string) {
  const author = { sessionId: agent.sessionId, name: 'fix-tests', harness: 'claude' as const, role: null };
  return client.call('item.create', {
    kind: 'agent-note',
    zoneId,
    x: 300,
    y: 20,
    ...AGENT_NOTE_SIZE,
    data: { text, agent: author, writtenAt: new Date().toISOString(), editedByUser: false },
  });
}

/** `kind:` and the first four characters of `id`: its ref while nothing else of its kind starts the same way. */
const ref = (kind: string, id: string) => `${kind}:${id.slice(0, 4)}`;

describe('agent-board --help', () => {
  it('teaches the concepts, refs and commands', () => {
    expect(BOARD_HELP).toMatchSnapshot();
  });

  it.each(Object.keys(COMMAND_HELP))('has help for %s', async (command) => {
    const { code, out } = await runCli([command, '--help'], {});
    expect(code).toBe(0);
    expect(out).toMatchSnapshot();
  });

  it('fits a first screen: concepts, refs and a one-line index naming every command', () => {
    expect(BOARD_HELP.length).toBeLessThan(3500);
    const index = BOARD_HELP.slice(BOARD_HELP.indexOf('\nCOMMANDS\n'), BOARD_HELP.indexOf('\nTOPICS\n'));
    for (const command of Object.keys(COMMAND_HELP)) expect(index.split(/[\s()]+/)).toContain(command);
    for (const topic of Object.keys(HELP_TOPICS)) expect(BOARD_HELP).toContain(`agent-board help ${topic}`);
  });

  it.each(Object.keys(HELP_TOPICS))('prints the %s topic page with help <topic>', async (topic) => {
    const { code, out } = await runCli(['help', topic], {});
    expect(code).toBe(0);
    expect(out).toBe(HELP_TOPICS[topic]);
    expect(out).toMatchSnapshot();
  });

  it('makes help orchestrate a topic that opens with the loop as MCP tool calls, and orchestrate --help the handover command', async () => {
    const topic = (await runCli(['help', 'orchestrate'], {})).out;
    expect(topic).not.toMatch(/^usage:/);
    expect(topic).not.toContain('--json');
    for (const tool of ['new_agent', 'wait', 'read', 'send', 'close']) {
      expect(topic.slice(0, topic.indexOf('agent-board new'))).toMatch(new RegExp(`^  ${tool} +\\{`, 'm'));
    }
    expect((await runCli(['orchestrate', '--help'], {})).out).toMatch(/^usage: agent-board orchestrate handover <from> <to>/);
    expect((await runCli(['help', 'handover'], {})).out).toBe((await runCli(['orchestrate', '--help'], {})).out);
  });

  it('keeps every command of the old long help on help commands', () => {
    for (const command of Object.keys(COMMAND_HELP).filter((name) => !['orchestrate', 'connector', 'unpin'].includes(name))) {
      expect(HELP_TOPICS.commands).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
    }
  });

  it('gives the orchestrate recipe only tools and keys the MCP has', () => {
    const recipe = HELP_TOPICS.orchestrate!.slice(0, HELP_TOPICS.orchestrate!.indexOf('From a shell'));
    const tools = new Map([...BOARD_MCP_TOOLS, ...ORCHESTRATOR_MCP_TOOLS].map((tool) => [tool.name, tool]));
    const keysOf = (tool: string) => Object.keys((tools.get(tool)?.inputSchema as { properties?: object } | undefined)?.properties ?? {});
    const calls = [...recipe.matchAll(/\b([a-z_]+)\s+\{([^}]*)\}/g)].map(([, tool, args]) => ({ tool: tool!, args: args!.replace(/'[^']*'/g, "''") }));
    expect(calls.map((call) => call.tool)).toEqual(['new_agent', 'wait', 'read', 'read', 'new_agent', 'wait', 'read', 'send', 'close']);
    for (const { tool, args } of calls) {
      expect(tools.has(tool), tool).toBe(true);
      for (const [, key] of args.matchAll(/(\w+):\s/g)) expect(keysOf(tool), `${tool} ${key}`).toContain(key);
    }
    // The notes after the calls name wait's other keys.
    for (const key of ['until', 'since']) {
      expect(recipe).toMatch(new RegExp(`\\b${key}: ['[]`));
      expect(keysOf('wait')).toContain(key);
    }
  });

  it('names each board MCP tool in its own group of mcp --help', () => {
    const text = COMMAND_HELP.mcp!.text;
    const split = text.indexOf("An agent's own live session");
    expect(split).toBeGreaterThan(0);
    const named = (part: string, name: string) => new RegExp(`\\b${name}\\b`).test(part);
    for (const tool of BOARD_MCP_TOOLS) expect(named(text.slice(0, split), tool.name), tool.name).toBe(true);
    for (const tool of ORCHESTRATOR_MCP_TOOLS) {
      expect(named(text.slice(split), tool.name), tool.name).toBe(true);
      expect(named(text.slice(0, split), tool.name), `${tool.name} listed for every session`).toBe(false);
    }
  });

  it('finds a command for help connections', async () => {
    expect(await runCli(['help', 'connections'], {})).toMatchObject({ code: 0, out: expect.stringMatching(/^usage: agent-board edges/) });
  });

  it('refuses help for a name that is neither a command nor a topic, an inherited one too', async () => {
    expect(await runCli(['help', 'constructor'], {})).toMatchObject({ code: 2, err: expect.stringContaining('no command or topic constructor') });
  });

  it('says doc --plan returns at once, the decision coming to the prompt later', () => {
    expect(COMMAND_HELP.doc!.text).toMatch(/returns at once/);
    expect(COMMAND_HELP.doc!.text).toMatch(/typed at your prompt/);
  });

  it('prints the board help with no command, --help or help, and a command’s with help <command>', async () => {
    let out = '';
    const write = process.stdout.write;
    process.stdout.write = ((text: string) => (out += text, true)) as typeof process.stdout.write;
    try {
      for (const argv of [[], ['--help'], ['help']]) expect(await runAgentBoardCli(argv)).toBe(0);
      expect(await runAgentBoardCli(['help', 'tree'])).toBe(0);
    } finally {
      process.stdout.write = write;
    }
    expect(out).toBe(`${BOARD_HELP}${BOARD_HELP}${BOARD_HELP}usage: ${COMMAND_HELP.tree!.usage}\n\n${COMMAND_HELP.tree!.text}\n`);
  });
});

describe('reading the board', () => {
  it("cuts a long note's text on whole characters, so it never prints half an emoji", async () => {
    const { env, client, ideas } = await board();
    // Cut at 60 characters, the 59th and 60th UTF-16 units are the two halves of the 🤖.
    await client.call('item.create', { kind: 'sticky', zoneId: ideas.id, x: 300, y: 20, width: 200, height: 180, data: { text: `${'x'.repeat(58)}🤖 signed by lead`, color: '#fff3a3' } });
    const { out } = await runCli(['tree'], env);
    expect(out).toContain(`"${'x'.repeat(58)}🤖…"`);
    expect(out).not.toMatch(/\\ud8/);
  });

  it('shows every zone with its tiles and items, then what is loose, as text and JSON', async () => {
    const { env, repo, web, ideas, fixTests, webAgent, shell, loose, note } = await board();

    const { code, out } = await runCli(['tree'], env);

    expect(code).toBe(0);
    const lines = out.trimEnd().split('\n');
    expect(lines).toEqual([
      `${ref('zone', web.id)}  web  (repo ${repo})`,
      `  ${ref('agent', fixTests.sessionId)}  fix-tests  [waiting]  task: Fix the flaky tests`,
      `  ${ref('shell', shell.id)}  ${shell.name}  [shell]  in ${repo}`,
      `${ref('zone', ideas.id)}  Ideas  (group)`,
      `  ${ref('item', note.id)}  sticky  "Ship by Friday"`,
      'loose on the board',
      `  ${ref('agent', webAgent.sessionId)}  web  [waiting]  task: Polish the web app`,
      `  ${ref('shell', loose.id)}  ${loose.name}  [shell]  in ${loose.cwd}`,
    ]);

    const json = JSON.parse((await runCli(['tree', '--json'], env)).out);
    expect(json.zones.map((zone: { ref: string; kind: string }) => [zone.ref, zone.kind])).toEqual([
      [ref('zone', web.id), 'repo'],
      [ref('zone', ideas.id), 'group'],
    ]);
    expect(json.zones[0].tiles[0]).toMatchObject({
      ref: ref('agent', fixTests.sessionId),
      id: fixTests.sessionId,
      kind: 'agent',
      name: 'fix-tests',
      state: 'waiting',
      status: null,
      task: 'Fix the flaky tests',
      zone: ref('zone', web.id),
      you: false,
    });
    expect(json.zones[1].items).toEqual([{ ref: ref('item', note.id), id: note.id, kind: 'sticky', zone: ref('zone', ideas.id), text: 'Ship by Friday' }]);
    expect(json.loose.tiles.map((tile: { ref: string }) => tile.ref)).toEqual([ref('agent', webAgent.sessionId), ref('shell', loose.id)]);
  });

  it("sizes an agent note with `note edit --size`, which the user's own sticky refuses", async () => {
    const { client, env, ideas, fixTests } = await board();
    const note = await agentNote(client, ideas.id, fixTests, 'Digest');
    expect(await runCli(['note', 'edit', ref('item', note.id), '--size', '400x300'], env)).toMatchObject({ code: 0 });
    expect((await client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 400, height: 300, data: { text: 'Digest', userSized: true } });
    expect(await runCli(['note', 'edit', ref('item', note.id), '--size', '320,200', '--text', 'Digest two'], env)).toMatchObject({ code: 0 });
    expect((await client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 320, height: 200, data: { text: 'Digest two' } });
    const sticky = (await client.call('item.list')).find((item) => item.kind === 'sticky')!;
    expect(await runCli(['note', 'edit', ref('item', sticky.id), '--size', '400x300'], env)).toMatchObject({ code: 1, err: expect.stringContaining('only an agent note can be given a size') });
  });

  it('gives an agent note a line budget with `note edit --lines`, and takes it away with 0', async () => {
    const { client, env, ideas, fixTests } = await board();
    const text = Array.from({ length: 20 }, (_, index) => `- line ${index + 1}`).join('\n');
    const note = await agentNote(client, ideas.id, fixTests, text);
    expect(await runCli(['note', 'edit', ref('item', note.id), '--lines', '3'], env)).toMatchObject({ code: 0 });
    const budgeted = (await client.call('item.list')).find((item) => item.id === note.id)!;
    expect(budgeted.data).toMatchObject({ lines: 3 });
    expect(await runCli(['note', 'edit', ref('item', note.id), '--lines', '0'], env)).toMatchObject({ code: 0 });
    const whole = (await client.call('item.list')).find((item) => item.id === note.id)!;
    expect(whole.data.lines).toBeNull();
    expect(whole.height).toBeGreaterThan(budgeted.height);
    const sticky = (await client.call('item.list')).find((item) => item.kind === 'sticky')!;
    expect(await runCli(['note', 'edit', ref('item', sticky.id), '--lines', '3'], env)).toMatchObject({ code: 1, err: expect.stringContaining('only an agent note can be given lines') });
  });

  it("shows an agent note's kind and the agent that wrote it, in the tree and by ref", async () => {
    const { client, env, ideas, fixTests } = await board();
    const note = await agentNote(client, ideas.id, fixTests, '**Round 2**\n\n- fixing');

    expect((await runCli(['tree'], env)).out).toContain(`  ${ref('item', note.id)}  agent-note  "**Round 2** - fixing"  by ${ref('agent', fixTests.sessionId)} fix-tests\n`);
    const json = JSON.parse((await runCli(['tree', '--json'], env)).out);
    expect(json.zones[1].items[1]).toMatchObject({ kind: 'agent-note', by: ref('agent', fixTests.sessionId), text: '**Round 2**\n\n- fixing' });
    expect((await runCli(['show', ref('item', note.id)], env)).out).toContain(`${ref('item', note.id)}  agent-note\n  zone       (in ${ref('zone', ideas.id)} Ideas)\n  by         ${ref('agent', fixTests.sessionId)} fix-tests\n`);
  });

  it('shows one thing by ref, by whole id or by unique name, as text and JSON', async () => {
    const { env, web, fixTests, webAgent, edge } = await board();

    const byRef = await runCli(['show', ref('agent', fixTests.sessionId)], env);
    expect(byRef.code).toBe(0);
    expect(byRef.out).toContain(`${ref('agent', fixTests.sessionId)}  fix-tests\n  state      waiting\n  status     not set\n  task       Fix the flaky tests\n`);
    expect(byRef.out).toContain(`  branch     ${fixTests.branch}\n`);
    expect(byRef.out).toContain(`    ${ref('edge', edge.id)}  ${ref('agent', fixTests.sessionId)} fix-tests [waiting] → ${ref('agent', webAgent.sessionId)} web [waiting]\n`);
    expect(byRef.out).toContain('      carries its final message when it hands off, or else as its turn ends; never delivered');
    expect((await runCli(['show', 'fix-tests'], env)).out).toBe(byRef.out);
    expect((await runCli(['show', fixTests.sessionId], env)).out).toBe(byRef.out);
    expect((await runCli(['show', 'agent:FIX-TESTS'], env)).out).toBe(byRef.out);

    const zone = JSON.parse((await runCli(['show', 'zone:web', '--json'], env)).out);
    expect(zone).toMatchObject({ ref: ref('zone', web.id), name: 'web', kind: 'repo', boardMcp: true, tiles: 2, items: 0 });
  });

  it('refuses a name more than one thing has, listing them by ref, and a name nothing has', async () => {
    const { env, web, webAgent } = await board();

    const ambiguous = await runCli(['show', 'web'], env);
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.err).toBe(
      `agent-board show: "web" could be any of 2 things; use a ref:\n` +
        `  ${ref('zone', web.id)}  zone web\n  ${ref('agent', webAgent.sessionId)}  agent web (waiting)\n`,
    );

    const missing = await runCli(['show', 'agent:nobody'], env);
    expect(missing).toMatchObject({ code: 1, err: expect.stringContaining('nothing on the board is called "agent:nobody"') });
    expect((await runCli(['show'], env)).code).toBe(2);
  });

  it('lists zones, agents, shells and edges', async () => {
    const { env, web, ideas, fixTests, webAgent, edge } = await board();

    expect((await runCli(['zones'], env)).out).toBe(`${ref('zone', web.id)}  web  (repo ${web.repoRoot})  2 tiles\n${ref('zone', ideas.id)}  Ideas  (group)  0 tiles\n`);
    expect((await runCli(['ls'], env)).out).toBe((await runCli(['agents'], env)).out);
    expect((await runCli(['agents'], env)).out).toContain(`fix-tests  [waiting]  task: Fix the flaky tests  (in ${ref('zone', web.id)} web)\n`);
    expect((await runCli(['edges'], env)).out).toBe(
      `${ref('edge', edge.id)}  ${ref('agent', fixTests.sessionId)} fix-tests [waiting] → ${ref('agent', webAgent.sessionId)} web [waiting]\n` +
        '  carries its final message when it hands off, or else as its turn ends; never delivered\n',
    );
    expect(JSON.parse((await runCli(['shells', '--json'], env)).out)).toHaveLength(2);
  });
});

describe('who is calling', () => {
  it('reads the board without a token, but sets no status', async () => {
    const { env } = await board();

    expect((await runCli(['identify'], env)).out).toMatch(/^You are not in an agent-board session/);
    expect(await runCli(['status', 'set', 'Doing things'], env)).toMatchObject({
      code: 1,
      err: expect.stringContaining('Only an agent in an agent-board session can set its status'),
    });
  });

  it('refuses a board token no live session holds', async () => {
    const { env } = await board();
    expect(await runCli(['tree'], { ...env, AGENT_BOARD_IDENTITY: 'forged' })).toMatchObject({
      code: 1,
      err: expect.stringContaining("AGENT_BOARD_IDENTITY is not a live session's board token"),
    });
  });

  it('says when no daemon answers', async () => {
    retryNone();
    const result = await runCli(['tree'], { AGENT_BOARD_DATA_DIR: tempDataDir() });
    expect(result).toMatchObject({ code: 1, err: expect.stringContaining("agent-board isn't running") });
  });

  it("refuses the app's own daemon under a test, however it was found", async () => {
    retryNone();
    const live = daemonPaths(defaultDataDir({ HOME: userInfo().homedir })).socket;
    // Neither a socket nor a data dir, in the real home (the run's own is a temp one): the CLI would fall back to the
    // app's own daemon, the live board.
    for (const env of [{ HOME: userInfo().homedir }, { AGENT_BOARD_SOCKET: live }]) {
      expect(await runCli(['tree'], env)).toMatchObject({ code: 1, err: expect.stringContaining("refusing the app's own daemon") });
    }
    // A test that swaps HOME still has the real one's daemon refused, and its own fallback is merely not running.
    expect(await runCli(['tree'], { HOME: tempDataDir() })).toMatchObject({ code: 1, err: expect.stringContaining("agent-board isn't running") });
  });

  it('prints the board help for help --help', async () => {
    expect(await runCli(['help', '--help'], {})).toMatchObject({ code: 0, out: BOARD_HELP });
  });

  it('checks arguments before it connects', async () => {
    expect(await runCli(['tree', 'extra'], {})).toMatchObject({ code: 2, err: expect.stringContaining('unexpected extra') });
    expect(await runCli(['status', 'set', 'x', '--progress', '120'], {})).toMatchObject({ code: 2 });
    expect(await runCli(['rpc', 'daemon.health', '{nope'], {})).toMatchObject({ code: 2, err: expect.stringContaining('JSON') });
  });

  it('calls a daemon method with rpc', async () => {
    const { env, daemon } = await board();
    const health = JSON.parse((await runCli(['rpc', 'daemon.health'], env)).out);
    expect(health.cliPath).toBe((await (await connectTestClient(daemon)).call('daemon.health')).cliPath);
  });

  it('runs on a shell tile’s PATH, and tells the shell it is that tile, in its zone', async () => {
    const { client, recorder, web, shell } = await board();
    const pane = paneIds(shell.layout)[0]!;
    await client.call('session.attach', { sessionId: pane });

    await client.call('session.write', { sessionId: pane, data: 'agent-board identify\r' });

    await recorder.waitForText(pane, 'daemon ');
    const screen = recorder.screenText(pane).replace(/\r/g, '');
    expect(screen).toContain(`you      ${ref('shell', shell.id)}  ${shell.name}  (a shell tile)\n`);
    expect(screen).toContain(`zone     ${ref('zone', web.id)}  web  (repo ${web.repoRoot})\n`);
    expect(screen).toContain(`session  ${pane}\n`);
  });
});

describe('an agent that changes its branch', () => {
  it('is shown on its new name, and `new --base agent:<ref>` starts from it; from a detached HEAD it is refused', async () => {
    const { env, client, web, fixTests } = await board();
    git(fixTests.worktree, 'branch', '-m', 'renamed-one');

    expect((await runCli(['show', 'fix-tests'], env)).out).toContain('  branch     renamed-one\n');
    const started = await runCli(['new', '--zone', ref('zone', web.id), '--name', 'follow-up', '--base', ref('agent', fixTests.sessionId), '--', 'Carry on'], env);
    expect(started).toMatchObject({ code: 0, err: '' });
    const follow = (await client.call('agent.list')).find((each) => each.name === 'follow-up')!;
    expect(git(follow.worktree, 'merge-base', 'renamed-one', 'HEAD')).toBe(git(follow.worktree, 'rev-parse', 'HEAD'));

    git(fixTests.worktree, 'checkout', '--detach');
    const refused = await runCli(['new', '--zone', ref('zone', web.id), '--base', ref('agent', fixTests.sessionId), '--', 'Again'], env);
    expect(refused).toMatchObject({ code: 1, err: expect.stringContaining('detached HEAD') });
    expect((await runCli(['show', 'fix-tests'], env)).out).toContain('(detached, last on renamed-one)');
  });

  it('takes `new --edges auto|manual`, refusing any other value, and refusing it without a --base to join to', async () => {
    const { env, web } = await board();
    expect(await runCli(['new', '--zone', ref('zone', web.id), '--edges', 'bogus', '--', 'Go'], env)).toMatchObject({ code: 2, err: expect.stringContaining('--edges is auto or manual') });
    const noBase = await runCli(['new', '--zone', ref('zone', web.id), '--edges', 'auto', '--', 'Go'], env);
    expect(noBase).toMatchObject({ code: 1, err: expect.stringContaining('give --base') });
  });
});

describe('orchestrating from the command line', () => {
  it('has no switch to turn orchestrating on or off: any agent may', async () => {
    const { env } = await board();
    expect(await runCli(['orchestrate', 'on', 'fix-tests'], env)).toMatchObject({ code: 2, err: expect.stringContaining('give handover') });
    expect((await runCli(['show', 'fix-tests'], env)).out).not.toMatch(/orchestrat/);
  });

  it('runs the orchestrator commands as the user outside a session, logged as you', async () => {
    const { env, client, web } = await board();
    expect(await runCli(['activity'], env)).toMatchObject({ code: 0, out: 'No orchestrator has done anything yet.\n' });

    expect(await runCli(['new', '--', 'Do something'], env)).toMatchObject({ code: 1, err: expect.stringContaining('name the zone to start the agent in') });
    const started = await runCli(['new', '--zone', ref('zone', web.id), '--name', 'by-hand', '--', 'Do something'], env);
    expect(started).toMatchObject({ code: 0, err: '' });
    const agent = (await client.call('agent.list')).find((each) => each.name === 'by-hand')!;
    expect(agent.spawnedBy).toBeNull();
    expect(await runCli(['close', 'by-hand'], env)).toMatchObject({ code: 0 });
    expect((await runCli(['activity'], env)).out).toMatch(/you {2}close by-hand\n.*you {2}spawn by-hand/s);
  });

  it('starts an agent at the reasoning effort asked for, which show prints, and refuses one its harness does not take', async () => {
    const { env, client, web } = await board();

    expect(await runCli(['new', '--zone', ref('zone', web.id), '--name', 'deep', '--effort', 'xhigh', '--', 'Think hard'], env)).toMatchObject({ code: 0 });
    expect((await client.call('agent.list')).find((agent) => agent.name === 'deep')!.effort).toBe('xhigh');
    expect((await runCli(['show', 'deep'], env)).out).toMatch(/reasoning {2,}xhigh\n/);
    // One it has yet to take says when.
    const deep = (await client.call('agent.list')).find((agent) => agent.name === 'deep')!;
    await client.call('agent.setEffort', { sessionId: deep.sessionId, effort: null });
    expect((await runCli(['show', 'deep'], env)).out).toMatch(/reasoning {2,}its harness's own \(on restart\)\n/);

    const refused = await runCli(['new', '--zone', ref('zone', web.id), '--harness', 'codex', '--effort', 'max', '--', 'Think harder'], env);
    expect(refused).toMatchObject({ code: 1, err: expect.stringContaining('Codex takes a reasoning effort of low, medium, high or xhigh') });
  });

  it('lists the models each harness offers, Codex’s from its own list, with the reasoning levels each takes', async () => {
    const home = tempDataDir();
    writeCodexModels(home, { models: [codexModel('gpt-deep', ['low', 'high', 'ultra']), codexModel('gpt-quick', ['low', 'high'], { priority: 2 })] });
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'waiting', home }) });
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };

    const { code, out } = await runCli(['models'], env);
    expect(code).toBe(0);
    expect(out).toContain('Claude\n  opus       low, medium, high, xhigh, max\n');
    expect(out).toContain('Codex\n  gpt-deep   low, high, ultra\n  gpt-quick  low, high\n  any other  low, high\n');
    expect(JSON.parse((await runCli(['models', '--json'], env)).out).codex.models[0]).toEqual({ name: 'gpt-deep', efforts: ['low', 'high', 'ultra'] });
  });

  it('starts an agent with its purpose from --description: one line, cut to the cap, for new and new --prefab, which takes --name and --branch too', async () => {
    const { env, client, web } = await board();
    const purposeOf = async (name: string) => (await client.call('agent.list')).find((agent) => agent.name === name)!.purpose;

    expect(await runCli(['new', '--zone', ref('zone', web.id), '--name', 'about', '--description', '  Builds the\n  overview  ', '--', 'Go'], env)).toMatchObject({ code: 0, err: '' });
    expect(await purposeOf('about')).toBe('Builds the overview');

    const long = 'x'.repeat(MAX_PURPOSE_LENGTH + 20);
    expect(await runCli(['new', '--zone', ref('zone', web.id), '--name', 'long', '--description', long, '--', 'Go'], env)).toMatchObject({ code: 0 });
    expect((await purposeOf('long'))!.length).toBe(MAX_PURPOSE_LENGTH);

    expect(await runCli(['new', '--zone', ref('zone', web.id), '--name', 'bare', '--', 'Go'], env)).toMatchObject({ code: 0 });
    expect(await purposeOf('bare')).toBeNull();

    const prefab = JSON.parse((await runCli(['new', '--prefab', 'Plain agent', '--zone', ref('zone', web.id), '--description', 'Tidies up', '--json', '--', 'Tidy up'], env)).out) as { started: { name: string }[] };
    expect(await purposeOf(prefab.started[0]!.name)).toBe('Tidies up');

    expect(await runCli(['new', '--prefab', 'Plain agent', '--zone', ref('zone', web.id), '--name', 'named solo', '--branch', 'solo-branch', '--', 'Go'], env)).toMatchObject({ code: 0 });
    expect((await client.call('agent.list')).find((agent) => agent.name === 'named solo')).toMatchObject({ branch: 'solo-branch' });
  });

  it("gives a running agent a role, and with --send-template the role's template too, saying when the role has none", async () => {
    const { env, web } = await board();
    expect(await runCli(['new', '--zone', ref('zone', web.id), '--name', 'worker', '--', 'Print your board identity'], env)).toMatchObject({ code: 0 });
    expect(await runCli(['wait', 'worker'], env)).toMatchObject({ code: 0 });

    expect(await runCli(['role', 'worker', 'reviewer'], env)).toMatchObject({ code: 0, out: expect.stringMatching(/^Gave the role reviewer: /) });
    const sent = await runCli(['role', 'worker', 'implementer', '--send-template', '--json'], env);
    expect(sent).toMatchObject({ code: 0 });
    expect(JSON.parse(sent.out)).toMatchObject({ role: 'implementer', template: expect.stringMatching(/^(started|queued-.+|waking)$/) });
    expect(await runCli(['role', 'worker', 'designer', '--send-template'], env)).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^Gave the role designer; the role has no template, so nothing was sent: /),
    });
  });

  it('checks each command’s options before it connects', async () => {
    expect(await runCli(['role', 'agent:1234', '--clear', '--send-template'], {})).toMatchObject({ code: 2, err: expect.stringContaining('drop --send-template') });
    expect(await runCli(['send', 'agent:1234', '--remove', 'hi'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--remove is not an option of send') });
    expect(await runCli(['tree', '--progress', '5'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--progress is only for `status set`') });
    expect(await runCli(['watch', '--since', '12'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--since takes a line\'s cursor') });
    expect(await runCli(['watch', '--only', 'naps'], {})).toMatchObject({ code: 2, err: expect.stringContaining('naps is not a kind') });
    expect(await runCli(['agents', '--done'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--done is only for `status set`') });
    expect(await runCli(['wait', 'agent:1234', '--until', 'sleeping'], {})).toMatchObject({ code: 2, err: expect.stringContaining('sleeping is not a state') });
    expect(await runCli(['orchestrate', 'maybe', 'agent:1234'], {})).toMatchObject({ code: 2 });
    expect(await runCli(['orchestrate', 'handover', 'agent:1234', '--scope', 'galaxy'], {})).toMatchObject({ code: 2, err: expect.stringContaining("Unknown option '--scope'") });
    expect(await runCli(['send', 'agent:1234'], {})).toMatchObject({ code: 2, err: expect.stringContaining('give a message') });
  });
});

describe('watching a crew from the command line', () => {
  it('hears an agent that ends two turns while its gate runs, then hands off, finish once, and waits until then', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }),
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo('gated'), x: 0, y: 0, name: 'gated' });
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
    // The user's side: every agent is its crew. From the daemon's start, so nothing is missed.
    const watched = runCli(['watch', '--crew', '--since', 'all', '--count', '3', '--timeout', '60'], env);

    expect(await runCli(['new', '--zone', ref('zone', zone.id), '--name', 'gate', '--', 'Gate in the background'], env)).toMatchObject({ code: 0 });
    const waited = await runCli(['wait', 'gate', '--until', 'finished', '--timeout', '60'], env);
    const [gate] = await client.call('agent.list');
    expect(waited).toMatchObject({ code: 0, out: expect.stringContaining(`${ref('agent', gate!.sessionId)}  gate  [`) });
    expect(waited.out).toContain(', finished]');
    expect(gate!.workFinishedAt).not.toBeNull();
    // No refs is the whole crew, as for the MCP tool: on the user's side, every agent.
    expect(await runCli(['wait', '--until', 'finished', '--timeout', '5'], env)).toMatchObject({ code: 0, out: expect.stringContaining('  gate  [') });

    const lines = (await watched).out.trimEnd().split('\n');
    expect(lines.map((line) => line.replace(/^\[[0-9a-z]+\.\d+\] agent:\w+ /, ''))).toEqual(['gate  turn-ended', 'gate  turn-ended', 'gate  finished']);
    // Its idle prompt after the last turn, and its turn ending finished, add nothing.
    const cursor = /^\[([0-9a-z]+\.\d+)\]/.exec(lines.at(-1)!)![1]!;
    expect(await runCli(['watch', '--since', cursor, '--timeout', '1'], env)).toEqual({ code: 0, out: '', err: '' });
    // From now by default: what came before is not news.
    expect(await runCli(['watch', '--timeout', '1'], env)).toEqual({ code: 0, out: '', err: '' });
    expect(await runCli(['watch', '--since', 'all', '--only', 'finished', '--count', '1', '--json'], env)).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^\{"cursor":"[0-9a-z]+\.\d+",.*"kind":"finished".*\}\n$/),
    });
    // A cursor from before a restart (another run's) gets every line since, saying some were missed.
    const replayed = await runCli(['watch', '--since', 'zz0.1', '--count', '1', '--timeout', '5'], env);
    expect(replayed.out.split('\n').slice(0, 2)).toEqual([expect.stringContaining('Some lines were missed'), expect.stringContaining('gate  turn-ended')]);
  });
});

describe('waiting from the command line', () => {
  it('exits 3, not 0, when a wait gives up, takes a duration, and refuses a bad one before it connects', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }),
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo('slow'), x: 0, y: 0, name: 'slow' });
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
    expect(await runCli(['new', '--zone', ref('zone', zone.id), '--name', 'plain', '--', 'Do the work'], env)).toMatchObject({ code: 0 });

    // Its turn ends, but it never says it finished: the wait for that gives up.
    const early = await runCli(['wait', 'plain', '--until', 'finished', '--timeout', '1s'], env);
    expect(early).toMatchObject({ code: 3, out: expect.stringContaining('Timed out: not all are there yet') });
    expect(await runCli(['wait', 'plain', '--until', 'finished', '--timeout', '0', '--json'], env)).toMatchObject({ code: 3, out: expect.stringContaining('"timedOut": true') });
    // So `&&` stops there, and a wait that is answered exits 0.
    expect(await runCli(['wait', 'plain', '--timeout', '1m'], env)).toMatchObject({ code: 0, out: expect.not.stringContaining('Timed out') });
  });

  it('takes seconds, or a number with s, m or h, up to the longest wait', async () => {
    for (const bad of ['soon', '-1', '1.5', '2d', '31m', '9999999999999999999h']) {
      expect(await runCli(['wait', `--timeout=${bad}`], {})).toMatchObject({ code: 2, err: expect.stringContaining('--timeout must be a duration') });
    }
  });
});

describe('hand-offs and edges from the command line', () => {
  it('checks their arguments before it connects', async () => {
    expect(await runCli(['handoff', '--data', '{nope'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--data must be JSON') });
    expect(await runCli(['handoff', 'agent:1234'], {})).toMatchObject({ code: 2, err: expect.stringContaining('unexpected agent:1234') });
    expect(await runCli(['edge', 'add', 'a', 'b'], {})).toMatchObject({ code: 2, err: expect.stringContaining('carries must be message, handover, json') });
    expect(await runCli(['edge', 'add', 'a', '--carries', 'message'], {})).toMatchObject({ code: 2, err: expect.stringContaining('give the agent it flows from') });
    expect(await runCli(['edge', 'add', 'a', 'b', '--carries', 'message', '--trigger', 'soon'], {})).toMatchObject({ code: 2 });
    expect(await runCli(['edge', 'add', 'a', 'b', '--carries', 'message', '--condition', 'gate'], {})).toMatchObject({
      code: 2,
      err: expect.stringContaining('a gate condition needs a command'),
    });
    expect(await runCli(['edge', 'add', 'a', 'b', '--carries', 'message', '--condition', 'vibes:good'], {})).toMatchObject({ code: 2 });
    expect(await runCli(['edge', 'list', '--carries', 'json'], {})).toMatchObject({ code: 2, err: expect.stringContaining('--carries is only for `edge add`') });
    expect(await runCli(['edge', 'drop', 'edge:1234'], {})).toMatchObject({ code: 2 });
  });

  it('lists edges with `edge list`, refuses a hand-off outside a session, and adds an edge there as the user', async () => {
    const { env, edge, webAgent } = await board();

    expect((await runCli(['edge', 'list'], env)).out).toContain(ref('edge', edge.id));
    expect(await runCli(['handoff', '--message', 'done'], env)).toMatchObject({ code: 1, err: expect.stringContaining('Only an agent in an agent-board session can hand off') });
    expect(await runCli(['open-pr'], env)).toMatchObject({ code: 1, err: expect.stringContaining('Only an agent in an agent-board session can open a pull request') });
    expect(await runCli(['edge', 'add', ref('agent', webAgent.sessionId), 'fix-tests', '--carries', 'handover', '--trigger', 'manual', '--condition', 'gate:pnpm check:local'], env)).toMatchObject({
      code: 0,
      err: '', out: expect.stringContaining('runs nothing until the user approves it'),
    });
  });
});

describe('laying out the board from the command line', () => {
  it('checks the layout commands’ arguments before it connects', async () => {
    await usage(['move'], 'give one tile or note ref');
    await usage(['move', 'a', '--at', 'here'], '--at is x,y');
    await usage(['move', 'a', '--side', 'right'], '--side is only with --near');
    await usage(['move', 'a', '--near', 'b', '--side', 'under'], '--side must be below, right, left, above');
    await usage(['move', 'a', '--near', 'b', '--at', '1,2'], 'give --at or --near, not both');
    await usage(['move', 'a', '--board', 'Side', '--at', '1,2'], '--board takes no --to, --at, --near or --side');
    await usage(['move', '--undo', 'mv_1', '--board', 'Side'], '--undo takes only the undo a move to another board printed');
    await usage(['arrange', '--by', 'mood'], '--by must be issue, role, state');
    await usage(['arrange', '--layout', 'spiral'], '--layout must be rows, columns, cards, grid, wrap, masonry, treemap');
    await usage(['arrange', 'a', 'b'], 'give at most one zone ref');
    await usage(['arrange', '--place', 'chairs=top'], '--place: no kind chairs; give notes, files, clocks');
    await usage(['arrange', '--place', 'notes=away'], '--place: notes must be one of cluster, sidebar, top, stay');
    await usage(['arrange', '--once'], '--once is for --place');
    await usage(['arrange', '--place', 'notes'], '--place takes kind=placement pairs');
    await usage(['zone', 'add'], 'give the group --name');
    await usage(['zone', 'add', '--group'], 'give the group --name');
    await usage(['zone', 'add', '--group', '--name', 'x', '--size', 'big'], '--size is width,height');
    await usage(['zone', 'rename', 'zone:1'], 'give the group ref and its new name');
    await usage(['zone', 'remove', 'zone:1', '--timeout', '5m'], '--timeout is for --ask');
    await usage(['zone', 'resize', 'zone:1'], 'give its new --size');
    await usage(['zone', 'resize', 'zone:1', '--name', 'x'], '--name is not an option of `zone resize`');
    await usage(['zone', 'bind', 'zone:1'], 'the zone commands are');
    await usage(['note', 'add'], 'give the note its text');
    await usage(['note', 'add', '--kind', 'poster', '--', 'hi'], '--kind must be sticky or text');
    await usage(['note', 'edit', 'item:1'], 'give its new --text, --color, --size or --lines');
    await usage(['note', 'edit', 'item:1', '--lines', 'many'], '--lines is a whole number from 1 to 40, or 0 for none');
    await usage(['note', 'edit', 'item:1', '--lines', '3', '--size', '300x200'], 'give --size or --lines, not both');
    await usage(['note', 'add', '--lines', '0', '--', 'hi'], '--lines is a whole number from 1 to 40');
    await usage(['note', 'add', '--lines', '41', '--', 'hi'], '--lines is a whole number from 1 to 40');
    await usage(['note', 'add', '--kind', 'sticky', '--lines', '3', '--', 'hi'], '--lines is only for an agent note');
    await usage(['note', 'add', '--kind', 'text', '--lines', '3', '--', 'hi'], '--lines is only for an agent note');
    await usage(['note', 'edit', 'item:1', '--size', 'big'], '--size is <width>x<height>');
    await usage(['note', 'edit', 'item:1', '--size', '100x50'], '--size is at least 238x96');
    await usage(['note', 'edit', 'item:1', '--size', '3600x2400'], '--size is at most 1200x1440');
    await usage(['note', 'add', '--size', '300x200', '--', 'hi'], '--size is only for `note edit`');
    await usage(['note', 'edit', 'item:1', '--near', 'a'], '--near is only for `note add`');
    await usage(['note', 'remove'], 'give one note ref');
  });

  it('moves a zone to another board with what is in it, its agents still running, and says which lines it removed', async () => {
    const { env, client, web, fixTests, edge } = await board();
    const side = await client.call('boards.create', { name: 'Side' });
    const moved = await runCli(['move', ref('zone', web.id), '--board', 'side'], env);
    expect(moved).toMatchObject({ code: 0, err: '' });
    expect(moved.out).toContain(`Moved ${ref('zone', web.id)} web and 2 more to Side.`);
    expect(moved.out).toContain(`Removed ${ref('edge', edge.id)}, as its ends are on two boards now.`);
    const agent = (await client.call('agent.list')).find((each) => each.sessionId === fixTests.sessionId)!;
    expect(agent).toMatchObject({ boardId: side.id, zoneId: web.id, state: 'waiting' });
    expect((await client.call('flowEdge.list')).some((each) => each.id === edge.id)).toBe(false);
    // The output says how to put it back, and that puts back the zone and the edge.
    const token = /agent-board move --undo (mv_\S+)/.exec(moved.out)?.[1];
    expect(token).toBeDefined();
    expect(await runCli(['move', '--undo', token!], env)).toMatchObject({ code: 0, out: 'Put back 3 on the boards they came from.\n' });
    expect((await client.call('agent.list')).find((each) => each.sessionId === fixTests.sessionId)).toMatchObject({ boardId: expect.not.stringMatching(side.id), zoneId: web.id });
    expect((await client.call('flowEdge.list')).some((each) => each.id === edge.id)).toBe(true);
    expect(await runCli(['move', '--undo', token!], env)).toMatchObject({ code: 1, err: expect.stringContaining('too old to put back, or already was') });
    expect(await runCli(['move', ref('zone', web.id), '--board', 'Nowhere'], env)).toMatchObject({ code: 1, err: expect.stringContaining('no board is called "Nowhere"') });
  });

  it('arranges the whole board, its zones and loose tiles, and arranged, moves nothing', async () => {
    const { env, client } = await board();
    await client.call('zone.addUnbound', { name: 'far', x: 6000, y: 0 });
    expect(await runCli(['arrange', 'board'], env)).toMatchObject({ code: 0, out: expect.stringMatching(/^Arranged the board:\n[^]*zone:\S+ far at /) });
    expect(await runCli(['arrange', 'board'], env)).toMatchObject({ code: 0, out: 'The board was arranged already: nothing moved.\n' });
    expect(await runCli(['arrange', 'board', '--by', 'role'], env)).toMatchObject({ code: 1, err: expect.stringContaining('arrange board takes no --by') });
    expect(await runCli(['arrange', 'board', '--place', 'notes=top'], env)).toMatchObject({ code: 1, err: expect.stringContaining('arrange board takes no --by, --layout, --auto, --place, --once or --all') });
  });

  it("places a zone's items where --place says, kept as the zone's unless --once, and the map says where each kind went", async () => {
    const { env, client, shell } = await board();
    // --group is what it makes anyway: it may be left out.
    await runCli(['zone', 'add', '--name', 'Done', '--at', '0,2000', '--size', '900,500'], env);
    const group = (await client.call('zone.list')).find((zone) => zone.name === 'Done')!;
    await runCli(['move', ref('shell', shell.id), '--to', 'Done'], env);
    const todo = await client.call('item.create', { kind: 'todo', zoneId: group.id, x: 600, y: 300, width: 300, height: 196, data: { owner: { kind: 'user' }, lines: [] } });
    const at = async () => {
      const item = (await client.call('item.list')).find((each) => each.id === todo.id)!;
      return { x: item.x, y: item.y };
    };
    const once = await runCli(['arrange', 'Done', '--place', 'todos=stay', '--once'], env);
    expect(once).toMatchObject({ code: 0, out: expect.stringContaining('items  1 todos stay') });
    expect(await at()).toEqual({ x: 600, y: 300 });
    expect((await client.call('zone.list')).find((zone) => zone.id === group.id)!.placements).toEqual({});
    expect(await runCli(['arrange', 'Done'], env)).toMatchObject({ code: 0, out: expect.stringContaining('items  1 todos top') });
    const tidy = await at();
    expect(tidy).not.toEqual({ x: 600, y: 300 });
    expect(await runCli(['arrange', 'Done', '--place', 'todos=sidebar'], env)).toMatchObject({ code: 0, out: expect.stringContaining('items  1 todos sidebar') });
    expect((await client.call('zone.list')).find((zone) => zone.id === group.id)!.placements).toEqual({ todos: 'sidebar' });
    expect(await runCli(['zone', 'map', 'Done'], env)).toMatchObject({ code: 0, out: expect.stringContaining('items  1 todos sidebar') });
  });

  it('makes, changes and removes a group, moves a tile into it, arranges it and puts a note in it, as the user', async () => {
    const { env, client, shell } = await board();

    const made = await runCli(['zone', 'add', '--group', '--name', 'Done', '--at', '0,2000', '--size', '900,500'], env);
    expect(made).toMatchObject({ code: 0, out: expect.stringMatching(/^Made zone:\S+ {2}Done {2}\(group\) at 0,2000, 900×500\.\n$/) });
    const group = (await client.call('zone.list')).find((zone) => zone.name === 'Done')!;
    // A new zone is roomy: the first slot is its padding and perch in.
    expect(await runCli(['move', ref('shell', shell.id), '--to', 'Done'], env)).toMatchObject({ code: 0, out: expect.stringMatching(/\(in zone:\S+ Done\) at 32,56\./) });
    expect(await runCli(['arrange', 'Done', '--json'], env)).toMatchObject({ code: 0, out: expect.stringContaining(`"zoneId": "${group.id}"`) });
    expect(await runCli(['note', 'add', '--to', 'Done', '--color', 'pink', '--', 'Shipped *today*'], env)).toMatchObject({ code: 0, out: expect.stringContaining('sticky  "Shipped *today*"') });
    const note = (await client.call('item.list')).find((item) => item.zoneId === group.id)!;
    expect(await runCli(['note', 'edit', ref('item', note.id), '--text', 'Shipped'], env)).toMatchObject({ code: 0, out: expect.stringContaining('"Shipped"') });
    expect(await runCli(['zone', 'rename', 'Done', 'Shipped', 'work'], env)).toMatchObject({ code: 0, out: expect.stringContaining('Shipped work') });
    expect(await runCli(['zone', 'resize', ref('zone', group.id), '--size', '1000,600'], env)).toMatchObject({ code: 0, out: expect.stringContaining('1000×600') });
    expect(await runCli(['note', 'remove', ref('item', note.id)], env)).toMatchObject({ code: 0 });
    expect(await runCli(['zone', 'remove', ref('zone', group.id)], env)).toMatchObject({ code: 0, out: expect.stringContaining('loose on the board') });
    expect((await client.call('shell.list')).find((each) => each.id === shell.id)).toMatchObject({ zoneId: null });
    // A zone bound to a repo too: resized, then removed, its repo folder left where it was.
    const web = (await client.call('zone.list')).find((zone) => zone.name === 'web')!;
    expect(await runCli(['zone', 'resize', 'zone:web', '--size', `${web.width + 40},${web.height + 40}`], env)).toMatchObject({ code: 0 });
    expect((await client.call('zone.list')).find((zone) => zone.id === web.id)).toMatchObject({ width: web.width + 40, height: web.height + 40, repoRoot: web.repoRoot });
    expect(await runCli(['zone', 'remove', 'zone:web'], env)).toMatchObject({ code: 0, out: expect.stringContaining('loose on the board') });
    expect(existsSync(web.repoRoot!)).toBe(true);
    expect((await runCli(['activity'], env)).out).toMatch(/you {2}remove-zone Shipped work.*you {2}add-zone Done/s);
  });
});

describe('drawing a diagram from the command line', () => {
  it('checks the diagram commands’ arguments before it connects', async () => {
    await usage(['shape', 'add'], 'give the kind of shape');
    await usage(['shape', 'add', 'blob', 'Order'], 'the shape is one of rectangle');
    await usage(['shape', 'add', '--kind', 'class', 'Order'], 'give the kind as the first word');
    await usage(['shape', 'add', 'class', 'Order', '--text', 'Order'], 'give the text or --text, not both');
    await usage(['shape', 'edit', 'item:1'], 'give its new --kind');
    await usage(['shape', 'edit', 'item:1', '--near', 'a'], '--near is only for `shape add`');
    await usage(['shape', 'remove', 'item:1', '--text', 'x'], '`shape remove` takes no options');
    await usage(['shape', 'draw'], 'the shape commands are');
    await usage(['connect', 'item:1'], 'give the two items to join');
    await usage(['connect', 'item:1', 'item:2', '--relation', 'friendship'], 'the relation is one of association');
    await usage(['connect', 'item:1', 'item:2', '--style', 'wavy'], 'the style is one of straight');
    await usage(['connector', 'edit', 'connector:1'], 'give its new --relation');
    await usage(['connector', 'remove', 'connector:1', '--label', 'x'], '`connector remove` takes no options');
    await usage(['connector', 'bend', 'connector:1'], 'the connector commands are');
    await usage(['diagram', 'add'], 'give the Mermaid text after --');
    await usage(['diagram', 'add', '--near', 'a', '--at', '1,2', '--', 'flowchart TD'], 'give --at or --near, not both');
    await usage(['diagram', 'export', '--to', 'web'], '--to is only for `diagram add`');
    await usage(['diagram', 'draw'], 'the diagram commands are');
  });

  it('draws a class diagram, reads it back in the tree, by ref and in the zone map, changes it and removes it, as the user', async () => {
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
    const zone = await client.call('zone.add', { path: tempRepo('shop'), x: 0, y: 0, width: 1400, height: 800, name: 'shop' });
    const shapeIn = async (text: string) => (await client.call('item.list')).find((item) => item.kind === 'shape' && item.data.text === text)!;

    expect(await runCli(['shape', 'add', 'class', 'Order', '--to', 'shop', '--attribute', '+ id: UUID', '--attribute', '+ placed: Date', '--method', '+ total(): Money'], env)).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^Added item:\S+ {2}shape class {2}"Order" {2}\(2 attributes, 1 method\) \(in zone:\S+ shop\) at \d+,\d+\.\n$/),
    });
    const order = await shapeIn('Order');
    expect(order).toMatchObject({ zoneId: zone.id, data: { shape: 'class', attributes: '+ id: UUID\n+ placed: Date', methods: '+ total(): Money' } });
    expect(await runCli(['shape', 'add', 'class', '--near', ref('item', order.id), '--side', 'right', '--', 'LineItem'], env)).toMatchObject({ code: 0 });
    const line = await shapeIn('LineItem');
    expect(line.x).toBeGreaterThan(order.x + order.width);
    expect(await runCli(['shape', 'add', 'rectangle', 'Cart', '--to', 'shop', '--method', 'x'], env)).toMatchObject({ code: 1, err: expect.stringContaining('a rectangle has no methods') });

    const joined = await runCli(['connect', ref('item', order.id), ref('item', line.id), '--relation', 'composition', '--from-label', '1', '--to-label', '1..*', '--label', 'holds'], env);
    expect(joined).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^Connected connector:\S+ {2}item:\S+ "Order" → item:\S+ "LineItem" {2}composition {2}\(label "holds", from "1", to "1\.\.\*"\)\.\n$/),
    });
    const [connector] = await client.call('connector.list');
    // Side by side, they are joined right to left, a filled diamond by the whole.
    expect(connector).toMatchObject({ from: { id: order.id, side: 'right' }, to: { id: line.id, side: 'left' }, startEnd: 'filled-diamond', endEnd: 'none', startLabel: '1', endLabel: '1..*' });

    const tree = await runCli(['tree'], env);
    expect(tree.out).toContain(`${ref('connector', connector!.id)}  ${ref('item', order.id)} "Order" → ${ref('item', line.id)} "LineItem"  composition`);
    expect(JSON.parse((await runCli(['tree', '--json'], env)).out).zones[0]).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ kind: 'shape', shape: 'class', text: 'Order', attributes: ['+ id: UUID', '+ placed: Date'], methods: ['+ total(): Money'] })]),
      connectors: [expect.objectContaining({ relation: 'composition', startLabel: '1', endLabel: '1..*', label: 'holds' })],
    });
    const shown = await runCli(['show', ref('item', order.id)], env);
    expect(shown.out).toContain('shape class');
    expect(shown.out).toMatch(/ {2}Order\n {2}── attributes\n {2}\+ id: UUID\n {2}\+ placed: Date\n {2}── methods\n {2}\+ total\(\): Money\n {2}connectors\n {4}connector:/);
    const connectorShown = await runCli(['show', ref('connector', connector!.id)], env);
    expect(connectorShown.out).toMatch(/relation {3}composition\n.*label {6}holds\n {2}from label 1\n {2}to label {3}1\.\.\*/s);
    const map = await runCli(['zone', 'map', 'shop'], env);
    expect(map.out).toMatch(/\ndiagram {2}\(2 shapes, 1 connector; members with --sections[^\n]*\n {2}item:\S+ {2}shape class {2}"Order" {2}\(2 attributes, 1 method\)\n {2}item:\S+ {2}shape class {2}"LineItem"[^\n]*\n {2}connector:\S+ /);
    expect((await runCli(['zone', 'map', 'shop', '--sections'], env)).out).toMatch(
      /\n {2}item:\S+ {2}shape class {2}"Order"[^\n]*\n {4}── attributes\n {4}\+ id: UUID\n {4}\+ placed: Date\n {4}── methods\n {4}\+ total\(\): Money\n {2}item:\S+ {2}shape class {2}"LineItem"[^\n]*\n {4}── attributes\n {4}\(none\)\n/,
    );

    expect(await runCli(['shape', 'edit', ref('item', line.id), '--attribute', 'qty: int'], env)).toMatchObject({ code: 0, out: expect.stringContaining('(1 attribute, 0 methods)') });
    expect(await runCli(['connector', 'edit', ref('connector', connector!.id), '--relation', 'aggregation', '--label', ''], env)).toMatchObject({ code: 0, out: expect.stringContaining('aggregation  (from "1", to "1..*")') });
    expect(await runCli(['shape', 'edit', ref('item', line.id), '--kind', 'rectangle'], env)).toMatchObject({ code: 0 });
    expect((await shapeIn('LineItem')).data).toMatchObject({ shape: 'rectangle', attributes: '' });
    expect(await runCli(['connector', 'remove', ref('connector', connector!.id)], env)).toMatchObject({ code: 0 });
    expect(await client.call('connector.list')).toEqual([]);
    expect(await runCli(['shape', 'remove', ref('item', order.id)], env)).toMatchObject({ code: 0 });
    expect(await runCli(['note', 'remove', ref('item', line.id)], env)).toMatchObject({ code: 1, err: expect.stringContaining('the note commands change only notes') });
    expect((await runCli(['activity'], env)).out).toMatch(/you {2}remove-shape shape “Order”.*you {2}remove-connector .*you {2}connect shape “Order” → shape “LineItem”.*you {2}add-shape /s);
  });

  it('draws a Mermaid flowchart from a file, and exports a zone of it as Mermaid', async () => {
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
    await client.call('zone.add', { path: tempRepo('flow'), x: 0, y: 0, width: 1400, height: 800, name: 'flow' });
    const file = join(tempDataDir(), 'flow.mmd');
    writeFileSync(file, 'flowchart LR\r\n  a([Start]) -->|go| b{Ok?}\r\n  b -.-> c[(Store)]\r\n');

    expect(await runCli(['diagram', 'add', '--file', file, '--to', 'flow'], env)).toMatchObject({
      code: 0,
      out: expect.stringMatching(/^Drew 3 shapes and 2 connectors \(in zone:\S+ flow\):\n {2}item:\S+ {2}shape terminator {2}"Start"\n/),
    });
    expect(await runCli(['diagram', 'export', 'flow'], env)).toMatchObject({
      code: 0,
      out: 'flowchart LR\n  n1(["Start"])\n  n2{"Ok?"}\n  n3[("Store")]\n  n1 -->|"go"| n2\n  n2 -.-> n3\n',
    });
    expect(await runCli(['diagram', 'export'], env)).toMatchObject({ code: 1, err: expect.stringContaining('give the zone, or the shapes, to export') });
    expect(await runCli(['diagram', 'add', '--', 'not a diagram'], env)).toMatchObject({ code: 1, err: expect.stringContaining('not a Mermaid flowchart or class diagram') });
  });

  it('keeps a big diagram short in the zone map, and out of what arrange prints', async () => {
    const daemon = await startTestDaemon({ worktreesDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath };
    const zone = await client.call('zone.add', { path: tempRepo('big'), x: 0, y: 0, width: 4000, height: 4000, name: 'big' });
    const members = (what: string) => Array.from({ length: 30 }, (_, n) => `+ ${what}${n}: ${'x'.repeat(300)}`).join('\n');
    const shapes = [];
    for (let n = 0; n < 60; n++) {
      const data = { ...newShapeData('class'), text: `Class${n} ${'y'.repeat(200)}`, attributes: members('field'), methods: members('call') };
      shapes.push(await client.call('item.create', { kind: 'shape', zoneId: zone.id, x: (n % 10) * 300, y: Math.floor(n / 10) * 400, width: 200, height: 300, data }));
    }
    for (let n = 1; n < 60; n++) await client.call('connector.create', { from: { type: 'item', id: shapes[n]!.id, side: 'left' }, to: { type: 'item', id: shapes[n - 1]!.id, side: 'right' } });

    const map = (await runCli(['zone', 'map', 'big'], env)).out;
    const diagram = map.slice(map.indexOf('\ndiagram'));
    expect(diagram).toContain('(60 shapes, 59 connectors;');
    expect(diagram.split('\n').length).toBeLessThan(45);
    // Cut short, shapes and connectors share the lines: half the relations still show.
    expect(diagram.match(/^ {2}item:/gm)).toHaveLength(20);
    expect(diagram.match(/^ {2}connector:/gm)).toHaveLength(20);
    expect(diagram).toContain('… and 40 more shapes and 39 more connectors: `agent-board tree --zone <ref> --json` lists them all');
    expect(Math.max(...diagram.split('\n').map((line) => line.length))).toBeLessThan(200);
    const withSections = (await runCli(['zone', 'map', 'big', '--sections'], env)).out;
    const sections = withSections.slice(withSections.indexOf('\ndiagram'));
    expect(sections.split('\n').length).toBeLessThan(210);
    expect(sections).toContain('… and 18 more');
    expect(Math.max(...sections.split('\n').map((line) => line.length))).toBeLessThan(200);
    expect((await runCli(['arrange', 'big'], env)).out).not.toContain('diagram');
  });
});

describe('schedules from the command line', () => {
  it('checks the schedule commands’ arguments before it connects', async () => {
    await usage(['schedule', 'add'], "give the schedule's cron expression");
    await usage(['schedule', 'add', '61 * * * *', '--to', 'a', '--', 'Go'], 'bad minute field');
    await usage(['schedule', 'add', '@daily', '--to', 'a'], 'give the schedule its prompt');
    await usage(['schedule', 'add', '@daily', '--', 'Go'], 'give --to <agent> to message one, --self to message you, or --fresh');
    await usage(['schedule', 'add', '@daily', '--to', 'a', '--fresh', '--', 'Go'], 'give --to <agent> to message one, --self to message you, or --fresh');
    await usage(['schedule', 'add', '@daily', '--to', 'a', '--self', '--', 'Go'], 'give --to <agent> to message one, --self to message you, or --fresh');
    await usage(['schedule', 'add', '@daily', '--to', 'a', '--after', 'idle', '--', 'Go'], '--after');
    await usage(['schedule', 'add', '@daily', '--self', '--after', 'close', '--', 'Go'], '--after');
    await usage(['schedule', 'set', '--after', 'idle'], '--why');
    await usage(['schedule', 'set', '--why', 'Done'], '--after');
    await usage(['schedule', 'stop'], '--why');
    await usage(['schedule', 'list', '--why', 'x'], '--why');
    await usage(['schedule', 'set', '--self', 'item:1', '--after', 'idle', '--why', 'x'], 'give one schedule ref, or --self');
    await usage(['schedule', 'add', '@daily', '--to', 'a', '--role', 'x', '--', 'Go'], '--role is only for --fresh');
    await usage(['schedule', 'add', '@daily', '--fresh', '--result', 'email', '--', 'Go'], '--result must be history, note, handoff');
    await usage(['schedule', 'add', '@daily', '--fresh', '--result', 'handoff', '--', 'Go'], '--result handoff goes with --handoff-to');
    await usage(['schedule', 'list', '--to', 'a'], '--to is only for `schedule add`');
    for (const args of [['remove', 'item:1'], ['add', '@daily', '--self', '--full', '--', 'Go'], ['set', '--after', 'idle', '--why', 'x'], ['stop', '--why', 'x'], ['template', 'list']]) {
      await usage(['schedule', ...(args.includes('--full') ? args : [...args, '--full'])], '--full is only for `schedule list`');
    }
    await usage(['schedule', 'remove'], 'give one schedule ref');
    await usage(['schedule', 'pause', 'item:1'], 'the schedule commands are');
    await usage(['schedule', 'add', '--template', 'Slack', '--to', 'a', '--self'], 'give --to <agent> to message one, --self to message you, or --fresh');
    await usage(['schedule', 'list', '--from', 'item:1'], '--from is only for `schedule template save`');
    await usage(['schedule', 'template', 'save'], 'give the template a name');
    await usage(['schedule', 'template', 'save', 'Slack'], 'a cron expression has five fields');
    await usage(['schedule', 'template', 'save', 'Slack', '@daily'], 'give the template its prompt');
    await usage(['schedule', 'template', 'save', 'Slack', '--from', 'item:1', '@daily', '--', 'Go'], 'give --from <clock>');
    await usage(['schedule', 'template', 'save', 'Slack', '@daily', '--role', 'x', '--', 'Go'], '--role is only for --after close');
    await usage(['schedule', 'template', 'save', 'Slack', '@daily', '--after', 'close', '--result', 'handoff', '--', 'Go'], 'must be history or note');
    await usage(['schedule', 'template', 'save', 'Slack', '@daily', '--to', 'a', '--', 'Go'], '--to is not for `schedule template`');
    await usage(['schedule', 'template', 'list', 'extra'], 'unexpected');
    await usage(['schedule', 'template', 'list', '--after', 'idle'], '--after is only for `schedule template save`');
    await usage(['schedule', 'template', 'remove'], 'give one template name');
    await usage(['schedule', 'template', 'copy'], 'the template commands are');
  });

  it('saves a template, lists it, starts clocks from it and removes it, as the user', async () => {
    const { env, client, fixTests, web } = await board();
    const saved = await runCli(['schedule', 'template', 'save', 'Slack watch', '*/30 9-17 * * 1-5', '--after', 'hibernate', '--', 'Check Slack'], env);
    expect(saved).toMatchObject({ code: 0, out: expect.stringContaining('"Slack watch"') });
    await runCli(['schedule', 'template', 'save', 'Deps', '@daily', '--after', 'close', '--role', 'reviewer', '--result', 'note', '--', 'Check the deps'], env);

    const listed = (await runCli(['schedule', 'template', 'list'], env)).out;
    expect(listed).toMatch(/"Deps" {2}Daily 00:00 \(@daily\) {2}starts a fresh reviewer each run {2}saved by the user\n {4}"Check the deps"/);
    expect(listed).toContain('hibernates its agent after each run  saved by the user');

    const message = await runCli(['schedule', 'add', '--template', 'slack watch', '--to', 'fix-tests', '--json'], env);
    expect(message.code).toBe(0);
    const { item } = JSON.parse(message.out) as { item: { data: unknown } };
    expect(item.data).toMatchObject({ cron: '*/30 9-17 * * 1-5', prompt: 'Check Slack', does: 'message', hibernate: true, agent: fixTests.sessionId });
    const fresh = await runCli(['schedule', 'add', '--template', 'Deps', '@hourly', '--zone', 'web', '--json'], env);
    expect(fresh).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(fresh.out)).toMatchObject({ item: { zoneId: web.id, data: { cron: '@hourly', does: 'fresh', result: 'note', fresh: { role: 'reviewer' } } } });
    expect(await runCli(['schedule', 'add', '--template', 'Nope', '--to', 'fix-tests'], env)).toMatchObject({ code: 1, err: expect.stringContaining('no clock template Nope') });

    // --fresh with one setting keeps the template's others: its harness, role and closing its agent.
    await runCli(['schedule', 'template', 'save', 'Review', '@daily', '--after', 'close', '--harness', 'codex', '--role', 'reviewer', '--keep', '--', 'Review the PRs'], env);
    const merged = await runCli(['schedule', 'add', '--template', 'review', '--fresh', '--model', 'small', '--zone', 'web', '--json'], env);
    expect(merged).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(merged.out)).toMatchObject({ item: { data: { prompt: 'Review the PRs', does: 'fresh', fresh: { harness: 'codex', model: 'small', role: 'reviewer', closeWhenDone: false } } } });

    // A name matches in another case of A to Z only, as the daemon matches it.
    await runCli(['schedule', 'template', 'save', 'Étude', '@daily', '--', 'Practise'], env);
    expect(await runCli(['schedule', 'add', '--template', 'étude', '--to', 'fix-tests'], env)).toMatchObject({ code: 1, err: expect.stringContaining('no clock template étude') });
    expect(await runCli(['schedule', 'template', 'remove', 'étude'], env)).toMatchObject({ code: 1, err: expect.stringContaining('no clock template étude') });
    expect(await runCli(['schedule', 'template', 'remove', 'ÉTUDE'], env)).toMatchObject({ code: 0, out: 'Removed the template "ÉTUDE".\n' });

    expect(await runCli(['schedule', 'template', 'remove', 'deps'], env)).toMatchObject({ code: 0 });
    expect(await runCli(['schedule', 'template', 'remove', 'Review'], env)).toMatchObject({ code: 0 });
    expect((await client.call('clockTemplate.list', {})).map((each) => each.name)).toEqual(['Slack watch']);
  });

  it('adds a clock that messages an agent beside its tile and one that starts fresh agents, lists them and removes them, as the user', async () => {
    const { env, client, fixTests, web } = await board();

    const message = await runCli(['schedule', 'add', '0 9 * * 1-5', '--to', 'fix-tests', '--', 'Check the nightly build'], env);
    expect(message).toMatchObject({ code: 0, out: expect.stringMatching(/^Added item:\S+ {2}Weekdays 09:00 \(0 9 \* \* 1-5\) {2}messages agent:\S+ fix-tests {2}next \S+/) });
    expect((await client.call('agent.list')).find((agent) => agent.sessionId === fixTests.sessionId)!.schedule).toMatchObject({ cron: '0 9 * * 1-5', prompt: 'Check the nightly build' });
    const fresh = await runCli(['schedule', 'add', '@daily', '--fresh', '--zone', 'web', '--role', 'reviewer', '--keep', '--json', '--', 'Sweep the logs'], env);
    expect(fresh.code).toBe(0);
    const { item } = JSON.parse(fresh.out) as { item: { id: string; zoneId: string; data: unknown } };
    expect(item).toMatchObject({ zoneId: web.id, data: { does: 'fresh', agent: null, fresh: { role: 'reviewer', closeWhenDone: false }, result: 'history' } });

    const listed = await runCli(['schedule', 'list'], env);
    expect(listed.out).toContain('messages agent:');
    expect(listed.out).toMatch(/Daily 00:00 \(@daily\) {2}starts a fresh reviewer {2}next /);
    expect(listed.out).toContain('"Sweep the logs"');

    expect(await runCli(['schedule', 'remove', ref('item', item.id)], env)).toMatchObject({ code: 0, out: expect.stringContaining('Removed item:') });
    expect(await runCli(['schedule', 'remove', 'fix-tests'], env)).toMatchObject({ code: 1, err: expect.stringContaining('is not a schedule') });
    expect((await client.call('item.list')).filter((each) => each.kind === 'clock')).toHaveLength(1);
    expect((await runCli(['activity'], env)).out).toMatch(/you {2}remove-clock clock Daily 00:00.*you {2}add-clock clock Daily 00:00.*you {2}add-clock clock Weekdays 09:00/s);
  });
});

describe('crew prefabs from the command line', () => {
  it('checks the prefab commands’ arguments before it connects', async () => {
    await usage(['prefab', 'ls', 'extra'], 'unexpected extra');
    await usage(['prefab', 'show'], 'give a prefab name');
    await usage(['prefab', 'import'], 'give one .crew.json file');
    await usage(['prefab', 'import', 'a.crew.json', '--replace'], '--replace goes with --add');
    await usage(['prefab', 'show', 'Pair', '--out', 'x'], '--out is only for `prefab export`');
    await usage(['prefab', 'ls', '--add'], '--add and --replace are only for `prefab import`');
    await usage(['prefab', 'copy', 'x'], 'the prefab commands are');
    await usage(['new', '--prefab', 'Pair', '--model', 'opus', '--', 'Go'], "model is the prefab's to set");
    await usage(['new', '--prefab', 'Huddle', '--chat', 'boss', '--', 'Go'], 'chat is implementer or lead');
    await usage(['new', '--chat', 'lead', '--', 'Go'], 'give a prefab too');
  });

  it('lists the library, exports a prefab, imports it back only with --add, and removes it', async () => {
    const { env } = await board();
    const dir = tempDataDir();

    const listed = await runCli(['prefab'], env);
    expect(listed.out).toMatch(/^Plain agent +built-in {2}agent {2}One plain agent, with no board of its own/m);
    expect(listed.out).toMatch(/^Lead and crew +built-in {2}lead, impl, review/m);
    expect((await runCli(['prefab', 'show', 'implementer + REVIEWER'], env)).out).toContain(
      "  review  reviewer · claude, starts at the builder's first hand-off\n\n{\n  \"agentBoardCrewPrefab\": 2,",
    );

    const file = join(dir, 'pair.crew.json');
    expect(await runCli(['prefab', 'export', 'Implementer + reviewer', '--out', file], env)).toMatchObject({ code: 0, out: expect.stringContaining('Wrote Implementer + reviewer to') });
    expect(await runCli(['prefab', 'export', 'Implementer + reviewer', '--out', file], env)).toMatchObject({ code: 1, err: expect.stringContaining('exists already') });
    // Without --out, never into the folder it runs in (a checkout, as here): a fresh temp folder of its own, each time.
    const exported = JSON.parse((await runCli(['prefab', 'export', 'Implementer + reviewer', '--json'], env)).out) as { path: string };
    const again = JSON.parse((await runCli(['prefab', 'export', 'Implementer + reviewer', '--json'], env)).out) as { path: string };
    expect(exported.path.startsWith(tmpdir())).toBe(true);
    expect(exported.path).toMatch(/implementer-reviewer\.crew\.json$/);
    expect(again.path).not.toBe(exported.path);
    expect(JSON.parse(readFileSync(exported.path, 'utf8'))).toMatchObject({ name: 'Implementer + reviewer' });
    expect(existsSync(join(process.cwd(), basename(exported.path)))).toBe(false);
    rmSync(dirname(exported.path), { recursive: true, force: true });
    rmSync(dirname(again.path), { recursive: true, force: true });
    const text = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...text, name: 'Pair', gates: [{ ...text.gates[0], cap: 4 }] }));

    const shown = await runCli(['prefab', 'import', file], env);
    expect(shown.out).toContain('holds this crew prefab:\n\nPair: One builds');
    expect(shown.out).toContain('Nothing is added yet');
    expect((await runCli(['prefab'], env)).out).not.toMatch(/^Pair /m);
    expect(await runCli(['prefab', 'import', file, '--add'], env)).toMatchObject({ code: 0, out: expect.stringContaining('Added Pair to the Crew library') });
    expect((await runCli(['prefab'], env)).out).toMatch(/^Pair +saved {5}impl, review/m);
    expect(await runCli(['prefab', 'import', file, '--add'], env)).toMatchObject({ code: 1, err: expect.stringContaining('already') });
    expect(await runCli(['prefab', 'import', file, '--add', '--replace'], env)).toMatchObject({ code: 0 });

    writeFileSync(file, JSON.stringify({ ...text, name: 'Leaky', prompt: 'Ship it' }));
    expect(await runCli(['prefab', 'import', file], env)).toMatchObject({ code: 1, err: expect.stringContaining('a crew prefab holds no prompt') });

    expect((await runCli(['activity'], env)).out).toMatch(/you {2}save-prefab .*Pair/);
    expect((await runCli(['prefab', 'remove', 'pair'], env)).out).toContain('Removed the crew prefab pair.');
    expect(await runCli(['prefab', 'remove', 'Plain agent'], env)).toMatchObject({ code: 1, err: expect.stringContaining("can't be removed") });
  });

  it('starts a crew with new --prefab, saying which members start later, and follows and stops it with crew', async () => {
    const { web, env } = await board();

    const started = await runCli(['new', '--prefab', 'Implementer + reviewer', '--zone', ref('zone', web.id), '--', 'Add a footer'], env);

    expect(started).toMatchObject({ code: 0 });
    expect(started.out).toMatch(/^Started crew:[0-9a-f]{8} from Implementer \+ reviewer:\n {2}impl: agent:\S+ {2}Add a footer {2}\[\S+\] {2}\(implementer\)/);
    expect(started.out).toContain("  review: starts on impl's branch each time impl hands off, a fresh one each round");
    const crew = /Started (crew:[0-9a-f]{8})/.exec(started.out)![1]!;
    expect(started.out).toContain(`agent-board crew show ${crew} follows its rounds; agent-board wait ${crew} waits until it stops.`);
    expect((await runCli(['crew'], env)).out).toMatch(new RegExp(`^${crew} {2}Implementer \\+ reviewer {2}round 1 of 3, (building|reviewing)`, 'm'));
    expect((await runCli(['crew', 'show', crew], env)).out).toMatch(/^ {2}builder: Add a footer \(agent:\S+\)$/m);
    expect(await runCli(['crew', 'round', crew], env)).toMatchObject({ code: 1, err: expect.stringContaining('crew round gives another round to a crew stopped at its round limit') });
    expect((await runCli(['crew', 'stop', crew], env)).out).toContain(`Stopped ${crew}: no more reviewers start, and no reviews go back.`);
    expect(await runCli(['wait', crew, '--timeout', '5'], env)).toMatchObject({ code: 0, out: expect.stringMatching(new RegExp(`^${crew} {2}Implementer \\+ reviewer {2}stopped after round 1 of 3`)) });
    expect(await runCli(['wait', crew, '--until', 'finished'], env)).toMatchObject({ code: 2, err: expect.stringContaining('wait <crew> takes the one crew alone') });
    expect(await runCli(['crew', 'show', 'crew:nope'], env)).toMatchObject({ code: 1, err: expect.stringContaining('there is no crew crew:nope') });
    expect(JSON.parse((await runCli(['new', '--prefab', 'Plain agent', '--zone', ref('zone', web.id), '--json', '--', 'Tidy up'], env)).out)).toMatchObject({
      prefab: 'Plain agent',
      crew: null,
      started: [{ member: 'agent' }],
      later: [],
    });
    expect((await runCli(['new', '--prefab', 'Lead and crew', '--zone', ref('zone', web.id), '--', 'Lead it'], env)).out).toContain('  impl: for lead to start when its work is ready');
    const huddle = JSON.parse((await runCli(['new', '--prefab', 'huddle', '--chat', 'lead', '--zone', ref('zone', web.id), '--json', '--', 'Build it'], env)).out) as {
      started: { member: string }[];
      later: { member: string }[];
    };
    expect(huddle.later.map((each) => each.member)).toEqual(['build', 'review']);
    expect(await runCli(['new', '--prefab', 'Nope', '--zone', ref('zone', web.id), '--', 'Go'], env)).toMatchObject({
      code: 1,
      err: expect.stringContaining('no crew prefab named Nope'),
    });
  });
});

describe('the app’s default roles from the command line', () => {
  it('checks the roles commands’ arguments before it connects', async () => {
    await usage(['roles', 'list', 'extra'], 'unexpected extra');
    await usage(['roles', 'set'], 'give the role’s name and its template');
    await usage(['roles', 'set', 'designer'], 'give the role’s name and its template');
    await usage(['roles', 'remove'], 'give one role name');
    await usage(['roles', 'rename', 'x'], 'the roles commands are `roles list`, `roles set` and `roles remove`');
    await usage(['roles', 'remove', 'designer', '--file', 'x'], '--file is only for `roles set`');
    await usage(['roles', 'list', '--zone', 'zone:1'], '--zone is only for `roles set` and `roles remove`');
  });

  it('lists, sets and removes them, and an agent started in one there starts with its template', async () => {
    const { client, web, env } = await board();

    expect((await runCli(['roles'], env)).out).toContain('The app has no default roles');
    expect(await runCli(['roles', 'set', 'release prep', '--', 'Prep the release.\nThen tag it.'], env)).toMatchObject({
      code: 0,
      out: expect.stringContaining('Set the default role release prep'),
    });
    expect((await runCli(['roles', 'list'], env)).out).toBe('release prep  Prep the release.\n');
    expect(JSON.parse((await runCli(['roles', '--json'], env)).out)).toMatchObject([{ name: 'release prep', body: 'Prep the release.\nThen tag it.' }]);

    const started = await runCli(['new', '--zone', ref('zone', web.id), '--role', 'release prep', '--name', 'prep', '--', 'Go'], env);
    expect(started.out).toMatch(/prep {2}\[\S+\] {2}\(release prep\)/);
    expect((await client.call('zone.roleTemplates', { id: web.id })).find((each) => each.role === 'release prep')).toMatchObject({ appDefault: true });

    expect(await runCli(['roles', 'set', 'qa', '--zone', ref('zone', web.id), '--', 'Test {{branch}}.'], env)).toMatchObject({
      code: 0,
      out: expect.stringContaining("Set web's template for qa"),
    });
    expect((await client.call('zone.roleTemplates', { id: web.id })).find((each) => each.role === 'qa')).toMatchObject({ body: 'Test {{branch}}.' });
    expect(await runCli(['roles', 'set', 'qa', '--', '!rm -rf ~'], env)).toMatchObject({ code: 1, err: expect.stringContaining('may not start an agent') });

    expect((await runCli(['roles', 'remove', 'release prep'], env)).out).toContain('Removed the default role release prep');
    expect(await runCli(['roles', 'remove', 'release prep'], env)).toMatchObject({ code: 1, err: expect.stringContaining('no default role release prep') });
  });
});
