-- backward-safe: new tables only, which an older daemon never reads.
-- Notifications (ADR-0040): the channels they go to, and what each is to send. A row is written before it is sent, once
-- per channel (`key`), and kept until it is sent or the user drops it, so a restart sends it. `hold_until` is the end of
-- the quiet hours it waits for; `at` is when what it tells of happened, `written_at` when it was news; `next_try_at` when it is tried again after its last send failed. A sent row's `content`
-- is blanked, and the row kept a day for its key.
-- A channel's `config` holds no secrets, and `reason` is a code from a fixed list, never what a server said.
CREATE TABLE notice_channels (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'ok',
  reason TEXT,
  last_sent_at TEXT,
  position INTEGER NOT NULL
) WITHOUT ROWID;

-- This Mac's own banners: always there.
INSERT INTO notice_channels (id, kind, name, position) VALUES ('banners', 'banners', 'Banners', 0);

CREATE TABLE notice_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  channel_id TEXT NOT NULL REFERENCES notice_channels (id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  content TEXT NOT NULL,
  at TEXT NOT NULL,
  written_at TEXT NOT NULL,
  hold_until TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT,
  state TEXT NOT NULL DEFAULT 'waiting',
  sent_at TEXT
);
CREATE INDEX notice_outbox_waiting ON notice_outbox (channel_id, id) WHERE state = 'waiting';
