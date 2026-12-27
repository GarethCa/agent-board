---
status: accepted
---
# Huddles: the ticket tile is renamed, and an issue is an optional field of it

The **ticket tile** was named for the work it was first built for: one Linear or GitHub issue, one agent, and a small
board for the helpers it starts. What the user likes in it is the tile's UI and its mini board, not the ticket. It is
the default way a piece of work shows on the board, whether or not an issue is behind it, and a tile called a ticket
that has no ticket is a poor name. The word also borrows from elsewhere in the tech industry, where a ticket means an
issue in a tracker. So the object gets a name of its own: a **huddle**. The user chose it (2 December 2026).

This supersedes the "ticket tile" wording of the decision in ADR 0011 (its "Ticket tiles" section, now [Huddles](../reference/crews.md#huddles)).
Nothing else in that decision changes: a huddle's chat, helpers, board and watches work as they did.

## Decision

- **The object is a huddle.** An agent doing a piece of work, its chat (`huddleChat`), and its helpers, with a small
  board inside for the helpers it starts. An issue link (Linear or GitHub) is an optional field of it. One with none
  is named by its `--name`, else what it is for, else its prompt. CONTEXT.md has the entry (**Huddle**, **Huddle
  board**, **Huddle watch**).
- **One word everywhere, with no aliases.** The words in the app (New ▸ Huddle, Huddles open as, the Huddle prefab,
  Inside a huddle), the code (`agents.huddle_chat`, `agents.huddle`, `board_items.huddle`, `Agent.huddlePlace`,
  `huddle-watches.ts`), the RPC methods (`huddle.setWatches`, `huddle.readWatches`, `huddle.setChat`,
  `orchestrator.arrangeHuddle`, `agent.placeOnHuddle`), the CLI and MCP (`move --to huddle`, `arrange huddle`,
  `--prefab huddle`, the tool `huddle_watches`), the protocol and the e2e specs all say huddle. The old names are not
  kept as aliases: a client or script naming a ticket tile is refused, as it would name any word the daemon doesn't
  know. `agent-board watches` and `--chat implementer|lead` are unchanged.
- **Stored data is migrated, not read twice.** Migration 0117 renames the columns (`agents.ticket`, `ticket_chat`,
  `ticket_lead`, `ticket_x`, `ticket_y`, `board_items.ticket`, `intake_items.ticket_started_at`) and their indexes,
  and rewrites the view state keys and the intake outcome `ticket` in stored items, saved flow graphs and proposed
  changes. It is not backward-safe: an older daemon opening the database refuses it before writing anything, as it does
  any newer schema.
  The app has no fallback that reads an old key.
- **A `.crew.json` file with a huddle is version 3.** It writes `onBoard: "huddle"` and `huddleChat`. A prefab with no
  huddle is still written as version 2, since nothing in it changed, so an app one release behind can import it.
  Versions 1 and 2 are still read, with `"ticket"` and `ticketChat` read as `"huddle"` and `huddleChat`, so files on
  disk and saved library rows keep working. That is a file format's own version rule, not an API alias. An older app
  refuses version 3 as a file from a newer version.
- **What stays "ticket" is an issue.** A Linear or GitHub issue (`issueId`), the ticket in a branch name, the
  prefab's ticket input (an issue fed to a crew), and the stage boards, Spine and lanes that group "by ticket". The
  built-in prefab's icon id stays `ticket`, since it names a glyph.
- **The + sheet says Plain agent, and opens on Huddle.** Its kinds read Huddle, Plain agent and Crew. "Solo agent" was
  misread as one agent, not a crew, when it means an agent with no board of its own. The CLI's `--solo` is unchanged.
  The sheet always opens on Huddle, or on Crew if Crew was the last start; a Plain agent is never remembered, so one
  start of it does not make it the next default.
- **The built-in prefab is Plain agent too.** The prefab once called Solo agent is renamed to match the sheet. A
  migration rewrites what named it: each saved flow version and proposal's outcome prefab, and each crew's prefab and
  its file's text, matching names as the library does (in any case, trimmed). A prefab the user saved as Plain agent
  would hide behind the built-in, so it takes the first free name of Plain agent (saved), Plain agent (saved 2) and on,
  and what named it follows. As above, the old name is not kept as an alias.
- **The menus don't list the built-ins of one agent.** The ▾ beside a zone's + Agent opens on New agent, whose card
  starts both already: Plain agent by its kind, and Just the chat as a Huddle in the implementer role. Both prefabs stay
  in the Crew library, the CLI and the tools, and a prefab of one agent the user saved is still listed.

## Considered and rejected

- **Keeping "ticket tile" and describing the issue as optional.** The word would still mislead for the common case, and
  it would still clash with the tracker's meaning.
- **Aliases for the old CLI, MCP and RPC names.** Every caller is in this repo or is an agent given its tools by the
  daemon, so a rename reaches all of them at once, and an alias would keep the old word alive.
- **Reading the old view state keys and outcome values in the app.** The migration rewrites them, so a second path
  would never run.
