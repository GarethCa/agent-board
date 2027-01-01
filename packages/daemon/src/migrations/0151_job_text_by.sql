-- backward-safe: one column, null by default: an older daemon reads none of it, and a job it adds is as one from before.
-- Whose a job's text is, as JSON: `{"kind":"user"}` only while only the user wrote it; an agent that added or changed it; or an
-- intake flow that added it, whoever edits it after. Null, as for every job so far: not known, so not the user's.
ALTER TABLE queue_jobs ADD COLUMN text_by TEXT;
