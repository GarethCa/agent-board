---
status: accepted
---
# The Captain: one agent the user asks for work, which routes it to a zone's orchestrator and keeps an eye on things

Leading a busy board by hand means one long-lived agent session that starts agents and reviewers, watches them and reports. Everything it needs exists (ADR-0011's orchestrator commands, ADR-0012's edges, ADR-0016's flags), but the user has to create that session, tell it its job and find it again after every pan. The **Captain** makes that one session a part of the app: one place to say what you want ("fix the flaky merge-gate test in agent-board"), which hands the work to the right zone's orchestrator and tells you what needs you. The decisions are what it is, where it lives, what it may do, how it talks to orchestrators, and how it reports.

## What it is

The user named it the Captain; it was first called the master. Only what the user and agents read says Captain (tile name and badge, button, panel, help, brief, docs). Inside, the old name stays: the `master` column and `Agent.master` field, the `master.start` method, the `move.master` key and the `--master` colour tokens, so nothing needed a migration. A tile still named "Board master" from before is renamed "Captain" when the daemon starts; a name the user chose stays. No CLI command or MCP tool ever carried the name, so there is no alias to keep.

- **An agent, not a new kind of thing.** The Captain is an ordinary agent session, marked as the Captain (`Agent.master`, `agents.master`, migration 0060, at most one row set), started only by the user. Everything ADR-0010 and ADR-0011 say of an agent and an orchestrator holds for it: its board token, the guard, the checks on whom it acts on, the text allowlist, the activity log, its permission prompts going to the user. It expands, pops out, shows its chat, restarts and is deleted as any agent is.
- **One per board.** `master.start` returns the board's Captain when there is one, live or ended, and starts one only when there is none. Deleting its tile deletes it; the next start makes a new one. A second is never made, so "the Captain" always names one session.
- **Only the user starts it.** `master.start` is the app's: a board token's connection is refused it, as every method outside `BOARD_CALLER_METHODS` (the guard stays default-deny), so no agent makes a Captain or makes itself one. The app calls it only from the user's click (the panel's **Start the Captain**, below), never by itself.
- **No repo of its own.** It works in a folder the daemon makes for it, `master` in the daemon's data folder: not a git repo, with no worktree and no branch (`ownsWorktree` false, as an Ask Claude agent's folder). So it never opens a pull request or merges (ADR-0011's no-branch rule), and deleting it leaves the folder. It reads repos through `agent-board read` and the agents it starts, which work in worktrees of their own.
- **Claude, Opus by default.** The panel's start takes the harness and model like New agent, defaulting to Claude and `opus`: routing and summarising need judgement more than speed. Codex works too: nothing here is Claude's.
- **Not a role.** Its mark is the column, not a role name: `agent-board new --role master` makes an agent with a custom role of that name and no more, so nothing but `master.start` makes the Captain, and its role chip stays free.
- **Its brief is its first message.** It starts with the Captain's prompt (`MASTER_PROMPT`) and no role template, so that prompt is exactly its first message: what it is for, the commands it routes with, and the rules below. Then it waits for the user. Its tile sits loose on the board, outside every zone, left of the zones' top-left corner where nothing is.

## Where it lives in the app

- **On the board: a tile like any agent's**, outside every zone, with a teal **CAPTAIN** badge and a teal outline (`--master`), and dashed teal **tethers** to each orchestrator it watches (below): off by default, and shown with the board's other tethers by View › Show Tethers. Its digest is an agent note beside it (below).
- **From anywhere: a docked panel** at the board window's right edge, opened by ⌘⇧M or the **Captain** button: what it watches, what needs you, and its chat. Its layout is in [the Captain's panel](../reference/captain-panel.md).
- **The panel pushes the board aside rather than covering it**, as if the window were narrower, so no tile moves and the view keeps its place and zoom. It covers the board only in a window too narrow to share.
- **One session, two views.** The panel and the tile are views of the same agent. Closing the panel stops nothing; Esc, or ⌘⇧M, closes it when the focus is in it. With no Captain yet, the panel says what the Captain does and offers **Start the Captain**; with an ended one, **Restart** (it carries on its conversation, as a tile's Restart does).

## What it may do, and what it never does

- **What every agent may, and no more.** It starts, messages, waits for, reads, interrupts, restarts and closes agents anywhere, joins them with edges and lays out the board, all through ADR-0011's methods and their checks, as any agent may. Like every agent it acts on the ones the user started by hand too: it `send`s a zone's orchestrator the user started the request as any other, and removes a tile it didn't start only by asking the user.
- **Never for the user.** It never answers or decides a permission prompt, answers a question or plan held for the user, types into a session, or changes a setting: none of those methods is open to a board token. It merges nothing itself (it has no branch), and removes only agents it started, after their unsaved-work check. An agent it starts asks the user for its permissions, as every agent does.
- **Its leads' questions and plans are the user's, never its own to settle.** ADR-0016 sends a crew member's questions and plans to its orchestrator as flags, so a Captain that "settled" them would approve, by a message, a plan the user would have reviewed had they started that lead themselves. So the Captain is the one orchestrator they never go to: an agent the Captain started asks and presents plans as a top-level agent does (`board.ask` and `board.presentPlan` hold them for the user, in Needs you), and while one waits on the user, `send` refuses it, as it does any agent waiting on the user. A flag from its crew that asks for a decision goes to the user too, with `needs-you --via`; the Captain answers only what is about routing or status.
- **No more than the harness.** The app never sends the Captain anything of its own, and nothing in the app wakes it. Between turns it hears only the user, its crew's flags, typed at its prompt as ADR-0016 types them for any orchestrator, and the messages other agents sent it mid-turn, which the daemon keeps until that turn ends (ADR-0011's `send`), never a message of the app's own; it watches with `agent-board watch` only inside a turn the user started. Its brief tells it to act on what the user asks: route the request, report, and steer an orchestrator only for that request. Nothing in the app starts, restarts, nudges or approves anything on the Captain's behalf, or on the user's.
- **Its orchestrators work in worktrees.** An orchestrator the Captain starts is started by an orchestrator, so it gets a worktree of its own (ADR-0011: only the user's own start gives a main checkout). It may start, message and close agents as any agent may, in any zone.
- **It is the top of its crew.** An orchestrator it starts is in its crew, and so are that orchestrator's agents, and theirs: a crew goes any depth, so a lead, its implementers and their reviewers fit, and so would a lead's own leads.

## How it and the orchestrators talk

- **Through what exists: `send`, `read`, `wait`/`watch`, status lines and flags.** No new channel. To route a request it finds the zone (from the repo, issue or wording, or by asking the user) with `agent-board tree`, then `send`s the request to that zone's orchestrator, or, with none, starts one there with `agent-board new --zone <zone> --role orchestrator <request>`. It does not do the zone's work itself. Back the other way, **any agent may `send` the Captain a message**, as it may any agent: a zone's lead reports when its work is done, overnight too. The Captain is reached as any agent the user started (ADR-0011): read, waited on, messaged; removing it asks the user. The message passes every check a `send` makes (the text allowlist, never while it waits on the user or needs permission). Sent mid-turn, it waits for the Captain's turn to end, as any message to an orchestrator does. Each such message ends with a line naming its sender (`[agent-board] From <name> (agent:…).`), so the Captain knows whose report it is.
- **Reporting up is a flag.** An orchestrator the Captain started has it as `spawnedBy`, so its flags go to the Captain (ADR-0016), which settles what is about routing or status and passes the rest on with `needs-you --via`; its questions and plans go to the user (above). An orchestrator the user started still reports to the user; the Captain watches it with `agent-board watch <ref>` and reads its status line and handover.
- **Considered: a parent/child channel with structured status.** Rejected for now: crew events, status lines and flags already carry state, needs and hand-overs, checked and logged. A second channel would be a second set of rules to keep in step.

## Which orchestrators it watches

- **Watched** are the live agents with the orchestrator role, and every agent the Captain started that orchestrates, in any zone: the zones' leads. The panel's Watching list and the tile's tethers show them, a zone with none as "no orchestrator". It is the app's reading of the board, not a list the Captain keeps: the Captain may watch more or fewer with `watch`.

## How it reports to the user

- **One list.** What needs the user is the Needs-you list (ADR-0016), whoever raised it; the Captain adds no second queue. The panel's For you section is that list's rows, each opening what it names, as the inbox's do; a permission row also answers in place (Allow and Deny, with the countdown), the user's decision either way.
- **Its digest is an agent note beside its tile**, which it keeps up to date with `agent-board note add|edit` (ADR-0011): its one-line read on each thing that needs the user and on each zone. The panel shows the latest digest note under For you, with when it last wrote it. When it needs the user itself, it flags, like any top-level agent.

## Restarts and long runs

- **A session like any.** It survives the app quitting (the daemon keeps it); a daemon restart stops it, as it stops every session (`stopped-by-restart`), and the panel or its tile restarts it, carrying on its conversation. Nothing restarts it by itself.
- **It runs for days on the harness's own compaction.** Its digest note and `agent-board tree` hold what it needs to pick up after one; a fresh restart (the tile's, or `restart --fresh` from the user's side) clears its conversation when it is too long.

## Considered options

- **A router built into the daemon, with no agent.** Rejected: routing by wording, reading hand-overs and summarising need a model, and an agent already has the board's commands and checks.
- **A command bar, with the digest in the Needs-you popover.** Rejected by the user: no running conversation to follow up in, and what the Captain watches shows nowhere.
- **Only the docked panel, or only the tile.** The user picked both: the tile fits the board's model and its tethers show what it watches at a glance; the panel reaches the Captain after a pan, from anywhere.
- **The Captain in a zone, or in the main checkout of a repo.** Rejected: it is for the whole board, and a checkout would give it a branch and work it shouldn't do.
- **More than one Captain.** Rejected: "ask the Captain" must name one session.
