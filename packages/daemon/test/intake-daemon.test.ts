import { describe, expect, it } from 'vitest';
import { RPC_ERROR, type IntakeGraph } from '../src/protocol.ts';
import { connectTestClient, startTestDaemon, tempDataDir } from './helpers.ts';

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
});
