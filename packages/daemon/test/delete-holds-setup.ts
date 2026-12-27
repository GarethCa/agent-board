// What the tests of a deleted session held behind an Undo share.
import { DatabaseSync } from 'node:sqlite';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { daemonPaths } from '../src/paths.ts';
import { paneIds } from '../src/pane-layout.ts';
import type { Agent, HookEvent, Shell, ShellUpdatedEvent } from '../src/protocol.ts';
import { createFakeClock } from './fake-clock.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir } from './helpers.ts';

export const SIZE = { cols: 100, rows: 30 };
export const at = { x: 40, y: 80 };

/** A real daemon on a fake clock, with a client, and what the tests of a held delete start from and check. */
export async function setup(dataDir = tempDataDir()) {
  const clock = createFakeClock(new Date());
  const daemon = await startTestDaemon({
    dataDir,
    clock,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  /** A shell tile whose one pane has exited. */
  const endedShell = async (zoneId: string): Promise<Shell> => {
    const shell = await client.call('shell.create', { zoneId });
    await client.call('session.write', { sessionId: paneIds(shell.layout)[0]!, data: 'exit\r' });
    return (await recorder.waitFor((event): event is ShellUpdatedEvent => event.type === 'shell.updated' && event.shell.id === shell.id && event.shell.endedPanes.length === 1)).shell;
  };
  /** An agent with no worktree of its own, in a group with no repo, which has ended. */
  const endedAgent = async (zoneId: string, prompt = 'Plan it'): Promise<Agent> => {
    const { sessionId } = await client.call('agent.spawn', { zoneId, prompt, ...SIZE });
    await recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === sessionId && event.event === 'Stop');
    await client.call('agent.stop', { sessionId });
    return (await client.call('agent.list')).find((agent) => agent.sessionId === sessionId)!;
  };
  /** How many rows the database has of the session: a held one keeps its own. */
  const rowsOf = (table: 'agents' | 'shells', id: string): number => {
    const db = new DatabaseSync(daemonPaths(dataDir).database, { readOnly: true });
    try {
      return (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${table === 'agents' ? 'session_id' : 'id'} = ?`).get(id) as { n: number }).n;
    } finally {
      db.close();
    }
  };
  const removedCount = (id: string) =>
    recorder.events.filter((event) => (event.type === 'shell.removed' && event.shellId === id) || (event.type === 'agent.removed' && event.sessionId === id)).length;
  return { dataDir, clock, daemon, client, recorder, endedShell, endedAgent, rowsOf, removedCount };
}

const LISTS = ['agent.list', 'shell.list', 'agent.starts', 'session.list', 'zone.list', 'item.list', 'external.list', 'clock.list', 'whiteboard.list', 'review.list', 'keptReview.list', 'gate.list', 'flowEdge.list', 'connector.list', 'queue.taken'] as const;

/** The lists that name the session anywhere in them, each read with `call`. */
export async function listsNaming(sessionId: string, call: (method: (typeof LISTS)[number]) => Promise<unknown>): Promise<string[]> {
  const named: string[] = [];
  for (const method of LISTS) if (JSON.stringify(await call(method))?.includes(sessionId)) named.push(method);
  return named;
}
