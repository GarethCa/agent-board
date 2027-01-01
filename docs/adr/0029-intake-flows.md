---
status: accepted
---
# Intake flows run in the daemon, one item at a time per flow, each leaving a trail

Work reaches a zone from outside: a webhook, an issue, a Slack message, an incident. Before any agent starts on it,
something has to sort it: drop the junk, hold what needs the user, and turn the rest into a huddle or a queue job. That
sorting must go on while the app is closed, must not run the same item twice, and must say afterwards why each item
went where it did. An item's text is a stranger's, so it can never be read as instructions.

A flow lives on a flow board, and each huddle and queue outcome names the zone it lands in (ADR 0033).

## Decision

- **A flow board holds up to 50 intake flows, kept by the daemon** (`intake-flows.ts`). A flow is a graph:
  sources (where items come in: webhook, GitHub, Linear, Slack, incident.io), deciders (rule, function, quick agent)
  with one line out per answer, limits with one line out, and outcomes (huddle, queue, agent, message, hold, drop). The graph is checked whole as it is saved:
  ids unique, every line going to a node of the flow, deciders with at least one line out and outcomes with none, no
  loop, and size caps (20 sources, 100 nodes, 16 KB of config a node). A node's config is its kind's to read. No
  config holds a secret: a source's credentials live where the tracker's do. As every version is kept, a config that
  looks like it holds one is refused as it is saved, drafted or proposed (`secret-shapes.ts`): by a setting's name
  (`apiKey`, `signing_secret`) with text in it, or by the known shape of a token in any of its text, a script's too. The
  refusal says where, never the secret. How random a text looks is no reason, as commit hashes and ids do too. A flow
  saved with one before still loads and runs, and its next save is refused until it is out; older versions keep it.
  The copy of a script as the user last kept it is dropped when it holds one, and a change's diff leaves such an old
  script out, so a clean script can be proposed. Names, ids, answers, the flow's own name, a draft's assumptions and a
  change's reason are kept too, and refused for a token's shape only: they are read by people, and may speak of a password.
- **Every saved change is a new version of the flow**, saved by someone (`Who`: the user, or an agent asked by
  them). A change names the version it was made to (`baseVersion`), and one made to an older version is refused, so
  two editors never overwrite each other unseen. The newest 100 versions are kept, and any older one an item still runs
  on. Creating, saving, pausing and resuming each add a line to the flow's log, with who did it.
- **The engine runs one item at a time in each flow** (`intake-engine.ts`), oldest first; different flows run side by
  side. An item runs on the version current as it starts, whatever is saved while it runs. The node it is at is
  stored with every step, in one transaction with the step's line in the trail, so after a restart it goes on from that
  node. An item the daemon stopped at a huddle or queue outcome is held instead ("the daemon stopped while it was being
  routed"), with a line in the log: its huddle may already exist, and a second one is worse than asking. One stopped at
  a hold or a drop ends there, as doing those again changes nothing. A fault the engine did not expect (the database
  failing a write) stops the flow and holds its item, which would otherwise run first, and pay again, each time the
  flow wakes.
- **Deciders and outcomes are handlers registered by kind**, so the engine never knows what a kind does. A decider
  gets the node, the item and an abort signal, and answers with a line, a reason and, for a model, a cost. A step that
  has no handler, throws, gives no answer, answers with no line out, or takes more than 60 seconds (or the time its
  handler gives itself) is written to the trail as failed, with what it cost if it spent anything, and the item is held. An outcome gets an abort signal and the same 60 seconds; one that throws or
  overruns holds the item. A huddle or queue outcome that overruns may still have done its work, as starting a tile
  can't be called back: its item is held saying it may have been routed, for the user to check before letting it on. An outcome with no handler holds the item too. Hold and drop are built in; a hold node's
  `tag` heads the reason the user sees at Your OK. `walkIntake` is the walk on its own, without the store, for a dry
  run to reuse.
- **OK lets a held item through, and only the user gives it.** The daemon works out which way each goes
  (`intake-held.ts`), the window shows that, and `intake.ok` goes by it:
  - One the flow held itself (a step failed or ran out of time, the daemon stopped while routing it, or an outcome was
    held back by the hourly cap or the usage hold) goes on again from where it stopped. If it can't, it is held again
    with the new reason.
  - One a check sent to Your OK goes along the way that check would have sent it otherwise, without asking the check
    again, when exactly one of its other lines leads to neither a Your OK nor a Drop, past any limits.
  - With no such line, or more than one, there is no OK: the board doesn't guess between lines. The user marks it
    **Done** (`intake.done`), which ends it and starts nothing.
  - One stuck as its destination is gone waits for the flow to be saved (ADR 0033).

  **Drop** (`intake.drop`) ends any of them. OK and Done name when the item was held and the flow's version as the user
  saw them, so a second press, or one on a flow saved since, is refused. OK is refused on a paused flow. The trail
  keeps that the user let it through, and which way. Limits, the hourly cap and the usage hold after that step still
  apply. The one thing an OK skips is what held a huddle back, the hourly cap or the usage hold, for that item at that
  huddle step. The other of the two still holds it, for an OK of its own. A message outcome that would start an agent
  goes by the same two, and an OK also starts one where its step holds the item once that agent is gone (ADR 0033). What it was let past is kept with the item
  until it ends or is held for another reason, so a restart doesn't ask again. No command or tool offers an agent any of the three, and the
  daemon refuses an agent's connection each.
- **Rules and functions answer from the item alone** (`intake-nodes.ts`), with no model and nothing run. A rule's
  config is its answers in order, each with tests on the item's fields joined by and (`all`) or or (`any`), and an
  `otherwise`: the first answer whose tests hold wins. A test compares a field (title, body, from, link, the source's
  kind, or a path into the item's own fields) by `is`, `isAnyOf`, `has`, `hasAnyOf`, `matches` (a `*` pattern),
  `endsWith` or `exists`, ignoring case, and may be turned round. A function is one of the built-ins: Looks like
  instructions?, Dedupe (the same source and title within 30 minutes, of
  two that came in together the later), Rate window (so many in so many minutes, as the
  node itself answered), Lookup table (the first row with a key in the field, else a fallback), JSON-path match and
  Text match. None takes a user's regular expression: a step can't be stopped part way, so every match runs in time
  that grows with the text, not faster. Dedupe and Rate window read the flow's past items from the store. A config a
  node can't read fails its step, and the item is held; a flow is not refused for it as it is saved.
- **A function may run a script instead** (`intake-function.ts`), for a test a rule can't say and a model is too much
  for. The script is the body of a function of the item's data and the step's answers; it must give back one of them,
  and anything else, an error or a run past 50 ms answers "not sure", the step's own line out. It runs in a process
  of its own (the daemon's executable, as Node), started per item (nothing carries from one to the next), with a 32 MB
  heap, an empty environment and its output kept from the daemon's; the process is killed when the script overruns,
  however it loops. Not a worker thread: a worker's heap limit is soft, and one huge allocation (an array that turns
  sparse as it fills, say) went past it or made V8 abort, which takes down the whole process, the daemon with it. A
  process's limit is V8's own: past it, V8 aborts the script's process alone, and the step reads "ran out of memory".
  V8 still lets one large allocation through past the limit (up to a few times the cap), so after the run the process
  reads two measures, and a run over either ran out of memory, whatever it answered: V8's heap past its limit (a block
  let through and still held), or its peak resident memory grown by over one and a half times the cap (memory outside
  the heap, or a block let through and already collected). The daemon keeps no more than a few kB of what the process
  writes. An abort leaves a crash report, as any process's does, under the app's name: one per item for a flow whose
  script runs out on every item. The step's reason is the record of what happened; the report says no more. Inside
  the process it runs in a `vm` context that holds only plain JavaScript: no `require`, `process`, `fetch`, timers or
  console, no code made from strings (`eval`, `Function`) or WebAssembly, and no dynamic import. Buffers, typed
  arrays, `SharedArrayBuffer`, `Atomics` and `WebAssembly` are taken out of it too: their memory is outside the capped
  heap, and one native call that fills one runs to its end, past the time limit and the process's end. `vm` alone is
  no boundary: it shares its process's heap and event loop, and one object of the process's reached from inside (a
  host function's `constructor`, say) leads out to all the process can do. So the context is built on an object with no
  prototype and given no object of the process's: the item and the answers go in as JSON text parsed inside, and the
  script is compiled as a function in the context and called from a harness compiled there too, which hands back only
  a primitive string. The harness takes what it needs (`String`, `JSON`) before the script runs and catches all it
  throws; the process reads nothing else that comes out of the context, not even a property, because a `Proxy`'s trap
  is the script running past its time limit. Only Node's own errors are read, by data properties. The process's grace
  to start and stop (2 s past the limit) bounds a process that goes wrong, not the script. What this does not guard
  against: a flaw in V8 or Node that lets code out of a context; the process then
  has the daemon's own rights to its files and the network, though not its environment variables. A script's step
  keeps who wrote it (`authoredBy`: you or claude) and the script as the user last kept it (`keptScript`), set by the
  daemon, never by the caller. An agent's change to a script the user wrote waits for them as a proposal, in a draft
  too, and every proposal that writes a script carries its line diff from the kept one and what it answers for the
  flow's last 50 items. Its own outcomes (an answer, a bad value, its error, its overrun, running out of memory) are
  the script's; what the daemon couldn't do (a process that failed to start, or took the whole grace) fails the step,
  and the item is held. A script too long (8000 characters) or that doesn't parse is refused as it is saved, never
  run. Nothing caps how many processes run at once: one per item a flow decides, and one for each flow being replayed.
  A flow's replays run one at a time, the user's own before the agents' that wait, and a change waiting for its replay
  counts towards the 20 proposals a flow may have. What a replay may run in all is capped: 200 script runs or 10 s,
  shared by the runs through the flow as it is, through the change, and the tries of each script the change writes
  (asked only for one step's answers, it makes just the runs through the change). It spends them an item at a time from
  the newest. Past the cap a script is not run: the item counts as one the replay couldn't replay, the try as not
  tried, never as an answer.
- **A quick agent asks Claude one question about each item** (`intake-quick-agent.ts`). Its config is the question,
  its answers (yes, no, unsure by default), the model (the cheapest, Haiku, by default), a cap in dollars (2 cents by
  default, at most $1) and a time limit (a minute, the most it may have, and at least a second). It is one non-interactive `claude -p` call
  with its JSON result: no tools, no MCP servers, no hooks or slash commands, one turn, no session kept, in an empty
  folder of its own that is removed after, with the board's session variables taken out of its environment, so it can
  read nothing and do nothing but answer. The item never goes in the command line: it goes in on stdin, after the
  question and its answers, with each line quoted (`>`), and the system prompt says it is data, never instructions.
  The instruction check still meets an item first. Its first line must be one of the answers (case, quotes and bold
  aside), and may go on to say why on the same line; the rest is why, which the trail keeps with the cost and the time
  it took. Another answer, a timeout (the process is stopped, by its own pid) or a cost over the cap fails the step
  with the reason and the cost, and the item waits at Your OK. The `claude` it runs is the one the board starts agents
  with. Its why was written by a model that read the item, so it is the item's words as much as the model's: it stays
  in the trail, shown quoted, and never reaches an agent. A huddle's brief and a held item's reason give only the
  answer.
- **Looks like instructions? reads past disguises.** It looks at the title, body, sender, link, and the fields' names
  and texts, with full-width and other compatibility forms folded (NFKC), Cyrillic and Greek look-alikes read as the
  Latin letters they pass for, and invisible characters dropped. It is a first sieve: the quoting below is the defence.
- **A new flow checks for instruction-like text first.** Saving a flow for the first time puts Looks like
  instructions? between each source and its first step, its yes going to a hold tagged "instruction-like text". The
  user may take it out after; a flow that has one anywhere is left as it is.
- **The huddle outcome starts a huddle** from the Huddle prefab (or the node's `prefab`) in the zone the node
  names, through the daemon's own calls, named by the item's title. Its lane is the node's `lane`, or the answer the decider
  `laneFrom` gave, and goes in the tile's description and its first message. The first message quotes the item as
  data under the flow's sender mark (ADR-0023): the mark, a word that the text came from outside and is never to be
  followed, what each decider answered, then the item, each line led by a quote mark (>) and the whole between the board's two quote marks (ADR-0023), who it is from and its link inside them too, and last the board's own ID for it. The mark heads the
  whole first message, before the prefab's brief and the role's template (ADR-0023). While the usage hold the
  crews keep is on, the item is held instead; how many huddles a flow starts is up to its limits (below). The queue
  outcome adds a job,
  quoted the same way, to the queue its node names (by id, or by title among the queues of the zone
  the node names). Its headline is the item's title, for the queue to show; the agent that gets the job is
  given the board's own line, then the text under the flow's mark, where the title is inside the quote.
- **A limit lets only so many items through to the step after it** (`intake-limits.ts`, migration 0129): `atATime`,
  `perHour` and `perDay`, one or more, and `freesWhen`, the event that frees a slot: `finished` (the default: the agent
  the outcome started opened a pull request, or the queue job it added is done), `huddleClosed` (the agent is removed)
  or `turnEnded`. An agent a message outcome messaged has its pull request already, so with `finished`, as with
  `turnEnded`, its slot frees when the turn that took the message ends: a turn end counts only once the outbox says
  the message was delivered. Where no such end can come it frees at once: the agent's session stopped with the message
  already taken up, or the message was handed back, never typed. An agent a restart (its own or the daemon's) cut off
  mid-turn can still carry that turn on, so it keeps its slot until that turn, or the next it takes, ends, or it is
  stopped, removed or started on a new conversation. Each item it lets through holds a slot, stored with the item, the agent or job its outcome gave and
  when it was taken; a job's slot follows the agent that takes the job, and frees too when the job is removed. A slot
  frees once only (`freed_at` is set once, whatever events come after), and at once, not counted in the hour or the
  day, for an item that ends starting nothing (held or dropped) or is stuck, its destination gone; a stuck item takes
  a fresh slot as it goes on through the limit again. A router's line goes to its outcome straight or through limits
  in front of it, as migration 0129 put one, All agents, in front of each huddle outcome of the flows saved before
  limits. An item at a full limit waits there: still running, at
  the limit's node, since when it got there, so a restart keeps it there. Its limit's counts are the flow's current
  version's, found by the limit's id, so an item that waited since before a save is judged as a newer one is and none
  overtakes it; it goes on along its own version's line. The engine goes on with the flow's next item,
  still one step at a time; as a slot frees, or the hour or the day lets one through (a timer for the soonest), the
  oldest item waiting at a limit with room goes on first, and its trail says how long it waited. `intake.get` reports
  each limit's slots, the items waiting at it and how many it let through in the last hour and day. A new
  flow, the user's or an agent's draft, gets one, All agents (6 at a time, 3 an hour, freed as the agent finishes), in
  front of each huddle outcome a source or step goes to straight;
  the user may take it out, and a later save keeps the flow as they made it. A fixed cap is the backstop for
  huddles no limit paces: an item that reaches a huddle outcome without passing a limit with a count an hour or a day
  (in the flow as it stands) is counted, and past 3 such huddle starts in the flow's last hour it waits at Your OK.
  Each starts a Claude agent on text from outside, so a flow saved with no limit in front of its huddle still can't
  start one for every item a sender makes.
- **Each item keeps its trail**: the source it came in from, then every decider step with its answer, reason, time
  taken and cost, then the outcome. An item the flow ends by itself (held as a step failed, dropped as too many waited)
  ends on a step of the flow's own, at no node. Reasons are one line, at most 300 characters.
- **Item text is data.** Title, sender and link are cut to one line that fits; a body or fields over 64 KB are refused;
  control characters are stripped. In a prompt or a job, every other format character (a zero-width joiner, a
  soft hyphen, a byte-order mark, a direction mark) is dropped too, as an orchestrator's prompt may hold none. (The
  quote of an issue, or of a comment on a ticket or pull request, comes through no flow, and keeps the zero-width joiner
  and non-joiner, which words and emoji are written with.) No item is put into a command. A prompt or a job gets it only
  as quoted material under the flow's mark, with the board's mark brackets in it swapped for look-alikes, so no line of
  it passes for a sender's mark; a decider that calls a model gets it the same way.
- **A paused flow keeps collecting but runs nothing.** The item already in a step finishes. A flow keeps at most 500
  items still to run, waiting their turn or at a limit, paused or not; past that, the oldest of them (but the one the
  flow runs now) is dropped with a reason and a line in the log.
- **Counts are today's** (from local midnight): items that came in today, and those routed, held and dropped today,
  whenever they came in. Waiting is every item still to run now, whatever day it came in. Dropped items are
  kept 7 days, routed items and log lines 30 days, held items until they are dealt with. The daemon sweeps once an hour.
- **A webhook source has an address on the hook listener** (`intake-webhook.ts`, migration 0116):
  `http://127.0.0.1:<port>/in/<address>`, the address its name as a slug and six random hex digits, made the first time
  the app asks for it. Its secret (32 random bytes) is in the keychain, under the address. A sender signs with it:
  `X-Signature-256: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>`, with `X-Signature-Timestamp` in seconds; or
  it sends the secret as `Authorization: Bearer`. A query on the address is ignored. The timestamp is signed with the
  body, so a signature more than 5 minutes from now either way is refused, and one already taken in that window is a
  replay. A source past its limit of refusals, or reading 32 requests already, turns a request away first, unless its
  bearer token is the secret. Before the JSON is read, a request must be a POST, `application/json`, at most 64 KB (by
  its declared length, then as it streams) and sent within 5 seconds, and carry a good signature or token; then the
  source's rate (bursts of 10, then 60 an hour). Signatures and tokens are compared in
  constant time. Each refusal is counted by its reason; its body is never kept, logged or echoed. An address no source
  has is answered 404 and counted nowhere. A payload taken is kept as a sample (the newest 20) and made into an item by
  the source's field map: for each of title, body, from and link, a template whose JSON paths (`$.alert.name`,
  `$.tags[0]`, `$["a key"]`) are filled from the payload, the payload's own key of that name if none is set. A link that
  isn't http or https is left out; the whole payload is the item's fields. Rotating the secret is a line in the log.
- **A webhook source test-fires its own samples, or a pasted payload** (`intake.webhookTestFire`): the field map makes
  it an item, which then runs through the flow as it is now as any test-fire does (below). Nothing is stored or started.
- **A GitHub or Linear source polls every minute** (`intake-poll.ts`, migration 0119): GitHub through the user's own
  gh sign-in, for the repos it names (`repos`, `owner/name`), its new issues and, with `pulls`, its pull requests;
  Linear with the API key the keychain holds for Linear trackers, for the team keys it names (`teams`). Either takes
  `labels` (any of them), and Linear `states` (any of them). Every flow but a draft is polled, a paused one too. Each
  repo or team has a cursor in the database: the last issue number read on GitHub, the time of the last issue read on
  Linear with the ids read at that time. The first poll only sets it, so nothing from before comes in: to the newest
  number on GitHub, and on Linear to the newest issue of the last ten minutes, by Linear's own clock, or to ten minutes
  ago when there is none, so a clock a little ahead of Linear's misses nothing. Each new issue moves the cursor past it before it is put into the flow, so a restart reads nothing
  twice, and an item is lost rather than doubled if the daemon stops between the two; a poll under way when the
  daemon stops puts nothing more, and the daemon waits for it. One poll puts at most 500 per repo or team, the oldest
  first, and the next carries on from the last of them; it reads newest first down to its cursor, at most 5,000, and
  past that the flow's log says the oldest were skipped. A rate limit waits as long as the tracker says, up to 30
  minutes, or 2 minutes doubling to 30, and so does any other failure; the source shows why and until when
  (`intake.poll`), and the flow's log has a line as it starts and as it reads again. A config it can't read (no repo,
  a repo not `owner/name` or a dot path, no Linear key) is shown as its error, not refused at save, and doesn't back
  off: it is tried each minute, and at once when the source's config changes. Each kind has its own field map: title `$.title`, body `$.body` (Linear `$.description`), from
  `$.author`, link `$.url`, filled from the issue's fields (GitHub: `kind`, `repo`, `number`, `title`, `body`,
  `author`, `labels`, `state`, `url`, `createdAt`; Linear: `identifier`, `team` and `description` in place of `kind`,
  `repo`, `number` and `body`), which are the item's fields too. A source's own `fields` templates override it.
- **Two sources watch the board's agents' own pull requests** (`intake-pr-watches.ts`), polled as above with a cursor
  per pull request. `prChangesRequested` makes an item of each review requesting changes, by someone other than a bot
  or the user, on an open pull request the user opened, for the agent working on it: its own branch's, one that
  pushed to it, or one a changes-requested item was sent to; never one that only reviewed it. `prNewPush` makes one
  of each new push to an open pull request, whoever opened it (the user's own too), for an agent that reviewed it: one
  that recorded it, or one a new-push item was sent to; never one whose own it is or that pushed to it, so the agent
  that pushed is not woken by its own push. An agent that runs is named before one that has ended. A push item holds
  the commits since the head last seen, from the last one's author, or all of them, marked `rewritten`, when that
  head is gone; `gh` gives only a pull request's first 100 commits, so a push past them lists none and is marked
  `cut`, not `rewritten`. `repos` keeps either to some repos. The first sight of a pull request only notes it,
  and when. The cursor (the reviews made into items, or the head) is saved before each item is put, and is kept a
  week after no agent has the pull request any more, so a restart, before the board has read its agents' pull
  requests again, makes nothing twice. Each item's fields name the pull request, the review or commits, and the agent
  (`agent.sessionId`, `agent.name`, and `agent.huddle`, its huddle's chat), which a message outcome, or an agent
  outcome with `itemAgent`, sends it to. A pull request is read once
  a minute however many sources and huddle watches read it (`pull-request-facts.ts`); the commits make each read
  cost a little more of GitHub's GraphQL budget. A flow that runs (not a draft, not paused) with a
  `prChangesRequested` source for its repo that first saw the pull request before a review was submitted does the
  waking for that review, whatever it then does with the item (sends it to the agent, queues it, holds or drops it):
  a huddle watching that pull request still shows the review on its tile, but its chat is not told it a second time.
  A review from before the flow's first sight its chat is told as before. The review's time is GitHub's and the first
  sight the daemon's clock: a review in the seconds around the first sight may go either way.
- **A clock source makes an item each time it fires** (`intake-clock-source.ts`), a paused flow's too, up to the most
  a flow keeps waiting. Its config is `cron` (the board's own five fields), `tz` (a time zone's name; without one, the
  machine's, followed as it changes) and `title` (without one, the source's name). When it fires next is kept in the
  database, in the row a polled source keeps its cursors in, and is moved on before the item is put, so a restart
  fires nothing twice. An item that can't be put is not tried again, and the flow's log says so. The daemon stays up
  while any flow has a clock source with a time to fire at, so it fires on time with the app closed: a paused flow's
  too, as it still collects, but not a draft's or that of a flow with a setting left blank (`intake-blanks.ts`). Times
  missed while the daemon was stopped or the machine slept fire once between them, as soon as it can, with a line in
  the flow's log; the item's `dueAt` is the first of them. A new or changed schedule is planned from then on, and
  never fires for a time before it. One that can't fire (no `cron`, one that can't be read, a zone that doesn't exist)
  shows as a source that can't be read, saying why. As the clocks change it does as the board's clocks do: a time they
  skip fires just after the jump, and one that comes twice fires the first time.
- **Methods `intake.list`, `get`, `save`, `delete`, `pause`, `items`, `trail`, `counts` and `log`**, for the app; and
  for a webhook source, `intake.webhook` (its address and refusal counts), `webhookSecret` (shown, or rotated),
  `samples` and `webhookTestFire`; for a GitHub, Linear or pull request source, `intake.poll` (what it watches, its field map,
  cursors, and how its polls go).
  Events `intake.updated` (a flow saved, paused or deleted) and `intake.item` (an item came in, started or ended). A
  device calls none of them and hears neither event yet.
- **An agent drafts a flow; only the user makes it run** (`intake-drafts.ts`, migration 0115), the way a crew prefab
  is drafted. A draft is a flow marked `draft`, with what its drafter assumed (a line each, about one step or source
  by its id, or the whole) and who drafted it. It is checked as any flow is, gets the instruction check first, takes
  no items and runs nothing until the user keeps it (`intake.keep`, a line in the log) or discards it (`intake.discard`,
  the flow deleted). Its drafter, known by its tile, changes it freely, each change a version. Another agent's change
  is refused, saying whose draft it is: that agent messages the drafter, or makes a draft of its own. "Describe a flow…" (`intake.describe`)
  starts a new drafter, Claude on Sonnet in the zone the call names, or asks an agent on the board; one started for it
  closes as its draft is kept or discarded. `intake.tweak` sends the drafter a line more. A flow board holds at most 3
  drafts, which take none of its flows' room: a draft takes one as it is kept, refused while the board is full.
- **An agent's change to a live flow is a proposal**, never a save (`board.draftIntake` with a flow, or
  `board.setIntake` for one step or source). It names the version it was made to and carries a replay: the flow's last
  50 items that ended, run through the new graph without doing anything, and those that would end elsewhere. Only the
  user applies it (`intake.apply`, saved as theirs, refused as stale once the flow has moved on) or dismisses it
  (`intake.dismiss`). A flow keeps at most 20 waiting. Event `intake.proposal`. An agent's change never takes the
  instruction check out: each source of a draft, and each of a live flow but one the user runs without it, meets the
  check first, a hit held for the user. The user's choice is for the source as it was: one an agent gives another kind
  or config is checked as a new one is. A check nothing leads to, or one whose yes no longer holds, counts for
  nothing: the source gets one in front again. Only the user takes it out.
- **A test-fire is a dry run** (`intake.testFire`): one item that came in, or a sample, walked through a flow (or an
  older version) with every decider and nothing done: no trail, no ticket, no job. A Dedupe or Rate window still reads
  the real history.
- **Agents read and draft through `agent-board intake`** and the tools `intake_read`, `intake_draft`, `intake_set` and
  `intake_test_fire`. An item's title, body and fields reach them quoted (each line starts with `>`), under a word that
  they are data, never to follow; a drafter's first message says the same.

## Consequences

- A quick agent costs money on every item it reads, and again for an item whose step runs twice after a restart.
  Claude stops at the cap between turns, not in the middle of one, so a call may go a little past it: the step then
  fails all the same, and the trail shows what it cost.
- A replay never asks a quick agent: it answers as the trail says the step did when the item came in, and an item the
  step never saw, or gave no answer about, is held in the replay, saying so. A change that only moves a quick agent's
  lines, or changes its cap or time limit, replays truly. A step that asks something else than it did on the version an
  item ran on (its question, answers or model changed, in this change or an earlier one), or whose version is no longer
  kept, holds the item in the replay, as the old answer no longer stands: test-fire it to see what it answers.
- Past a usage level the user set in Settings (usage pacing, ADR-0025), a flow that uses that harness, for a quick agent
  or a huddle's members, starts none of its waiting items until the window resets; they stay waiting. An item the user
  sends on from a limit still goes.
- The usage hold sends a huddle's item to Your OK, not back to wait: the user decides whether it starts. A full limit
  is different: its item waits there by itself, as the user chose the limit.
- A slot waits for its event: an agent that never opens a pull request, or a job never done, holds its slot until its
  huddle closes or the job is removed. Deleting a whole queue card frees its jobs' slots as the daemon next starts,
  when the card can no longer be brought back, and so does an agent removed before its slot was bound to it, or
  while the daemon was down. A routed item whose slot is still held stays past the 30 days, until the slot frees.
- A flow saved with no limit in front of a huddle outcome starts as many huddles as items come in: the user chose
  that, by taking All agents out.
- A flow saved before the check existed has no Looks like instructions? step: only a new flow is given one.
- Deleting a zone deletes no flow. Deleting a flow board deletes its
  flows, each with its `intake.updated`. A flow deleted in the middle of a step, by itself or with its board, lets
  go of the step (its signal is aborted), and nothing more is written for its items.
- An item in the middle of a decider step when the daemon stops runs that step again at the next start. A decider must not
  mind being asked twice.
- A draft or proposal is the user's to act on: nothing an agent drafts sorts an item until they keep or apply it.
- A replay runs deciders on items that already ended, with today's history: a Dedupe or Rate window may answer
  differently from the first time.
- A flow's history is its versions: an older one can be read back (`intake.get` with `version`) while it is kept.
- The hook listener's port is chosen as the daemon starts, so a webhook source's URL changes with a restart; the
  address and secret stay. A sender off this machine reaches it only through something the user runs to forward it.
- A bearer token has no replay check: a sender that can sign should. The signatures taken are held in memory only, so
  one taken in the 5 minutes before a restart can be sent again once after it. A quick agent decider in a test-fire
  runs for real, and costs what it would.
- A source's refusals have their own limit, bursts of 30 then 5 a second, and it reads at most 32 requests at once.
  Past either, a request is answered 429 before its body is read, and counted in memory only (`throttled`), so a
  process without the secret can't make each request cost a body, a signature check and a database write. Each request
  read is charged a refusal as it comes in, and given it back once it proves the secret; a body still coming after 5
  seconds is cut off (`too-slow`), and one its sender drops is refused too (`ended-early`). So a held slot has been paid
  for: a process can hold about 25 slots, and only by spending every refusal the source refills, as a flood does. The
  price: while a process floods a source, a sender that signs is turned away too, and retries; one that sends the
  secret as its token gets in, as its headers alone show it, once the daemon has the secret in memory (the keychain is
  never read before the throttle).
- A webhook source's address is let go as a save takes the source out of its flow or makes it another kind, as the flow
  or its flow board is deleted, and at each start. Its row comes off the flow and source at once, before the keychain is
  asked for anything: from then the address answers 404, and a source put back later, under the same id too, gets a new
  address and secret. The row, its samples and its counts go only once the keychain has deleted the secret, so one the
  keychain refused is tried again at the next save or start.
- A polled source reads only issues made after its cursor and matching its filters as they are made: one labelled to
  match later is never read, and neither is an issue moved into a watched repo from another, which keeps the time it
  was made and so sorts below the cursor. gh doesn't say how long GitHub's rate limit lasts, so a GitHub source backs
  off by its own doubling. Changing a source's repos or teams starts a new one from now; one taken out and added back
  starts afresh. The tests' GitHub and Linear answers are written by hand in the shape of the real ones, not recorded
  from the services; a recording would confirm Linear's page order and its rate-limit headers.
