/**
 * Whether an agent's worktree may be removed once its pull request has merged, read from the folder itself. It deletes
 * folders on the user's disk with nobody asked, so it fails closed: whatever can't be read, or isn't clear, keeps the
 * folder, with the reason in words that follow "Kept: ".
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, type Stats } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runGit, type RunGitOptions } from './git.ts';
import { closeCopyToOthers } from './private-files.ts';
import type { PullRequest } from './protocol.ts';
import { hasRepoInside, LIST_TAGGED, MAX_GIT_OUTPUT, overlooked, STOP_AT_REPOS } from './repos-inside.ts';
import { isAgentWorktreePath, isRegistered } from './worktrees.ts';
import { plural } from './text-words.ts';

/** What merged: the commit the pull request's branch was at, and the commits it lists. */
export interface MergedWork {
  head: string;
  commits: readonly string[];
}

/** What the daemon keeps of a worktree it cleaned up, in the agent's row (`agents.cleaned_up`). */
export interface CleanedUpRecord {
  /** When, as an ISO time. */
  at: string;
  /** Where it was, by its real path, as records of its files name them. */
  worktree: string;
  /** The folder its `.agent-board` was copied into. */
  keptIn: string;
  /** The pull requests as they were: gh isn't asked for them again, with no folder to ask from. */
  pullRequests: PullRequest[];
  pushedPullRequests: PullRequest[];
  recordedPullRequests: PullRequest[];
  /** Where the folder was moved to be deleted: still there while it is, or when not all of it could be. */
  movedTo: string;
  /** Set until the folder has moved and been checked there: a daemon that stopped before then puts it back at its next start. */
  moving?: true;
  /** Why some of it is still at `movedTo`. */
  stuck?: string;
  /** Set when that is all of it: something in it may be unsaved, and it could not be put back. */
  whole?: true;
}

/** Why the folder at `movedTo` is still there, in words that follow "Kept: ". */
export const whyLeft = ({ whole, stuck = 'the removal was cut short' }: Pick<CleanedUpRecord, 'whole' | 'stuck'>): string =>
  whole ? `it could not be put back: ${stuck}` : `the rest of it could not be deleted: ${stuck}`;

export const cleanedUpOf = (json: string | null): CleanedUpRecord | undefined => (json === null ? undefined : (JSON.parse(json) as CleanedUpRecord));

/** The agent's own notes in its worktree: handovers, reviews, plans. Copied out before the folder goes. */
const BOARD_FILES = '.agent-board';

/** The most of them to copy: a folder with more is kept. */
const MAX_BOARD_FILES_BYTES = 50 * 1024 * 1024;

const GIT_TIMEOUT_MS = 60_000;
const LSOF_TIMEOUT_MS = 20_000;

/** Ignored folders and files that an install or a tool makes again, wherever they are in the tree: only looked through for repos, settings and databases. */
const INSTALLED = new Set([
  'node_modules', '.turbo', '.parcel-cache', '.vite', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.gradle',
  '.eslintcache', '.DS_Store',
]);

/** Installed too, once Python made them: the names alone are anybody's. */
const PYTHON_ENVS = new Set(['.venv', 'venv']);

/** Ignored folders a build or a test run writes. What people keep lands there too: only what a build makes (`MADE`) goes. */
const BUILT = new Set(['dist', 'out', 'build', 'target', 'coverage', '.cache', '.next', '.nuxt', 'DerivedData', 'test-results', 'playwright-report']);

/** The kinds of file a build makes from the source. Any other kind may be somebody's work, a plain `.ts` (also a video) included. */
const MADE =
  /\.(d\.[cm]?ts|[cm]?js|jsx|map|css|html?|json|xml|info|woff2?|ttf|eot|wasm|o|a|so|dylib|d|class|jar|node|rlib|rmeta|pdb|lib|dll|obj|exe|swiftmodule|gcno|gcda)$/i;

/**
 * Settings and credentials by name, which are never a build's own, whatever kind of file they are. Not asked of installed
 * packages, which come with certificates and test keys: pip has a `cacert.pem` in every Python environment.
 */
const CREDENTIALS = /^(\.env.*|service[-_]?account.*\.json|credentials.*|.*secret.*|.*\.(pem|key|p12)|id_(rsa|ed25519).*)$/i;

/** The most ignored files and folders looked through: a worktree with more is kept. */
const MAX_IGNORED = 100_000;

/** The most folders of installed packages looked through for a repo: a worktree with more is kept. */
const MAX_INSTALLED_FOLDERS = 1_000_000;

/** How many of the files that keep a worktree are named. */
const NAMED_FILES = 3;

const isInstalledFile = (path: string): boolean => path.endsWith('.tsbuildinfo') || path.endsWith('.pyc');

/**
 * Whether a file among what is installed is likely somebody's own: settings (not a package's example of them) or a
 * database, other than a tool's cache.
 */
function isOwnAmongInstalled(path: string): boolean {
  const name = basename(path);
  if (/^\.env(\.|$)/i.test(name)) return !/\.(example|sample|template)$/i.test(name);
  return /\.(db3?|sqlite3?|duckdb|mdb|realm|rdb)([-.](wal|shm|journal))?$/i.test(name) && !/(^|\/)\.(mypy_cache|parcel-cache)\//.test(path);
}

const isBuilt = (path: string): boolean => path.split('/').some((part) => BUILT.has(part));

/** The pictures every HTML coverage report comes with. */
const isReportIcon = (path: string): boolean => /(^|\/)coverage\/(.*\/)?(favicon|sort-arrow-sprite)\.png$/.test(path);

/** Whether a file or link in build output is a build's own: nothing is lost with a link or an empty file. */
function isMade(path: string, stat: Stats): boolean {
  if (stat.isSymbolicLink() || (stat.isFile() && stat.size === 0)) return true;
  return (MADE.test(basename(path)) && !CREDENTIALS.test(basename(path))) || isReportIcon(path);
}

/** Whether a folder with these entries is a repo without a checkout: its commits are all it holds. */
const isBareRepo = (names: ReadonlySet<string>): boolean => names.has('HEAD') && names.has('objects') && names.has('refs');

/** What git leaves in a worktree's own git folder while something is half done. */
const HALF_DONE = [
  ['MERGE_HEAD', 'a merge'],
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
  ['BISECT_LOG', 'a bisect'],
] as const;

const NOT_OURS = 'it is not a folder the board made';
const NOT_COMPARED = 'its commits could not be compared with the merged pull request';

export const isInFolder = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

export interface FolderToGo {
  repoRoot: string;
  /** The folder the board puts every agent's worktree under. */
  worktreesDir: string;
  worktree: string;
  /** The branch the board made with it. */
  branch: string;
  merged: MergedWork;
  maxBoardFilesBytes?: number;
  maxIgnored?: number;
}

/** Why the worktree is kept, or undefined when nothing in it would be lost. Never throws. */
export async function whyKeepFolder(folder: FolderToGo): Promise<string | undefined> {
  try {
    return (await notOurs(folder)) ?? (await changesIn(folder.worktree)) ?? (await commitsBeyond(folder)) ?? (await ignoredIn(folder));
  } catch (error) {
    return `git could not read it: ${(error as Error).message}`;
  }
}

/** One git read in `dir`, its output; throws when git fails. */
async function read(dir: string, args: string[], options: RunGitOptions = {}): Promise<string> {
  const result = await runGit(dir, args, GIT_TIMEOUT_MS, {}, { maxBuffer: MAX_GIT_OUTPUT, ...options });
  if (!result.ok) throw new Error(result.stderr.trim().split('\n')[0] || `git ${args[0]} failed`);
  return result.stdout;
}

async function notOurs({ repoRoot, worktreesDir, worktree }: FolderToGo): Promise<string | undefined> {
  // Resolved, so a link in the path never leads the removal to a folder elsewhere.
  if (lstatSync(worktree).isSymbolicLink()) return NOT_OURS;
  const real = realpathSync(worktree);
  const base = realpathSync(worktreesDir);
  if (real === base || !isInFolder(base, real) || !isAgentWorktreePath(repoRoot, worktree) || isInFolder(real, realpathSync(repoRoot))) return NOT_OURS;
  if (!(await isRegistered(repoRoot, worktree))) return "it is not one of the repo's worktrees";
  return undefined;
}

async function changesIn(worktree: string): Promise<string | undefined> {
  const repoInside = async () => ((await hasRepoInside(worktree, GIT_TIMEOUT_MS)) ? 'it has another repo inside it, whose commits are not checked' : undefined);
  const before = await repoInside();
  if (before !== undefined) return before;
  // Every option said here: the user's own config can hide untracked files and submodules' changes from a status.
  const status = await read(worktree, ['status', '--porcelain', '-z', '--untracked-files=normal', STOP_AT_REPOS, '--no-renames'], { repoFiltersOff: true });
  // Again: that status goes into no repo put there meanwhile, so it doesn't say what is uncommitted in one.
  const since = await repoInside();
  if (since !== undefined) return since;
  const changes = status.split('\0').filter(Boolean);
  if (changes.length > 0) return `it has ${plural(changes.length, 'uncommitted file')}`;
  const flagged = overlooked(await read(worktree, LIST_TAGGED)).find((file) => existsSync(join(worktree, file)));
  if (flagged !== undefined) return `git is told to overlook changes to ${flagged}`;
  const gitDir = (await read(worktree, ['rev-parse', '--absolute-git-dir'])).trim();
  const halfDone = HALF_DONE.find(([file]) => existsSync(join(gitDir, file)));
  if (halfDone !== undefined) return `it is in the middle of ${halfDone[1]}`;
  // A submodule's own commits live in the worktree's git folder, and go with it.
  if (existsSync(join(gitDir, 'modules'))) return 'it has submodules, whose commits are not checked';
  return undefined;
}

async function commitsBeyond({ repoRoot, worktree, branch, merged }: FolderToGo): Promise<string | undefined> {
  if (!/^[0-9a-f]{40,64}$/.test(merged.head)) return NOT_COMPARED;
  /** Whether the pull request merged `commit`; undefined when git can't say. */
  const wasMerged = async (commit: string): Promise<boolean | undefined> => {
    if (commit === merged.head || merged.commits.includes(commit)) return true;
    const { exitCode } = await runGit(repoRoot, ['merge-base', '--is-ancestor', commit, merged.head], GIT_TIMEOUT_MS);
    return exitCode === 0 ? true : exitCode === 1 ? false : undefined;
  };
  const tip = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], GIT_TIMEOUT_MS);
  // Exit code 1: the branch is gone, and the checked-out commit below says the rest.
  if (!tip.ok && tip.exitCode !== 1) return NOT_COMPARED;
  const checks = [
    ...(tip.ok ? [{ commit: tip.stdout.trim(), beyond: 'its branch has commits the merged pull request does not' }] : []),
    { commit: (await read(worktree, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim(), beyond: 'it has commits checked out that the merged pull request does not' },
  ];
  for (const { commit, beyond } of checks) {
    const known = await wasMerged(commit);
    if (known !== true) return known === false ? beyond : NOT_COMPARED;
  }
  return commitOnNoBranch({ repoRoot, worktree, branch, merged });
}

/**
 * A commit only the worktree's own HEAD history names, as one made on a detached HEAD: that history goes with the folder.
 * The branch stays with its history, so what was amended or rebased away from it is still to be found there.
 */
async function commitOnNoBranch({ repoRoot, worktree, branch, merged }: Omit<FolderToGo, 'worktreesDir'>): Promise<string | undefined> {
  const history = async (dir: string, ref: string) => [...new Set((await read(dir, ['log', '--walk-reflogs', '--format=%H', ref, '--'])).split('\n').filter(Boolean))];
  const been = await history(worktree, 'HEAD');
  if (been.length === 0) return undefined;
  const hasBranch = (await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], GIT_TIMEOUT_MS)).ok;
  const found = [merged.head, ...merged.commits, ...(hasBranch ? await history(repoRoot, `refs/heads/${branch}`) : [])];
  // `--glob`, not `--all`, which would count the worktrees' own HEADs too.
  const lost = await read(repoRoot, ['rev-list', '--ignore-missing', '--max-count=1', ...been, '--not', '--glob=refs/*', ...found]);
  return lost === '' ? undefined : `it has a commit that is on no branch: ${lost.slice(0, 10)}`;
}

async function ignoredIn({ repoRoot, worktree, maxBoardFilesBytes = MAX_BOARD_FILES_BYTES, maxIgnored = MAX_IGNORED }: FolderToGo): Promise<string | undefined> {
  const ignored = (await read(worktree, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0').filter(Boolean);
  const tracked = (await read(worktree, ['ls-files', '--stage', '-z'])).split('\0').filter(Boolean);
  const committed = new Set(tracked.map((entry) => entry.split(' ')[1]!));
  const own: string[] = [];
  // Looked into, whatever git lists: a folder with nothing but ignored files in it is one entry, build output and all.
  const paths = ignored.map((path) => path.replace(/\/$/, ''));
  // Git may list a folder and one inside it: each path is looked at once.
  const seen = new Set<string>();
  const installed = new Set<string>();
  /** Whether it is an installed folder, or in one. */
  const isInstalled = (path: string): boolean =>
    path.split('/').some((part, index, parts) => INSTALLED.has(part) || (PYTHON_ENVS.has(part) && existsSync(join(worktree, ...parts.slice(0, index + 1), 'pyvenv.cfg'))));
  for (let path = paths.pop(); path !== undefined && own.length <= NAMED_FILES; path = paths.pop()) {
    if (seen.has(path) || installed.has(path) || path === BOARD_FILES || path.startsWith(`${BOARD_FILES}/`)) continue;
    const inInstalled = isInstalled(path);
    (inInstalled ? installed : seen).add(path);
    if (seen.size > maxIgnored || installed.size > MAX_INSTALLED_FOLDERS) return 'git ignores more files in it than are looked through';
    const full = join(worktree, path);
    const stat = lstatSync(full);
    if (basename(path) === '.git') own.push(path);
    else if (stat.isDirectory()) {
      // One that can't be read throws, and the worktree stays.
      const entries = await readdir(full, { withFileTypes: true });
      if (isBareRepo(new Set(entries.map((entry) => entry.name)))) own.push(path);
      else {
        for (const entry of entries) {
          const inside = `${path}/${entry.name}`;
          if (!inInstalled || entry.isDirectory() || entry.name === '.git' || (entry.isFile() && isOwnAmongInstalled(inside))) paths.push(inside);
        }
      }
    } else if (!(inInstalled ? !isOwnAmongInstalled(path) || stat.size === 0 : isInstalledFile(path) || (isBuilt(path) && isMade(path, stat))) && !sameFile(full, join(repoRoot, path)) && !isCommitted(full, committed)) {
      own.push(path);
    }
  }
  if (own.length > 0) {
    return `it has files git ignores that exist nowhere else: ${own.slice(0, NAMED_FILES).join(', ')}${own.length > NAMED_FILES ? ' and more' : ''}`;
  }
  const board = join(worktree, BOARD_FILES);
  if (existsSync(board) && !fitsIn(board, maxBoardFilesBytes)) return `its ${BOARD_FILES} folder is too big to keep a copy of`;
  return undefined;
}

/** Whether the file's bytes are those of a file in the repo's own commit, as an asset copied into a build is. */
function isCommitted(path: string, committed: ReadonlySet<string>): boolean {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > MAX_BOARD_FILES_BYTES) return false;
  const [any = ''] = committed;
  const hash = createHash(any.length === 64 ? 'sha256' : 'sha1').update(`blob ${stat.size}\0`).update(readFileSync(path));
  return committed.has(hash.digest('hex'));
}

/** Whether both are plain files holding the same bytes. */
function sameFile(one: string, other: string): boolean {
  try {
    const [a, b] = [lstatSync(one), lstatSync(other)];
    return a.isFile() && b.isFile() && a.size === b.size && a.size <= MAX_BOARD_FILES_BYTES && readFileSync(one).equals(readFileSync(other));
  } catch {
    return false;
  }
}

/** Whether everything in `folder` comes to at most `limit` bytes. Links count as nothing: they are copied as links. */
function fitsIn(folder: string, limit: number): boolean {
  let total = 0;
  const folders = [folder];
  for (let at = folders.pop(); at !== undefined; at = folders.pop()) {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) total += lstatSync(path).size;
      if (total > limit) return false;
    }
  }
  return true;
}

/**
 * Copies the worktree's `.agent-board` folder into `to`. A copy already there is replaced only once the new one is whole,
 * and stays when the worktree has no such folder (any more). Throws if any of it can't be copied.
 */
export function copyBoardFiles(worktree: string, to: string): void {
  const from = join(worktree, BOARD_FILES);
  if (!existsSync(from)) return;
  const fresh = `${to}.new`;
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true, mode: 0o700 });
  cpSync(from, join(fresh, BOARD_FILES), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  // The copies come with the modes of the worktree's files.
  closeCopyToOthers(fresh);
  rmSync(to, { recursive: true, force: true });
  renameSync(fresh, to);
}

/** The kept copy of `path`, a file that was in the cleaned-up worktree's `.agent-board`, while there is one. */
export function keptCopyOf(path: string, { worktree, keptIn }: Pick<CleanedUpRecord, 'worktree' | 'keptIn'>): string | undefined {
  const inWorktree = relative(worktree, path);
  if (!isInFolder(join(worktree, BOARD_FILES), path)) return undefined;
  try {
    // Never out of the kept folder through a link that was copied as one.
    const real = realpathSync(join(keptIn, inWorktree));
    return isInFolder(realpathSync(keptIn), real) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the process `pid` has any children. Throws when they can't be listed. */
export function hasChildren(pid: number): Promise<boolean> {
  return new Promise((done, reject) => {
    execFile('ps', ['-axo', 'pid=,ppid='], { timeout: LSOF_TIMEOUT_MS, maxBuffer: MAX_GIT_OUTPUT }, (error, stdout) => {
      const pairs = stdout.split('\n').map((line) => line.trim().split(/\s+/).map(Number));
      if (error !== null || !pairs.some(([each]) => each === process.pid)) return reject(new Error('the running processes could not be listed'));
      done(pairs.some(([, parent]) => parent === pid));
    });
  });
}

/** The processes that work in `folder` or below it, or have a file there open. Throws when they can't be listed. */
export async function processesIn(folder: string): Promise<number[]> {
  const root = realpathSync(folder);
  const using = process.platform === 'linux' ? pathsFromProc() : process.platform === 'darwin' ? await pathsFromLsof() : undefined;
  // This process is always one of them: a list without it was cut short, or never made.
  if (using?.has(process.pid) !== true) throw new Error('the running processes could not be listed');
  // One form for an accented letter, which may be written as one character or two.
  return [...using].filter(([, paths]) => paths.some((path) => isInFolder(root.normalize(), path.normalize()))).map(([pid]) => pid);
}

/** Each process's working directory, program and open files. */
function pathsFromProc(): Map<number, string[]> {
  const using = new Map<number, string[]>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const open = readdirSync(`/proc/${name}/fd`).map((fd) => `fd/${fd}`);
      using.set(Number(name), ['cwd', 'exe', ...open].flatMap((link) => linkTarget(`/proc/${name}/${link}`)));
    } catch {
      // Gone since, or another user's: not one of the board's.
    }
  }
  return using;
}

/** Where a link leads, or nothing when it is gone: a process closes files as its links are read. */
function linkTarget(link: string): string[] {
  try {
    return [readlinkSync(link)];
  } catch {
    return [];
  }
}

function pathsFromLsof(): Promise<Map<number, string[]>> {
  return new Promise((done, reject) => {
    // -w: no warnings; -n and -P: no names looked up for addresses and ports. It exits 1 when any one process can't be
    // read (another user's), so its output is what counts. The locale: without a UTF-8 one it escapes every other letter
    // than ASCII, and an app opened from the Dock has none.
    const env = { ...process.env, LC_ALL: 'en_US.UTF-8' };
    execFile('/usr/sbin/lsof', ['-w', '-n', '-P', '-Fpn'], { env, timeout: LSOF_TIMEOUT_MS, maxBuffer: MAX_GIT_OUTPUT }, (error, stdout) => {
      if (error !== null && (error.killed === true || error.code !== 1)) return reject(new Error('the running processes could not be listed'));
      const using = new Map<number, string[]>();
      let paths: string[] = [];
      for (const line of stdout.split('\n')) {
        if (line.startsWith('p')) using.set(Number(line.slice(1)), (paths = []));
        else if (line.startsWith('n') && isAbsolute(line.slice(1))) paths.push(resolve(unescaped(line.slice(1))));
      }
      done(using);
    });
  });
}

/** A path as `lsof` prints it, with the bytes it still escaped (`\xc3\xa9`) put back. */
function unescaped(path: string): string {
  return path.replace(/(?:\\x[0-9a-f]{2})+/gi, (bytes) => Buffer.from(bytes.replaceAll('\\x', ''), 'hex').toString('utf8'));
}
