// A crew worktree shared by several members, each with paths of its own to write. Members don't commit: the board
// commits each one's own files under its name. It builds the commit's tree from HEAD's and those files alone, as git
// objects, never through the shared index, so nothing anyone staged there gets in; after, only those files' entries in
// the shared index are set to the commit's. The worktree's uncommitted work can be recorded as a tree the same way, and
// put back after a member's git wiped it, through no link an agent swaps in. Git is run without a shell and with hooks off (`runGit`).
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { privateFolder } from './config-copy.ts';
import { filesToBring, withPrivateCheckout, type PrivateCheckout } from './folder-bring.ts';
import { askEach, copyFiles, namesOnDisk, NOT_A_NAME, type FoundFile } from './folder-read.ts';
import { folderIdAt, isPathInside } from './folder-walk.ts';
import { checkCheckoutConfig, filesAt, gitCommand, gitSaid, runGit, WHOLE_INDEX, withCopiesAsIn, type GitResult, type RunGitOptions } from './git.ts';
import { checkRefLinks } from './ref-links.ts';
import { LIST_TAGGED, MAX_GIT_OUTPUT, overlooked, STOP_AT_REPOS, throughSymlink, unsavedReposInside } from './repos-inside.ts';
import { inLine } from './text-words.ts';
import { setTimeout as sleep } from 'node:timers/promises';

/** How long one git call may take. */
const GIT_TIMEOUT_MS = 30_000;

/** How long putting files back in the worktree may take: longer, as ending it part way leaves some in and some not. */
const PUT_TIMEOUT_MS = 10 * GIT_TIMEOUT_MS;

/** How long reading and hashing the changed files may take: longer, as it is for all of them. */
const READ_TIMEOUT_MS = 10 * GIT_TIMEOUT_MS;

/** How many times lost files are checked out for one restore, as some were saved each time, before it stops. */
const PUT_TURNS = 5;

/** The waits between tries while another git holds the shared index's lock. */
const LOCK_DELAYS_MS = [50, 100, 200, 400, 800];

/** The most paths given to one git call. */
const CHUNK = 100;

/** The board's own folder in a worktree, never a member's work. */
const BOARD_DIR = '.agent-board/';

/** A crew member sharing the worktree, and the repo-relative paths it writes (a folder ends in `/`). */
export interface Sharer {
  member: string;
  writes: readonly string[];
}

/** A path as own paths compare it: in one Unicode spelling and one case, as names are on macOS and Windows. */
export const samePath = (path: string) => path.normalize('NFC').toLowerCase();

/**
 * Whether repo-relative file `path` is in `writes`: equal to a file entry or under a folder entry, in any case and
 * either Unicode spelling.
 */
export function ownsPath(writes: readonly string[], path: string): boolean {
  const file = samePath(path);
  return writes.some((entry) => {
    const own = samePath(entry);
    return own.endsWith('/') ? file.startsWith(own) : file === own;
  });
}

/** The member whose writes hold `path`, or null for nobody's. */
export function ownerOf(path: string, sharers: readonly Sharer[]): string | null {
  return sharers.find((sharer) => ownsPath(sharer.writes, path))?.member ?? null;
}

/** Git in the worktree at `dir`, the top of its files. */
const git = (dir: string, args: string[], env?: Record<string, string>, options?: RunGitOptions) => runGit(dir, [filesAt(dir), ...args], GIT_TIMEOUT_MS, env, options);

/** For a read that hashes the worktree's files, which would run their clean filter: the repo's own filters off. */
const FILTERS_OFF: RunGitOptions = { repoFiltersOff: true };


const literal = (file: string) => `:(literal)${file}`;

const chunks = <T>(items: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += CHUNK) out.push(items.slice(at, at + CHUNK));
  return out;
};

const failed = (what: string, stderr: string) => new Error(`${what} failed${stderr ? `: ${stderr}` : ''}`);

/** Git's answer, or throws saying what failed. */
async function must(dir: string, args: string[], what: string, options?: RunGitOptions): Promise<string> {
  const result = await git(dir, args, undefined, options);
  if (!result.ok) throw failed(what, result.stderr);
  return result.stdout;
}

/**
 * The entries of `--name-status --no-renames -z` output (`<status>\0<path>\0`). Its status comes first, so the trimming
 * runGit does can't eat a path's own leading or trailing spaces.
 */
function nameStatus(stdout: string): { status: string; path: string }[] {
  const parts = stdout.split('\0');
  const entries: { status: string; path: string }[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [status, path] = [parts[at], parts[at + 1]];
    if (status === undefined || status === '' || path === undefined) break;
    entries.push({ status, path });
  }
  return entries;
}

/** The entries of `diff-tree --raw --no-abbrev --no-renames -z` output, each with the mode and blob it has `now`. */
const rawChanges = (stdout: string) =>
  nameStatus(stdout).map(({ status: raw, path }) => {
    const [, mode, , blob, status] = raw.split(' ');
    return { status, path, now: `${mode} ${blob}` };
  });

const notBoards = (paths: Iterable<string>) => [...new Set(paths)].filter((path) => !path.startsWith(BOARD_DIR)).sort();

/** Files changed in the worktree against HEAD: tracked ones modified, added or deleted (staged or not) and untracked ones not ignored, and each repo inside it that holds changes or can't be read (`unsavedReposInside`), repo-relative, sorted, never under `.agent-board/`. */
export async function changedFiles(worktree: string): Promise<string[]> {
  const [tracked, untracked, inside] = await Promise.all([
    must(worktree, ['diff', 'HEAD', '--name-status', '--no-renames', '-z', STOP_AT_REPOS, '--'], 'git diff', FILTERS_OFF),
    // `-t` puts a tag before each path, for the same reason as nameStatus.
    must(worktree, ['ls-files', '-t', '-z', '--others', '--exclude-standard'], 'git ls-files'),
    unsavedReposInside(worktree, GIT_TIMEOUT_MS),
  ]);
  const others = untracked
    .split('\0')
    .filter((entry) => entry !== '')
    .map((entry) => entry.slice(2));
  return notBoards([...nameStatus(tracked).map((entry) => entry.path), ...others, ...inside.map((repo) => repo.path)]);
}

/** Why `file` can't be committed or put back, or null when it can. */
async function refusal(worktree: string, file: string): Promise<string | null> {
  // Git lists an untracked repo inside with a slash at its end: its files are its own, so a commit takes nothing of it.
  if (!isPathInside(file.replace(/\/$/, ''))) return `${file} isn't a path in the worktree`;
  if (await throughSymlink(worktree, file)) return `${file} goes through a symbolic link`;
  return null;
}

/** Calls in flight for each worktree, chained so one runs at a time. */
const queues = new Map<string, Promise<unknown>>();

/** Runs `task` once every earlier call for `worktree` has settled. */
function oneAtATime<T>(worktree: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(worktree);
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
  queues.set(key, run);
  const forget = () => {
    if (queues.get(key) === run) queues.delete(key);
  };
  run.then(forget, forget);
  return run;
}

/** Runs `task` with a scratch folder of its own, where no agent can write, deleted after. */
async function withScratch<T>(task: (scratch: string) => Promise<T>): Promise<T> {
  const scratch = privateFolder('crew-tree-');
  try {
    return await task(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Whether the shared index's lock was free, or came free within the waits. */
async function lockFree(worktree: string): Promise<boolean> {
  const path = resolve(worktree, await must(worktree, ['rev-parse', '--git-path', 'index.lock'], 'git rev-parse --git-path'));
  for (const delay of LOCK_DELAYS_MS) {
    if (!existsSync(path)) return true;
    await sleep(delay);
  }
  return !existsSync(path);
}

/** Runs a git call that takes the shared index's lock, again while another git holds it: its result, or 'locked'. */
async function pastTheLock(run: () => Promise<GitResult>): Promise<GitResult | 'locked'> {
  for (const delay of [...LOCK_DELAYS_MS, undefined]) {
    const result = await run();
    if (result.ok || !/index\.lock/.test(result.stderr)) return result;
    if (delay === undefined) break;
    await sleep(delay);
  }
  return 'locked';
}

/** A tree entry: its mode as a raw tree spells it (`40000` for a folder) and its object id. */
interface Entry {
  mode: string;
  id: string;
}

/** A path as `hash-object --stdin-paths` reads it: quoted, as it may hold a line's end or start with a quote. */
const quoted = (path: string) => `"${path.replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}"`;

/** A worktree whose files are being hashed from copies: its own `.git` folder, the environment git takes them in (`withCopiesAsIn`), and the time it must be done by. */
interface Hashing {
  worktree: string;
  gitDir: string;
  env: Record<string, string>;
  until: number;
  /** Whether the blobs are written to the object store, for a record; not for files that are only compared, whose text would outlive them there. */
  write: boolean;
}

/**
 * The blob of each of `files` of `folder`, one of the daemon's own, written to the worktree's object store with `write`. Git runs there,
 * told which repo it is for, so the attributes there choose the filters by the files' paths, as `git add` would. With
 * `asTheyAre`, there are none.
 */
async function hashCopies({ worktree, gitDir, env, until, write }: Hashing, folder: string, files: readonly string[], asTheyAre = false): Promise<string[]> {
  if (files.length === 0) return [];
  const args = ['-C', folder, `--git-dir=${gitDir}`, filesAt(folder), 'hash-object', ...(write ? ['-w'] : []), ...(asTheyAre ? ['--no-filters'] : []), '--stdin-paths'];
  const hashed = await runGit(worktree, args, Math.max(until - Date.now(), 1), env, { input: files.map((file) => `${quoted(file)}\n`).join(''), maxBuffer: 1024 * 1024 + 100 * files.length });
  if (!hashed.ok) throw failed('git hash-object', gitSaid(hashed, READ_TIMEOUT_MS));
  const ids = hashed.stdout.split('\n');
  if (ids.length !== files.length) throw new Error(`git hash-object gave ${ids.length} ids for ${files.length} files`);
  return ids;
}

/** What a path comes to in a new tree: its entry, null for none, or 'folder' for one that is a folder now, which keeps only a submodule's. */
type Change = Entry | null | 'folder';

/**
 * What each of `files` is in the worktree now, its blob written to the object store with `write`. One that is neither a
 * file nor a folder, as a pipe or a socket, is left out, to keep what the tree had. One that may not be read throws with
 * `write`, and is 'unreadable' without.
 *
 * Git doesn't read the worktree: it would follow a link that stands where a folder of the path was, out of it, and one
 * put there after any check. It hashes copies, made through no link (`copyFiles`), as many at a time as the disk they may
 * take up holds. A file behind a link is gone, as it is to git, which records the link itself: its name may be the link's
 * own in another case, on a disk that takes the two for one. With `refuseLinks`, for files checked to be through none, a
 * link there by now throws.
 */
async function worktreeBlobs(worktree: string, files: readonly string[], scratch: string, write: true, refuseLinks: boolean): Promise<Map<string, Change>>;
async function worktreeBlobs(worktree: string, files: readonly string[], scratch: string, write: false): Promise<Map<string, Change | 'unreadable'>>;
async function worktreeBlobs(worktree: string, files: readonly string[], scratch: string, write: boolean, refuseLinks = false): Promise<Map<string, Change | 'unreadable'>> {
  const id = folderIdAt(worktree);
  if (id === undefined) throw new Error('the worktree is not a folder');
  const blobs = new Map<string, Change | 'unreadable'>();
  // Git lists a repo inside the worktree that it doesn't track as a folder, with a slash at its end.
  let left = files.filter((file) => !file.endsWith('/'));
  if (left.length === 0) return blobs;
  const gitDir = await must(worktree, ['rev-parse', '--absolute-git-dir'], 'git rev-parse');
  const until = Date.now() + READ_TIMEOUT_MS;
  const keyOf = await namesOnDisk(await mkdtemp(join(scratch, 'names-')), left);
  const done = await withCopiesAsIn(
    worktree,
    async (env) => {
      while (left.length > 0) {
        const copies = await mkdtemp(join(scratch, 'copies-'));
        const found = await copyFiles(worktree, id, left, copies, keyOf, gitCommand('.', [`--git-dir=${gitDir}`, filesAt('.')], env), until, write);
        for (const [file, change] of await foundBlobs({ worktree, gitDir, env, until, write }, found, copies, refuseLinks)) blobs.set(file, change);
        await rm(copies, { recursive: true });
        left = left.filter((file) => !found.has(file));
      }
      return blobs;
    },
    GIT_TIMEOUT_MS,
  );
  if ('error' in done) throw new Error(done.error);
  return done;
}

/** What each file of `found` is (`worktreeBlobs`), those copied to `copies` hashed. */
async function foundBlobs(hashing: Hashing, found: Map<string, FoundFile>, copies: string, refuseLinks: boolean): Promise<Map<string, Change | 'unreadable'>> {
  const blobs = new Map<string, Change | 'unreadable'>();
  const links: { file: string; text: string }[] = [];
  const byCopy = new Map<string, { file: string; mode: string }[]>();
  for (const [file, what] of found) {
    if (refuseLinks && (what.is === 'link' || what.is === 'behind a link')) throw new Error(`${file} goes through a symbolic link`);
    if (what.is === 'link') links.push({ file, text: what.text });
    else if (what.is === 'file' || what.is === 'program') {
      const mode = what.is === 'program' ? '100755' : '100644';
      if ('blob' in what) blobs.set(file, { mode, id: what.blob });
      else {
        if (!byCopy.has(what.copy)) byCopy.set(what.copy, []);
        byCopy.get(what.copy)!.push({ file, mode });
      }
    } else if (what.is === 'folder' || what.is === 'unreadable') blobs.set(file, what.is);
    else if (what.is !== 'other') blobs.set(file, null);
  }
  for (const [copy, regular] of byCopy) {
    const ids = await hashCopies(hashing, copy, regular.map(({ file }) => file));
    regular.forEach(({ file, mode }, at) => blobs.set(file, { mode, id: ids[at]! }));
  }
  const texts = await hashCopies(hashing, join(copies, 'links'), links.map(({ text }) => basename(text)), true);
  links.forEach(({ file }, at) => blobs.set(file, { mode: '120000', id: texts[at]! }));
  return blobs;
}

/** The entries of tree `id`, by name. */
async function treeEntries(worktree: string, id: string): Promise<Map<string, Entry>> {
  const entries = new Map<string, Entry>();
  for (const line of (await must(worktree, ['ls-tree', '-z', id], 'git ls-tree')).split('\0')) {
    const [, mode, object, name] = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(line) ?? [];
    if (mode !== undefined && object !== undefined && name !== undefined) entries.set(name, { mode: mode.replace(/^0+/, ''), id: object });
  }
  return entries;
}

/** Writes a tree of `entries` to the object store, in git's order (a folder sorts as its name and a slash). */
async function writeTreeObject(worktree: string, entries: Map<string, Entry>, scratch: string): Promise<string> {
  const key = (name: string, entry: Entry) => Buffer.from(entry.mode === '40000' ? `${name}/` : name);
  const sorted = [...entries].sort(([a, x], [b, y]) => Buffer.compare(key(a, x), key(b, y)));
  const body = Buffer.concat(sorted.flatMap(([name, entry]) => [Buffer.from(`${entry.mode} ${name}\0`), Buffer.from(entry.id, 'hex')]));
  const file = join(scratch, `tree-${Math.random().toString(36).slice(2)}`);
  await writeFile(file, body);
  return must(worktree, ['hash-object', '-w', '-t', 'tree', '--', file], 'git hash-object -t tree');
}

/**
 * Tree `base` with `changes` made to it (each path's `Change`), written to the object store:
 * the new tree's id, or null for a folder left empty. Only the folders a change is in are read and written again.
 */
async function changedTree(worktree: string, base: string | null, changes: Map<string, Change>, scratch: string, root = true): Promise<string | null> {
  const entries = base === null ? new Map<string, Entry>() : await treeEntries(worktree, base);
  const inFolders = new Map<string, Map<string, Change>>();
  for (const [path, entry] of changes) {
    const slash = path.indexOf('/');
    if (slash < 0) {
      if (entry === 'folder' && ['160000', '40000'].includes(entries.get(path)?.mode ?? '')) continue;
      if (entry === null || entry === 'folder') entries.delete(path);
      else entries.set(path, entry);
      continue;
    }
    const folder = path.slice(0, slash);
    if (!inFolders.has(folder)) inFolders.set(folder, new Map());
    inFolders.get(folder)!.set(path.slice(slash + 1), entry);
  }
  for (const [folder, under] of inFolders) {
    const had = entries.get(folder);
    const id = await changedTree(worktree, had?.mode === '40000' ? had.id : null, under, scratch, false);
    if (id !== null) entries.set(folder, { mode: '40000', id });
    else if (had?.mode === '40000') entries.delete(folder);
  }
  return entries.size === 0 && !root ? null : writeTreeObject(worktree, entries, scratch);
}

/** HEAD's tree with each of `files` as the worktree has it now (`worktreeBlobs`), written to the object store (refs and indexes untouched). */
async function treeWith(worktree: string, head: string, files: readonly string[], scratch: string, refuseLinks: boolean): Promise<string> {
  const base = await must(worktree, ['rev-parse', '--verify', `${head}^{tree}`], 'git rev-parse');
  return (await changedTree(worktree, base, await worktreeBlobs(worktree, files, scratch, true, refuseLinks), scratch))!;
}

/** What a board commit came to: the commit, nothing to commit, or why it failed. */
export type BoardCommit = { commit: string } | { nothing: true } | { error: string };

/**
 * Commits exactly `files` (repo-relative; each a change in the worktree, deletions included) on `branch`, authored as
 * `author`, from HEAD's tree and those files alone: whatever is staged in the shared index stays out, and stays staged.
 * After, the shared index's entries for those files are set to the new commit's. A file outside the worktree or through
 * a symbolic link is refused, and the branch is moved only from the HEAD the commit was made on. Calls for one worktree
 * run one at a time.
 */
export function commitPaths(options: { worktree: string; branch: string; files: readonly string[]; author: string; message: string }): Promise<BoardCommit> {
  return oneAtATime(options.worktree, () => withScratch((scratch) => commitNow(options, scratch)));
}

async function commitNow({ worktree, branch, files: given, author, message }: Parameters<typeof commitPaths>[0], scratch: string): Promise<BoardCommit> {
  const files = [...new Set(given)].sort();
  if (files.length === 0) return { nothing: true };
  for (const file of files) {
    const why = await refusal(worktree, file);
    if (why !== null) return { error: `couldn't commit: ${why}` };
  }
  if (!(await lockFree(worktree))) return { error: "couldn't commit: index.lock is held" };
  const head = await git(worktree, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (!head.ok) return { error: "couldn't commit: the worktree has no HEAD commit" };
  let tree: string;
  try {
    tree = await treeWith(worktree, head.stdout, files, scratch, true);
  } catch (error) {
    return { error: `couldn't commit: ${(error as Error).message}` };
  }
  const before = await git(worktree, ['rev-parse', `${head.stdout}^{tree}`]);
  if (before.ok && before.stdout === tree) return { nothing: true };

  const env = { GIT_AUTHOR_NAME: author, ...(await fallbackIdentity(worktree)) };
  const commit = await git(worktree, ['commit-tree', tree, '-p', head.stdout, '-m', message, '--no-gpg-sign'], env);
  if (!commit.ok) return { error: `couldn't commit: ${failed('git commit-tree', commit.stderr).message}` };
  try {
    await checkRefLinks(worktree, [`refs/heads/${branch}`]);
  } catch (error) {
    return { error: `couldn't commit: ${(error as Error).message}` };
  }
  const moved = await git(worktree, ['update-ref', '-m', message, `refs/heads/${branch}`, commit.stdout, head.stdout]);
  if (!moved.ok) return { error: `couldn't commit: ${branch} moved, or isn't where HEAD is, while the commit was made` };

  for (const chunk of chunks(files)) {
    // The reset hashes each file again to set its index entry: with the repo's filters off, as the commit stored it.
    const reset = await pastTheLock(() => git(worktree, ['reset', '-q', commit.stdout, '--', ...chunk.map(literal)], undefined, FILTERS_OFF));
    if (reset === 'locked' || !reset.ok) {
      const why = reset === 'locked' ? 'index.lock is held' : failed('git reset', reset.stderr).message;
      return { error: `committed ${commit.stdout} on ${branch}, but the shared index is stale: ${why}` };
    }
  }
  return { commit: commit.stdout };
}

/** A committer (and author email) for a repo that has no identity of its own configured. */
async function fallbackIdentity(worktree: string): Promise<Record<string, string>> {
  const [name, email] = await Promise.all([git(worktree, ['config', 'user.name']), git(worktree, ['config', 'user.email'])]);
  return {
    ...(name.ok && name.stdout !== '' ? {} : { GIT_COMMITTER_NAME: 'agent-board' }),
    ...(email.ok && email.stdout !== '' ? {} : { GIT_AUTHOR_EMAIL: 'crew@agent-board.test', GIT_COMMITTER_EMAIL: 'crew@agent-board.test' }),
  };
}

/** The worktree's state now as a tree: HEAD's, with every changed file as the worktree has it. */
const workTree = (worktree: string, scratch: string) =>
  changedFiles(worktree).then((files) => treeWith(worktree, 'HEAD', files, scratch, false));

/**
 * Records the worktree's uncommitted work (untracked files not ignored included, `.agent-board/` left out) as a git
 * tree, moving no ref and touching no index. Resolves the tree id.
 */
export function recordWork(worktree: string): Promise<string> {
  return oneAtATime(worktree, () => withScratch((scratch) => workTree(worktree, scratch)));
}

/** Whether the disk `worktree` is on takes names that differ only in case for one, as macOS's does: its `.git` is there in capitals too. */
export async function diskIgnoresCase(worktree: string): Promise<boolean> {
  const [own, capitals] = await Promise.all(['.git', '.GIT'].map((name) => lstat(join(worktree, name)).catch(() => undefined)));
  return own !== undefined && capitals !== undefined && own.dev === capitals.dev && own.ino === capitals.ino;
}

/** The errors that say nothing is at a path, through no link. */
const NOTHING_THERE = ['ENOENT', 'ENOTDIR', 'ELOOP', ...NOT_A_NAME];

/**
 * The disk's own id of what is at each of `paths` in `folder`, for those where something is, through no link: the same for
 * all the names it takes for one. Asked, as a disk folds more letters than those in another case. Throws where it can't
 * tell.
 */
async function diskIds(folder: string, paths: Iterable<string>): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const inside = [...new Set(paths)].filter(isPathInside);
  const behindLink = new Set<string>();
  await askEach([...new Set(inside.map((path) => dirname(path)))], async (above) => {
    if (await throughSymlink(folder, above)) behindLink.add(above);
  });
  await askEach(inside, async (path) => {
    if (behindLink.has(dirname(path))) return;
    const found = await lstat(join(folder, path), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (!NOTHING_THERE.includes(error.code ?? '')) throw new Error(`couldn't look at ${inLine(path)}: ${error.code}`);
      return undefined;
    });
    if (found !== undefined) ids.set(path, `${found.dev}:${found.ino}`);
  });
  return ids;
}

/**
 * Tells which of `paths` is the same file as one of `others`, by one name or by two the disk takes for one, given their
 * `ids` (`diskIds`). A hard link is another file with the same id, by a name of its own in its folder's listing: two that
 * are listed are two files. Where one isn't, as it is spelled, that can't be told, and they count as the same.
 */
type SameFile = (others: Iterable<string>) => (path: string) => string | undefined;

async function sameFiles(folder: string, ids: ReadonlyMap<string, string>): Promise<SameFile> {
  const count = new Map<string, number>();
  for (const id of ids.values()) count.set(id, (count.get(id) ?? 0) + 1);
  const sharing = [...ids].filter(([, id]) => count.get(id)! > 1).map(([path]) => path);
  /** Each folder's own id, as it may have two names too, and the names in it. */
  const listings = new Map<string, { id: string; names: Set<string> }>();
  await askEach([...new Set(sharing.map((path) => dirname(path)))], async (above) => {
    try {
      const { dev, ino } = await lstat(join(folder, above), { bigint: true });
      listings.set(above, { id: `${dev}:${ino}`, names: new Set((await readdir(join(folder, above))).map((name) => name.normalize('NFC'))) });
    } catch {
      // Not listed: none of its names can be told.
    }
  });
  const listedAs = (path: string) => {
    const [listing, name] = [listings.get(dirname(path)), basename(path).normalize('NFC')];
    return listing?.names.has(name) ? `${listing.id}/${name}` : undefined;
  };
  return (others) => {
    const byId = new Map<string, { any: string; unlisted?: string; listed: Map<string, string> }>();
    for (const other of others) {
      const [id, name] = [ids.get(other), listedAs(other)];
      if (id === undefined) continue;
      const same = byId.get(id) ?? { any: other, listed: new Map<string, string>() };
      byId.set(id, same);
      if (name === undefined) same.unlisted = other;
      else same.listed.set(name, other);
    }
    return (path) => {
      const [same, name] = [byId.get(ids.get(path) ?? ''), listedAs(path)];
      return name === undefined ? same?.any : (same?.listed.get(name) ?? same?.unlisted);
    };
  };
}

/** The files of HEAD, each with its mode and blob, as `rawChanges` writes them. */
async function headFiles(worktree: string): Promise<Map<string, string>> {
  const listed = await must(worktree, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'], 'git ls-tree', { maxBuffer: MAX_GIT_OUTPUT });
  return new Map([...listed.matchAll(/(\d+) \w+ ([0-9a-f]+)\t([^\0]+)/g)].map(([, mode, blob, path]) => [path!, `${mode} ${blob}`]));
}

/** A recorded file that is left as it is, though it isn't as recorded, and why it is. */
export interface KeptFile {
  path: string;
  why: string;
}

/** What a record lost, and what else of it isn't there but is left alone; `unchecked` is why that couldn't all be told, if so. */
export interface LostWork {
  files: string[];
  kept: KeptFile[];
  unchecked?: string;
}

/** The lost files, those the record deleted that are back, as HEAD has them, where one of the lost has to go, and the rest of what it changed; `unread` is why the files git's diff doesn't tell of couldn't be read, if so. */
interface Lost {
  files: string[];
  inWay: string[];
  rest: Rest[];
  unread: string | undefined;
}

/** A file the record changed that is not to be put back: its mode and blob there (none where the record deleted it), and why it is left if it isn't so now. */
interface Rest extends KeptFile {
  now: string | undefined;
}

/** Of `deleted`, those that stand where one of `files`, or a folder of one, has to go: a file is now a folder there, or a folder a file. */
function inTheWay(files: readonly string[], deleted: readonly string[]): string[] {
  /** Each path, and the folders it is in. */
  const withFolders = (paths: readonly string[]) => new Set(paths.flatMap((path) => path.split('/').map((_, at, parts) => parts.slice(0, at + 1).join('/'))));
  const wanted = withFolders(files);
  const all = new Set(files);
  return deleted.filter((path) => wanted.has(path) || [...withFolders([path])].some((each) => all.has(each)));
}

/**
 * What a record lost since: each file it changed against `base` (the commit HEAD was at when it was made), deletions
 * aside, that is now as HEAD has it, and that HEAD hasn't changed since `base`. Newer work in a file, and a file
 * committed since, are not lost, under any name the disk takes for the same; nor is such a file ever among those in the way.
 *
 * Git's diff doesn't tell of two kinds of file, which are read here: one it is told not to look at, which is newer work
 * unless it is as HEAD has it, and one the record added that is there and that git ignores by now, which is always newer
 * work, as HEAD has none. One that can't be read counts as newer work, and so do all of them when the reading fails.
 */
async function lostNow(worktree: string, tree: string, base: string, scratch: string): Promise<Lost> {
  const [recorded, changed, moved, tagged, sameOnDisk] = await Promise.all([
    must(worktree, ['diff-tree', '-r', '--raw', '--no-abbrev', '--no-renames', '-z', `${base}^{tree}`, tree], 'git diff-tree'),
    changedFiles(worktree),
    filesBetween(worktree, base, 'HEAD'),
    must(worktree, LIST_TAGGED, 'git ls-files', { maxBuffer: MAX_GIT_OUTPUT }),
    diskIgnoresCase(worktree),
  ]);
  const entries = rawChanges(recorded);
  const newer = [...changed, ...moved];
  const flagged = overlooked(tagged);
  const named = [...newer, ...entries.map((entry) => entry.path)];
  const keyOf = sameOnDisk ? await namesOnDisk(await mkdtemp(join(scratch, 'names-')), named.map(samePath)) : undefined;
  /** A path by the names the disk takes for one, for a file that is gone, and has no id. */
  const onDisk = (path: string) => (keyOf === undefined ? path : samePath(path).split('/').map(keyOf).join('/'));
  const newerNames = new Set(newer.map(onDisk));
  const others = entries.filter(({ path }) => !newerNames.has(onDisk(path)));
  const ids = await diskIds(worktree, [...named, ...flagged]);

  const added = others.filter(({ status, path }) => status === 'A' && ids.has(path)).map((entry) => entry.path);
  const itsIds = new Set(others.map(({ path }) => ids.get(path)));
  const unseen = flagged.filter((path) => ids.has(path) && itsIds.has(ids.get(path)));
  const head = added.length + unseen.length > 0 ? await headFiles(worktree) : new Map<string, string>();
  // An added file may be one of HEAD's by another name, which has as many folders.
  const depth = (path: string) => path.split('/').length;
  const depths = new Set(added.map(depth));
  for (const [path, id] of await diskIds(worktree, [...head.keys()].filter((path) => depths.has(depth(path))))) ids.set(path, id);

  const same = await sameFiles(worktree, ids);
  const [asNewer, asHeads] = [same(newer), same(head.keys())];
  const ignored = new Set(added.filter((path) => asHeads(path) === undefined));
  let unread: string | undefined;
  const found = await worktreeBlobs(worktree, [...new Set([...unseen, ...ignored])], scratch, false).catch((error: Error) => {
    unread = error.message;
    return new Map<string, Change>();
  });
  const textOf = (path: string) => textIn(found, path);
  const asEdited = same(unseen.filter((path) => textOf(path) !== head.get(path)));

  const [movedNames, asMoved] = [new Set(moved.map(onDisk)), same(moved)];
  /** Why a file is left as it is, or undefined for one that is as HEAD has it. */
  const whyLeft = (path: string): string | undefined => {
    if (movedNames.has(onDisk(path)) || asMoved(path) !== undefined) return 'a commit changed it since';
    if (newerNames.has(onDisk(path)) || asNewer(path) !== undefined) return 'it was changed since';
    if (asEdited(path) !== undefined) return 'git is told to overlook changes to it';
    // Gone by now, or a folder: nothing of it is written over, as a restore stops at what is in the way.
    return ignored.has(path) && textOf(path) !== null && textOf(path) !== 'folder' ? "git doesn't show changes to it now" : undefined;
  };
  const left = new Map(entries.map(({ path }) => [path, whyLeft(path)]));
  const asHead = entries.filter(({ path }) => left.get(path) === undefined);
  // A file renamed to a name the disk takes for the same is recorded under both, as the disk finds it at either: only the new one counts.
  // By name, not by id, which a hard link shares: that is a file of its own.
  const oneFile = ({ now, path }: { now: string; path: string }) => `${now} ${onDisk(path)}`;
  const renamed = new Map(entries.filter((entry) => entry.status === 'A').map((entry) => [oneFile(entry), entry.path]));
  const texts = entries.filter((entry) => entry.status !== 'D' && (renamed.get(oneFile(entry)) ?? entry.path) === entry.path);
  const files = notBoards(texts.filter(({ path }) => left.get(path) === undefined).map((entry) => entry.path));
  const inWay = inTheWay(files, notBoards(asHead.filter((entry) => entry.status === 'D').map((entry) => entry.path)));

  // Of a file the record has under another name too, its old name's deletion says nothing.
  const [textNames, asText] = [new Set(texts.map(({ path }) => onDisk(path))), same(texts.map((entry) => entry.path))];
  const back = entries.filter(({ status, path }) => status === 'D' && ids.has(path) && !textNames.has(onDisk(path)) && asText(path) === undefined);
  const [putBack, going] = [new Set(files), new Set(inWay)];
  const rest = new Map<string, Rest>([
    ...texts.filter(({ path }) => !putBack.has(path)).map(({ path, now }) => [path, { path, now, why: left.get(path) ?? '' }] as const),
    ...back.filter(({ path }) => !going.has(path)).map(({ path }) => [path, { path, now: undefined, why: 'the record deleted it, and it is back' }] as const),
  ]);
  return { files, inWay, rest: notBoards([...rest.keys()]).map((path) => rest.get(path)!), unread };
}

/** The mode and blob of `path` in `blobs`, as `rawChanges` writes them; null for a file that is gone, undefined for a pipe or the like. */
function textIn(blobs: ReadonlyMap<string, Change | 'unreadable'>, path: string): string | null | undefined {
  const now = blobs.get(path);
  return now === undefined || now === null || typeof now === 'string' ? now : `${now.mode} ${now.id}`;
}

/** Those of `rest` that aren't as recorded. It never throws: files are lost whether or not the others can be named. */
async function leftAlone(worktree: string, { rest, unread }: Pick<Lost, 'rest' | 'unread'>, scratch: string): Promise<Omit<LostWork, 'files'>> {
  let found: Map<string, Change | 'unreadable'>;
  try {
    found = await worktreeBlobs(worktree, rest.map((file) => file.path), scratch, false);
  } catch (error) {
    return { kept: [], unchecked: unread ?? (error as Error).message };
  }
  const kept = rest.flatMap(({ path, now, why }) => {
    const text = textIn(found, path);
    if (text === 'unreadable') return [{ path, why: "it can't be read" }];
    if (now === undefined) return text === null || text === 'folder' ? [] : [{ path, why }];
    if (text === now) return [];
    return [{ path, why: text === null && why === 'it was changed since' ? 'it was deleted since' : why }];
  });
  return { kept, ...(unread !== undefined && { unchecked: unread }) };
}

/** The files `restoreWork` would put back from record `tree`, made with HEAD at `base`, and those it would leave. */
export function lostWork(worktree: string, tree: string, base: string): Promise<LostWork> {
  return oneAtATime(worktree, () =>
    withScratch(async (scratch) => {
      const lost = await lostNow(worktree, tree, base, scratch);
      return { files: lost.files, ...(await leftAlone(worktree, lost, scratch)) };
    }),
  );
}

/** What `restoreWork` did: the files it put back, those it left as they are, if any (`LostWork`), and what it says of old ones it could not delete, if any. */
export interface RestoredWork {
  files: string[];
  kept?: KeptFile[];
  unchecked?: string;
  left?: string;
}

/**
 * Checks `files` of `tree` out in the folder `made`, with the environment `env`: git reads and writes the index at `index`,
 * made here, and never the shared one. Attributes are those of `tree`, which the files were recorded under. Resolves to
 * why it could not.
 */
async function checkOutApart(worktree: string, tree: string, files: readonly string[], { made, index }: { made: string; index: string }, env: Record<string, string>): Promise<Error | undefined> {
  const run = (args: string[]) => git(worktree, [...WHOLE_INDEX, filesAt(made), ...args], { ...env, GIT_INDEX_FILE: index });
  const read = await run(['read-tree', tree]);
  if (!read.ok) return failed('git read-tree', gitSaid(read, GIT_TIMEOUT_MS));
  for (const chunk of chunks(files)) {
    const restore = await run(['restore', `--source=${tree}`, '--worktree', '--', ...chunk.map(literal)]);
    if (!restore.ok) return failed('git restore', gitSaid(restore, GIT_TIMEOUT_MS));
  }
  return undefined;
}

/** How many files and links are in `folder` and the folders in it, through no link. */
async function filesIn(folder: string): Promise<number> {
  let count = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) count += entry.isDirectory() ? await filesIn(join(folder, entry.name)) : 1;
  return count;
}

/**
 * Two of `files`, which git checked out in the folder `made`, that can't both be on this disk, if any: git leaves only one,
 * and says nothing. It takes their names for one, or that of a file for a folder of the other. Each of `repos`, the repos
 * inside, is a folder, but one that holds only its own files: another's would be written among them. Those that aren't in
 * `made` are to be beside the others where they go, and are taken for no other's.
 */
export async function clashIn(made: string, files: readonly string[], repos: readonly string[] = []): Promise<[string, string] | undefined> {
  const withFolders = [...files, ...repos].flatMap((path) => path.split('/').map((_, at, names) => names.slice(0, at + 1).join('/')));
  const ids = await diskIds(made, withFolders);
  const nameOf = (path: string) => ids.get(path) ?? path;
  const byName = new Map<string, string>();
  for (const file of files) {
    const other = byName.get(nameOf(file));
    if (other !== undefined) return [other, file];
    byName.set(nameOf(file), file);
  }
  const reposByName = new Map<string, string>();
  for (const repo of repos) {
    const other = reposByName.get(nameOf(repo)) ?? byName.get(nameOf(repo));
    if (other !== undefined) return [other, repo];
    reposByName.set(nameOf(repo), repo);
  }
  for (const path of [...files, ...repos]) {
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) {
      const other = byName.get(nameOf(folder)) ?? reposByName.get(nameOf(folder));
      if (other !== undefined) return [other, path];
    }
  }
  return undefined;
}

/** Why git can't check out the two that `clashIn` found. */
export const whyClash = ([one, other]: readonly [string, string]) => `${one} and ${other} are the same name on this disk, so git can check out only one of them`;

/** Whether git left each of `files` in the folder `made`, through no link, and nothing else: two whose names are one to the disk leave one. */
async function holdsAll(made: string, files: readonly string[]): Promise<boolean> {
  for (const file of files) {
    const found = await lstat(join(made, file)).catch(() => undefined);
    if (found === undefined || found.isDirectory() || (await throughSymlink(made, dirname(file)))) return false;
  }
  return (await filesIn(made)) === files.length;
}

/**
 * Puts back, in the worktree only, the recorded version of each file record `tree` (as `recordWork` resolved it, with
 * HEAD at `base`) lost since (`lostWork`). Refuses (rejects, writing nothing) a file through a symbolic link, and
 * the whole restore when the repo's own config names a filter (`checkCheckoutConfig`), whose `smudge` writing
 * the files would run as the daemon; git runs with that check's pins, and the restore fails, saying so and writing
 * nothing, when the config named a program no pin held by the time git was done.
 *
 * Git checks the files out in a folder of the daemon's own, and `filesToBring` puts them in the worktree, all or none:
 * git's checkout there would follow a link an agent swaps in for a folder meanwhile, and write over what somebody saves.
 * HEAD's version of a file the record deleted goes only where one of them has to stand in its place (`Lost`).
 * A file saved while git ran is left as it is, and one saved as they are put back stops them all. Nothing is deleted by
 * its path from what git checked out, as the record may hold a link to anywhere: without a file saved meanwhile, the rest
 * are checked out anew, `PUT_TURNS` times at most. Refused too is a record two of whose
 * names are one to the disk, as git leaves only one of them, but for a file renamed from one to the other (`lostNow`).
 */
export function restoreWork(worktree: string, tree: string, base: string): Promise<RestoredWork> {
  return oneAtATime(worktree, () => withScratch((scratch) => restoreNow(worktree, tree, base, scratch)));
}

async function restoreNow(worktree: string, tree: string, base: string, scratch: string): Promise<RestoredWork> {
  const checked = await checkCheckoutConfig(worktree, 'put the work back', { trees: [tree], worktree: true });
  if ('refused' in checked) throw new Error(checked.refused);
  const id = folderIdAt(worktree);
  if (id === undefined) throw new Error("couldn't put the work back: the worktree is not a folder");
  let { files, inWay, rest, unread } = await lostNow(worktree, tree, base, scratch);
  const leaves = async () => {
    const { kept, unchecked } = await leftAlone(worktree, { rest, unread }, scratch);
    return { ...(kept.length > 0 && { kept }), ...(unchecked !== undefined && { unchecked }) };
  };
  let leaving: Omit<RestoredWork, 'files'> = {};
  const refuseLinks = async () => {
    for (const file of files) {
      const why = await refusal(worktree, file);
      if (why !== null) throw new Error(`couldn't put the work back: ${why}`);
    }
  };
  await refuseLinks();
  /** Puts back `files`; or, when some of them, or of those in their way, were saved by the time git had checked them out, only looks anew at what is lost. */
  const putBack = async (checkout: PrivateCheckout): Promise<RestoredWork | undefined> => {
    const why = await checkOutApart(worktree, tree, files, checkout, checked.env);
    // Said first, however the checkout went: a program the config came to name may have run, and be why it failed.
    const changed = await checked.after();
    if (changed !== undefined) throw new Error(`${changed}${why === undefined ? '' : ` (and the restore: ${why.message})`}`);
    if (why !== undefined) throw why;
    if (!(await holdsAll(checkout.made, files))) {
      const clash = await clashIn(checkout.made, files);
      throw new Error(`couldn't put the work back: ${clash === undefined ? 'git did not check out each of its files' : whyClash(clash)}`);
    }
    const bring = filesToBring(worktree, id, { made: checkout.made, gone: inWay, lists: checkout.lists }, PUT_TIMEOUT_MS);
    // Before what is lost is read again, so a file saved after that is seen to have changed, and stops this.
    await bring.look();
    await refuseLinks();
    const now = await lostNow(worktree, tree, base, scratch);
    const names = (lost: Omit<Lost, 'unread'>) => [lost.files, lost.inWay, lost.rest.map((file) => file.path)].map((paths) => paths.join('\0')).join('\0\0');
    if (names(now) !== names({ files, inWay, rest })) {
      ({ files, inWay, rest, unread } = now);
      return undefined;
    }
    const left = await bring.put().catch((error: Error & { changed?: boolean }) => {
      throw new Error(`couldn't put the work back${error.changed === false ? '' : ', though some of it may be by now'}: ${error.message}`);
    });
    return { files, ...leaving, ...(left !== '' && { left }) };
  };
  for (let turn = 1; files.length > 0; turn += 1) {
    if (turn > PUT_TURNS) throw new Error(`couldn't put the work back: some of it was saved anew each of the ${PUT_TURNS} times it was checked out; try again once the files are left alone`);
    // Not after the last look at what is lost: that is as near to the put as can be.
    leaving = await leaves();
    const restored = await withPrivateCheckout(putBack);
    if (restored !== undefined) return restored;
  }
  return { files, ...(await leaves()) };
}

/** The commit `refs/heads/<branch>` points at, or null. */
export async function branchHead(worktree: string, branch: string): Promise<string | null> {
  const head = await git(worktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return head.ok && head.stdout !== '' ? head.stdout : null;
}

/** Files changed between two commits, or two trees (as `recordWork` resolves them). */
export async function filesBetween(worktree: string, from: string, to: string): Promise<string[]> {
  const diff = await must(worktree, ['diff', '--name-status', '--no-renames', '-z', from, to, '--'], 'git diff');
  return [...new Set(nameStatus(diff).map((entry) => entry.path))].sort();
}

/** What a crew loop does to a shared crew worktree, as one thing it can be given (and a test can fake). */
export interface SharedWorktree {
  /** The files changed in the worktree against HEAD (`changedFiles`). */
  changed(worktree: string): Promise<string[]>;
  /** Whether a part of a repo-relative path is a symbolic link (`throughSymlink`). */
  throughSymlink(worktree: string, path: string): Promise<boolean>;
  /** Commits exactly some files under a member's name (`commitPaths`). */
  commit(options: { worktree: string; branch: string; files: readonly string[]; author: string; message: string }): Promise<BoardCommit>;
  /** Records the uncommitted work as a tree (`recordWork`). */
  record(worktree: string): Promise<string>;
  /** What a record lost since, made with HEAD at `base` (`lostWork`). */
  lost(worktree: string, tree: string, base: string): Promise<LostWork>;
  /** Puts back what a record lost (`restoreWork`). */
  restore(worktree: string, tree: string, base: string): Promise<RestoredWork>;
  /** The commit a branch points at, or null (`branchHead`). */
  head(worktree: string, branch: string): Promise<string | null>;
  /** The files changed between two commits or trees (`filesBetween`). */
  between(worktree: string, from: string, to: string): Promise<string[]>;
}

/** The shared worktree, done with git. */
export const gitSharedWorktree: SharedWorktree = {
  changed: changedFiles,
  throughSymlink,
  commit: commitPaths,
  record: recordWork,
  lost: lostWork,
  restore: restoreWork,
  head: branchHead,
  between: filesBetween,
};

/** The tools whose PostToolUse payload names the file they edited, and the field it is in. */
const EDIT_TOOLS: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };

/** The files a Claude Code PostToolUse hook payload says were edited: absolute paths only; [] for any other tool. */
export function editedFiles(payload: Record<string, unknown>): string[] {
  const field = typeof payload.tool_name === 'string' && Object.hasOwn(EDIT_TOOLS, payload.tool_name) ? EDIT_TOOLS[payload.tool_name] : undefined;
  const input = payload.tool_input;
  if (field === undefined || typeof input !== 'object' || input === null) return [];
  const path = (input as Record<string, unknown>)[field];
  return typeof path === 'string' && isAbsolute(path) ? [path] : [];
}
