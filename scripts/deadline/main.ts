/**
 * Runs one gate stage under a wall-clock limit.
 *
 *   node scripts/deadline/main.ts <stage> <minutes> [--stall <minutes> <file>] -- <command> [args...]
 *
 * The command leads its own process group. Past the limit the whole group gets SIGTERM, then SIGKILL five seconds
 * later, and this exits 124 after saying which stage ran over, on a line starting `deadline: stage` (the gates look for
 * both, as a command can exit 124 on its own). With --stall, a command that goes that long without growing its progress
 * file (scripts/e2e-progress) is stopped the same way, so the limit itself can leave room for a slow run. When the gate
 * that started this is gone (a killed shell, a closed pane), the group gets SIGKILL at once. Whatever the command leaves
 * running in its group when it ends is killed too. Otherwise exits with the command's status. Used by
 * scripts/check-local.sh and scripts/check-pr.
 */
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { watchAncestors } from '../../packages/fake-harness/src/processes.ts';

const args = process.argv.slice(2);
const dash = args.indexOf('--');
const [stage, minutesArg, stallFlag, stallArg, progressFile, ...extra] = args.slice(0, Math.max(dash, 0));
const [cmd, ...rest] = args.slice(dash + 1);
const minutes = Number(minutesArg);
const stallMinutes = Number(stallArg);
const stallOk = stallFlag === undefined || (stallFlag === '--stall' && stallMinutes > 0 && progressFile !== undefined && extra.length === 0);
if (stage === undefined || !(minutes > 0) || !stallOk || cmd === undefined) {
  console.error('usage: node scripts/deadline/main.ts <stage> <minutes> [--stall <minutes> <file>] -- <command> [args...]');
  process.exit(2);
}

const TIMED_OUT = 124;
const DEADLINE_MARK = 'deadline: stage';
const GRACE_MS = 5_000;
const STALL_CHECK_MS = 500;

// Before the command starts, so the gate above is known even if it is killed at once; and before the limit's timer, as
// watching takes one `ps` of the whole machine, which must not count against the stage.
const stopWatching = watchAncestors(() => {
  signalGroup('SIGKILL');
  process.exit(1);
});

const child = spawn(cmd, rest, { stdio: 'inherit', detached: true });
function signalGroup(signal: NodeJS.Signals): void {
  try { process.kill(-child.pid!, signal); } catch { /* already gone */ }
}

let timedOut = false;
function stopStage(why: string): void {
  if (timedOut) return;
  timedOut = true;
  console.error(`\n${DEADLINE_MARK} \`${stage}\` ${why}; stopping it and everything it started.`);
  signalGroup('SIGTERM');
  setTimeout(() => signalGroup('SIGKILL'), GRACE_MS).unref();
}
const limit = setTimeout(() => stopStage(`exceeded its ${minutes} min limit`), minutes * 60_000);

let stallCheck: NodeJS.Timeout | undefined;
if (progressFile !== undefined) {
  const sizeNow = (): number => statSync(progressFile, { throwIfNoEntry: false })?.size ?? 0;
  // Counts checks rather than reading the clock: a machine that slept through the limit has not stalled.
  const allowed = Math.ceil((stallMinutes * 60_000) / STALL_CHECK_MS);
  let size = sizeNow();
  let still = 0;
  stallCheck = setInterval(() => {
    const now = sizeNow();
    still = now === size ? still + 1 : 0;
    size = now;
    if (still >= allowed) stopStage(`made no progress for ${stallMinutes} min`);
  }, STALL_CHECK_MS);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => signalGroup(signal));

child.on('error', (error) => {
  console.error(`deadline: could not start ${cmd}: ${error.message}`);
  process.exit(127);
});
child.on('exit', (status, signal) => {
  clearTimeout(limit);
  clearInterval(stallCheck);
  stopWatching();
  signalGroup('SIGKILL');
  process.exit(timedOut ? TIMED_OUT : (status ?? (signal === null ? 1 : 128)));
});
