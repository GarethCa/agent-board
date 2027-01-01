import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, rmSync, statSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zoneCorner } from './board-layout.ts';
import { logLine } from './log-line.ts';
import {
  cloneRepo,
  createGitHubTracker,
  createKeychainStore,
  createLinearTracker,
  keychainAvailability,
  ghLogin,
  mergePullRequest,
  pullRequestOfUrl,
  pullRequestWatchFacts,
  viewPullRequest,
  type CredentialStore,
  type PullRequest,
  pullRequestHead,
} from '@agent-board/tracker';
import { pullRequestRecord } from './agent-records.ts';
import { agentHandlers, createAgentHost } from './agents.ts';
import { systemClock, type Clock } from './clock.ts';
import { createEventRing, type RingEntry } from './event-ring.ts';
import { externalHookFiles, externalHooksHandlers } from './external-hooks.ts';
import { createExternalSessionHost, externalHandlers } from './external-sessions.ts';
import { externalResumeHandlers } from './resume-external.ts';
import { removeExternalHookFile, writeCliShim, writeExternalHookFile, writeHookShim, type CliLauncher } from './hook-forwarder.ts';
import { defaultHookShimPath, isScratchBuild } from './live-home.ts';
import { boardHandlers, guardBoardCallers, type BoardConnection } from './board.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from './board-env.ts';
import { boardMcpHandlers } from './board-mcp.ts';
import { openBoardSession } from './board-ops.ts';
import { createCaptureHost } from './zone-captures.ts';
import { createLayoutMeasures } from './layout-measures.ts';
import { freeOverlaps, freeSpotIn, layoutHandlers, newAgentPlacer, placementTurns, spotBesideAgent, topRowSpotFor, topRowSpotIn } from './orchestrator-layout.ts';
import { createTodoHost } from './todos.ts';
import { REMOVE_MEMORIES, saveRemovedMemories, tellRemovedMemories } from './removed-memories.ts';
import { agentNoteAuthor } from './agent-notes.ts';
import { createOrchestratorHost, type OrchestratorHost } from './orchestrators.ts';
import { createCodexSkills } from './codex-skills.ts';
import { connectorHandlers, connectorReader } from './connectors.ts';
import { commandPlan } from './flow-approvals.ts';
import { createConditionChecker, createShellRunner } from './flow-conditions.ts';
import { createFlowEdgeHost } from './flow-edges.ts';
import { programName } from './foreground.ts';
import { gateActionHandlers } from './gate-actions.ts';
import { gatedOwner, mergeGateBlocked } from './gate-rules.ts';
import { createGateHost } from './gates.ts';
import { createAskHost } from './asks.ts';
import { createRemoveAskStore } from './remove-asks.ts';
import { createDocumentHost } from './documents.ts';
import { createItemOwners } from './item-owners.ts';
import { itemDeleteHandlers } from './item-deletes.ts';
import { createStepsHost } from './steps.ts';
import { createQueueHost, type QueueHost } from './queues.ts';
import { createCrewFlags } from './crew-flags.ts';
import { createEventSubscriptions, type LandedReview } from './event-subscriptions.ts';
import { CONFIG_COPIES_DIR, keepConfigCopiesIn } from './config-copy.ts';
import { CONFIG_CHECKOUTS_DIR } from './project-config.ts';
import { clearPrivateCheckouts } from './worktrees.ts';
import type { HeldPullRequests } from './notices/merges.ts';
import { createNotices } from './notices/notices.ts';
import { createPost, type PostOptions } from './notices/post.ts';
import { createChannelSecrets } from './notices/secrets.ts';
import { runGit } from './git.ts';
import { itemAnnouncer, itemHandlers, itemsLeavingZone } from './items.ts';
import { reply as replyHttp, startHookIngress, type HookIngress } from './hook-ingress.ts';
import { hashToken, newToken } from './tokens.ts';
import { acquireDaemonLock } from './lock.ts';
import { createHarnessPaths } from './harness-path.ts';
import { adoptLoginShellPath } from './login-path.ts';
import { createLaunchSettingsKeeper } from './launch-settings-keychain.ts';
import { createLaunchSettingsStore } from './launch-settings-store.ts';
import { MIGRATIONS, migrate, schemaVersion as readSchemaVersion } from './migrate.ts';
import { scrubBackups } from './schema-rollback.ts';
import { readTestOverrides } from './test-overrides.ts';
import { NOTHING_AFTER_RESTART, resumeAfterRestart } from './resume-after-restart.ts';
import { daemonPaths, listenOnSocket, prepareDataDir, prepareSocketDir } from './paths.ts';
import { makePrivateFile, tightenDataDir } from './private-files.ts';
import {
  AGENT_ERROR,
  SIMULATOR_STILLS_FOLDER,
  type SimulatorsUpdatedEvent,
  effortOn,
  DAEMON_VERSION,
  DOCUMENT_CARD_SIZE,
  PLAN_CARD_SIZE,
  eventLine,
  PROTOCOL_VERSION,
  lineSplitter,
  waitsForYou,
  type BoardItem,
  type Agent,
  type BuildInfo,
  type DaemonEvent,
  type AfterRestart,
  type DaemonHealth,
  type DaemonCall,
  type DaemonMethods,
  type DocumentCardData,
  type PlanCardData,
  type StepsData,
  type DocumentSummary,
  type Harness,
  type SessionInfo,
  type ShellOwner,
  type TrackerProvider,
  type ZoneTracker,
} from './protocol.ts';
import { createNodePtyBackend } from './node-pty-backend.ts';
import { dimensionParam, invalidParams, optionalBooleanParam, optionalStringParam, optionalStringsParam, paramsObject, stringParam } from './params.ts';
import { DEFAULT_PERMISSION_HOLD_MS, TURN_BOUNDARIES } from './permissions.ts';
import { fixtureFetch } from './link-fixture-fetch.ts';
import type { FetchLike } from './link-metadata.ts';
import { createSafeFetch } from './safe-fetch.ts';
import { createImageStore } from './image-store.ts';
import { createImageSweeper } from './image-sweeper.ts';
import { createWhiteboardExportHost } from './whiteboard-exports.ts';
import { createWhiteboardHost } from './whiteboards.ts';
import { createLinkCards } from './link-cards.ts';
import { createCrewCards, type CrewCards } from './crew-cards.ts';
import { gitCrewBranches, openCrewPullRequest } from './crew-branches.ts';
import { editedFiles, gitSharedWorktree } from './crew-worktree.ts';
import { createCrewLoop } from './crew-loop.ts';
import { createAgentCloser, UnsavedWorkError, type CloseHow } from './agent-close.ts';
import { createDeleteHolds, type DeleteHolds } from './delete-holds.ts';
import { createPrefabDrafts, type PrefabDraftOptions } from './prefab-drafts.ts';
import { createIntakeClockSources } from './intake-clock-source.ts';
import { createIntakeDrafts, createIntakeDryRunner } from './intake-drafts.ts';
import { createIntakeEngine } from './intake-engine.ts';
import { createIntakeDeciders } from './intake-nodes.ts';
import { createIntakeLimitEvents } from './intake-limits.ts';
import { createIntakeLive } from './intake-live.ts';
import { createIntakeOutcomes } from './intake-outcomes.ts';
import { createIntakeStore, intakeHandlers } from './intake-flows.ts';
import { createIntakePolls } from './intake-poll.ts';
import { agentFlowItem, boardPullRequests, flowWakesFor } from './intake-pr-watches.ts';
import { createPullRequestFacts } from './pull-request-facts.ts';
import { createSecurityReviewCheck } from './security-reviews.ts';
import { createWorktreeCleaner, DEFAULT_WORKTREE_CLEANUP_MS } from './worktree-cleaner.ts';
import { createIntakeWebhooks } from './intake-webhook.ts';
import { createPrefabLibrary } from './prefab-library.ts';
import { createRoleTemplates } from './role-templates.ts';
import { createRowCards } from './row-cards.ts';
import { createReviewHost } from './reviews.ts';
import { keepReviewedCommit, reviewPageHandlers } from './review-page.ts';
import { createKeptReviewHost } from './kept-reviews.ts';
import { createReviewPresses, pressSender } from './review-presses.ts';
import { createSelectionAsks } from './selection-asks.ts';
import { createBoardMaster } from './master.ts';
import { handleRpcLine, RpcMethodError, type RpcHandlers } from './rpc.ts';
import { leftInBackground, type BackgroundCommandsOptions } from './background-commands.ts';
import { createSimulatorTabs } from './simulator-tabs.ts';
import { createSimulatorTiles, type SimulatorTiles } from './simulator-tiles.ts';
import { createSimulators, type SimulatorsOptions } from './simulators.ts';
import { createClockHost } from './clocks.ts';
import { agentSkillHandlers } from './agent-skills.ts';
import { skillUseHandlers } from './skill-uses.ts';
import { createHarnessModels } from './codex-models.ts';
import { createClockTemplateHost } from './clock-templates.ts';
import { boardToolsOnly, createSettings, defaultEffort } from './settings.ts';
import { createChatIndex } from './chat-index.ts';
import { createChatSearch } from './chat-search.ts';
import { startingAs } from './agent-starts.ts';
import { keepingPlace } from './start-place.ts';
import { createAccounts } from './accounts.ts';
import { createUsageHost } from './usage.ts';
import { countedWeek, createUsagePacing, flowHarnesses } from './usage-pacing.ts';
import { paneIds } from './pane-layout.ts';
import { createShellHost } from './shells.ts';
import { followSystemTimeZone } from './time-zone.ts';
import { markTurnsCutOff } from './agent-lifecycle.ts';
import { createSessionHost, reconcileLostSessions, type SessionHost, type SessionSubscriber } from './sessions.ts';
import { watchPullRequests } from './pull-requests.ts';
import { createPullRequestLookup } from './agent-pull-requests.ts';
import { pullRequestTabHandlers } from './pull-request-tabs.ts';
import { createTrackerHost, trackerHandlers, type TrackerFactory } from './trackers.ts';
import { flagLeadOf, helpersOf } from './huddles.ts';
import { createHuddleChatHost, huddleChatHandlers } from './huddle-chat.ts';
import { createHuddleWatchHost, hookCommand, pushesWork, huddleWatchHandlers } from './huddle-watches.ts';
import { setupHandlers } from './setup-checks.ts';
import { viewStateHandlers, viewStateReader } from './view-state.ts';
import { createBoardLook } from './board-look.ts';
import { createBoardPause } from './board-pause.ts';
import { createBoards } from './boards.ts';
import { createZoneSources, remoteReposOf, type ZoneSources } from './zone-sources.ts';
import { linkedWorktrees, removeManagedClone, zoneDissolveHandlers } from './zone-dissolve.ts';
import { zoneFoldHandlers } from './zone-fold.ts';
import { createZoneTable, inGroupFolder, zoneHandlers } from './zones.ts';
import { createZoneRules, markingHandMoves } from './zone-rules.ts';

export interface DaemonOptions {
  /** Holds the database, socket, lock and log. Created if missing. */
  dataDir: string;
  /** The build this daemon runs, reported by `daemon.health` so an app can tell it is from another build. */
  build?: BuildInfo;
  /**
   * Whether the environment's test overrides (`test-overrides.ts`) are honoured: by default, as for tests and a daemon
   * run from source. A packaged app's daemon turns them off unless `$AGENT_BOARD_TEST=1`.
   */
  testOverrides?: boolean;
  /**
   * Whether its start brings back what the restart before it stopped (`resume-after-restart.ts`): by default; off in
   * unit tests, which start their own daemons, and for `$AGENT_BOARD_RESUME_AFTER_RESTART=0`, a test override.
   */
  resumeAfterRestart?: boolean;
  /** How long the daemon waits with no clients and no live sessions before it exits. */
  idleTimeoutMs?: number;
  /** How often it checks whether it is idle. */
  idleCheckIntervalMs?: number;
  /** How long its data dir must stay missing (ENOENT, checked on every idle tick) before it exits. */
  dataDirGraceMs?: number;
  log?: (message: string) => void;
  /**
   * The user's home directory, where a shell session with no folder starts, and every shell in an unbound zone:
   * `os.homedir()` by default. Tests point it at a temp dir.
   */
  homeDir?: string;
  /** The shell a shell session runs: `$SHELL` by default. */
  shell?: string;
  /** Its arguments: `-l` by default, a login shell as terminal apps start, so it gets the user's profile and PATH. */
  shellArgs?: string[];
  /** How long killing a session waits after SIGHUP before it sends SIGKILL. */
  killGraceMs?: number;
  /** How long a session's output must go quiet before its screen is saved (tests shorten it). */
  saveQuietMs?: number;
  /** The longest piece of a terminal snapshot sent in one event (tests shorten it). */
  snapshotChunkLength?: number;
  /**
   * Where agent worktrees go (ADR-0007): `$AGENT_BOARD_WORKTREES_DIR`, else `~/.agent-board/worktrees`.
   */
  worktreesDir?: string;
  /**
   * Where an agent started in a scratch repo gets one (ADR-0007): `$AGENT_BOARD_SCRATCH_DIR`, else
   * `~/.agent-board/scratch`.
   */
  scratchDir?: string;
  /** The environment agents' harnesses start from: the daemon's own by default. Tests point it at the fakes. */
  agentEnv?: NodeJS.ProcessEnv;
  /** Where harnesses are looked for after the shells' PATHs: the installers' places by default. Tests point it at temp dirs. */
  harnessDirs?: string[];
  /**
   * How long a PermissionRequest hook is held for an answer from the needs-you inbox before the harness's own
   * prompt takes over, where that hold is the short one: `DEFAULT_PERMISSION_HOLD_MS` by default.
   */
  permissionHoldMs?: number;
  /** How long after answers are sent to Claude's question dialog its call may take to run: `DIALOG_TAKE_MS` by default. */
  dialogTakeMs?: number;
  /** How long an agent may answer a message from another agent: an hour by default (`reply-paths.ts`). */
  replyWindowMs?: number;
  /** How long a picture of a zone is waited for from the app: 15 s by default (`zone-captures.ts`). */
  captureTimeoutMs?: number;
  /** How long an arrange waits for the app to measure the notes it wrote: 1.5 s by default (`layout-measures.ts`). */
  measureWaitMs?: number;
  /** How often agents at their prompt are looked at for commands left running in the background: 5 s by default. */
  backgroundPollMs?: number;
  /** The process table those commands are looked for in: `ps` by default. Tests give their own. */
  processes?: BackgroundCommandsOptions['list'];
  /** How often the transcript of an agent with a workflow running is read for its end; tests shorten it. */
  workflowPollMs?: number;
  /** How long a step of an agent's start may wait on another process: `START_STEP_TIMEOUT_MS` by default. */
  startStepTimeoutMs?: number;
  /** How long an agent's session gets to say it is up before its first prompt is offered by hand: a minute by default. */
  startLimitMs?: number;
  /**
   * How to run this app's `agent-board` CLI, which Codex agents' hooks run as the forwarder. When set, the daemon
   * (re)writes the shim at `hookShimPath` to run it, at start and before each Codex spawn; without it, the shim is
   * left as it is.
   */
  hookForwarder?: CliLauncher;
  /**
   * How to run this app's whole `agent-board` CLI (ADR-0010), which the daemon (re)writes as `agent-board` beside the
   * hook shim, puts first on every session's PATH and runs as agents' board MCP server: `hookForwarder` by default.
   * Without either, sessions get the board env but no CLI.
   */
  cli?: CliLauncher;
  /**
   * The stable launcher Codex's hook command names (ADR-0004): `$AGENT_BOARD_HOOK_SHIM`, else
   * `~/.agent-board/bin/agent-board-hook` for the installed app (`testOverrides: false`) and `<dataDir>/bin/agent-board-hook`
   * for any other run.
   */
  hookShimPath?: string;
  /**
   * Where tracker credentials and agents' launch settings live: the OS keychain by default, or the macOS keychain file
   * `$AGENT_BOARD_KEYCHAIN` (for tests). Without it, launch settings go to files in the data dir where the system has
   * no keychain (`launch-settings-store.ts`).
   */
  credentials?: CredentialStore;
  /**
   * The trackers zones can use: Linear, at `$AGENT_BOARD_LINEAR_API_URL` if set (for tests), and GitHub through `gh`,
   * by default.
   */
  trackers?: Partial<Record<TrackerProvider, TrackerFactory>>;
  /**
   * Where the daemon leaves its address for external sessions' global hooks, which the shim tells them:
   * `$AGENT_BOARD_EXTERNAL_HOOK_FILE`, else `external-hook.json` beside the shim's `bin` folder
   * (`~/.agent-board/external-hook.json`).
   */
  externalHookFile?: string;
  /** The global hook files `externalHooks.setEnabled` edits: `~/.claude/settings.json` and `~/.codex/hooks.json`. */
  externalHookFiles?: Record<Harness, string>;
  /** The GitHub CLI, for GitHub Issues, agents' pull requests and cloning repos: `$AGENT_BOARD_GH`, else `gh` on PATH. */
  gh?: string;
  /**
   * Where zones made from a GitHub repo clone it, as `<reposDir>/<owner>/<repo>`: `$AGENT_BOARD_REPOS_DIR`, else
   * `~/.agent-board/repos`.
   */
  reposDir?: string;
  /** The folders "Find my local copies" looks one level deep in. Default: `~/code`, `~/src`, `~/Developer`, `~/projects`, `~/GitHub`. */
  copyRoots?: string[];
  /**
   * How often it asks gh for agents' pull requests: `$AGENT_BOARD_PULL_REQUEST_POLL_MS` (for tests), else every
   * `DEFAULT_PULL_REQUEST_POLL_MS`; 0 never asks gh for them at all.
   */
  pullRequestPollMs?: number;
  /** How often it looks for merged agents' worktrees to clean up: every `DEFAULT_WORKTREE_CLEANUP_MS` by default; 0 never does. */
  worktreeCleanupMs?: number;
  /**
   * How link cards fetch their pages: by default a fetch that refuses this machine and private networks (`createSafeFetch`),
   * or the HTML file `$AGENT_BOARD_LINK_FETCH_HTML` names for every page (for the app's tests). Tests give a fake one:
   * nothing in them reaches the network.
   */
  linkFetch?: FetchLike;
  /**
   * How notification channels reach their servers. Only for tests, which give a fake network or let a server of their own
   * on this machine through (`allowThisMac`): nothing in them reaches the network. The daemon as it runs sets none of it.
   */
  noticePost?: PostOptions;
  /** How long a stored image is spared by the sweep of unused ones: `DEFAULT_SWEEP_GRACE_MS` by default. */
  imageSweepGraceMs?: number;
  /** Where simulators come from: Xcode's own `xcrun` and serve-sim by default. Tests give fakes. */
  simulators?: Pick<SimulatorsOptions, 'xcrun' | 'xcodeSelect' | 'platform' | 'middlewareUrl' | 'hostEnv' | 'inputReadyMs' | 'xcodeSelectMs' | 'screenshotFolder' | 'intel' | 'fallbackMs'>;
  /** The time agents' schedules fire by: the system clock by default. Tests drive a fake one. */
  clock?: Clock;
  /**
   * How long Enter first gets to start a turn of a message typed at an agent's prompt before it is pressed again:
   * `$AGENT_BOARD_SUBMIT_CONFIRM_MS` (for tests), else `DEFAULT_SUBMIT_CONFIRM_MS`.
   */
  submitConfirmMs?: number;
  /** How long a resumed Claude may compact its conversation before the user is told a message waits on it: a minute by default. */
  resumeCompactMs?: number;
  /** How long after the user's last key in an agent's terminal nothing is typed there for the board: `USER_IDLE_MS`. */
  userIdleMs?: number;
  /**
   * How often hand-offs held by an edge's conditions, and deliveries it queued, are tried again:
   * `$AGENT_BOARD_FLOW_RECHECK_MS` (for tests), else `DEFAULT_FLOW_RECHECK_MS`; 0 never by itself.
   */
  flowRecheckMs?: number;
}

export interface DaemonExit {
  reason: 'idle' | 'stopped' | 'data-dir-removed';
}

export interface Daemon {
  socketPath: string;
  hookPort: number;
  /** Resolves once the daemon has shut down, by `stop()` or because it was idle. */
  closed: Promise<DaemonExit>;
  /** What it found as it started: the live sessions it picked up, and how many agents wait for the user. */
  startedWith: { sessions: number; waiting: number };
  /** Every RPC method it serves, sorted: what a test checks each client's rights against. */
  methods: readonly string[];
  stop(): Promise<void>;
}

export const DEFAULT_IDLE_TIMEOUT_MS = 5_000;
const DEFAULT_DATA_DIR_GRACE_MS = 3_000;

/** True only when the stat fails with ENOENT: any other error (EACCES, EIO, an unmounted volume) is not "removed". */
function isMissing(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/**
 * A minute: often enough to see a PR's checks finish. One gh call per live agent (and per ended agent with an open
 * PR) per round: GitHub's 5,000 an hour leave room for dozens of them. A PR an agent opens shows at once anyway: its
 * agent is asked again when its turn ends.
 */
const DEFAULT_PULL_REQUEST_POLL_MS = 60_000;

/**
 * A minute, as for pull requests: a held hand-off's labels and scripts are checked that often, its gate only once
 * its agent commits, and its PR checks also each time they change.
 */
const DEFAULT_FLOW_RECHECK_MS = 60_000;

/**
 * The connection the daemon calls its own methods on (the layout commands'): no client's, so it presents no board
 * token, hears nothing and is never backed up.
 */
const DAEMON_ITSELF: SessionSubscriber & BoardConnection = { daemonItself: true, send: () => {}, backlog: () => 0, whenDrained: (callback) => callback() };

/**
 * Starts the daemon (ADR-0002) on `dataDir`: takes the data dir's lock, opens and migrates the database, starts the
 * hook ingress and serves JSON-RPC on the socket. Throws `DaemonAlreadyRunningError` if another daemon owns the dir.
 * It stays up while a client is connected, a session is live, an agent has an enabled schedule or a flow has a clock
 * source with a time to fire at, or a Codex asked for its skills is still up, and exits once none has been true for `idleTimeoutMs`.
 */
export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const log = options.log ?? ((message: string) => console.log(logLine(message)));
  const clock = options.clock ?? systemClock;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const idleCheckIntervalMs = options.idleCheckIntervalMs ?? Math.min(1_000, idleTimeoutMs);
  const dataDirGraceMs = options.dataDirGraceMs ?? DEFAULT_DATA_DIR_GRACE_MS;
  const paths = daemonPaths(options.dataDir);
  const overrides = readTestOverrides(options.testOverrides ?? true);
  prepareDataDir(paths, log);
  // Groups' own folders, where their agents with no repo run: made one by one, as each is first used.
  const groupsDir = join(paths.dataDir, 'groups');

  prepareSocketDir(paths);
  const releaseLock = await acquireDaemonLock(paths.lock, paths.socket);
  // Once the data dir is this daemon's, and before it opens a database there.
  tightenDataDir(paths.dataDir, log);
  clearPrivateCheckouts(join(paths.dataDir, CONFIG_CHECKOUTS_DIR), log);
  let stopKeepingCopies: (() => void) | undefined;
  let db: DatabaseSync | undefined;
  let ingress: HookIngress | undefined;
  try {
    stopKeepingCopies = keepConfigCopiesIn(join(paths.dataDir, CONFIG_COPIES_DIR));
    const opened = openDatabase(paths.database, paths.dataDir, log);
    db = opened.db;
    const noticePost = options.noticePost ?? (overrides.noticesToThisMac ? { allowThisMac: true } : undefined);
    const credentials = options.credentials ?? createKeychainStore({ keychain: overrides.keychain });
    /** The keychain, or where this system has none, files in a folder of the data dir that only the user can open. */
    const keychainOrFiles = (folder: string) =>
      options.credentials ??
      createLaunchSettingsStore({ keychain: credentials, availability: keychainAvailability({ keychain: overrides.keychain }), dir: join(options.dataDir, folder) });
    // Before any agent launches: each launch reads its launch settings from what this read of the keychain kept.
    const launchSettings = createLaunchSettingsKeeper({ db, credentials: keychainOrFiles('launch-settings-values'), log });
    await launchSettings.open();
    const liveSessions = db.prepare('SELECT count(*) AS n FROM sessions WHERE ended_at IS NULL');
    const sessionForToken = db.prepare('SELECT id FROM sessions WHERE hook_token_sha256 = ? AND ended_at IS NULL');
    // An ended agent's pane's shell is no session to the user: it neither keeps the daemon up nor stops it stopping.
    const countLiveSessions = () => (liveSessions.get() as { n: number }).n - agents.fallbackShellCount();

    /** Each client's socket, and the connection its calls are made on: who it speaks as, once it identifies. */
    const clients = new Map<Socket, BoardConnection>();
    /** Connections that asked for their sessions' streams alone: every other event is noise to them, and each costs them a parse. */
    const streamOnly = new WeakSet<Socket>();
    /** What hears every event the daemon sends, beside its clients: the orchestrators' waits, once they are made. */
    const listeners: ((event: DaemonEvent) => void)[] = [];
    /** Every broadcast event, numbered for this run, so a device that drops is sent exactly what it missed. */
    const events = createEventRing();
    /** Who else hears each broadcast, in seq order, once they are made. */
    const toDevices: { send?: (entry: RingEntry) => void } = {};
    /** The kinds an agent reads only in its scope (ADR-0010): every other item is every connection's to hear. */
    const SCOPED_KINDS: ReadonlySet<BoardItem['kind']> = new Set(['steps', 'queue', 'crew', 'todo']);
    /**
     * Whether `client` hears `event`. An item's change or removal of a scoped kind reaches it only if its `item.list` would
     * list the item; a removal whose item isn't known, or one sent before the rule is set, reaches only a
     * connection that speaks for no agent. The user's notifications reach only such a connection too.
     */
    const hears = (client: Socket, connection: BoardConnection, event: DaemonEvent, about: BoardItem | undefined): boolean => {
      if (client.destroyed) return false;
      if (event.type !== 'session.exited' && streamOnly.has(client)) return false;
      if (connection.boardSession === undefined) return true;
      // An agent is refused `notices.get`, so it isn't told what that would say either.
      if (event.type === 'notices.updated') return false;
      if (event.type !== 'item.updated' && event.type !== 'item.removed') return true;
      const item = event.type === 'item.updated' ? event.item : about;
      if (item !== undefined && !SCOPED_KINDS.has(item.kind)) return true;
      return item !== undefined && late.visibleItems !== undefined && late.visibleItems([item], connection).length > 0;
    };
    /** Tells the clients and the devices of `event`, and nothing in the daemon. */
    const tellClients = (event: DaemonEvent, about?: BoardItem) => {
      const entry = events.append(event);
      for (const [client, connection] of clients) if (hears(client, connection, event, about)) client.write(entry.line);
      toDevices.send?.(entry);
    };
    const broadcast = (event: DaemonEvent, about?: BoardItem) => {
      // A deleted tile still held behind its Undo is off the board to every client, but not gone to the daemon.
      if (late.holds?.heard(event) !== false) tellClients(event, about);
      // After the devices too, as a listener may broadcast in its turn: they hear the events in the order they are numbered.
      for (const listener of listeners) listener(event);
    };

    // Sessions a crashed daemon left live would otherwise keep this one up for good.
    markTurnsCutOff(db);
    const lost = reconcileLostSessions(db);
    if (lost > 0) log(`marked ${lost} session(s) left by a previous daemon as ended`);
    const shell = options.shell ?? defaultShell();
    const shellArgs = options.shellArgs ?? defaultShellArgs(overrides.noLoginShell);
    const homeDir = options.homeDir ?? homedir();
    // Once, before anything is spawned: every CLI the daemon runs (git, gh, and the harnesses and shells of its
    // sessions) is found on its PATH, which is launchd's bare one when the app was opened from the Dock or Finder.
    const loginPath = await adoptLoginShellPath(shell, shellArgs);
    if (loginPath !== undefined) log(`using the login shell's PATH: ${process.env.PATH}`);
    else if (shellArgs.includes('-l')) log(`could not read ${shell}'s login PATH; keeping the daemon's own`);
    // The agent-board CLI sessions run (ADR-0010), beside the hook shim.
    const cli = options.cli ?? options.hookForwarder;
    // Only the installed app, which honours no test overrides and wasn't run from a temp folder or a worktree, changes
    // what the live board runs in the user's own home (live-home.ts).
    const installedApp = options.testOverrides === false && (cli === undefined || !isScratchBuild(cli.command));
    const hookShimPath = options.hookShimPath ?? overrides.hookShim ?? defaultHookShimPath({ installedApp, dataDir: paths.dataDir, home: homeDir });
    const cliPath = join(dirname(hookShimPath), 'agent-board');
    if (cli !== undefined) {
      try {
        writeCliShim(cliPath, cli);
      } catch (error) {
        log(`could not write the agent-board CLI ${cliPath}: ${(error as Error).message}`);
      }
    }
    // `agents` and `pullRequests` are created below, once the hook ingress has a port. No session can exit or post a
    // hook before then.
    const sessions = createSessionHost({
      db,
      scrollbackDir: join(paths.dataDir, 'scrollback'),
      saveQuietMs: options.saveQuietMs,
      snapshotChunkLength: options.snapshotChunkLength,
      backend: createNodePtyBackend({ log }),
      shell,
      shellArgs,
      homeDir,
      killGraceMs: options.killGraceMs,
      board: { socketPath: paths.socket, cliDir: dirname(cliPath) },
      broadcast,
      log,
      onCwd: (sessionId) => shells.onPaneChanged(sessionId),
      onShellState: (sessionId) => {
        shells.onPaneChanged(sessionId);
        agents.onShellChanged(sessionId);
      },
      harnessPath: (harness) => harnessPaths.path(harness),
      shellIntegrationDir: join(paths.dataDir, 'shell-integration'),
      onStart: (sessionId) => agents.onStart(sessionId),
      onOutput: (sessionId) => agents.onOutput(sessionId),
      onExit: (session) => {
        agents.onExit(session);
        intakeLimits.turnGone(session.id);
        usage.forget(session.id);
        const keepsWork = session.stoppedByRestart || (agents.get(session.id)?.hibernated ?? null) !== null;
        // After the agent reads as ended, so what it is told of a plan it left waits for it to be resumed. One coming
        // back keeps a plan it left waiting for the user.
        asks.end(session.id, keepsWork);
        // The user can't answer the ask of an orchestrator that isn't live: it ends, and it is told so for its resume.
        removeAsks.ended(session.id);
        reviews.onExit(session.id, keepsWork);
        // The jobs it took go back on their queues, unless it is coming back.
        void late.queueHost?.sessionEnded(session.id, keepsWork).catch((error: unknown) => log(`could not put back the jobs ${session.id} held: ${(error as Error).message}`));
        shells.onSessionExit(session);
        late.simulatorTiles?.sessionEnded(session.id);
      },
    });

    // Late-bound: made once the daemon's methods are, and told of sessions ending from then on.
    const late: {
      /** Whether a board is hidden by a delete that can still be undone. */
      boardHidden?: (boardId: string) => boolean;
      /** The deleted agents and shells that can still be put back. */
      holds?: DeleteHolds;
      queueHost?: QueueHost;
      crewCards?: CrewCards;
      /** The simulator tiles, told of each shell command an agent ran. */
      simulatorTiles?: SimulatorTiles;
      /** The crews, told of files an agent's harness says it edited. */
      crewEdits?: (sessionId: string, files: string[]) => void;
      /** Whether a running crew moves the agent on itself. */
      drivenByCrew?: (sessionId: string) => boolean;
      /** The crew flags, told of the agents an orchestrator's wait answered with. */
      heardFinished?: (by: string, agents: readonly Agent[]) => void;
      /** The crew flags, told of a message an agent is sending: called again as it reaches its receiver. */
      answering?: (by: string, to: string) => (waitingAs?: string) => void;
      /** The event subscriptions, told that what held some of their events may be over. */
      eventsHeldOver?: () => void;
      /** The event subscriptions, told of a review as it is kept. */
      reviewLanded?: (review: LandedReview) => void;
      /** The items `connection` may read, as `item.list` lists them (ADR-0010). */
      visibleItems?: (list: BoardItem[], connection: BoardConnection) => BoardItem[];
      /** An intake flow's webhook sources, which answer the hook listener's `/in/` requests. */
      intakeWebhook?: (address: string, request: IncomingMessage, response: ServerResponse) => void;
      /** The daemon's methods. */
      handlers?: RpcHandlers<DaemonMethods, SessionSubscriber & BoardConnection>;
    } = {};
    /** The daemon's own calls, refused until its methods are made. */
    const call: DaemonCall = async (method, params) => {
      if (late.handlers === undefined) throw new Error('the daemon is still starting');
      return late.handlers[method](params as never, DAEMON_ITSELF) as never;
    };
    // Late-bound: the agent host is made after, with the shells' `deleteOwned`.
    const shells = createShellHost({ db, sessions, homeDir, shell, agentDeleting: (agentId) => agents.isDeleting(agentId), broadcast, log });
    const isAgentSession = db.prepare('SELECT 1 FROM agents WHERE session_id = ?1 OR harness_session_id = ?1 UNION SELECT 1 FROM agent_conversations WHERE harness_session_id = ?1');
    const externalSessions = createExternalSessionHost({
      db,
      groupsDir,
      isAgentSession: (id) => isAgentSession.get(id) !== undefined,
      broadcast,
      log,
    });
    const externalToken = newToken();
    ingress = await startHookIngress({
      sessionForToken: (hash) => (sessionForToken.get(hash) as { id: string } | undefined)?.id,
      onHook: (sessionId, event, payload, signal) => {
        broadcast({ type: 'hook', sessionId, event, payload });
        usage.heard(sessionId, event);
        // The turn has ended: the agent may just have opened a pull request.
        if (payload.hook_event_name === 'Stop') void pullRequests.refresh(sessionId);
        // A huddle's agent pushed, or opened a pull request: its watches look at once, not at their next check.
        const command = payload.hook_event_name === 'PostToolUse' ? hookCommand(payload) : undefined;
        const chatId = command !== undefined && pushesWork(command) ? huddleWatches.chatOf(sessionId) : undefined;
        if (chatId !== undefined) void pullRequests.refresh(sessionId).then(() => huddleWatches.checkNow(chatId));
        // A push to a branch whose last review asked for changes starts its next round.
        if (command !== undefined && pushesWork(command)) void pullRequests.refresh(sessionId).then(() => keptReviews.pushed(sessionId));
        // A file a crew member edited, which a crew sharing its worktree checks is in that member's own paths.
        if (payload.hook_event_name === 'PostToolUse') {
          const edited = editedFiles(payload);
          if (edited.length > 0) late.crewEdits?.(sessionId, edited);
        }
        // A command that failed counts too: a launch chained to a test that failed still launched.
        const tried = payload.hook_event_name === 'PostToolUseFailure' ? hookCommand(payload) : command;
        const callId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : undefined;
        const subagent = typeof payload.agent_id === 'string' ? payload.agent_id : undefined;
        if (TURN_BOUNDARIES.has(payload.hook_event_name as string)) late.simulatorTiles?.turnEnded(sessionId, subagent);
        if (tried !== undefined) late.simulatorTiles?.ran({ sessionId, command: tried, callId, subagent }, leftInBackground(payload));
        const next = payload.hook_event_name === 'PreToolUse' ? hookCommand(payload) : undefined;
        const listed = next === undefined ? undefined : late.simulatorTiles?.starting({ sessionId, command: next, callId, subagent });
        const reply = agents.onHook(sessionId, payload, signal);
        // A command that makes a simulator waits until the ones there before it are known.
        if (listed !== undefined) return listed.then(() => reply);
        // A huddle's chat at its prompt again is told the watch news it was too busy for.
        if (payload.hook_event_name === 'Stop') void Promise.resolve(reply).then(() => huddleWatches.turnEnded(sessionId));
        return reply;
      },
      // `usage` is created below, before any agent's status line can post.
      onStatusLine: (sessionId, payload) => usage.record(sessionId, payload),
      externalTokenSha256: hashToken(externalToken),
      onExternalHook: (harness, payload) => {
        externalSessions.onHook(harness, payload).catch((error: Error) => log(`external hook failed: ${error.message}`));
      },
      // The board MCP over HTTP (ADR-0010): each call connects to this daemon's own socket as the token's session,
      // exactly as `agent-board mcp` would, so the board-caller guard and its scope hold unchanged.
      mcpCallerFor: (token) => {
        const sessionId = sessions.sessionForBoardToken(token);
        if (sessionId === undefined) return undefined;
        const env = { [BOARD_SOCKET_ENV]: paths.socket, [BOARD_TOKEN_ENV]: token };
        const cwd = () => sessions.list().find((session) => session.id === sessionId)?.cwd ?? homeDir;
        // This process reads the file a draft names, or a plan's, so only from the agent's own folders: not all the user can read.
        const fileFolders = () => {
          const agent = agents.get(sessionId);
          return [...new Set([agent?.worktree, agent?.repoRoot, tmpdir()])].filter((folder) => folder !== undefined && folder !== '') as string[];
        };
        return { sessionId, handlers: boardMcpHandlers({ openSession: () => openBoardSession(env), cwd, fileFolders }) };
      },
      onIntake: (address, request, response) => {
        if (late.intakeWebhook === undefined) return replyHttp(response, 503, 'the daemon is still starting');
        late.intakeWebhook(address, request, response);
      },
    });
    const hookPort = ingress.port;
    const gh = options.gh ?? (overrides.gh || 'gh');
    const externalHookFile = options.externalHookFile ?? overrides.externalHookFile ?? defaultExternalHookFile(hookShimPath);
    // Checked again before each Codex spawn, which fails if it can't be written; other agents don't need it.
    const ensureHookShim = () => {
      if (options.hookForwarder) writeHookShim(hookShimPath, options.hookForwarder, externalHookFile);
    };
    try {
      writeExternalHookFile(externalHookFile, { url: `http://127.0.0.1:${hookPort}/external`, token: externalToken });
    } catch (error) {
      log(`could not write ${externalHookFile}; external sessions won't be reported: ${(error as Error).message}`);
    }
    try {
      ensureHookShim();
    } catch (error) {
      log(`could not write the Codex hook launcher ${hookShimPath}: ${(error as Error).message}`);
    }
    const trackers = createTrackerHost({
      db,
      credentials,
      providers: options.trackers ?? defaultTrackers(gh, overrides.linearApiUrl),
    });
    /** The tracker of the zone of the agent's own repo, wherever its tile sits. */
    const repoZoneTracker = (sessionId: string) => {
      const zoneId = agents.repoZoneId(sessionId);
      return zoneId === undefined ? null : trackers.zoneTracker(zoneId);
    };
    /** Hears pull requests read, for the crew events: set once the orchestrators are made, below. */
    const crew: { hearsPullRequests?: OrchestratorHost['onPullRequestsRead'] } = {};
    const merges: { hear?: (sessionId: string, read: HeldPullRequests) => void; roundRead?: () => void } = {};
    // `agents` is created just below; the watcher's first round runs from a timer, once it exists.
    const pullRequests = watchPullRequests({
      // Not agents whose worktree is gone (cleaned up, or removed by hand): gh can't be asked there. Nor one resumed outside git, or
      // on a detached HEAD, with no branch to have pull requests.
      agents: () =>
        agents
          .list()
          .filter((agent) => agent.branch !== '' && agent.cleanedUp === undefined && existsSync(agent.worktree))
          .map((agent) => ({
            sessionId: agent.sessionId,
            branch: agent.branch,
            worktree: agent.worktree,
            repo: githubRepo(repoZoneTracker(agent.sessionId)),
            ended: agent.endedAt !== null,
            recorded: agent.records.flatMap((record) => {
              const ref = record.kind === 'pr' && record.deletedAt === null ? pullRequestOfUrl(record.url) : undefined;
              return ref === undefined ? [] : [{ ...ref, recordedAt: record.recordedAt }];
            }),
          })),
      pullRequests: createPullRequestLookup({ gh, log }),
      intervalMs:
        options.pullRequestPollMs ??
        (overrides.pullRequestPollMs ?? DEFAULT_PULL_REQUEST_POLL_MS),
      onChange: (sessionId) => {
        agents.announce(sessionId);
        flowEdges.recheck(sessionId);
        // A huddle's next pull request, opened any way (the board's own open-pr, the web), or its last one reopened.
        huddleWatches.pullRequestsChanged(sessionId);
      },
      // Its rounds start once the orchestrators' crew events hear its reads (below): a first read must reach them.
      startLater: true,
      onRead: (sessionId, own, first, trusted) => {
        crew.hearsPullRequests?.(sessionId, own, first);
        merges.hear?.(sessionId, { own, trusted });
        void keptReviews.pullRequestsRead(sessionId);
      },
      onRound: () => merges.roundRead?.(),
      log,
    });
    // A clock's and a queue's new agents, one at a time in a zone.
    // One placement at a time in each zone, a new agent's and a clock's alike, so neither lands on the other.
    const placementTurn = placementTurns();
    const placeNewAgent = newAgentPlacer(call, placementTurn);
    const clockTemplates = createClockTemplateHost({ db, clock, broadcast });
    const rowCards = createRowCards({ call, on: () => settings.get().foldRowCards, log });
    /** Closes an agent as `agent.delete` without force does: its or its helpers' unsaved work refuses it before any goes. */
    const closeUnlessUnsaved = (sessionId: string, why: string) => closer.closeAgent(sessionId, { why, unsaved: 'refuse' }).then(() => {});
    // `agents` and `handlers` are made below; a clock first fires from a timer, once they exist.
    const clocks = createClockHost({
      db,
      // In the agent's zone's top row; beside its tile when it is loose, or a rule lays its zone out.
      placeBeside: (sessionId, size, sides, gap) => topRowSpotFor(call, sessionId, size, () => spotBesideAgent(call, sessionId, size, sides, gap)),
      starting: rowCards.starting,
      placeIn: async (zoneId, size) => (await topRowSpotIn(call, zoneId, size)) ?? freeSpotIn(call, zoneId, size),
      placementTurn,
      clock,
      agents: {
        get: (sessionId) => agents.get(sessionId),
        list: () => agents.list(),
        runScheduled: (...args) => agents.runScheduled(...args),
        isWaking: (sessionId) => agents.isWaking(sessionId),
        keepsRun: (sessionId, clockId) => agents.keepsRun(sessionId, clockId),
        spawn: (...args) => agents.spawn(...args),
        finalMessage: (sessionId) => agents.finalMessage(sessionId),
        stop: (...args) => agents.stop(...args),
        deliver: (...args) => agents.deliver(...args),
        announce: (sessionId) => agents.announce(sessionId),
        flag: (...args) => agents.flag(...args),
        clearFlag: (sessionId) => agents.clearFlag(sessionId),
        pause: (...args) => agents.pause(...args),
      },
      call,
      placeAgent: (zoneId, start) => placeNewAgent(zoneId, start),
      close: closeUnlessUnsaved,
      broadcast,
      log,
      templates: clockTemplates,
      // `todos` is made below, before a clock's day can come.
      remind: (sessionId, text) => todos.remindFor(sessionId, [text]),
    });
    const schedules = clocks.schedules;
    // Gates and scripts an edge's conditions run, all stopped when the daemon shuts down.
    const conditionShell = createShellRunner();
    // Keeping only paths from now on drops the copies held now.
    const settings = createSettings(db, (now, was) => {
      if (now.heldPayloads === 'path' && was.heldPayloads !== 'path') flowEdges.dropCopies();
      if (now.searchChats !== was.searchChats) chatSearch.setEnabled(now.searchChats);
      if (now.cleanUpWorktrees && !was.cleanUpWorktrees) void worktreeCleaner.sweep();
      if (now.foldRowCards && !was.foldRowCards) void rowCards.foldOpen();
      broadcast({ type: 'settings.updated', settings: now });
      usagePacing.changed();
      notices.settingsChanged(now, was);
    }, options.agentEnv ?? process.env);
    // Where `claude` and `codex` are, as absolute paths: what agents launch and onboarding checks. Looked for now, in the
    // background: a start or a Restart waits for it only if it is still running (and finds nothing yet).
    const harnessEnv = options.agentEnv ?? process.env;
    const harnessModels = createHarnessModels(harnessEnv);
    const codexSkills = createCodexSkills();
    const harnessPaths = createHarnessPaths({
      shell,
      shellArgs,
      env: harnessEnv,
      homeDir,
      knownDirs: options.harnessDirs ?? overrides.harnessDirs,
      override: (harness) => settings.get()[`${harness}Path`],
    });
    for (const harness of ['claude', 'codex'] as const) void harnessPaths.refresh(harness);
    const isTrusted = (sessionId: string, pr: { url: string }) => pullRequests.trusted(sessionId).some(({ url }) => url === pr.url);
    // `agents` is created just below; nothing hands off before it exists.
    const flowEdges = createFlowEdgeHost({
      db,
      deliver: (from, to, name, text) => agents.deliver(from, to, name, text),
      finalMessage: (sessionId) => agents.finalMessage(sessionId),
      agent: (sessionId) => agents.get(sessionId),
      conditions: createConditionChecker({
        // Never a stranger's: a fork's branch may have the same name, and its checks say nothing of the agent's work.
        pullRequests: (sessionId) => pullRequests.get(sessionId).filter((pr) => isTrusted(sessionId, pr)),
        strangersPullRequest: (sessionId) => pullRequests.get(sessionId).find((pr) => !isTrusted(sessionId, pr)),
        async issueLabels(sessionId) {
          const issue = agents.get(sessionId)?.issue;
          if (issue === null || issue === undefined) return 'it has no linked issue';
          return (await trackers.issueLabels(issue)) ?? `there is no ${issue.id} any more`;
        },
        plan: commandPlan,
        run: (command, cwd, timeoutMs) => conditionShell.run(command, cwd, timeoutMs),
        headCommit: async (cwd) => {
          // A group's own folder is outside git: nothing to ask it.
          if (inGroupFolder(groupsDir, cwd)) return undefined;
          const head = await runGit(cwd, ['rev-parse', 'HEAD']);
          return head.ok ? head.stdout : undefined;
        },
        now: () => new Date(),
      }),
      heldPayloads: () => settings.get().heldPayloads,
      recheckMs: options.flowRecheckMs ?? (overrides.flowRecheckMs ?? DEFAULT_FLOW_RECHECK_MS),
      broadcast,
      log,
    });
    // Schedules fire on local time, which follows the system's.
    const stopFollowingTimeZone = followSystemTimeZone({ log });
    const roleTemplates = createRoleTemplates(db);
    const prefabs = createPrefabLibrary(db);
    const prefabDrafts = createPrefabDrafts(db);
    // Intake flows (ADR-0029): rules, the built-in functions and quick agents (one read-only Claude call an item)
    // decide; limit steps let only so many items through at a time, an hour or a day; a huddle or queue outcome starts
    // work through the daemon's own calls, held by the crews' usage hold.
    const intakeStore = createIntakeStore(db, clock, (boardId) => late.boardHidden?.(boardId) ?? false);
    // Shared with the dry runs of a test-fire and a proposed change's replay, which decide as the flow would.
    const intakeDeciders = createIntakeDeciders({
      history: intakeStore,
      now: () => clock.now(),
      quickAgent: {
        claudePath: async () => harnessPaths.path('claude') ?? (await harnessPaths.refresh('claude')),
        env: () => harnessPaths.launchEnv(harnessEnv),
        notFound: () => harnessPaths.notFound('claude'),
      },
    });
    const intakeDrafts = createIntakeDrafts(db);
    // Runs an item through a flow with nothing done, for a test-fire or a change's replay.
    const intakeDry = createIntakeDryRunner(intakeDeciders, clock);
    // A flow board's flows live: lines' counts, where items are, stuck steps; once read, only their changes are told.
    const intakeLive = createIntakeLive({
      store: intakeStore,
      clock,
      broadcast: (event) => broadcast(event),
      failingSources: (flowId, atLeast) => intakePolls.failing(flowId, atLeast),
      log,
    });
    listeners.push((event) => intakeLive.event(event));
    // Past a usage level the user set, queues, flows and review rounds start no new work until the window resets.
    const usagePacing = createUsagePacing({ levels: () => settings.get().usagePacing, reading: () => usage.reading(), clock });
    listeners.push((event) => event.type === 'usage.updated' && usagePacing.changed());
    const intake = createIntakeEngine({
      store: intakeStore,
      clock,
      deciders: intakeDeciders,
      outcomes: createIntakeOutcomes({
        call,
        store: intakeStore,
        now: () => clock.now(),
        usage: () => {
          const used = weeklyUsed();
          return used === null ? null : { used, hold: settings.get().crewUsageHold };
        },
      }),
      broadcast: (event) => broadcast(event),
      moved: (flowId) => intakeLive.moved(flowId),
      log,
      heldForUsage: ({ id, version, boardId, graph }) => usagePacing.holds({ boardId, harnesses: flowHarnesses(graph, prefabs.list()), key: `flow ${id} ${version}`, again: () => intake.wake(id) }),
    });
    // A limit's slots free as the agents and jobs its items went to finish, close or end a turn: its next item goes on.
    const intakeLimits = createIntakeLimitEvents({ store: intakeStore, wake: (flowId) => intake.wake(flowId), log });
    listeners.push((event) => intakeLimits.event(event));
    // A flow's webhook sources: each an address on the hook listener, its secret in the keychain.
    const intakeWebhooks = createIntakeWebhooks({
      db,
      store: intakeStore,
      credentials,
      clock,
      port: () => hookPort,
      put: intake.put,
      dry: intakeDry,
      log,
    });
    // A pull request is read once a minute however many watches read it: a flow's sources and a huddle's watches alike.
    const pullRequestFacts = createPullRequestFacts({
      clock,
      read: (ref) => pullRequestWatchFacts(ref, { gh }),
      login: () => ghLogin({ gh }),
      // A daemon told to look more often than each minute must see what is new when it does.
      maxAgeMs: options.pullRequestPollMs,
    });
    // A flow's clock sources: each puts an item in at its times, one missed while the daemon was stopped at the next start.
    const intakeClockSources = createIntakeClockSources({ db, store: intakeStore, clock, put: intake.put, log });
    listeners.push((event) => intakeClockSources.onEvent(event));
    // A flow's GitHub, Linear and pull request sources: each asks for what's new every minute, from a cursor kept in the database.
    const intakePolls = createIntakePolls({
      db,
      store: intakeStore,
      credentials,
      clock,
      put: intake.put,
      github: { gh },
      linear: { apiUrl: overrides.linearApiUrl },
      pullRequests: {
        pullRequests: () =>
          boardPullRequests(
            agents.list().map((agent) => ({
              sessionId: agent.sessionId,
              name: agent.name,
              huddle: agent.huddleChat ? agent.sessionId : agent.huddle,
              ended: agent.endedAt !== null,
            })),
            {
              own: pullRequests.get,
              pushed: pullRequests.pushed,
              recorded: pullRequests.recorded,
              flowItem: (sessionId) => agentFlowItem(intakeStore, sessionId),
            },
          ),
        facts: pullRequestFacts.get,
        viewer: pullRequestFacts.viewer,
      },
      log,
    });
    late.intakeWebhook = (address, request, response) => {
      intakeWebhooks.serve(address, request, response).catch((error: unknown) => {
        log(`an intake webhook request failed: ${(error as Error).message}`);
        replyHttp(response, 500, 'the request could not be taken');
      });
    };
    // An agent's questions and plans: it is `waiting` while one waits on the user.
    const asks = createAskHost({
      db,
      changed: (sessionId, began) => agents.waitChanged(sessionId, began),
      touched: (sessionId) => agents.waitChanged(sessionId, false),
      worktree: (sessionId) => agents.get(sessionId)?.worktree,
      // A plan reaches the user through the inbox: its card goes on the board only as Settings allows.
      addCard: (sessionId) => addPlanCard(sessionId),
      placesCards: () => settings.get().placeDocTiles,
      wrote: (sessionId, path) => documents.userWrote(sessionId, path),
      // The decision on a plan left with the command line is typed at the agent's prompt as a document's edit is.
      told: (sessionId, text, typed) => documents.tell(sessionId, text, typed),
      // Put on the board, or ended half-answered: an ask becomes a steps card, which its Send answers while it waits.
      toCard: (sessionId, ask, ended) => steps.fromAsk(sessionId, ask, ended),
      cardEnded: (cardId, ended) => {
        steps.askEnded(cardId, ended).catch((error: unknown) => log(`could not mark card ${cardId} as no longer waited on: ${(error as Error).message}`));
      },
      log,
    });
    // The tiles orchestrators ask the user to remove: the orchestrator is `waiting` while a call waits on one.
    // An answer no call waits on is typed at its prompt, as a left plan's decision is.
    const removeAsks = createRemoveAskStore({
      changed: (sessionId, began) => agents.waitChanged(sessionId, began),
      told: (sessionId, text) => documents.tell(sessionId, text),
    });
    // The documents agents show the user: a file each, read live, the user's edits told to the agent at its prompt.
    const documents = createDocumentHost({
      db,
      changed: (sessionId) => agents.announce(sessionId),
      agent: (sessionId) => agents.get(sessionId),
      tell: (sessionId, text) => agents.tell(sessionId, text, 'A message from the board', true),
      addCard: (document) => addDocumentCard(document),
      placesCards: () => settings.get().placeDocTiles,
      keptDir: join(options.dataDir, 'documents'),
      log,
    });
    const agents = createAgentHost({
      db,
      wakeHeld: (sessionId, key) => clocks.wakeHeld(sessionId, key),
      deleteHeld: (sessionId) => late.holds?.holds(sessionId) === true,
      clock,
      processes: options.processes,
      roleTemplates,
      sessions,
      worktreesDir: options.worktreesDir ?? defaultWorktreesDir(),
      reviewsDir: join(options.dataDir, 'reviews'),
      launchSettingsDir: join(options.dataDir, 'launch-settings'),
      configCheckoutsDir: join(options.dataDir, CONFIG_CHECKOUTS_DIR),
      launchSettings,
      groupsDir,
      scratchDir: options.scratchDir ?? (process.env.AGENT_BOARD_SCRATCH_DIR || join(homedir(), '.agent-board', 'scratch')),
      // The zone table is made below; agents remember folders only once they spawn.
      rememberFolder: (path) => zoneTable.rememberFolder(path),
      harnessPaths,
      hookShimPath,
      ensureHookShim,
      boardCliPath: cli === undefined ? undefined : cliPath,
      compactWindow: () => settings.get().compactWindow,
      harnessModels,
      defaultEffort: (harness, model, role) => defaultEffort(settings.get(), harnessModels(), harness, model, role),
      newAgentsOn: () => settings.get().newAgentsOn,
      boardToolsOnly: (role) => boardToolsOnly(settings.get(), role),
      clickableLinks: () => settings.get().clickableLinks,
      agentsRest: () => settings.get().agentsRest,
      stuckWatch: () => settings.get().stuckWatch,
      env: options.agentEnv ?? process.env,
      shell,
      shellArgs,
      hookUrl: () => `http://127.0.0.1:${hookPort}/hooks`,
      boardMcpUrl: () => `http://127.0.0.1:${hookPort}/mcp`,
      permissionHoldMs: options.permissionHoldMs ?? DEFAULT_PERMISSION_HOLD_MS,
      dialogTakeMs: options.dialogTakeMs,
      backgroundPollMs: options.backgroundPollMs,
      workflowPollMs: options.workflowPollMs,
      startStepTimeoutMs: options.startStepTimeoutMs,
      startLimitMs: options.startLimitMs ?? overrides.startLimitMs,
      submitConfirmMs: options.submitConfirmMs ?? overrides.submitConfirmMs,
      resumeCompactMs: options.resumeCompactMs,
      userIdleMs: options.userIdleMs,
      trackers,
      pullRequests: (sessionId) => pullRequests.get(sessionId),
      pushedPullRequests: (sessionId) => pullRequests.pushed(sessionId),
      recordedPullRequests: (sessionId) => pullRequests.recorded(sessionId),
      schedules,
      onHandoff: (sessionId) => {
        flowEdges.handOff(sessionId);
        reviews.onHandoff(sessionId);
        keptReviews.keep(sessionId);
        reviewPresses.turnEnded(sessionId);
        const finalMessage = agents.finalMessage(sessionId);
        if (finalMessage !== undefined) void selectionAsks.finished(sessionId, finalMessage);
        clocks.turnEnded(sessionId);
        late.queueHost?.turnEnded(sessionId);
        huddleChats.handedOff(sessionId);
      },
      onTurnEnded: (sessionId) => {
        intakeLimits.turnEnded(sessionId);
        boardPause.mayPause(sessionId);
        chatSearch.turnEnded(sessionId);
      },
      startedOn: (sessionId, description) => late.queueHost?.startedOn(sessionId, description),
      onPressing: (sessionId, text) => late.queueHost?.pressing(sessionId, text),
      jobGone: (sessionId, text) => late.queueHost?.jobGone(sessionId, text) ?? false,
      onFirstPromptDropped: (sessionId, text) => late.queueHost?.firstPromptDropped(sessionId, text),
      onTurnCut: (sessionId, why) => {
        late.simulatorTiles?.turnEnded(sessionId, undefined);
        intakeLimits.turnEnded(sessionId);
        clocks.turnCut(sessionId, why);
        reviewPresses.turnEnded(sessionId);
        boardPause.mayPause(sessionId);
      },
      onMessageHandedBack: (sessionId) => intakeLimits.messageHandedBack(sessionId),
      onTurnGone: (sessionId) => intakeLimits.turnGone(sessionId),
      onFlagCleared: (sessionId) => boardPause.mayPause(sessionId),
      onProcessesReadable: (sessionId) => {
        boardPause.mayPause(sessionId);
        clocks.processesReadable(sessionId);
      },
      onCommandsEnded: (sessionId) => boardPause.mayPause(sessionId),
      endTabs: (sessionId) => shells.deleteOwned(sessionId),
      beforeWorktreeRemoved: (sessionId, worktree, ownToo) => {
        documents.keepFilesIn(sessionId, worktree, ownToo);
        keptReviews.keep(sessionId);
      },
      onBranchChanged: (sessionId) => void pullRequests.refresh(sessionId),
      onCodexUsage: (taken) => usage.recordCodex(taken),
      onTurnBoundary: (sessionId) => {
        flowEdges.turnBoundary(sessionId);
        // A new turn began, or its last one ended with no `Stop`: no call of its waits on the answer now.
        asks.drop(sessionId);
        // A remove ask stays up for the user, its answer told as a message.
        removeAsks.leave(sessionId);
      },
      onRemoving: (sessionId) => {
        huddleChats.removed(sessionId);
        keptReviews.removed(sessionId);
        flowEdges.dropAgent(sessionId);
        gates.forget(sessionId);
        asks.forget(sessionId);
        removeAsks.drop(sessionId);
        removeDocumentCards(sessionId).catch((error: unknown) => log(`could not take ${sessionId}'s document and plan cards off the board: ${(error as Error).message}`));
        itemOwners.agentRemoved(sessionId).catch((error: unknown) => log(`could not take ${sessionId}'s notes off the board: ${(error as Error).message}`));
        documents.forget(sessionId);
        selectionAsks.forget(sessionId);
        clocks.agentRemoved(sessionId);
        whiteboards.onRemoving(sessionId);
      },
      asks,
      stepsWait: (sessionId) => steps.waitOf(sessionId),
      removeAsk: (sessionId) => removeAsks.pending(sessionId),
      documents,
      broadcast,
      log,
    });
    const chatIndex = createChatIndex({ path: paths.searchDatabase, log });
    // What ⌘K finds of what was said: the agents on the boards, read in the background, the latest active first.
    const chatSearch = createChatSearch({
      index: chatIndex,
      enabled: () => settings.get().searchChats,
      sessions: () => agents.list().map((agent) => ({ sessionId: agent.sessionId, activeAt: agent.stateSince })),
      files: (sessionId) => agents.conversationFiles(sessionId),
    });

    // Who builds a huddle, its chat or a builder the chat leads, switched at a hand-off.
    const huddleChats = createHuddleChatHost({ db, agents, harnessModels, log });
    // A huddle's watches read its pull request with the user's own gh login, and only read: never approve or merge.
    const huddleWatches = createHuddleWatchHost({
      db,
      clock,
      pullRequestOf: (chatId) => huddlePullRequest([chatId, ...helpersOf(agents.list(), chatId).map((helper) => helper.sessionId)]),
      read: pullRequestFacts.get,
      viewer: pullRequestFacts.viewer,
      flowWakes: (ref, at) => flowWakesFor(intakeStore.list(), ref, at, intakePolls.pullRequestCursor),
      tell: (chatId, text) => agents.runScheduled(chatId, text, undefined, 'News of its pull request'),
      changed: (chatId) => agents.announce(chatId),
      log,
    });
    /** The pull request of a huddle's agents: the newest open one of theirs, else the newest. */
    const huddlePullRequest = (sessionIds: string[]) =>
      firstPullRequest(sessionIds.flatMap((sessionId) => [...pullRequests.get(sessionId), ...pullRequests.pushed(sessionId)]));
    const firstPullRequest = (from: readonly PullRequest[]) => {
      const found = from
        .flatMap((pr) => {
          const ref = pullRequestOfUrl(pr.url);
          return ref === undefined ? [] : [{ repo: ref.repo, number: ref.number, url: pr.url, state: pr.state }];
        })
        .sort((a, b) => Number(b.state === 'open' || b.state === 'draft') - Number(a.state === 'open' || a.state === 'draft') || b.number - a.number);
      return found[0] ?? null;
    };

    // A press of a review page's button goes as the user's `send` does; what was queued before a restart is still queued.
    const reviewPresses = createReviewPresses({ reviews: agents.reviews, send: pressSender(agents) });
    reviewPresses.queuedAcrossRestart();

    const reviews = createReviewHost({
      db,
      agents,
      pullRequests: (sessionId) => pullRequests.get(sessionId),
      refreshPullRequests: (sessionId) => pullRequests.refresh(sessionId),
      async merge(sessionId, number, head) {
        const agent = agents.get(sessionId)!;
        await mergePullRequest(number, { gh, cwd: agent.worktree, repo: githubRepo(repoZoneTracker(sessionId)), headCommit: head });
        await pullRequests.refresh(sessionId);
      },
      broadcast,
      log,
    });

    const selectPausedBoard = db.prepare('SELECT 1 FROM boards WHERE id = ? AND paused_at IS NOT NULL');
    const keptReviews = createKeptReviewHost({
      db,
      agents,
      reviewsDir: join(options.dataDir, 'reviews'),
      // Never a stranger's: a push to it would start reviewers on code nobody here asked for.
      pullRequestOf: (sessionId) => firstPullRequest(pullRequests.trusted(sessionId)),
      facts: pullRequestFacts.get,
      startsRounds: (implementer, harnesses) => {
        const chat = agents.get(huddleWatches.chatOf(implementer.sessionId) ?? implementer.sessionId);
        if (!settings.get().nextReviewRounds || chat?.watch?.settings.nextRound === false || late.drivenByCrew?.(implementer.sessionId) === true) return false;
        // Held, not lost: the next read of the pull request after the board goes on, or the week's usage drops, starts it.
        // Usage pacing asks again by itself.
        if (selectPausedBoard.get(implementer.boardId) !== undefined || roundHeldForUsage()) return false;
        const { sessionId, boardId } = implementer;
        return !usagePacing.holds({ boardId, harnesses, key: `review rounds ${sessionId}`, again: () => void keptReviews.pullRequestsRead(sessionId) });
      },
      startReviewer: (implementer, sessionId, asked) =>
        call(
          'orchestrator.spawn',
          startingAs(
            {
              ...asked,
              role: 'follow-up-reviewer',
              repo: implementer.repoRoot,
              baseBranch: implementer.branch,
              baseAgent: implementer.sessionId,
              ...(implementer.zoneId === null ? {} : { zoneId: implementer.zoneId }),
            },
            sessionId,
          ),
        ),
      landed: (review) => late.reviewLanded?.(review),
      log,
    });

    const images = createImageStore(paths.dataDir, { graceMs: options.imageSweepGraceMs });
    const linkFixture = overrides.linkFetchHtml;
    // Pages a user pasted are not trusted: by default they are fetched without reaching this machine or its network.
    const linkFetch = options.linkFetch ?? (linkFixture ? fixtureFetch(linkFixture) : createSafeFetch());
    const sweeper = createImageSweeper(db, images, log);
    const linkCards = createLinkCards({ fetch: linkFetch, images, trackers, log });
    const startedAt = new Date().toISOString();
    const schemaVersion = readSchemaVersion(db);
    const leavingZone = itemsLeavingZone(db, broadcast);
    // Sources is created just below; no clone runs before then.
    const reposDir = options.reposDir ?? (process.env.AGENT_BOARD_REPOS_DIR || join(homedir(), '.agent-board', 'repos'));
    const zoneTable = createZoneTable(db, broadcast, (id) => sources.progress(id), reposDir, groupsDir, () => settings.get().arrangeSpacing);
    const accounts = createAccounts(db, broadcast);
    const usage = createUsageHost({
      db,
      broadcast,
    });
    /** The week's usage in percent, or null when none counts: the crews' hold, intake's and the review rounds' read the same. */
    const weeklyUsed = () => countedWeek(usage.reading(), clock.now());
    /** Whether the week's usage holds review rounds, as it does crews, with or without a usage level set (`usagePacing`). */
    const roundHeldForUsage = () => (weeklyUsed() ?? 0) >= settings.get().crewUsageHold;
    const sources: ZoneSources = createZoneSources({
      db,
      zones: zoneTable,
      trackers,
      reposDir,
      copyRoots: options.copyRoots ?? ['code', 'src', 'Developer', 'projects', 'GitHub'].map((folder) => join(homedir(), folder)),
      clone: (repo, dir, clone) => cloneRepo(repo, dir, { ...clone, gh }),
      removeZone: async (id, cloneFailed) => {
        await leavingZone(id, () => zoneTable.remove(id, cloneFailed === undefined ? {} : { cloneFailed }));
        // Sessions that were in it by their folder may be in no zone now.
        externalSessions.placeUnsorted();
      },
      log,
    });
    await sources.reconcile();
    // Ask Claude about a selection: its answer is made through the daemon's own methods, as the board's are.
    const selectionAsks = createSelectionAsks({
      db,
      dir: join(paths.dataDir, 'selection-asks'),
      images,
      spawn: (params, place) => agents.spawn(params, undefined, place, { template: null, usersStart: true }),
      agent: (sessionId) => agents.get(sessionId),
      finalMessage: (sessionId) => agents.finalMessage(sessionId),
      zoneRepo: (zoneId) => {
        const zone = zoneTable.list().find((each) => each.id === zoneId);
        return zone?.repoRoot ?? zone?.defaultRepo ?? null;
      },
      call,
      freeOverlaps: (tiles) => freeOverlaps(call, broadcast, tiles),
      log,
    });
    // The Captain (ADR-0019): started only from the app, in a folder of its own.
    const boardMaster = createBoardMaster({
      dir: join(paths.dataDir, 'master'),
      spawn: (params, place) => agents.spawn(params, undefined, place, { template: null, usersStart: true }),
      agents: () => agents.list(),
      zones: () => zoneTable.list(),
    });
    const gates = createGateHost({
      db,
      dir: join(paths.dataDir, 'gates'),
      agent: (sessionId) => agents.get(sessionId),
      // The zone of its own repo, wherever its tile sits; else the zone its tile is in.
      command: (sessionId) => {
        const zoneId = agents.repoZoneId(sessionId) ?? agents.get(sessionId)?.zoneId ?? undefined;
        const zone = zoneId === undefined ? undefined : zoneTable.find(zoneId);
        return { command: zone?.gateCommand ?? null, zone: zone?.name };
      },
      // As the composer's Send would: never into a permission prompt, where it would answer it, nor an ended agent.
      paste: (sessionId, text) => {
        const agent = agents.get(sessionId);
        if (agent === undefined || agent.endedAt !== null) throw new Error(`${agent?.name ?? 'the agent'} has ended`);
        if (agent.state === 'needs-permission') throw new Error(`${agent.name} is waiting on a permission prompt: answer it first`);
        // It would run on from what sits unsent there.
        if (agent.unsent !== null) throw new Error(`${agent.name} has a message typed at its prompt that was never sent: send or clear it first`);
        sessions.write(sessionId, text);
        agents.onInput(sessionId, text);
      },
      env: options.agentEnv ?? process.env,
      broadcast,
      log,
    });
    const zones = zoneHandlers<unknown>(db, zoneTable, trackers, accounts, (zoneId) =>
      agents.dismissStartsIn(zoneId),
    );
    const worktreeCleaner = createWorktreeCleaner({
      agents,
      sessions,
      facts: pullRequestFacts,
      zoneFolders: () => zoneTable.list().flatMap((zone) => zone.repoRoot ?? []),
      worktreesDir: options.worktreesDir ?? defaultWorktreesDir(),
      keptDir: join(options.dataDir, 'cleaned-worktrees'),
      enabled: () => settings.get().cleanUpWorktrees,
      clock,
      intervalMs: options.worktreeCleanupMs ?? DEFAULT_WORKTREE_CLEANUP_MS,
      log,
    });
    const shellRuns = (shellId: string) => {
      const shell = shells.list().find((each) => each.id === shellId);
      return shell !== undefined && paneIds(shell.layout).some((id) => id !== shell.owner?.id && !shell.endedPanes.includes(id));
    };
    const holds = createDeleteHolds({
      clock,
      tellClients,
      announceAgent: (sessionId) => agents.announce(sessionId),
      announceShell: (shellId) => shells.announce(shellId),
      agentRuns: (sessionId) => agents.get(sessionId)?.endedAt === null,
      shellRuns,
      log,
    });
    late.holds = holds;
    // Every close and delete: a huddle's chat after its helpers, every agent after its reviewers, unsaved work judged one way.
    const closer = createAgentCloser({ agents, reviews, takes: holds.takes, log });
    const tabsOf = (kind: ShellOwner['kind'], id: string) => shells.list().filter((shell) => shell.owner?.kind === kind && shell.owner.id === id);
    /** The agents as other agents see them: one held behind an Undo is not on the board. */
    const agentsShown: typeof agents = {
      ...agents,
      get: (sessionId) => (holds.holds(sessionId) ? undefined : agents.get(sessionId)),
      list: () => agents.list().filter((agent) => !holds.holds(agent.sessionId)),
    };
    const heldOn = <Tile extends { boardId: string }>(tiles: Tile[], boardId: string, idOf: (tile: Tile) => string) =>
      tiles.filter((tile) => tile.boardId === boardId && holds.holds(idOf(tile))).length;
    const shellsShown = () => shells.list().filter((shell) => !holds.holds(shell.id));
    const orchestrators = createOrchestratorHost({
      db,
      sessions,
      agents: agentsShown,
      huddleWatches,
      huddleChats,
      shells: { ...shells, list: shellsShown },
      zones: () => zoneTable.list(),
      flowEdges,
      // As `agent.delete` without force; its reviewers' unsaved work refuses it too when `forceReviewers` is false.
      deleteAgent: (sessionId, why, forceReviewers, recheck) =>
        closer.closeAgent(sessionId, { why, unsaved: 'refuse', checkReviewers: forceReviewers === false, ...(recheck === undefined ? {} : { recheck }) }).then(() => {}),
      // Unsaved work in its own worktree keeps the worktree and branch, and the close says so.
      closeAgent: (sessionId, why) => closer.closeAgent(sessionId, { why, ends: true, unsaved: 'keep' }),
      // What a remove that asks no one checks: the one rule for unsaved work, and a review not in yet.
      unsavedWork: (agent) => closer.unsaved(agent),
      inReview: (sessionId) => reviews.inReview(sessionId),
      securityReviewHeld: createSecurityReviewCheck({
        // The zone may track its issues elsewhere, and a fork's checkout has two: every one it may be is asked.
        reposOf: async (agent) => {
          const tracked = githubRepo(repoZoneTracker(agent.sessionId));
          return [...(tracked === undefined ? [] : [tracked]), ...(await remoteReposOf(agent.worktree))];
        },
        view: (ref) => viewPullRequest(ref, { gh }),
      }),
      removeAsks,
      broadcast,
      log,
      ...(options.replyWindowMs === undefined ? {} : { replyWindowMs: options.replyWindowMs }),
      // The crews are made after: only read once the daemon serves calls.
      crewReview: (sessionId) => crews.reviewOf(sessionId),
      heardFinished: (by, heard) => late.heardFinished?.(by, heard),
      answering: (by, to) => late.answering?.(by, to) ?? (() => {}),
    });
    listeners.push((event) => orchestrators.onEvent(event));
    listeners.push((event) => clocks.onEvent(event));
    // A reasoning effort set mid-turn is typed at the agent's prompt once that turn ends.
    listeners.push((event) => event.type === 'agent.updated' && event.agent.effortPending === 'after-turn' && agents.applyEffort(event.agent.sessionId));
    const leftToClocks = clocks.resumeRuns();
    // A crew started from a prefab: the board starts its reviewers at each hand-off and hands their reviews back.
    const crews = createCrewLoop(db, {
      agent: (sessionId) => agents.get(sessionId),
      spawn: ({ effort: wanted, ...params }, spawnedBy, used, place) => {
        // The prefab's effort, as the member's model takes it now: Codex's models can change while the crew runs.
        const effort = effortOn(harnessModels(), params.harness ?? 'claude', params.model ?? null, wanted ?? null);
        return agents.spawn(effort === null ? params : { ...params, effort }, spawnedBy, place, used);
      },
      deliver: (from, to, name, text) => agents.deliver(from, to, name, text),
      flag: (sessionId, reason) => void agents.flag(sessionId, reason, null),
      clearFlag: (sessionId) => void agents.clearFlag(sessionId),
      // Unsaved work keeps the agent (ended), and the crew says so, naming it itself.
      close: (sessionId, why) =>
        closer.closeAgent(sessionId, { why, ends: true, unsaved: 'refuse' }).then(
          () => {},
          (error: unknown) => {
            throw error instanceof UnsavedWorkError && error.sessionId === sessionId ? new Error(error.reason) : error;
          },
        ),
      tell: (sessionId, text) => agents.tell(sessionId, text),
      news: (sessionId, kind, detail, gate) => orchestrators.crewNews(sessionId, kind, detail, gate),
      branches: gitCrewBranches(options.worktreesDir ?? defaultWorktreesDir()),
      shared: gitSharedWorktree,
      // The crew branch's draft pull request, recorded on its builder, whose tile shows it and whose crew sees it merge.
      openPullRequest: async (crewBranch, builder, title, body) => {
        const url = await openCrewPullRequest(crewBranch, { gh, repo: githubRepo(repoZoneTracker(builder)), title, body });
        const record = pullRequestRecord(url, title);
        if (record !== undefined) {
          agents.records.put(builder, record);
          agents.announce(builder);
        }
        return url;
      },
      dir: join(paths.dataDir, 'crews'),
      clock,
      changed: (crewId) => late.crewCards?.changed(crewId),
      // Made after the crews: the queue host starts agents the crews hear of.
      queues: {
        crewJob: (itemId, sessionId) => late.queueHost?.crewJob(itemId, sessionId) ?? Promise.resolve(undefined),
        holds: (itemId, sessionId) => late.queueHost?.holds(itemId, sessionId) ?? false,
        jobOf: (job, sessionId) => late.queueHost?.jobOf(job, sessionId) ?? 'gone',
        messageDropped: (job, sessionId) => late.queueHost?.messageDropped(job, sessionId),
      },
      usage: weeklyUsed,
      usageHold: () => settings.get().crewUsageHold,
      tickets: {
        issue: async (zoneId, issueId, builder) => {
          // The crew's ticket is the issue its builder was started from: read where that start found it, whatever the
          // zone's own tracker, and however it was typed (`#34` is stored as `acme/app#34`). A builder started on it
          // as typed, with no tracker that could read it, has none: then the zone's tracker is tried.
          const read = agents.get(builder)?.issue;
          if (read != null) return trackers.issueById(read);
          if (zoneId === null) throw new Error('the crew is in no zone, so no tracker reads its ticket');
          return (await trackers.issue(zoneId, issueId)).issue;
        },
        comments: (issue) => trackers.comments(issue),
      },
      log,
    });
    listeners.push((event) => event.type === 'agent.updated' && crews.observe(event.agent));
    // A queue's jobs, and the weekly usage, decide when a crew fed from outside starts its next work.
    listeners.push((event) => event.type === 'item.updated' && event.item.kind === 'queue' && crews.fed(event.item.id));
    listeners.push((event) => event.type === 'usage.updated' && crews.fed());
    listeners.push((event) => (event.type === 'agent.updated' || event.type === 'agent.removed') && usage.agentsChanged());
    late.crewEdits = (sessionId, files) => crews.edited(sessionId, files);
    late.drivenByCrew = (sessionId) => crews.drives(sessionId);
    crews.resume();
    const deliveryOf = (key: string, sessionId: string) => {
      const state = agents.deliveryOf(key, sessionId);
      return state === 'elsewhere' ? undefined : state;
    };
    // The board events agents subscribed to, each told through the subscriber's outbox.
    const eventSubscriptions = createEventSubscriptions({
      db,
      agent: (sessionId) => agents.get(sessionId),
      agents: () => agents.list(),
      post: (sessionId, text, key) => {
        agents.queueAfterTurn(sessionId, { text, what: 'Board events', wakes: true, key, typing: () => {}, settled: () => {} });
        agents.deliverAfterTurn(sessionId);
      },
      deliveryOf,
      boardPaused: (boardId) => boards.list().some((board) => board.id === boardId && board.pausedAt !== null),
      usageHeld: roundHeldForUsage,
      pullRequestsRead: (sessionId) => pullRequests.read(sessionId),
      clock,
      log,
    });
    late.eventsHeldOver = () => eventSubscriptions.retry();
    late.reviewLanded = (review) => eventSubscriptions.reviewLanded(review);
    listeners.push((event) => {
      if (event.type === 'agent.updated') eventSubscriptions.agentUpdated(event.agent);
      else if (event.type === 'agent.removed') eventSubscriptions.agentRemoved(event.sessionId);
      else if (event.type === 'gate.updated') eventSubscriptions.gateUpdated(event.run);
      // The usage hold may be over.
      else if (event.type === 'usage.updated' || event.type === 'settings.updated') eventSubscriptions.retry();
    });
    // A crew member's flag, and its finish, go to its orchestrator, typed at its prompt.
    const crewFlags = createCrewFlags({
      deliveryOf,
      events: eventSubscriptions,
      flagForUser: (sessionId) => agents.flagForUser(sessionId),
      agent: (sessionId) => agents.get(sessionId),
      crewOf: (sessionId) => agents.list().filter((agent) => flagLeadOf(agent) === sessionId),
      // Told at its prompt; one that turns busy as it is typed is kept in its outbox for after that turn.
      tell: (sessionId, text) => agents.tell(sessionId, text, 'A crew flag', true),
      drivenByCrew: (sessionId) => crews.drives(sessionId),
      // An orchestrator left at rest with its crew's news untyped: the user is asked to look, unless it flagged already.
      raise: (sessionId, reason) => {
        if (agents.get(sessionId)?.flag !== null) return;
        try {
          agents.flag(sessionId, reason, null, { forUser: true });
        } catch (error) {
          log(`could not raise ${sessionId} for its crew's untold news: ${(error as Error).message}`);
        }
      },
      seed: agents.list(),
      clock,
      log,
    });
    late.heardFinished = (by, heard) => crewFlags.heardFinished(by, heard);
    late.answering = (by, to) => crewFlags.answering(by, to);
    listeners.push((event) => {
      if (event.type === 'agent.updated') crewFlags.observe(event.agent);
      // A send from a crew member to its orchestrator already tells it of the finish it comes with (a hand-off that
      // reached it does too: `handingOff` below).
      const { entry } = event.type === 'orchestrator.activity' ? event : { entry: undefined };
      if (entry !== undefined && entry.action === 'send' && entry.outcome === 'done' && entry.targetId !== null) {
        crewFlags.sent(entry.orchestratorId, entry.targetId);
      }
    });
    crew.hearsPullRequests = (sessionId, own, first) => orchestrators.onPullRequestsRead(sessionId, own, first);
    pullRequests.start();
    huddleWatches.start();
    worktreeCleaner.start();
    // An agent started this run has its pull requests read as it starts, not at the next round: what it opens before
    // then is new, not there at its first read.
    const readAtStart = new Set<string>();
    listeners.push((event) => {
      if (event.type === 'agent.removed') readAtStart.delete(event.sessionId);
      if (event.type !== 'agent.updated' || event.agent.createdAt < startedAt) return;
      const { sessionId } = event.agent;
      if (readAtStart.has(sessionId) || pullRequests.read(sessionId)) return;
      readAtStart.add(sessionId);
      void pullRequests.refresh(sessionId);
    });
    const orchestratorHandlers = orchestrators.handlers<SessionSubscriber & BoardConnection>();
    /** How the board's own starts (a crew's, a drafter's) go through the orchestrator's methods. */
    const asOrchestrator: Pick<PrefabDraftOptions<SessionSubscriber & BoardConnection>, 'spawn' | 'send' | 'close'> = {
      spawn: async (params, connection) => orchestratorHandlers['orchestrator.spawn'](keepingPlace(params) as never, connection),
      send: async (params, connection) => orchestratorHandlers['orchestrator.send'](params as never, connection),
      close: async (params, connection) => orchestratorHandlers['orchestrator.close'](params as never, connection),
    };
    // Steps cards: answers sent, and to-dos waited on, are typed at the agent's prompt as a document's edit is.
    const steps = createStepsHost({
      sessions,
      agents,
      shells,
      call,
      place: (sessionId, size) => spotBesideAgent(call, sessionId, size),
      tell: (sessionId, text) => documents.tell(sessionId, text),
      answerAsk: (sessionId, askId, cardId, answers) => asks.sendFromCard(sessionId, askId, cardId, answers),
      // A new step waited on is news: the agent's row in Needs you is unread until its session is opened.
      waitChanged: (sessionId, began) => (began ? agents.waitChanged(sessionId, true) : agents.announce(sessionId)),
      askWaits: (sessionId, askId, cardId) => asks.waitsOnCard(sessionId, askId, cardId),
    });
    // Queues: their jobs in their own table, their scope as a steps card's.
    const queueHost = createQueueHost({
      sessions,
      agents,
      shells,
      db,
      log,
      call,
      placeAgent: (zoneId, start) => placeNewAgent(zoneId, start),
      close: closeUnlessUnsaved,
      place: (sessionId, size) => topRowSpotFor(call, sessionId, size, () => spotBesideAgent(call, sessionId, size)),
      starting: rowCards.starting,
      placementTurn,
      jobChanged: (job, removed) => intakeLimits.jobChanged(job, removed),
      heldForUsage: (work) => usagePacing.holds(work),
      feedCrews: (itemId) => crews.fed(itemId),
    });
    late.queueHost = queueHost;
    // A running crew's card: the crew loop's own record of it, as a board item.
    const crewCards = createCrewCards({
      sessions,
      agents,
      shells,
      db,
      log,
      call,
      place: (sessionId, size) => spotBesideAgent(call, sessionId, size),
      card: (crewId) => crews.card(crewId),
      crews: () => crews.list(),
    });
    late.crewCards = crewCards;
    const simulatorTabs = createSimulatorTabs({
      db,
      log,
      call,
      agent: (sessionId) => agents.get(sessionId),
      shownBy: (id) => simulatorTiles.shownBy(id),
      drove: (udid, driver) => simulators.drove(udid, driver),
      place: (sessionId, size) => spotBesideAgent(call, sessionId, size),
      placementTurn,
    });
    // The tiles of the simulators agents drive, noticed from the commands their hooks report: a huddle's as its tabs.
    const simulatorTiles = createSimulatorTiles({
      db,
      log,
      call: simulatorTabs.call,
      place: (sessionId, size) => spotBesideAgent(call, sessionId, size),
      placementTurn,
      agent: (sessionId) => agents.get(sessionId),
      on: () => settings.get().placeSimulatorTiles,
      clock,
      udids: () => simulators.udids(),
    });
    late.simulatorTiles = simulatorTiles;
    const captures = createCaptureHost({ ...(options.captureTimeoutMs === undefined ? {} : { timeoutMs: options.captureTimeoutMs }) });
    const whiteboardExports = createWhiteboardExportHost({ app: captures.app });
    const whiteboards = createWhiteboardHost({
      sessions,
      agents,
      shells,
      db,
      images,
      sweeper,
      call,
      place: (sessionId, size) => spotBesideAgent(call, sessionId, size),
      freeSpot: (zoneId, size) => freeSpotIn(call, zoneId, size),
      placementTurn,
      broadcast,
      log,
      draw: whiteboardExports.draw,
      logActivity: orchestrators.logActivity,
    });
    // To-do lists: lines for the user to do. A tick is saved and tells no one.
    const todos = createTodoHost({
      sessions,
      agents,
      shells,
      call,
      place: (sessionId, size) => topRowSpotFor(call, sessionId, size, () => spotBesideAgent(call, sessionId, size, ['below'])),
      starting: rowCards.starting,
      placementTurn,
    });
    late.visibleItems = (list, connection) => todos.visible(crewCards.visible(queueHost.visible(steps.visible(list, connection), connection), connection), connection);
    const measures = createLayoutMeasures({ mayReport: captures.serves, ...(options.measureWaitMs === undefined ? {} : { waitMs: options.measureWaitMs }) });
    // A steps card an ask was put on, taken off the board, gives the ask back to its agent's tile.
    const items = itemHandlers(
      db,
      (event, about) => {
        broadcast(event, about);
        if (event.type === 'item.removed') asks.cardGone(event.id);
        // What agents wait on the user for on a steps card follows its cards.
        if (event.type === 'item.removed') steps.itemChanged({ id: event.id, removed: true });
        if (event.type === 'item.updated') steps.itemChanged(event.item);
        // A steps card made from an ask, not yet stamped, on the board (made, or put back by an undo): its ask takes it
        // back if it still waits, else the card says it stopped.
        if (event.type === 'item.updated' && event.item.kind === 'steps') {
          const data = event.item.data as unknown as StepsData;
          if (data.fromAsk?.ended === null && data.madeBy.kind === 'agent' && !asks.cardBack(event.item.id, data.madeBy.sessionId, data.fromAsk.askId)) {
            steps.askEnded(event.item.id, { at: new Date().toISOString(), how: 'stopped' }).catch((error: unknown) => log(`could not mark card ${event.item.id} as no longer waited on: ${(error as Error).message}`));
          }
        }
      },
      { images, sweeper, linkCards, log },
    );
    // What each agent holds on the board, which goes with it unless passed on.
    const itemOwners = createItemOwners({
      db,
      access: orchestrators.access,
      call,
      agents,
      documents,
      log,
    });
    /** What the start brought back of what the restart before it stopped, once it has (`daemon.afterRestart`). */
    let afterRestart: Promise<AfterRestart> = Promise.resolve(NOTHING_AFTER_RESTART);
    /** Set as the daemon shuts down: the start's pass resumes nothing more. */
    let restartPassStopping = false;
    const announceItems = itemAnnouncer(db, broadcast);
    const readConnector = connectorReader(db);
    const boardPause = createBoardPause({
      db,
      agents: {
        list: () => agents.list(),
        get: (sessionId) => agents.get(sessionId),
        restRefusal: (sessionId) => agents.restRefusal(sessionId),
        pausing: (sessionId) => agents.pausing(sessionId),
        pause: (sessionId, by, why, wanted) => agents.pause(sessionId, by, why, undefined, wanted),
        resume: (sessionId, why, force) => agents.resume(sessionId, why, force),
      },
      clockPlanned: (clockId) => (schedules.status(clockId)?.nextRunAt ?? null) !== null,
      log,
    });
    const boardLook = createBoardLook(viewStateReader(db), broadcast);
    const boards = createBoards(db, broadcast, {
      pauseChanged: (boardId, paused) => {
        if (paused) return boardPause.paused(boardId);
        boardPause.resumed(boardId);
        // A clock run kept for an ended agent and held by this pause goes now, not at its next retry.
        agents.retryHeld();
        late.eventsHeldOver?.();
      },
      pausePreview: (boardId) => boardPause.preview(boardId),
      held: (boardId) => ({ agents: heldOn(agents.list(), boardId, (agent) => agent.sessionId), shells: heldOn(shells.list(), boardId, (shell) => shell.id) }),
      removeHeld: (boardId) => holds.finish((id) => (agents.get(id) ?? shells.list().find((shell) => shell.id === id))?.boardId === boardId),
      // The same removals the user's own make, its items let go of first.
      removeZone: (id) => call('zone.remove', { id }),
      removeItem: (id) => call('item.delete', { id }),
      // A board deleted with its agents closed keeps their work, as the user's own close keeping the worktree does.
      closeAgent: (sessionId) => call('agent.delete', { sessionId, keepWorktree: true }),
      closeShell: (shellId) => call('shell.delete', { shellId }),
      whiteboardsSettled: () => whiteboards.settled(),
      announce: (moved) => {
        for (const id of moved.zones) zoneTable.announce(id);
        for (const id of moved.agents) agents.announce(id);
        for (const id of moved.shells) shells.announce(id);
        announceItems(moved.items);
      },
      removeFlowEdge: (id) => flowEdges.remove(id),
      // Each flow as the user's own delete goes, its runs stopped; a draft as the user's discard goes, which closes a
      // drafter started only to draft it. The cascade would take the rows anyway.
      removeFlows: async (boardId) => {
        for (const flow of intakeStore.list(boardId)) await call(flow.draft === null ? 'intake.delete' : 'intake.discard', { id: flow.id });
      },
      log,
      announceLines: ({ connectors, edges }) => {
        for (const id of connectors) {
          const connector = readConnector(id);
          if (connector !== undefined) broadcast({ type: 'connector.updated', connector });
        }
        for (const id of edges) {
          const edge = flowEdges.get(id);
          if (edge !== undefined) broadcast({ type: 'flowEdge.updated', edge });
        }
      },
    });
    // What the user is told of, on each channel they chose. Made once the agents are as the last daemon left them.
    const notices = createNotices({
      db,
      agents: () => agents.list(),
      agent: (sessionId) => agents.get(sessionId),
      boards: () => boards.list(),
      boardShown: () => boards.shown()?.id,
      settings: () => settings.get(),
      stall: (sessionId) => agents.stall(sessionId),
      flows: intakeStore,
      pullRequests: (sessionId) => ({ own: pullRequests.get(sessionId), trusted: pullRequests.trusted(sessionId) }),
      viewPullRequest: (ref) => viewPullRequest(ref, { gh }),
      setSwitches: (switches) => void settings.handlers()['settings.set'](switches, undefined),
      broadcast,
      secrets: createChannelSecrets({ credentials: keychainOrFiles('notice-secrets'), log }),
      post: createPost(noticePost),
      allowThisMac: noticePost?.allowThisMac,
      clock,
      log,
    });
    listeners.push((event) => notices.heard(event));
    merges.hear = notices.pullRequestsRead;
    merges.roundRead = notices.pullRequestRoundRead;
    const heardSimulators = (event: SimulatorsUpdatedEvent) => {
      simulatorTabs.listed(event.simulators);
      broadcast(event);
    };
    const simulators = createSimulators({ ...(options.simulators ?? overrides.simulators), stillsFolder: join(paths.dataDir, SIMULATOR_STILLS_FOLDER), broadcast: heardSimulators, log });
    const shellHandlers = shells.handlers<SessionSubscriber>();
    const boardCalls = boards.handlers<SessionSubscriber>();
    const dissolve = zoneDissolveHandlers<SessionSubscriber>({
      db,
      zones: zoneTable,
      agents,
      shells,
      externals: externalSessions,
      broadcast,
      removeZone: (id) => leavingZone(id, () => zoneTable.remove(id)),
      held: holds.holds,
      removeHeld: (path) => holds.finish((id) => agents.get(id)?.repoRoot === path),
      removeClone: removeManagedClone,
      linkedWorktrees,
    });
    const handlers: RpcHandlers<DaemonMethods, SessionSubscriber & BoardConnection> = {
      'daemon.afterRestart': () => afterRestart,
      'daemon.health': (): DaemonHealth => ({
        version: DAEMON_VERSION,
        build: options.build ?? null,
        protocolVersion: PROTOCOL_VERSION,
        pid: process.pid,
        schemaVersion,
        hookPort,
        startedAt,
        clients: clients.size,
        liveSessions: countLiveSessions(),
        homeDir,
        cliPath: cli === undefined ? null : cliPath,
      }),
      'daemon.stop': (params, subscriber) => {
        const liveSessions = countLiveSessions();
        const stopped = optionalBooleanParam(paramsObject(params), 'force') === true || liveSessions === 0;
        // Once the answer has gone out: shutting down drops every connection, the caller's too.
        if (stopped) setImmediate(() => subscriber.whenDrained(() => void shutdown('stopped')));
        return { stopped, liveSessions };
      },
      ...sessionHandlers(sessions, {
        onInput: (sessionId, data) => agents.onInput(sessionId, data),
        onShellCreated: (session) => shells.adopt(session),
      }),
      ...shellHandlers,
      ...simulatorTabs.noting(shellHandlers),
      ...zones,
      ...zoneFoldHandlers<unknown>(db, zoneTable, agents),
      'zone.remove': async (params, context) => {
        const id = (params as { id?: unknown } | undefined)?.id;
        const result = await leavingZone(typeof id === 'string' ? id : undefined, () => zones['zone.remove'](params, context));
        externalSessions.placeUnsorted();
        return result;
      },
      // Sessions in its folder are in no zone now, or in another of theirs.
      'zone.unbind': async (params, context) => {
        const result = await zones['zone.unbind'](params, context);
        externalSessions.placeUnsorted();
        return result;
      },
      ...dissolve,
      ...sources.handlers<SessionSubscriber>(),
      ...connectorHandlers(db, broadcast),
      ...flowEdges.handlers<SessionSubscriber>(),
      ...items,
      // An agent lists only the steps cards in its scope, as the steps methods read them. Every board's items at once is
      // for the daemon's own hosts, which find a card by kind wherever it is: a client lists one board.
      // At once, not async: a device's snapshot reads every list in one turn of the event loop.
      'item.list': (params, context) => {
        if (params?.allBoards !== undefined && context !== DAEMON_ITSELF) throw invalidParams("allBoards is the daemon's own: list one board, or a huddle's");
        return late.visibleItems!(items['item.list'](params, context) as BoardItem[], context);
      },
      // A queue's count is its rows': an undo that sends a card's whole data back may carry an older one. A
      // crew card's data is its crew's, whoever makes or changes the card.
      'item.create': async (params, context) => {
        whiteboards.checkCreate(params);
        return queueHost.recounted(await items['item.create'](crewCards.creating(params), context), true);
      },
      // A queue an agent holds a job from stays the agents': the user's takes none.
      'item.update': async (params, context) => {
        queueHost.checkUpdate(params);
        whiteboards.checkUpdate(params);
        // The agents a queue's drain started are the daemon's to keep: the user's drain sheet, or an undo, sends an old list.
        queueHost.keepStarted(params);
        const data = (params as { data?: Record<string, unknown> } | null)?.data;
        return queueHost.recounted(await items['item.update'](crewCards.updating(params), context), data !== undefined && ('count' in data || 'drain' in data));
      },
      'item.delete': async (params, context) => {
        crewCards.checkDelete(params);
        const { id, undoable } = (params ?? {}) as { id?: unknown; undoable?: unknown };
        // Only a tile someone took away stays away, not one that went with its huddle. An agent's delete comes from the daemon, undoable.
        const simulator = context !== DAEMON_ITSELF || undoable === true ? simulatorTiles.goneWith(id) : undefined;
        const deleted = await items['item.delete'](params, context);
        if (simulator !== undefined) simulatorTiles.removed(simulator);
        return deleted;
      },
      ...viewStateHandlers<SessionSubscriber>(db, boardLook.viewSaved),
      ...boardLook.handlers<SessionSubscriber>(),
      ...boardCalls,
      ...settings.handlers<SessionSubscriber>(),
      ...notices.handlers<SessionSubscriber>(),
      ...worktreeCleaner.handlers<SessionSubscriber>(),
      'chats.search': async (params) => {
        const { sessions: found } = await chatSearch.search(params.query);
        return { sessions: found.filter((session) => !holds.holds(session.sessionId)) };
      },
      'chats.clearIndex': async () => {
        await chatSearch.clearIndex();
        return { ok: true as const };
      },
      ...roleTemplates.handlers<SessionSubscriber>(),
      ...agentHandlers(agents),
      // One held behind an Undo is still there for the daemon's own code, which puts no new tile in its place.
      'agent.list': (_, context) => (context === DAEMON_ITSELF ? agents.list() : agentsShown.list()),
      ...huddleWatchHandlers<SessionSubscriber>(huddleWatches, (sessionId) => agents.get(sessionId)),
      ...huddleChatHandlers<SessionSubscriber>(huddleChats),
      ...boardHandlers<SessionSubscriber & BoardConnection>({
        sessions,
        agents,
        shells,
        flowEdges,
        logActivity: orchestrators.logActivity,
        checkHandoffTarget: (from, to) => orchestrators.checkHandoffTarget(from, to),
        handingOff: (from) => {
          const turn = crewFlags.turnOf(from);
          return (to) => crewFlags.sent(from, to, turn);
        },
        refreshPullRequests: (sessionId) => pullRequests.refresh(sessionId),
        events: eventSubscriptions,
        reviewReply: (sessionId, params) => reviewPresses.reply(sessionId, params),
        reviewWritten: (page) => void keepReviewedCommit(agents.reviews, page, (ref) => pullRequestHead(ref, { gh, cwd: homeDir }), log),
      }),
      ...orchestratorHandlers,
      // The layout commands act through the daemon's own methods, as the board's drags and menus call them; a reviewer an
      // orchestrator starts joins its implementer's cluster.
      ...layoutHandlers<SessionSubscriber & BoardConnection>({
        db,
        access: orchestrators.access,
        // What an agent maps, moves and arranges is the board as it sees it, with no held tile on it.
        call: async (method, params) =>
          (method === 'agent.list' ? agentsShown.list() : method === 'shell.list' ? shellsShown() : await call(method, params)) as never,
        deleted: () => ({ agents: agents.list().filter((agent) => holds.holds(agent.sessionId)), shells: shells.list().filter((shell) => holds.holds(shell.id)) }),
        spawn: async (params, connection) => orchestratorHandlers['orchestrator.spawn'](params as never, connection as SessionSubscriber & BoardConnection),
        close: async (params, connection) => orchestratorHandlers['orchestrator.close'](params as never, connection as SessionSubscriber & BoardConnection),
        capture: captures.request,
        measures,
        zones: zoneTable,
        visible: (list, connection) => late.visibleItems!(list, connection),
        broadcast,
        removeAsks,
        warn: log,
      }),
      ...itemOwners.handlers<SessionSubscriber & BoardConnection>(),
      // An agent deletes a board item as the user's Delete does, asking the user for one it didn't make.
      ...itemDeleteHandlers<SessionSubscriber & BoardConnection>({
        db,
        access: orchestrators.access,
        call,
        removeAsks,
        visible: (list, connection) => late.visibleItems!(list, connection),
      }),
      ...captures.handlers,
      ...whiteboardExports.handlers,
      ...measures.handlers,
      ...roleTemplates.defaultRoleHandlers<SessionSubscriber & BoardConnection>(orchestrators.access, () => zoneTable.list()),
      // A crew starts from a prefab as an orchestrator's agent does, through `orchestrator.spawn`.
      ...prefabs.handlers<SessionSubscriber & BoardConnection>({
        access: orchestrators.access,
        harnessModels,
        spawn: asOrchestrator.spawn,
        startCrew: (prefab, builder, startedBy, prompt, from) => crews.start(prefab, builder, startedBy, prompt, from)?.id ?? null,
        crewQueue: (queueId, zoneId) => queueHost.crewQueue(queueId, zoneId),
      }),
      ...crews.handlers<SessionSubscriber & BoardConnection>(orchestrators.access),
      // A drafter starts, is asked and closes as the user's agents do: through the orchestrator's methods, for the user.
      ...prefabDrafts.handlers<SessionSubscriber & BoardConnection>({
        sessions,
        agents,
        shells,
        broadcast,
        ...asOrchestrator,
      }),
      ...asks.handlers<SessionSubscriber & BoardConnection>({ sessions, agents, shells }),
      ...intakeHandlers<SessionSubscriber & BoardConnection>({ store: intakeStore, runner: intake, broadcast: (event) => broadcast(event) }),
      ...intakeWebhooks.handlers,
      ...intakePolls.handlers,
      ...intakeLive.handlers,
      // A flow's drafter starts, is asked and closes as a crew's does: through the orchestrator's methods, for the user.
      ...intakeDrafts.handlers<SessionSubscriber & BoardConnection>({
        sessions,
        agents,
        shells,
        store: intakeStore,
        runner: intake,
        dry: intakeDry,
        clock,
        broadcast: (event) => broadcast(event),
        ...asOrchestrator,
        makeFlowBoard: async (name) => call('boards.create', { name, kind: 'flow' }),
        drafterModel: () => settings.get().flowDrafterModel,
      }),
      ...removeAsks.handlers<SessionSubscriber & BoardConnection>(),
      ...documents.handlers<SessionSubscriber & BoardConnection>({ sessions, agents, shells }),
      ...selectionAsks.handlers<SessionSubscriber & BoardConnection>(),
      ...boardMaster.handlers<SessionSubscriber & BoardConnection>(),
      ...clocks.handlers<SessionSubscriber & BoardConnection>(),
      ...clocks.orchestratorHandlers<SessionSubscriber & BoardConnection>(orchestrators.access, () => zoneTable.list()),
      ...clocks.agentHandlers<SessionSubscriber & BoardConnection>({ sessions, agents, shells }),
      ...clockTemplates.handlers<SessionSubscriber & BoardConnection>({ sessions, agents, shells, logActivity: orchestrators.logActivity }),
      ...steps.handlers<SessionSubscriber & BoardConnection>(),
      ...queueHost.handlers<SessionSubscriber & BoardConnection>(),
      ...todos.handlers<SessionSubscriber & BoardConnection>(),
      ...whiteboards.handlers<SessionSubscriber & BoardConnection>(),
      ...usage.handlers<SessionSubscriber & BoardConnection>(),
      ...accounts.handlers<SessionSubscriber & BoardConnection>(),
      'harness.models': () => harnessModels(),
      ...agentSkillHandlers<SessionSubscriber & BoardConnection>({
        agent: (sessionId) => agents.get(sessionId),
        zone: (id) => zoneTable.find(id),
        accounts,
        harnessPaths,
        codexSkills,
        env: harnessEnv,
        noProject: paths.dataDir,
      }),
      ...skillUseHandlers<SessionSubscriber & BoardConnection>(db),
      // The user's Delete: forced, or keeping the worktree, its helpers go the same way; else unsaved work refuses it.
      'agent.delete': async (params) => {
        const p = paramsObject(params);
        const sessionId = stringParam(p, 'sessionId');
        const force = optionalBooleanParam(p, 'force') === true;
        const keepWorktree = optionalBooleanParam(p, 'keepWorktree') === true;
        const dropWhiteboards = optionalStringsParam(p, 'dropWhiteboards') ?? [];
        const how: CloseHow = {
          why: "the app's agent.delete",
          unsaved: force ? 'lose' : 'refuse',
          ...(keepWorktree ? { keep: { worktree: true, branch: true } } : {}),
          helpers: force || keepWorktree ? 'as-agent' : 'refuse',
        };
        const remove = () => whiteboards.lettingGo(sessionId, dropWhiteboards, () => closer.closeAgent(sessionId, how));
        if (optionalBooleanParam(p, 'undoable') === true && agents.get(sessionId)?.ownsWorktree === false) {
          const going = await closer.check(sessionId, how);
          // A command in the shell an ended agent's pane dropped into would run on, out of sight, while it is held.
          const running = await Promise.all(
            going.map(async ({ sessionId: id, name }) => {
              const shell = agents.get(id)?.shellSessionId ?? null;
              const foreground = shell === null ? null : await sessions.foregroundNow(shell);
              return foreground?.busy === true ? [`${name}'s terminal is running ${programName(foreground)}`] : [];
            }),
          );
          // Asked twice at once, the first to look holds it.
          const held = holds.undoOf(sessionId);
          if (held !== undefined) return { undo: held };
          // Nothing has been hidden or ended yet: the user is asked, and a delete without `undoable` then ends it.
          const commands = running.flat();
          if (commands.length > 0) throw new RpcMethodError(AGENT_ERROR.shellBusy, commands.join(', and '));
          const agent = agents.get(sessionId);
          const tabs = going.flatMap((each) => tabsOf('agent', each.sessionId));
          const runs = going.some((each) => agents.get(each.sessionId)?.endedAt === null) || tabs.some((tab) => shellRuns(tab.id));
          if (agent !== undefined && !runs) {
            return { undo: holds.hold({ id: sessionId, name: agent.name }, { agents: going, shells: tabs }, async () => agents.get(sessionId) !== undefined && (await remove())) };
          }
        }
        await remove();
        return null;
      },
      'shell.list': (_, context) => (context === DAEMON_ITSELF ? shells.list() : shellsShown()),
      'shell.delete': async (params, context) => {
        const p = paramsObject(params);
        const { shellId, undoable } = { shellId: stringParam(p, 'shellId'), undoable: optionalBooleanParam(p, 'undoable') === true };
        const remove = async () => shellHandlers['shell.delete']({ shellId }, context);
        const shell = undoable ? shells.list().find((each) => each.id === shellId && each.owner === null) : undefined;
        if (shell === undefined) return remove();
        const held = holds.undoOf(shellId);
        if (held !== undefined) return { undo: held };
        const tiles = [shell, ...tabsOf('shell', shellId)];
        if (tiles.some((tile) => shellRuns(tile.id))) return remove();
        return { undo: holds.hold({ id: shellId, name: shell.name }, { agents: [], shells: tiles }, async () => shells.list().some((each) => each.id === shellId) && (await remove())) };
      },
      'tile.undoDelete': (params) => {
        holds.undo(stringParam(paramsObject(params), 'undo'));
        return null;
      },
      ...reviews.handlers<SessionSubscriber>(),
      ...reviewPageHandlers(agents.reviews),
      ...keptReviews.handlers<SessionSubscriber>(),
      'reviewPage.press': (params) => reviewPresses.press(params),
      ...gates.handlers<SessionSubscriber>(),
      ...gateActionHandlers<SessionSubscriber & BoardConnection>({
        gh,
        callers: { sessions, agents, shells },
        gates,
        agent: (sessionId) => agents.get(sessionId),
        refreshBranch: (sessionId) => agents.refreshBranch(sessionId),
        githubRepo: (sessionId) => githubRepo(repoZoneTracker(sessionId)),
        pullRequests: (sessionId) => pullRequests.get(sessionId),
        refreshPullRequests: (sessionId) => pullRequests.refresh(sessionId),
        // Merged: its own worktree and branch go as the gate judged them. Its helpers' work was not merged with it, so
        // none goes while one holds unsaved work.
        deleteAgent: (sessionId, keep) =>
          closer.closeAgent(sessionId, { why: "the merge gate's cleanup after its merge", ends: true, unsaved: 'lose', keep }).then(() => {}),
        comment: (issue, body) => trackers.comment(issue, body),
        recordPullRequest: (sessionId, pr) => {
          const record = pullRequestRecord(pr.url, pr.title);
          if (record === undefined) return;
          agents.records.put(sessionId, record);
          agents.announce(sessionId);
        },
        log,
      }),
      ...pullRequestTabHandlers<SessionSubscriber>({
        gh,
        cwd: homeDir,
        repoFolders: () => [
          ...zoneTable.list().flatMap((zone) => (zone.repoRoot === null ? [] : [zone.repoRoot])),
          ...agents.list().flatMap((agent) => (agent.repoRoot === '' ? [] : [agent.repoRoot])),
        ],
        // The tiles showing it say so at once, not at the watcher's next round.
        changed: async ({ repo, number }) => {
          const showing = agents.list().filter((agent) =>
            [...pullRequests.get(agent.sessionId), ...pullRequests.pushed(agent.sessionId)].some(
              (pr) => pr.number === number && pullRequestOfUrl(pr.url)?.repo.toLowerCase() === repo.toLowerCase(),
            ),
          );
          await Promise.all(showing.map((agent) => pullRequests.refresh(agent.sessionId)));
        },
        // Failing closed: by the pull requests read, else by branch, and while an agent's aren't read yet, as its.
        gate: (ref, headRefName, headCommit) => {
          const owner = gatedOwner({
            ref,
            headRefName,
            agents: agents.list().map((agent) => {
              const seen = pullRequests.get(agent.sessionId);
              return {
                sessionId: agent.sessionId,
                name: agent.name,
                branch: agent.ownedBranch,
                gated: agent.ownedBranch !== '' && gates.command(agent.sessionId) !== null,
                read: pullRequests.read(agent.sessionId),
                repo: githubRepo(repoZoneTracker(agent.sessionId)) ?? seen.map((pr) => pullRequestOfUrl(pr.url)?.repo).find((repo) => repo !== undefined),
                pullRequests: seen,
              };
            }),
          });
          if (owner === undefined) return undefined;
          return { agent: owner.name, blocked: mergeGateBlocked({ run: gates.get(owner.sessionId), pr: { headCommit }, gated: true }) };
        },
      }),
      ...trackerHandlers(trackers),
      ...simulators.handlers,
      ...simulatorTabs.handlers<SessionSubscriber>(),
      ...setupHandlers<SessionSubscriber>({ harnessEnv, harnessPaths, gh }),
      ...externalHandlers(externalSessions),
      ...externalResumeHandlers<SessionSubscriber>({ db, external: externalSessions, agents, broadcast }),
      ...externalHooksHandlers({
        files: options.externalHookFiles ?? externalHookFiles(process.env),
        shimPath: hookShimPath,
        ensureHookShim,
        installedApp,
      }),
    };

    // A tile the user puts down in a zone with a rule leaves the rule, placed by hand; the daemon's own moves never do.
    Object.assign(handlers, markingHandMoves(handlers, zoneTable));
    late.handlers = handlers;
    late.boardHidden = boards.hidden;
    // A zone with a layout rule is laid out by it again whenever what it holds changes.
    const zoneRules = createZoneRules({ call, zones: zoneTable, clock, log });
    listeners.push((event) => zoneRules.onEvent(event));
    // A zone's flows go with it, by cascade: the engine lets go of their steps, which may be paying for a model.
    // A deleted flow's webhook sources let go of their secrets in the keychain.
    listeners.push((event) => intakeWebhooks.onEvent(event));
    void zoneRules.start().catch((error: unknown) => log(`could not lay out the zones by their rules: ${(error as Error).message}`));
    // A deleted agent's jobs go back: one paused or stopped by a restart kept them, and has no exit to come.
    listeners.push((event) => {
      if (event.type === 'agent.removed') chatSearch.removed(event.sessionId);
    });
    void chatSearch.catchUpAll().catch((error: unknown) => log(`could not index the agents' conversations: ${(error as Error).message}`));
    listeners.push((event) => {
      if (event.type === 'agent.removed') void queueHost.releaseGone(event.sessionId).catch((error: unknown) => log(`could not put back the jobs ${event.sessionId} held: ${(error as Error).message}`));
    });
    listeners.push((event) => whiteboards.onEvent(event));
    void whiteboards.start().catch((error: unknown) => log(`could not place the whiteboards of huddles gone: ${(error as Error).message}`));
    // A phone out from a huddle that is gone has no pop-up to go back to.
    const freeSimulators = () => void simulatorTabs.freeOfGone().catch((error: unknown) => log(`could not free the simulators of huddles gone: ${(error as Error).message}`));
    listeners.push((event) => {
      if (event.type === 'agent.removed') freeSimulators();
    });
    freeSimulators();
    void itemOwners.sweep().catch((error: unknown) => log(`could not take the notes of agents gone off the board: ${(error as Error).message}`));
    void queueHost.releaseGone().catch((error: unknown) => log(`could not put back the jobs of agents gone: ${(error as Error).message}`));
    void crewCards.load().catch((error: unknown) => log(`could not read the crews' cards: ${(error as Error).message}`));
    // No ask's call outlives the daemon: a card still marked as waited on says its ask stopped.
    if (opened.removedMemories !== undefined) {
      void tellRemovedMemories(db, call, opened.removedMemories, new Date()).catch((error: unknown) => log(`could not say where the memories were saved: ${(error as Error).message}`));
    }
    void steps.endStaleAsks().catch((error: unknown) => log(`could not mark steps cards as no longer waited on: ${(error as Error).message}`));
    void steps.load().catch((error: unknown) => log(`could not read the steps cards agents wait on: ${(error as Error).message}`));
    // An agent ending, going or coming back (resumed): its waits follow, and so does whether its crew's sets are the user's.
    listeners.push((event) => {
      if (event.type === 'agent.removed') steps.agentGone(event.sessionId);
      if (event.type === 'agent.updated') steps.agentChanged(event.agent.sessionId, event.agent.endedAt === null);
    });
    /** The document cards on the board, of `sessionId`'s documents or of the one document. */
    const documentCards = async (match: (data: DocumentCardData) => boolean) =>
      (await call('item.list', { allBoards: true })).filter((item) => item.kind === 'document' && match(item.data as unknown as DocumentCardData));
    /** The plan cards on the board of the agent `sessionId`'s plans. */
    const planCards = async (sessionId: string) =>
      (await call('item.list', { allBoards: true })).filter((item) => item.kind === 'plan' && (item.data as unknown as PlanCardData).agent.sessionId === sessionId);
    // One card of its kind for each `id`, beside its agent's tile: the check and the making are one step for each, so
    // two shows at once make one card.
    const addingCards = new Set<string>();
    async function addCardOnce(kind: 'document' | 'plan', id: string, sessionId: string, size: { width: number; height: number }, shown: () => Promise<BoardItem[]>, dataOf: (agent: Agent) => DocumentCardData | PlanCardData | null): Promise<void> {
      const key = `${kind}:${id}`;
      if (addingCards.has(key)) return;
      addingCards.add(key);
      try {
        if ((await shown()).length > 0) return;
        const agent = agents.get(sessionId);
        const data = agent === undefined ? null : dataOf(agent);
        if (agent === undefined || data === null) return;
        const spot = (await spotBesideAgent(call, sessionId, size)) ?? zoneCorner(agent);
        await call('item.create', { kind, ...spot, ...size, data: { ...data } });
      } finally {
        addingCards.delete(key);
      }
    }
    // A document shown on the board is a card beside its agent's tile, joined to it; one card for each document.
    async function addDocumentCard({ id, sessionId, title, format }: DocumentSummary): Promise<void> {
      const shown = () => documentCards((data) => data.documentId === id);
      await addCardOnce('document', id, sessionId, DOCUMENT_CARD_SIZE, shown, (agent) => ({ documentId: id, agent: agentNoteAuthor(agent), title, format, collapsed: false }));
    }
    // A plan shown on the board is one card for the agent, beside its tile, showing its latest plan: a later version
    // updates it in place.
    async function addPlanCard(sessionId: string): Promise<void> {
      await addCardOnce('plan', sessionId, sessionId, PLAN_CARD_SIZE, () => planCards(sessionId), (agent) => {
        const plan = asks.latestPlan(sessionId);
        return plan === null ? null : { agent: agentNoteAuthor(agent), title: plan.title };
      });
    }
    // An agent's document and plan cards go with it, as its documents and plans do.
    async function removeDocumentCards(sessionId: string): Promise<void> {
      const cards = [...(await documentCards((data) => data.agent.sessionId === sessionId)), ...(await planCards(sessionId))];
      for (const card of cards) await call('item.delete', { id: card.id }).catch(() => null);
    }
    documents.start();
    // Items the daemon stopped in the middle of go on, and the waiting ones start, with the slots of jobs and agents gone free.
    intakeStore.freeLost();
    intake.start();
    void intakeWebhooks.prune();
    intakePolls.start();
    intakeClockSources.start();
    intakeLive.start();
    // Plans left with the command line, and what their agents were not told yet of them, from before a restart.
    asks.resume();

    const guardedHandlers = guardBoardCallers(handlers, orchestrators);
    const server = createServer((socket) => {
      const closed = new AbortController();
      const subscriber: SessionSubscriber & BoardConnection = {
        closed: closed.signal,
        hearStreamsOnly: () => streamOnly.add(socket),
        send: (event) => {
          if (!socket.destroyed) socket.write(eventLine(event));
        },
        backlog: () => socket.writableLength,
        whenDrained: (callback) => {
          if (socket.writableLength === 0) queueMicrotask(callback);
          else socket.once('drain', callback);
        },
      };
      clients.set(socket, subscriber);
      socket.on('close', () => {
        clients.delete(socket);
        sessions.detachAll(subscriber);
        closed.abort();
      });
      socket.on('error', () => socket.destroy());
      const feed = lineSplitter((line) => {
        void handleRpcLine(line, guardedHandlers, subscriber, { log, logPath: paths.log }).then((response) => {
          if (response !== undefined && !socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
        });
      });
      socket.setEncoding('utf8').on('data', (chunk: string) => {
        if (!feed(chunk)) socket.destroy();
      });
    });
    await listenOnSocket(server, paths.socket);
    // In the background, once clients can connect: an app waiting for its daemon doesn't wait for every agent too.
    if (options.resumeAfterRestart ?? !overrides.noResumeAfterRestart) {
      afterRestart = resumeAfterRestart({
        db,
        agents,
        shells: { list: () => shells.list(), resumePane: async (shellId, sessionId) => handlers['shell.resumePane']({ shellId, sessionId }, DAEMON_ITSELF) },
        leftToClocks,
        stopping: () => restartPassStopping,
        log,
      }).catch((error: unknown) => {
        log(`could not bring back what the restart stopped: ${(error as Error).message}`);
        return NOTHING_AFTER_RESTART;
      });
      void afterRestart
        .then(() => {
          if (!restartPassStopping) boardPause.backAfterRestart();
        })
        .catch((error: unknown) => log(`could not pause the agents of paused boards after the restart: ${(error as Error).message}`));
    } else {
      // Marks only ever name what the latest restart stopped: a later start never takes them for its own.
      db.prepare('UPDATE sessions SET resume_at_start = 0 WHERE resume_at_start = 1').run();
    }

    let resolveClosed!: (exit: DaemonExit) => void;
    const closed = new Promise<DaemonExit>((resolve) => (resolveClosed = resolve));
    let shuttingDown: Promise<void> | undefined;
    const atMost5s = (work: Promise<unknown>) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
    const shutdown = (reason: DaemonExit['reason']): Promise<void> =>
      (shuttingDown ??= (async () => {
        log(`shutting down (${reason})`);
        clearInterval(idleTimer);
        restartPassStopping = true;
        // From the start, beside the rest: a Codex that may be renewing a sign-in gets its moment without the exit waiting for it.
        const codexSkillsStopped = atMost5s(codexSkills.stop());
        // What was deleted with an Undo still to run out goes now, before the clients do, so it is not back at the next start.
        await atMost5s(holds.finish().then(() => boards.close()));
        // The start's pass resumes nothing more, and the one it is resuming is up before the sessions are killed, so
        // none is left running past them. Bounded: a resume that hangs doesn't hold the daemon up.
        await atMost5s(afterRestart);
        // External hooks go back to doing nothing, without even starting the app.
        removeExternalHookFile(externalHookFile, externalToken);
        orchestrators.close();
        // Its agents stop as the daemon does, which no crew should take for news.
        crews.close();
        crewFlags.close();
        eventSubscriptions.close();
        notices.close();
        crewCards.close();
        simulatorTiles.close();
        pullRequests.stop();
        keptReviews.close();
        huddleWatches.stop();
        // A removal under way finishes, within bounds, so its tile is marked as cleaned up.
        await atMost5s(worktreeCleaner.stop());
        flowEdges.stop();
        zoneRules.stop();
        conditionShell.stop();
        gates.stop();
        sweeper.stop();
        clocks.close();
        intakeClockSources.stop();
        // A poll under way puts nothing more once stopped; it is waited for (bounded, as gh may hang) before the flows stop.
        await atMost5s(intakePolls.stop());
        // An item in the middle of a step goes on from there at the next start. Bounded, as an outcome may hang.
        await atMost5s(intake.stop());
        // After the flows: a step they take as they stop reads nothing once the database is closed.
        intakeLive.stop();
        usage.close();
        usagePacing.stop();
        // The stream host is a child of the daemon's: stopped by its PID, not left to find its stdin closed. Bounded,
        // as a child stuck in a native call may not exit even on SIGKILL; its stdin closing ends it once it can.
        await atMost5s(simulators.stop());
        stopFollowingTimeZone();
        // A clone the daemon can't see through is cancelled, and its zone and folder go with it.
        await sources.close();
        // Unlink the socket first, while it is certainly still ours: once it stops answering, a new daemon may take
        // the lock and bind a fresh socket at the same path, which a later unlink would delete.
        if (process.platform !== 'win32') rmSync(paths.socket, { force: true });
        for (const client of clients.keys()) client.destroy();
        // Kill the sessions once no client can start more: nothing would own their PTYs once we are gone. The user
        // didn't stop them, so they are stopped by restart, and the app offers to resume them.
        const closing: Promise<unknown>[] = [new Promise((resolve) => server.close(resolve)), ingress!.close(), sessions.killAll({ stoppedByRestart: true }), codexSkillsStopped];
        await Promise.all(closing);
        asks.close();
        removeAsks.close();
        documents.close();
        agents.close();
        chatIndex.close();
        db!.close();
        stopKeepingCopies?.();
        releaseLock();
        resolveClosed({ reason });
      })());

    let idleSince: number | undefined;
    let missingSince: number | undefined;
    const idleTimer = setInterval(() => {
      // Nothing can use a daemon whose data dir is gone (an e2e run's, deleted with its worktree), whatever it still
      // holds. Only a definite ENOENT that persists for the grace period counts: ending sessions is not undoable.
      missingSince = isMissing(paths.dataDir) ? (missingSince ?? Date.now()) : undefined;
      if (missingSince !== undefined && Date.now() - missingSince >= dataDirGraceMs) {
        void shutdown('data-dir-removed');
      } else if (clients.size > 0 || countLiveSessions() > 0 || schedules.hasEnabled() || intakeClockSources.hasPlanned() || sources.busy() || notices.busy() || codexSkills.busy()) {
        idleSince = undefined;
      } else if (idleSince === undefined) {
        idleSince = Date.now();
      } else if (Date.now() - idleSince >= idleTimeoutMs) {
        void shutdown('idle');
      }
    }, idleCheckIntervalMs);
    idleTimer.unref();

    log(`listening on ${paths.socket}, hook ingress on 127.0.0.1:${hookPort}, schema version ${schemaVersion}`);
    const startedWith = { sessions: countLiveSessions(), waiting: agents.list().filter((agent) => waitsForYou(agent, settings.get().needsYouShows)).length };
    return { socketPath: paths.socket, hookPort, closed, startedWith, methods: Object.keys(handlers).sort(), stop: () => shutdown('stopped') };
  } catch (error) {
    await ingress?.close();
    db?.close();
    stopKeepingCopies?.();
    releaseLock();
    throw error;
  }
}

function defaultWorktreesDir(): string {
  return process.env.AGENT_BOARD_WORKTREES_DIR || join(homedir(), '.agent-board', 'worktrees');
}

/** The zone's GitHub repo, if it takes its issues from one. */
function githubRepo(tracker: ZoneTracker | null): string | undefined {
  return tracker?.provider === 'github' ? tracker.scope : undefined;
}

function defaultExternalHookFile(hookShimPath: string): string {
  return join(dirname(dirname(hookShimPath)), 'external-hook.json');
}

function defaultTrackers(gh: string, apiUrl: string | undefined): Partial<Record<TrackerProvider, TrackerFactory>> {
  return {
    linear: (credential) => {
      if (credential === undefined) throw new Error('Linear needs its API key');
      return createLinearTracker({ credential, apiUrl });
    },
    github: () => createGitHubTracker({ gh }),
  };
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC ?? 'cmd.exe';
  return process.env.SHELL || '/bin/sh';
}

/**
 * A login shell, so a daemon started from the Dock (with launchd's bare PATH) still gives the user their profile's
 * PATH. `AGENT_BOARD_LOGIN_SHELL=0` (a test override) turns it off, so e2e tests don't depend on the developer's profile.
 */
function defaultShellArgs(noLoginShell = false): string[] {
  return process.platform === 'win32' || noLoginShell ? [] : ['-l'];
}

type SessionMethods = Extract<keyof DaemonMethods, `session.${string}`>;

/** `onInput` hears what clients type into a session, after it is written. */
function sessionHandlers(
  sessions: SessionHost,
  hooks: {
    onInput(sessionId: string, data: string): void;
    /** A plain shell made on its own: it needs a tile. */
    onShellCreated(session: SessionInfo): void;
  },
): Pick<RpcHandlers<DaemonMethods, SessionSubscriber>, SessionMethods> {
  const sessionId = (params: unknown) => stringParam(paramsObject(params), 'sessionId');
  return {
    'session.createShell': (params) => {
      const p = paramsObject(params);
      const session = sessions.createShell({
        cols: dimensionParam(p, 'cols'),
        rows: dimensionParam(p, 'rows'),
        cwd: optionalStringParam(p, 'cwd'),
      });
      hooks.onShellCreated(session);
      return session;
    },
    'session.list': () => sessions.list(),
    'session.attach': (params, subscriber) => {
      if (paramsObject(params).streamOnly === true) subscriber.hearStreamsOnly?.();
      sessions.attach(sessionId(params), subscriber);
      return null;
    },
    'session.detach': (params, subscriber) => {
      sessions.detach(sessionId(params), subscriber);
      return null;
    },
    'session.write': (params, subscriber) => {
      const id = sessionId(params);
      const data = stringParam(paramsObject(params), 'data');
      sessions.write(id, data, subscriber);
      hooks.onInput(id, data);
      return null;
    },
    'session.resize': (params, subscriber) => {
      const p = paramsObject(params);
      sessions.resize(sessionId(p), { cols: dimensionParam(p, 'cols'), rows: dimensionParam(p, 'rows') }, subscriber);
      return null;
    },
    'session.kill': (params) => sessions.kill(sessionId(params), "the app's session.kill"),
    'session.cwd': async (params) => ({ cwd: await sessions.folderOf(sessionId(params)) }),
  };
}

/** Opens and migrates the database, and the path of the file the board's memories were saved to, if they were just now. */
function openDatabase(path: string, dataDir: string, log: (message: string) => void): { db: DatabaseSync; removedMemories: string | undefined } {
  makePrivateFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    // What is deleted is overwritten, so a held payload's copy, once delivered or dropped, doesn't linger in the file.
    db.exec('PRAGMA secure_delete = ON');
    // Just before the migration that drops them, at the schema they were written for: if this can't write the file,
    // the daemon doesn't start, and nothing is lost.
    let removedMemories: string | undefined;
    const { from, to, backup } = migrate(db, MIGRATIONS, (migration) => {
      if (migration.name !== REMOVE_MEMORIES) return;
      removedMemories = saveRemovedMemories(db, dataDir, new Date());
      if (removedMemories !== undefined) log(`saved the board's memories to ${removedMemories} before removing them`);
    });
    if (backup !== undefined) log(`backed up the database at schema version ${from} to ${backup}, then migrated it to ${to}`);
    const scrubbed = scrubBackups(db);
    if (scrubbed > 0) log(`took the launch settings' values out of ${scrubbed} database backup${scrubbed === 1 ? '' : 's'}, keeping their names`);
    if (from > to) {
      log(`the database is at schema version ${from}, newer than this daemon knows (${to}); opening it, as every newer migration is marked backward-safe`);
    }
    return { db, removedMemories };
  } catch (error) {
    db.close();
    throw error;
  }
}
