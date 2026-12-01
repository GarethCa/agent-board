-- backward-safe: it only adds tables, which an older daemon never reads.
-- Intake flows (intake-flows.ts): a zone's flows, each saved change of a flow's graph as a version of its own, the items
-- that came in and the trail each left, and the flow's log. A flow goes with its zone, and its versions, items, trail
-- and log go with it. Times the engine keeps are milliseconds since the epoch, on its clock.
CREATE TABLE intake_flows (
  id TEXT PRIMARY KEY,
  zone_id TEXT NOT NULL REFERENCES zones (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX intake_flows_zone ON intake_flows (zone_id);

-- The graph as JSON (IntakeGraph), one row for every saved change; `saved_by` is an IntakeWho as JSON.
CREATE TABLE intake_flow_versions (
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  graph TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  saved_by TEXT NOT NULL,
  PRIMARY KEY (flow_id, version)
);

-- An item's text is a stranger's: kept as data, never read as instructions. `version` is the flow's version it runs
-- on, set as it starts; `at_node` the node it is at while it runs.
CREATE TABLE intake_items (
  id TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  version INTEGER,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'routed', 'held', 'dropped')),
  at_node TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  sender TEXT NOT NULL,
  link TEXT,
  fields TEXT NOT NULL DEFAULT '{}',
  outcome TEXT,
  reason TEXT,
  received_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX intake_items_flow ON intake_items (flow_id, status, received_at);
CREATE INDEX intake_items_received ON intake_items (flow_id, received_at);

-- Every step an item took, in order: the node, its answer and why.
CREATE TABLE intake_trail (
  item_id TEXT NOT NULL REFERENCES intake_items (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  node_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  answer TEXT,
  reason TEXT NOT NULL,
  at INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  cost REAL,
  PRIMARY KEY (item_id, seq)
);

-- What happened to the flow itself: who saved, paused or resumed it, and items it let go. `by` is an IntakeWho as
-- JSON, null for the flow's own doing.
CREATE TABLE intake_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  by TEXT,
  detail TEXT NOT NULL
);
CREATE INDEX intake_log_flow ON intake_log (flow_id, at);
