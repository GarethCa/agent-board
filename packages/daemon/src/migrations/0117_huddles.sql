-- not backward-safe: it renames the ticket columns an older daemon reads and writes, and the view keys its app reads.
-- A ticket tile is a huddle now: one chat for a piece of work, its helpers and its own board. Every column, index and
-- trigger that named the object is renamed, and so is what the app and the intake flows saved by the old name: the
-- huddle view settings, the board level and pop-up tab orders, the intake outcome, and the orchestrator log's action.
-- A ticket as an issue keeps its name: a prefab's ticket input, a crew's ticket feed and the Done line's tickets.
ALTER TABLE agents RENAME COLUMN ticket TO huddle;
ALTER TABLE agents RENAME COLUMN ticket_chat TO huddle_chat;
ALTER TABLE agents RENAME COLUMN ticket_lead TO huddle_lead;
ALTER TABLE agents RENAME COLUMN ticket_x TO huddle_x;
ALTER TABLE agents RENAME COLUMN ticket_y TO huddle_y;
ALTER TABLE board_items RENAME COLUMN ticket TO huddle;
ALTER TABLE intake_items RENAME COLUMN ticket_started_at TO huddle_started_at;

-- The renames above moved each index to its new column; these give the indexes the new name too.
DROP INDEX agents_ticket;
CREATE INDEX agents_huddle ON agents (huddle) WHERE huddle IS NOT NULL;
DROP INDEX board_items_ticket;
CREATE INDEX board_items_huddle ON board_items (huddle) WHERE huddle IS NOT NULL;
DROP INDEX intake_items_ticket_starts;
CREATE INDEX intake_items_huddle_starts ON intake_items (flow_id, huddle_started_at);

-- An item on a huddle's board is on its tile's board, and has none of its own; every other item has one. As in
-- 0113_boards, with the new column and the new word in the refusal.
DROP TRIGGER board_items_need_board_on_insert;
DROP TRIGGER board_items_need_board_on_update;
CREATE TRIGGER board_items_need_board_on_insert BEFORE INSERT ON board_items
BEGIN
  SELECT RAISE(ABORT, 'board_items.board_id is required') WHERE NEW.huddle IS NULL AND NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'board_items.board_id is set only off a huddle board') WHERE NEW.huddle IS NOT NULL AND NEW.board_id IS NOT NULL;
  SELECT RAISE(ABORT, 'board_items.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;
CREATE TRIGGER board_items_need_board_on_update BEFORE UPDATE OF board_id, huddle, zone_id ON board_items
BEGIN
  SELECT RAISE(ABORT, 'board_items.board_id is required') WHERE NEW.huddle IS NULL AND NEW.board_id IS NULL;
  SELECT RAISE(ABORT, 'board_items.board_id is set only off a huddle board') WHERE NEW.huddle IS NOT NULL AND NEW.board_id IS NOT NULL;
  SELECT RAISE(ABORT, 'board_items.board_id must be its zone''s board')
  WHERE NEW.board_id <> (SELECT board_id FROM zones WHERE id = NEW.zone_id);
END;

-- The app's view state: how a huddle opens, the huddles switched by hand, the huddle board it shows (`{ "huddle": id }`)
-- and each huddle pop-up's tab order (owner `huddle:<chat>`), in the order they were kept.
UPDATE OR REPLACE view_state SET key = 'huddles.openAs' WHERE key = 'ticketTiles.openAs';
UPDATE OR REPLACE view_state SET key = 'huddles.views' WHERE key = 'ticketTiles.views';
UPDATE view_state SET value = json_object('huddle', value ->> '$.ticket')
WHERE key = 'board.level' AND json_valid(value) AND json_type(value, '$.ticket') = 'text';
UPDATE view_state
SET value = (
  SELECT json_group_object(CASE WHEN substr(e.key, 1, 7) = 'ticket:' THEN 'huddle:' || substr(e.key, 8) ELSE e.key END, json(e.value) ORDER BY e.id)
  FROM json_each(view_state.value) e
)
WHERE key = 'popUp.tabOrder' AND json_valid(value) AND json_type(value) = 'object'
  AND EXISTS (SELECT 1 FROM json_each(view_state.value) e WHERE substr(e.key, 1, 7) = 'ticket:');

-- Intake: the outcome that starts a huddle, in each item that reached it, each step that ended there, and every saved
-- version of every flow's graph, where an outcome that named the built-in Ticket prefab names Huddle, its new name. A
-- decider's answer is the flow's own word, and stays.
UPDATE intake_items SET outcome = 'huddle' WHERE outcome = 'ticket';
UPDATE intake_trail SET answer = 'huddle' WHERE kind = 'outcome' AND answer = 'ticket';
UPDATE intake_flow_versions
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN n.value ->> '$.kind' IS NOT 'outcome' OR n.value ->> '$.outcome' IS NOT 'ticket' THEN n.value
    WHEN lower(trim(n.value ->> '$.config.prefab')) = 'ticket' THEN json_set(n.value, '$.outcome', 'huddle', '$.config.prefab', 'Huddle')
    ELSE json_set(n.value, '$.outcome', 'huddle')
  END) ORDER BY n.id)
  FROM json_each(intake_flow_versions.graph, '$.nodes') n
))
WHERE json_valid(graph)
  AND EXISTS (
    SELECT 1 FROM json_each(intake_flow_versions.graph, '$.nodes') n
    WHERE n.value ->> '$.kind' = 'outcome' AND n.value ->> '$.outcome' = 'ticket'
  );
-- A change an agent proposed and the user has yet to apply: its graph as a flow's, and the ends its replay names.
UPDATE intake_proposals
SET graph = json_set(graph, '$.nodes', (
  SELECT json_group_array(json(CASE
    WHEN n.value ->> '$.kind' IS NOT 'outcome' OR n.value ->> '$.outcome' IS NOT 'ticket' THEN n.value
    WHEN lower(trim(n.value ->> '$.config.prefab')) = 'ticket' THEN json_set(n.value, '$.outcome', 'huddle', '$.config.prefab', 'Huddle')
    ELSE json_set(n.value, '$.outcome', 'huddle')
  END) ORDER BY n.id)
  FROM json_each(intake_proposals.graph, '$.nodes') n
))
WHERE json_valid(graph)
  AND EXISTS (
    SELECT 1 FROM json_each(intake_proposals.graph, '$.nodes') n
    WHERE n.value ->> '$.kind' = 'outcome' AND n.value ->> '$.outcome' = 'ticket'
  );
UPDATE intake_proposals
SET replay = json_set(replay, '$.changed', (
  SELECT json_group_array(json(CASE
    WHEN c.value ->> '$.before.outcome' IS 'ticket' AND c.value ->> '$.after.outcome' IS 'ticket'
      THEN json_set(c.value, '$.before.outcome', 'huddle', '$.after.outcome', 'huddle')
    WHEN c.value ->> '$.before.outcome' IS 'ticket' THEN json_set(c.value, '$.before.outcome', 'huddle')
    WHEN c.value ->> '$.after.outcome' IS 'ticket' THEN json_set(c.value, '$.after.outcome', 'huddle')
    ELSE c.value
  END) ORDER BY c.id)
  FROM json_each(intake_proposals.replay, '$.changed') c
))
WHERE json_valid(replay)
  AND EXISTS (
    SELECT 1 FROM json_each(intake_proposals.replay, '$.changed') c
    WHERE c.value ->> '$.before.outcome' = 'ticket' OR c.value ->> '$.after.outcome' = 'ticket'
  );

-- The orchestrators' log: an arrange of a huddle's board, by its new action.
UPDATE orchestrator_activity SET action = 'arrange-huddle' WHERE action = 'arrange-ticket';
