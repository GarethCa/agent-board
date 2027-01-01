// Where an agent's exported whiteboard is written (`agent-board whiteboard export --out`), in the agent's own
// shell and so under its own sandbox: only inside its worktree, never through a link or in what git or an agent is set
// up by, over nothing unless told to, and whole or not at all. The folder is opened once and written in as it was opened,
// so one swapped for a link after the check takes nothing outside. Only the CLI uses this: a tool runs in the daemon, and
// writes no file.
import { randomUUID } from 'node:crypto';
import { closeSync, constants, linkSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setupLinkEnds } from './config-links.ts';
import { diskFold, SETUP_PATHS } from './project-config.ts';
import { inPlainWords, isInside, realPath, withFolder } from './user-files.ts';

/** A file or folder to be made: `folder`, the real path of the one it goes in, is there. */
export interface OutPlace {
  folder: string;
  name: string;
  path: string;
}

const SETUP = new Map(['.git', ...SETUP_PATHS].map((name) => [diskFold(name), name]));

/** What git or an agent is set up by that a disk may take `name` for; undefined for any other name. */
export const setupNamed = (name: string): string | undefined => SETUP.get(diskFold(name));

const kept = (what: string, root: string) => new Error(`an export never goes in ${what}: it may go anywhere else in your worktree, ${root}`);

/** Where `path` (absolute) is, if an agent whose worktree is `root`, and which works in the folder `cwd` of it, may write there. Throws why not. */
export function outPlace(root: string, path: string, cwd = root): OutPlace {
  const wanted = resolve(path);
  const real = realPath(root);
  // The worktree may be named through a link above it: what is under it may not.
  const named = [real, resolve(root)].find((each) => isInside(each, wanted));
  if (named === undefined) throw new Error(`an export goes only inside your own worktree, ${real}: ${wanted} is not in it`);
  const steps = relative(named, wanted).split(sep);
  for (const step of steps) {
    const setup = setupNamed(step);
    if (setup !== undefined) throw kept(`${setup}, which ${setup === '.git' ? 'git' : 'an agent'} is set up by`, real);
  }
  const place = join(real, ...steps);
  const folder = dirname(place);
  let there: string;
  try {
    there = realpathSync(folder);
  } catch {
    throw new Error(`there is no folder ${folder}: make it first`);
  }
  if (there !== folder) throw new Error(`${folder} goes through a link: give the path without it`);
  const works = realPath(cwd);
  const folders = [folder, ...(isInside(real, works) ? [works] : [])].map((each) => relative(real, each));
  const at = diskFold(place);
  for (const [end, link] of setupLinkEnds(real, folders)) {
    const there = diskFold(end);
    // A new folder may also hold what a link leads to, once its files are made.
    if (at === there || isInside(there, at) || isInside(at, there)) throw kept(`${relative(real, end)}, which ${link} leads to and ${link === '.git' ? 'git' : 'an agent'} is set up by`, real);
  }
  return { folder, name: basename(place), path: place };
}

const taken = (path: string, how: string) => new Error(`there is already something at ${path}: ${how}`);

const INSTEAD = 'give another name, or --replace to write over it';
const NEW_FOLDER = 'several sources go in a new folder, so give another name';

function writeNew(path: string, bytes: Buffer | string): void {
  const file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
  try {
    writeFileSync(file, bytes);
  } finally {
    closeSync(file);
  }
}

/** What `write` makes in the folder `place` goes in, by a path to that very folder. What the disk refuses is said of `place.path`. */
const inFolderOf = <T>(place: OutPlace, write: (folder: string) => T): T =>
  withFolder(place.folder, (folder) => inPlainWords(`writing ${place.path}`, () => `there is no folder ${place.folder} any more`, () => write(folder)));

/** Throws if something is at `target`, which is `place`, that isn't to be written over. */
function refuseTaken(place: OutPlace, target: string, replace: boolean): void {
  const found = lstatSync(target, { throwIfNoEntry: false });
  if (found === undefined) return;
  if (!found.isFile()) throw taken(place.path, 'it is not a plain file, so give another name');
  if (!replace) throw taken(place.path, INSTEAD);
}

const temporaryIn = (folder: string) => join(folder, `.agent-board-${randomUUID()}.tmp`);

/** Throws if `folder` takes no new file: a sandbox's rules show only when one is made. */
function tryFolder(folder: string): void {
  const temporary = temporaryIn(folder);
  writeNew(temporary, '');
  rmSync(temporary);
}

/** Throws why `writeOut` would refuse, as things are now: for before the slow work of making what is written. */
export const checkOut = (place: OutPlace, replace: boolean): void =>
  inFolderOf(place, (folder) => {
    refuseTaken(place, join(folder, place.name), replace);
    tryFolder(folder);
  });

/** `checkOut` for `writeOutFolder`. */
export const checkOutFolder = (place: OutPlace): void =>
  inFolderOf(place, (folder) => {
    if (lstatSync(join(folder, place.name), { throwIfNoEntry: false }) !== undefined) throw taken(place.path, NEW_FOLDER);
    tryFolder(folder);
  });

/** Writes `bytes` at `place`; with `replace`, over a plain file there. */
export function writeOut(place: OutPlace, bytes: Buffer, replace: boolean): void {
  inFolderOf(place, (folder) => {
    const target = join(folder, place.name);
    refuseTaken(place, target, replace);
    const temporary = temporaryIn(folder);
    try {
      writeNew(temporary, bytes);
      if (replace) renameSync(temporary, target);
      // Unlike a rename, this takes no name that is taken, however late it was.
      else linkSync(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw taken(place.path, INSTEAD);
      throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}

/** Makes the folder `place` with `files` in it. */
export function writeOutFolder(place: OutPlace, files: readonly { name: string; text: string }[]): void {
  inFolderOf(place, (parent) => {
    const made = join(parent, place.name);
    try {
      mkdirSync(made);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw taken(place.path, NEW_FOLDER);
      throw error;
    }
    try {
      withFolder(place.path, (folder) => {
        const written: string[] = [];
        try {
          for (const { name, text } of files) {
            const setup = setupNamed(name);
            if (setup !== undefined) throw new Error(`no source is written as ${setup}, which an agent is set up by`);
            const path = join(folder, basename(name));
            writeNew(path, text);
            written.push(path);
          }
        } catch (error) {
          for (const path of written) rmSync(path, { force: true });
          throw error;
        }
      });
    } catch (error) {
      // Only ever an empty one: anything put there meanwhile stays.
      try {
        rmdirSync(made);
      } catch {
        // What went wrong first is what to say.
      }
      throw error;
    }
  });
}
