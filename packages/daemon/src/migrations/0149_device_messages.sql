-- backward-safe: a new table, a column of the outbox with a default, and triggers on the outbox that write only to the table: an older daemon reads neither, and keeps the table as it runs, but for one thing: it never sets `unsent`, so a message it leaves at the prompt reads as delivered.
-- The messages paired devices sent agents: each device's id for one, so one sent again is answered with how the first
-- went and never typed twice. What it says is kept only in the outbox; here is its hash, to tell another under the same id.
CREATE TABLE device_messages (
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  -- Kept once the agent is gone, so its device is still told that it is.
  session_id TEXT NOT NULL,
  text_sha256 TEXT NOT NULL,
  -- The outbox row it waits in, by its key.
  delivery_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'delivered', 'unsent', 'undelivered')),
  taken_at TEXT NOT NULL,
  PRIMARY KEY (device_id, message_id)
);
-- 1 for a row delivered only as far as the agent's prompt: no turn started on it, so it is the user's to send or clear.
ALTER TABLE outbox ADD COLUMN unsent INTEGER NOT NULL DEFAULT 0;
-- An outbox row goes a day after it is delivered, and at once if it can't be: how it went stays here. Only a message still
-- waiting changes: another row kept later under the same key, which its agent has read, can't change how it went.
CREATE TRIGGER outbox_device_delivered AFTER UPDATE OF state ON outbox WHEN NEW.state = 'delivered'
BEGIN
  UPDATE device_messages SET state = CASE NEW.unsent WHEN 1 THEN 'unsent' ELSE 'delivered' END WHERE delivery_key = NEW.key AND state = 'waiting';
END;
CREATE TRIGGER outbox_device_undelivered AFTER DELETE ON outbox WHEN OLD.state <> 'delivered'
BEGIN
  UPDATE device_messages SET state = 'undelivered' WHERE delivery_key = OLD.key AND state = 'waiting';
END;
