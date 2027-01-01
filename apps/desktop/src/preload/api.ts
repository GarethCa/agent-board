import type {
  HuddleWatchChange,
  Whiteboard,
  WhiteboardChange,
  WhiteboardChanged,
  WhiteboardChangedEvent,
  WhiteboardOp,
  WhiteboardRemovedEvent,
  WhiteboardUpdatedEvent,
  WhiteboardView,
  SimulatorsState,
  SimulatorInput,
  SimulatorStream,
  SimulatorsUpdatedEvent,
  Board,
  BoardsChangedEvent,
  BoardPausePreview,
  CreateBoardParams,
  MoveToBoardParams,
  DeleteBoardParams,
  DeleteBoardResult,
  MoveToBoardResult,
  UndoMoveResult,
  UpdateBoardParams,
  Agent,
  LaunchSettings,
  Crew,
  CrewPrefab,
  LibraryPrefab,
  PrefabPlaces,
  PrefabStarted,
  PrefabDraft,
  PrefabDraftAddedEvent,
  PrefabDraftRemovedEvent,
  Effort,
  GivenRole,
  EffortApplies,
  HarnessModels,
  AgentRecordKind,
  AgentRemovedEvent,
  AgentSkill,
  SkillsPlace,
  SkillUses,
  AgentStart,
  AgentStartEndedEvent,
  AgentStartingEvent,
  AgentTranscriptChangedEvent,
  AgentUpdatedEvent,
  BoardItem,
  StepAnswer,
  BuildInfo,
  ClockData,
  ClockPlace,
  ClockStatus,
  HistoryVersion,
  TileDeleteRefusedEvent,
  TodoChange,
  QueueChange,
  QueueJob,
  QueueView,
  TakenJob,
  ClockUpdatedEvent,
  CommandTyped,
  Connector,
  ConnectorRemovedEvent,
  ConnectorUpdatedEvent,
  CreateConnectorParams,
  CreateFlowEdgeParams,
  DaemonMethods,
  DaemonSettings,
  SettingsChange,
  SettingsUpdatedEvent,
  UsageReading,
  UsageUpdatedEvent,
  FlowCommandApproval,
  FlowEdge,
  IntakeFlow,
  IntakeFlowLive,
  IntakeGraph,
  IntakeLogLine,
  IntakeLimitState,
  IntakeReplay,
  IntakeWebhook,
  IntakeStepAnswer,
  IntakeItemEvent,
  IntakeLoose,
  IntakeLooseEvent,
  IntakePlace,
  IntakeItemStatus,
  IntakeItemSummary,
  IntakeUpdatedEvent,
  FlowEdgeSent,
  FlowEdgeRemovedEvent,
  FlowEdgeUpdatedEvent,
  FlowDeliveredPayload,
  FlowPayloadPreview,
  RoleTemplate,
  CheckoutState,
  UpdateFlowEdgeParams,
  PullRequestActed,
  PullRequestDetails,
  OpenPullRequest,
  PullRequestRef,
  ReviewRound,
  ReviewPage,
  ReviewPageUpdatedEvent,
  ReviewPress,
  ReviewPressParams,
  ReviewUpdatedEvent,
  CreateItemParams,
  ImageRef,
  CreateShellTileParams,
  DaemonHealth,
  ExternalHooksStatus,
  ExternalRemovedEvent,
  ExternalSession,
  ExternalResumePlan,
  ExternalResumeWhere,
  ExternalUpdatedEvent,
  ItemRemovedEvent,
  ItemUpdatedEvent,
  PermissionDecision,
  PromptAnswer,
  RemoveAskResult,
  ScheduleSpec,
  SetupTool,
  SessionExitedEvent,
  SessionInfo,
  SessionOutputEvent,
  SessionSnapshotEvent,
  PackageScripts,
  ShellOwner,
  ShellPlace,
  WindowLayoutEvent,
  WindowOwner,
  PaneLayout,
  Shell,
  ShellOutput,
  HuddleBoardPlace,
  TileMove,
  TranscriptChunk,
  ChatSearchResult,
  ToolCheck,
  ShellRemovedEvent,
  ShellUpdatedEvent,
  SpawnAgentParams,
  AskSelectionParams,
  StartMasterParams,
  SplitDirection,
  TerminalSize,
  IssueFilters,
  IssuePick,
  TrackerIssue,
  TrackerProject,
  TrackerProvider,
  TrackerScope,
  TrackerStatus,
  UpdateConnectorParams,
  UpdateItemParams,
  GitHubRepoSource,
  NewZoneParams,
  CheckedFolder,
  RecentFolder,
  WorkflowRun,
  Zone,
  ZoneBinding,
  ZoneLayout,
  ClusterPlaces,
  ClusterStyle,
  ZoneRemovedEvent,
  ZoneUpdatedEvent,
  ZoneFoldResult,
  CleanUpResult,
  CleanUpUndo,
  ZoneSettings,
  ZoneUnfoldResult,
  ZoneSnapshot,
  ZoneTracker,
  OrchestratorActivity,
  OrchestratorActivityEvent,
  GateCleanup,
  GateLog,
  GateMerged,
  GateRun,
  GateStatus,
  GateUpdatedEvent,
  HeldDelete,
  AskAnswer,
  Plan,
  PlanOutcome,
  PlanSummary,
  DocumentContent,
  DocumentSummary,
  LayoutMeasured,
  HuddleArrangeResult,
  HuddleChatKind,
  NewAgentsOn,
  WorktreeUsage,
  NoticesUpdatedEvent,
  NoticesView,
  NoticeTestResult,
  QuietHours,
} from '@agent-board/daemon/protocol';
import type { Placement, Surface, WindowLayout } from '@agent-board/daemon/window-layout';
import type { Appearance } from '../shared/appearance';
import type { DockMode } from '../shared/dock';
import type { InterfaceSize } from '../shared/interface-size';
import type { MenuBarCommand, MenuBarState } from '../shared/menu-bar';
import type { MermaidDrawing, MermaidLook } from '../shared/mermaid';
import type { DrawnSheet, ExportAsk, Exported, SheetToDraw, SourceAsk } from '../shared/whiteboard-export';

/** The app lost its connection to the daemon for this attachment; the session itself may still be running. */
export interface SessionDetachedEvent {
  type: 'session.detached';
  sessionId: string;
}

/** The session could not be attached, e.g. because it has already ended. */
export interface SessionAttachFailedEvent {
  type: 'session.attachFailed';
  sessionId: string;
  message: string;
}

/** What a session window hears about the session it shows. */
export type SessionStreamEvent =
  | SessionSnapshotEvent
  | SessionOutputEvent
  | SessionExitedEvent
  | SessionDetachedEvent
  | SessionAttachFailedEvent;

/** The daemon and build IPC channels between the preload and main. */
export const DAEMON_IPC = {
  health: 'daemon:health',
  build: 'daemon:build',
  restart: 'daemon:restart',
} as const;

/** The outcome of restarting the daemon. */
export type RestartDaemonResult = { status: 'restarted' } | { status: 'sessions-live'; liveSessions: number };

/** The IPC channels between the preload and main. */
export const SESSION_IPC = {
  list: 'session:list',
  attach: 'session:attach',
  detach: 'session:detach',
  write: 'session:write',
  resize: 'session:resize',
  kill: 'session:kill',
  cwd: 'session:cwd',
  revealFolder: 'session:revealFolder',
  revealFile: 'session:revealFile',
  /** main → renderer: `(attachId, SessionStreamEvent)` for an attachment. */
  event: 'session:event',
  /** main → renderer: `(SessionExitedEvent)` for every session that ends. */
  exited: 'session:exited',
} as const;

export interface SessionsApi {
  /** Live sessions. */
  list(): Promise<SessionInfo[]>;
  /**
   * Streams the session: a snapshot of its scrollback and screen first, then its output, and its exit. Returns the
   * function that stops streaming; the session keeps running.
   */
  /** With `streamOnly`, its connection hears only this stream and that sessions ended, for one held open a long time. */
  attach(sessionId: string, onEvent: (event: SessionStreamEvent) => void, options?: { streamOnly?: boolean }): () => void;
  write(sessionId: string, data: string): void;
  resize(sessionId: string, size: TerminalSize): Promise<void>;
  /** Ends the session's process; resolves with the ended session. */
  kill(sessionId: string): Promise<SessionInfo>;
  /** The folder the session is in now; where it was last seen once it has ended. */
  cwd(sessionId: string): Promise<string>;
  /** Reveals a folder in the OS file manager (Finder), selected in its parent. Never opens it: a `.app` would launch. */
  revealFolder(path: string): Promise<void>;
  /** Reveals a file in the OS file manager, selected in its folder; never opens it. */
  revealFile(path: string): Promise<void>;
  /** Calls `listener` whenever any session ends. Returns the unsubscribe function. */
  onExited(listener: (event: SessionExitedEvent) => void): () => void;
}

/** The outcome of the daemon looking at a folder the user picked. */
export type CheckFolderResult =
  | { status: 'ok'; folder: CheckedFolder }
  | { status: 'rejected'; message: string };

/** The outcome of asking the user for a folder and binding an unbound zone to it. */
export type BindZoneResult =
  | { status: 'bound'; zone: Zone }
  | { status: 'cancelled' }
  /** The zone can't be bound to the picked folder (e.g. it is not in a git repo, or not empty); `message` says why. */
  | { status: 'rejected'; message: string };

/** The outcome of adding a zone for a folder the daemon may refuse. */
export type AddFolderResult =
  | { status: 'added'; zone: Zone }
  /** The folder can't be a zone (e.g. it is no longer in a git repo); `message` says why. */
  | { status: 'rejected'; message: string };

/** The GitHub repos gh can see, or `needsLogin` when gh is not logged in (`refused` says what gh said). */
export type GitHubReposResult = { status: 'ok'; repos: GitHubRepoSource[] } | { status: 'needsLogin'; refused?: string };

/** A zone added, changed or removed, as the daemon announces it. */
export type ZoneChange = ZoneUpdatedEvent | ZoneRemovedEvent;

/** The zone IPC channels between the preload and main. */
export const ZONE_IPC = {
  list: 'zone:list',
  addFolder: 'zone:addFolder',
  addUnbound: 'zone:addUnbound',
  clone: 'zone:clone',
  cancelClone: 'zone:cancelClone',
  recentFolders: 'zone:recentFolders',
  githubRepos: 'zone:githubRepos',
  checkFolder: 'zone:checkFolder',
  findCopies: 'zone:findCopies',
  checkoutState: 'zone:checkoutState',
  bind: 'zone:bind',
  update: 'zone:update',
  placeClusters: 'zone:placeClusters',
  configure: 'zone:configure',
  followRule: 'zone:followRule',
  cleanUp: 'zone:cleanUp',
  undoCleanUp: 'zone:undoCleanUp',
  putBackDone: 'zone:putBackDone',
  moveToDone: 'zone:moveToDone',
  fold: 'zone:fold',
  unfold: 'zone:unfold',
  setTracker: 'zone:setTracker',
  unbind: 'zone:unbind',
  initRepo: 'zone:initRepo',
  setDefaultRepo: 'zone:setDefaultRepo',
  roleTemplates: 'zone:roleTemplates',
  setRoleTemplate: 'zone:setRoleTemplate',
  resetRoleTemplate: 'zone:resetRoleTemplate',
  setLook: 'zone:setLook',
  dissolve: 'zone:dissolve',
  restore: 'zone:restore',
  browseFolder: 'zone:browseFolder',
  /** main → renderer: `(ZoneChange)` for every zone change. */
  changed: 'zone:changed',
} as const;

export interface ZonesApi {
  list(): Promise<Zone[]>;
  /**
   * Adds a zone for a folder: a repo zone for a git root, a folder zone for a folder inside a repo. Its name defaults to
   * the folder's.
   */
  addFolder(path: string, params: NewZoneParams): Promise<AddFolderResult>;
  /** Adds an unbound zone, with a name and a colour. */
  addUnbound(params: { name: string } & NewZoneParams): Promise<Zone>;
  /**
   * Adds a zone for the GitHub repo `owner/repo`, which the daemon clones; it is bound once the clone finishes. Its
   * tracker is the repo's GitHub Issues unless `params.tracker` names another.
   */
  clone(repo: string, params: NewZoneParams): Promise<Zone>;
  /** Stops a zone's clone: the zone goes, with what was cloned. */
  cancelClone(id: string): Promise<void>;
  /** The folders zones were made for, most recently first. */
  recentFolders(): Promise<RecentFolder[]>;
  /** The GitHub repos gh can see, most recently pushed first, with the local clone of each the daemon knows. */
  githubRepos(): Promise<GitHubReposResult>;
  /**
   * Has the daemon look at a picked folder: in a git repo, and with `repo` (`owner/repo`) set, a copy of that GitHub
   * repo. `rejected` says why not.
   */
  checkFolder(path: string, repo?: string): Promise<CheckFolderResult>;
  /** Has the daemon look one level deep in the usual code folders for copies of GitHub repos; resolves with how many it found. */
  findCopies(): Promise<number>;
  /** The branch the checkout holding `path` is on, its default branch, and whether it has uncommitted changes. Only reads. */
  checkoutState(path: string): Promise<CheckoutState>;
  /** Shows a folder picker and binds the unbound zone to the picked folder, as a repo or as a new project. */
  bind(id: string, as: ZoneBinding): Promise<BindZoneResult>;
  /**
   * Moves and resizes a zone; with `lanes`, sets its lanes area too (null for lanes that fill it); with `byHand`, says
   * whether the user gave it this size.
   */
  update(id: string, layout: ZoneLayout & { lanes?: ZoneLayout | null; byHand?: boolean }): Promise<Zone>;
  /** Sets what the user placed in a zone's clusters in one cluster style, or clears it with null (Tidy, Re-sort). */
  placeClusters(id: string, style: ClusterStyle, places: ClusterPlaces | null): Promise<Zone>;
  /** Changes a zone's settings. */
  configure(id: string, settings: Partial<ZoneSettings>): Promise<Zone>;
  /**
   * Puts `tiles` (tile keys) the user placed by hand back under the zone's layout rule, and lays the zone out by it;
   * `reflow`, as a Tidy, afresh (a Spine zone's bands out of the columns they kept).
   */
  followRule(id: string, tiles: string[], reflow?: boolean): Promise<Zone>;
  /** Cleans a Spine zone up: notes and docs to their agents' bands, finished tickets to its Done line. */
  cleanUp(id: string): Promise<CleanUpResult>;
  /** Puts a zone's tidy back as it was. */
  undoCleanUp(id: string, undo: CleanUpUndo): Promise<Zone>;
  /** Puts a ticket on a zone's Done line (its key) back on the board. */
  putBackDone(id: string, key: string): Promise<Zone>;
  /** Folds the finished ticket an agent works on into its zone's Done line, by hand, with what Undo needs. */
  moveToDone(id: string, sessionId: string): Promise<CleanUpResult>;
  /** Folds a zone to a chip: its agents that can pause are paused, and the result says which were kept live and why. */
  fold(id: string): Promise<ZoneFoldResult>;
  /** Unfolds a zone. Its paused agents stay paused unless `wake` asks for them. */
  unfold(id: string, wake?: boolean): Promise<ZoneUnfoldResult>;
  /** Binds the zone to a tracker team, or unbinds it with null. */
  setTracker(id: string, tracker: ZoneTracker | null): Promise<Zone>;
  /** Unbinds the zone back into a group: no repo, tracker or default repo. Its agents keep their own repos. */
  unbind(id: string): Promise<Zone>;
  /** Makes a group's folder of the user's a git repo (`git init`, no commit) and binds the zone to it. */
  initRepo(id: string): Promise<Zone>;
  /** Sets a group's default repo (a repo, or a folder in one), or clears it with null. */
  setDefaultRepo(id: string, path: string | null): Promise<Zone>;
  /** The zone's prompt template for each role. */
  roleTemplates(id: string): Promise<RoleTemplate[]>;
  /** Saves the zone's template for a role. */
  setRoleTemplate(id: string, role: string, body: string): Promise<RoleTemplate>;
  /** Puts the zone's template for a role back to its seed, the repo's worker prompt or the app's own. */
  resetRoleTemplate(id: string, role: string): Promise<RoleTemplate>;
  /** Renames the zone, recolours it (`#rrggbb`) and/or sets its fill opacity (a percent, or null for the theme's own). */
  setLook(id: string, look: { name?: string; color?: string; fillOpacity?: number | null }): Promise<Zone>;
  /**
   * Deletes a zone of any kind in one step: its tiles go loose where they are drawn, then it goes; its items stay, and
   * no session, worktree, branch or repo folder is touched. With `deleteClone`, a managed clone's folder goes too, and
   * `cloneError` says why it could not (the zone is deleted all the same).
   */
  dissolve(id: string, options?: { deleteClone?: boolean }): Promise<{ cloneError: string | null }>;
  /** Makes a deleted zone again, under its own id and with what it had, bound to its repo if it still resolves; undoing a delete does. */
  restore(zone: ZoneSnapshot): Promise<Zone>;
  /** Shows a folder picker ("Browse…") titled `title`, and resolves with the picked folder, or undefined if cancelled. */
  browseFolder(title: string): Promise<string | undefined>;
  /** Calls `listener` whenever a zone is added, changed or removed, by any window or by a clone. Returns the unsubscribe function. */
  onChanged(listener: (change: ZoneChange) => void): () => void;
}

/** A board item changed or was deleted. */
export type ItemChange = ItemUpdatedEvent | ItemRemovedEvent;

/** The board IPC channels between the preload and main (ADR 0030). */
export const BOARD_IPC = {
  list: 'board:list',
  open: 'board:open',
  create: 'board:create',
  update: 'board:update',
  reorder: 'board:reorder',
  setMuted: 'board:setMuted',
  setPaused: 'board:setPaused',
  pausePreview: 'board:pausePreview',
  moveItems: 'board:moveItems',
  undoMove: 'board:undoMove',
  delete: 'board:delete',
  undoDelete: 'board:undoDelete',
  undoTileDelete: 'board:undoTileDelete',
  /** main → renderer: `(TileDeleteRefusedEvent)`, once an undoable delete's time was up and it was refused. */
  tileDeleteRefused: 'board:tileDeleteRefused',
  /** main → renderer: `(BoardsChangedEvent)`, the whole list, after any board changes or is opened. */
  changed: 'board:changed',
} as const;

/** What `boards.undoMove` came to: how many went back, or the daemon's word that the undo is gone. */
export type UndoMoveOutcome = ({ status: 'restored' } & UndoMoveResult) | { status: 'gone'; message: string };

export interface BoardsApi {
  /** Every board, in the user's order. */
  list(): Promise<Board[]>;
  /** Makes `id` the board the app shows, and opens on next time (`lastBoard`). Every window hears it. */
  open(id: string): Promise<Board>;
  /** Makes a board, last in the user's order; it is not opened. */
  create(params: CreateBoardParams): Promise<Board>;
  /** Changes what `params` gives of a board (renaming is `{ id, name }`); null clears its default repo or folder. */
  update(params: UpdateBoardParams): Promise<Board>;
  /** Puts the boards in the order of `ids`, which names every board once. */
  reorder(ids: string[]): Promise<Board[]>;
  /** Mutes or unmutes a board for this viewer: its agents' alerts are not raised. */
  setMuted(id: string, muted: boolean): Promise<Board>;
  /**
   * Pauses a board, or resumes it: its agents pause as their turns end (one waiting on you once answered), and its
   * clocks skip; a resume wakes the agents the pause paused, and its clocks fire again from their next fire time.
   */
  setPaused(id: string, paused: boolean): Promise<Board>;
  /** What pausing a board would do now, for its confirm. */
  pausePreview(id: string): Promise<BoardPausePreview>;
  /**
   * Moves zones (with what is in them), tiles and items to another board, running agents still running. With
   * `dryRun` it moves nothing and says what would move and which lines would be removed.
   */
  moveItems(params: MoveToBoardParams): Promise<MoveToBoardResult>;
  /**
   * Puts back a move by the `undo` it returned. Says it is `gone` when the undo is too old or was already used, so no
   * one offers it again; fails for a refusal a later try may get past.
   */
  undoMove(undo: string): Promise<UndoMoveOutcome>;
  /**
   * Deletes a board with its zones and items. With agents or shells on it, `move` or `close` says what becomes of them
   * first; with none, `undoable` hides it and removes it once its Undo has run out.
   */
  delete(params: DeleteBoardParams): Promise<DeleteBoardResult>;
  /** Puts back a board an undoable delete hid, by the `undo` it returned. */
  undoDelete(undo: string): Promise<Board>;
  /** Puts back an agent or shell an undoable delete took off the board, by the `undo` it returned. */
  undoTileDelete(undo: string): Promise<void>;
  /** Calls `listener` when an undoable delete was refused once its time was up. Returns the unsubscribe function. */
  onTileDeleteRefused(listener: (refused: TileDeleteRefusedEvent) => void): () => void;
  /** Calls `listener` with the whole list after any board changes or is opened. Returns the unsubscribe function. */
  onChanged(listener: (change: BoardsChangedEvent) => void): () => void;
}

/** A change to a connector, as the daemon announces it. */
export type ConnectorChange = ConnectorUpdatedEvent | ConnectorRemovedEvent;

/** The connector IPC channels between the preload and main. */
export const CONNECTOR_IPC = {
  list: 'connector:list',
  create: 'connector:create',
  update: 'connector:update',
  delete: 'connector:delete',
  /** main → renderer: `(ConnectorChange)` for every connector change. */
  changed: 'connector:changed',
} as const;

export interface ConnectorsApi {
  list(): Promise<Connector[]>;
  create(params: CreateConnectorParams): Promise<Connector>;
  /** Changes the look or label of a connector. */
  update(params: UpdateConnectorParams): Promise<Connector>;
  delete(id: string): Promise<void>;
  /**
   * Calls `listener` whenever a connector is created, changed or deleted by any window. One that goes with an object at
   * its end is not announced: drop it when the object goes. Returns the unsubscribe function.
   */
  onChanged(listener: (change: ConnectorChange) => void): () => void;
}

/** A change to a flow edge, a delivery along it included, as the daemon announces it. */
export type FlowEdgeChange = FlowEdgeUpdatedEvent | FlowEdgeRemovedEvent;

/** The simulators IPC channels between the preload and main. */
export const SIMULATOR_IPC = {
  list: 'simulators:list',
  boot: 'simulators:boot',
  shutdown: 'simulators:shutdown',
  stream: 'simulators:stream',
  tryLive: 'simulators:tryLive',
  release: 'simulators:release',
  input: 'simulators:input',
  screenshot: 'simulators:screenshot',
  putOnBoard: 'simulators:putOnBoard',
  bringBack: 'simulators:bringBack',
  changed: 'simulators:changed',
} as const;

/**
 * Xcode's simulators, for the board's simulator tiles: listing, booting and shutting them down, and wanting a booted
 * one's screen while a tile shows it.
 */
export interface SimulatorsApi {
  list(): Promise<SimulatorsState>;
  boot(udid: string): Promise<SimulatorsState>;
  shutdown(udid: string): Promise<SimulatorsState>;
  /**
   * `holder` (a tile's id) in this window wants the booted simulator's screen, until it lets go with `release` or the
   * window closes. Fails for a device that isn't booted.
   */
  stream(udid: string, holder: string): Promise<SimulatorStream>;
  /** Tries a view-only simulator's live screen again: it goes back to live if a frame arrives, and stays as it is if not. */
  tryLive(udid: string): Promise<SimulatorStream>;
  release(udid: string, holder: string): Promise<void>;
  /** Sends a tap, a swipe's step, a key, a scroll, a button or a rotation to a simulator whose screen is streaming. */
  input(udid: string, input: SimulatorInput): Promise<void>;
  /** Saves a PNG of a booted simulator's screen where the Simulator app saves its own, and says where it went. */
  screenshot(udid: string): Promise<{ path: string }>;
  /** Puts a simulator that is a tab of the huddle `sessionId` on the board, as a tile right of it; its tab stays, dimmed. */
  putOnBoard(udid: string, sessionId: string): Promise<BoardItem>;
  /** Brings a simulator put on the board from the huddle `sessionId` back into its pop-up: the tile goes, its tab is live again. */
  bringBack(udid: string, sessionId: string): Promise<null>;
  /** Calls `listener` with the simulators each time a device or its stream changes. Returns the unsubscribe function. */
  onChanged(listener: (change: SimulatorsUpdatedEvent) => void): () => void;
}

/** The intake flow IPC channels between the preload and main: a flow board reads its flows with them. */
export const INTAKE_IPC = {
  list: 'intake:list',
  get: 'intake:get',
  items: 'intake:items',
  trail: 'intake:trail',
  origins: 'intake:origins',
  testFire: 'intake:testFire',
  save: 'intake:save',
  keep: 'intake:keep',
  discard: 'intake:discard',
  log: 'intake:log',
  replay: 'intake:replay',
  answers: 'intake:answers',
  sendNow: 'intake:sendNow',
  live: 'intake:live',
  ok: 'intake:ok',
  done: 'intake:done',
  drop: 'intake:drop',
  arrange: 'intake:arrange',
  loose: 'intake:loose',
  setLoose: 'intake:setLoose',
  webhook: 'intake:webhook',
  webhookSecret: 'intake:webhookSecret',
  /** main → renderer: `(IntakeUpdatedEvent)` when a flow is saved, paused, resumed or deleted, and as what it shows live changes. */
  changed: 'intake:changed',
  /** main → renderer: `(IntakeItemEvent)` when an item comes into a flow, starts its steps, or ends. */
  itemChanged: 'intake:itemChanged',
  /** main → renderer: `(IntakeLooseEvent)` when a flow board's loose steps change. */
  looseChanged: 'intake:looseChanged',
  /** main → renderer: no arguments, when the app reached the daemon (again). */
  reset: 'intake:reset',
} as const;

export interface IntakeApi {
  /** The flows on a flow board, oldest first; on every flow board when none is given. */
  list(boardId?: string): Promise<{ flows: IntakeFlow[] }>;
  /** A flow, with its limits as they stand: who holds a slot, who waits. */
  get(id: string): Promise<IntakeFlow & { limits: IntakeLimitState[] }>;
  /** A flow's items, newest first; only those with `status` when given, and at most `limit` (the daemon's own cap when not). */
  items(flowId: string, status?: IntakeItemStatus, limit?: number): Promise<{ items: IntakeItemSummary[] }>;
  /** An item in full, each step it passed, and what it made. */
  trail(itemId: string): Promise<DaemonMethods['intake.trail']['result']>;
  /** Every agent and job a flow started, with the item that did: what their tiles and lines link back to. */
  origins(): Promise<DaemonMethods['intake.origins']['result']>;
  /** An item run through a flow without anything done. */
  testFire(flowId: string, itemId: string): Promise<DaemonMethods['intake.testFire']['result']>;
  /**
   * Saves a flow as the user: a new version of flow `id` made to `baseVersion` (refused when someone saved after it), or
   * a new flow on board `boardId` when `id` is left out.
   */
  save(change: { id: string; baseVersion: number; name: string; graph: IntakeGraph } | { boardId: string; name: string; graph: IntakeGraph }): Promise<IntakeFlow>;
  /** Keeps a draft an agent made: it goes live. */
  keep(id: string): Promise<IntakeFlow>;
  /** Discards a draft an agent made. */
  discard(id: string): Promise<void>;
  /** A flow's log, newest first: who made, saved and kept each version among it. */
  log(flowId: string, limit?: number): Promise<{ lines: IntakeLogLine[] }>;
  /**
   * Runs a change to a flow on its last items, nothing done: those it would send elsewhere, and with `nodeId` how many
   * each answer of that step gets.
   */
  replay(flowId: string, graph: IntakeGraph, nodeId?: string): Promise<IntakeReplay>;
  /** A step's last answers, newest first; at most `limit` (the daemon's own cap when not). */
  answers(flowId: string, nodeId: string, limit?: number): Promise<{ answers: IntakeStepAnswer[] }>;
  /** Lets an item waiting at a limit through it now, once, though the limit is full. */
  sendNow(itemId: string): Promise<null>;
  /** What a flow board's flows show live: line counts, items on their way, stuck steps. Read once: `onChanged` then tells each change to it. */
  live(boardId: string): Promise<{ flows: IntakeFlowLive[] }>;
  /** Gives a held item the user's OK: it goes the way its live state says. Refused if it was held again, or its flow saved, since `heldAt` and `version`. */
  ok(itemId: string, heldAt: string, version: number): Promise<IntakeItemSummary>;
  /** Marks a held item with no one way on as dealt with. */
  done(itemId: string, heldAt: string, version: number): Promise<IntakeItemSummary>;
  /** Drops a held item, or one stuck as its destination is gone. */
  drop(itemId: string): Promise<IntakeItemSummary>;
  /** Sets where a flow's sources and steps sit, replacing its places whole; saves no version. */
  arrange(id: string, places: Record<string, IntakePlace>): Promise<IntakeFlow>;
  /** A flow board's loose steps: placed, joined to nothing, in no flow. */
  loose(boardId: string): Promise<IntakeLoose>;
  /** Sets a flow board's loose steps and their places, replacing them whole. */
  setLoose(boardId: string, graph: IntakeGraph, places: Record<string, IntakePlace>): Promise<IntakeLoose>;
  /** Where to post to a webhook source, on this machine only; made the first time it is asked for. */
  webhook(flowId: string, sourceId: string): Promise<IntakeWebhook>;
  /** The secret a sender to a webhook source must have, from the keychain: read only as the user copies it. */
  webhookSecret(flowId: string, sourceId: string): Promise<{ secret: string }>;
  /** Calls `listener` whenever a flow is saved, paused, resumed or deleted, and as what it shows live changes. Returns the unsubscribe function. */
  onChanged(listener: (event: IntakeUpdatedEvent) => void): () => void;
  /** Calls `listener` whenever an item comes into a flow, starts its steps, or ends. Returns the unsubscribe function. */
  onItem(listener: (event: IntakeItemEvent) => void): () => void;
  /** Calls `listener` whenever a flow board's loose steps change. Returns the unsubscribe function. */
  onLoose(listener: (event: IntakeLooseEvent) => void): () => void;
  /**
   * Calls `listener` when the app reached the daemon (again): changes since it lost it were told to no one, and live ones
   * are told only once `live` is read again. Returns the unsubscribe function.
   */
  onReset(listener: () => void): () => void;
}

/** The Mermaid IPC channels between the preload and main. */
export const MERMAID_IPC = { draw: 'mermaid:draw', withdraw: 'mermaid:withdraw' } as const;

export interface MermaidApi {
  /**
   * Mermaid source as a picture, drawn apart from the window, or what is wrong with it. `by` names the block that shows
   * it: the one it asked for before is drawn no more, if it still waits. `again` tries one that was stopped once more.
   */
  draw(source: string, look: MermaidLook, by: string, again?: boolean): Promise<MermaidDrawing>;
  /** The block `by` shows nothing any more. */
  withdraw(by: string): Promise<void>;
}

/** The channels of a whiteboard's exports: the first two for the user's menus, the rest for the hidden window that draws one. */
export const WHITEBOARD_EXPORT_IPC = {
  save: 'whiteboard-export:save',
  source: 'whiteboard-export:source',
  task: 'whiteboard-export:task',
  drawn: 'whiteboard-export:drawn',
} as const;

export interface WhiteboardExportApi {
  /** Exports a drawing of a whiteboard, asking the user where unless it is copied. Rejects with what went wrong. */
  save(ask: ExportAsk): Promise<Exported>;
  /** Saves the source of its blocks, asking the user where. */
  source(ask: SourceAsk): Promise<Exported>;
  /** For the hidden window: the sheet it is to draw. */
  task(): Promise<SheetToDraw>;
  /** For the hidden window: what it drew. */
  drawn(sheet: DrawnSheet): Promise<void>;
}

/** The whiteboard IPC channels between the preload and main. */
export const WHITEBOARD_IPC = {
  list: 'whiteboard:list',
  read: 'whiteboard:read',
  create: 'whiteboard:create',
  change: 'whiteboard:change',
  undo: 'whiteboard:undo',
  history: 'whiteboard:history',
  place: 'whiteboard:place',
  /** main → renderer: `(WhiteboardEvent)` for every whiteboard made, placed, drawn on or deleted, and as the app reaches the daemon. */
  changed: 'whiteboard:changed',
} as const;

/** The app reached the daemon (again): what changed meanwhile went unheard, so read the whiteboards again. */
export interface WhiteboardsResetEvent {
  type: 'whiteboard.reset';
}

export type WhiteboardEvent = WhiteboardUpdatedEvent | WhiteboardChangedEvent | WhiteboardRemovedEvent | WhiteboardsResetEvent;

export interface WhiteboardsApi {
  /** Every whiteboard, without what is on it. */
  list(): Promise<Whiteboard[]>;
  /** A whiteboard with everything on it, lowest first. */
  read(id: string): Promise<WhiteboardView>;
  /** Makes one; with `huddle`, as a tab of that huddle. */
  create(params: DaemonMethods['whiteboard.new']['params']): Promise<Whiteboard>;
  /** Changes what is on it, all of `ops` or none. `seen` is the last change the user had on show: an edit or a remove needs it. */
  change(id: string, ops: WhiteboardOp[], seen?: number): Promise<WhiteboardChanged>;
  /** Undoes change number `change`, as a change of its own: undoing that one does it again. */
  undo(id: string, change: number): Promise<WhiteboardChanged>;
  /** What was changed on it, the newest first, a page of `WHITEBOARD_HISTORY_PAGE` at a time: those before change `before`, or the latest. */
  history(id: string, before?: number): Promise<WhiteboardChange[]>;
  /** Makes it a tab of a huddle, and no longer of the one it was in. */
  place(params: DaemonMethods['whiteboard.place']['params']): Promise<Whiteboard>;
  /** Calls `listener` for every change to any whiteboard, and when they must be read again. Returns the unsubscribe function. */
  onChanged(listener: (event: WhiteboardEvent) => void): () => void;
}

/** The flow edge IPC channels between the preload and main. */
export const FLOW_EDGE_IPC = {
  list: 'flow-edge:list',
  create: 'flow-edge:create',
  update: 'flow-edge:update',
  preview: 'flow-edge:preview',
  lastPayload: 'flow-edge:lastPayload',
  commands: 'flow-edge:commands',
  approve: 'flow-edge:approve',
  drop: 'flow-edge:drop',
  settings: 'flow-edge:settings',
  setSettings: 'flow-edge:setSettings',
  send: 'flow-edge:send',
  delete: 'flow-edge:delete',
  /** main → renderer: `(FlowEdgeChange)` for every flow edge change. */
  changed: 'flow-edge:changed',
  /** main → renderer: `(SettingsUpdatedEvent)` whenever a daemon setting changes. */
  settingsChanged: 'flow-edge:settingsChanged',
} as const;

export const NOTICE_IPC = {
  get: 'notices:get',
  setEvent: 'notices:setEvent',
  setQuietHours: 'notices:setQuietHours',
  retry: 'notices:retry',
  drop: 'notices:drop',
  addChannel: 'notices:addChannel',
  updateChannel: 'notices:updateChannel',
  removeChannel: 'notices:removeChannel',
  test: 'notices:test',
  /** main → renderer: `(NoticesUpdatedEvent)` whenever where notifications go, or what waits, changes. */
  changed: 'notices:changed',
} as const;

/** Where the daemon sends notifications, its quiet hours, and what waits to be sent. */
export interface NoticesApi {
  get(): Promise<NoticesView>;
  /** Where an event goes, and whether it waits for quiet hours to end: only what is given changes. */
  setEvent(params: DaemonMethods['notices.setEvent']['params']): Promise<NoticesView>;
  setQuietHours(change: Partial<QuietHours>): Promise<NoticesView>;
  /** Tries a channel again now. */
  retry(channelId: string): Promise<NoticesView>;
  /** Drops what waits for a channel: all of it, or the one with `id`. */
  drop(channelId: string, id?: string): Promise<NoticesView>;
  /** Adds a channel, for the events given. Its token goes to the keychain, and is never given back. */
  addChannel(params: DaemonMethods['notices.addChannel']['params']): Promise<NoticesView>;
  /** Changes only what is given. A new server needs the topic and token given again. */
  updateChannel(params: DaemonMethods['notices.updateChannel']['params']): Promise<NoticesView>;
  removeChannel(channelId: string): Promise<NoticesView>;
  /** Sends a few fixed words to what is typed, or to a saved channel, saving nothing. */
  test(params: DaemonMethods['notices.test']['params']): Promise<NoticeTestResult>;
  /** Calls `listener` whenever any of it changes. Returns the unsubscribe function. */
  onChanged(listener: (change: NoticesUpdatedEvent) => void): () => void;
}

export interface FlowEdgesApi {
  list(): Promise<FlowEdge[]>;
  create(params: CreateFlowEdgeParams): Promise<FlowEdge>;
  /** Changes the edge's rules: its trigger, payload, file and conditions; only those given. */
  update(params: UpdateFlowEdgeParams): Promise<FlowEdge>;
  /** What the edge would carry if its agent handed off now. */
  preview(id: string): Promise<FlowPayloadPreview>;
  /** What the edge last delivered, while the daemon remembers it (not across its restart); null before then. */
  lastPayload(id: string): Promise<FlowDeliveredPayload | null>;
  /** What each of the edge's gates and scripts runs now, and whether you approved it. */
  commands(id: string): Promise<FlowCommandApproval[]>;
  /**
   * Approves what `command` runs, as `commands` showed it (its `fingerprint`), for the sender it was read for (`from`);
   * refused if it has changed since, or the edge's sender has.
   */
  approve(id: string, command: string, fingerprint: string, from: string): Promise<FlowEdge>;
  /** Drops the hand-off the edge holds and the delivery it queued, and their copies. */
  drop(id: string): Promise<FlowEdge>;
  /** The daemon's settings: where held hand-offs are kept, what Needs you lists and when it notifies, and more. */
  settings(): Promise<DaemonSettings>;
  setSettings(settings: SettingsChange): Promise<DaemonSettings>;
  /** Calls `listener` whenever a daemon setting changes, from any window. Returns the unsubscribe function. */
  onSettingsChanged(listener: (change: SettingsUpdatedEvent) => void): () => void;
  /** Delivers the edge's payload now; resolves with the edge and how its delivery went. */
  send(id: string): Promise<FlowEdgeSent>;
  delete(id: string): Promise<void>;
  /**
   * Calls `listener` whenever a flow edge is created, changed or deleted by any window, or delivers. One that goes with
   * an agent at its end is not announced: drop it when the agent goes. Returns the unsubscribe function.
   */
  onChanged(listener: (change: FlowEdgeChange) => void): () => void;
}

/** The review IPC channels between the preload and main. */
export const REVIEW_IPC = {
  list: 'review:list',
  start: 'review:start',
  send: 'review:send',
  dismiss: 'review:dismiss',
  merge: 'review:merge',
  setCap: 'review:set-cap',
  /** main → renderer: `(ReviewUpdatedEvent)` for every review round change. */
  changed: 'review:changed',
  pages: 'review:pages',
  press: 'review:press',
  /** main → renderer: `(ReviewPageUpdatedEvent)` for every review page written, pressed, answered or dropped. */
  pagesChanged: 'review:pages-changed',
} as const;

/** Review rounds: an implementer's reviews by ephemeral reviewer agents, and what to do with their docs. */
export interface ReviewsApi {
  list(): Promise<ReviewRound[]>;
  /** Starts the implementer's next round, spawning its reviewer. */
  start(sessionId: string): Promise<ReviewRound>;
  /** Sends the round's doc to its implementer as its next message; rejects, saying why, when it can't take it now. */
  send(id: string): Promise<ReviewRound>;
  /** Deletes the round's reviewer, keeping its doc. */
  dismiss(id: string): Promise<ReviewRound>;
  /** Squash-merges the implementer's open PR, once the round approves it with no open blocker and its checks pass. */
  merge(id: string): Promise<Agent>;
  setCap(sessionId: string, cap: number): Promise<Agent>;
  /**
   * Calls `listener` whenever a round starts or changes in any window. Rounds that go with their implementer are not
   * announced: drop them when it goes. Returns the unsubscribe function.
   */
  onChanged(listener: (change: ReviewUpdatedEvent) => void): () => void;
  /** The review pages agents wrote of pull requests: one agent's, or every agent's. */
  pages(sessionId?: string): Promise<ReviewPage[]>;
  /**
   * Presses a button of an agent's review page: the agent hears it as the user's message. Rejects, saying why, when the
   * agent can't take it (ended, or waiting on the user) or the button is still waiting on its answer.
   */
  press(params: ReviewPressParams): Promise<ReviewPress>;
  /** Calls `listener` whenever a review page is written, pressed, answered or dropped. Returns the unsubscribe function. */
  onPagesChanged(listener: (change: ReviewPageUpdatedEvent) => void): () => void;
}

/** The PR tab's IPC channels between the preload and main. */
export const PULL_REQUEST_IPC = {
  details: 'pull-request:details',
  search: 'pull-request:search',
  approve: 'pull-request:approve',
  merge: 'pull-request:merge',
} as const;

/**
 * A pull request as its PR tab shows it, read from GitHub by the daemon with the user's own gh login: no GitHub token
 * reaches the app. Merge and approve only when the user clicks for it, and never on their own.
 */
export interface PullRequestsApi {
  details(ref: PullRequestRef): Promise<PullRequestDetails>;
  /** The open pull requests of the board's repos, by anyone, each marked with whether a review is asked of the user. */
  search(): Promise<OpenPullRequest[]>;
  /**
   * Approves it as the gh user at `headCommit`, the commit shown, refusing if it has moved on since; answers with it as
   * it is now, or why it couldn't be read again.
   */
  approve(ref: PullRequestRef, headCommit: string): Promise<PullRequestActed>;
  /**
   * Squash-merges it while its head is still `headCommit`, the commit shown; answers as `approve` does. `pastGate` once
   * the user confirmed merging past a gate that hasn't passed on it (`gateBlocked`).
   */
  merge(ref: PullRequestRef, headCommit: string, pastGate: boolean): Promise<PullRequestActed>;
}

/** The merge gate's IPC channels between the preload and main. */
export const GATE_IPC = {
  list: 'gate:list',
  status: 'gate:status',
  run: 'gate:run',
  stop: 'gate:stop',
  log: 'gate:log',
  sendFailure: 'gate:sendFailure',
  merge: 'gate:merge',
  changed: 'gate:changed',
} as const;

/**
 * An agent's merge gate: its zone's gate command run in its worktree, then Merge behind it once the agent has
 * opened a pull request. Each runs only when the user clicks; the app never runs the gate or merges by itself.
 */
export interface GatesApi {
  /** Every agent's latest run. */
  list(): Promise<GateRun[]>;
  /** The agent's latest run, its zone's gate command, the commit its worktree is at and how much is uncommitted. */
  status(sessionId: string): Promise<GateStatus>;
  run(sessionId: string): Promise<GateRun>;
  /** Stops the run and everything it started. */
  stop(sessionId: string): Promise<null>;
  /** A step's log (or, with none, the whole output) from byte `since` on, else its last part. */
  log(sessionId: string, step?: string, since?: number): Promise<GateLog>;
  /** Pastes the failing step's last lines at the agent's prompt, sending nothing; refused while it waits on a permission prompt. */
  sendFailure(sessionId: string, step: string): Promise<null>;
  /**
   * Squash-merges its pull request at `headCommit`, the commit shown, once GitHub (and in a zone with one, the gate)
   * allows, then cleans up as `cleanup` says, keeping a worktree that holds anything that wasn't merged.
   */
  merge(sessionId: string, number: number, headCommit: string, cleanup: GateCleanup): Promise<GateMerged>;
  /** Calls `listener` whenever any agent's run starts, moves on a step or ends. Returns the unsubscribe function. */
  onChanged(listener: (change: GateUpdatedEvent) => void): () => void;
}

/** The IPC channels for agents' questions and plans. */
export const ASK_IPC = {
  answer: 'ask:answer',
  sendAsk: 'ask:send',
  askToCard: 'ask:toCard',
  plans: 'plan:list',
  decide: 'plan:decide',
  editPlan: 'plan:edit',
  markUnsavedEdit: 'plan:markUnsavedEdit',
  unsavedEdits: 'plan:unsavedEdits',
  unsavedEditsChanged: 'plan:unsavedEditsChanged',
  readDoc: 'doc:read',
  saveDoc: 'doc:save',
  commentDoc: 'doc:comment',
  answerStep: 'steps:answer',
  tickStep: 'steps:tick',
  sendSteps: 'steps:send',
} as const;

/** What the user does with the questions and plans agents wait on. Only their clicks answer them. */
export interface AsksApi {
  /**
   * Answers the agent's question `askId`: an option, their own words, or a skip. For an ask of several questions, answers
   * its question `index` (0 by default) and keeps it until `sendAsk`; a skip skips the whole ask.
   */
  answer(sessionId: string, askId: string, answer: AskAnswer, index?: number): Promise<void>;
  /** Sends the answers so far of the agent's ask `askId` of several questions, one left unanswered as skipped. */
  sendAsk(sessionId: string, askId: string): Promise<void>;
  /** Puts the agent's ask `askId` on the board as a steps card beside its tile; the agent still waits, on the card's Send. */
  askToCard(sessionId: string, askId: string): Promise<BoardItem>;
  /** The agent's plans, oldest first, with their bodies. */
  plans(sessionId: string): Promise<Plan[]>;
  /** Decides the agent's plan `planId` while it waits on it. */
  decide(sessionId: string, planId: string, outcome: PlanOutcome, comments: string): Promise<PlanSummary>;
  /** Saves `body` as the user's version of the Markdown plan `planId` the agent waits on: its next version, decided instead. */
  editPlan(sessionId: string, planId: string, body: string): Promise<PlanSummary>;
  /** Says whether this window's Plan tab has a changed, unsaved draft of the agent's plan `planId`, for every window to hold it. */
  markUnsavedEdit(sessionId: string, planId: string, changed: boolean): Promise<void>;
  /** Answers the question `stepId` of the steps card `id`, or with null takes the answer back. */
  answerStep(id: string, stepId: string, answer: StepAnswer | null): Promise<BoardItem>;
  /** Ticks (or unticks) the user's to-do `stepId` of the steps card `id`. */
  tickStep(id: string, stepId: string, done: boolean): Promise<BoardItem>;
  /** Sends the steps card's answers to the agent that made it, typed at its prompt. */
  sendSteps(id: string): Promise<BoardItem>;
  /** The plans with an unsaved edit in any window, as `planEditKey`s. */
  unsavedEdits(): Promise<string[]>;
  /** Calls `listener` with every plan held whenever that changes. Returns the unsubscribe function. */
  onUnsavedEditsChanged(listener: (keys: string[]) => void): () => void;
  /** A document an agent showed, with its file's text now. */
  readDoc(documentId: string): Promise<DocumentContent>;
  /**
   * Saves the user's `text` over a Markdown document they edited at `baseVersion`: its file is written and its agent
   * told what changed. Refused when the agent wrote it since, unless `force` (keep mine).
   */
  saveDoc(documentId: string, text: string, baseVersion: number, force?: boolean): Promise<DocumentSummary>;
  /** Sends the user's comments on a document to its agent. */
  commentDoc(documentId: string, text: string): Promise<void>;
}

/** The web tab's IPC channels between the preload and main. */
export const WEB_TAB_IPC = {
  open: 'web-tab:open',
  /** An agent's HTML plan, drawn as a web tab's page is, locked down harder. */
  openPlan: 'web-tab:openPlan',
  close: 'web-tab:close',
  forget: 'web-tab:forget',
  handOff: 'web-tab:handOff',
  cancelHandOff: 'web-tab:cancelHandOff',
  /** renderer → main, sent (not invoked) as often as the tab moves: `(tabId, WebTabBounds | null)`. */
  setBounds: 'web-tab:setBounds',
  load: 'web-tab:load',
  back: 'web-tab:back',
  forward: 'web-tab:forward',
  reload: 'web-tab:reload',
  openInBrowser: 'web-tab:openInBrowser',
  openOffered: 'web-tab:openOffered',
  dismissOffered: 'web-tab:dismissOffered',
  dismissPasskey: 'web-tab:dismissPasskey',
  /** main → renderer: `(tabId, WebTabState)` as its page loads, moves on or is stopped. */
  changed: 'web-tab:changed',
  /** main → renderer: `(tabId, WebTabKey)`, one of its window's own shortcuts pressed while the page had the keyboard. */
  key: 'web-tab:key',
  focus: 'web-tab:focus',
  /** renderer → main: `(tabId, boolean)`, whether its address row holds the keyboard and text typed in it. */
  typing: 'web-tab:typing',
  focusWindow: 'web-tab:focusWindow',
  /** renderer → invoke: `(tabId, text, FindStep)`, finds in the page; `stopFind` clears it. */
  find: 'web-tab:find',
  stopFind: 'web-tab:stopFind',
  /** Settings' Clear browsing data, from the Settings window: the shared session's cookies, storage and cache. */
  clearData: 'web-tab:clearData',
} as const;

/** Which match a find shows: the first from the start of a new search, or the next or previous from the one shown. */
export type FindStep = 'first' | 'next' | 'previous';

/** How a find went: the match shown (1-based, 0 with none) of all the matches. */
export interface FindResult {
  active: number;
  total: number;
}

/** Where a web tab's page is drawn in its window, in CSS pixels from the top left of the page. */
export interface WebTabBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How a web tab's page is doing, for its address row. */
export interface WebTabState {
  /** The page's URL, or the one it is loading before it first has one. */
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** Whether the page has the keyboard: clicked into, so its tab's pane is the window's focused one. */
  focused: boolean;
  /** Why the page isn't showing what was asked: it couldn't load, or it was stopped going somewhere it may not. */
  problem?: string;
  /** The https page the page last asked to open in a new window: never opened but by the user's click (`openOffered`). */
  offered?: string;
  /** The page has asked for a passkey, which this app can't serve for most pages, and the user hasn't dismissed that (`web-passkeys.ts`). */
  passkey?: true;
  /**
   * Its page keeps nothing past itself: a session of its own, in memory, for a private tab, or any tab while Keep logins
   * between sessions is off or couldn't be read.
   */
  private?: true;
}

/** A key pressed in a web tab's page that is its window's to act on, as a `KeyboardEvent` would carry it. */
export type WebTabKey = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/**
 * A web tab's page: a locked-down web view the main process lays over the tab's area of this window. It
 * shows https pages and http ones on this machine only, with no access to the app, in the session web tabs share, kept
 * on disk, or, private, in a session partition of its own, in memory.
 */
export interface WebTabsApi {
  /**
   * Makes the tab's page, hidden until `setBounds` places it, and loads `url`. `onState` hears how it is doing and `onKey`
   * the window's own shortcuts pressed in it. `private` gives it a partition of its own, as does Keep logins between
   * sessions being off. `sides` says it is in an agent's screen: the keys for its sides are the window's then, else the
   * page's. Returns the function that takes the page away; a partition of its own keeps its data until `forget`.
   */
  open(tabId: string, url: string, listeners: { onState(state: WebTabState): void; onKey(key: WebTabKey): void }, options?: { private?: boolean; sides?: boolean }): () => void;
  /**
   * Makes a page for an agent's HTML plan, as `open` does for a web page: served from memory, offline, going
   * nowhere and opening nothing (`plan-lockdown.ts`). `forget` lets its page go.
   */
  openPlan(tabId: string, html: string, listeners: { onState(state: WebTabState): void; onKey(key: WebTabKey): void }): () => void;
  /** Draws the page at `bounds`, or hides it with null. */
  setBounds(tabId: string, bounds: WebTabBounds | null): void;
  /** Goes to `url`, if a web tab may show it (`isWebTabUrl`). */
  load(tabId: string, url: string): Promise<void>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  /** Opens the page's URL in the OS browser. */
  openInBrowser(tabId: string): Promise<void>;
  /**
   * Opens the page the page asked to open (`WebTabState.offered`) in the OS browser, as the user clicked for it: only if
   * it is still `shown`, the one the tab showed them.
   */
  openOffered(tabId: string, shown: string): Promise<void>;
  /** Lets the page the page asked to open go unopened. */
  dismissOffered(tabId: string): Promise<void>;
  /** Hides the notice that the page asked for a passkey (`WebTabState.passkey`), until it asks again. */
  dismissPasskey(tabId: string): Promise<void>;
  /** The tab was closed: its page goes, and a partition of its own goes with its cookies, storage and cache. */
  forget(tabId: string): Promise<void>;
  /** Clears the session web tabs share (Settings' Clear browsing data): its logins, cookies, storage and cache. The Settings window only. */
  clearData(): Promise<void>;
  /**
   * The tab moves to another window (slice 4), in any window: its page waits, hidden, for the window that
   * opens it next, which takes it as it is, with no reload. One no window takes in a while goes; its partition stays.
   */
  handOff(tabId: string): Promise<void>;
  /** The move fell through: a page still waiting goes back to the window it left. */
  cancelHandOff(tabId: string): Promise<void>;
  /** Gives the tab's page the keyboard again, as the ⌘K switcher closes over it. */
  focus(tabId: string): Promise<void>;
  /** Gives the keyboard to the window the page is in, away from the page. */
  focusWindow(tabId: string): Promise<void>;
  /** Says whether the tab's address row is being typed in: while it is, a page that takes the keyboard by itself (as it loads) gives it back. */
  typing(tabId: string, on: boolean): void;
  /** Finds `text` in the tab's page, highlighting the matches (any case) and the one shown; the keyboard stays with the caller. */
  find(tabId: string, text: string, step: FindStep): Promise<FindResult>;
  /** Takes the find's highlights off the page. */
  stopFind(tabId: string): Promise<void>;
}

/** The orchestrator IPC channels between the preload and main. */
export const ORCHESTRATOR_IPC = {
  activity: 'orchestrator:activity',
  /** main → renderer: `(OrchestratorActivityEvent)` for every line added to the activity log. */
  logged: 'orchestrator:logged',
  usage: 'orchestrator:usage',
  /** main → renderer: `(UsageUpdatedEvent)` for each newer usage reading, and when it goes stale. */
  usageChanged: 'orchestrator:usage-changed',
  prefabs: 'orchestrator:prefabs',
  savePrefab: 'orchestrator:save-prefab',
  removePrefab: 'orchestrator:remove-prefab',
  checkPrefab: 'orchestrator:check-prefab',
  startPrefab: 'orchestrator:start-prefab',
  importPrefab: 'orchestrator:import-prefab',
  exportPrefab: 'orchestrator:export-prefab',
  stopCrew: 'orchestrator:stop-crew',
  crewRound: 'orchestrator:crew-round',
  setHuddleChat: 'orchestrator:set-huddle-chat',
  setNewAgentsOn: 'orchestrator:set-new-agents-on',
  arrangeHuddle: 'orchestrator:arrange-huddle',
  drafts: 'orchestrator:prefab-drafts',
  openDraft: 'orchestrator:open-prefab-draft',
  removeDraft: 'orchestrator:remove-prefab-draft',
  describeCrew: 'orchestrator:describe-crew',
  /** main → renderer: `(PrefabDraftAddedEvent | PrefabDraftRemovedEvent)` as an agent drafts a prefab, or a draft is deleted. */
  drafted: 'orchestrator:prefab-drafted',
} as const;

/** What the user starts a prefab's crew with. */
export interface StartPrefabParams {
  name: string;
  /** Its member on the prompt's first message; a huddle may start on its issue alone. */
  prompt?: string;
  zoneId: string;
  /** The folder in a repo it works in, in a group: its default repo without. */
  repo?: string;
  issueId?: string;
  /** The queue a prefab with a queue input takes its jobs from. */
  queueId?: string;
  /** The name of its member on the prompt, in place of the prefab's. */
  agentName?: string;
  /** That member's new branch, and the branch it is cut from. */
  branch?: string;
  baseBranch?: string;
  roundLimit?: number;
  huddleChat?: HuddleChatKind;
}

/** What orchestrators did and tried: the activity log the daemon keeps. */
export interface OrchestratorsApi {
  /** The orchestrator's lines of the activity log, newest first: a page of them, older than the line `before` if given. */
  activity(orchestratorId: string, before?: number): Promise<OrchestratorActivity[]>;
  /** Calls `listener` with each line added to the log. Returns the unsubscribe function. */
  onLogged(listener: (event: OrchestratorActivityEvent) => void): () => void;
  /** The newest plan usage reading. */
  usage(): Promise<UsageReading>;
  /** Calls `listener` with each newer usage reading, and when it goes stale. Returns the unsubscribe function. */
  onUsage(listener: (event: UsageUpdatedEvent) => void): () => void;
  /** The app's crew prefab library: the built-ins, then those saved, and any saved one this release can't read. */
  prefabs(): Promise<{ prefabs: LibraryPrefab[]; unreadable: { name: string; reason: string }[] }>;
  /**
   * Saves `prefab` to the library, written as its `.crew.json` file and read back as the daemon reads any: replacing
   * the saved one named `replaces` (its old name, when renamed) if given, with where its agents sit on its board
   * (`places`), kept beside the file. Fails, saying why, for a prefab it refuses.
   */
  savePrefab(prefab: CrewPrefab, replaces?: string, places?: PrefabPlaces): Promise<LibraryPrefab>;
  /** Writes `prefab` as a `.crew.json` file where the user picks: whether it was written (false if they cancelled). */
  exportPrefab(prefab: CrewPrefab): Promise<boolean>;
  /** Removes a saved prefab; a built-in can't be. */
  removePrefab(name: string): Promise<void>;
  /** Why the library would refuse `prefab`, read by its own parser, or null if it would take it. */
  checkPrefab(prefab: CrewPrefab): Promise<string | null>;
  /** Starts a crew from the prefab `name` as the user: its member on the prompt gets `prompt`. */
  /**
   * Starts a crew from the prefab `name` as the user: its member on the prompt gets `prompt`. For a prefab that starts
   * inside a huddle, `issueId` is its issue and `huddleChat` who builds it, in place of the prefab's choice.
   */
  startPrefab(params: StartPrefabParams): Promise<PrefabStarted>;
  /**
   * Makes a huddle's chat its implementer, which builds, or its own lead, which starts a builder helper: now if it is at
   * a hand-off, else at its next one (`Agent.chatSwitch` says it waits). Asking for its kind drops a switch that waits.
   */
  setHuddleChat(sessionId: string, kind: HuddleChatKind): Promise<Agent>;
  /** Where the agents a huddle (its chat or a helper's `sessionId`) starts go: inside it, or on the main board. Answers its chat. */
  setNewAgentsOn(sessionId: string, on: NewAgentsOn): Promise<Agent>;
  /** Lays out a huddle's own board, as the user: its chat and helpers beside its items. Nothing on the main board moves. */
  arrangeHuddle(huddle: string): Promise<HuddleArrangeResult>;
  /** Asks for a `.crew.json` file and reads it as the library does: the prefab, or null if none was picked. Adds nothing. */
  importPrefab(): Promise<CrewPrefab | null>;
  /** Stops the running crew's loop, as the user: nothing more is handed on. Its agents stay as they are. */
  stopCrew(crewId: string): Promise<Crew>;
  /**
   * Another round for a crew stopped at its round limit, or another try at starting its round's reviewers: the daemon
   * refuses any other crew, saying why.
   */
  crewRound(crewId: string): Promise<Crew>;
  /** The prefab drafts agents made, waiting for the user, oldest first, and any this release can't read. */
  drafts(): Promise<{ drafts: PrefabDraft[]; unreadable: { id: string; reason: string }[] }>;
  /** Opens a draft: the draft, its drafter closed if it was started only to draft it. It stays a draft until saved or deleted. */
  openDraft(id: string): Promise<PrefabDraft>;
  /** Deletes a draft, saved or discarded. */
  removeDraft(id: string): Promise<void>;
  /** Asks an agent to draft a crew from `description`: `drafter` (a session id) by a message, else a new agent in `zoneId`. */
  describeCrew(params: DescribeCrewParams): Promise<{ sessionId: string; name: string; started: boolean }>;
  /** Calls `listener` as an agent drafts a prefab, and as a draft is deleted. Returns the unsubscribe function. */
  onDraft(listener: (event: PrefabDraftAddedEvent | PrefabDraftRemovedEvent) => void): () => void;
}

/** What the user asks a drafter for: what the crew should do, and who drafts it (an agent, or a new one in a zone). */
export interface DescribeCrewParams {
  description: string;
  drafter?: string;
  zoneId?: string;
}

/** The board item IPC channels between the preload and main. */
export const ITEM_IPC = {
  list: 'item:list',
  create: 'item:create',
  update: 'item:update',
  delete: 'item:delete',
  importImage: 'item:import-image',
  paste: 'item:paste',
  clocks: 'item:clocks',
  runClock: 'item:run-clock',
  addClock: 'item:add-clock',
  setClockOnlyIf: 'item:set-clock-only-if',
  readQueue: 'item:read-queue',
  changeQueue: 'item:change-queue',
  queueHistory: 'item:queue-history',
  handJob: 'item:hand-job',
  takenJobs: 'item:taken-jobs',
  changeTodo: 'item:change-todo',
  /** main → renderer: `(ItemChange)` for every board item change. */
  changed: 'item:changed',
  /** main → renderer: `(ClockUpdatedEvent)` whenever a clock is planned again, fires or a run of it ends. */
  clockChanged: 'item:clock-changed',
} as const;

export interface ItemsApi {
  /** Every item on the main board, lowest first; with `huddle`, a huddle chat's session id, every item on that huddle's own board. */
  list(huddle?: string): Promise<BoardItem[]>;
  /** Adds an item on top of the others. */
  create(params: CreateItemParams): Promise<BoardItem>;
  /** Changes the fields of an item that `params` gives. */
  update(params: UpdateItemParams): Promise<BoardItem>;
  delete(id: string): Promise<void>;
  /**
   * Gives the bytes of a PNG, JPEG, GIF or WebP, at most 20 MB, to the daemon's image store, and resolves with the
   * reference for an image item. Rejects for anything else.
   */
  importImage(bytes: ArrayBuffer): Promise<ImageRef>;
  /** Pastes the clipboard into this window, as Edit ▸ Paste does: it gets a `paste` event where its focus is. */
  paste(): Promise<void>;
  /** Calls `listener` whenever an item changes or is deleted, from any window. Returns the unsubscribe function. */
  onChanged(listener: (change: ItemChange) => void): () => void;
  /** Every clock's next run and latest runs. */
  clocks(): Promise<ClockStatus[]>;
  /** Runs the clock now, as its fire time would, keeping its next one: its status after. */
  runClock(id: string): Promise<ClockStatus>;
  /** Adds a clock beside an agent's tile (joined to it) or at a place, with `data` over a new clock's. */
  addClock(data: Partial<ClockData>, place: ClockPlace): Promise<BoardItem>;
  /** Sets the script a clock runs before each fire, in its agent's folder or else its zone's; null for none. */
  setClockOnlyIf(id: string, command: string | null): Promise<BoardItem>;
  /** Calls `listener` with a clock's status whenever it changes. Returns the unsubscribe function. */
  onClockChanged(listener: (event: ClockUpdatedEvent) => void): () => void;
  /** A queue with its jobs and notes: open ones in order, then those done. */
  readQueue(id: string): Promise<QueueView>;
  /** Adds, edits, moves, finishes, drops back, removes or restores one of a queue's jobs or notes, as the user. */
  changeQueue(id: string, change: QueueChange): Promise<{ item: BoardItem; job: QueueJob | null }>;
  /** Adds, edits, ticks, moves, removes or puts back one of a to-do list's lines, or clears its ticked ones, as the user. */
  changeTodo(id: string, change: TodoChange): Promise<BoardItem>;
  /** A job's past versions, newest first. */
  queueHistory(id: string, job: string): Promise<HistoryVersion<QueueJob>[]>;
  /** Hands a waiting job to an idle agent: taken for it, and `text`, as the user wrote it, typed at its prompt. */
  handJob(id: string, job: string, sessionId: string, text: string): Promise<{ item: BoardItem; job: QueueJob }>;
  /** Every job agents hold, with its queue: for their tiles. */
  takenJobs(): Promise<TakenJob[]>;
}

/** The outcome of deleting an agent. */
export type DeleteAgentResult =
  /** `undo` puts it back while its time runs, if the delete was asked for with an Undo and it had nothing running. */
  | { status: 'deleted'; undo: string | null }
  /** Deleting would lose work (`message` says what); ask the user, then delete again with `force`. */
  | { status: 'unsaved'; message: string }
  /** Asked for with an Undo, but a terminal that goes with it is running a command (`message` says whose and what); ask, then delete without one. */
  | { status: 'busy'; message: string };

/** The outcome of restarting an ended agent. */
export type RestartAgentResult =
  | { status: 'restarted'; agent: Agent }
  /** The shell its pane dropped into is running something (`message` says so); ask, then restart again with `force`. */
  | { status: 'busy'; message: string };

/** The outcome of starting an agent. */
export type SpawnAgentResult =
  | { status: 'started'; agent: Agent }
  /** The worktree has Codex config of its own (`message` says what that means); ask, then retry with `allowProjectCodexConfig`. */
  | { status: 'confirm'; message: string };

/** An agent changed or was deleted. */
export type AgentChange = AgentUpdatedEvent | AgentRemovedEvent;

/** The app reached the daemon (again): what it knew of agents being started may be out of date, so list them again. */
export interface AgentStartsResetEvent {
  type: 'agent.startsReset';
}

/** An agent's start changed (a step, its name, its failure), or is over; or the starts must be listed again. */
export type AgentStartChange = AgentStartingEvent | AgentStartEndedEvent | AgentStartsResetEvent;

/** The agent IPC channels between the preload and main. */
export const AGENT_IPC = {
  list: 'agent:list',
  models: 'agent:models',
  spawn: 'agent:spawn',
  start: 'agent:start',
  starts: 'agent:starts',
  retryStart: 'agent:retryStart',
  dismissStart: 'agent:dismissStart',
  updateStart: 'agent:updateStart',
  delete: 'agent:delete',
  answer: 'agent:answer',
  pasteImage: 'agent:pasteImage',
  keptPicture: 'agent:keptPicture',
  captureSelection: 'agent:captureSelection',
  askSelection: 'agent:askSelection',
  startMaster: 'agent:startMaster',
  transcript: 'agent:transcript',
  searchChats: 'agent:searchChats',
  clearChatIndex: 'agent:clearChatIndex',
  worktreeUsage: 'agent:worktreeUsage',
  subagentTranscript: 'agent:subagentTranscript',
  shellOutput: 'agent:shellOutput',
  workflow: 'agent:workflow',
  skills: 'agent:skills',
  skillsAt: 'agent:skillsAt',
  skillUses: 'agent:skillUses',
  skillUsed: 'agent:skillUsed',
  typedTask: 'agent:typedTask',
  interrupt: 'agent:interrupt',
  continueOnCredits: 'agent:continueOnCredits',
  carryOn: 'agent:carryOn',
  sendUnsent: 'agent:sendUnsent',
  clearUnsent: 'agent:clearUnsent',
  typeCommand: 'agent:typeCommand',
  typeFirstPrompt: 'agent:typeFirstPrompt',
  trustFolder: 'agent:trustFolder',
  resendUndelivered: 'agent:resendUndelivered',
  clearUndelivered: 'agent:clearUndelivered',
  stop: 'agent:stop',
  pause: 'agent:pause',
  resume: 'agent:resume',
  wakeFresh: 'agent:wakeFresh',
  restart: 'agent:restart',
  restartWith: 'agent:restartWith',
  decidePermission: 'agent:decidePermission',
  decideRemove: 'agent:decideRemove',
  releasePermission: 'agent:releasePermission',
  answerQuestion: 'agent:answerQuestion',
  sendAnswers: 'agent:sendAnswers',
  link: 'agent:link',
  setSchedule: 'agent:setSchedule',
  markSeen: 'agent:markSeen',
  dismissFlag: 'agent:dismissFlag',
  setMuted: 'agent:setMuted',
  setPinnedExpanded: 'agent:setPinnedExpanded',
  setEffort: 'agent:setEffort',
  setWatches: 'agent:setWatches',
  readWatches: 'agent:readWatches',
  setRole: 'agent:setRole',
  setRecordDeleted: 'agent:setRecordDeleted',
  readDoc: 'agent:readDoc',
  setName: 'agent:setName',
  move: 'agent:move',
  placeOnHuddle: 'agent:placeOnHuddle',
  /** Takes the agent the user last asked to open from outside the window (a notification), if any. */
  takeOpenRequest: 'agent:takeOpenRequest',
  /** main → renderer: the user asked to open an agent; take it with `takeOpenRequest`. */
  openRequested: 'agent:openRequested',
  /** main → renderer: `(AgentChange)` for every agent change. */
  changed: 'agent:changed',
  /** main → renderer: `(AgentTranscriptChangedEvent)` when the transcript of an agent a chat reads is written to. */
  transcriptChanged: 'agent:transcriptChanged',
  /** main → renderer: `(AgentStartChange)` for every change of an agent's start. */
  startChanged: 'agent:startChanged',
} as const;

export interface AgentsApi {
  /** Every agent, running or ended, with its current state. */
  list(): Promise<Agent[]>;
  /** The models each harness offers now, with the reasoning efforts each takes: Codex's from its own list. */
  models(): Promise<HarnessModels>;
  /** Starts an agent in the zone, in a new worktree and branch. */
  spawn(params: SpawnAgentParams): Promise<SpawnAgentResult>;
  /**
   * Starts an agent as `spawn` does, resolving with its session id as soon as its tile is on the board (`agent.start`):
   * what fails after that stays on the tile.
   */
  start(params: SpawnAgentParams): Promise<string>;
  /** The agents being started, and the starts that failed. */
  starts(): Promise<AgentStart[]>;
  /** Starts a failed start again; `allowProjectCodexConfig` confirms its warning. */
  retryStart(sessionId: string, allowProjectCodexConfig?: boolean): Promise<void>;
  /** Takes a start off the board, stopping one still going. */
  dismissStart(sessionId: string): Promise<void>;
  /** Renames or moves a start's tile while it starts; once it is an agent, the agent's. */
  updateStart(sessionId: string, change: { name?: string; move?: TileMove }): Promise<void>;
  /** Ends the agent and removes its worktree and branch (or keeps them); without `force`, stops short of losing work. `dropWhiteboards`, by id, go with it instead of on the board. */
  delete(sessionId: string, force?: boolean, keepWorktree?: boolean, dropWhiteboards?: string[], undoable?: boolean): Promise<DeleteAgentResult>;
  /**
   * Sends `text` to the agent as the user's next message, its line breaks kept; `paste` pastes it even as one line, as
   * a terminal pastes a dropped file's path.
   */
  answer(sessionId: string, text: string, paste?: boolean): Promise<{ queued: boolean }>;
  /**
   * Keeps a PNG, JPEG, GIF or WebP of at most 20 MB, pasted into the composer, where an agent can read it, and resolves
   * with its path. Rejects for anything else.
   */
  pasteImage(bytes: ArrayBuffer): Promise<string>;
  /** The bytes of the copy `pasteImage` kept, by its file's name; null for one that is gone, or any other name. */
  keptPicture(name: string): Promise<Uint8Array<ArrayBuffer> | null>;
  /**
   * Where the user's own file is, for one they picked, dropped or pasted; '' for data with no file behind it. Only a
   * `File` the user handed the page has a path: one the page makes has none.
   */
  pathOfFile(file: File): string;
  /**
   * Draws what the window shows in `rect` (CSS px, in the window) as a PNG `width` px wide, for Ask Claude, and leaves
   * it where the daemon takes pictures from; resolves with where.
   */
  captureSelection(rect: { x: number; y: number; width: number; height: number }, width: number): Promise<string>;
  /** Ask Claude about a selection: starts an agent with its picture and diagram (`selection.ask`). */
  askSelection(params: AskSelectionParams): Promise<Agent>;
  /** The Captain: the board's own, or a new one started in a folder of its own (`master.start`, ADR-0019). */
  startMaster(params: StartMasterParams): Promise<Agent>;
  /** Its conversation from its transcript, from entry `since` of `generation` on. */
  transcript(sessionId: string, since: number, generation?: number): Promise<TranscriptChunk>;
  /** The agents whose conversations match `query`, each with its latest matches as snippets (`chats.search`). */
  searchChats(query: string): Promise<ChatSearchResult>;
  /** Empties the index of conversations ⌘K searches, read again while Settings keeps it on (`chats.clearIndex`). */
  clearChatIndex(): Promise<void>;
  /** The disk the agents' worktrees take, and the merged ones still there; ask again while it is `measuring` (`worktree.usage`). */
  worktreeUsage(): Promise<WorktreeUsage>;
  /** A Claude subagent's conversation, started by the agent's call `toolUseId`, from entry `since` of `generation` on. */
  subagentTranscript(sessionId: string, toolUseId: string, agentId: string | undefined, since: number, generation?: number): Promise<TranscriptChunk>;
  /** The last lines of the shell the agent's call `toolUseId` left running, for a person who opened it (`agent.shellOutput`). */
  shellOutput(sessionId: string, toolUseId: string): Promise<ShellOutput>;
  /** What the workflow the agent's call `toolUseId` launched is at, for a person who opened it (`agent.workflow`). */
  workflow(sessionId: string, toolUseId: string): Promise<WorkflowRun>;
  /** The skills and commands an agent has: its project's, its account's and its plugins' (`agent.skills`). */
  skills(sessionId: string): Promise<AgentSkill[]>;
  /** Those an agent started there would have (`agent.skillsAt`). */
  skillsAt(place: SkillsPlace): Promise<AgentSkill[]>;
  /** How many times each skill and command was sent from the board (`agent.skillUses`). */
  skillUses(): Promise<SkillUses[]>;
  /** Counts one more use of a skill or command, by its name alone (`agent.skillUsed`). */
  skillUsed(name: string): Promise<void>;
  /** The task typed for the agent, or null when its description is anything else (`agent.typedTask`). */
  typedTask(sessionId: string): Promise<string | null>;
  /** Interrupts the agent's turn, as Ctrl-C in its terminal would; resolves with it idle at its prompt. */
  interrupt(sessionId: string): Promise<Agent>;
  /** Resumes the rate-limited agent's turn on usage credits, as its harness offers; resolves with it once its turn starts. */
  continueOnCredits(sessionId: string): Promise<Agent>;
  /** Tells an agent a restart cut off mid-turn, back at its prompt, to carry on from where it was; resolves with it told. */
  carryOn(sessionId: string): Promise<Agent>;
  /**
   * Presses Enter on the message typed at the agent's prompt and never sent (`Agent.unsent`); resolves with the agent
   * once its turn starts or no Enter starts one.
   */
  sendUnsent(sessionId: string): Promise<Agent>;
  /** Clears the message typed at the agent's prompt and never sent (`Agent.unsent`); resolves with the agent. */
  clearUnsent(sessionId: string): Promise<Agent>;
  /** Types a command at the agent's prompt, without Enter, or says why it typed nothing (`agent.typeCommand`). */
  typeCommand(sessionId: string, command: string): Promise<CommandTyped>;
  /** Types the first prompt its session never said it was up for (`Agent.untypedPrompt`); resolves with the agent. */
  typeFirstPrompt(sessionId: string): Promise<Agent>;
  /** Answers Claude's trust screen with `Yes, I trust this folder` (`Agent.trustFolder`); resolves with the agent. */
  trustFolder(sessionId: string): Promise<Agent>;
  /** Sends again what was sent before the agent was up and never typed (`Agent.undelivered`); resolves with the agent. */
  resendUndelivered(sessionId: string): Promise<Agent>;
  /** Forgets what was never delivered to the agent (`Agent.undelivered`); resolves with the agent. */
  clearUndelivered(sessionId: string): Promise<Agent>;
  /** Ends the agent's session, keeping its worktree and branch; resolves with it done. */
  stop(sessionId: string): Promise<Agent>;
  /** Pauses the idle agent (hibernated), ending its session to free what it held; resolves with it paused. */
  pause(sessionId: string): Promise<Agent>;
  /**
   * Starts an agent stopped by restart or paused again, carrying on its conversation; resolves with it live. Fails
   * while the shell its pane dropped into runs something: `restart` answers that with `busy` instead, to ask about.
   */
  resume(sessionId: string): Promise<Agent>;
  /**
   * Wakes the agent in a new conversation in the same tile, worktree and branch, its old one kept in its earlier
   * conversations; stops it first if its clock has it waiting at its prompt. Its clock's setting stays as it was.
   */
  wakeFresh(sessionId: string): Promise<Agent>;
  /**
   * Wakes the agent, whatever stopped it, carrying on its conversation and ending the shell its pane dropped into;
   * without `force`, stops short of ending that shell while it runs something (`busy`). Main runs one wake (this or
   * `resume`) per agent at a time: one asked for while another is going, from any window, gets that one's answer.
   */
  restart(sessionId: string, force?: boolean): Promise<RestartAgentResult>;
  /**
   * Starts the agent again with these launch settings, carrying on its conversation: a part given replaces the one it
   * kept, an empty one clears it, one left out stays, and the kept env vars `keepEnv` names stay under the env given.
   * One still running is stopped first, mid-turn too (it carries on after). Without `force`, as `restart`, stops
   * short of ending a shell running something: the settings are kept by then.
   */
  restartWith(sessionId: string, launchSettings: LaunchSettings, keepEnv?: string[], force?: boolean): Promise<RestartAgentResult>;
  /** Allows or denies the agent's permission prompt `requestId`, while the inbox can still answer it. */
  decidePermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  /**
   * The user's answer to the orchestrator's remove ask `askId`: Allow removes each tile it lists with its
   * worktree, as Delete does, but a held-back one only when `include` ticks it; Deny removes nothing.
   */
  decideRemove(sessionId: string, askId: string, allow: boolean, include: string[]): Promise<RemoveAskResult>;
  /** Lets the harness ask in its terminal now, instead of when the hold on its prompt `requestId` lapses. Answers nothing. */
  releasePermission(sessionId: string, requestId: string): Promise<void>;
  /** Keeps an answer (null clears it) to question `index` of Claude's dialog `requestId`, sending nothing yet. */
  answerQuestion(sessionId: string, requestId: string, index: number, answer: PromptAnswer | null): Promise<void>;
  /** Sends the answers kept on Claude's dialog `requestId` to it, as its Submit does. */
  sendAnswers(sessionId: string, requestId: string): Promise<void>;
  /** Links the agent to an issue in its repo zone's tracker, or unlinks it with null. */
  link(sessionId: string, issueId: string | null): Promise<Agent>;
  /** Gives the agent a cron schedule, replacing any it had, or takes it away with null. */
  setSchedule(sessionId: string, schedule: ScheduleSpec | null): Promise<Agent>;
  /**
   * Marks the agent's current ask seen, because its session was opened or touched: it stops needing the user until it
   * asks again. `opened`: the user opened it (not a touch or a focus of it shown already), which reads its alert too.
   */
  markSeen(sessionId: string, opened?: boolean): Promise<Agent>;
  /**
   * Dismisses the agent's flag `flagId`, a request that isn't real: it leaves Needs you until the agent flags again,
   * and the agent is told nothing. A flag raised since (another id) stays.
   */
  dismissFlag(sessionId: string, flagId: number): Promise<Agent>;
  /** Mutes the agent's OS notifications, or unmutes them. */
  setMuted(sessionId: string, muted: boolean): Promise<Agent>;
  /** Pins the agent's tile expanded, or unpins it: pinned, it stays open where it is, at its size, until unpinned. */
  setPinnedExpanded(sessionId: string, pinned: boolean): Promise<Agent>;
  /** Sets the agent's reasoning effort, and says when it takes it: now, after its turn, or on its next restart. */
  setEffort(sessionId: string, effort: Effort | null): Promise<{ agent: Agent; applies: EffortApplies }>;
  /** Changes a huddle's watches (its chat's, or a helper's huddle's): those named and how often, leaving the rest. */
  setWatches(sessionId: string, change: HuddleWatchChange): Promise<Agent>;
  /** Marks a huddle's watch news read, as its tile's Read does: its news and its ask clear. */
  readWatches(sessionId: string): Promise<Agent>;
  /**
   * Gives the agent a role, as typed (a built-in one or any name), or none with null. Only its role changes, unless
   * `sendTemplate` asks to send it the role's template as a message too: `template` then says how that went, `none` for
   * a role with no template, when nothing is sent.
   */
  setRole(sessionId: string, role: string | null, sendTemplate?: boolean): Promise<GivenRole>;
  /** Deletes one of the agent's records from its sidebar, or with `deleted` false brings it back. */
  setRecordDeleted(sessionId: string, kind: AgentRecordKind, key: string, deleted: boolean): Promise<Agent>;
  /** Reads one of the agent's hand-off docs, for its Doc tab. */
  readDoc(sessionId: string, path: string): Promise<{ path: string; text: string }>;
  /** Renames the agent's tile. */
  setName(sessionId: string, name: string): Promise<Agent>;
  /** Moves the agent's tile within its zone, into any other, or out onto the board (`zoneId` null). */
  move(sessionId: string, move: TileMove): Promise<Agent>;
  /** Moves the tile of a huddle's helper, or of its chat, on that huddle's own board; its main-board tile stays. */
  placeOnHuddle(sessionId: string, place: HuddleBoardPlace): Promise<Agent>;
  /** Calls `listener` whenever an agent changes or is deleted. Returns the unsubscribe function. */
  onChanged(listener: (change: AgentChange) => void): () => void;
  /**
   * Calls `listener` whenever the transcript of an agent whose conversation was read (`transcript`) is written to.
   * Returns the unsubscribe function.
   */
  onTranscriptChanged(listener: (change: AgentTranscriptChangedEvent) => void): () => void;
  /** Calls `listener` whenever an agent's start changes or is over. Returns the unsubscribe function. */
  onStartChanged(listener: (change: AgentStartChange) => void): () => void;
  /**
   * Calls `listener` with the agent's session id whenever the user asks to open an agent from outside the window, by
   * clicking its notification: at once for a request made before this window listened. Returns the unsubscribe
   * function.
   */
  onOpenRequested(listener: (sessionId: string) => void): () => void;
}

/** A shell tile changed or was removed. */
export type ShellChange = ShellUpdatedEvent | ShellRemovedEvent;

/** The shell tile IPC channels between the preload and main. */
export const SHELL_IPC = {
  list: 'shell:list',
  create: 'shell:create',
  split: 'shell:split',
  resizeSplit: 'shell:resizeSplit',
  closePane: 'shell:closePane',
  closeOwnPanes: 'shell:closeOwnPanes',
  resumePane: 'shell:resumePane',
  delete: 'shell:delete',
  setName: 'shell:setName',
  setPaneName: 'shell:setPaneName',
  move: 'shell:move',
  createTab: 'shell:createTab',
  ownTab: 'shell:ownTab',
  scripts: 'shell:scripts',
  moveTab: 'shell:moveTab',
  movePane: 'shell:movePane',
  returnPane: 'shell:returnPane',
  windowLayout: 'shell:windowLayout',
  setWindowLayout: 'shell:setWindowLayout',
  unsplitTabs: 'shell:unsplitTabs',
  moveSurface: 'shell:moveSurface',
  forgetWindow: 'shell:forgetWindow',
  tabWindows: 'shell:tabWindows',
  /** main → renderer: `(ShellChange)` for every shell tile change. */
  changed: 'shell:changed',
  /** main → renderer: `(WindowLayoutEvent)` when a window's layout changes other than by the window itself. */
  layoutChanged: 'shell:layoutChanged',
} as const;

export interface ShellsApi {
  /** Every shell tile, and every agent's or shell tile's tab (`owner` set). */
  list(): Promise<Shell[]>;
  /**
   * Opens a shell tab in the owner's session window: in the folder the agent started in or the shell tile's, or `cwd`;
   * or, given `script`, one running that package script there.
   */
  createTab(owner: ShellOwner, options?: { cwd?: string; script?: string }): Promise<Shell>;
  /** The agent's own tab, made the first time it is asked for, so it can be split. */
  ownTab(agentId: string): Promise<Shell>;
  /** The package scripts of the folder the agent started in, or the shell tile's. */
  scripts(owner: ShellOwner): Promise<PackageScripts>;
  /** Starts a shell tile: in a zone, in its folder; or loose on the board at `position`, at home. */
  create(params: CreateShellTileParams): Promise<Shell>;
  /** Moves the shell's tile within its zone, into another, or out onto the board. */
  move(shellId: string, move: TileMove): Promise<Shell>;
  /**
   * Moves a whole shell into an agent's or shell tile's tabs (at `order`, an undo's, if given), or onto the board as a
   * shell tile, its processes untouched; a shell tile takes its tabs with it. Resolves with each shell moved, itself first.
   */
  moveTab(shellId: string, to: ShellPlace, order?: number | null): Promise<Shell[]>;
  /** Moves one pane of a split out into a shell of its own at `to` (with the id `id`, a redo's, if given). */
  movePane(shellId: string, sessionId: string, to: ShellPlace, id?: string): Promise<{ moved: Shell; source: Shell; layoutBefore: PaneLayout }>;
  /** Puts a pane moved out by `movePane` back into the shell, as `layout`, its own shell going. */
  returnPane(shellId: string, sessionId: string, layout: PaneLayout): Promise<Shell>;
  /** How the owner's session window (or a tab window) lays out its tabs in panes; null until it first keeps one. */
  windowLayout(owner: WindowOwner): Promise<WindowLayout | null>;
  /**
   * Keeps how the owner's session window (or a tab window) lays out its tabs in panes: given `base`, the layout it was
   * made from, only if the daemon still has that one. Resolves with the layout kept now.
   */
  setWindowLayout(owner: WindowOwner, layout: WindowLayout, base?: WindowLayout | null): Promise<WindowLayout | null>;
  /**
   * Reads how the owner's session window lays out its tabs, as it opens: tabs split inside themselves before windows
   * had panes are laid out as its panes first, no shell restarting. The layout is null until it first keeps one; the
   * tabs are the owner's as they are now.
   */
  unsplitTabs(owner: WindowOwner): Promise<{ layout: WindowLayout | null; tabs: Shell[] }>;
  /**
   * Moves a pull request, web or session tab out of the window `from` and into `to`'s, at `placement` (slice
   * 4); null for none, either way. Resolves with both layouts and where it was in `from`. Every window hears of both.
   */
  moveSurface(
    surface: Surface,
    from: WindowOwner | null,
    to: { owner: WindowOwner; placement?: Placement } | null,
  ): Promise<{ from: WindowLayout | null; to: WindowLayout | null; was: Placement | null }>;
  /** Forgets a tab window's layout as it closes, if it is still `layout`, the one it last showed; resolves with whether it did. */
  forgetWindow(owner: WindowOwner, layout: WindowLayout): Promise<boolean>;
  /** Every tab window's layout kept: for the board to show again those it has lost track of. */
  tabWindows(): Promise<{ owner: { kind: 'tabs'; id: string }; layout: WindowLayout }[]>;
  /** Calls `listener` when a window's layout changes other than by the window itself: a tab moved in or out. */
  onWindowLayout(listener: (change: WindowLayoutEvent) => void): () => void;
  /** Splits the pane in two, the new pane after it. `horizontal` puts them side by side. */
  split(shellId: string, sessionId: string, direction: SplitDirection, cwd?: string): Promise<Shell>;
  /** Moves a split's divider. */
  resizeSplit(shellId: string, splitId: string, ratio: number): Promise<Shell>;
  /** Closes the pane and ends its session; resolves with null when it was the last one and the tile went too. */
  closePane(shellId: string, sessionId: string): Promise<Shell | null>;
  /** Closes a shell tile's own panes, its next tab becoming its own; resolves with the tile and that tab's id. */
  closeOwnPanes(shellId: string): Promise<{ tile: Shell; promoted: string }>;
  /** Starts a pane stopped by restart again: a new shell in its last folder, under its old output. */
  resumePane(shellId: string, sessionId: string): Promise<Shell>;
  /** Renames the shell's tile. */
  setName(shellId: string, name: string): Promise<Shell>;
  /** Labels a pane, shown in its header in place of the tile's name; null takes the label off. */
  setPaneName(shellId: string, sessionId: string, name: string | null): Promise<Shell>;
  /** Ends every pane and removes the tile. */
  delete(shellId: string, undoable?: boolean): Promise<HeldDelete | null>;
  /** Calls `listener` whenever a shell tile changes or is removed. Returns the unsubscribe function. */
  onChanged(listener: (change: ShellChange) => void): () => void;
}

/** An external session changed or was dismissed. */
export type ExternalChange = ExternalUpdatedEvent | ExternalRemovedEvent;

/** How to resume an external session: past the live-elsewhere warning, and where its tile is drawn when the board slotted it. */
export interface ResumeExternalOptions {
  force?: boolean;
  position?: { x: number; y: number };
  cols: number;
  rows: number;
}

/** The outcome of resuming an external session. */
export type ResumeExternalResult =
  | { status: 'resumed'; agent: Agent }
  /** It may still be running in another terminal (`message` says so): ask, then resume again with `force`. */
  | { status: 'live-elsewhere'; message: string };

/** The external session IPC channels between the preload and main. */
export const EXTERNAL_IPC = {
  list: 'external:list',
  dismiss: 'external:dismiss',
  move: 'external:move',
  resumePlan: 'external:resumePlan',
  resume: 'external:resume',
  hooksStatus: 'external:hooksStatus',
  setHooksEnabled: 'external:setHooksEnabled',
  /** main → renderer: `(ExternalChange)` for every external session change. */
  changed: 'external:changed',
} as const;

export interface ExternalApi {
  /** Every external session on the board, live or ended. */
  list(): Promise<ExternalSession[]>;
  /** Takes an external session off the board. */
  dismiss(id: string): Promise<void>;
  /** Moves the session's tile within its zone, into any other, or out onto the board (`zoneId` null). */
  move(id: string, move: TileMove): Promise<ExternalSession>;
  /** What resuming the session in agent-board would mean: where, and whether it may still be running elsewhere. */
  resumePlan(id: string): Promise<ExternalResumePlan>;
  /**
   * Resumes the session in agent-board as an agent, in its tile's place (`position` in its zone for a tile the
   * board slotted). Resolves with the agent, or `live-elsewhere` while it may still run in another terminal, unless `force`.
   */
  resume(id: string, where: ExternalResumeWhere, options: ResumeExternalOptions): Promise<ResumeExternalResult>;
  /** Whether the opt-in global hooks are installed. */
  hooksStatus(): Promise<ExternalHooksStatus>;
  /** Installs the global hooks in `~/.claude` and `~/.codex`, or takes them out. */
  setHooksEnabled(enabled: boolean): Promise<ExternalHooksStatus>;
  /** Calls `listener` whenever an external session changes or is dismissed. Returns the unsubscribe function. */
  onChanged(listener: (change: ExternalChange) => void): () => void;
}

/** The tracker IPC channels between the preload and main. */
export const TRACKER_IPC = {
  status: 'tracker:status',
  connect: 'tracker:connect',
  disconnect: 'tracker:disconnect',
  scopes: 'tracker:scopes',
  projects: 'tracker:projects',
  issues: 'tracker:issues',
  issueFilters: 'tracker:issueFilters',
  openLink: 'tracker:openLink',
} as const;

/** The teams a tracker's stored credential can see, or why the user must give a credential first. */
export type ScopesResult =
  | { status: 'ok'; scopes: TrackerScope[] }
  /** No credential is stored, or the tracker refused the stored one (`refused` says why): ask for one. */
  | { status: 'needsCredential'; refused?: string };

export interface TrackersApi {
  status(provider: TrackerProvider): Promise<TrackerStatus>;
  /**
   * Checks the API key with the tracker and keeps it in the OS keychain. Resolves with the teams it can see. GitHub
   * has no key: it uses gh's own login.
   */
  connect(provider: TrackerProvider, credential: string): Promise<TrackerScope[]>;
  disconnect(provider: TrackerProvider): Promise<void>;
  /**
   * The teams (or repos) the tracker can see, or `needsCredential` when it has no credential, or it was refused (for
   * GitHub: gh is not logged in). Fails, with the reason, if the tracker can't be asked.
   */
  scopes(provider: TrackerProvider): Promise<ScopesResult>;
  /** The scope's open projects, most recently updated first; Linear only. Fails if the tracker can't be asked. */
  projects(provider: TrackerProvider, scope: string): Promise<TrackerProject[]>;
  /** The zone's open issues, or those matching `query`, narrowed by `pick` (its own project's, if it has one, without). */
  issues(zoneId: string, query?: string, pick?: IssuePick): Promise<TrackerIssue[]>;
  /** What the zone's issue picker can be narrowed to: its scope's projects and milestones. */
  issueFilters(zoneId: string): Promise<IssueFilters>;
  /** Opens a link from a tracker (an issue, a pull request) in the browser. Only https links. */
  openLink(url: string): Promise<void>;
}

/** How a popped-out session window went away: popped back in to the board, or closed. */
export type PopOutEnd = 'popIn' | 'closed';

/**
 * What a session window shows: one session's terminal, or a shell tile's panes; or, popped out only, a tab window's
 * tabs (slice 4), which are no session's.
 */
export type WindowKind = 'session' | 'shell' | 'tabs';

/** The kind a renderer's query names, if it is one. */
const windowKindFrom = (kind: string | null): WindowKind => (kind === 'shell' || kind === 'tabs' ? kind : 'session');

/** A session window's subject: a session ID or a shell tile ID, as `kind` says, and what its title bar calls it. */
export interface WindowTarget {
  kind: WindowKind;
  id: string;
  title: string;
}

/**
 * The query a renderer window is loaded with: `popOut` (the ID), `kind` and `title` make it one popped-out session
 * window instead of the board; `settings` (the pane to open on, or empty) makes it the Settings window; `show`, `kind`
 * and `title` open the board with that window shown.
 */
/**
 * A renderer window's query: what it shows, and the Appearance setting it opens in
 * (`appearance`).
 */
export const WINDOW_QUERY = {
  popOut: 'popOut',
  settings: 'settings',
  /** Set for the Overview window (main/overview-window.ts). */
  overview: 'overview',
  show: 'show',
  kind: 'kind',
  title: 'title',
  appearance: 'appearance',
  dock: 'dock',
  demo: 'demo',
} as const;

/** The window target a renderer's query names under `idKey`, if any. */
export function windowTargetFrom(query: URLSearchParams, idKey: string): WindowTarget | undefined {
  const id = query.get(idKey);
  if (id === null) return undefined;
  return { kind: windowKindFrom(query.get(WINDOW_QUERY.kind)), id, title: query.get(WINDOW_QUERY.title) ?? '' };
}

/**
 * How a window is framed: `inset` on macOS, with no title bar and the traffic lights over the page, which draws its own
 * drag regions round them; `framed` elsewhere, in the native frame with its window controls.
 */
export type WindowChrome = 'inset' | 'framed';

export function windowChrome(platform: string): WindowChrome {
  return platform === 'darwin' ? 'inset' : 'framed';
}

/** The session window IPC channels between the preload and main. */
export const WINDOW_IPC = {
  popOut: 'window:popOut',
  popIn: 'window:popIn',
  close: 'window:close',
  /** main → renderer: `(WindowTarget, PopOutEnd)` when a popped-out window goes away. */
  returned: 'window:returned',
  isFullScreen: 'window:isFullScreen',
  /** main → renderer: `(boolean)` when the window enters or leaves full screen. */
  fullScreen: 'window:fullScreen',
  /** From a popped-out window: shows another session in it instead (the ⌘K switcher). */
  switchPopOut: 'window:switchPopOut',
  /** main → renderer: `(from: WindowTarget, to: WindowTarget)` when a popped-out window switched sessions. */
  switched: 'window:switched',
  /** From a popped-out window: asks the board's window to do something, bringing it forward (or opening it), but for a `follow`. */
  boardRequest: 'window:boardRequest',
  /** main → the board: a `BoardRequest` waits; take it with `takeBoardRequest`. */
  boardRequested: 'window:boardRequested',
  takeBoardRequest: 'window:takeBoardRequest',
  /** From the board: `(id, tab?, start?)` asks the popped-out agent's window to open its Review view, or its `tab`, bringing it forward. */
  askReview: 'window:askReview',
  /** A popped-out window to main: the IDs of the windows popped out now. */
  poppedOut: 'window:poppedOut',
  /** main → a popped-out agent's window: open its Review view, or the tab named (`askReview`). */
  reviewAsked: 'window:reviewAsked',
} as const;

/**
 * What a popped-out window asks the board's window to do, from its ⌘K switcher: bring a zone into view, open New agent
 * with a name, show a session's tile, or its window there (from a tab window, which has no session of its own to switch); from its
 * agent's menu, what asks first or opens a dialog there; or, from Settings, open a prefab on its own board.
 */
export type BoardRequest =
  | { kind: 'zone'; zoneId: string }
  /** The board last opened, from Settings › Intake › Flow boards: whatever covers it in the window is left. */
  | { kind: 'board' }
  /** An item on the board to go to: the simulator a popped-out huddle has there. */
  | { kind: 'item'; id: string }
  | { kind: 'newAgent'; name: string; zoneId: string | null }
  /** A crew's prompt box, the library with no prefab, or with `describe`, Describe a crew. */
  | { kind: 'crew'; prefab: string | null; zoneId: string | null; describe?: boolean }
  /** A prefab on its own board, from Settings › Crew library: `replaces` the name it saves over, or `null` to save it as new. */
  | { kind: 'prefab'; prefab: CrewPrefab & { places?: PrefabPlaces }; replaces: string | null }
  /** A draft an agent made, by its id, opened on its prefab's board, from Settings › Crew library › Drafts. */
  | { kind: 'prefabDraft'; id: string }
  | { kind: 'open'; target: WindowTarget }
  /** An agent's or a shell's tile, on whichever board it is: the view over the board gets out of its way. */
  | { kind: 'tile'; target: WindowTarget }
  /**
   * The tile of a session picked in ⌘K to be viewed in a popped-out window: the board goes to it behind that window. Its
   * own window neither comes forward nor opens for it; closed, it goes there once it is opened.
   */
  | { kind: 'follow'; target: WindowTarget }
  /** A row of an agent's menu in its popped-out window that the board does: one that asks first, or opens a dialog. */
  | { kind: 'agent'; sessionId: string; action: BoardAgentAction };

/** What a popped-out agent's menu asks the board to do for it, as its tile's menu would there. */
export type BoardAgentAction = 'delete' | 'stop' | 'restart' | 'restart-with' | 'wake' | 'wake-fresh' | 'schedule' | 'link-issue' | 'save-prefab' | 'open-review' | 'huddle-board' | 'close-huddle';

/**
 * What switching a popped-out window did: it shows the session now, the session was out in another OS window already
 * (brought forward instead), or this window is no longer out.
 */
export type PopOutSwitch = 'switched' | 'forward' | 'gone';

/** A point on the screen, in the units of a window's bounds. */
export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * What is dragged out of a session window's strip: a tab (its shell, whole), one pane of a
 * split, or a tab that is only a place in its window (its own session's, a pull request, a web page, another session),
 * by its surface; and the window it is dragged from. `row` marks a view of the row over an agent's panes: no pane has
 * it, so no other window can take it.
 */
export type TabDrag =
  | { kind: 'tab'; shellId: string; from: ShellOwner }
  | { kind: 'pane'; shellId: string; sessionId: string; from: ShellOwner }
  | { kind: 'surface'; surface: Surface; from: WindowOwner; row?: true };

/** A move of a shell: whole, or a pane out of its split into a shell of its own. */
export type ShellMove = { kind: 'tab'; shellId: string; to: ShellPlace } | { kind: 'pane'; shellId: string; sessionId: string; to: ShellPlace };

/** A move of a tab that is only a place in a window, out of one window (or none) into another (or none). */
export interface SurfaceMove {
  kind: 'surface';
  surface: Surface;
  from: WindowOwner | null;
  to: { owner: WindowOwner; placement?: Placement } | null;
}

/** A move a drop makes, which the board records for undo. */
export type TabMove = ShellMove | SurfaceMove;

/**
 * The IPC that lets tabs drag between OS windows (slice 4; ADR-0001): every window hears what is dragged,
 * main pops out what was let go outside every window, and the board's window makes every move and keeps their undo.
 */
export const TAB_DRAG_IPC = {
  /** renderer → main: `(TabDrag | null)` as a drag starts in a window, and as it ends or a window takes it. */
  set: 'tabDrag:set',
  /** main → renderer: `(TabDrag | null)`, to every window. */
  changed: 'tabDrag:changed',
  /** renderer → main: `(TabDrag, ScreenPoint?)` when no window took a drag: let go outside them all, the board pops it out there. */
  untaken: 'tabDrag:untaken',
  /** renderer → main: `(TabMove)` from a popped-out window, for the board. */
  move: 'tabDrag:move',
  /** renderer → main: `('undo' | 'redo')` from a popped-out window, for the board's history. */
  history: 'tabDrag:history',
  /** board → main: it hears the moves, pop-outs and undo below from now on; what waited for it comes now. */
  ready: 'tabDrag:ready',
  /** board → main: it made a move, or undid or redid one. */
  settled: 'tabDrag:settled',
  /** main → board: `(TabMove)` to make. */
  makeMove: 'tabDrag:makeMove',
  /** main → board: `(TabDrag, ScreenPoint)` let go outside every window: pop it out there. */
  popOut: 'tabDrag:popOut',
  /** main → board: `('undo' | 'redo')`. */
  replay: 'tabDrag:replay',
  /** main → renderer: the board made a move, or undid or redid one, to every window. */
  settledAll: 'tabDrag:settledAll',
} as const;

export interface TabDragsApi {
  /** Tells every window a tab is dragged in this one (undefined once it ends, or is taken): its data can't be read until it drops. */
  set(drag: TabDrag | undefined): void;
  /** Calls `listener` when a drag starts or ends in any window. Returns the unsubscribe function. */
  onChanged(listener: (drag: TabDrag | undefined) => void): () => void;
  /**
   * A drag no window took has ended, at `at` on the screen if its end said: let go outside every window of the app,
   * the board pops it out there. Refused from a window it wasn't dragged from.
   */
  untaken(drag: TabDrag, at?: ScreenPoint): Promise<void>;
  /**
   * From a popped-out window: has the board make the move and record it for undo, opening the board's window if it is
   * closed. Refused for a move neither into nor (for a tab that is only a place in a window) out of its own window.
   */
  move(move: TabMove): Promise<void>;
  /** From a popped-out window: ⌘Z or ⇧⌘Z, for the board's undo history. Fails while the board's window is closed. */
  history(action: 'undo' | 'redo'): Promise<void>;
  /** From the board: it made a move, or undid or redid one, so every window gives its keyboard back. */
  settled(): void;
  /** Calls `listener` when the board made a move, or undid or redid one. */
  onSettled(listener: () => void): () => void;
  /** From the board, once it is loaded and listening: the moves and pop-outs that waited for it come now. */
  ready(): void;
  /** In the board: the other windows' moves, the drags let go outside every window, and their ⌘Z. Each returns its unsubscribe function. */
  onMakeMove(listener: (move: TabMove) => void): () => void;
  onPopOut(listener: (drag: TabDrag, at: ScreenPoint) => void): () => void;
  onReplay(listener: (action: 'undo' | 'redo') => void): () => void;
}

/** The cards a blank whiteboard is started with. */
export type WhiteboardStart = 'mermaid' | 'markdown';

export interface WindowsApi {
  /**
   * Opens the window in its own OS window, or brings it forward if it is already out. With `reveal: false` (the board
   * taking back the windows it had), one already out is left where it is. Given `at` (where a tab dragged out of a
   * window was let go), it opens, or moves, with its tab strip under that point.
   */
  popOut(target: WindowTarget, options?: { reveal?: boolean; at?: ScreenPoint }): Promise<void>;
  /** From a popped-out window: closes it, and the board shows it again. */
  popIn(id: string): Promise<void>;
  /** Closes the popped-out OS window with this ID, if there is one: e.g. its agent was deleted. */
  close(id: string): Promise<void>;
  /** Calls `listener` when a popped-out window goes away. Returns the unsubscribe function. */
  onReturned(listener: (target: WindowTarget, how: PopOutEnd) => void): () => void;
  /** From a popped-out window: shows `target` in this window instead, unless `target` is out in its own already. */
  switchPopOut(target: WindowTarget): Promise<PopOutSwitch>;
  /** Calls `listener` when a popped-out window switched sessions. Returns the unsubscribe function. */
  onSwitched(listener: (from: WindowTarget, to: WindowTarget) => void): () => void;
  /** From a popped-out window: asks the board's window to do `request`, bringing it forward, but for a `follow`. */
  requestBoard(request: BoardRequest): Promise<void>;
  /** In the board: calls `listener` with each request a popped-out window made of it. Returns the unsubscribe function. */
  onBoardRequested(listener: (request: BoardRequest) => void): () => void;
  /** From the board: asks the agent's popped-out window, if it is out, to open its Review view (or its tab `tab`, a whiteboard's, with a card of kind `start` put on it if it is blank), and brings it forward. */
  askReview(id: string, tab?: string, start?: WhiteboardStart): Promise<void>;
  /** The IDs of the sessions popped out into windows of their own now. */
  poppedOut(): Promise<string[]>;
  /** In a popped-out agent's window: calls `listener` when the board asks it to open its Review view, or the tab it names. Returns the unsubscribe function. */
  onReviewAsked(listener: (tab?: string, start?: WhiteboardStart) => void): () => void;
  /** How this window is framed. */
  chrome: WindowChrome;
  /** How long Accept changes waits for Undo before it merges, in ms: 10 s, shorter only where a test sets `AGENT_BOARD_ACCEPT_AFTER_MS` (`shared/accept.ts`). */
  acceptAfterMs: number;
  /** Whether this window is in full screen, where macOS hides its traffic lights. */
  isFullScreen(): Promise<boolean>;
  /** Calls `listener` when this window enters or leaves full screen. Returns the unsubscribe function. */
  onFullScreenChanged(listener: (fullScreen: boolean) => void): () => void;
}

/** The view state IPC channels between the preload and main. */
export const VIEW_IPC = {
  get: 'view:get',
  set: 'view:set',
  measured: 'view:measured',
  /** Main to every window: a key was saved, with its value. */
  changed: 'view:changed',
  /** Main to every window, `(OverlapsFreedEvent)`: the board's own layout moved these tiles and ended their overlaps. */
  freed: 'view:freed',
  /** Main to every window as the app quits, `(id)`: send the saves waiting now. */
  flush: 'view:flush',
  /** A window to main, `(id)`: the saves it was waiting to send have been made. */
  flushed: 'view:flushed',
} as const;

/** How the app left the board (its viewport, its session windows), kept by the daemon so it outlives a restart. */
export interface ViewApi {
  /** The value last saved under `key`, or null. */
  get(key: string): Promise<unknown>;
  /** Saves `value` (JSON, up to 64 KiB) under `key`; null forgets it. */
  set(key: string, value: unknown): Promise<void>;
  /** Calls `listener` when a key is saved, from any window, with the value saved. Returns the unsubscribe function. */
  onChanged(listener: (key: string, value: unknown) => void): () => void;
  /**
   * Calls `listener` with the tiles (node ids) an agent moved or arranged, whose overlaps and put-down marks that ended
   * in the saved view: the window drops them from its own copy too. Returns the unsubscribe function.
   */
  onFreed(listener: (ids: string[]) => void): () => void;
  /**
   * What sends this window's saves waiting to be made: main asks for them as the app quits, and quits once `flush` has
   * settled (or after a short wait). One per window; returns the function that takes it back.
   */
  onFlush(flush: () => Promise<void>): () => void;
  /**
   * Says how this window draws the board now (`layout.measured`), replacing what was said before: kept in the daemon's
   * memory only, and said again by main when it reconnects.
   */
  measured(report: LayoutMeasured): Promise<void>;
}

/** A setting every window follows at once. */
export interface SettingApi<T> {
  /** The setting as this window opened (its query), so its first paint is right. */
  initial: T;
  get(): Promise<T>;
  set(value: T): Promise<void>;
  /** Calls `listener` whenever any window picks another. Returns the unsubscribe function. */
  onChanged(listener: (value: T) => void): () => void;
}

export const APPEARANCE_IPC = {
  get: 'appearance:get',
  set: 'appearance:set',
  /** main → renderer: `(Appearance)` whenever any window picks one. */
  changed: 'appearance:changed',
} as const;

export const DOCK_IPC = {
  get: 'dock:get',
  set: 'dock:set',
  /** main → renderer: `(DockMode)` whenever any window picks one. */
  changed: 'dock:changed',
} as const;

export const INTERFACE_SIZE_IPC = {
  get: 'interface-size:get',
  set: 'interface-size:set',
  /** main → renderer: `(InterfaceSize)` whenever any window picks one. */
  changed: 'interface-size:changed',
} as const;

/** The windows minimised to the dock, as the Window menu lists them. */
export const MINIMISED_IPC = {
  /** renderer → main: `(WindowTarget[])`, the board's minimised windows, whenever they change. */
  report: 'minimised:report',
  /** main → renderer: `(id)`, the Window menu's pick: restore that window (with no board open, main opens one showing it instead). */
  restore: 'minimised:restore',
} as const;

/** The menu bar (`main/app-menu.ts`): what the focused window can do, and the item picked in it. */
export const MENU_BAR_IPC = {
  /** renderer → main: `(MenuBarState)`, the window's keys, commands and selection, whenever they change or it gains the focus. */
  report: 'menuBar:report',
  /** main → renderer: `(MenuBarCommand)`, the item picked while this window had the focus. */
  run: 'menuBar:run',
} as const;

export const SETUP_IPC = {
  check: 'setup:check',
  testNotification: 'setup:testNotification',
  /** Main to the board: the app menu's Help › Getting started was picked; take the request with `takeGettingStarted`. */
  gettingStarted: 'setup:gettingStarted',
  takeGettingStarted: 'setup:takeGettingStarted',
  /** Opens the Settings window, or brings it forward, at a pane if given. */
  openSettings: 'setup:openSettings',
  /** Main to the Settings window: it was asked to show a pane as it was brought forward; take it with `takeSettingsPane`. */
  settingsPane: 'setup:settingsPane',
  takeSettingsPane: 'setup:takeSettingsPane',
  installCli: 'setup:installCli',
} as const;

export const OVERVIEW_IPC = {
  seen: 'overview:seen',
  markSeen: 'overview:markSeen',
} as const;

/** The Overview window's last look, which main keeps across restarts. */
export interface OverviewApi {
  /** When the user last looked, as an ISO time: the first time the window opened, until Mark all seen moves it. */
  seen(): Promise<string>;
  /** Moves the last look to now, and resolves with it. */
  markSeen(): Promise<string>;
}

/** What first-run onboarding checks and sets up. */
export interface SetupApi {
  /** Whether the CLI is installed, its version and whether it is signed in, as the daemon finds it. */
  check(tool: SetupTool): Promise<ToolCheck>;
  /**
   * Raises a test notification: the first one is what makes the OS ask for permission. `shown` is false when this
   * system can't show notifications; Electron can't tell whether the user then allowed them.
   */
  testNotification(): Promise<{ shown: boolean }>;
  /** Calls `listener` when the app menu's Help › Getting started is picked. Returns the function that stops it. */
  onGettingStarted(listener: () => void): () => void;
  /**
   * Opens the Settings window, its own OS window, or brings it forward if it is open. Given `pane` (`group` or
   * `group.section`, renderer/src/chrome/settings-ia.ts), it shows that; otherwise it opens on the pane it last showed.
   */
  openSettings(pane?: string): Promise<void>;
  /**
   * In the Settings window: calls `listener` with each pane it is asked to show, one asked before it listened too.
   * Returns the function that stops it.
   */
  onSettingsPane(listener: (pane: string) => void): () => void;
  /**
   * Links the `agent-board` CLI into `~/.local/bin` (ADR-0010), for terminals outside the app, and resolves with the
   * link's path. Fails when the daemon wrote no CLI, or a file of someone else's is in the way.
   */
  installCli(): Promise<string>;
}

/** What the preload exposes to the renderer as `window.agentBoard`. */
export interface AgentBoardApi {
  daemonHealth(): Promise<DaemonHealth>;
  /** The build this app is. */
  build(): Promise<BuildInfo>;
  /**
   * Stops the daemon and starts this build's. Without `force` it leaves a daemon with live sessions running and says
   * how many there are: ask, then restart again with `force`, which ends them.
   */
  restartDaemon(force: boolean): Promise<RestartDaemonResult>;
  sessions: SessionsApi;
  zones: ZonesApi;
  boards: BoardsApi;
  overview: OverviewApi;
  items: ItemsApi;
  connectors: ConnectorsApi;
  flowEdges: FlowEdgesApi;
  notices: NoticesApi;
  whiteboards: WhiteboardsApi;
  mermaid: MermaidApi;
  whiteboardExport: WhiteboardExportApi;
  intake: IntakeApi;
  simulators: SimulatorsApi;
  reviews: ReviewsApi;
  pullRequests: PullRequestsApi;
  gates: GatesApi;
  asks: AsksApi;
  webTabs: WebTabsApi;
  orchestrators: OrchestratorsApi;
  agents: AgentsApi;
  shells: ShellsApi;
  external: ExternalApi;
  trackers: TrackersApi;
  windows: WindowsApi;
  tabDrags: TabDragsApi;
  view: ViewApi;
  /** A mode (Light, Dark or System) and a theme choice. */
  appearance: SettingApi<Appearance>;
  /** What the dock holds. */
  dock: SettingApi<DockMode>;
  /** How large every window is drawn. Main draws it, so a page needs no value as it opens. */
  interfaceSize: Omit<SettingApi<InterfaceSize>, 'initial'>;
  minimised: {
    /** Tells the Window menu which windows are minimised. */
    report(windows: readonly WindowTarget[]): void;
    /** Calls `listener` with the id of the window the Window menu picked. Returns the unsubscribe function. */
    onRestore(listener: (id: string) => void): () => void;
  };
  menuBar: {
    /** Tells the menu bar what this window can do now. */
    report(state: MenuBarState): void;
    /** Calls `listener` with each menu bar item picked while this window has the focus. Returns the unsubscribe function. */
    onRun(listener: (command: MenuBarCommand) => void): () => void;
  };
  setup: SetupApi;
  capture: CaptureApi;
  trace: TraceApi;
}

/** The channel a window tells main what collapsed an expanded tile, or moved the view without the user, on. */
export const TRACE_IPC = {
  /** A window to main, `(ExpandedTraceEntry)`: one line of the expanded-tile trace, written to the data dir. */
  expanded: 'trace:expanded',
} as const;

/** A viewport as the trace keeps it. */
export interface TraceViewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * One line of the expanded-tile trace: an expanded tile collapsing, a collapse its pin refused (`kept`), or the view
 * moving by anything but the user's own pan or zoom, with what did it. Short words and numbers only: never what a terminal shows or a prompt holds.
 */
export type ExpandedTraceEntry = {
  /** The code path: `collapse.leaveKeys`, `collapseFront`, `windowedExpanded`, `bringIntoView`, `followExpand`…, or `unexplained`. */
  path: string;
  /** What set it off: the event being handled (`keydown Escape`, `click`), else the board's own cause (`tile-gone`, `session-window`), else `none`. */
  trigger: string;
  /** Where the keyboard was: `terminal`, `field`, `tile`, `board`, `page` or `other`. */
  focus: string;
  /** The view as it happened, and once it was over (for a collapse, once the board had settled). */
  before: TraceViewport;
  after: TraceViewport;
} & ({ kind: 'collapse' | 'kept'; tiles: readonly string[] } | { kind: 'view' });

/** The expanded-tile trace, to find what collapses a tile or moves the view on its own. */
export interface TraceApi {
  /** Adds a line to it. A capture window's is dropped. */
  expanded(entry: ExpandedTraceEntry): void;
}

/** The channels between a capture window (`shared/capture.ts`) and main. */
export const CAPTURE_IPC = {
  /** Renderer to main: the board is drawn, framed on the zone, and may be captured. */
  ready: 'capture:ready',
} as const;

/**
 * The calls a capture window may make: those that only read the board. Every other fails in its preload, so the hidden
 * window never saves the view, writes to or resizes a session, or takes a request meant for the board's window.
 */
export const CAPTURE_READS: ReadonlySet<string> = new Set([
  DAEMON_IPC.health,
  DAEMON_IPC.build,
  SESSION_IPC.list,
  ZONE_IPC.list,
  BOARD_IPC.list,
  ITEM_IPC.list,
  ITEM_IPC.clocks,
  ITEM_IPC.readQueue,
  ITEM_IPC.queueHistory,
  ITEM_IPC.takenJobs,
  CONNECTOR_IPC.list,
  FLOW_EDGE_IPC.list,
  FLOW_EDGE_IPC.settings,
  NOTICE_IPC.get,
  WHITEBOARD_IPC.list,
  WHITEBOARD_IPC.read,
  INTAKE_IPC.list,
  INTAKE_IPC.get,
  INTAKE_IPC.items,
  REVIEW_IPC.list,
  GATE_IPC.list,
  GATE_IPC.status,
  ASK_IPC.plans,
  ASK_IPC.unsavedEdits,
  ORCHESTRATOR_IPC.activity,
  ORCHESTRATOR_IPC.usage,
  ORCHESTRATOR_IPC.prefabs,
  AGENT_IPC.list,
  AGENT_IPC.models,
  AGENT_IPC.starts,
  SHELL_IPC.list,
  SHELL_IPC.windowLayout,
  SHELL_IPC.tabWindows,
  EXTERNAL_IPC.list,
  EXTERNAL_IPC.hooksStatus,
  WINDOW_IPC.isFullScreen,
  VIEW_IPC.get,
  APPEARANCE_IPC.get,
  DOCK_IPC.get,
  INTERFACE_SIZE_IPC.get,
]);

/** The calls the hidden window that draws an export may make: a capture window's, its diagrams, and the sheet it is handed. */
export const EXPORT_READS: ReadonlySet<string> = new Set([...CAPTURE_READS, MERMAID_IPC.draw, MERMAID_IPC.withdraw, WHITEBOARD_EXPORT_IPC.task, WHITEBOARD_EXPORT_IPC.drawn]);

export interface CaptureApi {
  /** Whether this window is a capture window. */
  active: boolean;
  /** Tells main the board is drawn and may be captured. A no-op outside a capture window. */
  ready(): void;
}
