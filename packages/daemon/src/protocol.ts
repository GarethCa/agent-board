import type {
  ChecksState,
  OpenPullRequest,
  PullRequest,
  PullRequestCheck,
  PullRequestComment,
  PullRequestDetails,
  PullRequestFile,
  PullRequestRef,
  PullRequestReview,
  PullRequestState,
  IssueFilters,
  TrackerIssue,
  TrackerMilestone,
  TrackerProject,
  TrackerScope,
} from '@agent-board/tracker';
import type { TrackerProvider } from '@agent-board/tracker/providers';
import pkg from '../package.json' with { type: 'json' };
import { paneIds, type PaneLayout, type SplitDirection } from './pane-layout.ts';
import type { Placement, Surface, WindowLayout } from './window-layout.ts';
import type { GateCleanup, GateRun } from './gate-rules.ts';
import type { AgentFace, AgentPose, AgentProp, CharacterSet } from './character-set.ts';

export type { PaneLayout, SplitDirection };
export type { GateCleanup, GateRun, GateRunStatus } from './gate-rules.ts';
export type { GateStep, GateStepStatus } from './gate-output.ts';
export type {
  ChecksState,
  OpenPullRequest,
  PullRequest,
  PullRequestCheck,
  PullRequestComment,
  PullRequestDetails,
  PullRequestFile,
  PullRequestRef,
  PullRequestReview,
  PullRequestState,
  IssueFilters,
  TrackerIssue,
  TrackerMilestone,
  TrackerProject,
  TrackerProvider,
  TrackerScope,
};

/**
 * What a zone's issue picker is narrowed to. `project` left out is the zone's own project, if it has one; null is all
 * of the zone's scope (a project zone widened to its team); else a project of the scope (`IssueFilters.projects`).
 * `milestone` narrows that further (one of its project's milestones, or of `IssueFilters.milestones`).
 */
export interface IssuePick {
  project?: string | null;
  milestone?: string;
}
// The provider table has no Node imports, so clients (the app's renderer) can use it too.
export { isTrackerProvider, shortIssueId, TRACKER_PROVIDERS } from '@agent-board/tracker/providers';
export { pullRequestKey, pullRequestOfUrl } from '@agent-board/tracker/pull-request-ref';
import { isTrackerProvider } from '@agent-board/tracker/providers';
import { isWebUrl } from '@agent-board/tracker/web-link';

/**
 * The daemon speaks JSON-RPC 2.0 over its socket, one JSON message per line. Besides responses it pushes events as
 * notifications: `{"jsonrpc":"2.0","method":"event","params":<DaemonEvent>}`.
 */
export const DAEMON_VERSION: string = pkg.version;

/** Bumped on any breaking change to methods or events, so an app can tell it is talking to an incompatible daemon. */
export const PROTOCOL_VERSION = 1;

/** Which commit an app and its daemon were built from, so bug reports and mismatches name one. */
export interface BuildInfo {
  /** Short git SHA. */
  sha: string;
  /** The commit's date, ISO 8601. */
  date: string;
}

/** Whether a daemon runs the same build as the app: a daemon of unknown build (null) never does. */
export function sameBuild(app: BuildInfo, daemon: BuildInfo | null): boolean {
  return daemon !== null && daemon.sha === app.sha;
}

/** A build as people should quote it: `abc1234 · 2026-01-01`. */
export function describeBuild(build: BuildInfo | null): string {
  return build === null ? 'unknown build' : `${build.sha} · ${build.date.slice(0, 10)}`;
}

/** `1 running session`, `2 running sessions`: what stopping a daemon would end. */
export function runningSessions(count: number): string {
  return count === 1 ? '1 running session' : `${count} running sessions`;
}

export interface DaemonHealth {
  version: string;
  /** The build the daemon runs, or null if it was started without one (tests, older daemons). */
  build: BuildInfo | null;
  protocolVersion: number;
  pid: number;
  /** The database's `PRAGMA user_version` after migrations. */
  schemaVersion: number;
  /** Port of the hook ingress on 127.0.0.1. */
  hookPort: number;
  startedAt: string;
  /** Connected clients, including the caller. */
  clients: number;
  liveSessions: number;
  /** The home directory loose shells start in, which a shell's folder chip shows as `~`. */
  homeDir: string;
  /** The `agent-board` CLI launcher the daemon wrote (ADR-0010), which Settings links into `~/.local/bin`; null for none. */
  cliPath: string | null;
}

/** Longest board name, in characters. */
export const MAX_BOARD_NAME = 80;
/** Longest board icon, in characters (code points): an emoji or a letter. */
export const MAX_BOARD_ICON = 4;

/**
 * A board: the level above zones, each with its own zones, agents, shells and items (ADR 0030). Connectors and flow
 * edges are on their ends' board. An item on a huddle's board is on its huddle chat's. A session started outside the
 * app is on none of its own.
 */
export interface Board {
  /** `brd_` and a ULID: unique on every install, never `default` or a number. */
  id: string;
  name: string;
  /** What it holds: zones, agents, shells and items (`board`), or intake flows (`flow`, ADR 0033). */
  kind: BoardKind;
  /** What its badge shows: an emoji or a letter; null for the name's first letter. */
  icon: string | null;
  /** Its colour, as `#rrggbb`. */
  color: string;
  /** The repo a new agent on it starts in when neither its zone nor its call names one. */
  defaultRepo: string | null;
  /** The folder in `defaultRepo` it starts in, relative to the repo; null for the repo's root. */
  defaultFolder: string | null;
  /** Its place in the list of boards, lowest first. */
  position: number;
  /**
   * When it was paused (`boards.setPaused`), or null while it runs. A paused board's agents pause as their turns end,
   * one waiting on the user once it is answered, and its clocks skip each time they come due.
   */
  pausedAt: string | null;
  createdAt: string;
  /** When it was last opened, or null if never. */
  lastOpenedAt: string | null;
  /** The install that made it (`install.id`). */
  owner: string;
  /** Whether this viewer muted it: its agents' alerts are not raised. Each viewer mutes for themselves. */
  muted: boolean;
}

/** A board's kind: a board of zones, agents, shells and items, or a flow board, which holds intake flows (ADR 0033). */
export const BOARD_KINDS = ['board', 'flow'] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

/** A board as an agent reads it (`boards.summary`): enough to name it and to see where its lists stop. */
export interface BoardSummary {
  id: string;
  name: string;
  kind: BoardKind;
  /** Whether this viewer muted it. */
  muted: boolean;
  /** Whether it is paused. */
  paused: boolean;
  /** Whether it is the board the app opens on: the one last opened, else the first. */
  open: boolean;
}

/** What pausing a board would do now (`boards.pausePreview`), for the user to confirm. */
export interface BoardPausePreview {
  /** Its agents that pause at once: between turns, asking the user nothing. */
  pausesNow: number;
  /** Its agents mid-turn (or rate-limited, or with a command running), which pause as their turn ends. */
  midTurn: number;
  /** Its agents waiting on the user's answer, or flagged for a look, which stay until they are answered. */
  waitingOnYou: number;
  /** Its clocks with a next fire time, which skip each time they come due while it is paused. */
  clocks: number;
}

/** A new board (`boards.create`): the name, and what isn't given is the default. */
export interface CreateBoardParams {
  /** 1 to 80 characters. */
  name: string;
  /** A board (the default) or a flow board; a board's kind never changes. */
  kind?: BoardKind;
  icon?: string | null;
  /** `#rrggbb`; the least used of the zone colours if not given. */
  color?: string;
  defaultRepo?: string | null;
  defaultFolder?: string | null;
}

/** A change to a board (`boards.update`): only what is given changes. Renaming is `{ id, name }`. */
export interface UpdateBoardParams {
  id: string;
  name?: string;
  icon?: string | null;
  color?: string;
  defaultRepo?: string | null;
  defaultFolder?: string | null;
}

/**
 * What `boards.moveItems` moves to board `to`: whole zones (with what is in them), agents, shells and items. An agent
 * always takes its tabs and its huddle's helpers.
 */
export interface MoveToBoardParams {
  /** The board to move to; or, in its place, `newBoard`. */
  to?: string;
  /** The name of a board the move makes to move to, made only if the move is made: not for a dry run or a refusal. */
  newBoard?: string;
  zones?: string[];
  agents?: string[];
  shells?: string[];
  items?: string[];
  /** Takes each moved agent's crew too: its reviewers, and the agents it started and theirs. */
  crew?: boolean;
  /** Removes each connector and flow edge the move would leave joining two boards, rather than refuse the move. */
  prune?: boolean;
  /** Says what the move would take and remove, and changes nothing. */
  dryRun?: boolean;
  /**
   * What a dry run said the move takes as crew and removes: the move is refused (`BOARDS_ERROR.changed`) if that is no
   * longer so, as the user agreed to what the dry run said.
   */
  expect?: { crew: string[]; pruned: { connectors: string[]; edges: string[] } };
}

/** What `boards.moveItems` did, or with `dryRun` would do. */
export interface MoveToBoardResult {
  /** The board moved to: with `newBoard`, the one made (for a dry run, as it would be). */
  to: Board;
  /** How many zones, agents, shells and items changed board, each with a place of its own: not a tab or a huddle's helper. */
  moved: number;
  /** The agents that went as a moved agent's crew, not asked for themselves. */
  crew: string[];
  /** The lines left joining two boards: removed, or with `dryRun` the ones a move with `prune` would remove. */
  pruned: { connectors: string[]; edges: string[] };
  /** What `boards.undoMove` takes to put it all back; null for a dry run. */
  undo: string | null;
}

/** What `boards.undoMove` did. */
export interface UndoMoveResult {
  /** How many zones, agents, shells and items went back, counted as `MoveToBoardResult.moved` counts them. */
  restored: number;
}

/**
 * Which board to delete, and what becomes of the agents and shells on it. With any there, one of `move` and `close` is
 * needed: the delete never takes a session or a worktree with it unasked.
 */
export interface DeleteBoardParams {
  id: string;
  /**
   * Moves everything on the board to this board first, as `boards.moveItems` would, running agents still running, and
   * removes the lines from it to a third board. Refused before anything moves while a helper on it has its huddle elsewhere.
   */
  move?: string;
  /** Closes its agents and shells first, as the user's own close keeping the worktree and branch does. */
  close?: boolean;
  /**
   * Hides the board at once and removes it once `BOARD_DELETE_UNDO_MS` has gone, unless `boards.undoDelete` puts it back
   * first. Only for a board with no agents or shells (neither `move` nor `close`).
   */
  undoable?: boolean;
}

export interface DeleteBoardResult {
  /** What `boards.undoDelete` takes to put the board back, while it is still only hidden; null once it is gone. */
  undo: string | null;
  /** The board shown next, when the board deleted was the one shown: the one everything moved to, else the one used last; else null. */
  opened: string | null;
}

/** How long an undoable delete keeps the board hidden before it removes it: as long as its toast's Undo is there. */
export const BOARD_DELETE_UNDO_MS = 10_000;

/** How long an undoable delete holds an ended agent or shell before it removes it: as long as a board's, as one toast shows both. */
export const TILE_DELETE_UNDO_MS = 10_000;

/** An agent or shell an undoable delete holds: off the board, and not yet removed. */
export interface HeldDelete {
  /** What `tile.undoDelete` takes to put it back. */
  undo: string;
}

/**
 * The board used last other than `except`: the one opened latest, else the first in order (a board never opened has
 * no `lastOpenedAt`). Where the app goes when the board shown is deleted, and where a delete's move goes by default.
 */
export function lastUsedBoard<B extends Pick<Board, 'id' | 'lastOpenedAt'>>(boards: readonly B[], except: string): B | undefined {
  const others = boards.filter((board) => board.id !== except);
  return others.reduce<B | undefined>((best, board) => ((board.lastOpenedAt ?? '') > (best?.lastOpenedAt ?? '') ? board : best), others[0]);
}

/**
 * A coloured region of the board bound to one local git repo, optionally scoped to a folder inside it; or, while
 * unbound, a plain group with a name and a colour.
 */
export interface Zone {
  id: string;
  /** The board it is on. */
  boardId: string;
  /**
   * `repo` when bound to the whole repo, `folder` when scoped to a sub-folder, `unbound` for a group: a zone bound to
   * no repo, until it is bound (and again once it is unbound).
   */
  kind: ZoneKind;
  /** Absolute, symlink-free path of the repo's working tree; null while unbound. */
  repoRoot: string | null;
  /** The folder inside `repoRoot`, `/`-separated; empty for a repo or unbound zone. */
  folder: string;
  /** The label on the zone's tab. */
  name: string;
  /** `#rrggbb`. */
  color: string;
  /** How much of its colour fills it, in percent (see `ZONE_FILL_OPACITY`); null for the theme's own. */
  fillOpacity: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Whether its Codex agents start with `--dangerously-bypass-hook-trust` (ADR-0004), so agent-board's hooks run
   * without review. On by default. Off, Codex asks the user to review them once, in the agent's terminal.
   */
  codexBypassHookTrust: boolean;
  /**
   * Whether Claude's trust screen (`Agent.trustFolder`) is answered by the daemon, as the user's click on Trust folder
   * would, for the agents started in it: only in this zone's own folder and the worktrees made under it. Off by default;
   * the user turns it on, when adding the zone or from its menu. Does nothing for a zone with no repo.
   */
  trustsFolder: boolean;
  /**
   * Whether agents started from it get the board MCP server (`agent-board mcp`, ADR-0010), which tells them they are on
   * agent-board. On by default. Every session gets the `agent-board` CLI and its env either way.
   */
  boardMcp: boolean;
  /** The account (`Account.id`) its new Claude agents start on; changing it moves no agent already started. */
  claudeAccount: string;
  /** The account its new Codex agents start on, as `claudeAccount`. */
  codexAccount: string;
  /**
   * The merge gate: the command that checks an agent's work before it is merged, such as `pnpm check:local`, run
   * in the agent's worktree only when the user asks; null for none. It runs through `sh -c` (`gateCommandArgv`), and may
   * mark its steps (ADR-0013).
   */
  gateCommand: string | null;
  /** Where the zone's issues come from, or null if it has no tracker. */
  tracker: ZoneTracker | null;
  /** How far apart a Tidy, and an orchestrator's arrange, put what is in it (`SPACING_GAPS`). */
  spacing: ArrangeSpacing;
  /**
   * Where an arrange in it places each kind of its items (`ArrangePlacements`): only the kinds chosen, the rest taking
   * `DEFAULT_ARRANGE_PLACEMENTS`. None until set.
   */
  placements: Partial<ArrangePlacements>;
  /** How it lays out what it holds (`ZONE_LAYOUT_MODES`). Free until set, for a new zone too. */
  layoutMode: ZoneLayoutMode;
  /**
   * The layout rule it keeps (`ZONE_LAYOUT_RULES`): off, or a rule the daemon lays it out by again whenever its work
   * changes. Only a free zone keeps one: a rule moves the tiles' saved places, a view (shelves, clusters) draws them
   * elsewhere. Off until set, for a new zone too.
   */
  layoutRule: ZoneLayoutRule;
  /**
   * On shelves or in clusters, the part of it they are laid out in, relative to its top-left, and always inside it; the
   * rest of the zone is its free area, where each tile stays where it was put and nothing arranges it. Null for lanes
   * that fill the zone, until it is first set.
   */
  lanes: ZoneLayout | null;
  /**
   * The tiles in it placed by hand while it keeps a rule, by key (`agent:<session id>`, `shell:<id>`): the
   * rule leaves each where it was put, until it is put back under the rule (`zone.followRule`). Empty while it keeps none.
   */
  handPlaced: string[];
  /**
   * The tiles in its free area, outside `lanes`, by key (`agent:<session id>`, `shell:<id>`): each the user put there,
   * drawn where it was put and never laid out, wherever the lanes area goes later. A tile is marked as the user puts it
   * down outside the lanes area (a move `byHand`), and unmarked as they put it down inside it or it leaves the zone; a
   * tile slotted or spawned in the zone never is. Empty while its lanes fill it.
   */
  free: string[];
  /**
   * In clusters, what the user placed there, for each cluster style (`ClusterStyle`) on its own, so a switch of the
   * Cluster layout setting and back finds each as it was left. Empty for both until the user moves a cluster or a tile.
   */
  clusterPlaces: ZoneClusterPlaces;
  /**
   * Whether it is folded to a chip while it is not needed (`zone.fold`). Its place and size stay as they were, so
   * unfolding puts it back exactly; its agents were paused when it folded, and unfolding wakes none unless asked.
   */
  folded: boolean;
  /**
   * Whether the user gave it its size, dragging its edges (`zone.update` with `byHand`). On shelves or in clusters a zone
   * not sized by hand is fitted to what its layout draws: one saved bigger than that shrinks to it. Cleared as its layout
   * changes, or by `zone.update` with `byHand: false`.
   */
  sizedByHand: boolean;
  /** The clone it waits for, while the daemon clones its repo; null once it is bound, and for every other zone. */
  clone: ZoneClone | null;
  /**
   * Whether it is bound to a whole repo the daemon cloned into its repos folder (`<repos dir>/<owner>/<repo>`), which
   * deleting the zone can delete too (`zone.dissolve` with `deleteClone`). False for every other zone.
   */
  managedClone: boolean;
  /**
   * An unbound zone's default repo: a repo's root, or a folder in one, that agents started in it without a
   * repo of their own are cut from, and its shells start in. Null for none, and for every bound zone.
   */
  defaultRepo: string | null;
  /**
   * A group's own folder, outside git: where an agent started in the group runs when it has no repo (none given, and no
   * default repo). The folder outside git the zone was added for (`zone.add`), else one the app makes in its data
   * directory on first use. Null for every bound zone.
   */
  groupFolder: string | null;
  /** Whether `groupFolder` is the folder of the user's the zone was added for, which `zone.initRepo` can make a repo. */
  userFolder: boolean;
  createdAt: string;
}

/**
 * A zone as it can be made again (`zone.restore`): what a user set on it, not what is derived or in flight. A zone that
 * was bound to a repo has the `repoRoot` and `folder` it was bound to; a group has neither, and its `groupFolder`.
 */
export type ZoneSnapshot = Pick<
  Zone,
  'id' | 'name' | 'color' | 'fillOpacity' | 'x' | 'y' | 'width' | 'height' | 'codexBypassHookTrust' | 'boardMcp' | 'gateCommand' | 'tracker' | 'defaultRepo'
> &
  Partial<Pick<Zone, 'boardId' | 'repoRoot' | 'folder' | 'spacing' | 'groupFolder' | 'trustsFolder' | 'layoutMode' | 'layoutRule' | 'lanes' | 'sizedByHand' | 'claudeAccount' | 'codexAccount'>>;

/** What `zone.restore` needs to make `zone` again: the fields of a `ZoneSnapshot`, and no others. */
export function zoneSnapshot(zone: ZoneSnapshot): ZoneSnapshot {
  const { id, boardId, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker, defaultRepo, repoRoot, folder, spacing, groupFolder, trustsFolder, layoutMode, layoutRule, lanes, sizedByHand, claudeAccount, codexAccount } = zone;
  return { id, boardId, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker, defaultRepo, repoRoot, folder, spacing, groupFolder, trustsFolder, layoutMode, layoutRule, lanes, sizedByHand, claudeAccount, codexAccount };
}

/**
 * A GitHub repo the daemon is cloning for a zone (`zone.clone`). The zone stays unbound, and starts no agent, until the
 * clone finishes and it is bound to `path`.
 */
export interface ZoneClone {
  /** `owner/repo`. */
  repo: string;
  /** The folder it clones into, which the daemon made for it. */
  path: string;
  /** What git says it is doing (`Receiving objects`), or null before it says anything. */
  phase: string | null;
  /** How far through `phase` it is, or null when git gives no figure. */
  percent: number | null;
}

/** What every way of adding a zone takes besides its source: where it goes, and optionally its look and tracker. */
export interface NewZoneParams {
  x: number;
  y: number;
  /** `DEFAULT_ZONE_SIZE` without; at least `MIN_ZONE_SIZE`. */
  width?: number;
  height?: number;
  /** Named after its repo (or folder) without. */
  name?: string;
  /** `#rrggbb`; the least-used of `ZONE_COLORS` without. */
  color?: string;
  /** A tracker scope to bind it to at once, checked as `zone.setTracker` checks it. */
  tracker?: ZoneTracker;
  /** Whether Claude's trust screen is answered for its agents (`Zone.trustsFolder`); off without. Ignored for a group. */
  trustsFolder?: boolean;
  /** The board it goes on; the board last opened without. */
  boardId?: string;
}

/** A folder a zone was made for before, which Add zone offers again. */
export interface RecentFolder {
  /** Absolute: a repo's root, or a folder inside one. */
  path: string;
  /** Its folder name. */
  name: string;
  /** The branch checked out there, or null for a detached HEAD. */
  branch: string | null;
  /** When a zone was last made for it. */
  usedAt: string;
  /** Whether a zone on the board is bound to it now. */
  onBoard: boolean;
}

/** A GitHub repo gh can see, as Add zone offers it. */
export interface GitHubRepoSource {
  /** `owner/repo`, as GitHub spells it. */
  repo: string;
  name: string;
  description: string | null;
  /** A clone of it on this machine the daemon knows of (a zone's or a recent folder's), or null. */
  localPath: string | null;
  /** Where `zone.clone` would clone it: `<repos dir>/<owner>/<repo>`. */
  clonePath: string;
  /** Whether `localPath` is a copy `zone.findCopies` found, rather than one a zone, a recent folder or the managed folder has. */
  foundCopy: boolean;
  /** Whether a zone on the board is bound to its local clone. */
  onBoard: boolean;
}

/** What a repo's own checkout is on, and whether it holds uncommitted changes. */
export interface CheckoutState {
  /** The branch checked out, or null on a detached HEAD. */
  branch: string | null;
  /** The repo's default branch, or null when it can't be told. */
  defaultBranch: string | null;
  /** Whether the checkout has uncommitted changes, untracked files included. */
  dirty: boolean;
}

/** A folder the user picked, once the daemon has looked at it. */
export interface CheckedFolder {
  /** The folder, resolved: a repo's root, or a folder inside it. */
  path: string;
  /** The root of the git repo it is in, or null for a folder outside git. */
  repoRoot: string | null;
  /** The lowercase `owner/repo` of that repo's GitHub `origin`, or null when it has none. */
  gitHubRepo: string | null;
  /** The name a zone for it gets: the repo's, then the folder in it (`monorepo/apps/web`); a folder outside git's own. */
  name: string;
}

export type ZoneKind = 'repo' | 'folder' | 'unbound';

/**
 * How an unbound zone is bound: `repo` to an existing git repo, or a folder inside one; `project` to a new repo, made
 * by `git init` in an empty or new folder, with an empty first commit so worktrees can branch from it.
 */
export type ZoneBinding = 'repo' | 'project';

/** What each of `ZONE_COLORS` is called, for people who pick one by name, such as with a screen reader. */
export const ZONE_COLOR_NAMES: Readonly<Record<string, string>> = {
  '#4c6ef5': 'Blue',
  '#12b886': 'Teal',
  '#f59f00': 'Amber',
  '#e64980': 'Pink',
  '#7950f2': 'Violet',
  '#15aabf': 'Cyan',
  '#fa5252': 'Red',
  '#82c91e': 'Lime',
  '#fd7e14': 'Orange',
  '#40c057': 'Green',
  '#be4bdb': 'Grape',
  '#fcc419': 'Yellow',
  '#339af0': 'Sky',
  '#a0785a': 'Brown',
  '#748ffc': 'Periwinkle',
  '#495057': 'Graphite',
};

/** Zone tints, handed out least-used first so neighbouring zones differ. The first eight are the original palette. */
export const ZONE_COLORS = Object.keys(ZONE_COLOR_NAMES);

/** The fill opacity a zone's slider offers, in percent: 0 is outline only. */
export const ZONE_FILL_OPACITY = { min: 0, max: 40, step: 2 } as const;

/** Whether `value` is a fill opacity a zone can have: a whole step of `ZONE_FILL_OPACITY`. */
export function validZoneFillOpacity(value: unknown): value is number {
  const { min, max, step } = ZONE_FILL_OPACITY;
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max && value % step === 0;
}

/** An agent a fold or an unfold left as it was. */
export interface ZoneFoldLeft {
  sessionId: string;
  name: string;
  /** The reason alone, to show beside its name: "it is mid-turn: finish its turn first", "its worktree is gone". */
  why: string;
}

/** What folding a zone did: the agents it paused (by session id), and those it could not, which stay live. */
export interface ZoneFoldResult {
  zone: Zone;
  paused: string[];
  kept: ZoneFoldLeft[];
}

/**
 * What unfolding a zone did: the agents it woke (by session id; none unless asked), and those its fold paused that
 * would not wake when asked, still paused.
 */
export interface ZoneUnfoldResult {
  zone: Zone;
  woken: string[];
  asleep: ZoneFoldLeft[];
}

/** A zone's settings. */
export interface ZoneSettings {
  codexBypassHookTrust: boolean;
  trustsFolder: boolean;
  boardMcp: boolean;
  /** An account in use, of its own CLI. */
  claudeAccount: string;
  codexAccount: string;
  gateCommand: string | null;
  spacing: ArrangeSpacing;
  /** Set kind by kind: a kind not given keeps what it had. */
  placements: Partial<ArrangePlacements>;
  layoutMode: ZoneLayoutMode;
  layoutRule: ZoneLayoutRule;
}

/**
 * How a zone lays out what it holds (`Zone.layoutMode`): `free`, each tile where it was put; `shelves`, its work drawn
 * as stacks on To do, Doing, Waiting and Done shelves under a head row of its leads and shells; `clusters`, each unit of
 * work's tiles drawn together, what needs the user first. Free until the user (or an agent) picks.
 */
export const ZONE_LAYOUT_MODES = ['free', 'shelves', 'clusters'] as const;
export type ZoneLayoutMode = (typeof ZONE_LAYOUT_MODES)[number];

/**
 * How every zone in clusters draws them (`DaemonSettings.clusterLayout`): `islands`, each cluster's tiles in centred rows
 * in an outline that hugs them, kept where the user puts it, nothing re-sorting once anything is moved; `grid`, blocks up
 * to three tiles across packed in rows by status, a moved cluster snapped to the tile grid and pinned there.
 */
export const CLUSTER_STYLES = ['islands', 'grid'] as const;
export type ClusterStyle = (typeof CLUSTER_STYLES)[number];

/** Where a cluster was put, from where its zone's clusters start (under the head row, inside the zone's padding). */
export interface ClusterPlace {
  x: number;
  y: number;
  /** The user put it there: as islands, marked Placed; one the daemon kept only so nothing re-sorts has no mark. */
  byHand?: boolean;
}

/** A tile's slot in its cluster, in tile steps: across (`u`, in halves, as an island's centred rows sit) and down (`v`). */
export interface ClusterSlot {
  u: number;
  v: number;
}

/** What the user placed in a zone's clusters, in one cluster style. Clusters by their key, tiles by their session id. */
export interface ClusterPlaces {
  /**
   * Clusters kept where they are: as islands, every cluster once the user has moved anything (so nothing re-sorts),
   * those the user moved `byHand`; in a grid, only those pinned.
   */
  at: Record<string, ClusterPlace>;
  /** As islands: a cluster laid out by hand, each of its tiles' slots. */
  slots: Record<string, Record<string, ClusterSlot>>;
  /** In a grid: a cluster's tiles in the order the user put them. */
  order: Record<string, string[]>;
}

/** A zone's `ClusterPlaces`, one for each cluster style. */
export type ZoneClusterPlaces = Record<ClusterStyle, ClusterPlaces>;

/** Nothing placed. */
export const NO_CLUSTER_PLACES: ClusterPlaces = { at: {}, slots: {}, order: {} };

/**
 * The layout rule a zone keeps (`Zone.layoutRule`): `off`, each tile where it was put; `lanes`, a lane per ticket, its
 * leads and shells in a head row, laid out again as work comes and goes; `spine`, its lead at the left with its shells
 * under it and each ticket a band in columns to the right (`spine-layout.ts`). Off until the user (or an agent) picks.
 */
export const ZONE_LAYOUT_RULES = ['off', 'lanes', 'spine'] as const;
export type ZoneLayoutRule = (typeof ZONE_LAYOUT_RULES)[number];

/**
 * A zone's layout as the one picker offers it: a free zone with no rule (`free`), a rule it keeps (`lanes`, `spine`), or
 * a view (`shelves`, `clusters`). Each sets both `Zone.layoutMode` and `Zone.layoutRule` (`zoneLayoutChoiceFields`).
 */
export const ZONE_LAYOUT_CHOICES = ['free', 'spine', 'lanes', 'shelves', 'clusters'] as const;
export type ZoneLayoutChoice = (typeof ZONE_LAYOUT_CHOICES)[number];

/** The picker's choice for `zone`: its rule if it keeps one, else its layout mode. */
export function zoneLayoutChoiceOf(zone: Pick<Zone, 'layoutMode' | 'layoutRule'>): ZoneLayoutChoice {
  return zone.layoutRule === 'off' ? zone.layoutMode : zone.layoutRule;
}

/** Whether `layout` is a rule the zone keeps, which moves its tiles, rather than free or a view. */
export function isLayoutRule(layout: ZoneLayoutChoice): layout is Exclude<ZoneLayoutRule, 'off'> {
  return layout === 'lanes' || layout === 'spine';
}

/** The fields that make a zone laid out as `layout`. */
export function zoneLayoutChoiceFields(layout: ZoneLayoutChoice): { layoutMode: ZoneLayoutMode; layoutRule: ZoneLayoutRule } {
  return isLayoutRule(layout) ? { layoutMode: 'free', layoutRule: layout } : { layoutMode: layout, layoutRule: 'off' };
}

/** One window of plan usage, from a reading: how much of it is used, in percent, and when it resets. */
export interface UsageWindow {
  usedPercent: number;
  remainingPercent: number;
  /** ISO time; null when the reading didn't say. */
  resetsAt: string | null;
}

/** A window of a harness's plan, named by its length: which windows there are is the plan's to say. */
export interface HarnessUsageWindow extends UsageWindow {
  minutes: number;
  /** ISO time its figure was read, when that is before the reading's `readAt`: the newer reading left this window out. */
  readAt?: string;
}

/** The newest plan usage reading of one harness, its windows the shortest first. */
export interface HarnessUsage {
  harness: Harness;
  windows: HarnessUsageWindow[];
  /** When the newest reading was taken; a window it left out has its own, older `readAt`. */
  readAt: string;
  /** Whether it is too old, or one of its windows has reset since, to go by. */
  stale: boolean;
}

/** The length of Claude's two windows, in minutes. */
export const FIVE_HOUR_MINUTES = 5 * 60;
export const SEVEN_DAY_MINUTES = 7 * 24 * 60;

/**
 * A window's length as people say it: 300 minutes are 5 hours, 10080 are 7 days. Rounded, as Codex may give one a minute
 * short.
 */
export function usageWindowLength(minutes: number): { count: number; unit: 'minute' | 'hour' | 'day' } {
  if (minutes < 59) return { count: Math.max(1, Math.round(minutes)), unit: 'minute' };
  const hours = Math.round(minutes / 60);
  if (hours >= 24) return { count: Math.round(minutes / (24 * 60)), unit: 'day' };
  return { count: hours, unit: 'hour' };
}

/**
 * The newest plan usage readings, one per harness. Read from what agents' harnesses say as they run (Claude's status
 * line, Codex's rollout), never by asking anyone, so each is only as new as the last agent of its harness. The fields
 * beside `harnesses` are Claude's reading by itself: a window is null when no reading carried it, and both are with no
 * reading yet.
 */
export interface UsageReading {
  /**
   * Each harness with a reading, Claude first; empty with none yet. One with no agent on any board is left out while
   * another has some, so a board of one harness shows just that one.
   */
  harnesses: HarnessUsage[];
  /** Every harness with a reading, on a board or not: what usage pacing goes by (`usagePause`). */
  latest: HarnessUsage[];
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  /** When it was read; null with no reading yet. */
  readAt: string | null;
  /** Whether it is too old, or one of its windows has reset since, to go by: always true with no reading. */
  stale: boolean;
}

/** How old a usage reading may be before it is stale. */
export const USAGE_STALE_MS = 15 * 60_000;

/**
 * How far apart a zone's Tidy and an orchestrator's arrange in it put things: compact, normal (the gaps arrange always
 * had) or roomy. Each zone keeps its own; a new zone takes the default in the settings (`arrangeSpacing`).
 */
export const ARRANGE_SPACINGS = ['compact', 'normal', 'roomy'] as const;
export type ArrangeSpacing = (typeof ARRANGE_SPACINGS)[number];
/** The spacing a new zone takes until the settings say otherwise. */
export const DEFAULT_ARRANGE_SPACING: ArrangeSpacing = 'roomy';

/** A zone's issue tracker: a provider and a scope in it, such as Linear team `ACME`. */
export interface ZoneTracker {
  provider: TrackerProvider;
  /** The Linear team key, the GitHub `owner/repo`. */
  scope: string;
  /** Narrows the zone's issues to one project of the scope (a Linear project's ID); absent for all of the scope. */
  project?: string;
}

/** The issue an agent is linked to, as it was when linked. */
export type LinkedIssue = Pick<TrackerIssue, 'provider' | 'id' | 'title' | 'url'>;

/**
 * An issue card's data: the tracker issue as it was when the card was made. An agent linked to the same issue is drawn
 * fed by the card, along an "issue brief" flow edge.
 */
export type IssueCardData = Pick<TrackerIssue, 'provider' | 'id' | 'title' | 'url' | 'state'>;

/**
 * What is wrong with `data` as an issue card's, or undefined if it is one: a tracker provider, a non-empty ID, a title,
 * an https URL and a state. The daemon refuses a card that fails it; the app draws none.
 */
export function issueCardProblem(data: Record<string, unknown>): string | undefined {
  const owner = 'an issue card';
  if (!isTrackerProvider(data.provider)) return `${owner}'s provider must be a tracker provider`;
  for (const key of ['id', 'title', 'state'] as const) {
    const value = data[key];
    if (typeof value !== 'string' || (key === 'id' && value === '')) return `${owner}'s ${key} must be a string`;
  }
  if (typeof data.url !== 'string' || !isWebUrl(data.url)) return `${owner}'s url must be an https URL`;
  return undefined;
}

/** `data` as an issue card's, or undefined if it isn't one (see `issueCardProblem`). */
export function issueCardData(data: Record<string, unknown>): IssueCardData | undefined {
  if (issueCardProblem(data) !== undefined) return undefined;
  const { provider, id, title, url, state } = data as unknown as IssueCardData;
  return { provider, id, title, url, state };
}

export const DEFAULT_ZONE_SIZE = { width: 720, height: 480 };

/**
 * How the board slots session tiles in a zone (`board-layout.ts` is the one that does it; its tests pin these): a
 * tile, the padding round a zone's tiles, the gap between them, and the room above a row for subagent characters.
 */
export const TILE_SLOT = { width: 256, height: 136, padding: 20, gap: 16, perchRoom: 24 };

/** The Unsorted group's width when the daemon makes it: two tiles a row. */
export const UNSORTED_GROUP_WIDTH = 2 * TILE_SLOT.padding + 2 * TILE_SLOT.width + TILE_SLOT.gap;

/** Its height for `tileCount` tiles in rows of two, at least one row: what the board slots need. */
export function unsortedGroupHeight(tileCount: number): number {
  const rows = Math.ceil(Math.max(tileCount, 1) / 2);
  const rowStep = TILE_SLOT.perchRoom + TILE_SLOT.height + TILE_SLOT.gap;
  return TILE_SLOT.padding + TILE_SLOT.perchRoom + (rows - 1) * rowStep + TILE_SLOT.height + TILE_SLOT.gap + TILE_SLOT.padding;
}
export const MIN_ZONE_SIZE = { width: 240, height: 160 };

/** The most room a folded zone takes on the board: a chip, where its top left corner is. Its saved size stays as it was. */
export const FOLDED_ZONE_SIZE = { width: 260, height: 48 };

/**
 * The room a zone takes on the board: its saved size, or folded, its chip's, which is never wider than the zone, so
 * folding one puts it on no neighbour.
 */
export function drawnZoneSize(zone: Pick<Zone, 'folded' | 'width' | 'height'>): { width: number; height: number } {
  return zone.folded ? { width: Math.min(FOLDED_ZONE_SIZE.width, zone.width), height: FOLDED_ZONE_SIZE.height } : { width: zone.width, height: zone.height };
}

/** Where a zone sits on the board and how big it is. */
export interface ZoneLayout {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The kinds of board item. Each is drawn by its own node type on the board. An `agent-note` is a note an agent wrote
 * never one of the user's stickies. A `clock` is a schedule (`ClockData`). A `crew` is a running crew's card (`CrewCardData`),
 * which the board keeps. A `whiteboard` shows a whiteboard (`WhiteboardObjectData`). A `simulator` shows an Xcode simulator's live screen (`SimulatorItemData`).
 */
export const BOARD_ITEM_KINDS = ['sticky', 'text', 'shape', 'image', 'link', 'issue', 'agent-note', 'clock', 'document', 'plan', 'steps', 'queue', 'crew', 'todo', 'stages', 'done-line', 'simulator', 'whiteboard'] as const;
export type BoardItemKind = (typeof BOARD_ITEM_KINDS)[number];

/**
 * A non-session object on the board, such as a sticky note. Inside a zone its position is relative to the zone, so it
 * moves with it; outside every zone (`zoneId` null) it is a board position. On a huddle's board (`huddle` set) it is in
 * no zone and its position is on that board.
 */
export interface BoardItem {
  id: string;
  kind: BoardItemKind;
  /** The zone it sits in, or null. Always null on a huddle's board. */
  zoneId: string | null;
  /** The level it is on: the session id of the huddle chat whose own board holds it, or null for the main board. */
  huddle: string | null;
  /** The board it is on: on a huddle's board, its huddle chat's. */
  boardId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Stacking order among items: higher draws on top. */
  z: number;
  /**
   * Its angle in degrees, clockwise about its own centre, in [-180, 180): 0, straight, until the user rotates it. `x`,
   * `y`, `width` and `height` are its unrotated box.
   */
  rotation: number;
  /** What the kind needs, e.g. a sticky note's `StickyData`. */
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** `degrees` as an item's `rotation` keeps it: in [-180, 180), and a straight item at 0, never -0. */
export function normalisedAngle(degrees: number): number {
  const angle = (((degrees % 360) + 540) % 360) - 180;
  return angle === 0 ? 0 : angle;
}

/**
 * The colours a sticky note can be, the first by default. Stored in the note's data, so content rather than theme, as
 * zones' `ZONE_COLORS` are.
 */
export const STICKY_COLORS = [
  { name: 'Yellow', value: '#fff3a3' },
  { name: 'Orange', value: '#ffd8a8' },
  { name: 'Pink', value: '#fcc2d7' },
  { name: 'Violet', value: '#d0bfff' },
  { name: 'Blue', value: '#a5d8ff' },
  { name: 'Green', value: '#b2f2bb' },
  { name: 'Grey', value: '#e9ecef' },
  { name: 'White', value: '#ffffff' },
] as const;

/** The most characters a sticky note's text may have. */
export const MAX_STICKY_TEXT = 20_000;
/** The most an item's `data` may take, encoded as JSON, in bytes. */
export const MAX_ITEM_DATA_BYTES = 64 * 1024;

/** A new sticky note's size. */
export const STICKY_SIZE = { width: 200, height: 200 };

/** A sticky note's `data`. */
export interface StickyData {
  /** Markdown: bold, italics, lists and links. */
  text: string;
  /** `#rrggbb`, one of the presets. */
  color: string;
}

/** A new agent note's width, and the least height it starts at. */
export const AGENT_NOTE_SIZE = { width: 272, height: 120 };
/** The tallest an agent note grows to show its text: past it, it scrolls. The user can resize it taller. */
export const MAX_AGENT_NOTE_HEIGHT = 480;
/** How wide the agent's face beside an agent note's bubble is, with the gap to the bubble's tail, px. */
export const AGENT_NOTE_FACE_WIDTH = 38;
/** The least an agent note can be resized to: its face, its bubble's first line, a line of text and its footer still fit. */
export const MIN_AGENT_NOTE_SIZE = { width: 200 + AGENT_NOTE_FACE_WIDTH, height: 96 };
/** The most lines an agent can ask its note to show (`note add --lines`); past its budget the text fades into a chip. */
export const MAX_AGENT_NOTE_LINES = 40;
/** Whether `value` is a line budget an agent note can show: a whole number of lines, 1 to `MAX_AGENT_NOTE_LINES`. */
export const isLineBudget = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_AGENT_NOTE_LINES;
/** The most an agent note can be resized to, by hand or `note edit --size`: a few lane slots wide, and a few screenfuls of text tall. */
export const MAX_AGENT_NOTE_SIZE = { width: 1200, height: 3 * MAX_AGENT_NOTE_HEIGHT };

/** The agent that wrote an agent note, as it was then: the note still says who wrote it once its tile has gone. */
export interface AgentNoteAuthor {
  sessionId: string;
  name: string;
  harness: Harness;
  /** What its badge calls it, as `orchestrator` or `reviewer`; null for nothing. */
  role: string | null;
}

/**
 * The kinds of item on a whiteboard (ADR-0035). The first four have the board item's own `data`; a `connector` joins two
 * others (`WhiteboardConnectorData`), a `pen` is a stroke (`WhiteboardPenData`), a `section` a titled frame, an `agent` a
 * chip naming one, and the last three are blocks kept as their source (`WhiteboardBlockData`).
 */
export const WHITEBOARD_ITEM_KINDS = ['shape', 'sticky', 'text', 'image', 'connector', 'pen', 'section', 'agent', 'mermaid', 'markdown', 'code'] as const;
export type WhiteboardItemKind = (typeof WHITEBOARD_ITEM_KINDS)[number];
/** The kinds that keep a source, and may be the `parent` of the shapes made from it. */
export const WHITEBOARD_BLOCK_KINDS = ['mermaid', 'markdown', 'code'] as const satisfies readonly WhiteboardItemKind[];

/** A whiteboard's limits: all of them checked before any of a change is applied. An item's data has `MAX_ITEM_DATA_BYTES`. */
export const MAX_WHITEBOARDS = 1_000;
export const MAX_WHITEBOARD_ITEMS = 2_000;
export const MAX_WHITEBOARD_BYTES = 8 * 1024 * 1024;
export const MAX_WHITEBOARD_OPS = 1_000;
export const MAX_PEN_POINTS = 2_000;
export const MAX_PEN_THICKNESS = 64;
export const MAX_WHITEBOARD_TITLE = 200;
/** The most bytes an image an agent puts on a whiteboard may have: its base64 goes in one message. */
export const MAX_WHITEBOARD_IMAGE_BYTES = 10 * 1024 * 1024;
/** The most the image files of one whiteboard may come to, each counted once, with those its history could bring back. */
export const MAX_WHITEBOARD_IMAGES_BYTES = 100 * 1024 * 1024;
/** How long a whiteboard that is neither a huddle's tab nor on the board is kept. */
export const WHITEBOARD_KEPT_DAYS = 30;
/** The size a whiteboard's object on the board starts at. */
export const WHITEBOARD_OBJECT_SIZE = { width: 640, height: 400 } as const;

/** The `data` of a whiteboard's object on the board: the whiteboard is its own, kept apart. */
export interface WhiteboardObjectData {
  whiteboardId: string;
}

/** Who wrote something on a whiteboard: the user, or an agent as it was then. The daemon says, never the caller. */
export type WhiteboardWho = { kind: 'user' } | ({ kind: 'agent' } & AgentNoteAuthor);

/** One end of a whiteboard's connector: an item of the same whiteboard, and the side of it. */
export interface WhiteboardConnectorEnd {
  id: string;
  side: ConnectorSide;
}
export interface WhiteboardConnectorData extends ConnectorLook {
  from: WhiteboardConnectorEnd;
  to: WhiteboardConnectorEnd;
}
export interface WhiteboardPenData {
  /** The stroke's points, each `[x, y]` from its item's top left corner. */
  points: [number, number][];
  /** `#rrggbb`, or null for the theme's ink. */
  color: string | null;
  thickness: number;
}
export interface WhiteboardSectionData {
  title: string;
  color: string | null;
}
export interface WhiteboardAgentData {
  sessionId: string;
  /** Its name; once it has gone, the one it had when its chip was made. */
  name: string;
}
/** A block's source, kept as text: whatever draws it treats it as hostile. */
export interface WhiteboardBlockData {
  source: string;
  /** A code block's: its language, the path it came from (a label, never opened), and its first line's number there. */
  language?: string;
  path?: string;
  startLine?: number;
}

/**
 * Left on an item that one writer removed, or tried to, while another was editing it: it was kept. The next change to it
 * by anyone who has read change `change` clears it.
 */
export interface WhiteboardMark {
  /** `removed` when it had gone and the edit put it back; `kept` when the remove was not done. */
  what: 'removed' | 'kept';
  /** Who removed it, or tried to, and when. */
  by: WhiteboardWho;
  at: string;
  /** The change that marked it. */
  change: number;
}

export interface WhiteboardItem {
  id: string;
  kind: WhiteboardItemKind;
  /** Its unrotated box on the whiteboard; a connector's is all 0, as its ends place it. */
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  rotation: number;
  /** The block it was made from, if any. One that has since gone counts as none. */
  parent: string | null;
  data: Record<string, unknown>;
  madeBy: WhiteboardWho;
  madeAt: string;
  changedBy: WhiteboardWho;
  changedAt: string;
  /** The last change to it. */
  changed: number;
  mark: WhiteboardMark | null;
}

/** A sheet agents and the user draw on together: a tab in a huddle, an object on the board, or both. */
export interface Whiteboard {
  id: string;
  title: string;
  /** The session id of the huddle chat it is a tab of, if any. */
  huddle: string | null;
  /** Its object on the board, if it has one. */
  itemId: string | null;
  /** How many items are drawn on it, connectors included: not a Mermaid block that shapes stand in for, or a line to it. */
  items: number;
  /** Its last change's number; 0 for none yet. */
  change: number;
  madeBy: WhiteboardWho;
  createdAt: string;
  updatedAt: string;
  /** Since when it has been in no huddle and not on the board: `WHITEBOARD_KEPT_DAYS` later it goes. Null while it is. */
  unplacedAt: string | null;
}

/** A whiteboard as read: everything on it, lowest first. */
export interface WhiteboardView {
  whiteboard: Whiteboard;
  items: WhiteboardItem[];
}

/** The fields an add or an edit gives an item; an edit only those it changes, `data` merged into the item's. */
export interface WhiteboardItemFields {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  z?: number;
  rotation?: number;
  parent?: string | null;
  data?: Record<string, unknown>;
}

/**
 * One step of a change. An add without a place goes below everything, and without a size takes its kind's. `as` names an
 * added item for the later steps of the same change, as a connector's end. `rename` sets the whiteboard's title.
 */
export type WhiteboardOp =
  | ({ op: 'add'; kind: WhiteboardItemKind; id?: string; as?: string } & WhiteboardItemFields)
  | ({ op: 'edit'; id: string } & WhiteboardItemFields)
  | { op: 'remove'; id: string }
  | { op: 'rename'; title: string };

/** The most items a change in the history names as touched: its counts say how many there were. */
export const MAX_WHITEBOARD_TOUCHED = 50;
/** How many changes `whiteboard.history` gives at once: fewer, and there are none before them. */
export const WHITEBOARD_HISTORY_PAGE = 100;

/** An item a change added, edited or removed. */
export interface WhiteboardTouched {
  id: string;
  what: 'added' | 'edited' | 'removed';
  kind: WhiteboardItemKind;
  /** The first line of what it says now, or said as it was last removed, cut short; empty for one with no words. */
  name: string;
}

/** A change in a whiteboard's history. */
export interface WhiteboardChange {
  change: number;
  by: WhiteboardWho;
  at: string;
  /** The title it gave the whiteboard; null if it gave none. */
  title: string | null;
  /** How many items it added, edited and removed. */
  added: number;
  edited: number;
  removed: number;
  /** The first MAX_WHITEBOARD_TOUCHED of those items; none once the history has let go of what the change did. */
  touched: WhiteboardTouched[];
  /** How many items it was to remove were kept, as someone else had changed them. */
  kept: number;
  /** The change it undid, and the one that undid it, leaving nothing of it. */
  undoes: number | null;
  undoneBy: number | null;
  /** Whether undoing it would do anything, as the whiteboard is now: false for one undone, too old, or all changed since. */
  undoable: boolean;
}

/** What someone else did to an item since the writer last read. */
export interface WhiteboardOther {
  id: string;
  /** The item now; null once it has gone. */
  item: WhiteboardItem | null;
  by: WhiteboardWho;
  change: number;
}

/** What a change, or an undo, did. */
export interface WhiteboardChanged {
  whiteboard: Whiteboard;
  /** Its number; null when there was nothing to do, as when every item it removed had gone. */
  change: number | null;
  /** The last change its writer has now read, to give as `seen` next; null when it must read first. */
  seen: number | null;
  /** The items it added or changed, as they are now. */
  items: WhiteboardItem[];
  removed: string[];
  /** The ids of the items added with `as`, by that name. */
  names: Record<string, string>;
  /** The items it was to remove that were kept, as someone else changed them since `seen`. */
  kept: WhiteboardOther[];
  /** The items it edited that someone else had removed since `seen`: put back, and marked. */
  putBack: string[];
  /** What others changed since `seen`. */
  others: WhiteboardOther[];
  /** The title someone else gave it since `seen`, if any did. */
  retitledBy: WhiteboardWho | null;
  /** What an undo left as it is, each with why. */
  left: { id: string | null; why: string }[];
  /**
   * What the undo history let go of to make room for it: every change up to `changes`, if any, which can't be undone now,
   * and the pictures that the changes in `pictures` removed, which their undo no longer brings back.
   */
  dropped: { changes: number | null; pictures: number[] };
}

/** An agent note's `data`. Keys a later use adds, such as the question an answer answers, are kept. */
export interface AgentNoteData {
  /** Markdown: bold, italics, inline code, lists and links. */
  text: string;
  agent: AgentNoteAuthor;
  /** When its agent last wrote it, ISO 8601. */
  writtenAt: string;
  /** Whether the user has changed its text since its agent last wrote it. */
  editedByUser: boolean;
  /** For an answer: what the user asked. */
  asked?: string;
  /**
   * The session of the agent a note an orchestrator wrote is about (its cluster's implementer, or the tile it was put
   * beside): the board tethers the note to that tile, not to its author's. Absent, it tethers to its author.
   */
  about?: string;
  /** For an Ask Claude answer: the changes to the diagram it suggests, drawn as ghosts until accepted or dismissed. */
  suggestions?: SuggestedEdit[];
  /**
   * How many lines of its text it shows, as its agent asked (`note add --lines`), 1 to `MAX_AGENT_NOTE_LINES`: past
   * them, the text fades into a "↓ N more lines" chip. Null or absent, it shows all its text. A size the user gives it
   * (`userSized`) wins over it.
   */
  lines?: number | null;
  /** The agent that held it before it was passed to `agent` (`orchestrator.passItem`), as it was then. */
  passedFrom?: AgentNoteAuthor;
}

/**
 * One change an Ask Claude answer suggests to the diagram it was asked about: new shapes and arrows, drawn dashed on the
 * board until the user accepts it (they become real, as one undo step) or dismisses it.
 */
export interface SuggestedEdit {
  /** Its number on the board, from 1. */
  id: string;
  /** A few words: "Outbox". */
  title: string;
  shapes: SuggestedShape[];
  arrows: SuggestedArrow[];
}

/** A shape a suggestion adds, on the board: its top-left and size in board px. */
export interface SuggestedShape {
  /** What its suggestion's arrows call it. */
  key: string;
  shape: ShapeType;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An end of a suggested arrow: an object already on the board, or one of its suggestion's shapes, by key. */
export type SuggestedEnd = { object: { type: ConnectorEndType; id: string } } | { shape: string };

export interface SuggestedArrow {
  from: SuggestedEnd;
  to: SuggestedEnd;
  label: string;
}

/** The most suggestions one answer keeps, and shapes and arrows one suggestion keeps; the rest are dropped. */
export const MAX_SUGGESTIONS = 6;
export const MAX_SUGGESTED_SHAPES = 6;
export const MAX_SUGGESTED_ARROWS = 8;

/**
 * A selection as an Ask Claude agent reads it: its objects (`nodes`, each with a short id such as `n1`, its kind, text
 * and box in board px from the selection's top-left), the arrows between them (`edges`), and the zones they are in.
 */
export interface SelectionDiagram {
  nodes: SelectionNode[];
  edges: SelectionEdge[];
  groups: SelectionGroup[];
}

export interface SelectionNode {
  id: string;
  /** A board item's kind (`shape`, `sticky`, `text`…), or `agent`, `shell` or `zone`. */
  kind: string;
  /** For a shape, which. */
  shape?: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectionEdge {
  from: string;
  to: string;
  label?: string;
}

export interface SelectionGroup {
  name: string;
  /** The ids of the nodes in it. */
  nodes: string[];
}

/** A place on the board: in a zone (relative to it), loose (null), or on a huddle's own board (`huddle`, in no zone). */
export interface BoardPlace {
  zoneId: string | null;
  x: number;
  y: number;
  /** The huddle chat's session id, on whose own board it is; the main board without. */
  huddle?: string | null;
  /** The board it is on, when known: a loose place's is its tile's. */
  boardId?: string;
}

/** `master.start`'s: the harness (`claude` by default) and model (`opus` for Claude by default) of a new master. */
export interface StartMasterParams extends TerminalSize {
  harness?: Harness;
  model?: string;
}

/**
 * Ask Claude about a selection: what the user asked, the agent to start, the selection as a picture and a diagram, and
 * where the answer goes.
 */
export interface AskSelectionParams extends TerminalSize {
  /** What to look at: "Review this architecture: risks, gaps, alternatives." */
  question: string;
  /** `claude` by default. */
  harness?: Harness;
  model?: string;
  /** Its role, as `SpawnAgentParams.role`: `architect` by default. */
  role?: string;
  /** The zone the selection is in, whose repo it may read; null for none. */
  zoneId: string | null;
  /**
   * Start it in its zone's repo, the user's checkout, read-only (Claude in plan mode, Codex in its read-only sandbox);
   * else, or with no repo there, in the ask's own folder, outside git. Either way it has no worktree or branch.
   */
  readRepo: boolean;
  /** Ask it to suggest edits, drawn on the diagram as ghosts. */
  suggest: boolean;
  diagram: SelectionDiagram;
  /** The board object each node in `diagram` is, by its id there. */
  objects: Record<string, { type: ConnectorEndType; id: string }>;
  /** The selection's top-left on the board: `diagram`'s (0, 0). */
  origin: { x: number; y: number };
  /** The selected objects alone, drawn as a PNG the app left in `images/incoming`; it is moved away. */
  picturePath: string;
  /** How many of the picture's pixels to a board px: 2 unless the selection was too large to draw that big. */
  pictureScale?: number;
  /** The node the answer's arrow leaves, by its id in `diagram`: the one nearest the note. */
  anchor: string;
  /** Where the answer note goes, its top-left. */
  note: BoardPlace;
  /** Where the agent's tile goes, under the note. */
  tile: BoardPlace;
}

/** The largest image the board takes, in bytes. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * The folder under the data dir where an image pasted into an agent's composer is kept, as `<sha256>.<ext>`, for the
 * agent to read. Not the image store: nothing on the board shows it, so a sweep would take it.
 */
export const PASTED_IMAGES_DIR = 'pasted-images';

/**
 * The image formats the store keeps, by file extension. SVG is left out: it can carry script. `ico` is for link cards'
 * favicons; the board takes the others.
 */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'gif', 'webp', 'ico'] as const;
export type ImageExtension = (typeof IMAGE_EXTENSIONS)[number];

/** An image in the daemon's image store, found by the SHA-256 of its bytes. */
export interface ImageRef {
  /** Lowercase hex. */
  sha256: string;
  ext: ImageExtension;
}

/** An image item's `data`: the stored bytes it shows. */
export type ImageData = ImageRef;

/** A tracker issue's or pull request's state, as a link card shows it. */
export interface LinkStatus {
  kind: 'issue' | 'pr';
  /** `ACME-49`, `#34`. */
  id: string;
  /** Its workflow state: `In Progress`, `Open`, `Merged`. */
  state: string;
}

/**
 * A link card's `data`. Only `url` is there at first; the daemon fills in the rest when it has fetched the page, if it
 * can. A page that gives no title leaves the card showing the bare URL.
 */
export interface LinkData {
  /** An https URL. */
  url: string;
  title?: string;
  /** The URL's host, without `www.`. */
  domain?: string;
  /** The page's icon, kept in the image store. */
  favicon?: ImageRef;
  /** For a URL of an issue or pull request in a tracker a zone is bound to. */
  status?: LinkStatus;
}

/** The longest URL a link card takes. */
export const MAX_LINK_URL = 2048;

/** The text sizes of a text item, and the text inside a shape: a heading 1, a heading 2 and body text. */
export const TEXT_SIZES = ['h1', 'h2', 'body'] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
/** The font sizes the text style bar offers, px. */
export const TEXT_FONT_SIZES = [12, 14, 16, 20, 24, 32, 48, 64, 96] as const;
/** The smallest and largest font size a text item may have, px. */
export const MIN_TEXT_FONT_SIZE = 8;
export const MAX_TEXT_FONT_SIZE = 200;
/** The font size each `size` was drawn at before text items had a `fontSize`, px. */
export const LEGACY_TEXT_FONT_SIZES: Record<TextSize, number> = { h1: 44, h2: 28, body: 16 };
/** The font size the heading 1, heading 2 and body presets set, px. */
export const TEXT_PRESET_FONT_SIZES: Record<TextSize, number> = { h1: 32, h2: 24, body: 16 };
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

/** The most characters a text item's, or a shape's, text may have. */
export const MAX_TEXT_LENGTH = 20_000;

/**
 * The theme's colours a shape's outline and text, a text item or a connector can be, in the picker's order: the theme's
 * accent, its text (Ink) and muted text (Grey), then its palette's hues. An item stores the slot, and the board draws it
 * in the theme it shows, so switching theme recolours it.
 */
export const COLOR_SLOTS = ['accent', 'ink', 'grey', 'red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'blue', 'violet', 'pink'] as const;
export type ColorSlot = (typeof COLOR_SLOTS)[number];

/**
 * What each slot is in the light theme, stored as an item's `#rrggbb` beside its slot, so an app or daemon from before
 * slots still reads it. The colours from before slots are these, so one stored without a slot is read as its slot.
 */
export const SLOT_COLORS: Record<ColorSlot, string> = {
  accent: '#364fc7',
  ink: '#2b2a27',
  grey: '#6f6a60',
  red: '#c92a2a',
  orange: '#d9480f',
  yellow: '#c16400',
  green: '#2f9e44',
  teal: '#087f5b',
  cyan: '#0c8599',
  blue: '#3b5bdb',
  violet: '#6741d9',
  pink: '#c2255c',
};

/**
 * The fills a shape can have, in the picker's order: the tile's own colour, then the slots tinted into it. A shape may
 * also have none (`fill` null).
 */
export const FILL_SLOTS = ['tile', 'accent', 'yellow', 'green', 'teal', 'cyan', 'blue', 'violet', 'pink', 'red', 'orange'] as const;
export type FillSlot = (typeof FILL_SLOTS)[number];

/** A fill slot's stored `#rrggbb`: the fills from before slots for theirs (White for the tile's), else its light tint. */
export const FILL_SLOT_COLORS: Record<FillSlot, string> = {
  tile: '#ffffff',
  accent: '#dfe3f6',
  yellow: '#fff3bf',
  green: '#d3f9d8',
  teal: '#d7ebe5',
  cyan: '#d8ebef',
  blue: '#d0ebff',
  violet: '#e7e1f9',
  pink: '#ffdeeb',
  red: '#f6dddd',
  orange: '#f9e2d9',
};

const slotOf = <Slot extends string>(colors: Record<Slot, string>, color: string): Slot | null =>
  (Object.keys(colors) as Slot[]).find((slot) => colors[slot] === color.toLowerCase()) ?? null;

/** The slot a colour stored without one stands for, or null for a fixed colour: one that is no slot's. */
export const colorSlotOf = (color: string): ColorSlot | null => slotOf(SLOT_COLORS, color);
export const fillSlotOf = (color: string): FillSlot | null => slotOf(FILL_SLOT_COLORS, color);

/** A text item's `data`: free text with no background. */
export interface TextData {
  text: string;
  /** The size before `fontSize`; an item without a `fontSize` takes the one its `size` was drawn at. */
  size: TextSize;
  /**
   * px, from `MIN_TEXT_FONT_SIZE` to `MAX_TEXT_FONT_SIZE`. It wins over `size`, which is left as it was when a font
   * size is picked: read `fontSize`, and `size` only for an item that has none.
   */
  fontSize: number;
  /** The height the user dragged the box to, px, which it is never shorter than; 0 when it is as tall as its text. */
  minHeight: number;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
  /** `#rrggbb`: `colorSlot`'s, or a fixed colour. */
  color: string;
  /**
   * The theme colour it is drawn in, or null for `color` as it is. Missing in one saved before slots, which reads it
   * from `color` (`colorSlotOf`).
   */
  colorSlot: ColorSlot | null;
  /**
   * False while the text sizes its own width as it is typed; true once the user has resized it, when the width stays
   * and the text wraps.
   */
  wrap: boolean;
}

/**
 * The kinds of shape, in the picker's order: flowchart, architecture and UML. The first four are the shapes
 * from before, under their old names. One stored with a kind this list lacks (a newer app's) draws as a rectangle, and
 * keeps its kind through edits that don't change it.
 */
export const SHAPE_TYPES = [
  'rectangle',
  'rounded',
  'ellipse',
  'diamond',
  'terminator',
  'input-output',
  'predefined-process',
  'document',
  'multi-document',
  'manual-input',
  'delay',
  'preparation',
  'loop-limit',
  'off-page',
  'circle-connector',
  'database',
  'queue',
  'storage',
  'cloud',
  'server',
  'browser',
  'mobile',
  'user',
  'service',
  'external-system',
  'load-balancer',
  'cache',
  'lock',
  'container',
  'note',
  'class',
  'interface-box',
  'component',
  'package',
  'interface',
  'actor',
  'use-case',
  'lifeline',
  'state',
  'start',
  'end',
  'choice',
  'fork-join',
] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];

/** The stroke widths of a shape, px; 0 is no outline. */
export const SHAPE_STROKE_WIDTHS = [1, 2.5, 4] as const;

/** A shape's `data`. Its text is centred in it. */
export interface ShapeData {
  shape: ShapeType;
  /** `#rrggbb`, or null for none. */
  fill: string | null;
  /**
   * The theme colour the fill is drawn in, or null for `fill` as it is. Each slot is missing in a shape saved before
   * slots, which reads it from its colour (`fillSlotOf`, `colorSlotOf`).
   */
  fillSlot: FillSlot | null;
  /** `#rrggbb`. */
  stroke: string;
  strokeSlot: ColorSlot | null;
  strokeWidth: number;
  dashed: boolean;
  text: string;
  textSize: TextSize;
  /** The font size in px, or null for the one `textSize` stands for. */
  fontSize: number | null;
  bold: boolean;
  /** Which side the text lines up to. */
  align: TextAlign;
  /** Set in the mono font, for code. */
  mono: boolean;
  /**
   * A class's (or a box interface's) sections under its name, which is `text`, each divided from the one above by a
   * rule. Empty for a kind of shape without them.
   */
  attributes: string;
  methods: string;
  /** `#rrggbb`. */
  textColor: string;
  textColorSlot: ColorSlot | null;
}

/** The sections a shape may have under its text, as keys of its data, in the order they are drawn. */
export const SHAPE_SECTIONS = ['attributes', 'methods'] as const;
export type ShapeSection = (typeof SHAPE_SECTIONS)[number];
/** The kinds of shape that have `SHAPE_SECTIONS` under their name: a class and a box interface. */
export const SECTIONED_SHAPES: readonly ShapeType[] = ['class', 'interface-box'];

/** A new shape's data, as the board draws one dropped from its toolbar: Accent on the tile, a class's sections in mono. */
export const newShapeData = (shape: ShapeType): ShapeData => ({
  shape,
  fill: FILL_SLOT_COLORS.tile,
  fillSlot: 'tile',
  stroke: SLOT_COLORS.accent,
  strokeSlot: 'accent',
  strokeWidth: SHAPE_STROKE_WIDTHS[1],
  dashed: false,
  text: '',
  textSize: 'h2',
  fontSize: null,
  bold: true,
  align: 'center',
  mono: SECTIONED_SHAPES.includes(shape),
  attributes: '',
  methods: '',
  textColor: SLOT_COLORS.ink,
  textColorSlot: 'ink',
});

/**
 * A new board item. Its `z` is above every other item's. A client may pick its `id` (letters, digits and `-`, at most
 * 64), so it can show the item before the daemon answers; otherwise the daemon picks one.
 */
export interface CreateItemParams {
  id?: string;
  kind: BoardItemKind;
  zoneId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Its angle, straight (0) if not given. */
  rotation?: number;
  /** The huddle chat whose own board it goes on (with `zoneId` null), or the main board if not given. */
  huddle?: string | null;
  /** The board it goes on, off a huddle's board: its zone's, else the board last opened, if not given. */
  boardId?: string;
  data: Record<string, unknown>;
}

/**
 * A change to a board item: only the fields given change, and `data`'s keys are merged into its data. Moving it to
 * another zone (or out of every zone, with null) without `x` and `y` keeps it where it is on the board. Moving it to
 * another level (`huddle`) takes both `x` and `y`, on the board it goes to: one board's positions mean nothing on
 * another's.
 */
export type UpdateItemParams = { id: string } & Partial<Omit<BoardItem, 'id' | 'kind' | 'boardId' | 'createdAt' | 'updatedAt'>>;

/**
 * Which board's items `item.list` lists: with none, the main board's; with `huddle`, that huddle chat's own board's.
 * `allBoards` lists every level's, for the daemon's own hosts only.
 */
export interface ListItemsParams {
  huddle?: string;
  allBoards?: boolean;
}

/** The kinds of board object a connector can end on. Each id is that object's own: a zone's, an item's, a session's. */
export const CONNECTOR_END_TYPES = ['zone', 'item', 'agent', 'shell', 'external'] as const;
export type ConnectorEndType = (typeof CONNECTOR_END_TYPES)[number];
/** The side of an object a connector leaves or arrives at: where the hover handle it was dragged from or onto sits. */
export const CONNECTOR_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type ConnectorSide = (typeof CONNECTOR_SIDES)[number];
export const CONNECTOR_STYLES = ['straight', 'elbow', 'curved'] as const;
export type ConnectorStyle = (typeof CONNECTOR_STYLES)[number];
/**
 * What a line can end in: nothing, an open arrow, a dot, or one of a class diagram's ends (a hollow triangle, a hollow
 * diamond, a filled diamond).
 */
export const CONNECTOR_LINE_ENDS = ['none', 'arrow', 'dot', 'triangle', 'diamond', 'filled-diamond'] as const;
export type ConnectorLineEnd = (typeof CONNECTOR_LINE_ENDS)[number];
/** The most characters a connector's label, or a label at one of its ends, may have. */
export const MAX_CONNECTOR_LABEL = 500;

/**
 * A bend a connector's or flow edge's line passes through: how far it is, on the board, from the middle of the line's
 * two ends (where they meet their objects). So a line whose objects move together keeps its shape, and one whose end
 * moves stretches with it.
 */
export interface EdgePoint {
  x: number;
  y: number;
  /**
   * Set on a curve's one point when it is its bow: the curve is drawn bowed through it. A curve's one point kept
   * without it is a bend from before bows, drawn through it as it always was.
   */
  bow?: true;
}
/** The most bends a line may have. */
export const MAX_EDGE_POINTS = 32;

/** One end of a connector: the object it is fixed to, and the side of it. */
export interface ConnectorEnd {
  type: ConnectorEndType;
  id: string;
  side: ConnectorSide;
}

/**
 * An annotation arrow or line between two board objects. It carries nothing: a flow edge (M2) is the link that
 * delivers an agent's output. It is deleted with either object.
 */
export interface Connector {
  id: string;
  from: ConnectorEnd;
  to: ConnectorEnd;
  style: ConnectorStyle;
  /** What the line ends in at `from`, and at `to`. */
  startEnd: ConnectorLineEnd;
  endEnd: ConnectorLineEnd;
  /** Whether the line is drawn dashed; its ends stay solid. */
  dashed: boolean;
  /** `#rrggbb`, or null for the theme's neutral line. */
  color: string | null;
  /** The text on the middle of the line; empty for none. */
  label: string;
  /** The text by the line's `from` end, and by its `to` end, such as a multiplicity (`0..*`) or a role; empty for none. */
  startLabel: string;
  endLabel: string;
  /** The bends its line passes through, from `from` to `to`; none for the style's own path between its ends. */
  points: EdgePoint[];
  createdAt: string;
  updatedAt: string;
}

/** The fields of a connector that are its look and its labels: what a client can give it beyond its ends and bends. */
export type ConnectorLook = Pick<Connector, 'style' | 'startEnd' | 'endEnd' | 'dashed' | 'color' | 'label' | 'startLabel' | 'endLabel'>;

/**
 * What a connector is drawn as when made without a say in its look: a solid curved line, an arrow at `to`, the theme's
 * neutral, and no labels.
 */
export const DEFAULT_CONNECTOR_LOOK = {
  style: 'curved',
  startEnd: 'none',
  endEnd: 'arrow',
  dashed: false,
  color: null,
  label: '',
  startLabel: '',
  endLabel: '',
} as const satisfies ConnectorLook;

/** The ends and dash of a class diagram's relation: one pick sets all three. */
export type RelationLook = Pick<ConnectorLook, 'startEnd' | 'endEnd' | 'dashed'>;

export interface Relation {
  id: 'association' | 'directed' | 'inheritance' | 'realisation' | 'dependency' | 'aggregation' | 'composition';
  label: string;
  /** Which way it reads, from `from` to `to`, where that is not plain. */
  reads?: string;
  look: RelationLook;
}
export type RelationId = Relation['id'];

/**
 * The relations of a class diagram, as a connector's ends and dash. The line is drawn the way the relation reads, from
 * `from` to `to`: a child to its parent, a client to what it uses, a whole to its parts.
 */
export const RELATIONS: readonly Relation[] = [
  { id: 'association', label: 'Association', look: { startEnd: 'none', endEnd: 'none', dashed: false } },
  { id: 'directed', label: 'Directed', look: { startEnd: 'none', endEnd: 'arrow', dashed: false } },
  { id: 'inheritance', label: 'Inheritance', reads: 'child → parent', look: { startEnd: 'none', endEnd: 'triangle', dashed: false } },
  { id: 'realisation', label: 'Realisation', reads: 'class → interface', look: { startEnd: 'none', endEnd: 'triangle', dashed: true } },
  { id: 'dependency', label: 'Dependency', reads: 'user → used', look: { startEnd: 'none', endEnd: 'arrow', dashed: true } },
  { id: 'aggregation', label: 'Aggregation', reads: 'whole → part', look: { startEnd: 'diamond', endEnd: 'none', dashed: false } },
  { id: 'composition', label: 'Composition', reads: 'whole → part', look: { startEnd: 'filled-diamond', endEnd: 'none', dashed: false } },
];

/** The relation a connector's ends and dash are, as drawn; none for ends of its own. */
export const relationOf = (look: RelationLook): RelationId | undefined =>
  RELATIONS.find((relation) => relation.look.startEnd === look.startEnd && relation.look.endEnd === look.endEnd && relation.look.dashed === look.dashed)?.id;

/**
 * A new connector. A client may pick its `id` (letters, digits and `-`, at most 64), so it can show the connector before
 * the daemon answers. What is left out is the default: a curved line with an arrow at `to`, in the theme's neutral.
 */
export type CreateConnectorParams = { id?: string; from: ConnectorEnd; to: ConnectorEnd; points?: EdgePoint[] } & Partial<ConnectorLook>;

/**
 * A change to a connector's look, label or shape: only the fields given change. Either end can move to another side
 * of its object (`fromSide`, `toSide`), or onto another object (`from`, `to`), whose side a `fromSide` or `toSide`
 * given with it overrides.
 */
export type UpdateConnectorParams = { id: string } & Partial<
  ConnectorLook & Pick<Connector, 'points' | 'from' | 'to'> & { fromSide: ConnectorSide; toSide: ConnectorSide }
>;

/**
 * The side of its tile a flow edge's end is on: one the user picked, or `auto`, picked by the board from where its two
 * tiles are each time it is drawn.
 */
export const FLOW_EDGE_SIDES = [...CONNECTOR_SIDES, 'auto'] as const;
export type FlowEdgeSide = (typeof FLOW_EDGE_SIDES)[number];

/**
 * How a flow edge's line is drawn: the side of each tile it leaves and arrives at, its style, and its bends.
 * An edge given no sides has automatic ones, and is curved.
 */
export interface FlowEdgeShape {
  fromSide: FlowEdgeSide;
  toSide: FlowEdgeSide;
  style: ConnectorStyle;
  points: EdgePoint[];
}
/** The fields of an edge that make up its shape: a change to any of them reshapes it, and leaves its rules be. */
export const FLOW_EDGE_SHAPE_KEYS = ['fromSide', 'toSide', 'style', 'points'] as const satisfies readonly (keyof FlowEdgeShape)[];
export const DEFAULT_FLOW_EDGE_SHAPE = { fromSide: 'auto', toSide: 'auto', style: 'curved', points: [] } as const satisfies FlowEdgeShape;

/**
 * When a flow edge delivers: `auto` as soon as its `from` agent hands off (its turn ends with a final message), or
 * `manual` when the user sends it (`flowEdge.send`).
 */
export const FLOW_EDGE_TRIGGERS = ['auto', 'manual'] as const;
export type FlowEdgeTrigger = (typeof FLOW_EDGE_TRIGGERS)[number];
/**
 * What a flow edge carries from its `from` agent when it hands off: its final message, a markdown file from its
 * worktree (a `handover.md`, a `plan.md`), or a JSON file from its worktree, checked to be JSON.
 */
export const FLOW_EDGE_PAYLOADS = ['final-message', 'handover', 'json'] as const;
export type FlowEdgePayload = (typeof FLOW_EDGE_PAYLOADS)[number];
/** The file a `handover` or `json` edge carries unless told another, relative to its `from` agent's worktree. */
export const DEFAULT_PAYLOAD_PATHS = { handover: 'handover.md', json: 'handoff.json' } as const;

/**
 * Something that must hold before an auto edge delivers. `gate-green`: a gate command (`pnpm check:local`) passes in
 * the `from` agent's worktree, run again only once its head commit moves. `pr-checks`: the checks of the `from`
 * agent's newest pull request pass. `issue-label`: the `from` agent's linked issue has the label. `script`: a command
 * of the user's exits 0 in the `from` agent's worktree.
 */
export type FlowCondition =
  | { kind: 'gate-green'; command: string }
  | { kind: 'pr-checks' }
  | { kind: 'issue-label'; label: string }
  | { kind: 'script'; command: string };
export const FLOW_CONDITION_KINDS = ['gate-green', 'pr-checks', 'issue-label', 'script'] as const satisfies readonly FlowCondition['kind'][];

/** How a condition did the last time it was checked: passed or not, when, and what was seen. */
export interface FlowConditionCheck {
  passed: boolean;
  at: string;
  detail: string;
  /** A gate or script not run because you haven't approved what it runs now (`flowEdge.approve`). */
  needsApproval?: boolean;
}

/**
 * What a gate's or script's command runs, as you approve it: the command, the package.json script it names (as the
 * worktree has it now), and the files inside the worktree they name, by hash (`shown`); and its fingerprint, which
 * changes when any of them does.
 */
export interface FlowCommandPlan {
  command: string;
  shown: string;
  fingerprint: string;
}

/** A gate's or script's command on an edge, and whether you approved it as it is now, or before it changed. */
export interface FlowCommandApproval extends FlowCommandPlan {
  approval: 'approved' | 'unapproved' | 'changed';
  /** The sender session whose worktree it was read in: the one an approval of it is for (`flowEdge.approve`'s `from`). */
  from: string;
}

/**
 * A delivery an edge holds until its conditions pass: since when, the condition that last failed, what it carries,
 * and whether a copy of it is kept (else its file is read again when it is delivered).
 */
export interface FlowHold {
  since: string;
  reason: string;
  name: string;
  copy: boolean;
}

/**
 * What happened along an edge: a payload `delivered` or `skipped` (why), `held` until its conditions pass (which
 * didn't), a held one `released` (and then delivered or skipped), `queued` until its `to` agent's turn ends (why it
 * couldn't take it then), or a gate's or script's command `approved` (which).
 */
export const FLOW_EDGE_EVENT_KINDS = ['delivered', 'skipped', 'held', 'released', 'queued', 'approved'] as const;
export type FlowEdgeEventKind = (typeof FLOW_EDGE_EVENT_KINDS)[number];
export interface FlowEdgeEvent {
  at: string;
  kind: FlowEdgeEventKind;
  /** What it carried, or why it was skipped, held or released. */
  detail: string;
}

/**
 * How a flow edge delivers to a `to` agent that can't take it now (still working, rate-limited, asking you for
 * permission, being typed to): as a `message`, skipped then, or by `queue`, waiting until that agent's turn ends.
 */
export const FLOW_EDGE_DELIVERY_MODES = ['message', 'queue'] as const;
export type FlowEdgeDeliveryMode = (typeof FLOW_EDGE_DELIVERY_MODES)[number];

/**
 * What the user's Send answers: the edge, and whether its payload was only typed at the agent's prompt, no turn having
 * started on it (`Agent.unsent`): recorded as delivered, but not sent.
 */
export type FlowEdgeSent = FlowEdge & { unsent: boolean };

/** How a flow edge's last delivery went: delivered to its `to` agent, or skipped, saying why. */
export interface FlowDelivery {
  at: string;
  delivered: boolean;
  /** Why it was skipped; null when it was delivered. */
  reason: string | null;
}

/**
 * An edge (M2): a directed flow from agent `from` to agent `to` that delivers `from`'s payload to
 * `to` as its next message when `from` hands off, by itself or when the user sends it, once its conditions pass.
 * Unlike a connector it carries something. Deleted with either agent.
 */
export interface FlowEdge extends FlowEdgeShape {
  id: string;
  /** The agents' sessions. */
  from: string;
  to: string;
  trigger: FlowEdgeTrigger;
  payload: FlowEdgePayload;
  /** The file it carries, relative to `from`'s worktree, for a `handover` or `json` payload; else null. */
  path: string | null;
  /** All must pass before an auto hand-off is delivered; Send delivers whatever they say. */
  conditions: FlowCondition[];
  /** Each condition's last check, in order, null before its first. Not kept across a daemon restart. */
  checks: (FlowConditionCheck | null)[];
  /** The hand-off it holds until its conditions pass, or null. */
  held: FlowHold | null;
  deliverAs: FlowEdgeDeliveryMode;
  /** The delivery it keeps until its `to` agent's turn ends: since when, what, and whether a copy is kept; or null. */
  queued: { since: string; name: string; copy: boolean } | null;
  /** Paused, it delivers nothing by itself (auto hand-offs are skipped, a held one waits), but Send still sends. */
  paused: boolean;
  /** Its last delivery, or null before its first. */
  lastDelivery: FlowDelivery | null;
  /** Its latest events, newest first, at most `FLOW_EDGE_HISTORY`. */
  history: FlowEdgeEvent[];
  /** How many times it has delivered, ever. */
  deliveries: number;
  /** Whether it is delivering now: its payload is on its way to `to`. Not kept across a daemon restart. */
  delivering: boolean;
  /** The agent that made it, an orchestrator (`orchestrator.addEdge`); null for one the user drew. */
  madeBy: string | null;
  /**
   * Made by a named hand-off (`board.handoff` with `to`): manual, drawn afterwards to show it, its last payload
   * replayed by Send. Named again, it hands off along it.
   */
  oneOff: boolean;
  createdAt: string;
  updatedAt: string;
}

/** How many of an edge's events it lists. */
export const FLOW_EDGE_HISTORY = 20;

/**
 * A new flow edge: `final-message`, `auto` and no conditions unless given; a file payload's `path` is its default
 * unless given. A client may pick its `id`, as for a connector, and does to make one again on redo.
 */
export interface CreateFlowEdgeParams extends Partial<FlowEdgeShape> {
  id?: string;
  from: string;
  to: string;
  trigger?: FlowEdgeTrigger;
  payload?: FlowEdgePayload;
  path?: string;
  conditions?: FlowCondition[];
  deliverAs?: FlowEdgeDeliveryMode;
  paused?: boolean;
}

/** How many review rounds an implementer may have unless the user says otherwise, and the most they can say. */
export const DEFAULT_REVIEW_CAP = 3;
export const MAX_REVIEW_CAP = 10;

/**
 * Where a review round is: its reviewer at work, its doc `ready`, or `failed` when the reviewer ended without one (it
 * crashed, or was stopped or deleted first).
 */
export type ReviewRoundStatus = 'reviewing' | 'ready' | 'failed';

/**
 * One round of review of an implementer's work: an ephemeral reviewer agent, spawned on a branch from the
 * implementer's, reviews its diff, leaves its review doc as its final message (`review-doc.ts` reads it) and is
 * stopped. The doc is sent to the implementer as its next message when the user says. Rounds are numbered from 1 per
 * implementer, at most its `reviewCap`, and go with it.
 */
export interface ReviewRound {
  id: string;
  /** The implementer's session. */
  implementer: string;
  round: number;
  /** The reviewer agent's session, until it is dismissed or deleted. */
  reviewer: string | null;
  /** The commit its reviewer reviewed: the tip of the implementer's branch when it started. Only it can be merged. */
  head: string | null;
  status: ReviewRoundStatus;
  /** The review doc, markdown, once it is `ready`. */
  doc: string | null;
  /** Why it `failed`. */
  failedBecause: string | null;
  createdAt: string;
  /** When its doc came, or it failed. */
  finishedAt: string | null;
  /** When its doc was last sent to the implementer. */
  sentAt: string | null;
  /** When the user dismissed it: its reviewer went, and its doc stays. */
  dismissedAt: string | null;
}

/** A `KeptReview` as its implementer's record has it (`Agent.reviewRounds`), without its text. */
export interface KeptReviewRound {
  round: number;
  status: 'reviewing' | 'kept' | 'failed';
  verdict: 'approve' | 'changes-requested' | null;
  /** The commit it covers. */
  head: string;
  /** Its reviewer's name, still there or not. */
  reviewer: string;
  /** Why it `failed`. */
  failedBecause: string | null;
  /** Whether its reviewer ever started on it. */
  started: boolean;
  /** Whether a later review in its reviewer's place on the branch follows it. One that nothing follows still waits, unless it approves. */
  followedUp: boolean;
}

/**
 * A review a reviewer left of a branch, which the daemon keeps with the commit it covered, whatever becomes of the
 * reviewer and its worktree (`keptReview.list`). Reviews of the same commit are one round.
 */
export interface KeptReview {
  id: string;
  repoRoot: string;
  branch: string;
  /** The branch's pull request, once one was seen. */
  pullRequest: PullRequestRef | null;
  round: number;
  /** The commit it covered, or covers while it is under way. */
  head: string;
  status: 'reviewing' | 'kept' | 'failed';
  /** What it says of the work; null while under way, and for one that doesn't say. */
  verdict: 'approve' | 'changes-requested' | null;
  /** The review, markdown, once it is `kept`. */
  review: string | null;
  /** Why it `failed`: it ended with no review. */
  failedBecause: string | null;
  /** Its reviewer: the session is null until that agent has started on it, and once it is removed. */
  reviewer: { sessionId: string | null; name: string };
  startedAt: string;
  finishedAt: string | null;
}

/**
 * A change to an edge's rules, or its shape: only the fields given change. Changing its payload resets its path unless
 * one is given. A hand-off it holds is dropped when its payload changes or it is made manual; one it queued, when it is
 * made to deliver as a message. Its shape is only how it is drawn, and changes none of that.
 */
export interface UpdateFlowEdgeParams extends Partial<FlowEdgeShape> {
  id: string;
  /**
   * An end moved onto another agent, checked as a new edge between them would be. What it held or queued is dropped:
   * it was handed off by, or to, the agent it left. A new sender drops every approval: its gates and scripts run in the
   * sender's worktree, and nothing approved for one agent applies to another.
   */
  from?: string;
  to?: string;
  trigger?: FlowEdgeTrigger;
  payload?: FlowEdgePayload;
  path?: string;
  conditions?: FlowCondition[];
  deliverAs?: FlowEdgeDeliveryMode;
  paused?: boolean;
}

/**
 * Where a hand-off an edge holds or queues is kept meanwhile: `copy`, its text as it was read (in the database), or
 * `path`, only what it is, its file read again when it is delivered.
 */
export const HELD_PAYLOAD_STORAGE = ['copy', 'path'] as const;
export type HeldPayloadStorage = (typeof HELD_PAYLOAD_STORAGE)[number];

/** The weekly usage, in percent, a crew fed by a queue or a clock starts no new run at, until it is changed; and its range. */
export const DEFAULT_CREW_USAGE_HOLD = 90;
export const CREW_USAGE_HOLD_RANGE = { min: 50, max: 100 } as const;

/** The smallest and largest compact window Claude Code accepts for `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, in tokens. */
export const COMPACT_WINDOW_RANGE = { min: 100_000, max: 1_000_000 } as const;

/** The disk agents' worktrees take (`worktree.usage`). */
export interface WorktreeUsage {
  /** Whether folders are still being measured: ask again for the rest. */
  measuring: boolean;
  /** The agents' own worktrees on disk, and how many of them `bytes` counts so far. */
  worktrees: number;
  measured: number;
  bytes: number;
  /** Those whose pull request has merged, still there, whole or in part, largest first. */
  kept: KeptWorktree[];
  /** The last ones cleaned up, newest first, of agents still on the board. */
  cleaned: CleanedWorktree[];
}

/** A worktree the daemon removed, its pull request merged. */
export interface CleanedWorktree {
  sessionId: string;
  name: string;
  /** When, as an ISO time. */
  at: string;
  /** The folder its handover and reviews were copied into, or null when it had none. */
  keptIn: string | null;
}

/** A worktree still there though its pull request has merged. */
export interface KeptWorktree {
  sessionId: string;
  name: string;
  worktree: string;
  /** Null when it couldn't be measured. */
  bytes: number | null;
  /** Why, in words that read on from "Kept: ". */
  why: string;
}

/** The settings the daemon keeps and acts on. */
export interface DaemonSettings {
  heldPayloads: HeldPayloadStorage;
  /** The absolute path of the `claude` and `codex` executables, or empty to look for them. */
  claudePath: string;
  codexPath: string;
  /**
   * The context size, in tokens, Claude agents compact at: passed to them as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`. 0 (the
   * default) passes nothing, leaving Claude Code's own choice. Codex has no equivalent.
   */
  compactWindow: number;
  /**
   * Whether Claude agents start with `FORCE_HYPERLINK=1`, so the links they print open on ⌘-click as OSC 8 links. On by
   * default. A `FORCE_HYPERLINK` already in the daemon's environment wins either way. Codex and shells never get it.
   */
  clickableLinks: boolean;
  /**
   * Read only, from the daemon's environment: whether a `FORCE_HYPERLINK` the user set themselves turns Claude's links on
   * (any value but 0) or off (0), which wins over `clickableLinks`; null when they set none. `settings.set` ignores it.
   */
  clickableLinksFromEnvironment: boolean | null;
  /** What the needs-you inbox lists: explicit requests only (the default), or every finished turn too. */
  needsYouShows: NeedsYouShows;
  /**
   * Whether an agent that says it is resting (`board.rest`) is paused as its turn ends. On by default. Off, resting
   * only sets its tile line.
   */
  agentsRest: boolean;
  /** Whether the app raises an OS notification for each new request in the needs-you inbox. On by default. */
  notifications: boolean;
  /** Whether it does so while the app is in front, too. Off by default: only the pill changes then. */
  notifyInFront: boolean;
  /** Whether an agent's alert (`AgentAlert`) raises a banner. On by default; off, it shows only in the inbox's Done list. */
  alertBanners: boolean;
  /** The spacing a new zone starts with (`Zone.spacing`). Roomy by default. */
  arrangeSpacing: ArrangeSpacing;
  /** How every zone in clusters draws them (`ClusterStyle`). Islands by default. */
  clusterLayout: ClusterStyle;
  /**
   * Whether the clocks, queues and to-do lists in zones' top rows are folded, so the rows stay short. Off by default.
   * Turning it on folds those open in a row, once, and one an agent adds to a row then starts folded; one the user opens
   * stays open until they fold it. Turning it off unfolds nothing.
   */
  foldRowCards: boolean;
  /**
   * Whether web tabs share one session kept on disk, so their logins, cookies and storage outlast closing the tab and
   * restarting the app, as a browser's do. On by default. Off, each web tab opened afterwards is private: its own session,
   * in memory, forgotten as it closes.
   */
  keepWebLogins: boolean;
  /**
   * Whether a document or plan an agent asks to show on the board (`on_board`) is put there as a card beside its tile.
   * Off by default: a document is listed with its agent (its window's Made, its huddle, ⌘K), and a plan reaches the
   * user through the Needs you inbox, so the board never fills with them.
   */
  placeDocTiles: boolean;
  /**
   * Whether a simulator an agent boots, installs on or launches on gets a tile beside that agent by itself, saying who
   * drove it last. On by default. Off, no agent's command puts one on the board or changes one there.
   */
  placeSimulatorTiles: boolean;
  /**
   * Whether ⌘K finds an agent by what was said in its conversation: its messages, its replies and what its tools were
   * asked to do, read into a word index on this Mac (`search.db`). On by default. Off, nothing is read and the index is
   * emptied.
   */
  searchChats: boolean;
  /**
   * Whether the daemon removes an agent's worktree once its pull request has merged, its session has ended and nothing
   * unsaved is in it. The tile and the branch stay (`Agent.cleanedUp`).
   */
  cleanUpWorktrees: boolean;
  /**
   * Whether a push to a pull request whose last review asked for changes starts the next review round: its reviewer
   * woken, or a new one started. On by default; a huddle can turn its own off (`HuddleWatchSettings.nextRound`).
   */
  nextReviewRounds: boolean;
  /** The reasoning effort a new agent starts at when it is not asked for one; null (the default) for its harness's own. */
  defaultEffort: Effort | null;
  /**
   * A role's own default reasoning effort, by the role's name (`implementer`, `reviewer`, a custom role's `designer`),
   * over `defaultEffort`. None by default.
   */
  roleEfforts: Record<string, Effort>;
  /**
   * The roles (by name, as `roleEfforts` keys them) whose new Claude agents get the board's MCP tools and no others:
   * none of the user's own MCP servers or claude.ai connectors, whose tool lists every turn re-reads. None by default.
   */
  boardToolsOnly: string[];
  /**
   * The weekly usage window's used percent (as `agent-board usage` reads it) at which a crew fed by a queue or a clock
   * starts no new run, and a push no review round: a tick, a job or a push waits until the reading drops. 90 by default, a whole number from 50 to 100.
   */
  crewUsageHold: number;
  /** The model a new flow drafter runs on, started for Describe a flow… with no agent picked: Sonnet by default. */
  flowDrafterModel: FlowDrafterModel;
  /** Where a new huddle puts the agents it starts (`Agent.newAgentsOn`), unless it is an orchestrator: inside it by default. */
  newAgentsOn: NewAgentsOn;
  /**
   * Which stalls the daemon flags, and after how long (`StuckWatchSettings`): each kind on by default. A flag goes to the
   * agent's lead, as its own `needs_you` would, or to Needs you when it has none. The daemon never acts on the agent.
   */
  stuckWatch: StuckWatchSettings;
  /**
   * The usage levels past which queues, flows and review rounds start no new work until the window resets
   * (`usagePause`): off by default. `crewUsageHold` holds review rounds as well, whatever these say. Running agents
   * carry on. `settings.set` changes only the fields given; a board set to null goes by everyone's levels again.
   */
  usagePacing: UsagePacingSettings;
}

/** Used percent at which new work is held, for the 5-hour window and the week; null for no hold. */
export interface UsageLevels {
  fiveHour: number | null;
  week: number | null;
}

/** Everyone's levels, and by board id those of boards with their own. */
export interface UsagePacingSettings extends UsageLevels {
  boards: Record<string, UsageLevels>;
}

/** What `settings.set` takes of `usagePacing`: the fields to change. */
export interface UsagePacingChange extends Partial<UsageLevels> {
  boards?: Record<string, Partial<UsageLevels> | null>;
}

/** What `settings.set` changes: the fields given. */
export type SettingsChange = Partial<Omit<DaemonSettings, 'usagePacing'>> & { usagePacing?: UsagePacingChange };

/** The lowest and highest used percent usage pacing may be set to. */
export const USAGE_LEVEL_RANGE = { min: 10, max: 100 } as const;

/** A stall the daemon watches for, after `minutes` of it, while `on`. */
export interface TimedStuckWatch {
  on: boolean;
  minutes: number;
}

/**
 * The stalls the daemon flags (`DaemonSettings.stuckWatch`): an agent working but not moving (no hook and nothing new in
 * its chat), a permission prompt left waiting, a background run that ended with its agent not picking it up (Claude
 * Code only: Codex never takes up a run's end by itself). None for an agent put to sleep mid-run: a pause it would cut a run
 * short with is refused (`pauseRefusal`), after a read of the process table.
 */
export interface StuckWatchSettings {
  notMoving: TimedStuckWatch;
  promptWaiting: TimedStuckWatch;
  runEnded: TimedStuckWatch;
}

/** Each kind of stall the daemon flags, as `StuckWatchSettings` names it. */
export type StuckKind = keyof StuckWatchSettings;

/** The stuck watch until it is changed: every kind on, after 20, 15 and 5 minutes. */
export const DEFAULT_STUCK_WATCH: StuckWatchSettings = {
  notMoving: { on: true, minutes: 20 },
  promptWaiting: { on: true, minutes: 15 },
  runEnded: { on: true, minutes: 5 },
};

/** The fewest and most minutes a timed stall may be set to. */
export const STUCK_MINUTES_RANGE = { min: 1, max: 240 } as const;

/** The models a new flow drafter may run on (Claude's aliases). */
export const FLOW_DRAFTER_MODELS = ['sonnet', 'opus', 'haiku'] as const;
export type FlowDrafterModel = (typeof FLOW_DRAFTER_MODELS)[number];

/** The settings notifications follow: what Needs you lists, whether and when it notifies, and whether an agent's alert raises a banner. */
export type NotificationSettings = Pick<DaemonSettings, 'needsYouShows' | 'notifications' | 'notifyInFront' | 'alertBanners'>;

/** The notification settings until they are changed: explicit requests only, notified, but not while the app is in front; alerts with banners. */
export const NOTIFICATION_DEFAULTS: NotificationSettings = { needsYouShows: 'explicit', notifications: true, notifyInFront: false, alertBanners: true };

/** An OS notification about one agent. Clicking it opens that agent. */
export interface AgentNotification {
  sessionId: string;
  /** Why the agent is in the needs-you inbox; or what asks nothing: its alert that something is `done`, that it is `stuck`, or that a pull request of its `merged`. */
  kind: NeedsYouKind | 'done' | 'stuck' | 'merged';
  /** The agent's name. */
  name: string;
  /** Its board's name, when the user has several and it isn't the one they last opened: the title leads with it. */
  board?: string;
  title: string;
  body: string;
  /** For a question, which it is and the answers it offers, so a banner can list them. */
  ask?: { askId: string; question: string; options: string[] };
  /** For a permission prompt, its tool's name: all that a channel outside this Mac may say of what it asks to do. */
  tool?: string;
  /** For a merged pull request, its address. */
  url?: string;
}

/** A notification about an intake flow with a step that is stuck. Clicking it opens the flow's board. */
export interface FlowNotification {
  flowId: string;
  /** The flow board it is on. */
  boardId: string;
  /** That board's name, when the title leads with it (`AgentNotification.board`). */
  board?: string;
  title: string;
  body: string;
}

/** A notification about where notifications go, not about an agent: a channel added, changed or stopped. The app makes the first two itself. */
export interface ChannelNotification {
  title: string;
  body: string;
  /** The channel it is about, for a click to open it in Settings. No channel but the banners is sent it. */
  channelId?: string;
}

/**
 * What the daemon can tell the user of: an agent asking for them (`needs-you`), one saying that a task is done
 * (`finished`), an agent or a flow step that stopped moving (`stuck`), and an agent's pull request merging (`merged`).
 */
export const NOTICE_EVENTS = ['needs-you', 'finished', 'stuck', 'merged'] as const;
export type NoticeEvent = (typeof NOTICE_EVENTS)[number];

/** Any of the notifications: an agent's has a `sessionId`, a flow's a `flowId`, and a channel's neither. */
export type AnyNotification = AgentNotification | FlowNotification | ChannelNotification;

/** What it tells them of the channels themselves: that one stopped sending. No route turns it off. */
export type ChannelNews = 'channel-stopped';

/** The channel of this Mac's own banners, which the app draws: always there. */
export const BANNERS_CHANNEL = 'banners';

/** Ends the message that refuses a channel's address only for want of its `ownNetwork`. The app offers the tick on it. */
export const UNLESS_OWN_NETWORK = 'unless it is on your own network';

export const QUIET_DAYS = ['every-day', 'weekdays', 'weekends'] as const;
export type QuietDays = (typeof QUIET_DAYS)[number];

/**
 * When notifications wait: from one time of day to another ("22:00", local time), over midnight if `until` is the
 * earlier. `days` are the days they start on, so a weekday night lasts into Saturday morning.
 */
export interface QuietHours {
  on: boolean;
  from: string;
  until: string;
  days: QuietDays;
}

/**
 * Why a channel couldn't send, from a fixed list: never what a server or the network said. `refused` is its token or
 * password, `not-found` the address, `not-accepted` the message itself, `redirected` an answer that sends it elsewhere,
 * which is never followed, `address-not-allowed` an address the daemon sends nothing to, and `no-secret` a keychain
 * that didn't give, or no longer has, what the channel sends with.
 */
export const NOTICE_REASONS = [
  'no-connection',
  'timed-out',
  'server-error',
  'too-many-requests',
  'refused',
  'not-found',
  'not-accepted',
  'redirected',
  'address-not-allowed',
  'no-secret',
  'failed',
] as const;
export type NoticeReason = (typeof NOTICE_REASONS)[number];

/** `ok`; `trying`, its last send failed and the daemon tries again by itself; or `refused`, stopped until the user acts. */
export type NoticeChannelState = 'ok' | 'trying' | 'refused';

/** A notification that waits to be sent. */
export interface WaitingNotice {
  id: string;
  event: NoticeEvent | ChannelNews;
  title: string;
  /** When what it tells of happened. */
  at: string;
  /** The end of the quiet hours it waits for; null when it only waits its turn. */
  heldUntil: string | null;
}

/** What an ntfy channel is set to that is no secret. */
export interface NtfySettings {
  /** The server's address, without the topic: `https://ntfy.sh`. */
  server: string;
  /** The user ticked that it is on their own network. */
  ownNetwork: boolean;
  /** Whether it has an access token; what that is, nothing says. */
  tokenSaved: boolean;
}

/** What a webhook's body is written for. */
export const WEBHOOK_FORMATS = ['slack', 'discord', 'json'] as const;
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];

/** What a webhook channel is set to that is no secret. Its address is one, host and all, so nothing gives it back. */
export interface WebhookSettings {
  sends: WebhookFormat;
  /** The user ticked that it is on their own network. */
  ownNetwork: boolean;
}

/** Somewhere notifications go. */
export interface NoticeChannel {
  id: string;
  kind: 'banners' | 'ntfy' | 'webhook';
  name: string;
  /** For an ntfy channel. Its topic is as secret as a token, so it is only in the answer of `notices.get`, once the keychain gave it. */
  ntfy?: NtfySettings & { topic?: string };
  /** For a webhook channel. */
  webhook?: WebhookSettings;
  /** Another at random after each change of it, so that one of its secrets shows too, without saying what they are. None for the banners. */
  revision?: string;
  state: NoticeChannelState;
  /** Why its last send failed; null while `ok`. */
  reason: NoticeReason | null;
  lastSentAt: string | null;
  /** When it is next tried, while `trying`. */
  nextTryAt: string | null;
  /** What waits for it, oldest first. */
  waiting: WaitingNotice[];
}

/**
 * A banner for the app to draw, sent only to a connection that asked for them (`notices.get`). The app still keeps one
 * back while it is in front (`notifyInFront`).
 */
export interface NoticeShowEvent {
  type: 'notice.show';
  /** Its own for good: one that comes twice is the same notification. */
  id: string;
  notification: AnyNotification;
}

/** The notifications' channels, routes or what waits changed. */
export interface NoticesUpdatedEvent {
  type: 'notices.updated';
  notices: NoticesView;
}

/** Where one event's notifications go, and whether they wait for quiet hours to end. */
export interface NoticeRoute {
  event: NoticeEvent;
  /** Channel ids; empty for nowhere. */
  channels: string[];
  inQuietHours: 'send' | 'wait';
}

/** The notifications the daemon can send, where each goes, and what waits. */
export interface NoticesView {
  events: NoticeRoute[];
  channels: NoticeChannel[];
  quietHours: QuietHours;
}

/** What the user typed for a new ntfy channel. */
export interface NewNtfyChannel {
  kind: 'ntfy';
  /** "ntfy" without one. */
  name?: string;
  server: string;
  topic: string;
  token?: string;
  ownNetwork?: boolean;
}

/** What the user typed for a new webhook channel. */
export interface NewWebhookChannel {
  kind: 'webhook';
  /** "Webhook" without one. */
  name?: string;
  /** The whole address, path and all. */
  url: string;
  sends: WebhookFormat;
  ownNetwork?: boolean;
}

export type NewNoticeChannel = NewNtfyChannel | NewWebhookChannel;

/**
 * A change to a channel: what is left out stays as saved. `server`, `topic` and `token` are ntfy's: a null `token` takes
 * it away, and another server needs both again. `url` and `sends` are a webhook's.
 */
export interface NoticeChannelChange {
  name?: string;
  server?: string;
  topic?: string;
  token?: string | null;
  url?: string;
  sends?: WebhookFormat;
  ownNetwork?: boolean;
}

/** How a test went: `reason` is why it wasn't sent. */
export type NoticeTestResult = { sent: true } | { sent: false; reason: NoticeReason };

/** What an edge would carry if its `from` agent handed off now: its name (`plan.md`) and text, or why it can't. */
export type FlowPayloadPreview = { name: string; text: string; bytes: number } | { name: string; problem: string };

/**
 * What an edge last delivered (`flowEdge.lastPayload`): its name, its text as it was delivered (JSON on one line), and
 * when. Only the daemon's memory keeps it, so a restart forgets it.
 */
export interface FlowDeliveredPayload {
  name: string;
  text: string;
  at: string;
}

/**
 * What an agent hands over its outgoing edges (`board.handoff`). Each edge takes the part that matches what it
 * carries: a final-message edge `message`, a handover edge the file `handoverPath` (relative to the agent's worktree;
 * the edge's own file without), a JSON edge the value `json` (the edge's own file without).
 */
export interface HandoffPayload {
  message?: string;
  handoverPath?: string;
  json?: unknown;
}

/**
 * How a hand-off went along one edge: `delivered` to its `to` agent; `held` until its conditions pass (why); `queued`
 * until that agent's turn ends; `checking`, its conditions still being checked as the call returned (a gate takes
 * minutes); or `skipped` (why), as for a manual or paused edge.
 */
export interface HandoffOutcome {
  edgeId: string;
  to: string;
  outcome: 'delivered' | 'held' | 'queued' | 'checking' | 'skipped';
  /** What it carried: its file's name, or `message`. */
  name: string;
  reason: string | null;
}

/** A new edge an orchestrator makes (`orchestrator.addEdge`): as `CreateFlowEdgeParams`, without an id. */
export type OrchestratorEdgeParams = Omit<CreateFlowEdgeParams, 'id' | 'paused' | keyof FlowEdgeShape>;

/**
 * Where the user put a session's tile: relative to its zone, so it moves with the zone, or a board position for a
 * tile loose on the board. `z` is its stacking order among tiles, higher on top; null for one never brought to
 * the front, which draws under those that were.
 */
export interface TilePosition {
  x: number;
  y: number;
  z: number | null;
}

/** A tile's place on a huddle's own board (`Agent.huddlePlace`), in that board's coordinates. */
export interface HuddleBoardPlace {
  x: number;
  y: number;
}

/** Where to put a tile: `zoneId` null for loose on the board, and `x`, `y` relative to the zone if there is one. */
export interface TileMove {
  zoneId: string | null;
  x: number;
  y: number;
  /** Its new stacking order among tiles; it keeps the one it had without. */
  z?: number;
  /** Puts it in front of every other tile, whatever `z` says. */
  toFront?: boolean;
  /**
   * Saves it only if it has no place yet: the board saving the slot it worked out for a tile with none. A tile placed
   * meanwhile (an orchestrator's arrange) keeps that place.
   */
  ifUnplaced?: boolean;
  /**
   * The user put it there by hand (a drag, a nudge, a resize from its left or top edge): in a zone that keeps a layout
   * rule, the tile is marked placed by hand (`Zone.handPlaced`), and the rule leaves it where it was put.
   */
  byHand?: boolean;
  /**
   * Put back by an undo or redo: whether it goes back marked free in its zone (`Zone.free`), as it was, whatever its
   * place says. Without it, a move by hand is marked free by where it is put down.
   */
  free?: boolean;
}

/** The agent CLI a session runs. */
export const HARNESSES = ['claude', 'codex'] as const;
export type Harness = (typeof HARNESSES)[number];

/** Each harness's name, as the app and the daemon's messages show it. */
export const HARNESS_LABELS: Record<Harness, string> = { claude: 'Claude', codex: 'Codex' };

/**
 * An account agents run on (ADR-0036): a sign-in to one agent CLI. The first of each CLI is the one the user's terminal
 * uses. Where an added one keeps its config stays in the daemon: nothing here says it.
 */
export interface Account {
  id: string;
  harness: Harness;
  /** What the user calls it. */
  name: string;
  state: AccountState;
}

/** `removed` once the user has removed it: no project can be put on it, and the agents that started on it stay on it. */
export type AccountState = 'active' | 'removed';

/**
 * How hard an agent's model thinks before it answers: its reasoning effort, lowest first. Claude Code takes every
 * level but `ultra` (`--effort`, and `/effort` at its prompt); a Codex model the ones Codex lists for it
 * (`model_reasoning_effort`).
 */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type Effort = (typeof EFFORTS)[number];

/** When an agent takes a reasoning effort it is set to (`agent.setEffort`): now, once its turn ends, or when next started. */
export type EffortApplies = 'now' | 'after-turn' | 'restart';
export type EffortPending = Exclude<EffortApplies, 'now'>;

/**
 * An agent's own launch settings, added to what the board launches its harness with and kept for every later start:
 * env vars (any harness: in its process env, and for Claude in its `--settings` `env` block too, which beats the
 * user's settings), and Claude `--settings` keys (Claude only), its keys winning over the board's. None may be the
 * board's own: no `AGENT_BOARD_*` env var, and no `hooks` or `statusLine`. Values may be secrets: only their names
 * are ever shown (`LaunchSettingKeys`).
 */
export interface LaunchSettings {
  env?: Record<string, string>;
  settings?: Record<string, unknown>;
}

/** The names in an agent's launch settings, never their values: its env var names, and its Claude settings' keys. */
export interface LaunchSettingKeys {
  env: string[];
  settings: string[];
}

/** A name a shell takes for an env var. */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * `NAME=value` as an env var: the name before the first `=`, which must be one a shell takes, and the value all after
 * it, as given (spaces too). Undefined when it isn't one. `agent-board --env` and the app's env fields read it alike.
 */
export function envPair(text: string): { name: string; value: string } | undefined {
  const at = text.indexOf('=');
  if (at === -1) return undefined;
  const name = text.slice(0, at);
  return ENV_NAME.test(name) ? { name, value: text.slice(at + 1) } : undefined;
}

/** An agent's launch settings by name only, as `env A, B; settings outputStyle`: undefined for none. */
export function launchSettingNames(keys: LaunchSettingKeys | null): string | undefined {
  if (keys === null) return undefined;
  const parts = [...(keys.env.length === 0 ? [] : [`env ${keys.env.join(', ')}`]), ...(keys.settings.length === 0 ? [] : [`settings ${keys.settings.join(', ')}`])];
  return parts.length === 0 ? undefined : parts.join('; ');
}

/** A model the board offers for a harness, by the name its harness takes, with the reasoning efforts it takes, lowest first. */
export interface HarnessModel {
  name: string;
  efforts: readonly Effort[];
}

/** The models offered for one harness, and the efforts taken with its default model or one typed by name (`efforts`). */
export interface HarnessModelList {
  models: readonly HarnessModel[];
  efforts: readonly Effort[];
}

/** The models offered for each harness (`harness.models`). Any other can be typed by name. */
export type HarnessModels = Record<Harness, HarnessModelList>;

/** Where an agent about to be started would work, to list the skills it would have there. */
export interface SkillsPlace {
  harness: Harness;
  /** Its zone; null for one loose on the board. */
  zoneId: string | null;
  /** The repo picked for it, as `SpawnAgentParams` takes it; the zone's own place without. */
  repo?: AgentRepo;
}

/** A skill or command file an agent can be sent by name, as its own file describes it: untrusted text, on one line. */
export interface AgentSkill {
  /** What is sent, without the sign before it: a plugin's has the plugin's name first, as `docs:tidy`. */
  name: string;
  description: string | null;
  /** What to type after the name, as `[issue number]`. */
  expects: string | null;
  /** Whose it is: the user's own, the project's, a plugin's, or one that came with the harness or the computer. */
  from: 'yours' | 'project' | 'plugin' | 'built-in';
  /** The project has one of the same name, which this one hides. */
  hidesProject?: true;
}

/** How many times a skill or command was sent from the board, to any agent. */
export interface SkillUses {
  name: string;
  count: number;
}

const CLAUDE_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** What a Codex model takes when Codex doesn't say. */
export const CODEX_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh'];

const modelList = (names: string[], efforts: readonly Effort[]): HarnessModelList => ({ models: names.map((name) => ({ name, efforts })), efforts });

/** The models offered when Codex's own list can't be read. Claude Code keeps none, so its are always these. */
export const FIXED_MODELS: HarnessModels = {
  claude: modelList(['opus', 'sonnet', 'haiku'], CLAUDE_EFFORTS),
  codex: modelList(['gpt-5-codex', 'gpt-5'], CODEX_EFFORTS),
};

/** The reasoning efforts a `harness` agent on `model` takes: null, and a model that isn't listed, take the list's own. */
export const effortsFor = (models: HarnessModels, harness: Harness, model: string | null): readonly Effort[] =>
  models[harness].models.find((each) => each.name === model)?.efforts ?? models[harness].efforts;

/** `effort` as `model` runs it: itself where it takes it, else the highest it takes below it, else its lowest; null for a model that takes none. */
export function effortOn(models: HarnessModels, harness: Harness, model: string | null, effort: Effort | null): Effort | null {
  if (effort === null) return null;
  const takes = effortsFor(models, harness, model);
  return takes.findLast((each) => EFFORTS.indexOf(each) <= EFFORTS.indexOf(effort)) ?? takes[0] ?? null;
}

/** Why a `harness` agent on `model` can't run at `effort`, or undefined when it can. */
export function effortRefusal(models: HarnessModels, harness: Harness, model: string | null, effort: unknown): string | undefined {
  const takes = effortsFor(models, harness, model);
  if (takes.includes(effort as Effort)) return undefined;
  const who = models[harness].models.some((each) => each.name === model) ? `${HARNESS_LABELS[harness]}'s ${model}` : HARNESS_LABELS[harness];
  if (takes.length === 0) return `${who} takes no reasoning effort`;
  return `${who} takes a reasoning effort of ${takes.length === 1 ? takes[0] : `${takes.slice(0, -1).join(', ')} or ${takes.at(-1)}`}`;
}

/** The efforts any `harness` model may take, now or once its list changes: what a saved prefab may ask for. */
export const possibleEfforts = (harness: Harness): readonly Effort[] => (harness === 'claude' ? CLAUDE_EFFORTS : EFFORTS);

/** A session as clients see it. Shell sessions have no harness. */
export interface SessionInfo {
  id: string;
  harness: Harness | null;
  cwd: string;
  /** The session's process; gone once `endedAt` is set. */
  pid: number;
  cols: number;
  rows: number;
  createdAt: string;
  /** When the process ended; null while it runs. */
  endedAt: string | null;
  /** Null while running, or when it was ended by a signal. */
  exitCode: number | null;
  /**
   * Whether it ended because its daemon went away (a crash, a shutdown, the machine restarting), not because it exited
   * or the user stopped it. The app offers to resume such a session.
   */
  stoppedByRestart: boolean;
}

/**
 * What a session is doing, from its harness's hooks (ADR-0004): the state of a subagent or an external session, and
 * the state an agent's hooks put it in. `waiting` and `needs-permission` put an agent in the needs-you inbox. `done`
 * means its session ended; `failed` that its process crashed or was killed, or that a turn failed (`StopFailure`),
 * after which a live agent moves on with its next prompt.
 */
export const SESSION_STATES = [
  'running',
  'thinking',
  'waiting',
  'needs-permission',
  'idle',
  'rate-limited',
  'failed',
  'done',
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/**
 * What an agent is doing: its session's state, or `scheduled` for a live agent with an enabled schedule that sits at
 * its prompt waiting for its next run, not for you, or `stopped-by-restart` for an ended agent whose session ended
 * because its daemon went away (a crash, a shutdown, the machine restarting), until it is resumed (`agent.resume`).
 * An agent with an enabled schedule is `stopped-by-restart` too: its clock may not fire for days, though it relaunches
 * one still stopped when it does. `handing-off` is a live agent delivering its payload along its flow edges, whatever
 * its hooks say, until every delivery has landed.
 * `starting` is a live agent started with a first prompt whose session has sent no hook yet: its turn has not begun, so
 * it is neither `idle` (it would take a message) nor mid-turn. `on-command` is a live agent at its prompt, asking
 * nothing, while a command or a workflow it left running in the background still runs (`Agent.commands`,
 * `Agent.workflows`): its work goes on, so it neither looks finished nor waits for you. `hibernated` is an ended agent someone paused (`Agent.hibernated`) to free
 * what its harness held, until it is woken: by `agent.resume`, a message, a hand-off or a scheduled run, each of which
 * carries on its conversation. It wins over `scheduled` and `stopped-by-restart`.
 */
export const AGENT_STATES = [...SESSION_STATES, 'scheduled', 'stopped-by-restart', 'handing-off', 'starting', 'on-command', 'hibernated'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

/**
 * Whether the orchestrator waits on the user's answer to its remove ask. An agent from a daemon before it has
 * no `removeAsk` at all, which asks nothing.
 */
export function asksToRemove(agent: Pick<Agent, 'removeAsk'>): boolean {
  return (agent.removeAsk ?? null) !== null;
}

/** The states a live agent may be paused in: between turns, at its prompt. */
const PAUSABLE_STATES: ReadonlySet<AgentState> = new Set<AgentState>(['idle', 'waiting', 'failed', 'scheduled']);

/**
 * Whether an agent said its work is finished and came to rest: `workFinishedAt` lasts until its next prompt, so an agent
 * that said so and then failed, asked for permission or carried on working is not finished yet.
 */
export function restsFinished(agent: Pick<Agent, 'workFinishedAt' | 'state'>): boolean {
  return agent.workFinishedAt !== null && (agent.state === 'idle' || agent.state === 'waiting');
}

/** Whether the agent waits on the user's answer: a permission prompt, a question, a plan, or an ask to remove it. */
export function isWaitingOnYou(agent: Pick<Agent, 'state' | 'ask' | 'removeAsk' | 'plan' | 'permissions'>): boolean {
  return agent.state === 'needs-permission' || agent.permissions.length > 0 || waitsOnUser(agent) || asksToRemove(agent) || planPending(agent);
}

/**
 * What the agent left in the background still runs, as a reason not to end it, or undefined: a command or a workflow,
 * while it is `on-command`, or beside a turn that failed or ended on a question.
 */
export function backgroundRefusal(agent: Pick<Agent, 'state' | 'commands' | 'workflows'>): string | undefined {
  // A record from an older daemon has no workflows at all.
  const workflows = (agent.workflows as Agent['workflows'] | undefined)?.length ?? 0;
  if (agent.commands.length > 0 || (agent.state === 'on-command' && workflows === 0)) return 'a command it left running still runs';
  return workflows > 0 ? 'a workflow it launched still runs' : undefined;
}

/**
 * Why the agent can't be paused (hibernated) now, or undefined if it can: only a live agent between turns, asking the
 * user nothing, pauses. The daemon checks its prompt too (the user typing there, a message never sent).
 */
export function pauseRefusal(agent: Pick<Agent, 'endedAt' | 'state' | 'ask' | 'removeAsk' | 'plan' | 'permissions' | 'commands' | 'workflows'>): string | undefined {
  if (agent.state === 'hibernated') return 'it is already paused';
  if (agent.endedAt !== null) return 'it has ended';
  if (isWaitingOnYou(agent)) return 'it is waiting on you';
  if (agent.state === 'rate-limited') return 'it is rate-limited';
  if (!PAUSABLE_STATES.has(agent.state) && agent.state !== 'on-command') return 'it is mid-turn: finish its turn first';
  // A pause would end it with its session.
  return backgroundRefusal(agent);
}

/** States an agent is mid-turn in, which `agent.interrupt` accepts; as does an agent waiting on the user mid-call (`isMidTurn`). */
export const INTERRUPTIBLE_STATES: ReadonlySet<AgentState> = new Set<AgentState>(['running', 'thinking', 'needs-permission']);

/** Whether the agent is mid-turn, which `agent.interrupt` takes: working, or with its call waiting on the user. */
export function isMidTurn(agent: Pick<Agent, 'state' | 'ask' | 'removeAsk' | 'plan'>): boolean {
  return INTERRUPTIBLE_STATES.has(agent.state) || waitsOnUser(agent);
}

/**
 * Whether the agent can continue on credits now (`agent.continueOnCredits`): a live Claude agent its usage limit stopped,
 * Claude's rate-limit screen up. Never offered otherwise, and never done by itself.
 */
export function continuesOnCredits(agent: Pick<Agent, 'harness' | 'state' | 'endedAt'>): boolean {
  return agent.harness === 'claude' && agent.state === 'rate-limited' && agent.endedAt === null;
}

/**
 * What reaches the needs-you inbox (`DaemonSettings.needsYouShows`): `explicit`, only what an agent asks for (a
 * permission prompt, a question or plan, or a flag); `turns` also every agent waiting at its prompt, its turn ended.
 */
export const NEEDS_YOU_SHOWS = ['explicit', 'turns'] as const;
export type NeedsYouShows = (typeof NEEDS_YOU_SHOWS)[number];

/**
 * Why an agent is in the needs-you inbox, the first that holds: a permission prompt, a question, a plan to review, a
 * flag to the user (`Agent.flag`), or (with `turns`) its turn ended at its prompt.
 */
export type NeedsYouKind = 'permission' | 'asks' | 'plan' | 'steps' | 'todo' | 'flagged' | 'turn';

/**
 * A steps card an agent waits on the user for: `steps`, a set it made of questions the user answers, not yet sent; or
 * `todo`, a to-do of the user's it waits on. Enough for a Needs-you row without reading the card.
 */
export interface AgentStepsWait {
  kind: 'steps' | 'todo';
  /** The steps card. */
  itemId: string;
  title: string;
  /** The step that matters: its first unanswered question (else its first question), or the to-do. */
  stepId: string;
  text: string;
  /** How many of its questions are still unanswered; 0 for a to-do. */
  open: number;
  /** When the card was put up: the row's age. */
  since: string;
}

/**
 * Whether an agent is free to be handed a job: live, its turn ended at its prompt, and asking the user nothing (no
 * permission prompt, question or plan waiting). A working agent takes no hand-on.
 */
export function takesHandOn(agent: Pick<Agent, 'endedAt' | 'state' | 'permissions' | 'ask' | 'removeAsk' | 'plan'>): boolean {
  return agent.endedAt === null && (agent.state === 'idle' || agent.state === 'waiting') && agent.permissions.length === 0 && agent.ask === null && !asksToRemove(agent) && !planPending(agent);
}

/** The agent fields the needs-you rule reads. */
export type NeedsYouFacts = Pick<Agent, 'endedAt' | 'state' | 'permissions' | 'ask' | 'removeAsk' | 'plan' | 'stepsWait' | 'flag' | 'ledBy'>;

/** Why the agent is in the needs-you inbox under `shows` (an ended one only for its flag), or null if it isn't. */
export function needsYouKind(agent: NeedsYouFacts, shows: NeedsYouShows): NeedsYouKind | null {
  // Only a flag that outlives its session (what was never delivered to it) keeps an ended agent here.
  if (agent.endedAt !== null) return agent.flag?.to === 'user' ? 'flagged' : null;
  // A question tool's prompt asks questions, not a permission: it is the agent asking.
  if (agent.state === 'needs-permission' || permissionPrompt(agent) !== undefined) return 'permission';
  if (agent.ask !== null || asksToRemove(agent) || questionPrompt(agent) !== undefined) return 'asks';
  if (planPending(agent)) return 'plan';
  // A steps card it waits on: its set to answer, or a to-do of the user's (none on a record that predates them).
  const card = agent.stepsWait?.kind;
  if (card !== undefined) return card;
  if (agent.flag?.to === 'user') return 'flagged';
  // A crew member's finished turn is its live orchestrator's to handle, not the user's.
  return shows === 'turns' && agent.state === 'waiting' && agent.ledBy === null ? 'turn' : null;
}

/**
 * Each request kind in words, the one table every place that names one reads: `tag` names it on its own (a banner's
 * subtitle, a row's label), `says` is what the agent does, after its name ("asks you"), and `why` is the reason it
 * waits on the user ("a plan to review").
 */
export const REQUEST_WORDS: Record<NeedsYouKind, { tag: string; says: string; why: string }> = {
  permission: { tag: 'Permission', says: 'needs your permission', why: 'a permission prompt' },
  asks: { tag: 'Question', says: 'asks you', why: 'a question in Needs you' },
  plan: { tag: 'Plan to review', says: 'has a plan to review', why: 'a plan to review' },
  steps: { tag: 'Steps to answer', says: 'asks you', why: 'questions in Needs you' },
  todo: { tag: 'Your to-do', says: 'waits on your to-do', why: 'a to-do of yours' },
  flagged: { tag: 'Needs you', says: 'needs you', why: 'it flagged you' },
  turn: { tag: 'Finished', says: 'is waiting for you', why: 'its turn ended' },
};

/** The agent fields `needsYouReading` reads: the rule's, and the times a request's age falls back on. */
export type NeedsYouReadingFacts = NeedsYouFacts & Pick<Agent, 'finishedAt' | 'createdAt'>;

/** Why an agent needs the user, since when, and the words for it: what the badge, the inbox, banners and tiles all read. */
export interface NeedsYouReading {
  kind: NeedsYouKind;
  /** When it began asking: its first permission prompt, its question or plan, its steps card, its flag, or its turn's end. */
  since: string;
  words: (typeof REQUEST_WORDS)[NeedsYouKind];
}

/**
 * Whether the agent needs the user to act, and how (`needsYouKind`), or null. Only a request counts: a permission
 * prompt, a question, a plan, a steps card or to-do, a flag, and with `turns` a finished turn. Last words that ask, open
 * changes at its prompt and a restart that stopped it are not requests: they only mark its tile.
 */
export function needsYouReading(agent: NeedsYouReadingFacts, shows: NeedsYouShows): NeedsYouReading | null {
  const kind = needsYouKind(agent, shows);
  return kind === null ? null : { kind, since: needsYouSince(agent, kind), words: REQUEST_WORDS[kind] };
}

/** When the agent began asking for what `kind` says, as far as its record tells; else when its turn ended, or it began. */
export function needsYouSince(agent: NeedsYouReadingFacts, kind: NeedsYouKind): string {
  const fallback = agent.finishedAt ?? agent.createdAt;
  switch (kind) {
    case 'permission':
      return agent.permissions.map((prompt) => prompt.requestedAt).sort()[0] ?? fallback;
    case 'asks':
      return agent.ask?.askedAt ?? agent.removeAsk?.askedAt ?? questionPrompt(agent)?.requestedAt ?? fallback;
    case 'plan':
      return agent.plan?.presentedAt ?? fallback;
    case 'steps':
    case 'todo':
      return agent.stepsWait?.since ?? fallback;
    case 'flagged':
      return agent.flag?.at ?? fallback;
    case 'turn':
      return fallback;
  }
}

/**
 * Whether an agent waits for the user (`needsYouKind`): the app's needs-you inbox holds these, and the daemon's start
 * banner counts them. A crew member's flag, and its finished turns, go to its live orchestrator, so never count here.
 */
export function waitsForYou(agent: NeedsYouFacts, shows: NeedsYouShows): boolean {
  return needsYouKind(agent, shows) !== null;
}

/**
 * Whether an agent that waits for the user still needs them now: it has not been seen since it began asking, or it
 * flags them (opening its session clears a flag, so one still standing is unread). It counts, and shows needs-you.
 */
export function needsYouNow(agent: NeedsYouFacts & Pick<Agent, 'seen'>, shows: NeedsYouShows): boolean {
  if (agent.flag?.to === 'user') return true;
  return needsYouKind(agent, shows) !== null && !agent.seen;
}

/**
 * What interrupting a turn types: Ctrl-C, which both TUIs take as "interrupt the turn" (as they do Esc). At their
 * prompt, a second one soon after quits, so agents are only sent it mid-turn.
 */
export const INTERRUPT_KEY = '\x03';

/** What an agent's first prompt is called once it is typed and not sent (`Agent.unsent`), or not delivered. */
export const FIRST_PROMPT = 'Its first prompt';

/**
 * What a huddle can watch on its pull request, each a watch of its own: its people's reviews and comments, its
 * approvals, whether it merges (merged, closed, a conflict, behind its base) and its checks. None is on until chosen.
 */
export const HUDDLE_WATCH_KINDS = ['reviews', 'approvals', 'merge', 'checks'] as const;
export type HuddleWatchKind = (typeof HUDDLE_WATCH_KINDS)[number];

/**
 * The board events an agent can ask to be woken for (`board.subscribe`): a pull request of an agent in its zone or its
 * crew approved, or its checks gone green; a review finished; the last gate run under way ending; and one of its crew
 * finished, or stuck (a flag, or quiet). Nobody is subscribed until they ask.
 */
export const BOARD_EVENT_KINDS = ['pr-approved', 'pr-green', 'review-landed', 'test-slot-free', 'crew-done', 'crew-stuck'] as const;
export type BoardEventKind = (typeof BOARD_EVENT_KINDS)[number];

/** What each event kind is, in a few words, as the lists of them say. */
export const BOARD_EVENT_WORDS: Record<BoardEventKind, string> = {
  'pr-approved': 'a pull request in your zone or your crew is approved',
  'pr-green': "a pull request in your zone or your crew has all its checks green",
  'review-landed': 'a review in your zone or your crew is finished',
  'test-slot-free': 'the last gate run under way ended',
  'crew-done': 'one of your crew finished its work',
  'crew-stuck': 'one of your crew needs you, or has gone quiet',
};

/** Where one watch's news goes: onto the huddle's tile, to its chat, or both. Both off is the watch off. */
export interface HuddleWatchSwitch {
  tile: boolean;
  chat: boolean;
}

/** One watch's switches as a word, for the CLI and MCP: `off`, `tile` (On tile), `chat` (Tell chat) or `both`. */
export const HUDDLE_WATCH_MODES = ['off', 'tile', 'chat', 'both'] as const;
export type HuddleWatchMode = (typeof HUDDLE_WATCH_MODES)[number];

/**
 * What a huddle's chat is (`Agent.chatKind`): `implementer`, one session that talks to the user and writes the code; or
 * `lead`, which talks and runs the huddle while a builder helper writes the code on the chat's branch, in its worktree.
 */
export const HUDDLE_CHAT_KINDS = ['implementer', 'lead'] as const;
export type HuddleChatKind = (typeof HUDDLE_CHAT_KINDS)[number];
/** A new huddle's chat builds, so there are fewer sessions, unless its prefab or the user says otherwise. */
export const DEFAULT_HUDDLE_CHAT_KIND: HuddleChatKind = 'implementer';

/**
 * Where a huddle puts the agents it starts (`Agent.newAgentsOn`): `huddle`, inside it, as its helpers, on its own board;
 * or `board`, on the main board, each a huddle of its own, as an orchestrator's are.
 */
export const NEW_AGENTS_ON = ['huddle', 'board'] as const;
export type NewAgentsOn = (typeof NEW_AGENTS_ON)[number];

/** What a huddle puts its starts on when it was never set, and what Settings' default is until it is. */
export const DEFAULT_NEW_AGENTS_ON: NewAgentsOn = 'huddle';

/** How often a huddle's watches read its pull request, in minutes, as its settings offer. */
export const HUDDLE_WATCH_EVERY_MINUTES = [2, 5, 15] as const;
export type HuddleWatchEvery = (typeof HUDDLE_WATCH_EVERY_MINUTES)[number];
export const DEFAULT_HUDDLE_WATCH_EVERY: HuddleWatchEvery = 5;

/** A huddle's watches: each kind's switches, and how often they read its pull request (and once after a push). */
export type HuddleWatchSettings = Record<HuddleWatchKind, HuddleWatchSwitch> & {
  everyMinutes: HuddleWatchEvery;
  /** Whether a push after a review that asked for changes starts the next review round. On unless turned off. */
  nextRound: boolean;
};

/** A change to a huddle's watches: the kinds named, as switches or a word, and how often; the rest stay as they are. */
export interface HuddleWatchChange {
  watches?: Partial<Record<HuddleWatchKind, HuddleWatchSwitch | HuddleWatchMode>>;
  everyMinutes?: HuddleWatchEvery;
  nextRound?: boolean;
}

/** One thing a watch saw change: a review, an approval, a merge, a conflict, checks failing or passing again. */
export interface HuddleWatchNews {
  kind: HuddleWatchKind;
  /** It in a line, as the tile and the chat show it: "sam approved", "Checks failing: 1 of 3 passing". */
  text: string;
  /** When it happened on GitHub, or when the check saw it if GitHub gives no time. */
  at: string;
  /** Whose it is, for a review or a comment; null for the rest. */
  by: string | null;
}

/**
 * What a huddle's watches show (`Agent.watch`): its settings, the pull request they read, what the last check saw,
 * and the news its tile has not shown yet.
 */
export interface HuddleWatch {
  settings: HuddleWatchSettings;
  /** The huddle's pull request: its chat's or a helper's, the newest open one first. Null until one is opened. */
  pullRequest: { repo: string; number: number; url: string; state: PullRequestState } | null;
  /** What the last check read of it, for the tile's watch icons; null before the first. */
  seen: {
    /** Its people's latest review, not a bot's nor the user's own; `state` is '' for one by someone outside the repo. */
    lastReview: { by: string; state: string; at: string } | null;
    /**
     * Who of the repo's own people approved it, and what its reviews add up to under the repo's rules (`APPROVED`,
     * `REVIEW_REQUIRED`, …), which a bot's or the user's own approval may move too.
     */
    approvals: { by: string[]; decision: string | null };
    merge: { state: PullRequestState; mergeable: string; mergeStateStatus: string };
    checks: { state: ChecksState; passing: number; total: number };
  } | null;
  /** The news of watches with On tile that the tile has not shown yet (`huddle.readWatches` clears it), oldest first. */
  news: HuddleWatchNews[];
  /**
   * The huddle's ask from its watches: `new-review` while a review or approval is news on its tile that its chat was
   * not told of (Tell chat off), as then it is the user's to read. Null for none.
   */
  ask: 'new-review' | null;
  /** When it last read the pull request; null before the first. */
  checkedAt: string | null;
  /** Why the last check failed (signed out of `gh`, GitHub's rate limit), or null. */
  problem: string | null;
}

/**
 * An agent: a session running a harness in its own worktree, drawn as a tile in any zone or loose on the board. Where
 * its tile sits is only where it is drawn: its repo, worktree, branch and linked issue stay its own.
 */
export interface Agent {
  /** The agent's session. */
  sessionId: string;
  /** The board its tile is on. */
  boardId: string;
  /** The zone its tile sits in, or null for loose on the board. */
  zoneId: string | null;
  /** Where its tile is, in its zone or on the board; null until it has a place, when the board slots it in. */
  position: TilePosition | null;
  /**
   * The repo its worktree and branch were made in: the one it was started from, or its zone's. For an external session
   * resumed in its own folder, that folder's repo, or the folder itself outside git (with `branch` '').
   */
  repoRoot: string;
  harness: Harness;
  /** The account (`Account.id`) it started on, which it keeps while its tile exists. */
  account: string;
  /** The model it was started with, or null for its harness's default. */
  model: string | null;
  /**
   * Its reasoning effort (`Effort`), or null for its harness's own: what it was started with, or last set to
   * (`agent.setEffort`), which a restart starts it with.
   */
  effort: Effort | null;
  /**
   * When a live agent takes the `effort` it was last set to, if not yet: once its turn ends (`after-turn`, typed at its
   * prompt then), or only when it is next started (`restart`: its harness can't change it live). Null once it has it.
   */
  effortPending: EffortPending | null;
  /** The names in its own launch settings (`LaunchSettings`), never their values; null for none. */
  launchSettings: LaunchSettingKeys | null;
  /** The role it was started in, or null for none. */
  role: AgentRole | null;
  /** A custom role's name, as `parseRole` read it: `designer`. Null for any other role, or a custom one unnamed. */
  roleName: string | null;
  /**
   * For an agent started as a reviewer or follow-up reviewer: the branch it reviews and the commit it checked
   * out, detached, in a worktree of its own (its `branch` is then ''). Null for any other agent.
   */
  reviews: ReviewedBranch | null;
  name: string;
  /**
   * What it is working on: the task it was started with. For an agent started from an issue, the typed task, else the
   * issue's description, which follows the issue it is linked to if it is known to be an issue's.
   */
  description: string;
  /**
   * The branch its worktree is on now, for its tile, pull request lookup and `--base`: '' for an external
   * session resumed outside git, or on a detached HEAD, in its own folder. After a checkout of another branch it is that
   * one; while HEAD is detached, the last branch it was on (see `detached`).
   */
  branch: string;
  /** The branch it owns: what closing it checks for unsaved work and deletes, and a pull request is opened from. A rename moves it; a checkout does not. */
  ownedBranch: string;
  /** Its worktree's HEAD is detached: `branch` is the last branch it was on. */
  detached: boolean;
  /**
   * Absolute path of its git worktree (ADR-0007); for an external session resumed in its own folder, that folder's
   * worktree, or the folder itself outside git (`ownsWorktree` false).
   */
  worktree: string;
  /** Where its harness started: the worktree, or the zone's folder inside it. */
  cwd: string;
  state: AgentState;
  /** What the user should know about how it ran, e.g. why agent-board stopped it; null when there is nothing. */
  notice: string | null;
  /**
   * Its daemon went away under it mid-turn, and no turn has begun since: resuming it in its conversation types the
   * continue line, and so does `agent.carryOn` once the daemon's start has brought it back. Absent from an older daemon.
   */
  cutOffMidTurn?: boolean;
  /**
   * Of an agent cut off mid-turn, whether it was on a permission prompt, asking rather than working: Wake all after a
   * restart leaves it asleep. Absent from an older daemon.
   */
  cutOffAsking?: boolean;
  /**
   * The daemon's start brought it back after the restart that stopped it, typed nothing, and it has not ended since: the
   * restart banner counts it. Absent from an older daemon.
   */
  backAfterRestart?: boolean;
  /**
   * Stopped by restart, and the daemon's start is bringing it back now: the restart banner waits for it, so Wake all
   * doesn't race the start's own resume. Absent from an older daemon.
   */
  comingBackAfterRestart?: boolean;
  /**
   * When it was paused (`agent.pause`, `orchestrator.pause`) and by whom: the orchestrator's name as it is now and its
   * session id, or both null for the user.
   * Set while it is `hibernated`; null once it wakes or is closed, and for an agent never paused.
   */
  hibernated: { at: string; by: string | null; byId: string | null } | null;
  /** The conversations it had before a fresh restart started a new one in its tile, oldest first; their transcripts stay on disk. */
  earlierConversations: EarlierConversation[];
  /** The tracker issue it works on, or null. */
  issue: LinkedIssue | null;
  /**
   * What it says it is doing now, set from its own session (`agent-board status set`, ADR-0010); null until it sets
   * one, when its tile shows its `description`.
   */
  status: AgentStatus | null;
  /** The pose it set for its character, while it lasts; null for none, when the board draws its own. */
  character: AgentCharacter | null;
  /**
   * The work category it set for itself (`board.setStatus` with `category`, ADR-0024), or its orchestrator set for it:
   * what kind of wait its work is in. Null until one is set, and once cleared, when the board guesses (`workCategory`).
   */
  workCategory: AgentWorkCategory | null;
  /**
   * What it says it is for, in at most `MAX_PURPOSE_LENGTH` characters (`board.setStatus` with `description`), or its
   * orchestrator said for it: ⌘K's sub line for it and its tile's tooltip. Unlike its status, it stays until it is set
   * again; null while none is set. Not its `description`, the task it was started with.
   */
  purpose: string | null;
  /** Who last renamed its tile, when, and from what (`orchestrator.rename`, or the user's rename); null before any rename. */
  renamed: TileChange | null;
  /** Who last set what it is for (`purpose`), when, and from what; null before any set. */
  described: TileChange | null;
  /**
   * When it said its work is finished: it handed off (`board.handoff`) or set its status as done
   * (`board.setStatus` with `done`). A turn ending is not finishing: an agent may end turns while its background work
   * runs. Null until then, and again from its next prompt.
   */
  workFinishedAt: string | null;
  /** Whether the user muted its OS notifications. It still counts in the needs-you inbox. */
  muted: boolean;
  /**
   * Whether its tile is pinned expanded (`agent.setPinnedExpanded`): it stays expanded where it is, at its size, and
   * opens again by itself whenever its tile is back. Nothing collapses, moves or resizes it until it is unpinned, and
   * Arrange and other expanded tiles go round it. Dropped once it is closed (`isClosed`).
   */
  pinnedExpanded: boolean;
  /**
   * Whether the user has opened its session since it last began asking (`agent.markSeen`): its current ask is read, so it
   * stops counting towards the badge, the dock and the menu bar, and its tile drops the needs-you look. The next time it
   * works, or a new permission prompt comes, it is cleared and the agent needs the user again.
   */
  seen: boolean;
  /**
   * The GitHub pull requests made from its branch, newest first, with their state and checks: as last seen by the
   * daemon, which asks gh every minute or so. Empty when the repo is not on GitHub.
   */
  pullRequests: PullRequest[];
  /**
   * When none of `pullRequests`, the pull requests its work went into on other branches: those of the
   * branches it pushed its own commits to (its upstream among them), else the one holding its newest pushed commit. For
   * its tile alone: they are not its own, so nothing merges, gates or cleans them up from it.
   */
  pushedPullRequests: PullRequest[];
  /** The pull requests it recorded (`records`) that are neither of those, as gh last saw them: for its sidebar alone. */
  recordedPullRequests: PullRequest[];
  createdAt: string;
  /** Set once its process has ended. */
  endedAt: string | null;
  /** How its process exited, once it has: null while it runs, or when a signal ended it. */
  exitCode: number | null;
  /**
   * Once it has ended, the login shell its pane dropped into, in its folder, while that shell runs: the session its
   * terminal shows instead of its own. Null otherwise.
   */
  shellSessionId: string | null;
  /** Its own harness, while the user runs it by hand in the shell its pane dropped into (the tile shows it, and Restart waits). */
  shellHarness: Harness | null;
  /**
   * For a Claude agent the daemon started: whether that session got `FORCE_HYPERLINK=1` from the clickable links setting,
   * so Settings can offer a restart to those started the other way. Null for Codex, and for a session this daemon did
   * not start (an external one, or one that outlived the daemon).
   */
  clickableLinks: boolean | null;
  /** The subagents it has spawned that are still running, or finished a moment ago; oldest first. */
  subagents: Subagent[];
  /**
   * The commands it left running in the background that still run, longest-running first, once its turn is over: while
   * it is `on-command`, and beside the state of one whose turn failed, hit its limit or ended on a question. Empty mid-turn.
   */
  commands: BackgroundCommand[];
  /** The shells a Claude agent left running, oldest first, while it works too; empty for Codex. They say nothing of its state. */
  shells: AgentShell[];
  /**
   * The workflows a Claude agent runs in the background, oldest first, while it works too; empty for Codex. At its prompt
   * with one running it is `on-command`, as with a command.
   */
  workflows: AgentWorkflow[];
  /**
   * What it last said to the user, the context for answering it: its final message from the turn it last finished
   * (`Stop`), or the message of a mid-turn request for input. Null before then, and from each new prompt until then.
   */
  lastMessage: string | null;
  /**
   * Since when it has been compacting its conversation (its harness's `PreCompact` hook, until `PostCompact`, its turn
   * ending or its next prompt); null while it isn't.
   */
  compactingSince: string | null;
  /**
   * When its shown `state` began, timed by the daemon as it reads the agent. A hand-off is timed as part of the state it
   * came from, so it never restarts the time. After a daemon restart, a paused or ended agent keeps its row's time; any
   * other starts at the restart.
   */
  stateSince: string;
  /**
   * When its own turn last ended with a final message (`Stop`), kept across a new prompt and a daemon restart; null
   * before its first. A manual edge out of it has something new to send once this is after its last delivery.
   */
  finishedAt: string | null;
  /**
   * It is `waiting` on a question or dialog that stopped it in the middle of a turn, not at its prompt: its work stays
   * in view though its pull request merged (`stageOf`). Left out otherwise.
   */
  askingMidTurn?: true;
  /**
   * The tool calls, its own or its subagents', waiting for the user's permission, oldest first. While any is, the
   * agent is `needs-permission`.
   */
  permissions: PermissionPrompt[];
  /**
   * The question it asks the user through the board (`board.ask`) and waits on, mid-turn; null while it asks
   * none. While it asks, it is `waiting`.
   */
  ask: AgentAsk | null;
  /**
   * A steps card it waits on the user for, between turns (Needs you): its set of questions not yet sent, or a to-do of
   * the user's it waits on (`steps wait`). Null while it waits on none, and always for an ended agent.
   */
  stepsWait: AgentStepsWait | null;
  /**
   * The tiles it asks the user to remove (`orchestrator.askRemove`); null while it asks none. While a call of
   * its waits on it, mid-turn, it is `waiting`; one it left (`left`) waits on the user without it.
   */
  removeAsk: RemoveAsk | null;
  /**
   * Its latest plan (`board.presentPlan`): v1, v2… with its decision once the user has made one. While that is
   * still to make, it waits on it and is `waiting`. Null before its first; `plan.list` has them all, with their bodies.
   */
  plan: PlanSummary | null;
  /** The documents it has shown the user (`board.showDoc`), first shown first. */
  docs: DocumentSummary[];
  /** Its cron schedule, which makes it a long-lived agent; null for none. */
  schedule: AgentSchedule | null;
  /** For a reviewer, the agent whose work it reviews, its implementer; null for any other agent. */
  reviewOf: string | null;
  /** How many review rounds it may have: `DEFAULT_REVIEW_CAP` unless the user set it (`review.setCap`). */
  reviewCap: number;
  /**
   * Whether agent-board made its worktree and branch, which deleting it removes. False for an external session resumed
   * in its own folder (`external.resume`): deleting it only takes it off the board.
   */
  ownsWorktree: boolean;
  /** When the daemon removed its worktree, its pull request merged and nothing in it unsaved. Its branch stays. Absent otherwise. */
  cleanedUp?: { at: string };
  /** Whether it is the Captain (ADR-0019): the one agent the user asks for work, at most one per board. */
  master: boolean;
  /**
   * Whether it runs in its group's own folder (`Zone.groupFolder`), outside git: it has no worktree or branch, and the
   * app runs no git there (no branch reads, gate, pull requests or checkout warning). Deleting it leaves the folder,
   * which the group's other agents with no repo share. Kept as it was started, so it stays one if the folder is made a
   * git repo later.
   */
  plainFolder: boolean;
  /** The orchestrator that started it, or null for an agent the user started (or once that orchestrator is removed). */
  spawnedBy: string | null;
  /**
   * The orchestrator that started it, once that one is removed and until another takes its crew over
   * (`orchestrator.handover`): its session id and name. Null for an agent the user started, and while `spawnedBy` is set.
   */
  orphanedFrom: { sessionId: string; name: string } | null;
  /**
   * The huddle it is a helper of: the session id of that huddle's chat, which started it, or started the agent that
   * did. Null for an agent in no huddle, a huddle's chat among them. Its questions and flags go to that chat (`ledBy`),
   * whoever started it; cleared once the chat is removed.
   */
  huddle: string | null;
  /**
   * Whether it is a huddle's chat: the agent the huddle is, which runs its loop and starts its helpers (designer,
   * builder, reviewer) into it. Kept as it was started.
   */
  huddleChat: boolean;
  /**
   * For a huddle's chat, which kind it is (`HuddleChatKind`): the implementer, which writes the huddle's code itself, or
   * its own lead, whose builder helper does. Left out for every other agent.
   */
  chatKind?: HuddleChatKind;
  /**
   * For a huddle's chat, where the agents it and its helpers start go (`huddle.setNewAgentsOn`): inside the huddle, or on
   * the main board as huddles of their own. Set as it starts, from Settings' `newAgentsOn` (`board` for an orchestrator
   * role). Left out for every other agent.
   */
  newAgentsOn?: NewAgentsOn;
  /**
   * For a helper started from outside its huddle (a reviewer started on a huddle agent's branch): its flags, questions
   * and plans go to whoever started it, the agent (`spawnedBy`) or the user, not to the huddle's chat. Left out otherwise.
   */
  reportsToStarter?: true;
  /**
   * For a huddle's chat, the kind it switches to at the next hand-off (`huddle.setChat`), while that waits for one: its
   * own turn's end, to become the lead; its builder's hand-off, to become the implementer. Left out while none waits.
   */
  chatSwitch?: HuddleChatKind;
  /** A huddle's chat's watches on its pull request (`huddle.setWatches`); left out for every other agent. */
  watch?: HuddleWatch;
  /** The reviews kept of its branch, by round (`keptReview.list` has their text); left out for a reviewer, and with none. */
  reviewRounds?: KeptReviewRound[];
  /**
   * Where its tile sits on its huddle's own board (`agent.placeOnHuddle`): a helper's on its huddle's, a huddle chat's
   * on its own. Board coordinates on that board, apart from `position`, its place on the main board. Left out until it
   * is placed there, and for an agent in no huddle.
   */
  huddlePlace?: HuddleBoardPlace;
  /**
   * The name of the orchestrator that started it while that one is live, else null (a loose agent, or one whose
   * orchestrator has ended); for a helper, its huddle's chat while that one is live. Its turns, questions and open
   * changes go to that agent, not the user.
   */
  ledBy: string | null;
  /** What it flagged for attention (`board.needsYou`) and hasn't cleared; null for none. */
  flag: AgentFlag | null;
  /**
   * What it last told the user is done (`board.alert`), until the user opens its session or it is deleted; absent
   * for none. Never a request: it counts toward no badge and gives its tile no needs-you look.
   */
  alert?: AgentAlert;
  /**
   * What it recorded about its own work (`board.record`), for its sidebar: the pull requests it opened, its hand-off
   * docs (and those its crew recorded for it), and the agents it started; oldest first. Deleted ones stay, with
   * `deletedAt`, so what gh or hooks guess of the same entry stays hidden too.
   */
  records: AgentRecord[];
  /** The page it wrote for its sidebar (`board.setPage`); null until it writes one, or once it clears it. */
  page: AgentPage | null;
  /** Its worktree's `.agent-board/handover.md`, absolute, while that file is there: a hand-off doc guessed, not recorded; else null. */
  guessedDoc: string | null;
  /**
   * What was typed at its prompt and never sent, or null: a hand-off, a scheduled run or a message the board typed
   * there, whose Enter, pressed again, started no turn (`Hand-off from impl`). Nothing more is typed at it until it is
   * sent (`agent.sendUnsent`) or cleared (`agent.clearUnsent`), a hook of its turn says it was taken, Enter, Ctrl-C or
   * Ctrl-U is typed in its terminal, or its session ends.
   */
  unsent: string | null;
  /**
   * Its first prompt, typed at its prompt only once its session is up (its `SessionStart`), while its session has
   * been given up on saying so: still `starting` past its limits, or relaunched a minute ago with no `SessionStart`.
   * Nothing is typed at it blind, as Enter on a startup screen would answer it; the tile offers it to send
   * (`agent.typeFirstPrompt`), and the agent is flagged (`flag`), unless it flags something of its own, until it is
   * typed or the user opens the agent. Null otherwise, while Claude's trust screen is up (`trustFolder`), and once
   * its `SessionStart` comes (not one after a compaction: it is typed then), its prompt shows on its screen (it is
   * typed then too), or its session ends.
   */
  untypedPrompt: string | null;
  /**
   * The folder Claude's trust screen asks about, while the live Claude agent's first prompt waits on it: Claude shows
   * it in a folder it has never opened, and fires no `SessionStart` until it is answered. The flag says so to the user,
   * never an orchestrator; `agent.trustFolder` answers it as the user asks, and the first prompt is typed once the
   * session is up. Nothing is typed there otherwise, as Enter picks `No, exit`. Null otherwise.
   */
  trustFolder: string | null;
  /**
   * Whether its zone's setting (`Zone.trustsFolder`) answered Claude's trust screen for it, in place of the user: its
   * tile says "trusted by this zone's setting". Kept once answered.
   */
  trustedByZone: boolean;
  /** How many messages sent before the live agent's session was up wait to be typed, after its first prompt. */
  queuedUntilUp: number;
  /**
   * How many messages other agents sent the live orchestrator mid-turn wait for a turn of its to end, to be typed one
   * after another, each a turn of its own (`queued-after-turn`); and those sent while the user was typing at its prompt,
   * waiting for them to stop (`queued-while-typing`).
   */
  messagesWaiting: number;
  /**
   * While a message kept for the agent waits (`messagesWaiting`), since when the oldest has, and why it was not typed
   * when last tried (`it is paused`, `it needs permission first`), if it was: its tile says so once it has waited longer
   * than expected (`MESSAGE_WAIT_SHOWN_MS`). Absent while none waits.
   */
  messageWait?: { since: string; why: string | null };
  /**
   * What was sent to the agent before its session was up and never typed, oldest first: its session ended first, its
   * first prompt was left unsent, or a question or permission prompt was up when its turn came. Its sender heard it was
   * queued, so it is kept, and flagged to the user (a flag that outlives its session), until the user resends it
   * (`agent.resendUndelivered`) or clears it (`agent.clearUndelivered`). A hand-off goes back to its edge instead.
   */
  undelivered: UndeliveredMessage[];
  /**
   * Its harness starting: while it is `starting`, and kept once it ended before its session's first hook (it never
   * came up). Null otherwise.
   */
  startup: AgentStartup | null;
  /**
   * The live agent stopped showing `starting` before its session sent any hook (hooks off, not installed, or unable to
   * reach the daemon), and none has come since: the board can't follow its turns, so its state, needs-you and hand-offs
   * don't work. Its tile says so. Cleared by its first hook.
   */
  hooksSilent: boolean;
}

/** Something sent to an agent before its session was up and never typed (`Agent.undelivered`). */
export interface UndeliveredMessage {
  /** What it was: `A message`, `A scheduled run`. */
  what: string;
  text: string;
  /** Why it wasn't typed. */
  reason: string;
}

/** An agent's harness starting, as its tile shows it (`Agent.startup`). */
export interface AgentStartup {
  /** The last line its terminal showed, or null before it showed any. */
  output: string | null;
  /** It ended before its session's first hook: its start failed, and Restart retries it in the same worktree. */
  failed: boolean;
}

/** What starting an agent does before its session runs, in order (`AgentStart`). */
export const START_STEP_KINDS = ['issue', 'worktree', 'launch'] as const;
export type StartStepKind = (typeof START_STEP_KINDS)[number];

/** One step of starting an agent: done, under way, or what it failed at. */
export interface StartStep {
  kind: StartStepKind;
  state: 'done' | 'now' | 'failed';
  /** What it made, once done: the issue's short id, or the new worktree's branch (its folder, with no branch). */
  detail: string | null;
}

/**
 * An agent being started, before it is an agent (`agent.starts`): its tile is on the board from the moment it is asked
 * for, showing each step as it happens, and turns into the agent's own, under the same session id, once its session
 * runs. One that failed stays with its error, for Retry (`agent.retryStart`) or Delete (`agent.dismissStart`); what
 * it made before it failed is undone. Kept in the daemon's memory only.
 */
export interface AgentStart {
  /** The session id its agent will have. */
  sessionId: string;
  boardId: string;
  zoneId: string | null;
  /** Where its tile was put, relative to its zone; null to be laid out there. */
  position: { x: number; y: number } | null;
  name: string;
  harness: Harness;
  model: string | null;
  effort: Effort | null;
  /** The orchestrator starting it, whose crew its tile sits in; null for the user's. */
  spawnedBy: string | null;
  /** It starts a huddle's chat (`AgentStartParams.huddleChat`): its tile is its huddle's from the moment it is asked for. */
  huddleChat: boolean;
  steps: StartStep[];
  /** Why it failed, or null while it is still going. */
  error: string | null;
  /**
   * The error is the warning a Codex agent's worktree has Codex config of its own (`AGENT_ERROR.projectCodexConfig`):
   * a retry must confirm it (`allowProjectCodexConfig`).
   */
  confirm: boolean;
}

/**
 * An agent's "please look" (`board.needsYou`): no question, nothing held. It goes to the agent's orchestrator while
 * that one is live, else to the user, in the needs-you inbox. The agent clears it, or the user by opening its session;
 * its orchestrator by sending it a message. Its session ending clears it. Kept in memory only.
 */
export interface AgentFlag {
  /** Names this flag: a new one, even with the same reason, has a new id. */
  id: number;
  /** Why, in the agent's words: one line, at most `MAX_FLAG_LENGTH`. */
  reason: string;
  at: string;
  /** Who it reaches: the user, or the live orchestrator that started the agent. */
  to: 'user' | 'orchestrator';
  /** For an orchestrator's flag, the crew member it passes on, by name; else null. */
  via: string | null;
  /**
   * A shell line the user must run outside the app before the agent can go on (`gh auth login`), at most
   * `MAX_FLAG_LENGTH`; absent when the flag asks for no command.
   */
  run?: string;
}

/** Longest reason a flag takes. */
export const MAX_FLAG_LENGTH = 300;

/**
 * An agent telling the user something is done (`board.alert`): a line, and a link to go with it. It is the agent's
 * choice to send one; the board never does. Unlike a flag it asks nothing: it shows in the inbox's Done list, apart
 * from Needs you, and raises a banner unless Settings turns those off. Kept in memory, through its session's end, until
 * the user opens the agent's session.
 */
export interface AgentAlert {
  /** Names this alert: each call makes a new one. */
  id: number;
  /** What is done, in the agent's words: one line, at most `MAX_ALERT_LENGTH`. */
  line: string;
  /** An https link to go with it (a pull request, a page), or null. */
  link: string | null;
  at: string;
  /** Whether it raises a banner: false when it came within `ALERT_INTERVAL_MS` of the agent's last banner. */
  banner: boolean;
  /** How many earlier alerts, not yet read, it stands in place of. */
  folded: number;
}

/** Longest line an alert takes. */
export const MAX_ALERT_LENGTH = 300;

/** How long after an agent's alert raised a banner its next ones raise none, folding into its Done row instead. */
export const ALERT_INTERVAL_MS = 5 * 60_000;

/** How long a message kept for an agent waits before its tile says so, and why (`Agent.messageWait`). */
export const MESSAGE_WAIT_SHOWN_MS = 2 * 60_000;

/**
 * Why what is kept for an agent whose session ended, not paused, is not typed (`Agent.messageWait`): it waits for the
 * session the user starts next, as nothing starts the agent again for a message. Its tile says so at once.
 */
export const MESSAGE_WAIT_NEXT_SESSION = 'it waits for its next session';

/**
 * What `board.ask` and `board.presentPlan` answer a crew member whose orchestrator is live: its question or plan went to
 * that orchestrator as its flag, and nothing waits. The orchestrator answers with its next message.
 */
export interface SentToOrchestrator {
  sentTo: 'orchestrator';
  /** The orchestrator's name. */
  name: string;
}

/** Where in its worktree a crew member's question too long for a flag is written in full, with its options, for its orchestrator to read. */
export const CREW_QUESTION_PATH = '.agent-board/question-for-review.md';

/** Where in its worktree a crew member's plan is written for its orchestrator to read, by format. */
export const CREW_PLAN_PATH: Record<PlanFormat, string> = { markdown: '.agent-board/plan-for-review.md', html: '.agent-board/plan-for-review.html' };

/** The branch a reviewer reviews, and the commit of it its detached checkout is at. */
export interface ReviewedBranch {
  branch: string;
  head: string;
}

/**
 * A long-lived agent's cron schedule: the clock joined to it that messages it (`ClockData`), the soonest of them if it
 * has more. At each fire time the daemon starts a run: it sends `prompt` to the agent as its next message, relaunching
 * the agent first if its session has ended. A fire time at which the agent is still working, rate-limited, waiting for
 * you, or has a draft typed at its prompt, is skipped. One after a failed turn runs.
 */
export interface AgentSchedule {
  /** The clock's board item id. */
  clockId: string;
  /** Five fields (minute, hour, day of month, month, day of week) or a macro such as `@daily`, in the daemon's local time. */
  cron: string;
  prompt: string;
  enabled: boolean;
  /** When it next fires; null while disabled. */
  nextRunAt: string | null;
  /** The last time it fired, or null if it hasn't yet. */
  lastRun: ScheduleRun | null;
  /** Whether the clock pauses the agent once each run's turn ends (`ClockData.hibernate`), until its next run wakes it. */
  hibernates: boolean;
  /** Whether each run wakes the agent in a new conversation (`ClockData.startsFresh`), not carrying on its own. */
  startsFresh: boolean;
}

/** A schedule as the user sets it. */
export interface ScheduleSpec {
  cron: string;
  prompt: string;
  /** True by default. */
  enabled?: boolean;
}

/**
 * How a clock's run went: `started` (its message was sent), `skipped` (`reason` says why), `running` (its fresh agent
 * is at work), `done` (its fresh agent finished) or `failed`.
 */
export const CLOCK_RUN_OUTCOMES = ['started', 'skipped', 'running', 'done', 'failed'] as const;
export type ClockRunOutcome = (typeof CLOCK_RUN_OUTCOMES)[number];

/** One time a schedule fired: the run it started, or why it skipped. */
export interface ScheduleRun {
  /** The fire time it was due at. */
  dueAt: string;
  /** When it went off: later than `dueAt` if the machine slept through it. */
  firedAt: string;
  outcome: ClockRunOutcome;
  /** Why it skipped or failed, e.g. `it was still running`; null otherwise. */
  reason: string | null;
}

/** What a clock does when it fires: messages the agent it is joined to, or starts a fresh agent for the run. */
export const CLOCK_ACTIONS = ['message', 'fresh'] as const;
export type ClockAction = (typeof CLOCK_ACTIONS)[number];

/**
 * What a clock does with its agent once a run's turn has ended: `hibernate` pauses it (its conversation kept, so the
 * next run carries on from what it has seen), `close` gives every run a fresh agent and closes it (a `fresh` clock),
 * and `idle` leaves it at its prompt (a `message` clock that doesn't hibernate).
 */
export const CLOCK_MODES = ['hibernate', 'close', 'idle'] as const;
export type ClockMode = (typeof CLOCK_MODES)[number];

/** A clock's mode, from what it does and whether it hibernates its agent: a clock made before modes doesn't. */
export function clockMode(data: Pick<ClockData, 'does' | 'hibernate'>): ClockMode {
  if (data.does === 'fresh') return 'close';
  return data.hibernate === true ? 'hibernate' : 'idle';
}

/** The fields of a clock's data that set `mode`. */
export function withClockMode(mode: ClockMode): Pick<ClockData, 'does' | 'hibernate'> {
  return { does: mode === 'close' ? 'fresh' : 'message', hibernate: mode === 'hibernate' };
}

/**
 * Where a fresh agent's result goes: the clock's run history alone, the history and an agent note where its tile was,
 * or the history and a hand-off to another agent (`handoffTo`).
 */
export const CLOCK_RESULTS = ['history', 'note', 'handoff'] as const;
export type ClockResult = (typeof CLOCK_RESULTS)[number];

/** How a clock starts a fresh agent: its harness, model and role (null for the defaults). */
export interface ClockFreshAgent {
  harness: Harness;
  model: string | null;
  role: string | null;
  /** Whether the agent is removed once its run finishes. */
  closeWhenDone: boolean;
}

/** Whether `fresh` is how a fresh agent starts: a clock's, or a queue's drain's. */
export function isFreshAgent(fresh: unknown): fresh is ClockFreshAgent {
  if (typeof fresh !== 'object' || fresh === null) return false;
  const f = fresh as Record<string, unknown>;
  return (
    (HARNESSES as readonly unknown[]).includes(f.harness) &&
    (f.model === null || typeof f.model === 'string') &&
    (f.role === null || typeof f.role === 'string') &&
    typeof f.closeWhenDone === 'boolean'
  );
}

/**
 * A clock's `data`: a schedule on the board. It fires on `cron` while `enabled`, and either messages `agent` with
 * `prompt`, or starts a fresh agent in its own zone with `prompt` as its task, waits for its turn to end, routes its
 * final message by `result`, and closes it. A clock that can't fire (no agent, no zone for a fresh one, no prompt) is
 * not set, and never planned.
 */
export interface ClockData {
  cron: string;
  enabled: boolean;
  does: ClockAction;
  /** The agent it messages (`message`); null while unjoined. */
  agent: string | null;
  /**
   * Whether a `message` clock pauses its agent once each run's turn has ended (`clockMode` `hibernate`). Missing on a
   * clock made before it, which doesn't.
   */
  hibernate?: boolean;
  /**
   * Whether a `message` clock wakes its agent in a new conversation each run (New conversation), in the same tile,
   * worktree and branch, the old one kept in its earlier conversations; a live agent at its prompt is ended first.
   * Missing on a clock made before it, which carries on its agent's conversation.
   */
  startsFresh?: boolean;
  /** What it sends the agent, or a fresh agent's task. */
  prompt: string;
  fresh: ClockFreshAgent;
  result: ClockResult;
  /** The agent a fresh agent's result is handed to (`result` `handoff`). */
  handoffTo: string | null;
  /** Whether it is drawn folded to a pill. */
  folded: boolean;
  /**
   * Whether an unjoined `message` clock starts its own agent on its first fire, as a fresh one starts (`fresh`'s
   * harness, model and role, under the clock, named from its task), then joins it. Missing on a clock made before it.
   */
  startsAgent?: boolean;
  /** The agent that last set its mode (`clock.self`), and why; the user setting the mode clears it. */
  modeSetBy?: ClockMark | null;
  /** The agent that turned it off (`clock.self`), and why; the user turning it on again clears it. */
  stoppedBy?: ClockMark | null;
  /**
   * The day it was turned off until (`YYYY-MM-DD`, the daemon's own day), when it was given one. On that day the user
   * gets a to-do to turn it on again or move the date: the clock never turns itself on. Turning it on clears it; missing
   * on a clock turned off with no date.
   */
  offUntil?: ClockOffUntil | null;
  /**
   * Whether a Spine zone set it aside because the row along its top had no room for it: the board hides it, and its
   * zone shows a "+N" chip for it instead. Missing on a clock that was never set aside.
   */
  tucked?: boolean;
  /**
   * A script the user set (`clock.setOnlyIf`) that each fire runs first: exit 0 runs the clock, with what the script
   * printed added to its prompt; any other exit skips the run, and no agent is woken. Missing on a clock without one.
   */
  onlyIf?: ClockOnlyIf | null;
}

/**
 * A clock's only-if script. It runs in its agent's folder, else its zone's, for at most a minute. `cwd` is that folder
 * and `fingerprint` what the command ran there (`commandPlan`), both as they were when the user set it: once either
 * changes (an agent can move its clock to another folder, by joining it or making it start fresh agents), the clock
 * skips until the user sets it again. Only the user sets one: no agent path, template or prefab carries it.
 */
export interface ClockOnlyIf {
  command: string;
  /** Missing on a script set before it: that clock skips, as moved, until the user sets it again. */
  cwd?: string;
  fingerprint: string;
}

/** The longest only-if command. */
export const MAX_CLOCK_ONLY_IF = 1_000;
/** Why a run skipped when its only-if script exited 1: it found nothing to do. */
export const NOTHING_TO_DO = 'nothing to do';

/** An agent's change to its own clock, as the clock's data keeps it. */
export interface ClockMark {
  sessionId: string;
  /** The agent's name, as it was. */
  name: string;
  why: string;
  at: string;
}

/** The day a clock was turned off until, and when its reminder went on a to-do list (null until it has). */
export interface ClockOffUntil {
  date: string;
  remindedAt: string | null;
}

/** Whether `value` is a calendar day as `YYYY-MM-DD`. */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** The longest reason an agent gives for changing its own clock. */
export const MAX_CLOCK_WHY = 200;

/** One change an agent made to its own clock (`clock.self`), newest first in its status. */
export interface ClockChange {
  id: number;
  /** The run it was made in, if one of the clock's runs was going for that agent. */
  runId: number | null;
  at: string;
  sessionId: string;
  agentName: string;
  /** `mode`: set to `value` (a `ClockMode`); `stop`: turned off, until the day `value` when it gave one. */
  change: 'mode' | 'stop';
  value: string | null;
  why: string;
}

/** How a clock that messages its agent wakes it each run: carrying on its conversation, or in a new one (`ClockData.startsFresh`). */
export const CLOCK_CONVERSATIONS = ['carry-on', 'fresh'] as const;
export type ClockConversation = (typeof CLOCK_CONVERSATIONS)[number];

/** What `clock.self` changes on the caller's own clock: its mode and how each run wakes it, or turns it off. */
export interface ClockSelfParams {
  token?: string;
  /** The clock, for an agent with more than one. */
  clock?: string;
  after?: ClockMode;
  /** How each run wakes it (`ClockData.startsFresh`): in the conversation it had, or a new one. */
  conversation?: ClockConversation;
  stop?: boolean;
  /** With `stop`: the day (`YYYY-MM-DD`) it stays off until, after today; that day the user is reminded of it. */
  until?: string;
  why: string;
}

/**
 * The part of a clock a saved template keeps, to start new clocks from: what it does and when, never which agent it
 * messages, where a hand-off goes, whether it is on, or how it is drawn.
 */
export type ClockTemplateData = Pick<ClockData, 'cron' | 'prompt' | 'does' | 'fresh' | 'result'> & Pick<Partial<ClockData>, 'hibernate' | 'startsAgent' | 'startsFresh'>;
/** The data keys a template keeps. */
export const CLOCK_TEMPLATE_KEYS = ['cron', 'prompt', 'does', 'hibernate', 'startsAgent', 'startsFresh', 'fresh', 'result'] as const satisfies readonly (keyof ClockTemplateData)[];
/** The most characters of a template's name. */
export const MAX_CLOCK_TEMPLATE_NAME = 60;
/** The most templates one agent saves, and the most there are in all. */
export const MAX_CLOCK_TEMPLATES_PER_AGENT = 50;
export const MAX_CLOCK_TEMPLATES = 200;

/** A clock saved under a name to start new ones from (ADR-0017), kept by the daemon for every zone. */
export interface ClockTemplate {
  id: string;
  /** Unique, whatever its case. */
  name: string;
  data: ClockTemplateData;
  /** The agent that saved it, by session id; null for the user's. Only it, or the user, removes it. */
  madeBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClockTemplateSaveParams {
  token?: string;
  name: string;
  /** Its data, filled in from a new clock's; or `fromClock` to save that clock's. */
  data?: Partial<ClockTemplateData>;
  fromClock?: string;
}

/** A clock's size as a card, and folded to a pill. */
export const CLOCK_SIZE = { width: 256, height: 76 };
export const CLOCK_FOLDED_SIZE = { width: 200, height: 34 };

/** How wide the chip is that stands for the clocks a Spine zone set aside, as they don't fit along its top (“+2”). */
export const SPINE_MORE_CHIP_WIDTH = 56;

/** The height of a Spine zone's Done line (an item of kind `done-line`): one row of chips under its band columns. */
export const DONE_LINE_HEIGHT = 40;

/**
 * A finished ticket on a Spine zone's Done line, put there by a Clean up (`zone.cleanUp`): its band's tiles (`members`,
 * tile keys) and the notes gathered to them (`notes`, item ids) are hidden behind its chip until it is put back.
 */
export interface DoneTicket {
  /** Its band's key: `issue:<id>`, or its first tile's key. */
  key: string;
  issue: LinkedIssue | null;
  /** What its chip says after the ticket's id: the ticket's title, or its first agent's name. */
  title: string;
  /** Its pull request: the merged one, else the newest. */
  pr: { number: number; url: string } | null;
  members: string[];
  notes: string[];
  /** When it went to the Done line. */
  doneAt: string;
}

/** A Done line's data: its tickets, oldest first. */
export interface DoneLineData {
  tickets: DoneTicket[];
}

/**
 * What a Clean up changed, for its Undo (`zone.undoCleanUp`): the zone's Spine state as it was, each item it moved or
 * gathered where it was, and the Done line's data before (null: there was none).
 */
export interface CleanUpUndo {
  spine: unknown;
  items: { id: string; x: number; y: number; gatheredTo: string | null }[];
  doneLine: DoneLineData | null;
}

/** What a Clean up did: how many tiles, notes and docs it moved, how many tickets went to Done, and its Undo. */
export interface CleanUpResult {
  zone: Zone;
  moved: number;
  done: number;
  undo: CleanUpUndo;
}

/** How many of a clock's runs its status carries, newest first. */
export const CLOCK_RUNS_KEPT = 20;

/** One time a clock fired. */
export interface ClockRun extends ScheduleRun {
  id: number;
  /** The agent the run messaged or started; null when it skipped before that. */
  sessionId: string | null;
  /** That agent's name, as it was: a fresh one is gone once its run is over. */
  agentName: string | null;
  /** When the run finished or failed: a fresh agent's, or one that waits for the turn it sent (`awaitsTurn`). */
  finishedAt: string | null;
  /** The final message of the run's turn: a fresh agent's, or the turn a message started. */
  result: string | null;
  /**
   * Whether the run's message started a turn that the run waits to end, as a fresh agent's run does: it is going on while
   * `finishedAt` is null. Its outcome stays `started`, so an older daemon, which settles only `running` runs, leaves it.
   */
  awaitsTurn: boolean;
  /** The reason the run's agent flagged you for a look (`needs_you`) while the run went on; null for a quiet run. */
  flag: string | null;
}

/** The skips a clock's latest runs are, one after another since its last run that was not a skip: how many, since when, and why. */
export interface ClockSkips {
  count: number;
  /** When the first of them fired. */
  since: string;
  /** Each reason they skipped for, once, the latest first. */
  reasons: string[];
}

/**
 * How many skips in a row make a clock that messages its agent flag it for the user, its check-ins unable to reach it:
 * as it was still working (or, between those, waiting for you), its turn looking stuck; or all as it waited for you.
 */
export const STUCK_CLOCK_SKIPS = 3;

/** Why a run skips when its agent is mid-turn (`whyNotReady`). */
export const STILL_WORKING = 'it was still working';

/** Why a run skips when its agent waits for the user: a question, a permission prompt (`whyNotReady`). */
export const WAITING_FOR_YOU = 'it was waiting for you';

/** Why a run skips while its clock's board is paused (`boards.setPaused`): held, not fired, and never caught up on. */
export const BOARD_PAUSED = 'board paused';

/**
 * What a clock is doing: when it next fires (null while not planned), its latest runs, newest first, and the skips its
 * latest runs are, if they are (`skips`, null when its latest run is not a skip).
 */
export interface ClockStatus {
  id: string;
  nextRunAt: string | null;
  runs: ClockRun[];
  skips: ClockSkips | null;
  /** The changes its agents made to it (`clock.self`), newest first, at most `CLOCK_RUNS_KEPT`. */
  changes: ClockChange[];
}

/** Where `clock.add` puts a new clock: beside an agent's tile (on its left, joined to it), or at a place. */
export type ClockPlace = { beside: string } | { zoneId: string | null; x: number; y: number };

/**
 * A tool call waiting for the user's permission, from the harness's `PermissionRequest` hook. While the daemon holds
 * that hook open, the needs-you inbox can answer it (`agent.decidePermission`). Once the hold ends unanswered, the
 * harness asks in its own terminal instead, and the prompt stays as context until it is settled there.
 */
export interface PermissionPrompt {
  /** Names this request, so a decision can't land on another one. */
  id: string;
  /** The harness's `tool_name`, e.g. `Bash`. */
  toolName: string;
  /** The harness's `tool_input`, e.g. `{ command: 'rm -rf dist' }`. */
  toolInput: unknown;
  /** The subagent that asked (its `agent_id` and `agent_type`), or null for the agent itself. */
  subagent: { id: string; type: string } | null;
  requestedAt: string;
  /** While the daemon holds the hook, when the hold lapses to the terminal; null once only the terminal can answer. */
  heldUntil: string | null;
  /**
   * Whether the harness asks in its own terminal while the hook is held (Claude, for the agent itself), so either can
   * answer, rather than waiting on the hold to lapse first (Codex, a Claude subagent).
   */
  asksInTerminal: boolean;
  /**
   * Set where the harness's terminal waits on the hook and it is held until the user answers on the board (Codex), or
   * asks to answer in the terminal (`agent.releasePermission`): `heldUntil` is then only a safety cap, not a countdown.
   */
  untilAnswered?: true;
  /**
   * What an allow for the session would grant, in words ("npm run:*", "all edits"): the rule the harness suggested with
   * the request (Claude does), or the files of an edit Codex's own prompt offers not to ask about again. Null where
   * there is neither, or none that can be worded; then it can't be offered.
   */
  sessionGrant: string | null;
  /**
   * For a call of Claude's question tool (`QUESTION_TOOL`), its questions: the harness's own dialog asks them too. They
   * can't be allowed or denied from the board, only answered, when `dialog` is set. Null for any other call.
   */
  questions: PromptQuestion[] | null;
  /**
   * For a question prompt the board can answer (Claude's own, every question readable), the answers so far and whether
   * they were sent; null where only its terminal can answer it (a subagent's, one with questions that can't be read)
   * and for any other call. Answered with `agent.answerQuestion` and `agent.sendAnswers` while it is held.
   */
  dialog: PromptDialog | null;
  /** For a call of Claude's plan tool (`PLAN_TOOL`), the plan it asks the user to approve, in Markdown; else null. */
  plan: string | null;
  /**
   * For a plan prompt the board answered: when, and whether Claude kept its dialog open. The prompt stays, read only,
   * until Claude moves on from its dialog; absent until the board answers it.
   */
  planSent?: PlanSent;
}

/** A plan prompt the board answered (`PermissionPrompt.planSent`). */
export interface PlanSent {
  sentAt: string;
  /** Answered, but Claude had moved on from its dialog by none of its hooks `DIALOG_TAKE_MS` later: its terminal must answer. */
  keptOpen: boolean;
}

/** Claude Code's tool that asks the user questions with options; its PermissionRequest is its dialog, not a permission. */
export const QUESTION_TOOL = 'AskUserQuestion';

/** Claude Code's tool that asks the user to approve its plan as it leaves plan mode: a permission, with a plan to read. */
export const PLAN_TOOL = 'ExitPlanMode';

/**
 * How long after the board sends a question prompt's answers its call must run (its `PostToolUse`), or after it answers
 * a plan prompt Claude must move on, before the board says Claude kept its dialog open (`PromptDialog.keptOpen`,
 * `PlanSent.keptOpen`), and the user answers in its terminal.
 */
export const DIALOG_TAKE_MS = 15_000;

/**
 * The user's answer to one of Claude's questions, kept until sent: one of its options (by index), several of them for a
 * question that takes several (`multiSelect`), or their own words (its Other).
 */
export type PromptAnswer = { option: number } | { options: number[] } | { text: string };

/** Answering a question prompt from the board: the answers so far, and whether they were sent and taken. */
export interface PromptDialog {
  /** One per question, null while unanswered; kept until sent, so every window shows the same picks. */
  answers: (PromptAnswer | null)[];
  /** When the board sent them to Claude's dialog through its hook; null before. The prompt stays until its call runs. */
  sentAt: string | null;
  /** Sent, but its call hadn't run `DIALOG_TAKE_MS` later: Claude kept its dialog open, and its terminal must answer. */
  keptOpen: boolean;
}

/** One question of a question-tool call: its text, its short header, its options and whether several can be picked. */
export interface PromptQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

/** The agent's prompt that asks it questions (`PermissionPrompt.questions`), if one is up. */
export function questionPrompt(agent: Pick<Agent, 'permissions'>): (PermissionPrompt & { questions: PromptQuestion[] }) | undefined {
  return agent.permissions.find((prompt): prompt is PermissionPrompt & { questions: PromptQuestion[] } => prompt.questions !== null);
}

/** The agent's first prompt that asks for a permission, not questions, if one is up. */
export function permissionPrompt(agent: Pick<Agent, 'permissions'>): PermissionPrompt | undefined {
  return agent.permissions.find((prompt) => prompt.questions === null);
}

/**
 * The user's answer to a permission prompt. A deny's `message` tells the agent why. An allow with `scope: 'session'`
 * also grants the prompt's `sessionGrant` for the rest of the session; only for a prompt with one. For a Codex edit that is
 * picked in Codex's own prompt, so the call answers once it shows, or fails, nothing typed, if it doesn't.
 */
export interface PermissionDecision {
  behavior: 'allow' | 'deny';
  message?: string;
  scope?: 'session';
}

/** One question of an ask: its words, the answers it offers, and whether the user may reply in their own words. */
export interface AskQuestion {
  question: string;
  /** The answers it offers, each a button; at most `MAX_ASK_OPTIONS`. */
  options: string[];
  /** Whether the user may reply in their own words: always, for a question with no options. */
  freeText: boolean;
}

/**
 * What an agent asks the user through the board (`board.ask`): one to `MAX_ASK_QUESTIONS` questions, in the
 * needs-you inbox and on its tile until the user sends the answers or skips it, it times out, or the agent stops
 * waiting (its call cancelled, its turn over). Only the user's click answers it: a timeout tells the agent there was no
 * answer. `question`, `options` and `freeText` are its first question's.
 */
export interface AgentAsk {
  /** Names this question, so an answer can't land on another one. */
  id: string;
  question: string;
  /** The answers it offers, each a button; at most `MAX_ASK_OPTIONS`. */
  options: string[];
  /** Whether the user may reply in their own words: always, for a question with no options. */
  freeText: boolean;
  askedAt: string;
  /** When it stops waiting, with no answer. */
  expiresAt: string;
  /** Whether the agent asked for it on the board (`on_board`): put there at once, as a steps card beside its tile (`card`). */
  onBoard: boolean;
  /** Every question it asks, the first being `question`; one for a single question. */
  questions: AskQuestion[];
  /** The user's answers so far, one per question (null while unanswered), kept until it is sent or goes. */
  answers: (AskAnswer | null)[];
  /** The steps card it was put on (Put on the board): answered there from then on, its Send answering the call. */
  card: string | null;
}

/** The user's answer to an agent's question: one of its options (by index), their own words, or skipping it. */
export type AskAnswer = { option: number } | { text: string } | { skip: true };

/**
 * What `board.ask` tells the agent: the answer, or that there was none. An ask of several questions has `answers`, one
 * per question, and `answer` is its first; `outcome` is `answered` once any is.
 */
export interface AskResult {
  outcome: 'answered' | 'skipped' | 'timed-out';
  /** The option picked, or the user's words; null with no answer. */
  answer: string | null;
  /** Each question and its answer (null for one left unanswered), for an ask of more than one question. */
  answers?: { question: string; answer: string | null }[];
  /** The steps card that holds its questions, if it was put on the board or kept there as it ended half-answered. */
  card?: string;
}

/**
 * One tile an orchestrator asks the user to remove (`orchestrator.askRemove`), as the prompt lists it. `held`
 * says why it stays unless the user ticks it: it is still running, it has a live agent under it that is not in the
 * ask, or a reviewer of it would go with it (one the ask leaves out) or is itself held back. Null for a finished tile,
 * which Allow removes.
 */
export interface RemoveAskTile {
  sessionId: string;
  name: string;
  held: string | null;
}

/**
 * What an orchestrator asks the user to remove, in one prompt: tiles it reaches that it did not start. It
 * is in the needs-you inbox and on its tile until the user allows or denies it, or it times out, whether or not a call
 * still waits on it; it ends unanswered if the orchestrator's session ends (a pause is refused while it asks), it is
 * removed, or the daemon stops. Only the user's press answers it: nothing allows it for them.
 */
export interface RemoveAsk {
  /** Names this ask, so a decision can't land on another one. */
  id: string;
  askedAt: string;
  /** When it stops waiting, with nothing removed. */
  expiresAt: string;
  /** The tiles, in the order asked. */
  tiles: RemoveAskTile[];
  /**
   * No call of the orchestrator's waits on it (it asked without waiting, or the call or turn that waited ended): it
   * isn't mid-turn for it, and the answer is typed at its prompt as a message.
   */
  left: boolean;
  /**
   * Set when it asks to delete board items an agent did not make (`orchestrator.deleteItem` with `ask`), not tiles:
   * each of `tiles` is then an item, its `sessionId` the item's id, and none is held back.
   */
  items?: true;
}

/** What `orchestrator.askRemove` answers when no call waits on the answer (`detached`, or its next turn began first). */
export interface RemoveAskLeft {
  left: RemoveAsk;
}

/**
 * What `orchestrator.askRemove` tells the orchestrator: what the user decided, what was removed, and what was kept and
 * why (denied, held back and not ticked, gone, its reviewer staying, or refused as the user's own Delete would refuse
 * it). `removed` may end with a reviewer the ask left out, which went with a ticked tile it reviews.
 */
/** What a closed agent left behind: its worktree and branch, kept as they hold unsaved work. */
export interface ClosedKept {
  worktree: string;
  branch: string;
  /** Why they stay: "its worktree has 2 uncommitted files". */
  why: string;
}

export interface RemoveAskResult {
  outcome: 'allowed' | 'denied' | 'timed-out';
  removed: { sessionId: string; name: string }[];
  /** `names` is the other agent `why` names, and where in it, so what is typed at an agent can set that name apart. */
  kept: { sessionId: string; name: string; why: string; names?: { name: string; at: number } }[];
}

/** Most tiles one remove ask names. */
export const MAX_REMOVE_ASK_TILES = 200;

/**
 * What `orchestrator.deleteItem` (or `orchestrator.removeZone`, for a zone) tells the agent: the item deleted, or kept,
 * and why (the user denied the ask, no answer came, or it was gone already).
 */
export interface ItemDeleteResult {
  outcome: 'deleted' | 'denied' | 'timed-out' | 'kept';
  id: string;
  /** What the board calls it: `queue “Releases”`. */
  name: string;
  /** Why it stays: null once deleted. */
  why: string | null;
}

/** Most options a question offers: one per key 1-9. */
export const MAX_ASK_OPTIONS = 9;
/** Most questions one ask holds, as Claude's own question tool asks at most: more, and it is a steps card. */
export const MAX_ASK_QUESTIONS = 4;
/** Longest question, and option, an agent may ask. */
export const MAX_QUESTION_LENGTH = 2_000;
export const MAX_OPTION_LENGTH = 200;
/** Longest plan title, and plan body (Markdown or HTML), in characters. */
export const MAX_PLAN_TITLE_LENGTH = 200;
export const MAX_PLAN_LENGTH = 1_000_000;
/** Longest reply or comments the user sends back. */
export const MAX_REPLY_LENGTH = 20_000;

/**
 * How long a question and a plan wait for the user by default, and at most. Unlike `orchestrator.wait`, the call blocks
 * for all of it: Claude gives a stdio MCP tool call far longer than this, and Codex is given `tool_timeout_sec` over the
 * longest (ADR-0014).
 */
export const DEFAULT_ASK_WAIT_MS = 30 * 60_000;
export const DEFAULT_PLAN_WAIT_MS = 60 * 60_000;
export const MAX_ASK_WAIT_MS = 4 * 60 * 60_000;

/** How a plan is written: rendered as Markdown, or as untrusted HTML in a locked-down view of its own. */
export const PLAN_FORMATS = ['markdown', 'html'] as const;
export type PlanFormat = (typeof PLAN_FORMATS)[number];

/** The decisions the user makes on a plan. */
export const PLAN_OUTCOMES = ['approved', 'changes-requested', 'rejected'] as const;
export type PlanOutcome = (typeof PLAN_OUTCOMES)[number];

/**
 * How a plan ended: the user's decision, or none, as it `timed-out` or was `withdrawn` (the agent stopped waiting: its
 * call cancelled, its turn over, its session or the daemon gone), or `edited`: the user saved their own version of it,
 * the next one, which the decision then applies to.
 */
export interface PlanDecision {
  outcome: PlanOutcome | 'timed-out' | 'withdrawn' | 'edited';
  /** The user's comments for the agent; '' for none. */
  comments: string;
  decidedAt: string;
}

/** A plan an agent presented (`board.presentPlan`), without its body. */
export interface PlanSummary {
  id: string;
  /** 1 for the agent's first plan, then 2, 3… */
  version: number;
  title: string;
  format: PlanFormat;
  presentedAt: string;
  /** When the agent stops waiting on it; null for a plan it left, which waits as long as the user takes. */
  expiresAt: string | null;
  /** The agent left it (`agent-board doc --plan`) and went on: no call of its waits on it, so it isn't mid-turn for it. */
  left: boolean;
  /** Null while the user is still to decide. */
  decision: PlanDecision | null;
  /** Who wrote it: its agent, or the user, who edited the agent's version before deciding. */
  author: DocumentWriter;
  /** The real path of the file it was read from, absolute; null for a plan given inline. */
  path: string | null;
}

/** A plan, with its body. */
export interface Plan extends PlanSummary {
  body: string;
}

/** What `board.presentPlan` answers at once for a plan the agent left (`detached`): the plan, now waiting for the user. */
export interface PlanLeft {
  left: PlanSummary;
  /** Whether its plan card is on the board: asked for, and Settings puts docs there. */
  onBoard: boolean;
}

/** How a plan the agent waited on ended: never `edited`, which only a version the user then edited is stamped with. */
export type PlanEnd = PlanDecision & { outcome: Exclude<PlanDecision['outcome'], 'edited'> };

/** What `board.presentPlan` tells the agent. */
export interface PlanResult {
  version: number;
  decision: PlanEnd;
  /** What the user changed before deciding, if the version decided is theirs; else null. */
  edits: PlanEdits | null;
}

/** The user's edits to a plan, as its agent is told them with the decision. */
export interface PlanEdits {
  /** The agent's version they edited. */
  from: number;
  /** The line diff from the agent's version to the one decided (`text-diff.ts`). */
  diff: string;
  /** The approved version was written to the plan's file. */
  written: boolean;
  /** Why an approved version wasn't written to the plan's file; null when it was, or there was none to write. */
  problem: string | null;
}

/** Whether the agent waits on its latest plan. */
export const planPending = <T extends Pick<Agent, 'plan'>>(agent: T): agent is T & { plan: PlanSummary & { decision: null } } =>
  agent.plan !== null && agent.plan.decision === null;

/** Whether the agent's call waits on the user: a question it asks, or its latest plan, unless it left that and went on. */
export const waitsOnUser = (agent: Pick<Agent, 'ask' | 'removeAsk' | 'plan'>): boolean =>
  agent.ask !== null || (asksToRemove(agent) && !agent.removeAsk!.left) || (planPending(agent) && !agent.plan.left);

/** The kinds of file an agent shows as a document, by their extensions. */
export const DOCUMENT_EXTENSIONS: Record<PlanFormat, readonly string[]> = { markdown: ['.md', '.markdown'], html: ['.html', '.htm'] };

/** Who last wrote a document: its agent, or the user from its Document tab. */
export type DocumentWriter = 'agent' | 'user';

/**
 * A document an agent shows the user (`board.showDoc`): a Markdown or HTML file of its, shown as a Document tab in its
 * window or a card on the board, read from the file each time so it stays live. Without its text.
 */
export interface DocumentSummary {
  id: string;
  /** The agent that showed it. */
  sessionId: string;
  /** The file, its real path: a link the agent named is shown as the file it leads to. */
  path: string;
  /** As the agent named it; else, for a file in its worktree, the first heading (or an HTML page's title); else the file's name. */
  title: string;
  format: PlanFormat;
  /** 1 as it is first shown, then one more for each write seen, the agent's or the user's. */
  version: number;
  writtenAt: string;
  writtenBy: DocumentWriter;
  /** Whether the user may edit it: Markdown, inside its agent's worktree. */
  editable: boolean;
  /** When the agent last showed it. */
  shownAt: string;
}

/** A document with its text as the file holds it now; null with a problem when the file can't be read. */
export interface DocumentContent extends DocumentSummary {
  text: string | null;
  problem?: string;
}

/** A document card's size, open, and its height as a slim bar. */
export const DOCUMENT_CARD_SIZE = { width: 256, height: 208 };
export const DOCUMENT_BAR_HEIGHT = 76;
/** The smallest a document card can be dragged to. */
export const DOCUMENT_MIN_SIZE = { width: 160, height: 120 };

/** A document card's `data`: which document it shows, and who showed it, as they were then. */
export interface DocumentCardData {
  documentId: string;
  agent: AgentNoteAuthor;
  title: string;
  format: PlanFormat;
  /** Drawn as a slim bar (type, title and author) instead of a page with a preview. */
  collapsed: boolean;
  /** The height the user gave the page, kept while it is a slim bar so showing the page again restores it. */
  openHeight?: number;
  /** The agent that held it before it was passed to `agent` (`orchestrator.passItem`), as it was then. */
  passedFrom?: AgentNoteAuthor;
}

/** A plan card's size. */
export const PLAN_CARD_SIZE = { width: 256, height: 132 };

/**
 * A plan card's `data`: whose plans it shows, as they were then, and the title of the plan it was put there for. It
 * shows the agent's latest plan as it is now, so one card follows every version.
 */
export interface PlanCardData {
  agent: AgentNoteAuthor;
  title: string;
}

/**
 * The kinds of step on a steps card: a to-do, ticked by whoever it names, or a question: pick one, pick any, yes or no,
 * put in order, or in the answerer's own words.
 */
export const STEP_KINDS = ['todo', 'one', 'any', 'yes-no', 'order', 'words'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** A new steps card's size. */
export const STEPS_CARD_SIZE = { width: 280, height: 104 };
/** A steps card's size folded to its icon tile. */
export const STEPS_ICON_SIZE = { width: 120, height: 120 };
/** The least a steps card can be resized to: its three lines at rest still fit. */
export const STEPS_CARD_MIN_SIZE = { width: 220, height: STEPS_CARD_SIZE.height };

/** A card's width and height on the board. */
export interface CardSize {
  width: number;
  height: number;
}

/** Whether `size` is a card's size: a width and a height, each above nought. */
export const isCardSize = (size: unknown): size is CardSize =>
  typeof size === 'object' && size !== null && [(size as CardSize).width, (size as CardSize).height].every((side) => typeof side === 'number' && Number.isFinite(side) && side > 0);

/** The most steps a steps card holds. */
export const MAX_STEPS = 50;
/** The most questions one set asks. */
export const MAX_STEPS_QUESTIONS = 12;
/** The most choices a pick-one or pick-any question offers. */
export const MAX_STEP_CHOICES = 9;
/** The most rows a put-in-order question ranks. */
export const MAX_STEP_RANKED = 6;
/** The longest answer in words. */
export const MAX_STEP_ANSWER = 2_000;
/** The longest a step's text, a choice, a section heading or a link is. */
export const MAX_STEP_TEXT = 500;
/** The least choices a pick-one, pick-any or put-in-order question offers. */
export const MIN_STEP_CHOICES = 2;

/** Who did something, or is to do it: the user, or an agent, by its session and its name then. */
export type Who = { kind: 'user' } | { kind: 'agent'; sessionId: string; name: string };
/** Who does a step, made a set or answers its questions. */
export type StepsWho = Who;

/**
 * An answer to a question step, by its kind: `one` the index of the choice picked, `any` those picked (none is an
 * answer), `yes`, `order` every choice's index in the order put, best first, and `words` the answer as written.
 */
export type StepAnswer = { one: number } | { any: number[] } | { yes: boolean } | { order: number[] } | { words: string };

/** One step of a steps card. */
export interface Step {
  /** Stays as steps are added: what the app and the user's answers name it by. */
  id: string;
  kind: StepKind;
  text: string;
  /** The `## heading` it sits under, or null before the first one. */
  section: string | null;
  /** A question the set can't be sent without; a to-do the list isn't finished without. Off by default. */
  required: boolean;
  /** A question's choices, in the order offered; none for a to-do, yes or no, or words. */
  choices: string[];
  /** A to-do's: who ticks it. Null for a question, which the set's `answeredBy` answers. */
  who: StepsWho | null;
  /** A to-do's link (`-> link`): a URL, a path, or a board ref such as a job it stands for. */
  link: string | null;
  /** A to-do ticked: by whom and when. */
  done: { by: StepsWho; at: string } | null;
  /** A question answered: the answer, by whom and when. */
  answer: { value: StepAnswer; by: StepsWho; at: string } | null;
}

/**
 * A steps card's `data`: an ordered list of steps, each a question or a to-do, which the user or an agent made. Its
 * questions are answered by `answeredBy`, and go to its maker as one message on Send. Who reads it is where it sits: in
 * a zone, that zone's agents; loose, every agent.
 */
export interface StepsData {
  title: string;
  madeBy: StepsWho;
  /** Who answers its questions: the user, or, for a set a crew member made, its orchestrator. */
  answeredBy: StepsWho;
  steps: Step[];
  /** When the answers were last sent, and a fingerprint of each in words, by step id: a later Send tells only what changed. */
  sent: { at: string; answers: Record<string, string> } | null;
  /** The agents told at their prompt once a step is done (`steps wait`), or the card closes, by step id. */
  waits: { sessionId: string; stepId: string }[];
  /** Its maker closed it: nothing is answered, ticked or added from then on. */
  closedAt: string | null;
  /** The user folded it to its icon tile. */
  collapsed?: boolean;
  /** The size the user gave it open, kept while it is folded so unfolding gives it back. */
  openSize?: CardSize;
  /** The size the user gave its folded icon, kept while it is open so folding gives it back. */
  foldedSize?: CardSize;
  /**
   * The agent's ask it was made from (Put on the board, or an ask that ended half-answered): while `ended` is null the
   * agent's call still waits, and Send answers it there instead of typing at its prompt.
   */
  fromAsk?: { askId: string; ended: { at: string; how: StepsAskEnd } | null };
}

/** How the ask a steps card was made from ended: its answers sent on the card, or the agent stopped waiting. */
export const STEPS_ASK_ENDS = ['sent', 'timed-out', 'stopped'] as const;
export type StepsAskEnd = (typeof STEPS_ASK_ENDS)[number];

/** A step as an agent writes it (`steps new`, `steps add`): `who` null for its maker, `done` for one already ticked. */
export interface StepDraft {
  kind: StepKind;
  text: string;
  section: string | null;
  required: boolean;
  choices: string[];
  who: { kind: 'user' } | { kind: 'agent'; sessionId: string } | null;
  link: string | null;
  done: boolean;
}

/** A change an agent makes to a steps card (`board.updateSteps`); `step` is a step's place, from 1. */
export type StepsChange =
  | { action: 'done'; step: number; undo?: boolean }
  | { action: 'wait'; step: number }
  | { action: 'add'; steps: StepDraft[] }
  | { action: 'answer'; step: number; answer: StepAnswer }
  | { action: 'send' }
  | { action: 'close' };

/** A queue folded to its icon: its glyph on a round face, with its name under it. */
export const LIST_CARD_FOLDED_SIZE = { width: 128, height: 132 };
/** A new queue card's size: its head, a line of counts, the first jobs and the add box. */
export const QUEUE_CARD_SIZE = { width: 340, height: 244 };
/** The least a queue card can be resized to: its head, a row and its add box still fit. */
export const LIST_CARD_MIN_SIZE = { width: 240, height: 168 };

/** The most open jobs (and notes) a queue holds; done ones don't count. */
export const MAX_QUEUE_OPEN = 200;
/** The longest a job's brief, or a queue's note, is. */
export const MAX_JOB_TEXT = 16_000;
/** The longest a job's link is. */
export const MAX_JOB_LINK = 500;
/** The longest a job's headline (its first line) is, given as a headline. */
export const MAX_JOB_HEADLINE = 80;
/** The longest result a job's finisher leaves on it. */
export const MAX_JOB_RESULT = 2_000;
/** How many of a row's past versions are kept: its value after each change, newest first. */
export const MAX_HISTORY_VERSIONS = 20;

/**
 * Who a queue is for: agents, which take its jobs, or the user, who goes through it one at a time and whose jobs no agent
 * takes.
 */
export const QUEUE_AUDIENCES = ['agents', 'user'] as const;
export type QueueAudience = (typeof QUEUE_AUDIENCES)[number];

/** How many times a job may be dropped back before a queue's drain leaves it for a person. */
export const MAX_DRAIN_DROPS = 2;

/** The most agents a queue's drain keeps working on its jobs at once. */
export const MAX_DRAIN_AGENTS = 3;

/**
 * A queue's drain: while `on`, the board starts a fresh agent (as a clock does: its harness, model and role) for each
 * waiting job, the job taken for it and its text its task, while fewer than `most` of the queue's jobs are taken, by
 * anyone. Only in a zone, the agents starting there. `started` lists the agents it started, for `closeWhenDone`: one
 * that ends a turn holding none of its jobs is closed.
 */
export interface QueueDrain extends ClockFreshAgent {
  on: boolean;
  most: number;
  started: string[];
}

/**
 * A queue card's `data`: jobs and notes in order, in their own table (`QueueJob`). `count` is how many are open. `folded`,
 * it is drawn as its icon alone. `drain`, once set, says whether the board starts agents for its jobs.
 */
export interface QueueData {
  title: string;
  madeBy: StepsWho;
  audience: QueueAudience;
  noAgents: boolean;
  count: number;
  folded?: boolean;
  /** The size the user gave it open, kept while it is folded so unfolding gives it back. */
  openSize?: CardSize;
  /** The size the user gave its folded icon, kept while it is open so folding gives it back. */
  foldedSize?: CardSize;
  drain?: QueueDrain;
}

/**
 * The kinds of row an agents' queue holds: a task, a request (someone asks for something) and a prompt (a message to
 * start an agent with), each taken by an agent and done; and info, which agents read and never take or finish.
 */
export const AGENT_QUEUE_KINDS = ['task', 'request', 'prompt', 'info'] as const;
/** The kinds of row the user's queue holds, each one the user finishes: a review, questions, backlog, and something to read. */
export const USER_QUEUE_KINDS = ['review', 'questions', 'backlog', 'read'] as const;
export const QUEUE_ROW_KINDS = [...AGENT_QUEUE_KINDS, ...USER_QUEUE_KINDS] as const;
export type QueueRowKind = (typeof QUEUE_ROW_KINDS)[number];
/** The kinds a queue for `audience` takes. */
export const queueKindsFor = (audience: QueueAudience): readonly QueueRowKind[] => (audience === 'user' ? USER_QUEUE_KINDS : AGENT_QUEUE_KINDS);
/** The kind an add gives when it names none: a task, or backlog on the user's queue. */
export const defaultQueueKind = (audience: QueueAudience): QueueRowKind => (audience === 'user' ? 'backlog' : 'task');
/** Info is read alone: never taken, never done, and not counted as waiting. Every other kind is work. */
export const isQueueWork = (kind: QueueRowKind): boolean => kind !== 'info';
/** What an add's kind may be: a kind, or a name from before kinds (`job` is the queue's default kind, `note` is info). */
export const QUEUE_ADD_KINDS = [...QUEUE_ROW_KINDS, 'job', 'note'] as const;
export type QueueAddKind = (typeof QUEUE_ADD_KINDS)[number];
/**
 * A row's kind on a queue for `audience`: its own if the queue takes it, else the nearest there. A queue whose audience
 * changes moves its rows' kinds over with this, so a row to read stays one to read, and work stays work: a task and
 * backlog swap, info and read swap, a review or questions become a request, and a request or a prompt becomes backlog.
 */
export const queueKindOn = (audience: QueueAudience, kind: QueueRowKind): QueueRowKind => {
  if (queueKindsFor(audience).includes(kind)) return kind;
  if (audience === 'user') return kind === 'info' ? 'read' : 'backlog';
  return kind === 'read' ? 'info' : kind === 'backlog' ? 'task' : 'request';
};

/** The `hiddenUntil` of a job marked Later: a time that never comes, so it waits until it is moved up. */
export const QUEUE_LATER = '9999-12-31T23:59:59.999Z';

/** Whether an open job is put off at `now` (an ISO time): marked Later, or put off until a time still ahead. */
export const isPutOff = (job: Pick<QueueJob, 'state' | 'hiddenUntil'>, now: string): boolean => job.state !== 'done' && job.hiddenUntil !== null && job.hiddenUntil > now;

/** Where a job is: waiting, taken by an agent (a lease its session holds), or done. Info is always queued. */
export type QueueJobState = 'queued' | 'taken' | 'done';

/** One job, or info, of a queue, in its order. */
/** Whose a job's text is: who wrote it, or the intake flow that added it, with words from outside. */
export type JobWriter = StepsWho | { kind: 'flow' };

export interface QueueJob {
  id: string;
  queueId: string;
  kind: QueueRowKind;
  /** Its headline is the first line, its body the rest (see `jobParts` in `queue-lines.ts`). */
  text: string;
  link: string | null;
  state: QueueJobState;
  /** What its finisher said was done, as it was done. */
  result: string | null;
  /**
   * Put off until then: on the user's queue, hidden from it until that time; marked Later (`QUEUE_LATER`, a time that
   * never comes) on any queue, until it is moved up. No `take` without a job, and no drain, starts it meanwhile.
   */
  hiddenUntil: string | null;
  /** Its taker while taken. */
  takenBy: StepsWho | null;
  takenAt: string | null;
  /** How many times it was dropped back: by its taker, or as its taker's session ended mid-job. */
  drops: number;
  doneBy: StepsWho | null;
  doneAt: string | null;
  madeBy: StepsWho;
  /**
   * Whose its text and link are: the user's while only they wrote them; else an agent's that added or changed either, or an
   * intake flow's that added it, whoever edits it after. Null when not known (a job from before it was kept): not the user's.
   */
  textBy: JobWriter | null;
  /** Who changed it last, and how: from its history, so a card credits the change to whoever made it. */
  changedBy: StepsWho;
  lastChange: QueueJobChange;
  createdAt: string;
  updatedAt: string;
}

/** A job an agent holds, with the queue it is from. */
export interface TakenJob {
  sessionId: string;
  queueId: string;
  queueTitle: string;
  job: QueueJob;
}

/** What last happened to a job or info, as its history records it. */
export type QueueJobChange = 'add' | 'edit' | 'take' | 'drop' | 'done' | 'restore';

export interface QueueView {
  item: BoardItem;
  jobs: QueueJob[];
}

/** One version of a job: its value after a change (null once removed, or for a confirm), by whom and when. */
export interface HistoryVersion<Row> {
  /** What a restore names it by; higher is newer. */
  version: number;
  action: string;
  value: Row | null;
  by: StepsWho;
  at: string;
}

/**
 * A change to a queue. `job` names a job or info by its id or the start of it. `add` takes the text whole, or a
 * `headline` and a `body`; a kind of `job` or `note` (the names before kinds) reads as the queue's default kind, or info
 * (something to read on the user's queue). `take` without `job` takes the first queued job. `drop` puts a taken job back
 * at the front, counting the drop; `done` keeps its finisher's `result`; `restore` puts back a version's text and link.
 * `move` puts an open job or info just before the open one `before`, or last for null. `later` without `until` marks a
 * waiting job Later, on any queue: no `take` without a job, and no drain, starts it until it is moved up (`until` null).
 * On the user's queue alone, `until` a time puts it off until then, and `skip` puts a shown one behind the next shown
 * open job. Neither makes a version: the job is as it was.
 */
export type QueueChange =
  | { action: 'add'; kind?: QueueAddKind; text?: string; headline?: string; body?: string; link?: string | null; front?: boolean }
  | { action: 'edit'; job: string; text?: string; link?: string | null }
  | { action: 'remove'; job: string }
  | { action: 'take'; job?: string }
  | { action: 'drop'; job: string }
  | { action: 'done'; job: string; result?: string }
  | { action: 'restore'; job: string; version: number }
  | { action: 'move'; job: string; before: string | null }
  | { action: 'later'; job: string; until?: string | null }
  | { action: 'skip'; job: string };

/**
 * A simulator tile's data: the device it shows, by its udid, and the name it had when it was put on the board. Both are
 * empty on a tile with no device yet: one put down on a Mac without Xcode, or with none to pick.
 */
export interface SimulatorItemData {
  udid: string;
  deviceName: string;
  /** The agent that last booted, installed on or launched on the device, by the name it had then; null or unset for none. */
  lastDriver?: SimulatorDriver | null;
  /** Whether the board made this tile for the agent's simulator: it may show that agent's next one once this has shut down. */
  byItself?: boolean | null;
  /** The huddle whose pop-up this phone was pulled out of, by its chat and the name that had then: its tab there waits, dimmed, while this tile is on the board. Null or unset for none. */
  huddle?: SimulatorHuddle | null;
}

/** The huddle a simulator tile came from, by its chat. */
export interface SimulatorHuddle {
  sessionId: string;
  name: string;
}

/** An agent that drove a simulator. */
export interface SimulatorDriver {
  sessionId: string;
  name: string;
}

/** A new simulator tile's size: its head, a phone's screen in its well, and its foot. */
export const SIMULATOR_TILE_SIZE = { width: 260, height: 540 };
/** The least a simulator tile is made by hand: its head, a small screen and its foot. */
export const SIMULATOR_TILE_MIN_SIZE = { width: 180, height: 300 };
/** A simulator tile folded to its pill: the phone, its name, and Live or Off. */
export const SIMULATOR_PILL_SIZE = { width: 196, height: 36 };

/** A new to-do list's size: its head, three lines and its foot. */
export const TODO_CARD_SIZE = { width: 300, height: 196 };
/** A to-do list folded to its pill: its tick and how many are left. */
export const TODO_PILL_SIZE = { width: 184, height: 36 };
/** The least a to-do list is made by hand: its head, a line or so, and its foot. */
export const TODO_CARD_MIN_SIZE = { width: 220, height: 132 };
/** The most lines a to-do list holds, ticked ones too. */
export const MAX_TODO_LINES = 100;
/** The longest a to-do line is, in characters. */
export const MAX_TODO_TEXT = 500;

/**
 * One line of a to-do list: something for the user to do. Ticking it changes nothing else and tells no one: who ticked
 * it and when is kept, for its writer to read if it asks.
 */
export interface TodoLine {
  /** Stays as lines are added, moved and ticked. */
  id: string;
  text: string;
  /** Who wrote it: the list's agent, or the user. */
  by: StepsWho;
  at: string;
  done: { by: StepsWho; at: string } | null;
  /**
   * The lane it is in on the list's board, by id (`doing` for In progress); none for To do. A ticked line is in Done
   * whatever its lane, and keeps it, so unticking puts it back there. An id no lane has reads as To do.
   */
  lane?: string;
}

/** A lane on a to-do list's board, between To do (a line with no lane) and Done (a ticked line). */
export interface TodoLane {
  id: string;
  name: string;
}

/** The lanes every list's board has between To do and Done. */
export const TODO_LANES: readonly TodoLane[] = [{ id: 'doing', name: 'In progress' }];

/** The longest lane id a line keeps. */
export const MAX_TODO_LANE_ID = 40;

/** How a to-do list's full screen shows its lines: a list beside the one picked, or a board of lanes. */
export type TodoFullView = 'list' | 'board';

/**
 * A to-do list's `data`: reminders for the user. An agent's list (`owner` the agent) is made by its first `remind`,
 * under its tile, and stays after the agent has gone; the user's own lists are the user's. Who reads it is as for a steps card.
 */
export interface TodoData {
  owner: StepsWho;
  lines: TodoLine[];
  /** Folded to its pill. */
  folded?: boolean;
  /** The size it had open, kept while it is folded: the user may have given it one. */
  openSize?: CardSize;
  /** The size the user gave its folded icon, kept while it is open so folding gives it back. */
  foldedSize?: CardSize;
  /** The view its full screen opens in: the one it was left in; the list without. */
  fullView?: TodoFullView;
}

/**
 * A change to a to-do list. `line` names a line by its id. `add` puts its text after the line `after`, or last;
 * `move` puts a line at place `to` (from 0); `clear` takes the ticked lines off; `restore` puts a line taken off back at
 * place `at`, as it was (an undo). `place` is a drop on the board's lanes, in one change: it ticks or unticks the line
 * (`done`, as `tick` does), puts it in lane `lane` (null for To do) and at place `to`, each only when given.
 */
export type TodoChange =
  | { action: 'add'; text: string; after?: string | null }
  | { action: 'edit'; line: string; text: string }
  | { action: 'tick'; line: string; done: boolean }
  | { action: 'remove'; line: string }
  | { action: 'clear' }
  | { action: 'move'; line: string; to: number }
  | { action: 'restore'; line: TodoLine; at: number }
  | { action: 'place'; line: string; done?: boolean; lane?: string | null; to?: number };

/** A change an agent makes to a line it wrote on its own list: ticks it, unticks it, or takes it off. */
export type AgentTodoChange = { action: 'tick'; line: string; done: boolean } | { action: 'remove'; line: string };

/**
 * An agent spawned by an agent inside the same harness process (e.g. Claude's Agent tool), drawn as a character on
 * its parent's tile. Known only from its parent's hooks, and only while the daemon runs.
 */
export interface Subagent {
  /** The harness's `agent_id`. */
  id: string;
  /** The harness's `agent_type`, e.g. `Explore`. */
  type: string;
  /**
   * From the hooks fired inside it. Once it has ended (`endedAt`): `failed` when its harness said so, else `done`, which is
   * also what one shows when nothing says how it ended.
   */
  state: SessionState;
  /** When it started, or was last started again: by a message, once it had ended. */
  startedAt: string;
  /**
   * When it finished, or ended with its parent. The daemon stops reporting it 10 s later, or, once `failed`, at the user's
   * next message to its agent.
   */
  endedAt: string | null;
  /** Its final message, once it has finished. */
  result: string | null;
  // What only Claude's records say of it: each absent when they don't (Codex's never do), and from an older daemon.
  /** Its task in a few words, as the agent that started it put it: what to call it by, before its `type`. */
  description?: string;
  /** The call that started it, whose badge it is in the chat, and by which `agent.subagentTranscript` finds it. */
  toolUseId?: string;
  /** The `id` of the subagent that started it. Absent for one the agent itself started, and when it isn't known. */
  parentId?: string;
  /** Whether it runs in the background, so outlives the turn that started it: known once the call that started it returns. One started again by a message does. */
  background?: boolean;
  /** It was cut off before it finished: stopped by a call or the user, or ended with its agent. Its state is `done`. */
  stopped?: true;
  /** The call it is making now, from its own hooks: absent between calls, once it has ended, and when it isn't known. */
  doing?: SubagentDoing;
}

/** A tool call a subagent is making. */
export interface SubagentDoing {
  /** The harness's name for the tool, e.g. `Read`. */
  tool: string;
  /** What on, in one plain line of at most 120 characters: a file's name, a search, a command. Text from its work, so never logged. */
  detail?: string;
  /** The call's id, as the subagent's transcript has it. */
  toolUseId?: string;
}

/** A command an agent left running in the background, as long as a process of it still runs under the agent. */
export interface BackgroundCommand {
  /** The command line, as the agent ran it. */
  command: string;
  /** When it started. */
  startedAt: string;
}

/**
 * A workflow a Claude agent runs in the background, known from its launch until Claude says it ended or the agent's
 * process goes, while the agent works too. What it is at comes from `agent.workflow`.
 */
export interface AgentWorkflow {
  /** The tool call that launched it, whose badge it is in the chat; null when the hook named none. */
  toolUseId: string | null;
  /** As its script names it. */
  name: string;
  /** When it was launched. */
  startedAt: string;
}

/** A shell a Claude agent left running, known while the agent works too. Not what makes it `on-command`: see `commands`. */
export interface AgentShell {
  /** The tool call that started it, whose badge it is in the chat; null when the hook named none. */
  toolUseId: string | null;
  /** The command line, as the agent ran it. */
  command: string;
  /** When it started, or was moved to the background. */
  startedAt: string;
}

/**
 * How a message the board typed at an agent's prompt reached it. From another agent: a `send`, an answer to its
 * message, flag or question (`reply`), or an edge's `hand-off`. From no agent: a `clock`'s run, an item an `intake`
 * flow took in, or the board's own notice (`board`, a line led by `[agent-board]`).
 */
export type MessageKind = AgentMessageKind | 'clock' | 'intake' | 'board';

/** The kinds of message one agent sends another, which its sender mark names (ADR-0023). */
export type AgentMessageKind = 'send' | 'reply' | 'hand-off';

/** The ref of the agent with session id `sessionId`: `agent:` and the start of the id, as a sender mark and a trailer name it. */
export const agentRefOf = (sessionId: string): string => `agent:${sessionId.slice(0, 8)}`;

/** A hand-off's head, before its payload (`Hand-off from “impl” (its plan.md): `, and with no quotation marks in older transcripts): its text, and the payload's name. */
export const HAND_OFF_HEAD = /^Hand-off from (?:“[^“”]+”|.+?) \(its ([^)]+)\): /;

/** A send's closing line on who it is from (`[agent-board] From “Captain” (agent:944e1234)…`), after a blank line at the very end. */
export const SEND_TRAILER = /\n\n(\[agent-board\] From [^\n]+)$/;

/** Who sent a message the board typed at an agent's prompt, as its sender mark names them (ADR-0023). */
export interface MessageSender {
  /**
   * The sender's ref: an agent's, `agent:` and the start of its session id; a clock's, `item:` and its id; or
   * `board` for the board's own notice.
   */
  ref: string;
  /** The agent's name; a clock's, the first words of its prompt; `agent-board` for the board. */
  name: string;
  kind: MessageKind;
  /** For a hand-off, the payload it carried: `final message`, `plan.md`. */
  payload?: string;
}

/**
 * One thing in an agent's conversation, as the chat view shows it, read from its harness's transcript by a
 * versioned adapter (`transcript-adapters.ts`). A tool's result is its own entry, joined to its call by `id`.
 */
export type ChatEntry = (
  /** `from` names who a message came from (an agent, a clock, the board), which the board typed; one without it is the user's. */
  /** `press`, for a press of its review page's button, which the user made: drawn as theirs, never as a notice. */
  /** `skill`, for one that runs a skill or a command file: how much of the start of `text` its name takes, its `/` included, in UTF-16 code units (JavaScript's `length`). */
  /** `device`, for one the user sent from a paired device: its name. Theirs, as any without `from` is. */
  | { kind: 'user'; text: string; from?: MessageSender; press?: PressMessage; skill?: number; device?: string }
  /**
   * The files the images of the `user` entry just before it came from, as Claude says once it has read them: that
   * entry's own text may have only `[Image #1]`. Of what the harness wrote, not checked: for comparing, never for reading.
   */
  | { kind: 'image-sources'; paths: string[] }
  | { kind: 'assistant'; text: string }
  /**
   * The model thinking before it answered or called a tool. Claude keeps the text of most of it to itself, so `text` is
   * often empty: the entry then says only that it thought. `since` is the latest time a line before it in the
   * transcript was written (a prompt, a tool's result, a background task's notification): it thought from then until `at`.
   */
  | { kind: 'thinking'; text: string; since?: string }
  /** The conversation was compacted here: what comes before it was summarised for the model. */
  | { kind: 'compacted' }
  /** `input` is the call's arguments, or the raw text of a tool that takes free text (Codex's `exec`). */
  | { kind: 'tool-call'; id: string; name: string; input: unknown }
  /**
   * `agentId` names the subagent a Claude Agent call ran, whose own transcript `agent.subagentTranscript` reads.
   * `background` is there when the call left its shell running, by Claude's id for it; `workflow`, when it launched one.
   */
  | {
      kind: 'tool-result';
      id: string;
      output: string;
      isError: boolean;
      agentId?: string;
      background?: { taskId: string };
      workflow?: { taskId: string; name: string };
    }
  /** A message between Codex agents: a task handed to a subagent (its text is encrypted, so empty) or its answer. */
  | { kind: 'subagent-message'; from: string; to: string; text: string }
  /**
   * Something that happened to the turn, e.g. `Interrupted`; `forToolUse` when it was a tool call the user turned down
   * or stopped, the call whose result comes just before it.
   */
  | { kind: 'notice'; text: string; forToolUse?: true }
  /**
   * A background task's report reached the model, a prompt the user didn't type and the chat doesn't show: it can start a
   * turn, or come in the middle of one. `shell` is there when it says how a shell the agent left running ended,
   * `workflow` when it says how a workflow did.
   */
  | { kind: 'notified'; shell?: ShellEnd; workflow?: WorkflowEnd }
  /** The turn ended, after `ms`, from its prompt to its last reply, as Claude counts it. */
  | { kind: 'turn-ended'; ms: number }
) & {
  /** When the harness wrote it (ISO 8601), from its line of the transcript; missing from a line with no timestamp. */
  at?: string;
};

/** How a shell a Claude agent left running ended, as Claude's notice of it says. */
export interface ShellEnd {
  /** The tool call that started it. */
  toolUseId: string;
  outcome: 'finished' | 'failed' | 'stopped';
  /** What its command exited with, when the notice says. */
  exitCode?: number;
}

/** How a workflow a Claude agent ran ended, as Claude's notice of it says, with the counts that notice gives. */
export interface WorkflowEnd {
  /** The tool call that launched it. */
  toolUseId: string;
  /** `ended` when Claude says it in a word the daemon doesn't know. */
  outcome: 'finished' | 'failed' | 'stopped' | 'ended';
  /** How many agents it ran, and how many of them failed. */
  agents?: number;
  failed?: number;
  /** The tokens its agents used. */
  tokens?: number;
  /** How long it ran. */
  ms?: number;
}

/**
 * What `agent.transcript` read: the entries from `since` on, at most the latest 200. `none` until the agent's harness
 * has named its transcript (with its first hook) or written it; `unsupported`, with why, when the adapter can't read
 * it, so the session window shows only its terminal. `generation` changes when the transcript started over (its file
 * was replaced or cut short, or the daemon restarted): the entries then are the latest, whatever `since` was.
 */
export interface TranscriptChunk {
  status: 'none' | 'ok' | 'unsupported';
  reason?: string;
  generation: number;
  /** The first entry's index. */
  from: number;
  /** Whether there are entries before `from` it doesn't send: too old to keep, or never read in a huge transcript. */
  earlier: boolean;
  entries: ChatEntry[];
  /**
   * The line the chat shows above an `ok` transcript from a newer major version of its harness than its adapter was
   * built for ("Claude Code 3.x: some messages may be missing"): the lines it couldn't read are left out.
   */
  notice?: string;
}

/**
 * What `agent.shellOutput` read: a shell's last lines, as plain text, oldest first; `gone` once the harness has cleared
 * its output file, `unreadable` when the daemon knows no file for the call, or won't open the one it names.
 */
export type ShellOutput = { status: 'ok'; lines: string[] } | { status: 'gone' } | { status: 'unreadable' };

/** One phase of a workflow's run, and how many of its agents stand how: none of any for one not reached. */
export interface WorkflowPhase {
  title: string;
  /** None once the workflow has ended, as `Agent.workflows` has it: up to about a second after the transcript does. */
  running: number;
  done: number;
  /** Those with no result though the workflow has ended: they failed or were cut off. None while it runs. */
  unfinished: number;
}

/** One agent of a workflow's run. */
export interface WorkflowAgent {
  /** What the workflow's script calls it. */
  label: string;
  /** Whether it has given its result yet. One that never did, in a run that is over, failed or was cut off. */
  done: boolean;
  /** When it started, for one still running; null when its own record doesn't say. */
  startedAt: string | null;
  /** Its latest tool call, for one still running, its arguments cut short; null before its first, or when it can't be read. */
  call: { name: string; input: Record<string, string> } | null;
}

/**
 * What `agent.workflow` read of a workflow's run, from Claude's own record of it: its phases in order, those its script
 * plans first, and its agents as they started: at most 500, the running ones before the rest, though its phases count
 * them all. How many agents it will run, and whether a planned phase will, nobody knows. `unreadable` when there is no
 * such run, or its record isn't one the daemon can read or will open.
 */
export type WorkflowRun = { status: 'ok'; phases: WorkflowPhase[]; agents: WorkflowAgent[] } | { status: 'unreadable' };

/** One message of an agent's conversation that a chat search matched: the words around the match, not the message. */
export interface ChatSearchHit {
  /** Who wrote it: `you`, `agent`, or the name of the agent, clock or flow that typed it. */
  who: string;
  /** When it was written, as its transcript gives it; the chat's entry carries the same `at`. */
  at: string | null;
  /** The words around its first match, cut at word ends with an ellipsis. */
  text: string;
  /** The index in `text` of each letter a word of the query matched. */
  marks: number[];
}

/** A session whose conversation matched a chat search: the latest few of its messages that did. */
export interface ChatSearchSession {
  sessionId: string;
  hits: ChatSearchHit[];
}

export interface ChatSearchResult {
  /** The session with the latest match first. */
  sessions: ChatSearchSession[];
}

/**
 * A harness session agent-board did not spawn (started in another terminal), reported by the opt-in global hooks
 * and drawn as a tile in the zone matching its folder, or in the Unsorted group.
 */
export interface ExternalSession {
  /** `<harness>:<session id>`. */
  id: string;
  harness: Harness;
  /** The harness's own session id. */
  sessionId: string;
  /**
   * The zone its tile sits in: where it was put, else the zone its folder is in (the most specific one). Null for loose
   * on the board when it has a `position`. With neither a zone nor a place, the daemon puts it in the Unsorted group: a
   * group zone it makes then, which is an ordinary one.
   */
  zoneId: string | null;
  /**
   * Where its tile was put, in its zone or on the board; null until it has a place, when the board slots it in, and
   * again once the zone it was put in is removed. A tile in a zone that has no place yet is slotted by the board.
   */
  position: TilePosition | null;
  /** Its worktree's (or folder's) name. */
  name: string;
  /** The folder it started in. */
  cwd: string;
  /** The git working tree `cwd` is in, or null outside git. */
  worktree: string | null;
  /** The branch checked out there when it was first seen. */
  branch: string | null;
  /** Its first prompt, if a hook has shown it. */
  description: string;
  state: SessionState;
  createdAt: string;
  /** When its last hook arrived. */
  lastEventAt: string;
  /** Set once its session ended. */
  endedAt: string | null;
  subagents: Subagent[];
}

/**
 * Where `external.resume` starts the session: `here`, its own folder; `new-worktree`, a new worktree and branch cut
 * from its branch (in git only), in the same folder of it; or a `folder` the user picked.
 */
export type ExternalResumeWhere = 'here' | 'new-worktree' | { folder: string };

/** What `AGENT_ERROR.liveElsewhere` says, and what the app warns before resuming such a session. */
export const LIVE_ELSEWHERE_WARNING =
  'This session may still be running in another terminal; resuming here can interleave two processes on one conversation.';

/** What resuming an external session would mean (`external.resumePlan`). */
export interface ExternalResumePlan {
  /** The folder it started in. */
  cwd: string;
  /** Whether that folder is still there. */
  cwdExists: boolean;
  /**
   * The git checkout it is in: its repo's root, the working tree, its branch now (null when detached), and whether that
   * tree is the repo's main checkout rather than a linked worktree. Null outside git, when no new worktree is offered.
   */
  repo: { root: string; worktree: string; branch: string | null; main: boolean } | null;
  /**
   * Whether it may still be running in another terminal: it never reported its end, or its transcript was written
   * after it did. Resuming it then could interleave two processes on one conversation.
   */
  liveElsewhere: boolean;
}

/** Longest description kept from a session's task or first prompt; tiles show only its start anyway. */
export const MAX_DESCRIPTION_LENGTH = 500;

/** Longest status summary an agent can set: all of it shows on its tile, the text shrinking to fit. */
export const MAX_STATUS_LENGTH = 120;

/** What a resting agent's tile line starts with (`board.rest`): "Resting · waiting for the review". */
export const RESTING_PREFIX = 'Resting · ';

/** The longest line `board.rest` takes: what fits a tile after `RESTING_PREFIX`. */
export const MAX_REST_LENGTH = MAX_STATUS_LENGTH - RESTING_PREFIX.length;

/** What `board.rest` did: whether the agent pauses as its turn ends, and if not, why. */
export interface RestResult {
  agent: Agent;
  /** True when it pauses as its turn ends; false when resting is off in Settings, and only its line is set. */
  pauses: boolean;
}

/** Longest purpose an agent can set (`Agent.purpose`): one short line in ⌘K. */
export const MAX_PURPOSE_LENGTH = 80;

/** What an agent may record about its own work: a pull request, a hand-off doc, an agent it started, a pin. */
export const AGENT_RECORD_KINDS = ['pr', 'doc', 'crew', 'pin'] as const;
export type AgentRecordKind = (typeof AGENT_RECORD_KINDS)[number];

/**
 * One entry an agent recorded (`Agent.records`), by its kind and `key`: a pull request's `owner/repo#n`, a doc's
 * absolute path, a crew member's session. Recording the same entry again replaces it, and brings it back once deleted.
 */
export type AgentRecord = {
  key: string;
  recordedAt: string;
  /** When the user deleted it from the sidebar; null while it shows. */
  deletedAt: string | null;
} & (
  | { kind: 'pr'; url: string; title: string | null }
  /** `from` the crew member that recorded it for this orchestrator; null for its own. */
  | { kind: 'doc'; path: string; from: { sessionId: string; name: string } | null }
  | { kind: 'crew' }
  /** `from` the crew member that pinned it for this orchestrator; null for its own. */
  | { kind: 'pin'; target: PinTarget; label: string | null; from: { sessionId: string; name: string } | null }
);

/**
 * What a pin shows the user (`board.record` of kind `pin`): a file by its real path, an http(s) link, or a note's text.
 * Its record's key is the file's path, the link, or `note:` and the note's label; one a crew member pinned for its
 * orchestrator is under `from:<its session>:` too, so it stands beside the orchestrator's own and its other crew's.
 */
export type PinTarget = { kind: 'file'; path: string } | { kind: 'link'; url: string } | { kind: 'note'; text: string };

/** Which pin `board.unpin` takes off: exactly one of a file's path, a link, or a note's label. */
export interface PinRef {
  path?: string;
  url?: string;
  label?: string;
  forOrchestrator?: boolean;
}

/** What `board.record` takes besides the token: a pull request by its URL, a doc by its path, or a pin, for the caller or its orchestrator. */
export type RecordParams =
  | { kind: 'pr'; url: string; title?: string }
  | { kind: 'doc'; path: string; forOrchestrator?: boolean }
  /** Exactly one of `path`, `url` and `note`; a note needs a `label`. */
  | { kind: 'pin'; path?: string; url?: string; note?: string; label?: string; forOrchestrator?: boolean };

/** The most characters of a pin's label, of a pinned note, and of a pinned link. */
export const MAX_PIN_LABEL = 80;
export const MAX_PIN_NOTE = 2000;
export const MAX_PIN_URL = 2048;

/**
 * The icons an agent may pick for its page's tab, a block or a figure: lucide's names, a curated set of content
 * icons. The board's own marks are left out (a pull request, a branch, the crew, the workspace, pins, a robot, a flag,
 * a link's, a note's or a file's row, documents, interrupting, timers and schedules), so each of those keeps one meaning.
 */
export const PAGE_ICONS = [
  'route', 'feather', 'rocket', 'target', 'milestone', 'list-checks', 'gem', 'circle-check', 'gauge', 'trending-up',
  'chart-line', 'chart-bar', 'flask-conical', 'test-tube', 'microscope', 'telescope', 'bug', 'wrench', 'hammer', 'code',
  'braces', 'terminal', 'database', 'server', 'cloud', 'link', 'library', 'scroll-text', 'notebook-pen', 'lightbulb',
  'brain', 'search', 'eye', 'key-round', 'palette', 'image', 'sprout', 'puzzle', 'compass', 'star', 'trophy',
] as const;
export type PageIcon = (typeof PAGE_ICONS)[number];

/** The tones an agent may give a block or a figure. Never orange or red: those mean Needs you and failing, the board's alone. */
export const PAGE_TONES = ['neutral', 'blue', 'green', 'violet', 'teal'] as const;
export type PageTone = (typeof PAGE_TONES)[number];

/** The kinds of block a page is made of. */
export const PAGE_BLOCK_KINDS = ['heading', 'figures', 'checklist', 'callout', 'links', 'note'] as const;

/** The most characters of a page's name (its tab's label), and the most blocks on a page. */
export const MAX_PAGE_NAME = 12;
export const MAX_PAGE_BLOCKS = 12;
/** The most characters of a block's title, of a block's text, and of an item's (a checklist line's, a link's label). */
export const MAX_PAGE_TITLE = 80;
export const MAX_PAGE_TEXT = 2000;
export const MAX_PAGE_ITEM = 200;
/** The most items in a checklist or a links block, and the most figures in a figures block. */
export const MAX_PAGE_ITEMS = 12;
export const MAX_PAGE_FIGURES = 2;
/** The most characters of a figure's value ("214", "18k"), which is drawn large. */
export const MAX_FIGURE_VALUE = 12;

/** A figure in a figures block: a short value and what it counts, with its own icon and tone. */
export interface PageFigure {
  value: string;
  label: string;
  icon: PageIcon | null;
  tone: PageTone;
}

/** Where a checklist's line is: still to do, the one being done now (at most one), or done. */
export const PAGE_CHECK_STATES = ['todo', 'doing', 'done'] as const;
export type PageCheckState = (typeof PAGE_CHECK_STATES)[number];

/** A line of a checklist block. */
export interface PageCheck {
  text: string;
  state: PageCheckState;
}

/** A row of a links block: a link a web tab opens, or a file by its real path; `label` names it, else the link or file does. */
export interface PageLink {
  target: { kind: 'link'; url: string } | { kind: 'file'; path: string };
  label: string | null;
}

/**
 * One block of an agent's page, drawn in order. Every block may have a title, an icon and a tone the agent picks;
 * `tone` is `neutral` unless it picked one.
 */
export type PageBlock = { title: string | null; icon: PageIcon | null; tone: PageTone } & (
  /** What it is up to, in a line or two, with a progress bar when it gives `progress` (0-100). Its title is required. */
  | { kind: 'heading'; text: string | null; progress: number | null }
  /** One or two key figures, side by side. */
  | { kind: 'figures'; figures: PageFigure[] }
  /** Its lines in order; at most one is `doing`, drawn as the current one. */
  | { kind: 'checklist'; items: PageCheck[] }
  /** A thing to notice, set apart. */
  | { kind: 'callout'; text: string }
  | { kind: 'links'; links: PageLink[] }
  /** A titled piece of text, such as test logins. Its title is required. */
  | { kind: 'note'; text: string }
);

/**
 * The page an agent writes for the default shelf of its sidebar (`board.setPage`): the tab's name and icon, and its
 * blocks. Written whole: a new page replaces the old one. `writtenAt` is when it was.
 */
export interface AgentPage {
  name: string;
  icon: PageIcon;
  blocks: PageBlock[];
  writtenAt: string;
}

/**
 * What `board.setPage` takes besides the token, before it is checked: the page's `name` and `icon`, and its `blocks`.
 * A block is `{ kind, title?, icon?, tone?, … }` with, by kind, `text` and `progress` (heading), `figures: [{ value,
 * label, icon?, tone? }]`, `items: [{ text, state? }]` (checklist), `text` (callout, note), or `links: [{ url | path,
 * label? }]`. A field a block doesn't take is refused. A link's relative `path` is from the session's working
 * directory as it started; the CLI and the MCP tool send it absolute, from the caller's working directory.
 */
export interface PageParams {
  name: string;
  icon: string;
  blocks: unknown[];
}

/**
 * What a review page says of its pull request, set once at its top so every place that shows it agrees: approve it,
 * ask for changes, only comment, or no verdict yet.
 */
export const REVIEW_VERDICTS = ['approve', 'changes', 'comment', 'none'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

/** How much a finding matters. The app picks each one's colour; the agent never does. */
export const FINDING_SEVERITIES = ['blocker', 'major', 'minor'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

/** The kinds of block a review page has besides the page's own (`PAGE_BLOCK_KINDS`). */
export const REVIEW_BLOCK_KINDS = ['markdown', 'findings', 'code', 'files', 'quote', 'draft', 'rounds'] as const;

/** A code block's line: one the change adds, one it removes, or one around them that it leaves. */
export const CODE_LINE_SIGNS = ['added', 'removed', 'context'] as const;
export type CodeLineSign = (typeof CODE_LINE_SIGNS)[number];

/** What a draft review would post as, in GitHub's words. */
export const DRAFT_EVENTS = ['approve', 'request_changes', 'comment'] as const;
export type DraftEvent = (typeof DRAFT_EVENTS)[number];

/** The most tabs on a review page, the most characters of a tab's name, and the most blocks on a tab. */
export const MAX_REVIEW_TABS = 6;
export const MAX_REVIEW_TAB_NAME = 12;
export const MAX_REVIEW_TAB_BLOCKS = 12;
/** The highest round a review page may say it is. */
export const MAX_REVIEW_ROUND = 99;
/** The most buttons on a review page's tab foot, and on one finding. */
export const MAX_REVIEW_BUTTONS = 4;
export const MAX_FINDING_BUTTONS = 3;
/** The most characters of a button's id and of its label. */
export const MAX_BUTTON_ID = 40;
export const MAX_BUTTON_LABEL = 40;
/** The most characters of a markdown block's text, of a quote's text and of a draft's body. */
export const MAX_REVIEW_MARKDOWN = 2000;
/** The most findings in a findings block, and the most characters of a finding's id, title, why and code excerpt. */
export const MAX_REVIEW_FINDINGS = 20;
export const MAX_FINDING_ID = 40;
export const MAX_FINDING_TITLE = 80;
export const MAX_FINDING_WHY = 1000;
export const MAX_FINDING_CODE = 2000;
/** The most characters of a file's path anywhere on a review page. */
export const MAX_REVIEW_PATH = 300;
/** The most lines in a code block, and the most characters of one. */
export const MAX_CODE_LINES = 40;
export const MAX_CODE_LINE = 300;
/** The most rows in a files block, and the most characters of a row's note. */
export const MAX_FILE_ROWS = 30;
export const MAX_FILE_NOTE = 200;
/** The most characters of who a quote is from. */
export const MAX_QUOTE_FROM = 80;
/** The most inline comments in a draft, and the most characters of one. */
export const MAX_DRAFT_COMMENTS = 20;
export const MAX_DRAFT_COMMENT = 1000;
/** The most earlier writes a review page remembers for its rounds block. */
export const MAX_REVIEW_HISTORY = 20;

/**
 * A button on a review page: a label and an id, never a command. A press reaches the agent as a message naming the
 * id; the agent decides what to do. `primary` draws it as the main one; `confirm` asks the user before it is sent.
 */
export interface ReviewButton {
  id: string;
  label: string;
  primary: boolean;
  confirm: boolean;
}

/** One thing a review found: how much it matters, where (a file and line), why, an excerpt, and its own buttons. */
export interface Finding {
  id: string;
  severity: FindingSeverity;
  title: string;
  file: string;
  line: number;
  why: string;
  code: string | null;
  buttons: ReviewButton[];
}

/** A line of a code block, with its sign. */
export interface CodeLine {
  sign: CodeLineSign;
  text: string;
}

/** A files block's row: a file's path, the lines it gains and loses, and a note on it. */
export interface ReviewFileRow {
  path: string;
  added: number;
  removed: number;
  note: string | null;
}

/** An inline comment of a draft: a file, a line and what it says. */
export interface DraftComment {
  file: string;
  line: number;
  body: string;
}

/** An earlier write of a review page on the same pull request, as its rounds block shows it. */
export interface PastReview {
  verdict: ReviewVerdict;
  round: number | null;
  /** How many findings it had of each severity. */
  findings: Record<FindingSeverity, number>;
  writtenAt: string;
}

/**
 * One block of a review page's tab: one of the page's own blocks, unchanged, or one of a review's. A review's block
 * may have a title and an icon, but no tone: its colours are the app's, chosen from its words (a severity, a sign).
 */
export type ReviewBlock =
  | PageBlock
  | ({ title: string | null; icon: PageIcon | null } & (
      /** An explainer: headings, lists, inline code. */
      | { kind: 'markdown'; text: string }
      | { kind: 'findings'; items: Finding[] }
      /** An excerpt of the diff: a file, the lines it spans, and each line with its sign. */
      | { kind: 'code'; file: string; start: number; end: number; lines: CodeLine[] }
      | { kind: 'files'; rows: ReviewFileRow[] }
      /** Someone else's words, always drawn as quoted. */
      | { kind: 'quote'; from: string; text: string }
      /** Exactly what would post: the event, its body, and its inline comments. The app never posts it. */
      | { kind: 'draft'; event: DraftEvent; body: string | null; comments: DraftComment[] }
      /** Written with no fields; the daemon fills `rounds` from the earlier writes on the same pull request, oldest first. */
      | { kind: 'rounds'; rounds: PastReview[] }
    ));

/** A tab of a review page: its name, its icon and its blocks. */
export interface ReviewTab {
  name: string;
  icon: PageIcon;
  blocks: ReviewBlock[];
}

/**
 * A review page: what an agent writes with `board.setReview` for one pull request, distinct from a review doc and a
 * review round. Kept per agent and per pull request (`pr`, `owner/repo#n` in lower case), written whole: a new write
 * replaces it. `writtenAt` is when it was.
 */
export interface ReviewPage {
  sessionId: string;
  pr: string;
  verdict: ReviewVerdict;
  round: number | null;
  tabs: ReviewTab[];
  buttons: ReviewButton[];
  writtenAt: string;
  /**
   * The pull request's head commit as the page was written, in full, which the daemon reads with gh just after the
   * write (a second `reviewPage.updated` brings it). Null until then, when gh couldn't say, and for a page written by a
   * daemon that kept none.
   */
  commit: string | null;
  /** The user's presses of its buttons, oldest first, kept across its writes. */
  presses: ReviewPress[];
}

/** The longest note the user may add to a press. */
export const MAX_PRESS_NOTE = 500;
/** The longest answer an agent gives a press with `review_reply`. */
export const MAX_PRESS_REPLY = 200;
/** The most presses a review page keeps; the oldest go first. */
export const MAX_REVIEW_PRESSES = 50;

/**
 * Where a press stands: `sent` (typed at the agent's prompt, or waking it with it), `queued` (kept until its turn
 * ends), `answered` (it replied with `review_reply`), or `no-answer` (a turn on it ended with no reply, or it never
 * reached the agent). Only one of a button's presses may be `sent` or `queued` at a time.
 */
export const PRESS_STATES = ['sent', 'queued', 'answered', 'no-answer'] as const;
export type PressState = (typeof PRESS_STATES)[number];

/** An agent's answer to a press: a line, a link to what it did, and whether it did what the button asked. */
export interface PressReply {
  text: string;
  link: string | null;
  ok: boolean;
  at: string;
}

/**
 * A press of a review page's button, as it was sent to the agent: the button's id and label, the finding it is on
 * (null for the tab foot's), the user's note, where it stands, when it was pressed, and the agent's answer.
 */
export interface ReviewPress {
  /** Eight hex digits, as the message names it: `press:<id>`. */
  id: string;
  buttonId: string;
  findingId: string | null;
  label: string;
  note: string | null;
  state: PressState;
  at: string;
  reply: PressReply | null;
}

/** A press as the agent's chat reads it back from the message that carried it: the user's own, drawn as a pill. */
export interface PressMessage {
  id: string;
  pr: string;
  buttonId: string;
  findingId: string | null;
  label: string;
}

/**
 * What `reviewPage.press` takes: the agent's review page of `pr`, its button, the finding it is on, and a note. With
 * `writtenAt`, the page's as the user read it, a press of a page written again since is refused.
 */
export interface ReviewPressParams {
  sessionId: string;
  pr: string;
  writtenAt?: string;
  buttonId: string;
  findingId?: string;
  note?: string;
}

/** What `board.reviewReply` takes besides the token: the press (`press:<id>` or its id), a line, a link, and how it went. */
export interface ReviewReplyParams {
  press: string;
  text: string;
  link?: string;
  ok: boolean;
}

/**
 * What `board.setReview` takes besides the token, before it is checked. `pr` is `owner/repo#n`, a pull request URL,
 * or `#n` of a pull request the agent has recorded; left out, the one it has. `agent`, if given, must be the caller:
 * only an agent writes its own review page. With `clear`, the page is dropped and nothing else is given.
 */
export interface ReviewParams {
  pr?: string;
  agent?: string;
  verdict?: string;
  round?: number;
  tabs?: unknown[];
  buttons?: unknown[];
  clear?: boolean;
}

/** The most a hand-off doc may hold for its tab to show it, in bytes. */
export const MAX_DOC_BYTES = 1024 * 1024;

/**
 * A change to an agent's name or to what it is for, as its hover card's history shows it: who made it (an agent's or a
 * shell's name, `you` for the user in the app, null for the agent itself), when, and the value before (null for none).
 */
export interface TileChange {
  by: string | null;
  at: string;
  from: string | null;
}

/** What an agent says it is doing now: a short summary, and how far through it is (0-100) if it says. */
export interface AgentStatus {
  summary: string;
  progress: number | null;
  updatedAt: string;
  /** The orchestrator's name when it, not the agent, set this line (`orchestrator.setStatus`); null when the agent did. */
  setBy: string | null;
}

/**
 * The seven work categories (ADR-0024), ordered by who acts next: the user, then what is stuck, then other people,
 * then the agent itself. `work-category.ts` groups them, names them and guesses one for an agent that set none.
 */
export const WORK_CATEGORIES = ['needs-help', 'ready-for-review', 'blocked', 'waiting-on-others', 'in-review', 'working', 'done'] as const;
export type WorkCategory = (typeof WORK_CATEGORIES)[number];

/** The most characters an agent's own label for its category may have ("With Legal"). */
export const MAX_WORK_LABEL_LENGTH = 40;

/** The most characters who an agent waits on, or its reference, may have. */
export const MAX_WAITING_ON_LENGTH = 80;

/** Who an agent's work waits on, and a reference of theirs if it gave one (a ticket, a PR): "Northwind Pay support", "#48213". */
export interface WaitingOn {
  who: string;
  ref: string | null;
}

/** A work category as set (`Agent.workCategory`): the category, the agent's own label for it, who it waits on, and when. */
export interface AgentWorkCategory {
  category: WorkCategory;
  /** Shown in place of the category's name; its colour and order stay the category's. Null for the name. */
  label: string | null;
  /** Only for the two categories that wait on others; null otherwise, or when it named no one. */
  waitingOn: WaitingOn | null;
  setAt: string;
  /** The orchestrator's name when it, not the agent, set it; null when the agent did. */
  setBy: string | null;
}

/** A work category as `board.setStatus` and `orchestrator.setStatus` take it: `none` clears it. */
export interface WorkCategoryParams {
  category?: WorkCategory | 'none';
  label?: string;
  waitingOn?: { who: string; ref?: string };
}

/** A category to set (`board.setStatus`, `orchestrator.setStatus`): one of the seven, or null to clear it. */
export interface WorkCategorySet {
  category: WorkCategory | null;
  label?: string;
  waitingOn?: { who: string; ref?: string };
}

/**
 * The pose an agent set for its character (`board.setStatus` with `character`), with its face and prop if it
 * gave them. A working pose goes at its turn's end or `CHARACTER_EXPIRY_MS` after its set; a resting one when its next
 * turn starts (`character.ts`).
 */
export interface AgentCharacter {
  pose: AgentPose;
  face: AgentFace | null;
  prop: AgentProp | null;
  setAt: string;
  /** The orchestrator's name when it, not the agent, set the pose; null when the agent did. */
  setBy: string | null;
}

/**
 * Who a board token belongs to (`board.identify`): the live session it was handed to, and the tile that session is
 * drawn on, an agent's or a shell's, with that tile's zone now (null for loose on the board).
 */
export interface BoardCaller {
  sessionId: string;
  kind: 'agent' | 'shell';
  /** The agent's session, or the shell tile's id. */
  tileId: string;
  name: string;
  zoneId: string | null;
  /** The board its tile is on: what the agent-facing lists show unless asked for every board. */
  boardId: string;
  /**
   * Whom it acts for: `agent` for an agent's own live session; `user` for every other, a shell tile, a tab
   * (an agent's too) and an ended agent's shell, and whatever the user runs in it by hand. The user's side
   * orchestrates too, reaching every agent, but never answers a permission prompt, types into a session or changes a
   * setting (ADR-0010).
   */
  side: 'agent' | 'user';
  /**
   * Whether it may use the orchestrator methods (ADR-0011): every agent's own live session may, and the user's side;
   * an agent's own session once it has ended may not.
   */
  orchestrates: boolean;
  /**
   * Whether it leads a crew, and so is told how to run one as it connects (`leadsCrew`): the user's side, and an
   * agent's own live session that is an orchestrator, the Captain, a huddle's chat, started by hand in no role, or has
   * started agents. Only what it is told: `orchestrates` says what it may do. Only `board.identify` answers it; every
   * other method leaves it out, as none reads it.
   */
  leads?: boolean;
}

/** Whether `value` names an agent state. */
export function isAgentState(value: unknown): value is AgentState {
  return AGENT_STATES.includes(value as AgentState);
}

/**
 * Why an orchestrator may not type `text`, as a first prompt or a message, or undefined when it may (ADR-0011). An
 * allowlist: printable characters, spaces, tabs and line breaks (\n) only, so no control or format character (an
 * escape, a carriage return, a zero-width or bidi mark) can press a key, hide what comes after it, or be dropped on
 * the way to the prompt and leave a command in front. And it may not start, once leading whitespace is gone, as a
 * harness command: `!` (a shell command) or a `/command` (a built-in, which may change a permission mode, a model or a
 * setting), but for a namespaced `/plugin:command`, a plugin's command or skill or a Codex `/prompts:name`.
 */
export function orchestratorTextRefusal(text: string): string | undefined {
  const hidden = /[^\P{C}\t\n]|[\u2028\u2029]/u.exec(text);
  if (hidden !== null) {
    const code = hidden[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    return `it holds a control or format character (U+${code}); only printable text, tabs and line breaks may be sent`;
  }
  const start = text.trimStart();
  if (start.startsWith('!')) return 'it starts with !, which runs a shell command';
  if (start.startsWith('/') && !/^\/[\w.-]+:[\w.:-]+(\s|$)/.test(start)) {
    return "it starts with a /command; only a plugin's namespaced /plugin:command may start one";
  }
  return undefined;
}

/** A conversation an agent left behind when a fresh restart started a new one in its tile. */
export interface EarlierConversation {
  /** The id its harness knew it by (Claude's session id, Codex's conversation id). */
  conversationId: string;
  /** Its transcript file, when its harness's hooks named one. */
  transcriptPath: string | null;
  /** When it was left behind, ISO 8601. */
  endedAt: string;
}

/**
 * What an orchestrator did, or tried: the control verbs, each logged (`OrchestratorActivity`). An edge it made or
 * removed is `add-edge` or `remove-edge`, its target the edge's `to` agent. A `handoff` is any agent's, an orchestrator's
 * or not: one line per edge it handed off along, its target that edge's `to` agent. The layout commands' lines
 * (`move`, `arrange`, `arrange-board`, `arrange-huddle`, a group's `add-zone`, `change-zone` and `remove-zone`, a zone's `zone-layout`, a note's `add-note`, `edit-note` and
 * `remove-note`) name the tile, zone or note as their target. `set-role` and `remove-role` change the app's default roles,
 * the role's name their detail. `hold` and `release` (placing and lifting a zone's budget hold) are kept so activity logged
 * before pacing by usage was removed still reads.
 */
export const ORCHESTRATOR_ACTIONS = [
  'spawn',
  'send',
  'interrupt',
  'effort',
  'pin-expanded',
  'unpin-expanded',
  'role',
  'continue',
  'restart',
  'pause',
  'wake',
  'close',
  'remove',
  'ask-remove',
  'handover',
  'add-edge',
  'remove-edge',
  'handoff',
  'move',
  'arrange',
  'arrange-board',
  'arrange-huddle',
  'add-zone',
  'change-zone',
  'remove-zone',
  'zone-layout',
  'add-note',
  'edit-note',
  'remove-note',
  'delete-item',
  'export-whiteboard',
  'pass',
  'add-shape',
  'add-diagram',
  'edit-shape',
  'remove-shape',
  'connect',
  'edit-connector',
  'remove-connector',
  'add-clock',
  'remove-clock',
  'set-role',
  'remove-role',
  'save-prefab',
  'remove-prefab',
  'save-clock-template',
  'remove-clock-template',
  'stop-crew',
  'crew-round',
  'crew-go-on',
  'crew-send-back',
  'crew-go-on-without',
  'crew-restore',
  'set-status',
  'rename',
  'hold',
  'release',
  'watches',
  'new-agents-on',
] as const;
export type OrchestratorAction = (typeof ORCHESTRATOR_ACTIONS)[number];

/** What `orchestrator.handover` moved: the agents now in the new orchestrator's crew, and how many things it now made. */
export interface OrchestratorHandover {
  crew: Agent[];
  made: number;
}

/** One line of the orchestrators' activity log: who did, or tried, what to whom, and when. Append-only. */
export interface OrchestratorActivity {
  id: number;
  at: string;
  orchestratorId: string;
  /** Its name then. */
  orchestratorName: string;
  action: OrchestratorAction;
  /** The agent it acted on (for `spawn`, the one it started), or null when a spawn was refused before there was one. */
  targetId: string | null;
  targetName: string | null;
  /** What it asked: the message or prompt it sent, cut short, or the zone and harness of a spawn. */
  detail: string;
  outcome: 'done' | 'refused';
  /** Why it was refused; null when done. */
  reason: string | null;
}

/**
 * The agent an orchestrator starts (`orchestrator.spawn`): as `agent.spawn`, in any zone (its own by default),
 * without the user's own choices (a place on the board, Codex project config).
 */
export interface OrchestratorSpawnParams {
  zoneId?: string;
  harness?: Harness;
  model?: string;
  /** As `SpawnAgentParams.effort`. */
  effort?: Effort;
  /** A built-in role, or a custom role's name, as `parseRole` reads it. */
  role?: string;
  /** Without its role's template: its first message is the issue and `prompt` alone. */
  noTemplate?: boolean;
  /** A named role's template to start with in place of its zone's (a crew prefab member's own), checked as one is. */
  template?: string;
  name?: string;
  /** In a group, the repo (an absolute path to it, or a folder in it) to cut its worktree from: the group's without. */
  repo?: string;
  branch?: string;
  baseBranch?: string;
  /**
   * Join a reviewer started on an agent's branch to that agent. None without, since agents talk through `send`: `manual`
   * is an edge each way for the user to press Send on; `auto` hands the reviewer's findings back by itself, the way
   * back manual.
   */
  edges?: 'auto' | 'manual';
  issueId?: string;
  /** As `SpawnAgentParams.issueAsTyped`. */
  issueAsTyped?: boolean;
  prompt?: string;
  /** What it is for (`Agent.purpose`), kept as `board.setStatus` with `description` keeps it, but cut to `MAX_PURPOSE_LENGTH` rather than refused. */
  description?: string;
  /** As `SpawnAgentParams.huddleChat`. */
  huddleChat?: boolean;
  /** As `SpawnAgentParams.chatKind`. */
  chatKind?: HuddleChatKind;
  /** As `SpawnAgentParams.huddle`: the caller's own huddle's, or none, without. */
  huddle?: string;
  /**
   * Without `huddleChat` or `huddle`, the daemon places it by the rule every start follows (`startPlace`): a huddle of its
   * own, unless it is `solo`, or its starter's huddle takes it in (one set to this huddle, the default), or it is a
   * reviewer on the branch of `baseAgent`, an agent in a huddle, which then takes it. A plain tile, in no huddle and none of its own.
   */
  solo?: boolean;
  /** By the rule: a huddle of its own on the main board, whatever its starter's huddle puts its starts on. */
  onBoard?: boolean;
  /** By the rule: the agent whose branch `baseBranch` is, by session id, when the start named an agent. */
  baseAgent?: string;
  /** As `SpawnAgentParams.launchSettings`. */
  launchSettings?: LaunchSettings;
}

/** What `orchestrator.spawn` answers: the agent, and which role template its first message began with, if one. */
export type OrchestratorSpawned = Agent & {
  /** The template applied, in words (`the zone's saved implementer template`, `the repo's implementer seed (impl-prompt.md)`); null when none was (none, empty or `noTemplate`). */
  template: string | null;
};

/**
 * How an `orchestrator.send` went. A message: its turn started (`started`); queued until its session is up
 * (`queued-until-up`); the paused agent woken with it, to be typed once its session is up (`waking`); or typed as a
 * turn started meanwhile, its one Enter queueing it for after that turn, not yet seen taken up (`queued-in-turn`); or,
 * to an orchestrator mid-turn, kept by the daemon until its turn ends and then typed, after any sent before it
 * (`queued-after-turn`, `Agent.messagesWaiting`); or, as the user is typing at its prompt (a draft of theirs there, or a key
 * pressed in its terminal in the last few seconds), kept in the same way until they have sent or cleared it and stopped
 * typing, then typed as a message of its own, never run into theirs (`queued-while-typing`). With `submit`, the unsent message at its prompt: its turn started (`started`). With `clear`, the keys that clear it
 * were typed (`cleared`). One whose turn never started is never any of these: the send is refused, saying so, and it
 * stays the agent's unsent message.
 */
export type SendDelivery = 'started' | 'queued-until-up' | 'waking' | 'queued-in-turn' | 'queued-after-turn' | 'queued-while-typing' | 'cleared';

/**
 * What `orchestrator.send` answers: the agent, and how the send went. `typed` is the message as the receiver reads it,
 * headed with its sender mark when an agent sent it (ADR-0023); none for `submit` or `clear`. `duplicate` if it was
 * sent before under its key: that one stands, and nothing was typed again.
 */
export type OrchestratorSent = Agent & { delivery: SendDelivery; typed?: string; duplicate?: 'waiting' | 'delivered' };

/**
 * What `orchestrator.giveRole` answers: the agent with its new role, and, only when its role's template was asked to be
 * sent, how that went: `none` when the role has no template, so nothing was sent.
 */
export type GivenRole = Agent & { template?: Exclude<SendDelivery, 'cleared'> | 'none' };

/** The sides of a tile or note another is put beside (`orchestrator.move`'s and `addNote`'s `near`). */
export const TILE_SIDES = ['below', 'right', 'left', 'above'] as const;
export type TileSide = (typeof TILE_SIDES)[number];

/** What a layout command moves or puts a note beside: an agent's, a shell's tile, or a board item. */
export interface LayoutTarget {
  kind: 'agent' | 'shell' | 'item';
  /** An agent's session id, a shell tile's or an item's id. */
  id: string;
}

/**
 * Where `orchestrator.move` puts a tile, or `orchestrator.addNote` a note: in the zone `zoneId` (null, loose on the
 * board), on the huddle's own board `huddle` names (its chat's session id; null, the main board), at `at` (relative to
 * that zone or board), or a gap beside `near` on its `side` (`below` without), in `near`'s zone or board. Each is a
 * wish: what lands there would overlap something is moved the least distance clear of it. Without any, a tile stays
 * in its zone and an item on its board; a note goes in the caller's zone, or a helper's on its huddle's board, at the
 * first free slot. An item moved to another board is put at `at` there, which the move needs; a tile stays on the
 * main board.
 */
export interface LayoutPlace {
  zoneId?: string | null;
  huddle?: string | null;
  at?: { x: number; y: number };
  near?: LayoutTarget;
  side?: TileSide;
}

/** Where a layout command left a tile or note: its zone (null for none) or huddle's board, and its place, relative to it. */
export interface LayoutMoved {
  target: LayoutTarget;
  zoneId: string | null;
  /** The huddle chat's session id, on whose own board it is; null on the main board. */
  huddle: string | null;
  x: number;
  y: number;
}

/** What `orchestrator.arrange` groups a row by: an issue (the default), a role or a state. */
export const ARRANGE_BYS = ['issue', 'role', 'state'] as const;
export type ArrangeBy = (typeof ARRANGE_BYS)[number];
/**
 * How it lays the groups out: a row each (the default; by issue, lanes with a column per slot), a column each, a card
 * each (flowed two or three across), filling the zone's width as Tidy does, by issue a lane each that wraps its tiles
 * onto a new row after four (`wrap`; by role or state, as rows), each group a block in the shortest of as many columns
 * as fit the window (`masonry`), or each group a block sized by its tiles in a treemap of the window's shape (`treemap`).
 */
export const ARRANGE_LAYOUTS = ['rows', 'columns', 'cards', 'grid', 'wrap', 'masonry', 'treemap'] as const;
export type ArrangeLayout = (typeof ARRANGE_LAYOUTS)[number];

/**
 * The kinds of a zone's items an arrange places, each as its zone's placements say (`Zone.placements`): an agent's notes,
 * files (documents, plans, images, link and issue cards), clocks the crew didn't make, to-do lists, queues, step
 * lists, stickies, shapes and text. A crew's own clocks go in the zone's top row whatever their placement.
 */
export const ARRANGE_ITEM_KINDS = ['notes', 'files', 'clocks', 'todos', 'queues', 'steps', 'stickies', 'shapes', 'text'] as const;
export type ArrangeItemKind = (typeof ARRANGE_ITEM_KINDS)[number];

/**
 * Where an arrange puts the items of a kind: `cluster`, beside the agent they belong to (in its lane, after its tiles;
 * the lead's in the block beside the crew), or in the sidebar when none in the zone does; `sidebar`, in one column down
 * the zone's right, past the lanes; `top`, clocks, queues and to-do lists in the zone's top row along its top edge, above
 * everything else, and the other kinds in a row under the top row of the lead and the shells, above the lanes (in
 * columns, the column after the top row's, left of the lanes); `stay`, left where they are, as everything is that the
 * user dragged.
 */
export const ARRANGE_PLACEMENTS = ['cluster', 'sidebar', 'top', 'stay'] as const;
export type ArrangePlacement = (typeof ARRANGE_PLACEMENTS)[number];
export type ArrangePlacements = Record<ArrangeItemKind, ArrangePlacement>;

/** Where each kind goes in a zone that set none (`Zone.placements` empty). */
export const DEFAULT_ARRANGE_PLACEMENTS: ArrangePlacements = {
  notes: 'cluster',
  files: 'cluster',
  clocks: 'top',
  todos: 'top',
  queues: 'top',
  steps: 'top',
  stickies: 'stay',
  shapes: 'stay',
  text: 'stay',
};

const ITEM_KIND_OF: Partial<Record<BoardItemKind, ArrangeItemKind>> = {
  'agent-note': 'notes',
  document: 'files',
  plan: 'files',
  image: 'files',
  link: 'files',
  issue: 'files',
  clock: 'clocks',
  todo: 'todos',
  queue: 'queues',
  steps: 'steps',
  sticky: 'stickies',
  shape: 'shapes',
  text: 'text',
};

/** The kind an arrange places an item of `kind` as; null for one it never moves (a crew card, a stage board, a Done line). */
export const arrangeItemKind = (kind: BoardItemKind): ArrangeItemKind | null => ITEM_KIND_OF[kind] ?? null;

/** Every kind's placement in a zone that set `set`: its own where it set one, the default where not. */
export const placementsOf = (set: Partial<ArrangePlacements>): ArrangePlacements => ({ ...DEFAULT_ARRANGE_PLACEMENTS, ...set });

/** The placements kept as `json`: only its known kinds with known placements, so a damaged or older value reads as none. */
export const placementsFrom = (json: string): Partial<ArrangePlacements> => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([kind, place]) => (ARRANGE_ITEM_KINDS as readonly string[]).includes(kind) && (ARRANGE_PLACEMENTS as readonly string[]).includes(place as string)),
  );
};

/**
 * What `orchestrator.arrange` did: the zone, its size now, and where each tile it moved went. `unmeasured` when it laid
 * the zone out from saved sizes and estimates alone: no app window measured what it draws (`layout.measured`), or a
 * lane's note wasn't measured in time.
 */
export interface ArrangeResult {
  zoneId: string;
  width: number;
  height: number;
  moved: LayoutMoved[];
  unmeasured: boolean;
  /** Where it placed the zone's items, kind by kind, as `ZoneMap.placed` says. */
  placed: ZoneMapPlaced[];
}

/** What an arrange of a huddle's own board did: the tiles it moved there, each to its new place on that board. */
export interface HuddleArrangeResult {
  huddle: string;
  moved: ({ sessionId: string } & HuddleBoardPlace)[];
}

/** A box on the board, px: relative to its zone, or a board position when loose. */
export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A tile or item as the app draws it (`layout.measured`), by its key (`agent:<id>`, `shell:<id>`, `item:<id>`):
 * `saved`, the box the app had for it when it measured, which says whether the measure still holds; `drawn`, where and
 * how big it is drawn (a text item at the size its text takes, a tile pushed aside by an expanded one); and for an agent
 * note, the height its text needs at its width (`fits`), with the text it was measured for (`measuredText`).
 */
export interface MeasuredBox {
  key: string;
  saved: BoxRect;
  drawn: BoxRect;
  fits?: { height: number; text: string };
}

/** A tile expanded in place as the app draws it: its key, where it is saved and its expanded size. */
export interface ExpandedBox extends BoxRect {
  key: string;
}

/**
 * What the app says of how it draws the board (`layout.measured`): its boxes, and the tiles expanded in place as it
 * drew them, which where it drew the rest depends on. `away` once its window is no longer in front: it says nothing
 * more until it is again, so nothing waits on it. `window`, how big its window is, px: an arrange packs masonry to its shape.
 */
export interface LayoutMeasured {
  boxes: MeasuredBox[];
  expanded: ExpandedBox[];
  away?: boolean;
  window?: { width: number; height: number };
}

/** The most boxes one `layout.measured` takes. */
export const MAX_MEASURED_BOXES = 5000;

/**
 * A short fingerprint of a note's text, which a measure of its height is for: the measure holds only while the note
 * says the same. FNV-1a, with the length.
 */
export function measuredText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

/** What `orchestrator.arrangeBoard` did: where each zone and each loose tile it moved went. */
export interface BoardArrangeResult {
  zones: { zoneId: string; x: number; y: number }[];
  moved: LayoutMoved[];
}

/** One thing in a zone, as its map shows it: a tile (`agent:<id>`, `shell:<id>`) or an item (`item:<id>`), relative to the zone. */
export interface ZoneMapThing {
  key: string;
  /** An item's kind (`sticky`, `agent-note`, `text`…); null for a tile. */
  itemKind: string | null;
  name: string;
  /** An agent's state; null for a shell or an item. */
  state: AgentState | null;
  /** Where and how big it is drawn: measured by the app when it was, else as saved. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where it is saved, when it is drawn elsewhere (pushed aside by an expanded tile): what the lint holds it to. */
  saved?: { x: number; y: number };
}

/** A lane of a zone's map: its tiles by slot, by key, and its label's and note's (null for none). */
export interface ZoneMapLane {
  key: string;
  label: string;
  slots: { implementer: string[]; reviewer: string[]; 'follow-up': string[] };
  labelItem: string | null;
  note: string | null;
}

/**
 * What `orchestrator.map` reads of a zone: its lanes as an arrange by issue sees them, where everything in it is, and
 * what is amiss: things on top of each other, the widest gap in a lane (in grid columns), the space between lanes (and
 * from the top row to the first), a label's distance to its lane, a zone bigger than its contents, and the tiles not
 * where an arrange as set would put them now (one no arrange places, off the grid) or out of their lane's row.
 */
export interface ZoneMap {
  zoneId: string;
  name: string;
  width: number;
  height: number;
  /** The caller's arrange settings, which its next arrange (and auto-arrange) uses. */
  arrange: ArrangeSettings;
  /** The zone's spacing, which its arrange uses and the gaps it reports are past. */
  spacing: ArrangeSpacing;
  /** Whether no app window measured what it draws: everything is where and as big as it is saved, or estimated. */
  unmeasured: boolean;
  /** The lead, the shells and the clocks its crew made, then whatever is in no lane (notes, cards, the user's own tiles). */
  top: string[];
  lanes: ZoneMapLane[];
  things: ZoneMapThing[];
  overlaps: [string, string][];
  widestGap: number;
  /** The widest space between a lane and the next across (rows down, columns right), in slots past the gap kept. */
  laneGap: number;
  /** The farthest a lane's label lies from its nearest tile, in slots along the lane past the gap kept. */
  labelGap: number;
  /** The widest band of grid columns, and of rows, running right across the zone with nothing in it, past the gap kept. */
  emptyBands: { columns: number; rows: number };
  offGrid: string[];
  /** The lane labels and notes an arrange made that lie away from the tiles they belong with: left behind. */
  stranded: string[];
  /**
   * Where an arrange as set places the zone's items, kind by kind: how many of each kind go where. An item placed beside
   * an agent no longer in the zone goes down the sidebar, and one the user dragged or turned stays.
   */
  placed: ZoneMapPlaced[];
}

/** How many of a kind of a zone's items an arrange places so (`ZoneMap.placed`). */
export interface ZoneMapPlaced {
  kind: ArrangeItemKind;
  placement: ArrangePlacement;
  count: number;
}

/**
 * An orchestrator's arrange settings (`orchestrator.arrange` takes and keeps them): what it groups by, how it lays the
 * groups out, and whether it arranges by itself, after every agent it starts, note it adds and agent it closes.
 */
export interface ArrangeSettings {
  by: ArrangeBy;
  layout: ArrangeLayout;
  auto: boolean;
}

export const DEFAULT_ARRANGE_SETTINGS: ArrangeSettings = { by: 'issue', layout: 'rows', auto: false };

/** The kinds of note an orchestrator makes (`orchestrator.addNote`): a sticky note (the default) or a text item. */
export const NOTE_KINDS = ['sticky', 'text'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** What an orchestrator gives a shape it draws (`orchestrator.addShape`, `editShape`). */
export interface DiagramShapeFields {
  shape?: ShapeType;
  /** Its text: a class's name. */
  text?: string;
  /** A class's (or box interface's) sections, a line each; refused for a shape without them. */
  attributes?: string;
  methods?: string;
  /** One of `FILL_SLOTS` by name (any case), `#rrggbb` (a fixed fill), or `none`. */
  fill?: string;
}

/** What an orchestrator gives a connector it draws (`orchestrator.connect`, `editConnector`). */
export interface DiagramConnectorFields {
  /** Sets its ends and dash; `directed` (an arrow at `to`) by default. */
  relation?: RelationId;
  style?: ConnectorStyle;
  /** The text on its middle, and by its `from` and `to` ends (a multiplicity such as `0..*`, or a role). */
  label?: string;
  startLabel?: string;
  endLabel?: string;
}

/**
 * How long `orchestrator.wait` waits at most (far under what Codex gives an MCP tool call: `BOARD_MCP_TOOL_TIMEOUT_SEC`, the longest ask wait plus a minute),
 * and by default: under the 2 minutes Claude's Bash tool gives a command, so a CLI wait answers, timed out if need be,
 * before the harness gives up on it. The MCP `wait` tool has a longer default of its own (`MCP_WAIT_SECONDS`).
 */
export const MAX_ORCHESTRATOR_WAIT_MS = 30 * 60_000;
export const DEFAULT_ORCHESTRATOR_WAIT_MS = 50_000;

/**
 * How long the `wait` tool waits by default, in seconds: 20 minutes, so waiting on a long-running crew member is one
 * model turn, not dozens. An MCP tool call may run that long (Codex's `tool_timeout_sec` is `BOARD_MCP_TOOL_TIMEOUT_SEC`,
 * the longest ask wait plus a minute, and the HTTP transport sends a keep-alive every 15 s); the CLI keeps `DEFAULT_ORCHESTRATOR_WAIT_MS`, as Claude's Bash tool stops
 * a command after 2 minutes.
 */
export const MCP_WAIT_SECONDS = 20 * 60;

/**
 * The states `orchestrator.wait` waits for by default: any but working (or about to be: `starting`). A turn has ended (at its prompt, asking, or
 * failed), it needs the user, or it has ended.
 */
export const SETTLED_STATES: readonly AgentState[] = AGENT_STATES.filter(
  (state) => state !== 'running' && state !== 'thinking' && state !== 'handing-off' && state !== 'starting',
);

/**
 * What `orchestrator.wait` can wait for: an agent's state, or `finished`, an agent that said its work is finished
 * (`Agent.workFinishedAt`), which a turn ending is not.
 */
export const WAIT_STATES = [...AGENT_STATES, 'finished'] as const;
export type WaitState = (typeof WAIT_STATES)[number];

export function isWaitState(value: unknown): value is WaitState {
  return WAIT_STATES.includes(value as WaitState);
}

/**
 * What happened to an agent of a crew, once each: its turn ended, it finished (`Agent.workFinishedAt`), it needs
 * the user (a permission prompt, a question or a plan), a message typed at its prompt was never sent (`Agent.unsent`),
 * it flagged its orchestrator (`Agent.flag`), its turn failed, it was rate-limited, it was paused (by whom: no end,
 * as a message wakes it), its session ended, or a pull request was opened from its branch. Its idle prompt (Claude's
 * `idle_prompt`, idle to waiting a minute after a turn) is none, and a turn that ends finished is only `finished`.
 * A running crew (`Crew`) adds four of its builder's: a loop gate's `round` started (`gate` names it), the crew
 * started waiting (`crew-waiting`: a wait-for-all member for the rest of its inputs, a loop gate with a timeout for
 * its deciders, Your OK for the user, or a merge for the members sharing the crew worktree), a change there outside a
 * member's own paths or a move of the crew branch the board didn't make (`crew-clash`), and the crew stopped
 * (`crew-stopped`, saying why).
 */
export const CREW_EVENT_KINDS = ['turn-ended', 'finished', 'needs-you', 'not-sent', 'flagged', 'failed', 'rate-limited', 'paused', 'resting', 'ended', 'pr-opened', 'round', 'crew-waiting', 'crew-clash', 'crew-stopped'] as const;
export type CrewEventKind = (typeof CREW_EVENT_KINDS)[number];

export interface CrewEvent {
  /**
   * Its place: the daemon's run and its number in it (`<run>.<n>`), as `orchestrator.wait`'s `since` and `cursor` take
   * it. A cursor of another run is from before the daemon restarted.
   */
  cursor: string;
  at: string;
  sessionId: string;
  /** The agent's name then. */
  name: string;
  kind: CrewEventKind;
  /**
   * What more there is to say, or null: a status summary, what it asks, how its session ended (`closed`, `exited 1`,
   * `removed`), a pull request's number and URL.
   */
  detail: string | null;
  /** For a crew's `round` or `crew-waiting`, the loop gate (its id in the prefab) it is of, if any. */
  gate?: string;
}

/** What `orchestrator.wait`'s `since` takes: a crew event's cursor (`<run>.<n>`), `now` or `all`. */
export function isCrewSince(value: string): boolean {
  return value === 'now' || value === 'all' || CREW_CURSOR.test(value);
}

/** A crew event's cursor: the daemon's run and the event's number in it. */
export const CREW_CURSOR = /^([0-9a-z]+)\.(\d+)$/;

/** Most crew events the daemon keeps, in memory: a `since` older than these gets what is left, with `missed` set. */
export const MAX_CREW_EVENTS = 1000;

/** What `orchestrator.wait` saw: the agents as they are, and whether it gave up before they were all (or any) there. */
export interface OrchestratorWaitResult {
  agents: Agent[];
  timedOut: boolean;
  /**
   * With `since`, the crew events after it of the agents waited on, oldest first, at most 100: the wait answers as soon
   * as there is one. Empty without.
   */
  events: CrewEvent[];
  /** Where it read up to: wait again with it as `since` to hear only what came next. */
  cursor: string;
  /**
   * Whether events after `since` were lost before this wait read them: the daemon keeps only the latest, and a `since`
   * from before it restarted gets every event of its new run, but none of what came between.
   */
  missed: boolean;
}

/** What `orchestrator.read` read: the agent's final message, or a file of its worktree. */
export interface OrchestratorReadResult {
  text: string;
  /** The file, relative to its worktree; null for its final message. */
  path: string | null;
}

/** Longest name a user can give an agent tile, a shell tile or a shell pane. */
export const MAX_NAME_LENGTH = 60;

/** Whether the opt-in global hooks that report external sessions are installed, per harness. */
export interface ExternalHooksStatus {
  /** Installed for every harness. */
  enabled: boolean;
  harnesses: Record<Harness, { installed: boolean; path: string }>;
}

/** The CLIs onboarding checks: the two harnesses, and the GitHub CLI. */
export const SETUP_TOOLS = ['claude', 'codex', 'gh'] as const;
export type SetupTool = (typeof SETUP_TOOLS)[number];

/**
 * What `setup.check` found of a CLI: whether it is on the daemon's PATH, and if so where, its version and whether it
 * is signed in (each left out when the CLI didn't say). `problem` says why it couldn't be asked: it hung, or could not
 * be run.
 */
export type ToolCheck =
  | { tool: SetupTool; found: false }
  | { tool: SetupTool; found: true; path: string; version?: string; signedIn?: boolean; problem?: string };

/**
 * A shell tile: plain shell sessions in a zone or loose on the board, split into panes tmux-style. Each pane is a
 * session of its own, so the layout and the panes outlive the app; they end with the daemon (their panes stay in the
 * layout, ended, until closed).
 */
export interface Shell {
  id: string;
  /** The board it is on: a tab's is its holder's. */
  boardId: string;
  /** Null for a shell loose on the board. */
  zoneId: string | null;
  /** Where its tile is; null until it has a place, when the board slots it in. */
  position: TilePosition | null;
  /** Shown on its tile. */
  name: string;
  /**
   * Where its panes start: the folder of the zone it was made in, or the home directory for one made loose or in an
   * unbound zone. Moving the tile never changes it.
   */
  cwd: string;
  layout: PaneLayout;
  /**
   * The folder each pane's shell is in, by session id: where it was last seen after its output went quiet, so it follows
   * `cd` (the tile's folder chip); where it started until then.
   */
  paneFolders: Record<string, string>;
  /** The panes whose process has ended. */
  endedPanes: string[];
  /** The ended panes whose shell ended because the daemon went away (see `SessionInfo.stoppedByRestart`): resumable. */
  stoppedPanes: string[];
  /** How each ended pane's shell exited, by session id: its exit code, or null for one ended by a signal. */
  exitCodes: Record<string, number | null>;
  /** The live panes whose shell is running a command, not sitting at its prompt, as last seen when its output went quiet. */
  busyPanes: string[];
  /** The TCP ports each busy pane's command listens on (a dev server's), by session id: only panes with some. */
  panePorts: Record<string, number[]>;
  /**
   * The live panes whose last command failed, with its exit status, by session id: as the shell's integration reports
   * at its prompt (bash and zsh). Cleared by the next command that succeeds.
   */
  failedCommands: Record<string, number>;
  /**
   * The session window it is a tab of: an agent's, by its session id, or a shell tile's, by its id; null for a
   * shell tile on the board, whose own layout is its window's first tab. An owned shell has no zone or place of its own.
   * The agent's own tab is one too, its first pane the agent's own session, which no shell call ends.
   */
  owner: ShellOwner | null;
  /**
   * Where a tab sits among its owner's tabs, after those with a lower one: null for one made before tabs could
   * move, which sorts first, in the order it was made. A shell tile on the board keeps whatever it had as a tab.
   */
  tabOrder: number | null;
  createdAt: string;
}

/**
 * Where a shell moves to: one of an agent's or a shell tile's tabs, or a shell tile on the board, at
 * `tile` (relative to its zone, as `shell.move` takes it).
 */
export type ShellPlace = { owner: ShellOwner } | { tile: TileMove };

/** Whose session window a shell that is a tab belongs to: an agent's or a shell tile's. */
export interface ShellOwner {
  kind: 'agent' | 'shell';
  /** The agent's session id, or the shell tile's id. */
  id: string;
}

/**
 * Whose session window a layout is: an agent's or a shell tile's, or a tab window's (`tabs`, slice 4), an
 * OS window that is no session's, holding pull request, web and session tabs dragged out of windows on their own. A
 * tab window never owns a shell.
 */
export type WindowOwner = ShellOwner | { kind: 'tabs'; id: string };

/** Whether the shell is one of the owner's tabs (for an agent, its own tab or a shell tab; for a shell tile, a tab after its first). */
export const isOwnedBy = (shell: Pick<Shell, 'owner'>, owner: ShellOwner): boolean => shell.owner?.kind === owner.kind && shell.owner.id === owner.id;

/** Whether the shell is its agent's own tab: the one of its tabs whose panes hold the agent's own session. */
export const isOwnTab = (shell: Pick<Shell, 'owner' | 'layout'>): boolean => shell.owner != null && paneIds(shell.layout).includes(shell.owner.id);

/** The tabs in the order their owner's window shows them: by `tabOrder`, those with none first, as listed. */
export const inTabOrder = <T extends Pick<Shell, 'tabOrder'>>(tabs: readonly T[]): T[] =>
  [...tabs].sort((a, b) => (a.tabOrder ?? -Infinity) - (b.tabOrder ?? -Infinity) || 0);

/** A worktree's package scripts, and the package manager that runs them. */
export interface PackageScripts {
  runner: 'npm' | 'pnpm' | 'yarn' | 'bun';
  /** The scripts' names, as `package.json` lists them. */
  scripts: string[];
}

/**
 * Where a new agent's worktree is cut from when it is not its zone's repo: a git repo, or a folder in one, which the
 * agent then starts in; or a new scratch repo the daemon makes for it (`<scratch dir>/<agent name>`).
 */
export type AgentRepo = { path: string } | { scratch: true };

/**
 * The roles an agent can be started in: what its work is in a flow. Each starts with its zone's template for the
 * role (`RoleTemplate`), filled in; a reviewer, and a follow-up reviewer, work on a detached checkout of the branch they
 * review.
 */
export const AGENT_ROLES = ['implementer', 'reviewer', 'follow-up-reviewer', 'custom'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** The longest name a custom role takes: a word or two, as its tile's badge shows it. */
export const MAX_ROLE_NAME_LENGTH = 24;

// Control, format (bidi, zero-width), private-use and unassigned characters, and the line and paragraph separators:
// anything that could hide or reorder what a badge shows.
const CONTROL_CHARACTERS = /[\p{C}\u2028\u2029]/u;

/**
 * A role as typed (`agent-board new --role`, `new_agent`, New agent's role chip): a built-in role by its name, in any
 * case, else a custom role with that name (`designer`, `release prep`), trimmed with its spaces kept single. One field,
 * not a role and a name beside it, so the two can never disagree. Names match in ASCII case only (`Designer` is
 * `designer`; `Élan` is not `élan`), as the database's NOCASE does.
 */
export function parseRole(text: string): { role: AgentRole; name: string | null } | { error: string } {
  if (CONTROL_CHARACTERS.test(text)) return { error: 'a role name has no control characters' };
  const name = text.trim().replace(/ +/g, ' ');
  if (name === '') return { error: 'a role needs a name' };
  const builtIn = AGENT_ROLES.find((role) => role === name.toLowerCase());
  if (builtIn !== undefined) return { role: builtIn, name: null };
  if (name.length > MAX_ROLE_NAME_LENGTH) return { error: `a role name is at most ${MAX_ROLE_NAME_LENGTH} characters` };
  return { role: 'custom', name };
}

/**
 * The named role New agent offers for a zone's orchestrator: a custom role like any other (a zone or the app may keep a
 * template of its own for it), with a template of the app's own when neither does. Matched in ASCII case, as role names are.
 */
export const ORCHESTRATOR_ROLE = 'orchestrator';

/** Whether the user started `agent` by hand: no agent started it, and it never lost the orchestrator that did. */
export function startedByHand(agent: Pick<Agent, 'spawnedBy' | 'orphanedFrom'>): boolean {
  return agent.spawnedBy === null && agent.orphanedFrom === null;
}

/** Whether `role` (as typed, or an agent's custom role name) is the orchestrator role. */
export function isOrchestratorRole(role: string | null): boolean {
  if (role === null) return false;
  const read = parseRole(role);
  return !('error' in read) && read.name !== null && read.name.toLowerCase() === ORCHESTRATOR_ROLE;
}

/** An agent's role as the board names it: a custom role's own name, else the role; null for none. */
export function roleLabel(agent: Pick<Agent, 'role' | 'roleName'>): string | null {
  return agent.roleName ?? agent.role;
}

/** The variables a role template's editor offers to insert, in its order. */
export const TEMPLATE_VARIABLES = ['issue', 'branch', 'worktree', 'prev_review'] as const;

/** The longest role template a zone keeps. */
export const MAX_ROLE_TEMPLATE_LENGTH = 50_000;

/**
 * One of the app's default roles: a custom role's name and the template an agent in it starts with, in any
 * zone that has saved none of its own for the name. Kept by the daemon; a session reads and edits the list with
 * `agent-board roles`.
 */
export interface DefaultRole {
  name: string;
  body: string;
  editedAt: string;
}

/**
 * What a model name may be (`opus`, `claude-opus-5-5[1m]`, `gpt-5-codex`): never an option of the harness's own, nor
 * whitespace, since it is passed as an argument.
 */
export const MODEL_NAME = /^[\w.:@/[\]][\w.:@/[\]-]*$/;

/** How many rounds a crew prefab runs before it stops for the user, by default; from 1 to `MAX_REVIEW_CAP`. */
export const DEFAULT_PREFAB_ROUND_LIMIT = 3;

/** The most members a crew prefab has, and the most subagents one member fans out to. */
export const MAX_PREFAB_MEMBERS = 8;
export const MAX_PREFAB_SUBAGENTS = 5;

/**
 * When a crew prefab's member starts: on the crew's prompt (`prompt`, the builder or the lead), at the builder's first
 * hand-off (`handoff`, its reviewers, on detached checkouts of its branch), or when the lead starts it (`lead`, one of
 * the lead's crew, which the lead runs with its own `new`, `send` and `wait`).
 */
export const PREFAB_STARTS = ['prompt', 'handoff', 'lead'] as const;
export type PrefabStart = (typeof PREFAB_STARTS)[number];

/** Which model a member's subagent runs: its member's, or one of Claude's by name. */
export const PREFAB_SUBAGENT_MODELS = ['member', 'haiku', 'sonnet', 'opus'] as const;
export type PrefabSubagentModel = (typeof PREFAB_SUBAGENT_MODELS)[number];

/** When a subagent runs: every round, the first round only, or only when the diff touches one of `paths`. */
export type PrefabSubagentRuns = 'every-round' | 'first-round' | { paths: string[] };

/**
 * One check a crew prefab's member fans out to, inside its own session through its harness's subagent tool: no tile,
 * worktree, branch or round of its own. The member folds what it found into its one review, tagged with `name`.
 */
export interface PrefabSubagent {
  name: string;
  /** What it checks, in a line. */
  checks: string;
  model: PrefabSubagentModel;
  /** What it may do to the files: read them (the default), or change them too. */
  access: 'read' | 'write';
  runs: PrefabSubagentRuns;
}

/** One member of a crew prefab: the agent it starts, as `new` would start it, and when. */
export interface PrefabMember {
  /** Its key in the prefab (`impl`, `code-review`): lowercase letters, digits and dashes. */
  id: string;
  /** Its role as `parseRole` reads it (`implementer`, `reviewer`, or a named role such as `designer`); null for none. */
  role: string | null;
  /** Its tile's name; made from the prompt without. */
  name: string | null;
  harness: Harness;
  /** Its model, or null for its harness's default. */
  model: string | null;
  /** Its reasoning effort, or null for its harness's own. */
  effort: Effort | null;
  /**
   * The template it starts with in place of its role's, filled in as a role template is. A named role's only (a
   * built-in role's template is each zone's), checked as an orchestrator's prompt is.
   */
  template: string | null;
  /**
   * When it starts, as the board runs a crew today: derived from the prefab's lines when it is read (a line from the
   * prompt, a lead line, or else at the builder's hand-off). Changing it makes the prefab's lines stale, and its file
   * is then written from these (`prefabFile`).
   */
  starts: PrefabStart;
  subagents: PrefabSubagent[];
  /** Its member brief: what kind of agent it is, free text it starts with before the task. Absent for none. */
  brief?: string;
  /** How it takes the work its lines bring: all of a round's at once (the default), or each as it comes. */
  join?: PrefabJoin;
  /** Minutes a wait-for-all member waits before it goes on without what is missing, 5 to 480. Absent for none. */
  timeout?: number;
  /** A fresh agent each round (`true`), or the same one. Absent for its role's default: fresh for a reviewer. */
  fresh?: boolean;
  /** Which branch it works on. Absent for its role's default (`defaultWorks`): its own for a maker, else the crew's. */
  works?: PrefabWorks;
  /** Its own paths in a shared crew worktree, normalised (`prefab-paths.ts`). Absent unless it shares one. */
  writes?: string[];
}

/** How a member takes its inputs: wait for all of a round's, or each as it comes. */
export const PREFAB_JOINS = ['all', 'each'] as const;
export type PrefabJoin = (typeof PREFAB_JOINS)[number];

/** Which branch a member works on: one of its own, or the crew branch. Only a maker may have its own. */
export const PREFAB_WORKS = ['own', 'crew'] as const;
export type PrefabWorks = (typeof PREFAB_WORKS)[number];

/** The roles that make: each may work on a branch of its own. Every other role is a non-maker. */
export const MAKER_ROLES: readonly string[] = ['implementer', 'spike'];

/** Whether `role` is a maker's (an implementer or a spike), in any case. */
export const isMakerRole = (role: string | null): boolean => role !== null && MAKER_ROLES.includes(role.toLowerCase());

/** The branch a member of `role` works on when its prefab doesn't say. */
export const defaultWorks = (role: string | null): PrefabWorks => (isMakerRole(role) ? 'own' : 'crew');

/** Whether a member of `role` is a fresh agent each round when its prefab doesn't say: a reviewer is. */
export const defaultFresh = (role: string | null): boolean => REVIEWER_ROLES.includes(role as never);

/** A new loop gate's limit, what it does there, and its timeout in minutes. */
export const DEFAULT_GATE_CAP = 5;
export const DEFAULT_GATE_AT_CAP = 'ask';
export const DEFAULT_GATE_TIMEOUT = 30;
/** A timeout's bounds, in minutes: 5 minutes to 8 hours. */
export const MIN_PREFAB_TIMEOUT = 5;
export const MAX_PREFAB_TIMEOUT = 480;
/** The most rounds a loop gate of a set number of rounds goes. */
export const MAX_GATE_ROUNDS = 20;

/** The kinds of prefab input: Your prompt, Your OK, a queue, a ticket, a clock, and an end. */
export const PREFAB_INPUT_KINDS = ['prompt', 'user', 'queue', 'ticket', 'clock', 'end'] as const;
export type PrefabInputKind = (typeof PREFAB_INPUT_KINDS)[number];

/**
 * A prefab input: what in a prefab's graph is neither a member nor a loop gate. Work comes from `prompt`, `queue`,
 * `ticket` and `clock`; it waits at `user` (Your OK) for the user's Go on; it stops at an `end`, ready to merge or done.
 */
export type PrefabInput =
  | { id: string; kind: 'prompt' | 'user' | 'queue' | 'ticket' }
  | { id: string; kind: 'clock'; schedule: string; line: string }
  | { id: string; kind: 'end'; as: 'ready' | 'done' };

/**
 * A loop gate: after the members that decide, it sends work back along its one `again` line to the loop's head, or on
 * along its `done` lines. Until its deciders say done (`done`), at most `cap` rounds (null for no limit), then it asks
 * (`ask`) or goes on (`on`); or a set number of rounds (`rounds`). `timeout` minutes, or null, before a missing word
 * counts as again.
 */
export type PrefabGate =
  | { id: string; rule: 'done'; cap: number | null; atCap: 'ask' | 'on'; timeout: number | null }
  | { id: string; rule: 'rounds'; rounds: number; timeout: number | null };

/**
 * A prefab line: how work goes from one member, input or loop gate to another. A line out of a loop gate is its `again`
 * or `done` way; `carries` says what a member's line takes (its hand-off, or a decider's review); a `lead` line is the
 * lead starting a member, drawn but not routed. Lines are the prefab's routing, never board edges.
 */
export interface PrefabLine {
  from: string;
  to: string;
  carries?: 'handoff' | 'review';
  way?: 'again' | 'done';
  lead?: true;
}


/**
 * A crew prefab: a saved crew shape, its members, how work passes between them (each member's `starts`), and when the
 * crew stops. It never holds a prompt, issue, repo, branch, approval, edge, key or token. One library for the whole
 * app: the built-ins, and those saved or imported, each by its name in any case.
 */
export interface CrewPrefab {
  name: string;
  /** Its icon's name (`crew`, `review`, `lead`). */
  icon: string;
  /** What it is for, in a line. */
  purpose: string;
  /**
   * Review rounds before the crew stops and asks the user, as the board runs a crew today: derived from its first loop
   * gate when it is read (`DEFAULT_PREFAB_ROUND_LIMIT` with none, `MAX_REVIEW_CAP` for one with no limit).
   */
  roundLimit: number;
  /**
   * How a crew from it is drawn at first: one card, or a tile for each member. Or `huddle`: its first member starts as a
   * huddle's chat (`Agent.huddleChat`), and the rest, and whoever that chat starts, are its helpers.
   */
  onBoard: 'card' | 'tiles' | 'huddle';
  /**
   * For a `huddle` prefab, the kind of chat a huddle from it starts with (`Agent.chatKind`), which the New huddle sheet
   * starts on: `DEFAULT_HUDDLE_CHAT_KIND` without. As the implementer, the chat takes its first builder's place (the
   * first member the lead starts in the implementer role); as the lead, it starts that builder on its own branch.
   */
  huddleChat?: HuddleChatKind;
  members: PrefabMember[];
  /**
   * Its graph: its inputs, loop gates and the lines between them and its members, as its file (version 2) holds them.
   * Absent on a prefab built from its members' `starts`, whose file is then written from those.
   */
  inputs?: PrefabInput[];
  gates?: PrefabGate[];
  lines?: PrefabLine[];
}

/** The key of the prompt's place among a prefab's places: never an agent's id, which starts with a letter or digit. */
export const PROMPT_PLACE = '@prompt';

/**
 * Where each agent of a prefab sits on its board, by its id, and the prompt by `PROMPT_PLACE`: the library's, kept beside
 * the prefab's file and never in it, so an older app reads the file as before. One with none is laid out from its lines.
 */
export type PrefabPlaces = Record<string, { x: number; y: number }>;

/** A prefab in the library: the prefab, whether it is one of the app's own, and when it was last saved (null for a built-in). */
export interface LibraryPrefab extends CrewPrefab {
  builtIn: boolean;
  editedAt: string | null;
  /** Where its agents sit on its board, if it was saved from there. */
  places?: PrefabPlaces;
}

/** The most a `.crew.json` file may be, in bytes: one imported, or a draft's. */
export const MAX_PREFAB_FILE_BYTES = 1_000_000;
/** At most this many prefab drafts wait for the user at once: an agent can't fill the database with them. */
export const MAX_PREFAB_DRAFTS = 50;
/** At most this many assumptions a draft carries, each in a line of at most `MAX_ASSUMPTION_LENGTH`. */
export const MAX_DRAFT_ASSUMPTIONS = 20;
export const MAX_ASSUMPTION_LENGTH = 300;
/** The longest description of a crew the user may give a drafter. */
export const MAX_CREW_DESCRIPTION_LENGTH = 4000;

/** One thing a drafter assumed that the user didn't say, in a line, and the id of what in the prefab or flow it is about (a member, input or loop gate; a step or source), if one. */
export interface Assumption {
  text: string;
  about: string | null;
}

/**
 * A crew prefab an agent drafted (`board.draftPrefab`), waiting for the user to open, save or delete it: kept until
 * then, with no expiry, and never in the library until the user saves it.
 */
export interface PrefabDraft {
  id: string;
  prefab: CrewPrefab;
  assumptions: Assumption[];
  /** Who drafted it: its tile and its name then. */
  drafter: { tileId: string; name: string };
  /** Whether opening it closes its drafter: an agent started only to draft (`prefabDraft.describe`). */
  closesDrafter: boolean;
  createdAt: string;
}

/** The scheme and place of a link that opens a prefab draft in the app: `agent-board://draft/<uuid>`. */
const PREFAB_DRAFT_LINK = 'agent-board://draft/';

/** The link that opens the draft `id` (`draft:<uuid>`) on its prefab's board, for a drafter to give the user. */
export const prefabDraftLink = (id: string): string => `${PREFAB_DRAFT_LINK}${id.replace(/^draft:/, '')}`;

/** The draft id a link opens, if `url` is one `prefabDraftLink` made (any case of the scheme), else undefined. */
export function prefabDraftOfLink(url: string): string | undefined {
  const uuid = /^agent-board:\/\/draft\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(url.trim())?.[1];
  return uuid === undefined ? undefined : `draft:${uuid.toLowerCase()}`;
}

/** What starting a prefab did: the agents it started, and the members that start later, with when. */
export interface PrefabStarted {
  prefab: string;
  started: (OrchestratorSpawned & { member: string })[];
  /**
   * The members that start later, each with the command that starts it as the prefab says: the crew starts those at
   * the hand-off itself, and a lead starts its own.
   */
  later: { member: string; starts: Exclude<PrefabStart, 'prompt'>; command: string }[];
  /** The running crew's id (`Crew.id`), when it has reviewers to start at the hand-off; else null. */
  crew: string | null;
}

/**
 * Why a running crew stopped: every reviewer of its round approved with no blocker open (`ready-to-merge`), its round
 * limit was reached with changes still asked for (`round-limit`), the user or an orchestrator stopped it (`stopped`),
 * its builder's pull request was merged, so its agents were closed (`merged`), its builder is gone (`builder-gone`), or
 * its work reached a Done end, so its agents were closed (`done`). A limit is any loop gate's that asks at its cap.
 */
export const CREW_STOPS = ['ready-to-merge', 'round-limit', 'stopped', 'merged', 'builder-gone', 'done'] as const;
export type CrewStop = (typeof CREW_STOPS)[number];

/** A reviewer a running crew started, in the round it reviews. */
export interface CrewReviewer {
  member: string;
  sessionId: string;
  /** Its name as it is, or as last known once it is gone. */
  name: string;
  round: number;
  /** Its review's verdict once it left one, else null: a review that says neither asks for changes. */
  verdict: 'approve' | 'changes-requested' | null;
  /** The blockers its review left open, once it left one. */
  blockers: number | null;
}

/**
 * A crew started from a prefab with members after its first, or a Your OK. The board runs its graph: each member's
 * hand-off goes along its lines, to the members after it (a wait-for-all member taking them as one), a loop gate whose
 * deciders' words send it back or on, a Your OK that waits for the user, or an end. For the built-ins: at each hand-off
 * it starts that round's reviewers on the builder's branch, and once each has left a review it stops at ready to merge,
 * or hands the reviews back to the builder for the next round, up to its round limit. It passes on only what its agents
 * wrote, and approves, merges and draws nothing.
 */
export interface Crew {
  /** Its id, which `crew:<id>` names. */
  id: string;
  prefab: string;
  zoneId: string | null;
  /** The orchestrator that started it, whose crew its reviewers join; null for the user. */
  startedBy: string | null;
  /** Its builder's session: its first member's, on the line from Your prompt. */
  builder: string;
  /** Its first loop gate's round; 1 with none. */
  round: number;
  /** Its first loop gate's limit: 0 for a gate with no limit, or none. */
  roundLimit: number;
  /** Whose turn it is: the builder's, the round's reviewers', or no one's once it stopped. */
  phase: 'building' | 'reviewing' | 'stopped';
  /** One of its agents needs the user (a permission prompt, a question, a plan or a flag): the loop waits for them. */
  needsYou: boolean;
  stopped: CrewStop | null;
  startedAt: string;
  stoppedAt: string | null;
  reviewers: CrewReviewer[];
  /** Its loop gates, in its prefab's order: absent from a daemon before the board ran graphs. */
  gates?: CrewGate[];
  /** What it waits for now: a wait-for-all member's inputs, a loop gate's deciders, or the user at Your OK. */
  waiting?: CrewWait[];
  /** Changes in its crew worktree outside the paths of the member that made them, while open. */
  clashes?: CrewClash[];
  /** What feeds it from outside, for a crew with a clock or a queue: absent for one that ends at its end. */
  feeds?: CrewFeeds;
  /** The last record of its crew worktree's uncommitted work, which Restore puts back; absent for none. */
  record?: CrewRecord;
}

/**
 * A change in a shared crew worktree outside its maker's paths: `by` changed `path`, which is `owner`'s (null: in
 * nobody's paths). It stays open until the owner hands off after it, or, in nobody's paths, until it is gone.
 */
export interface CrewClash {
  path: string;
  /** The member that made it, null when the board can't tell. */
  by: string | null;
  owner: string | null;
  at: string;
}

/**
 * A recurring crew's runs: a crew whose prefab has a clock or a queue isn't stopped at its end, which ends a run.
 * `runs` counts the runs ended; `doneAt` is when the last one ended, null while the first goes on or a run is under way;
 * `nextRun` is its clock's next tick, null with no clock; `heldAt` the weekly usage percent it is held at, null when it
 * isn't held; `queue` the queue item it takes jobs from, null with none; `queueHarness` the harness of the member those
 * jobs go to, absent with no queue and from an older daemon.
 */
export interface CrewFeeds {
  runs: number;
  doneAt: string | null;
  nextRun: string | null;
  heldAt: number | null;
  queue: string | null;
  queueHarness?: Harness;
}

/** A record of a crew worktree's uncommitted work: when, at what, and the files it held. */
export interface CrewRecord {
  at: string;
  /** What it was taken before: a member's turn, or its hand-off. */
  why: string;
  files: number;
}

/** A running crew's loop gate: its round and limit (null for none), and since when its round is under way. */
export interface CrewGate {
  /** Its id in the prefab. */
  id: string;
  round: number;
  limit: number | null;
  /** When the round's work first reached a decider; null between rounds. */
  openedAt: string | null;
}

/**
 * A wait in a running crew: at a wait-for-all `member` for the rest of its inputs, at a loop `gate` for its deciders'
 * words, at a Your OK (`user`) for the user's Go on or Send back, or a `merge` into the crew worktree, at the member
 * it is for, for the members mid-turn there. `at` is its id in the prefab; `missing` names what hasn't come (the user,
 * at Your OK); `until` is when it goes on without them, or null for no timeout.
 */
export interface CrewWait {
  kind: 'member' | 'gate' | 'user' | 'merge';
  at: string;
  since: string;
  missing: string[];
  until: string | null;
}

/** The most member rows a crew card grows for: a larger crew's rows scroll. */
const MAX_CREW_CARD_ROWS = 8;
/**
 * A new crew card's size, for a crew of so many members: its title, its rounds, a row for each member, then its last
 * hand-off and its foot, or where it stopped with what the user can do there.
 */
export const crewCardSize = (members: number) => ({ width: 300, height: 176 + 22 * Math.min(Math.max(members, 1), MAX_CREW_CARD_ROWS) });
/** A crew card's size for a builder and two reviewers, where no crew says how many it has. */
export const CREW_CARD_SIZE = crewCardSize(3);
/** The most characters of its prompt a crew card's title keeps. */
export const MAX_CREW_CARD_TITLE = 160;

/** A member of its prefab as a crew card lists it: a row, whether or not its agent has started yet. */
export interface CrewCardMember {
  /** Its key in the prefab, which a `CrewReviewer.member` names. */
  id: string;
  /** Its name in the prefab, else its key. */
  name: string;
  role: string | null;
  harness: Harness;
  model: string | null;
  /** `prompt` for the crew's builder, `handoff` for a reviewer of each round. */
  starts: PrefabStart;
}

/**
 * A crew card's `data` (a `crew` item): one running crew on the board, as its loop has it. The board writes it, from the
 * crew's own record, and writes it again whatever a client sends: only `tiles` is the user's.
 */
export interface CrewCardData {
  /** The crew it shows (`Crew.id`): one card a crew. */
  crewId: string;
  /** What the crew was asked, in a line: its prompt's first, else its prefab's name. */
  title: string;
  /** Its prefab's icon. */
  icon: string;
  /** Whether its members are drawn as tiles beside it, rather than within it: the prefab's `onBoard` until the user says. */
  tiles: boolean;
  members: CrewCardMember[];
  crew: Crew;
  /** When the crew's turn last passed: to its reviewers at a hand-off, or back to its builder with their reviews. */
  phaseAt: string;
  /** Its round's reviewers failed to start: `crew round` tries again. */
  startFailed: boolean;
  /** Why they failed to start, as the daemon said it; null while they haven't, and where no reason was kept. */
  startError: string | null;
}

/** The roles that review a branch: they start on a detached checkout of it, with no branch of their own. */
export const REVIEWER_ROLES: readonly AgentRole[] = ['reviewer', 'follow-up-reviewer'];

/**
 * A zone's prompt template for a role: what an agent started in the role, in the zone or loose in its repo, begins with.
 * Its `{{issue}}`, `{{branch}}`, `{{worktree}}` and `{{prev_review}}` (and the worker prompts' `{{round}}`,
 * `{{impl_worktree}}` and `{{prev_sha}}`) are filled in as plain text when the agent starts.
 */
export interface RoleTemplate {
  /** A built-in role, or a custom role's name. */
  role: string;
  body: string;
  /** The repo's worker prompt it is seeded from (`review-prompt.md`), or null for the app's own. */
  seed: string | null;
  /** Whether its body is the app's default role of its name (`DefaultRole`), the zone having saved none. */
  appDefault: boolean;
  /** When the user last saved it for the zone; null while it is its seed. */
  editedAt: string | null;
}

/**
 * Starts an agent in a new worktree, on a new branch, with `prompt` as its first task. Its repo is `repo` if given,
 * else its zone's (a bound zone's repo, or a group's default repo). In a group with neither it has no repo: it runs in
 * the group's own folder (`Zone.groupFolder`), with no worktree or branch.
 */
export type SpawnAgentParams = TerminalSize & {
  /** The zone its tile starts in, or null for loose on the board (which needs `repo` and `position`). */
  zoneId: string | null;
  /**
   * The board it goes on: its zone's, else the starting agent's, else the board in view without. Loose and given no
   * `repo`, it starts in the board's default repo.
   */
  boardId?: string;
  /** The repo to cut its worktree from, instead of its zone's. */
  repo?: AgentRepo;
  /** The branch to cut it from: the repo's HEAD without. For a reviewer, the branch it reviews. */
  baseBranch?: string;
  /** Its new branch's name, which the repo must not have yet: made from its name (or issue) without. */
  branch?: string;
  /** `claude` by default. */
  harness?: Harness;
  /** The harness's model (`--model` for Claude, `-m` for Codex): its own default without. A name, never an option. */
  model?: string;
  /**
   * Its reasoning effort (`--effort` for Claude, `model_reasoning_effort` for Codex), one its model takes. Without,
   * the Settings default for its role, else for every new agent, else the harness's own.
   */
  effort?: Effort;
  /**
   * Its role, none without: a built-in role, or any other name for a custom role of that name (`designer`), as
   * `parseRole` reads it. It starts with its zone's template for the role, filled in, before the issue and `prompt`.
   * A reviewer or follow-up reviewer starts on a detached checkout of `baseBranch` (the repo's checked-out branch
   * without), the branch it reviews, and takes no `branch` of its own.
   */
  role?: string;
  /**
   * Where it works: `worktree` (the default) in a worktree and branch of its own, or `main` in the repo's own checkout,
   * on the branch checked out there, with no worktree made (deleting it leaves the checkout as it is). Only the user's
   * own spawn takes `main`; an orchestrator's agents each get a worktree. A reviewer, `branch` and `baseBranch` don't go with it.
   */
  checkout?: 'main' | 'worktree';
  /** Start it without its role's template: its first message is the issue and `prompt` alone. */
  noTemplate?: boolean;
  /**
   * The template it starts with in place of its role's: a crew prefab member's own, for a named role only, filled in
   * and checked as a named role's template is.
   */
  template?: string;
  /** Its first message. Empty or missing starts it at its prompt, named `new-agent-N`; no message is sent. */
  prompt?: string;
  /** What it is for (`Agent.purpose`): one line, cut to `MAX_PURPOSE_LENGTH`. None without. */
  purpose?: string;
  /** Start a Codex agent even though its worktree has Codex config of its own (see `AGENT_ERROR.projectCodexConfig`). */
  allowProjectCodexConfig?: boolean;
  /** Its own env vars and Claude settings (`LaunchSettings`), kept for every later start. None without. */
  launchSettings?: LaunchSettings;
  /** Shown on its tile; made from the prompt when missing. */
  name?: string;
  /**
   * An issue to start from: the agent is linked to it, its branch is named from it (`acme-12-short-title`), and the
   * issue comes first in its prompt, before `prompt`. Read from `issueZoneId`'s tracker, else its own zone's, else the
   * tracker of the zone that names the issue's team, else the tracker its key names, its starter's zone, or a zone of
   * its repo. Only a tracker that can hold an id of its shape is tried: a team key is never read from GitHub.
   */
  issueId?: string;
  /**
   * The zone whose tracker `issueId` is in, when it isn't the agent's own zone: for an agent started from an issue card
   * loose on the board, or one picked a repo for. Without, the tracker that would have it (`issueId`).
   */
  issueZoneId?: string;
  /**
   * When no linked tracker can read `issueId` (none on the board would have it, or its tracker isn't connected), start
   * the agent anyway with the issue as typed in its prompt, for it to look up with its own tools. It is linked to no
   * issue then. Without, such a start fails.
   */
  issueAsTyped?: boolean;
  /** Start it as a huddle's chat (`Agent.huddleChat`): the agents it starts are its huddle's helpers. Not with `huddle`. */
  huddleChat?: boolean;
  /** With `huddleChat`, which kind of chat it is (`Agent.chatKind`): `DEFAULT_HUDDLE_CHAT_KIND` without. */
  chatKind?: HuddleChatKind;
  /**
   * The huddle it is a helper of (`Agent.huddle`), by its chat's session id. Without, its starter's huddle: the chat's own,
   * for an agent a huddle's chat starts, else that of the helper that starts it, else none.
   */
  huddle?: string;
  /** A plain tile, in no huddle, whoever starts it: not with `huddleChat` or `huddle`. */
  solo?: boolean;
  /**
   * A reviewer's: the agent whose branch `baseBranch` is, by session id. A reviewer asked to be a huddle's chat
   * (`huddleChat`) whose base agent is in a huddle goes inside that huddle instead, as `agent-board new --role reviewer
   * --base agent:<ref>` puts it, its flags to whoever started it (`reportsToStarter`): the user, from the app.
   */
  baseAgent?: string;
  /**
   * With `huddle`, its flags, questions and plans go to its starter, not the huddle's chat (`Agent.reportsToStarter`): a
   * reviewer the huddle rule put in the huddle of the agent it reviews. The daemon's own: `agent.spawn` never reads it.
   */
  reportsToStarter?: boolean;
  /** Where its tile goes: in the zone (the board slots it in without), or on the board for a loose one. */
  position?: { x: number; y: number };
};

/**
 * Whether the daemon can use a tracker: it has a credential for it, or, for GitHub, gh is logged in.
 */
export interface TrackerStatus {
  provider: TrackerProvider;
  connected: boolean;
}

export interface SessionRef {
  sessionId: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

/** A new shell tile: in a zone, where its position may be left to the board, or loose on the board at `position`. */
export type CreateShellTileParams = (
  | { zoneId: string; position?: { x: number; y: number } }
  | { zoneId: null; position: { x: number; y: number } }
) & {
  /** The board a loose shell goes on; the board last opened without. One in a zone is on its zone's. */
  boardId?: string;
};

/** Where a new shell session starts: an absolute path, the home directory by default. */
export type CreateShellParams = TerminalSize & { cwd?: string };

/** Lines of scrollback a session keeps, and a reattaching client gets back. */
export const SCROLLBACK_LINES = 10_000;

/**
 * What the daemon's start brought back of the sessions the restart before it stopped (ADR-0002, "A restart brings
 * back what it stopped"): every one is resumed in its conversation, typed nothing.
 */
export interface AfterRestart {
  /** The names of the agents it resumed. */
  agents: string[];
  /** Of those, the ones cut off mid-turn (`Agent.cutOffMidTurn`), each waiting for the user's Continue. */
  cutOff: string[];
  /** How many shell panes it reopened. */
  panes: number;
  /** What it could not start again, and why: each waits on the board, stopped by restart, with its own Wake. */
  notResumed: { name: string; message: string }[];
}

// Intake flows (ADR-0029, ADR 0033): a flow board's flows sort what comes in from outside, item by item, before any agent
// starts.

/**
 * Where an intake flow's items come from. Each kind turns what comes in into an item (`IntakeItemInput`). The pull
 * request sources watch the board's agents' pull requests: `prChangesRequested` makes an item of each review that
 * requests changes on one the user opened, and `prNewPush` of each new push to one they reviewed; each item's
 * `fields.agent` names the agent. A `clock` makes one each time it fires, by its config: `cron`, `tz` (a zone's name, the
 * machine's without) and `title`.
 */
export const INTAKE_SOURCE_KINDS = ['webhook', 'github', 'linear', 'slack', 'incidentio', 'prChangesRequested', 'prNewPush', 'clock'] as const;
export type IntakeSourceKind = (typeof INTAKE_SOURCE_KINDS)[number];

/**
 * The kinds of decider: a rule on the item's fields, a function (code, no model), a quick agent asked one question, or
 * a router. A router reads its rows as a rule does, first matching row first, with an otherwise row for the rest; each
 * of its lines out goes to an outcome, the destination that row picks.
 */
export const INTAKE_DECIDER_KINDS = ['rule', 'function', 'quickAgent', 'router'] as const;
export type IntakeDeciderKind = (typeof INTAKE_DECIDER_KINDS)[number];

/** The ways a rule tests a field, in the order its sheet lists them. Every comparison ignores case. */
export const INTAKE_RULE_TESTS = ['is', 'isAnyOf', 'has', 'hasAnyOf', 'matches', 'endsWith', 'exists'] as const;
export type IntakeRuleTest = (typeof INTAKE_RULE_TESTS)[number];

/**
 * One test of one field: `field` is `title`, `body`, `from`, `link`, `text` (title and body), `source` (the kind of
 * source it came from) or a path into the item's fields (`labels`, `monitor.name`). `value` is one text or a list;
 * `matches` takes a pattern where `*` stands for any run of characters. `not` turns the answer round.
 */
export interface IntakeFieldTest {
  field: string;
  test: IntakeRuleTest;
  value?: string | string[];
  not?: boolean;
}

/** The Claude models a quick agent step may ask: the same few a flow drafter runs on. */
export const QUICK_AGENT_MODELS: readonly QuickAgentModel[] = [...FLOW_DRAFTER_MODELS];
export type QuickAgentModel = FlowDrafterModel;

/**
 * What a quick agent step asks with when its config doesn't say: the cheapest Claude model, at most 2 cents and a
 * minute an item, answering yes, no or unsure. Its config: `question` (needed), `answers`, `model` (one of
 * `QUICK_AGENT_MODELS`), `maxCost` in dollars and `timeoutSeconds`, within these caps.
 */
export const QUICK_AGENT_DEFAULTS = { answers: ['yes', 'no', 'unsure'], model: 'haiku', maxCost: 0.02, timeoutSeconds: 60 } as const;
export const QUICK_AGENT_CAPS = { maxCost: 1, minTimeoutSeconds: 1, timeoutSeconds: 60 } as const;

/**
 * How an item ends: a new huddle, a row on a queue, a message to an agent (`agent`: the one its step picked; `message`:
 * the one behind the item's pull request, or a new one in its huddle), a hold for the user's OK, or a drop.
 */
export const INTAKE_OUTCOME_KINDS = ['huddle', 'queue', 'agent', 'message', 'hold', 'drop'] as const;
export type IntakeOutcomeKind = (typeof INTAKE_OUTCOME_KINDS)[number];

/** Whom a message outcome messages (`config.to`): the agent that wrote the item's pull request, or the one that reviewed it. */
export const INTAKE_MESSAGE_TO = ['prAuthorAgent', 'prReviewerAgent'] as const;
export type IntakeMessageTo = (typeof INTAKE_MESSAGE_TO)[number];
/** What it does when that agent was removed (`config.ifGone`, `start` unless it says): starts one in its huddle, or holds the item. */
export const INTAKE_MESSAGE_IF_GONE = ['start', 'hold'] as const;

/** A source of a flow: where items come in, and the node each goes to first. Its config never holds a secret: one that looks like it does is refused (`secret-shapes.ts`). */
export interface IntakeSource {
  id: string;
  kind: IntakeSourceKind;
  name: string;
  /** The id of the node every item from it goes to first. */
  next: string;
  config: Record<string, unknown>;
}

/** A step that decides: it answers each item with one of its lines out, and why. */
export interface IntakeDeciderNode {
  id: string;
  kind: IntakeDeciderKind;
  name: string;
  /** What the node decides by, as its kind reads it. */
  config: Record<string, unknown>;
  /** Its lines out: each answer it may give, to the id of the node an item so answered goes to next. */
  next: Record<string, string>;
}

/** Where an item ends. It has no lines out. */
export interface IntakeOutcomeNode {
  id: string;
  kind: 'outcome';
  name: string;
  outcome: IntakeOutcomeKind;
  /**
   * What the outcome needs (the lane, the queue), as its kind reads it. A huddle or queue outcome's `zoneId` names the
   * zone it lands in, on any board, and `zoneName` what it was called, for when it is gone; an agent outcome's
   * `agentId` the session id of the agent it sends to, or `itemAgent: true` to send to the agent the item names
   * (`fields.agent.sessionId`; only a pull request source's items name one); a message outcome's `to` whom it messages (`INTAKE_MESSAGE_TO`) and
   * `ifGone` what it does when they are gone (`INTAKE_MESSAGE_IF_GONE`). Saving checks each is there.
   */
  config: Record<string, unknown>;
}

/** What frees a limit's slot: the agent finished its item (its pull request opened, or its queue job done; for an agent it messaged, the turn that took the message ended), its huddle closed, or its turn ended. */
export const INTAKE_LIMIT_FREES = ['finished', 'huddleClosed', 'turnEnded'] as const;
export type IntakeLimitFrees = (typeof INTAKE_LIMIT_FREES)[number];

/**
 * How many items a limit lets through: at most `atATime` holding a slot at once, `perHour` in any hour and `perDay` in
 * any 24 hours (at least one of the three). A slot frees once, as `freesWhen` says (by default `finished`).
 */
export interface IntakeLimitConfig {
  /** How many items hold a slot at once. */
  atATime?: number;
  /** How many items it lets through in any hour. */
  perHour?: number;
  /** How many items it lets through in any day. */
  perDay?: number;
  /** What frees an item's slot: the agent finished its item (the default), its huddle closed, or its turn ended. */
  freesWhen?: IntakeLimitFrees;
  /** How many minutes it may stay full, items waiting at it, before the flow board shows it stuck (`INTAKE_LIMIT_STUCK_MINUTES` unless it says). */
  stuckMinutes?: number;
  /** Read as every step's config is; a saved limit holds no other key. */
  [key: string]: unknown;
}

/** A step that lets only so many items through: one that finds it full waits there, its turn kept, until a slot frees. */
export interface IntakeLimitNode {
  id: string;
  kind: 'limit';
  name: string;
  config: IntakeLimitConfig;
  /** Its one line out: the id of the node an item goes to once let through. */
  next: string;
}

/** The crew prefab a huddle outcome starts: the one its step names, else the built-in huddle. */
export function intakeHuddlePrefab({ config }: Pick<IntakeOutcomeNode, 'config'>): string {
  const named = typeof config.prefab === 'string' ? config.prefab.trim() : '';
  return named === '' ? 'Huddle' : named;
}

export type IntakeNode = IntakeDeciderNode | IntakeLimitNode | IntakeOutcomeNode;

/** What the instruction check's hold says, tagged, as the user sees it at Your OK. */
export const INSTRUCTION_TAG = 'instruction-like text';

/** A flow's graph: sources, then nodes joined by their lines out, with no loop, ending at outcomes. */
export interface IntakeGraph {
  sources: IntakeSource[];
  nodes: IntakeNode[];
}

/** Where a node or source sits on its flow board, in board units. */
export interface IntakePlace {
  x: number;
  y: number;
}

/** An intake flow: a flow board's, at its latest version. */
export interface IntakeFlow {
  id: string;
  /** The flow board it is on. */
  boardId: string;
  name: string;
  /** Its colour, as `#rrggbb`, or null for the board's own. Kept outside its versions, as `places` is. */
  color: string | null;
  /** Where each of its sources and nodes sits, by id; one without a place is laid out by the app. Changing it saves no version. */
  places: Record<string, IntakePlace>;
  /** Counts up from 1 with each saved change; every version is kept (`intake.get` with `version`). */
  version: number;
  /** A paused flow keeps taking items in, up to `MAX_INTAKE_WAITING`, and moves none on. */
  paused: boolean;
  graph: IntakeGraph;
  createdAt: string;
  updatedAt: string;
  /** Who saved this version, and when. */
  savedBy: Who;
  savedAt: string;
  /** Set while the flow is a draft an agent made for the user: it runs nothing and takes no items until kept. */
  draft: IntakeDraft | null;
}

/**
 * A flow board's loose steps: sources and steps the user placed on it that are joined to nothing yet, so in no flow.
 * Each line out names no step (''). They never run or take items; joined to a step, one moves into that step's flow.
 */
export interface IntakeLoose {
  boardId: string;
  graph: IntakeGraph;
  /** Where each sits on the board, by id. */
  places: Record<string, IntakePlace>;
}

/** What makes a flow a draft (`board.draftIntake`): who drafted it from the user's words, and what it assumed. */
export interface IntakeDraft {
  assumptions: Assumption[];
  /** Who drafted it: its tile and its name then. */
  drafter: { tileId: string; name: string };
  /** Whether keeping or discarding it closes its drafter: an agent started only to draft it (`intake.describe`). */
  closesDrafter: boolean;
  createdAt: string;
}

/** A decider step of a dry run: what it answered and why, nothing written. */
export interface IntakeDryStep {
  nodeId: string;
  name: string;
  kind: IntakeDeciderKind;
  /** The answer, or null for a step that failed. */
  answer: string | null;
  reason: string;
  ms: number;
  /** What it cost in dollars, for a step that called a model (a test-fire's quick agent step runs for real). */
  cost: number | null;
}

/** Where a dry run ended: at an outcome step (not run), or held by the flow, saying why. */
export type IntakeDryEnd = { kind: 'outcome'; nodeId: string; name: string; outcome: IntakeOutcomeKind } | { kind: 'hold'; reason: string };

/** An item run through a flow without anything done (`intake.testFire`): its steps, and the outcome it would reach. */
export interface IntakeTestFire {
  flowId: string;
  version: number;
  item: { title: string; from: string; sourceId: string };
  steps: IntakeDryStep[];
  end: IntakeDryEnd;
}

/** An item a proposed change would end elsewhere: where it ends on the flow now, and where it would. */
export interface IntakeReplayChange {
  itemId: string;
  title: string;
  before: IntakeDryEnd;
  after: IntakeDryEnd;
}

/** Who wrote a script step's script as it is: the user, or Claude (an agent). */
export type IntakeScriptAuthor = 'you' | 'claude';

/**
 * What a script step answered for one of the flow's last items, with the change: an answer, or "not sure", and why.
 * `answer` is null when the daemon couldn't run the script on it: the step would fail, and hold the item.
 */
export interface IntakeScriptTry {
  itemId: string;
  title: string;
  answer: string | null;
  reason: string;
}

/**
 * A script step a change writes or rewrites: its script as a line diff (`"  "` both, `"- "` taken out, `"+ "` put in)
 * from the script as the user last kept it, and what the new script answers for the flow's last items.
 */
export interface IntakeScriptChange {
  nodeId: string;
  name: string;
  diff: string[];
  tried: IntakeScriptTry[];
  /** How many of those items the script was never run on, as the replay's script runs were used up. None when there are none. */
  untried?: number;
}

/** A change run on the flow's last items (at most `INTAKE_REPLAY_ITEMS`), now and changed: how many, and those that end elsewhere. */
export interface IntakeReplay {
  items: number;
  changed: IntakeReplayChange[];
  /**
   * How many items a replay could not tell about, left out of `changed`: a quick agent step had no answer from when
   * the item came in (or none to the question it asks now) on one of the runs, or the replay's script runs were used
   * up before one of its script steps. None when there are none.
   */
  unreplayed?: number;
  /** Set when the replay used up its script runs, so some script steps were not run on some of the items. */
  scriptsCutShort?: true;
  /** The script steps the change writes, each with its diff and its tries; none when it writes no script. */
  scripts?: IntakeScriptChange[];
  /**
   * Asked for one step (`intake.replay`'s `nodeId`): how many of the items each of its answers gets, as changed. Only
   * that is worked out then: `changed` is empty whatever the change does, and there are no `scripts`.
   */
  answers?: Record<string, number>;
}

/** A step's answer for one item (`intake.answers`): the item, and the step as its trail has it. */
export interface IntakeStepAnswer extends IntakeTrailStep {
  itemId: string;
  title: string;
}

/**
 * A change an agent proposed to a live flow (`board.draftIntake`, `board.setIntake`), made to `baseVersion`, with
 * its replay. Only the user applies it (`intake.apply`), as the flow's next version, or dismisses it.
 */
export interface IntakeProposal {
  id: string;
  flowId: string;
  baseVersion: number;
  name: string;
  graph: IntakeGraph;
  /** The agent's line on what the change does. */
  why: string;
  by: Who;
  replay: IntakeReplay;
  createdAt: string;
}

/** What a source makes of what came in. A stranger's text: kept and shown as data, never read as instructions. */
export interface IntakeItemInput {
  title: string;
  body: string;
  /** Who or what it is from, as the source names it. */
  from: string;
  link: string | null;
  /** The rest of what came in, for rules to test. */
  fields: Record<string, unknown>;
}

/**
 * Waiting its turn in its flow, running through its steps, ended as routed, held or dropped, or stuck: its step's
 * destination (a zone, a queue, an agent) is gone, so it waits where it was sent from until the flow is saved again.
 */
export const INTAKE_ITEM_STATUSES = ['waiting', 'running', 'stuck', 'routed', 'held', 'dropped'] as const;
export type IntakeItemStatus = (typeof INTAKE_ITEM_STATUSES)[number];

/** An item as the flow's log lists it: no body or fields (`intake.trail` has them). */
export interface IntakeItemSummary {
  id: string;
  flowId: string;
  sourceId: string;
  title: string;
  from: string;
  link: string | null;
  status: IntakeItemStatus;
  /** The flow's version it ran on: null while it waits. */
  version: number | null;
  /** How it ended, and why; null until it has. A stuck item's is the outcome it can't reach, and why. */
  outcome: IntakeOutcomeKind | null;
  reason: string | null;
  receivedAt: string;
  endedAt: string | null;
  /** The limit it waits at for a slot, and since when; null when it waits at none. */
  waitingAt: { nodeId: string; since: string } | null;
}

export interface IntakeItem extends IntakeItemSummary {
  body: string;
  fields: Record<string, unknown>;
}

/** One step of an item's trail: the node it passed, what it answered and why. */
export interface IntakeTrailStep {
  seq: number;
  /**
   * The source or node the step was at; '' for a hold or a drop the flow made itself, when a step could not go on. For
   * the user's own step, the one they let the item go on from.
   */
  nodeId: string;
  name: string;
  /** `user`: the user let a held item go on. */
  kind: 'source' | IntakeDeciderKind | 'limit' | 'outcome' | 'user';
  /**
   * The decider's answer, or the outcome's kind; null for the source, a limit, and a step that failed. For the user's
   * own, the line they let it along in place of the step's answer; null when it only went on again.
   */
  answer: string | null;
  reason: string;
  at: string;
  /** How long the step took. */
  ms: number;
  /** What it cost in dollars, for a step that called a model. */
  cost: number | null;
}

/**
 * A flow's day so far, from local midnight (`since`): the items that came in, and those that ended, by how; `waiting`
 * is every item still to run now, and `stuck` every one whose destination is gone, whatever day it came in.
 */
export interface IntakeCounts {
  since: string;
  in: number;
  routed: number;
  held: number;
  dropped: number;
  waiting: number;
  stuck: number;
}

/** What an outcome made of an item: a huddle (its agent), a message to an agent, or a job on a queue. */
export type IntakeMadeKind = 'huddle' | 'message' | 'job';

/** Something an item made, and the flow and item that made it: the link from a tile or a job back to its flow board. */
export interface IntakeMade {
  kind: IntakeMadeKind;
  /** The huddle's or the agent's session id, or the job's id. */
  ref: string;
  flowId: string;
  itemId: string;
  at: string;
}

/** Something a flow started, and the version of the flow its item ran on: null when it ran on none. */
export interface IntakeOrigin extends IntakeMade {
  version: number | null;
}

/** An item holding a limit's slot: through which agent or queue job, once its outcome gave one, and since when. */
export interface IntakeLimitSlot {
  itemId: string;
  title: string;
  /** The agent its huddle started, or that took its queue job; null before then. */
  agent: string | null;
  /** The queue job it became; null for a huddle. */
  job: string | null;
  since: string;
  /** Held by a messaged agent a restart cut off mid-turn: whom it waits on, and what frees it. Null for any other. */
  cutOff: string | null;
}

/** A limit of a flow as it stands: the slots held, the items waiting for one (oldest first), and how many it let through lately. */
export interface IntakeLimitState {
  nodeId: string;
  name: string;
  config: IntakeLimitConfig;
  slots: IntakeLimitSlot[];
  waiting: { itemId: string; title: string; since: string }[];
  /** The items it let through in the last hour, and the last 24 hours, that went on to start something. */
  lastHour: number;
  lastDay: number;
}

/** A line of a flow as the flow board shows it live: from a source or step (by the answer that takes it, for a decider) to the next, and how many items took it in the last hour. */
export interface IntakeLiveLine {
  from: string;
  /** The decider's answer the line is for; null for a source's or a limit's one line out. */
  answer: string | null;
  to: string;
  lastHour: number;
}

/**
 * Where an item of a flow is now: running at a step; waiting its turn (at no step yet), for a limit's slot, or at the
 * step that sent it to a destination that is gone; or held for the user's OK. `why` says why it waits or is held.
 */
export interface IntakeLiveItem {
  itemId: string;
  title: string;
  place: 'running' | 'waiting' | 'held';
  /** The step it is at; null while it waits its turn, and once held. */
  nodeId: string | null;
  why: string | null;
  /** Since when it waits or is held; null while it runs. */
  since: string | null;
  /** Which way it goes when the user lets it, while it is held. */
  way?: IntakeHeldWay;
  /** The step whose destination is gone, while it is stuck there: only a save of the flow lets it go on, or the user drops it. */
  goneAt?: string;
}

/**
 * Which way a held item goes when the user lets it, on the flow as it stands at `version`. `again`: its flow held it
 * itself, as a step failed or a huddle was held back, and it goes on again from step `from`. `on`: the check `from`
 * sent it to Your OK, and it goes along that check's `answer` line to `to` instead, the only other that leads to
 * neither a Your OK nor a Drop. `done`: there is no one way on, so the user marks it done (`intake.done`).
 */
export type IntakeHeldWay =
  | { does: 'again'; from: string; version: number }
  | { does: 'on'; from: string; answer: string; to: string; version: number }
  | { does: 'done'; version: number };

/**
 * Why a step or source is stuck: a limit full for longer than its stuck time (`limitFull`), an outcome whose destination
 * is gone (`destinationGone`), a source whose last reads failed or that it cannot read at all (`sourceFailing`), or a
 * deciding step (a rule, function, quick agent or router) whose last items each ran out of time (`timingOut`).
 */
export type IntakeStuckKind = 'limitFull' | 'destinationGone' | 'sourceFailing' | 'timingOut';
export const INTAKE_STUCK_KINDS: readonly IntakeStuckKind[] = ['limitFull', 'destinationGone', 'sourceFailing', 'timingOut'];

/** A stuck step or source of a flow (by `nodeId`, a source's id for a source), why, and since when. */
export interface IntakeStuckNode {
  nodeId: string;
  kind: IntakeStuckKind;
  why: string;
  since: string;
}

/** A flow as its flow board shows it live: each line's count, where every item is, and the steps that are stuck. */
export interface IntakeFlowLive {
  flowId: string;
  lines: IntakeLiveLine[];
  /** Running and waiting items, oldest first, then the held ones, newest first (at most `MAX_INTAKE_LIVE_HELD`). */
  items: IntakeLiveItem[];
  /** How many of its items are held in all, those past the newest `MAX_INTAKE_LIVE_HELD` too. */
  heldCount: number;
  stuck: IntakeStuckNode[];
}

/**
 * What changed of a flow's live state since it was last told (`intake.updated`): the lines whose count changed, the
 * items that came or moved and those gone from it, the steps newly stuck or stuck for a new reason and those no longer.
 * A key left out has no change.
 */
export interface IntakeLiveChange {
  lines?: IntakeLiveLine[];
  items?: IntakeLiveItem[];
  /**
   * Items no longer in `items`: ended, or held ones pushed out of the newest `MAX_INTAKE_LIVE_HELD` (`heldCount` says
   * how many are held in all).
   */
  itemsGone?: string[];
  heldCount?: number;
  stuck?: IntakeStuckNode[];
  unstuck?: string[];
}

export type IntakeLogKind = 'created' | 'saved' | 'paused' | 'resumed' | 'overflow' | 'interrupted' | 'drafted' | 'kept' | 'proposed' | 'dismissed' | 'secret' | 'source';

/** A line of a flow's log: a change to the flow, by who, or something it did by itself (`by` null). */
export interface IntakeLogLine {
  id: number;
  at: string;
  kind: IntakeLogKind;
  by: Who | null;
  detail: string;
}

/**
 * Why a webhook source refused a request. None of it is kept but the count: `method` (not a POST), `content-type` (not
 * JSON), `too-large` (over `MAX_INTAKE_WEBHOOK_BYTES`), `no-secret` (none in the keychain to check it by), `unsigned`
 * (neither a signature nor a bearer token), `bad-signature`, `bad-token`, `stale` (signed more than 5 minutes from
 * now), `replay` (a signature already taken), `rate-limit`, `not-json`, `not-an-object`, `unusable` (no item could be
 * made of it, as it was too big once mapped), `ended-early` (its sender dropped it before the body ended) and `too-slow`
 * (its body still coming after 5 seconds).
 */
export const INTAKE_WEBHOOK_REFUSALS = [
  'method',
  'content-type',
  'too-large',
  'no-secret',
  'unsigned',
  'bad-signature',
  'bad-token',
  'stale',
  'replay',
  'rate-limit',
  'not-json',
  'not-an-object',
  'unusable',
  'ended-early',
  'too-slow',
  // Turned away before anything else was read, past the source's refusals or requests at once; counted in memory only.
  'throttled',
] as const;
export type IntakeWebhookRefusal = (typeof INTAKE_WEBHOOK_REFUSALS)[number];

/** The largest body a webhook source takes. */
export const MAX_INTAKE_WEBHOOK_BYTES = 64 * 1024;
/** The payloads a webhook source keeps as samples, newest first. */
export const MAX_INTAKE_WEBHOOK_SAMPLES = 20;

/** A webhook source of a flow: where to post to it, and what it refused. Its secret is in the keychain, not here. */
export interface IntakeWebhook {
  flowId: string;
  sourceId: string;
  /** `http://127.0.0.1:<port>/in/<address>`: on this machine only, and its port changes when the daemon starts again. */
  url: string;
  /** The secret's last four characters, to tell it apart; null when the keychain has none for it. */
  secretEnd: string | null;
  /** The requests it refused, by why, with the last time; their bodies are never kept. */
  refused: { reason: IntakeWebhookRefusal; count: number; lastAt: string }[];
  /** How many samples it keeps (`intake.samples`). */
  samples: number;
}

/** How often a GitHub or Linear source of a flow asks for new items. */
export const INTAKE_POLL_INTERVAL_MS = 60_000;

/**
 * A polled source of a flow (GitHub, Linear, or a pull request source): what it watches, the field map that makes each
 * new issue, review or push an item, and how its last poll went. It reads only what came in after its cursor, which
 * starts where the tracker was when it was first polled: nothing from before comes in.
 */
export interface IntakePoll {
  flowId: string;
  sourceId: string;
  kind: 'github' | 'linear' | 'prChangesRequested' | 'prNewPush';
  /** The repos (`owner/name`) or team keys it watches; a pull request source's repos, none for every repo. */
  watches: string[];
  /** Only issues with any of these labels; none named, every issue. */
  labels: string[];
  /** Linear: only issues in any of these states; none named, every state. */
  states: string[];
  /** GitHub: pull requests come in too. */
  pulls: boolean;
  /** The template each of an item's fields is filled from; the issue's own fields are the item's fields too. */
  fieldMap: { title: string; body: string; from: string; link: string };
  /**
   * Each repo's or team's cursor: the last issue number, or the time of the last issue, it has read up to. A pull
   * request source's are by pull request (`owner/repo#n`): the reviews it has seen request changes, or the commit its
   * head was at.
   */
  cursors: { scope: string; after: string }[];
  /** When it last asked, whether or not that went well; null before its first poll. */
  polledAt: string | null;
  /** When it asks next. */
  nextAt: string;
  /** Why its last poll failed, said for the user; null when it went well. */
  error: string | null;
  /** Until when it waits, as the tracker asked, after hitting its rate limit; null when it isn't. */
  rateLimitedUntil: string | null;
}

/** A payload a webhook source took, as it came: a stranger's JSON, to show as data. */
export interface IntakeSample {
  id: number;
  at: string;
  payload: string;
}

/** The most flows one flow board holds, its drafts not among them. */
export const MAX_INTAKE_FLOWS_PER_BOARD = 50;
/** The most drafts waiting on one flow board for the user to keep or discard. */
export const MAX_INTAKE_DRAFTS_PER_BOARD = 3;
/** The most sources, and nodes, one flow holds. */
export const MAX_INTAKE_SOURCES = 20;
export const MAX_INTAKE_NODES = 100;
/** The most items waiting in one flow (paused, or behind a slow step); past it the oldest is dropped. */
export const MAX_INTAKE_WAITING = 500;
/** The most a limit's `atATime`, `perHour` and `perDay` may be. */
export const MAX_INTAKE_LIMIT = 1000;
/** How long a limit may stay full, items waiting at it, before it shows as stuck; at most a day. */
export const INTAKE_LIMIT_STUCK_MINUTES = 30;
export const MAX_INTAKE_LIMIT_STUCK_MINUTES = 24 * 60;
/** The most held items a flow's live state lists. */
export const MAX_INTAKE_LIVE_HELD = 200;
/** A source shows as stuck once this many reads in a row failed; a quick agent step once this many items in a row ran out of time. */
export const INTAKE_STUCK_AFTER_FAILURES = 3;
/** Dropped items are kept this long; routed ones and the log, `INTAKE_LOG_KEEP_MS`. Held ones wait for the user. */
export const INTAKE_DROPPED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const INTAKE_LOG_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** The flow's last items a proposed change is replayed on. */
export const INTAKE_REPLAY_ITEMS = 50;
/** The most changes waiting for the user on one flow: an agent can't fill the database with them. */
export const MAX_INTAKE_PROPOSALS = 20;
/** The longest description of a flow the user may give a drafter, and the longest line on what a change does. */
export const MAX_INTAKE_DESCRIPTION_LENGTH = 4000;
export const MAX_INTAKE_WHY_LENGTH = 300;

/** How typing a command at an agent's prompt went (`agent.typeCommand`): `reason` follows "it wasn't typed: ", with no full stop. */
export type CommandTyped = { typed: true } | { typed: false; reason: string };

export interface DaemonMethods {
  'daemon.health': { params: undefined; result: DaemonHealth };
  /**
   * Resolves, once the daemon's start has finished bringing back what the restart before it stopped, with what it
   * brought back; at once, all empty, when it had nothing to bring back or doesn't (`resumeAfterRestart` off).
   */
  'daemon.afterRestart': { params: undefined; result: AfterRestart };
  /**
   * Makes this connection the one the daemon asks for pictures of zones (`capture.requested`): the app calls it on each
   * connection. The last connection to call it is asked, until it closes.
   */
  'capture.serve': { params: undefined; result: null };
  /** Hands back the picture a `capture.requested` asked for. */
  'capture.deliver': { params: CaptureDelivery; result: null };
  /** Says the picture a `capture.requested` asked for can't be taken, and why. */
  'capture.fail': { params: { id: string; message: string }; result: null };
  /**
   * Shuts the daemon down, ending its sessions. Without `force` it refuses while sessions are live and answers
   * `stopped: false`; either way `liveSessions` says how many there were.
   */
  'daemon.stop': { params: { force?: boolean }; result: { stopped: boolean; liveSessions: number } };
  /**
   * Starts a plain shell (the user's `$SHELL`) in `cwd`, the home directory by default, and gives it a loose shell
   * tile with no place yet, so it is on the board.
   */
  'session.createShell': { params: CreateShellParams; result: SessionInfo };
  /** Live sessions, oldest first. */
  'session.list': { params: undefined; result: SessionInfo[] };
  /**
   * Streams the session to this client: first a `session.snapshot` event with its scrollback and screen, then
   * `session.output` events. Attaching again sends a fresh snapshot. A client that falls too far behind skips the
   * output it could not take and is sent a fresh snapshot once it catches up.
   */
  'session.attach': { params: SessionRef & { streamOnly?: boolean }; result: null };
  /** Stops streaming the session to this client. The session keeps running. */
  'session.detach': { params: SessionRef; result: null };
  'session.write': { params: SessionRef & { data: string }; result: null };
  'session.resize': { params: SessionRef & TerminalSize; result: null };
  /** Ends the session's process, and resolves with the ended session once it has exited. */
  'session.kill': { params: SessionRef; result: SessionInfo };
  /**
   * The folder the session is in now, for the session window's details: looked up for a live session
   * (lookups shared and briefly cached, so many windows cost one), else where it was last seen.
   */
  'session.cwd': { params: SessionRef; result: { cwd: string } };
  /** Every shell tile, and every agent's tab (`owner` set), oldest first. */
  'shell.list': { params: undefined; result: Shell[] };
  /**
   * Opens a shell tab in the owner's session window: a shell where the agent started (its worktree, or its
   * folder there) or in the shell tile's folder, or in `cwd` (absolute); or, given `script`, one running that package
   * script of the owner's folder, named after it. Fails with `invalidParams` for an unknown agent or shell tile, one
   * being deleted, a shell that is itself a tab, a `cwd` that is no folder or an unknown script.
   */
  'shell.createTab': { params: { owner: ShellOwner; cwd?: string; script?: string }; result: Shell };
  /**
   * The agent's own tab, made the first time it is asked for: its one pane the agent's own session, until it is split.
   * Fails with `invalidParams` for an unknown agent.
   */
  'shell.ownTab': { params: { agentId: string }; result: Shell };
  /** The package scripts of the folder the agent started in, or the shell tile's folder, for a tab to run one. */
  'shell.scripts': { params: { owner: ShellOwner }; result: PackageScripts };
  /**
   * Starts a shell tile with one pane: in the zone, a shell in its folder, or loose on the board (`zoneId` null), a
   * shell in the home directory. `position` places its tile (relative to the zone), and is needed for a loose one.
   * Fails with `invalidParams` for an unknown zone.
   */
  'shell.create': { params: CreateShellTileParams; result: Shell };
  /**
   * Moves the shell's tile: within its zone, into another, or out onto the board (`zoneId` null). Its panes stay
   * where they are running. Fails with `invalidParams` for an unknown shell or zone, or an agent's tab.
   */
  'shell.move': { params: { shellId: string } & TileMove; result: Shell };
  /**
   * Splits the pane `sessionId` in two, the new pane a shell after it in `cwd` (absolute), else the tile's folder. `horizontal` puts the
   * panes side by side, `vertical` one above the other. Fails with `invalidParams` for an unknown shell or pane.
   */
  'shell.split': { params: { shellId: string; sessionId: string; direction: SplitDirection; cwd?: string }; result: Shell };
  /** Moves a split's divider; `ratio` is the first pane's share, kept within what leaves both usable. */
  'shell.resizeSplit': { params: { shellId: string; splitId: string; ratio: number }; result: Shell };
  /**
   * Closes the pane, ending its session if it is live. Resolves with the shell, or null when that was its last pane
   * and the tile (or tab) went with it. A shell tile whose first tab loses its last pane while it has more tabs keeps
   * its tile, and its folder: its next tab's panes become its first tab, that tab's row going. Fails with `invalidParams` for an agent's own pane
   * in its tab.
   */
  'shell.closePane': { params: { shellId: string; sessionId: string }; result: Shell | null };
  /**
   * Closes a shell tile's own panes, ending their sessions, its next tab's panes taking their place as its own: what its
   * own tab's × does. Resolves with the tile and the id of the tab that became its own. Fails with `invalidParams` for a
   * tile with no other tab (delete it instead), a tab, or one being deleted.
   */
  'shell.closeOwnPanes': { params: { shellId: string }; result: { tile: Shell; promoted: string } };
  /**
   * Starts an ended pane again: a new shell under the pane's session id, in the folder its shell was last in (else the
   * tile's), showing its old output, above a "restored" line for a pane stopped by restart. Fails with `invalidParams`
   * for a pane still running.
   */
  'shell.resumePane': { params: { shellId: string; sessionId: string }; result: Shell };
  /** Renames the shell's tile, with the limits of `agent.setName`. Fails with `invalidParams` for an unknown shell. */
  'shell.setName': { params: { shellId: string; name: string }; result: Shell };
  /**
   * Labels the pane `sessionId`, shown in its header in place of the tile's name. A null or blank `name` takes the label
   * off. Fails with `invalidParams` for an unknown shell or pane, or a name over `MAX_NAME_LENGTH`.
   */
  'shell.setPaneName': { params: { shellId: string; sessionId: string; name: string | null }; result: Shell };
  /**
   * Ends every pane's session and removes the tile, with its tabs, or the tab. Fails with `invalidParams` for the agent's
   * own tab.
   *
   * With `undoable`, a shell with no pane running, in it or its tabs, leaves the board at once and is removed once
   * `TILE_DELETE_UNDO_MS` has gone, unless `tile.undoDelete` puts it back first; the result is null for any other,
   * which went at once.
   */
  'shell.delete': { params: { shellId: string; undoable?: boolean }; result: HeldDelete | null };
  /**
   * Puts back the agent or shell an undoable delete holds, with its tabs and what else went with it, where they were.
   * Fails with `invalidParams` once it is gone.
   */
  'tile.undoDelete': { params: { undo: string }; result: null };
  /**
   * Moves the shell, all its panes, to `to`: into the owner's tabs, after its others (at `order`, as an
   * undo puts one back, if given), or onto the board as a shell tile. Its processes, their output and folders are
   * untouched: only its owner, or its place, changes, and its panes speak for the new one from then on. A shell tile
   * moving into tabs takes its own tabs with it, after it. Resolves with each shell it moved, itself first. Fails with
   * `invalidParams` for the agent's own tab, an owner that is unknown, a tab, the shell itself or being deleted, a
   * shell being deleted, or an unknown zone.
   */
  'shell.moveTab': { params: { shellId: string; to: ShellPlace; order?: number | null }; result: Shell[] };
  /**
   * Moves the pane `sessionId` out of the shell's split into a shell of its own at `to`, named after the
   * pane's label, else the shell's, with the id `id` if given (a redo's). Its process is untouched. Resolves with the new
   * shell, the shell it left and that shell's layout before. Fails with `invalidParams` for a pane alone in its shell
   * (move the shell), the agent's own pane, a taken `id`, or as `shell.moveTab` does for `to`.
   */
  'shell.movePane': {
    params: { shellId: string; sessionId: string; to: ShellPlace; id?: string };
    result: { moved: Shell; source: Shell; layoutBefore: PaneLayout };
  };
  /**
   * Puts the pane `sessionId`, alone in a shell of its own, back into the shell `shellId`, whose layout becomes `layout`:
   * its panes now and that pane. The pane's own shell goes; its process is untouched. Undoes `shell.movePane`. Fails
   * with `invalidParams` for a pane not alone in a shell, one whose shell has tabs, or a layout of other panes.
   */
  'shell.returnPane': { params: { shellId: string; sessionId: string; layout: PaneLayout }; result: Shell };
  /**
   * How the owner's session window lays out its tabs: its panes, each with a strip. Null until its
   * window first saves one, when the window shows one pane holding its tabs in their order.
   */
  'shell.windowLayout': { params: { owner: WindowOwner }; result: WindowLayout | null };
  /**
   * Keeps how the owner's session window lays out its tabs, until the owner goes. Which surfaces it holds is the
   * window's to settle: a tab gone meanwhile is dropped as the window reads it back. Fails with `invalidParams` for a
   * layout that isn't one, an owner `shell.createTab` would refuse, or a tab window's (`tabs`) holding anything but
   * pull request, web and session tabs. Given `base`, the layout the window made it from (null for none), it is kept only
   * if the daemon still has that one: a write made before a tab moved in or out (`shell.moveSurface`) is dropped, as the
   * window hears of the move anyway. Resolves with the layout kept now.
   */
  'shell.setWindowLayout': { params: { owner: WindowOwner; layout: WindowLayout; base?: WindowLayout | null }; result: WindowLayout | null };
  /**
   * Lays the owner's tabs that were split inside themselves before windows had panes out as its window's panes
   *: each pane of such a tab but its first (an agent's own tab keeps the agent) moves out into a tab of its
   * own, its process untouched, and the window splits where the tab was as the tab was split. A shell tile's own panes
   * stay. Resolves with the window's layout as kept (null for none) and the owner's tabs as they are now, so a window
   * lays the layout out against tabs it may not have heard of yet. Fails as `shell.setWindowLayout` does for the owner.
   */
  'shell.unsplitTabs': { params: { owner: WindowOwner }; result: { layout: WindowLayout | null; tabs: Shell[] } };
  /**
   * Moves a tab that is only a place in a window (a pull request, a web page or another session) out of the window
   * `from` and into `to`'s, at `placement` (else its last pane's strip), as one change (slice 4); `from` null
   * puts it into a window from none, and `to` null takes it out of every window. A window laid out by no saved layout
   * yet is laid out from its tabs first; a tab window starts as one pane, and goes (its layout null) with its last tab.
   * Every client hears each window's new layout (`window.layout`). Resolves with both layouts and where the tab was in
   * `from` (for an undo). Fails with `invalidParams` for any other tab, one not in `from`'s window, one `to`'s already
   * shows, a session into its own window, or an owner `shell.createTab` would refuse (one being deleted).
   */
  'shell.moveSurface': {
    params: { surface: Surface; from: WindowOwner | null; to: { owner: WindowOwner; placement?: Placement } | null };
    result: { from: WindowLayout | null; to: WindowLayout | null; was: Placement | null };
  };
  /**
   * Forgets a tab window's layout as the window closes, its tabs with it: only if it is still `layout`, the one the window
   * last showed, so a tab moved in since (a redo as it closed) is kept. Resolves with whether it forgot it. Fails with
   * `invalidParams` for any other owner.
   */
  'shell.forgetWindow': { params: { owner: WindowOwner; layout: WindowLayout }; result: boolean };
  /** Every tab window's layout kept, oldest first: for the board to show again any it has lost track of. */
  'shell.tabWindows': { params: undefined; result: { owner: { kind: 'tabs'; id: string }; layout: WindowLayout }[] };
  /** Every zone, oldest first. */
  'zone.list': { params: undefined; result: Zone[] };
  /**
   * Adds a zone for a folder picked by the user, at board position (x, y): a git root becomes a repo zone, a folder
   * inside a repo a folder zone, and a folder outside git a group whose own folder (`groupFolder`) it is, named after
   * it. Fails with `invalidParams` if the folder is missing.
   */
  'zone.add': { params: { path: string } & NewZoneParams; result: Zone };
  /**
   * Adds an unbound zone at board position (x, y): a name and a colour (`#rrggbb`, the least-used tint by default), no
   * repo. Fails with `invalidParams` for a blank name or a malformed colour.
   */
  'zone.addUnbound': { params: { name: string } & NewZoneParams; result: Zone };
  /**
   * Adds a zone for the GitHub repo `owner/repo`, which the daemon clones into `<repos dir>/<owner>/<repo>` with gh, its
   * tracker the repo's GitHub Issues unless `tracker` names another (a Linear team). The zone is unbound, with its
   * `clone` showing progress in `zone.updated` events, until the clone finishes and it is bound. A clone into a folder
   * that one is already under way into resolves with that clone's zone, and starts nothing. If the clone fails or is
   * cancelled, what it cloned goes (the folder itself, and its owner's, only if the daemon made them), and so does the
   * zone (`zone.removed`), unless sessions were moved into it meanwhile: then it stays, unbound. Fails with
   * `invalidParams` for a repo gh can't see, or when its folder is already there and not empty.
   */
  'zone.clone': { params: { repo: string } & NewZoneParams; result: Zone };
  /** Stops the zone's clone, as a failed one. Fails with `invalidParams` for a zone that isn't cloning. */
  'zone.cancelClone': { params: { id: string }; result: null };
  /**
   * Reads the checkout of the git repo `path` is in: its branch, default branch and whether it has uncommitted changes.
   * Only reads; never touches the checkout. Fails with `invalidParams` for a `path` that is not absolute or not in a git repo.
   */
  'zone.checkoutState': { params: { path: string }; result: CheckoutState };
  /** The folders zones were made for, most recently first, while they are still folders in a git repo. At most 20. */
  'zone.recentFolders': { params: undefined; result: RecentFolder[] };
  /**
   * The GitHub repos gh can see, most recently pushed first, each with its local clone if the daemon knows one. Fails
   * as `tracker.scopes` does for GitHub.
   */
  'zone.githubRepos': { params: undefined; result: GitHubRepoSource[] };
  /**
   * Looks at a folder the user picked: a git repo's root, a folder inside one, or a folder outside git (`repoRoot`
   * null). Nothing is bound. Fails with `invalidParams` for a path that is not absolute or not a folder. With `repo` set
   * it must be a copy of that GitHub repo, its `origin` being that repo; the failure names the repo it is the copy of
   * instead, or says it is not a git repo.
   */
  'zone.checkFolder': { params: { path: string; repo?: string }; result: CheckedFolder };
  /**
   * Looks one level deep in `~/code`, `~/src`, `~/Developer`, `~/projects` and `~/GitHub` (those that exist) for git
   * repos with a GitHub `origin`, and adds them to the clones `zone.githubRepos` knows, until the daemon restarts.
   * Resolves with how many repos it found.
   */
  'zone.findCopies': { params: undefined; result: { found: number } };
  /**
   * Binds an unbound zone, keeping its name: `as: 'repo'` to the git repo `path` is in, as `zone.add` would; `as:
   * 'project'` to a new repo made in `path`, an empty or missing folder. Binding is one-way. Fails with
   * `invalidParams` for an unknown or already-bound zone, a `path` that is not absolute, not in a git repo (`repo`),
   * not empty (`project`), or when git fails. A zone can be unbound again (`zone.unbind`) and then bound anew.
   */
  'zone.bind': { params: { id: string; as: ZoneBinding; path: string }; result: Zone };
  /**
   * Unbinds a zone back into a group: no repo and no default repo. It keeps its tracker, so its issue cards and its
   * agents' links stay as they are, and its issues start agents in a repo picked for each. Its agents keep their own
   * repos, and its shells keep running where they are. Fails with `invalidParams` for an unknown zone or one still cloning.
   */
  'zone.unbind': { params: { id: string }; result: Zone };
  /**
   * Makes a group's folder of the user's (`groupFolder`, one `zone.add` was given outside git) a git repo with `git
   * init`, and binds the zone to it. No commit is made: its agents then get worktrees on branches with none yet. A
   * folder the user made a repo meanwhile is bound as it is. Its agents already running there stay plain-folder ones.
   * Fails with `invalidParams` for an unknown zone, a bound one, or a group whose folder is the app's.
   */
  'zone.initRepo': { params: { id: string }; result: Zone };
  /**
   * Sets an unbound zone's default repo to the git repo (or folder in one) `path` is, or clears it with null. Fails with
   * `invalidParams` for an unknown or bound zone, or a `path` that is not absolute or not in a git repo.
   */
  'zone.setDefaultRepo': { params: { id: string; path: string | null }; result: Zone };
  /**
   * Moves and resizes a zone, and with `lanes` sets its lanes area (`Zone.lanes`; null for lanes that fill it), which is
   * kept inside it. `byHand` says whether the user gave it this size (`Zone.sizedByHand`); without, that is kept. Fails
   * with `invalidParams` for an unknown id, a size under `MIN_ZONE_SIZE`, or a lanes area with no size.
   */
  'zone.update': { params: { id: string } & ZoneLayout & { lanes?: ZoneLayout | null; byHand?: boolean }; result: Zone };
  /**
   * Sets what the user placed in a zone's clusters in one cluster style (`Zone.clusterPlaces`), or clears it with null:
   * Tidy, or Re-sort. Fails with `invalidParams` for an unknown id, or places that aren't places.
   */
  'zone.placeClusters': { params: { id: string; style: ClusterStyle; places: ClusterPlaces | null }; result: Zone };
  /**
   * Removes a zone that has nothing in it. Fails with `invalidParams` for an unknown id, or a zone that still has agents.
   * No app surface calls it: the app deletes a zone with `zone.dissolve`. It stays as the daemon's own seam, which its
   * tests make and clear zones with.
   */
  'zone.remove': { params: { id: string }; result: null };
  /**
   * Deletes a zone in one step, and is the app's one way to: every tile of its (agents, shells, external
   * sessions) is put loose on the board where it is drawn, and the zone goes; its board items and connectors stay where
   * they are. No session, worktree or branch is deleted, and the folder of a zone bound to a repo is never touched. All
   * or nothing. With `deleteClone`, a zone that is a managed clone (`managedClone`) also has its clone folder deleted
   * once the zone is gone, and the owner folder above it if that is empty; refused while any agent works in that clone,
   * while it has linked worktrees (kept ones too: their branches live in it) or while another zone is on it, and for
   * a zone that is not a managed clone. If the folder can't be removed the zone is gone all the same, and `cloneError`
   * says why. Fails with `invalidParams` for an unknown id or a zone still
   * cloning.
   */
  'zone.dissolve': { params: { id: string; deleteClone?: boolean }; result: { cloneError: string | null } };
  /**
   * Makes a deleted zone again, under its own id and with everything it had (so undoing a delete restores it, not a
   * look-alike). Its tiles are moved back in by the caller. A snapshot with a `repoRoot` binds it to that repo again; one
   * whose repo no longer resolves, or with none, is a group. Fails with `invalidParams` for an id in use, a blank name,
   * a bad colour, fill opacity or layout, or a default repo or repo root that is not absolute. A default repo that no
   * longer resolves to a git folder is left out. The tracker is trusted as `zone.list` gave it.
   */
  'zone.restore': { params: ZoneSnapshot; result: Zone };
  /** Renames a zone and/or recolours it (`#rrggbb`). Fails with `invalidParams` for an unknown id, a blank name or a bad colour. */
  'zone.setLook': { params: { id: string; name?: string; color?: string; fillOpacity?: number | null }; result: Zone };
  /** The zone's template for each role, in `AGENT_ROLES` order. Fails with `invalidParams` for an unknown zone. */
  'zone.roleTemplates': { params: { id: string }; result: RoleTemplate[] };
  /**
   * Saves the zone's template for a role. Fails with `invalidParams` for an unknown zone or role, or a body over
   * `MAX_ROLE_TEMPLATE_LENGTH`.
   */
  'zone.setRoleTemplate': { params: { id: string; role: string; body: string }; result: RoleTemplate };
  /**
   * Puts the zone's template for a role back to its seed, or a named role's to the app's default for it (else empty).
   * Fails with `invalidParams` for an unknown zone or a bad role.
   */
  'zone.resetRoleTemplate': { params: { id: string; role: string }; result: RoleTemplate };
  /**
   * Changes the zone's settings given. Fails with `invalidParams` for an unknown id, or none given, and for an account
   * that is unknown, removed or of the other CLI.
   */
  'zone.configure': { params: { id: string } & Partial<ZoneSettings>; result: Zone };
  /**
   * Folds the zone to a chip while it is not needed: pauses (`agent.pause`) each agent of it that can be, and keeps what
   * cannot (mid-turn, asking you something, a message being sent) live, with why. Its shells keep running, as pausing
   * one would end its work: a fold frees its agents' harnesses, not every terminal. Its place and size are kept.
   * Folding a folded zone does nothing. A zone's folds and unfolds run one at a time, as asked: one asked for while
   * another runs waits for it. Fails with `invalidParams` for an unknown id, or a zone still cloning.
   */
  'zone.fold': { params: { id: string }; result: ZoneFoldResult };
  /**
   * Unfolds the zone to where it was. Wakes none of its paused agents, unless `wake`: then each one its fold paused
   * that is still paused is resumed (`agent.resume`) in its conversation, and one that won't wake stays paused, with
   * why, the zone unfolded all the same. An agent paused any other way (`agent.pause`, `orchestrator.pause`), before the
   * fold or since, is never woken by it. Unfolded without `wake`, its agents are from then on paused as if by hand: a
   * later fold and unfold wakes none of them. Unfolding a zone that is not folded does nothing. Fails with
   * `invalidParams` for an unknown id.
   */
  'zone.unfold': { params: { id: string; wake?: boolean }; result: ZoneUnfoldResult };
  /**
   * Binds the zone to a tracker scope the credential can see, and optionally to one of its projects, spelled as the
   * tracker spells them, or unbinds it with null. Fails with `TRACKER_ERROR.notConnected` before `tracker.connect`, and
   * `invalidParams` for an unknown zone, scope or project.
   */
  'zone.setTracker': { params: { id: string; tracker: ZoneTracker | null }; result: Zone };
  /**
   * Starts an agent in the zone: a new branch and worktree of its repo (ADR-0007), with its harness running in it
   * (in the zone's folder for a folder zone). Fails with `invalidParams` for an unknown zone or harness, an empty
   * prompt, when git can't make the worktree, or when the Codex hook launcher can't be written; and with
   * `AGENT_ERROR.projectCodexConfig` for a Codex agent whose worktree has Codex config of its own, unless
   * `allowProjectCodexConfig`.
   */
  'agent.spawn': { params: SpawnAgentParams; result: Agent };
  /**
   * Starts an agent as `agent.spawn` does, but answers as soon as its tile is on the board (an `agent.starting`
   * event), with the session id it will have. Fails as `agent.spawn` does for what is checked before that; what fails
   * after stays on its tile (`AgentStart.error`).
   */
  'agent.start': { params: SpawnAgentParams; result: { sessionId: string } };
  /** The agents being started, and those whose start failed, oldest first. */
  'agent.starts': { params: undefined; result: AgentStart[] };
  /**
   * Starts a failed start again: from the beginning, `allowProjectCodexConfig` confirming its `confirm` warning; or, for an
   * agent whose harness exited before its first hook (`AgentStartup.failed`), in its worktree with its first message.
   */
  'agent.retryStart': { params: { sessionId: string; allowProjectCodexConfig?: boolean }; result: null };
  /**
   * Renames or moves a start's tile while it starts (`move` relative to its zone, as `agent.move`): its agent takes the
   * name and place the tile has when its session runs. Once it is an agent, renames or moves the agent.
   */
  'agent.updateStart': { params: { sessionId: string; name?: string; move?: TileMove }; result: null };
  /**
   * Takes a start off the board: a failed one, or one still going, which stops before its session would run. One the
   * daemon doesn't know (it restarted since) is told over all the same.
   */
  'agent.dismissStart': { params: { sessionId: string }; result: null };
  /** Every agent, running or ended, oldest first, with its current state. */
  'agent.list': { params: undefined; result: Agent[] };
  /** Re-reads the branch of every live agent's worktree, so the next `agent.list` shows renames and checkouts. */
  'agent.refreshBranches': { params: undefined; result: null };
  /**
   * Ends the agent's session and removes its worktree and branch; a huddle's chat takes its helpers first, then its
   * reviewers. Fails with `AGENT_ERROR.unsavedWork` when the worktree of the agent or of a helper has uncommitted
   * changes (the board's own files under `.agent-board/` aside) or its branch has commits no other branch has, unless
   * `force`: before any agent goes, and once more just before the agent itself goes. With `keepWorktree` it leaves every
   * worktree and branch as they are (and so never stops short for unsaved work). Its huddle's whiteboards that are only
   * its tabs go on the board, but for `dropWhiteboards`, by id, which are left in no place once the agent has gone.
   *
   * With `undoable`, an ended agent that owns no worktree, with nothing running that goes with it, leaves the board at
   * once and is removed once `TILE_DELETE_UNDO_MS` has gone, unless `tile.undoDelete` puts it back first; unsaved work
   * refuses it at once, as ever. While the shell that its pane, or that of an agent going with it, dropped into runs
   * something, it fails with `AGENT_ERROR.shellBusy`, saying whose and what, with nothing changed: ask the user, then
   * delete without `undoable`. The result is null for any other, which went at once.
   */
  'agent.delete': { params: SessionRef & { force?: boolean; keepWorktree?: boolean; dropWhiteboards?: string[]; undoable?: boolean }; result: HeldDelete | null };
  /**
   * Sends `text` to the agent as the user's next message and submits it. One line is typed at its prompt; text of
   * several lines, or one line with `paste` (the composer sets it for a pasted image's path, as a dropped file is
   * pasted), goes as a bracketed paste, as a terminal pastes, so the harness keeps its line breaks; at a Claude agent a
   * long one goes as several smaller pastes, which it takes as the user's words, not pasted material (`pastePieces`).
   * Control characters other than tab and the line break are dropped either way. Answers to one agent go one at a time. Fails with
   * `invalidParams` for an unknown or ended agent, empty text, or an agent that needs permission (the text would land
   * in its permission dialog).
   */
  /** `queued` when the agent's session wasn't up yet: the message is typed once it is, after its first prompt. */
  'agent.answer': { params: SessionRef & { text: string; paste?: boolean }; result: { queued: boolean } };
  /**
   * The agent's conversation from its harness's transcript, for the chat view: the entries from `since` on, read
   * as the transcript grows. Pass back the `generation` last got; entries start again at 0 when it changes. Fails with
   * `invalidParams` for an unknown agent.
   */
  'agent.transcript': { params: SessionRef & { since?: number; generation?: number }; result: TranscriptChunk };
  /**
   * A Claude subagent's own conversation: the one the agent's call `toolUseId` started (its result's `agentId`, when
   * known, finds it faster). The entries from `since` on, with `generation`, as `agent.transcript` has them; an older daemon
   * takes neither, and sends its latest entries whole, in a new generation each time. `none` for Codex, whose subagents
   * talk in the agent's own transcript.
   */
  'agent.subagentTranscript': {
    params: SessionRef & { toolUseId: string; agentId?: string; since?: number; generation?: number };
    result: TranscriptChunk;
  };
  /**
   * The last lines (20 at most) of the shell the Claude agent's call `toolUseId` left running, from the output file the
   * agent's own transcript names for it. Read when a person asks to see them, and never logged, kept, or told in an event,
   * as output can hold secrets. `unreadable` for Codex, whose transcript names no such file. Fails with `invalidParams` for an
   * unknown agent.
   */
  'agent.shellOutput': { params: SessionRef & { toolUseId: string }; result: ShellOutput };
  /**
   * The phases and agents of the workflow the agent's Claude call `toolUseId` launched, while it runs or since. Fails
   * with `invalidParams` for an unknown agent.
   */
  'agent.workflow': { params: SessionRef & { toolUseId: string }; result: WorkflowRun };
  /**
   * The skills and command files the agent can be sent, by name: a Claude agent's read from their files now, a Codex
   * agent's as Codex lists them, where two may share a name. Fails with `invalidParams` for an unknown agent, and when
   * Codex can't be asked.
   */
  'agent.skills': { params: SessionRef; result: AgentSkill[] };
  /**
   * The same for an agent not started yet: what it would have on `harness` in the zone, or in `repo` as its start takes
   * it, on the account the zone's agents start on. A new scratch repo has none of its own. Fails with `invalidParams`
   * for an unknown zone.
   */
  'agent.skillsAt': { params: SkillsPlace; result: AgentSkill[] };
  /** The skills and commands sent from the board, the most used first: each one's name and a count. */
  'agent.skillUses': { params: undefined; result: SkillUses[] };
  /** Counts one more use of the skill or command `name`, sent from the board. Only the name is taken, never the message. */
  'agent.skillUsed': { params: { name: string }; result: null };
  /**
   * The task typed for the agent, as its `description` keeps it, for a new clock's prompt. Null when it has none, or
   * when its description is, or may be, an issue's words, or is what the board, a clock or an intake flow started it
   * on. Fails with `invalidParams` for an unknown agent.
   */
  'agent.typedTask': { params: SessionRef; result: string | null };
  /**
   * Interrupts the agent's turn, as Ctrl-C in its terminal would, and resolves with it `idle` at its prompt, its
   * permission prompts released. Fails with `invalidParams` for an unknown or ended agent, or one with no turn under
   * way (`running`, `thinking` or `needs-permission`): at its prompt, Ctrl-C twice would quit the harness.
   */
  'agent.interrupt': { params: SessionRef; result: Agent };
  /**
   * Resumes the turn of a Claude agent its usage limit stopped (`rate-limited`) on usage credits, as the user asked:
   * never done by itself. It takes the step Claude Code offers for it: the menu Claude opens there is closed with
   * Escape, its cancel, which picks no row (so never one that opens a billing page) and leaves Claude's own continue at
   * the reset armed; then `continue` at its prompt, as Claude puts there itself to carry on at the reset; Enter is
   * pressed again while no turn starts. Resolves with the agent once its turn starts. Fails with `invalidParams`,
   * saying why, for a Codex agent, one not rate-limited (checked again once its turn to be typed at comes, and before each further Escape), ended, with
   * a message never sent, the user typing at its prompt or other text there, or showing neither screen, and when no
   * turn starts.
   */
  'agent.continueOnCredits': { params: SessionRef; result: Agent };
  /**
   * Presses Enter on the message typed at the agent's prompt and never sent (`Agent.unsent`), as a delivery does: again
   * while no turn starts, never once the user types there. It stays unsent, so nothing is typed onto it, until its
   * turn starts or no Enter starts one (the prompt holds nothing to send), and then resolves with the agent, `unsent`
   * cleared; still set only if the user typed at its prompt meanwhile. Fails with `invalidParams` for an unknown or
   * ended agent, one with no unsent message or one already being sent, or one not at its prompt (a turn under way, a
   * permission prompt) or with the user typing there.
   */
  'agent.sendUnsent': { params: SessionRef; result: Agent };
  /**
   * Clears the message typed at the agent's prompt and never sent (`Agent.unsent`): clears its lines at the prompt
   * (Ctrl-U, and Backspace to join each line above), with anything the user typed there, and resolves with the agent,
   * `unsent` cleared, so deliveries type at it again. Fails as `agent.sendUnsent` does, but for the user typing there.
   */
  'agent.clearUnsent': { params: SessionRef; result: Agent };
  /**
   * Types `command`, a / and a name, at the live agent's prompt without Enter, for the user to run there, and resolves
   * with whether it did, or why not. It types nothing onto what the prompt already holds, the user's words or an unsent
   * message (`Agent.unsent`), nor while a message is being typed there, nor into anything up over it; at Codex, whose
   * own prompts take a key at once, nor while an edit it may still ask about is under way. Fails with `invalidParams`
   * for an unknown agent or what is no command.
   */
  'agent.typeCommand': { params: SessionRef & { command: string }; result: CommandTyped };
  /**
   * Sends again, in order, what was sent to the agent before its session was up and never typed (`Agent.undelivered`),
   * and resolves with the agent, `undelivered` cleared, and its flag: each as a message, an ended agent started again
   * with the first. Fails with `invalidParams` for one with none, keeping what it couldn't send.
   */
  'agent.resendUndelivered': { params: SessionRef; result: Agent };
  /** Forgets what was never delivered to the agent (`Agent.undelivered`), and its flag; resolves with the agent. */
  'agent.clearUndelivered': { params: SessionRef; result: Agent };
  /**
   * Types the agent's first prompt its session never said it was up for (`Agent.untypedPrompt`), as the user asked,
   * and resolves with the agent, `untypedPrompt` cleared, and the flag it raised with it: it is typed and submitted as
   * a delivery is, kept as its unsent message if no turn starts on it. Fails with `invalidParams` for an unknown agent or one with none,
   * and while Claude's trust screen is up (`Agent.trustFolder`), where Enter would pick `No, exit`.
   */
  'agent.typeFirstPrompt': { params: SessionRef; result: Agent };
  /**
   * Answers Claude's trust screen (`Agent.trustFolder`) as the user asked: moves its pointer to `Yes, I trust this
   * folder` and presses Enter once its screen shows the pointer there, never before. Claude then trusts the folder from
   * now on, as it records itself; the board writes nothing of it. Its first prompt is typed once its session is up.
   * Resolves with the agent. Fails with `invalidParams` for an unknown agent, one not on the trust screen, or one whose
   * pointer did not move there (answer it in its terminal).
   */
  'agent.trustFolder': { params: SessionRef; result: Agent };
  /**
   * Ends the agent's session and resolves with it `done` (not `failed`: the user stopped it). Its worktree and branch
   * stay. Fails with `invalidParams` for an unknown or ended agent.
   */
  'agent.stop': { params: SessionRef; result: Agent };
  /**
   * Pauses the agent (`hibernated`): ends its session as `agent.stop` does, keeping its tile, worktree, branch and
   * conversation, to free what its harness held. Its pane keeps its last screen, dropping into no shell. Fails with
   * `invalidParams` unless it is live, between turns and asking you nothing (`pauseRefusal`), with no message typed at
   * its prompt; and when the process table can't be read while a command its hooks named may still run. `agent.resume`, a message, a hand-off or a scheduled run wakes it.
   */
  'agent.pause': { params: SessionRef; result: Agent };
  /**
   * Starts an ended agent (`stopped-by-restart`, `hibernated`, or one that exited) again in its worktree, carrying on
   * its conversation with no new prompt (Claude `--resume`, Codex `codex resume`, or a new Codex conversation if it
   * can't).
   * Ends the shell its pane dropped into first: while that shell runs something it fails with `shellBusy`, unless
   * `force`. Resolves with it live, `idle` until its SessionStart. Fails with `invalidParams` for a running or unknown
   * agent, or when its worktree is gone.
   * With `fresh` (Wake in a new conversation) it starts a new conversation instead, on its task, the old one kept in
   * `Agent.earlierConversations`; a live agent waiting for its next scheduled run (`scheduled`) is ended first, and
   * `force` is ignored. An agent leading a crew keeps it, and is pointed at its handover file if it has one.
   */
  'agent.resume': { params: SessionRef & { force?: boolean; fresh?: boolean }; result: Agent };
  /**
   * Gives the agent its own launch settings and starts it again with them, carrying on its conversation (Claude
   * `--resume`, `codex resume`): stopped first if it is live, then started as `agent.resume` starts it. Each part given
   * (`env`, `settings`) replaces that part, an empty one clearing it; a part left out is kept, and `keepEnv` names env
   * vars it kept to keep alongside a new `env`. One mid-turn is stopped too, and told to carry on as it resumes. Fails
   * with `invalidParams`, with nothing stored or stopped, for a reviewer or one whose harness runs in its shell; for
   * settings its harness can't take (`LaunchSettings`); and as `agent.resume` fails.
   */
  'agent.restartWith': { params: SessionRef & { launchSettings: LaunchSettings; force?: boolean; keepEnv?: string[] }; result: Agent };
  /**
   * Types the continue line ("The app restarted; carry on from where you were.") at the prompt of a live agent a
   * restart cut off mid-turn (`cutOffMidTurn`), which the daemon's start brought back typed nothing: the restart
   * banner's Continue. Fails with `invalidParams` for an agent that wasn't cut off, has ended, or isn't ready for its
   * next message (its `data` says why).
   */
  'agent.carryOn': { params: SessionRef; result: Agent };
  /**
   * Answers the agent's permission prompt `requestId` through its held `PermissionRequest` hook. Fails with
   * `AGENT_ERROR.permissionGone` when that prompt is no longer held: it was answered, or went to the terminal.
   */
  'agent.decidePermission': { params: SessionRef & { requestId: string } & PermissionDecision; result: null };
  /**
   * The user's answer to the remove ask `askId` of the orchestrator `sessionId`: with `allow`, removes its
   * tiles not held back, and those of `include` that are; without, removes nothing. Resolves once they are removed, with
   * what the orchestrator is told. The app's alone: refused to every board token, the orchestrator's own among them.
   * Fails with `invalidParams` when that ask is no longer waiting.
   */
  'removeAsk.decide': { params: SessionRef & { askId: string; allow: boolean; include?: string[] }; result: RemoveAskResult };
  /**
   * Releases the agent's held permission prompt `requestId` with no decision, so the harness asks in its terminal at
   * once instead of when the hold lapses. Answers nothing for the user. Fails with `AGENT_ERROR.permissionGone` if it is
   * not held any more.
   */
  'agent.releasePermission': { params: SessionRef & { requestId: string }; result: null };
  /**
   * Keeps the user's answer (null clears it) to question `index` of the agent's question prompt `requestId`
   * (`PermissionPrompt.dialog`), sending nothing to Claude yet. Fails with `AGENT_ERROR.permissionGone` once that prompt
   * is no longer held (answered in its terminal, sent, gone), and `invalidParams` for an answer its question can't take.
   */
  'agent.answerQuestion': { params: SessionRef & { requestId: string; index: number; answer: PromptAnswer | null }; result: null };
  /**
   * Sends the answers kept on the agent's question prompt `requestId` to Claude's dialog, through its held hook (an
   * allow whose `updatedInput` carries them). Fails with `invalidParams` while any question is unanswered, and with
   * `AGENT_ERROR.permissionGone` once that prompt is no longer held: nothing is sent to another one.
   */
  'agent.sendAnswers': { params: SessionRef & { requestId: string }; result: null };
  /**
   * Links the agent to an issue in the tracker of a zone of its own repo (the one it sits in, if it is one), or
   * unlinks it with null. Its branch stays as it is, and so does a task typed for it. An earlier issue's words become
   * the new one's, and stay when it is unlinked. Those of an agent from before the daemon kept whose they are always stay.
   */
  'agent.link': { params: SessionRef & { issueId: string | null }; result: Agent };
  /**
   * Gives the agent a cron schedule, replacing any it had, or takes it away with null. Fails with `invalidParams` for
   * an unknown agent, a cron expression that can't be used (the message says why) or an empty prompt.
   */
  'agent.setSchedule': { params: SessionRef & { schedule: ScheduleSpec | null }; result: Agent };
  /**
   * Renames the agent's tile. The name is trimmed; an empty one, or one over `MAX_NAME_LENGTH`, fails with
   * `invalidParams`, as does an unknown agent. Its worktree, branch and session id stay as they are.
   */
  'agent.setName': { params: SessionRef & { name: string }; result: Agent };
  /**
   * Gives the agent a role (`parseRole`: a built-in one by its name, else a custom one by name, `orchestrator` among
   * them), or none with null. Only the role changes, at once: its session isn't restarted and no template is sent to
   * it. Fails with `invalidParams` for an unknown agent or a role name `parseRole` refuses.
   */
  'agent.setRole': { params: SessionRef & { role: string | null }; result: Agent };
  /** Mutes the agent's OS notifications, or unmutes them. Fails with `invalidParams` for an unknown agent. */
  'agent.setMuted': { params: SessionRef & { muted: boolean }; result: Agent };
  /**
   * Pins the agent's tile expanded, or unpins it (`Agent.pinnedExpanded`). Fails with `invalidParams` for an unknown
   * agent, and for a pin of one that is closed (`isClosed`), which has nothing left to show.
   */
  'agent.setPinnedExpanded': { params: SessionRef & { pinned: boolean }; result: Agent };
  /**
   * Sets the agent's reasoning effort (`Agent.effort`), which it is started with from now on, and resolves with it and
   * when it takes it (`applies`). A live Claude agent takes it as the user would give it: `/effort <level>` typed at its
   * prompt between turns, now if it is at its prompt with nothing typed there, else once its turn ends and it is
   * (`Agent.effortPending`); never typed into a turn, a question, a permission prompt or the user's own typing. A live
   * Codex agent, which has no command for it, takes it when it is next started, as an ended agent does. Null goes back
   * to the harness's own, which neither harness can be told live: any agent takes that when it is next started. Fails
   * with `invalidParams` for an unknown agent, or a level its harness doesn't take.
   */
  'agent.setEffort': { params: SessionRef & { effort: Effort | null }; result: { agent: Agent; applies: EffortApplies } };
  /**
   * Changes a huddle's watches, those named and how often, and leaves the rest. `sessionId` is its chat or one of its
   * helpers. A watch turned on from none reads the pull request at once, taking what it shows then as no news.
   */
  'huddle.setWatches': { params: SessionRef & HuddleWatchChange; result: { agent: Agent } };
  /** Marks the huddle's watch news read, as its tile's Read does: clears `HuddleWatch.news` and its ask. */
  'huddle.readWatches': { params: SessionRef; result: { agent: Agent } };
  /**
   * Switches a huddle's chat (`sessionId`, the chat) to `kind`, at a hand-off, never mid-edit. To the lead: once the
   * chat is between turns, a builder helper starts on its branch, in its worktree, and the chat stays on to talk. To the
   * implementer: before a builder starts, or once it hands off, the chat takes its branch over and the builder closes.
   * Until then it waits (`Agent.chatSwitch`); asking for the kind it is cancels a switch waiting. One whose
   * builder then can't start goes on waiting, and flags the chat with why. Answers the chat.
   */
  'huddle.setChat': { params: SessionRef & { kind: HuddleChatKind }; result: { agent: Agent } };
  /**
   * Sets where a huddle puts the agents it and its helpers start (`Agent.newAgentsOn`): inside it, or on the main board.
   * `sessionId` is its chat or one of its helpers. Answers the chat.
   */
  'huddle.setNewAgentsOn': { params: SessionRef & { on: NewAgentsOn }; result: { agent: Agent } };
  /**
   * Marks the agent's current ask seen, because its session was opened or focused: it stops needing the user until it
   * asks again. Does nothing unless the agent waits for the user. `opened`: the user opened the session (expanded it,
   * opened its window, chose it in the inbox), which reads its alert too; a touch or a focus of a session already shown
   * reads none, since the alert isn't drawn there. Fails with `invalidParams` for an unknown agent.
   */
  'agent.markSeen': { params: SessionRef & { opened?: boolean }; result: Agent };
  /**
   * The user dismisses the agent's flag `flagId` (`Agent.flag`), a request they find isn't real: it goes from Needs
   * you, and the daemon log says it was dismissed, but the agent is sent nothing, so it isn't steered by a request it
   * may still think stands (ADR-0016). A `flagId` no longer the one shown does nothing: a flag raised since stays.
   * A flag that goes only once answered (Claude's trust screen, a message never delivered or left unsent: what
   * `agent.markSeen` keeps) can't be dismissed. Answers the agent. Fails with `invalidParams` for an unknown agent and
   * for a flag that goes only once answered, saying what it is.
   */
  'agent.dismissFlag': { params: SessionRef & { flagId: number }; result: Agent };
  /**
   * Deletes one of the agent's records (`Agent.records`), or with `deleted` false brings it back. A deleted record also
   * hides what is guessed of the same entry, until the agent records it again. The user's alone. Fails with
   * `invalidParams` for an unknown agent or record.
   */
  'agent.setRecordDeleted': { params: SessionRef & { kind: AgentRecordKind; key: string; deleted: boolean }; result: Agent };
  /**
   * Reads one of the agent's hand-off docs or pinned files: a path it recorded, and hasn't had deleted, or its
   * `guessedDoc`. Fails with `invalidParams` for any other path, a file that is gone or one over `MAX_DOC_BYTES`.
   */
  'agent.readDoc': { params: SessionRef & { path: string }; result: { path: string; text: string } };
  /**
   * The orchestrator methods (ADR-0011). Each acts as the session holding `token`: any agent's own live session
   * (one that has ended is refused with `BOARD_ERROR.notAllowed`), or a user-side one (`BoardCaller.side`). With no
   * token, on a connection that never presented one, it acts as the user. No agent outranks another: an agent
   * reaches every agent anywhere on the board, the user's own too, but never itself (`BOARD_ERROR.outOfScope`); it
   * removes only one it started, and asks the user to remove any other (`askRemove`). Each spawn, send, interrupt, restart and close is
   * logged, done or refused (`orchestrator.activity`).
   *
   * `spawn` starts an agent as `agent.spawn` does, in any zone (its own zone by default), with
   * `spawnedBy` the orchestrator agent (none for the user's side, whose agents are the user's). A prompt (and a `send`'s text) is refused with `invalidParams` when
   * `orchestratorTextRefusal` says why. With `baseBranch`, also when the base's project config (`.claude`, `.mcp.json`,
   * `.codex`) differs from the repo's HEAD: the agent would start under settings the orchestrator chose.
   */
  'orchestrator.spawn': { params: { token?: string } & OrchestratorSpawnParams; result: OrchestratorSpawned };
  /**
   * Sends `text` as the agent's next message (`agent.answer`). Only to a live agent at its prompt, between turns: one
   * that is working, needs permission or has ended is refused with `invalidParams`, and so is one whose Enter never
   * started a turn, the message left typed at its prompt (`Agent.unsent`), saying so. Instead of `text`, `submit`
   * presses Enter on the agent's unsent message (`agent.sendUnsent`) and `clear` clears it (`agent.clearUnsent`), both
   * refused while the user is typing there, and never on a reply path: only an orchestrator that may steer the agent
   * reaches its prompt so. Answers with how it went (`SendDelivery`). `key` names this one send: a caller that tries
   * again with the same key, its connection dropped, is answered with how the first went, and the message is never
   * delivered twice.
   */
  'orchestrator.send': { params: { token?: string; sessionId: string; text?: string; submit?: boolean; clear?: boolean; key?: string }; result: OrchestratorSent };
  /**
   * Sets the status line of an agent in the caller's crew (the agents it started, and theirs), as the agent's own
   * `board.setStatus` does, saying who set it. The latest of the two wins. An agent outside its crew, or the caller
   * itself, is refused with `outOfScope`, unless only its `description` is given: any agent's description may be set,
   * as `orchestrator.rename` sets it, the change kept in `Agent.described`.
   */
  'orchestrator.setStatus': { params: { token?: string; sessionId: string; summary?: string; progress?: number; character?: CharacterSet; description?: string } & WorkCategoryParams; result: Agent };
  /**
   * Renames any agent's tile, the caller's own too, and sets what it is for (`description`, '' clears it): either or
   * both. The last rename wins, whoever made it. The name is trimmed, at most `MAX_NAME_LENGTH`, and refused with
   * `invalidParams` when another agent or a shell on the board already goes by it (case aside), the clash named. Each
   * change is kept with who made it and when (`Agent.renamed`, `Agent.described`) and logged as `rename`.
   */
  'orchestrator.rename': { params: { token?: string; sessionId: string; name?: string; description?: string }; result: Agent };
  /**
   * Waits until every agent (or, with `any`, one) is in one of `states` (`SETTLED_STATES` by default), or `timeoutMs`
   * passes (`DEFAULT_ORCHESTRATOR_WAIT_MS`, at most `MAX_ORCHESTRATOR_WAIT_MS`). An agent sent a message or started
   * with a prompt by an orchestrator counts only once that turn has begun, so a wait straight after a send isn't
   * answered by the idle before it. An agent deleted meanwhile fails it with `invalidParams`. `finished` waits for
   * `Agent.workFinishedAt`; an agent its idle prompt moved from idle to waiting still counts as idle.
   *
   * With `crew`, it waits on the caller's crew too (the agents it started, and theirs; every agent for the user's side),
   * as it is at each check, and `sessionIds` may be left out. With `since` (a `cursor` from before, `now`, or `all` for
   * every one kept), it waits instead for the crew events after it of those agents (of `kinds`, or every kind) and
   * answers with them as soon as there is one. An event reaches the crew its agent was in as it happened, so a
   * removed agent's end still does. Each agent named is checked as for `orchestrator.read`.
   */
  'orchestrator.wait': {
    params: {
      token?: string;
      sessionIds?: string[];
      crew?: boolean;
      states?: WaitState[];
      any?: boolean;
      since?: string;
      kinds?: CrewEventKind[];
      timeoutMs?: number;
    };
    result: OrchestratorWaitResult;
  };
  /**
   * The agent's final message from its last finished turn, or with `path` a text file in its worktree (relative to it,
   * and inside it once links are followed; at most `MAX_ORCHESTRATOR_READ_BYTES`). Fails with `invalidParams` when there
   * is none.
   */
  'orchestrator.read': { params: { token?: string; sessionId: string; path?: string }; result: OrchestratorReadResult };
  /** Interrupts the agent's turn (`agent.interrupt`). */
  'orchestrator.interrupt': { params: { token?: string; sessionId: string }; result: Agent };
  /**
   * Sets the agent's reasoning effort (`agent.setEffort`, as the tile's Reasoning menu does), and resolves with when it
   * takes it: now, once its turn ends, or when next started.
   */
  'orchestrator.setEffort': { params: { token?: string; sessionId: string; effort: Effort }; result: { agent: Agent; applies: EffortApplies } };
  /** Pins the agent's tile expanded, or unpins it (`agent.setPinnedExpanded`, as the tile's Keep open does). Logged as `pin-expanded` or `unpin-expanded`. */
  'orchestrator.pinExpanded': { params: { token?: string; sessionId: string; pinned: boolean }; result: Agent };
  /** Sets a huddle's watches (`huddle.setWatches`): of the huddle its chat or a helper `sessionId` names. */
  'orchestrator.setWatches': { params: { token?: string; sessionId: string } & HuddleWatchChange; result: { agent: Agent } };
  /** Sets where a huddle puts its starts (`huddle.setNewAgentsOn`): of the huddle its chat or a helper `sessionId` names. */
  'orchestrator.setNewAgentsOn': { params: { token?: string; sessionId: string; on: NewAgentsOn }; result: { agent: Agent } };
  /**
   * Gives an agent a role, or none with null (`agent.setRole`): an agent it may steer, or its own tile. With
   * `sendTemplate`, the new role's template, filled in for that agent as New agent fills one, then goes to it as a
   * message from the caller (`orchestrator.send`, with its checks); `template` says how, or `none` when the role has no
   * template. Never to its own tile (`invalidParams`). A send that fails leaves the role given, and says so.
   */
  'orchestrator.giveRole': { params: { token?: string; sessionId: string; role: string | null; sendTemplate?: boolean }; result: GivenRole };
  /** Resumes a rate-limited agent's turn on usage credits (`agent.continueOnCredits`). */
  'orchestrator.continueOnCredits': { params: { token?: string; sessionId: string }; result: Agent };
  /**
   * Starts an ended agent again in place, as the tile's Restart does (`agent.resume`): the same tile, worktree and
   * branch, carrying on its conversation (Claude `--resume`, `codex resume`). Never forced: while the shell its pane
   * dropped into runs something it fails with `AGENT_ERROR.shellBusy`, for the user to end. With `fresh` it starts a
   * new conversation instead (a new harness session id in the same tile, worktree and branch; the old one is kept in
   * `Agent.earlierConversations`), on `prompt` if given, which an orchestrator may type like a `send`. `prompt` needs `fresh`.
   */
  'orchestrator.restart': { params: { token?: string; sessionId: string; fresh?: boolean; prompt?: string; launchSettings?: LaunchSettings }; result: Agent };
  /**
   * Ends the agent's session and takes its tile off the board, its reviewers first, with the notes and document cards
   * it holds. Its worktree and branch go too, unless they hold unsaved work (the board's own files under
   * `.agent-board/` aside): then they stay, and it resolves with what stayed and why; else with null. Nothing in reach of
   * the agent is lost, so the caller may close any agent but itself, and but one the user started by hand: an agent
   * closes that only through `orchestrator.askRemove` (`BOARD_ERROR.outOfScope`). With `remove`, it deletes the agent with its
   * worktree and branch instead (as `agent.delete` without `force`, so `AGENT_ERROR.unsavedWork` stands), which only an
   * agent the orchestrator started may be; it resolves with null.
   */
  'orchestrator.close': { params: { token?: string; sessionId: string; remove?: boolean }; result: ClosedKept | null };
  /**
   * Asks the user to remove tiles that it did not start, the user's own among them, in one prompt, and waits
   * for their answer: as long as `timeoutMs` (`DEFAULT_ASK_WAIT_MS` by default, at most `MAX_ASK_WAIT_MS`). With
   * `detached` it answers at once with the ask (`RemoveAskLeft`), and so it does once the orchestrator's next turn
   * begins (a prompt typed or sent to it). The ask stays up all the same, its connection closing too, until the user
   * answers, the wait runs out or the orchestrator's session ends; an answer no call waits on is typed at the
   * orchestrator's prompt as a message. Nothing is removed until the user presses Allow, and then each tile goes as the
   * user's own Delete takes it (its worktree and branch, never forced). A tile still running, with a live agent under
   * it, or whose reviewer would go with it or is itself held back, is held back unless the user ticks it, and a tile
   * whose reviewer stays always stays. Refused (`invalidParams`) if a tile is the orchestrator itself, and to the
   * user's side, which removes them itself.
   */
  'orchestrator.askRemove': { params: { token?: string; sessionIds: string[]; timeoutMs?: number; detached?: boolean }; result: RemoveAskResult | RemoveAskLeft };
  /**
   * Hands the orchestrator `from`'s crew (the agents it started) and what it made (notes, lane labels, clocks, shapes,
   * connectors, zones and edges) to the orchestrator `to`, as if `to` had started and made them: `to` may then arrange,
   * edit, remove and close them. The user's side hands over any; an agent hands over its own, or takes over the crew of
   * any agent whose session has ended. `to` must be outside the crew it would get: one of `from`'s crew, or of theirs,
   * would then lead the agent that leads it.
   */
  'orchestrator.handover': { params: { token?: string; from: string; to: string }; result: OrchestratorHandover };
  /** Pauses the agent, as `agent.pause` does, marked as paused by the orchestrator. */
  'orchestrator.pause': { params: { token?: string; sessionId: string }; result: Agent };
  /**
   * Wakes a paused agent, or one a restart stopped, carrying on its conversation (`agent.resume`). Fails with
   * `invalidParams` for one that is neither. `key` names this one wake: a caller that tries again with the same key,
   * its connection dropped, is answered with how the first went, and the agent is never woken twice.
   */
  'orchestrator.wake': { params: { token?: string; sessionId: string; key?: string }; result: Agent };
  /**
   * Makes a flow edge between two agents it reaches, or itself, marked as made by it (`FlowEdge.madeBy`), as
   * `flowEdge.create` makes one. A gate or script condition runs nothing until the user approves it
   * (ADR-0009): an orchestrator can't.
   */
  'orchestrator.addEdge': { params: { token?: string } & OrchestratorEdgeParams; result: FlowEdge };
  /** Deletes a flow edge it, or an agent in its crew, made; a user-side caller any. The user's are the user's. */
  'orchestrator.removeEdge': { params: { token?: string; id: string }; result: null };
  /**
   * Moves a tile (an agent's, a shell's, or a board item) it may move to `place` (`LayoutPlace`), as the board's drag
   * does (`agent.move`, `shell.move`, `item.update`): clear of every other tile and item, by the board's placing rules,
   * its zone growing to hold it. Into any zone, or loose on the board. An agent may move itself: where a tile sits
   * changes nothing about its session.
   */
  'orchestrator.move': { params: { token?: string; target: LayoutTarget } & LayoutPlace; result: LayoutMoved };
  /**
   * Lays out the tiles in a zone (its own by default) that it may move: itself first, then a lane per
   * issue (or a row per role, or state), each agent beside the ones its edges join it to (`board-arrange.ts`). What it
   * may not move (other tiles, notes, cards) stays put, and the rows keep clear of it; the zone then fits what it holds,
   * growing or shrinking. The same board arranges the same way.
   */
  /**
   * Arranges a zone: its crew, and its items where `placements` (the zone's, kind by kind) places them. `placements` given
   * are kept as the zone's, unless `once`; `all` tidies the items the user dragged or turned too, which are otherwise left.
   */
  'orchestrator.arrange': {
    params: { token?: string; zoneId?: string; by?: ArrangeBy; layout?: ArrangeLayout; auto?: boolean; placements?: Partial<ArrangePlacements>; once?: boolean; all?: boolean };
    result: ArrangeResult;
  };
  /** Lays out the whole board: its zones and its loose tiles, never what is in a zone. */
  'orchestrator.arrangeBoard': { params: { token?: string }; result: BoardArrangeResult };
  /**
   * Lays out a huddle's own board, the one its chat `huddle` has (`huddles.ts`, `arrangeHuddleBoard`): the chat,
   * its helpers in a column beside it, the block clear of the notes and cards there, which stay put. Only the tiles'
   * places on that board move (`Agent.huddlePlace`): nothing on the main board, and an arrange of the main board or a
   * zone never moves these. Fails with `invalidParams` when `huddle` is no huddle's chat.
   */
  'orchestrator.arrangeHuddle': { params: { token?: string; huddle: string }; result: HuddleArrangeResult };
  /**
   * A zone (its own by default) as a map: its lanes, where everything is and what is amiss
   * (`ZoneMap`). It moves nothing.
   */
  'orchestrator.map': { params: { token?: string; zoneId?: string }; result: ZoneMap };
  /**
   * The app saying how it draws the board now (`LayoutMeasured`), from its window in front, a moment after what it
   * draws changes: every box drawn other than saved, every agent note's height for its text, and the tiles expanded as
   * it drew them. Each call replaces the last; they are kept in memory only, until the connection closes. Only the
   * connection that serves captures (the app's) may call it. Arrange and the zone map prefer them to estimates.
   */
  'layout.measured': { params: LayoutMeasured; result: null };
  /**
   * A picture of a zone (its own by default), as a PNG (`ZoneScreenshot`): the board as the app draws it
   * (`board`, with every terminal's text hidden), or a plain drawing of the boxes and lines the daemon knows (`lofi`).
   * The app takes it in a hidden window, never moving the user's view. Fails at once with no app open to take it, and
   * after `captureTimeoutMs` with none handed back.
   */
  'orchestrator.screenshot': { params: { token?: string; zoneId?: string; style?: CaptureStyle }; result: ZoneScreenshot };
  /**
   * Makes a group (an unbound zone) marked as made by it, as `zone.addUnbound` does: at `x`, `y` if given (stepped right
   * past any zone or loose tile there, as a new zone is), else beside its own zone; at `DEFAULT_ZONE_SIZE` without a
   * size. No zone in a zone: it never lands inside another.
   */
  'orchestrator.addZone': {
    params: { token?: string; name: string; color?: string; x?: number; y?: number; width?: number; height?: number };
    result: Zone;
  };
  /**
   * Renames, recolours, moves or resizes a group it (or its crew) made; a user-side caller any group. Shrinking past its
   * tiles moves only the ones its edge cuts through, as the board's resize does (`packTiles`), and is refused when they
   * have nowhere to go; it never moves onto another zone.
   */
  'orchestrator.changeZone': {
    params: { token?: string; id: string; name?: string; color?: string; x?: number; y?: number; width?: number; height?: number };
    result: Zone;
  };
  /** Deletes a group it (or its crew) made, as the board's Delete does (`zone.dissolve`): its tiles and notes stay, loose. */
  'orchestrator.removeZone': { params: { token?: string; id: string; ask?: boolean; timeoutMs?: number }; result: ItemDeleteResult };
  /**
   * Sets how a zone (its own by default) lays out what it holds (`ZoneLayoutChoice`), as the zone's Layout
   * menu does: the agent's way to opt a zone into a rule (lanes), shelves or clusters, or back to free. Only a rule moves
   * tiles' saved places: the zone is laid out by it at once.
   */
  'orchestrator.zoneLayout': { params: { token?: string; zoneId?: string; mode: ZoneLayoutChoice }; result: Zone };
  /**
   * Puts the tiles `tiles` (keys, as `Zone.handPlaced` has them) of a zone that keeps a layout rule back under it, and
   * lays the zone out by its rule again. `[]` puts none back: the zone is only laid out again. The board's Put back
   * under the rule, and how the daemon applies a rule as the zone's work changes. Refused for a zone that keeps no rule.
   * `reflow`, the board's Tidy: a rule that keeps where each unit of work went (Spine's columns) lays them out afresh.
   */
  'zone.followRule': { params: { id: string; tiles: string[]; reflow?: boolean }; result: Zone };
  /**
   * The board's Clean up of a Spine zone: lays its bands out afresh, stands each agent's notes and docs at the tail of its
   * band (the lead's at the foot of its column), and folds each finished ticket (every agent ended, or its pull request
   * merged) into the zone's Done line. Never moves a tile placed by hand, an agent the user started, the user's own
   * items, or a note the user edited or dragged. Refused for a zone not on Spine.
   */
  'zone.cleanUp': { params: { id: string }; result: CleanUpResult };
  /** Puts a Clean up back as it was (`CleanUpUndo`, from `zone.cleanUp`), and lays the zone out by its rule again. */
  'zone.undoCleanUp': { params: { id: string; undo: CleanUpUndo }; result: Zone };
  /**
   * Puts a ticket on a zone's Done line (`DoneTicket.key`) back on the board, at the foot of the shortest column as a new
   * one goes, and keeps it out of the next Clean up.
   */
  'zone.putBackDone': { params: { id: string; key: string }; result: Zone };
  /** Folds the finished ticket `sessionId`'s agent works on into the zone's Done line, by hand: one put back, say. */
  'zone.moveToDone': { params: { id: string; sessionId: string }; result: CleanUpResult };
  /**
   * Puts a sticky note (or a text item) of `text` on the board, marked as made by it, at `place` (`LayoutPlace`; in its
   * own zone by default), clear of the tiles and items there, in any zone.
   */
  'orchestrator.addNote': { params: { token?: string; text: string; kind?: NoteKind; color?: string; lines?: number } & LayoutPlace; result: BoardItem };
  /** Changes the text or colour of a note it (or its crew) made; a user-side caller any sticky note or text item. */
  'orchestrator.editNote': { params: { token?: string; id: string; text?: string; color?: string; width?: number; height?: number; lines?: number }; result: BoardItem };
  /** Deletes a note it (or its crew) made; a user-side caller any sticky note or text item. */
  'orchestrator.removeNote': { params: { token?: string; id: string }; result: null };
  /**
   * Deletes a board item of any kind but a running crew's card, as one undoable step on the board (`item.removed`
   * carries its `undo`). An agent deletes one it (or its crew) made; one made by anyone else only with `ask`, which asks
   * the user in a remove ask (`RemoveAsk` of items) and waits up to `timeoutMs` for their answer. A queue with open
   * jobs, a to-do list with open lines or a steps card with open steps is refused unless `force`.
   */
  'orchestrator.deleteItem': { params: { token?: string; id: string; force?: boolean; ask?: boolean; timeoutMs?: number }; result: ItemDeleteResult };
  /**
   * Passes an agent note or a document card to the agent `to`, which then holds it: it goes off the board with that
   * agent, not with the one that wrote it. A document's file is kept by the board if it was in its old holder's
   * worktree. Any agent or a user-side caller passes it, to any agent; never the user's own.
   */
  'orchestrator.passItem': { params: { token?: string; id: string; to: string }; result: BoardItem };
  /**
   * Puts a shape of `shape` with `text` in it on the board (a class's `attributes` and `methods`, a line each, under its
   * name), marked as made by it, placed as `addNote` places a note. It is sized for its text; the board grows it taller
   * if it needs more.
   */
  'orchestrator.addShape': { params: { token?: string } & DiagramShapeFields & { shape: ShapeType; text: string } & LayoutPlace; result: BoardItem };
  /**
   * Draws the Mermaid flowchart or class diagram `mermaid` on the board, each shape and connector marked as made by it:
   * laid out in ranks as Mermaid draws it, and placed as one block where `addNote` places a note. `skipped` is the
   * lines it passed over (styling, notes, and what it could not read).
   */
  'orchestrator.addDiagram': { params: { token?: string; mermaid: string } & LayoutPlace; result: { items: BoardItem[]; connectors: Connector[]; skipped: string[] } };
  /** Changes a shape it (or its crew) made: only the fields given; a user-side caller any shape. */
  'orchestrator.editShape': { params: { token?: string; id: string } & DiagramShapeFields; result: BoardItem };
  /** Deletes a shape it (or its crew) made, and with it every connector joined to it; a user-side caller any shape. */
  'orchestrator.removeShape': { params: { token?: string; id: string }; result: null };
  /**
   * Joins two board items with a connector, marked as made by it: `from` to `to` as `relation` reads (a child to its
   * parent, a whole to its parts), its sides picked from where the two are. Both in zones it may lay out.
   */
  'orchestrator.connect': { params: { token?: string; from: string; to: string } & DiagramConnectorFields; result: Connector };
  /** Changes a connector it (or its crew) made: only the fields given; a user-side caller any connector. */
  'orchestrator.editConnector': { params: { token?: string; id: string } & DiagramConnectorFields; result: Connector };
  /** Deletes a connector it (or its crew) made; a user-side caller any connector. */
  'orchestrator.removeConnector': { params: { token?: string; id: string }; result: null };
  /**
   * Puts a clock on the board (`ClockData` over a new clock's), marked as made by it: one that messages an agent (one it
   * reaches) goes on that agent's tile's left; one that starts a fresh agent goes in a zone (`zoneId`, its own by
   * default). A hand-off's agent must be one it reaches too.
   */
  'orchestrator.addClock': { params: { token?: string; data: Partial<ClockData>; zoneId?: string; template?: string }; result: BoardItem };
  /** Deletes a clock it (or its crew) made; a user-side caller any. */
  'orchestrator.removeClock': { params: { token?: string; id: string }; result: null };
  /** The app's default roles, by name. */
  'orchestrator.roles': { params: { token?: string }; result: DefaultRole[] };
  /**
   * Sets the app's default role `name` (a custom role's name, as `parseRole` reads it), replacing one of the same name
   * in any case; with `zoneId`, that zone's template for the name instead. Fails
   * with `invalidParams` for a built-in role, a bad name, a body over `MAX_ROLE_TEMPLATE_LENGTH`, or one
   * `orchestratorTextRefusal` refuses: it starts other agents' first messages.
   */
  'orchestrator.setRole': { params: { token?: string; name: string; body: string; zoneId?: string }; result: DefaultRole };
  /**
   * Removes the app's default role `name` (read as `setRole` reads it), or with `zoneId` that zone's template for it,
   * scoped as `setRole`. Fails with `invalidParams` when there is none.
   */
  'orchestrator.removeRole': { params: { token?: string; name: string; zoneId?: string }; result: null };
  /**
   * The app's crew prefab library, for every board: the built-ins first, then those saved, by name; and any saved one
   * this release can't read, by name with why, to remove or import again.
   */
  'orchestrator.prefabs': { params: { token?: string }; result: { prefabs: LibraryPrefab[]; unreadable: { name: string; reason: string }[] } };
  /**
   * Saves a crew prefab from its `.crew.json` file's text, checked as `parsePrefab` reads it, to the app's library.
   * A name a prefab already has, in any case, is refused unless `replace`; a built-in's always (save a copy under a
   * name of its own).
   */
  'orchestrator.savePrefab': { params: { token?: string; text: string; replace?: boolean; places?: PrefabPlaces }; result: LibraryPrefab };
  /**
   * Drafts a crew prefab for the user, from its `.crew.json` file's text, checked as `parsePrefab` reads an imported
   * file, with the caller's assumptions (each a line, or a line and the id it is about). The draft is kept until the
   * user opens or deletes it, and `prefabDraft.added` tells the app; nothing is saved, started or changed. At most
   * `MAX_PREFAB_DRAFTS` wait at once. Any agent may call it, for itself.
   */
  'board.draftPrefab': { params: { token: string; text: string; assumptions?: unknown[] }; result: PrefabDraft };
  /** The prefab drafts waiting for the user, oldest first, and any this release can't read, by id with why, to delete. The user's alone. */
  'prefabDraft.list': { params: Record<string, never>; result: { drafts: PrefabDraft[]; unreadable: { id: string; reason: string }[] } };
  /** Opens a draft for the user: the draft, and its drafter closed if it was started only to draft it. It stays a draft until saved or deleted. The user's alone. */
  'prefabDraft.open': { params: { id: string }; result: PrefabDraft };
  /** Deletes a draft, saved or discarded. The user's alone. */
  'prefabDraft.remove': { params: { id: string }; result: null };
  /**
   * Asks an agent to draft a crew prefab from `description`: the agent `drafter` (a session id) by a message, which
   * carries on with its own work after; without, a new agent (Claude, Sonnet) in `zoneId`, which closes once its
   * draft is opened. The user's alone.
   */
  'prefabDraft.describe': { params: { description: string; drafter?: string; zoneId?: string }; result: { sessionId: string; name: string; started: boolean } };
  /**
   * The intake flows, oldest first: a flow board's, or every flow board's. A `zoneId` is refused, with the flow board
   * that zone's flows are on: flows are on flow boards, not zones.
   */
  'intake.list': { params: { boardId?: string; zoneId?: string }; result: { flows: IntakeFlow[] } };
  /** A flow at its latest version, or at `version`, one it was saved at. */
  'intake.get': { params: { id: string; version?: number }; result: IntakeFlow & { limits: IntakeLimitState[] } };
  /**
   * Saves a flow: a new one on flow board `boardId` without `id`, or a new version of flow `id`, whose latest must be
   * `baseVersion` (else a conflict: read it again). The graph is checked whole; an item already running carries on
   * at the version it started on. `intake.updated` tells every client. A `zoneId` is refused, as `intake.list` refuses
   * it. The user's alone.
   */
  'intake.save': { params: { id?: string; boardId?: string; zoneId?: string; baseVersion?: number; name: string; graph: IntakeGraph }; result: IntakeFlow };
  /**
   * Sets a flow's colour (null for its board's) and its sources' and nodes' places, which replace its old ones whole.
   * Neither saves a version. `intake.updated` tells every client. The user's alone.
   */
  'intake.arrange': { params: { id: string; color?: string | null; places?: Record<string, IntakePlace> }; result: IntakeFlow };
  /** A flow board's loose steps: placed, joined to nothing, in no flow. */
  'intake.loose': { params: { boardId: string }; result: IntakeLoose };
  /**
   * Sets a flow board's loose steps and their places, which replace the old ones whole. Every line out names no step
   * (''). `intake.loose` tells every client. The user's alone.
   */
  'intake.setLoose': { params: { boardId: string; graph: IntakeGraph; places: Record<string, IntakePlace> }; result: IntakeLoose };
  /** Deletes a flow, with its versions, items, trails and log. The user's alone. */
  'intake.delete': { params: { id: string }; result: null };
  /** Pauses a flow (items wait, `MAX_INTAKE_WAITING` at most) or resumes it (they run, oldest first). The user's alone. */
  'intake.pause': { params: { id: string; paused: boolean }; result: IntakeFlow };
  /** A flow's items, newest first: `limit` of them (50; 200 at most), those with `status`, received before `before`. */
  'intake.items': { params: { flowId: string; status?: IntakeItemStatus; limit?: number; before?: string }; result: { items: IntakeItemSummary[] } };
  /** An item whole, with its trail: every step it took, in order, and why; and what its outcome made (a huddle, a message, a job). */
  'intake.trail': { params: { itemId: string }; result: { item: IntakeItem; steps: IntakeTrailStep[]; made: IntakeMade[] } };
  /** The flow and item that made a huddle, a message to an agent or a job, by its session id or job id; null for none. */
  'intake.origin': { params: { ref: string }; result: IntakeMade | null };
  /** Every agent and job a flow started, while its item is kept: huddles, agents in place of removed ones, jobs. Never an agent it only messaged. */
  'intake.origins': { params: undefined; result: { origins: IntakeOrigin[] } };
  /** Today's counts of a flow's items: those that came in since local midnight, by where they are now. */
  'intake.counts': { params: { flowId: string }; result: IntakeCounts };
  /**
   * Each flow of a flow board live: its lines' counts in the last hour, where every item is, and its stuck steps, why
   * and since when. `intake.updated` then tells only what changes of it (`live`).
   */
  'intake.live': { params: { boardId: string }; result: { flows: IntakeFlowLive[] } };
  /** A step's last answers, newest first: `limit` of them (50; 200 at most), each with its item's title, why, time and cost. */
  'intake.answers': { params: { flowId: string; nodeId: string; limit?: number }; result: { answers: IntakeStepAnswer[] } };
  /**
   * Lets an item waiting at a limit through it now, once, though the limit is full: it takes a slot as any item through
   * does. Refused for an item not waiting at a limit, and on a paused flow. The user's alone.
   */
  'intake.sendNow': { params: { itemId: string }; result: null };
  /**
   * Lets a held item go on the way its `IntakeLiveItem.way` says, `again` or `on`: past what held it once, and held as
   * any item is by what comes after. `heldAt` and `version` are the item's `since` and its way's `version` as the user
   * saw them. Refused for an item not held or held again since, for a flow saved since or paused, and for one with no
   * way on. The user's alone.
   */
  'intake.ok': { params: { itemId: string; heldAt: string; version: number }; result: IntakeItemSummary };
  /** Marks a held item with no way on (`done`) dealt with: it ends, `routed`, and nothing starts. Refused as `intake.ok` is, but on a paused flow it goes. The user's alone. */
  'intake.done': { params: { itemId: string; heldAt: string; version: number }; result: IntakeItemSummary };
  /** Drops a held item, or one stuck as its destination is gone. Refused for any other. The user's alone. */
  'intake.drop': { params: { itemId: string }; result: IntakeItemSummary };
  /** A flow's log, newest first: `limit` lines (50; 200 at most). */
  'intake.log': { params: { flowId: string; limit?: number }; result: { lines: IntakeLogLine[] } };
  /**
   * A webhook source's address and what it refused. The first call gives it its address and a new secret, kept in the
   * keychain. The user's alone.
   */
  'intake.webhook': { params: { flowId: string; sourceId: string }; result: IntakeWebhook };
  /** A webhook source's secret, to copy into what posts to it; with `rotate`, a new one first, logged. The user's alone. */
  'intake.webhookSecret': { params: { flowId: string; sourceId: string; rotate?: boolean }; result: { secret: string } };
  /** The payloads a webhook source took last, newest first (20 at most). The user's alone. */
  'intake.samples': { params: { flowId: string; sourceId: string }; result: { samples: IntakeSample[] } };
  /** A GitHub or Linear source's cursors, field map and how its polls go. */
  'intake.poll': { params: { flowId: string; sourceId: string }; result: IntakePoll };
  /**
   * A test-fire of a webhook source: its sample `sample` (an id), or a pasted `payload` (JSON text), made into an item
   * by the source's field map and run through the flow as it is now, as `intake.testFire` runs one. The user's alone.
   */
  'intake.webhookTestFire': { params: { flowId: string; sourceId: string; sample?: number; payload?: string }; result: IntakeTestFire };
  /**
   * Drafts an intake flow for the user, from `graph` (checked whole, as `intake.save` checks one) with what the caller
   * assumed (each a line, or a line and the id it is about): a new draft on flow board `boardId` (without, the only flow
   * board; a `zoneId` is refused, as `intake.list` refuses it), or, with `flowId`, a new version of that draft, which only its drafter (or a session on
   * the user's side) may change. Given a live flow's id, it proposes the change instead, replayed on the
   * flow's last items, for the user to apply. Nothing live changes. Any agent may call it, for itself.
   */
  'board.draftIntake': {
    params: { token: string; boardId?: string; zoneId?: string; flowId?: string; name?: string; graph: unknown; assumptions?: unknown[]; why?: string };
    /** `madeBoard`: the flow board a new draft made to go on, as there was none. */
    result: { flow: IntakeFlow; proposal: IntakeProposal | null; madeBoard?: { id: string; name: string } };
  };
  /**
   * Changes one step or source of a flow, by its id: `node` in its place (or added, with an id the flow lacks), or the
   * one with `remove`'s id taken out. A draft takes it as its next version, from its drafter only; a live flow
   * gets it as a proposal, as `board.draftIntake` makes one. Any agent may call it, for itself.
   */
  'board.setIntake': {
    params: { token: string; flowId: string; node?: unknown; remove?: string; why?: string };
    result: { flow: IntakeFlow; proposal: IntakeProposal | null };
  };
  /**
   * Runs one item through a flow (at `version`, else its latest) without doing anything: no outcome runs, nothing is
   * written. The item is `itemId` (any flow's), or `sample` from `sourceId` (the flow's first source without).
   */
  'intake.testFire': { params: { flowId: string; version?: number; itemId?: string; sample?: IntakeItemInput; sourceId?: string }; result: IntakeTestFire };
  /**
   * Replays a change to a flow, `graph`, on the flow's last items, as a proposal is replayed: nothing is done or written,
   * and a quick agent step answers as it did when each came in. With `nodeId`, only how many of them each answer
   * of that step gets on `graph`. A flow's replays run one at a time, this one next. The user's alone.
   */
  'intake.replay': { params: { flowId: string; graph: IntakeGraph; nodeId?: string }; result: IntakeReplay };
  /** Keeps a draft: it goes live, and its drafter closes if it was started only to draft it. The user's alone. */
  'intake.keep': { params: { id: string }; result: IntakeFlow };
  /** Discards a draft, deleting it, and closes its drafter as keeping does. A live flow is refused. The user's alone. */
  'intake.discard': { params: { id: string }; result: null };
  /** Asks a draft's drafter to change it, by a message saying what the user wants. The user's alone. */
  'intake.tweak': { params: { id: string; text: string }; result: { sessionId: string; name: string } };
  /**
   * Asks an agent to draft a flow on flow board `boardId` from `description`: the agent `drafter` (a session id) by a
   * message, or a new agent (Claude, Sonnet) in zone `drafterZoneId`, which closes once its draft is kept or discarded.
   * A `zoneId` is refused, as `intake.list` refuses it. The user's alone.
   */
  'intake.describe': {
    params: { description: string; boardId: string; zoneId?: string; drafter?: string; drafterZoneId?: string };
    result: { sessionId: string; name: string; started: boolean };
  };
  /** The changes waiting on live flows, oldest first: one flow's, or every flow's. */
  'intake.proposals': { params: { flowId?: string }; result: { proposals: IntakeProposal[] } };
  /** Applies a proposed change as the flow's next version, if the flow is still at its base version (else a conflict). The user's alone. */
  'intake.apply': { params: { id: string }; result: IntakeFlow };
  /** Dismisses a proposed change. The user's alone. */
  'intake.dismiss': { params: { id: string }; result: null };
  /** Removes a saved crew prefab. A built-in can't be removed; one with no such name fails. */
  'orchestrator.removePrefab': { params: { token?: string; name: string }; result: null };
  /**
   * Starts a crew from the prefab `name`: the member that starts on the prompt (its builder, or its lead) gets
   * `prompt`, in `zoneId` (the caller's zone without), as `orchestrator.spawn` starts an agent, logs
   * included. A lead's first message lists its crew, for it to start. The members that start at the hand-off are
   * listed in `later`, and the crew (`crew`) starts them at each of its builder's hand-offs. `roundLimit` replaces the prefab's for this crew alone (the prompt box's Stop after).
   */
  'orchestrator.startPrefab': {
    params: {
      token?: string;
      name: string;
      prompt?: string;
      zoneId?: string;
      repo?: string;
      issueId?: string;
      description?: string;
      /** The name of the member that starts on the prompt (its builder, its lead, or a huddle's chat), in place of the prefab's. */
      agentName?: string;
      /** The branch that member works on, as `orchestrator.spawn`'s `branch`. */
      branch?: string;
      /** The branch that one is cut from, as `orchestrator.spawn`'s `baseBranch`: the repo's HEAD without. */
      baseBranch?: string;
      roundLimit?: number;
      /** For a `huddle` prefab, the kind of chat this huddle starts with, in place of the prefab's (`CrewPrefab.huddleChat`). */
      huddleChat?: HuddleChatKind;
      /**
       * The queue item a prefab with a queue input takes its jobs from. Without it, the queue of the crew's zone's own
       * agents; with none there, or several, the start is refused, naming the choice.
       */
      queueId?: string;
    };
    result: PrefabStarted;
  };
  /** The running crews the caller reaches (by their builders), newest first; the one `crewId` names alone if given. */
  'orchestrator.crews': { params: { token?: string; crewId?: string }; result: Crew[] };
  /** Stops a crew's loop: no more reviewers start and no reviews go back. Its agents are left as they are. */
  'orchestrator.stopCrew': { params: { token?: string; crewId: string }; result: Crew };
  /**
   * Another round for a crew stopped at its round limit: its limit goes up by one and the round's reviews go back to
   * its builder, as any other round's.
   */
  'orchestrator.crewRound': { params: { token?: string; crewId: string }; result: Crew };
  /**
   * The user's Go on at a crew's Your OK: what waits there goes on along its lines, with the user's note if they gave
   * one. `input` names the Your OK, when more than one waits. The user's alone: an agent's call is refused.
   */
  'orchestrator.crewGoOn': { params: { crewId: string; input?: string; note?: string }; result: Crew };
  /**
   * The user's Send back at a crew's Your OK: their note goes to the agent whose work waits there, typed at its prompt,
   * and the crew waits for its next hand-off. The user's alone.
   */
  'orchestrator.crewSendBack': { params: { crewId: string; input?: string; note: string }; result: Crew };
  /**
   * The user's Go on without, at a crew's wait-for-all member (`member`) or loop gate: it goes on now with what came,
   * naming what is missing, as at its timeout. The user's alone.
   */
  'orchestrator.crewGoOnWithout': { params: { crewId: string; member: string }; result: Crew };
  /**
   * The user's Restore: puts back in a crew's shared worktree the uncommitted work a member's git may have wiped, from
   * the newest record that holds work the worktree no longer has: each such file, and none changed or new since. The
   * user's alone, while the crew runs.
   */
  'orchestrator.crewRestore': { params: { crewId: string }; result: Crew };
  /**
   * The orchestrators' activity log, newest first: `orchestratorId`'s alone if given, at most `limit`
   * (`DEFAULT_ACTIVITY_LIMIT`) lines, older than the line `before` (an id) if given, for the page after one read. Every
   * connection reads every line.
   */
  'orchestrator.activity': { params: { orchestratorId?: string; limit?: number; before?: number }; result: OrchestratorActivity[] };
  /**
   * Who holds `token`, a session's board token (`AGENT_BOARD_IDENTITY`, ADR-0010). Fails with `BOARD_ERROR.unknownToken`
   * for a token no live session holds. Once it answers, the connection is that session's: it may call only
   * `BOARD_CALLER_METHODS` from then on.
   */
  'board.identify': { params: { token: string }; result: BoardCaller };
  /**
   * Sets the status of the agent holding `token`: only its own. `summary` is trimmed and at most `MAX_STATUS_LENGTH`;
   * `progress` a whole number 0-100, or absent. Fails with `BOARD_ERROR.unknownToken` for an unknown token, and
   * `invalidParams` for a shell's, a blank summary or a bad progress. Makes the connection the session's, as
   * `board.identify` does. With `done`, it also says its work is finished (`Agent.workFinishedAt`). With `character`, it
   * sets the pose its character strikes (`Agent.character`), refusing a word outside its list with the list.
   * With `category`, it sets its work category whole (`Agent.workCategory`, ADR-0024), with a `label` and, for the two
   * that wait on others, a `waitingOn`; `none` clears it. `done` with no category is Done. With `description`, it sets
   * what it is for (`Agent.purpose`), trimmed and at most `MAX_PURPOSE_LENGTH`; '' clears it. Any of these may be left
   * out, but not all.
   */
  'board.setStatus': { params: { token: string; summary?: string; progress?: number; done?: boolean; character?: CharacterSet; description?: string } & WorkCategoryParams; result: Agent };
  /**
   * Records an entry on the sidebar of the agent holding `token` (`Agent.records`): a pull request by its GitHub URL,
   * with its title if known, or a hand-off doc by its path (relative to where the session started, or absolute), which
   * must be a file. With `forOrchestrator`, the doc goes on the orchestrator that started it instead, saying who
   * recorded it. Recording an entry again replaces it, and brings it back if the user deleted it. Fails with
   * `invalidParams` for a shell's token, a URL that names no pull request, a missing file, or `forOrchestrator` from an
   * agent no orchestrator started.
   */
  'board.record': { params: { token: string } & RecordParams; result: AgentRecord };
  /**
   * Takes a pin off the sidebar of the agent holding `token`, or with `forOrchestrator`, one it pinned there off its
   * orchestrator's (never the orchestrator's own, nor another crew member's). The record is gone, not deleted as the
   * user's delete leaves it. A file is named as `board.record` names it, even once it is gone; a note by its label.
   * Fails with `invalidParams` when there is no such pin.
   */
  'board.unpin': { params: { token: string } & PinRef; result: AgentRecord };
  /**
   * Writes the page of the agent holding `token` (`Agent.page`), replacing the one it had: only its own, never its
   * orchestrator's. With `page` null, clears it. Its name is at most `MAX_PAGE_NAME` characters, its icons are from
   * `PAGE_ICONS` and its tones from `PAGE_TONES`; it has 1 to `MAX_PAGE_BLOCKS` blocks. Fails with `invalidParams` for
   * a shell's token, or a page past those, with a block of an unknown kind, or a link to no file or no web page.
   */
  'board.setPage': { params: { token: string; page: PageParams | null }; result: AgentPage | null };
  /** Writes the caller's review page of a pull request, replacing the one it had there; with `clear`, drops it (null). */
  'board.setReview': { params: { token: string } & ReviewParams; result: ReviewPage | null };
  /**
   * The caller answers the user's press of its review page's button: a line of at most `MAX_PRESS_REPLY` characters,
   * a link to what it did (a page on `https://github.com/`, and nowhere else), and whether it did what was asked.
   * Fails with `invalidParams` for a press it doesn't hold, or one already answered.
   */
  'board.reviewReply': { params: { token: string } & ReviewReplyParams; result: ReviewPress };
  /**
   * The agent holding `token` flags that it wants a look (`Agent.flag`): blocked, its work ready for review, or a
   * decision needed. `reason` is one line, at most `MAX_FLAG_LENGTH`; it replaces any flag it had. A crew member's flag
   * goes to its live orchestrator: typed at that one's prompt once it is there, and heard as a `flagged` crew event.
   * `via` names, for an orchestrator's flag, the crew member it passes on. `run` is a shell line the user must run
   * outside the app (`AgentFlag.run`): one line with no control characters, at most `MAX_FLAG_LENGTH`. With `clear`
   * (and no `run`), it drops its flag instead. Only a live agent, from its own session. Fails as `board.setStatus` does.
   */
  'board.needsYou': { params: { token: string; reason?: string; via?: string; run?: string; clear?: boolean }; result: Agent };
  /**
   * Subscribes the agent holding `token` to `kinds` of board event, on top of those it has: as each fires, the daemon
   * wakes it with a message (ADR-0039). Resolves with every kind it is subscribed to now; without `kinds`, only that.
   * Only a live agent, from its own session. Fails with `invalidParams` for a kind there isn't, and for the Captain
   * with `crew-stuck`: what its leads need goes to the user.
   */
  'board.subscribe': { params: { token: string; kinds?: BoardEventKind[] }; result: BoardEventKind[] };
  /** Ends the caller's subscription to `kinds`, or to all without them. Resolves with the kinds left. */
  'board.unsubscribe': { params: { token: string; kinds?: BoardEventKind[] }; result: BoardEventKind[] };
  /** Tells the user something is done (`AgentAlert`): `line` trimmed to one line, `link` an https URL. */
  'board.alert': { params: { token: string; line: string; link?: string }; result: Agent };
  /**
   * The agent holding `token` says it is done for now, waiting on someone else (`line`, at most `MAX_REST_LENGTH`):
   * its tile line becomes `RESTING_PREFIX` and the line, and as its turn ends it is paused as `agent.pause` pauses it,
   * by itself, so anything that wakes a paused agent wakes it. With `DaemonSettings.agentsRest` off, only the line is
   * set (`pauses` false). Refuses, setting nothing, while the user's answer is pending (a permission prompt, a
   * question, a plan or its needs-you flag), while a command or a workflow it started in the background runs, or
   * while a message waits at its prompt; the error's `reason` says which. Fails with `invalidParams` for a caller that isn't a live
   * agent's own session.
   */
  'board.rest': { params: { token: string; line: string }; result: RestResult };
  /**
   * The agent holding `token` hands `payload` over its own outgoing edges, or with `to` over its edge to that
   * agent alone, each as its auto hand-off would go: its conditions checked first, held while any fails, skipped while
   * paused. A manual edge is left for the user to send. Resolves with how it went along each edge, once each is
   * delivered, held, queued or skipped, or after a few seconds of checking. Fails with `invalidParams` for a caller that
   * isn't a live agent's own session, no edge out of it to `to`, or a bad payload. Each edge handed off along is
   * logged (`orchestrator.activity`). Its turn's end then hands off along the others alone. Handing off says its work is
   * finished (`Agent.workFinishedAt`): with no edge out of it and no `to`, that is all it does, and it resolves
   * with none.
   */
  'board.handoff': { params: { token: string; to?: string } & HandoffPayload; result: HandoffOutcome[] };
  /**
   * The live agent holding `token` asks the user `question`, with `options` as buttons and, with `freeText`
   * (always with no options), a reply field, and with `onBoard` put on the board at once, as a steps card beside its tile
   * that it waits on (`ask.toCard`). Resolves once the user answers or skips it, or after `timeoutMs`
   * (`DEFAULT_ASK_WAIT_MS`, at most `MAX_ASK_WAIT_MS`) with no answer. It goes, unanswered, when the connection closes
   * (the harness cancelled the call) or the agent's turn ends. Fails with `invalidParams` for a shell's token, a caller
   * that already asks or waits on a plan, or a bad question. A crew member's question goes to its live orchestrator
   * instead (`SentToOrchestrator`), at once.
   */
  'board.ask': {
    params: {
      token: string;
      question?: string;
      options?: string[];
      freeText?: boolean;
      /** Several questions (1 to `MAX_ASK_QUESTIONS`), stepped through, instead of `question`; each with its own options. */
      questions?: { question: string; options?: string[]; freeText?: boolean }[];
      onBoard?: boolean;
      timeoutMs?: number;
    };
    result: AskResult | SentToOrchestrator;
  };
  /**
   * The live agent holding `token` presents a plan, its next version, and waits for the user to approve it,
   * request changes or reject it, with comments. Kept in its history whatever happens. Resolves with the decision, or
   * `timed-out` after `timeoutMs` (`DEFAULT_PLAN_WAIT_MS`, at most `MAX_ASK_WAIT_MS`); `withdrawn` once the connection
   * closes or its turn ends. Fails as `board.ask` does, and for an empty or too long plan. A crew member's plan goes
   * to its live orchestrator instead (`SentToOrchestrator`), at once, written to `CREW_PLAN_PATH` in its worktree.
   * `path` is the real path of the file it was read from, if it was: the user's approved version is written there.
   * With `onBoard`, the agent's plan card is put beside its tile too, if it has none. With `detached` (the command line's
   * `doc --plan`) nothing waits: it answers at once with the plan (`PlanLeft`), which then outlives the connection and
   * the agent's turns, and its decision, or its timeout, is typed at the agent's prompt once it is ready for it.
   */
  'board.presentPlan': {
    params: { token: string; title: string; body: string; format: PlanFormat; path?: string; onBoard?: boolean; timeoutMs?: number; detached?: boolean };
    result: PlanResult | PlanLeft | SentToOrchestrator;
  };
  /**
   * Answers the agent's question `askId`, ending its wait. For an ask of several questions, answers its question `index`
   * (0 by default) and keeps waiting for `ask.send`, but a skip, which skips the whole ask. Fails with `invalidParams`
   * once it no longer asks it (answered, timed out or gone), once it is on the board (answered on its card), or for an
   * answer it doesn't take: an option it doesn't have, or words to a question without `freeText`.
   */
  'ask.answer': { params: SessionRef & { askId: string; answer: AskAnswer; index?: number }; result: null };
  /**
   * Sends the answers so far of the agent's ask `askId` of several questions, ending its wait: one left unanswered is
   * sent as skipped. Fails with `invalidParams` once it no longer asks it, or once it is on the board.
   */
  'ask.send': { params: SessionRef & { askId: string }; result: null };
  /**
   * Puts the agent's ask `askId` on the board as a steps card beside its tile, holding the answers so far. The agent's
   * call still waits, and the card's Send answers it. Resolves with the card. Fails with `invalidParams` once it no
   * longer asks it, or once it is on the board already.
   */
  'ask.toCard': { params: SessionRef & { askId: string }; result: BoardItem };
  /** The agent's plans, oldest first, with their bodies and decisions. */
  'plan.list': { params: SessionRef; result: Plan[] };
  /**
   * Decides the agent's plan `planId`, while it waits on it. Fails with `invalidParams` once it doesn't (decided, timed
   * out or withdrawn).
   */
  'plan.decide': { params: SessionRef & { planId: string; outcome: PlanOutcome; comments?: string }; result: PlanSummary };
  /**
   * The user saves `body` as their own version of the Markdown plan `planId` the agent waits on: its next version, which
   * the agent then waits on, the decision applying to it. Fails with `invalidParams` once it doesn't wait on that plan,
   * for an HTML plan, and for an empty, too long or unchanged body.
   */
  'plan.edit': { params: SessionRef & { planId: string; body: string }; result: PlanSummary };
  /**
   * The live agent holding `token` shows the user one of its files, Markdown or HTML (by its extension), as a document:
   * a Document tab in its window, and with `onBoard` a card beside its tile too. `path` is absolute. Showing the same file
   * again shows the same document, a card added if asked for and none is there. Returns at once: nothing waits.
   */
  /** `onBoard` in the result: whether a card was put on the board for it, as asked and as `placeDocTiles` allows. */
  'board.showDoc': { params: { token: string; path: string; title?: string; onBoard?: boolean }; result: DocumentSummary & { onBoard: boolean } };
  /**
   * The live agent holding `token` puts a steps card beside its tile: `steps` in order, at most `MAX_STEPS`, of which at
   * most `MAX_STEPS_QUESTIONS` are questions. Its questions are the user's to answer, or, for a crew member, its live
   * orchestrator's, which is flagged. Returns at once: nothing waits, and the answers are typed at the agent's prompt once
   * they are sent. Fails with `invalidParams` for a shell's token, an ended agent, or steps it can't take.
   */
  'board.newSteps': { params: { token: string; title: string; steps: StepDraft[] }; result: BoardItem };
  /**
   * The steps cards the agent holding `token` can read: in its zone, loose, or
   * ones it made, answers or is named on; with `id`, only that one (failing with `outOfScope` if it can't read it), and
   * with `mine` only those with a to-do of its not yet done.
   */
  'board.readSteps': { params: { token: string; id?: string; mine?: boolean }; result: BoardItem[] };
  /**
   * The agent holding `token` changes the steps card `id`: ticks (or with `undo` unticks) a to-do that names it, waits
   * on a step to be told at its prompt once it is done, adds steps to a card it made, answers a question of a set it
   * answers for (a crew member's), sends those answers, or closes a card it made. Fails with `outOfScope` for a card
   * or a step that isn't its to change, and `invalidParams` for a closed card or a change it can't take.
   */
  'board.updateSteps': { params: { token: string; id: string; change: StepsChange }; result: BoardItem };
  /**
   * The user answers the question `stepId` of the steps card `id`, or with null takes their answer back. Fails with
   * `invalidParams` for a set the user doesn't answer, a closed card, a to-do, or an answer the question can't take.
   */
  'steps.answer': { params: { id: string; stepId: string; answer: StepAnswer | null }; result: BoardItem };
  /**
   * The user ticks (or unticks) the to-do `stepId`, one that names the user. The agents waiting on it are told at their
   * prompt. Fails with `invalidParams` for a to-do that names an agent, a question, or a closed card.
   */
  'steps.tick': { params: { id: string; stepId: string; done: boolean }; result: BoardItem };
  /**
   * The user sends the answers of the steps card `id` to its maker, typed at its prompt once it is ready: the first time
   * every answer, then only what changed. Fails with `invalidParams` while a required question is unanswered, with nothing
   * new to send, for a set the user doesn't answer, and for one the user made.
   */
  'steps.send': { params: { id: string }; result: BoardItem };
  /** The live agent holding `token` puts a queue card beside its tile, for agents to take from or, with `audience: 'user'`, for the user. */
  'board.newQueue': { params: { token: string; title: string; audience?: QueueAudience }; result: BoardItem };
  /** The queues the agent holding `token` reads: in its zone and loose ones; none set to No agents. */
  'board.listQueues': { params: { token: string }; result: BoardItem[] };
  /** The queue `id` with its jobs and notes, in order: open ones, then done ones, newest done first. */
  'board.readQueue': { params: { token: string; id: string }; result: QueueView };
  /**
   * The agent holding `token` changes the queue `id`: adds, edits or removes a job or note, takes a job (a lease its
   * session holds until done, dropped, or its session ends), drops one it took, or marks one it took done. Fails with
   * `outOfScope` for a queue it doesn't read, a job another agent holds, or taking from the user's queue.
   */
  'board.changeQueue': { params: { token: string; id: string; change: QueueChange }; result: { item: BoardItem; job: QueueJob | null } };
  /**
   * The orchestrator holding `token` turns the drain of a queue it made on or off: the board starts fresh agents (as an
   * earlier drain of it was set, else its own harness; `most` at once) for its waiting jobs. Fails with `notAllowed` for
   * an agent whose session has ended, and `outOfScope` for a queue another made.
   */
  'board.drainQueue': { params: { token: string; id: string; on: boolean; most?: number }; result: BoardItem };
  /** The versions of the queue's job `job`, newest first. */
  'board.queueHistory': { params: { token: string; id: string; job: string }; result: HistoryVersion<QueueJob>[] };
  /**
   * Adds lines for the user to the caller's to-do list, one a text, making the list under its tile if it has none.
   * Nothing waits on them and no one is told when they are ticked.
   */
  'board.remind': { params: { token: string; text: string[] }; result: { item: BoardItem; added: TodoLine[] } };
  /** The to-do lists the caller reads (in its zone, and loose ones); with `mine`, only its own. */
  'board.readTodos': { params: { token: string; mine?: boolean }; result: BoardItem[] };
  /** The caller ticks, unticks or takes off a line it wrote on its own list. */
  'board.changeTodo': { params: { token: string; change: AgentTodoChange }; result: BoardItem };
  /**
   * The live agent holding `token` makes a whiteboard: a tab in its own huddle (its chat's, for a helper), and on the
   * board too with `onBoard`. One in no huddle has it put on the board beside its tile. Its `itemId` and `huddle` say which.
   */
  'board.newWhiteboard': { params: { token: string; title: string; onBoard?: boolean }; result: Whiteboard };
  /** Every whiteboard, newest change first: those with no place left (`unplacedAt`) too, until they go. */
  'board.listWhiteboards': { params: { token: string }; result: Whiteboard[] };
  /** A whiteboard and everything on it. `id` is its id, `whiteboard:<id>`, either cut short while unique, or its object's `item:<id>`. */
  'board.readWhiteboard': { params: { token: string; id: string }; result: WhiteboardView };
  /**
   * Writes on a whiteboard: `ops` applied whole or not at all, as one change. An edit, a remove or a rename needs `seen`,
   * the last change the writer read. Fails with `conflict` when it edits what someone else changed since.
   */
  'board.changeWhiteboard': { params: { token: string; id: string; seen?: number; ops: WhiteboardOp[] }; result: WhiteboardChanged };
  /** Stores an image (`data`, its bytes in base64) for the `data` of an image to add. One not added soon goes. */
  'board.addWhiteboardImage': { params: { token: string; data: string }; result: ImageRef };
  /**
   * Gives a whiteboard places, or takes one: `tab` in the caller's own huddle (from any other's), `onBoard` beside its
   * tile. What is left out stays. An agent can't leave it with neither.
   */
  'board.placeWhiteboard': { params: { token: string; id: string; tab?: boolean; onBoard?: boolean }; result: Whiteboard };
  /**
   * Draws a whiteboard, or one section of it (an item's id), for the agent holding `token`: the app draws it, as for the
   * user's own exports, so it must be open. Any whiteboard it may read, one at a time for each agent. Nothing is written.
   */
  'board.exportWhiteboard': { params: { token: string; id: string; format: WhiteboardExportFormat; section?: string }; result: WhiteboardDrawing };
  /** The source of the Mermaid or Markdown blocks on a whiteboard, or in one section of it. Needs no app. */
  'board.whiteboardSource': { params: { token: string; id: string; kind: 'mermaid' | 'markdown'; section?: string }; result: { name: string; text: string }[] };
  /** Hands back the drawing a `whiteboard.exportRequested` asked for: only from the connection that was asked. */
  'whiteboardExport.deliver': { params: WhiteboardDrawing & { id: string }; result: null };
  /** Says that drawing can't be made, and why. */
  'whiteboardExport.fail': { params: { id: string; message: string }; result: null };
  /** Undoes a change, leaving alone what was changed since. Fails with `conflict` when that is all of it. */
  'board.undoWhiteboard': { params: { token: string; id: string; change: number }; result: WhiteboardChanged };
  /** A whiteboard's changes, newest first: 100, from before change `before` if given. */
  'board.whiteboardHistory': { params: { token: string; id: string; before?: number }; result: WhiteboardChange[] };
  /** The user makes a whiteboard: a tab of `huddle`, an object at `place`, both or neither. */
  'whiteboard.new': { params: { title: string; huddle?: string; place?: BoardPlace }; result: Whiteboard };
  'whiteboard.list': { params: undefined; result: Whiteboard[] };
  'whiteboard.read': { params: { id: string }; result: WhiteboardView };
  'whiteboard.change': { params: { id: string; seen?: number; ops: WhiteboardOp[] }; result: WhiteboardChanged };
  /**
   * Moves a whiteboard: `huddle` to that huddle's tab (null for none), `place` onto the board there (null for off it).
   * `beside` puts it beside the tile of the huddle it is in, or goes to; one on the board already stays where it is.
   * With `onlyTabOf`, a huddle's chat, one that is no longer only a tab there stays as it is, and is answered so.
   */
  'whiteboard.place': { params: { id: string; huddle?: string | null; place?: BoardPlace | 'beside' | null; onlyTabOf?: string }; result: Whiteboard };
  'whiteboard.undo': { params: { id: string; change: number }; result: WhiteboardChanged };
  'whiteboard.history': { params: { id: string; before?: number }; result: WhiteboardChange[] };
  /** The queue `id` with its jobs, for the user. */
  'queue.read': { params: { id: string }; result: QueueView };
  /** The user changes the queue `id`: as an agent does, except that the user takes nothing, and drops or finishes any job. */
  'queue.change': { params: { id: string; change: QueueChange }; result: { item: BoardItem; job: QueueJob | null } };
  /** The versions of a job, for the user. */
  'queue.history': { params: { id: string; job: string }; result: HistoryVersion<QueueJob>[] };
  /** The user changes the to-do list `id`: any line on it, whoever wrote it. */
  'todo.change': { params: { id: string; change: TodoChange }; result: BoardItem };
  /**
   * The user hands the queue `id`'s waiting job `job` to the idle agent `sessionId` it is for: the job is taken for
   * that agent, and `text` (what the user chose to send, nothing added) is typed at its prompt as the user's message.
   * If the message can't be sent, the job stays waiting.
   */
  'queue.hand': { params: { id: string; job: string; sessionId: string; text: string }; result: { item: BoardItem; job: QueueJob } };
  /** Every job taken now, across the board's queues, with its queue: for the takers' tiles to show. */
  'queue.taken': { params: undefined; result: TakenJob[] };
  /** The document with its text as the file holds it now, line breaks as `\n`. Fails with `invalidParams` for an unknown document. */
  'doc.read': { params: { documentId: string }; result: DocumentContent };
  /**
   * The user saves `text` over a Markdown document: written to its file in the file's own line breaks, and its agent
   * told what changed, typed at its prompt once it is ready for its next message. Fails with `invalidParams` for a
   * document that isn't `editable`, a file gone or made a link since it was shown, and, unless `force`, when the file
   * changed since `baseVersion`, the version the user edited.
   */
  'doc.save': { params: { documentId: string; text: string; baseVersion: number; force?: boolean }; result: DocumentSummary };
  /** The user's comments on a document, typed at its agent's prompt as `doc.save`'s changes are. */
  'doc.comment': { params: { documentId: string; text: string }; result: null };
  /**
   * Moves the agent's tile within its zone, into any other (another repo's, or an unbound one) or out onto the board
   * (`zoneId` null). Only its tile moves. Fails with `invalidParams` for an unknown zone or agent.
   */
  'agent.move': { params: SessionRef & TileMove; result: Agent };
  /**
   * Moves the tile of a huddle's helper, or of the huddle's chat, on that huddle's own board. Its main-board tile stays
   * where it is. Fails with `invalidParams` for an unknown agent or one in no huddle.
   */
  'agent.placeOnHuddle': { params: SessionRef & HuddleBoardPlace; result: Agent };
  /**
   * Every external session agent-board has heard of and not dismissed, live or ended, oldest first. Only reads: the
   * Unsorted group is made when a session first appears, at daemon start, and when a zone change leaves one with no
   * zone (`zone.unbind`, `zone.remove`, `zone.dissolve`), never here.
   */
  'external.list': { params: undefined; result: ExternalSession[] };
  /** Takes an external session off the board. It comes back if its session reports again. */
  'external.dismiss': { params: { id: string }; result: null };
  /**
   * Moves the session's tile within its zone, into any other, or out onto the board (`zoneId` null). Only its tile
   * moves. Fails with `invalidParams` for an unknown session or zone.
   */
  'external.move': { params: { id: string } & TileMove; result: ExternalSession };
  /** What resuming the session in agent-board would mean, for the user to confirm: where, and whether it is safe. */
  'external.resumePlan': { params: { id: string }; result: ExternalResumePlan };
  /**
   * Resumes the session in agent-board, adopting it as an agent with the same session id (Claude with `--resume`, Codex
   * with `codex resume`, or afresh if it can't) in a terminal of `cols` x `rows`. Its tile takes the external tile's
   * place (`position` for one the board slotted into its zone), and its connectors; the external session goes.
   * Fails with `AGENT_ERROR.liveElsewhere` while it may still be running elsewhere, unless `force`, and with
   * `invalidParams` when its folder is gone (for `here`), or it is outside git (for `new-worktree`).
   */
  'external.resume': {
    params: { id: string; where: ExternalResumeWhere; force?: boolean; position?: { x: number; y: number } } & TerminalSize;
    result: Agent;
  };
  /** Whether the global hooks are installed in `~/.claude/settings.json` and `~/.codex/hooks.json`. */
  'externalHooks.status': { params: undefined; result: ExternalHooksStatus };
  /**
   * Installs the global hooks for every harness, or takes them out, beside the user's own hooks. Fails with
   * `invalidParams`, changing nothing, if a hook file isn't valid JSON.
   */
  'externalHooks.setEnabled': { params: { enabled: boolean }; result: ExternalHooksStatus };
  /**
   * Checks a CLI the way onboarding shows it: `claude` and `codex` on the PATH agents start with, `gh` as the trackers
   * run it. Runs its `--version` and its sign-in status; never anything that spends tokens.
   */
  'setup.check': { params: { tool: SetupTool }; result: ToolCheck };
  /** The value the app last saved under `key` (`view.set`), or null. */
  'view.get': { params: { key: string }; result: unknown };
  /**
   * Saves how the app left the board under `key` (1 to 64 characters), such as its viewport: any JSON value up to
   * 64 KiB, kept across restarts. Null forgets the key.
   */
  'view.set': { params: { key: string; value: unknown }; result: null };
  /** How the app draws the board: its tile design, characters and appearance, and the tiles resized or unfolded. */
  'look.get': { params: undefined; result: BoardLook };
  /** Every board, in order, each with this viewer's mute. */
  'boards.list': { params: undefined; result: Board[] };
  /** Every board, in order, by what an agent may know of it: no paths, owner or look (`BoardSummary`). */
  'boards.summary': { params: undefined; result: BoardSummary[] };
  /** Adds a board after the others. Fails with `invalidParams` for a name not 1 to 80 characters or a colour not `#rrggbb`. */
  'boards.create': { params: CreateBoardParams; result: Board };
  /** Changes a board's name, icon, colour or default repo and folder. Fails with `invalidParams` for an unknown board. */
  'boards.update': { params: UpdateBoardParams; result: Board };
  /** Puts the boards in the order of `ids`, which names every board once. */
  'boards.reorder': { params: { ids: string[] }; result: Board[] };
  /** Mutes or unmutes a board, for this viewer only. */
  'boards.setMuted': { params: { id: string; muted: boolean }; result: Board };
  /**
   * Pauses a board, or resumes it. A pause pauses each of its agents as its turn ends, as `agent.pause` would, forcing
   * none: one waiting on the user stays until it is answered. Its clocks skip each fire time until it resumes. A resume
   * wakes the agents the pause paused, and no others, and its clocks fire again from their next fire time.
   */
  'boards.setPaused': { params: { id: string; paused: boolean }; result: Board };
  /** What pausing a board would do now: its agents that pause at once, at their turn's end, or once answered, and its clocks. */
  'boards.pausePreview': { params: { id: string }; result: BoardPausePreview };
  /** Records that the user opened a board: its `lastOpenedAt`, and the board the app opens on next (`lastBoard`). */
  'boards.open': { params: { id: string }; result: Board };
  /**
   * Deletes a board with its zones and items; with `move` or `close`, its agents and shells move or close first
   * (`DeleteBoardParams`). Fails with `BOARDS_ERROR.lastBoard` for the only board, and `BOARDS_ERROR.notEmpty` while an
   * agent or a shell is on it, running or not, unless the call says `move` or `close`.
   */
  'boards.delete': { params: DeleteBoardParams; result: DeleteBoardResult };
  /**
   * Puts back a board an undoable delete has hidden but not yet removed, by its `undo`, and shows it again if it was the
   * one shown. Fails with `invalidParams` once it is gone.
   */
  'boards.undoDelete': { params: { undo: string }; result: Board };
  /**
   * Moves zones (with their tiles and items), agents (with their tabs), shells and items to another board, keeping
   * their places. A tile or item moved without its zone leaves it. Fails with `BOARDS_ERROR.crossesBoards`, moving
   * nothing, when a connector or flow edge would join two boards.
   */
  'boards.moveItems': { params: MoveToBoardParams; result: MoveToBoardResult };
  /**
   * Puts back a recent move by its `undo`: each row's board, zone and place, and the lines it removed. Fails with
   * `BOARDS_ERROR.crossesBoards`, changing nothing and keeping the undo, while a line drawn since would join two boards:
   * it never removes one. Fails with `BOARDS_ERROR.undoGone` once the undo is too old to keep, or was already used.
   */
  'boards.undoMove': { params: { undo: string }; result: UndoMoveResult };
  /** The items on one board, lowest `z` first: the main board's unless `huddle` names a huddle chat's (`ListItemsParams`). */
  'item.list': { params: ListItemsParams | undefined; result: BoardItem[] };
  /** Adds an item on top of the others. Fails with `invalidParams` for an unknown kind or zone, or a size under 1. */
  'item.create': { params: CreateItemParams; result: BoardItem };
  /** Changes an item. Fails with `invalidParams` for an unknown item or zone, or a size under 1. */
  'item.update': { params: UpdateItemParams; result: BoardItem };
  /** Fails with `invalidParams` for an unknown item. */
  /** With `undoable`, its `item.removed` carries what an undo puts back (`ItemUndo`): an agent's delete, which the board records. */
  'item.delete': { params: { id: string; undoable?: boolean }; result: null };
  /** Every clock's status. */
  'clock.list': { params: undefined; result: ClockStatus[] };
  /**
   * Runs the clock now, as its next fire time would: its run goes in its history and its mode applies after it. Its next
   * fire time stays. Its status after: the run, or why it skipped. Fails with `invalidParams` for an unknown clock.
   */
  'clock.runNow': { params: { id: string }; result: ClockStatus };
  /**
   * Adds a clock (`ClockData`, filled in from `template`, by id or name, then from defaults) at `place`: beside an agent's
   * tile, on its left in its zone, or where asked. Fails with `invalidParams` for an unknown agent, zone or template, or
   * data a clock can't have.
   */
  'clock.add': { params: { data: Partial<ClockData>; place: ClockPlace; template?: string }; result: BoardItem };
  /**
   * Sets the clock's only-if script (`ClockData.onlyIf`) to `command`, as it runs now where the clock runs it, or
   * clears it (null). The user's alone: not a board caller's. Fails with `invalidParams` for an unknown clock, an empty
   * or too long command, or a clock with no agent or zone to run it in.
   */
  'clock.setOnlyIf': { params: { id: string; command: string | null }; result: BoardItem };
  /**
   * The caller changes its own clock: the one that messages it, or whose run started it. `result` says what it does
   * now. Fails with `invalidParams` for a caller with no clock, or more than one and none named, and for a clock that
   * isn't its own.
   */
  'clock.self': { params: ClockSelfParams; result: { clock: BoardItem; said: string } };
  /**
   * The caller adds a clock of its own: one that messages it with `prompt` on `cron`, beside its tile, hibernating it
   * after each run or leaving it idle. Fails with `invalidParams` for a cron or prompt a clock can't have.
   */
  'clock.addSelf': { params: { token?: string; cron?: string; prompt?: string; after?: 'hibernate' | 'idle'; conversation?: ClockConversation; template?: string }; result: BoardItem };
  /** Every saved clock template, by name. */
  'clockTemplate.list': { params: { token?: string } | undefined; result: ClockTemplate[] };
  /**
   * Saves a template under `name`, replacing the one of that name (whatever its case). An agent saves as itself, and
   * can't replace another's. Fails with `invalidParams` for data a clock can't have, or an unknown `fromClock`.
   */
  'clockTemplate.save': { params: ClockTemplateSaveParams; result: ClockTemplate };
  /** Removes a template, by id or name: an agent only one it saved. */
  'clockTemplate.remove': { params: { token?: string; template: string }; result: null };
  /** Every connector. */
  'connector.list': { params: undefined; result: Connector[] };
  /** Fails with `invalidParams` for an end that doesn't exist, both ends the same, or a value that isn't allowed. */
  'connector.create': { params: CreateConnectorParams; result: Connector };
  /** Fails with `invalidParams` for an unknown connector or a value that isn't allowed. */
  'connector.update': { params: UpdateConnectorParams; result: Connector };
  /** Fails with `invalidParams` for an unknown connector. */
  'connector.delete': { params: { id: string }; result: null };
  /** Every flow edge. */
  'flowEdge.list': { params: undefined; result: FlowEdge[] };
  /**
   * Fails with `invalidParams` for an agent that doesn't exist, both ends the same, an edge already joining them the
   * same way, or an auto edge that would close a loop of auto edges (agents answering each other for ever).
   */
  'flowEdge.create': { params: CreateFlowEdgeParams; result: FlowEdge };
  /**
   * Changes its rules, its shape, or the agent at an end. Fails as `flowEdge.create` does for an end moved onto
   * itself, an unknown agent or a pair already joined that way, or an auto edge that would close a loop, and with
   * `invalidParams` for a path outside the worktree or a condition missing its command or label. A held hand-off is
   * checked again at once.
   */
  'flowEdge.update': { params: UpdateFlowEdgeParams; result: FlowEdge };
  /** Fails with `invalidParams` for an unknown flow edge. */
  'flowEdge.delete': { params: { id: string }; result: null };
  /**
   * Delivers the edge's payload now, whatever its conditions say, dropping any hand-off it holds: its `from` agent's
   * final message, from the turn it last finished, or its file as it is now. Resolves with the edge and how it went.
   * Fails with `invalidParams` for an unknown edge, or a payload it can't read (no final message, no such file).
   */
  'flowEdge.send': { params: { id: string }; result: FlowEdgeSent };
  /** What the edge would carry now. Fails with `invalidParams` for an unknown edge. */
  'flowEdge.preview': { params: { id: string }; result: FlowPayloadPreview };
  /** What each gate's or script's command on the edge runs now, and whether you approved it. */
  'flowEdge.commands': { params: { id: string }; result: FlowCommandApproval[] };
  /**
   * Approves what one of the edge's commands runs, as `flowEdge.commands` showed it, checking its held hand-off again.
   * Fails with `invalidParams` for a command not on the edge, or one that has changed since (its fingerprint differs).
   * The approval is bound to the edge's sender session and its worktree: it fails if the sender is not `from` (the one
   * the user looked at it for, if given), or changes while it is checked, and holds only while the edge has that sender.
   */
  'flowEdge.approve': { params: { id: string; command: string; fingerprint: string; from?: string }; result: FlowEdge };
  /** Drops the hand-off the edge holds and the delivery it queued, and any copy of them. */
  'flowEdge.drop': { params: { id: string }; result: FlowEdge };
  /** What the edge last delivered, while the daemon remembers it; null before its first delivery, or since a restart. */
  'flowEdge.lastPayload': { params: { id: string }; result: FlowDeliveredPayload | null };
  'settings.get': { params: undefined; result: DaemonSettings };
  /**
   * The agents whose conversations hold every word of `query`, the latest match first: how many of their messages did,
   * and the words around the latest few. None while Settings' `searchChats` is off, or for a query under three letters.
   */
  'chats.search': { params: { query: string }; result: ChatSearchResult };
  /** Empties the conversation index and reads every agent's conversation into it again, while `searchChats` is on. */
  'chats.clearIndex': { params: undefined; result: { ok: true } };
  /**
   * The disk the agents' own worktrees take, and those of merged pull requests still there, with why. Measured in the
   * background, a folder at a time: a call starts that when the last one is over a minute old, and answers with what is
   * known so far (`measuring`).
   */
  'worktree.usage': { params: undefined; result: WorktreeUsage };
  /** Changes the settings given. Keeping only paths drops the copies held now. */
  'settings.set': { params: SettingsChange; result: DaemonSettings };
  /**
   * Where notifications go and what waits. With `banners`, the calling connection draws this Mac's banners from now on:
   * it is sent `notice.show` for the events that go to them. Asking again changes nothing.
   */
  'notices.get': { params: { banners?: 'by-switch' } | undefined; result: NoticesView };
  /** Where an event goes, by channel id, and whether it waits for quiet hours to end: only what is given changes. */
  'notices.setEvent': { params: { event: NoticeEvent; channels?: string[]; inQuietHours?: NoticeRoute['inQuietHours'] }; result: NoticesView };
  /** Sets quiet hours: only what is given changes. What waits goes out as they end, or as they are turned off. */
  'notices.setQuietHours': { params: Partial<QuietHours>; result: NoticesView };
  /** Tries a channel again now, one that was refused too. Fails with `invalidParams` for an unknown channel. */
  'notices.retry': { params: { channelId: string }; result: NoticesView };
  /** Drops everything that waits for a channel, or the one with `id`. Fails with `invalidParams` for an unknown channel. */
  'notices.drop': { params: { channelId: string; id?: string }; result: NoticesView };
  /** Adds a channel, and sends it the `events`, all at once. The user is told of it by a banner whatever their settings. */
  'notices.addChannel': { params: { channel: NewNoticeChannel; events: NoticeEvent[] }; result: NoticesView };
  /**
   * Changes a channel, which the user is told of too. `events` says of each event it names whether the channel is sent it,
   * saved with the rest or not at all: no other event, channel or switch changes, as they can with `notices.setEvent`.
   */
  'notices.updateChannel': { params: { channelId: string; events?: Partial<Record<NoticeEvent, boolean>> } & NoticeChannelChange; result: NoticesView };
  /** Removes a channel with its secret, what waits for it, and its place in every event. */
  'notices.removeChannel': { params: { channelId: string }; result: NoticesView };
  /** Sends a few fixed words, to try what is typed (`channel`), or a saved channel with what is typed over it. Nothing is saved. */
  'notices.test': { params: { channel: NewNoticeChannel } | ({ channelId: string } & NoticeChannelChange); result: NoticeTestResult };
  /** The newest plan usage reading. */
  'usage.get': { params: { token?: string } | undefined; result: UsageReading };
  /**
   * The accounts agents run on, each CLI's first one first, removed ones among them. It names them and never says where
   * their config is.
   */
  'account.list': { params: { token?: string } | undefined; result: Account[] };
  /** The models offered for each harness now, and the reasoning efforts each takes: Codex's from its own list. */
  'harness.models': { params: undefined; result: HarnessModels };
  /**
   * Xcode's simulators, from `simctl list`, booted ones first. On a Mac without Xcode (or not a Mac) `xcode` is
   * `missing` and the list is empty: nothing fails.
   */
  'simulators.list': { params: undefined; result: SimulatorsState };
  /**
   * Boots a simulator with `simctl boot`. One already booted (or booting) is no error. A device's boots and shutdowns
   * run one at a time, in the order asked: a boot asked while one is under way joins it. Fails with `SIMULATOR_ERROR`
   * codes.
   */
  'simulators.boot': { params: { udid: string }; result: SimulatorsState };
  /**
   * Shuts a simulator down with `simctl shutdown`, then lets go of every want of its screen. One already shut down (or
   * shutting down) is no error. Ordered with the device's boots, as `simulators.boot` says.
   */
  'simulators.shutdown': { params: { udid: string }; result: SimulatorsState };
  /**
   * `holder` (a tile, say) on this connection wants a booted simulator's screen: the stream host starts with the first
   * such want and stops when the last is let go (`simulators.release`, a shutdown, or the connection closing). Wants
   * are held by connection and holder, so two tiles on one connection are two wants; the same holder asking again is
   * no second want. Refused (`notBooted`) for a device that isn't booted. `url` is its MJPEG stream while it is
   * `live`, else null.
   */
  'simulators.stream': { params: { udid: string; holder: string }; result: SimulatorStream };
  /**
   * Tries a view-only device's live screen again: starts the stream host afresh, once, and goes back to `live` if a
   * frame arrives. Until then, and if none does, its screenshots go on. Asked again meanwhile, it joins the first.
   */
  'simulators.tryLive': { params: { udid: string }; result: SimulatorStream };
  /** `holder` on this connection no longer wants the simulator's screen. Letting go of one never asked for is no error. */
  'simulators.release': { params: { udid: string; holder: string }; result: null };
  /**
   * Sends a touch, button, key, scroll or rotation to a streaming simulator. It waits, up to a limit, until the
   * simulator's screen has a size: input sent before then is lost.
   */
  'simulators.input': { params: { udid: string; input: SimulatorInput }; result: null };
  /**
   * Saves a PNG of a booted simulator's screen with `simctl io screenshot`, where the Simulator app saves its own
   * screenshots (its Desktop by default), and says where it went. Refused (`notBooted`) for a device that isn't booted.
   */
  'simulators.screenshot': { params: { udid: string }; result: { path: string } };
  /**
   * Puts a simulator that is a tab in agent `sessionId`'s window on the board as a tile, right of that agent's huddle and
   * remembering it (`SimulatorItemData.huddle`). The tab stays in the window. A tile of the user's that shows the device
   * on that board already stays where it is, and is that huddle's from now on; one on another board or on a huddle's own,
   * or out from another huddle, goes. Fails with `invalidParams` for an agent or a tab there isn't.
   */
  'simulators.putOnBoard': { params: { udid: string; sessionId: string }; result: BoardItem };
  /**
   * Takes the tile of a simulator put on the board from a huddle, any huddle, off it and shows the simulator in the
   * window of agent `sessionId`'s huddle, with a tab put back if it was closed meanwhile. No such tile is no error.
   * Refused (`notBooted`) for a device that is off, whose tab wouldn't stay.
   */
  'simulators.bringBack': { params: { udid: string; sessionId: string }; result: null };
  /** Every implementer's review rounds, by implementer and round. */
  'review.list': { params: undefined; result: ReviewRound[] };
  /**
   * The reviews the daemon keeps, by branch and round: every one, or those of the branch `sessionId` works on or
   * reviews.
   */
  'keptReview.list': { params: { sessionId?: string } | undefined; result: KeptReview[] };
  /** The review pages agents wrote (`board.setReview`), every agent's or one's, oldest first. */
  'reviewPage.read': { params: { sessionId?: string } | undefined; result: ReviewPage[] };
  /**
   * The user presses a button of an agent's review page: the agent is sent a message naming the button, the finding
   * and the note (never the page's text), as a `send` reaches it (kept until a busy agent's turn ends, waking a paused
   * one), and the press is kept on the page. Fails with `invalidParams` for an ended agent, a button the page doesn't
   * have, or a press of the same button still sent or queued. The app never posts to GitHub: the agent does what it asks.
   */
  'reviewPage.press': { params: ReviewPressParams; result: ReviewPress };
  /**
   * Starts the implementer's next review round: spawns a reviewer on a branch from its branch's tip, in its harness,
   * told to review its diff and reply with the review doc only. Fails with `invalidParams` for an unknown agent, a
   * reviewer, an implementer with a round still under review, or one that has had its `reviewCap` rounds.
   */
  'review.start': { params: { sessionId: string } & Partial<TerminalSize>; result: ReviewRound };
  /**
   * Sends the round's doc to its implementer as its next message, headed as a hand-off from its reviewer, relaunching
   * an ended implementer. Fails with `invalidParams` for a round with no doc, or when the implementer can't take it now
   * (it is still working, or waiting for you), saying why.
   */
  'review.send': { params: { id: string }; result: ReviewRound };
  /** Dismisses the round: deletes its reviewer and that one's worktree, keeping the doc. */
  'review.dismiss': { params: { id: string }; result: ReviewRound };
  /**
   * Squash-merges the implementer's open pull request with gh. Only from its latest round, once that approves with no
   * open blocker, and the PR's checks pass (or it has none); fails with `invalidParams` saying which isn't so.
   */
  'review.merge': { params: { id: string }; result: Agent };
  /** Sets how many review rounds the implementer may have, 1 to `MAX_REVIEW_CAP`. */
  'review.setCap': { params: { sessionId: string; cap: number }; result: Agent };
  /**
   * Reads a pull request whole for its PR tab with gh: its description, checks, changed files with
   * their diffs, reviews and comments, and whether the user may merge or approve it. Fails with
   * `TRACKER_ERROR.unavailable` when GitHub can't be reached or its rate limit is reached, `TRACKER_ERROR.unauthorized`
   * when gh isn't logged in, and `invalidParams` for anything GitHub refuses, such as an unknown pull request.
   */
  'pullRequest.details': { params: PullRequestRef; result: PullRequestDetails };
  /**
   * The open pull requests of the repos the board's zones and agents work in, by anyone, through the user's own gh
   * login: each once, by repo and newest first within one, each marked with whether a review is asked of the gh user by name. A
   * repo GitHub can't be asked about is left out; fails as `pullRequest.details` does only when none could be. Read
   * again at most every half minute.
   */
  'pullRequest.search': { params: undefined; result: OpenPullRequest[] };
  /**
   * Approves the pull request as the gh user at `headCommit`, the commit the user saw, refusing with `invalidParams` if
   * its head has moved on since; then reads it again. Fails as `pullRequest.details` does.
   */
  'pullRequest.approve': { params: PullRequestRef & { headCommit: string }; result: PullRequestActed };
  /**
   * Squash-merges the pull request while its head is still `headCommit`, the commit the user saw, so nothing pushed
   * since is merged; then reads it again. One a merge gate guards (`gatedBy`) whose gate hasn't passed on `headCommit`
   * is refused with `invalidParams` unless `pastGate`, the user's confirmation that they merge past it.
   * Fails as `pullRequest.details` does.
   */
  'pullRequest.merge': { params: PullRequestRef & { headCommit: string; pastGate?: boolean }; result: PullRequestActed };
  /** Every agent's latest merge gate run, one per agent that has run its gate. */
  'gate.list': { params: undefined; result: GateRun[] };
  /**
   * What the agent's gate buttons need: its latest run, its zone's gate command, the commit its worktree is at (null
   * when it has none, or its worktree is gone), and how many files there are uncommitted. Fails with `invalidParams` for
   * an unknown agent.
   */
  'gate.status': { params: SessionRef; result: GateStatus };
  /**
   * Runs the gate command of the zone of the agent's repo in its worktree, through `sh -c`, in a process group
   * of its own, replacing its last run; resolves as it starts, and `gate.updated` follows its steps (ADR-0013). The
   * user's alone, never an agent's. Fails with `invalidParams` for an unknown agent, one whose zone has no gate command,
   * one whose worktree is gone or has no commit, or one whose gate is already running.
   */
  'gate.run': { params: SessionRef; result: GateRun };
  /** Stops the agent's gate, its whole process group; the run ends `stopped`. Nothing happens if none is running. */
  'gate.stop': { params: SessionRef; result: null };
  /**
   * A piece of the agent's latest run's log, kept under the data dir per agent and commit: a step's (its own lines, or
   * the file it named), or with no `step` the whole output. From byte `since` on, else the last part; `next` is where to
   * read on from. Fails with `invalidParams` for an agent that has no run, or a step it hasn't.
   */
  'gate.log': { params: SessionRef & { step?: string; since?: number }; result: GateLog };
  /**
   * Opens a pull request of the agent's branch: pushes it, then has gh make one, titled after its issue
   * (or its name), described from the repo's pull request template filled from its worktree's `.agent-board/handover.md`
   * with the gate table (in a zone with a gate), and `Fixes` its issue. It pushes the commit checked, not whatever the
   * branch is at by then. Fails with `invalidParams` when anything is uncommitted, when in a zone with a gate the gate hasn't
   * passed on its head (`openPullRequestBlocked`), when the worktree isn't on its branch, or when it has an open pull
   * request already.
   */
  'gate.openPullRequest': { params: SessionRef; result: PullRequest };
  /**
   * The agent whose tile holds `token` opens a pull request of its own branch as `gate.openPullRequest` does, always as
   * a draft: marking it ready, running the gate and merging stay the user's. Fails with `invalidParams` for any
   * token but an agent's own session's (a shell's is the user's, who has Open PR), and as `gate.openPullRequest` does.
   */
  'board.openPullRequest': { params: { token: string }; result: PullRequest };
  /**
   * Squash-merges the agent's pull request `number` while its head is `headCommit`, only if GitHub's checks
   * are green and, in a zone with a gate command, its gate passed on that commit (`mergeBlocked`, checked again here),
   * then cleans up as `cleanup` says: its worktree and branch only while the worktree is still at `headCommit` with nothing
   * uncommitted, so no work that wasn't merged is lost.
   * Fails with `invalidParams` saying why when it may not merge; once merged, a clean-up step that fails is reported in
   * `GateMerged.failed`, never as a failure.
   */
  'gate.merge': { params: SessionRef & { number: number; headCommit: string; cleanup: GateCleanup }; result: GateMerged };
  /**
   * Pastes the failing step's last lines at the agent's prompt as one bracketed paste, sending nothing: checked
   * as it writes, so never into a pending permission prompt, nor an agent that has ended. Fails with `invalidParams` then,
   * and for an agent whose latest run didn't fail at `step`.
   */
  'gate.sendFailure': { params: SessionRef & { step: string }; result: null };
  /**
   * Takes the image file at `path` into the image store, content-addressed, and resolves with its reference for an
   * image item. The file must be in the data dir's `images/incoming` folder; it is moved away. A copy already stored
   * is kept once. Fails with `invalidParams` for a file over `MAX_IMAGE_BYTES` or not a PNG, JPEG, GIF or WebP.
   */
  'image.import': { params: { path: string }; result: ImageRef };
  /**
   * Takes the file at `path` as `image.import` does, checked the same, and keeps a copy in `PASTED_IMAGES_DIR` for an
   * agent to read; resolves with where.
   */
  'image.paste': { params: { path: string }; result: { path: string } };
  /**
   * Ask Claude about a selection: keeps its picture and diagram in a folder of their own, starts an agent with them in
   * its first message, and once its first turn finishes puts its final message on the board as an agent note at
   * `note`, joined to the selection by an arrow, with any suggested edits on it. Never sent unless the user asks. Fails
   * with `invalidParams` for a picture that isn't a PNG in `images/incoming`, or a diagram too large to send.
   */
  'selection.ask': { params: AskSelectionParams; result: Agent };
  /**
   * The Captain (ADR-0019): the board's master, live or ended, or, with none, starts one loose on
   * the board left of the zones, in a folder of its own with no repo, with the master's prompt as its first message.
   * The app's alone: a board token's connection is refused it.
   */
  'master.start': { params: StartMasterParams; result: Agent };
  'tracker.status': { params: { provider: TrackerProvider }; result: TrackerStatus };
  /**
   * Checks the credential (an API key or OAuth token) with the tracker, then keeps it in the OS keychain, never in
   * the database. Resolves with the scopes it can see. Fails with `TRACKER_ERROR.unauthorized` if refused, and with
   * `invalidParams` for GitHub, which uses gh's own login and never has a credential.
   */
  'tracker.connect': { params: { provider: TrackerProvider; credential: string }; result: TrackerScope[] };
  /** Deletes the tracker's credential from the keychain. Zones keep their tracker settings. */
  'tracker.disconnect': { params: { provider: TrackerProvider }; result: null };
  /**
   * The teams (or repos) the tracker's credential can see. For GitHub, the 100 repos most recently pushed to; a zone
   * can be bound to any other repo gh can see.
   */
  'tracker.scopes': { params: { provider: TrackerProvider }; result: TrackerScope[] };
  /**
   * The scope's open projects, most recently updated first, for a tracker that has them (Linear). `invalidParams` for
   * one that has none, and `TRACKER_ERROR.notConnected` before `tracker.connect`.
   */
  'tracker.projects': { params: { provider: TrackerProvider; scope: string }; result: TrackerProject[] };
  /**
   * The zone's open issues, most recently updated first; or, with a non-blank `query`, the issues matching it. Only
   * those of the pick's project and milestone (`IssuePick`): a project zone lists its own project's unless widened.
   */
  'tracker.issues': { params: { zoneId: string; query?: string } & IssuePick; result: TrackerIssue[] };
  /**
   * What the zone's issue picker can be narrowed to: its scope's open projects, each with its milestones, and
   * milestones outside any project. GitHub's projects need gh's `read:project` scope: without it, `missing` says so
   * and there are only the repo's milestones. Empty for a tracker that has neither.
   */
  'tracker.issueFilters': { params: { zoneId: string }; result: IssueFilters };
}

/** Error codes for agent methods, outside JSON-RPC's reserved range. */
export const AGENT_ERROR = {
  /** Deleting would lose work; ask the user, then retry with `force`. */
  unsavedWork: -32010,
  /**
   * The new worktree has Codex config of its own, so Codex will ask the user to review its hooks along with
   * agent-board's. The message says so; ask the user, then retry with `allowProjectCodexConfig`.
   */
  projectCodexConfig: -32011,
  /** The permission prompt was settled elsewhere or timed out; the agent's terminal may still ask. */
  permissionGone: -32012,
  /** The shell an ended agent's pane dropped into is running something; ask the user, then retry with `force` (a delete: without `undoable`). */
  shellBusy: -32013,
  /** The external session may still be running in another terminal; ask the user, then retry with `force`. */
  liveElsewhere: -32014,
} as const;

/** Errors of the `boards.*` methods (ADR 0030). */
export const BOARDS_ERROR = {
  /** The board is the only one: there is always a board to be on. */
  lastBoard: -32030,
  /** Agents or shells are on the board: move or close them first. */
  notEmpty: -32031,
  /** The move, or its undo, would leave a connector or a flow edge joining two boards. */
  crossesBoards: -32032,
  /** The move would take or remove other than its `expect` said: what is on the board changed since its dry run. */
  changed: -32033,
  /** The move's undo is too old to keep, or was already used: trying it again fails the same way. */
  undoGone: -32034,
} as const;

/** Errors of the `board.*` methods, which the agent-facing CLI and MCP call (ADR-0010). */
export const BOARD_ERROR = {
  /** No live session holds the board token: it is wrong, or its session has ended. */
  unknownToken: -32020,
  /**
   * The connection presented a board token, and the method isn't one of `BOARD_CALLER_METHODS`; or it is an
   * orchestrator method, and the token's agent's session has ended.
   */
  notAllowed: -32021,
  /** An agent acted on itself, or did what only the user may (removing a tile it didn't start, unasked). */
  outOfScope: -32022,
  /** What a whiteboard's writer would change was changed by someone else since it last read it: read it again. */
  conflict: -32023,
} as const;

/**
 * What a connection that has presented a session's board token (`board.identify`, `board.setStatus`) may call: the
 * board's reads, its own status, records and hand-offs, and asking the user a question or presenting a plan (ADR-0014); nothing
 * that starts, steers, answers for or stops a session, or changes a setting (ADR-0010). A connection that never presents one is the user's, with the whole API.
 */
export const BOARD_CALLER_METHODS: ReadonlySet<DaemonMethod> = new Set<DaemonMethod>([
  'daemon.health',
  'zone.list',
  'agent.list',
  'agent.starts',
  'agent.refreshBranches',
  'shell.list',
  'flowEdge.list',
  'item.list',
  'clock.list',
  // Only its own clock, which messages it or started it: its mode, or off (ADR-0017).
  'clock.self',
  'clock.addSelf',
  // Templates are shared by every zone; an agent removes only those it saved.
  'clockTemplate.list',
  'clockTemplate.save',
  'clockTemplate.remove',
  'connector.list',
  'keptReview.list',
  // Each board's id, name, muted, paused and open, so an agent can name one (`new --board`) and see where its lists
  // stop; not `boards.list`, whose records hold the boards' paths and owner.
  'boards.summary',
  'board.identify',
  'board.setStatus',
  'board.record',
  'board.unpin',
  'board.setPage',
  'board.setReview',
  'board.reviewReply',
  'board.needsYou',
  // Only its own: what wakes the caller itself.
  'board.subscribe',
  'board.unsubscribe',
  'board.alert',
  // Only its own pause, as its own turn ends: the pause path's guards hold.
  'board.rest',
  'board.handoff',
  'board.ask',
  'board.presentPlan',
  'board.showDoc',
  'board.newSteps',
  'board.readSteps',
  'board.updateSteps',
  'board.newQueue',
  'board.listQueues',
  'board.readQueue',
  'board.changeQueue',
  'board.queueHistory',
  'board.newWhiteboard',
  'board.listWhiteboards',
  'board.readWhiteboard',
  'board.changeWhiteboard',
  'board.addWhiteboardImage',
  'board.placeWhiteboard',
  'board.undoWhiteboard',
  'board.whiteboardHistory',
  'board.exportWhiteboard',
  'board.whiteboardSource',
  'board.remind',
  'board.readTodos',
  'board.changeTodo',
  'board.openPullRequest',
  // Only a draft for the user to open: nothing saved, started or changed.
  'board.draftPrefab',
  // Intake flows to read, an item to run through one with nothing done, and a draft or a change for the user to keep:
  // a live flow only the user changes.
  'intake.list',
  'intake.get',
  'intake.items',
  'intake.trail',
  'intake.origin',
  'intake.counts',
  'intake.log',
  'intake.proposals',
  'intake.testFire',
  'board.draftIntake',
  'board.setIntake',
  'orchestrator.activity',
  'usage.get',
  'account.list',
  'harness.models',
]);

/**
 * The orchestrator methods (ADR-0011): a board token's connection reaches them too, and each refuses unless the
 * token's agent is in its own live session, checked at every call.
 */
export const ORCHESTRATOR_METHODS: ReadonlySet<DaemonMethod> = new Set<DaemonMethod>([
  // A queue's drain starts agents: only an orchestrator turns on its own (ADR-0011), as the maintainer's answer 10 has it.
  'board.drainQueue',
  'orchestrator.spawn',
  'orchestrator.send',
  'orchestrator.setStatus',
  'orchestrator.rename',
  'orchestrator.wait',
  'orchestrator.read',
  'orchestrator.interrupt',
  'orchestrator.setEffort',
  'orchestrator.pinExpanded',
  'orchestrator.setWatches',
  'orchestrator.setNewAgentsOn',
  'orchestrator.giveRole',
  'orchestrator.continueOnCredits',
  'orchestrator.restart',
  'orchestrator.pause',
  'orchestrator.wake',
  'orchestrator.close',
  'orchestrator.askRemove',
  'orchestrator.handover',
  'orchestrator.addEdge',
  'orchestrator.removeEdge',
  'orchestrator.move',
  'orchestrator.arrange',
  'orchestrator.arrangeBoard',
  'orchestrator.arrangeHuddle',
  'orchestrator.map',
  'orchestrator.screenshot',
  'orchestrator.addZone',
  'orchestrator.changeZone',
  'orchestrator.removeZone',
  'orchestrator.zoneLayout',
  'orchestrator.addNote',
  'orchestrator.editNote',
  'orchestrator.removeNote',
  'orchestrator.deleteItem',
  'orchestrator.passItem',
  'orchestrator.addShape',
  'orchestrator.addDiagram',
  'orchestrator.editShape',
  'orchestrator.removeShape',
  'orchestrator.connect',
  'orchestrator.editConnector',
  'orchestrator.removeConnector',
  'orchestrator.addClock',
  'orchestrator.removeClock',
  'orchestrator.roles',
  'orchestrator.setRole',
  'orchestrator.removeRole',
  'orchestrator.prefabs',
  'orchestrator.savePrefab',
  'orchestrator.removePrefab',
  'orchestrator.startPrefab',
  'orchestrator.crews',
  'orchestrator.stopCrew',
  'orchestrator.crewRound',
]);

/** Most of a file `orchestrator.read` returns. */
export const MAX_ORCHESTRATOR_READ_BYTES = 256 * 1024;

/** Lines `orchestrator.activity` returns without a limit, and at most. */
export const DEFAULT_ACTIVITY_LIMIT = 100;
export const MAX_ACTIVITY_LIMIT = 1_000;

/** Whether `value` is a status's progress: a whole percentage, 0 to 100. */
export function isStatusProgress(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;
}

/** A status as one line: `Moving session ids to the daemon · 40%`. */
export function statusLine(status: Pick<AgentStatus, 'summary' | 'progress'>): string {
  return status.progress === null ? status.summary : `${status.summary} · ${status.progress}%`;
}

/**
 * What an approve or merge answers once it is done: the pull request as it is now, or, when reading it
 * again failed, why: the action itself still happened.
 */
export type PullRequestActed = { details: PullRequestDetails } | { readError: string };

/** What `gate.status` answers. */
export interface GateStatus {
  run: GateRun | null;
  command: string | null;
  head: string | null;
  /** The branch the worktree has checked out, or null for a detached HEAD (or no worktree). */
  branch: string | null;
  uncommitted: number;
}

/** A piece of a gate log (`gate.log`). */
export interface GateLog {
  text: string;
  /** The byte to read on from. */
  next: number;
  /** Set when `since` was past the log's end, as when the run started again: `text` is from its start. */
  reset?: true;
}


/** What `gate.merge` answers once merged: each clean-up step done, and each that failed with why. */
export interface GateMerged {
  done: (keyof GateCleanup)[];
  failed: { step: keyof GateCleanup; why: string }[];
}

/** Sent to every client when an agent's gate run starts, a step of it starts or ends, or it ends. */
export interface GateUpdatedEvent {
  type: 'gate.updated';
  run: GateRun;
}

/**
 * Error codes for tracker calls. A tracker refusing a request for a reason of its own (an unknown issue or team) is
 * `invalidParams`.
 */
export const TRACKER_ERROR = {
  /** The tracker has no credential yet: ask for one and `tracker.connect`. */
  notConnected: -32020,
  /** The tracker refused the credential. */
  unauthorized: -32021,
  /** The tracker could not be reached. */
  unavailable: -32022,
} as const;

/** Error codes for simulator calls. A malformed udid or input is `invalidParams`. */
export const SIMULATOR_ERROR = {
  /** Xcode isn't installed, or this isn't a Mac: there are no simulators. */
  noXcode: -32050,
  /** No simulator has that udid. */
  unknownDevice: -32051,
  /** The simulator isn't booted, so it has no screen to stream or send input to. */
  notBooted: -32052,
  /** No one is streaming the simulator, or its stream host is broken, so input has nowhere to go. */
  notStreaming: -32053,
  /** `simctl`, or the stream host, failed or took too long. The message says which. */
  failed: -32054,
} as const;

export type DaemonMethod = keyof DaemonMethods;

/** Calls one of the daemon's own methods, as the app would. */
export type DaemonCall = <M extends DaemonMethod>(method: M, params: DaemonMethods[M]['params']) => Promise<DaemonMethods[M]['result']>;

/** A harness hook call that passed token auth, attributed to its session. */
export interface HookEvent {
  type: 'hook';
  sessionId: string;
  /** The payload's `hook_event_name`, e.g. `Stop`. */
  event: string;
  payload: Record<string, unknown>;
}

/**
 * Sent to a client when it attaches, or catches up after falling behind: the session's scrollback and screen, as
 * terminal output that redraws them on a reset terminal. A large snapshot continues in the `session.output` events
 * that follow it.
 */
export interface SessionSnapshotEvent {
  type: 'session.snapshot';
  sessionId: string;
  data: string;
  cols: number;
  rows: number;
}

/** Terminal output, sent to the clients attached to the session. */
export interface SessionOutputEvent {
  type: 'session.output';
  sessionId: string;
  data: string;
}

/** Sent to every client when a session's process ends. */
export interface SessionExitedEvent {
  type: 'session.exited';
  sessionId: string;
  session: SessionInfo;
}

/** Sent to every client when an agent is spawned or changes: its state, its subagents or its end. */
export interface AgentUpdatedEvent {
  type: 'agent.updated';
  agent: Agent;
}

/**
 * Sent to every client when the transcript of an agent whose conversation a client has read (`agent.transcript`) is
 * written to, so its chat reads what it gained at once.
 */
export interface AgentTranscriptChangedEvent {
  type: 'agent.transcriptChanged';
  sessionId: string;
}

/** Sent to every client when an agent's start begins or changes (`AgentStart`): a step, its name, or its failure. */
export interface AgentStartingEvent {
  type: 'agent.starting';
  start: AgentStart;
}

/** Sent to every client when a start is over: its agent's session runs (its `agent.updated` came first), or it was dismissed. */
export interface AgentStartEndedEvent {
  type: 'agent.startEnded';
  sessionId: string;
}

/** Sent to every client when a setting changes (`settings.set`), with all of them as they are now. */
export interface SettingsUpdatedEvent {
  type: 'settings.updated';
  settings: DaemonSettings;
}

/** Sent to every client when an account is added or changes, with all of them as they are now. */
export interface AccountsUpdatedEvent {
  type: 'accounts.updated';
  accounts: Account[];
}

/** Sent to every client when a newer usage reading comes in, or the last one goes stale. */
export interface UsageUpdatedEvent {
  type: 'usage.updated';
  usage: UsageReading;
}

/** A simulator's state, as `simctl list` reports it. */
export type SimulatorDeviceState = 'booted' | 'booting' | 'shutting-down' | 'shutdown';

/**
 * Where a simulator's stream stands: `off` while no one wants it; `starting` while the stream host starts (or starts
 * again after a crash); `live` once it serves the screen; `view-only` once the live screen has stopped working, when the
 * daemon takes screenshots in its place and the simulator takes no input (see `SimulatorViewOnly`).
 */
export type SimulatorStreamState = 'off' | 'starting' | 'live' | 'view-only';

/**
 * A simulator shown by screenshots, about one a second while anyone wants its screen, till `simulators.tryLive` brings
 * its live screen back or it shuts down.
 */
export interface SimulatorViewOnly {
  /**
   * `stopped`: the live screen broke, or sent no frame. `intel`: live screens aren't tried on an Intel Mac till the user
   * asks. `intel-failed`: they asked, and no frame came.
   */
  why: 'stopped' | 'intel' | 'intel-failed';
  /** When its newest screenshot was taken (ms since the epoch), null before the first. The file is `simulatorStillFile`. */
  stillAt: number | null;
}

/** Where view-only screenshots are, in the data dir: one file a device, replaced by each newer one. */
export const SIMULATOR_STILLS_FOLDER = 'simulator-stills';
/** A device's screenshot in that folder: lowercase, as the host of a URL is. */
export const simulatorStillFile = (udid: string): string => `${udid.toLowerCase()}.jpg`;

export const SIMULATOR_ORIENTATIONS = ['portrait', 'portrait_upside_down', 'landscape_left', 'landscape_right'] as const;
export type SimulatorOrientation = (typeof SIMULATOR_ORIENTATIONS)[number];

export const SIMULATOR_BUTTONS = ['home', 'swipe_home', 'lock', 'siri', 'side_button'] as const;
export type SimulatorButton = (typeof SIMULATOR_BUTTONS)[number];

/** One of Xcode's simulators. */
export interface SimulatorDevice {
  udid: string;
  /** "iPhone 17 Pro". */
  name: string;
  /** "iOS 27.2". */
  runtime: string;
  state: SimulatorDeviceState;
  stream: SimulatorStreamState;
  /** Its MJPEG stream (on 127.0.0.1) while `stream` is `live`, else null. */
  streamUrl: string | null;
  /** Why it is view only, and from when its picture is, or null. Kept while no one wants its screen (`stream` is then `off`). */
  viewOnly: SimulatorViewOnly | null;
  /**
   * Whether Xcode's Device Hub owns its input (`com.apple.coredevice.dtuhidd.active`), when typing and perhaps taps may
   * not reach it. Read only, never repaired. Null when unknown: not booted, or a runtime that doesn't say.
   */
  deviceHub: boolean | null;
  /** The agent that drove it last since it came on, as far as the daemon saw since it started; an older daemon doesn't say. */
  lastDriver?: SimulatorDriver;
}

/** Every simulator, or none and why. */
export interface SimulatorsState {
  /** `missing` on a Mac without Xcode (or with only its command line tools), and anywhere but a Mac. */
  xcode: 'installed' | 'missing';
  /** Booted first, then by name. */
  devices: SimulatorDevice[];
}

export interface SimulatorStream {
  stream: SimulatorStreamState;
  url: string | null;
}

/** Input for a simulator's screen. `x` and `y` run from 0 to 1 across it; `usage` is a HID keyboard usage code. */
export type SimulatorInput =
  | { kind: 'touch'; phase: 'begin' | 'move' | 'end'; x: number; y: number }
  | { kind: 'button'; button: SimulatorButton }
  | { kind: 'key'; phase: 'down' | 'up'; usage: number }
  | { kind: 'scroll'; dx: number; dy: number; x?: number; y?: number }
  | { kind: 'rotate'; orientation: SimulatorOrientation }
  /** A quarter turn clockwise from the orientation the stream host last turned the phone to: the tile's Rotate. */
  | { kind: 'turn' };

/** Sent to every client when a simulator's state, stream or Device Hub flag changes, with all of them as they are now. */
export interface SimulatorsUpdatedEvent {
  type: 'simulators.updated';
  simulators: SimulatorsState;
}

/** Sent to every client when an agent is deleted. */
export interface AgentRemovedEvent {
  type: 'agent.removed';
  sessionId: string;
  /** The board it was on. */
  boardId: string;
}

/** Sent to every client as each line is added to the orchestrators' activity log. */
export interface OrchestratorActivityEvent {
  type: 'orchestrator.activity';
  entry: OrchestratorActivity;
}

/** Sent to every client when an external session first reports, or changes: its state or end. */
export interface ExternalUpdatedEvent {
  type: 'external.updated';
  session: ExternalSession;
}

/** Sent to every client when an external session is dismissed. */
export interface ExternalRemovedEvent {
  type: 'external.removed';
  id: string;
}

/** Sent to every client when a board item is created or changed. */
export interface ItemUpdatedEvent {
  type: 'item.updated';
  item: BoardItem;
}

/** Sent to every client when a board item is deleted. */
export interface ItemRemovedEvent {
  type: 'item.removed';
  id: string;
  /** The level it went from: its huddle chat's session id, or null for the main board. */
  huddle: string | null;
  /** The board it went from. */
  boardId: string;
  /** Set when an agent deleted it: what the board's undo puts back, as it does for the user's own Delete. */
  undo?: ItemUndo;
}

/** A deleted item as it was, and the connectors that went with it: what undoing the delete makes again. */
export interface ItemUndo {
  item: BoardItem;
  connectors: Connector[];
}

/** Sent to every client when a clock is planned again or fires, or a run of it ends. */
export interface ClockUpdatedEvent {
  type: 'clock.updated';
  status: ClockStatus;
}

/** Sent to every client when a clock template is saved, new or replaced: only that one. */
export interface ClockTemplateUpdatedEvent {
  type: 'clockTemplate.updated';
  template: ClockTemplate;
}

/** Sent to every client when a clock template is removed. */
export interface ClockTemplateRemovedEvent {
  type: 'clockTemplate.removed';
  id: string;
}


/** Sent to every client when an agent drafts a crew prefab. */
export interface PrefabDraftAddedEvent {
  type: 'prefabDraft.added';
  draft: PrefabDraft;
}

/** Sent to every client when a prefab draft is deleted. */
export interface PrefabDraftRemovedEvent {
  type: 'prefabDraft.removed';
  id: string;
}

/**
 * Sent to every client when an intake flow is saved, paused or resumed (`flow`), or deleted (`flow` null); or, once a
 * client has read its flow board's live state (`intake.live`), when that changes (`live`, only what changed).
 */
export type IntakeUpdatedEvent =
  | { type: 'intake.updated'; flowId: string; flow: IntakeFlow | null; live?: undefined }
  | { type: 'intake.updated'; flowId: string; live: IntakeLiveChange; flow?: undefined };

/** Sent to every client when a flow board's loose steps change. */
export interface IntakeLooseEvent {
  type: 'intake.loose';
  loose: IntakeLoose;
}

/** Sent to every client when an item comes into a flow, starts its steps, or ends. */
export interface IntakeItemEvent {
  type: 'intake.item';
  item: IntakeItemSummary;
}

/** Sent to every client when a change is proposed to a live flow (`proposal`), or applied or dismissed (`proposal` null). */
export interface IntakeProposalEvent {
  type: 'intake.proposal';
  flowId: string;
  id: string;
  proposal: IntakeProposal | null;
}

/** Sent to every client when a connector is created or changed. */
export interface ConnectorUpdatedEvent {
  type: 'connector.updated';
  connector: Connector;
}

/**
 * Sent to every client when a connector is deleted by `connector.delete`. One that goes with an object at its end isn't
 * announced: clients drop it as they hear the object go.
 */
export interface ConnectorRemovedEvent {
  type: 'connector.removed';
  id: string;
}

/** Sent to every client when a whiteboard is made, or its places change. */
export interface WhiteboardUpdatedEvent {
  type: 'whiteboard.updated';
  whiteboard: Whiteboard;
}

/** Sent to every client for each change to a whiteboard, an undo included: its items that changed, as they are now. */
export interface WhiteboardChangedEvent {
  type: 'whiteboard.changed';
  whiteboard: Whiteboard;
  change: WhiteboardChange;
  items: WhiteboardItem[];
  removed: string[];
}

/** Sent to every client when a whiteboard is deleted, with all that was on it. */
export interface WhiteboardRemovedEvent {
  type: 'whiteboard.removed';
  id: string;
}

/** Sent to every client when a flow edge is created or changes, a delivery included. */
export interface FlowEdgeUpdatedEvent {
  type: 'flowEdge.updated';
  edge: FlowEdge;
}

/**
 * Sent to every client when a flow edge is deleted by `flowEdge.delete`. One that goes with an agent at its end isn't
 * announced: clients drop it as they hear the agent go.
 */
export interface FlowEdgeRemovedEvent {
  type: 'flowEdge.removed';
  id: string;
}

/**
 * Sent to every client when a review round starts or changes: its doc came, it failed, was sent or dismissed. Rounds
 * that go with their implementer aren't announced: clients drop them as they hear it go.
 */
export interface ReviewUpdatedEvent {
  type: 'review.updated';
  round: ReviewRound;
}

/**
 * Sent to every client when an agent writes or drops its review page of a pull request (`board.setReview`): the page
 * as stored, or null once it is dropped. Not `review.updated`, which is a review round's.
 */
export interface ReviewPageUpdatedEvent {
  type: 'reviewPage.updated';
  sessionId: string;
  pr: string;
  review: ReviewPage | null;
}

/** Sent to every client when a zone is added or changes, such as how far its clone is. */
export interface ZoneUpdatedEvent {
  type: 'zone.updated';
  zone: Zone;
  /** Why its clone failed, when it did and the zone was kept, unbound. */
  cloneFailed?: string;
}

/** Sent to every client when a zone is removed. */
export interface ZoneRemovedEvent {
  type: 'zone.removed';
  id: string;
  /** The board it was on. */
  boardId: string;
  /** Why its clone failed, when the zone went because it did. Unset when the clone was cancelled. */
  cloneFailed?: string;
}

/** Sent to every client when a shell tile is created or changes: a split, a resize, a closed or ended pane. */
export interface ShellUpdatedEvent {
  type: 'shell.updated';
  shell: Shell;
}

/**
 * Sent to every client when a window's layout changes other than by the window itself (slice 4): a tab moved
 * into or out of it from another window (`shell.moveSurface`). Null once a tab window has no tab left.
 */
export interface WindowLayoutEvent {
  type: 'window.layout';
  owner: WindowOwner;
  layout: WindowLayout | null;
}

/** How a zone's picture is drawn: as the board draws it, or plainly from the boxes and lines the daemon knows. */
export const CAPTURE_STYLES = ['board', 'lofi'] as const;
export type CaptureStyle = (typeof CAPTURE_STYLES)[number];

/** The longest side of a zone's picture, px: a bigger zone is drawn smaller, at `ZoneScreenshot.scale`. */
export const MAX_CAPTURE_SIDE = 1568;

/** The board round a zone its picture takes in too, px a side: room for the zone's tab above it, and its edge. */
export const CAPTURE_MARGIN = 40;

/**
 * The most a zone's PNG may take, in bytes: under the 5 MB a model's API takes an image at, with room to spare. The app
 * draws a picture over it smaller until it fits, and says so in its size.
 */
export const MAX_CAPTURE_PNG_BYTES = 3_500_000;

/** A zone's picture, as `orchestrator.screenshot` answers. */
export interface ZoneScreenshot {
  zoneId: string;
  style: CaptureStyle;
  /** The PNG, as base64. */
  png: string;
  /** The picture's size, px. */
  width: number;
  height: number;
  /**
   * Picture px per board px: 1, or less for a zone (with its `CAPTURE_MARGIN`) bigger than `MAX_CAPTURE_SIDE`, or whose
   * picture the app drew smaller to keep it under `MAX_CAPTURE_PNG_BYTES`.
   */
  scale: number;
  /** The zone as `orchestrator.map` maps it, taken as the picture was asked for: its size, and its lint. */
  map: ZoneMap;
}

/**
 * Sent to the connection that serves captures (`capture.serve`) alone: draw `rect` (a zone's and its `CAPTURE_MARGIN`, in board px) at `scale`
 * and hand it back with `capture.deliver`, or `capture.fail`. For `lofi`, `svg` is the whole drawing.
 */
export interface CaptureRequestedEvent {
  type: 'capture.requested';
  id: string;
  zoneId: string;
  style: CaptureStyle;
  rect: { x: number; y: number; width: number; height: number };
  scale: number;
  svg?: string;
  /** When the daemon stops waiting, ms since the epoch: a picture not handed back by then is no use. */
  deadline: number;
}

/** A picture handed back for a `capture.requested`. */
export interface CaptureDelivery {
  id: string;
  /** The PNG, as base64. */
  png: string;
  width: number;
  height: number;
}

/** What a whiteboard is drawn as for an agent: a file of a kind, or `look`, a PNG small enough for a model to be shown. */
export const WHITEBOARD_EXPORT_FORMATS = ['png', 'svg', 'pdf', 'look'] as const;
export type WhiteboardExportFormat = (typeof WHITEBOARD_EXPORT_FORMATS)[number];

/** The most bytes of an agent's exported file: in base64 it crosses the socket as one line (`MAX_LINE_LENGTH`), twice. */
export const MAX_WHITEBOARD_EXPORT_BYTES = 10 * 1024 * 1024;

export interface WhiteboardDrawing {
  /** The file's bytes, in base64. */
  data: string;
  /** How big it is drawn, for 1 on the sheet: less than 1 to fit. */
  scale: number;
}

/** Sent to the connection that serves captures (`capture.serve`) alone: draw the whiteboard and hand it back with `whiteboardExport.deliver`, or `.fail`. */
export interface WhiteboardExportRequestedEvent {
  type: 'whiteboard.exportRequested';
  id: string;
  whiteboardId: string;
  format: WhiteboardExportFormat;
  /** The section's id; null for all of it. */
  section: string | null;
  /** When the daemon stops waiting, ms since the epoch. */
  deadline: number;
}

/** Sent to that connection when nobody waits for the drawing any more: it stops. */
export interface WhiteboardExportDroppedEvent {
  type: 'whiteboard.exportDropped';
  id: string;
}

/** Sent to every client when a shell tile is removed. */
export interface ShellRemovedEvent {
  type: 'shell.removed';
  shellId: string;
  /** The board it was on. */
  boardId: string;
}

/**
 * An undoable delete (`agent.delete`, `shell.delete`) was refused once its time was up: the agent or shell `id` is back
 * on the board, as its update just before this one said, and `reason` is why.
 */
export interface TileDeleteRefusedEvent {
  type: 'tile.deleteRefused';
  id: string;
  name: string;
  reason: string;
}

/**
 * The tiles `ids` were moved by the daemon (an agent's move or arrange): their overlaps and put-down marks are gone
 * from the saved view state, so an open board drops them from its own copy too, and never saves them back.
 */
export interface OverlapsFreedEvent {
  type: 'overlaps.freed';
  ids: string[];
}

/**
 * How the app draws the board (`look.get`), for a client that draws it too. A pick is missing until the app has saved
 * it, and may be one a client doesn't know: it then draws its own default.
 */
export interface BoardLook {
  /** Which design draws an agent's tile: `porthole`, `shelf` or `current`. */
  tileDesign?: string;
  /** How an agent's character is drawn, or `off`. */
  characters?: string;
  /** Light, dark or as the system is, and the id of the theme picked. */
  appearance?: { mode: 'light' | 'dark' | 'system'; theme: string };
  /** The tiles resized by hand, each by its kind and id (`agent:<session id>`); any other is the default size. */
  tileSizes: { tile: string; width: number; height: number }[];
  /** The closed agents drawn as whole tiles, by the same ids; the other closed ones are chips. */
  unfolded: string[];
}

/** Sent to every client when how the app draws the board changes. */
export interface BoardLookUpdatedEvent {
  type: 'boardLook.updated';
  look: BoardLook;
}

/** Sent to every client when a board is added, changed, reordered or deleted: every board, in order. */
export interface BoardsChangedEvent {
  type: 'boards.changed';
  boards: Board[];
}

export type DaemonEvent =
  | NoticeShowEvent
  | NoticesUpdatedEvent
  | BoardsChangedEvent
  | BoardLookUpdatedEvent
  | ZoneUpdatedEvent
  | ZoneRemovedEvent
  | ItemUpdatedEvent
  | ItemRemovedEvent
  | ClockUpdatedEvent
  | ClockTemplateUpdatedEvent
  | ClockTemplateRemovedEvent
  | ConnectorUpdatedEvent
  | ConnectorRemovedEvent
  | WhiteboardUpdatedEvent
  | WhiteboardChangedEvent
  | WhiteboardRemovedEvent
  | FlowEdgeUpdatedEvent
  | FlowEdgeRemovedEvent
  | ReviewUpdatedEvent
  | ReviewPageUpdatedEvent
  | GateUpdatedEvent
  | ShellUpdatedEvent
  | ShellRemovedEvent
  | TileDeleteRefusedEvent
  | WindowLayoutEvent
  | ExternalUpdatedEvent
  | ExternalRemovedEvent
  | HookEvent
  | SessionSnapshotEvent
  | SessionOutputEvent
  | SessionExitedEvent
  | AgentUpdatedEvent
  | AgentRemovedEvent
  | AgentTranscriptChangedEvent
  | AgentStartingEvent
  | AgentStartEndedEvent
  | SettingsUpdatedEvent
  | UsageUpdatedEvent
  | AccountsUpdatedEvent
  | SimulatorsUpdatedEvent
  | OrchestratorActivityEvent
  | PrefabDraftAddedEvent
  | PrefabDraftRemovedEvent
  | IntakeUpdatedEvent
  | IntakeItemEvent
  | IntakeLooseEvent
  | IntakeProposalEvent
  | OverlapsFreedEvent
  | CaptureRequestedEvent
  | WhiteboardExportRequestedEvent
  | WhiteboardExportDroppedEvent;

export const EVENT_METHOD = 'event';

/**
 * Where a broadcast event falls in the daemon's run: `seq` counts up from 1, and `epoch` is a random id made when the
 * daemon starts, so a client never takes a new daemon's numbers as following on from the old one's. Events sent to one
 * client only (a terminal's snapshot and output) carry neither.
 */
export interface EventStamp {
  seq: number;
  epoch: string;
}

/** An event as the line the daemon pushes to a client: with its stamp beside `params` when it was broadcast. */
export function eventLine(event: DaemonEvent, stamp?: EventStamp): string {
  const message = stamp === undefined ? { jsonrpc: '2.0', method: EVENT_METHOD, params: event } : { jsonrpc: '2.0', method: EVENT_METHOD, params: event, seq: stamp.seq, epoch: stamp.epoch };
  return `${JSON.stringify(message)}\n`;
}

export const RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

/** Longest line, in UTF-16 code units, either side accepts before dropping the connection. */
export const MAX_LINE_LENGTH = 16 * 1024 * 1024;

/**
 * Calls `onLine` for each complete line in a stream of chunks. Returns false once an unfinished line grows past
 * `maxLength`. Each chunk is scanned once and a partial line is kept as a list of pieces, so a long line costs O(n).
 */
export function lineSplitter(onLine: (line: string) => void, maxLength = MAX_LINE_LENGTH): (chunk: string) => boolean {
  let pieces: string[] = [];
  let pendingLength = 0;
  return (chunk) => {
    let start = 0;
    let newline: number;
    while ((newline = chunk.indexOf('\n', start)) >= 0) {
      pieces.push(chunk.slice(start, newline));
      const line = pieces.join('');
      pieces = [];
      pendingLength = 0;
      start = newline + 1;
      if (line.trim()) onLine(line);
    }
    if (start < chunk.length) {
      pieces.push(chunk.slice(start));
      pendingLength += chunk.length - start;
    }
    return pendingLength <= maxLength;
  };
}
