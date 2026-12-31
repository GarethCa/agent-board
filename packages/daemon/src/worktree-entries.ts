// What a repo keeps of each of its worktrees: a folder (an entry) in `worktrees` of its shared `.git`, which agents can
// write. Found and deleted here one at a time, through no link: `git worktree prune` and `git worktree remove` follow one
// put there, and delete what it leads to.
import { execFile } from 'node:child_process';
import { type BigIntStats, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { gitSaid, runGit } from './git.ts';
import { UNSAVED_TIMEOUT_MS } from './repos-inside.ts';
import { realPath, withPlainFile } from './user-files.ts';

export interface WorktreeEntry {
  /** Its real path, `<common dir>/worktrees/<name>`. */
  path: string;
  /** Kept by `git worktree lock`: neither it nor its worktree may go. */
  locked: boolean;
  /** Which folder it is on disk, and which the `worktrees` it is in, to tell one put in its place later (`idOf`). */
  id: string;
  folderId: string;
  /** What its `gitdir` file says: where its worktree's `.git` is. */
  gitdir: string;
}

/** An entry is a few small files, but keeps the repos its worktree has inside too. */
const DELETE_TIMEOUT_MS = 120_000;

const idOf = ({ dev, ino }: BigIntStats): string => `${dev}:${ino}`;

/**
 * The repo's shared `.git`, links resolved. Throws if git can't say, or hasn't in `timeoutMs`: it waits for ever on a pipe
 * an agent put in place of the repo's config.
 */
export async function commonDirOf(repoRoot: string, timeoutMs = UNSAVED_TIMEOUT_MS): Promise<string> {
  const found = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'], timeoutMs);
  if (!found.ok) throw new Error(gitSaid(found, timeoutMs));
  return realpathSync(found.stdout);
}

/**
 * Which place on disk `path` leads to: the folder's id, or for one that is gone the id of the nearest one above it and
 * the names below that. Not its real path, as a folder renamed by letter case alone has two on a disk that ignores case.
 */
function placeOf(path: string): string {
  try {
    return idOf(statSync(path, { bigint: true }));
  } catch {
    return dirname(path) === path ? path : `${placeOf(dirname(path))}/${basename(path)}`;
  }
}

/** Whether both paths lead to the same place on disk. */
export const samePlace = (one: string, other: string): boolean => placeOf(one) === placeOf(other);

/** Far longer than any path: a file git keeps one in is never larger. */
const MAX_LINE_BYTES = 64 * 1024;

/** The one line of a file git keeps a path in; undefined for anything but a plain file, reached through no link. */
function lineOf(path: string): string | undefined {
  try {
    return withPlainFile(path, (file, stat) => (stat.size > MAX_LINE_BYTES ? undefined : readFileSync(file, 'utf8')))?.replace(/[\r\n]+$/, '');
  } catch {
    return undefined;
  }
}

/**
 * The entries the repo has for the worktree at `worktree`, whose folder may be gone: one, none, or more where a folder
 * deleted by hand was made again. Throws, saying why, when `worktrees` or an entry of this worktree is a link.
 */
export async function worktreeEntries(repoRoot: string, worktree: string, timeoutMs?: number): Promise<WorktreeEntry[]> {
  const folder = join(await commonDirOf(repoRoot, timeoutMs), 'worktrees');
  const found = lstatSync(folder, { throwIfNoEntry: false, bigint: true });
  if (found === undefined) return [];
  if (!found.isDirectory()) throw new Error(`${folder} is a link or a file, not git's own folder, so nothing is deleted through it`);
  const place = placeOf(worktree);
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (stat === undefined) return [];
    // It names the worktree's `.git`, by a path from the entry itself when git was told to use relative ones.
    const gitdir = lineOf(join(realPath(path), 'gitdir'));
    if (gitdir === undefined || placeOf(dirname(resolve(path, gitdir))) !== place) return [];
    if (!stat.isDirectory()) throw new Error(`${path} is a link, not git's own folder, so nothing is deleted through it`);
    return [{ path, locked: existsSync(join(path, 'locked')), id: idOf(stat), folderId: idOf(found), gitdir }];
  });
}

/** The repo's worktrees whose folders are still there, by the paths their entries give. */
async function worktreesThere(repoRoot: string, timeoutMs?: number): Promise<{ path: string; locked: boolean }[]> {
  const folder = join(await commonDirOf(repoRoot, timeoutMs), 'worktrees');
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) => {
    const entry = realPath(join(folder, name));
    const gitdir = lineOf(join(entry, 'gitdir'));
    const path = gitdir === undefined ? undefined : dirname(resolve(folder, name, gitdir));
    return path !== undefined && existsSync(path) ? [{ path, locked: existsSync(join(entry, 'locked')) }] : [];
  });
}

/** The places on disk of the folders above `path`, a real path, nearest first. */
const placesAbove = (path: string): string[] => (dirname(path) === path ? [] : [placeOf(dirname(path)), ...placesAbove(dirname(path))]);

/**
 * The repo's worktrees that are inside the folder of the one at `worktree`: `feat/x` is in `feat`'s folder when an agent
 * has renamed its branch, and an agent can make one in its own. Only those still there.
 */
export async function worktreesInside(repoRoot: string, worktree: string, timeoutMs?: number): Promise<{ path: string; locked: boolean }[]> {
  if (!existsSync(worktree)) return [];
  const place = placeOf(worktree);
  return (await worktreesThere(repoRoot, timeoutMs)).filter(({ path }) => placesAbove(realPath(path)).includes(place));
}

/** The repo's worktree whose folder `path`, which may not be there yet, is inside, if any. One with no `.git` left is only a folder. */
export async function worktreeAround(repoRoot: string, path: string): Promise<string | undefined> {
  let above = dirname(resolve(path));
  while (!existsSync(above)) above = dirname(above);
  const places = placesAbove(join(realPath(above), basename(path)));
  return (await worktreesThere(repoRoot)).find((each) => existsSync(join(each.path, '.git')) && places.includes(placeOf(each.path)))?.path;
}

/**
 * Throws when any of the repo's entries, or its `gitdir` file, is a link: `git worktree repair` looks at them all, and
 * writes a `gitdir` through one.
 */
export async function checkEntryLinks(repoRoot: string): Promise<void> {
  const folder = join(await commonDirOf(repoRoot), 'worktrees');
  const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  const paths = isLink(folder) || !existsSync(folder) ? [folder] : readdirSync(folder).flatMap((name) => [join(folder, name), join(folder, name, 'gitdir')]);
  const link = paths.find(isLink);
  if (link !== undefined) throw new Error(`${link} is a link, so git is not run to write through it`);
}

/** The entry the `.git` file in the worktree's folder names, among `entries`. */
export function entryNamedBy(worktree: string, entries: readonly WorktreeEntry[]): WorktreeEntry | undefined {
  const folder = realPath(worktree);
  const names = /^gitdir: (.+)$/s.exec(lineOf(join(folder, '.git')) ?? '')?.[1];
  if (names === undefined) return undefined;
  const place = placeOf(resolve(folder, names));
  return entries.find((entry) => entry.id === place);
}

/**
 * The main checkout of the repo that the folder at `worktree`, a real path, is a linked worktree of; undefined for any
 * other folder. The repo's entry must name the worktree back, so a `.git` file alone can't point to a repo of its choice.
 */
export function mainCheckoutOf(worktree: string): string | undefined {
  try {
    const names = /^gitdir: (.+)$/s.exec(lineOf(join(worktree, '.git')) ?? '')?.[1];
    if (names === undefined) return undefined;
    const entry = realpathSync(resolve(worktree, names));
    const back = lineOf(join(entry, 'gitdir'));
    if (back === undefined || !samePlace(dirname(resolve(entry, back)), worktree)) return undefined;
    const [entries, git] = [dirname(entry), dirname(dirname(entry))];
    return basename(entries) === 'worktrees' && basename(git) === '.git' ? dirname(git) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Deletes the entry named $2 of the `worktrees` folder the shell starts in, a folder at a time, as an agent may be putting
 * links in place of folders meanwhile. Each folder is gone into, then checked from inside to be the one found ($1 and $3,
 * and those `idof` reads, which is a link's own id for a link), and only names in it are deleted from there. So a link
 * swapped in leads nowhere: `find -delete` and `rm -r` over more than one folder can be led through it. $4 is what the
 * entry's `gitdir` said; that file goes last, so an entry left half deleted is still found by the next removal (`find` may
 * exit 0 when it couldn't delete something). Exits 3 when something else is there. A shell waits at each level, so an
 * entry nested far deeper than git's own is left. The system's tools come first on the path, as `stat`'s options differ.
 */
const DELETE_ENTRY = `
PATH=/usr/bin:/bin:$PATH
idof() { stat ${process.platform === 'darwin' ? '-f' : '-c'} %d:%i "$1"; }
empty() {
  [ "$2" -lt 100 ] || { echo 'Folders nested too deep' >&2; exit 1; }
  find . -mindepth 1 -maxdepth 1 ! -type d ! -path "$1" -delete
  for name in ./* ./.[!.]* ./..?*; do
    [ -d "$name" ] && [ ! -L "$name" ] || continue
    found="$(idof "$name")" || exit 3
    (
      cd -P "$name" || exit 1
      [ "$(idof .)" = "$found" ] || exit 3
      empty '' $(($2 + 1))
    ) || exit $?
    rmdir "$name"
  done
  :
}
[ "$(idof .)" = "$1" ] || exit 3
[ -e "./$2" ] || [ -L "./$2" ] || exit 0
[ -w . ] || { echo 'Permission denied' >&2; exit 1; }
(
  cd -P "./$2" && [ "$(idof .)" = "$3" ] && [ -f ./gitdir ] && [ "$(cat ./gitdir)" = "$4" ] || exit 3
  empty ./gitdir 0
  [ "$(ls -A)" = gitdir ] || { echo 'Not all of it could be deleted' >&2; exit 1; }
  rm -f ./gitdir
) || exit $?
rmdir "./$2"
`;

/**
 * Deletes each entry that isn't locked, which frees its worktree's path and branch. Throws, having deleted nothing of it,
 * when an entry, or the `worktrees` it is in, is no longer the folder found (`worktreeEntries`); and part way, when a
 * folder in the entry is swapped as it is deleted.
 */
export async function deleteWorktreeEntries(entries: readonly WorktreeEntry[]): Promise<void> {
  for (const { path, locked, id, folderId, gitdir } of entries) {
    // Gone since: git's own upkeep deletes the folder with the last entry in it. The script sees to an entry gone alone.
    if (locked || lstatSync(dirname(path), { throwIfNoEntry: false }) === undefined) continue;
    await new Promise<void>((done, fail) => {
      execFile('/bin/sh', ['-c', DELETE_ENTRY, 'sh', folderId, basename(path), id, gitdir], { cwd: dirname(path), timeout: DELETE_TIMEOUT_MS }, (error, _stdout, stderr) => {
        if (error === null) done();
        else fail(new Error(error.code === 3 ? `${path}, or a folder in it, was swapped for something else, which is not deleted` : `${path}: ${stderr.trim() || error.message}`, { cause: error }));
      });
    });
  }
}
