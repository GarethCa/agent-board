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
  `boards.moveItems` refuses, and moves nothing, a move that would leave a connector or flow edge with its ends on
  two boards: the user moves both ends together, or deletes the line first. It looks only at the lines with an end in
  what it moves, so a line already spanning two boards elsewhere doesn't stop it.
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
- **`boards.delete` refuses the only board, and a board with any agent or shell on it**, running or not, so no
  worktree or session is lost with it: the user moves or deletes them first. It removes the board's zones and items
  as their own removals do, its prefs and its camera, and opens the first board next if it was the one last opened.
  Something can land on the board while its zones and items are being removed, so it checks again, for anything at
  all, in the same transaction that deletes the board, and keeps the board if anything is there.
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
  `delete` and `moveItems`; event `boards.changed`, with the whole list. Errors: the only board (`lastBoard`), a board
  still holding agents or shells (`notEmpty`), a move across boards (`crossesBoards`).
- Every insert into zones, agents, shells and board items names a board; a test's raw insert does too.
- Rolling back to an older build after 0113 means restoring the backup taken before it.
- A later migration that rebuilds zones, agents, shells or board_items must make the board triggers again, as a
  rebuild drops them. A test holds them on the latest schema.
- Paired devices with the read role may call `boards.list`, as they may `zone.list`.
