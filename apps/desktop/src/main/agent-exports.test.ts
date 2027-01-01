import { expect, it, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';
import type { WhiteboardExportRequestedEvent } from '@agent-board/daemon/protocol';
import { createAgentExports, type AgentExportsOptions } from './agent-exports';

const EVENT: WhiteboardExportRequestedEvent = { type: 'whiteboard.exportRequested', id: 'e1', whiteboardId: 'w', format: 'svg', section: 's', deadline: 0 };
function setUp(make: AgentExportsOptions['make']) {
  const calls: unknown[][] = [];
  const call = ((...args: unknown[]) => (calls.push(args), Promise.resolve(null))) as DaemonLink['call'];
  return { calls, exports: createAgentExports({ call, make }) };
}

it('hands back what was made, or why it was not', async () => {
  const make = vi.fn<AgentExportsOptions['make']>().mockResolvedValueOnce({ bytes: Buffer.from('<svg/>'), scale: 1 }).mockRejectedValueOnce(new Error('It could not be drawn.'));
  const { calls, exports } = setUp(make);
  await exports.requested(EVENT);
  await exports.requested({ ...EVENT, id: 'e2' });
  expect(make.mock.calls[0]![0]).toEqual({ id: 'w', format: 'svg', section: 's' });
  expect(calls).toEqual([
    ['whiteboardExport.deliver', { id: 'e1', data: Buffer.from('<svg/>').toString('base64'), scale: 1 }],
    ['whiteboardExport.fail', { id: 'e2', message: 'It could not be drawn.' }],
  ]);
});

it('stops one nobody waits for, and says nothing of it', async () => {
  const { calls, exports } = setUp((_ask, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error))));
  const done = exports.requested(EVENT);
  exports.dropped('another');
  exports.dropped('e1');
  await done;
  expect(calls).toEqual([]);
});
