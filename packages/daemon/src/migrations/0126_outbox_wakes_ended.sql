-- backward-safe: it only adds a column, with a default, which an older daemon neither reads nor needs to write.
-- Whether an outbox row wakes its agent even once its session has ended, not only while it is paused: a scheduled run
-- whose wake was turned away for now, which wakes the agent as its clock would have, once it can.
ALTER TABLE outbox ADD COLUMN wakes_ended INTEGER NOT NULL DEFAULT 0 CHECK (wakes_ended IN (0, 1));
