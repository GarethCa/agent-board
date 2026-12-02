-- backward-safe: it only adds tables, which an older daemon never reads.
-- Intake flows agents drafted for the user (intake-drafts.ts). A draft is a flow of its own with a row here: it runs
-- nothing and takes no items until the user keeps it, which deletes its row, or discards it, which deletes the flow.
-- Its assumptions are JSON, a line each and the id of the step or source it is about. The drafter is named as it was,
-- its tile kept without a key: a draft outlives its drafter.
CREATE TABLE intake_drafts (
  flow_id TEXT PRIMARY KEY REFERENCES intake_flows (id) ON DELETE CASCADE,
  assumptions TEXT NOT NULL DEFAULT '[]',
  drafter_tile TEXT NOT NULL,
  drafter_name TEXT NOT NULL,
  closes_drafter INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- The agents started only to draft a flow: each closes once the user keeps or discards its draft.
CREATE TABLE intake_drafters (
  session_id TEXT PRIMARY KEY
);

-- A change an agent proposed to a live flow, made to `base_version`, waiting for the user to apply or dismiss it.
-- `graph` is the whole proposed graph (IntakeGraph), `by` an IntakeWho, and `replay` what the change does to the flow's
-- last items, worked out as it was proposed (IntakeReplay), all JSON.
CREATE TABLE intake_proposals (
  id TEXT PRIMARY KEY,
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  base_version INTEGER NOT NULL,
  name TEXT NOT NULL,
  graph TEXT NOT NULL,
  why TEXT NOT NULL,
  by TEXT NOT NULL,
  replay TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX intake_proposals_flow ON intake_proposals (flow_id);
