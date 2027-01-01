// Reading a file an agent names, and writing the user's text to one: a document's save, and a plan's approved version.
// Only a plain file is read, never waiting on a pipe or through a link. Only a real file inside the agent's worktree is written, never
// through a link, and whole, so a reader never sees half of it.
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type BigIntStats, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { getSystemErrorMessage } from 'node:util';

/** The real path of `path`, links resolved; `path` itself if it can't be resolved. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether `path` is inside `folder`, not the folder itself. A name in it may start with `..`, so only `..` as a whole step leaves it. */
export function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== '' && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** macOS's `O_NOFOLLOW_ANY`, which Node doesn't name: refuses a link anywhere in the path. Not to be joined with `O_NOFOLLOW`. */
const O_NOFOLLOW_ANY = 0x20000000;

const THROUGH_A_LINK = 'its path goes through a link';

/** Opens `path` for reading, never waiting on a pipe. `noFollow` is the flag that refuses a link, in words of our own. */
function openForReading(path: string, noFollow: number): number {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | noFollow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new Error(THROUGH_A_LINK, { cause: error });
    throw error;
  }
}

/** Opens the file or folder at `path` for reading, never waiting on a pipe. Throws if any part of `path`, a real path, is a link. */
function openLinkFree(path: string): number {
  const mac = process.platform === 'darwin';
  const file = openForReading(path, mac ? O_NOFOLLOW_ANY : constants.O_NOFOLLOW);
  if (mac) return file;
  // Linux looks only at the last part as it opens: where the open file is tells of the folders.
  try {
    if (readlinkSync(`/proc/self/fd/${file}`) !== path) throw new Error(THROUGH_A_LINK);
    return file;
  } catch (error) {
    closeSync(file);
    throw error;
  }
}

/**
 * What `use` makes of the plain file at `path`, a real path, open for reading, and its stat, taken from the open file so
 * it is the one read. Throws for anything but a plain file, and if any part of `path` is a link by now: so what is read
 * is in the folder `path` says, whatever is swapped meanwhile. Never waits on a pipe, which would hold up the whole
 * daemon.
 */
export function withPlainFile<T>(path: string, use: (file: number, stat: Stats) => T): T {
  return usePlainFile(openLinkFree(path), use);
}

/** What `use` makes of the open `file` and its stat; throws for anything but a plain file. Closes it. */
function usePlainFile<T>(file: number, use: (file: number, stat: Stats) => T): T {
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Error('it is not a plain file');
    return use(file, stat);
  } finally {
    closeSync(file);
  }
}

/**
 * Why the file at `path`, a real path when it was shown, can't be written now: gone, or made a link since. Undefined
 * when it can. This is for the words the user reads: `rewriteWhole` itself is what never writes through a link.
 */
export function whyNotWritable(path: string): string | undefined {
  let link: boolean;
  try {
    link = lstatSync(path).isSymbolicLink();
  } catch {
    return 'the file is gone: it was moved or deleted since it was shown';
  }
  if (link || realPath(path) !== path) return "the file has been made a link since it was shown, so it isn't written: show it again";
  return undefined;
}

/**
 * A path to the open `folder` itself, whatever its name leads to by now: macOS finds a folder by its disk and number,
 * which stays its own while it is held open; Linux by the open file.
 */
function pathOfOpen(folder: number, { dev, ino }: BigIntStats): string {
  return process.platform === 'darwin' ? `/.vol/${dev}/${ino}` : `/proc/self/fd/${folder}`;
}

/** Whether `path` leads to the very folder of `opened`: false as well when it can't be looked up, for whatever reason. */
function leadsTo(path: string, opened: BigIntStats): boolean {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return dev === opened.dev && ino === opened.ino;
  } catch {
    return false;
  }
}

/**
 * What `step` of a save returns. A system error it throws names the path to the open folder, which means nothing to
 * who reads it, so it is thrown anew as `doing` (which names the real folder or file) and the system's reason, or as
 * `gone` says when something is missing, or as `tooLong` does when a name is. Any other error is thrown as it is.
 */
export function inPlainWords<T>(doing: string, gone: () => string | undefined, step: () => T, tooLong?: string): T {
  try {
    return step();
  } catch (error) {
    const { code, errno } = error as NodeJS.ErrnoException;
    if (errno === undefined) throw error;
    throw new Error((code === 'ENOENT' ? gone() : code === 'ENAMETOOLONG' ? tooLong : undefined) ?? `${doing} failed: ${getSystemErrorMessage(errno)}`, { cause: error });
  }
}

const folderGone = (path: string) => `the folder ${path} is gone: it was moved or deleted since the file was shown`;

/** That the folder `opened` is gone from `path`, or undefined: when it is there, and when nobody can look, as in a folder closed to the daemon. */
function whyGone(path: string, opened: BigIntStats): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return dev === opened.dev && ino === opened.ino ? undefined : folderGone(path);
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? folderGone(path) : undefined;
  }
}

/**
 * What `use` makes with a path to the folder at `path`, a real path, that leads to that very folder whatever is swapped
 * meanwhile. The folder is held open until `use` returns. Throws if any part of `path` is a link, and on a disk that
 * has no such paths (exFAT, for one). `use` is told how to say that the folder is gone, if it is: `path` is looked up
 * again for those words alone, never to decide what is written. `pathTo` stands in for such a disk in tests.
 */
export function withFolder<T>(path: string, use: (through: string, gone: () => string | undefined) => T, pathTo = pathOfOpen): T {
  const folder = inPlainWords(`opening the folder ${path}`, () => folderGone(path), () => openLinkFree(path));
  try {
    const opened = fstatSync(folder, { bigint: true });
    const through = pathTo(folder, opened);
    const gone = () => whyGone(path, opened);
    if (!leadsTo(through, opened)) {
      throw new Error(gone() ?? "files on this disk can't be saved from here: its format doesn't let agent-board check where the file goes");
    }
    return use(through, gone);
  } finally {
    closeSync(folder);
  }
}

/**
 * Writes what `rewrite` makes of the plain file at `path`, a real path, over it, and returns the new file's stat. The
 * file is read and written in one folder, opened once and through no link, so what is written lands in the folder
 * `path` said, whatever is swapped meanwhile. It is written whole, through a file beside it renamed over it, so a
 * reader never sees half of it, and keeps the file's mode. Nothing is written if `rewrite` throws. `pathTo` is as for
 * `withFolder`.
 */
export function rewriteWhole(path: string, rewrite: (file: number, stat: Stats) => string, pathTo = pathOfOpen): Stats {
  const parent = dirname(path);
  return withFolder(parent, (folder, gone) => {
    const target = join(folder, basename(path));
    const source = inPlainWords(`reading the file ${path}`, () => gone() ?? whyNotWritable(path), () => openForReading(target, constants.O_NOFOLLOW));
    const { text, mode } = usePlainFile(source, (file, stat) => ({ text: rewrite(file, stat), mode: stat.mode }));
    const temporary = join(folder, `.${basename(path)}.${randomUUID()}.tmp`);
    try {
      const stat = inPlainWords(`writing in the folder ${parent}`, gone, () => {
        // Closed to others until it has the file's own mode.
        const file = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          writeFileSync(file, text);
          fchmodSync(file, mode & 0o7777);
          return fstatSync(file);
        } finally {
          closeSync(file);
        }
        // The temporary file's name is longer than the file's own, which may be fine.
      }, `the file ${path} can't be saved from here: its name is too long`);
      inPlainWords(`replacing the file ${path}`, gone, () => renameSync(temporary, target));
      return stat;
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Why the save failed is what the user needs, not why this did.
      }
      throw error;
    }
  }, pathTo);
}
