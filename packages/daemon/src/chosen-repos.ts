// The linked worktrees the user chose as a repo, by naming one in a start of their own: kept once that agent is gone.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export interface ChosenRepos {
  /** Writes down that the user chose the linked worktree at `root`, in place of any other chosen at that path. */
  add(root: string): void;
  /** Whether the user chose the linked worktree now at `root`: never one made since at the path of one they chose. */
  has(root: string): boolean;
}

/**
 * What tells the linked worktree at `root` from any other made at its path: its `.git` file, which git writes as it makes
 * the worktree. Not its folder, as git also makes one in an empty folder that is there. Undefined when it can't be read, or
 * the file system keeps no creation time (an inode alone may be used again): then nothing says the user chose it.
 */
function gitFileOf(root: string): string | undefined {
  try {
    const file = lstatSync(join(root, '.git'), { bigint: true });
    return file.isFile() && file.birthtimeNs > 0n ? `${file.ino}:${file.birthtimeNs}` : undefined;
  } catch {
    return undefined;
  }
}

export function createChosenRepos(db: DatabaseSync): ChosenRepos {
  const insert = db.prepare('INSERT INTO chosen_repos (path, git_file) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET git_file = excluded.git_file');
  const select = db.prepare('SELECT 1 FROM chosen_repos WHERE path = ? AND git_file = ?');
  return {
    add(root) {
      const gitFile = gitFileOf(root);
      if (gitFile !== undefined) insert.run(root, gitFile);
    },
    has(root) {
      const gitFile = gitFileOf(root);
      return gitFile !== undefined && select.get(root, gitFile) !== undefined;
    },
  };
}
