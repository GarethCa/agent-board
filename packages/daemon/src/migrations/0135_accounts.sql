-- backward-safe: a new table and nullable columns, which an older daemon ignores.
-- The accounts agents run on, for each CLI (ADR-0036). The first of each is the one the user's terminal uses: it has no
-- folder of its own (NULL), and agent-board sets nothing for it. An added one has a config folder; no secret is kept
-- here. An account is never deleted, only marked removed: agents that started on it stay on it.
--
-- An older daemon on this database doesn't know `agents.account`, so it would resume an added account's agents on the
-- first one. A board with only the first accounts, as every board is after this migration, isn't affected.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  harness TEXT NOT NULL CHECK (harness IN ('claude', 'codex')),
  name TEXT NOT NULL,
  folder TEXT,
  -- Whether new projects start on it: one account of each CLI.
  new_projects INTEGER NOT NULL DEFAULT 0 CHECK (new_projects IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT,
  CHECK (removed_at IS NULL OR (folder IS NOT NULL AND new_projects = 0))
);
CREATE UNIQUE INDEX accounts_first ON accounts (harness) WHERE folder IS NULL;
CREATE UNIQUE INDEX accounts_new_projects ON accounts (harness) WHERE new_projects = 1;
CREATE UNIQUE INDEX accounts_folder ON accounts (harness, folder) WHERE removed_at IS NULL;

INSERT INTO accounts (id, harness, name, new_projects) VALUES ('claude', 'claude', 'Claude', 1), ('codex', 'codex', 'Codex', 1);

-- NULL is the CLI's first account, so no row there was is rewritten.
ALTER TABLE agents ADD COLUMN account TEXT REFERENCES accounts (id);
ALTER TABLE zones ADD COLUMN claude_account TEXT REFERENCES accounts (id);
ALTER TABLE zones ADD COLUMN codex_account TEXT REFERENCES accounts (id);
