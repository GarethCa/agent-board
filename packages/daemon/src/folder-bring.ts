// Files put in a folder an agent may be writing in, through no link, however fast one is put in a folder's place meanwhile.
// Git's own checkout goes by paths, so a link swapped in for a folder leads the rest of that folder's files out of it.
// Nor is what somebody saves there meanwhile lost, as with git: a file changed since it was looked at stops it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { privateFolder } from './config-copy.ts';
import { checkPathsInside, walkFolders } from './folder-walk.ts';

/**
 * Run by `walkFolders`, in the folder to change, if it is the one with the id `wanted`: once to look, which writes to the
 * file `seen` what is at each file the other run will touch, then once to put. That one first looks at them all again, and
 * stops if any changed, or if something that isn't to go is where a file or folder is to be put.
 *
 * It then sets each file `gone` lists aside, under a new name beside its own, and puts all that is in the folder `made` in
 * place. Each file is made anew at its own name, which fails if anything is there, a link too; one in its way is set aside
 * first. Nothing there is ever given a second name with `link`: on macOS that follows a link swapped in at the first, and
 * whoever writes in the folder could then change the file it leads to. Those set aside are looked at once more when all are
 * in, as they may have been written to by then, and only then deleted, with each folder that leaves empty, but for one
 * that `made` has, empty too: that is a repo's. When anything
 * fails before that, each step is undone, the last first: what can't go back to its name, as somebody saved something
 * there, stays beside it, and `note` says so. Once deleting has begun nothing is undone, as all that was brought is in: one
 * that can't be deleted, or was written to by then, stays beside its place, and what is printed names it.
 *
 * A file's stamp is what a rename leaves as it was, then its ctime; none for a folder. A folder is found again by the names
 * now on the way to it, each checked to have the id it had. Paths are kept as latin1, which holds any bytes.
 */
const BRING = `
const { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const [step, wanted, made, goneList, seenList] = JSON.parse(process.argv[1]);
const buffer = Buffer.allocUnsafe(1 << 20);
const at = (name) => lstatSync(name, { bigint: true, throwIfNoEntry: false });
const isFolder = (name) => at(name)?.isDirectory() === true;
const stampIn = (found) => found === undefined || found.isDirectory() ? undefined : [[idOf(found), found.mode, found.size, found.mtimeNs].join(), String(found.ctimeNs)];
const stampOf = (name) => stampIn(at(name));
const isSame = (one, other) => String(one) === String(other);
const entriesOf = (folder) => readdirSync(folder, { withFileTypes: true, encoding: 'buffer' }).map((entry) => ({ entry, name: entry.name, source: Buffer.concat([folder, Buffer.from('/'), entry.name]) }));
const goTrail = (names) => trail.splice(0, trail.length, ...names);
// The ids of the folders down to the one the process is in, and the name each is under now.
const way = [];
const names = new Map();
const within = (name, task) => {
  const above = here();
  trail.push(String(name));
  const id = enter(name);
  names.set(id, name);
  way.push(id);
  const result = task();
  leave(above);
  way.pop();
  trail.pop();
  return result;
};
/** What is at each file to touch; and the first thing in the way of what is made, if any. */
const look = (gone) => {
  const seen = {};
  const going = new Set();
  let blocked;
  const note = (name, path) => {
    const stamp = stampOf(name);
    if (stamp !== undefined) seen[path] = stamp;
    return stamp;
  };
  const down = ([name, ...rest], path) => {
    if (rest.length > 0) return isFolder(name) ? within(name, () => down(rest, path)) : undefined;
    const stamp = note(name, path);
    if (stamp !== undefined) going.add(stamp[0]);
  };
  const stays = (name) => {
    if (blocked !== undefined) return;
    if (isFolder(name)) within(name, () => { for (const each of readdirSync('.', { encoding: 'buffer' })) stays(each); });
    else {
      const stamp = stampOf(name);
      if (stamp !== undefined && !going.has(stamp[0])) blocked = [...trail, String(name)];
    }
  };
  const through = (folder, above) => {
    for (const { entry, name, source } of entriesOf(folder)) {
      const path = above + name.toString('latin1');
      if (entry.isDirectory() !== isFolder(name)) stays(name);
      if (!entry.isDirectory()) note(name, path);
      else if (isFolder(name)) within(name, () => through(source, path + '/'));
    }
  };
  for (const path of gone) down(path.split('/'), Buffer.from(path).toString('latin1'));
  through(Buffer.from(made), '');
  return { seen, blocked };
};
const put = (gone, seen) => {
  const from = process.cwd();
  // Each step taken, with how to undo it, and what is to be looked at and done once all are taken.
  const done = [];
  const did = (name, step) => done.push({ way: [...way], name, path: [...trail].join('/'), ...step });
  const goTo = ({ way: down, name }) => {
    way.length = 0;
    goTrail([]);
    process.chdir(from);
    if (here() !== wanted) fail('SWAPPED');
    for (const id of down) {
      const folder = names.get(id);
      trail.push(String(folder));
      if (enter(folder) !== id) fail('SWAPPED');
      way.push(id);
    }
    trail.push(String(name));
  };
  const asides = new Set();
  // The folders the checkout has, by id: none of them is deleted as it empties.
  const kept = new Set();
  // Those deleted: on a disk that takes two names for one, a file may be both deleted and brought.
  const dropped = new Set();
  const holds = (name, was) => stampOf(name)?.[0] === was[0];
  const putBack = (aside, name) => {
    if (at(name) !== undefined) fail('EEXIST', 'EEXIST: file already exists');
    renameSync(aside, name);
  };
  const setAside = (name) => {
    const aside = '.agent-board-' + randomUUID();
    renameSync(name, aside);
    asides.add(aside);
    return aside;
  };
  const takeFile = (name, was) => {
    if (!holds(name, was)) fail('CHANGED');
    const aside = setAside(name);
    const check = () => { if (!holds(aside, was)) fail('CHANGED'); };
    did(name, { aside, check, undo: () => putBack(aside, name), finish: () => { check(); unlinkSync(aside); } });
    check();
  };
  const isEmptied = (name) => within(name, () => readdirSync('.', { withFileTypes: true, encoding: 'buffer' }).every((entry) => asides.has(String(entry.name)) || (entry.isDirectory() && isEmptied(entry.name))));
  const clear = (name) => {
    within(name, () => { for (const each of readdirSync('.', { withFileTypes: true, encoding: 'buffer' })) if (each.isDirectory()) clear(each.name); });
    rmdirSync(name);
  };
  const takeFolder = (name) => {
    const id = idOf(at(name));
    const aside = setAside(name);
    names.set(id, aside);
    const undo = () => {
      putBack(aside, name);
      names.set(id, name);
    };
    const check = () => { if (!isEmptied(aside)) fail('CHANGED'); };
    did(name, { aside, check, undo, finish: () => { check(); clear(aside); } });
    check();
  };
  const drop = ([name, ...rest], path) => {
    const found = at(name);
    if (found === undefined) return;
    if (rest.length > 0) within(name, () => drop(rest, path));
    trail.push(name);
    if (rest.length > 0 || found.isDirectory()) {
      // Last of all, and only when it is empty then, as with git: a submodule's folder is one of these too.
      did(name, { finish: () => { if (!kept.has(idOf(at(name)))) rmdirSync(name); } });
    } else {
      const was = seen[path];
      if (was === undefined) fail('CHANGED');
      takeFile(name, was);
      dropped.add(was[0]);
    }
    trail.pop();
  };
  const place = (entry, source, name, was) => {
    const isLink = entry.isSymbolicLink();
    const isOverFolder = isFolder(name);
    if (isOverFolder && !isEmptied(name)) fail('CHANGED');
    // Read before the old file goes, so that its name is without a whole file for as short as can be.
    const from = isLink ? undefined : openSync(source, 'r');
    let read = isLink ? 0 : readSync(from, buffer);
    if (isOverFolder) takeFolder(name);
    else if (was !== undefined && !(dropped.has(was[0]) && at(name) === undefined)) takeFile(name, was);
    // What we made there, once it is whole; none if somebody wrote to it, or put something else there, before that.
    let ours;
    const undo = () => {
      let out;
      if (!unless(['ENOENT'], () => { out = setAside(name); })) return;
      if (ours !== undefined && holds(out, ours)) return unlinkSync(out);
      // Saved since: it is somebody's now.
      if (unless(['EEXIST'], () => putBack(out, name))) fail('KEPT', 'has what was saved there since');
      fail('KEPT', 'was saved since, and is beside it, as ' + out);
    };
    if (isLink) {
      if (!unless(['EEXIST'], () => symlinkSync(readlinkSync(source, { encoding: 'buffer' }), name))) fail('CHANGED');
      did(name, { undo });
      const found = at(name);
      if (found?.isSymbolicLink()) ours = stampIn(found);
    } else {
      let file;
      // Written at its end each time, so that what somebody saves there meanwhile isn't written over, and shows in its size.
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND;
      if (!unless(['EEXIST'], () => { file = openSync(name, flags, lstatSync(source).mode & 0o777); })) fail('CHANGED');
      did(name, { undo });
      let size = 0;
      try {
        for (; read > 0; read = readSync(from, buffer)) for (let at = 0; at < read; ) {
          const wrote = writeSync(file, buffer, at, read - at);
          at += wrote;
          size += wrote;
        }
      } finally {
        const found = fstatSync(file, { bigint: true });
        if (found.size === BigInt(size)) ours = stampIn(found);
        closeSync(file);
        closeSync(from);
      }
    }
    if (ours === undefined) fail('CHANGED');
  };
  const bring = (folder, above) => {
    for (const { entry, name, source } of entriesOf(folder)) {
      const path = above + name.toString('latin1');
      if (entry.isDirectory()) {
        trail.push(String(name));
        if (unless(['EEXIST'], () => mkdirSync(name))) did(name, { undo: () => unless(['ENOENT', 'ENOTEMPTY', 'EEXIST'], () => rmdirSync(name)) });
        trail.pop();
        within(name, () => {
          kept.add(here());
          bring(source, path + '/');
        });
      } else {
        trail.push(String(name));
        place(entry, source, name, seen[path]);
        trail.pop();
      }
    }
  };
  const few = (left) => left.slice(0, 3).join('; ') + (left.length > 3 ? '; and ' + (left.length - 3) + ' more' : '');
  const asBefore = ({ path, aside }) => path + ' as it was before is beside it, as ' + aside;
  const undoAll = () => {
    const left = [];
    for (const step of done.reverse()) {
      if (step.undo === undefined) continue;
      try {
        goTo(step);
        step.undo();
      } catch ({ code, message }) {
        left.push(step.aside !== undefined && code !== 'KEPT' ? asBefore(step) : step.path + ' ' + (code === 'KEPT' ? message : 'could not be taken out again'));
      }
    }
    if (left.length === 0) return;
    changed = true;
    note = few(left);
  };
  const now = look(gone);
  for (const path of Object.keys({ ...seen, ...now.seen })) {
    if (isSame(seen[path], now.seen[path])) continue;
    goTrail(Buffer.from(path, 'latin1').toString().split('/'));
    fail('CHANGED');
  }
  if (now.blocked !== undefined) {
    goTrail(now.blocked);
    fail('BLOCKED');
  }
  try {
    for (const path of gone) drop(path.split('/'), Buffer.from(path).toString('latin1'));
    bring(Buffer.from(made), '');
    for (const step of done) {
      if (step.check === undefined) continue;
      goTo(step);
      step.check();
    }
  } catch (error) {
    const failedAt = [...trail];
    undoAll();
    goTrail(failedAt);
    throw error;
  }
  changed = true;
  const left = [];
  for (const step of done) {
    if (step.finish === undefined) continue;
    try {
      goTo(step);
      step.finish();
    } catch ({ code, message }) {
      // A folder it only leaves empty stays, whatever the reason, as with git.
      if (step.aside !== undefined) left.push(asBefore(step) + (code === 'CHANGED' ? ', and was written to meanwhile' : ' (' + (code ?? message) + ')'));
    }
  }
  writeSync(1, few(left));
};
run(() => {
  if (here() !== wanted) fail('SWAPPED');
  const gone = JSON.parse(readFileSync(goneList, 'utf8'));
  if (step === 'look') writeFileSync(seenList, JSON.stringify(look(gone).seen), { mode: 0o600 });
  else put(gone, JSON.parse(readFileSync(seenList, 'utf8')));
});
`;

/** Places of the daemon's own for git to check files out at, where no agent can write: the empty folder `made`, a path for an index, and a folder for lists. */
export interface PrivateCheckout {
  made: string;
  index: string;
  lists: string;
}

/** Runs `task` with a `PrivateCheckout`, deleted after. What git checks out there, `filesToBring` puts where it is to go. */
export async function withPrivateCheckout<T>(task: (checkout: PrivateCheckout) => Promise<T>): Promise<T> {
  const lists = privateFolder('git-index-');
  try {
    const made = join(lists, 'files');
    mkdirSync(made);
    return await task({ made, index: join(lists, 'index'), lists });
  } finally {
    await rm(lists, { recursive: true, force: true });
  }
}

/** Files to put in a folder: `look` notes what is there where they go, and `put` puts them there, all or none, while that is unchanged. */
interface FilesToBring {
  look(): Promise<void>;
  /** What it says of the old files it could not delete, once all is in; empty when none are left. */
  put(): Promise<string>;
}

/**
 * Changes the folder at `folder`, if it is still the one with the id `id` (`folderIdAt`): the files `gone` names, by their
 * paths in it, are deleted, and all that is in the folder `made` is copied in. `made` and the folder `lists`, for lists of
 * its own, must be where no agent can write. `put` throws, with all as it was, when something in the way isn't to go, when a
 * folder was swapped, when a file it would change has changed since `look`, and when anything else can't be done. What it
 * can't put back it leaves, and names in the error, whose `changed` is then true. An old file it can't delete at the end
 * fails nothing: `put` resolves to where it is. The process that does either is ended
 * after `timeoutMs`, which leaves what it did by then, and what it set aside under names that start `.agent-board-`.
 */
export function filesToBring(folder: string, id: string, { made, gone, lists }: { made: string; gone: readonly string[]; lists: string }, timeoutMs?: number): FilesToBring {
  checkPathsInside(gone);
  // In files, as they may be too many for a command line.
  const [goneList, seenList] = [join(lists, 'gone'), join(lists, 'seen')];
  writeFileSync(goneList, JSON.stringify(gone), { mode: 0o600 });
  const run = (step: 'look' | 'put') => walkFolders(BRING, [step, id, made, goneList, seenList], folder, 'written in', timeoutMs);
  return { look: async () => void (await run('look')), put: () => run('put') };
}
