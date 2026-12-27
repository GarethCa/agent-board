// Deletes an agent's folder, everything in it included, through no link, however fast one is put in a folder's place
// meanwhile: an agent, or something it started, may still be writing there. Node's `rm`, `rm -r` and `find -delete` go by
// paths, or look at a folder before they open it, so a link swapped in can lead them out of it.
import { walkFolders } from './folder-walk.ts';

/**
 * Run by `walkFolders`. It starts above the folder to delete, goes down to it by the names in `way`, and deletes it if it is
 * the one with the id `wanted`. Only bare names are deleted: a link is deleted as a link, and one swapped in for a folder is
 * left again with nothing deleted. `.git` goes last, once nothing else is left, so a worktree half deleted still says whose
 * it is.
 */
const DELETE_FOLDER = `
const { readdirSync, rmdirSync, unlinkSync } = require('node:fs');
const [wanted, way] = JSON.parse(process.argv[1]);
const empty = (id, keep) => {
  for (const entry of readdirSync('.', { withFileTypes: true, encoding: 'buffer' })) {
    const { name } = entry;
    if (String(name) === keep) continue;
    trail.push(String(name));
    if (!entry.isDirectory()) unless(['ENOENT'], () => unlinkSync(name));
    else if (!unless(['ENOTEMPTY', 'EEXIST'], () => unless(['ENOENT'], () => rmdirSync(name)))) {
      let inside;
      if (unless(['ENOENT'], () => { inside = enter(name); })) {
        empty(inside);
        leave(id);
      }
      unless(['ENOENT'], () => rmdirSync(name));
    }
    trail.pop();
  }
};
run(() => {
  let above;
  let id = here();
  for (const name of way) {
    trail.push(name);
    above = id;
    id = enter(name);
  }
  if (id !== wanted) fail('SWAPPED');
  empty(id, '.git');
  if (readdirSync('.').some((name) => name !== '.git')) fail('ENOTEMPTY', 'ENOTEMPTY: directory not empty', 'rmdir');
  empty(id);
  leave(above);
  rmdirSync(way.at(-1));
});
`;

/**
 * Deletes the folder reached from `from` by `names`, each a real folder in the one before, if it is still the one with the
 * id `id` (`folderIdAt`). `from` itself may be reached through links. Throws at the first thing that can't be deleted, with
 * what is left staying as it is, and when a folder was swapped.
 */
export async function deleteFolder(from: string, names: readonly string[], id: string): Promise<void> {
  // No time limit: a big folder on a slow disk takes what it takes.
  await walkFolders(DELETE_FOLDER, [id, names], from, 'deleted');
}
