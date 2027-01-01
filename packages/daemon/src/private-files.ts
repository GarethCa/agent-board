import { chmodSync, closeSync, lstatSync, openSync, readdirSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_COPIES_DIR } from './config-copy.ts';
import { CONFIG_CHECKOUTS_DIR } from './project-config.ts';
import { PASTED_IMAGES_DIR, SIMULATOR_STILLS_FOLDER } from './protocol.ts';

/** What group and others may do, in a file mode. */
const GROUP_AND_OTHERS = 0o077;

/**
 * The files agent-board keeps at the top of the data dir, by name. `agent-board.db` comes with SQLite's own files and the
 * copies `schema-rollback.ts` makes; the app writes the `.json` files (one per setting, and the
 * notification channels it told the user of) and `expanded-tiles.log`.
 */
const OUR_FILES = [
  /^agent-board\.db(-wal|-shm|-journal|\.v\d+\.(bak|bak\.partial|newer(\.\d+)?))?$/,
  /^search\.db(-wal|-shm|-journal)?$/,
  /^daemon\.(log|lock)$/,
  /^(appearance|design|dock|technical)\.json$/,
  /^told-channels\.json$/,
  /^expanded-tiles\.log(\.\d+)?$/,
  /^removed-memories-.+\.md$/,
];

/** The folders agent-board makes at the top of the data dir. */
const OUR_FOLDERS = new Set([
  'cleaned-worktrees',
  CONFIG_CHECKOUTS_DIR,
  'crews',
  'documents',
  'gates',
  CONFIG_COPIES_DIR,
  'groups',
  'images',
  'launch-settings',
  'launch-settings-values',
  'master',
  'notice-secrets',
  PASTED_IMAGES_DIR,
  'reviews',
  'scrollback',
  'selection-asks',
  'server',
  'shell-integration',
  SIMULATOR_STILLS_FOLDER,
]);

/**
 * Takes group's and others' access off what agent-board itself keeps in the data dir, which an older build made with
 * the user's umask. Known names at its top level only: a folder closed to others closes all that is in it, so none is
 * walked, however many files it holds. A symlink, another user's file and any name agent-board doesn't make are left.
 * One that can't be changed is logged and left.
 *
 * What is made from now on is given its mode as it is made. The daemon's umask stays the user's, as every agent, shell
 * and git it starts would inherit another, and the files they write in the user's repos would turn private too.
 */
export function tightenDataDir(dataDir: string, log: (message: string) => void): void {
  if (process.platform === 'win32') return;
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch (error) {
    log(`could not look for files to make private in ${dataDir}: ${(error as Error).message}`);
    return;
  }
  for (const name of names) {
    const folder = OUR_FOLDERS.has(name);
    if (!folder && !OUR_FILES.some((ours) => ours.test(name))) continue;
    const path = join(dataDir, name);
    try {
      const stat = lstatSync(path);
      if ((folder ? stat.isDirectory() : stat.isFile()) && stat.uid === process.getuid?.()) closeToOthers(path, stat);
    } catch (error) {
      // Gone since it was listed: nothing to make private.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      log(`could not make ${path} private: ${(error as Error).message}`);
    }
  }
}

/**
 * Makes an empty file only the user can read at `path`, unless there is one, for what then opens it by path and takes no
 * mode: SQLite, which gives a database's `-wal` and `-shm` files the mode of the database. A failure is left for that
 * opener to report.
 */
export function makePrivateFile(path: string): void {
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch {
    // There already, or it can't be made.
  }
}

/** Takes group's and others' access off a copy the daemon made of a folder, and all in it. Its symlinks are not followed. */
export function closeCopyToOthers(path: string): void {
  if (process.platform === 'win32') return;
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  closeToOthers(path, stat);
  if (stat.isDirectory()) for (const name of readdirSync(path)) closeCopyToOthers(join(path, name));
}

/** `stat` is of `path` itself, which is no symlink. */
function closeToOthers(path: string, stat: Stats): void {
  if ((stat.mode & GROUP_AND_OTHERS) !== 0) chmodSync(path, stat.mode & 0o7777 & ~GROUP_AND_OTHERS);
}
