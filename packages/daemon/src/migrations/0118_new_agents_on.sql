-- backward-safe: it only adds two columns, which an older daemon never reads.
-- Where a huddle puts the agents it and its helpers start (`Agent.newAgentsOn`): 'huddle', inside it, or 'board', on
-- the main board, each a huddle of its own, as an orchestrator's are. Set on a huddle's chat only; null for every other
-- agent, and for a chat started before it, which puts them inside it, as before.
ALTER TABLE agents ADD COLUMN new_agents_on TEXT CHECK (new_agents_on IN ('huddle', 'board'));
-- A helper started from outside its huddle, as a reviewer on a huddle agent's branch is (`Agent.reportsToStarter`): its
-- flags and questions go to the agent that started it, not to the huddle's chat.
ALTER TABLE agents ADD COLUMN reports_to_starter INTEGER NOT NULL DEFAULT 0;
