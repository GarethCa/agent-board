-- backward-safe: it only clears a mark that an older daemon either never reads or takes as it takes a missing one.
-- Migration 0145 marked every agent that had an issue as having its words, one with a typed task too, and nothing stored
-- tells the two apart. Null with an issue now says so. An agent with no issue keeps its mark: null there reads as typed.
UPDATE agents SET issue_words = NULL WHERE issue_words = 1 AND issue_provider IS NOT NULL;
