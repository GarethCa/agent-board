// Agents across boards: a ref reaches any board, the lists show the caller's own board unless asked for all, `new
// --board` starts an agent on another, `boards` lists them, and `identify` says which board the caller is on.
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { runBoardCommand } from '../src/board-cli.ts';
import { type Board as BoardTiles, BoardError, BoardRefs, readBoard, resolveBoard } from '../src/board-ops.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../src/board-env.ts';
import type { Agent, AgentUpdatedEvent, BoardSummary, DaemonEvent } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo, TEST_CLI_LAUNCHER } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/**
 * Two boards: `My board` with a zone `web` holding the agent `alpha`, and `Work` with a zone `ops` holding `beta`. Each
 * agent prints its board token and waits at its prompt; `env` is alpha's, as its shell has it.
 */
async function twoBoards() {
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const [mine] = await client.call('boards.list');
  const work = await client.call('boards.create', { name: 'Work' });
  const web = await client.call('zone.add', { path: tempRepo('webapp'), x: 0, y: 0, name: 'web' });
  const ops = await client.call('zone.addUnbound', { name: 'ops', x: 0, y: 0, boardId: work.id });
  await client.call('zone.setDefaultRepo', { id: ops.id, path: tempRepo('ops') });
  /** An agent that prints its token and waits, and that token. */
  const agentIn = async (zoneId: string, name: string) => {
    const agent = await client.call('agent.spawn', { zoneId, name, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });
    const token = (await recorder.waitForMatch(agent.sessionId, /identity:([A-Za-z0-9_-]+):end/))[1]!;
    await recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === agent.sessionId && event.agent.state === 'waiting',
    );
    return { agent, token };
  };
  const alpha = await agentIn(web.id, 'alpha');
  const beta = await agentIn(ops.id, 'beta');
  const env = { [BOARD_SOCKET_ENV]: daemon.socketPath, [BOARD_TOKEN_ENV]: alpha.token };
  const refs = new BoardRefs(await readBoard(client));
  return { client, recorder, mine: mine!, work, web, ops, alpha, beta, env, refs };
}

/** Runs `agent-board <command> <args>` in this process with `env`, and what it printed. */
async function run(env: NodeJS.ProcessEnv, command: string, ...args: string[]) {
  let out = '';
  let err = '';
  const code = await runBoardCommand(command, args, { out: (text) => (out += text), err: (text) => (err += text), env });
  return { code, out, err };
}

describe('agents across boards', () => {
  it('sends to an agent on another board by its ref', async () => {
    const { recorder, beta, env, refs } = await twoBoards();
    const { code, err } = await run(env, 'send', refs.of('agent', beta.agent.sessionId), '--', 'Hello from the other board');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    await recorder.waitForMatch(beta.agent.sessionId, /Hello from the other board/);
  });

  it("lists the caller's own board, counting the rest, and every board with --all, each ref the same", async () => {
    const { alpha, beta, env, refs, mine, work } = await twoBoards();
    const alphaRef = refs.of('agent', alpha.agent.sessionId);
    const betaRef = refs.of('agent', beta.agent.sessionId);

    const scoped = await run(env, 'agents');
    expect(scoped.out).toContain(alphaRef);
    expect(scoped.out).not.toContain(betaRef);
    expect(scoped.out.trimEnd().split('\n').at(-1)).toBe('1 more on other boards: use --all.');

    const all = await run(env, 'agents', '--all');
    expect(all.out).toContain(`board My board  ${mine.id}  (yours)\n`);
    expect(all.out).toContain(`board Work  ${work.id}\n`);
    expect(all.out).toMatch(new RegExp(`board Work .*\\n {2}.*${betaRef}`));
    expect(all.out).toContain(alphaRef);
    expect(all.out).not.toContain('more on other boards');

    const json = JSON.parse((await run(env, 'agents', '--all', '--json')).out) as { boards: { name: string; yours: boolean }[] };
    expect(json.boards.map(({ name, yours }) => [name, yours])).toEqual([
      ['My board', true],
      ['Work', false],
    ]);
  });

  it('shows the tree of its own board, another board by a zone on it, and every board with --all', async () => {
    const { alpha, beta, env, refs, ops } = await twoBoards();
    const alphaRef = refs.of('agent', alpha.agent.sessionId);
    const betaRef = refs.of('agent', beta.agent.sessionId);

    const scoped = (await run(env, 'tree', '--zone', 'all')).out;
    expect(scoped).toContain(alphaRef);
    expect(scoped).not.toContain(betaRef);
    expect(scoped).toMatch(/\d+ more on other boards: use --all\.\n$/);

    const other = (await run(env, 'tree', '--zone', refs.of('zone', ops.id))).out;
    expect(other).toContain(betaRef);
    expect(other).not.toContain(alphaRef);

    const all = (await run(env, 'tree', '--all')).out;
    expect(all).toContain(alphaRef);
    expect(all).toContain(betaRef);
    expect((await run(env, 'tree', '--all', '--zone', refs.of('zone', ops.id))).code).not.toBe(0);
  });

  it('says which board the caller is on', async () => {
    const { env, mine } = await twoBoards();
    expect((await run(env, 'identify')).out).toContain(`board    My board  ${mine.id}\n`);
    const json = JSON.parse((await run(env, 'identify', '--json')).out) as { you: { board: unknown } };
    expect(json.you.board).toEqual({ id: mine.id, name: 'My board' });
  });

  it('lists the boards with their agents, the caller’s marked', async () => {
    const { env, mine, work } = await twoBoards();
    const { out } = await run(env, 'boards');
    expect(out.trimEnd().split('\n')).toEqual([`${mine.id}  My board  1 agent  (yours)`, `${work.id}  Work  1 agent`]);
  });

  it('starts an agent on another board by its name, in its only zone', async () => {
    const { client, env, ops, work } = await twoBoards();
    const { code, out, err } = await run(env, 'new', '--board', 'work', '--name', 'gamma', '--', 'Write the handover');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('gamma');
    const gamma = (await client.call('agent.list')).find((agent) => agent.name === 'gamma')!;
    expect({ zoneId: gamma.zoneId, boardId: gamma.boardId }).toEqual({ zoneId: ops.id, boardId: work.id });

    const missing = await run(env, 'new', '--board', 'Home', '--', 'Write the handover');
    expect(missing.code).not.toBe(0);
    expect(missing.err).toMatch(/no board is called "Home"/);
  });

  it('scopes `edge list` as `edges`, and every board with --all', async () => {
    const { env, mine, work } = await twoBoards();
    expect((await run(env, 'edge', 'list')).out).toBe('No edges.\n');
    const all = (await run(env, 'edge', 'list', '--all')).out;
    expect(all).toContain(`board My board  ${mine.id}  (yours)\n  No edges.\n`);
    expect(all).toContain(`board Work  ${work.id}\n  No edges.`);
    expect((await run(env, 'edge', 'remove', 'edge:abcd', '--all')).err).toMatch(/--all is only for `edge list`/);
  });

  it('scopes the MCP lists the same way, its hint naming `all: true`', async () => {
    const { client, env, refs, beta, mine, work, ops } = await twoBoards();
    const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...env } }, tempDataDir());
    const betaRef = refs.of('agent', beta.agent.sessionId);

    const scoped = (await mcp.callTool('board', {})).text;
    expect(scoped).not.toContain(betaRef);
    expect(scoped).toMatch(/\d+ more on other boards: use `all: true`\.$/);
    expect((await mcp.callTool('board', { all: true })).text).toContain(betaRef);

    expect((await mcp.callTool('list_edges', { all: true })).text).toContain(`board Work  ${work.id}`);
    expect((await mcp.callTool('queue_read', { all: true })).text).toContain(`board My board  ${mine.id}  (yours)`);
    expect((await mcp.callTool('queue_read', { queue: 'Nothing', all: false })).text).not.toMatch(/`all` lists the queues/);
    expect((await mcp.callTool('boards', {})).text).toContain(`${work.id}  Work  1 agent`);

    const started = await mcp.callTool('new_agent', { board: work.id, name: 'delta', prompt: 'Write the handover' });
    expect(started.isError).toBeFalsy();
    const delta = (await client.call('agent.list')).find((agent) => agent.name === 'delta')!;
    expect(delta.zoneId).toBe(ops.id);
  });
});

describe('refs across boards', () => {
  it("reads a ref on one board as it does on all, even when a shorter one would tell it apart there", () => {
    const agent = (sessionId: string, boardId: string) => ({ sessionId, boardId }) as Agent;
    const board: BoardTiles = {
      zones: [],
      agents: [agent('aaaa1111-0000', 'brd_a'), agent('aaaa2222-0000', 'brd_b')],
      shells: [],
      edges: [],
      items: [],
      connectors: [],
    };
    const refs = new BoardRefs(board);
    const onA = refs.on('brd_a');
    expect(refs.of('agent', 'aaaa1111-0000')).toBe('agent:aaaa1');
    expect(onA.of('agent', 'aaaa1111-0000')).toBe('agent:aaaa1');
    expect(onA.objects('agent')).toHaveLength(1);
    expect(onA.resolve('agent:aaaa1', null)).toMatchObject({ kind: 'agent', agent: { sessionId: 'aaaa1111-0000' } });
  });
});

describe('a board by its name or id', () => {
  const board = (id: string, name: string) => ({ id, name, muted: false, paused: false, open: false }) as BoardSummary;
  const boards = [board('brd_a', 'Work'), board('brd_b', 'work'), board('brd_c', 'Home')];

  it('takes its whole id, else its name in any case', () => {
    expect(resolveBoard(boards, 'brd_b').id).toBe('brd_b');
    expect(resolveBoard(boards, 'HOME').id).toBe('brd_c');
  });

  it('refuses a name more than one board has, listing them, and a name none has', () => {
    expect(() => resolveBoard(boards, 'WORK')).toThrow(BoardError);
    expect(() => resolveBoard(boards, 'WORK')).toThrow(/2 boards are called "WORK"; give one's id:\n {2}brd_a {2}Work\n {2}brd_b {2}work/);
    expect(() => resolveBoard(boards, 'Garden')).toThrow(/no board is called "Garden"/);
  });
});
