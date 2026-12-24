---
status: accepted
---
# Boards: random ids, rows that know their board, connectors that don't, and mute per viewer

One canvas stops working once a user has several projects or clients going: their zones, agents and notes crowd one
board, and every alert from every one of them reaches the user. So there is a level above zones: the **board**. A user
has several, switches between them, and each holds its own zones, agents, shells and items. A board may later be shared
with other people, opened from another device, or sent as a link, so its id and its settings have to hold up beyond one
machine.

## Decision

- **A board's id is `brd_` and a ULID** (migration 0113), never `default`, a number or a name. Two
  installs never make the same id, so a link or a shared board naming one finds no other. The prefix says what the id
  is wherever it turns up (a log, a URL). The database's own row order is not exposed: boards are listed by `position`,
  which `boards.reorder` sets.
- **Each install has an id of its own** (`install`, `ins_` and a ULID), made once by the migration. It is the `owner`
  of the boards made there and the viewer whose mutes are kept, so the same shape works once boards are seen from
  elsewhere.
- **Zones, agents, shells and items carry `board_id`**; it is required on each, except on an item on a huddle chat's
  board, which is on its huddle's board and has none of its own (`on_board` in reads). A tile in a zone is on
  its zone's board. A new row's board is the one its call names, else its zone's, else the agent's it comes from, else
  the board last opened (`lastBoard` in `view_state`), else the first (`boardPlacer`). A board named that isn't there,
  or isn't the zone's, is refused. What an agent makes outside a zone (a note, a shape, a card, a zone) goes on the
  agent's board, not the one the user has open. A zone brought back after its board was deleted goes where a new zone
  would.
- **`board_id` is required by triggers, not by `NOT NULL`.** SQLite adds a `NOT NULL` column to a table that has rows
  only with a constant default, and any default would put a row whose writer forgot the board on some board without a
  word. The triggers refuse it instead, and refuse a tile whose board isn't its zone's. This makes 0113 not
  backward-safe: an older daemon writing rows with no board would fail. An older daemon opening the database refuses
  it before writing anything, as it does any newer schema.
- **Connectors and flow edges carry no board.** Each joins two ends that are already on a board, so a board of its own
  could only repeat theirs or disagree with them. What a board shows of them is the ones whose ends are both on it.
  `boards.moveItems` never leaves a connector or flow edge with its ends on two boards. By default it refuses such a
  move, and moves nothing. With `prune` it removes those lines in the same step, and `dryRun` says first which ones a
  move would remove, so the app can ask before it does. It looks only at the lines with an end in what it moves, so a
  line already spanning two boards elsewhere doesn't stop it. A move given `expect`, the crew and lines its dry run
  named, is refused (`changed`) if that is no longer so: the user agreed to what they were told, not to what was
  drawn or started since. A move to the board a row is on already is refused.
- **A new board is made by the move.** `newBoard`, a name in place of `to`, makes the board in the move's own step, so
  a dry run, a refusal or a cancelled confirmation leaves no empty board behind. The result names the board moved to.
- **A move can be put back.** `boards.moveItems` keeps, in the daemon's memory, each moved row's board, zone and
  place, and the rows of the lines it removed (a flow edge's history too), under an undo token it returns.
  `boards.undoMove` puts them back once: a row deleted since is skipped, a tile whose zone has gone goes loose, and a
  line whose end has gone, or that would join two boards again, stays removed. An undo never removes a line drawn since
  the move: while one would be left joining two boards, it is refused (`crossesBoards`), naming the line, changes
  nothing and stays good, so the user can remove the line and undo again. A removed line that would join two boards
  is never put back at all. Only the
  last 20 moves are kept, and none across a daemon restart: an undo is for the moment after a move, not a history.
  The CLI's and MCP's `move` print the undo, and take it back to put the move back.
- **What goes with a moved agent.** Its tabs, and its huddle's helpers, always: they live in it. With `crew`, its
  reviewers and the agents it started, and theirs, as far as that reaches, of those on a board the move leaves and not
  finished: running, paused, or stopped by a restart until resumed, as a resting reviewer is still its lead's; never the agent that started it, so a worker moved away leaves its edge to its orchestrator behind. A helper
  asked for without its huddle chat is refused, as a tab is, and one in a zone that moves without its chat stays with
  the chat. The count a move and its undo give is of what has a place of its own on the board: not tabs or helpers.
- **Where moved things land.** On the target board, never on top of what is there. A loose tile goes into the board's
  zone for its repo (the deepest folder zone holding where it works, else the repo's first zone), at its first free
  slot, if the zone has room; a full zone isn't grown over what is round it. Where an agent works is its worktree when
  that is in its repo (a folder of it), else the repo, as a worktree of its own is a copy of all of it; a shell works
  in its folder. The moved zones and the rest go together, keeping their places to each other, to the first free spot
  from where they were, clear of every zone and tile.
- **A session started outside the app is on no board of its own.** It has a place, and maybe a zone, but no
  `board_id`: its zone's board shows it, and a loose one shows on whichever board is open. A line to one never
  crosses boards, so it never stops a move.
- **A row changes board only through `boards.moveItems`.** It moves whole zones (with what is in them), agents with
  their tabs, shells and items. An ordinary move taking a tile into a zone on another board is refused, as is a tab
  on another board from its owner, and a tab asked for without its owner: it goes where its owner goes. A tile moved
  without its zone leaves the zone and keeps its place on the board, its position turned from the zone's to the
  board's. Taking an item onto a huddle chat's board, or off one, can change its board too; that is refused while a
  connector joins it.
- **Mute is per viewer** (`board_prefs(board_id, viewer, muted)`). Muting is about whose attention a board gets, not
  about the board, so two people sharing one board each mute it or not. No row is the default: unmuted. Pause is the
  board's own (`paused_at`), as it is about the work on it.
- **A board's pause marks each agent it reaches** (`agents.board_pause`: `pending` until it may be paused, at once
  between turns, or as a turn of its ends or is cut short, or its needs-you flag clears; then `rested`). Resume wakes
  only the `rested` ones, so an agent paused or resting before, or woken since (a wake clears its mark), is left as it
  is. One still stopping as Resume lands is woken once it has stopped, unless the board was paused again by then. One
  whose pause has yet to stop it, waiting for the list of running processes, is never paused: Resume calls it off. If
  the daemon stops in that wait, the next start brings the agent back `pending`, and pauses it then, unless it was
  woken first. The marks are the board's own: an agent moved to another board leaves its mark behind and stays as it
  is, neither woken by the move nor by either board's Resume. Its clocks skip each run that comes due as `board paused`
  and fire again from their next time once it resumes, with no catch-up; Run now still fires.
- **`boards.delete` refuses the only board, and a board with any agent or shell on it unless the call says what
  becomes of them**, running or not, so no worktree or session is lost by accident. `move: <board>` moves everything
  on it there (zones, loose tiles and items) with `boards.moveItems`, keeping no undo for the move and removing the
  connectors and edges from it to a third board, whose end would otherwise be left on a board that is gone. A helper
  on it whose huddle is on another board can't move without its huddle, so a move with one is refused, naming it,
  before anything moves. `close: true`
  closes its agents and shell tiles as a close does, keeping their worktrees, a huddle's lead before its helpers and a
  tile before its tabs. The app asks which every time a board has agents or shells, never "don't ask again". It then
  removes the board's zones and items as their own removals do, its prefs and its camera. If it was the board shown,
  it shows the board everything moved to, after a move, and otherwise the board used last (latest `lastOpenedAt`).
  A paused board's pause goes with it: closed agents take their marks with them, and moved ones leave theirs behind and
  stay as they are, as any move from it does.
  Something can land on the board while its zones and items are being removed, so it checks again, for anything at
  all, in the same transaction that deletes the board, and keeps the board if anything is there.
- **A plain delete can be put back.** With `undoable: true` (never with move or close, which change other rows) the
  board is hidden from `boards.list` for ten seconds (`BOARD_DELETE_UNDO_MS`) and removed when the time is up, or as
  the daemon stops. `boards.undoDelete` with its token shows it again, and the board it was shown on if it was. If
  an agent, a shell, a zone or an item lands on it meanwhile (a schedule or `new --zone` can still place one there),
  the removal checks before it removes anything, keeps the board whole and shows it again; the board shown stays as
  it is. The hidden boards are held only in the daemon's memory, so a daemon that crashes in those ten seconds, rather
  than stopping, comes back with the board still there: nothing is lost, and the user deletes it again. Hiding leaves
  the board's row as it is, so a paused board put back is still paused.
- **Every zone, agent, shell and item event says its board** (`boardId`), removals included, so a client can keep only
  the board it shows without asking which board a row was on.
- **A new agent with no zone and no repo named starts in its board's default repo** (and folder), when the board has
  one. A zone's repo, or the call's, comes first.
- **The camera is kept per board** (`camera:<boardId>` in `view_state`). The migration copies the one camera there was
  to My board's key and leaves the old key for the app until it reads the new one.

## Considered

- **A `board_id` column with `NOT NULL DEFAULT` My board.** Simplest to add, but every writer that forgets the board
  would land on My board, and no test would notice. Refused.
- **Boards as zones of a special kind.** It saves a table, but zones already nest rules, lanes and trackers, and a
  board holds zones. Refused.
- **A board on connectors.** It would have to be kept in step with both ends on every move, and could only ever be
  wrong. Refused.
- **Mute on the board row.** Fine for one person, wrong as soon as two see the same board. Refused.

## Consequences

- Methods `boards.list`, `create`, `update` (renaming is `{ id, name }`), `reorder`, `setMuted`, `setPaused`, `open`,
  `delete`, `undoDelete`, `moveItems` and `undoMove`; event `boards.changed`, with the whole list. Errors: the only
  board (`lastBoard`), a board still holding agents or shells (`notEmpty`), a move across boards without `prune`
  (`crossesBoards`), a move that would take or remove other than its `expect` (`changed`).
- Every insert into zones, agents, shells and board items names a board; a test's raw insert does too.
- Rolling back to an older build after 0113 means restoring the backup taken before it.
- A later migration that rebuilds zones, agents, shells or board_items must make the board triggers again, as a
  rebuild drops them. A test holds them on the latest schema.
- Paired devices with the read role may call `boards.list`, as they may `zone.list`.
