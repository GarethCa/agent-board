-- backward-safe: it only adds a column, which an older daemon never reads; a reviewer one starts has null here, and is refused as below.
-- A reviewer's: the project config (`.claude`, `.mcp.json`, `.codex`) its checkout had on disk before it started, as JSON,
-- when it was started under the repo's own; or `branch`, when it was started under its branch's own (by the user, by a crew,
-- or by an agent that named no base branch).
-- Null for any other agent, and for a reviewer started before this column, which isn't started again: nothing says what
-- its config was.
ALTER TABLE agents ADD COLUMN project_config TEXT;
