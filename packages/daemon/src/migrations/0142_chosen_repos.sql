-- backward-safe: a new table only, which an older daemon never reads.
-- The linked worktrees (`git worktree add`) the user chose as a repo, by naming one in a start of their own: an agent may
-- then start others there under the project config it has. `git_file` is which worktree was at `path` then (its `.git`
-- file's inode and creation time), so another made at the same path is not chosen. It starts empty: nothing in an older
-- row says for sure that the user, and no agent, chose where an agent works.
CREATE TABLE chosen_repos (
  path TEXT PRIMARY KEY,
  git_file TEXT NOT NULL
) WITHOUT ROWID;
