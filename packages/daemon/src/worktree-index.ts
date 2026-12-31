// A worktree's index as the board's git writes it: a copy in a folder of the daemon's own, put in place whole. Git
// writes the index through a link an agent put at its path in the shared `.git`, over the file the link leads to.
import { spawn } from 'node:child_process';
import { copyFileSync, statSync, utimesSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { privateFolder } from './config-copy.ts';
import { UNSAVED_TIMEOUT_MS } from './repos-inside.ts';
import { commonDirOf, entryNamedBy, samePlace, worktreeEntries } from './worktree-entries.ts';

/**
 * Run in a process of its own, as it changes the folder it is in (`chdir`), which the daemon must not. It starts in the
 * shared `.git` and goes down to the worktree's entry by the names in `way`, each checked from inside to be the folder with
 * the id given. From there it uses bare names alone, so nothing swapped in above leads it elsewhere. It takes git's own
 * lock on the index (`index.lock`, made new, so never a link), copies the index to `copy`, and waits: each line has it write
 * the copy to a new file and rename that over the index, which replaces a link, with the lock held on. Both keep the time of
 * what they copy (`copyIndex` says why). The end of its input,
 * which the daemon's own end brings too, has it drop the lock. It neither writes the index nor drops a lock once the lock is
 * no longer its own, as when somebody took it for a stale one.
 */
const HOLD_INDEX = `
const { closeSync, constants, fstatSync, futimesSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const [way, copy] = JSON.parse(process.argv[1]);
const idOf = (stat) => stat.dev + ':' + stat.ino;
// By the open file, never by its path, which could be a link by then.
const writeNew = (path, mode, text, { mtimeMs }) => {
  const file = openSync(path, 'wx', mode);
  try {
    writeFileSync(file, text);
    futimesSync(file, Math.floor(mtimeMs) / 1000, Math.floor(mtimeMs) / 1000);
  } finally { closeSync(file); }
};
const say = (word) => writeSync(1, word + '\\n');
const fail = (error) => { say(error.code === 'EEXIST' ? 'index.lock is held' : error.message); process.exit(1); };
let lock;
try {
  for (const [name, id] of way) {
    if (idOf(lstatSync(name, { bigint: true })) !== id) throw new Error(name + ' was swapped for something else');
    process.chdir(name);
    if (idOf(statSync('.', { bigint: true })) !== id) throw new Error(name + ' was swapped for something else');
  }
  lock = openSync('index.lock', constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o666);
} catch (error) { fail(error); }
const held = idOf(fstatSync(lock, { bigint: true }));
const isOurs = () => { try { return idOf(lstatSync('index.lock', { bigint: true })) === held; } catch { return false; } };
const drop = () => { if (isOurs()) unlinkSync('index.lock'); };
try {
  let index;
  try {
    index = openSync('index', constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === 'ELOOP') throw new Error('its index is a link');
    if (error.code !== 'ENOENT') throw error;
  }
  if (index !== undefined) {
    if (!fstatSync(index).isFile()) throw new Error('its index is not a plain file');
    writeNew(copy, 0o600, readFileSync(index), fstatSync(index));
    closeSync(index);
  }
} catch (error) { drop(); fail(error); }
say('held');
process.stdin.on('data', () => {
  const beside = 'index-' + randomUUID();
  try {
    if (!isOurs()) throw new Error('its index.lock was taken away');
    writeNew(beside, 0o666, readFileSync(copy), statSync(copy));
    renameSync(beside, 'index');
  } catch (error) {
    try { unlinkSync(beside); } catch {}
    say(error.message);
    return;
  }
  say('put');
});
process.stdin.once('end', () => { drop(); process.exit(0); });
`;

/** The time of the index file at `path`, in seconds: never rounded up, for `copyIndex`. */
export const indexTime = (path: string): number => Math.floor(statSync(path).mtimeMs) / 1000;

/**
 * Copies the index file `from` to `to`, with its time. Git compares a file's text only if it was saved no earlier than the
 * index was written, to the second: a copy with a later time hides a change saved in the second the index was written in.
 * So does an index git made of another where it couldn't see the files: that one's time is to be given as `time`.
 */
export function copyIndex(from: string, to: string, time = indexTime(from)): void {
  copyFileSync(from, to);
  utimesSync(to, time, time);
}

/** What `task` is given: the environment that has git use the copy, and `put`, which puts the copy in place as it is then. */
interface HeldIndex {
  env: { GIT_INDEX_FILE: string };
  put(): Promise<void>;
}

/** The folders on the way from the shared `.git` to the worktree's own git folder, each by its name there and its id: none for the repo's own checkout. */
async function wayTo(repoRoot: string, worktree: string, commonDir: string, timeoutMs: number): Promise<[name: string, id: string][]> {
  if (samePlace(join(worktree, '.git'), commonDir)) return [];
  const entry = entryNamedBy(worktree, await worktreeEntries(repoRoot, worktree, timeoutMs));
  if (entry === undefined) throw new Error("its .git doesn't name this repo's record of it");
  return [['worktrees', entry.folderId], [basename(entry.path), entry.id]];
}

/**
 * Runs `task` with git's lock held on the index of the repo's worktree at `worktree`, and a copy of that index for git to
 * read and write instead (none where the worktree has no index: git takes that for an empty one). The index stays as it was
 * unless `task` calls `put`. Throws, having changed nothing, when the index is locked, or it or a folder it is in is a link.
 * Each git command of it, and each answer of the process that holds the lock, may take `timeoutMs`.
 */
export async function withHeldIndex<T>(repoRoot: string, worktree: string, task: (index: HeldIndex) => Promise<T>, timeoutMs = UNSAVED_TIMEOUT_MS): Promise<T> {
  const commonDir = await commonDirOf(repoRoot, timeoutMs);
  const way = await wayTo(repoRoot, worktree, commonDir, timeoutMs);
  const scratch = privateFolder('git-index-');
  try {
    const copy = join(scratch, 'index');
    // The daemon's own executable, as Node (it is Electron in the app), with nothing of the daemon's environment.
    const holder = spawn(process.execPath, ['-e', HOLD_INDEX, JSON.stringify([way, copy])], { cwd: commonDir, env: { ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const ended = new Promise<void>((done) => void holder.once('close', done).once('error', done));
    // It may be gone before it is told anything: what it said, or didn't, tells.
    holder.stdin.on('error', () => undefined);
    const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
    const says = async (word: string): Promise<void> => {
      const limit = setTimeout(() => holder.kill('SIGKILL'), timeoutMs);
      const { value } = await lines.next().finally(() => clearTimeout(limit));
      if (value !== word) throw new Error(value ?? 'the process that holds its index ended, which may leave its index.lock there');
    };
    try {
      await says('held');
      return await task({
        env: { GIT_INDEX_FILE: copy },
        put: () => {
          holder.stdin.write('put\n');
          return says('put');
        },
      });
    } finally {
      holder.stdin.end();
      await ended;
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
