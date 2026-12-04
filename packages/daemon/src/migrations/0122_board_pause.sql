-- backward-safe: it only adds a column, which an older daemon never reads.
-- Where a paused board's pause has got to with each agent on it (`boards.setPaused`): 'pending' while it waits for the
-- agent's turn to end, or for the user's answer; 'rested' once the pause has paused it, so a resume wakes it and no
-- other. Null for an agent the pause never reached, or once it is woken.
ALTER TABLE agents ADD COLUMN board_pause TEXT;
