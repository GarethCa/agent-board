-- backward-safe: it only adds a column, which an older daemon never reads: to it the agent's worktree is gone, as if removed by hand.
-- What is left of an agent's worktree once the daemon has removed it, its pull request merged (`Agent.cleanedUp`): when,
-- where it was, where its `.agent-board` files are kept, and the pull requests its tile shows. JSON, or null.
ALTER TABLE agents ADD COLUMN cleaned_up TEXT;
