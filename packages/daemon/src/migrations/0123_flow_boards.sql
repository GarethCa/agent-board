-- not backward-safe: it can't be undone. Flows move off their zones onto a flow board, and an older daemon reads a zone_id they no longer have.
-- Flow boards (ADR 0033): a board has a kind, board or flow, and a flow board holds intake flows. A flow belongs to a
-- board now, not a zone, so deleting a zone deletes no flow; deleting its flow board deletes it. Each huddle and queue
-- outcome names the zone it lands in: every saved version and proposal of a flow gets its old zone written in, so its
-- items land where they did. If any flow exists, one flow board, Intake, is made, last in the list, and every flow
-- moves onto it with its versions, items, trails, logs, drafts, proposals and cursors, which keep their flow's id.
-- A flow's colour and its nodes' places (`places`, JSON of node id to { x, y }) are kept on the flow, outside its
-- versions, so moving a node saves no version.
ALTER TABLE boards ADD COLUMN kind TEXT NOT NULL DEFAULT 'board' CHECK (kind IN ('board', 'flow'));

-- An outcome node's config with the zone it lands in: huddle and queue outcomes only, others as they were.
UPDATE intake_flow_versions
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN n.value ->> '$.kind' = 'outcome' AND n.value ->> '$.outcome' IN ('huddle', 'queue')
      THEN json_set(n.value, '$.config.zoneId', f.zone_id)
    ELSE n.value
  END) ORDER BY n.id)
  FROM json_each(intake_flow_versions.graph, '$.nodes') n
))
FROM intake_flows f
WHERE f.id = intake_flow_versions.flow_id AND json_valid(intake_flow_versions.graph);

UPDATE intake_proposals
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN n.value ->> '$.kind' = 'outcome' AND n.value ->> '$.outcome' IN ('huddle', 'queue')
      THEN json_set(n.value, '$.config.zoneId', f.zone_id)
    ELSE n.value
  END) ORDER BY n.id)
  FROM json_each(intake_proposals.graph, '$.nodes') n
))
FROM intake_flows f
WHERE f.id = intake_proposals.flow_id AND json_valid(intake_proposals.graph);

-- A ULID (Crockford base32: ten characters of the millisecond clock, sixteen random), a new one each time it is read.
CREATE TEMP VIEW new_ulid AS
WITH RECURSIVE
  now (ms) AS (SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)),
  digits (i, s) AS (
    SELECT 0, ''
    UNION ALL
    SELECT i + 1, s || substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
      ((CASE WHEN i < 10 THEN (SELECT ms FROM now) >> (5 * (9 - i)) ELSE random() END) & 31) + 1, 1)
    FROM digits WHERE i < 26
  )
SELECT s AS ulid FROM digits WHERE i = 26;

INSERT INTO boards (id, name, color, position, created_at, owner, kind)
SELECT 'brd_' || ulid, 'Intake', '#0ca678', (SELECT coalesce(max(position) + 1, 0) FROM boards),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), (SELECT id FROM install), 'flow'
FROM new_ulid
WHERE EXISTS (SELECT 1 FROM intake_flows);

DROP VIEW new_ulid;

CREATE TABLE intake_flows_new (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  places TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO intake_flows_new (id, board_id, name, version, paused, created_at, updated_at)
SELECT id, (SELECT id FROM boards WHERE kind = 'flow'), name, version, paused, created_at, updated_at FROM intake_flows;
DROP TABLE intake_flows;
ALTER TABLE intake_flows_new RENAME TO intake_flows;
CREATE INDEX intake_flows_board ON intake_flows (board_id);
