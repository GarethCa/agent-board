// Reading a file an agent names, and writing the user's text to one: a document's save, and a plan's approved version.
// Only a plain file is read, never waiting on a pipe or through a link. Only a real file inside the agent's worktree is written, never
// through a link, and whole, so a reader never sees half of it.
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

/** The real path of `path`, links resolved; `path` itself if it can't be resolved. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether `path` is inside `folder`. */
export function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
}

/** macOS's `O_NOFOLLOW_ANY`, which Node doesn't name: refuses a link anywhere in the path. Not to be joined with `O_NOFOLLOW`. */
const O_NOFOLLOW_ANY = 0x20000000;

/** Opens the file at `path` for reading, never waiting on a pipe. Throws if any part of `path`, a real path, is a link. */
function openLinkFree(path: string): number {
  const mac = process.platform === 'darwin';
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (mac ? O_NOFOLLOW_ANY : constants.O_NOFOLLOW));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new Error('its path goes through a link', { cause: error });
    throw error;
  }
  if (mac) return file;
  // Linux looks only at the last part as it opens: where the open file is tells of the folders.
  try {
    if (readlinkSync(`/proc/self/fd/${file}`) !== path) throw new Error('its path goes through a link');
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
  const file = openLinkFree(path);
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
 * when it can.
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
 * Writes `text` to the file at `path` whole, through a file beside it renamed over it, so a reader never sees half of
 * it; it keeps the file's mode.
 */
export function writeWhole(path: string, text: string, mode: number): void {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, text);
    chmodSync(temporary, mode & 0o7777);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
