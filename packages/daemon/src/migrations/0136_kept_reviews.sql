-- backward-safe: a new table and a new nullable column, neither of which an older daemon reads.
-- Every review a reviewer left of a branch, kept apart from its reviewer and that one's worktree: the round it was, the
-- commit it covered, what it said. A row with no `finished_at` is a round under way; one with `failed_because` ended
-- with no review. `pushed_head` is the commit the branch's remote was at as the review came, so only a later push
-- counts as an answer to it. `follows` is the review it follows up, in the same reviewer's place on the branch, by its
-- id: one that none follows still waits, unless it approved. `start_tries` counts the tries at starting its reviewer,
-- and is 0 once one has started. No key to `agents`: a review outlives its reviewer and its implementer.
-- `others_there` lists the other reviewers of the branch as its reviewer was removed, as JSON: one of its name among them
-- worked beside it, so is no replacement.
CREATE TABLE kept_reviews (
  id TEXT PRIMARY KEY,
  repo_root TEXT NOT NULL,
  branch TEXT NOT NULL,
  pr_repo TEXT,
  pr_number INTEGER,
  round INTEGER NOT NULL,
  head TEXT NOT NULL,
  pushed_head TEXT,
  reviewer_session_id TEXT,
  reviewer_name TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  verdict TEXT,
  review TEXT,
  failed_because TEXT,
  start_tries INTEGER NOT NULL DEFAULT 0,
  follows TEXT,
  others_there TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX kept_reviews_by_branch ON kept_reviews (repo_root, branch, round);
CREATE INDEX kept_reviews_by_reviewer ON kept_reviews (reviewer_session_id);

-- The review files a reviewer's checkout had before it started, as a JSON list of hashes: the branch's, not its own.
ALTER TABLE agents ADD COLUMN brought_reviews TEXT;
