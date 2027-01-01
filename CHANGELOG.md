# Changelog

## v0.18.0 (2027-01-01)

- Close three gaps in how jobs leave a queue
- Say why the Electron fuses stay as they are
- A queue job's message puts the job first, and a ! job the user added runs once
- Refuse a flow that looks like it holds a secret
- Put agents' names in quotation marks in the board's messages
- Linking an issue doesn't say an old command was typed by the user
- Keep sessions while off screen by default, at most 8 terminals a window
- Quote other people's words between the board's own marks, and say whose a queue job is
- A tile an agent moves is no longer marked as put down by hand
- Keep a security review while its pull request is open
- Keep whiteboard exports off files the setup names, and find a repo made later above a linked start folder
- Count what a drawn picture's links draw
- A tile's name never gives way to the line under it
- A tile shows whole lines of text only
- Words copied from a whiteboard's PDF keep all their letters
- Remake the 46 baselines with the old logo's pixels, and keep a stray pictures folder out of the gates
- The board waits longer after each try that fails, up to 30 seconds
- Have lint leave out what git does
- Say in the ADR which two writes of a crew's merge a swapped link can still lead outside, and why they stay
- Check an agent's folder by where it really is
- List every visual baseline that differs from a fresh run by any amount
- An agent's messages are typed in the order they were sent
- Know the folder of an agent resumed through a link
- The undo hint gives a whiteboard's ref, and save dialogs ask before replacing a file
- In a menu, Enter right after a letter picks the row the letter goes to
- Keep whiteboard exports out of config folders
- Keep a new tile clear of a folded agent's whole tile
- Waking an agent with a message tries to wake it once
- Agents export a whiteboard
- Keep the picked theme and dock after Restart daemon
- Update ws, js-yaml and tar to the versions with their security fixes
- The board as the desktop draws it, as a page for the app
- The board's layout steps and what its cards read are in modules of their own
- Check config links in Claude Code's worktrees folder too as an agent starts
- Draw a closed agent that never got a place, in a free spot
- Fix what fails in main's full check after the merges of 31 December
- A menu's Enter or Space picks the row the arrow key just moved to
- A message that wakes an agent is not lost to Claude's resume menu
- The rest of a window's tabs follow the app's light or dark theme
- The Review and pull request tabs follow the app's light or dark theme
- Fade the board's controls while a window is open over it
- Let a new agent's tile say what a click will do, and place it by keyboard
- Start no agent whose project config links to where other agents work
- Export a whiteboard as a PNG, SVG or PDF, or as its Mermaid and Markdown source
- Name a commit or a ref in the commands written for an agent, and quote a branch in a flag
- Move the board to the agent picked in ⌘K whatever opens, and drop its Windows group
- A clock pauses its agent once the running processes can be read again
- Drag a whiteboard's tab onto the board, and its frame onto a huddle
- Documents follow the app's light or dark theme, with a button to hide their contents
- Let an agent start a reviewer of a branch that changes the files behind a project config link
- Know that Codex puts a queued line back for every No that ends its turn
- A message with an image sent while Claude works shows in the chat
- Match a sent picture by where Claude says it came from, not by its message's words alone
- Wait for what a busy machine starts or ends late, in two tests
- Let Enter in ⌘K stay on the side you are on, and Shift+Enter go to the other

## v0.17.0 (2026-12-31)

- Draw a robot's new look in the same frame as it starts to come up
- Give one age for usage read a moment apart
- Tell a cut-off Codex prompt from a numbered message, and keep a draft a prompt covers
- Paste messages to Codex, and look at its screen before every Enter
- Stay out of a repo put inside a worktree just before its clean-up
- Keep a command picked in Chat in the message box, and say why, when it can't be typed yet
- Wait a moment before Done and Skip count on the next item of a queue
- Let Codex finish renewing its sign-in after it lists its skills
- Drop the speech bubble beside the "!", and show a paused robot's z's whole on the Shelf
- Lay the Rename pencil over the end of a window's name, so nothing beside it moves, and update minimatch
- Wait half a second before a plan's Approve, and what else decides something, can be pressed
- Make Softer body and Little lamp move as they change
- Offer Softer body and Little lamp in Settings, and call Bean & Block Classic
- Open a subagent's live output from its robot, and answer what it asks there

## v0.16.0 (2026-12-31)

- Keep the file that stays when a crew merge deletes its namesake, and write none inside another repo
- Stand an agent's subagents on its message box, with what each is doing over it
- Open an expanded tile wide enough to split side by side
- The most used skills come first, and commands only Terminal shows open there
- Codex agents and the New agent card list their skills
- Name the real folder when a save is refused, and say when it is gone
- Take Codex usage after the clock is set back, and keep an unanswered run's note past a late hook
- Give waits in tests of real processes 10 s, not 1 s
- Have the git guard know its own checkout's objects, wherever the checkout is
- Refuse a crew merge that brings names this disk takes for one
- Close an agent and the reviewer or helper it takes at the same moment
- Wait for a failed start's session to close before it is retried
- Name an agent's issue on a fresh start, and keep an issue's words out of a new clock
- Send the issue an agent has now when its failed start is retried
- Keep an agent's words right when its issue changes
- Delete half a selector and the other styles left from agent memories
- Draw no message box under a simulator alone on its sample page
- Give the shells sample page the app's own layout
- Name the board's own hooks so the hook-order lint sees them
- Lint the desktop app for hooks called in a changing order
- A key pressed right after Esc on a whiteboard note is never lost
- One press of × closes a side whose shell has exited, wherever the keyboard is
- Limit an agent's screen to four readable sides, make one bigger, and split by menu and keys
- A note already on a huddle's own board can be opened for editing
- Give the Board, Activity, Review and whiteboards a side of an agent's screen
- Put an agent's chat beside its terminal, and fill the side a tab leaves
- Drag any tab to an edge to split an agent's screen, and keep the split
- The daemon tells each subagent's task and how it ended, and serves its live output
- Turn the Captain off, and it runs on as an ordinary agent
- Hide everything but the board with ⌘., and hide a part by right-clicking it
- Turn parts of the board on and off, in Settings, the View popover's levels and View › Show
- ⌘+, ⌘− and ⌘0 change the interface size outside a terminal
- Typing / in Chat lists the agent's skills and commands
- An issue's title and description reach an agent quoted, as the words of whoever filed it
- Another agent's message in the chat follows the theme
- An agent a restart stopped reads Paused on a glance tile, not In review
- A skill you send shows in the chat, its name highlighted
- An agent asking to use your computer shows as needing permission, even after its pull request merged

## v0.15.0 (2026-12-27)

- Polls in tests of real processes wait 10 s, not 1 s
- The fake CLIs read keys from the moment a menu is drawn
- Pictures and files in a sent message still show as such after a restart
- Tiles stop re-measuring their footers, and an agent's old crew records go when its crew is gone
- Settings has an Interface size, which draws every window larger
- README pictures and words match the app for 0.15.0
- The message box has a + for images and files, a square Send, and no hint line
- A crew's work is recorded and put back under names the disk takes for one, and past files git overlooks
- Give shells and agents a UTF-8 character set when no language is set
- Take direction marks out of what notification channels and banners are sent
- A selected tile's resize edge leaves the zone bar's buttons their presses
- A tile's running-command row keeps clear of its footer
- Menus too tall for their space show that they scroll, and New agent keeps its last rows in view
- Plan and document controls read clearly in the light theme
- Show an agent's running workflows in its chat and on its tile
- The daemon knows an agent's running workflows, how each ended and what it is at
- Messages with Undo sit under the top bar, not on top of New agent
- An unsaved document or plan draft comes back when its window was replaced
- ⌘F opens find after a click on a blank part of a plan or web tab
- Deleting an ended agent asks when its terminal is running a command, and names it
- Tighten the plan view's session
- Remove what the slop audit chose: the Simplified design, repeated code, tests and documents
- A click beside a session window keeps an unsaved draft, as Minimise does
- Deleting an ended agent asks when a helper or reviewer still runs, and names who would end
- A closed tab opens again with ⌘⇧T, and ⌘Z puts back a deleted session (Part 2)
- One × back to the tile, Minimise in ⋯, the same ⌘Esc and the same split menu
- A zone's menu is about ten rows with one word for tidying, and its bar ends in ⋯ with no Fold button
- A session deleted without a question can be put back
- The kinds of new agent say what you get, and the library is the Crew library everywhere
- A tab opened over the Board or Review comes to the front, and four design fixes to the new tab menu
- Right-click a tab to rename it: shells, web pages, whiteboards and agents
- ⌘[ and ⌘] only move between sessions, and the shortcut sheet shows Simulator keys only for a simulator
- ⌘K on the board: ↵ opens the session, ⇧↵ shows it on the board
- The new tab menu is short, with a search field and lists at its side
- One shape for an agent's menu everywhere, with its stopping rows together in Run
- A plain click on a claude.ai link in a terminal opens the browser
- A ⌘-click opens a terminal link though its program redraws the row
- Starting something is easy to find: right-click, the empty board and New agent's pressed label
- The board menu keeps Crew library and Settings in view, on one left edge
- Daemon tests pass on Linux, with an older git and without lsof
- The shells card opens in the sidebar when it is open beside the chat
- A crew worktree's changed files are read through no link
- The full check stops a stuck test run, not a slow one, and a recheck runs only the tests it still owes
- A crew's lost work is put back through no link swapped in, and over nothing saved meanwhile
- A crew's merge writes no file through a link swapped in, nor does a branch's upstream, and neither it nor a removal can hang
- Notifications can go to a webhook, as Slack, Discord or plain JSON
- Deleting a worktree, and git's writes in the shared .git, follow no link an agent put there
- Removing a worktree deletes only its own record in .git, and follows no link there
- The daemon's reads with a repo's filters off run on a copy of its config
- Stuck items and merges can notify you
- Keep an idle session's old usage figures from replacing newer ones
- Start a reviewer where project config is a link, and put its config back as the repo's HEAD has git write it
- Choose in Settings › Alerts where each event is sent, and add, test, fix and remove an ntfy channel
- Compare the files behind a project config link, and how git writes the config, before a worker starts
- Check the project config a flow's replacement agent would run under
- Check the project config of a worktree an agent names as its repo, and record which ones the user chose
- Send notifications to ntfy, with its token in the keychain
- The daemon decides what to notify about, and keeps it until it is sent
- Main checks a drawn Mermaid picture itself before keeping it
- Show an agent's running shells in its chat: a badge, a bar and the Shells card
- Allow a Codex edit's files for the session from the pane's permission prompt
- Start a blank whiteboard with a card or by asking an agent
- A setting folds the cards along the top of zones, so the row stays short
- Retire the per-zone flow tile and link Settings to flow boards
- Write the user's save in the folder it was read from
- After an interrupt, a turn that takes up a command's report counts as a turn
- Keep a Classic zone's flow chip in place while its tab opens on hover, and even out two chip widths

## v0.14.0 (2026-12-24)

- A flow line's end stays in your hand when the board changes mid-drag
- Shorter Mermaid mistakes, blocks that fit their drawing, and menu hints on their own line
- A running crew and the flow board say "your approval" too, and the prefab pill fits it
- Link zones, queue jobs and tiles to the flow that made them
- Move a whiteboard between the board and a huddle's tab, and ask about it as a huddle closes
- A whiteboard on the board: a frame with a live picture, opened in a pop-up
- The daemon reads a background shell's last lines, safely
- Never wait on a pipe in show_doc, and tell nothing of files it cannot show
- Close four gaps in the project config check on agents other agents start
- The daemon knows which background shells run, mid-turn too, and how each ended
- Read plans only from the agent's folders, and ignore strangers' forks in PR checks
- Convert a whiteboard's Mermaid block to shapes, and back
- Mermaid blocks on a whiteboard, drawn live and safely
- Markdown and code cards on a whiteboard
- Keep the data dir's files and folders private to the user
- Close four small security gaps in intake
- A crew takes an open pull request for its own only from its repo, at the commit it pushed
- Chat and Terminal in a split pop-up's header bring the hidden agent tab forward
- Refuse another agent's change to a flow draft, naming its drafter
- Drag a huddle's simulator tab onto the board, and bring it back
- The board menu lists Crew library with Settings… at the bottom
- Refuse to start a reviewer again once its checkout's project config has changed
- Follow one item through its flow: its path lit, and every step it took
- Don't remove an agent unasked while a moved, interrupted or unlisted background command may run
- A split pop-up's header presses the button of the pane last used
- A tile shows starting, not Scheduled, while its fresh run starts
- The daemon's git runs no hook a repo's config names
- The daemon's git reads never run a command through a partial clone's lazy fetch
- Run a flow's replays one at a time, and count those under way towards its limit of 20
- Settings components read and follow their setting through one shared hook
- A new review never covers an agent's waiting question, in a session window or an expanded tile too
- Refuse an unasked remove while the process list can't be read and a command may still run
- The simulator stream host answers only to its per-run token, and the window's image policy covers only its path
- Level the Shelf foot's “+1”, and keep the picked tab's word in the narrow view switch
- List ⇧⌫ in the to-do Board view's key hints
- A Settings row for the Markdown reading width
- Harden intake: repo owners, a cap on a replay's script runs, and items' words marked as data
- The daemon reads repos inside a worktree without running the filters their config names
- Keep a settings change that arrives ahead of the window's older first read
- Agents subscribe to board events, and the daemon wakes them when one fires
- Keep an item made while the board loads on the board
- In a huddle, the simulator is a tab you can split beside the chat
- The daemon removes a merged agent's worktree once nothing in it is unsaved, and Settings shows the disk they use
- A verdict chip on the tile, and the pop-up opens on the review
- A flow outcome that messages the pull request's implementer or reviewer, or a new one in its huddle
- Watch a flow board live: items moving, counts on lines, and stuck steps with the way out
- One commit starts three new reviewers at most, and the ones left out are logged
- A simulator made and booted through a variable gets its tile from that command
- A review page records the commit it was written on, and says when its findings are from an older one
- The Review tab opens beside the pull request, jumps to a line, and sends the agent's buttons
- A board pause still waiting when the daemon stops reaches its agent after the restart
- A pause no longer ends the command of a turn that failed or was interrupted
- The weekly usage hold keeps on an old reading, until the week resets or a newer reading is under it
- A Simulator tile appears by itself when an agent boots a simulator
- The daemon keeps every review, and a push after changes requested starts the next round
- A clock source for flows: start items on a schedule
- Flow board marks the steps a dragged line can join, keeps lines apart, and says when a flow is not set up
- Queues and flows stop taking new work past a usage level you set, until the reset
- A board's resume calls off a pause still waiting for the process list
- No key along the bottom, no box round a flow, and the board shows what needs you
- The message box marks focus clearly on a huddle's board and in the Captain's panel
- Chat width: one for chats open on the board, one for full screen
- Presses inside an open menu stay in the menu
- The whiteboard history names a note by its plain text

## v0.13.1 (2026-12-22)

- READMEs show the app as it is now, with new pictures, GIFs and the orange logo
- The logo robot is classic orange
- A flow board's steps no longer restyle the whole page as they are first drawn
- Starter instruction checks send to their own tagged hold
- A blank flow board says what a flow is and how to start one
- Edit a step where it stands (part 2: errors on the step)
- Edit a step where it stands (part 1: open in place)
- Lines you can follow from each answer to its step
- Every step shows where its lines go, and long names wrap

## v0.13.0 (2026-12-18)

- Six chat looks, with Thread and Hover, and Folded by default
- A slider for how wide each chat look's words run
- Chips and Folded chat looks
- Show long chat messages in full before folding them
- Copy gives a chat table as Markdown, and a wide table grows to the pane
- Chat action lines muted in every look, Compact's times clear of the text, and a full-width message box

## v0.12.2 (2026-12-17)

- Bring back Cards, the chat as it was before 0.12, as a fifth look
- Patch tar, vite and semver in build tooling
- An agent's first draft makes the flow board, and help intake opens with a working example

## v0.12.1 (2026-12-17)

- Erasing the screen from its bottom-right cell no longer stops the daemon
- Links in the terminal open after a redraw and in a reopened pane
- A process list read that began before an agent's turn no longer refuses its rest
- A failed or slow process read no longer makes the app forget a running background command

## v0.12.0 (2026-12-17)

**Rolling back:** this release changes the database in a way older versions can't read (`0133_whiteboards`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- Keyboard focus is clear in every dark theme and on every control
- When the simulator's live screen breaks, the tile falls back to screenshots and says so
- A whiteboard's sheet: undo only for a picked change, lines ringed along their way, and a calmer narrow sheet
- A tile at the top of its zone leaves the tab's buttons free
- A fake agent no longer freezes on its first hook post, so the split chat test gets its reply
- Onboarding's pictures show the quiet zone tab, and two picture tests hold still
- Dark's focus colour shows on every dark card
- Opening something in the chat keeps your place, and two controls read clearly
- A permission prompt for a file edit shows every line it would change
- Side notes and Document looks for the chat, long messages fold, and one prompt in Simplified
- A Simulator tile no longer stays on Connecting or Booting when Xcode's tools fail once
- Wherever Allow is offered, the whole command can be read
- A hidden terminal draws nothing until it shows, so opening a tab no longer freezes the window
- The chat has two new looks, Column and Compact, with one View button
- The pop-up header sets the work apart, tabs lose the status dot and mark the open one, and the session window's Delete is in its ⋯
- A whiteboard's sections stepped like slides, who drew what, and its history with undo of any one change
- A picked shape's turn and resize handles draw above the things beside it
- The usage meter's fit test tries the longest reset time, and the Classic meter hides it sooner
- Simulators: a slow answer from Xcode's tools isn't taken for "Xcode isn't installed"
- The repo chip's tooltip says when the repo is the group's default and its tag is hidden
- Move undici 7 to 7.30.5, past the advisories of 4 December
- New agent and the crew box: long names on chips stay readable, and the chips lock while a start is under way
- Porthole and Shelf tiles: the foot says each thing once and keeps its age; the hover buttons keep off the name
- Draw on a whiteboard by hand
- Codex permission prompts stay in Needs you until they are answered
- A paused agent's window shows the resume line once
- Board chrome: the prefab menu lines up, one loud colour at the top right, a see-through minimap, and tool keys in the tooltip
- An open menu stays inside the window, and the measured sizes tests wait for the app's first report
- Codex's usage and rate limits show on the board, beside Claude's
- A huddle's whiteboards as tabs, with a live sheet to look at
- Main's full test run passes again
- A quiet zone tab, its tools on hover, focus or selection
- Whiteboards that agents draw on together: the data, the commands and the tools
- Tests that failed only on a busy machine wait for the right thing, and top-row items keep the order they were made
- The box after picking a crew matches the New agent pop-up
- Codex's models and reasoning levels come from its own list, so max and ultra work
- New agent puts the task first, with its pickers as chips that never overlap
- The flow board's top bar matches the main board's, and redo and a half-failed join are fixed
- Plainer names for seven menu and crew actions
- Patch tar, cross-spawn and minimatch in build tooling
- Search rows stay on one line, and New agent's two branch fields share theirs equally

## v0.11.1 (2026-12-15)

- Flow board steps drag anywhere, add with no flow, and loose steps stay unwired
- Shell tabs drag out of the pop-up and its popped-out window, and both take a tab from another window

## v0.11.0 (2026-12-15)

**Rolling back:** this release changes the database in a way older versions can't read (`0129_intake_limits`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- Agent notes and shapes fit their text again after a late font or theme, fixing the agent-notes flake
- A Needs-you row's Open stays put when Dismiss shows; a test keeps wide rows' Dismiss label
- Fit view leaves room for the toolbar, so a tall zone's header shows below it
- A narrow Needs-you row's Dismiss folds to its icon, so the agent's name keeps its room
- A failed start's error shows whole lines, never one cut through
- Flow replay says how many items it couldn't replay, not just "no change"
- Clusters zone fit checks the room beside it at its fitted height, not its saved one
- Flow live state: no old error after a source edit, and timeouts on any step name
- Open a flow step in its side sheet: set a limit, a router, a rule or an agent rule
- Edit flows on the flow board: add steps, join them, and every change saves a version
- Flow live state from the daemon: line counts, item places and stuck steps with why
- A backstop of 3 an hour for a flow's huddles that no limit an hour or a day paces
- Catch crew news never told, and clocks off until a day
- Fix main's visual shots and keep a fitted clusters zone off the zone beside it
- A huddle's check at once reads its pull request fresh again
- ⌘K finds an agent by what was said in its chat
- Limit steps let only so many items through at a time, an hour or a day, in place of the fixed hourly cap
- A zone in clusters fits both ways, at a width worked out from its clusters
- Flow board draws router steps and agent ends, and main typechecks and lints again
- Pull request flow sources: changes requested on our PRs, new pushes on PRs we reviewed
- Plainer wording: queue's Go through is Review, restart's Carry on is Continue, and four more
- Open a flow board: the board menu makes one, and it draws its flows as lanes on one whiteboard
- ⌘K fuzzy matching, smarter ordering and more fields, plus a pitch for search by what an agent said
- Router step sends each item by its fields; a gone destination leaves it stuck until saved

## v0.10.0 (2026-12-14)

**Rolling back:** this release changes the database in a way older versions can't read (`0123_flow_boards`, `0124_outbox`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- Needs you: Triage, one card at a time in section order, with Later, Skip and Dismiss
- Agents change any zone, note or shape, repo-bound zones too
- A simulator tile shows the live screen, and you can add one
- A zone in Clusters or on Shelves fits what it draws, unless sized by hand
- The Classic Needs-you list in three sections, with Dismiss and Undo
- Clock runs and failed first prompts wait in the outbox, ended agents wait for their next session, Codex delivery confirmed exactly once
- Needs you rows know what they take; needs_you takes a command; the user can dismiss a flag
- No pty outlives the daemon's database: the session host starts nothing once shutting down
- Stuck watch: flag each kind of stalled agent to its lead or Needs you
- Every waiting message, the board's own too, is kept in the outbox until delivered once, and a tile says why one waits (Part 2)
- The daemon runs serve-sim and lists, boots, shuts down and streams simulators
- Porthole is the default tile design; a Classic pick sticks
- A durable outbox keeps every waiting message until delivered, exactly once, and the CLI and MCP ride out a restarting daemon (Part 1)
- A huddle's card says what its whole crew does, naming who; Simplified counts a huddle once
- A huddle's helpers perch on its card's top edge, beside its subagents, not in the foot's corner
- A message with pasted images matches its transcript copy and no longer lingers as Not seen
- Flow boards: a board kind that holds intake flows, each zone's flows moved onto one called Intake
- A quick agent step asks a read-only Claude one question about each item
- Pressing a review page's button tells the agent, and its review_reply comes back
- Expand a member in place on a huddle's board, like Expand on the main board
- An expired or used Move to board undo drops Undo from its error toast
- The review block kit: verdict, findings, code, files, quote, draft, rounds and buttons
- Pause board: the top-bar Paused pill, the Home card veil and Resume, ⌘K Pause or Resume board, and gallery shots
- A huddle whose helpers are inside its card draws as one tile in Clusters, lined up with the rest
- A clock wakes its agent carrying on or fresh, and Wake fresh in ⋯
- The top row keeps the mark, the ⌘K hint and the repo chip where it has room, and the caret at 1100 px
- Agents can write a review page of a pull request (set_review)
- A one-time hint after the update that boards exist, and docs for several boards
- An open huddle's pull request and Watches… are in its header's ⋯, as one agent alone's are (Part 4)
- Tidy, new row items, zoneTileGrid and shelves step past a user's stickies
- README part 5: the crew GIF, and no round count on a no-loop crew card
- The board menu's search finds boards
- New board opens a dialog: name, default repo, start empty or from a crew prefab, suggested icon and colour
- README part 4: the hero GIF, a huddle going Ready to merge, and arrange tidying a zone
- A prefab graph saved with no loop gates keeps its Your OK, so its crew and crew card start
- README part 3: fix the leftover shots, add huddles, Ask Claude, queues and to-dos, crews and prefabs, several boards, and two GIFs
- The launch film, passes 9 to 12: 80.3 s in four cuts, with the diagram act on the real app and the fake claude's demo-ask scenario
- Ten new theme families: colour-blind safe, calm, low and high contrast, and four creative ones
- An Ask Claude answer's note is sized with its "You asked" line and edits bar, so its tile lands 16 px clear of it

## v0.9.2 (2026-12-05)

- Back to the MIT Licence

## v0.9.1 (2026-12-04)

- A zone in clusters or on shelves is held by its expanded tiles where its layout draws them, not where they were saved
- A terminal's glyphs are drawn with the default font smoothing, so a pop-up's first draw is as heavy as its tile's
- A zone's resize-end handler comes from one hook, and a shrink saved a step behind keeps its far edge
- An agent whose turn has ended shows Pause in its header, not Stop
- One slider sets how heavy the frost behind a pop-up is, in place of the Frosted switch

## v0.9.0 (2026-12-04)

- A shrunk zone saves the size it is let go at, not the size it had as the drag began
- A zone's left and top edges stop at the tiles expanded in it
- A huddle's pop-up has its Board tab again, beside a tab for each helper
- A zone being resized keeps its edge under the pointer, and stops at the size its expanded tiles need
- Terminals wait for their font, so the pop-up's text is drawn in JetBrains Mono, not a thin fallback
- Main is green again: channel lists, the 0122 checksum, CrewRow as a scanner, Simplified baselines, and the arrange spec's top row
- Delete a board: always ask when agents are live, Move them to \<board> first and Close them and delete second
- Pause board — its agents rest as their turns end, its clocks hold, Resume wakes only those it paused
- A zone's clocks, queues and to-do lists sit in a row along its top edge, clear of every agent
- Calm and Glance tiles share one frame, with Classic's double-click, reviewer round, Captain badge and muted bell; every Open follows the click setting
- The Boards home: every board as a card with its map, needs-you and running counts
- A huddle draws its helpers as a crew row of robots before its button
- A huddle holding its helpers frames its card alone, not a T round their empty slots
- Move to board: move zones, tiles and items to another board, running agents and all
- Needs you across boards: the pill counts this board, +N elsewhere shows the rest, the dock and notifications skip muted boards
- ⌘K finds across every board, the board shown's first, and switches board to a result
- The queue's refocus lets go of a move turned down and lives in one tested piece; the inset is the edit boxes' own
- The queue full screen's counts agree, its focus settles after a move, and its title lines up
- A to-do list full screen switches between List and a Board of lanes: To do, In progress, Done
- Review: pin that a file's tab is never named Shell, and name the width control's off reason
- A tab is named for what it shows, and a Markdown file reads wider with a width control
- The tile menu's Settings group draws Restart with…, with a visual shot
- knip skips the Hyperframes film folder, which borrows the app's install
- The benchmark's placeholder sticky notes show on the board open, as its placeholder tiles do
- A flow script runs in a process of its own, so running out of memory can't take the daemon down
- A new note takes your typing again, and the e2e and visual specs follow the boards changes
- A flow's tile in its zone, with today's counts and what's held for you
- Blank line before the Clusters list in CONTEXT.md, so markdownlint passes
- A terminal hidden under a chat view stops redrawing as it scrolls
- Clusters as islands that keep where you put them, with grid rows and pins as a Settings option
- The board you're on: one board at a time, a camera per board, opens on the last board
- A script step that runs out of memory inside one native call says so
- Boards in the board menu: list, switch, rename, reorder and mute boards, with ⌘⇧B and ⌘1–9
- A flow step can be a small script, run shut away, with your edits kept and Claude's as a diff
- An expanded huddle is its full view, tile-sized, with a tab for each agent

## v0.8.0 (2026-12-02)

**Rolling back:** this release changes the database in a way older versions can't read (`0113_boards`, `0117_huddles`, `0120_plain_agent`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- A clash note's turn neither re-sends a hand-off nor blames a crewmate's write, and a timeout passed mid-step isn't lost
- The gates log Mach port growth (oahd, ecosystemanalyticsd, their own processes)
- A ticket-fed crew reads its ticket from the builder's tracker; prefab export no longer writes into the cwd
- The built-in "Solo agent" prefab is "Plain agent", and saved flows and crews follow
- GitHub issues and Linear tickets feed a flow without any URL
- The Wake beside Chat | Terminal wakes a stopped-by-restart, done or exited agent
- Agents start native when the login shell runs under Rosetta
- Every new agent a huddle; what it starts goes inside it, or on the board
- Huddles: rename 'ticket tile' to huddle everywhere, and a huddle needs no ticket
- A webhook source turns requests away before reading them, past its refusals or 4 at once
- Any service can post to a flow through a signed local webhook
- A ticket's chat is its ticket's tile from the moment it is an agent, starting and before its first message
- Describe a flow in words and Claude drafts it for you to keep
- Only the daemon's own intake or clock mark moves ahead of a template or brief
- Agents across boards: lists per board with --all, boards, new --board, the board in whoami
- Run e2e on 4 workers on a quiet machine and poll agent starts every 100 ms
- Intake flows sort by rules and built-ins, and start ticket tiles at most 3 an hour
- Every new agent is a ticket tile, and an open ticket is any agent's view plus a Board tab
- Only a hand-off that reached the lead counts as telling it the finish
- Read a newer Claude Code or Codex major's transcript as far as the adapter can, with a chat notice
- The README says plainly what works on macOS, Linux and Windows
- A crew member's finish wakes its orchestrator, so it need not poll wait
- The rpc help says what the daemon allows outside a session
- Only agents that lead a crew get the orchestrator instructions, and the base instructions are shorter
- A short --help, help orchestrate as a topic with an MCP recipe, and docs that match the MCP
- queue take with no queue takes from the zone's agents' queue
- A new tile keeps the grid's gap from notes, and what is placed beside a tile keeps its zone's gap
- A narrow pop-up's row folds its asking tabs, and tab rows scroll only themselves
- Boards in the store: a boards table, board_id on zones, agents, shells and items, and today's board becomes My board

## v0.7.8 (2026-12-01)

- MCP errors name the tool's argument, not the CLI flag; daemon hints name the tool
- A new tile keeps the grid's gap and perch room from notes, never from tiles' rooms
- A connector whose item is removed while the board loads is not drawn
- The MCP wait lasts 20 minutes by default; the CLI keeps 50 seconds
- Name the toolbar's left edge once and pin its traffic-light clamp with a unit test

## v0.7.7 (2026-12-01)

- The release check is green again: the open-route guard is a listed scanner, and the Simplified pane counts the tiles' Open buttons
- A group's tiles line up with the tiles beside them in a zone in clusters
- Every way into an agent opens it as a double-click does; ⌘K moves the board, or switches the pop-up
- A frozen tile loses its big background glyph, keeps the small mark by its name
- A reviewer of a branch that changes project config starts under the repo's own config
- An agent removes a finished, saved agent it didn't start without asking, and says which check failed when it must ask
- A clock never lands on a tile: placed in its zone's turn with new agents, beside its agent on the first free side, a zone's own in its first free spot
- Intake flows run in the daemon, item by item, each keeping a trail of why

## v0.7.6 (2026-11-29)

- Ticket tiles start without an issue again, and specs broken by the agent view move to it
- ADR 0011 says the quote mark in words, so markdownlint passes
- Prefabs take queue, ticket and clock inputs, and a crew with one runs again instead of closing
- Flag the user once an agent's own wait on them has held three check-ins in a row
- Scenes recorded to MP4/ProRes by pnpm record:scene, with a GIF step and two README scenes
- Main green again: leak-free SessionWindow comment, header-fit checks the name floor, documents.spec finds the agent's own tab
- Refuse a non-https lfs.gitprotocol in .lfsconfig, pin LFS upload keys, and re-check .lfsconfig after the upload
- An agent's session window draws its pop-up's view, with icon window buttons (Part 3)
- A narrow session header keeps the start of the agent's name
- Shoot each gallery section alone, so a taller one moves no other section's shots
- The board toolbar never sits under the macOS traffic lights, even in a resize's first frame
- One TileHead, useTileRename and usePendingAction for every tile design
- Tab rows share ui/Tabs and its useRovingTabs arrow keys
- One WindowHead draws every window header: pop-up, expanded tile, ticket tile, session window, Simplified (no pixels move)
- Close and Pop-out buttons are ui presets, and the two status lines get distinct names
- One agent ⋯ menu: agentMenuEntries(place) for every place, one input hook, one MoreMenu
- The handoff beat ends on the receiver saying what it reviews, and the film plays no music
- Default agent names from a prompt or issue title go through the name cleaner
- One clamp, one harness label table and one home-folder shortener

## v0.7.5 (2026-11-28)

- README stills shot again from today's app, and a wide hero of the board at work
- Where the toolbar can't fit between the top bar's islands, it takes a row of its own under them
- Tool descriptions drop the CLI suffixes and the reference detail, about 9 KB less a request
- MCP results and errors name the tool and its argument, not a CLI command
- Menus and popovers open inside the window; a zone's menu drags by its head
- One safe zone round the macOS traffic lights in every window, with an e2e check

## v0.7.4 (2026-11-27)

**Rolling back:** this release changes the database in a way older versions can't read (`0111_remove_memories`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- Trim three MCP results: list_schedules prompts, set_status's character line, whoami's 'you may' line
- The board tool shows your own zone by default, quiet agents folded into a count line
- The board MCP refuses arguments a tool does not have, naming the valid ones
- queue_read shows open jobs short, with one job whole and the done history on request
- Remove agent memories, saving their text to removed-memories-\<date>.md first
- A crew an agent drafts is one click away from Needs you, the crew library and ⌘K, and shows what it will start
- Main's e2e and visual checks pass again: ⌘W on a shell's only tab keeps its window, and tests and baselines follow the merges since v0.7.3
- Agents can alert the user that something is done
- Launch settings' values live in the keychain; the database and its backups keep only their names
- Main's markdownlint and orchestrators tools test pass
- An ask to remove tiles stays up until the user answers, and the answer comes as a message
- Prefab efforts follow the harness list, and web links, pull request URLs and notification defaults each have one rule
- Agents can delete a board item they made, and ask to delete one they didn't
- A clock's run and the board's own notices show as theirs, not the user's, in the chat
- Agents can rest: the board pauses them as their turn ends
- Docs agents show are listed with their agent, not placed on the board; a Settings switch brings cards back
- A crew starts once every box is filled: Repo in the ticket sheet, a drafted crew's ticket, unlinked tickets passed on, and why Start is greyed
- A pinned tile is back at its place and size however its agent's full screen is left
- The badge, inbox, banners, tile and Overview read one rule for when an agent needs you
- ⌘W closes the session window shown on the board, wherever the focus is

## v0.7.3 (2026-11-27)

- A repo-config key written after the board's check can't name a program its git runs
- Agents a clock or queue starts sit clear of their neighbours, and close with their reviewers
- The cheat sheet lists ⇧↵ in ⌘K on the board, opening the pick's view
- Agents may set only named DISABLE_ switches in launch settings
- The CLI and MCP read steps, memory, queue, status and prefab starts with one parser each
- Reviewers start with their zone's Codex hook-trust setting; one insert helper replaces three positional INSERTs
- The crew won't put work back through, and the daemon's reads won't run, a filter the repo's own config names
- Arranging the board from the app or by an agent gives the same layout
- An agent can start with its own launch settings (env vars, Claude settings), kept through restarts
- A message never starts an ended agent over a running shell, its own harness or a finished reviewer; one plan for every send
- The board won't check out or merge with a merge driver or filter the repo's own config names
- Closing or deleting an agent always ends its helpers, then its reviewers, then itself, and judges unsaved work one way
- One AgentView for the pop-up, the expanded tile and the pop-out (Part 2, no pixels move)
- The board won't push, fetch or sign with programs the repo's own config names
- Shortcuts greyed out in windows without them; web tabs hand over every window key
- On the board, ⌘K's pill and foot say ⇧↵ opens a tile's view
- The expanded agent tile uses the pop-up's UI, tile-sized
- ⌘K, and the app's other keys from anywhere, open from the pop-up; ↵ there opens the pick in its place, ⇧↵ on the board opens a tile's view
- Waking from the Captain panel, Settings or a pop-out shares one wake in main and asks the board's busy-shell confirm
- The long-text gallery's clock shows a set time, so its screenshots don't change with the hour
- A to-do list opens full screen, and one click on its folded pill opens a peek (and fixes main's peek spec and cheat sheet)
- A guide to the Claude Code settings that get the most out of agent-board
- Agents spend fewer tokens: leaner setup, board-tools-only roles, clocks that skip when there's nothing to do
- A queue opens full screen: its jobs in groups on the left, the one you pick on the right
- Shared text: one plural, one 'how long ago' and one text cut
- Full screens share one frame; memory moves onto it, and its folded brain opens it on a double-click

## v0.7.2 (2026-11-21)

- After a restart, the Captain, agents' exit banners and shells all show the board's Wake button
- On a laptop the pop-up opens to the board's full width, less its margin
- The pop-up's tabs keep their width when you click one

## v0.7.1 (2026-11-21)

- The long-text gallery's ages and countdowns come from its fixed time, not the clock
- The popped-out window is the pop-up in a window of its own; Open review opens the Review view
- Round-1 minors: the hover-button and spec comments follow the change, and the settle wait says what it waits for

## v0.7.0 (2026-11-21)

- On a wide screen the pop-up stops at 1600 px, centred, with a Settings option and a header button to fill it
- The pop-up splits two agents side by side, grown to the board's edges
- No rows of controls in the pop-up: one Chat | Terminal switch in its header, shells as tabs, the agent's controls in its tab's ⋯ and the +
- The pop-up's sidebar views open as tabs; one agent gets a tab row only with a second tab
- After an app restart, every agent comes back as it was

## v0.6.33 (2026-11-20)

- Main's full check passes: settings search, hinted menu rows and theme names whole again, baselines
- A long name keeps the header's buttons inside the expanded tile and pop-up; the pop-up fills a laptop board
- Long text keeps to menus, ⌘K, dialogs and Settings (part 3 of 3)
- Main's full check passes: shape-label test in the scanner list, the schedule badge clickable, the zoomed DOM terminal shot
- The pop-up has one row of tabs: its Board, its agents, in any order you drag
- Don't hold or flag a Claude permission request only a person may allow
- Main's unit tests pass again: the two new IPC channels in the allowlist tests
- Smoother pan and zoom: the four quick wins from the pan-zoom profile
- Keep sessions while off screen keeps chat views too
- One memory per zone, and the memory tile shows who read it and when
- Scheduled, done and exited agents each get a frost of their own
- Smooth pan and zoom research: profile the board, rank the fixes
- A tile you move in a zone with an expanded tile stays where you put it
- Long text keeps to the session sidebar, inbox, master panel and zone bar (part 2 of 3)
- The zone menu's Arrange items picks where an arrange puts each kind
- Wake replaces Restart for a done or exited agent; a scheduled one shows Wake now on hover and in ⋯
- Memory, queue, to-do and steps icons zoom with the board and resize as pictures
- A queue, to-do list or memory you move stays where you put it
- A ticket's pop-up shows its chat and helpers as tabs; Answer opens it on the helper that asks
- A pinned expanded tile opens its window and pops out; the pin stays
- Arrange places every zone item by kind (cluster, sidebar, top, stay), from the CLI and MCP
- Every tile has the same hover corner: ⤢ and ⋯
- Long text keeps to its card on every board item (part 1 of 3)
- Double-click an agent to open its pop-up over the dimmed board
- Porthole, Shelf and Simplified ticket tiles roll up the ticket's own Merge, New review and Done
- Sign local macOS builds with a stable certificate, so macOS keeps folder answers across updates
- A ticket's board, watches, PR and Close ticket… are in its chat's ⋯
- A restart-stopped agent is frosted and wakes with Wake; Wake all wakes only what was working

## v0.6.32 (2026-11-20)

- A folded memory or queue drags by its face
- – takes the expanded view and the session window back to the tile
- Any agent renames any agent and sets its description, with who did it in the tile's hover card
- A ticket is one agent tile, and a helper that needs you shows on it
- Refuse the LFS upload when a branch's .lfsconfig names where to upload
- Arrange and the zone layout keep room for every expanded tile at its true size, pinned or not
- A ticket with one PR merged and another open shows Waiting, not Done
- A merged ticket stays on Doing while its agent waits on its orchestrator
- ⌘K from an expanded tile flies to and selects the pick, and the tile stays expanded

## v0.6.31 (2026-11-18)

- Settings shots hide the groups the public build cuts, so both builds share one baseline
- Non-makers share the crew worktree: own paths, board commits, clashes, Restore and the waiting merge
- The daemon's git commands run with the repo's hooks off (post-checkout on addWorktree first)
- The prefab sentence says a join on a multi-target work line
- Draft a crew prefab from a description, by any agent you pick
- An input pill's panel can change its kind in place
- The prefab sentence says joins past your OK, and whose work goes on
- An agent's crew prompt can't pass for a board line in a member's first prompt
- Crew branches: makers on branches of their own, merged into the crew branch, one draft PR
- The prefab editor draws graphs: loop gates, input pills, joins, panels, branch tags
- A crew member's hand-off can't pass for the user's note in a new agent's first prompt
- Prefab checks refuse a loop gate's done line that leads back into its own loop
- The board runs a prefab's graph: routing, joins, timeouts, gates, Your OK and stops
- Pin an agent expanded, so it stays open where it is, at its size, through restarts
- Crew prefabs are graphs on file: .crew.json v2, its checks, and v1 import
- Agent tiles show the whole status line, up to 120 characters, in a fixed box that shrinks its text to fit
- Log each expanded-tile collapse and view move with its cause
- A send queued until the turn ends no longer joins the line the user sent mid-turn
- Drop crew-dim.test.ts from the gate's scanner list
- Expanding a tile grows its zone only by what doesn't fit, and collapsing gives the size back
- Focusing an orchestrator no longer dims other tiles or draws a crew frame

## v0.6.30 (2026-11-17)

- Size a zone's lanes area on its own, with a free area outside it that Arrange leaves alone
- Questions declined in Claude's terminal (Esc) clear their row and move the agent to idle
- One click on a zone's well selects it, and zones on shelves or in clusters resize with their layout reflowing
- A plan's yeses use Claude's own words, carry its input, and a plan sent from the board stays till Claude takes it
- Tests run on a temp home, and the fake harnesses refuse the real ~/.claude and ~/.codex
- A list card's peek closes on a press anywhere on the board, a zone's empty body too
- The user's queue never shows turn-ends, only what agents ask of you
- Typing in a selected orchestrator's tile stops the crew dim and hides its crew box
- The Linux install quits only this user's app (filter /proc by real uid)
- A user's message typed into a busy agent's turn is handed back, not lost, when the daemon stops
- A small review mark on every reviewer's Porthole and Shelf tile
- The plan and doc cards' dashed line is off by default (Show Tethers); pin it in a unit test
- The app builds and installs on Linux with pnpm package

## v0.6.29 (2026-11-16)

- Making prefabs, easier: a prefab's own board, Save as prefab…, Settings › Prefabs, + agent ▾

## v0.6.28 (2026-11-16)

- Porthole circle 32px, and Manrope as the app's default font
- new --issue reads a team key from its tracker, never another zone's GitHub repo
- A ticket tile is named for its issue or description, never its prompt; new --prefab takes --name and --branch
- Shelf agent tile at the glance level, the second choice in Settings › Tile design
- Right-click a zone › Clean up gathers notes to their agents and folds finished tickets into a Done line, with Undo
- ⇧↵ in ⌘K opens any PR, agent or page beside what is open, with 120-column splits and reviewers paired with their PR
- Porthole agent tile and Settings › Tile design
- Go through turns the queue tile into one item at a time, in place of the overlay

## v0.6.27 (2026-11-15)

- A send waits while the user is typing at the agent's prompt
- Simplified's toolbar test lists New crew, and its tile shots show the zone's + agent ▾
- The gate's scanner list names crew-dim.test.ts, which reads app.css
- \+ agent's ▾ lists a blank agent, your prefabs and the built-ins; Simplified's ▾ gains New crew
- A ticket tile in a focused crew stays lit, not dimmed
- Remove the state bar above the tabs of a split session window
- Only the installed app writes the live ~/.agent-board/bin launchers
- Add zone opened from a crew dialog keeps the focus, and gives it back on close
- Re-shoot the Settings window shots after the Sidebar section went
- Edge rules pan clears the measured covered view
- Retire the Full agent sidebar: every agent window has the shelves
- Daemon type cycles: DaemonCall and orchestrator types move out
- The board menu leaves the focus in Add zone, so its button's tooltip no longer takes the first Escape
- Main's IPC handlers and broadcasts answer only the app's own windows
- Re-shoot the four Captain panel shots after the Draw fold
- No runtime import cycles, and pnpm lint fails on a new one
- Classic's drawing tools fold into Draw instead of the top islands touching
- zones.spec waits out a hover card as well as a tooltip before Escape (partial guard)
- Bringing a tile into view keeps it clear of the side panels and the minimap, from ⌘K too
- Board windows get only clipboard writes, the socket is 0600 from birth, and packaged builds ignore test overrides
- The ask-claude answer shot waits for the settled card colours
- Ticket tiles B6: whole-path e2e on a ticket's board; send the view saves before a quit
- An expanded tile's sidebar re-renders only for its own crew
- The overview test expects the reason text an open PR now gets
- Opening a tile in place centres it as before, and pans clear of the minimap without zooming out
- An item of a kind this app doesn't know draws as a placeholder instead of crashing the board
- An open PR with a requested review reads as In review
- An opened ticket card keeps its footer clear of the minimap; Read in the opened card gallery
- A closed popover, tooltip or hover card leaves the page at once, so a quick reopen no longer closes it again

## v0.6.26 (2026-11-15)

- Ticket tiles B3: ⌘K, the minimap and Needs you across levels
- Ticket tiles B5: arrange inside a ticket's board
- Ticket tiles open as Board, from Settings or each tile's own switch
- Ticket tiles B2: zoom into a ticket's board (breadcrumb, Esc, restored on relaunch)
- The opened card view shows the one ask with Read, and Simplified hides grey watches
- Ticket tiles B4: agent tools act on a ticket's own board (move, notes, clocks, cards, map, board)
- A ticket's tile opened as its terminal shows its watches and the eye
- Main red after #681: the ticket gallery goes last, the Simplified "More to start" test expects New ticket…, and two stale shots re-taken
- A closed menu leaves the page at once, so reopening it quickly no longer closes it again
- Add orchestrator:set-ticket-chat to the IPC channels test
- Ticket tiles B1: board items on a ticket's own board (storage and protocol)
- Clocks made in the same millisecond keep the order they were made (Spine set-aside clocks flake)
- A ticket's chat builds it or leads a builder: ticket prefabs, New ▸ Ticket, the builds mark, and the ⋯ switch at a hand-off
- Watches on the ticket tile: its Watches menu, news on the card, and Read
- Ticket tiles 3: a ticket's tile opens as its terminal, with a Card | Terminal switch and helpers shown in place
- A menu opened again before the last one gave focus back stays open
- Ticket tiles 2: a ticket's tile at rest, one calm card with its helpers as icons and one ask
- The Find tooltip and ⌘K shortcut label say it finds settings too
- Ticket watches, daemon and protocol: per-ticket watches on its pull request through gh, on the tile and told to the chat
- A queued clock run and an ended-first flag are kept across a daemon restart (tests)

## v0.6.25 (2026-11-14)

- Role ▸ With its template test picks its row in its own submenu, with Enter
- A plan left from the CLI survives a daemon restart, and its agent is told of a decision made meanwhile
- The reading shot hides its scrollbar, and the gallery's foot keeps new galleries from moving the rest
- Closing a ticket chat takes its helpers with it, as removing it does
- The clickable links switch shows a FORCE_HYPERLINK set in your environment, locked
- Ticket tiles 1: helpers belong to a ticket (daemon and protocol)
- Re-shoot the Captain panel shots after its prompt was reworded, and the gallery shots below the quick ask that the new dialog gallery shifted
- Pick one gets a list-with-check glyph, its kind mark centres on its line, and a DOM test pins the order
- Any agent acts on agents the user started by hand; removing still asks
- A cut list's foot stays at the card's bottom; a choice question leads with its state dot
- Mid-check flow-edge and Codex interrupt tests wait on what they assert, not on fixed sleeps
- The quick ask gallery shows Claude's question dialog states and its plan approval
- Re-shoot the 16 paused-tile shots: frosted in the character gallery, and the tile gallery at its place since the readouts moved
- A job on any queue can be marked Later and moved up; no take, drain or hand-on starts it until then
- An agent's notes and documents go with it, can be passed on, and its close takes the tile off the board
- Review follow-up: the Simplified bubble's edge matches its token; the picker regex escapes the project name
- Giving a running agent a role can also send it the role's template
- flaky specs wait on what they assert, and four races they exposed are fixed
- Main green again: picker and Simplified note specs follow the 14 Nov changes; three board baselines re-shot
- Queued sends survive a daemon restart; an undelivered agent send goes back to its sender
- Paused tiles look frosted, with a snowflake by the name, in every design and theme
- Stage board, part 3: Done folds to one line, and Later items
- Drag an agent onto a stage board to add it, and off to take it off
- Readouts move to the gallery's end, so the tile shots stop moving
- A first prompt left unsent retries for about two minutes, flags its orchestrator and shows in ls
- Memory folds what doesn't fit, lists cut to whole rows, clear step dots, Done in the steps full view; note bubble edge at 3:1
- Reading view B: long docs get a contents rail, a decision card and folded findings
- Zone issue pickers filter by project and milestone (Linear and GitHub)
- A zone's stage board: Doing as live bands, quiet cards for the rest
- Settings rows say plainly what they do, and the background service can be restarted
- Spine, a zone layout rule: the lead at the left, a band per ticket in kept columns

## v0.6.24 (2026-11-14)

- Agent notes as a speech bubble from the agent's face, with a line budget
- Any agent acts on any agent but the user's hand-started ones: no orchestrate switch, scope or rank
- Queues, memories, steps and to-do lists resize and scroll inside, and steps open in full
- Tethers off by default behind View › Show Tethers; a crew frame shows only while its orchestrator is focused
- A paused, ended or crashed agent's window shows its last Claude screen
- Give a running agent a role, orchestrator among them, from its tile menu, the CLI and MCP
- An orchestrator reaches any agent an orchestrator started, and a crew goes any depth
- A folded zone moves and sits beside other zones by its folded size, not its full size
- A tile's footer folds again when its pill or button changes; the GitHub zone test expects what the tile shows; the gate keeps its failure output
- The menu bar names the selected agent's submenu Selected agent
- A resumed Codex conversation redrawn above its composer is never read as that composer
- A web tab's address row keeps what is typed, and a loading page can't take the keyboard from it
- Build the Linux app in Docker with pnpm package:linux, and smoke-test the installed .deb

## v0.6.23 (2026-11-13)

- The Classic tile says what an agent is for and what's true now
- Flake sweep: steady the web-tab login test, harden the Simplified notes shot
- The chat controls move up beside the Terminal and Activity tabs, freeing the strip
- The tile menu leads with what each state needs (M3)
- agent-board new --description sets an agent's purpose as it starts
- Classic chat shows Claude's plan approval in Claude's words
- Record Claude Code's start-up screens and test readiness detection against them
- Answer Claude's question dialog and plan approval from the board
- A removed orchestrator's crew stays orphaned from it, and another orchestrator may take it over
- Zones are only logical groups: an agent can start agents in any zone and any repo
- A crew member's needs_you wakes its orchestrator at once, a burst as one message
- An orchestrator asks to remove tiles it didn't start, and the user allows or denies the batch in one prompt
- register the two menu-bar IPC channels in the allowlist test
- stop exporting three menu-bar names that only their own files use, so knip passes
- drop a ticket ID from a tokens test comment, so the release leak check is clean
- The full menu bar: File, Edit, View, Agent, Project, Window and Help
- Every theme's drawn palette is a snapshot, so a colour that moves fails by name
- an arrange by role or state removes the lane labels and unedited notes an arrange by issue made; the zone map lints a stranded label or note

## v0.6.22 (2026-11-12)

**Rolling back:** this release changes the database in a way older versions can't read (`0089_queue_kinds`). It backs the database up first. To go back to an older version afterwards, restore that backup: see [Rolling back](https://github.com/GarethCa/agent-board/blob/main/docs/rolling-back.md).

- maximised-window spec turns on reduced motion before its first step
- A zone keeps a layout rule (Lanes by ticket), and a tile placed by hand stays put
- ⌘K: Needs you and Recent side by side, agent descriptions, labelled match snippets and prefix filters
- Park a thought: ⌘⇧P puts a line at the back of your queue
- Queue model: kinds by audience, headline and body, done notes, later and skip
- Memory card redrawn, with a full-screen view for documents, facts, history and readers
- Closing the daemon cancels pending delivery timers, so no late Enter reads the closed database
- Agent tile title gets the room: buttons show only on hover or focus, in Classic and Simplified
- Overview window: a column per project, agents by work category, search, filter and sort
- Code maps name every big file, the usage ADR is 0025, and the domain doc matches the repo
- Unit and end-to-end tests pass on Linux again
- The Captain's pane pushes in from the side instead of covering the board

## v0.6.21 (2026-11-12)

- Zone to-do popover, the To do tab, and the clipboard look
- Save clocks as templates, for the user and agents to start new ones from
- Clocks hibernate, close or leave idle their agent after each run
- Fix a doubled word in CONTEXT.md's Lead entry
- A unit of work includes the agents an agent started, never its lead
- Characters: an agent's own face and prop, and who set its pose on hover
- Memory documents listed by title, readers counted, stale entries confirmed
- Agents set a work category; the board guesses one for the rest
- To-do lists: agents remind the user, who ticks them on the board
- Fix three e2e flakes: a hover card's box catching clicks, a stale Settings radio, a garbled shell line
- Wait for the pushed-commit search to settle before counting it
- Say on the tile when the board hears no hooks from an agent's session
- Agents hear about the zone's memory and queue when it matters

## v0.6.20 (2026-11-11)

- An older build backs up, opens a backward-safe newer database, or names the backup and restore command
- Rpc test's credential fixture no longer trips the leak check
- Flake sweep part 4: tests wait on what they read, not on a lucky order
- A bug's error reaches the app as a plain message, its detail in the daemon log
- ⌘J / F6 / ⌘Esc out of the terminal, and one ordered Esc ladder
- The MCP wait tool waits for a crew, as the CLI does
- Settings turns the quiet tile's hidden parts back on, one switch each
- Log each step of a send in daemon.log, by a short id and its length
- A zoomed terminal fills its pane on all four sides, keeps its shape and doesn't jump as the zoom settles
- The quiet agent tile: time in its state, progress, next run in words, and the rest to hover

## v0.6.19 (2026-11-11)

- ⌘K's accessible names say it finds settings too
- Hand an orchestrator's crew, notes and clocks to another; arrange reuses a lane's label and note
- Flag an agent whose check-ins keep skipping as it is still working; count skips in schedule list; timestamp daemon.log
- Draw code in the Captain's panel in the board's code colours, and keep the panel inside the room Edge rules leave
- Item events reach an agent's connection only for items in its scope
- Show the sidebar footer with technical details off
- Flake sweep part 3: wait on settled state in the tests that failed gates on 10–11 Nov
- An agent tile's menu, grouped, from ⋯ and right-click
- check:pr --quick runs the static checks and selected unit tests, prints one short table
- Fold a zone from the board: the chip, the Fold button and the menus
- The board draws each crew's card, with the user's own stops on it
- Check the account name and keychain path before a keychain write
- Agents find code cheaply and keep to a test budget
- Flake sweep, part 2: wait out the menu fade and the tile state before the shot
- ⌘F finds in a Markdown document, a doc view and a web tab
- Characters: agents set their own pose (set_status character, status set --pose)
- Zones can be folded in the daemon: zone.fold pauses what can pause, zone.unfold wakes only when asked
- Crew card, daemon half: the board keeps a card for each running crew, written from the crew's own record
- Drag the shelves' resize handle out from their rail to open them again
- A zoomed terminal's coloured rows reach the edge of the grid
- A long message reaches Claude as plain text in small pastes and shows in full; an agent's long message shows as the agent's
- Flake sweep: slider Escape save, header spec menu wait, steps seen wait, clock layout

## v0.6.18 (2026-11-07)

- Light agent notes are beige, not grey
- Keep terminals off screen, as a setting off by default, so coming back to a zone need not rebuild its panes
- A green full check counts for the tree, so a release of already-tested code needs no extra full check
- Characters: terracotta in Simplified
- Shelves is Classic's default sidebar, Shell's word is back, tiles 800 px or narrower open on the rail
- Terminals stay sharp at every board zoom and on Retina
- Characters, part 1: a character on every agent's tile, picked in Settings as Off, Bean & Block, Pebble or Pixel

## v0.6.17 (2026-11-06)

- Steps, Memory and Queue in the toolbar's add menu, Classic and Simplified
- Sections of the agent sidebar fold, and stay as they were left
- The details strip listens only to its own crew, not every agent
- An agent expanded on the board shows its shelves, as its window does
- Simplified look: a fainter zone tint, no dots on the desk, the Captain as plain text, the Needs-you pill without orange
- A steps card's -> link opens from the card, Needs you and the agent's window
- Tooltips and hover cards mount on first hover or focus, not with every tile

## v0.6.16 (2026-11-06)

- Profile the slowest test files; tempRepo copies a template, and test runs share a Node compile cache
- An orchestrator's tile keeps its chips inside it, folding the rest into +N
- Sidebar, part 4: rail and peek, and Shelves replaces Simple
- An orchestrator can change a running agent's reasoning effort: set_effort and agent-board effort
- A resume after a restart says nothing, instead of a red 'Relaunched after a restart'
- Crew prefabs, slice 4: New agent's Crew, the crew library, one prompt box, right-click and ⌘K
- Sidebar, part 3: Made, Crew and Setup rebuilt, pins on the page, controls in the header
- Guard the menu template's accelerators and the terminal's keys from the board

## v0.6.15 (2026-11-06)

- Steps, part 4b: answering a steps card from Needs you and the agent's window
- Sidebar, part 2: shelves opening on the agent's own page
- Crew prefabs, slice 3: the flow editor, with its diagram, inspector and the flow in words
- After a failed full check, check:pr --recheck reruns only the failures and what the fix touched, reusing the rest
- Hide the gallery page's scrollbar so full-width gallery shots stop including its thumb
- Queues, part 4: hand a job to an idle agent, tickets on takers, drain, and the user's queue with Needs-you rows and a focus view
- The Simplified design uses Classic's colour palette
- Steps, part 3b: the quick ask on the tile, and Put on the board
- Claude's question tool shows as its questions in Needs you, never as a permission with only Allow
- Queues, part 3: the queue card on the board, folding to its ticket icon, with a peek to reorder and finish
- Crew prefabs, slice 2: the running crew, its loop and round count
- More board background options: fine and large dots, lines, isometric, paper, vignette, plain
- Review… opens the terminal; steady the inbox and panel e2e specs
- A zone can lay out its work in clusters: each ticket's tiles together, what needs you first
- Memories, part 2: the memory card on the board, folding to its brain icon, with a peek to search and edit
- Crew prefabs, slice 1: the .crew.json model, one app-wide library, prefab export and import, and new --prefab
- Steps, part 2: the steps card on the board
- The Captain's chat follows the app theme, and an agent's chat can be light
- Sidebar, part 1: agents write their own page from blocks, with curated icons and tones (CLI and MCP)
- Migration 0072 deletes the events on the reviewer edges it drops, and a guard checks every migration does the same
- Memories and queues: the model, the CLI and the MCP (no board UI yet)
- The crew outline holds exactly the orchestrator's crew in its zone, in parts round other tiles
- Light agent notes stand apart from agent tiles as clearly as in dark
- Steps, part 1: steps cards in the daemon, with the agent's steps commands
- Terminals draw with xterm's WebGL renderer, with a DOM fallback, a 12-context budget and a Settings switch
- Agents take a reasoning effort: at start, from Settings, and changed live between turns
- The Simplified Needs-you list in sections, with Accept changes and Problems, one row pattern
- Gates start with a one-second pre-flight on the merged tree and stop early when it or a quick check fails
- The Captain, and any agent a clock messages, is resumed after a restart
- Starting a reviewer no longer draws Send edges, and Send says how it went
- Clear the minimatch denial-of-service alert for tooling that can take minimatch 11
- A zone can lay out its work on status shelves: To do, Doing, Waiting, Done, with stacks and the lead pinned top-left
- Pasting an image into an agent's terminal gives the image to the agent
- A session window's ⋯ menu has Maximise, and a setting can open it maximised
- Agent notes carry a small robot icon, so they stand apart from people's notes
- A first message to a Codex agent started with no task is held until Codex is up
- A Dock setting: show everything, only what you pin, or off
- Trim fixed test costs: one scene per theme for the chat shots, a start-limit override
- The board menu opens with only Zones expanded and remembers each section
- Many-agents perf spike: panes rebuilt on return and every agent change redrawing every tile; benchmark, findings, plan, two measured fixes

## v0.6.14 (2026-11-04)

- check-pr's new comments use wording the release leak check accepts
- the scanner list tests pass in the release, which drops the release tooling
- check-pr imports the release config by a non-literal path, so the release's knip passes
- Flake sweep: a zone tab at the edge of fitting no longer crashes the renderer, and the tests that kept needing retries wait for what they need
- A notification click never opens a second window
- Pacing by usage is removed; an audit lists other bloat
- The Codex interrupt handoff test no longer depends on hook start-up speed
- Markdown in an expanded tile selects and copies, and only the Edit button opens the editor
- A release reuses a green stamp across a small, safe follow-up commit
- The Captain's panel offers Resume or Wake for a Captain a restart stopped or paused
- Screenshot tests run on several workers: visual.spec.ts split by surface
- Claude's permission prompts stay answerable in Needs you until settled, not only for 20 s
- check:pr picks suites by blast radius: desktop core skips the daemon suite
- The web tab's camera check accepts a machine with no camera
- The agent window's sidebar sits on the left
- Emoji take two columns in the terminal, so text after them lines up and links stay clickable
- check:pr runs the tests that scan the repo from a scanner list
- Resume tells agents a restart cut off mid-turn to carry on
- check:pr runs knip in stage 1

## v0.6.13 (2026-11-02)

- The Simplified agent window's header gives the name the room and shows its controls on hover or focus
- tickDelay stays module-private (knip on main)
- The docked pane runs full height over the minimap by default, and its bottom edge drags up
- The live Thinking timer ticks in tenths of a second
- Simplified agent notes use Classic's tab naming their agent, with no side stripe

## v0.6.12 (2026-11-02)

- The agent pane's sidebar is simpler, and a setting offers it outside the Simplified design
- Agent notes look clearly like notes, not agents, under the Simplified design
- Box select sits with Select and Hand in the Simplified toolbar, not the Draw menu
- A crew member at its prompt reads Working with its orchestrator, not Needs you
- Test gate speed spike: what the gate catches, where the time goes, and 3 processes workers under load
- Zones keep their colour under the Simplified design, and theme-pack colours really show
- Settings looks finished, and the board menu keeps a few quick settings
- The chat's live timer counts whole seconds and shows the precise value when the step ends
- The docked pane ends above the zoom bar and minimap, which stay put
- Arrange packs a zone from its top edge, leaving no empty band above
- Agent notes show the day as well as the time they were updated
- A ticket-like name in a test fails the unit tests, not the release

## v0.6.11 (2026-11-01)

- The permission test's pushed branch is not named like a ticket branch
- The Simplified design honours the chosen theme pack and accent
- Settings opens as an overlay when the main window is full screen
- Agent notes become cards with a linked byline, and stickies stay exactly as they are
- Permission prompts are answered in the pane, in plain English
- Tabs stay as capable as today, drawn as light, worded tabs

## v0.6.10 (2026-11-01)

- The ⌘K windows test's branch is not named like a ticket branch
- The inspector test measures the Work group once the window holds still
- "Since you last looked" shows what got done and what's up next
- Notifications look like macOS banners, with one "Notify me when" choice
- First run introduces the Captain and gets Claude ready in two steps (Simplified design)
- The usage popover shot masks its refill times in a fixed box
- Shell tiles, folded chips, expanded tiles and start tiles match the calm tile
- Questions and plans are answered in the pane, where you type
- The Timeline view shows the run as a rail, with a "Show the conversation as" setting
- Usage sits in the Simplified toolbar as numbers, with the bars a click away
- ⌘K lists open and minimised windows first under the Simplified design
- A project shows as a coloured dot and a well, and every zone feature is in its right-click and ⋯ menus
- The composer's extras live behind one + menu
- An agent's details become a short grouped inspector under the Simplified design

## v0.6.9 (2026-10-31)

- The Simplified board and docked-pane shots are retaken with the calm tile
- check:local gives the visual suite 20 minutes, now it runs over 100 shots
- The agent-message bubble uses the semibold weight token, and the token test knows its --sender variable
- The chat shows an agent's message as its own bubble, from the sender, never as the user's
- An agent's tile is a calm tile under the Simplified design, with its window controls always shown
- Needs you and the Captain open one docked pane, each on its own side
- An agent's window has one header and switches between Chat, Timeline and Terminal
- Messages another agent sends carry a sender mark, read back into the chat entry's from
- Settings can be searched, and ⌘K finds settings too
- The toolbar keeps today's islands, with fewer buttons in each
- Agents, shells and zones take their menus from one model
- New agent and new zone open as tidy sheets
- Every agent shows one of six statuses, as a glyph and a word
- Settings spec follows Simplified-only controls, and setClickOpens closes the Settings window it opened
- An empty board offers three starter cards under the Simplified design
- Sends to a busy orchestrator are queued, and any orchestrator may message the Captain
- Dialogs keep today's confirmations, drawn in the Simplified design's language
- Connections keep today's rails, restyled in the Simplified design
- One Show technical details switch adds the technical layer back under the Simplified design
- Settings is its own window, with a sidebar of seven collapsible groups
- The Captain is the orange Claude character in a pirate hat
- Flaky specs wait for the view to settle and for the ripple they watch; release PR tests get a timeout sized to their git work
- The app menu gets About, Settings… (⌘,) and Check for Updates…
- Board view settings are kept where every window hears them
- A Simplified design setting switches the whole app to the new look
- A send left typed but unsent says so, and orchestrators can send --submit or --clear the draft
- Agent and shell tile controls stay visible at rest
- Arrange gets masonry and treemap layouts, available by name
- Web tabs keep logins in one shared session, with private tabs and Clear browsing data

## v0.6.8 (2026-10-29)

- Arrange gets an opt-in wrap layout: lanes wrap their tiles onto new rows after 4
- The usage pill moves out of the toolbar into Settings, with an option to show it beside the zoom controls
- An unsent or undelivered flag hidden by the agent's own flag stands again once that flag is cleared or read away
- Messages queued for an agent not yet up survive a daemon shutdown, shown with Resend after the restart
- Flaky tests wait for what they need under load: stop-tree, clock layout, board menu, terminal focus, note size

## v0.6.7 (2026-10-29)

- The quiet-net tests wait up to 10 s for the net's log line, which a loaded full run can take more than 1 s to write
- The kept-terminal flag reads location only where there is one, so tests that import the terminal pane under node load again
- README screenshots show the zone priority chip and the chat's live states
- The chat shows Claude Code's live states, in a style the user picks: cards, timeline rail or status line
- Rendering deep dive: terminals are rebuilt as they come into view; a benchmark, ranked findings and a kept-terminal prototype
- An agent whose turn ended takes messages when Claude says another session needs input
- Every Claude launch waits for its session before anything is typed; a message left unsent flags the user
- wait takes a duration for --timeout, documents exit 3 on a timeout, and the MCP wait tool returns timedOut
- update:app restarts the daemon and resumes its sessions, and the app never renders another build's daemon (no more blank window)
- Time assertions pass under a 12-hour locale: pin doc-view's clock, let the e2e delivered note carry AM/PM
- A sent message shows in the chat at once, the transcript is pushed instead of polled, and a pasted block folds
- The Captain sees 5h and weekly usage, and paces work by the user's zone priorities (opt-in)
- A long message is pasted at an agent's prompt, so Claude keeps all of it; a resumed agent is shown to sit idle
- A zone can trust its folder, so new Claude agents there skip the trust screen
- An agent stays at its prompt when Claude compacts while idle, and a lost Stop no longer leaves it running

## v0.6.6 (2026-10-28)

- An agent may reply to an agent that messaged it, even outside its scope
- Agent notes keep a size the user gives them (drag or note edit --size) through arrange and restart
- Claude's trust screen flags the user with Trust folder, the first prompt types itself once Claude is up, and messages queue until then
- MIN_CHAT_HEIGHT stays module-private (knip on main)
- The README screenshot generator's fake claude picks its scenario by worktree folder
- Answer a permission prompt from the Captain's panel, and pin that a loose agent's prompts reach the inbox
- The Captain's panel no longer scrolls sideways, resizes and folds, and ends above the dock
- Keep Codex agents' first prompt off argv: typed once Codex's screen shows its composer up
- Place beside an expanded tile where it is drawn, arrange the crew's clocks on the top row, and lint a zone with an empty band as mostly empty
- The stacked-agents rail shot waits for the tiles, zone and rail line to hold still before it fits and shoots
- Arrange measures off-screen notes in a hidden element, a refused arrange keeps a size the user set, and Esc closes the board menu
- Demo mode in the app hides dev chrome, scripts the camera, draws a cursor and grows hand-offs
- A new migration no longer hides behind Vitest's cache

## v0.6.5 (2026-10-26)

- Bump node-pty so each terminal stops leaking a PTY on macOS (fixes posix_spawnp failed)
- Pin the lane note test's crew lines so their turns ending can't rewrite the note mid-test
- Agents start in a new folder or a brand-new repo (no git, or no commits yet)
- Arrange and the zone map use sizes the app measures: notes as tall as their text, things where they're drawn, unmeasured when no window is open
- Bump dev tooling: vitest 5.0.5, eslint 10.13, typescript-eslint 8.72, @types/node 26.6.5
- The gate drops agent-board's own FORCE_HYPERLINK with its marker
- SPINNER_FRAMES stays module-private (knip on main)
- The demo welcome test uses the leak rule's fake home paths
- Demo scenarios in the fake harness that look like Claude Code and Codex

## v0.6.4 (2026-10-25)

- SessionStart is a command hook, since Claude runs no http hook for it

## v0.6.3 (2026-10-24)

- Type the first prompt only on SessionStart or Send, show the trust-screen hint, flag a stalled one
- Spacing per zone (Compact / Normal / Roomy) from the zone tab's ▾, Roomy by default
- Keep Claude agents' first prompt off argv: typed at the prompt once the session is up
- Arrange the board: zones in rows a gap apart, loose tiles below, one undo
- agent-board doc --plan presents a plan from the shell; the decision comes back at the prompt
- Clickable links from Claude: a setting, on by default (FORCE_HYPERLINK)
- The colour picker shows each distinct colour once (alike slots fold into the first)
- Patch undici, fast-uri and zod in build tooling

## v0.6.2 (2026-10-24)

- Arrange lays lanes out in pixels: own widths, exact rail room, rows as tall as what they hold
- agent-board zone screenshot / MCP zone_screenshot: a PNG of a zone from a hidden window, terminals hidden, with a lo-fi style to compare
- Zone map lint sees gaps between lanes, far labels and a mostly empty zone
- keyboard spec waits for the saved windows before reloading
- Pasting Mermaid draws a diagram, a selection copies as Mermaid, and agents get diagram add and export
- A web tab says when its page asks for a passkey, and offers the page in your browser
- Bump electron to 44.9.3 (certificate advisory)

## v0.6.1 (2026-10-24)

- Arrange respects expanded tiles: lanes keep their own widths, new crew lands in its lane, turned items stay clear
- An agent's sidebar lists every document it showed, and an agent can pin a file, a link or a note there
- Plan card baselines show the Captain button, renamed from Master after they were taken
- Shapes, text and connectors use the theme's twelve colour slots, with tinted fills, Accent on Tile and # for a fixed colour
- Tethers route round a tile a tile gap from their note, at half the clearance where the whole doesn't fit
- The board master is the Captain
- Plans can be edited before approving (Approve with my edits), and a plan card on the board opens the decision
- A starting tile fits: name, current step and harness, the rest folded into +N
- An agent in a group with no repo runs in the group's own folder, outside git
- Agents draw and read diagrams: shape and connector tools, and the board read shows a shape's sections and a connector's relation
- A document card resizes by dragging its sides, and keeps its size through the slim bar
- A note added near an expanded agent tile lands beside it, not under it

## v0.6.0 (2026-10-23)

- A sturdier, faster release: retries for flaky e2e and visual tests, and reuse of a green main run
- Visual shots that show agent notes take the zone-tinted tab, and the expanded-crew shot waits for its zone
- The expanded-crew baseline shows the zone at its grown size
- An agent note's tab is a tint of its zone's colour, neutral when loose
- The on-command robot shows on an expanded tile too, from one shared component
- Release blockers: shape stroke tokens are allowed, agent-state baselines regenerated, changelog escapes \<
- Class and Interface shapes have name, attributes and methods sections, typed in one by one and grown to fit
- The zones pill brings its current zone back only when the window is resized, so it no longer snaps back while browsed
- Connectors take a class diagram's ends, a dash, a label at each end, and a Relation picker
- A built-in board master: ⌘⇧M panel and pinned tile that routes work to zone orchestrators
- README screenshots and feature list show the week's work
- Agent notes grow to show all their text, and arrange spaces lanes for them
- A zone grown round its crew's old places shrinks back to its saved size, and the arranged-crew shot fits once the crew holds still
- Continue on credits for a rate-limited agent: tile menu, pill button, agent-board continue and MCP continue_on_credits
- Pause an idle agent (hibernate) and wake it by Wake, a message or a hand-off
- Agent-note tethers and issue-card lines route round other tiles, like arrows
- The Ask Claude spec measures the shapes as drawn, grown to fit their text
- Agents show Markdown and HTML documents as a Doc tab and a board card; the user's edits write the file and tell the agent
- OSC 8 hyperlinks in the terminal open as other links do
- Drop three exports nothing else uses, so knip passes on main
- Schedules are clocks on the board that message an agent or start a fresh one
- Arrows and edge-rules baselines show routed lines and the new style bar
- The orchestrator ADR keeps \<branch> in code, so markdownlint passes
- Test branch names are neutral, so the public release check passes
- Arrange lays a zone out in lanes, prints a zone map, and can arrange by itself
- Expanding a loose tile pushes its neighbours as blocks, as in a zone
- A shape grows to fit its text, with align, font size and mono
- Agents write their own sidebar: PR, crew and hand-off doc records, guesses as the fallback
- Elbow and curved edges route round the tiles between their ends
- An orchestrator in a dirty or off-branch main checkout warns in New agent and on its tile
- Tiles show when an agent waits on a background command, instead of looking idle
- The chat-view e2e takes the tile back expanded when its session window closes
- A board change with nothing left still sets the nodes, so a Shift-click on a zone's body deselects it again
- The Tidy-with-an-expanded-tile e2e fits the view before it measures the tiles
- Restore the review chip on an implementer's tile, lost to a duplicated folded chip
- e2e waits for a start to finish only where it reads the agent, so the starting-tile and trackers specs pass
- A View popover in the zoom bar, a third crew look (Off) and ⇧C to cycle it
- Drop the unused isQuestionNode export, so knip passes on main
- A queued answer never types into a dialog, and a mid-turn Enter is confirmed at the turn's end
- Terminal / Chat switch in the pane strip, in the expanded tile and the session window
- The web tab's dev-server dot uses a font-size token, so the tokens test passes on main
- Agents can put a question on the board as a card beside their tile
- A new web tab opens blank with its address bar focused, listing local dev servers
- A new agent's tile is on the board at once, showing its start's steps
- Expanding a tile pushes what is right of it right and the rows below it down
- Needs you lists what agents explicitly flag, and crew flags go to their orchestrator
- ⌘-click links in the terminal view: web tab, ⌘⇧-click the browser, wrapped URLs
- New agent in a group has a Repo field; Orchestrator is a role with a Checkout row
- Tiles say what the agent does, not its last message; orchestrators set their crew's status
- Double-click on a tile's name opens it; a slow click on a selected tile's name renames
- Hand-offs confirm their turn started, press Enter again, and show one never sent
- Zones pill and dock share the bottom bar and both scroll
- Agent notes are a dashed card under a NOTE tab
- A click through a maximised window only minimises it; closing it restores an expanded tile
- Retry a failed worktree removal and stop the agent's whole process group
- Board pan keeps its momentum over terminals and other scrollable surfaces
- Friendly errors for partial Linear and GitHub answers, and the Linear Add zone screenshot back
- Reveal a session's folder in Finder instead of opening it

## v0.5.3 (2026-10-19)

- Switch to FSL-1.1-ALv2 and add a contributor licence agreement
- The social preview shows a mini board: agents in three states, a hand-off and a note

## v0.5.2 (2026-10-17)

- A shorter README: a visual front page, with the full tour, install notes, quick start, FAQ, troubleshooting and how it works under docs/
- sharp 0.34.5 → 0.35.5, fixing three high-severity advisories in its bundled image libraries
- sprintf-js is no longer pulled in by the build tooling (global-agent pinned to 4.1.3)
- Neutral wording throughout the docs and changelog
- THIRD_PARTY.md lists the bundled fonts and their licences
- The app's package.json carries the release version
- Each release gets a GitHub Release with its notes

## v0.5.1 (2026-10-16)

- quitAndWait lives in its own module; popover-keys waits for focus and retries Escape until the popover closes
- One key registry, the Extended keyboard shortcuts setting, and the ? / ⌘/ cheat sheet
- A setting for Claude's context compact window, off by default
- Give each Vitest project its own groupOrder; board-mcp test waits for the progress update
- Five load-only flakes wait on the state they act on (rotate, board-scroll, tab-moves, tile-chip-overflow, pull-requests)
- pnpm package installs the app; pnpm update:app updates a public checkout
- Keyboard conflict fixes: Ctrl+I and Ctrl+- stay the terminal's off macOS, no app reload or board close by accident, no single keys inside popovers
- Theme picker behind a Theme… popover; pick a family and the mode picks its light or dark theme
- daemon.log says how each agent's session ended
- Link a reviewer to the agent whose branch it reviews
- The status-set e2e expects a waiting tile's last message, not its status line
- A new agent shows starting, not idle, until its first turn begins

## v0.5.0 (2026-10-16)

- agent-board restart --fresh starts a new conversation in an ended agent's own tile
- new --no-template sends exactly the orchestrator's prompt, and new says which role template it applied
- A finished tile drops its stale progress line
- Arrow shaping: handles near the pointer, ends moved onto other objects, a bow handle on curves
- Arrange's cluster note is an agent note saying where the work stands, not the prompt
- Ask Claude about a selection: an agent reviews the picture and diagram, and its answer lands beside it with suggested edits
- Closed agents fold to chips on the board
- ⌘K is a Spotlight-style switcher from any screen, a terminal too
- Crew events and a finished signal: watch, wait --until finished, status set --done
- A PR chip no longer shifts a tile's rows, and the dock stays between the zones pill and the zoom bar, scrolling when full
- Arrange makes no PR cards and leaves a rail's room between linked tiles
- The board follows the branch an agent's worktree is really on
- Make the public repo ready to go public: settings script, package metadata, CI proposal
- Agent notes: a board item of their own for what agents write, as a document or terminal card
- Refresh the theme-pack baselines for the Shape button
- A test stuck in a loop is killed and named, runs stop with their starter, and gate stages have time limits
- Thirteen theme packs, picked in Settings, every one at WCAG AA
- 42 diagram shapes, a shape picker under Shape (S), and / to insert one at the pointer
- Arrange keeps the grid, an implementer before its reviewer, ticket labels and edited stickies; moves make room
- Touching an open session marks its new ask seen, so the needs-you count drops
- A custom role carries a name (designer, researcher…) shown on its tile, with zone templates and the app's default roles
- Keep the Mac awake through a gate, and say when it slept; bound sync launches in tests
- An orchestrator restarts an ended agent in place (agent-board restart, MCP restart)
- Linked agents as one rail, the latest document riding it
- Serve the board MCP to Claude agents from the daemon over HTTP, not a stdio process each
- Refresh the expanded-crew baseline now Open PR is gone
- An expanded tile keeps a crew in its frame, moving the crew as one, inside its grown zone
- Remove Open PR from the expanded tile and session window headers
- Vitest worker counts come from cores, load and process headroom
- Show or hide connections on the board: all, hand-offs only or none
- Box select: Shift+drag or the Box select tool (B) draws a marquee inside a zone instead of moving it
- An ended agent's tile says it ended in its pill, with Restart in its hover corner and menu
- A tile shows the PR its agent pushed to, even on another branch
- Tiles pushed clear of an expanded tile stay fixed to the board as it pans
- Orchestrators organise their zone: move tiles, groups, arrange the crew into clusters, signed notes
- Edges made without sides pick them from where their tiles are, and run side by side without crossing
- macOS line-editing keys work in terminal panes
- Tests and gates ignore an enclosing board's AGENT_BOARD_* variables
- The board menu's sections scroll when its zones run past the window
- Restarting, resuming and deleting an agent move out of createAgentHost into agent-lifecycle.ts
- Anchor the .agent-board/ ignore so knip passes in worktrees under ~/.agent-board/
- Starting an agent and launching its harness move out of createAgentHost into agent-spawns.ts
- How hooks become an agent's state moves out of createAgentHost into hook-states.ts
- Hand-off delivery moves out of createAgentHost into deliveries.ts
- The context menu and the board's keys move out of BoardView
- Expanded tiles and the session-window glue move out of BoardView into two hooks
- Board data and incoming pastes and drops move out of BoardView into two hooks

## v0.4.0 (2026-10-15)

- Gates test waits for the token line, not the echoed command's :end
- Public README and screenshots for v0.4.0
- Edges: Arrow-or-Hand-off on agent-to-agent drops (⌥ skips), Edge rules in four sections, bendable lines on any side, collapsing labels
- Governance loosened as reviewed: user-side callers orchestrate, peers steer, children may orchestrate (depth 3), draft PRs from agents
- Agents with no conversation start fresh on resume; Shift+Enter and Restart follow a harness run in the fallback shell
- The fake harness's tool timeout counts from the call, not the MCP server's start
- One e2e run at a time across the machine, fewer Playwright workers under load, and leftover test processes reaped
- A session window never reaches under the macOS traffic lights, windowed
- README screenshots space out agents so edges, arrowheads and the Edge rules panel read clearly
- Tile footers and New agent's chips stay inside their edges, with a +N fold
- Launch the harness by a resolved absolute path, so claude set up only in .zshrc is found
- Agents ask questions and present plans: one-click answers in the inbox, and a Plan tab with a locked-down HTML view
- Model and role when starting an agent: chip menus, zone role templates, detached reviewers and tile badges
- Every zone can be deleted, with ⌫, the context menu and its ⋯ menu, and undone
- Add zone uses your local copy (Use my copy…, Find my local copies) and gets a File browser tab
- Merge gate in the app: a Gate tab, Open PR and Merge in the window header, and Approve for others' PRs
- README screenshots for panes, the PR tab and the web tab; text for the pane model and dragging tabs between windows
- Drag tabs to, from and between pop-out windows on the pane model
- Web tab: a locked-down view of a local dev server or https page, as a tab in a pane
- Native PR tab: a pull request's description, checks, diffs and comments, with confirmed Approve and Merge
- Break-it minors: split minimum, the seen pill everywhere, long names, zone rename undo, one IPC listener, keyboard paths

## v0.3.0 (2026-10-14)

- Deleted agents' windows close, dead controls go, and Dissolve asks first and can be undone
- Session windows lay tabs out in panes, each with its own tab strip
- Tiles resize, and a long task never pushes the branch or footer off
- One pass-through helper for the main-process IPC handlers, and a test that pins the channel set
- Remove dead paths and unused options; add a CLI ↔ MCP parity test
- Shell tabs close (×, middle-click, ⌘W), and Chat works when tabs exist
- Agents hand off explicitly over their edges, and orchestrators can wire their crew with edges
- Drag tabs and panes between session windows and the board, and a shell tile onto an agent
- Shell tiles get tabs too, so every session window works the same way
- Each staged public release's README describes only what that release contains
- Any window showing an agent's own pane marks its ask seen: one hook for ‹ ›, restored windows, app focus and shell tabs
- Refresh the README screenshots; add an orchestrator crew frame and an agent's shell tab
- Shell tabs and splits inside an agent's session window, and a shells chip on its tile
- Tests run with a scrubbed git env and fail if this checkout's core config changes; check:pr catches bare ticket IDs
- Text boxes resize from any edge or corner, with a font size control
- A click on onboarding's Back to setup pill no longer minimises the sign-in window first (a regression broke the first-run e2e)
- Opening a needs-you session marks it seen until it asks again
- The session window fills the board, and a size you choose scales with the screen
- Orchestrator UI: a per-zone switch (on by default), crew frames or from-chips, and an Activity tab
- A click on the board outside a session window minimises it
- Tile hover row is Expand · Pop out · ⋯ again, Delete in ⋯; e2e for ⌫ and the hover row
- The session details strip opens collapsed
- 16 zone colours and a fill-opacity slider per zone
- Zones drag by their header or empty body, and the header always fits the zone
- Recorded Linear fixtures carry fake UUIDs only, and the recorder and leak check keep it that way
- A project zone only takes issues from its own project
- Orchestrator control API, phase 1: agent-board new, send, wait, read, close and interrupt, for agents allowed to orchestrate
- E2E runs three tests at once, plus the headless follow-ups from the #102 review
- Delete works on every session tile, with one combined confirmation for a multi-select
- The hover test waits for the tile to settle in its state before measuring its parts
- Tiles sit straight; a Rotate tool for board items; the repo picker keeps Start inside its card
- Release pipeline hardening: pre-rename leak check, binary scan, ID spellings, and a leaner release

## v0.2.0 (2026-10-14)

- The agent-board CLI and a stdio MCP: every session on the board knows its zone, tiles and edges

## v0.1.0 (2026-10-14)

- Initial public release.
