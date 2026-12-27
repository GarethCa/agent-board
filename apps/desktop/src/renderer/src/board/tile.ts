import { createContext } from 'react';
import type { Node } from '@xyflow/react';
import type { Agent, DocumentSummary, Effort, ExternalSession, Harness, NewAgentsOn, PullRequest, RecentFolder, ReviewPage, Shell, HuddleChatKind, HuddleWatchChange, SimulatorDevice } from '@agent-board/daemon/protocol';
import type { StartKind } from '../whiteboard/sheet-starts';
import type { ClickOpens } from './click-opens';
import type { WindowPath } from './expanded';
import type { HuddleView, HuddleViews } from './huddle-view';
import { renameDirect, type RenameTarget } from './rename';
import type { ShownStart } from './use-agent-starts';

/** What a tile shows, whatever representation draws it. */
export type TileData = {
  label: string;
  /** The harness the session runs, or null for a shell session. */
  harness: Harness | null;
  /** This tile's representation, overriding the board-wide one. */
  style?: string;
  /** The agent the tile stands for; unset for placeholder tiles. */
  agent?: Agent;
  /** The name of the agent's repo, when its tile sits outside every zone of that repo. */
  repo?: string;
  /** The external session the tile stands for, instead of an agent. */
  external?: ExternalSession;
  /** The shell tile the tile stands for, instead of an agent. */
  shell?: Shell;
  /** The agent being started the tile stands for, until it is an agent: its tile is `StartTile`'s. */
  start?: ShownStart;
  /** Expanded in place: drawn by `ExpandedTile` rather than the representation. */
  expanded?: true;
  /** A closed agent shrunk to a chip: drawn by `FoldedChip`, at `CHIP_SIZE`. */
  folded?: true;
  /** How far a folded chip is drawn below its tile's saved top, px, to sit centred in the tile's place: drawn only, never saved. */
  lift?: number;
  /** The orchestrator that started the agent, while it is on the board. */
  from?: { sessionId: string; name: string };
  /** How many agents on the board the agent started, as an orchestrator. */
  crew?: number;
  /** How many of those flag it for a look (`AgentFlag.to`), waiting for its answer. */
  crewFlags?: number;
  /** For a reviewer, the agent it reviews, while it is on the board: its card says when it waits for it. */
  implementer?: Agent;
  /** The tabs of the agent's session window, when it has any: its shells chip lists their shells. */
  tabs?: Shell[];
  /** For a huddle's chat (`Agent.huddleChat`) drawn as its huddle, the helpers it holds, in order: they have no tiles of their own, and the chat's tile shows their asks. */
  helpers?: Agent[];
};

export type TileNodeType = Node<TileData, 'tile'>;

/** The props every representation's tile component takes. */
export interface TileProps {
  id: string;
  tile: TileData;
  /** Whether it is the one thing selected on the board: a click on its name then starts a rename, as in Finder. */
  selected?: boolean;
}

/** What a tile can ask the board to do with its agent. */
export interface TileActions {
  /**
   * Expands the tile (by node id) in place, or brings it to the front if it is expanded. A session already in its own
   * OS window has that window brought forward instead.
   */
  expand(nodeId: string): void;
  /** Unfolds a closed agent's chip to its full tile (`open`), or folds the tile back to its chip. */
  setFolded(nodeId: string, folded: boolean): void;
  /**
   * Returns the expanded tile to compact; its session keeps running. A huddle in the terminal view goes to its card.
   * `via` names the way the user collapsed it, for the expanded-tile trace.
   */
  collapse(nodeId: string, via?: string): void;
  /** Switches a huddle to its card, its terminal or its board (by node id); it keeps that view. */
  setHuddleView(nodeId: string, view: HuddleView): void;
  /** Zooms into the huddle's own board (by its chat's session id): its chat and helpers as tiles, beside its notes. */
  openHuddleBoard(chatSessionId: string): void;
  /**
   * Saves the size the user let a compact tile go at, and its `place` if resizing from the left or top moved
   * it; both are one undo step. No size puts it back to the default.
   */
  resizeTile(nodeId: string, size: { width: number; height: number } | undefined, place?: { x: number; y: number }): void;
  /**
   * Keeps the size an expanded tile was let go at, for it to open at again, and saves its `place` as let go (its
   * top-left, relative to its parent) if that isn't where its place is saved.
   */
  resizeExpanded(nodeId: string, size: { width: number; height: number }, place: { x: number; y: number }): void;
  /**
   * Opens the tile's session window, maximised (an agent's or a shell tile's; an external session has none), asked by
   * `path`: the header's Maximise opens a pinned tile's window, opening the tile brings a pinned one forward instead.
   */
  maximise(tile: TileData, path: WindowPath): void;
  /** Opens the agent's session window (maximised), collapsing it if expanded. */
  openAgent(agent: Agent): void;
  /**
   * Opens the agent's pop-up over the dimmed board, collapsing it if expanded, asked by `path` ('popUp' unless given):
   * a double-click opens a pinned tile's pop-up, opening the tile (Enter, ⌘K ↵) brings a pinned one forward instead.
   * A huddle's opens on its chat's tab, or on the helper `on` names; a helper its huddle holds opens its
   * huddle's, on its own tab. True once it is up, or the agent's popped-out window has come forward; false if nothing
   * opened (no tile to pop up, or a pinned one brought forward instead).
   */
  popUp(agent: Agent, path?: WindowPath, on?: string): boolean;
  /** Opens the shell tile's session window, with its panes, collapsing it if expanded. */
  openShell(shell: Shell): void;
  /** Opens the agent's session window in its own OS window, collapsing it if expanded. */
  popOutAgent(agent: Agent): void;
  /** Opens the shell tile's session window in its own OS window, collapsing it if expanded. */
  popOutShell(shell: Shell): void;
  /** Asks to delete the shell tile, confirming first if it has live panes. */
  deleteShell(shellId: string): void;
  /** Opens Save as prefab… beside the agent's tile: the agent as a crew of one, without its chat or ticket. */
  saveAsPrefab(agent: Agent): void;
  /** Asks to delete the agent, confirming first if that would lose work. */
  deleteAgent(sessionId: string): void;
  /**
   * Stops the live agent once the user confirms: its session ends, and its worktree, branch and conversation stay. A
   * paused one is ended without waking it.
   */
  stopAgent(sessionId: string): void;
  /**
   * Closes a huddle once the user confirms: its helpers' sessions end, then its chat's; their worktrees, branches and
   * conversations stay.
   */
  closeHuddle(chatSessionId: string): void;
  /** Interrupts what the agent is doing mid-turn, as Ctrl-C at its prompt does. */
  interruptAgent(sessionId: string): void;
  /** Asks which issue to link the agent to. */
  linkIssue(agent: Agent): void;
  /** Opens the agent's schedule editor. */
  scheduleAgent(agent: Agent): void;
  /** Mutes the agent's OS notifications, or unmutes them. */
  setMuted(sessionId: string, muted: boolean): void;
  /** Pins the agent's tile expanded, expanding it, or unpins it. */
  setPinnedExpanded(sessionId: string, pinned: boolean): void;
  /** Sets the agent's reasoning effort: typed at its prompt between turns, or kept for its next restart, as it can. */
  setEffort(sessionId: string, effort: Effort | null): void;
  /** Changes a huddle's watches from its tile's Watches menu: the kinds named and how often. */
  setWatches(sessionId: string, change: HuddleWatchChange): void;
  /** Marks a huddle's watch news read, from its tile's Read. */
  readWatches(sessionId: string): void;
  /**
   * Gives the agent a role (a built-in one or any name), or none with null; only its role changes, unless `sendTemplate`
   * also sends it the role's template as a message.
   */
  setRole(sessionId: string, role: string | null, sendTemplate?: boolean): void;
  /**
   * Renames an agent's or shell's tile, or labels a shell's pane (a blank name takes a pane's label off). Rejects if
   * it could not (after saying why), so the field can stay as it was. Undoable on the board.
   */
  rename(target: RenameTarget, name: string): Promise<void>;
  /** Opens a link from a tracker in the browser: the agent's linked issue, or one of its pull requests. */
  openLink(url: string): void;
  /** Takes an external session's tile off the board. */
  dismissExternal(id: string): void;
  /** Asks to resume an external session in agent-board as an agent, in its tile's place. */
  resumeExternal(session: ExternalSession): void;
  /** Starts an agent stopped by a restart, or paused, again; settles once it has (or failing that, said why). */
  resumeAgent(sessionId: string): Promise<void>;
  /** Resumes the rate-limited agent's turn on usage credits; settles once its turn starts (or failing that, said why). */
  continueOnCredits(sessionId: string): Promise<void>;
  /** Tells an agent a restart cut off mid-turn to carry on; settles true once it has, or false once it has said why not. */
  carryOnAgent(sessionId: string): Promise<boolean>;
  /** Pauses the idle agent (hibernates it) to free what it holds; settles once it has (or failing that, said why). */
  pauseAgent(sessionId: string): Promise<void>;
  /** Presses Enter on the message typed at the agent's prompt and never sent; settles once done (or failing that, said why). */
  sendUnsent(sessionId: string): Promise<void>;
  /** Clears the message typed at the agent's prompt and never sent; settles once done (or failing that, said why). */
  clearUnsent(sessionId: string): Promise<void>;
  /** Types the first prompt its session never said it was up for; settles once done (or failing that, said why). */
  typeFirstPrompt(sessionId: string): Promise<void>;
  /** Answers Claude's trust screen with `Yes, I trust this folder`; settles once done (or failing that, said why). */
  trustFolder(sessionId: string): Promise<void>;
  /** Sends again what was sent before the agent was up and never typed; settles once done (or failing that, said why). */
  resendUndelivered(sessionId: string): Promise<void>;
  /** Forgets what was never delivered to the agent; settles once done (or failing that, said why). */
  clearUndelivered(sessionId: string): Promise<void>;
  /** Restarts an ended agent, asking first if the shell its pane dropped into is running something. */
  restartAgent(sessionId: string): void;
  /** Asks for the env vars the agent starts with from now on, then restarts it with them, carrying on its conversation. */
  restartWith(agent: Agent): void;
  /**
   * Wake, by what the agent is (`wakeAct`): starts it again if it is asleep, restarts it in its worktree if it is done or
   * exited, or runs it now if it waits for its clock, whose next time stays as it was. Settles once sent (or said why).
   */
  wakeAgent(agent: Agent): Promise<void>;
  /**
   * Wake in a new conversation: wakes the frozen agent in a new conversation in the same tile, worktree and branch, once; its clock's
   * setting stays as it was. Settles once it has (or failing that, said why).
   */
  wakeFresh(agent: Agent): Promise<void>;
  /** Turns the agent's clock off: it keeps the clock, which runs it no more until it is turned on again. */
  turnClockOff(agent: Agent): void;
  /** Starts a shell tile's panes stopped by a restart again; settles once it has (or failing that, said why). */
  resumeShell(shell: Shell): Promise<void>;
  /** Starts the agent's next review round, spawning its reviewer. */
  startReview(agent: Agent): void;
  /** Who builds a huddle: its chat as the implementer, or its own lead with a builder helper, switched at a hand-off. */
  setHuddleChat(sessionId: string, kind: HuddleChatKind): void;
  /** Where the agents a huddle and its helpers start go: inside it, or on the main board. */
  setNewAgentsOn(sessionId: string, on: NewAgentsOn): void;
  /** Opens the implementer's session window on its Review tab. */
  openReview(implementer: string): void;
  /** Opens the huddle of `chat` on the tab of one of its whiteboards, with a card of kind `start` put on it if given. */
  openWhiteboard(chat: Agent, whiteboard: string, start?: StartKind): void;
  /**
   * Opens the agent's session window on one of its terminal tabs, by id, or on a new shell tab where it
   * started when `tab` is undefined.
   */
  openTab(agent: Agent, tab: string | undefined): void;
  /**
   * Opens one of the agent's pull requests in a PR tab: in its expanded tile, if it is expanded, else in
   * its session window; in the focused pane, or where its tab already is.
   */
  openPullRequest(agent: Agent, pr: PullRequest): void;
  /** Opens a review page the agent wrote as its Review tab, where a PR tab would open. */
  openReviewPage(agent: Agent, page: ReviewPage): void;
  /**
   * Opens the agent's Gate tab where a PR tab would open, and with `run`, runs its gate first (only ever
   * on the user's click), saying why when it can't.
   */
  openGate(agent: Agent, run: boolean): void;
  /** Opens the agent's Plan tab where a PR tab would open. */
  openPlan(agent: Agent): void;
  /** Opens the device's screen as a tab of the agent's window, booting it first if it is off. */
  openSimulator(agent: Agent, device: SimulatorDevice): void;
  /** Goes to the item on the board, closing the pop-up over it. */
  showItem(itemId: string): void;
  /** Opens a document the agent showed as its Document tab, where a PR tab would open. */
  openDoc(agent: Agent, document: DocumentSummary): void;
  /** Starts a failed start again, asking first when its warning must be confirmed (`AgentStart.confirm`). */
  retryStart(start: ShownStart): void;
  /** Starts again an agent whose harness exited before its first hook, with the first message it was started with. */
  retryAgentStart(sessionId: string): void;
  /** Takes an agent being started off the board, stopping it if it is still going. */
  dismissStart(sessionId: string): void;
  /** Renames an agent being started; rejects if it could not (after saying why), so the field can stay as it was. */
  renameStart(sessionId: string, name: string): Promise<void>;
}

/** The huddles switched by hand to the card or the terminal: the rest show as Settings › Board says. */
export const HuddleViewsContext = createContext<HuddleViews>({});

/** What a double-click on an agent's or shell tile opens: its tiles' tooltips and ⋯ menus say so. */
export const ClickOpensContext = createContext<ClickOpens>('window');

/** What a tile's actions do with no board to do them on: nothing, but rename. A popped-out window starts from these. */
export const NO_TILE_ACTIONS: TileActions = {
  expand: () => {},
  collapse: () => {},
  setHuddleView: () => {},
  openHuddleBoard: () => {},
  setFolded: () => {},
  resizeTile: () => {},
  resizeExpanded: () => {},
  maximise: () => {},
  openAgent: () => {},
  popUp: () => false,
  openShell: () => {},
  popOutAgent: () => {},
  popOutShell: () => {},
  deleteShell: () => {},
  saveAsPrefab: () => {},
  deleteAgent: () => {},
  stopAgent: () => {},
  closeHuddle: () => {},
  interruptAgent: () => {},
  linkIssue: () => {},
  scheduleAgent: () => {},
  setMuted: () => {},
  setPinnedExpanded: () => {},
  setEffort: () => {},
  setWatches: () => {},
  readWatches: () => {},
  setRole: () => {},
  // Outside the board (a popped-out window) there is no history to record in.
  rename: async (target, name) => void (await renameDirect(target, name)),
  openLink: () => {},
  dismissExternal: () => {},
  resumeExternal: () => {},
  resumeAgent: async () => {},
  continueOnCredits: async () => {},
  carryOnAgent: async () => false,
  pauseAgent: async () => {},
  sendUnsent: async () => {},
  clearUnsent: async () => {},
  typeFirstPrompt: async () => {},
  trustFolder: async () => {},
  resendUndelivered: async () => {},
  clearUndelivered: async () => {},
  restartAgent: () => {},
  restartWith: () => {},
  wakeAgent: async () => {},
  wakeFresh: async () => {},
  turnClockOff: () => {},
  resumeShell: async () => {},
  startReview: () => {},
  setHuddleChat: () => {},
  setNewAgentsOn: () => {},
  openReview: () => {},
  openWhiteboard: () => {},
  openTab: () => {},
  openGate: () => {},
  openPlan: () => {},
  openSimulator: () => {},
  showItem: () => {},
  openDoc: () => {},
  openPullRequest: () => {},
  openReviewPage: () => {},
  retryStart: () => {},
  retryAgentStart: () => {},
  dismissStart: () => {},
  renameStart: async () => {},
};

export const TileActionsContext = createContext<TileActions>(NO_TILE_ACTIONS);

/** What a shell tile's folder chip needs: home, to show it as `~`, and where to open a new pane. */
export interface ShellFolders {
  /** The home directory loose shells start in; undefined until the daemon says. */
  home: string | undefined;
  /** The folders to offer: recent repos and folders. */
  recent(): Promise<RecentFolder[]>;
  /** Opens a new pane of the shell in `cwd`, or in a folder the user browses for without one. */
  newPaneIn(shell: Shell, cwd?: string): void;
}

export const ShellFoldersContext = createContext<ShellFolders>({ home: undefined, recent: async () => [], newPaneIn: () => {} });
