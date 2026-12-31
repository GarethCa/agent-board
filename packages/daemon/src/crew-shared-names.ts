// Tracked files of a crew worktree whose names its disk takes for one, as macOS's does `note` and `Note`, or takes one's for
// a folder another is in. The disk has only one of them, whatever git tracks: the others look changed, or deleted, to git,
// though nobody touched them. A merge that deletes one must tell those from a change of somebody's, and leave those it keeps.
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { diskIgnoresCase } from './crew-worktree.ts';
import { namesOnDisk } from './folder-read.ts';
import { NOT_UTF8 } from './git.ts';
import { STOP_AT_REPOS } from './repos-inside.ts';

/** What the disk has of the tracked files that share a name with one asked about, those included. */
export interface SharedNames {
  /** The names asked about, tracked or not, that share theirs with another file that is tracked, and all of those. */
  names: ReadonlySet<string>;
  /** Those the disk has, just as they were committed. */
  there: readonly string[];
  /** Those it hasn't, only because it has one of `there` in their place: nothing in them is anybody's work. */
  hidden: ReadonlySet<string>;
  /** Those somebody changed, or staged, among the ones asked about and those that share a name with one that is `there`. */
  changed: readonly string[];
  /** The tracked repos whose folders hold one asked about: the disk can have both, so they share no name. */
  reposRound: readonly string[];
  /** Which of `others` shares its name with `path`, if any: names that weren't given to `sharedNames` share none. */
  sharing(path: string, others: Iterable<string>): string | undefined;
}

/** The folders `path` is in, the outermost first. */
const foldersOf = (path: string) => path.split('/').slice(0, -1).map((_, at, names) => names.slice(0, at + 1).join('/'));

/** A name with all folded that some disk may fold, and more: two that are one on a disk are the same here. */
const folded = (path: string) => (/^[\0-\x7f]*$/.test(path) ? path.toLowerCase() : path.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD').toLowerCase());

/**
 * Finds, of the paths it is made of, those at the same place as another, or at a folder it is in, or in it as a folder. A
 * repo is a folder itself, so one is found only at the same place; `reposRound` finds those that are a folder a path is in.
 */
function placesOf(paths: Iterable<string>, keyOf: (path: string) => string, isRepo: (path: string) => boolean) {
  const [at, below] = [new Map<string, string[]>(), new Map<string, string[]>()];
  const add = (map: Map<string, string[]>, key: string, path: string) => void (map.get(key)?.push(path) ?? map.set(key, [path]));
  for (const path of paths) {
    const key = keyOf(path);
    add(at, key, path);
    for (const folder of foldersOf(key)) add(below, folder, path);
  }
  const round = (key: string) => foldersOf(key).flatMap((each) => at.get(each) ?? []);
  const others = (path: string): string[] => {
    const key = keyOf(path);
    const inIt = isRepo(path) ? [] : (below.get(key) ?? []);
    return [...(at.get(key) ?? []), ...round(key).filter((each) => !isRepo(each)), ...inIt].filter((each) => each !== path);
  };
  return { others, reposRound: (path: string) => round(keyOf(path)).filter(isRepo) };
}

/** Lists the tracked files, each as `<tag> <mode> <id> <stage>\t<path>`. */
const LIST_TRACKED = ['ls-files', '-v', '--stage', '-z'];

/** The paths of `--name-status --no-renames -z` output. By status first, as the trimming of git's output would eat a space one starts with. */
const statusPaths = (stdout: string) => stdout.split('\0').filter((_, at) => at % 2 === 1);

/** The tracked files that differ from `commit` in the worktree `read` runs git in, by what git sees. */
export const changedSince = async (commit: string, read: (args: string[]) => Promise<string>) =>
  new Set(statusPaths(await read(['diff', commit, '--name-status', '--no-renames', '-z', STOP_AT_REPOS, '--'])));

/**
 * The files tracked in `worktree` that share a name with one of `about`, as its disk takes names; `extra` are more that
 * `sharing` can be asked of. None on a disk that tells case apart. `read` runs git there, and throws when it fails. A file a
 * sparse checkout leaves out isn't on the disk, so it shares nothing; one git is told not to look at is never taken for one
 * that is there. `commit` is what the worktree is at. `scratch` is a folder no agent can write in, on that disk.
 */
export async function sharedNames(worktree: string, commit: string, about: readonly string[], read: (args: string[]) => Promise<string>, scratch: string, extra: readonly string[] = []): Promise<SharedNames> {
  const none: SharedNames = { names: new Set(), there: [], hidden: new Set(), changed: [], reposRound: [], sharing: () => undefined };
  if (about.length === 0 || !(await diskIgnoresCase(worktree))) return none;
  const [tags, repos] = [new Map<string, string>(), new Set<string>()];
  for (const line of (await read(LIST_TRACKED)).split('\0')) {
    if (line === '' || line.startsWith('S ') || line.includes(NOT_UTF8)) continue;
    const path = line.slice(line.indexOf('\t') + 1);
    tags.set(path, line[0]!);
    if (line.startsWith('160000 ', 2)) repos.add(path);
  }
  const isRepo = (path: string) => repos.has(path);
  // The disk is asked only about the few that may be one: it is a file made for each name.
  const may = placesOf(tags.keys(), folded, isRepo);
  const near = new Set(about.flatMap((path) => [...may.others(path), ...may.reposRound(path)]));
  if (near.size === 0) return none;
  const all = [...new Set([...near, ...about, ...extra])];
  const keyOf = await namesOnDisk(await mkdtemp(join(scratch, 'names-')), all);
  const onDisk = (path: string) => path.split('/').map(keyOf).join('/');
  const { others, reposRound } = placesOf([...near, ...about.filter((path) => tags.has(path))], onDisk, isRepo);
  const round = [...new Set(about.flatMap(reposRound))];
  const asked = about.filter((path) => others(path).length > 0);
  if (asked.length === 0) return { ...none, reposRound: round };
  const names = new Set(asked.flatMap((path) => [path, ...others(path)]));
  const [differ, staged] = [await changedSince(commit, read), new Set(statusPaths(await read(['diff', '--cached', commit, '--name-status', '--no-renames', '-z', '--'])))];
  const tracked = [...names].filter((path) => tags.has(path));
  const there = new Set(tracked.filter((path) => !differ.has(path) && !/[a-z]/.test(tags.get(path)!)));
  const hidden = new Set(tracked.filter((path) => !there.has(path) && !staged.has(path) && others(path).some((other) => there.has(other))));
  const isChanged = (path: string) => tags.has(path) && !there.has(path) && !hidden.has(path);
  const changed = asked.flatMap((path) => {
    if (there.has(path)) return others(path).filter(isChanged);
    if (tags.has(path)) return isChanged(path) ? [path] : [];
    // Not tracked now, but about to be: fine where one that is tracked is there as it was committed.
    return others(path).some((other) => there.has(other)) ? [] : others(path);
  });
  return {
    names,
    there: [...there],
    hidden,
    changed: [...new Set(changed)].sort(),
    reposRound: round,
    sharing: (path, among) => {
      const wanted = new Set(among);
      return others(path).find((other) => wanted.has(other));
    },
  };
}
