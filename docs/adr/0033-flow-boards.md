---
status: accepted
---
# Flow boards: intake flows live on a board of their own, and each outcome names its zone

ADR 0029 put each intake flow in a zone: a zone held up to ten, its huddle and queue outcomes landed in it, and
deleting the zone deleted its flows. A flow is not work in one place, though. One flow can sort GitHub issues into
the web zone and incidents into the ops zone, and the user wants to see and edit their flows together, as graphs, not
as a list tucked behind each zone. So flows move onto a board of their own kind, a **flow board**, and the zone an item
lands in becomes a setting of the outcome that sends it there.

This updates ADR 0029 where it says a zone holds a flow: its caps, its outcomes' zone, and what deleting a zone does.
The rest of ADR 0029 (versions, the engine, trails, drafts, proposals, the instruction check) stands as it was.

## Decision

- **A board has a kind: `board` or `flow`** (`boards.kind`, migration 0123). A board of zones is what there was
  before. A flow board holds up to 50 intake flows and nothing else: no zone, agent, shell or item. A board of zones
  holds no flow. `boards.create` takes `kind`, `board` by default.
  An agent's draft with no flow board to go on makes one, called Intake, once nothing in the draft can be refused; the
  draft still runs nothing until the user keeps it.
- **A flow belongs to a board, not a zone** (`intake_flows.board_id`). Each flow is its own graph: two flows on one
  board share no node. The cap is 50 flows a flow board, and 3 drafts, which take none of the 50's room; the cap of
  ten a zone goes.
- **A huddle or queue outcome names the zone it lands in** (`config.zoneId`), on any board, and an agent outcome the
  agent it sends to (`config.agentId`). Saving checks each (migration 0128): a zone, a queue or an agent that is not
  there is refused, naming the step. One that names none is let through, for the user to pick. An item that reaches a
  destination gone since, or never picked, is **stuck**: it is not held or dropped, but waits at the step that sent it
  there, saying why ("the Desktop zone is gone: pick a zone", from the zone's name the step keeps as `zoneName`). When
  the flow is next saved, each stuck item goes on from that step on the new version: a rule or router decides again,
  as it is pure and the save may have changed its rows; any other step keeps the answer it gave, so a quick agent is
  never asked (or paid) twice. An item that finds its destination gone after a save that already fixed it goes on at
  once, on the newest version. An agent is named by its ref or a name only it has, and kept as its session; a zone
  likewise, kept as its id.
  An agent outcome may instead send each item to the agent the item names (`config.itemAgent: true`, the
  `agent.sessionId` of its fields). Only a pull request source's items name one, as the board wrote their fields;
  another source's fields came from outside, so a webhook's payload never picks who an item goes to. Saving has
  nothing to check there; an item that names no agent, comes from another source, or names one gone since, is stuck
  as above.
- **A message outcome goes to the agent behind the item's pull request.** `config.to` is `prAuthorAgent` (from a
  changes requested source) or `prReviewerAgent` (from a new push one); an item from any other source is stuck there.
  The message is a fixed ask, then the item quoted as data, sent through the outbox (ADR 0034) under the item's own
  key: it wakes a resting agent, and waits behind a busy turn or a permission prompt, never answering one. An agent
  that was removed has a new one started in its huddle, with the huddle's zone, repo and harness and no prompt: the
  message is its first, through the outbox too. Later items for the removed agent go to the one started in its place,
  a start still under way too, so there is only ever one. The new one's repo is checked as one an agent names
  (ADR-0011), since agents may have committed to it: if it would run under project config they chose, the item is held
  saying what to do and why: the user puts that config right and OKs the item, or starts one by hand and drops it.
  With `config.ifGone: hold`, or no huddle left, the item is held with why; the user's OK on one `hold` held starts
  the new agent. Such starts keep to the usage hold, and to 3
  an hour where no limit counts them, as huddles do. An agent that
  ended but is still on the board is not gone: it refuses the message, and the item is held, saying to resume it or
  remove it first. A send refused with nothing typed is forgotten, so the item run again sends afresh; one typed is not.
- **Deleting a zone deletes no flow.** Its flows' items still reaching it are stuck, as above. **Deleting a flow
  board deletes its flows**, one by one as `intake.delete` does: each stops its runs, removes its webhook secrets and
  sends its `intake.updated`. A draft goes as `intake.discard` does, which also closes a drafter started only to draft
  it. Its flows can't move to another board, so a flow board's delete takes no `move` or `close`: both are refused.
  An undoable delete hides the board, and a flow saved onto it meanwhile keeps it, as a zone or item that lands on a
  board of zones does.
- **A flow board is no place for tiles.** A new zone, agent, shell or item never goes on one: a call naming one is
  refused, and one naming no board skips flow boards when it falls back to the board last opened or the first.
  `boards.moveItems` refuses one as its target, and so does `boards.delete`'s `move`. The "only board" rule counts
  boards of zones: the last of them can't be deleted, whatever flow boards there are, and a flow board can always go.
- **A flow board has no pause.** A board's pause pauses its agents, and a flow board has none, so `boards.setPaused`
  refuses one. Each flow pauses on its own (`intake.pause`).
- **A flow's colour and its nodes' places are kept on the flow, outside its versions** (`intake_flows.color` and
  `places`, set by `intake.arrange`). Moving a node or recolouring a flow saves no version, takes no `baseVersion`, and
  adds no line to its log. A place names a node of the flow's current graph: a save drops the places of the nodes it
  takes out, and `intake.arrange` drops a place for a node the flow doesn't have, which the app may still hold.
- **Calls take a flow board where they took a zone.** `intake.list` and `intake.save` take `boardId`, and refuse a
  board of zones;
  `board.draftIntake` and `intake.describe` too, the only flow board when there is one and none is named. A new
  drafter starts in the zone the call names (`drafterZoneId`), as a flow board has no zone to start one in.
  `agent-board intake ls|draft --board <ref>` and the `intake_read` and `intake_draft` tools' `board` do the same.
  A `zoneId` (or `--zone`, or the tools' `zone`) is refused, with an error that names the flow board the zone's flows
  went to (that of the oldest flow with a step landing in it), else the flow boards there are, so the caller knows what
  to ask for next time.
- **The migration moves every flow onto one flow board, Intake.** If any flow exists, 0123 makes a flow board named
  Intake, last in the board list, and moves every flow onto it with its versions, items, trails, logs, drafts,
  proposals and source cursors, which keep their flow's id. Each saved version and proposal has its old zone written
  into its huddle and queue outcomes, so an item lands where it did before. With no flow, no board is made.

## Consequences

- Migration 0123 is not backward-safe: an older daemon reads a `zone_id` the flows no longer have. An older daemon
  opening the database refuses it before writing anything, as it does any newer schema.
- A flow can send items to zones on several boards. Moving a zone to another board leaves its outcomes pointing at it.
- An item stuck because its destination is gone waits for the flow to be saved, not for an OK: Your OK can't send it
  anywhere new, and a save that points the step elsewhere sends every item stuck behind it on. Stuck items don't
  block the items after them.
- Migration 0128 is backward-safe. An older daemon reads a stuck item as one it stopped while routing: walked on from
  its step, and held for the user's OK if its destination is still gone.
