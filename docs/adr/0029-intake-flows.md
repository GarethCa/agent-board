---
status: accepted
---
# Intake flows run in the daemon, one item at a time per flow, each leaving a trail

Work reaches a zone from outside: a webhook, an issue, a Slack message, an incident. Before any agent starts on it,
something has to sort it: drop the junk, hold what needs the user, and turn the rest into a ticket or a queue job. That
sorting must go on while the app is closed, must not run the same item twice, and must say afterwards why each item
went where it did. An item's text is a stranger's, so it can never be read as instructions.

## Decision

- **A zone holds up to ten intake flows, kept by the daemon** (`intake-flows.ts`, migration 0112). A flow is a graph:
  sources (where items come in: webhook, GitHub, Linear, Slack, incident.io), deciders (rule, function, quick agent)
  with one line out per answer, and outcomes (ticket, queue, hold, drop). The graph is checked whole as it is saved:
  ids unique, every line going to a node of the flow, deciders with at least one line out and outcomes with none, no
  loop, and size caps (20 sources, 100 nodes, 16 KB of config a node). A node's config is its kind's to read. No
  config holds a secret: a source's credentials live where the tracker's do.
- **Every saved change is a new version of the flow**, saved by someone (`IntakeWho`: the user, or an agent asked by
  them). A change names the version it was made to (`baseVersion`), and one made to an older version is refused, so
  two editors never overwrite each other unseen. The newest 100 versions are kept, and any older one an item still runs
  on. Creating, saving, pausing and resuming each add a line to the flow's log, with who did it.
- **The engine runs one item at a time in each flow** (`intake-engine.ts`), oldest first; different flows run side by
  side. An item runs on the version current as it starts, whatever is saved while it runs. The node it is at is
  stored with every step, in one transaction with the step's line in the trail, so after a restart it goes on from that
  node. An item the daemon stopped at a ticket or queue outcome is held instead ("the daemon stopped while it was being
  routed"), with a line in the log: its ticket may already exist, and a second one is worse than asking. One stopped at
  a hold or a drop ends there, as doing those again changes nothing. A fault the engine did not expect (the database
  failing a write) stops the flow and holds its item, which would otherwise run first, and pay again, each time the
  flow wakes.
- **Deciders and outcomes are handlers registered by kind**, so the engine never knows what a kind does. A decider
  gets the node, the item and an abort signal, and answers with a line, a reason and, for a model, a cost. A step that
  has no handler, throws, gives no answer, answers with no line out, or takes more than 60 seconds is written to the
  trail as failed, and the item is held. An outcome gets an abort signal and the same 60 seconds; one that throws or
  overruns holds the item. An outcome with no handler holds the item too. Hold and drop are built in;
  ticket and queue have no handler yet, so for now every item that reaches one is held. `walkIntake` is the walk on
  its own, without the store, for a dry run to reuse.
- **Each item keeps its trail**: the source it came in from, then every decider step with its answer, reason, time
  taken and cost, then the outcome. An item the flow ends by itself (held as a step failed, dropped as too many waited)
  ends on a step of the flow's own, at no node. Reasons are one line, at most 300 characters.
- **Item text is data.** Title, sender and link are cut to one line that fits; a body or fields over 64 KB are refused;
  control characters are stripped. The engine never puts an item into a command or a prompt; a decider that calls a
  model gives it the item only as quoted material.
- **A paused flow keeps collecting but runs nothing.** The item already in a step finishes. A flow keeps at most 500
  items waiting, paused or not; past that, the oldest waiting is dropped with a reason and a line in the log.
- **Counts are today's** (from local midnight): items that came in today, and those routed, held and dropped today,
  whenever they came in. Waiting is every item still to run now, whatever day it came in. Dropped items are
  kept 7 days, routed items and log lines 30 days, held items until they are dealt with. The daemon sweeps once an hour.
- **Methods `intake.list`, `get`, `save`, `delete`, `pause`, `items`, `trail`, `counts` and `log`**, for the app.
  Events `intake.updated` (a flow saved, paused or deleted) and `intake.item` (an item came in, started or ended). A
  device calls none of them and hears neither event yet.

## Consequences

- Until ticket and queue outcomes have handlers, a flow sorts but routes nothing: what it would route is held.
- Deleting a zone deletes its flows with it, and their items, trails and logs, without an `intake.updated` for each:
  the app drops a removed zone's flows itself. A flow deleted in the middle of a step, by itself or with its zone, lets
  go of the step (its signal is aborted), and nothing more is written for its items.
- An item in the middle of a decider step when the daemon stops runs that step again at the next start. A decider must not
  mind being asked twice.
- A flow's history is its versions: an older one can be read back (`intake.get` with `version`) while it is kept.
