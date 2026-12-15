import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { describe, expect, it, vi } from 'vitest';
import type { BoardSession } from '../src/board-ops.ts';
import { itemTrail } from '../src/intake-ops.ts';
import { signWebhook } from '../src/intake-webhook.ts';
import { daemonPaths } from '../src/paths.ts';
import { RPC_ERROR, type IntakeGraph, type IntakeItemSummary } from '../src/protocol.ts';
import { readSender } from '../src/sender-marker.ts';
import { connectTestClient, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'hold', config: {} }],
  nodes: [{ id: 'hold', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} }],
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
    expect((await again.call('intake.trail', { itemId: question })).made).toMatchObject([{ kind: 'job', ref: jobs[0]!.id }]);
  }, 60_000);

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
          { id: 'hold', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} },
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
});
