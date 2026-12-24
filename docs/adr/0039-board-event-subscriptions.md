---
status: accepted
---
# Board events: an agent asks to be woken for them, and each is kept until it is told

An orchestrator used to look for news on a clock: every half hour it was woken to see whether a pull request was
approved, a review was finished or the test slot was free. Most of those wakes found nothing, and what did happen
waited up to half an hour. Its crew's flags did come by themselves, but they waited in the daemon's memory for the
orchestrator's turn to end, so a restart could lose one, and an orchestrator that was paused got none.

## Decision

- **An agent subscribes to kinds of event, for itself.** `agent-board subscribe` and `unsubscribe`, and the MCP tools
  of the same names, take a list of kinds: `pr-approved`, `pr-green`, `review-landed`, `test-slot-free`, `crew-done`
  and `crew-stuck`. Only a live agent, from its own session, changes its own list. Nobody is subscribed until they
  ask, so there is no setting to turn it off: unsubscribing is the switch.
- **What an agent hears of is near it.** Pull requests and reviews of agents in its zone, of its crew, and its own.
  Finishes and flags of its crew. The test slot is the app's own gate runs, on every board: it is free as the last one
  under way ends. A gate command run in a terminal is not seen.
- **Only a change is news.** What was already so as the agent subscribed is not told. A pull request that turns green
  again after a new push is news again. One already green as its agent comes near the subscriber, or the subscriber near
  it (either changes zone, or the crew it is in), is not, unless another agent the subscriber hears of holds the same
  pull request and has yet to read it so: that one's reading tells it. A review its reviewer goes on editing is told once, and again
  as its verdict changes.
- **An event is written down as it fires**, once for each subscriber (`board_events`,
  `packages/daemon/src/event-subscriptions.ts`), under a key that names what happened, so the same finish or flag read
  again after a restart is not a second event. What was last seen of each pull request and of the slot is kept too
  (`event_facts`), so a change made while the daemon was down is told as it starts.
- **It is told through the outbox (ADR-0034).** Events are gathered for a second, and until the agent's turn ends, then
  put in its outbox as one message that wakes it if it is paused. The message's key names the batch, and the outbox
  takes a key once: a daemon stopped between the two writes neither loses the batch nor sends it twice. One the outbox
  couldn't take is tried again every 30 seconds. A message lists 20 events at most, what the crew needs first and
  then the newest, and counts the rest, so a long pause doesn't end in one huge prompt.
- **Some events wait before they reach the outbox**, where a message can no longer be joined by another or held back:
  - while the agent works, and while its last message of events still waits, so there is one more message, not several;
  - while its board is paused;
  - while the usage hold is on, for a paused agent only. One at its prompt is told as ever.
- **An event that fired is told**, though the agent unsubscribes before it hears, and though a crew member that raised a
  flag has moved on by itself. These are withdrawn if they are not yet in the outbox:
  - a free test slot that was taken again, which is told as it next frees;
  - what a crew member had told by the time its orchestrator sent it a message, once that message reaches it. The
    orchestrator has seen to it, as when a message clears a flag. A message that has to wake the crew member, or wait
    until it is up, reaches it as a turn starts on it, and answers nothing if it is handed back. What the crew member
    says after the send is still told;
  - a crew member's quiet, once it works again;
  - a flag or finish that still stands as the crew member gets another orchestrator, once that one has it as an event
    of its own. If it isn't subscribed to it, its copy is only in the daemon's memory, so the first one's stays: both
    may be told, and a restart loses neither.
- **A subscribed orchestrator has its crew's news this way instead of the usual line, never both.** The crew flags
  (`crew-flags.ts`) still decide what is news. They hand it over as an event at once, also while the orchestrator is
  paused or mid-turn. One that isn't subscribed hears exactly as before. A flag raised for the user alone stays the
  user's, and the Captain can't subscribe to `crew-stuck`, as what its orchestrators need goes to the user.

The daemon only tells. It never approves, answers or restarts anything because of an event.

## Considered

- **Writing each event to the outbox at once.** Its messages are typed one by one, so three events in a long turn would
  start three turns, and a paused board could not hold them.
- **Reading reviews again to find a finished one.** The code that keeps a review already knows when one is done, so it
  says so, and there is one answer to when a review has landed.

## Consequences

- The check-in clock can run rarely, as a fallback.
- A new kind needs its name and words in `protocol.ts`, and one call where it happens.
- Events told are kept for 30 days, so an old finish is never taken for a new one.
