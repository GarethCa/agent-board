// A repo's config as the board read it, for git to read in place of the live one, which an agent can write at any time.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** One setting as git lists it; `alone` for a key written with no `=`, which git takes as true where an empty value is false. */
export interface CopiedSetting {
  key: string;
  value: string;
  alone?: boolean;
}

/**
 * What git reads from a repo's shared folder (its `.git`) for a status, a diff, hashing a file or removing a worktree, but
 * for its config. Each is linked, there or not: one may come to be as git runs, as `packed-refs` does when refs are packed.
 */
const LINKED = ['objects', 'refs', 'packed-refs', 'reftable', 'shallow', 'info', 'logs', 'worktrees'];

/**
 * The keys left out of a copy, as each has git open a file an agent can write: an `include`, whose settings git's listing
 * already holds, and the switch for a worktree's own config, whose settings the listing holds too.
 */
const OPENS_A_FILE = /^(include\.path|includeif\..*\.path|extensions\.worktreeconfig)$/is;

/** The data dir's folder for copies (of configs, and of a worktree's index), each there only while the board's git runs. */
export const CONFIG_COPIES_DIR = 'git-config-copies';

let copiesDir = tmpdir();

/**
 * Has copies made in `dir`, emptied first of any a daemon that was killed left, until the function returned is called.
 * The temp folder, where they go otherwise, is one an agent's sandbox may let it write to.
 */
export function keepConfigCopiesIn(dir: string): () => void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  copiesDir = dir;
  return () => {
    if (copiesDir === dir) copiesDir = tmpdir();
  };
}

/** Makes a new folder, whose name starts with `prefix`, for what git is to use in place of a file agents can write. */
export const privateFolder = (prefix: string): string => mkdtempSync(join(copiesDir, prefix));

/** The config file that gives `settings`, in order. Throws for a key that isn't one git lists. */
function configText(settings: readonly CopiedSetting[]): string {
  return settings
    .map(({ key, value, alone }) => {
      const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
      const [section, name] = [key.slice(0, Math.max(first, 0)), key.slice(last + 1)];
      if (!/^[a-z0-9-]*$/i.test(section) || !/^[a-z][a-z0-9-]*$/i.test(name)) throw new Error(`it has a key that can't be copied, ${JSON.stringify(key)}`);
      const middle = first === last ? '' : ` "${key.slice(first + 1, last).replace(/["\\]/g, '\\$&')}"`;
      const set = alone === true ? '' : ` = "${value.replace(/["\\]/g, '\\$&').replaceAll('\n', '\\n')}"`;
      return `[${section}${middle}]\n\t${name}${set}\n`;
    })
    .join('');
}

/**
 * Makes a stand-in for a repo's shared folder, `commonDir`: `settings` as its config, and links to the rest. With the
 * environment given, git reads that config and never the live one, so nothing written there since can change what git
 * runs. `lfsStorage` is where the config puts Git LFS's files, which it otherwise keeps beside the config it reads.
 * `remove` deletes the stand-in once git has run. Throws, leaving nothing, when it can't be made whole.
 */
export function copyConfig(commonDir: string, settings: readonly CopiedSetting[], lfsStorage: string | undefined): { env: Record<string, string>; remove: () => void } {
  const storage = lfsStorage === undefined || lfsStorage === '' ? 'lfs' : lfsStorage;
  const kept = settings.filter(({ key }) => !OPENS_A_FILE.test(key));
  const text = configText([...kept, { key: 'lfs.storage', value: isAbsolute(storage) || storage.startsWith('~') ? storage : join(commonDir, storage) }]);
  const dir = privateFolder('git-config-');
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(join(dir, 'config'), text, { mode: 0o600 });
    for (const name of LINKED) symlinkSync(join(commonDir, name), join(dir, name));
  } catch (error) {
    remove();
    throw error;
  }
  return { env: { GIT_COMMON_DIR: dir }, remove };
}
