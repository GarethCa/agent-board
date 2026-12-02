import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { describe, expect, it, vi } from 'vitest';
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
    const zone = await client.call('zone.addUnbound', { name: 'Support', x: 0, y: 0 });
    const told: string[] = [];
    client.onEvent((event) => {
      if (event.type === 'intake.updated') told.push(`${event.flowId} ${event.flow?.paused ?? 'gone'}`);
    });
    const flow = await client.call('intake.save', { zoneId: zone.id, name: 'Inbox', graph: GRAPH });
    await client.call('intake.pause', { id: flow.id, paused: true });
    await expect(client.call('intake.save', { id: flow.id, baseVersion: 0, name: 'Inbox', graph: GRAPH })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect((await client.call('intake.counts', { flowId: flow.id })).in).toBe(0);
    expect(told).toEqual([`${flow.id} false`, `${flow.id} true`]);
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));
    expect((await after.call('intake.list', { zoneId: zone.id })).flows).toEqual([{ ...flow, paused: true, updatedAt: expect.any(String) }]);
    await after.call('intake.delete', { id: flow.id });
    expect((await after.call('intake.list', {})).flows).toEqual([]);
  });

  it("takes a signed webhook on the hook listener into the flow, and lets go of the source's secret with the flow", async () => {
    const daemon = await startTestDaemon({ dataDir: tempDataDir() });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.addUnbound', { name: 'Support', x: 0, y: 0 });
    const flow = await client.call('intake.save', { zoneId: zone.id, name: 'Inbox', graph: GRAPH });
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
    const flow = await client.call('intake.save', {
      zoneId: zone.id,
      name: 'Inbox',
      graph: {
        sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
        nodes: [
          {
            id: 'kind', kind: 'rule', name: 'Kind',
            config: { answers: [{ answer: 'question', when: { field: 'title', test: 'endsWith', value: '?' } }], otherwise: 'bug' },
            next: { question: 'questions', bug: 'huddle' },
          },
          { id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { lane: 'bugs' } },
          { id: 'questions', kind: 'outcome', name: 'Questions', outcome: 'queue', config: { queue: 'Questions' } },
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
  }, 60_000);
});
