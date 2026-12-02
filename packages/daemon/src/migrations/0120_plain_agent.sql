-- not backward-safe: flows and crews name Plain agent after it, a built-in an older daemon's library does not have.
-- The built-in Solo agent is called Plain agent now. What saved it by name follows: every saved version of every
-- intake flow's graph, each proposed change not yet applied, and each crew's prefab and its file's text. A name is
-- matched as the library matches one: in any case, and trimmed of spaces, tabs and line breaks.
-- A prefab the user saved as Plain agent would be hidden behind the built-in, so it moves to the first free name of
-- Plain agent (saved), Plain agent (saved 2) and on, with what named it, in the same statements as the built-in's own.
CREATE TEMP TABLE plain_agent_saved AS
WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000),
  candidates (i, name) AS (SELECT i, CASE i WHEN 1 THEN 'Plain agent (saved)' ELSE 'Plain agent (saved ' || i || ')' END FROM n)
SELECT p.name AS name, (
  SELECT c.name FROM candidates c WHERE NOT EXISTS (SELECT 1 FROM crew_prefabs t WHERE t.name = c.name) ORDER BY c.i LIMIT 1
) AS new
FROM crew_prefabs p
WHERE p.name = 'Plain agent';

-- The new name of a prefab named `old`, in lower case: none for a name that stays.
CREATE TEMP VIEW plain_agent_names (old, new) AS
SELECT 'solo agent', 'Plain agent'
UNION ALL
SELECT 'plain agent', new FROM plain_agent_saved WHERE new IS NOT NULL;

UPDATE intake_flow_versions
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN r.new IS NULL THEN n.value
    ELSE json_set(n.value, '$.config.prefab', r.new)
  END) ORDER BY n.id)
  FROM json_each(intake_flow_versions.graph, '$.nodes') n
  LEFT JOIN plain_agent_names r ON r.old = lower(trim(n.value ->> '$.config.prefab', char(32, 9, 10, 13)))
))
WHERE json_valid(graph)
  AND EXISTS (
    SELECT 1 FROM json_each(intake_flow_versions.graph, '$.nodes') n
    JOIN plain_agent_names r ON r.old = lower(trim(n.value ->> '$.config.prefab', char(32, 9, 10, 13)))
  );

UPDATE intake_proposals
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN r.new IS NULL THEN n.value
    ELSE json_set(n.value, '$.config.prefab', r.new)
  END) ORDER BY n.id)
  FROM json_each(intake_proposals.graph, '$.nodes') n
  LEFT JOIN plain_agent_names r ON r.old = lower(trim(n.value ->> '$.config.prefab', char(32, 9, 10, 13)))
))
WHERE json_valid(graph)
  AND EXISTS (
    SELECT 1 FROM json_each(intake_proposals.graph, '$.nodes') n
    JOIN plain_agent_names r ON r.old = lower(trim(n.value ->> '$.config.prefab', char(32, 9, 10, 13)))
  );

-- A crew keeps the prefab it started from as its file's text: its name changes there too.
UPDATE crews
SET body = CASE WHEN json_valid(body) THEN json_set(body, '$.name', r.new) ELSE body END,
    prefab = r.new
FROM plain_agent_names r
WHERE r.old = lower(trim(crews.prefab, char(32, 9, 10, 13)));

UPDATE crew_prefabs
SET name = s.new, body = CASE WHEN json_valid(body) THEN json_set(body, '$.name', s.new) ELSE body END
FROM plain_agent_saved s
WHERE crew_prefabs.name = s.name AND s.new IS NOT NULL;

DROP VIEW plain_agent_names;
DROP TABLE plain_agent_saved;
