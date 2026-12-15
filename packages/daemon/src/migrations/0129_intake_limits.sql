-- not backward-safe: it rewrites saved flows, putting a limit step in front of each huddle outcome, which an older daemon runs as an unknown step and holds every such item at.
-- Limit steps (ADR 0029) in place of the fixed hourly cap on huddles. A limit lets only so many items through at a
-- time, in an hour or in a day. Each item it lets through holds a slot, stored here with the agent or queue job its
-- outcome gave and when it was taken, until the event its step names frees it (`freed_at`, set once). `counts` is 0
-- for a slot whose item ended starting nothing: it was freed at once and does not count in the hour or the day.
CREATE TABLE intake_limit_slots (
  item_id TEXT NOT NULL REFERENCES intake_items (id) ON DELETE CASCADE,
  flow_id TEXT NOT NULL REFERENCES intake_flows (id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  frees_when TEXT NOT NULL CHECK (frees_when IN ('finished', 'huddleClosed', 'turnEnded')),
  agent TEXT,
  job TEXT,
  taken_at INTEGER NOT NULL,
  freed_at INTEGER,
  counts INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (item_id, node_id)
);
CREATE INDEX intake_limit_slots_node ON intake_limit_slots (flow_id, node_id, taken_at);
CREATE INDEX intake_limit_slots_agent ON intake_limit_slots (agent) WHERE freed_at IS NULL;
CREATE INDEX intake_limit_slots_job ON intake_limit_slots (job) WHERE freed_at IS NULL;

-- An item waiting at a full limit: still running, at the limit's node, since this time. A restart keeps it there.
ALTER TABLE intake_items ADD COLUMN waiting_since INTEGER;

-- Every saved version and proposal of a flow with huddle outcomes gets a limit, All agents (6 at a time, 3 an hour,
-- freed as the agent finishes), in front of each: every line and source that went to the outcome goes to it, and it
-- goes on to the outcome. Its id is the outcome's, led by all-agents-, so each version has the same one; an id that
-- would pass 40 characters is cut short and ends with the outcome's place in the graph, so no two share one.
CREATE TEMP TABLE limit_graphs (graph TEXT, rewritten TEXT);
CREATE TEMP TABLE limit_ids (graph TEXT, outcome TEXT, limit_id TEXT, ord INTEGER);

INSERT INTO limit_graphs (graph)
SELECT DISTINCT graph FROM intake_flow_versions
WHERE json_valid(graph) AND EXISTS (
  SELECT 1 FROM json_each(graph, '$.nodes') h WHERE h.value ->> '$.kind' = 'outcome' AND h.value ->> '$.outcome' = 'huddle'
)
UNION
SELECT graph FROM intake_proposals
WHERE json_valid(graph) AND EXISTS (
  SELECT 1 FROM json_each(graph, '$.nodes') h WHERE h.value ->> '$.kind' = 'outcome' AND h.value ->> '$.outcome' = 'huddle'
);

INSERT INTO limit_ids (graph, outcome, limit_id, ord)
SELECT g.graph, h.value ->> '$.id', CASE
  WHEN length('all-agents-' || (h.value ->> '$.id')) <= 40 THEN 'all-agents-' || (h.value ->> '$.id')
  ELSE substr('all-agents-' || (h.value ->> '$.id'), 1, 36) || '-' || h.key
END, h.id
FROM limit_graphs g, json_each(g.graph, '$.nodes') h
WHERE h.value ->> '$.kind' = 'outcome' AND h.value ->> '$.outcome' = 'huddle';

CREATE TEMP VIEW limit_rewrite AS
SELECT g.graph AS graph, json_set(g.graph,
  '$.sources', (
    SELECT json_group_array(json(CASE
      WHEN i.limit_id IS NOT NULL THEN json_set(s.value, '$.next', i.limit_id)
      ELSE s.value
    END) ORDER BY s.id)
    FROM json_each(g.graph, '$.sources') s
    LEFT JOIN limit_ids i ON i.graph = g.graph AND i.outcome = s.value ->> '$.next'
  ),
  '$.nodes', (
    SELECT json_group_array(json(x.node) ORDER BY x.ord) FROM (
      SELECT n.id AS ord, CASE
        WHEN n.value ->> '$.kind' = 'outcome' THEN n.value
        ELSE json_set(n.value, '$.next', (
          SELECT json_group_object(l.key, COALESCE(i.limit_id, l.value))
          FROM json_each(n.value, '$.next') l
          LEFT JOIN limit_ids i ON i.graph = g.graph AND i.outcome = l.value
        ))
      END AS node
      FROM json_each(g.graph, '$.nodes') n
      UNION ALL
      SELECT 1000000 + i.ord, json_object(
        'id', i.limit_id,
        'kind', 'limit',
        'name', 'All agents',
        'config', json('{"atATime":6,"perHour":3,"freesWhen":"finished"}'),
        'next', i.outcome
      )
      FROM limit_ids i
      WHERE i.graph = g.graph
    ) x
  )
) AS rewritten
FROM limit_graphs g;

UPDATE limit_graphs SET rewritten = (SELECT r.rewritten FROM limit_rewrite r WHERE r.graph = limit_graphs.graph);

UPDATE intake_flow_versions SET graph = (SELECT g.rewritten FROM limit_graphs g WHERE g.graph = intake_flow_versions.graph)
WHERE graph IN (SELECT graph FROM limit_graphs);

UPDATE intake_proposals SET graph = (SELECT g.rewritten FROM limit_graphs g WHERE g.graph = intake_proposals.graph)
WHERE graph IN (SELECT graph FROM limit_graphs);

DROP VIEW limit_rewrite;
DROP TABLE limit_ids;
DROP TABLE limit_graphs;
