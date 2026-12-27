// The other repos a worktree tracks inside it (a submodule's checkout, or a repo added as one), and what is uncommitted
// in them. Git's own `status` and `diff` go into each with a git of its own, which runs the clean filters that repo's
// config names and doesn't get the settings `runGit` turns the worktree's filters off with. So the board's reads stop at
// them (`STOP_AT_REPOS`), and each is asked here, with the filters its own config names off.
import { lstat, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isPathInside } from './folder-walk.ts';
import { NOT_UTF8, runGit } from './git.ts';
import { plural } from './text-words.ts';

/**
 * How long a look for unsaved work may take, unless its caller says: each read of the worktree, and the look into every
 * repo inside it, those inside them included. Git waits for ever on a pipe an agent named `.gitignore`.
 */
export const UNSAVED_TIMEOUT_MS = 60_000;

/** The most output a look at every file of a worktree takes. */
export const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

/**
 * For a `status` or `diff` of a worktree: goes into no repo inside it. It still lists one whose commit has moved, but
 * not one with uncommitted changes: a caller that needs those asks `unsavedReposInside` too.
 */
export const STOP_AT_REPOS = '--ignore-submodules=dirty';

/** Lists the tracked files with a tag for each, for `overlooked`. */
export const LIST_TAGGED = ['ls-files', '-v', '-z'];

/** Of what `LIST_TAGGED` printed, the files git is told not to look at for changes, so that no diff or status names them: a lowercase tag is `assume-unchanged`, `S` is `skip-worktree` (a sparse checkout's, when the file isn't there). */
export const overlooked = (listed: string): string[] =>
  listed
    .split('\0')
    .filter((line) => /^[a-zS] /.test(line))
    .map((line) => line.slice(2));

/** A repo inside a worktree that holds uncommitted work, or may. */
export interface UnsavedRepo {
  /** Its folder, from the worktree's root. */
  path: string;
  /** What it holds, or why that can't be told, in words that follow its name: `has 1 uncommitted file`. */
  why: string;
}

/** The folders, below `worktree`, that git tracks as other repos, checked out or not; throws if git can't say. */
async function reposInside(worktree: string, timeoutMs?: number, env: Record<string, string> = {}): Promise<string[]> {
  const tracked = await runGit(worktree, ['ls-files', '--stage', '-z'], timeoutMs, env, { maxBuffer: MAX_GIT_OUTPUT });
  if (!tracked.ok) throw new Error(tracked.stderr || 'git ls-files failed');
  // `160000 <commit> <stage>\t<path>`: one mid-conflict has an entry for each side.
  const entries = tracked.stdout.split('\0').filter((entry) => entry.startsWith('160000 '));
  return [...new Set(entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)))];
}

/** Whether git tracks another repo inside the worktree. */
export async function hasRepoInside(worktree: string, timeoutMs?: number): Promise<boolean> {
  return (await reposInside(worktree, timeoutMs)).length > 0;
}

/** Whether any existing component of repo-relative `path` (the path itself included) is a symbolic link, by lstat from the worktree root. */
export async function throughSymlink(worktree: string, path: string): Promise<boolean> {
  let at = worktree;
  for (const part of path.split('/').filter((part) => part !== '')) {
    at = join(at, part);
    try {
      if ((await lstat(at)).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * The repos inside the worktree with uncommitted changes, untracked files and those of the repos inside them included.
 * One that can't be read is among them, as it may hold some. One never checked out, its folder empty or gone, holds
 * nothing. Throws if git can't list them, or if `timeoutMs` ends first, which is for the whole look: an agent can nest
 * any number of repos.
 */
export async function unsavedReposInside(worktree: string, timeoutMs = UNSAVED_TIMEOUT_MS): Promise<UnsavedRepo[]> {
  const deadline = Date.now() + timeoutMs;
  return unsavedIn(worktree, () => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`the repos inside it took longer than ${timeoutMs / 1000} s to check`);
    return left;
  });
}

/** `unsavedReposInside`, with the time left from `msLeft`, which throws once there is none. */
async function unsavedIn(worktree: string, msLeft: () => number, env: Record<string, string> = {}): Promise<UnsavedRepo[]> {
  const paths = await reposInside(worktree, msLeft(), env).catch((error: Error) => {
    // Out of time, git was killed and said nothing.
    msLeft();
    throw error;
  });
  const unsaved: UnsavedRepo[] = [];
  for (const path of paths) {
    msLeft();
    const why = await heldIn(worktree, path, msLeft).catch((error: Error) => `could not be checked for changes: ${error.message}`);
    if (why !== undefined) unsaved.push({ path, why });
  }
  return unsaved;
}

/** What is uncommitted in the repo at `path` in the worktree, or undefined for nothing; throws when that can't be told. */
async function heldIn(worktree: string, path: string, msLeft: () => number): Promise<string | undefined> {
  // Else it would look for another folder, find none, and take the repo as never checked out.
  if (path.includes(NOT_UTF8)) throw new Error("its path isn't UTF-8");
  if (!isPathInside(path)) throw new Error("its path isn't one inside the worktree");
  // Through a link it could be a repo outside the worktree, or one it is itself in, which would have no end.
  if (await throughSymlink(worktree, dirname(path))) throw new Error('its path goes through a symbolic link');
  const dir = join(worktree, path);
  const folder = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  });
  // Gone, or a file or link in its place: a change to the worktree itself, which its own status lists.
  if (folder === undefined || !folder.isDirectory()) return undefined;
  const names = await readdir(dir);
  if (names.length === 0) return undefined;
  if (!names.includes('.git')) throw new Error('it has files but no .git');
  // Never the repo around it, which git would go up to and answer for when this one's `.git` is broken.
  const env = { GIT_CEILING_DIRECTORIES: dirname(dir) };
  const top = await runGit(dir, ['rev-parse', '--show-toplevel'], msLeft(), env);
  if (!top.ok) throw new Error(top.stderr || 'git rev-parse failed');
  const read = await stat(top.stdout);
  if (read.dev !== folder.dev || read.ino !== folder.ino) throw new Error('its config names another folder as its files');
  const status = await runGit(dir, ['status', '--porcelain', '--untracked-files=normal', '--no-renames', STOP_AT_REPOS], msLeft(), env, {
    repoFiltersOff: true,
    maxBuffer: MAX_GIT_OUTPUT,
  });
  if (!status.ok) throw new Error(status.stderr || 'git status failed');
  const changes = status.stdout.split('\n').filter(Boolean).length + (await unsavedIn(dir, msLeft, env)).length;
  return changes === 0 ? undefined : `has ${plural(changes, 'uncommitted file')}`;
}
