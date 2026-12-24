# apps/desktop: code map

The Electron app. It draws the board and talks to the daemon (`packages/daemon`); it keeps no board state of its own. Use this map to find a file, not a search of the whole folder.

## The four parts

| Folder | What runs there |
|---|---|
| `src/main/` | Electron's main process: windows, menus, notifications, and one module per area that passes the window's calls on to the daemon. `index.ts` starts it. |
| `src/preload/` | The bridge into each window. `api.ts` (about 1,700 lines) types `window.agentBoard` and names every IPC channel (`*_IPC`). `index.ts` builds it. |
| `src/renderer/src/` | The React app in each window. `main.tsx` mounts `App.tsx`. |
| `src/shared/` | Code both main and the renderer use: themes, design tokens, errors. |

## One call from the window to the daemon

Take the setting "Compact agents' context at" as an example:

1. Renderer: `chrome/CompactWindowSetting.tsx` calls `window.agentBoard.flowEdges.settings()`.
2. Preload: `api.ts` types `flowEdges` and names `FLOW_EDGE_IPC`. `index.ts` sends it with `invoke(FLOW_EDGE_IPC.settings)`.
3. Main: `main/flow-edges.ts` hands that channel to the daemon's `settings.get` with `passthrough`, and forwards the daemon's `settings.updated` event with `forwardEvents`.
4. Daemon: the method is in `DaemonMethods` (`packages/daemon/src/protocol.ts`) and is served from `settings.ts`.

A new call touches all four. Find the area's existing call and copy it.

Every channel answers only the app's own windows, with no check in the handler: `app-only-ipc.ts`, main's first import, puts `ipc-guard.ts` on `ipcMain` before anything registers, and `app-windows.ts` holds the windows `openWindow` makes. Broadcasts (`broadcast.ts`) reach only those windows too, never a web tab or a plan view. Register on `ipcMain`, never on a web contents' or frame's own `.ipc`, which would answer past the guard (lint refuses it). Electron's own shared-texture handler on `ipcMain` is the one channel the guard can't wrap.

## The renderer by folder

| Folder | What is in it |
|---|---|
| `board/` (about 210 files) | The canvas: tiles (`TileNode.tsx`, `tile*.ts`), zones (`ZoneNode.tsx`, `zone-*.ts`), shelves, folding, characters, flow edges, dialogs. `Board.tsx` puts it together; `use-board-data.ts` holds what it shows. Subfolders: `agent-view/` (an open agent's view: its header, tabs, panes and ⋯, the one its pop-up, expanded tile and own window draw), `items/` (notes, documents, queues, steps, clocks, links, simulators: `SimulatorScreen.tsx` is the phone wherever one is drawn), `connectors/`, `editing/`, `ask/`. |
| `session/` (about 85 files) | Session windows: terminal, chat, sidebar, tabs. An agent's window (`AgentSessionWindow.tsx`) draws `board/agent-view/` in its frame (`agent-window-frame.tsx`); a shell's or tab window's is `SessionWindow.tsx`; the frame's shared parts are in `window-chrome.tsx`. A huddle's simulator is a tab of its window (`SimulatorTab.tsx`; `board/agent-view/use-simulator-tabs.ts` keeps it in the pop-up's row); dragged onto the board (`window-drags.ts`, its picture `simulator-ghost.ts`) it is a tile there instead, and `board/items/simulators-on-board.ts` says which huddle has which out. |
| `chrome/` | The app around the board: toolbar (`toolbar-parts.tsx` holds what a flow board's shares with it, `ShapeTool.tsx` the Shape tool a whiteboard's shares), Settings (`settings-ia.ts` lists every setting and where it lives). |
| `ui/` | Shared controls: buttons, menus, popovers, fields. |
| `inbox/` | The needs-you inbox. |
| `master/`, `crews/`, `orchestrators/` | The master's tile, crew cards, orchestrator views. |
| `gate/`, `review/`, `plan/`, `doc/` | The merge gate, reviews, plans, documents. In `review/`, a review round's tab is `ReviewTab.tsx`; a review page's, which an agent writes itself, is `ReviewPageTab.tsx`, over `review-page.ts` (its rules), `ReviewPagesProvider.tsx` (every page, live) and `blocks/`. What its chip on a tile says is `review-chip.ts` (drawn by `board/ReviewVerdictChip.tsx`), and what opens its tab `open-review-page.ts`. Its chips jump the pull request's diff through `session/diff-jump.ts` to `session/PullRequestFiles.tsx`. |
| `flowboard/` | The links to it from what its flows made: a zone's chip, a queue's jobs, an agent's tile and ⋯ menu (`flow-links.ts`, `FlowLinkChips.tsx`, a chip cut short folded to its icon by `use-icon-when-cut.ts`; `Board.tsx` opens the flow board on what was asked). A flow board shown: its flows as lanes (`FlowBoard.tsx`), its toolbar (`FlowToolbar.tsx`), the menu of its flows (`FlowsMenu.tsx`), what a limit's card says (`LimitLines.tsx`), what it offers with nothing on it (`FlowBoardBlank.tsx`, its sources and whole flows in `flow-starters.ts`), the guide to a new flow's blanks (`FlowGuide.tsx`, `flow-blanks.ts`), the banner over a draft (`DraftBanner.tsx`), their layout (`flow-board-layout.ts`), what each card says, where each end lands, why a change wasn't saved in plain words and what fixes it (`flow-board-problems.ts`, shown on its step by `StepProblem.tsx`), the board live (`use-flow-live.ts`, kept from `intake.live` and `intake.updated`; its items as chips along the lines and on the step working on each, `LiveChips.tsx`, and where a chip fits, `flow-item-chip.ts`; the callout of a stuck step and the held items with OK (or Done) and Drop, `LiveNotes.tsx`, worded and sized in `flow-board-live.ts`, gathered in `use-live-notes.ts`), one item's trail beside the board with its way lit (`TrailSheet.tsx`, worked out in `flow-board-trail.ts`), and the flows read over intake IPC (`flow-board-data.ts`). |
| `whiteboard/` | A whiteboard shown: its sheet (`WhiteboardSheet.tsx`, the one component wherever one is opened; `SheetCanvas.tsx` is its paper), what is drawn on it (`SheetNodes.tsx`, `sheet-nodes.ts`), its Markdown and code cards (`BlockCards.tsx`, a snippet as numbered, coloured lines in `code-lines.ts`, Markdown's sign in `MarkdownIcon.tsx`, typed in with `CardEditor.tsx`, which saves through `card-typing.ts`), its Mermaid blocks (`MermaidCard.tsx`, which keeps the last good drawing with `mermaid-follower.ts`; pasted source is known by `mermaid-source.ts`; turned into shapes and back by `converting.ts` over the rules in `mermaid-shapes.ts`, with the bar those shapes get in `MermaidShapes.tsx`), drawing on it by hand (`DrawingSheet.tsx`, its tools in `SheetToolbar.tsx` and `SheetDraw.tsx`, its keys in `use-sheet-keys.ts`, its saves and undo in `use-sheet-editing.ts` and `sheet-editing.ts`, a picked thing's bar kept on the sheet by `bars-in-view.ts`, the box round several in `SheetSelection.tsx`, the mark over a kept thing sized by `kept-mark.ts`), its sections and Present (`SectionTabs.tsx`, `use-shown-section.ts`, `section-keys.ts`, what part of it shows in `sheet-view.ts`), who drew what (`Authors.tsx`, worked out with the sections in `sections.ts`), its history (`HistoryStrip.tsx`, followed live by `follow-history.ts`, worded by `history-words.ts`), the whiteboards a window follows live (`whiteboard-store.ts`), its tile's chip and the + menu's rows (`whiteboards.tsx`, `whiteboard-adds.ts`), moving one between the board and a huddle's tab and the question as a huddle closes (`WhiteboardMoves.tsx`, `whiteboard-moves.ts`), and its own `whiteboard.css`. On the board it is `board/items/WhiteboardNode.tsx` (the frame and its live picture, its looks by zoom in `whiteboard-frame.ts`), opened in `WhiteboardFull.tsx` through `open-whiteboard.ts`. |
| `mermaid-page/` | The hidden page that draws Mermaid source, in a process of its own (`page.ts`, built from `src/renderer/mermaid.html`; `config.ts` is what a source may not change, and each look's colours; `picture.ts` cleans what Mermaid drew). Main opens it (`main/mermaid-page.ts`), keeps its time and its pictures (`main/mermaid-drawer.ts`), and serves them on `agent-board-image://`. |
| `onboarding/`, `keys/`, `windows/`, `demo/` | First run, keyboard shortcuts, extra windows, the demo board. |

Most `*Gallery.tsx` files are a component's states for the visual specs.

## Big files: read them in parts

Every source file over 300 lines, by folder. `main/`, `preload/` and `shared/` are under `src/`; the other folders are the renderer's, under `src/renderer/src/`. Find the symbol first (go to definition, or `rg -n`), then read about 80 lines around it.

| Folder | Files |
|---|---|
| `main/` | `index.ts` (starts the main process), `web-tabs.ts` (web tab sessions) |
| `preload/` | `api.ts` (types `window.agentBoard`, every `*_IPC`), `index.ts` (builds it) |
| `shared/` | `theme-packs.ts` (other projects' palettes as theme packs), `theme-pack-tokens.ts` (a pack's tokens from its palette) |
| `board/` | `Board.tsx` (puts the canvas together), `menu-model.tsx` (agent, shell and zone menus as data), `HybridTile.tsx` (an agent's tile with its character), `AddZonePopover.tsx` (a new zone, and binding it to a source), `character-figures.tsx` (how a character is drawn in each style), `displace.ts` (making room round a tile expanded in place), `TileGallery.tsx`, `EdgeRules.tsx` (a flow edge's rules), `ZoneNode.tsx`, `NewAgentDialog.tsx`, `tiles.ts`, `use-board-data.ts`, `flow-edges.ts` (flow edges as the board draws them) |
| `board/items/` | `SimulatorScreen.tsx` (a simulator's live screen and controls, shared by its tile and its tab), `StepsCard.tsx`, `QueueCard.tsx`, `TodoCard.tsx`, `ShapeNode.tsx`, `crew-card.ts`, `shapes/catalogue.ts` (every shape: name, group, other words, size, drawing) |
| `board/connectors/` | `ConnectorEdge.tsx`, `geometry.ts` (a line's path: straight, elbow or curved), `line.tsx`, `route.ts` (a line's way round the objects between its ends) |
| `board/editing/`, `board/ask/` | `use-editing.ts` (editing the board's nodes and connectors), `AskClaude.tsx` (the ask popover) |
| `session/` | `AgentShelves.tsx` (a session's shelves and what their rows open), `SessionBody.tsx` (what a session window or an expanded tile shows), `use-window-panes.ts` (the window's panes and their strips), `ChatView.tsx` (a chat: its scroller and its look; `chat-place.ts` is how it follows the conversation and keeps your place), `ChatStream.tsx` (the chat's items; `ChatTurns.tsx` sets them a turn at a time for Folded, `ChatRuled.tsx` sets each run of actions on a rule for Thread and Hover, `ChatLive.tsx` is what its agent is doing or waits for), `SessionDetails.tsx`, `TerminalPane.tsx`, `chat.ts`, `chat-parts.tsx`, `tabs.ts` (the tabs in a session window), `terminal-sharpness.ts` (a WebGL terminal kept sharp under zoom) |
| `chrome/` | `SettingsWindow.tsx`, `Spotlight.tsx` and `spotlight-results.ts` (the ⌘K switcher) |
| `ui/` | `ComponentGallery.tsx` (every control in every state), `Menu.tsx` |
| `inbox/` | `GroupedInbox.tsx`, `Inbox.tsx` |
| `crews/` | `PrefabEditor.tsx`, `prefab-flow.ts` (a crew prefab as its flow editor draws it) |
| `flowboard/` | `FlowBoard.tsx` (a flow board's lanes, steps, lines and zoom) |
| `whiteboard/` | `sheet-editing.ts` (its saves over the daemon's copy, and undo) |
| the rest | `master/MasterPanel.tsx`, `gate/GateControls.tsx`, `plan/PlanTab.tsx`, `onboarding/ConnectStep.tsx`, `windows/SessionWindows.tsx`, `keys/registry.ts` (every key the app answers to) |

## Keys

Every key is one entry in `renderer/src/keys/registry.ts`. Which keys each kind of window (the board, a session window of its own, Settings, the Overview) has handlers for is `WINDOW_KEYS` in `renderer/src/keys/menu-bar.ts`. The menu bar greys the rest there, and a web tab keeps them for its page (`main/web-keys.ts`). A handler added to `PopOutWindow`, `SettingsWindow` or `OverviewWindow` needs its key added there too.

## Styles

The CSS is in a few big files; search them for the class name, never read one whole. All of them are under `src/renderer/src/`. `app.css` (about 16,000 lines) holds most of the renderer's styles, `theme-packs.css` (about 6,000) the theme packs, and `tokens.css` the design tokens. Areas with their own sheet: `chrome/chrome.css`, `ui/ui.css`, `onboarding/onboarding.css`, `session/chat-looks.css` (the chat's looks, listed in `session/chat-looks.tsx`: a new look is an entry there, its id in `chat-style.ts` and a block in the sheet). Raw colours, spacing, radii, fonts, shadows and motion belong in tokens: `tokens.test.ts` and `swatch-folding.test.ts`, beside `tokens.css`, check them.

## Tests

- Unit tests sit next to the code (`tiles.ts` is tested in `tiles.test.ts`). Run them first, before any Playwright run.
- Playwright specs are in `e2e/` (about 140). Helpers: `launch.ts` (start the app on a temporary data dir), `agent-helpers.ts`, `board-helpers.ts`, `master-helpers.ts`, `settings-helpers.ts`, `windows.ts`.
- Visual specs are in `e2e/visual/` (`shared.ts` holds their setup); their baselines are in `e2e/visual.spec.ts-snapshots/`.
- Each Playwright run launches the app and costs far more than a unit test: name the spec, and use `-g` for one test.
