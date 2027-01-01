---
status: accepted
---
# The outbox: every message on its way to an agent is kept until it is delivered once

A message to an agent used to wait in the daemon's memory: one for an agent still starting, one held for after a turn,
one that woke a paused agent. A daemon restart lost them, and so did a session that ended first. What was lost was
handed back to the user as "not delivered", for them to resend. Some messages were lost without a word, such as a
clock run queued for an agent that never came up. The board now makes one promise for all of them: a message on its
way to an agent is delivered exactly once, unless its receiver is removed for good.

## Decision

- **One table holds every message on its way to an agent** (`outbox`, `packages/daemon/src/outbox.ts`). A message is
  written there, under a key of its own, before it is typed. Its row goes from pending, to typed (with where the
  agent's transcript stood as it was typed), to delivered once the agent's turn starts on it. A delivered row is kept a
  day, so a retry under the same key is answered with how the first went and is never typed twice.
- **What waits there:**
  - a `send`, or a message from the agent's window, including one that wakes a paused agent;
  - one for an agent still starting;
  - one held for after the agent's turn;
  - one turned away as it was typed because the agent turned busy;
  - the board's own messages (a document's change, a plan's or a question's answer, a crew member's flag, a hand-off,
    a review sent from the Review tab);
  - a clock run for an agent not yet up, and a clock run whose wake was turned away for now because the user's command
    is running in the agent's shell;
  - an agent's first prompt whose typing failed.
- **Nothing is handed back while it can still be delivered.** A message that can't be typed now is tried again two
  seconds later, then after twice as long each time, up to 30 seconds, and never given up on. Once the oldest has waited
  two minutes, its tile says for how long and why it was not typed when last tried.
- **Messages are typed in the order they were sent.** A message to a paused agent wakes it at once, but the oldest
  message waiting for that agent is typed first, and the rest follow, a turn each.
  - The order holds after a wake refused for now, a session that ended before it was up, and a restart.
  - An agent that can't be woken, or typed at, holds up all of them: they wait in order, and its tile says why. No
    message is passed over, as no failure depends on what a message says: it is typed once the session is up.
  - Three things don't keep this order: a clock's run that wakes a paused agent goes first; so does what the user types
    from the agent's own window while it is at its prompt or at work; and a message typed into a turn whose session ends
    before taking it up goes back to the end of the line.
- **A restart delivers once.** As it starts, the daemon reads each agent's transcript (Claude's transcript, Codex's
  rollout) for every message it was typing as it stopped. It types again only one the transcript never shows taken up,
  and one whose transcript can't be read, so nothing is lost.
- **An ended agent waits for its next session.** Nothing starts an agent again for a message. Its tile says at once
  that the message waits for its next session, and the message is typed once the user starts that session. A paused
  agent is woken by what may wake it: a message or a hand-off. A notice never wakes it.
- **A clock run behaves as its clock would have.** A run kept because its wake was turned away for now stays open
  across a restart, and wakes the agent as soon as it can, even one whose session has ended. Its run settles when the
  turn it typed ends. A run that finds its agent at work is still skipped, not kept: a clock's next run comes soon
  enough, and a run typed late into someone else's turn would be wrong.
  - A clock keeps at most one run for an agent. While one waits, the clock's next fires are skipped ("its last run
    still waits to be typed"), so the agent never gets the same run twice.
  - A kept run is matched to its clock by its key (`clock:<clock id>:<run>`), never by its text. An edited prompt, or
    the lines a clock's only-if script printed with it, can't hide it.
  - A kept run that would start its agent waits while the agent's board is paused, and starts it as soon as the board
    goes on, not at a retry its wait has pushed back. It is dropped, and its run skipped, once its clock is deleted or turned off or no longer messages that agent:
    it can't wake the agent for a clock that has gone.

## The one exception: a flow edge that queues keeps only its latest payload

A flow edge set to queue (`deliver_as = queue`) whose receiver is busy keeps its payload on the edge itself
(`flow_edges`), in one row. Each newer payload replaces the one before, and the row is durable already. It does not go
to the outbox, because a flow edge hands on where its sender has got to (its latest result, its latest state), not a
series of separate requests. Typing an older payload after a newer one has arrived would hand on a state that no
longer holds. Typing every payload in turn would make the receiver repeat work the newest payload already covers.
Latest wins is what the edge means.

Other records that may become a message are not messages waiting at an agent's prompt, so they stay where they are:
a running crew's deliveries live with its graph, a huddle's watches keep their own news, and a board event an agent
subscribed to waits in its own table until the agent is ready for it, then goes to the outbox (ADR-0039). Carrying on after a usage
limit is never kept: a stale "continue" would be wrong, and the cut-off is kept on the agent instead.

## Consequences

- A user no longer resends what the board could still deliver. "Not delivered" remains only for what the board truly
  can't deliver: a wake refused for good (its worktree gone), a fresh run turned away until the user acts in its shell,
  a hand-off sent without `keep` to an agent that can't take it now, and what an older daemon handed back before this
  decision.
- A kept run tries its wake again each time it is due, not on every change to its tile. A try already looking at the
  agent's shell as the board is paused or the clock deleted goes ahead; the next one is held or dropped.
- Every new kind of message to an agent goes through the outbox. A new exception needs its own reason, recorded here.
