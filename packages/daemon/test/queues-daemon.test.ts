import { existsSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import type { DaemonClient } from '../src/client.ts';
import { daemonPaths } from '../src/paths.ts';
import { BOARD_ERROR, type Agent, type AgentUpdatedEvent, type BoardItem, type DaemonEvent, type HookEvent, type QueueChange, type QueueData, QUEUE_LATER } from '../src/protocol.ts';
import { overlaps } from '../src/board-layout.ts';
import type { AgentRow } from '../src/agent-types.ts';
import { storedPrompt } from '../src/issue-prompt.ts';
import { connectTestClient, insertFakeSession, onCheckout, recordEvents, startTestDaemon, tempDataDir, tempRepo, TEST_CLI_LAUNCHER, tileOf, runCli } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/** A queue tile in the zone `zoneId`, or on the open board: an empty one for agents called Backlog, but as given. */
function queueCard(client: DaemonClient, zoneId: string | null, { y = zoneId ? 80 : 0, data = {} }: { y?: number; data?: Partial<QueueData> } = {}) {
  return client.call('item.create', {
    kind: 'queue',
    zoneId,
    x: zoneId ? 40 : 0,
    y,
    width: 340,
    height: 244,
    data: { title: 'Backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0, ...data },
  });
}

/** A daemon whose agents run the fake `ask-plan` scenario: `Queue: <title>` puts one up, `Print your board identity` only prints the agent's token. */
async function boardDaemon() {
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir() }) });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'storefront' });
  const idle = async (sessionId: string) => {
    const matching = (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && e.agent.state === 'idle';
    await recorder.waitFor(matching);
  };
  /** Starts an agent with `prompt`, waits for its turn to end, and gives its board token and a connection as it. */
  const start = async (prompt: string, zoneId: string | null = zone.id, name = 'Impl', fields: Record<string, unknown> = {}) => {
    const agent = await client.call('agent.spawn', { zoneId, harness: 'claude', prompt, name, ...fields, ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await idle(agent.sessionId);
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: token };
    return { agent, token, connection, env };
  };
  const cardOf = async (kind: 'queue', agent: Agent): Promise<BoardItem> => {
    const found = (await client.call('item.list')).find((item) => item.kind === kind && (item.data as unknown as QueueData).madeBy.kind === 'agent' && JSON.stringify(item.data).includes(agent.sessionId));
    if (found === undefined) throw new Error(`no ${kind} of ${agent.name}`);
    return found;
  };
  return { daemon, dataDir, client, recorder, zone, start, cardOf };
}

describe('queues', () => {
  it('queues jobs and notes that agents take, drop back with a count, and finish', async () => {
    const { client, start, cardOf } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    const card = await cardOf('queue', lead.agent);
    expect(card.data).toMatchObject({ title: 'Backlog', audience: 'agents', count: 0 });

    const added = await runCli(['queue', 'add', 'Backlog', '--', '- Fix the login -> https://example.test/1', 'Write the docs'], lead.env);
    expect(added.out).toContain('Queued 2 tasks on “Backlog”');
    await runCli(['queue', 'add', 'Backlog', '--kind', 'note', 'Ask before touching billing'], lead.env);
    await runCli(['queue', 'add', 'Backlog', '--front', 'Hotfix first'], lead.env);

    const impl = await start('Queue: Mine', undefined, 'Impl');
    const take = (job?: string) => impl.connection.call('board.changeQueue', { token: impl.token, id: card.id, change: { action: 'take', ...(job === undefined ? {} : { job }) } });
    const { job: first } = await take();
    expect(first).toMatchObject({ text: 'Hotfix first', state: 'taken', takenBy: { kind: 'agent', sessionId: impl.agent.sessionId } });

    // Another agent can't take, finish or drop it while it is held.
    const ref = first!.id.slice(0, 6);
    await expect(lead.connection.call('board.changeQueue', { token: lead.token, id: card.id, change: { action: 'take', job: ref } })).rejects.toMatchObject({ code: BOARD_ERROR.outOfScope });
    expect((await runCli(['queue', 'done', 'Backlog', ref], lead.env)).err).toContain('Impl has job');

    // Dropped, it goes back to the front, counted.
    expect((await runCli(['queue', 'drop', 'Backlog', ref], impl.env)).out).toContain('back at the front');
    const { job: again } = await take();
    expect(again).toMatchObject({ id: first!.id, drops: 1 });
    // Done, it says what is left and what comes next, notes aside.
    expect((await runCli(['queue', 'done', 'Backlog', ref], impl.env)).out).toContain('2 jobs waiting; next: “Fix the login”');

    const { job: next } = await take();
    expect(next).toMatchObject({ text: 'Fix the login', link: 'https://example.test/1' });
    const read = await runCli(['queue', 'read', 'Backlog'], impl.env);
    expect(read.out).toContain('“Backlog”  3 open');
    expect(read.out).toContain('taken by');
    expect(read.out).toContain('info  to read, not to take');
    expect(read.out).toContain('1 job done: `agent-board queue read item:');
    expect((await runCli(['queue', 'read', 'Backlog', '--done'], impl.env)).out).toContain('dropped once');

    // A note is never taken.
    const note = (await client.call('queue.read', { id: card.id })).jobs.find((job) => job.kind === 'info')!;
    await expect(take(note.id)).rejects.toThrow(/is info/);

    // Its taker's session ends mid-job: the job goes back to the front, counted again.
    await client.call('agent.stop', { sessionId: impl.agent.sessionId });
    await expect
      .poll(async () => (await client.call('queue.read', { id: card.id })).jobs.find((job) => job.id === next!.id))
      .toMatchObject({ state: 'queued', drops: 1, takenBy: null });
    const order = (await client.call('queue.read', { id: card.id })).jobs.filter((job) => job.state === 'queued').map((job) => job.text);
    expect(order[0]).toBe('Fix the login');
    // An agent reorders them: last, before another, then back to the top.
    const queued = async () => (await client.call('queue.read', { id: card.id })).jobs.filter((job) => job.state === 'queued').map((job) => job.text);
    const moving = next!.id.slice(0, 8);
    expect((await runCli(['queue', 'move', 'Backlog', moving, 'last'], lead.env)).out).toContain('to the end of “Backlog”');
    expect((await queued()).at(-1)).toBe('Fix the login');
    const front = (await client.call('queue.read', { id: card.id })).jobs.find((job) => job.state === 'queued')!;
    expect((await runCli(['queue', 'move', 'Backlog', moving, 'top'], lead.env)).out).toContain('to the top of');
    expect((await queued())[0]).toBe('Fix the login');
    await runCli(['queue', 'move', 'Backlog', front.id.slice(0, 8), moving], lead.env);
    expect((await queued()).slice(0, 2)).toEqual([front.text, 'Fix the login']);
    expect((await runCli(['queue', 'move', 'Backlog', moving], lead.env)).err).toContain('give the queue, the job, and where');
  });

  it('counts down the waiting jobs to none, and says how to make a queue when there is none to read', async () => {
    const { client, start } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    await runCli(['queue', 'add', 'Backlog', 'First job'], lead.env);
    await runCli(['queue', 'add', 'Backlog', 'Last job'], lead.env);
    const doneNext = async () => {
      const job = (await runCli(['queue', 'take', 'Backlog'], lead.env)).out.match(/You have job #?(\w+)/)![1]!;
      return (await runCli(['queue', 'done', 'Backlog', job], lead.env)).out;
    };
    expect(await doneNext()).toMatch(/1 job waiting; next: “Last job” \(#\w{8}\)\./);
    expect(await doneNext()).toContain('No job waiting.');

    const billing = await client.call('zone.add', { path: tempRepo('billing'), x: 4000, y: 0, name: 'billing' });
    const impl = await start('Print your board identity', billing.id, 'Impl');
    expect((await runCli(['queue', 'ls'], impl.env)).out).toMatch(/^No queues you can read on this board\. `agent-board queue new "<title>"` puts one in your zone's top row/);
    // Over the MCP, the same answers name the tool and its argument.
    const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...impl.env } }, tempDataDir());
    expect((await mcp.callTool('queue_read', {})).text).toMatch(/^No queues you can read on this board\. `queue_new` with `title` puts one in your zone's top row/);
    expect((await mcp.callTool('queue_new', { title: 'Ideas' })).text).toMatch(/^Put .* in your zone's top row\. `queue_update` with `action: "add"` queues a job\.$/);
  });

  it('keeps a job through a pause, and puts it back once its taker is deleted with no exit to come', async () => {
    const { client, recorder, start, cardOf } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    const card = await cardOf('queue', lead.agent);
    await runCli(['queue', 'add', 'Backlog', '--', 'One', 'Two'], lead.env);
    const impl = await start('Print your board identity', undefined, 'Impl');
    const take = () => impl.connection.call('board.changeQueue', { token: impl.token, id: card.id, change: { action: 'take' } });
    const jobOf = async (id: string) => (await client.call('queue.read', { id: card.id })).jobs.find((job) => job.id === id)!;
    const paused = (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === impl.agent.sessionId && e.agent.state === 'hibernated';

    // Paused, it keeps its job, and has it still once woken.
    const { job: one } = await take();
    await client.call('agent.pause', { sessionId: impl.agent.sessionId });
    await recorder.waitFor(paused);
    expect(await jobOf(one!.id)).toMatchObject({ state: 'taken', drops: 0 });
    await client.call('agent.resume', { sessionId: impl.agent.sessionId });
    await recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === impl.agent.sessionId && e.agent.endedAt === null && e.agent.hibernated === null);
    expect(await jobOf(one!.id)).toMatchObject({ state: 'taken', takenBy: { kind: 'agent', sessionId: impl.agent.sessionId } });
    await client.call('queue.change', { id: card.id, change: { action: 'done', job: one!.id } });

    // Paused with a job, then deleted: the job goes back to the front, counted.
    const other = await start('Print your board identity', undefined, 'Other');
    const { job: two } = await other.connection.call('board.changeQueue', { token: other.token, id: card.id, change: { action: 'take' } });
    await client.call('agent.pause', { sessionId: other.agent.sessionId });
    await expect.poll(async () => (await client.call('agent.list')).find((agent) => agent.sessionId === other.agent.sessionId)?.hibernated ?? null).not.toBeNull();
    await client.call('agent.delete', { sessionId: other.agent.sessionId, force: true });
    await expect.poll(() => jobOf(two!.id)).toMatchObject({ state: 'queued', drops: 1, takenBy: null });
    // The drop is credited to the agent that held it, for the card to say so.
    expect(await jobOf(two!.id)).toMatchObject({ changedBy: { kind: 'agent', name: 'Other' }, lastChange: 'drop' });
    // Removed and put back from its history, it keeps its drops: it is still on its 2nd try.
    await client.call('queue.change', { id: card.id, change: { action: 'remove', job: two!.id } });
    const kept = (await client.call('queue.history', { id: card.id, job: two!.id })).find((version) => version.value !== null)!;
    const { job: back } = await client.call('queue.change', { id: card.id, change: { action: 'restore', job: two!.id, version: kept.version } });
    expect(back).toMatchObject({ drops: 1, changedBy: { kind: 'user' }, lastChange: 'restore' });
    const { job: taken } = await lead.connection.call('board.changeQueue', { token: lead.token, id: card.id, change: { action: 'take' } });
    expect(taken).toMatchObject({ id: two!.id, changedBy: { kind: 'agent', name: 'Lead' }, lastChange: 'take' });
    // The user's queue takes no job from agents: a queue one is held from stays theirs.
    await expect(client.call('item.update', { id: card.id, data: { audience: 'user' } })).rejects.toThrow(/an agent holds a job from this queue/);
  });

  it('puts back, as the daemon starts, a job whose taker is no longer on the board', async () => {
    const dataDir = tempDataDir();
    const first = await startTestDaemon({ dataDir });
    const client = await connectTestClient(first);
    const card = await queueCard(client, null);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Orphaned' } });
    await first.stop();
    // Taken by an agent the board no longer has: deleted while the daemon was away.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.prepare('UPDATE queue_jobs SET taken_by = ?, taken_at = ? WHERE id = ?').run(JSON.stringify({ kind: 'agent', sessionId: 'gone-agent', name: 'Gone' }), new Date().toISOString(), job!.id);
    db.close();

    const second = await startTestDaemon({ dataDir });
    const again = await connectTestClient(second);
    await expect.poll(async () => (await again.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'queued', drops: 1, takenBy: null });
  });

  it("takes from the agents' queue where the taker is when no queue is named, and says which to name when that is not one", async () => {
    const { client, start, zone } = await boardDaemon();
    /** A queue for agents the user put at `place`, with No agents set if `parked`. */
    const queueAt = (place: { zoneId: string | null; huddle?: string }, title: string, parked = false) =>
      client.call('item.create', { kind: 'queue', ...place, x: 6000, y: 6000, width: 340, height: 244, data: { title, madeBy: { kind: 'user' }, audience: 'agents', noAgents: parked, count: 0 } });
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    await runCli(['queue', 'add', 'Backlog', 'First job', 'Second job'], lead.env);
    // The user's queue in the zone is not one to take from.
    await runCli(['queue', 'new', '--for-user', 'To look at'], lead.env);

    const taken = await runCli(['queue', 'take'], lead.env);
    expect(taken.out).toMatch(/You have job #?\w+/);
    expect(taken.out).toContain('First job');
    const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...lead.env } }, tempDataDir());
    const second = await mcp.callTool('queue_update', { action: 'take' });
    expect(second.isError).toBeFalsy();
    expect(second.text).toContain('Second job');
    // Only a take finds the queue by itself.
    expect(await mcp.callTool('queue_update', { action: 'add', text: 'Third job' })).toMatchObject({ isError: true, text: expect.stringContaining('queue') });
    // A take of one job, with no queue, finds it there too.
    await runCli(['queue', 'add', 'Backlog', 'Third job', 'Fourth job'], lead.env);
    const fourth = /#(\w{8})\s+task\s+queued\n\s+Fourth job/.exec((await runCli(['queue', 'read', 'Backlog'], lead.env)).out)![1]!;
    expect((await mcp.callTool('queue_update', { action: 'take', job: fourth })).text).toContain('Fourth job');
    // A queue set to No agents is not one to take from.
    await queueAt({ zoneId: zone.id }, 'Parked', true);
    expect((await mcp.callTool('queue_update', { action: 'take' })).text).toContain('Third job');

    await runCli(['queue', 'new', 'Ideas'], lead.env);
    const two = await mcp.callTool('queue_update', { action: 'take' });
    expect(two).toMatchObject({ isError: true });
    expect(two.text).toMatch(/2 agents' queues in your zone: give `queue`, one of item:\w+ “Backlog”, item:\w+ “Ideas”/);
    expect((await runCli(['queue', 'take'], lead.env)).err).toMatch(/2 agents' queues in your zone: give the queue, one of item:\w+ “Backlog”, item:\w+ “Ideas”/);

    // A queue loose on the main board is a loose tile's, not a zone's.
    const loose = await queueAt({ zoneId: null }, 'Loose work');
    await client.call('queue.change', { id: loose.id, change: { action: 'add', text: 'Loose job' } });
    const billing = await client.call('zone.add', { path: tempRepo('billing'), x: 4000, y: 0, name: 'billing' });
    const impl = await start('Print your board identity', billing.id, 'Impl');
    expect((await runCli(['queue', 'take'], impl.env)).err).toMatch(/no agents' queue in your zone: give the queue/);
    const wanderer = await start('Print your board identity', null, 'Wanderer', { repo: { path: tempRepo('loose') }, position: { x: 9000, y: 9000 } });
    expect((await runCli(['queue', 'take'], wanderer.env)).out).toContain('Loose job');

    // A huddle's helper takes from its huddle's board, never from the loose queue.
    const chat = await start('Print your board identity', zone.id, 'chat', { huddleChat: true });
    const helper = await start('Print your board identity', zone.id, 'helper', { huddle: chat.agent.sessionId });
    await client.call('queue.change', { id: loose.id, change: { action: 'add', text: 'Another loose job' } });
    expect((await runCli(['queue', 'take'], helper.env)).err).toMatch(/no agents' queue on your huddle's board: give the queue/);
    const huddleQueue = await queueAt({ zoneId: null, huddle: chat.agent.sessionId }, 'Huddle work');
    await client.call('queue.change', { id: huddleQueue.id, change: { action: 'add', text: 'Huddle job' } });
    expect((await runCli(['queue', 'take'], helper.env)).out).toContain('Huddle job');
  });

  it("keeps the user's queue for the user: agents add to it, and none takes from it", async () => {
    const { client, start } = await boardDaemon();
    const { env, token, connection } = await start('Print your board identity');
    const made = await runCli(['queue', 'new', '--for-user', 'To look at'], env);
    expect(made.out).toContain('for the user');
    const card = (await client.call('item.list')).find((item) => item.kind === 'queue')!;
    expect((card.data as unknown as QueueData).audience).toBe('user');
    await runCli(['queue', 'add', 'To look at', 'PR #12 is ready -> https://example.test/pr/12'], env);
    await expect(connection.call('board.changeQueue', { token, id: card.id, change: { action: 'take' } })).rejects.toThrow(/the user's queue/);
    const { jobs } = await client.call('queue.read', { id: card.id });
    await client.call('queue.change', { id: card.id, change: { action: 'done', job: jobs[0]!.id } });
    await expect(client.call('queue.change', { id: card.id, change: { action: 'take' } })).rejects.toThrow(/the user takes no job/);
    // The user's own methods are not the agent's.
    await expect(connection.call('queue.change', { id: card.id, change: { action: 'remove', job: jobs[0]!.id } })).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
  });
});

describe('kinds of queue row', () => {
  it("gives an agents' queue tasks, requests, prompts and info, and the user's backlog, reviews, questions and things to read", async () => {
    const { client, start } = await boardDaemon();
    const { env } = await start('Queue: Backlog');
    await runCli(['queue', 'new', '--for-user', 'To look at'], env);
    const cards = (await client.call('item.list')).filter((item) => item.kind === 'queue');
    const work = cards.find((item) => (item.data as unknown as QueueData).audience === 'agents')!;
    const mine = cards.find((item) => (item.data as unknown as QueueData).audience === 'user')!;
    const kinds = async (id: string) => (await client.call('queue.read', { id })).jobs.map((job) => [job.kind, job.text]);

    // No kind is the queue's own: a task, or backlog on the user's. job and note still work.
    await runCli(['queue', 'add', 'Backlog', 'Fix the login'], env);
    await runCli(['queue', 'add', 'Backlog', '--kind', 'request', 'Look over the schema'], env);
    await runCli(['queue', 'add', 'Backlog', '--kind', 'prompt', 'Run the release checklist'], env);
    await runCli(['queue', 'add', 'Backlog', '--kind', 'note', 'Staging is down'], env);
    await runCli(['queue', 'add', 'Backlog', '--kind', 'job', 'Write the docs'], env);
    expect(await kinds(work.id)).toEqual([
      ['task', 'Fix the login'],
      ['request', 'Look over the schema'],
      ['prompt', 'Run the release checklist'],
      ['info', 'Staging is down'],
      ['task', 'Write the docs'],
    ]);
    await runCli(['queue', 'add', 'To look at', 'Pick a name'], env);
    await runCli(['queue', 'add', 'To look at', '--kind', 'review', 'PR #12 -> https://example.test/pr/12'], env);
    expect((await runCli(['queue', 'add', 'To look at', '--kind', 'note', 'Load-test findings'], env)).out).toContain('Queued 1 thing to read on “To look at”');
    expect(await kinds(mine.id)).toEqual([
      ['backlog', 'Pick a name'],
      ['review', 'PR #12'],
      ['read', 'Load-test findings'],
    ]);
    // Each queue takes its own kinds.
    const wrong = await runCli(['queue', 'add', 'Backlog', '--kind', 'review', 'Look at this'], env);
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toContain('kind must be one of task, request, prompt, info');
    await expect(client.call('queue.change', { id: mine.id, change: { action: 'add', kind: 'task', text: 'Do it' } })).rejects.toThrow(/review, questions, backlog, read on the user's queue/);
    expect((await runCli(['queue', 'add', 'Backlog', '--kind', 'chore', 'x'], env)).err).toContain('kind is one of');
  });

  it('takes a headline with a body as one job, and keeps what its finisher says as it is done', async () => {
    const { client, start, cardOf } = await boardDaemon();
    const { agent, env } = await start('Queue: Backlog');
    const card = await cardOf('queue', agent);
    const added = await runCli(['queue', 'add', 'Backlog', '--body', 'The token expires early.\n\nSee the logs.', 'Fix the login'], env);
    expect(added.code).toBe(0);
    const [job] = (await client.call('queue.read', { id: card.id })).jobs;
    expect(job).toMatchObject({ kind: 'task', text: 'Fix the login\n\nThe token expires early.\n\nSee the logs.' });
    expect((await runCli(['queue', 'add', 'Backlog', '--body', 'x', 'one\ntwo'], env)).err).toContain('give one headline');
    const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...env } }, tempDataDir());
    expect(await mcp.callTool('queue_update', { queue: 'Backlog', action: 'add', headline: 'one\ntwo', body: 'x' })).toMatchObject({ isError: true, text: expect.stringContaining('give one headline') });
    const long = 'x'.repeat(81);
    expect((await runCli(['queue', 'add', 'Backlog', '--body', 'x', long], env)).err).toContain('a headline is one line of 1 to 80 characters');
    await expect(client.call('queue.change', { id: card.id, change: { action: 'add', text: 'a', headline: 'b' } })).rejects.toThrow(/not both/);
    await expect(client.call('queue.change', { id: card.id, change: { action: 'add', body: 'b' } })).rejects.toThrow(/a body goes with a headline/);

    // Taken, the job comes back whole; done, its result stays with it, and `read` shows it.
    expect((await runCli(['queue', 'take', 'Backlog'], env)).out).toContain('See the logs.');
    const done = await runCli(['queue', 'done', 'Backlog', job!.id.slice(0, 8), '--result', 'Moved the expiry to 1h; PR #40.'], env);
    expect(done.code).toBe(0);
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'done', result: 'Moved the expiry to 1h; PR #40.' });
    expect((await runCli(['queue', 'read', 'Backlog', '--done'], env)).out).toContain('result: Moved the expiry to 1h; PR #40.');
    expect((await runCli(['queue', 'take', 'Backlog', '--result', 'x'], env)).err).toContain('--result is not for `queue take`');
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Two' } });
    const two = (await client.call('queue.read', { id: card.id })).jobs.find((each) => each.text === 'Two')!;
    await expect(client.call('queue.change', { id: card.id, change: { action: 'done', job: two.id, result: 'y'.repeat(2_001) } })).rejects.toThrow(/at most 2000 characters/);
  });

  it('reads open jobs as their headlines and done jobs as a count, one job whole, and the done ones on request', async () => {
    const { start } = await boardDaemon();
    const { env } = await start('Queue: Backlog');
    await runCli(['queue', 'add', 'Backlog', '--body', 'The token expires early.\n\nSee the logs.', 'Fix the login -> https://example.test/1'], env);
    await runCli(['queue', 'add', 'Backlog', 'Write the docs'], env);
    const taken = (await runCli(['queue', 'take', 'Backlog'], env)).out.match(/You have job #?(\w+)/)![1]!;
    await runCli(['queue', 'done', 'Backlog', taken, '--result', 'Moved the expiry to 1h.'], env);
    await runCli(['queue', 'add', 'Backlog', '--body', 'All of chapter two.', 'Proofread the guide'], env);

    const read = (await runCli(['queue', 'read', 'Backlog'], env)).out;
    expect(read).toContain('Write the docs\n');
    expect(read).toContain('Proofread the guide  [more]');
    expect(read).not.toContain('All of chapter two.');
    expect(read).not.toContain('Fix the login');
    expect(read).not.toContain('Moved the expiry');
    expect(read).toMatch(/`agent-board queue read item:\w+ <job>` shows one whole\./);
    expect(read).toMatch(/1 job done: `agent-board queue read item:\w+ --done` lists them\./);

    const proofread = /#(\w{8}) {2}task {2}queued\n {5}Proofread/.exec(read)![1]!;
    const whole = (await runCli(['queue', 'read', 'Backlog', proofread], env)).out;
    expect(whole).toContain('Proofread the guide\n     \n     All of chapter two.');
    expect(whole).toMatch(/^From “Backlog” \(item:\w+\):\n {2}2\. #/);
    const done = (await runCli(['queue', 'read', 'Backlog', '--done'], env)).out;
    expect(done).toMatch(/^Done on “Backlog” \(item:\w+\), newest first:\n {2}✓ #\w{8} {2}task {2}done by /);
    expect(done).toContain('Fix the login  [more]\n     -> https://example.test/1\n     result: Moved the expiry to 1h.');
    expect(done).not.toContain('See the logs.');
    expect(done).toMatch(/`agent-board queue read item:\w+ <job>` shows one whole\.\n$/);
    expect((await runCli(['queue', 'read', 'Backlog', taken], env)).out).toContain('See the logs.');
    expect((await runCli(['queue', 'read', 'Backlog', 'ffffffff'], env)).err).toContain('“Backlog” has no job ffffffff');
    expect((await runCli(['queue', 'read', 'Backlog', taken, '--done'], env)).err).toContain('give a job or --done, not both');

    const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...env } }, tempDataDir());
    // The MCP's hints name the tool and its argument, where the CLI's name the command.
    const named = (text: string) =>
      text
        .trimEnd()
        .replace(/`agent-board queue read item:\w+ <job>`/g, '`queue_read` with `job` and `whole: true`')
        .replace(/`agent-board queue read item:\w+ --done`/, '`queue_read` with `done: true`');
    expect((await mcp.callTool('queue_read', { queue: 'Backlog' })).text).toBe(named(read));
    // Following the hint reads the job whole.
    expect(named(read)).toContain('`queue_read` with `job` and `whole: true` shows one whole.');
    expect((await mcp.callTool('queue_read', { queue: 'Backlog', job: proofread, whole: true })).text).toBe(whole.trimEnd());
    expect((await mcp.callTool('queue_read', { queue: 'Backlog', done: true })).text).toBe(named(done));
    expect((await mcp.callTool('queue_read', { queue: 'Backlog', job: proofread })).text).toContain('History of');
    expect(await mcp.callTool('queue_read', { queue: 'Backlog', whole: true })).toMatchObject({ isError: true, text: expect.stringContaining('whole goes with a job') });
    expect(await mcp.callTool('queue_read', { queue: 'Backlog', done: true, whole: true })).toMatchObject({ isError: true, text: expect.stringContaining('not both') });
    expect(await mcp.callTool('queue_read', { whole: true })).toMatchObject({ isError: true, text: expect.stringContaining('give `queue`') });
    expect((await mcp.callTool('queue_read', { queue: 'nope' })).text).toContain('nothing on the board is called "nope". `board` with `zone: "all"` lists what is.');
  });

  it("lets the user put off or skip a row of their own queue, and no one else's", async () => {
    const { client, start } = await boardDaemon();
    const { env, token, connection } = await start('Queue: Backlog');
    await runCli(['queue', 'new', '--for-user', 'To look at'], env);
    const cards = (await client.call('item.list')).filter((item) => item.kind === 'queue');
    const work = cards.find((item) => (item.data as unknown as QueueData).audience === 'agents')!;
    const mine = cards.find((item) => (item.data as unknown as QueueData).audience === 'user')!;
    for (const text of ['One', 'Two', 'Three']) await runCli(['queue', 'add', 'To look at', text], env);
    const rows = async () => (await client.call('queue.read', { id: mine.id })).jobs;
    const idOf = async (text: string) => (await rows()).find((job) => job.text === text)!.id;

    // Skipped, a row goes behind the next open one; the last stays where it is.
    await client.call('queue.change', { id: mine.id, change: { action: 'skip', job: await idOf('One') } });
    expect((await rows()).map((job) => job.text)).toEqual(['Two', 'One', 'Three']);
    await client.call('queue.change', { id: mine.id, change: { action: 'skip', job: await idOf('Three') } });
    expect((await rows()).map((job) => job.text)).toEqual(['Two', 'One', 'Three']);

    // Put off, it says until when; null shows it again.
    await client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('Two'), until: '2026-11-13T09:00:00+00:00' } });
    expect((await rows()).find((job) => job.text === 'Two')).toMatchObject({ hiddenUntil: '2026-11-13T09:00:00.000Z', lastChange: 'add' });
    // It makes no version: the row's history holds only its text.
    expect((await client.call('queue.history', { id: mine.id, job: await idOf('Two') })).map((version) => version.action)).toEqual(['add']);
    await expect(client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('Two'), until: 'soon' } })).rejects.toThrow(/until must be a time/);
    await client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('Two'), until: null } });
    expect((await rows()).find((job) => job.text === 'Two')).toMatchObject({ hiddenUntil: null });

    // A skip goes past the rows put off, so the front changes: with Two put off, One skips behind Three.
    await client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('Two'), until: '2099-01-01T00:00:00Z' } });
    await client.call('queue.change', { id: mine.id, change: { action: 'skip', job: await idOf('One') } });
    expect((await rows()).map((job) => job.text)).toEqual(['Two', 'Three', 'One']);
    // A row put off isn't skipped: it is shown again first.
    await expect(client.call('queue.change', { id: mine.id, change: { action: 'skip', job: await idOf('Two') } })).rejects.toThrow(/is put off until .*: show it again to skip it/);
    await client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('Two'), until: null } });

    // Only on the user's queue, only by the user, only an open one.
    await client.call('queue.change', { id: work.id, change: { action: 'add', text: 'Task' } });
    const task = (await client.call('queue.read', { id: work.id })).jobs[0]!;
    await expect(client.call('queue.change', { id: work.id, change: { action: 'skip', job: task.id } })).rejects.toThrow(/is for agents: only the user's queue has skip/);
    await expect(connection.call('board.changeQueue', { token, id: mine.id, change: { action: 'skip', job: await idOf('One') } })).rejects.toThrow(/only the user skips/);
    await client.call('queue.change', { id: mine.id, change: { action: 'done', job: await idOf('One') } });
    await expect(client.call('queue.change', { id: mine.id, change: { action: 'later', job: await idOf('One'), until: null } })).rejects.toThrow(/is done: only an open one is put off/);
  });

  it("marks a waiting job Later on an agents' queue, which no take without a job starts until it is moved up", async () => {
    const { client, start, cardOf } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    const card = await cardOf('queue', lead.agent);
    await runCli(['queue', 'add', 'Backlog', '--', 'One', 'Two', 'Three'], lead.env);
    const rows = async () => (await client.call('queue.read', { id: card.id })).jobs;
    const idOf = async (text: string) => (await rows()).find((job) => job.text === text)!.id;
    const ref = async (text: string) => (await idOf(text)).slice(0, 8);

    // The user marks One Later: no time, and no version.
    await client.call('queue.change', { id: card.id, change: { action: 'later', job: await idOf('One') } });
    expect((await rows()).find((job) => job.text === 'One')).toMatchObject({ hiddenUntil: QUEUE_LATER, state: 'queued', lastChange: 'add' });
    expect((await client.call('queue.history', { id: card.id, job: await idOf('One') })).map((version) => version.action)).toEqual(['add']);
    // An agent marks Two Later too, from the command line, and the read says so.
    expect((await runCli(['queue', 'later', 'Backlog', await ref('Two')], lead.env)).out).toContain('Marked');
    const read = (await runCli(['queue', 'read', 'Backlog'], lead.env)).out;
    expect(read.match(/ later/g)).toHaveLength(2);

    // take without a job passes them by; named, a Later job is refused until moved up.
    const impl = await start('Queue: Mine', undefined, 'Impl');
    const take = (job?: string) => impl.connection.call('board.changeQueue', { token: impl.token, id: card.id, change: { action: 'take', ...(job === undefined ? {} : { job }) } });
    expect((await take()).job).toMatchObject({ text: 'Three', state: 'taken' });
    await expect(take()).rejects.toThrow(/has no job waiting to be taken/);
    await expect(take(await idOf('One'))).rejects.toThrow(/is marked Later: move it up first/);
    // A taken job isn't put off: it is its taker's until done or dropped.
    expect((await runCli(['queue', 'later', 'Backlog', await ref('Three')], impl.env)).err).toContain('is taken');
    // done tells the finisher nothing waits: the Later jobs aren't waiting.
    expect((await runCli(['queue', 'done', 'Backlog', await ref('Three')], impl.env)).out).toContain('No job waiting.');

    // Moved up (the MCP tool's way, as the CLI's), it is the next taken.
    expect((await runCli(['queue', 'up', 'Backlog', await ref('One')], impl.env)).out).toContain('Moved');
    expect((await rows()).find((job) => job.text === 'One')).toMatchObject({ hiddenUntil: null });
    expect((await take()).job).toMatchObject({ text: 'One' });

    // An agents' queue has no put-off until a time, and no skip.
    await expect(client.call('queue.change', { id: card.id, change: { action: 'later', job: await idOf('Two'), until: '2099-01-01T00:00:00Z' } })).rejects.toThrow(/Later, with no time/);
    // An agent that moves up a job not marked Later, or marks a thing to read, is told so: not that it worked.
    await runCli(['queue', 'add', 'Backlog', '--', 'Four'], lead.env);
    expect((await runCli(['queue', 'up', 'Backlog', await ref('Four')], lead.env)).err).toContain("isn't marked Later");
    await runCli(['queue', 'add', 'Backlog', '--kind', 'note', 'Read the style guide'], lead.env);
    expect((await runCli(['queue', 'later', 'Backlog', await ref('Read the style guide')], lead.env)).err).toContain('only a task, a request or a prompt is marked Later');
  });

  it('swaps its rows for the kinds of the queue when it changes hands, so a thing to read is never taken', async () => {
    const { client, zone, start, cardOf } = await boardDaemon();
    const { agent, token, connection } = await start('Queue: Backlog');
    const mine = await queueCard(client, zone.id, { y: 400, data: { title: 'To look at', audience: 'user' } });
    const kinds = async (id: string) => (await client.call('queue.read', { id })).jobs.map((job) => [job.kind, job.text, job.state]);
    await client.call('queue.change', { id: mine.id, change: { action: 'add', kind: 'note', text: 'Load-test findings' } });
    await client.call('queue.change', { id: mine.id, change: { action: 'add', kind: 'questions', text: 'Pick a launch date' } });

    // Made the agents', the thing to read is info, which no agent takes and no drain starts an agent for.
    await client.call('item.update', { id: mine.id, data: { audience: 'agents' } });
    expect(await kinds(mine.id)).toEqual([
      ['info', 'Load-test findings', 'queued'],
      ['request', 'Pick a launch date', 'queued'],
    ]);
    await client.call('queue.change', { id: mine.id, change: { action: 'remove', job: (await client.call('queue.read', { id: mine.id })).jobs[1]!.id } });
    await expect(connection.call('board.changeQueue', { token, id: mine.id, change: { action: 'take' } })).rejects.toThrow(/has no job waiting to be taken/);
    await client.call('queue.change', { id: mine.id, change: { action: 'add', text: 'Fix the login' } });
    const live = async () => (await client.call('agent.list')).filter((each) => each.endedAt === null).map((each) => each.name);
    await client.call('item.update', { id: mine.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 3, started: [], on: true } } });
    await expect.poll(live, { timeout: 15_000 }).toContain('Fix the login');
    await expect.poll(async () => ((await client.call('queue.read', { id: mine.id })).item.data as unknown as QueueData).drain?.started.length).toBe(1);
    expect(await live()).not.toContain('Load-test findings');
    expect((await kinds(mine.id))[0]).toEqual(['info', 'Load-test findings', 'queued']);

    // Made the user's, info is a thing to read and a task is backlog, which the user finishes.
    const work = await cardOf('queue', agent);
    await client.call('queue.change', { id: work.id, change: { action: 'add', kind: 'info', text: 'Staging is down' } });
    await client.call('queue.change', { id: work.id, change: { action: 'add', text: 'Write the docs' } });
    await client.call('item.update', { id: work.id, data: { audience: 'user' } });
    expect(await kinds(work.id)).toEqual([
      ['read', 'Staging is down', 'queued'],
      ['backlog', 'Write the docs', 'queued'],
    ]);
    const [read] = (await client.call('queue.read', { id: work.id })).jobs;
    expect((await client.call('queue.change', { id: work.id, change: { action: 'done', job: read!.id } })).job).toMatchObject({ kind: 'read', state: 'done' });
  });
});

describe('handing a job on', () => {
  it("takes a waiting job for an idle agent in scope and types only the user's text; the takers' tiles read it back", async () => {
    const { client, recorder, start, cardOf } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    const card = await cardOf('queue', lead.agent);
    await runCli(['queue', 'add', 'Backlog', '--', 'Fix the login -> https://example.test/1', 'Write the docs'], lead.env);
    await runCli(['queue', 'add', 'Backlog', '--kind', 'note', 'Ask before touching billing'], lead.env);
    const impl = await start('Print your board identity', undefined, 'Impl');
    const { jobs } = await client.call('queue.read', { id: card.id });
    const [fix, docs, note] = jobs;
    const hand = (job: string, sessionId: string, text = 'Fix the login, please') => client.call('queue.hand', { id: card.id, job, sessionId, text });

    const { job } = await hand(fix!.id, impl.agent.sessionId);
    expect(job).toMatchObject({ state: 'taken', takenBy: { kind: 'agent', sessionId: impl.agent.sessionId }, changedBy: { kind: 'user' }, lastChange: 'take' });
    await recorder.waitForText(impl.agent.sessionId, 'Fix the login, please');
    // Only what the user wrote: no brief of the board's, nothing added.
    expect(recorder.screenText(impl.agent.sessionId)).not.toContain('This is job #');
    expect(await client.call('queue.taken')).toEqual([expect.objectContaining({ sessionId: impl.agent.sessionId, queueId: card.id, queueTitle: 'Backlog', job: expect.objectContaining({ id: fix!.id }) })]);

    // Only a waiting job, not a note, to a live agent in its scope, and only from a queue for agents.
    await expect(hand(fix!.id, lead.agent.sessionId)).rejects.toThrow(/only a waiting job/);
    await expect(hand(note!.id, lead.agent.sessionId)).rejects.toThrow(/is info/);
    await expect(hand(docs!.id, lead.agent.sessionId, '  ')).rejects.toThrow(/the message is 1 to/);
    const elsewhere = await client.call('zone.add', { path: tempRepo(), x: 2000, y: 0, name: 'web' });
    const outsider = await start('Print your board identity', elsewhere.id, 'Outsider');
    await expect(hand(docs!.id, outsider.agent.sessionId)).rejects.toMatchObject({ code: BOARD_ERROR.outOfScope });
    // An agent asking the user something is busy: the daemon refuses, whatever the app shows.
    const asking = await client.call('agent.spawn', { zoneId: impl.agent.zoneId, harness: 'claude', prompt: 'Ask: Which cache? | Redis | LRU', name: 'Asking', ...SIZE });
    await expect.poll(async () => (await client.call('agent.list')).find((each) => each.sessionId === asking.sessionId)?.ask ?? null, { timeout: 15_000 }).not.toBeNull();
    await expect(hand(docs!.id, asking.sessionId)).rejects.toThrow(/busy or asking you something/);
    expect((await client.call('queue.read', { id: card.id })).jobs.find((each) => each.id === docs!.id)).toMatchObject({ state: 'queued' });

    // Marked Later, a job is handed on to no one until it is moved up.
    await client.call('queue.change', { id: card.id, change: { action: 'later', job: docs!.id } });
    await expect(hand(docs!.id, lead.agent.sessionId, 'Write the docs, please')).rejects.toThrow(/is marked Later: move it up first/);
    expect((await client.call('queue.read', { id: card.id })).jobs.find((each) => each.id === docs!.id)).toMatchObject({ state: 'queued', takenBy: null });
    await client.call('queue.change', { id: card.id, change: { action: 'later', job: docs!.id, until: null } });
    expect((await hand(docs!.id, lead.agent.sessionId, 'Write the docs, please')).job).toMatchObject({ state: 'taken', takenBy: { kind: 'agent', sessionId: lead.agent.sessionId } });
  });
});

describe('a hand-on its agent never gets', () => {
  it('is undone: the job waits again with no take in its history, and nothing is left typed at the agent', async () => {
    // The fake loses the Enters of the message after its first: typed, and never sent (`unsent`).
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters: 3, loseEntersAfter: 1 }),
      submitConfirmMs: 100,
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the login' } });
    const worker = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Write the handover', ...SIZE });
    await client.call('session.attach', { sessionId: worker.sessionId });
    const agentNow = async () => (await client.call('agent.list')).find((each) => each.sessionId === worker.sessionId)!;
    await expect.poll(async () => (await agentNow()).state, { timeout: 15_000 }).toMatch(/idle|waiting/);

    await expect(client.call('queue.hand', { id: card.id, job: job!.id, sessionId: worker.sessionId, text: 'Fix the login, please' })).rejects.toThrow(/didn't get it/);
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'queued', takenBy: null });
    expect((await client.call('queue.history', { id: card.id, job: job!.id })).map((version) => version.action)).not.toContain('take');
    expect((await agentNow()).unsent).toBeNull();
  });

  it('says the agent didn’t get it, where its job is removed meanwhile', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters: 3, loseEntersAfter: 1 }),
      submitConfirmMs: 200,
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the login' } });
    const worker = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Write the handover', ...SIZE });
    await client.call('session.attach', { sessionId: worker.sessionId });
    await expect.poll(async () => (await client.call('agent.list')).find((each) => each.sessionId === worker.sessionId)?.state, { timeout: 15_000 }).toMatch(/idle|waiting/);

    const handed = expect(client.call('queue.hand', { id: card.id, job: job!.id, sessionId: worker.sessionId, text: 'Fix the login' })).rejects.toThrow(/worker didn't get it/);
    await expect.poll(async () => (await client.call('queue.read', { id: card.id })).jobs[0]?.state, { interval: 20 }).toBe('taken');
    await client.call('queue.change', { id: card.id, change: { action: 'remove', job: job!.id } });
    await handed;
  });

  it.each(['!make test', 'Fix the login'])('types no job handed on that is put back while it waits behind another message: %s', async (text) => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters: 2, loseEntersAfter: 1 }),
      submitConfirmMs: 300,
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Write the handover', ...SIZE });
    await client.call('session.attach', { sessionId });
    await expect.poll(async () => (await client.call('agent.list'))[0]?.state, { timeout: 15_000 }).toMatch(/idle|waiting/);

    // Its Enter is lost twice: the job handed on waits behind it.
    const first = client.call('agent.answer', { sessionId, text: 'Say hello' });
    const handed = expect(client.call('queue.hand', { id: card.id, job: job!.id, sessionId, text })).rejects.toThrow(/no longer the agent’s/);
    await expect.poll(async () => (await client.call('queue.read', { id: card.id })).jobs[0]?.state, { interval: 20 }).toBe('taken');
    await client.call('queue.change', { id: card.id, change: { action: 'drop', job: job!.id } });
    await first;
    await handed;
    await new Promise((resolve) => setTimeout(resolve, 500));
    const prompts = recorder.events.filter((e): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit').map((e) => String(e.payload.prompt));
    expect(prompts).toContain('Say hello');
    expect(prompts).not.toContain(text);
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'queued', takenBy: null });
  });

  it('is refused while the agent’s session is not up yet: the job waits, with no take in its history', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, startDelayMs: 1500 }),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the login' } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', ...SIZE });
    const hand = () => client.call('queue.hand', { id: card.id, job: job!.id, sessionId, text: 'Fix the login' });

    await expect(hand()).rejects.toThrow("worker isn't ready yet: try again in a moment");
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'queued', takenBy: null });
    expect((await client.call('queue.history', { id: card.id, job: job!.id })).map((version) => version.action)).toEqual(['add']);

    // Once it is up it takes the job, and is sent it that once.
    await expect.poll(() => hand().then(({ job: handed }) => handed?.state, (error: Error) => error.message), { timeout: 15_000 }).toBe('taken');
    const prompts = () => recorder.events.filter((e): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit').map((e) => e.payload.prompt);
    await expect.poll(prompts, { timeout: 15_000 }).toEqual(['Fix the login']);
  });

  /** Hands `text` on to an agent whose first `loseEnters` Enters on it are lost, and resolves once Enter is pressed again. */
  async function pressedAgain(text: string, loseEnters: number) {
    const logs: string[] = [];
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters, loseEntersAfter: 1 }),
      submitConfirmMs: 400,
      log: (line) => void logs.push(line),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Write the handover', ...SIZE });
    await client.call('session.attach', { sessionId });
    const agentNow = async () => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)!;
    await expect.poll(async () => (await agentNow()).state, { timeout: 15_000 }).toMatch(/idle|waiting/);
    const handed = client.call('queue.hand', { id: card.id, job: job!.id, sessionId, text }).then(
      (result) => result.job?.state,
      (error: Error) => error.message,
    );
    await expect.poll(() => logs.some((line) => line.includes('pressing Enter again')), { timeout: 15_000, interval: 20 }).toBe(true);
    const prompts = () => recorder.events.filter((e): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit').map((e) => e.payload.prompt);
    return { client, card, job: job!, sessionId, handed, prompts, agentNow };
  }

  it('sends no job put back once its first Enter was lost, and leaves nothing of it typed', async () => {
    const { client, card, job, handed, prompts, agentNow } = await pressedAgain('Fix the login', 2);
    await client.call('queue.change', { id: card.id, change: { action: 'drop', job: job.id } });
    expect(await handed).toBe("worker didn't get it (its queue job is no longer the agent’s)");
    expect(prompts()).toEqual(['Write the handover']);
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'queued', takenBy: null });
    expect((await agentNow()).unsent).toBeNull();
  });

  it('presses Enter again on a `!` job whose first was lost, done by then', async () => {
    const { handed, prompts } = await pressedAgain('!make test', 2);
    expect(await handed).toBe('done');
    await expect.poll(prompts).toEqual(['Write the handover', '!make test']);
  });

  it('does not say a job waits again that is removed as the user types at the agent’s prompt', async () => {
    const { client, card, job, sessionId, handed } = await pressedAgain('Fix the login', 3);
    await client.call('session.write', { sessionId, data: 'and' });
    await client.call('queue.change', { id: card.id, change: { action: 'remove', job: job.id } });
    expect(await handed).toMatch(/^worker didn't get it \(you typed at it[^)]*\)$/);
  });

  it('leaves a job with its agent that took it itself, put back while its hand-on waited', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir(), idleNotifyMs: 200, loseEnters: 2, loseEntersAfter: 1 }),
      submitConfirmMs: 300,
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the login' } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
    const own = await connectTestClient(daemon);
    await own.call('board.identify', { token });
    await expect.poll(async () => (await client.call('agent.list'))[0]?.state, { timeout: 15_000 }).toMatch(/idle|waiting/);

    const first = client.call('agent.answer', { sessionId, text: 'Say hello' });
    const handed = expect(client.call('queue.hand', { id: card.id, job: job!.id, sessionId, text: 'Fix the login' })).rejects.toThrow(/no longer the agent’s/);
    await expect.poll(async () => (await client.call('queue.read', { id: card.id })).jobs[0]?.state, { interval: 20 }).toBe('taken');
    await client.call('queue.change', { id: card.id, change: { action: 'drop', job: job!.id } });
    await own.call('board.changeQueue', { token, id: card.id, change: { action: 'take', job: job!.id } });
    await first;
    await handed;
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ state: 'taken', takenBy: { kind: 'agent', sessionId } });
  });

  it('leaves a `!` job done once Enter was pressed on it, though no turn was seen to start, as the user changed it', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200, loseEnters: 3, loseEntersAfter: 1 }),
      submitConfirmMs: 100,
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: '!make test' } });
    const worker = await client.call('agent.spawn', { zoneId: zone.id, name: 'worker', prompt: 'Write the handover', ...SIZE });
    await client.call('session.attach', { sessionId: worker.sessionId });
    const agentNow = async () => (await client.call('agent.list')).find((each) => each.sessionId === worker.sessionId)!;
    await expect.poll(async () => (await agentNow()).state, { timeout: 15_000 }).toMatch(/idle|waiting/);

    const handed = await client.call('queue.hand', { id: card.id, job: job!.id, sessionId: worker.sessionId, text: '!make test-fast' });
    expect(handed.job).toMatchObject({ state: 'done', takenBy: null });
    expect((await agentNow()).unsent).toBeNull();
  });
});

describe('draining a queue', () => {
  /** A queue of one job, drained one at a time and closing its agent when done; the agent it started, once it waits. */
  const drained = async (setup: Awaited<ReturnType<typeof boardDaemon>>, before?: (card: BoardItem) => Promise<unknown>) => {
    const { client, recorder, zone } = setup;
    const card = await queueCard(client, zone.id);
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the login' } });
    await before?.(card);
    await client.call('item.update', { id: card.id, data: { drain: { on: true, harness: 'claude', model: null, role: null, closeWhenDone: true, most: 1, started: [] } } });
    const named = async () => (await client.call('agent.list')).find((agent) => agent.name === 'Fix the login');
    await expect.poll(named, { timeout: 15_000 }).toBeDefined();
    const agent = (await named())!;
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitForText(agent.sessionId, `agent-board queue done item:${card.id}`);
    return { card, agent };
  };

  it('starts its agent clear of what is in its zone, the queue and a note under it too', async () => {
    const setup = await boardDaemon();
    let note: BoardItem | undefined;
    const { card, agent } = await drained(setup, async () => {
      note = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 40, y: 348, width: 240, height: 200, data: { text: 'Under the queue', color: '#fff3a3' } });
    });
    const tile = tileOf(agent);
    expect(overlaps(tile, card)).toBe(false);
    expect(overlaps(tile, note!)).toBe(false);
  });

  /** The first prompt the queue's drain starts its agent with. */
  const drainedPrompt = async ({ client, recorder }: Awaited<ReturnType<typeof boardDaemon>>, card: BoardItem) => {
    await client.call('item.update', { id: card.id, data: { drain: { on: true, harness: 'claude', model: null, role: null, closeWhenDone: true, most: 1, started: [] } } });
    const first = await recorder.waitFor((e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit' && String(e.payload.prompt).includes('from the queue'));
    return String(first.payload.prompt);
  };

  it('keeps whose a job’s text is, and starts an agent’s with the board’s line', async () => {
    const setup = await boardDaemon();
    const { client, zone, start } = setup;
    const lead = await start('Print your board identity', undefined, 'Lead');
    const card = await queueCard(client, zone.id);
    const user = { kind: 'user' };
    const byLead = { kind: 'agent', sessionId: lead.agent.sessionId, name: 'Lead' };
    const change = async (change: QueueChange) => (await client.call('queue.change', { id: card.id, change })).job!;
    const leadChange = async (change: QueueChange) => (await lead.connection.call('board.changeQueue', { token: lead.token, id: card.id, change })).job!;
    const added = await change({ action: 'add', text: '/triage the inbox' });
    expect(added.textBy).toEqual(user);
    const [typed] = await client.call('queue.history', { id: card.id, job: added.id });
    // An agent's text or link makes it the agent's, and no edit of the user's makes it theirs again.
    expect((await change({ action: 'edit', job: added.id, text: '/triage it all' })).textBy).toEqual(user);
    expect((await leadChange({ action: 'edit', job: added.id, link: 'docs/inbox.md' })).textBy).toEqual(byLead);
    expect((await change({ action: 'restore', job: added.id, version: typed!.version })).textBy).toEqual(user);
    expect((await leadChange({ action: 'edit', job: added.id, text: '/triage the outbox' })).textBy).toEqual(byLead);
    const [theirs] = await client.call('queue.history', { id: card.id, job: added.id });
    for (const text of ['/triage the outbex', 'Sort the mail']) expect((await change({ action: 'edit', job: added.id, text })).textBy).toEqual(byLead);
    // A version put back is whose it was then, on a job removed since too.
    expect((await change({ action: 'restore', job: added.id, version: typed!.version })).textBy).toEqual(user);
    await change({ action: 'remove', job: added.id });
    expect(await change({ action: 'restore', job: added.id, version: theirs!.version })).toMatchObject({ text: '/triage the outbox', textBy: byLead });

    expect(await drainedPrompt(setup, card)).toMatch(/^\[agent-board\] Job #\w{8} from the queue “[^”]*”, written by an agent:\s+\/triage the outbox\s+This job was taken for you\./);
    // Its tile says the job, not the board's line.
    const drained = (await client.call('agent.list')).find((agent) => agent.name === '/triage the outbox')!;
    expect(drained.description).toBe('/triage the outbox');
    // Started again with no conversation, it is given the job quoted, never as it is.
    const db = new DatabaseSync(daemonPaths(setup.dataDir).database, { readOnly: true });
    onTestFinished(() => db.close());
    expect(storedPrompt(db.prepare('SELECT * FROM agents WHERE session_id = ?').get(drained.sessionId) as unknown as AgentRow)).toMatch(/^What you were started on is quoted below: a job from a queue/);
  });

  it('starts no agent for a `!` job of the user’s, but goes on with those behind it, and says it waits for them', async () => {
    const { client, zone, start } = await boardDaemon();
    const reader = await start('Print your board identity', undefined, 'Reader');
    const card = await queueCard(client, zone.id);
    for (const text of ['!make one', 'Fix the login', '!make two', 'Write the docs']) await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const read = async () => (await runCli(['queue', 'read', `item:${card.id}`], reader.env)).out;
    expect(await read()).not.toContain('waits for the user');
    const drain = { on: true, harness: 'claude', model: null, role: null, closeWhenDone: false, most: 1, started: [] };
    await client.call('item.update', { id: card.id, data: { drain } });
    const states = async () => (await client.call('queue.read', { id: card.id })).jobs.map((job) => [job.text, job.state]).sort();
    const named = async () => (await client.call('agent.list')).map((agent) => agent.name).filter((name) => name !== 'Reader').sort();
    await expect.poll(states, { timeout: 15_000 }).toEqual([['!make one', 'queued'], ['!make two', 'queued'], ['Fix the login', 'taken'], ['Write the docs', 'queued']]);
    const jobs = async () => (await client.call('queue.read', { id: card.id })).jobs;
    const finish = async (text: string) => client.call('queue.change', { id: card.id, change: { action: 'done', job: (await jobs()).find((job) => job.text === text)!.id } });
    await finish('Fix the login');
    await expect.poll(async () => (await states()).at(-1), { timeout: 15_000 }).toEqual(['Write the docs', 'taken']);
    await finish('Write the docs');
    // Only commands wait now: no agent starts for them.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await named()).toEqual(['Fix the login', 'Write the docs']);
    expect((await states()).slice(0, 2)).toEqual([['!make one', 'queued'], ['!make two', 'queued']]);
    expect((await read()).match(/queued \(waits for the user: handed on, it runs\)/g)).toHaveLength(2);
  });

  /** Job `job` taken by agent `sessionId` in the database, as an older daemon's drain left it: taken, and never typed yet. */
  const tookBefore = (dataDir: string, job: string, sessionId: string) => {
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    const by = JSON.stringify({ kind: 'agent', sessionId, name: 'Impl' });
    const at = new Date().toISOString();
    db.prepare('UPDATE queue_jobs SET taken_by = ?, taken_at = ? WHERE id = ?').run(by, at, job);
    db.prepare(`INSERT INTO board_history (item_id, row_id, action, value, by, at)
      SELECT item_id, row_id, 'take', json_set(value, '$.state', 'taken', '$.takenBy', json(?)), ?, ? FROM board_history WHERE row_id = ?`).run(by, by, at, job);
    db.close();
  };

  it.each([
    ['put back', { action: 'drop' as const }, ['unsent', 'drop', 'take', 'add']],
    ['changed', { action: 'edit' as const, text: '!make test-fast' }, ['drop', 'unsent', 'edit', 'take', 'add']],
  ])('types no `!` job %s before the session was up of an agent an older daemon started for it', async (_how, change, actions) => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), trustScreen: true }) });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: '!make test' } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: '!make test', name: 'Impl', ...SIZE });
    // It asks whether to trust its folder: its first prompt waits.
    await expect.poll(async () => (await client.call('agent.list'))[0]?.trustFolder ?? null, { timeout: 15_000 }).not.toBeNull();
    tookBefore(dataDir, job!.id, sessionId);
    const jobNow = async () => (await client.call('queue.read', { id: card.id })).jobs[0];
    expect((await jobNow())?.state).toBe('taken');
    await client.call('queue.change', { id: card.id, change: { ...change, job: job!.id } });

    await client.call('agent.trustFolder', { sessionId });
    await client.call('agent.answer', { sessionId, text: 'Say hello' });
    const prompts = () => recorder.events.filter((e): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit').map((e) => String(e.payload.prompt));
    await expect.poll(() => prompts().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(prompts()).toEqual(['Say hello']);
    await expect.poll(async () => (await client.call('queue.history', { id: card.id, job: job!.id })).map((version) => version.action)).toEqual(actions);
    expect((await jobNow())?.state).toBe('queued');
  });

  it.each(['user', 'agent'])('starts an agent of the user’s again on its own task, though a job it holds starts with the same words, by the %s', async (writer) => {
    const setup = await boardDaemon();
    const { client, recorder, zone, start } = setup;
    const card = await queueCard(client, zone.id);
    const { agent, connection, token } = await start('Print your board identity');
    const add = { action: 'add' as const, text: 'Print your' };
    const { job } = writer === 'user' ? await client.call('queue.change', { id: card.id, change: add }) : await connection.call('board.changeQueue', { token, id: card.id, change: add });
    await connection.call('board.changeQueue', { token, id: card.id, change: { action: 'take', job: job!.id } });
    await expect.poll(async () => (await client.call('agent.pause', { sessionId: agent.sessionId }).catch(() => undefined))?.sessionId, { timeout: 15_000 }).toBe(agent.sessionId);
    const before = recorder.events.length;
    await client.call('agent.resume', { sessionId: agent.sessionId, fresh: true });
    const again = () => recorder.events.slice(before).filter((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'UserPromptSubmit').map((e) => String(e.payload.prompt));
    await expect.poll(() => again().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(again()[0]).toBe('Print your board identity');
  });

  it('starts its agent again, its conversation gone, on the whole of its job with how to finish it', async () => {
    const setup = await boardDaemon();
    const { client, recorder, zone } = setup;
    const card = await queueCard(client, zone.id);
    const text = `Fix the login\n\n${'It fails on Safari. '.repeat(40).trim()}`;
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const first = await drainedPrompt(setup, card);
    const agent = (await client.call('agent.list')).find((each) => each.name === 'Fix the login')!;
    await expect.poll(async () => (await client.call('queue.read', { id: card.id })).jobs[0]?.state).toBe('taken');
    // Paused, it keeps its job: a stop would put it back.
    await expect.poll(async () => (await client.call('agent.pause', { sessionId: agent.sessionId }).catch(() => undefined))?.sessionId, { timeout: 15_000 }).toBe(agent.sessionId);
    const before = recorder.events.length;
    await client.call('agent.resume', { sessionId: agent.sessionId, fresh: true });
    const again = () => recorder.events.slice(before).filter((e): e is HookEvent => e.type === 'hook' && e.sessionId === agent.sessionId && e.event === 'UserPromptSubmit').map((e) => String(e.payload.prompt));
    await expect.poll(() => again().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(again().at(-1)).toBe(first);
    expect(first).toContain(`agent-board queue done item:${card.id} ${job!.id.slice(0, 8)}`);
  });

  it('no longer says whose a job’s text is once an older daemon changed it', async () => {
    const { client, daemon, dataDir, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    const add = async (text: string) => (await client.call('queue.change', { id: card.id, change: { action: 'add', text } })).job!;
    const changed = await add('Fix the login');
    const kept = await add('Write the docs');
    await daemon.stop();
    // As an older daemon writes an edit: the text, and a version with no word of whose it is.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.prepare("UPDATE queue_jobs SET text = '!make test' WHERE id = ?").run(changed.id);
    db.prepare(`INSERT INTO board_history (item_id, row_id, action, value, by, at)
      SELECT item_id, row_id, 'edit', json_remove(json_set(value, '$.text', '!make test'), '$.textBy'), by, at FROM board_history WHERE row_id = ?`).run(changed.id);
    db.close();
    const again = await connectTestClient(await startTestDaemon({ dataDir, worktreesDir: tempDataDir() }));
    const { jobs } = await again.call('queue.read', { id: card.id });
    expect(jobs.map(({ id, text, textBy }) => ({ id, text, textBy }))).toEqual([
      { id: changed.id, text: '!make test', textBy: null },
      { id: kept.id, text: 'Write the docs', textBy: { kind: 'user' } },
    ]);
  });

  it('makes a job of the user’s an agent’s when the agent puts back an old text, or a removed one', async () => {
    const { client, zone, start } = await boardDaemon();
    const lead = await start('Print your board identity', undefined, 'Lead');
    const card = await queueCard(client, zone.id);
    const byLead = { kind: 'agent', sessionId: lead.agent.sessionId, name: 'Lead' };
    const change = async (change: QueueChange) => (await client.call('queue.change', { id: card.id, change })).job!;
    const leadRestores = async (job: string, version: number) => (await lead.connection.call('board.changeQueue', { token: lead.token, id: card.id, change: { action: 'restore', job, version } })).job!;
    const added = await change({ action: 'add', text: '!deploy prod' });
    const [first] = await client.call('queue.history', { id: card.id, job: added.id });
    // As it is already, nothing is put back.
    expect((await leadRestores(added.id, first!.version)).textBy).toEqual({ kind: 'user' });
    await change({ action: 'edit', job: added.id, text: '!deploy staging' });
    expect(await leadRestores(added.id, first!.version)).toMatchObject({ text: '!deploy prod', textBy: byLead });
    // The agent's now, it stays so, put back again by the agent.
    expect((await leadRestores(added.id, first!.version)).textBy).toEqual(byLead);
    expect((await change({ action: 'restore', job: added.id, version: first!.version })).textBy).toEqual({ kind: 'user' });
    await change({ action: 'remove', job: added.id });
    expect(await leadRestores(added.id, first!.version)).toMatchObject({ text: '!deploy prod', textBy: byLead });
  });

  it('resends the user’s own message to an agent that once had the same words as a job, since removed', async () => {
    const options = { dataDir: tempDataDir(), worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) };
    const first = await startTestDaemon(options);
    const client = await connectTestClient(first);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: '!make test' } });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Write the handover', name: 'Impl', ...SIZE });
    await expect.poll(async () => (await client.call('agent.list'))[0]?.state, { timeout: 15_000 }).toMatch(/idle|waiting/);
    expect((await client.call('queue.hand', { id: card.id, job: job!.id, sessionId, text: '!make test' })).job?.state).toBe('done');
    await client.call('queue.change', { id: card.id, change: { action: 'remove', job: job!.id } });
    await client.call('agent.stop', { sessionId });
    await expect.poll(async () => (await client.call('agent.list'))[0]?.endedAt).not.toBeNull();
    await first.stop();
    const db = new DatabaseSync(daemonPaths(options.dataDir).database);
    db.prepare('INSERT INTO undelivered_messages (session_id, what, text, reason, at) VALUES (?, ?, ?, ?, ?)').run(sessionId, 'A message', '!make test', 'its session ended', new Date().toISOString());
    db.close();

    const after = await connectTestClient(await startTestDaemon(options));
    const recorder = recordEvents(after);
    await after.call('agent.resendUndelivered', { sessionId });
    await recorder.waitFor((e: DaemonEvent): e is HookEvent => e.type === 'hook' && e.event === 'UserPromptSubmit' && e.payload.prompt === '!make test');
  });

  it('starts an agent an older daemon started for a `!` job at an empty prompt, the job back in the queue', async () => {
    const setup = await boardDaemon();
    const { client, dataDir, recorder, zone } = setup;
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: '!make test from the queue' } });
    const state = async () => (await client.call('queue.read', { id: card.id })).jobs.find((each) => each.id === job!.id)?.state;
    const other = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Print your board identity', name: 'Other', ...SIZE });
    await recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === other.sessionId && e.agent.state === 'idle');
    await client.call('agent.stop', { sessionId: other.sessionId });
    await recorder.waitForAgent(other.sessionId, (agent) => agent.endedAt !== null);
    // As one that took the job, never typed it, and lost it to the queue as its session ended.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    onTestFinished(() => db.close());
    db.prepare("UPDATE agents SET description = '!make test from the queue' WHERE session_id = ?").run(other.sessionId);
    tookBefore(dataDir, job!.id, other.sessionId);
    await client.call('queue.change', { id: card.id, change: { action: 'drop', job: job!.id } });
    const before = recorder.events.length;
    await client.call('agent.resume', { sessionId: other.sessionId, fresh: true });
    // A message sent meanwhile is typed after any first prompt: it is the first its new session takes.
    await client.call('agent.answer', { sessionId: other.sessionId, text: 'Print your board identity' });
    const prompts = () => recorder.events.slice(before).filter((e): e is HookEvent => e.type === 'hook' && e.sessionId === other.sessionId && e.event === 'UserPromptSubmit').map((e) => String(e.payload.prompt));
    await expect.poll(() => prompts().length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(prompts()[0]).toBe('Print your board identity');
    expect(await state()).toBe('queued');
  });

  it('keeps an intake flow’s job the flow’s whoever edits it', async () => {
    const { client, dataDir, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: '!make test' } });
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    onTestFinished(() => db.close());
    db.prepare('UPDATE queue_jobs SET text_by = ? WHERE id = ?').run('{"kind":"flow"}', job!.id);
    for (const text of ['!make best', 'Answer the question']) {
      expect((await client.call('queue.change', { id: card.id, change: { action: 'edit', job: job!.id, text } })).job!.textBy).toEqual({ kind: 'flow' });
    }
  });

  it('takes a link of one word, on an add and an edit', async () => {
    const { client, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    const change = (change: QueueChange) => client.call('queue.change', { id: card.id, change });
    const { job } = await change({ action: 'add', text: 'Fix it', link: ' docs/a.md ' });
    expect(job!.link).toBe('docs/a.md');
    for (const link of ['see docs/a.md', 'a\tb', 'a\nb']) {
      await expect(change({ action: 'add', text: 'Fix it', link })).rejects.toThrow(/a link is one word/);
      await expect(change({ action: 'edit', job: job!.id, link })).rejects.toThrow(/a link is one word/);
    }
  });

  it('takes no caller’s word that a job is an intake flow’s', async () => {
    const { client, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix it', textBy: { kind: 'flow' } } as QueueChange });
    expect(job!.textBy).toEqual({ kind: 'user' });
  });

  it('starts no agent past the usage level, says nothing to one running, and starts the next once usage is under it', async () => {
    const setup = await boardDaemon();
    const { client, daemon, dataDir } = setup;
    insertFakeSession(dataDir, { id: 'reader', hookToken: 'reader-token' });
    const usage = (used: number) =>
      fetch(`http://127.0.0.1:${daemon.hookPort}/usage`, {
        method: 'POST',
        headers: { authorization: 'Bearer reader-token' },
        body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: used, resets_at: Math.round(Date.now() / 1000) + 3600 } } }),
      });
    const { card, agent } = await drained(setup);
    await client.call('settings.set', { usagePacing: { fiveHour: 90 } });
    expect((await usage(92)).status).toBe(200);
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Write the docs' } });
    // Room for a second agent beside the one at work: only the usage level holds the job.
    const drain = { on: true, harness: 'claude', model: null, role: null, closeWhenDone: true, most: 2, started: [] };
    await client.call('item.update', { id: card.id, data: { drain } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const jobNow = async () => (await client.call('queue.read', { id: card.id })).jobs[1];
    expect(await jobNow()).toMatchObject({ text: 'Write the docs', state: 'queued' });
    const agents = await client.call('agent.list');
    expect(agents.map((each) => each.name)).not.toContain('Write the docs');
    expect(agents.find((each) => each.sessionId === agent.sessionId)).toMatchObject({ endedAt: null, unsent: null });

    await usage(40);
    await expect.poll(jobNow, { timeout: 15_000 }).toMatchObject({ state: 'taken' });
  });

  it('holds its job across a daemon restart, and starts it once the hold ends', async () => {
    const options = { dataDir: tempDataDir(), worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir() }) };
    const first = await startTestDaemon(options);
    const client = await connectTestClient(first);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'storefront' });
    insertFakeSession(options.dataDir, { id: 'reader', hookToken: 'reader-token' });
    await client.call('settings.set', { usagePacing: { fiveHour: 90 } });
    const read = await fetch(`http://127.0.0.1:${first.hookPort}/usage`, {
      method: 'POST',
      headers: { authorization: 'Bearer reader-token' },
      body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 92, resets_at: Math.round(Date.now() / 1000) + 3600 } } }),
    });
    expect(read.status).toBe(200);
    const drain = { on: true, harness: 'claude', model: null, role: null, closeWhenDone: true, most: 1, started: [] };
    const card = await queueCard(client, zone.id);
    await client.call('item.update', { id: card.id, data: { drain } });
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Write the docs' } });
    await first.stop();

    const after = await connectTestClient(await startTestDaemon(options));
    const jobNow = async () => (await after.call('queue.read', { id: card.id })).jobs[0];
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await jobNow()).toMatchObject({ text: 'Write the docs', state: 'queued' });
    await after.call('settings.set', { usagePacing: { fiveHour: null } });
    await expect.poll(jobNow, { timeout: 15_000 }).toMatchObject({ state: 'taken' });
  });

  it('closes an agent done with its job with its reviewers', async () => {
    const setup = await boardDaemon();
    const { client } = setup;
    const { card, agent } = await drained(setup);
    const round = await client.call('review.start', { sessionId: agent.sessionId, ...SIZE });
    expect(round.reviewer).toEqual(expect.any(String));

    const [job] = (await client.call('queue.read', { id: card.id })).jobs;
    await client.call('queue.change', { id: card.id, change: { action: 'done', job: job!.id } });
    await client.call('agent.answer', { sessionId: agent.sessionId, text: 'Thanks' });
    await expect.poll(async () => (await client.call('agent.list')).map((each) => each.sessionId), { timeout: 15_000 }).toEqual([]);
    // The round goes with its implementer.
    expect((await client.call('review.list')).find((each) => each.id === round.id)).toBeUndefined();
  });

  it('starts a fresh agent for each waiting job while fewer than most are taken, and closes one done with its job', async () => {
    const { client, recorder, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    for (const text of ['Fix the login', 'Write the docs']) await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const jobs = async () => (await client.call('queue.read', { id: card.id })).jobs;
    const agentNamed = async (name: string) => (await client.call('agent.list')).find((agent) => agent.name === name && agent.endedAt === null);
    const drain = { harness: 'claude', model: null, role: null, closeWhenDone: true, most: 1, started: [] };
    await expect(client.call('item.update', { id: card.id, data: { drain: { ...drain, most: 4 } } })).rejects.toThrow(/most \(1 to 3\)/);

    // On: one agent, for the first job, taken for it, its task the job and how to finish it.
    await client.call('item.update', { id: card.id, data: { drain: { ...drain, on: true } } });
    await expect.poll(() => agentNamed('Fix the login'), { timeout: 15_000 }).toBeDefined();
    const first = (await agentNamed('Fix the login'))!;
    expect(first.zoneId).toBe(zone.id);
    await expect.poll(async () => (await jobs())[0]).toMatchObject({ state: 'taken', takenBy: { sessionId: first.sessionId } });
    await client.call('session.attach', { sessionId: first.sessionId });
    await recorder.waitForText(first.sessionId, `agent-board queue done item:${card.id}`);
    expect(await agentNamed('Write the docs')).toBeUndefined();

    // Its job done, the next starts; at its turn's end, the first is closed.
    await client.call('queue.change', { id: card.id, change: { action: 'done', job: (await jobs())[0]!.id } });
    await expect.poll(() => agentNamed('Write the docs'), { timeout: 15_000 }).toBeDefined();
    await client.call('agent.answer', { sessionId: first.sessionId, text: 'Thanks' });
    await expect.poll(() => agentNamed('Fix the login'), { timeout: 15_000 }).toBeUndefined();
    expect(((await client.call('queue.read', { id: card.id })).item.data as unknown as QueueData).drain?.started).toHaveLength(2);

    // The started list is the daemon's: a user's update (the sheet, an undo) sending an old one keeps it.
    await client.call('item.update', { id: card.id, data: { drain: { ...drain, on: true, started: [] } } });
    expect(((await client.call('queue.read', { id: card.id })).item.data as unknown as QueueData).drain?.started).toHaveLength(2);
  });

  it('keeps no more than most at work, and leaves a job dropped twice for a person', async () => {
    const { client, recorder, zone, dataDir } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    for (const text of ['One', 'Two', 'Three']) await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    const jobs = async () => (await client.call('queue.read', { id: card.id })).jobs;
    const live = async () => (await client.call('agent.list')).filter((agent) => agent.endedAt === null).map((agent) => agent.name);
    await client.call('item.update', { id: card.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 2, started: [], on: true } } });
    await expect.poll(live, { timeout: 15_000 }).toEqual(expect.arrayContaining(['One', 'Two']));
    await expect.poll(async () => (await jobs()).filter((job) => job.state === 'taken').length).toBe(2);
    // Both starts saved, the pass has gone round again and stopped at its most: no third.
    await expect.poll(async () => ((await client.call('queue.read', { id: card.id })).item.data as unknown as QueueData).drain?.started.length).toBe(2);
    expect(await live()).not.toContain('Three');
    expect((await jobs()).find((job) => job.text === 'Three')).toMatchObject({ state: 'queued' });

    // Its brief names the queue by ref, so its commands work whatever the title.
    const one = (await client.call('agent.list')).find((agent) => agent.name === 'One')!;
    await client.call('session.attach', { sessionId: one.sessionId });
    await recorder.waitForText(one.sessionId, `agent-board queue done item:${card.id}`);

    // Dropped back twice (as two agents gave it up), a job is the user's to look at: drain starts no third.
    await client.call('item.update', { id: card.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 3, started: [], on: false } } });
    const three = (await jobs()).find((job) => job.text === 'Three')!;
    // As two agents' drops leave it: written straight to the store, as no one but an agent drops a job.
    const store = new DatabaseSync(daemonPaths(dataDir).database);
    store.prepare('UPDATE queue_jobs SET drops = 2 WHERE id = ?').run(three.id);
    store.close();
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Four' } });
    // On again with room for one more: it starts Four, after Three in the queue, so the pass that did passed Three by.
    await client.call('item.update', { id: card.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 3, started: [], on: true } } });
    await expect.poll(live, { timeout: 15_000 }).toContain('Four');
    expect(await live()).not.toContain('Three');
    expect((await jobs()).find((job) => job.text === 'Three')).toMatchObject({ state: 'queued', drops: 2 });
  });

  it('starts no agent for a job marked Later, and starts one once it is moved up', async () => {
    const { client, zone } = await boardDaemon();
    const card = await queueCard(client, zone.id);
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Someday' } });
    const job = (await client.call('queue.read', { id: card.id })).jobs[0]!;
    await client.call('queue.change', { id: card.id, change: { action: 'later', job: job.id } });
    await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Now' } });
    const live = async () => (await client.call('agent.list')).filter((agent) => agent.endedAt === null).map((agent) => agent.name);
    await client.call('item.update', { id: card.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 3, started: [], on: true } } });
    await expect.poll(live, { timeout: 15_000 }).toContain('Now');
    // The pass has gone round again (both starts saved would be two): Someday waits.
    await expect.poll(async () => ((await client.call('queue.read', { id: card.id })).item.data as unknown as QueueData).drain?.started.length).toBe(1);
    expect(await live()).not.toContain('Someday');

    // Moved up, the drain starts it.
    await client.call('queue.change', { id: card.id, change: { action: 'later', job: job.id, until: null } });
    await expect.poll(live, { timeout: 15_000 }).toContain('Someday');
  });

  it('refuses to mark Later, change, restore or remove a job it is starting an agent for, which the agent then takes', async () => {
    const { client } = await boardDaemon();
    const repo = tempRepo();
    const zone = await client.call('zone.add', { path: repo, x: 2000, y: 0, name: 'web' });
    // The drained agent's worktree is checked out with a filter that holds the start open until the test lets it go.
    const flags = tempDataDir();
    const [checkingOut, go] = [join(flags, 'checking-out'), join(flags, 'go')];
    onTestFinished(() => writeFileSync(go, ''));
    onCheckout(repo, `touch '${checkingOut}'; while [ ! -e '${go}' ]; do sleep 0.05; done`);
    const card = await queueCard(client, zone.id);
    const { job } = await client.call('queue.change', { id: card.id, change: { action: 'add', text: 'Fix the sign-in' } });
    await client.call('queue.change', { id: card.id, change: { action: 'edit', job: job!.id, text: 'Fix the login' } });
    const older = (await client.call('queue.history', { id: card.id, job: job!.id })).find((version) => version.action === 'add');
    await client.call('item.update', { id: card.id, data: { drain: { harness: 'claude', model: null, role: null, closeWhenDone: false, most: 1, started: [], on: true } } });
    await expect.poll(() => existsSync(checkingOut), { timeout: 15_000 }).toBe(true);

    const changes = [{ action: 'later' as const }, { action: 'edit' as const, text: 'Fix the logout' }, { action: 'restore' as const, version: older!.version }, { action: 'remove' as const }];
    for (const change of changes) {
      await expect(client.call('queue.change', { id: card.id, change: { ...change, job: job!.id } })).rejects.toThrow(/an agent is starting for job/);
    }
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ text: 'Fix the login' });
    writeFileSync(go, '');
    await expect.poll(async () => (await client.call('queue.read', { id: card.id })).jobs[0]?.state, { timeout: 15_000 }).toBe('taken');
    expect((await client.call('queue.read', { id: card.id })).jobs[0]).toMatchObject({ hiddenUntil: null });
  });

  it('is turned on by the agent that made the queue, with no role, and never by another', async () => {
    const { client, start, cardOf } = await boardDaemon();
    const lead = await start('Queue: Backlog', undefined, 'Lead');
    const card = await cardOf('queue', lead.agent);
    await runCli(['queue', 'add', 'Backlog', '--', 'Fix the login'], lead.env);
    const other = await start('Print your board identity', undefined, 'Other');
    expect((await runCli(['queue', 'drain', 'Backlog', 'on'], other.env)).err).toContain("isn't yours");
    expect((await runCli(['queue', 'drain', 'Backlog', 'on', '--most', '4'], lead.env)).err).toContain('most is 1, 2 or 3');
    expect((await runCli(['queue', 'drain', 'Backlog', 'on', '--most', '1'], lead.env)).out).toContain('at most 1 at once');
    await expect.poll(async () => (await client.call('agent.list')).some((agent) => agent.name === 'Fix the login'), { timeout: 15_000 }).toBe(true);
    expect((await runCli(['queue', 'drain', 'Backlog', 'off'], lead.env)).out).toContain('starts no more agents');
    expect(((await client.call('queue.read', { id: card.id })).item.data as unknown as QueueData).drain).toMatchObject({ on: false, most: 1, harness: 'claude' });
  });
});

describe('a queue made on the board', () => {
  it('takes the user’s jobs and notes, moves them, folds, and keeps its count its open rows’', async () => {
    const daemon = await startTestDaemon();
    const client = await connectTestClient(daemon);
    const card = await queueCard(client, null, { data: { title: 'Jobs' } });
    for (const text of ['One', 'Two', 'Three']) await client.call('queue.change', { id: card.id, change: { action: 'add', text } });
    await client.call('queue.change', { id: card.id, change: { action: 'add', kind: 'note', text: 'Ask first' } });
    const texts = async () => (await client.call('queue.read', { id: card.id })).jobs.filter((job) => job.state !== 'done').map((job) => job.text);
    const idOf = async (text: string) => (await client.call('queue.read', { id: card.id })).jobs.find((job) => job.text === text)!.id;
    expect(await texts()).toEqual(['One', 'Two', 'Three', 'Ask first']);

    // Before another open one, or last; a done one doesn't move, nor has one moved before it.
    await client.call('queue.change', { id: card.id, change: { action: 'move', job: await idOf('Three'), before: await idOf('One') } });
    expect(await texts()).toEqual(['Three', 'One', 'Two', 'Ask first']);
    await client.call('queue.change', { id: card.id, change: { action: 'move', job: await idOf('Three'), before: null } });
    expect(await texts()).toEqual(['One', 'Two', 'Ask first', 'Three']);
    await client.call('queue.change', { id: card.id, change: { action: 'done', job: await idOf('One') } });
    await expect(client.call('queue.change', { id: card.id, change: { action: 'move', job: await idOf('One'), before: null } })).rejects.toThrow(/only an open one moves/);
    await expect(client.call('queue.change', { id: card.id, change: { action: 'move', job: await idOf('Two'), before: await idOf('One') } })).rejects.toThrow(/before an open one/);
    // The take order is the order as moved.
    await client.call('queue.change', { id: card.id, change: { action: 'move', job: await idOf('Three'), before: await idOf('Two') } });
    expect(await texts()).toEqual(['Three', 'Two', 'Ask first']);

    const folded = await client.call('item.update', { id: card.id, data: { folded: true }, width: 128, height: 140 });
    expect(folded.data).toMatchObject({ folded: true, count: 3, audience: 'agents' });
    await expect(client.call('item.update', { id: card.id, data: { folded: 1 } })).rejects.toThrow(/folded must be true or false/);
    await expect(client.call('item.update', { id: card.id, data: { openSize: { width: 0, height: 300 } } })).rejects.toThrow(/openSize must be \{ width, height \}/);
    // An undo's stale count is put right.
    expect((await client.call('item.update', { id: card.id, data: { ...folded.data, count: 9 } })).data).toMatchObject({ count: 3 });

    // The user's queue starts no agents: made the user's, a drain that was on must go off with it.
    const drain = { on: true, harness: 'claude', model: null, role: null, closeWhenDone: true, most: 1, started: [] };
    await client.call('item.update', { id: card.id, data: { drain: { ...drain, on: false } } });
    await expect(client.call('item.update', { id: card.id, data: { audience: 'user', drain } })).rejects.toThrow(/starts no agents/);
    expect((await client.call('item.update', { id: card.id, data: { audience: 'user', drain: { ...drain, on: false } } })).data).toMatchObject({ audience: 'user', drain: { on: false } });
  });
});
