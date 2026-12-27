import { setTimeout as sleep } from 'node:timers/promises';
import { connectDaemon, type DaemonClient } from './client.ts';
import { readLockPid } from './lock.ts';
import { daemonPaths } from './paths.ts';
import { isProcessAlive } from './pid.ts';

export type StopDaemonResult =
  | { status: 'not-running' }
  | { status: 'stopped'; pid: number }
  /** Sessions are live and `force` was not set: the daemon was left running. */
  | { status: 'sessions-live'; liveSessions: number };

export interface StopDaemonOptions {
  /** Stop even while sessions are live, ending them. */
  force?: boolean;
  /** How long to wait for the daemon to let go of the data dir. */
  timeoutMs?: number;
}

/**
 * Stops the daemon that owns `dataDir`, if one answers, and resolves once it has released the data dir's lock (so a
 * new daemon can start there) or died. Without `force` it leaves a daemon with live sessions running.
 */
export async function stopDaemon(dataDir: string, options: StopDaemonOptions = {}): Promise<StopDaemonResult> {
  const paths = daemonPaths(dataDir);
  let client: DaemonClient;
  try {
    client = await connectDaemon(paths.socket);
  } catch {
    return { status: 'not-running' };
  }
  let pid: number;
  try {
    ({ pid } = await client.call('daemon.health'));
    const { stopped, liveSessions } = await client.call('daemon.stop', { force: options.force === true });
    if (!stopped) return { status: 'sessions-live', liveSessions };
  } finally {
    client.close();
  }
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  // A daemon that died mid-shutdown leaves its lock; the next daemon treats a dead pid's lock as stale.
  while (readLockPid(paths.lock) === pid && isProcessAlive(pid)) {
    if (Date.now() >= deadline) throw new Error(`the agent-board daemon (pid ${pid}) did not stop`);
    await sleep(25);
  }
  return { status: 'stopped', pid };
}
