# Tour

## Answer agents without hunting for their terminals

The **Needs you** pill counts agents that are waiting or want permission. Its popover lets you answer a question, or allow or deny a command, right there. Tiles that need you get an orange border, and macOS notifications bring you back. **Settings › Alerts** can also send notifications to ntfy, Slack, Discord or a webhook of your own, for what you choose: agents that need you, finished work, stuck items and merges.

It lists permission prompts, questions, plans, and flags an agent raises with `agent-board needs-you "<reason>"` when it is blocked, ready for review or needs a decision, oldest first and each tagged with its kind. A turn ending alone is not one, though **Settings › Alerts › Needs you list** can list those too. An agent that another agent started flags that agent instead of you ([ADR-0016](adr/0016-explicit-needs-you.md)).

An agent can also ask you through the board: a question with a button per answer (or a reply in your own words, or Skip), or a plan for you to approve, send back with comments or reject, which opens in a **Plan** tab with its versions. Its call waits until you answer; nothing answers for you, and an HTML plan runs offline in a locked-down view of its own ([ADR-0014](adr/0014-questions-and-plans.md)).

<p align="center">
  <img src="assets/screenshots/inbox.png" alt="The Needs you popover listing a waiting agent with an answer box and two permission requests with Deny and Allow buttons" width="760">
</p>

## Zones and groups

A **zone** is a tinted region for a project: a git repo, a folder inside one, a GitHub repo agent-board clones for you, or a Linear team. A **group**, drawn dashed, is a zone bound to nothing yet. Each agent is a **tile** with its name, branch, state and last message, and its subagents perch on it as small characters while they work. Stickies, text, shapes, images, link cards and connectors let you annotate the board like a whiteboard.

Scroll pans the board in any direction; a pinch, or ⌘ with the wheel, zooms it. ⌘+, ⌘− and ⌘0 change the interface size, or, with a terminal focused, its text. Double-click a tile's name to rename it.

When you add a zone for a GitHub repo you already have cloned, it can use that copy (**Use my copy…**, or **Find my local copies**) instead of a fresh clone, and the **File browser** tab picks a folder that isn't listed. Any zone can be deleted, with ⌫, its context menu or its ⋯ menu, and the delete can be undone.

When you start an agent, the chips beside the task pick its model and, optionally, a role: implementer, reviewer, follow-up reviewer or custom. A role starts the agent with its zone's role template, filled in, and shows as a badge on its tile. A reviewer reads a branch on a detached checkout, so it has no branch of its own to push.

<p align="center">
  <img src="assets/screenshots/add-zone.png" alt="The Add zone popover on its GitHub tab, listing repositories that will be cloned" width="440">
  <img src="assets/screenshots/add-zone-linear.png" alt="The Add zone popover on its Linear tab, listing teams" width="440">
</p>

## A board that stays readable as it grows

Agents put what they need on the board, next to their own tile, so you do not have to open a terminal to find it.

<p align="center">
  <img src="assets/screenshots/board-at-work.png" alt="The board at work in a docs-site zone: an agent writing the release plan with the plan's document card beside its tile, an agent running three subagents perched on its tile, an agent with a clock that runs it each morning at 06:30, and an agent asking for permission to run a command" width="880">
</p>

- A **question card** appears beside the tile of an agent that asks you something, with a button per answer. The tile says "Asking you" and points at the card; answer there or from the Needs-you popover, and the card goes. Drag it where you like and it stays tethered to its tile.
- A **document card** shows a Markdown or HTML page an agent wants you to read, with a **Doc** tab in its window. Edit a Markdown one and the file is written, and the agent is told what changed.
- An **agent note** is a dashed card in the agent's own words, under a NOTE tab, joined to its tile by a tether that routes round the tiles between them.
- A **clock** is a schedule drawn on the board: it messages an agent, or starts a fresh one, on a cron timer, and its tile shows a clock badge and the next run.
- A tile says what its agent is doing now ("on a command" when it waits on a background command, rather than looking idle), and the details sidebar lists the agent's records: its pull request, its crew and the hand-off documents.
- **Pause** an idle agent from its tile's ⋯ menu (under Run) to free what it holds; it wakes with **Wake**, a message or a hand-off, carrying on its conversation.
- When Claude says its rate limit is hit, the tile's ⋯ menu and its rate-limit pill offer **Continue on credits**, which carries on the turn on your usage credits. Nothing continues unless you press it.
- **Tidy** lays a zone out in lanes, a lead first and each implementer beside its reviewer, prints a zone map for the agent, and can keep doing it by itself. Elbow and curved arrows route round the tiles between their ends, and shapes grow to fit their text.
- A new agent's tile is on the board the moment you start it, showing the steps of its start. The **View** popover in the zoom bar, an eye, chooses how much of the board shows (**Everything**, **Calm**, **Hidden** or your own mix) and which connections (all, hand-offs or none). **Hidden**, or ⌘. (Ctrl+Shift+. on Windows and Linux), leaves only the board and one button that brings the rest back. While a session's window is open over the board, the controls step back by themselves. **Settings › Board › What shows** has a switch for each part, and a right-click on a part hides it, with an Undo. Turn the **Captain** off there or in the View popover and its button and panel go, while it keeps running as an ordinary agent on the board.

<p align="center">
  <picture>
    <source srcset="assets/screenshots/arrange-zone.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="assets/screenshots/arrange-zone.png" alt="Tidy lays out the billing-api zone: the Stop double refunds agent's note and the file it showed move beside its tile, and the to-do list and the Billing backlog queue go to the zone's top row" width="880">
  </picture>
</p>

<p align="center">
  <img src="assets/screenshots/board-in-use.png" alt="A zone with an agent asking one question and a document card beside its agent's tile, a rate-limited agent waiting on its usage limit, an agent with a clock, a paused agent, an agent note with its tether, an elbow arrow from one tile to another and a shape that fits its text" width="880">
</p>

<p align="center">
  <img src="assets/screenshots/view-popover.png" alt="The View popover open above the zoom bar, with two pictured levels, Everything and Calm, your own mix, and a choice of connections (all, hand-offs or none)" width="880">
</p>

A paused agent's tile frosts over until it wakes:

<p align="center">
  <picture>
    <source srcset="assets/screenshots/paused-frost.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="assets/screenshots/paused-frost.png" alt="The Review discount codes agent is paused and its tile frosts over, then Wake brings it back" width="800">
  </picture>
</p>

## Ask Claude about part of the board

Select some shapes, notes or tiles and press **Ask Claude…** (or ⌘⇧A) to ask about them. The popover picks the agent's harness, model and role, whether it may read the zone's repo (read-only, with no worktree), and whether the answer is a note beside the selection or a note with suggested edits. Nothing is sent until **Ask**; the agent gets the question, a picture of the selection and the diagram behind it.

<p align="center">
  <img src="assets/screenshots/ask-claude.png" alt="Three shapes selected, API gateway, Orders service and Postgres joined by arrows, with the Ask Claude popover open beside them: the question What's risky in this design?, the harness, model and role, a switch to let it read the storefront repo, and the choice of a note beside it or a note with suggested edits" width="880">
</p>

The answer comes back as a note tethered to the selection. A suggested edit is drawn dashed on the board until you accept or dismiss it.

<p align="center">
  <img src="assets/screenshots/ask-claude-answer.png" alt="The answer as a note beside the diagram, naming one risk and three steps to fix it, with a suggested outbox shape drawn dashed below Orders service, Accept and Dismiss buttons, and the asking agent's tile below the note" width="880">
</p>

## A session window for every tile

Double-click a tile to open it over the board, or choose a window, a full window or in place under **Settings › Board › Double-clicking a tile opens**. You get the live terminal, with the controls, issue, last message, worktree, pull request and subagents beside it. Switch it to [Chat](#chat-view) to read the conversation and answer in a message box. Step through a zone's sessions with ‹ › or ⌘[ and ⌘], drag its edges to resize it (it remembers the size), minimise to a dock, pop out into a window of its own, or expand the tile in place on the board instead, where you can still pan, zoom, drag and resize it. Each tile's ⋯ menu offers the other way to open it.

**Jump to anything with ⌘K** (Ctrl+Shift+K on Linux): type part of an agent's name, a shell, a zone, a pull request or a setting. ↵ stays where you are: on the board it goes to the tile, and in a chat or terminal it switches to that agent. ⇧↵ goes to the other side: from the board to the chat or terminal, and from there to the tile on the board. Whatever you open, the board moves to that agent's tile behind it. In a session window, or one popped out, ⌘↵ (Ctrl+↵) opens it beside what you have open.

<p align="center">
  <img src="assets/screenshots/session-window.png" alt="The session window: the agent's details and last message on the left, and its live terminal on the right, showing its edit as a diff and its tests passing" width="760">
</p>

<p align="center">
  <img src="assets/screenshots/expanded-tile.png" alt="A tile expanded in place on the board, with the agent's details on the left and its terminal beside them" width="760">
</p>

A window is laid out in **panes**, and each pane has its own tab strip: the agent's own tab, then shells and any other session you show there. **+** or ⌘T opens a shell in the focused pane, and ⌘D splits it. ⌘⇧T, or **Reopen closed tab** in a tab's right-click menu, reopens the last tab you closed; a shell comes back as a new one in the same folder. Drag a tab along its strip to reorder it, onto another pane's strip to move it there, or onto the edge of a pane to split a new pane off. Closing a pane's last tab closes the pane.

**Split an agent's screen** by dragging any tab to an edge of it: a shell, a page, another agent, its Board or a whiteboard. That half lights up, and each half says what it will show. With only the agent's own tab there, its chat and its terminal go side by side. A screen takes up to four sides, each at least 40 columns by 10 lines; where there is no room, the half shows stripes and says why. The splits are in a tab's right-click menu too. The button at the end of a side's tab strip puts that side over the others, until you press **Show all**; a double-click on the empty part of the strip does the same. On the keyboard, ⌃⌘ and an arrow moves the tab to the side that way, or splits it off there when there is none; ⌘⌥ and an arrow goes to a side, and ⌘⇧↵ makes it bigger. On Linux these are Shift+Alt and an arrow, Ctrl+Shift+Alt and an arrow, and Ctrl+Shift+Enter; Codex's own Shift+Alt+Left and Right are then Alt+H and Alt+L. An agent keeps its split: it is there when you open the agent again, in its pop-up or a window of its own.

<p align="center">
  <img src="assets/screenshots/session-panes.png" alt="An agent's session window with two panes: the left pane's strip reads claude and PR #41 above the agent's terminal, and the right pane's strip reads sh above a shell in the agent's worktree" width="760">
</p>

Tabs move too. Drag a tab, or a split pane, onto another agent's window to move it there, or out onto the board to make it a tile of its own; drag a shell tile onto an agent to bring it in as a tab. From an open pop-up, only a shell's, a simulator's or a whiteboard's tab lands on the dimmed board; any other goes back. They drag between pop-outs too, or out onto the desktop to pop one out. A shell keeps its process when it moves, and a web tab keeps its page. ⌘Z undoes the move.

An agent that has ended drops its pane into a shell in its worktree, with a **Restart** button that brings the agent back.

An agent's pull request opens as a **PR tab**, from the PR chip on its tile: the description, checks, each file's diff and the review comments, read from GitHub through `gh`, with **Approve** and **Squash and merge** when GitHub allows them, each asking first.

<p align="center">
  <img src="assets/screenshots/pr-tab.png" alt="A PR tab: the pull request's title, Open state, Approve and Squash and merge buttons, its description, three passing checks and the diff of one changed file" width="760">
</p>

A zone can have a **gate command**, such as `pnpm check:local`, set from its tab's ⋯ menu. **Run gate** (⌘⇧G, the details' Gate section or the tile's ⋯) runs it in the agent's worktree, only when you ask, into a **Gate tab**: its steps as a table, the picked step's log streaming under it, and on a failure **Send failure**, which pastes the failing lines at the agent's prompt for you to send. The tile shows the result in a word. Agents open their own pull requests: with `agent-board open-pr`, always as a draft, from the repo's template and the agent's `.agent-board/handover.md`, or with `gh pr create`. The window's header then offers **Merge**, which squash-merges only once GitHub's checks are green and, in a zone with a gate, the gate passed on the pull request's head. It then closes the agent, comments on its issue and, while the worktree holds nothing but what was merged, removes it and its branch, as you tick. A PR tab may merge it before the gate passed there, once you confirm going past the gate. The command runs through `sh -c`, so `&&` and pipes work, and it can mark its steps with `::gate start <step>` lines ([ADR-0013](adr/0013-merge-gate.md)).

A dev server opens as a **web tab**: **Web page…** in the + menu, or ⌘-click a `localhost` address in a terminal. It is a locked-down web view that shows only https pages and http ones on your machine, with no access to the app.

Web tabs share one session kept on disk, so a login lasts past closing the tab and restarting the app. **More › Private web page…** in the same menu opens one that keeps nothing, and **Settings › Advanced › Web tabs** can stop keeping logins or clear them. Kept cookies are encrypted with a key in your keychain: macOS may ask to let agent-board use it after an update; choose Always Allow, or logins won't be kept ([ADR-0020](adr/0020-web-tab-sessions.md)).

<p align="center">
  <img src="assets/screenshots/web-tab.png" alt="A web tab in the left pane showing a local storefront page at localhost:5173 under an address row, beside a shell in the right pane" width="760">
</p>

## Flows between agents

An **edge** carries one agent's work to another when the first finishes. Hover an agent's tile and drag from one of its round handles onto another agent's tile, then pick **Hand off** (or press H) in the chooser; **Arrow**, the default, keeps a plain arrow. Hold **⌥** while dragging to make a hand-off straight away. Its **Edge rules** open on the right, in four sections: When, What, Only if and History. Like an arrow, an edge is straight, elbow or curved, can be bent by dragging the handle halfway along it, and its ends dragged to other sides of their tiles.

- **Payload:** the agent's final message, a markdown file from its worktree (`handover.md` unless you name another, such as `plan.md`) or a JSON file (`handoff.json`). A file must sit inside the worktree and be at most 64 KB.
- **Trigger:** automatic when the agent hands off (it runs `agent-board handoff`, or calls the board MCP's `handoff` tool, once its work is ready) or else when its turn ends, or manual, with a **Send** button on the edge. If the receiver is busy, the delivery is skipped, or waits for its turn to end if you pick **Wait for its turn**.
- **Conditions:** an automatic edge can wait until *PR checks* pass, a *gate* command (such as `pnpm check:local`) passes in the sender's worktree, the sender's issue has a label, or a *custom script* exits 0. Gates and scripts only run after you approve the exact command, shown whole under the condition ([ADR-0009](adr/0009-edge-condition-approvals.md)). While a condition fails, the hand-off is **held** and checked again, and the edge says what it is held until.
- Each edge keeps its history, and can be paused, deleted or sent now. A hand-off shows travelling along its edge, and the receiver reads "receiving…". Deleting an edge can be undone.

<p align="center">
  <img src="assets/screenshots/flow-edges.png" alt="Three agent tiles joined by two automatic edges, one carrying plan.md and one carrying handover.md, held until CI is green, beside the Edge rules panel" width="880">
</p>

**A review loop.** From an agent's ⋯ menu, **Review its work** starts an ephemeral **reviewer**: a dashed tile on a branch of its own from the tip of the implementer's, told to read the diff, change nothing and reply with a review doc. When the doc is in, the reviewer stops, and a chip on the implementer's tile opens its window on a **Review** tab: the rounds on the left, the verdict and the findings by severity (blocker, major, minor) with `file:line` chips in the middle, and the actions on the right.

<p align="center">
  <img src="assets/screenshots/review-doc.png" alt="The Review tab of an implementer's session window: round 1, a Changes requested verdict, a blocker, a major and a minor finding with file and line chips, and the actions Send to implementer, Start round 2 and Approve and merge" width="760">
</p>

**Send to implementer** hands the doc back as the agent's next message; **Start round 2** reviews the fixes (up to 3 rounds unless you change the cap), with findings the new round sees fixed struck through; **Approve and merge** squash-merges the agent's pull request once the latest round approves with no open blocker and the checks pass. The loop is implementer, reviewer, implementer again, until the doc approves.

## Agents that know the board

Every agent agent-board starts is told one thing: it is on agent-board, and `agent-board --help` says the rest. That help is the whole manual (zones, tiles, edges, refs and commands), so nothing long is pasted into the agent's prompt and it costs no tokens until the agent asks. Two doors lead to the same place:

- **The `agent-board` command line.** Inside a session it is already on the `PATH`. For your own terminals, **Settings › Advanced › Command line › Install command-line tool** links it into `~/.local/bin`. It reads the board (`tree`, `zones`, `agents`, `shells`, `edges`, `show <ref>`), and an agent uses it to set its own one-line status, which its tile shows in place of the task. Read commands take `--json`.
- **The board MCP server.** `agent-board mcp` is a small stdio MCP server that Claude and Codex are started with, giving them `whoami`, `board`, `connections` and `set_status` tools. It is on by default; a zone's ⋯ menu has **Turn off board MCP** for agents started there afterwards (the command line stays).

An agent can also hand off on purpose. `agent-board handoff` (or the `handoff` MCP tool) sends a message over one of the agent's own edges, and `agent-board edge list` shows them. An [orchestrator](#orchestrators) can wire its crew with `agent-board edge add` and `edge remove`; an edge an agent made is drawn dashed and says who made it, and the agent can remove only its own ([ADR-0012](adr/0012-explicit-handoff-and-agent-made-edges.md)).

Things are named by short refs such as `zone:cd62` or `agent:22a7`, the first characters of their ids, like git's short hashes. A name works too. An agent sees the board, but it cannot approve another agent's permission prompt, type into a terminal or change a setting ([ADR-0010](adr/0010-board-cli-and-mcp.md)).

This is a real run against the fake `claude` the tests use, with a zone and two agents:

```console
$ agent-board tree
zone:cd62  web-app  (repo ~/code/web-app)
  agent:22a7  Fix the failing login test  [waiting]  task: Fix the failing login test
  agent:e91b  Add dark mode to settings  [waiting]  task: Add dark mode to settings

$ agent-board show agent:22a7
agent:22a7  Fix the failing login test
  state      waiting
  status     not set
  task       Fix the failing login test
  harness    claude
  zone       (in zone:cd62 web-app)
  repo       ~/code/web-app
  branch     fix-the-failing-login-test-0a409e
  worktree   ~/.agent-board/worktrees/web-app-4c737128/fix-the-failing-login-test-0a409e
  last said  All tests pass.
```

### Orchestrators

Any agent can lead others the way you would: start one with a task, wait for its turn to end, read what it handed back, send a follow-up and close it. The agents it starts may lead their own, at any depth. The commands are `new`, `send`, `wait`, `read`, `interrupt` and `close`, with matching MCP tools, and they work from your own terminal too, where they act for you; `agent-board help orchestrate` shows the loop.

- **No ranks and no switch.** An agent can start agents in any zone and message any agent on any board, the ones you started included. Removing one it didn't start asks you first, unless that agent is finished with nothing unsaved.
- **Permission stays with you.** An agent's permission prompts come to your **Needs you** inbox, never to the agent that started it.
- **Crews.** An agent's tile counts the agents it started, which sit beside it and move with it. One that sits away from it carries a "↳ from" chip naming it.
- **An Activity tab** lists what the agent started, sent, interrupted and closed, and what it tried and was refused, with why.

<p align="center">
  <img src="assets/screenshots/orchestrator-crew.png" alt="An agent's tile with a badge counting its two workers, which sit beside it, above a queue, a note and a release shape" width="880">
</p>

An orchestrator cannot answer a permission prompt, type raw keys, change a permission mode or a setting, or open a message with a command such as `/model` or `!`. It runs as you, so this limits what the board offers it, not what a determined agent could do on your machine ([ADR-0011](adr/0011-orchestrators.md)).

### Crews you can start again

The **Crew library** holds ready-made crews and your own: who is in each, what each member is for, how many rounds they go and where the crew waits for your approval. Draw one in its editor or describe it and let an agent draft it. **Start** runs one, and **Copy** makes it yours to change. A running crew has one card on the board with its round and what each member is doing.

<p align="center">
  <img src="assets/screenshots/crew-library.png" alt="The Crew library: built-in crews such as Implementer + reviewer, each with its members' icons, how many rounds it runs and a Start button" width="880">
</p>

<p align="center">
  <img src="assets/screenshots/prefab-graph.png" alt="The crew editor: your prompt goes to an implementer, then a reviewer, then a loop gate that sends the work back until it is approved, at most three rounds" width="880">
</p>

A crew's shape is a graph: your prompt goes in, each member passes its work along a line, and a loop gate sends it back until a reviewer says done. The panel beside it sets what the crew is for, when it stops and how it sits on the board.

<p align="center">
  <img src="assets/screenshots/crew-card.png" alt="A running crew's card beside its implementer's tile, Add CSV exports, round 1 of 3, in a zone with two more agents and a queue" width="880">
</p>

A **Your approval** in the graph stops the crew there until you say so, and its builder tells you it is waiting.

<p align="center">
  <picture>
    <source srcset="assets/screenshots/crew-your-ok.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="assets/screenshots/crew-your-ok.png" alt="In the billing-api zone, the Build, then your approval prefab is started from the zone's menu with the prompt Add CSV exports; the CSV builder's tile and the crew's card land side by side, and the builder's tile flags that the crew waits, and the card's row says it needs you" width="720">
  </picture>
</p>

## Huddles

Every new agent starts as a **huddle**: the agent, a chat with it and the helpers it starts, together in one tile. The helpers are tabs beside the agent, and the huddle has a small board of its own for its notes. When the agent finishes with its pull request open and the checks passing, the tile turns **Ready to merge**, with a Merge button.

<p align="center">
  <picture>
    <source srcset="assets/screenshots/huddle-ready.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="assets/screenshots/huddle-ready.png" alt="The Gift cards huddle works on its task, finishes, and its tile turns Ready to merge with a Merge button" width="880">
  </picture>
</p>

<p align="center">
  <img src="assets/screenshots/huddle.png" alt="A huddle open in place on the board: the Discount codes agent's window with tabs for its chat and its three helpers" width="880">
</p>

<p align="center">
  <img src="assets/screenshots/huddle-board.png" alt="A huddle's own board: the huddle chat with a message box, its three helpers' tiles, one done and one working, and a sticky note listing the rules for the codes" width="880">
</p>

## Queues and to-dos

A **queue** holds jobs in order, and the agents in its zone take them one at a time, or **Start agents** on them yourself. A queue that starts agents leaves your `!` commands for you to **Hand on**. A job whose agent stops midway goes back to the front. A **to-do list** is for you: agents add what only you can do, such as approving a pull request, and nothing on it is done for you.

<p align="center">
  <img src="assets/screenshots/queues-todos.png" alt="A billing-api zone with three agents, a Billing backlog queue of five jobs, a To do list with two lines ticked, and a note" width="880">
</p>

## Whiteboards

A **whiteboard** is a sheet you and agents draw on together: a tab in a huddle, an object on the board, or both. It holds shapes, sticky notes, text, images, connectors, pen strokes, and Mermaid, Markdown and code blocks. Its sections step through like slides. Drag its tab onto the board to put it there too, or drop its frame on a huddle's tile to make it a tab of that huddle; ⌘Z undoes either. Every item says who made it, and any change can be undone without losing anyone else's.

**Export** a whiteboard from its ⋯ menu, its pop-up, or a right-click on what you have picked: all of it, one section or the selection, as a PNG, SVG or PDF, or copied as an image. A PDF has a page for each section, and a last one for anything outside them. Mermaid and Markdown blocks can be saved as their source. Agents can export one too, to a file in their own worktree, and look at one as you see it.

<p align="center">
  <img src="assets/screenshots/whiteboard.png" alt="A whiteboard titled Discount codes at checkout: a flow from the cart through a code check to tax, a database, sticky notes, a code block and the agent's chip" width="880">
</p>

## Flow boards

A **flow board** decides what happens to work as it arrives. A flow starts at a source (GitHub, Linear, incident.io, a webhook or a clock), goes through rules, limits and quick questions to a cheap agent, and ends in a queue, a new agent, an agent you already have, or a hold for your approval. Make one with **New flow board** on the Boards home, start from a ready-made flow or a blank one, and pause any flow on its own. **Settings › Intake** lists your flow boards.

<p align="center">
  <img src="assets/screenshots/flow-board.png" alt="A flow board with two flows: GitHub issues sorted into a bugs queue, an agent that builds them or your approval, and incidents that start an agent, two at a time" width="880">
</p>

## An iPhone simulator on the board

A **simulator** tile shows an iPhone or iPad from Xcode's Simulator, live, beside the agents building its app. Choose **Simulator** from the toolbar's **More to add** menu, or press `I`: it shows the device that is running, or the first one, and can start it for you. Click the screen to tap and type in it, and press Esc to let go. Buttons under it go home, rotate, take a screenshot and show the keyboard.

When an agent boots a simulator, or installs or launches an app on one, its tile appears beside that agent by itself and says who drove it last; **Settings › Board › Show simulators agents start** turns that off. In a huddle the simulator is a tab: drag it onto the board and it becomes a tile beside the huddle, and **Bring back**, or dropping the tile on the huddle, makes it a tab again.

It needs a Mac with Xcode. On an Intel Mac it starts view-only, with a new picture about once a second; **Try live** turns on the live screen, which hasn't been tried there.

<p align="center">
  <img src="assets/screenshots/simulator.png" alt="An iPhone simulator live on the board, showing a storefront app's cart, beside a zone with two agents, a queue and a note" width="880">
</p>

## Several boards

Keep each project on a board of its own. The board menu switches between them (⌘1–9 for the first nine), and the **Boards home** (⌘⇧B) shows each as a card with a small map, how many agents need you and how many are running. **Move to board** takes a zone or a tile to another board while its agents keep running, and Undo puts it back.

- **New board…** names it, gives it a default repo where new agents start if you like, and starts it empty or from a crew.
- The **Needs you** pill counts the board you're on, with "+N elsewhere" for agents waiting on your other boards.
- **Mute**, in a board's ⋯ menu, stops its notifications and its share of the dock badge; it keeps a grey count, and its agents still run.
- **Pause board…** pauses its agents, each between turns, and holds its clocks; **Resume board** wakes only the agents it paused.
- Agents list their own board (`agent-board ls`, or `--all` for every board), and reach anything on any board by its ref.

<p align="center">
  <img src="assets/screenshots/boards-home.png" alt="The Boards home: four boards as cards, each with a small map of its zones and tiles, how many need you and how many are running" width="880">
</p>

## Chat view

Switch a session from **Terminal** to **Chat** to read the agent's conversation from its transcript, live, and answer in a message box. Its **+** adds images and files to your message; you can also paste an image or drop files on the box. They wait above your words until you send, and the agent gets the path of each. The chat goes on showing them over your message, after a restart too. Type `/` in the box, or pick **Use a skill or command** from the **+**, to list the skills the agent has: its project's, yours, your plugins' and those that come with Claude Code or Codex, each with what it does and what to type after it. Those you send most from the board come first; the board keeps only each one's name and a count. Commands that open a screen only the terminal has, such as `/config`, show once you type letters, and picking one switches to **Terminal** and types it there for you to press Enter; if it can't be typed just then, it stays in the box, with why under it. A `/` at the start of a new agent's task lists those it would have. The choice of view is remembered for each session, and if the transcript can't be read, the window says so and keeps the terminal. While the agent has shells or workflows running, a strip above the message box says so, and opens them. Each subagent it has running is a small robot standing on the message box: point at one to see what it is doing, or press it for its live output, where you can also answer what it asks. There are six looks, picked from the chat's **View** menu or Settings. **Folded**, the one you start with, keeps each turn's steps in one row that opens to show them. The others are Thread, Hover, Chips, Cards and Column.

<p align="center">
  <img src="assets/screenshots/chat-view.png" alt="A chat in the Folded look: each turn's steps are one row, the last one opened to show the files read, the edit and the tests run" width="760">
</p>

<p align="center">
  <img src="assets/screenshots/chat-look-thread.png" alt="The same chat in the Thread look, each run of actions on a thin rule" width="440">
  <img src="assets/screenshots/chat-look-cards.png" alt="The same chat in the Cards look" width="440">
</p>

## Light or dark

The **Workbench** theme comes in light and dark. **Settings › General › Appearance** follows macOS, or picks one.

**Interface size**, in the same place, draws every window larger: 100% (the default), 125%, 150%, 175% or 200%. The board's own zoom works on top of it, and pages in web tabs keep their own size. ⌘+ and ⌘− step through the sizes and ⌘0 goes back to 100%, on the board, in popped-out windows and in Settings (Ctrl+Shift with the same keys off macOS). In a terminal they size its text instead.

<p align="center">
  <img src="assets/screenshots/board-dark.png" alt="The same board in the dark theme" width="880">
</p>

## Set up in a minute

On first launch a short flow checks which tools you have (Claude Code, Codex, GitHub, Linear, global hooks, notifications), then tours the board. Everything is skippable.

<p align="center">
  <img src="assets/screenshots/onboarding-welcome.png" alt="The welcome card of first-run onboarding" width="440">
  <img src="assets/screenshots/onboarding-connect.png" alt="The Connect your tools step, showing which CLIs were found and which are still to set up" width="440">
</p>

The pictures show the real app, on a made-up demo board.
