// A daemon for the whiteboard tests, with agents on the fake harness that write as themselves.
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import type { DaemonOptions } from '../src/daemon.ts';
import type { AgentUpdatedEvent, DaemonEvent, WhiteboardOp } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

/** A daemon with a zone, and `start`, which starts an agent on the fake harness and gives a writer speaking as it. */
export async function whiteboardDaemon(dataDir = tempDataDir(), options: Partial<DaemonOptions> = {}) {
  const daemon = await startTestDaemon({ ...options, dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir() }) });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'storefront' });
  const start = async (name: string, fields: Record<string, unknown> = {}) => {
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Print your board identity', name, ...fields, ...SIZE });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitFor((e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === agent.sessionId && e.agent.state === 'idle');
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    const env = { AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: token };
    return {
      agent,
      token,
      connection,
      env,
      make: (title: string, onBoard?: boolean) => connection.call('board.newWhiteboard', { token, title, ...(onBoard === undefined ? {} : { onBoard }) }),
      write: (id: string, ops: WhiteboardOp[], seen?: number) => connection.call('board.changeWhiteboard', { token, id, ops, ...(seen === undefined ? {} : { seen }) }),
      read: (id: string) => connection.call('board.readWhiteboard', { token, id }),
      undo: (id: string, change: number) => connection.call('board.undoWhiteboard', { token, id, change }),
    };
  };
  return { daemon, dataDir, client, recorder, zone, start };
}
