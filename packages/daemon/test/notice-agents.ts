import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 120, rows: 40 };

export type TestDaemon = Awaited<ReturnType<typeof startTestDaemon>>;

/** A daemon whose agents print the board token they were given. */
export const startNoticesDaemon = (dataDir: string, options: Partial<Parameters<typeof startTestDaemon>[0]> = {}) =>
  startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }), ...options });

/** An agent the user started, and a connection that presented its board token. */
export async function agentOn(daemon: TestDaemon, client: Awaited<ReturnType<typeof connectTestClient>>) {
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'web' });
  const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Print your board identity', ...SIZE });
  await client.call('session.attach', { sessionId: agent.sessionId });
  await recorder.waitForText(agent.sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
  const connection = await connectTestClient(daemon);
  await connection.call('board.identify', { token });
  return { agent, token, connection };
}
