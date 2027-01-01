---
status: accepted
---
# Whiteboards: a sheet agents and the user draw on together, kept as items and a history of changes

Agents explain their work in text, and the board's own shapes and notes are spread among tiles. A whiteboard is a place
to draw one thing: a flow, a sequence, a design, with notes, code and pictures beside it. Agents and the user write on
the same one, often at once. So it has to say who drew what, and one writer must never lose another's work.

A whiteboard is a tab in a huddle, an object on the board, or both. It is not a board: it isn't in the boards list, and
holds no agents, shells or zones.

## Decision

### What is stored

- **A whiteboard has tables of its own.** `whiteboards` holds its title, its huddle (the huddle's chat, or none) and
  who made it. `whiteboard_items` holds what is on it, `whiteboard_changes` its history, and `whiteboard_edits` what
  each change did to each item. The daemon owns them all.
- **Its items are the board's items where the board has them.** A shape, a sticky note, text and an image have the same
  `data` as on the board, checked by the same function (`checkedData`), so there is one model of a shape. A
  connector's look is checked by the code the board's connectors use. New shapes and diagrams are sized, laid out and
  read from Mermaid by `diagram.ts` and `mermaid.ts`.
- **Seven kinds are the whiteboard's own**: a connector (which is an item here, so one history covers everything), a
  pen stroke, a section, an agent chip, and Mermaid, Markdown and code blocks.
  - A connector joins two items of its whiteboard. Removing an item removes its connectors in the same change.
  - A section is a titled frame. An item is in the smallest section that holds its centre, worked out and never stored.
    Sections go in the order they were made, which is the order they are stepped and presented in.
    Those made in one change go furthest back first, which is the order it made them in unless it gave them a `z`.
  - An agent chip names an agent by its session. It keeps the name once the agent has gone.
  - An item may have a `parent`. Shapes made from a Mermaid block have the block as theirs, and the block keeps its
    source, so it can be turned back. While a Mermaid block has such shapes, the app draws them in its place and hides
    it, with any line to it. Only shapes do this: a note or a line with that `parent` hides nothing. That is worked out from the `parent`s and never stored, so shapes an agent makes from a
    block act the same.
    - Turning a block into shapes uses the reader the board pastes Mermaid with (`mermaid.ts`), not Mermaid itself. It
      reads flowcharts and class diagrams. Any other kind stays a block, and the app says so.
    - What is typed in the block is saved first, and no shapes are made if that is refused. The daemon refuses shapes made
      from a block when someone else changed its source, made shapes from it or put it back, after the writer last read it.
    - Turning it back removes the shapes and the lines on them, after a warning, and draws the block where they were.
      Edits to the shapes are never written back to the source. A shape someone else added or changed unread stays, and so
      the block stays hidden: the app says who did it and how to remove it. Undoing the conversion says the same.
    - Deleting the last of the shapes leaves the block, which is drawn again. The app picks it and says so, and only a
      delete of its own takes the source.
    - While the user types in a block that an agent turns into shapes, their window draws the block until they are done.
- **The object on the board is a board item of kind `whiteboard`** whose data is only the whiteboard's id, 640×400 to
  start, and nothing else. A whiteboard has at most one, so it can't be copied. It goes on a board, never on a huddle's own small board, where the tab is its
  place.

### Where a new one goes

- **An agent's new whiteboard is a tab in its own huddle**: its own for a huddle's chat, and its chat's for a helper,
  wherever the helper's tile is. It goes on the board too only if the agent asks.
- **An agent with no huddle has no tab to put it in, so its whiteboard goes on the board, beside its tile**, and the
  reply says so. One kept nowhere would be one the user never sees.
- **Any agent may read, write and place any whiteboard by its ref** (`whiteboard:<id>`, or the ref of its object on
  the board), as agents may act on one another (ADR 0011).
- **When a huddle goes, its whiteboards stay, and one with anything on it is never dropped.** One on the board stays
  there. One that was only a tab is put on the board where the huddle's tile was, and only an empty one is left with no
  place. The app asks the user first, in the question before Close huddle… or a delete: put it on the board, as it does
  unless told, or delete it, which leaves it in no place. That happens only as the agent goes, so a delete that is
  refused or cut short takes nothing. With no answer, as when an agent closes the huddle, it goes on the board. When the huddle closes because its board is being deleted, its whiteboard goes on the board used last
  instead. One whose object was on the deleted board already goes off the board with it, as any object does, and is kept
  as below.
- **One with no place left is kept 30 days**, then deleted as the daemon next starts. It has no place once its object is
  deleted from the board and it is no huddle's tab. Deleting the object takes the whiteboard off the board, and nothing
  off the whiteboard. For those 30 days:
  - it is listed, as in no place, with the day it goes, and is read, written and undone by its ref as any other is
    (`agent-board whiteboard read <ref>`);
  - `agent-board whiteboard place <ref> tab|board|both` brings it back, whole and with its history. Having a place stops
    the clock, and losing it again starts a new 30 days.
- **One that nothing was ever written on, and that is in no place, may go sooner**: it makes room for a new one once there
  are as many whiteboards as there may be. Nothing else does, so nothing anyone wrote is lost to the limit.

### Who wrote what

- **Every item has who made it and who last changed it**, and every change has who made it and when: the user, or an
  agent as it was then (session, name, harness and role, as an agent note has). The daemon fills this in from the
  connection. No caller can give it.

### Changes, and two writers at once

- **A write is one change: a list of adds, edits and removes applied whole or not at all.** The daemon applies changes
  one at a time, each numbered, and broadcasts each, so the app draws an agent's change as it lands.
- **An edit names only the fields it changes.** One writer moving a shape while another rewrites its text both get
  what they wrote.
- **An edit or a remove says the last change its writer had read (`seen`).** Every read gives that number. An add needs
  none, since adds never clash. A reply lists what others changed since `seen`, so its new number hides nothing.
- **The same field changed by someone else since `seen`**: an edit of a text, a source or other data is refused,
  naming who changed it, and the writer reads again. A move or resize is applied, the latest winning.
- **An edit against a remove: the item is kept, and marked**, whichever came first.
  - An edit of an item removed since `seen` puts it back, with its connectors whose ends are still there, and edits it.
  - A remove of an item someone else edited since `seen` leaves it.
  - The mark says who removed it, or tried to, and when. The next change to the item by anyone who has seen the mark
    clears it.

### History and undo

- **Every change is in the history**, a new title too. Each edit keeps the fields it changed, before and after.
- **Any change can be undone, not only the last.** An undo is a change of its own, in the history under whoever asked,
  so undoing an undo does the change again. It undoes what it can without touching anyone's later work:
  - an edited field goes back only if what the change gave it still stands: no one has changed it since, not even to the
    same value. A colour and its theme colour say one thing, so they go back together or not at all;
  - a removed item comes back as it was. But shapes made from a Mermaid block stay away, and the block as it is, when
    someone else has changed its source or made shapes from it since and that still stands: they would hide it. Where
    other shapes made from it have hidden it all along, they do come back;
  - an added item goes, with the connectors on it, unless it was changed since, someone else's connector is on it, someone
    else's change to one of those connectors still stands, or someone else has since made it the block an item came from.
  What it left alone is in the reply, with who changed it since or why it can't go back. An undo that could do nothing is
  refused.
- **What an undo gives back is checked as a write is**: the size limits, the images, and that a connector joins two
  different items that are there. Fields that fail stay as they are, and the rest of the change still goes back.
- **An item outlives the block it was made from**, and keeps its `parent`. An undo brings such an item back as it was, but
  never gives an item a `parent` that has gone, as no write could.
- **What stands is worked out field by field, from the edits themselves.** An undo's own edits are the record of what it
  took back, so there is no second one to keep in step. An undo hands back to whoever had them before
  only the fields it took back. What it left alone is still the work of the change it undid, which counts as undone only
  when nothing of it is left, and can otherwise be undone again for the rest. After each undo, that is worked out again
  for every change joined to it by undos, or by an item it put back.
- **The history offers an undo only where one would do something.** It tries each change it lists on a draft that is
  never kept, with the same rules and limits. So a change that others have written over since is not offered, until
  what they wrote is undone.
- **The history names what each change touched**, up to a limit, so a sheet can say "added Daemon and Store" and outline
  them. A change that has lost what it held names nothing, and still counts what it did.
- **A sheet undoes only a change that was picked in its history.** With none picked it shows the latest, which may be
  another by the time a button is pressed.
- **History is bounded, and says so.** Past 32 MB, the oldest changes lose what they held and can no longer be undone.
  Who made them and when stays.
- **Its pictures are bounded too.** The image files on a whiteboard and in its history come to at most 100 MB, each
  counted once. To make room for a new one, the oldest changes let go of their pictures, and of nothing else: an undo
  past that point brings back the rest, and says the picture is gone. No more go than the new one needs. Only when the
  images on the whiteboard are too much by themselves is the change refused, naming the biggest to remove.
- **Whoever's change made the history let go of something is told** in the reply: which changes can no longer be undone,
  or which lost their pictures.

### What agents write is untrusted

- **Source is stored, never anything rendered from it.** Mermaid, Markdown and code are kept as text. No HTML and no
  SVG is stored, and an SVG image is refused, as on the board. Whatever draws a block treats its source as hostile.
- **Mermaid source is drawn away from the app, and shown as a picture.** Mermaid runs script on what an agent wrote, so
  it runs in a hidden page of its own: a sandboxed process, no preload, a session kept in memory that refuses every
  request but for the page's own scripts and is held as a plan's is (ADR-0014), and a content security policy
  with nothing remote in it. The app's own policy is unchanged.
  - Mermaid is in strict mode with HTML labels off. A diagram's front matter and init blocks can't change that, nor its
    limits. The answer is then cleaned: only elements and attributes on a list stay, with no script, link or anything
    that loads, and one drawn with HTML in it is refused.
  - Main doesn't take the page's word for it. It reads the answer with an XML parser, refuses one with anything not on
    the same list (or that the parser so much as warns about), and keeps what it writes from what it read, never the
    text the page sent: two parsers can read the same text differently. It also refuses a picture over its limits on
    size, counting each part again for every link that draws it, and one with a link to a part that has links of its
    own. Mermaid draws none of those.
  - The board gets the address of an SVG that main holds in memory, and shows it in an `<img>`, where nothing in an SVG
    runs or loads. An export can take the same SVG.
- **A drawing has a real time limit.** One Mermaid never finishes would hold any timer on its own thread, so main keeps
  the time and ends the page's process.
  - Each drawing gets 5 seconds, one at a time in the order asked. One stopped at 5 seconds says so on its block, and is
    tried again only when its source changes or someone presses Try again there: once, behind what waits. A block that has waited over a second says it is waiting to be drawn.
  - A block has at most one drawing waiting: a newer one replaces it, and a block that goes away takes its own back.
  - A page that dies, or never opens, is replaced and the drawing tried once more. One that dies with nothing to draw is
    let go at once.
  - A source over 50,000 characters, or a diagram of more than 500 lines, isn't drawn.
- **Mermaid is loaded only when a block is drawn**, never as the app starts, and its page is closed after a minute with
  nothing to draw.
- **Everything has a limit**, checked by the daemon before any of a change is applied:

  | What | Most |
  |---|---|
  | One item's data, a block's source included | 64 KB (as a board item's) |
  | Items on a whiteboard, connectors included | 2,000 |
  | All items' data on a whiteboard | 8 MB |
  | Adds, edits and removes in one change | 1,000 |
  | Points in a pen stroke | 2,000 |
  | An image an agent adds | 10 MB |
  | The image files on a whiteboard and in its history, each counted once | 100 MB |
  | Whiteboards | 1,000 |

- **A card draws only as much as can't hold up the window**, as Markdown and syntax colours are worked out in it and a
  source can be written to be slow. Over 8,000 characters, with over 1,500 that may be markup, or with lists and
  quotes 15 deep on one line, Markdown is shown as it is written. Code over 16,000 characters (8,000 for HTML and XML,
  4,000 for a shell session), with a line over 500, or HTML with over 10 scripts and styles, has no colours; that goes for code in a message too. On a
  card, colours more than 12 deep in one another are drawn as the twelfth. Each card then takes about 0.1 s at its slowest. A whiteboard of many such cards is not bounded further.
- **What the daemon refuses to save is kept**, with the message that says so, until the user saves it after all or closes
  the message: Use mine when someone else changed the same, Try again for anything else.
  What was drawn on something new before it was refused is kept with it, and saved with it. Use mine saves only over the
  changes of those its message names, and the message names everyone it would save over. Anyone else's in the way is told
  of next, with an offer of its own.
- **Places and sizes are finite and within the board's own extent.** Text holds no control characters but tabs and line
  breaks.
- **An image's file is read only by the `agent-board whiteboard change` command**, in the agent's own shell, which sends
  its bytes. The daemon never opens a path an agent names, so a sandboxed agent can't have it read a file for it. The
  MCP tools run in the daemon over HTTP, so they take no path, and name the command. A code block's file path is a
  label, never opened.
- **Read back as text, a whiteboard is marked as others' writing.** Each item has its ref and its author on the line
  before its text, and the text is indented, so it can't pass for a line of the tool's own. A long one is cut, with how
  to read the rest.

### The tools

- An agent makes, lists, reads, writes, places and undoes through the `board.*` methods, each with an `agent-board
  whiteboard …` command. The MCP tools are `whiteboard_new`, `whiteboard_read` and `whiteboard_update`, as a queue has
  three, to keep the tool list short. The app has `whiteboard.*` methods over the same code.

## Consequences

- The image sweep counts the images on whiteboards and in their histories as in use. An older daemon's sweep doesn't
  know them and would delete them, so the migration is not backward-safe, though it only adds tables.
- The app must know the new board item kind; one that doesn't shows the object as a plain card. The app draws it as a
  frame with a live picture of the sheet, which opens in a pop-up with the same sheet as the tab. The picture is drawn
  only while the frame is on the screen and close enough to make out, so many on a board cost little, and it says who
  drew what only with View › Show › Whiteboard Marks on. A blank one offers ways to start it, on the frame and on the sheet: a
  Mermaid or Markdown card, or a message to an agent already running on that board, sent as the user's own words.

## Considered and rejected

- **Whiteboard items as rows of `board_items`.** Every query, layout, sweep and zone rule that reads the board would
  have to leave them out, and one that forgot would put a drawing's shapes among the tiles. Those rows also have no
  author, no history and no version.
- **Keeping the whole whiteboard as one document, saved whole.** Two writers would overwrite each other, which is the
  one thing it must not do.
- **A merging data type (a CRDT).** It solves writers who are apart for a while. Here one daemon applies every change in
  order, so numbered changes and field edits are enough.
- **Undo as a stack for the whole whiteboard.** Going back past someone else's change would lose it.
- **Mermaid in the window itself, or in a frame of it.** In the window a diagram that never finishes freezes the board,
  and what it drew is markup in the app's own page. A sandboxed frame may share the window's process, and so its thread.
- **Last writer wins for text.** An agent rewriting a note would drop what the user typed while it was thinking.
