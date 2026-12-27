// The board's git writes refs and their logs in a repo's shared `.git`, which agents can write too: a link one put there
// would have git write or delete a file somewhere else, outside what that agent may touch.
import { isUtf8 } from 'node:buffer';
import { lstatSync, readSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gitSaid, runGit } from './git.ts';
import { throughSymlink, UNSAVED_TIMEOUT_MS } from './repos-inside.ts';
import { withPlainFile } from './user-files.ts';

/**
 * Throws, naming it, when git run in `dir` (a repo's folder or one of its worktrees) would reach through a link one of
 * `refs` (`refs/heads/<branch>`), its log, HEAD's log there, or the folder of the repo's worktrees; and when anything in a
 * worktree's own git folder, or its logs, is a link: a merge or reset writes many files there (`MERGE_MSG`, the index,
 * `AUTO_MERGE` and its log). A ref may name another (`ref: refs/heads/<other>`), as a worktree's HEAD does its branch: git
 * writes that one, and the log of each on the way, so they are looked at too. Call it just before git writes them. It is a
 * look, not a lock: a link put there between the two is still followed. With `config`, for a command that writes the repo's
 * own config (a branch's upstream), that file too: any other lets it be a link, as people make it one on purpose.
 */
export async function checkRefLinks(dir: string, refs: readonly string[], { config = false, timeoutMs = UNSAVED_TIMEOUT_MS }: { config?: boolean; timeoutMs?: number } = {}): Promise<void> {
  const found = await runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], timeoutMs);
  if (!found.ok) throw new Error(gitSaid(found, timeoutMs));
  const [commonDir = '', gitDir = ''] = found.stdout.split('\n').map((path) => realpathSync(path));
  const worktrees = join(commonDir, 'worktrees');
  // A worktree's own is a folder in `worktrees`; its real path is another when that, or the folder, is a link.
  if (gitDir !== commonDir && dirname(gitDir) !== worktrees) throw linked(gitDir, `is not in ${worktrees}: it is reached through a link`);
  const check = async (folder: string, path: string) => {
    if (await throughSymlink(folder, path)) throw linked(join(folder, path));
  };
  await check(commonDir, 'worktrees');
  if (config) await check(commonDir, 'config');
  await check(gitDir, 'logs/HEAD');
  // Nothing the board runs in the repo's own folder writes what HEAD names there but by its name, which is in `refs`.
  if (gitDir !== commonDir) await check(gitDir, 'HEAD');
  const head = gitDir === commonDir ? undefined : namedBy(join(gitDir, 'HEAD'));
  // A few refs are a worktree's own (`refs/worktree/…`), in its folder. One of the same name in the shared folder, which git
  // doesn't read there, may name another, so what each of the two names is looked at.
  const folders = [...new Set([commonDir, gitDir])];
  for (const first of [...refs, ...(head === undefined ? [] : [head])]) {
    let named = [first];
    for (let depth = 0; named.length > 0; depth++) {
      // Git gives up on a longer chain, or one that goes round.
      if (depth > MAX_REF_DEPTH) throw new Error(`${first} names another ref, that one another, and so on: git can't write it`);
      const next = new Set<string>();
      for (const ref of named) {
        for (const folder of folders) {
          await check(folder, ref);
          await check(folder, `logs/${ref}`);
          const name = namedBy(join(folder, ref));
          if (name !== undefined) next.add(name);
        }
      }
      named = [...next];
    }
  }
  // Not the repo's own: people link its `hooks` or `config` on purpose, and the board merges and resets in worktrees alone.
  if (gitDir === commonDir) return;
  for (const folder of [gitDir, join(gitDir, 'logs')]) {
    const link = (await entriesOf(folder)).find((entry) => entry.isSymbolicLink());
    if (link !== undefined) throw linked(join(folder, link.name));
  }
}

/** How many refs git follows from one to the next. */
const MAX_REF_DEPTH = 5;

/** More than any ref git writes takes up. An agent can write a file of any size there, and reading it holds up the daemon. */
const MAX_REF_BYTES = 4096;

/** What git trims from the ends of the name a ref gives, and no more: any other space (U+00A0, say) is part of the name. */
const TRIMMED = ' \t\r\n';

/** The ref that the one kept in the file `path` names, if it names one. Throws when that is no name git gives a ref. */
function namedBy(path: string): string | undefined {
  let bytes: Buffer;
  try {
    bytes = withPlainFile(path, (file) => {
      const read = Buffer.alloc(MAX_REF_BYTES + 1);
      return read.subarray(0, readSync(file, read, 0, read.length, 0));
    });
  } catch (error) {
    // Kept elsewhere (`packed-refs`, where none names another), not made yet, or a folder of refs.
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return undefined;
    throw error;
  }
  if (bytes.length > MAX_REF_BYTES) throw new Error(`${path} is no ref git would write: it is over ${MAX_REF_BYTES} bytes`);
  const text = bytes.toString();
  if (!text.startsWith('ref:')) return undefined;
  let start = 'ref:'.length;
  let end = text.length;
  while (start < end && TRIMMED.includes(text.charAt(start))) start++;
  while (end > start && TRIMMED.includes(text.charAt(end - 1))) end--;
  const name = text.slice(start, end);
  // Git ends a name at a NUL; and bytes that aren't UTF-8 would be another name here than git's.
  if (!isUtf8(bytes) || !name.startsWith('refs/') || /[\s\p{Cc}]|\.\.|\/\//u.test(name)) throw new Error(`${path} names no ref git would write: ${JSON.stringify(name)}`);
  return name;
}

/** Says that `path` is reached through a link, and what to do about it. */
const linked = (path: string, how = 'is reached through a link') =>
  new Error(`${path} ${how}. The board runs no git that would write through one: if you made it, put the file or folder it leads to in its place, and try again; if you didn't, look at where it leads first`);

/** What is in `folder`; nothing when there is no such folder. */
async function entriesOf(folder: string) {
  return readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}
