// Where the links in an agent's project config lead on disk, read from the checkout it works in: never to where other
// agents work.
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, type BigIntStats, type Dirent } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { namedIn } from './named-files.ts';
import { configEntries, HARNESS_WORKTREES, SETUP_PATHS } from './project-config.ts';
import { isInside, withPlainFile } from './user-files.ts';

/** The most files of the project config, and of the folders its links lead to, that are looked at as an agent starts. */
const MOST_CONFIG_FILES = 20_000;

/** The most links followed on the way to one's end, as macOS and Linux stop at about as many. */
const MOST_LINKS_ON_THE_WAY = 40;

/** How far from the setup a file may be named, by one that is named itself. Claude Code follows imports for four. */
const MOST_HOPS = 5;

/** The most names of files in the setup that are looked up. */
const MOST_NAMED = 5_000;

/** The largest file that is read for the files it names, as Claude Code skips a larger one. */
const MOST_BYTES = 4 * 1024 * 1024;

/** Longest path or link a refusal gives in full. */
const MAX_SHOWN = 200;

/** Which file or folder something on disk is, however its path is spelled. */
type Identity = Pick<BigIntStats, 'dev' | 'ino'>;

/** What is at `path`, a link itself; undefined when nothing is, or it can't be told, as then a harness can't read it either. */
function lookAt(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

const identityOf = (path: string): Identity | undefined => statSync(path, { bigint: true, throwIfNoEntry: false });
const isSame = (one: Identity | undefined, other: Identity | undefined) => one !== undefined && one.dev === other?.dev && one.ino === other.ino;

/**
 * Tells whether a path that goes through no link is `folder` or in it. By what each is, so in any case and by any mount.
 * Each path's answer is kept, as most links share their folders: for one check only.
 */
function within(folder: Identity): (path: string) => boolean {
  const known = new Map<string, boolean>();
  const isIn = (path: string): boolean => {
    const before = known.get(path);
    if (before !== undefined) return before;
    const answer = isSame(identityOf(path), folder) || (dirname(path) !== path && isIn(dirname(path)));
    known.set(path, answer);
    return answer;
  };
  return isIn;
}

/** Tells whether a path is `place`, which goes through no link, or a folder that holds it. By what each is, as `within`. */
function holding(place: string): (path: string) => boolean {
  const held: (Identity | undefined)[] = [];
  for (let at = place; ; at = dirname(at)) {
    held.push(identityOf(at));
    if (dirname(at) === at) break;
  }
  return (path) => {
    const here = identityOf(path);
    return held.some((each) => isSame(here, each));
  };
}

/**
 * Follows `target`, as a link or a file in `folder` gives it, a step at a time: `folder` goes through no link. Answers
 * where it ends (`end`,
 * undefined with nothing there) and, when that is a place `isOthers` or it passes through one by name, that place
 * (`into`). A folder on the way to the agent's own checkout (`isOnTheWay`) is passed through freely.
 */
function follow(folder: string, target: string, isOthers: (path: string) => boolean, isOnTheWay: (path: string) => boolean): { end?: string; into?: string } {
  let at = folder;
  let left: string[] = [];
  const take = (text: string) => {
    if (isAbsolute(text)) at = '/';
    left = [...text.split('/'), ...left];
  };
  take(target);
  let into: string | undefined;
  let links = 0;
  for (let step = left.shift(); step !== undefined; step = left.shift()) {
    if (step === '' || step === '.') continue;
    if (step === '..') {
      at = dirname(at);
      continue;
    }
    const next = join(at, step);
    const there = lookAt(next);
    if (there === undefined) {
      // Nothing yet: where it would be, taking what is missing for plain folders.
      const end = join(next, ...left);
      let nearest = end;
      while (lookAt(nearest) === undefined) nearest = dirname(nearest);
      const real = existsSync(nearest) ? realpathSync(nearest) : dirname(nearest);
      return { into: into ?? (isOthers(at) || isOthers(real) ? end : undefined) };
    }
    if (there.isSymbolicLink()) {
      if (++links > MOST_LINKS_ON_THE_WAY) return { into };
      take(readlinkSync(next));
      continue;
    }
    at = next;
    if (into === undefined && isOthers(at) && !isOnTheWay(at)) into = at;
  }
  return { end: at, into: into ?? (isOthers(at) ? at : undefined) };
}

/** Where `target`, given in `folder`, ends, or would be with nothing there yet: every place counts, and none on the way. */
const placeOf = (folder: string, target: string): string | undefined => follow(folder, target, () => true, () => true).into;

/** Whether a file in the folder at `path` can be opened by its name, listed or not. */
function canEnter(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Everything but folders in `folder`, at any depth, by its path. No link is followed. Claude Code's own worktrees below it
 * are left out: the `.claude/worktrees` it meets is told to `onWorktrees`, to be looked through by itself. There, with no
 * `onWorktrees`, the checkouts of its subagents, each with a `.git` of its own, are left out, and nothing else. A folder
 * that can't be read is left out too, and told to `unread`.
 */
function* filesIn(folder: string, unread: (path: string, error: unknown) => void, onWorktrees?: (path: string) => void): Generator<{ path: string; isLink: boolean }> {
  const left = [folder];
  for (let at = left.pop(); at !== undefined; at = left.pop()) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (error) {
      unread(at, error);
    }
    for (const entry of entries) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        if (onWorktrees === undefined) {
          if (lookAt(join(path, '.git')) === undefined) left.push(path);
        } else if (path.endsWith(`/${HARNESS_WORKTREES}`)) onWorktrees(path);
        else left.push(path);
      } else yield { path, isLink: entry.isSymbolicLink() };
    }
  }
}

/** Where `path` really is; undefined with nothing there. Throws when that can't be told. */
function realPlace(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/**
 * Where `cwd` really is: as the system reads it, and as a shell's `cd` does, which takes a `..` by the text. Without one
 * that has nothing there. Throws when that can't be told.
 */
export function realPlacesOf(cwd: string): string[] {
  return [...new Set([realPlace(cwd), realPlace(resolve(cwd))])].filter((place) => place !== undefined);
}

/** The folder of `top` that `path` really is, by what each is, so in any case and by any mount; undefined when it is not in there, or that can't be told. */
function realFolderIn(top: string, path: string): string | undefined {
  try {
    // The system's own, which follows a link before a `..` after it. Node's keeps the text's capitals and drops the `..` first.
    const real = realpathSync.native(path);
    const whole = identityOf(top);
    for (let at = real; ; at = dirname(at)) {
      if (isSame(identityOf(at), whole)) return relative(at, real);
      if (dirname(at) === at) return undefined;
    }
  } catch {
    return undefined;
  }
}

/**
 * The folder of the checkout `worktree` that an agent in `cwd` works in, '' for all of it: by the path it was given, and
 * by where that really is, when they differ. None when neither is in the checkout. With a `..` after a link in `cwd`, the
 * system goes to one folder and a shell's `cd` to another: both count, and there is none unless both are in the checkout.
 */
export function foldersOf(worktree: string, cwd: string): string[] {
  const real = realFolderIn(worktree, cwd);
  const given = relative(worktree, cwd) === '' || isInside(worktree, cwd) ? relative(worktree, cwd) : undefined;
  if (cwd.split('/').includes('..')) {
    const shells = realFolderIn(worktree, resolve(cwd));
    return real === undefined || shells === undefined ? [] : [...new Set([given ?? real, real, shells])];
  }
  if (real === undefined) return given === undefined ? [] : [given];
  return given === undefined || given === real ? [real] : [given, real];
}

/**
 * The text of the plain file at `path`, by any links, and where it is. Undefined for anything else, for one too large, and
 * for one that can't be read, as then a harness can't read it either.
 */
function textAt(path: string): { real: string; text: string } | undefined {
  try {
    const real = realpathSync(path);
    return withPlainFile(real, (file, { size }) => (size > MOST_BYTES ? undefined : { real, text: readFileSync(file, 'utf8') }));
  } catch {
    return undefined;
  }
}

/**
 * Tells `onPlace` each file that those at `paths` name as more of an agent's setup (`namedIn`), and that those name in
 * turn, there or not yet, with the one that names it. A name for every folder is looked for in each of `levels`. No more
 * than `MOST_HOPS` from `paths` and `MOST_NAMED` different names, the nearest to the top first: what is past them is left
 * out.
 */
function eachNamed(paths: readonly string[], levels: readonly string[], onPlace: (place: string, by: string) => void): void {
  const depth = (path: string) => path.split('/').length;
  const met = new Set(paths);
  const looked = new Set<string>();
  let left = MOST_NAMED;
  let at = [...paths].sort((one, other) => depth(one) - depth(other));
  for (let hop = 0; hop < MOST_HOPS && at.length > 0; hop++) {
    const next: string[] = [];
    for (const path of at) {
      const read = textAt(path);
      if (read === undefined) continue;
      const { files, everywhere } = namedIn(path, read.text);
      // A file read through a link may be taken to be in either folder, and a `..` after a link by its text or by the disk.
      const wanted = [
        ...files.flatMap((name) => [...new Set([dirname(path), dirname(read.real)])].flatMap((folder) => [...new Set([name, normalize(name)])].map((each) => [folder, each] as const))),
        ...everywhere.flatMap((name) => levels.map((folder) => [folder, name] as const)),
      ];
      for (const [folder, name] of wanted) {
        const lookup = `${folder}\0${name}`;
        if (looked.has(lookup)) continue;
        looked.add(lookup);
        if (--left < 0) return;
        let place: string | undefined;
        try {
          place = placeOf(folder, name);
          // A folder is no import.
          if (place === undefined || lookAt(place)?.isDirectory() === true) continue;
        } catch {
          continue;
        }
        onPlace(place, path);
        if (met.has(place)) continue;
        met.add(place);
        next.push(place);
      }
    }
    at = next;
  }
}

/**
 * Where the links in what an agent is set up by (`SETUP_PATHS`) lead inside `root`, the real path of a checkout, and the
 * links in the folders those lead to: each such place, there or not yet, with the first link to it by its path from
 * `root`. Read in `root` and each folder down to each of `folders`. So is a `.git` in `root` that is a link. One that leads
 * to all of `root` could make it a skill, and stands for the `SKILL.md` there alone. No more than `most` files are looked
 * at, the setup itself first: what is past them is left out. So is each file that the Markdown and TOML in all that names
 * as more of the setup (`eachNamed`), with the first to name it. Throws for a folder that can be entered but not listed.
 */
export function setupLinkEnds(root: string, folders: readonly string[], most = MOST_CONFIG_FILES): Map<string, string> {
  const ends = new Map<string, string>();
  const looked = new Set<string>();
  const isLooked = (path: string): boolean => looked.has(path) || (dirname(path) !== path && isLooked(dirname(path)));
  const unread = (path: string, error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    // Gone since, or a file. One that can't be entered either is closed to the harness too.
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL' || !canEnter(path)) return;
    throw new Error(`${relative(root, path) || root} can't be read (${code ?? String(error)}), so where its links lead can't be checked, and an export never goes in what an agent is set up by: make it readable`);
  };
  const files = function* () {
    const git = join(root, '.git');
    if (lookAt(git)?.isSymbolicLink() === true) {
      yield { path: git, isLink: true };
      // No setup of an agent is in there, however much else is.
      for (const end of ends.keys()) looked.add(end);
    }
    for (const folder of folders) for (const { path, entry } of configEntries(root, folder, [], unread, SETUP_PATHS)) yield { path: join(root, path), isLink: entry.isSymbolicLink() };
    // Those found on the way come after, each looked through once.
    for (const end of ends.keys()) {
      if (isLooked(end)) continue;
      looked.add(end);
      yield* filesIn(end, unread, () => {});
    }
  };
  const texts: string[] = [];
  let count = 0;
  for (const { path, isLink } of files()) {
    if (++count > most) break;
    if (/\.(?:md|toml)$/i.test(path)) texts.push(path);
    if (!isLink) continue;
    let end: string | undefined;
    try {
      // Every place counts, and none on the way: the end, or where it would be.
      end = placeOf(dirname(path), readlinkSync(path));
    } catch (error) {
      unread(path, error);
      continue;
    }
    if (end === root) end = join(root, 'SKILL.md');
    if (end !== undefined && isInside(root, end) && !ends.has(end)) ends.set(end, relative(root, path));
  }
  const levels = new Set(folders.flatMap((folder) => [root, ...folder.split('/').map((_, index, steps) => join(root, ...steps.slice(0, index + 1)))]));
  eachNamed(texts, [...levels], (place, by) => {
    if (isInside(root, place) && !ends.has(place)) ends.set(place, relative(root, by));
  });
  return ends;
}

/**
 * Why an agent may not start in `cwd`, a folder of the checkout `worktree`: a link in its project config (`projectConfigPaths`),
 * or in a folder of the checkout that one leads to, leads into the board's worktrees folder, outside the checkout itself,
 * or to a folder that holds it. Other agents work there, and what one has at the link's end would be this one's config.
 * Nor may it when `cwd` is not in the checkout, by its path or where that leads, or when links on its way lead to where
 * other agents work. Undefined when it may.
 *
 * With `orCould`, so does a link with nothing at its end yet, as an agent could put something there later; and more
 * files than are looked at (`most`), or something there that can't be read, are refused too. Without, such a link is only
 * broken, and a folder that can be neither listed nor entered is left out, as the harness can't read it either: both let
 * it start. One that can be entered refuses it, as a file in it opens by its name.
 * A link to anywhere else out of the checkout is left alone, and what is there isn't looked through.
 *
 * Read from the disk, each time an agent starts: git isn't asked, and a link is followed as the harness would.
 */
export function configLinkRefusal({ worktreesDir, worktree, cwd }: { worktreesDir: string; worktree: string; cwd: string }, orCould: boolean, most = MOST_CONFIG_FILES): string | undefined {
  const shown = (text: string) => JSON.stringify(text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text);
  try {
    const works = foldersOf(worktree, cwd);
    if (works.length === 0) {
      const why = cwd.split('/').includes('..') ? 'has a ".." in it, and the system and a shell don\'t both take it for a folder of its checkout' : 'is not in its checkout';
      return `the folder it works in, ${shown(cwd)}, ${why}`;
    }
    const all = statSync(worktreesDir, { bigint: true, throwIfNoEntry: false });
    // With no worktrees yet, there is nowhere another agent works.
    if (all === undefined) return undefined;
    const own = realpathSync(worktree);
    const ownFolder = statSync(own, { bigint: true });
    // The worktrees folder can be kept in the user's checkout, where an agent may work too.
    const isOwn = within(ownFolder);
    const isInAll = within(all);
    const allInOwn = isOwn(realpathSync(worktreesDir));
    const isOthers = (path: string) => isInAll(path) && (allInOwn || !isOwn(path));
    const isOnTheWay = holding(own);
    const holdsAll = holding(realpathSync(worktreesDir));

    // One that no link leads to is the checkout's own, though it be the folder the worktrees are kept in.
    const real = realPlacesOf(cwd).find((place) => place !== join(own, relative(worktree, cwd)) && isOthers(place));
    if (real !== undefined) {
      return `the folder it works in, ${shown(cwd)}, is really ${shown(real)}, in the folder where the board keeps other agents' worktrees. Pick a folder of its own checkout`;
    }

    let unreadable: { path: string; code: string } | undefined;
    const unread = (path: string, error: unknown) => {
      const { code } = error as NodeJS.ErrnoException;
      // Gone since it was listed, or no link or folder any more: no part of the config now.
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL') return;
      if (orCould || canEnter(path)) unreadable ??= { path, code: code ?? String(error) };
    };
    const met = new Set<string>();
    let looked = 0;
    const folders: string[] = [];
    // Looked through last, so that what is in there takes no other folder's place among the `most` files looked at.
    const worktrees = new Set<string>();
    const linked = function* () {
      for (let each = folders.pop(); each !== undefined; each = folders.pop()) yield* filesIn(each, unread, (path) => worktrees.add(path));
    };
    const config = function* () {
      // The folders share the config of those above them both, at the root at least.
      const given = new Set<string>();
      for (const folder of works) {
        for (const { path, entry } of configEntries(own, folder, [], unread)) {
          if (given.has(path)) continue;
          given.add(path);
          yield { path: join(own, path), isLink: entry.isSymbolicLink() };
        }
      }
      yield* linked();
      for (const each of worktrees) {
        yield* filesIn(each, unread);
        yield* linked();
      }
    };
    for (const { path, isLink } of config()) {
      if (++looked > most) {
        if (orCould) return `its project config and the folders its links lead to have more than ${most.toLocaleString('en')} files, too many to check where each link leads`;
        break;
      }
      if (!isLink || met.has(path)) continue;
      met.add(path);
      let followed: ReturnType<typeof follow>;
      try {
        followed = follow(dirname(path), readlinkSync(path), isOthers, isOnTheWay);
      } catch (error) {
        unread(path, error);
        continue;
      }
      const { end, into } = followed;
      const holder = into === undefined && end !== undefined && holdsAll(end) ? end : undefined;
      if (holder !== undefined || (into !== undefined && (orCould || existsSync(path)))) {
        const leads = `its project config has or uses ${shown(relative(own, path))}, a link to ${shown(readlinkSync(path))}. From this checkout that leads to ${shown(holder ?? into!)}`;
        return holder === undefined
          ? `${leads}, in the folder where the board keeps other agents' worktrees. Commit the files themselves in place of the link, or make it lead somewhere else`
          : `${leads}, which holds the folder where the board keeps other agents' worktrees, so their files could be read as this agent's config. Make the link lead to the folder it really needs`;
      }
      if (end !== undefined && !met.has(end) && isOwn(end) && lookAt(end)?.isDirectory() === true) {
        met.add(end);
        folders.push(end);
      }
    }
    if (unreadable === undefined) return undefined;
    const { path, code } = unreadable;
    return (
      `${shown(relative(own, path) || own)} can't be read (${code}), so where the links in its project config lead can't be checked. Make it readable` +
      (path === own ? '' : ', or take it out of what that config uses')
    );
  } catch (error) {
    return `where the links in its project config lead can't be checked (${(error as Error).message})`;
  }
}
