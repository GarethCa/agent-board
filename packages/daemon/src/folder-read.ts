// Files read from a folder an agent may be writing in, through no link, in a process that goes from folder to folder
// (`folder-walk.ts`): each is copied from the file as it was opened to a folder of the daemon's own, for git to read there,
// but for a large one, which git reads from the file as it was opened.
import { mkdirSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { checkPathsInside, walkFolders } from './folder-walk.ts';
import type { GitCommand } from './git.ts';
import { inLine } from './text-words.ts';

/** The most bytes in a file that is copied: git is started for each larger one alone, and given it to read. */
export const COPIED_BYTES = 4 * 1024 * 1024;

/** The most bytes copied at once (`copyFiles`): the disk a worktree's changes need is this, whatever their size or number. */
export const COPIES_BYTES = 128 * 1024 * 1024;

/** How much longer than its git the process that reads may take, so that it is there to end it. */
const GIT_ENDS_MS = 5_000;

/** The size at which git takes no notice of a `.gitattributes`. Under it one is copied, as git reads it only by its name. */
const ATTRIBUTES_BYTES = 100 * 1024 * 1024;

/**
 * Copies the `files` it is given to `into`, and writes what it found of each to `foundList`. A file is opened by its bare
 * name, through no link and without waiting on a pipe, and everything after is asked of what was opened: its kind, whether
 * it may be run, its bytes. What stands at a name that is a link is the link's own text. The `.gitattributes` of each folder
 * on the way is copied too, where it is a file, as git goes by those beside the files it hashes.
 *
 * It stops once the copies would pass `most` bytes, with nothing found of the files it hasn't come to. A file of more than
 * `large` isn't copied: `git` hashes it from the file as it was opened, run among the copies, with the attributes there.
 */
const READ = `
const { spawnSync } = require('node:child_process');
const { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readSync, writeFileSync } = require('node:fs');
const [wanted, into, foundList, { large, most, attributes }, until] = JSON.parse(process.argv[1]);
const { files, git, write, attributesNames, notNames } = JSON.parse(readFileSync(0, 'utf8'));
const TURNS = 5;
const buffer = Buffer.allocUnsafe(1 << 20);
const newFolder = () => ({ folders: new Map(), files: [], copies: new Set() });
let left = most;
let full = false;
const root = newFolder();
const found = [];
files.forEach(({ path, copy }, at) => {
  const names = path.split('/');
  const name = names.pop();
  let folder = root;
  folder.copies.add(copy);
  for (const each of names) {
    if (!folder.folders.has(each)) folder.folders.set(each, newFolder());
    folder = folder.folders.get(each);
    folder.copies.add(copy);
  }
  folder.files.push({ name, copy, at });
});
const all = (folder, what) => {
  for (const { at } of folder.files) found[at] = { is: what };
  for (const inner of folder.folders.values()) all(inner, what);
};
const placeOf = (copy) => [into, copy, ...trail].join('/');
const isAttributes = (name) => attributesNames.includes(name);
// Whether there is room for one more, each file taking up a block at least. The first always has some, unless the
// attributes on its own way take it all.
const fits = (size) => {
  if (size + 4096 <= left) return true;
  if (!found.some((each) => each)) fail('EFBIG', 'the .gitattributes files on the way are too large');
  full = true;
  return false;
};
const hash = (file, copy) => {
  const path = trail.join('/');
  const args = [...git.args, 'hash-object', ...(write ? ['-w'] : []), '--stdin', '--path=' + path];
  const timeout = Math.max(until - Date.now(), 1);
  const { error, status, signal, stdout, stderr } = spawnSync('git', args, { cwd: into + '/' + copy, env: git.env, stdio: [file, 'pipe', 'pipe'], encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
  if (error) fail(error.code, 'git hash-object failed: ' + error.message);
  if (status !== 0) fail('GIT', 'git hash-object failed: ' + (stderr.trim() || signal));
  return stdout.trim();
};
// As many bytes as it had when opened, as one that is written to all the while has no end.
const copyTo = (from, size, path) => {
  const to = openSync(path, 'wx', 0o600);
  try {
    for (let left = size; left > 0; ) {
      const count = readSync(from, buffer, 0, Math.min(left, buffer.length), null);
      if (count === 0) break;
      for (let put = 0; put < count; ) put += writeSync(to, buffer, put, count - put);
      left -= count;
    }
  } finally {
    closeSync(to);
  }
};
const read = (name, copy, at) => {
  const place = placeOf(copy);
  trail.push(name);
  for (let turn = 1; ; turn += 1) {
    let file;
    try {
      file = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error.code === 'ENOENT' || notNames.includes(error.code)) return { is: 'gone' };
      if (error.code !== 'ELOOP') {
        // What can't be opened at all, as a socket, for which each system has an error of its own.
        const stat = lstatSync(name, { throwIfNoEntry: false });
        if (!write && at !== undefined && stat?.isFile() && ['EACCES', 'EPERM'].includes(error.code)) return { is: 'unreadable' };
        if (stat === undefined || stat.isFile() || stat.isSymbolicLink()) throw error;
        return { is: stat.isDirectory() ? 'folder' : 'other' };
      }
      let target;
      // Something else by now: looked at anew.
      if (!unless(['EINVAL', 'ENOENT'], () => (target = readlinkSync(name, 'buffer')))) {
        if (turn < TURNS) continue;
        fail('SWAPPED');
      }
      if (at === undefined) return;
      if (!fits(target.length)) return;
      writeFileSync([into, 'links', at].join('/'), target, { flag: 'wx', mode: 0o600 });
      left -= target.length + 4096;
      return { is: 'link' };
    }
    try {
      const stat = fstatSync(file);
      if (!stat.isFile()) return { is: stat.isDirectory() ? 'folder' : 'other' };
      const is = stat.mode & 0o100 ? 'program' : 'file';
      if (stat.size > (isAttributes(name) ? attributes : large)) return at === undefined ? undefined : { is, blob: hash(file, copy) };
      if (!fits(stat.size)) return;
      copyTo(file, stat.size, place + '/' + name);
      left -= stat.size + 4096;
      return { is };
    } finally {
      closeSync(file);
    }
  }
};
const go = (folder) => {
  for (const copy of folder.copies) mkdirSync(placeOf(copy), { recursive: true, mode: 0o700 });
  const readAt = ({ name, copy, at }) => {
    if (full) return;
    const what = read(name, copy, at);
    if (at !== undefined) found[at] = what;
    trail.pop();
  };
  // The attributes first, those among the files before the rest, as git needs them for a large file.
  for (const file of folder.files) if (isAttributes(file.name)) readAt(file);
  // Git too goes on without one it may not read.
  for (const copy of folder.copies) if (!unless(['EEXIST', 'EACCES'], () => readAt({ name: '.gitattributes', copy }))) trail.pop();
  for (const file of folder.files) if (!isAttributes(file.name)) readAt(file);
  const above = here();
  for (const [name, inner] of folder.folders) {
    if (full) return;
    let stat;
    unless(notNames, () => (stat = lstatSync(name, { throwIfNoEntry: false })));
    if (stat === undefined || !stat.isDirectory()) {
      all(inner, stat !== undefined && stat.isSymbolicLink() ? 'behind a link' : 'gone');
      continue;
    }
    trail.push(name);
    enter(name);
    go(inner);
    leave(above);
    trail.pop();
  }
};
run(() => {
  if (here() !== wanted) fail('SWAPPED');
  go(root);
  writeFileSync(foundList, JSON.stringify(found), { mode: 0o600 });
});
`;

/**
 * What was found at a path: a file, or one that may be run, copied to the folder `copy`, or, a large one, hashed as `blob`;
 * a link, its text in the file `text`; nothing; something behind a link, which is not in the folder at all; a folder; or
 * something else, as a pipe or a socket. A file that may not be read is one of its own only where nothing is written.
 */
export type FoundFile = ({ is: 'file' | 'program' } & ({ copy: string } | { blob: string })) | { is: 'link'; text: string } | { is: 'gone' | 'behind a link' | 'folder' | 'other' | 'unreadable' };

/** How many files the disk is asked about at once. */
const ASKED_AT_ONCE = 32;

/** Runs `ask` for each of `items`, a few at a time: the daemon does its other work between them, however many there are. */
export async function askEach<T>(items: readonly T[], ask: (item: T) => Promise<void>): Promise<void> {
  for (let at = 0; at < items.length; at += ASKED_AT_ONCE) await Promise.all(items.slice(at, at + ASKED_AT_ONCE).map(ask));
}

/** The errors for a name the disk can't have: one of git's, from another disk, so nothing is there. */
export const NOT_A_NAME = ['ENAMETOOLONG', 'EILSEQ'];

/** A key for a name, the same for those the disk takes for one. */
export type NameKey = (name: string) => string;

/**
 * The key of each name in `paths`, asked by a file made in the empty `folder` under each: a disk folds more than case, and
 * each kind its own letters. Names all in ASCII differ only in case to any disk, so those are told without asking.
 */
export async function namesOnDisk(folder: string, paths: readonly string[]): Promise<NameKey> {
  const names = [...new Set(['.gitattributes', ...paths.flatMap((path) => path.split('/'))])];
  if (names.every((name) => /^[\0-\x7f]*$/.test(name))) return (name) => name.toLowerCase();
  const keys = new Map<string, string>();
  await askEach(names, async (name) => {
    try {
      const file = await open(join(folder, name), 'a', 0o600);
      try {
        keys.set(name, String((await file.stat({ bigint: true })).ino));
      } finally {
        await file.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!NOT_A_NAME.includes(code)) throw new Error(`couldn't make a file named ${inLine(name)}: ${code}`, { cause: error });
    }
  });
  // A name it can't have is one with no other.
  return (name) => keys.get(name) ?? `not a name here: ${name}`;
}

/**
 * Which copy of the folder each of `paths` goes in, by number: two that are one name on the disk the copies are on, whole
 * or by a folder they are in, never go in the same one. `keyOf` gives the same key for the names that disk takes for one.
 */
export function copiesFor(paths: readonly string[], keyOf: NameKey): number[] {
  const copies: Map<string, string>[] = [];
  return paths.map((path) => {
    const names = path.split('/');
    const keys = names.map(keyOf);
    const keyed = names.map((_, at) => [keys.slice(0, at + 1).join('/'), names.slice(0, at + 1).join('/')] as const);
    let at = copies.findIndex((copy) => keyed.every(([key, each]) => (copy.get(key) ?? each) === each));
    if (at < 0) at = copies.push(new Map()) - 1;
    for (const [key, each] of keyed) copies[at]!.set(key, each);
    return at;
  });
}

/**
 * Finds what is at each of `paths` in `folder`, if that is still the one with the id `id` (`folderIdAt`), and copies the
 * files among them to a folder in `into`, at the same paths, with the `.gitattributes` that apply to them. `into`, an empty
 * folder, must be where no agent can write. No link is followed, one put in a folder's place meanwhile included: that
 * throws, as does a path that leads out of the folder, before anything is made.
 *
 * The copies take `COPIES_BYTES` at most. The paths there was no room for are left out of what is returned, to be asked for
 * again, in another folder, once these copies are deleted: at least one is always found. A file larger than `COPIED_BYTES`
 * is hashed at once instead, by `git`, a command for the folder it is run in, to which the call is added. The process that
 * does it all is ended at the time `until`. `keyOf` is `namesOnDisk`'s, of `paths` at least, on the disk `into` is on.
 *
 * With `write`, the blob of a large file is written to the object store, and a file that may not be read throws. Without,
 * for files that are only compared, nothing of them is kept, and such a file is found `unreadable`.
 */
export async function copyFiles(folder: string, id: string, paths: readonly string[], into: string, keyOf: NameKey, git: GitCommand, until: number, write: boolean): Promise<Map<string, FoundFile>> {
  checkPathsInside(paths);
  const copies = copiesFor(paths, keyOf);
  // Each name the disk may take for `.gitattributes`, as git reads it there under that one.
  const attributesNames = [...new Set(['.gitattributes', ...paths.map((path) => basename(path))])].filter((name) => keyOf(name) === keyOf('.gitattributes'));
  const foundList = join(into, 'found');
  mkdirSync(join(into, 'links'));
  const files = paths.map((path, at) => ({ path, copy: String(copies[at]) }));
  const limits = { large: COPIED_BYTES, most: COPIES_BYTES, attributes: ATTRIBUTES_BYTES };
  await walkFolders(READ, [id, into, foundList, limits, until], folder, 'read', Math.max(until - Date.now(), 1) + GIT_ENDS_MS, JSON.stringify({ files, git, write, attributesNames, notNames: NOT_A_NAME }));
  // From a file, as it may be more than the process may print.
  const found = JSON.parse(await readFile(foundList, 'utf8')) as ({ is: FoundFile['is']; blob?: string } | null)[];
  const all = new Map<string, FoundFile>();
  paths.forEach((path, at) => {
    const { is, blob } = found[at] ?? {};
    if (is === undefined) return;
    if (is === 'file' || is === 'program') all.set(path, blob === undefined ? { is, copy: join(into, String(copies[at])) } : { is, blob });
    else all.set(path, is === 'link' ? { is, text: join(into, 'links', String(at)) } : { is });
  });
  return all;
}
