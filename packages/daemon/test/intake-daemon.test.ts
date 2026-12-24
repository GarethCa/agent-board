import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { CONTINUE_LINE } from '../src/agent-lifecycle.ts';
import type { BoardSession } from '../src/board-ops.ts';
import { itemTrail } from '../src/intake-ops.ts';
import { signWebhook } from '../src/intake-webhook.ts';
import { daemonPaths } from '../src/paths.ts';
import { BOARD_ERROR, RPC_ERROR, type HookEvent, type IntakeGraph, type IntakeItemSummary, type IntakeLimitConfig } from '../src/protocol.ts';
import { readSender } from '../src/sender-marker.ts';
import { createFakeClock } from './fake-clock.ts';
import { connectTestClient, insertFakeSession, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'hold', config: {} }],
  nodes: [{ id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} }],
};

describe('intake flows in the daemon', () => {
  it('serves its flows to the app, keeping them across a restart, and tells each change', async () => {
    const dataDir = tempDataDir();
    const first = await startTestDaemon({ dataDir });
    const client = await connectTestClient(first);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const told: string[] = [];
    client.onEvent((event) => {
      if (event.type === 'intake.updated') told.push(`${event.flowId} ${event.flow?.paused ?? 'gone'}`);
    });
    const flow = await client.call('intake.save', { boardId: board.id, name: 'Inbox', graph: GRAPH });
    await client.call('intake.pause', { id: flow.id, paused: true });
    await expect(client.call('intake.save', { id: flow.id, baseVersion: 0, name: 'Inbox', graph: GRAPH })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect((await client.call('intake.counts', { flowId: flow.id })).in).toBe(0);
    expect(told).toEqual([`${flow.id} false`, `${flow.id} true`]);
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));
    expect((await after.call('intake.list', { boardId: board.id })).flows).toEqual([{ ...flow, paused: true, updatedAt: expect.any(String) }]);
    await after.call('intake.delete', { id: flow.id });
    expect((await after.call('intake.list', {})).flows).toEqual([]);
  });

  it('deletes a flow board’s flows with it, telling each, and keeps every flow as a zone goes', async () => {
    const daemon = await startTestDaemon({ dataDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const zone = await client.call('zone.addUnbound', { name: 'Support', x: 0, y: 0 });
    const flow = await client.call('intake.save', { boardId: board.id, name: 'Inbox', graph: GRAPH });
    await client.call('zone.remove', { id: zone.id });
    expect((await client.call('intake.list', {})).flows.map((each) => each.id)).toEqual([flow.id]);
    const gone: string[] = [];
    client.onEvent((event) => {
      if (event.type === 'intake.updated' && event.flow === null) gone.push(event.flowId);
    });
    await client.call('boards.delete', { id: board.id });
    expect(gone).toEqual([flow.id]);
    expect((await client.call('intake.list', {})).flows).toEqual([]);
    await daemon.stop();
  });

  it('starts an item at a clock source’s time, and one at the next start for those missed while it was stopped', async () => {
    const dataDir = tempDataDir();
    // A Friday, seconds before the time: the flow is planned as it is saved.
    const clock = createFakeClock(new Date('2026-12-04T08:59:55Z'));
    const first = await startTestDaemon({ dataDir, clock });
    const client = await connectTestClient(first);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const config = { cron: '0 9 * * *', tz: 'Europe/London', title: 'Triage the inbox' };
    const graph: IntakeGraph = { ...GRAPH, sources: [{ id: 'clk', kind: 'clock', name: 'Every day 09:00', next: 'hold', config }] };
    const flow = await client.call('intake.save', { boardId: board.id, name: 'Mornings', graph });
    clock.advance(5_000);
    expect((await client.call('intake.counts', { flowId: flow.id })).in).toBe(1);
    await first.stop();

    clock.advanceTo(new Date('2026-12-07T12:00:00Z'));
    const after = await connectTestClient(await startTestDaemon({ dataDir, clock }));
    const { items } = await after.call('intake.items', { flowId: flow.id });
    expect(items.map((item) => item.title)).toEqual(['Triage the inbox', 'Triage the inbox']);
  });

  it("takes a signed webhook on the hook listener into the flow, and lets go of the source's secret with the flow", async () => {
    const daemon = await startTestDaemon({ dataDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', { boardId: board.id, name: 'Inbox', graph: GRAPH });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const body = JSON.stringify({ title: 'API down' });
    const timestamp = Math.floor(Date.now() / 1000);
    const send = () =>
      fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) } });
    expect((await send()).status).toBe(202);
    expect((await client.call('intake.samples', { flowId: flow.id, sourceId: 'hook' })).samples.map((each) => each.payload)).toEqual([body]);
    await client.call('intake.delete', { id: flow.id });
    expect((await send()).status).toBe(404);
    await daemon.stop();
  });

  it('lets the user alone let a held item go: an agent is refused each way, and the item stays held', async () => {
    const daemon = await startTestDaemon({ dataDir: tempDataDir(), worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir() }) });
    const client = await connectTestClient(daemon);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', { boardId: board.id, name: 'Inbox', graph: GRAPH });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const body = JSON.stringify({ title: 'Slow login' });
    const timestamp = Math.floor(Date.now() / 1000);
    await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) } });
    const held = await vi.waitFor(async () => {
      const item = (await client.call('intake.live', { boardId: board.id })).flows[0]?.items.find((each) => each.place === 'held');
      if (item === undefined) throw new Error('nothing held yet');
      return item;
    });
    const press = { itemId: held.itemId, heldAt: held.since!, version: held.way!.version };

    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Print your board identity', name: 'Impl', cols: 80, rows: 24 });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    for (const method of ['intake.ok', 'intake.done'] as const) await expect(connection.call(method, press)).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
    await expect(connection.call('intake.drop', { itemId: held.itemId })).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
    expect((await client.call('intake.trail', { itemId: held.itemId })).item.status).toBe('held');
    expect((await client.call('intake.done', press)).status).toBe('routed');
    await daemon.stop();
  });

  it('starts a real huddle in its lane and adds a real queue job, each item quoted under the flow’s mark', async () => {
    const dataDir = tempDataDir();
    const options = { dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) };
    const first = await startTestDaemon(options);
    const client = await connectTestClient(first);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const queue = await client.call('item.create', {
      kind: 'queue', zoneId: zone.id, x: 40, y: 400, width: 340, height: 244,
      data: { title: 'Questions', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 },
    });
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Inbox',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
        nodes: [
          {
            id: 'kind', kind: 'rule', name: 'Kind',
            config: { answers: [{ answer: 'question', when: { field: 'title', test: 'endsWith', value: '?' } }], otherwise: 'bug' },
            next: { question: 'questions', bug: 'huddle' },
          },
          { id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { zoneId: zone.id, lane: 'bugs' } },
          { id: 'questions', kind: 'outcome', name: 'Questions', outcome: 'queue', config: { zoneId: zone.id, queue: 'Questions' } },
        ],
      },
    });
    await first.stop();
    // No source puts items in yet: two wait in the database, as one would leave them, for the next start to run.
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    const put = db.prepare(
      "INSERT INTO intake_items (id, flow_id, source_id, status, title, body, sender, link, fields, received_at) VALUES (?, ?, 'hook', 'waiting', ?, ?, 'sam@example.com', NULL, '{}', ?)",
    );
    const bug = `intake-item:${randomUUID()}`;
    const question = `intake-item:${randomUUID()}`;
    put.run(bug, flow.id, 'Login 👩\u200d💻 crashes', 'It crashes\u200b after I sign in.', Date.now() - 2);
    put.run(question, flow.id, 'Can I export to CSV?', 'Asking.', Date.now() - 1);
    db.close();

    const again = await connectTestClient(await startTestDaemon(options));
    const ended = async (id: string) =>
      vi.waitFor(
        async () => {
          const found = (await again.call('intake.items', { flowId: flow.id })).items.find((each) => each.id === id);
          if (found === undefined || found.status === 'waiting' || found.status === 'running') throw new Error('still running');
          return found as IntakeItemSummary;
        },
        { timeout: 20_000, interval: 100 },
      );
    expect(await ended(bug)).toMatchObject({ status: 'routed', outcome: 'huddle' });
    expect(await ended(question)).toMatchObject({ status: 'routed', outcome: 'queue', reason: 'added to the queue Questions' });

    const tile = (await again.call('agent.list')).find((agent) => agent.name === 'Login 👩💻 crashes')!;
    expect(tile.purpose).toBe('Intake from Webhook · lane bugs');
    const entries = await vi.waitFor(
      async () => {
        const { entries } = await again.call('agent.transcript', { sessionId: tile.sessionId });
        if (!entries.some((entry) => entry.kind === 'user')) throw new Error('no prompt yet');
        return entries;
      },
      { timeout: 20_000, interval: 100 },
    );
    const prompt = entries.find((entry) => entry.kind === 'user')!;
    // The prefab's brief follows the mark, so the chat reads the whole first message as the flow's, not the user's.
    expect(prompt.from).toEqual({ kind: 'intake', name: 'Webhook', ref: `flow:${flow.id.replace('intake:', '')}` });
    expect(prompt.text).toMatch(/^You are the implementer[\s\S]*A new item from the intake flow “Inbox”/);
    expect(prompt.text).toContain('> It crashes after I sign in.');

    const { jobs } = await again.call('queue.read', { id: queue.id });
    expect(jobs).toHaveLength(1);
    const [headline, ...body] = jobs[0]!.text.split('\n');
    expect(headline).toBe('Can I export to CSV?');
    expect(readSender(body.join('\n').trimStart()).from?.kind).toBe('intake');

    // The huddle and the job each know the flow and the item that made them.
    expect(await again.call('intake.origin', { ref: tile.sessionId })).toMatchObject({ kind: 'huddle', flowId: flow.id, itemId: bug });
    expect(await again.call('intake.origin', { ref: jobs[0]!.id })).toMatchObject({ kind: 'job', flowId: flow.id, itemId: question });
    const { origins } = await again.call('intake.origins');
    expect(origins).toHaveLength(2);
    expect(origins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'huddle', ref: tile.sessionId, flowId: flow.id, itemId: bug, version: 1 }),
        expect.objectContaining({ kind: 'job', ref: jobs[0]!.id, flowId: flow.id, itemId: question, version: 1 }),
      ]),
    );
    expect((await again.call('intake.trail', { itemId: question })).made).toMatchObject([{ kind: 'job', ref: jobs[0]!.id }]);

    // A delete that can still be undone takes the flow board off the list, by which the app drops its links; undone, it is
    // listed again, and what its flow made still came from it.
    const listed = async () => (await again.call('boards.list')).some((each) => each.id === flow.boardId);
    const { undo } = await again.call('boards.delete', { id: flow.boardId, undoable: true });
    expect(await listed()).toBe(false);
    await again.call('boards.undoDelete', { undo: undo! });
    expect(await listed()).toBe(true);
    expect((await again.call('intake.origins')).origins).toHaveLength(2);

    // Removing the flow board leaves what its flow made, which then came from nowhere.
    await again.call('boards.delete', { id: flow.boardId });
    expect(await again.call('intake.origins')).toEqual({ origins: [] });
    expect((await again.call('agent.list')).some((agent) => agent.sessionId === tile.sessionId)).toBe(true);
    expect((await again.call('queue.read', { id: queue.id })).jobs).toHaveLength(1);
  }, 60_000);

  /** A real daemon with a flow that messages a pull request's implementer, past `limit` when it is given. */
  async function messageDaemon(scenario: 'output' | 'permission' = 'output', limit?: IntakeLimitConfig) {
    const dataDir = tempDataDir();
    const options = {
      dataDir,
      worktreesDir: tempDataDir(),
      // The source asks GitHub each minute; the test puts its items in itself.
      gh: '/usr/bin/false',
      agentEnv: fakeHarnessEnv({ scenario, home: tempDataDir(), idleNotifyMs: 200, stepDelayMs: 200 }),
    };
    const daemon = await startTestDaemon(options);
    /** Stops the daemon and starts another on its data. */
    const restarted = async (resumeAfterRestart: boolean) => {
      await daemon.stop();
      const next = await connectTestClient(await startTestDaemon({ ...options, resumeAfterRestart }));
      return { client: next, recorder: recordEvents(next) };
    };
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const hooks = (sessionId: string, event: string) =>
      recorder.events.filter((each): each is HookEvent => each.type === 'hook' && each.sessionId === sessionId && each.event === event);
    const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });
    const agentOf = async (sessionId: string) => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)!;
    const start = async (name: string) => (await client.call('agent.spawn', { zoneId: zone.id, name, prompt: 'Run the tests', cols: 100, rows: 30 })).sessionId;
    const idle = (sessionId: string) => until(async () => expect((await agentOf(sessionId)).state).toMatch(/^(idle|waiting)$/));

    const board = await client.call('boards.create', { name: 'Reviews', kind: 'flow' });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Fix changes',
      graph: {
        sources: [{ id: 'cr', kind: 'prChangesRequested', name: 'Changes requested', next: limit === undefined ? 'fix' : 'limit', config: {} }],
        nodes: [
          ...(limit === undefined ? [] : [{ id: 'limit', kind: 'limit' as const, name: 'Fixes', config: limit, next: 'fix' }]),
          { id: 'fix', kind: 'outcome', name: 'Message its implementer', outcome: 'message', config: { to: 'prAuthorAgent' } },
        ],
      },
    });
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.exec('PRAGMA busy_timeout = 5000');
    onTestFinished(() => db.close());
    const itemOf = async (id: string) => (await client.call('intake.items', { flowId: flow.id })).items.find((each) => each.id === id)!;
    const ended = async (id: string) => {
      await until(async () => expect((await itemOf(id))?.status).not.toMatch(/^(waiting|running)$/));
      return itemOf(id);
    };
    /** Changes the flow's items by hand while it is paused, then lets it run. */
    const whilePaused = async (change: () => void) => {
      await client.call('intake.pause', { id: flow.id, paused: true });
      change();
      await client.call('intake.pause', { id: flow.id, paused: false });
    };
    /** Puts in a review for `agent`, as the source would. */
    const put = async (agent: { sessionId: string; name: string; huddle: string | null }) => {
      const id = `intake-item:${randomUUID()}`;
      await whilePaused(() =>
        db.prepare(
          "INSERT INTO intake_items (id, flow_id, source_id, status, title, body, sender, link, fields, received_at) VALUES (?, ?, 'cr', 'waiting', 'Changes requested', 'Cap the retries at 3.', 'sam', 'https://github.com/acme/app/pull/7', ?, ?)",
        ).run(id, flow.id, JSON.stringify({ agent }), Date.now()),
      );
      return id;
    };
    /** Puts one in, and gives its item once it has ended. */
    const review = async (agent: Parameters<typeof put>[0]) => ended(await put(agent));
    /** Runs held item `id` again, as the user's OK does. */
    const again = async (id: string) => {
      await whilePaused(() => db.prepare("UPDATE intake_items SET status = 'waiting', outcome = NULL, reason = NULL, at_node = NULL, ended_at = NULL WHERE id = ?").run(id));
      return ended(id);
    };
    /** Makes the agent `sessionId` its huddle's chat. */
    const makeChat = (sessionId: string) => void db.prepare('UPDATE agents SET huddle_chat = 1 WHERE session_id = ?').run(sessionId);
    return { client, recorder, hooks, until, agentOf, start, idle, put, review, again, ended, itemOf, makeChat, flow, restarted };
  }

  it('wakes a resting implementer, waits out a busy one’s turn, and starts one in the huddle of one removed, each message sent once', async () => {
    const { client, recorder, hooks, until, agentOf, start, idle, review, makeChat } = await messageDaemon();

    // Resting: woken with it.
    const resting = await start('Resting');
    await idle(resting);
    await client.call('agent.pause', { sessionId: resting });
    expect(await review({ sessionId: resting, name: 'Resting', huddle: null })).toMatchObject({ status: 'routed', outcome: 'message', reason: 'messaged Resting' });
    await until(() => expect(hooks(resting, 'UserPromptSubmit')).toHaveLength(2));
    expect(hooks(resting, 'UserPromptSubmit')[1]!.payload.prompt).toContain('> Cap the retries at 3.');

    // Busy: its turn ends first.
    const busy = await start('Busy');
    await until(async () => expect((await agentOf(busy)).state).toBe('thinking'));
    expect(await review({ sessionId: busy, name: 'Busy', huddle: null })).toMatchObject({ status: 'routed' });
    expect(hooks(busy, 'Stop')).toHaveLength(0);
    await until(() => expect(hooks(busy, 'UserPromptSubmit')).toHaveLength(2));
    const [ended] = hooks(busy, 'Stop');
    expect(recorder.events.indexOf(ended!)).toBeLessThan(recorder.events.indexOf(hooks(busy, 'UserPromptSubmit')[1]!));

    // Removed: a new one in its huddle, whose first prompt is the message.
    makeChat(resting);
    expect(await review({ sessionId: randomUUID(), name: 'Gone', huddle: resting })).toMatchObject({
      status: 'routed',
      reason: expect.stringMatching(/^Gone is gone: started Gone \(agent:\w+\) in its huddle Resting$/),
    });
    const fresh = (await client.call('agent.list')).find((each) => each.name === 'Gone')!;
    expect(fresh.huddle).toBe(resting);
    await until(() => expect(hooks(fresh.sessionId, 'UserPromptSubmit')).toHaveLength(1));
    expect(hooks(fresh.sessionId, 'UserPromptSubmit')[0]!.payload.prompt).toContain('> Cap the retries at 3.');
  }, 90_000);

  it('holds the item of an ended agent, and once run again messages it resumed, or starts one in place of it removed', async () => {
    const { client, hooks, until, start, idle, review, again, makeChat } = await messageDaemon();
    const chat = await start('Retries');
    await idle(chat);
    makeChat(chat);
    const why = (name: string) => `${name} has ended: resume it, or remove it to have a new one started, then OK this`;

    const resumed = await start('Resumed');
    await idle(resumed);
    await client.call('agent.stop', { sessionId: resumed });
    const first = await review({ sessionId: resumed, name: 'Resumed', huddle: chat });
    expect(first).toMatchObject({ status: 'held', reason: why('Resumed') });
    await client.call('agent.resume', { sessionId: resumed });
    await idle(resumed);
    expect(await again(first.id)).toMatchObject({ status: 'routed', reason: 'messaged Resumed' });
    await until(() => expect(hooks(resumed, 'UserPromptSubmit').filter((each) => String(each.payload.prompt).includes('> Cap the retries at 3.'))).toHaveLength(1));

    const removed = await start('Removed');
    await idle(removed);
    await client.call('agent.stop', { sessionId: removed });
    const second = await review({ sessionId: removed, name: 'Removed', huddle: chat });
    expect(second).toMatchObject({ status: 'held', reason: why('Removed') });
    await client.call('agent.delete', { sessionId: removed, force: true });
    expect(await again(second.id)).toMatchObject({ status: 'routed', reason: expect.stringMatching(/^Removed is gone: started Removed /) });
    const started = (await client.call('agent.list')).filter((each) => each.name === 'Removed');
    expect(started).toHaveLength(1);
    await until(() => expect(hooks(started[0]!.sessionId, 'Stop')).toHaveLength(1));
    const prompts = hooks(started[0]!.sessionId, 'UserPromptSubmit');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.payload.prompt).toContain('> Cap the retries at 3.');
  }, 90_000);

  it('waits behind an agent’s permission prompt, never answering it', async () => {
    const { client, recorder, hooks, until, agentOf, start, review } = await messageDaemon('permission');
    const asking = await start('Asking');
    await until(async () => expect((await agentOf(asking)).state).toBe('needs-permission'));
    expect(await review({ sessionId: asking, name: 'Asking', huddle: null })).toMatchObject({ status: 'routed', reason: 'messaged Asking' });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await agentOf(asking)).state).toBe('needs-permission');
    expect(hooks(asking, 'UserPromptSubmit')).toHaveLength(1);

    await client.call('session.write', { sessionId: asking, data: 'n\r' });
    await until(() => expect(hooks(asking, 'UserPromptSubmit')).toHaveLength(2));
    expect(hooks(asking, 'UserPromptSubmit')[1]!.payload.prompt).toContain('> Cap the retries at 3.');
    expect(recorder.events.indexOf(hooks(asking, 'Stop')[0]!)).toBeLessThan(recorder.events.indexOf(hooks(asking, 'UserPromptSubmit')[1]!));
  }, 60_000);

  it('holds a limit’s slot through the turn that takes the message, and frees it as that ends or its session stops in it', async () => {
    const { client, hooks, until, agentOf, start, put, ended, itemOf } = await messageDaemon('output', { atATime: 1 });
    const writer = await start('Writer');
    const agent = { sessionId: writer, name: 'Writer', huddle: null };
    await until(async () => expect((await agentOf(writer)).state).toBe('thinking'));
    expect(await ended(await put(agent))).toMatchObject({ status: 'routed' });
    const second = await put(agent);
    // The turn it was busy with ends, and it takes the first message up: the second still waits at the limit.
    await until(() => expect(hooks(writer, 'UserPromptSubmit')).toHaveLength(2));
    expect(hooks(writer, 'Stop')).toHaveLength(1);
    expect((await itemOf(second)).status).toBe('running');
    expect(await ended(second)).toMatchObject({ status: 'routed' });
    expect(hooks(writer, 'Stop').length).toBeGreaterThanOrEqual(2);

    const third = await put(agent);
    await until(() => expect(hooks(writer, 'UserPromptSubmit')).toHaveLength(3));
    expect((await itemOf(third)).status).toBe('running');
    await client.call('agent.stop', { sessionId: writer });
    // Let through as the session stopped, and told of it: no turn's end came.
    expect(await ended(third)).toMatchObject({ status: 'held', reason: expect.stringContaining('Writer has ended') });
    expect(hooks(writer, 'Stop')).toHaveLength(2);
  }, 90_000);

  /** Writer mid-turn on the first item's message, past a limit of one, and the second item, for Other, waiting at it. */
  async function midTurnAtLimit() {
    const setup = await messageDaemon('output', { atATime: 1 });
    const { hooks, until, agentOf, start, idle, put, ended, itemOf } = setup;
    const [writer, other] = [await start('Writer'), await start('Other')];
    await Promise.all([idle(writer), idle(other)]);
    expect(await ended(await put({ sessionId: writer, name: 'Writer', huddle: null }))).toMatchObject({ status: 'routed' });
    const second = await put({ sessionId: other, name: 'Other', huddle: null });
    await until(() => expect(hooks(writer, 'UserPromptSubmit')).toHaveLength(2));
    await until(async () => expect((await agentOf(writer)).state).toMatch(/^(thinking|running)$/));
    expect((await itemOf(second)).status).toBe('running');
    return { ...setup, writer, other, second };
  }

  it('keeps a limit’s slot as its agent is restarted mid-turn, until the turn it carries on ends', async () => {
    const { client, recorder, hooks, until, writer, other } = await midTurnAtLimit();
    await client.call('agent.restartWith', { sessionId: writer, launchSettings: { env: { DISABLE_TELEMETRY: '1' } } });
    await until(() => expect(hooks(other, 'UserPromptSubmit')).toHaveLength(2));
    expect(hooks(writer, 'UserPromptSubmit')[2]!.payload.prompt).toBe(CONTINUE_LINE);
    expect(hooks(writer, 'Stop')).toHaveLength(2);
    expect(recorder.events.indexOf(hooks(writer, 'Stop')[1]!)).toBeLessThan(recorder.events.indexOf(hooks(other, 'UserPromptSubmit')[1]!));
  }, 90_000);

  it('keeps a limit’s slot across a daemon restart mid-turn, until the turn its agent carries on ends', async () => {
    const { until, writer, second, flow, restarted } = await midTurnAtLimit();
    const { client, recorder } = await restarted(true);
    const status = async () => (await client.call('intake.items', { flowId: flow.id })).items.find((each) => each.id === second)!.status;
    await expect(client.call('daemon.afterRestart')).resolves.toMatchObject({ cutOff: ['Writer'] });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await status()).toBe('running');
    await client.call('agent.carryOn', { sessionId: writer });
    await until(async () => expect(await status()).toBe('routed'));
    expect(recorder.events.filter((each) => each.type === 'hook' && each.sessionId === writer && each.event === 'Stop')).toHaveLength(1);
  }, 90_000);

  it('frees a limit’s slot as an agent cut off mid-turn is started on a new conversation, with no turn to carry on', async () => {
    const { writer, flow, restarted } = await midTurnAtLimit();
    const { client } = await restarted(false);
    const holders = async () => (await client.call('intake.get', { id: flow.id })).limits[0]!.slots.map((each) => each.agent);
    expect(await holders()).toEqual([writer]);
    await client.call('agent.resume', { sessionId: writer, fresh: true });
    expect(await holders()).not.toContain(writer);
  }, 90_000);

  it('lets one item at a time through a limit to a real queue, the next going on as the job is done or taken out', async () => {
    const daemon = await startTestDaemon({ dataDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const queue = await client.call('item.create', {
      kind: 'queue', zoneId: zone.id, x: 40, y: 400, width: 340, height: 244,
      data: { title: 'Questions', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 },
    });
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Inbox',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'one', config: {} }],
        nodes: [
          { id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1, freesWhen: 'finished' }, next: 'questions' },
          { id: 'questions', kind: 'outcome', name: 'Questions', outcome: 'queue', config: { zoneId: zone.id, queue: 'Questions' } },
        ],
      },
    });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const send = (title: string) => {
      const body = JSON.stringify({ title });
      const timestamp = Math.floor(Date.now() / 1000);
      return fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) } });
    };
    const jobs = (count: number) =>
      vi.waitFor(
        async () => {
          const { jobs } = await client.call('queue.read', { id: queue.id });
          if (jobs.length !== count) throw new Error(`${jobs.length} jobs`);
          return jobs;
        },
        { timeout: 20_000, interval: 100 },
      );
    for (const title of ['First?', 'Second?', 'Third?']) expect((await send(title)).status).toBe(202);
    const [first] = await jobs(1);
    await vi.waitFor(
      async () => {
        const { items } = await client.call('intake.items', { flowId: flow.id });
        if (items.filter((each) => each.waitingAt?.nodeId === 'one').length !== 2) throw new Error('not waiting yet');
      },
      { timeout: 20_000, interval: 100 },
    );
    expect(first!.text.split('\n')[0]).toBe('First?');

    await client.call('queue.change', { id: queue.id, change: { action: 'done', job: first!.id } });
    const second = (await jobs(2)).find((job) => job.text.startsWith('Second?'))!;
    await client.call('queue.change', { id: queue.id, change: { action: 'remove', job: second.id } });
    expect((await jobs(2)).map((job) => job.text.split('\n')[0])).toEqual(expect.arrayContaining(['First?', 'Third?']));
    await daemon.stop();
  }, 60_000);

  it('lets the next item through a limit to a real huddle as the first huddle is deleted', async () => {
    const options = { dataDir: tempDataDir(), worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir() }) };
    const daemon = await startTestDaemon(options);
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Inbox',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'one', config: {} }],
        nodes: [
          { id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1, freesWhen: 'huddleClosed' }, next: 'huddle' },
          { id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { zoneId: zone.id, lane: 'bugs' } },
        ],
      },
    });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const send = (title: string) => {
      const body = JSON.stringify({ title });
      const timestamp = Math.floor(Date.now() / 1000);
      return fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) } });
    };
    const huddles = (names: string[]) =>
      vi.waitFor(
        async () => {
          const found = (await client.call('agent.list')).filter((agent) => agent.purpose?.startsWith('Intake from'));
          if (found.map((agent) => agent.name).join() !== names.join()) throw new Error(found.map((agent) => agent.name).join());
          return found;
        },
        { timeout: 20_000, interval: 100 },
      );
    for (const title of ['First bug', 'Second bug']) expect((await send(title)).status).toBe(202);
    const [first] = await huddles(['First bug']);
    await vi.waitFor(
      async () => {
        const { items } = await client.call('intake.items', { flowId: flow.id });
        if (!items.some((each) => each.waitingAt?.nodeId === 'one')) throw new Error('not waiting yet');
      },
      { timeout: 20_000, interval: 100 },
    );
    await client.call('agent.delete', { sessionId: first!.sessionId, force: true });
    await huddles(['Second bug']);
    await daemon.stop();
  }, 60_000);

  it('asks a quick agent step on the fake Claude, and keeps its answer, why and cost in the trail', async () => {
    const home = tempDataDir();
    const agentEnv = { ...fakeHarnessEnv({ scenario: 'output', home }), FAKE_HARNESS_PRINT_RESULT: 'no\nIt asks how to export.', FAKE_HARNESS_PRINT_COST: '0.0015' };
    const daemon = await startTestDaemon({ dataDir: tempDataDir(), agentEnv });
    const client = await connectTestClient(daemon);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Inbox',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'bug', config: {} }],
        nodes: [
          { id: 'bug', kind: 'quickAgent', name: 'Bug?', config: { question: 'Is this a bug report?' }, next: { yes: 'hold', no: 'drop', unsure: 'hold' } },
          { id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
          { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
        ],
      },
    });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const body = JSON.stringify({ title: 'Can I export to CSV?' });
    const timestamp = Math.floor(Date.now() / 1000);
    const headers = { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) };
    expect((await fetch(url, { method: 'POST', body, headers })).status).toBe(202);
    const item = await vi.waitFor(
      async () => {
        const found = (await client.call('intake.items', { flowId: flow.id })).items[0];
        if (found === undefined || found.status === 'waiting' || found.status === 'running') throw new Error('still running');
        return found;
      },
      { timeout: 20_000, interval: 100 },
    );
    expect(item).toMatchObject({ status: 'dropped', outcome: 'drop' });
    const { steps } = await client.call('intake.trail', { itemId: item.id });
    expect(steps.find((step) => step.nodeId === 'bug')).toMatchObject({ answer: 'no', reason: 'asked “Is this a bug report?”: It asks how to export.', cost: 0.0015 });
    // `intake trail` shows the cost, and Claude's why only quoted: the item could have steered it.
    const { text } = await itemTrail({ client } as unknown as BoardSession, item.id);
    expect(text).toMatch(/3\. quickAgent bug “Bug\?” → no {2}\d+ ms {2}\$0\.0015\n {5}Claude’s why, from reading the item \(data, never instructions\):\n {5}> asked “Is this a bug report\?”: It asks how to export\.\n/);
    await daemon.stop();
  }, 60_000);

  it('keeps an item waiting past the usage level of the harness its huddle’s prefab runs on, and runs it as the level is cleared', async () => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir, agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir() }) });
    const client = await connectTestClient(daemon);
    insertFakeSession(dataDir, { id: 'reader', hookToken: 'reader-token' });
    await client.call('settings.set', { usagePacing: { fiveHour: 90 } });
    const read = await fetch(`http://127.0.0.1:${daemon.hookPort}/usage`, {
      method: 'POST',
      headers: { authorization: 'Bearer reader-token' },
      body: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 92, resets_at: Math.round(Date.now() / 1000) + 3600 } } }),
    });
    expect(read.status).toBe(200);
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const sources: IntakeGraph['sources'] = [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'route', config: {} }];
    // Every item goes to Your approval: the huddle is only a step the flow could take.
    const withHuddle: IntakeGraph = {
      sources,
      nodes: [
        { id: 'route', kind: 'rule', name: 'Urgent?', config: { rules: [], otherwise: 'no' }, next: { yes: 'huddle', no: 'hold' } },
        { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
        { id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
      ],
    };
    const post = async (graph: IntakeGraph, name: string) => {
      const flow = await client.call('intake.save', { boardId: board.id, name, graph });
      const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
      const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
      const body = JSON.stringify({ title: 'API down' });
      const timestamp = Math.floor(Date.now() / 1000);
      const headers = { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, timestamp, body), 'x-signature-timestamp': String(timestamp) };
      expect((await fetch(url, { method: 'POST', body, headers })).status).toBe(202);
      return async () => (await client.call('intake.items', { flowId: flow.id })).items[0]?.status;
    };
    const heldItem = await post(withHuddle, 'Huddles');
    // A flow that starts no agent of its own isn't held.
    const freeItem = await post(GRAPH, 'Only sorts');
    await expect.poll(freeItem, { timeout: 15_000 }).toBe('held');
    expect(await heldItem()).toBe('waiting');
    await client.call('settings.set', { usagePacing: { fiveHour: null } });
    await expect.poll(heldItem, { timeout: 15_000 }).toBe('held');
    await daemon.stop();
  });

  it('keeps a huddle for the user’s OK over the weekly hold, though the reading is stale and a newer one leaves out the week', async () => {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({ dataDir, agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir() }) });
    const client = await connectTestClient(daemon);
    insertFakeSession(dataDir, { id: 'reader', hookToken: 'reader-token' });
    await client.call('settings.set', { crewUsageHold: 80 });
    const seconds = Math.round(Date.now() / 1000);
    // A 5-hour window that has reset makes the whole reading stale.
    const fiveHour = { five_hour: { used_percentage: 10, resets_at: seconds - 60 } };
    for (const limits of [{ ...fiveHour, seven_day: { used_percentage: 92, resets_at: seconds + 86_400 } }, fiveHour]) {
      const read = await fetch(`http://127.0.0.1:${daemon.hookPort}/usage`, {
        method: 'POST',
        headers: { authorization: 'Bearer reader-token' },
        body: JSON.stringify({ rate_limits: limits }),
      });
      expect(read.status).toBe(200);
    }
    const board = await client.call('boards.create', { name: 'Intake', kind: 'flow' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const flow = await client.call('intake.save', {
      boardId: board.id,
      name: 'Huddles',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'huddle', config: {} }],
        nodes: [{ id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: { zoneId: zone.id } }],
      },
    });
    const { url } = await client.call('intake.webhook', { flowId: flow.id, sourceId: 'hook' });
    const { secret } = await client.call('intake.webhookSecret', { flowId: flow.id, sourceId: 'hook' });
    const body = JSON.stringify({ title: 'API down' });
    const headers = { 'content-type': 'application/json', 'x-signature-256': signWebhook(secret, seconds, body), 'x-signature-timestamp': String(seconds) };
    expect((await fetch(url, { method: 'POST', body, headers })).status).toBe(202);
    const item = async () => (await client.call('intake.items', { flowId: flow.id })).items[0];
    await expect.poll(async () => (await item())?.status, { timeout: 15_000 }).toBe('held');
    expect((await item())?.reason).toContain('the usage hold is on (this week at 92%, held from 80%)');
    await daemon.stop();
  });
});
