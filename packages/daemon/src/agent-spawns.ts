import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { shortIssueId, TRACKER_PROVIDERS, type TrackerIssue } from '@agent-board/tracker';
import type { AgentRecordStore } from './agent-records.ts';
import { createAgentStarts, type AgentStarts, type NewStart, type StartProgress } from './agent-starts.ts';
import type { FolderPlace, SpawnUsed, AgentHost, AgentHostOptions, AgentRow, BranchReviewRow, ZoneRow } from './agent-types.ts';
export type { FolderPlace, SpawnUsed };
import { checkBaseConfig, type ConfigHead } from './base-config.ts';
import { BOARD_SESSION_ENV, BOARD_SOCKET_ENV, BOARD_TOKEN_ENV, BOARD_ZONE_ENV } from './board-env.ts';
import { createChosenRepos } from './chosen-repos.ts';
import { CLAUDE_HOOK_EVENTS } from './claude-state.ts';
import { carryClaudeTranscript } from './claude-transcript.ts';
import { projectCodexConfig } from './codex-config-guard.ts';
import { runGit } from './git.ts';
import { CODEX_HOOK_TIMEOUTS, codexHookCommand, HOOK_ENV_PREFIX, HOOK_TOKEN_ENV, HOOK_URL_ENV } from './hook-forwarder.ts';
import { FORCED_HYPERLINK_ENV, userForcedHyperlink } from './hyperlink-env.ts';
import { isEmptyLaunchSettings, launchSettingNamesColumn, launchSettingsParam, removeLaunchSettingsFile, withOwnSettings, writeLaunchSettingsFile } from './launch-settings.ts';
import { keyedQueue } from './keyed-queue.ts';
import { loginShellKind } from './login-path.ts';
import { plainMarkdownLine } from './markdown-line.ts';
import { NATIVE_ARCH_PREFIX, runsTranslated } from './native-arch.ts';
import { boardDefaultPath, boardPlacer } from './boards.ts';
import { foldedName, invalidParams } from './params.ts';
import { ASKING_PERMISSION_HOLD_MS } from './permissions.ts';
import {
  AGENT_ERROR,
  effortRefusal,
  MAX_ASK_WAIT_MS,
  MAX_DESCRIPTION_LENGTH,
  MAX_PURPOSE_LENGTH,
  MAX_ROLE_TEMPLATE_LENGTH,
  MODEL_NAME,
  REVIEWER_ROLES,
  isOrchestratorRole,
  type Agent,
  type AgentRole,
  type Effort,
  type Harness,
  type LaunchSettings,
  type LinkedIssue,
  TRACKER_ERROR,
  type SpawnAgentParams,
  type TerminalSize,
} from './protocol.ts';
import { dataLine } from './intake-text.ts';
import { issuePrompt, issueThenTask, storedPrompt, typedIssuePrompt, JOB_WORDS, jobTextIn } from './issue-prompt.ts';
import { configLinkRefusal, foldersOf } from './config-links.ts';
import { BRANCH_CONFIG, projectConfigPaths } from './project-config.ts';
import { folderPath, issueZoneOf, type IssueKeyTracker } from './repo-zone.ts';
import { checkNamedTemplate, fillTemplate, roleChoice, type TemplateValues } from './role-templates.ts';
import { RpcMethodError } from './rpc.ts';
import { breakDeviceMark, ownLeadingMark, startsAsCommand } from './sender-marker.ts';
import { sessionEnv, type SessionHost } from './sessions.ts';
import { shellQuote } from './shell-words.ts';
import { promptLine } from './terminal-input.ts';
import { isHuddleChatKind } from './huddles.ts';
import { broughtReviews, leftReview } from './review-files.ts';
import { frontZ } from './tile-position.ts';
import { hashToken, newToken } from './tokens.ts';
import {
  addDetachedWorktree,
  addWorktree,
  agentBranchName,
  agentWorktreePath,
  checkedBranchName,
  checkedOutBranch,
  freeBranchName,
  freeTypedBranch,
  freeWorktreePath,
  isLinkedWorktree,
  localBaseBranch,
  removeWorktree,
  type LinkedPutBack,
} from './worktrees.ts';
import { nameSlug } from './work-units.ts';
import { groupFolder, inGroupFolder, initProject, resolveZoneFolder, zoneFolder } from './zones.ts';
import { cutText, errorMessage, plural } from './text-words.ts';

/** A tracker call that failed because its tracker has no credential yet. */
const notConnected = (error: unknown): boolean => error instanceof RpcMethodError && error.code === TRACKER_ERROR.notConnected;

/**
 * A ticket as typed, short enough to name a tile and branch: a link's issue key (`ABC-12`) or number (`#34`), else the
 * link without its scheme; anything else as it is. Cleaned by `foldedName`, as every name is: empty when only marks.
 */
const ticketLabel = (issue: string): string => {
  const typed = foldedName(issue);
  const link = /^https?:\/\/[^/]+(\/.*)?$/i.exec(typed);
  if (link === null) return typed;
  const path = link[1] ?? '';
  // A number first: a repo named like a key (`acme/app-2`) is not one.
  const number = /\/(?:issues|pull)\/(\d+)/.exec(path);
  if (number !== null) return `#${number[1]}`;
  const key = /(?:^|\/)([A-Za-z][A-Za-z0-9]*-\d+)(?=\/|$|[?#])/.exec(path);
  return key === null ? typed.replace(/^https?:\/\//i, '') : key[1]!.toUpperCase();
};

/** What a tile says of the work on an issue: its description, else its ID, title and link. */
export const issueWords = (issue: TrackerIssue): string => issue.description.trim() || `${issue.id}: ${issue.title}\n${issue.url}`;

/** The issue the agent is linked to now, if any. */
const rowIssue = (row: AgentRow): Pick<LinkedIssue, 'provider' | 'id'> | null =>
  row.issue_provider !== null && row.issue_id !== null ? { provider: row.issue_provider, id: row.issue_id } : null;

/** Whether an agent has the issue it was started with, or still none; and, where its task is its issue's words, those same words. */
const sameIssue = (started: AgentRow, now: AgentRow): boolean =>
  started.issue_provider === now.issue_provider &&
  started.issue_id === now.issue_id &&
  (now.issue_words !== 1 || (started.issue_title === now.issue_title && started.description === now.description));

/** Where a new agent's issue is read from: a zone's tracker, by the zone's id, or the tracker its key names. */
type IssueSource = string | IssueKeyTracker;

/** Codex's flag that runs untrusted hooks without review (ADR-0004). */
export const CODEX_BYPASS_FLAG = '--dangerously-bypass-hook-trust';


/** Longest default name made from the task. */
const MAX_DEFAULT_NAME_LENGTH = 40;

/** How long claude waits on a hook call, in seconds. Only a held PermissionRequest takes longer. */
const HOOK_TIMEOUT_S = 5;

/** How much longer claude waits on a held PermissionRequest hook than the daemon holds it, so the daemon answers first. */
const PERMISSION_HOOK_MARGIN_S = 10;

/** The longest a step of a start may wait on another process (git, a tracker, the harness lookup) before it fails. */
const START_STEP_TIMEOUT_MS = 3 * 60_000;

/** How far a loose implementer's reviewer starts from it, down and right, in board units. */
const REVIEWER_OFFSET = 48;

/** The columns an agent starts with: a chat of its own huddle, a helper of one, or neither. */
interface HuddlePlace {
  huddle: string | null;
  huddleChat: boolean;
  /** A chat that is its own lead (`Agent.chatKind`): false for any other agent. */
  lead: boolean;
  /** A helper its starter, in no part of its huddle, started into it: its flags go to that starter (`Agent.reportsToStarter`). */
  reportsToStarter?: boolean;
}

type ChatOf = (sessionId: string) => (HuddlePlace & { name: string }) | undefined;

/**
 * The huddle a `reviewer` asked to be a huddle's chat goes inside instead, by its chat's session id: that of its
 * `baseAgent`, when that agent is in one (`startPlace`'s reviewer row, for the app's starts). Null for any other start.
 */
function reviewedHuddle(asked: { huddle?: string; huddleChat?: boolean; solo?: boolean; baseAgent?: string }, reviewer: boolean, chatOf: ChatOf): string | null {
  if (!reviewer || asked.solo === true || asked.huddleChat !== true || asked.huddle !== undefined || asked.baseAgent === undefined) return null;
  const base = chatOf(asked.baseAgent);
  return base === undefined ? null : base.huddleChat ? asked.baseAgent : base.huddle;
}

/**
 * Where a new agent belongs, or `invalidParams` saying why it can't start so. `huddleChat` starts a chat, in no other huddle; `huddle` names
 * the chat it helps, by session id; `solo`, neither; without any, it helps the huddle its starter is in, or is the chat of.
 * A `reviewer` asked to be a chat whose `baseAgent` is in a huddle helps that huddle instead, reporting to its starter
 * unless the starter is in it too (`startPlace`'s reviewer row, for the app's starts). `chatOf(id)` is the agent `id` as
 * far as huddles go, undefined when there is none.
 */
function huddlePlace(
  asked: { huddle?: string; huddleChat?: boolean; chatKind?: unknown; solo?: boolean; reportsToStarter?: boolean; baseAgent?: string },
  starter: string | undefined,
  chatOf: ChatOf,
  reviewer = false,
): HuddlePlace {
  if (asked.chatKind !== undefined && !isHuddleChatKind(asked.chatKind)) throw invalidParams(`unknown huddle chat kind ${String(asked.chatKind)}`);
  if (asked.chatKind !== undefined && asked.huddleChat !== true) throw invalidParams("only a huddle's chat has a kind: give huddleChat too");
  if (asked.solo === true && (asked.huddleChat === true || asked.huddle !== undefined)) throw invalidParams('a plain agent (solo) is in no huddle: give solo, huddleChat or huddle, one');
  if (asked.solo === true) return { huddle: null, huddleChat: false, lead: false };
  const inside = reviewedHuddle(asked, reviewer, chatOf);
  if (inside !== null) {
    const by = starter === undefined ? undefined : chatOf(starter);
    const starterIn = starter === inside || by?.huddle === inside;
    return { huddle: inside, huddleChat: false, lead: false, ...(starterIn ? {} : { reportsToStarter: true }) };
  }
  if (asked.huddleChat === true) {
    if (asked.huddle !== undefined) throw invalidParams("a huddle's chat belongs to no other huddle: give huddleChat or huddle, not both");
    return { huddle: null, huddleChat: true, lead: asked.chatKind === 'lead' };
  }
  if (asked.huddle !== undefined) {
    const chat = chatOf(asked.huddle);
    if (chat === undefined) throw invalidParams(`no agent ${asked.huddle}`);
    if (!chat.huddleChat) throw invalidParams(`${chat.name} is not a huddle's chat: name the chat of the huddle it helps`);
    return { huddle: asked.huddle, huddleChat: false, lead: false, ...(asked.reportsToStarter === true ? { reportsToStarter: true } : {}) };
  }
  const by = starter === undefined ? undefined : chatOf(starter);
  if (by === undefined) return { huddle: null, huddleChat: false, lead: false };
  return { huddle: by.huddleChat ? starter! : by.huddle, huddleChat: false, lead: false };
}

/** What starting an agent reads of the host. */
interface AgentSpawnOptions
  extends Pick<
    AgentHostOptions,
    | 'db'
    | 'worktreesDir'
    | 'scratchDir'
    | 'groupsDir'
    | 'launchSettingsDir'
    | 'configCheckoutsDir'
    | 'launchSettings'
    | 'rememberFolder'
    | 'harnessPaths'
    | 'hookShimPath'
    | 'ensureHookShim'
    | 'boardCliPath'
    | 'env'
    | 'compactWindow'
    | 'harnessModels'
    | 'defaultEffort'
    | 'newAgentsOn'
    | 'boardToolsOnly'
    | 'clickableLinks'
    | 'shell'
    | 'shellArgs'
    | 'hookUrl'
    | 'boardMcpUrl'
    | 'permissionHoldMs'
    | 'trackers'
    | 'roleTemplates'
    | 'startStepTimeoutMs'
    | 'broadcast'
    | 'log'
  > {
  sessions: Pick<SessionHost, 'start' | 'kill' | 'forget'>;
  getRow(sessionId: string): AgentRow | undefined;
  get(sessionId: string): Agent | undefined;
  /** Every agent's row, in the order they were spawned. */
  rows(): AgentRow[];
  getZone(zoneId: string): ZoneRow | undefined;
  /** The zone of `repoRoot` that speaks for an agent of it whose tile is in `zoneId` (`repoZoneOf`). */
  repoZoneFor(zoneId: string | null, repoRoot: string): ZoneRow | undefined;
  /** Tells every client about the agent. */
  announce(sessionId: string): void;
  /** Agents' records: an agent an orchestrator starts is recorded in its crew. */
  records: Pick<AgentRecordStore, 'put'>;
  /** The agent was started with a first prompt, which its session has yet to take up. */
  promptQueued(sessionId: string): void;
  /**
   * Types `prompt` at the `harness` agent just launched as session `sessionId`, once its session is up; with none, only
   * holds what is sent to it until then.
   */
  typeFirstPrompt(sessionId: string, prompt: string | undefined, harness: Harness): void;
  /**
   * Watches the agent just launched: a bypassed Codex agent's worktree for project config, and a Codex agent carrying
   * on conversation `codexSessionId` for `codex resume` failing.
   */
  watch(
    sessionId: string,
    harness: Harness,
    cwd: string,
    worktree: string,
    bypassed: boolean,
    codexSessionId: string | null,
  ): void;
}

/** How to launch an agent's harness (`launch`). */
export interface LaunchSpec {
  id: string;
  harness: Harness;
  /** Its model, or null for the harness's default. */
  model: string | null;
  /** Its reasoning effort, one its harness takes, or null for the harness's own. */
  effort: Effort | null;
  /** The setting of the zone it starts from: Codex starts with `--dangerously-bypass-hook-trust`. */
  bypassHookTrust: boolean;
  /** The zone its tile is in, whose setting says whether it gets the board MCP server; null for loose. */
  zoneId: string | null;
  cwd: string;
  worktree: string;
  task?: string;
  /**
   * Claude carries on conversation `claudeSessionId` (else `id`) unless `claudeConversation` is false: it never had one
   * to carry on, so it starts a new one under that id.
   */
  resume?: { codexSessionId: string | null; claudeConversation?: boolean; claudeSessionId?: string };
  allowProjectCodexConfig: boolean;
  size: TerminalSize;
  /** It may change nothing: Claude starts in plan mode, Codex in its read-only sandbox. */
  readOnly?: boolean;
  /** Its role, a custom one by its name, which Settings may give the board's MCP tools alone; none if left out. */
  role?: string | null;
  /** Its own env vars and Claude settings, added to the board's (`LaunchSettings`); none if left out. */
  launchSettings?: LaunchSettings;
}

/**
 * A purpose cut to `MAX_PURPOSE_LENGTH` UTF-16 units, the measure `setStatus` checks, at a whole character, with an
 * ellipsis: what the cap allows is then what `status set --description` accepts again.
 */
function cutPurpose(text: string): string {
  if (text.length <= MAX_PURPOSE_LENGTH) return text;
  let kept = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (kept.length + segment.length > MAX_PURPOSE_LENGTH - 1) break;
    kept += segment;
  }
  return `${kept.trimEnd()}…`;
}

/** Longest path the first message names in full. */
const MAX_PATH_NAMED = 120;

/** A path in the first message, quoted unless it is plain: a branch chose it, so none may read as words of the message. */
function pathNamed(path: string): string {
  if (path.length <= MAX_PATH_NAMED && /^[\p{L}\p{N}_./@+-]+$/u.test(path)) return path;
  return JSON.stringify(cutText(dataLine(path), MAX_PATH_NAMED));
}

const pathsNamed = (paths: string[]) =>
  `${paths.slice(0, 5).map(pathNamed).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`;

/** The most link targets the first message names, each on a line of its own. */
const MAX_TARGETS_NAMED = 10;

/** The deepest folder all of `paths` are in or are, as an argument to git at the checkout's root. */
function folderOf(paths: string[]): string {
  const [first = [], ...rest] = paths.map((path) => path.split('/'));
  let shared = first.length;
  for (const parts of rest) while (parts.slice(0, shared).join('/') !== first.slice(0, shared).join('/')) shared--;
  return first.slice(0, shared).join('/') || '.';
}

/**
 * What the first message of a reviewer working in `folder` says when its checkout has files of commit `from` (the repo's
 * HEAD) in place of those of the commit it reviews, `head`, the paths `paths`: first those `behindLinks` in the project config lead to, which look like
 * ordinary code, then those of the config itself. For each: which files, that what is on disk there is not the branch's
 * and how to compare the two. Then those the branch has the same but has git write otherwise, of which a diff of them shows
 * nothing, how to read and run the branch's own, and that the checkout can't be moved to another commit.
 */
export function projectConfigNote(
  from: string,
  { branch, head }: { branch: string; head: string },
  { paths, behindLinks = [], writtenOtherwise = [] }: { paths: string[]; behindLinks?: LinkedPutBack[]; writtenOtherwise?: string[] },
  folder: string,
): string {
  const configPaths = projectConfigPaths(folder);
  const linked = new Set(behindLinks.flatMap(({ files }) => files));
  const inConfig = paths.filter((path) => !linked.has(path));
  const isChanged = (path: string) => !writtenOtherwise.includes(path);
  const changedTargets = behindLinks.filter(({ files }) => files.some(isChanged)).map(({ target }) => target);
  // By the commit's id: a branch's name can hold what a shell reads as more than a name.
  const diffOf = (of: string[]) => `git diff ${from}...${head} -- ${of.map(shellQuote).join(' ')}`;
  // Short lines: a harness may take one very long line of a typed message badly.
  return [
    ...(behindLinks.length === 0
      ? []
      : [
          `Some files here are not the version of ${pathNamed(branch)}. Links in the project config lead to them, so they count as project`,
          `config, and this checkout has the repo's own version of them, as at ${from}:`,
          ...behindLinks.slice(0, MAX_TARGETS_NAMED).map(({ link, target, files }) => `- ${pathNamed(target)} (${pathNamed(link)} is a link to it), ${plural(files.length, 'file')} put back: ${pathsNamed(files)}.`),
          ...(behindLinks.length > MAX_TARGETS_NAMED ? [`- And ${behindLinks.length - MAX_TARGETS_NAMED} more that links lead to: ${plural(linked.size, 'file')} put back in all.`] : []),
          `- Opening, searching or running those files here shows the repo's version, and so do tests you run here.`,
          ...(changedTargets.length === 0 ? [] : [`- To review what the branch changes there, run: ${diffOf(changedTargets.length > MAX_TARGETS_NAMED ? [folderOf(changedTargets)] : changedTargets)}`]),
          `- Say in your review that you read these files with git, as they are not the branch's on disk.`,
        ]),
    ...(inConfig.length === 0
      ? []
      : [
          `This checkout is the code of ${pathNamed(branch)}, but its project config (${configPaths.join(', ')}) is the repo's own, as at ${from}:`,
          `- You run under the repo's settings, not the branch's, and the files at those paths here are the repo's too, not the branch's.`,
          `  Reading them, or running the branch's tests of them (a hook's, say), shows the repo's code.`,
          `- Put back: ${pathsNamed(inConfig)}.`,
          ...(inConfig.some(isChanged) ? [`- To review what the branch changes there, run: ${diffOf(configPaths)}`] : []),
        ]),
    ...(writtenOtherwise.length === 0
      ? []
      : [
          `- The branch has the same text in ${pathsNamed(writtenOtherwise)}, but its .gitattributes has git write it otherwise on disk.`,
          `  To see how, run: ${diffOf(['*.gitattributes'])}`,
        ]),
    // Its shell starts in the zone's folder, where git would take these paths, and the archive, to be from there.
    ...(folder === '' ? [] : [`- Run the git commands here at the checkout's root, ${folder.replace(/[^/]+/g, '..')} from here: every path given is from there.`]),
    `- The files put back are kept out of git here: don't commit them.`,
    `- To read the branch's version of one: git show HEAD:<path>. To run or test the branch's own, copy its commit out of this`,
    `  checkout with git archive HEAD | tar -x -C <empty folder>, and run it there (never claude or codex).`,
    `- This checkout stays at its commit: don't move it with git checkout, switch or reset, even where git allows it.`,
    `  A move can put that commit's config here without a word from git. Asked to check out another commit (a newer one of the branch, say),`,
    `  read it with git diff, git log and git show instead, or ask for a new reviewer at it.`,
  ].join('\n');
}

/**
 * Starts agents: a new one in a worktree of its own, a reviewer of another's work, or a harness session started outside
 * agent-board, adopted; and launches each one's harness, as a relaunch does too.
 */
export function createAgentSpawns(
  options: AgentSpawnOptions,
): Pick<AgentHost, 'spawn' | 'start' | 'starts' | 'spawnReviewer' | 'adopt'> & {
  launch(spec: LaunchSpec): boolean;
  /** The agents being started, before they are agents. */
  pending: Pick<AgentStarts, 'has' | 'retry' | 'update' | 'dismiss' | 'dismissIn'>;
  /**
   * The first message for the agent's start to be tried again with, while it is on the board: the very one it was started
   * with, or, its issue changed since, the same but for its task, made again for the issue it has now. Undefined when it
   * had none, or another daemon started it.
   */
  firstMessage(row: AgentRow): string | undefined;
  /**
   * The template of `choice`, a role for the running agent, filled in for it as its start would have filled it (its
   * issue, branch, worktree and the review it does), trimmed: empty when its role has no template. A reviewer's round
   * and previous review are those before its own review, or `crewReview`'s, a crew's reviewer's. Not checked: it is
   * only ever sent, and a send checks its text.
   */
  roleTemplate(row: AgentRow, choice: { role: AgentRole; name: string | null }, crewReview?: SpawnUsed['crewReview']): string;
  /** Whether the Claude agent's session was started with our `FORCE_HYPERLINK=1`; undefined when this daemon never started it. */
  hyperlinked(sessionId: string): boolean | undefined;
  /** The agent was deleted. */
  forget(sessionId: string): void;
} {
  const { db, sessions, getRow, get, rows, getZone, repoZoneFor, announce, watch } = options;
  const boardFor = boardPlacer(db);
  const boardPath = boardDefaultPath(db);
  const insertRow = db.prepare(
    `INSERT INTO agents (session_id, zone_id, repo_root, codex_bypass_hook_trust, model, effort, role, role_name, name, description,
       branch, worktree, state, issue_provider, issue_id, issue_title, issue_url, issue_words, x, y, z, review_of, base_commit,
       owns_worktree, harness_session_id, spawned_by, reviews_branch, reviews_head, board_id)
     VALUES (:sessionId, :zoneId, :repoRoot, :bypassHookTrust, :model, :effort, :role, :roleName, :name, :description,
       :branch, :worktree, 'idle', :issueProvider, :issueId, :issueTitle, :issueUrl, :issueWords, :x, :y, :z, :reviewOf, :baseCommit,
       :ownsWorktree, :harnessSessionId, :spawnedBy, :reviewsBranch, :reviewsHead, :boardId)`,
  );
  /** Adds a started agent's row, idle until its SessionStart hook says it runs. */
  const insert = (agent: NewAgentRow): void => {
    const [issueProvider, issueId, issueTitle, issueUrl] = issueColumns(agent.issue ?? null);
    insertRow.run({
      sessionId: agent.sessionId,
      zoneId: agent.zoneId,
      repoRoot: agent.repoRoot,
      bypassHookTrust: agent.bypassHookTrust,
      model: agent.model,
      effort: agent.effort,
      role: agent.role,
      roleName: agent.roleName,
      name: agent.name,
      description: agent.description.slice(0, MAX_DESCRIPTION_LENGTH),
      branch: agent.branch,
      worktree: agent.worktree,
      issueProvider,
      issueId,
      issueTitle,
      issueUrl,
      issueWords: agent.issueWords ?? 0,
      x: agent.position?.x ?? null,
      y: agent.position?.y ?? null,
      z: agent.position?.z ?? null,
      reviewOf: agent.reviewOf ?? null,
      baseCommit: agent.baseCommit,
      ownsWorktree: agent.ownsWorktree ? 1 : 0,
      harnessSessionId: agent.harnessSessionId ?? null,
      spawnedBy: agent.spawnedBy ?? null,
      reviewsBranch: agent.reviews?.branch ?? null,
      reviewsHead: agent.reviews?.head ?? null,
      boardId: agent.boardId,
    });
  };
  const setPlainFolder = db.prepare('UPDATE agents SET plain_folder = 1 WHERE session_id = ?');
  const selectNames = db.prepare('SELECT name FROM agents');
  const selectZones = db.prepare('SELECT * FROM zones');
  const setBroughtReviews = db.prepare('UPDATE agents SET brought_reviews = ? WHERE session_id = ?');
  const setProjectConfig = db.prepare('UPDATE agents SET project_config = ? WHERE session_id = ?');
  const setReadOnly = db.prepare('UPDATE agents SET read_only = 1 WHERE session_id = ?');
  const setPurpose = db.prepare('UPDATE agents SET purpose = ? WHERE session_id = ?');
  const setLaunchSettings = db.prepare('UPDATE agents SET launch_settings = ? WHERE session_id = ?');
  const setMaster = db.prepare('UPDATE agents SET master = 1 WHERE session_id = ?');
  /**
   * Where a lead chat's builder works: in the chat's own worktree, on its branch, which it never owns, so the chat can
   * take the branch back at a hand-off (`huddle-chat.ts`). Only its first implementer helper with no branch, base or
   * repo of its own, while no other builder works there.
   */
  const builderPlace = (params: SpawnAgentParams, huddle: HuddlePlace): FolderPlace | undefined => {
    if (huddle.huddle === null || params.role !== 'implementer') return undefined;
    if (params.branch !== undefined || params.baseBranch !== undefined || params.repo !== undefined || params.checkout !== undefined) return undefined;
    const chat = getRow(huddle.huddle);
    if (chat === undefined || chat.huddle_lead !== 1 || chat.plain_folder === 1 || chat.ended_at !== null) return undefined;
    const taken = rows().some((row) => row.huddle === chat.session_id && row.ended_at === null && row.owns_worktree === 0 && row.worktree === chat.worktree);
    return taken ? undefined : { cwd: chat.worktree, repoRoot: chat.repo_root, readOnly: false };
  };
  const setHuddle = db.prepare('UPDATE agents SET huddle = ?, huddle_chat = ?, huddle_lead = ?, new_agents_on = ?, reports_to_starter = ? WHERE session_id = ?');
  const selectBranchReviews = db.prepare('SELECT * FROM branch_reviews WHERE repo_root = ? AND branch = ? ORDER BY id');
  const insertBranchReview = db.prepare('INSERT INTO branch_reviews (repo_root, branch, head, session_id) VALUES (?, ?, ?, ?)');

  /**
   * Whether an agent of `repoRoot` whose tile is in `zoneId` starts Codex with the hook-trust bypass: its repo's zone's
   * setting (`repoZoneOf`), else `fallback` (on for a new agent). Every start asks it, a reviewer's too, so a zone's
   * change reaches the next start.
   */
  const zoneBypassHookTrust = (zoneId: string | null, repoRoot: string, fallback = 1): number =>
    repoZoneFor(zoneId, repoRoot)?.codex_bypass_hook_trust ?? fallback;

  /** Whether an agent whose tile is in `zoneId` gets the board MCP server: on unless its zone turned it off. */
  const boardMcpOn = (zoneId: string | null): boolean => zoneId === null || getZone(zoneId)?.board_mcp !== 0;

  /**
   * Makes sure the harness is found before anything is made for an agent of it, once any lookup running is done,
   * and looking again if it was not.
   */
  const requireHarness = async (harness: Harness): Promise<void> => {
    await options.harnessPaths.pending(harness);
    if (options.harnessPaths.path(harness) === undefined && (await options.harnessPaths.refresh(harness)) === undefined) {
      throw invalidParams(options.harnessPaths.notFound(harness));
    }
  };

  /**
   * Refuses a start whose project config links to where other agents work (`configLinkRefusal`): the user's only when
   * something is there now, and any other whether or not. Called as its harness is about to launch.
   */
  const checkConfigLinks = (worktree: string, cwd: string, usersStart: boolean) => {
    const refused = configLinkRefusal({ worktreesDir: options.worktreesDir, worktree, cwd }, !usersStart);
    if (refused !== undefined) throw invalidParams(`can't start an agent in ${worktree}: ${refused}`, refused);
  };

  /** Codex runs its hooks through a launcher: written now, or the start is refused. */
  const requireHookShim = (harness: Harness) => {
    if (harness !== 'codex') return;
    try {
      options.ensureHookShim();
    } catch (error) {
      throw invalidParams(`can't write the Codex hook launcher ${options.hookShimPath}: ${(error as Error).message}`);
    }
  };

  /**
   * Starts the agent's harness in `cwd` as session `id`, with a new hook token, and `task` (if any) as its first
   * message: typed at its prompt once its session is up (Claude's `SessionStart`, Codex's composer drawn up), so that
   * no `pkill -f` naming a word of it ends the agent. Nothing else is typed at a Claude agent until then, task or not. With `resume`, Claude carries on conversation `id`, and Codex conversation `resume.codexSessionId` if it
   * is known (else it starts afresh). Returns whether Codex runs with the hook-trust bypass flag. Throws
   * `AGENT_ERROR.projectCodexConfig` for a Codex agent whose worktree has Codex config, unless allowed.
   */
  const launch = (spec: LaunchSpec): boolean => {
    const { id, harness, cwd, worktree, task } = spec;
    const harnessPath = options.harnessPaths.path(harness);
    if (harnessPath === undefined) throw invalidParams(options.harnessPaths.notFound(harness));
    const token = newToken();
    const boardCli = options.boardCliPath !== undefined && boardMcpOn(spec.zoneId) ? options.boardCliPath : undefined;
    // Settings may keep a role's Claude agents to the board's tools: no MCP server but the one passed here (none, in a
    // zone with the board MCP off), and no claude.ai connectors.
    const boardOnly = harness === 'claude' && options.boardToolsOnly(spec.role ?? null);
    // Only Claude Code has a knob for it, and only when the setting is on: off leaves whatever the user's own env has.
    const compactWindow = options.compactWindow();
    /** The env knobs the board sets on a Claude agent, which win over its own launch settings. */
    const boardKnobs: Record<string, string> = {
      ...(harness === 'claude' && compactWindow > 0 ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactWindow) } : {}),
      ...(boardOnly ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {}),
    };
    let harnessCommand: HarnessLaunch;
    if (harness === 'claude') {
      const statusLine = configuredStatusLine([cwd, worktree], options.env);
      const board = claudeSettings(options.hookUrl(), Math.max(options.permissionHoldMs, ASKING_PERMISSION_HOLD_MS), statusLine === undefined ? undefined : 'user' in statusLine ? statusLine.user : null);
      // The agent's own settings go in the one --settings: a second would replace the board's hooks.
      const own = withOwnSettings(board, spec.launchSettings);
      // Claude lays this env block over its process env: the board's own knobs go in it too, to win over the agent's.
      if (own.env !== undefined) own.env = { ...(own.env as Record<string, string>), ...boardKnobs };
      const json = JSON.stringify(own);
      // An agent with settings of its own gets them in a file only the user can read: its env values may be secrets,
      // which argv would show to anyone running `ps`. Every other agent keeps the board's inline settings.
      const settings = spec.launchSettings === undefined ? json : writeLaunchSettingsFile(options.launchSettingsDir, id, json);
      if (spec.launchSettings === undefined) removeLaunchSettingsFile(options.launchSettingsDir, id);
      harnessCommand = {
        command: harnessPath,
        args: [
          spec.resume && spec.resume.claudeConversation !== false ? '--resume' : '--session-id',
          spec.resume?.claudeSessionId ?? id,
          '--settings',
          settings,
          ...(boardCli === undefined ? [] : ['--mcp-config', JSON.stringify(claudeMcpConfig(options.boardMcpUrl()))]),
          ...(boardOnly ? ['--strict-mcp-config'] : []),
          ...(spec.model === null ? [] : ['--model', spec.model]),
          ...(spec.effort === null ? [] : ['--effort', spec.effort]),
          ...(spec.readOnly === true ? ['--permission-mode', 'plan'] : []),
        ],
      };
    } else {
      const codex = codexLaunch({
        command: harnessPath,
        hookShimPath: options.hookShimPath,
        zoneBypassHookTrust: spec.bypassHookTrust,
        boardCli,
        model: spec.model ?? undefined,
        effort: spec.effort ?? undefined,
        cwd,
        worktree,
        resume: spec.resume?.codexSessionId ?? undefined,
        readOnly: spec.readOnly,
      });
      if (codex.projectConfig !== undefined && !spec.allowProjectCodexConfig) {
        throw new RpcMethodError(AGENT_ERROR.projectCodexConfig, projectConfigWarning(codex.projectConfig, options.hookShimPath));
      }
      harnessCommand = codex;
    }
    const { command, args } = harnessLaunch(options.shell, options.shellArgs, cwd, harnessCommand.command, harnessCommand.args, {
      translatedShell: runsTranslated(options.shell),
    });
    // With the PATH of the user's interactive shell, which a script harness may need to find its interpreter.
    // Its own env vars come over the user's; the board's knobs, and the board's own env, come over them (and over its
    // --settings env block, above). A FORCE_HYPERLINK of its own counts as the user's, below, and wins there too.
    const env = { ...options.harnessPaths.launchEnv(options.env), ...spec.launchSettings?.env, ...boardKnobs };
    // A daemon started from inside Claude Code must not make its agents think they are nested in it.
    delete env.CLAUDECODE;
    // A `FORCE_HYPERLINK` that carries our marker was set by an agent-board this daemon was started from (inside one of
    // its Claude agents): not the user's, so it goes, and the setting decides afresh. The same rule as Settings reports.
    const own = userForcedHyperlink(env);
    if (env[FORCED_HYPERLINK_ENV] !== undefined) {
      delete env.FORCE_HYPERLINK;
      delete env[FORCED_HYPERLINK_ENV];
    }
    // Claude Code prints OSC 8 links only when it thinks the terminal wants them. A value of the user's own wins.
    if (harness === 'claude') {
      const forced = options.clickableLinks() && own === null;
      if (forced) {
        env.FORCE_HYPERLINK = '1';
        env[FORCED_HYPERLINK_ENV] = '1';
      }
      hyperlinked.set(id, forced);
    }
    sessions.start({
      id,
      harness,
      command,
      args,
      cwd,
      env: sessionEnv(id, env, { [HOOK_TOKEN_ENV]: token, [HOOK_URL_ENV]: options.hookUrl() }),
      zoneId: spec.zoneId,
      ...spec.size,
      hookTokenSha256: hashToken(token),
    });
    // An agent with no task waits for its session too: a message typed while its harness loads (or shows a startup
    // screen) sits unsent, or answers that screen. Codex fires no hook before its first prompt: its composer drawn says
    // its session is up.
    options.typeFirstPrompt(id, task, harness);
    return harness === 'codex' && harnessCommand.args.includes(CODEX_BYPASS_FLAG);
  };

  /** Choosing a free branch and creating it run one at a time per repo, so two spawns never pick the same name. */
  const inRepoQueue = keyedQueue();

  /**
   * The names of agents being started, by session id, so two starts never both take the same `new-agent-N`: held until
   * the agent is made, or its tile (a failed one too) dismissed.
   */
  const reservedNames = new Map<string, string>();

  /** The lowest `new-agent-N` no agent is called, or is being given: what an agent started with no task is named. */
  const freeAgentName = (stem = 'new-agent'): string => {
    const taken = new Set([...(selectNames.all() as { name: string }[]).map((row) => row.name), ...reservedNames.values()]);
    let n = 1;
    while (taken.has(`${stem}-${n}`)) n += 1;
    return `${stem}-${n}`;
  };

  /**
   * The repo a new agent's worktree is cut from, and the folder in it the agent starts in: the repo it was given (a
   * new scratch repo named after it, or a folder in a repo), else its zone's, else its group's default repo. A group
   * with none gives no repo: its agent runs in the group's own folder (see `begin`). `undo` removes a scratch repo made
   * for it, for a spawn that fails after.
   */
  const agentRepo = async (
    params: SpawnAgentParams,
    zone: ZoneRow | undefined,
    name: string,
    boardId: string,
  ): Promise<{ repoRoot: string; folder: string; undo?: () => Promise<void> }> => {
    const { repo } = params;
    if (repo !== undefined && 'scratch' in repo) {
      mkdirSync(options.scratchDir, { recursive: true });
      const slug = nameSlug(name);
      let path = join(options.scratchDir, slug);
      for (let n = 2; existsSync(path); n++) path = join(options.scratchDir, `${slug}-${n}`);
      const { repoRoot, undo } = await initProject(path);
      return { repoRoot, folder: '', undo };
    }
    if (repo !== undefined) {
      if (!isAbsolute(repo.path)) throw invalidParams(`repo path must be absolute, got ${repo.path}`);
      const found = await zoneFolder(repo.path);
      if (found.repoRoot === null) throw invalidParams(`${found.path} is not in a git repo: add a zone for it to run agents there outside git, or pick a repo`);
      return found;
    }
    if (zone === undefined) {
      // Loose on the board, it starts in the board's default repo, if it has one.
      const fallback = boardPath(boardId);
      if (fallback === null) throw invalidParams('pick a repo to start the agent in');
      return resolveZoneFolder(fallback);
    }
    if (zone.repo_root !== null) return { repoRoot: zone.repo_root, folder: zone.folder };
    if (zone.clone_repo !== null) {
      throw invalidParams(`${zone.name} is still cloning ${zone.clone_repo}: start agents once it has finished`);
    }
    if (zone.default_repo !== null) return resolveZoneFolder(zone.default_repo);
    throw invalidParams(`${zone.name} has no repo: pick one to start the agent in`);
  };

  /**
   * A new agent working in the repo's own checkout: nothing is made. It owns no branch (`''`, as an adopted agent in a
   * folder of the user's), whatever is checked out there, so no pull request, push or merge of the app can name that
   * branch as its own.
   */
  const inMainCheckout = async (repoRoot: string) => {
    const head = await runGit(repoRoot, ['rev-parse', 'HEAD']);
    return { branch: '', worktree: repoRoot, baseCommit: head.ok ? head.stdout : null, reviews: null };
  };

  /**
   * What a new agent's role template is filled with. A reviewer's issue, when it starts from none, is that of the agent
   * whose branch it reviews; its round counts the reviewers of the branch before it, and its previous review is the
   * last one's review file, if it left one. A running agent (`sessionId`) counts only the reviews before its own.
   */
  const templateValues = (agent: {
    repoRoot: string;
    branch: string;
    worktree: string;
    reviews: { branch: string } | null;
    issue: Pick<LinkedIssue, 'provider' | 'id'> | null;
    sessionId?: string;
  }): TemplateValues => {
    const reviewed = agent.reviews?.branch;
    const implementer =
      reviewed === undefined
        ? undefined
        : rows().findLast((row) => row.repo_root === agent.repoRoot && row.branch === reviewed);
    // Every earlier review of the branch, its reviewer on the board or not.
    const all = reviewed === undefined ? [] : (selectBranchReviews.all(agent.repoRoot, reviewed) as unknown as BranchReviewRow[]);
    const own = agent.sessionId === undefined ? -1 : all.findLastIndex((review) => review.session_id === agent.sessionId);
    const earlier = own === -1 ? all : all.slice(0, own);
    const previous = earlier.at(-1);
    const implementerIssue = implementer === undefined ? null : rowIssue(implementer);
    const issue = agent.issue ?? implementerIssue;
    return {
      // With no issue, "none": never its branch, which reads as an issue it isn't.
      issue: issue === null ? 'none' : shortIssueId(issue),
      branch: reviewed ?? agent.branch,
      worktree: agent.worktree,
      prev_review: (previous && previousReview(previous)) ?? 'none',
      round: String(earlier.length + 1),
      impl_worktree: reviewed === undefined ? agent.worktree : (implementer?.worktree ?? 'none'),
      prev_sha: previous?.head ?? 'none',
    };
  };

  /** `values` with a crew's round and last review in place of the branch's, for a crew's reviewer. */
  const crewValues = (values: TemplateValues, crew: SpawnUsed['crewReview']): TemplateValues =>
    crew === undefined ? values : { ...values, round: String(crew.round), prev_review: crew.previous ?? 'none' };

  /** An earlier review of a branch: the copy kept of it, else the file its reviewer, still on the board, left. */
  const previousReview = (review: BranchReviewRow): string | undefined => {
    if (review.review_path !== null) return review.review_path;
    const reviewer = review.session_id === null ? undefined : getRow(review.session_id);
    return reviewer === undefined ? undefined : leftReview(reviewer.worktree, review.head, reviewer.brought_reviews, options.log)?.path;
  };

  /**
   * The zone a new agent's issue comes from: `issueZoneId`, which must have a tracker; else whichever zone's tracker
   * would have it (`issueZoneOf`), as a zone is only a group: its own, the one that names the issue's team,
   * else the tracker its key names when no zone has that team or repo, else its starter's, one of its repo.
   */
  const issueZone = (params: SpawnAgentParams & { issueId: string }, zone: ZoneRow | undefined, spawnedBy: string | undefined): IssueSource | undefined => {
    if (params.issueZoneId !== undefined) {
      const from = getZone(params.issueZoneId);
      if (from === undefined || from.tracker_provider === null) throw invalidParams(`${from?.name ?? `zone ${params.issueZoneId}`} has no tracker to read issues from`);
      return from.id;
    }
    const zones = (selectZones.all() as unknown as ZoneRow[]).map((row) => ({
      id: row.id,
      name: row.name,
      repoRoot: row.repo_root ?? row.default_repo,
      tracker: row.tracker_provider === null || row.tracker_scope === null ? null : { provider: row.tracker_provider, scope: row.tracker_scope, project: row.tracker_project },
      createdAt: row.created_at,
    }));
    const repo = params.repo !== undefined && 'path' in params.repo ? params.repo.path : (zone?.repo_root ?? zone?.default_repo ?? null);
    const spawnerZoneId = spawnedBy === undefined ? null : (getRow(spawnedBy)?.zone_id ?? null);
    const found = issueZoneOf({ issueId: params.issueId, zoneId: zone?.id ?? null, spawnerZoneId, repo }, zones);
    if (typeof found === 'string') {
      if (params.issueAsTyped === true) return undefined;
      throw invalidParams(found);
    }
    return 'id' in found ? found.id : found;
  };

  const starts = createAgentStarts(options.broadcast);

  /** Each agent's first message as its row now has it, for a retry of a start whose harness exited before its first hook. */
  const firstMessages = new Map<string, (row: AgentRow) => string>();
  /** Whether each Claude agent's latest session got our `FORCE_HYPERLINK=1` (`DaemonSettings.clickableLinks`), by session id. */
  const hyperlinked = new Map<string, boolean>();

  /**
   * `work`, unless it takes longer than a start's step may: then the start fails, saying `what` took too long, and
   * whatever `work` made once it does finish is undone by `late`.
   */
  const within = <T>(work: Promise<T>, what: string, late?: (made: T) => Promise<void>): Promise<T> => {
    const limitMs = options.startStepTimeoutMs ?? START_STEP_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (late !== undefined) void work.then(late).catch(() => {});
        reject(invalidParams(`${what} took longer than ${limitMs >= 60_000 ? `${limitMs / 60_000} min` : `${limitMs / 1000} s`}`));
      }, limitMs);
      timer.unref();
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  };

  /** The agent `sessionId` as far as huddles go, for `huddlePlace`. */
  const chatOf: ChatOf = (sessionId) => {
    const row = getRow(sessionId);
    return row === undefined ? undefined : { name: row.name, huddle: row.huddle, huddleChat: row.huddle_chat === 1, lead: row.huddle_lead === 1 };
  };

  /**
   * What a start another agent asks for is cut from, so it never runs under project config a branch chose
   * (`checkBaseConfig`): its base branch and the commit checked, and for a reviewer the commit whose config it gets instead. A reviewer
   * given no base has the branch checked out in the repo. In a linked worktree it names as the repo, unless the user
   * chose it (`userChose`), the config is compared with another HEAD (`configHead`), and what is checked out there is a base too.
   * Checked before its tile is on the board, so a refusal leaves nothing behind, and again, in the repo `cutIn`, as its
   * worktree is cut: by then, on a retry above all, the branch may have moved. Undefined when there is nothing to check,
   * or `begin` refuses it for what it is.
   */
  const underRepoConfig = async (
    params: SpawnAgentParams,
    spawnedBy: string | undefined,
    used: SpawnUsed | undefined,
    cutIn?: { repoRoot: string; folder: string },
  ): Promise<{ baseBranch?: string; commit?: string; configFrom?: string } | undefined> => {
    if (spawnedBy === undefined && used?.repoConfig !== true) return undefined;
    const reviewer = typeof params.role === 'string' && REVIEWER_ROLES.includes(roleChoice(params.role).role);
    if (!reviewer && params.baseBranch === undefined && params.repo === undefined) return undefined;
    if (params.checkout === 'main' || (params.repo !== undefined && 'scratch' in params.repo)) return undefined;
    const zoneId = startZoneId(params, reviewer);
    const zone = zoneId === null ? undefined : getZone(zoneId);
    if (zoneId !== null && zone === undefined) return undefined;
    if (params.repo === undefined && zone !== undefined && hasNoRepo(zone)) return undefined;
    const at = cutIn ?? (await agentRepo(params, zone, params.name ?? '', boardFor({ boardId: params.boardId, zoneId, agentId: spawnedBy })));
    // A repo named on the user's own command is theirs to choose; the daemon's own starts name the one an agent works in.
    const named = params.repo !== undefined && (spawnedBy !== undefined || used?.agentsRepo === true);
    const against = named ? await configHead(at.repoRoot) : undefined;
    const branch = params.baseBranch ?? (reviewer ? await checkedOutBranch(at.repoRoot).catch(wrapInvalid) : undefined);
    if (branch === undefined && against === undefined) return undefined;
    const { name, commit, configFrom } = await checkBaseConfig({ ...at, against }, branch === undefined ? 'HEAD' : { branch }, reviewer);
    return { ...(name === null ? {} : { baseBranch: name }), ...(commit === undefined ? {} : { commit }), ...(configFrom === undefined ? {} : { configFrom }) };
  };

  const chosenRepos = createChosenRepos(db);
  const selectUserPlace = db.prepare(
    'SELECT 1 WHERE EXISTS (SELECT 1 FROM zones WHERE repo_root = :root OR default_repo = :root) OR EXISTS (SELECT 1 FROM boards WHERE default_repo = :root)',
  );
  const selectDefaultsInside = db.prepare("SELECT DISTINCT default_repo AS path FROM zones WHERE substr(default_repo, 1, length(:root) + 1) = :root || '/'");
  const selectCutFrom = db.prepare('SELECT repo_root FROM agents WHERE worktree = ? AND repo_root <> worktree');
  /**
   * Whether the user chose the linked worktree at `root`: for a zone or a board, a folder in it included, or for an agent
   * they started (`chosenRepos`). Never one the app made for an agent on the board, whoever picked it since: what is
   * committed there is that agent's.
   */
  const userChose = async (root: string): Promise<boolean> => {
    if (selectCutFrom.get(root) !== undefined) return false;
    if (selectUserPlace.get({ root }) !== undefined || chosenRepos.has(root)) return true;
    for (const { path } of selectDefaultsInside.all({ root }) as { path: string }[]) {
      // A folder of another repo inside it, or one that is gone, chooses nothing.
      if ((await resolveZoneFolder(path).catch(() => undefined))?.repoRoot === root) return true;
    }
    return false;
  };
  /**
   * The HEAD that project config in `root`, a repo an agent named, is compared with, when not its own: in a linked
   * worktree the user didn't choose, that is the HEAD of the checkout the app cut it from, if the user chose that one,
   * else of the repo's main checkout.
   */
  const configHead = async (root: string): Promise<ConfigHead | undefined> => {
    if (!(await isLinkedWorktree(root).catch(wrapInvalid)) || (await userChose(root))) return undefined;
    const from = (selectCutFrom.get(root) as { repo_root: string } | undefined)?.repo_root;
    if (from !== undefined && existsSync(from) && (await userChose(from))) return { dir: from, rev: 'HEAD', name: `the HEAD of ${from}` };
    // Git reads `main-worktree/` as the main checkout's (a bare repo's own) before any branch or tag of that name.
    return { dir: root, rev: 'main-worktree/HEAD', name: "the HEAD of the repo's main checkout" };
  };

  /**
   * The zone a new agent is in: its own, but a reviewer that goes inside the huddle of the agent it reviews sits in that
   * huddle's chat's zone, as from the CLI.
   */
  const startZoneId = (params: SpawnAgentParams, reviewer: boolean): string | null => {
    const reviewsInside = params.huddleChat === true && params.baseAgent !== undefined && typeof params.role === 'string';
    const insideChat = reviewsInside ? reviewedHuddle(params, reviewer, chatOf) : null;
    return (insideChat === null ? undefined : getRow(insideChat)?.zone_id) ?? params.zoneId;
  };

  /** Whether the zone is a group with no repo, nor one on its way: its agents run in the group's own folder. */
  const hasNoRepo = (zone: ZoneRow): boolean => zone.repo_root === null && zone.clone_repo === null && zone.default_repo === null;

  /**
   * Checks what a new agent is asked for, then puts its tile on the board (an `AgentStart`) and starts it: `done`
   * settles with the agent once its session runs, or with why it failed, which its tile keeps. Nothing before the tile
   * is on the board waits on another process: what needs git or the harness's path is checked as its first step.
   */
  const begin = (
    params: SpawnAgentParams,
    spawnedBy?: string,
    place?: FolderPlace,
    used?: SpawnUsed,
  ): { sessionId: string; done: Promise<Agent> } => {
    const { harness = 'claude', prompt = '', name, issueId, position } = params;
    const zoneId = startZoneId(params, typeof params.role === 'string' && REVIEWER_ROLES.includes(roleChoice(params.role).role));
    const zone = zoneId === null ? undefined : getZone(zoneId);
    if (zoneId !== null && zone === undefined) throw invalidParams(`no zone ${zoneId}`);
    if (zoneId === null && position === undefined) throw invalidParams('an agent loose on the board needs a position');
    // On the board asked for, else its zone's, else the board of the agent that starts it, else the board in view.
    const boardId = boardFor({ boardId: params.boardId, zoneId, agentId: spawnedBy });
    if (harness !== 'claude' && harness !== 'codex') throw invalidParams(`unknown harness ${String(harness)}`);
    const model = params.model?.trim() || null;
    // Passed to the harness as an argument: never an option of its own.
    if (model !== null && !MODEL_NAME.test(model)) throw invalidParams(`${model} is not a model name`);
    const notTaken = params.effort === undefined ? undefined : effortRefusal(options.harnessModels(), harness, model, params.effort);
    if (notTaken !== undefined) throw invalidParams(notTaken);
    const launchSettings = launchSettingsParam(params.launchSettings, harness);
    if (params.role !== undefined && typeof params.role !== 'string') throw invalidParams('role must be a string');
    // A built-in role, or a custom one by its name.
    const choice = params.role === undefined ? null : roleChoice(params.role);
    if (params.template !== undefined && (typeof params.template !== 'string' || choice?.name == null)) {
      throw invalidParams('only a named role starts with a template of its own: a built-in role starts with its zone’s');
    }
    if (params.template !== undefined && params.noTemplate === true) throw invalidParams('give a template or noTemplate, not both');
    if (params.template !== undefined && params.template.length > MAX_ROLE_TEMPLATE_LENGTH) {
      throw invalidParams(`a template is at most ${MAX_ROLE_TEMPLATE_LENGTH} characters`);
    }
    // Not asked for, it is its role's default from Settings, else every new agent's.
    const effort = params.effort ?? options.defaultEffort(harness, model, launchRole({ role: choice?.role ?? null, role_name: choice?.name ?? null }));
    // A reviewer checks out the branch it reviews, detached: it has none of its own.
    const reviewer = choice !== null && REVIEWER_ROLES.includes(choice.role);
    if (reviewer && params.branch !== undefined) {
      throw invalidParams('a reviewer works on a detached checkout of the branch it reviews: it takes no branch of its own');
    }
    if (params.checkout !== undefined && params.checkout !== 'main' && params.checkout !== 'worktree') {
      throw invalidParams(`unknown checkout ${String(params.checkout)}`);
    }
    // Given no repo in a group with none, it runs in the group's own folder, outside git: no worktree, branch or review.
    const inGroup = place === undefined && params.repo === undefined && zone !== undefined && hasNoRepo(zone);
    if (inGroup && (reviewer || params.branch !== undefined || params.baseBranch !== undefined)) {
      throw invalidParams(`${zone.name} has no repo for a branch, base branch or reviewer: give the agent one to work in`);
    }
    // The folder outside git the group was added for, else the one the app makes for it.
    const folder = inGroup ? (zone.group_folder ?? groupFolder(options.groupsDir, zone.id)) : undefined;
    const huddle = huddlePlace(params, spawnedBy, chatOf, reviewer);
    const at: FolderPlace | undefined =
      place ?? (folder === undefined ? builderPlace(params, huddle) : { cwd: folder, repoRoot: folder, readOnly: false });
    // The repo's own checkout, with no worktree, is the user's to give (ADR-0011): an orchestrator's agents each get their own.
    const mainCheckout = params.checkout === 'main' && at === undefined;
    if (mainCheckout && spawnedBy !== undefined) throw invalidParams("an orchestrator's agents each work in a worktree of their own");
    if (mainCheckout && (reviewer || params.branch !== undefined || params.baseBranch !== undefined)) {
      throw invalidParams("an agent in the repo's own checkout takes no branch, base branch or reviewer role: it works on the branch checked out there");
    }
    const fromZone = issueId === undefined ? undefined : issueZone({ ...params, issueId }, zone, spawnedBy);
    const id = used?.sessionId ?? randomUUID();
    // Named for now by what it was given; one started from an issue is named after it once the issue is read.
    // A huddle's chat is its huddle's tile, titled as the huddle is: by its issue, else what it is for, else its prompt,
    // as any agent's tile, else `huddle-N`. A prefab's chat has its role and starts from its brief: never by that.
    const shownName =
      name?.trim() ||
      (issueId !== undefined
        ? ticketLabel(issueId) || freeAgentName('huddle')
        : params.huddleChat === true
          ? defaultName(params.purpose ?? '') || (params.role === undefined ? defaultName(prompt) : '') || freeAgentName('huddle')
          : defaultName(prompt) || freeAgentName());
    // Kept until its agent is made or its tile dismissed, so no other start takes the name meanwhile.
    reservedNames.set(id, shownName);
    const shown: NewStart = { sessionId: id, boardId, zoneId, position: position ?? null, name: shownName, harness, model, effort, spawnedBy: spawnedBy ?? null, huddleChat: huddle.huddleChat };
    const run = (progress: StartProgress, allowProjectCodexConfig: boolean) =>
      startAgent({ id, shownName, params, boardId, spawnedBy, place: at, plain: folder !== undefined, used, zone, harness, model, effort, launchSettings, choice, reviewer, mainCheckout, fromZone, huddle, allowProjectCodexConfig }, progress);
    const progress = starts.open(shown, {
      retry: (again, allow) => void run(again, allow).catch(() => {}),
      dismissed: () => reservedNames.delete(id),
    });
    return { sessionId: id, done: run(progress, params.allowProjectCodexConfig ?? false) };
  };

  /**
   * Runs a start's steps, each shown on its tile as it goes: the checks that need git or the harness's path, the issue
   * read, the repo and worktree made, the harness launched. Each step that waits on another process gives up after
   * `START_STEP_TIMEOUT_MS`. What was made is undone if a later step fails (a launched harness is stopped), and when
   * the tile was dismissed, or its zone removed, before its session would run. The agent takes the name and place its
   * tile has then: the user may have renamed or moved it meanwhile.
   */
  const startAgent = async (
    start: {
      id: string;
      /** The name its tile was first shown with. */
      shownName: string;
      params: SpawnAgentParams;
      boardId: string;
      spawnedBy: string | undefined;
      place: FolderPlace | undefined;
      /** Its place is its group's own folder, outside git. */
      plain: boolean;
      used: SpawnUsed | undefined;
      zone: ZoneRow | undefined;
      harness: Harness;
      model: string | null;
      effort: Effort | null;
      launchSettings: LaunchSettings | undefined;
      choice: ReturnType<typeof roleChoice> | null;
      reviewer: boolean;
      /** It works in the repo's own checkout: no worktree is made for it. */
      mainCheckout: boolean;
      /** Where its issue is read from: a zone's tracker, by the zone's id, or the tracker its key names. */
      fromZone: IssueSource | undefined;
      /** The huddle it is the chat or a helper of, as asked for and checked. */
      huddle: HuddlePlace;
      allowProjectCodexConfig: boolean;
    },
    progress: StartProgress,
  ): Promise<Agent> => {
    const { id, shownName, params, boardId, spawnedBy, place, plain, used, zone, harness, model, effort, launchSettings, choice, reviewer, mainCheckout, fromZone, huddle, allowProjectCodexConfig } = start;
    const { zoneId, name, issueId, cols, rows } = params;
    // The daemon's own mark is kept whatever follows it: a start must never read as the user's for what it quotes.
    const given = (params.prompt ?? '').trim();
    const own = ownLeadingMark(params, given);
    const prompt = own + breakDeviceMark(given.slice(own.length));
    const role = choice?.role ?? null;
    // What was made for it so far, undone if it fails to start: its harness, its worktree and branch, then any scratch repo.
    const undo: (() => Promise<void>)[] = [];
    /** Stops a start whose tile was dismissed, or whose zone went, before anything more is made for it. */
    const stillWanted = () => {
      if (progress.dismissed) throw invalidParams('its start was dismissed');
      const { zoneId: tileZone } = progress.start;
      if (tileZone !== null && getZone(tileZone) === undefined) throw invalidParams('its zone was removed');
    };
    try {
      await within(requireHarness(harness), `finding ${harness}`);
      // A typed branch is checked before anything is made for the agent, a scratch repo included.
      const typedBranch = params.branch === undefined ? undefined : await within(checkedBranchName(params.branch), 'checking its branch name').catch(wrapInvalid);
      // Its base reaches git only as `refs/heads/<base>`; checked all the same, so no name is ever read as an option.
      if (params.baseBranch !== undefined) await within(checkedBranchName(params.baseBranch), 'checking its base branch').catch(wrapInvalid);
      requireHookShim(harness);
      stillWanted();
      // Started from an issue: the issue comes first in its prompt, and names its branch.
      if (fromZone !== undefined) progress.step('issue', 'now');
      const read = fromZone === undefined || issueId === undefined ? undefined : within(typeof fromZone === 'string' ? options.trackers.issue(fromZone, issueId) : options.trackers.issueFrom(fromZone, issueId), 'reading the issue');
      // Asked to, an issue whose tracker isn't connected goes to the agent as typed, as one no tracker would have does.
      // So does one whose key the credential store can't read: the read failed outside the tracker (no RPC error), and
      // asking whether it is connected fails too. Any other tracker error still fails the start.
      const asTyped = async (error: unknown): Promise<undefined> => {
        if (notConnected(error)) return undefined;
        const provider = typeof fromZone === 'string' ? options.trackers.zoneTracker(fromZone)?.provider : fromZone?.provider;
        if (error instanceof RpcMethodError || provider === undefined || TRACKER_PROVIDERS[provider].auth !== 'apiKey') throw error;
        if (await options.trackers.connected(provider).then(() => true, () => false)) throw error;
        options.log(`starting on ${issueId} as typed: ${TRACKER_PROVIDERS[provider].name}'s key can't be read: ${errorMessage(error)}`);
        return undefined;
      };
      const fromIssue = params.issueAsTyped === true ? await read?.catch(asTyped) : await read;
      if (fromIssue !== undefined) progress.step('issue', 'done', shortIssueId(fromIssue.issue));
      else if (fromZone !== undefined && issueId !== undefined) progress.step('issue', 'done', issueId);
      stillWanted();
      const typed = issueId !== undefined && fromIssue === undefined && params.issueAsTyped === true ? typedIssuePrompt(issueId) : undefined;
      // The daemon's own mark heading the prompt (an intake flow's item, a clock's run) stays at the head of all of it,
      // where alone it is read. A caller's mark stays where the caller put it, under the template.
      const mark = ownLeadingMark(params, prompt.trim());
      const task = [fromIssue && issuePrompt(fromIssue.issue), typed, prompt.trim().slice(mark.length)].filter(Boolean).join('\n\n');
      // Named after its issue as people write it in its scope (`#34`, not `acme/app#34`), else after its task, else
      // `new-agent-N` when it starts at its prompt; unless the user renamed its tile already.
      const renamed = progress.start.name !== shownName;
      const agentName = renamed
        ? progress.start.name
        : name?.trim() ||
          (fromIssue
            ? issueName(shortIssueId(fromIssue.issue), fromIssue.issue.title)
            : typed !== undefined
              ? // Passed on as typed: named after its huddle, and what it was asked, never the line telling it to look it up.
                params.huddleChat === true || defaultName(prompt) === ''
                ? shownName
                : cutName(`${shownName}: ${defaultName(prompt)}`)
              : task === '' || params.huddleChat === true
                ? shownName
                : defaultName(task) || shownName);
      reservedNames.set(id, agentName);
      if (!renamed) progress.rename(agentName);
      if (place === undefined && !mainCheckout) progress.step('worktree', 'now');
      const { repoRoot, folder, undo: undoRepo } =
        place === undefined
          ? await within(agentRepo(params, zone, agentName, boardId), 'creating the project', async (made) => made.undo?.())
          : { repoRoot: place.repoRoot, folder: '', undo: undefined };
      if (undoRepo !== undefined) undo.unshift(undoRepo);
      stillWanted();
      // Whether it is given a linked worktree as its repo, and by the user's own choice: a reviewer goes where the work is.
      const linked = place === undefined && params.repo !== undefined && 'path' in params.repo && (await within(isLinkedWorktree(repoRoot), 'reading the repo').catch(wrapInvalid));
      const byUser = used?.byUser === true && !reviewer;
      const chosen = linked && byUser && selectCutFrom.get(repoRoot) === undefined;
      // One only agents chose isn't: the app fills in the latest, and starting there would make it the user's choice.
      const offered = !linked || byUser || (await userChose(repoRoot));
      // The review files a reviewer's checkout came with, noted before it starts: none is its own.
      let brought: string | undefined;
      // The project config a reviewer starts under, which its later starts are checked against.
      let configRecord: string | undefined;
      // What its first message says of the project config put back in a reviewer's checkout, when any was.
      let configNote: string | undefined;
      // Timed inside the repo's queue, so a step that gives up frees it for the next start in the repo. `owns` is whether
      // a worktree and branch were made for it, which deleting it removes.
      const { branch, worktree, baseCommit, reviews, owns } = place !== undefined ? { branch: '', worktree: place.cwd, baseCommit: null, reviews: null, owns: false } : mainCheckout ? { ...(await within(inMainCheckout(repoRoot), 'reading the checkout')), owns: false } : await inRepoQueue(repoRoot, () => within((async () => {
        const under = await underRepoConfig(params, spawnedBy, used, { repoRoot, folder });
        // A base on a remote only (`origin/<branch>`) is made a local branch first.
        const baseBranch = under?.baseBranch ?? (params.baseBranch === undefined ? undefined : await localBaseBranch(repoRoot, params.baseBranch).catch(wrapInvalid));
        // The commit just checked, where there was a check: never what its branch has moved to since.
        const base = under?.commit === undefined ? baseBranch : { commit: under.commit };
        if (reviewer) {
          const reviewed = baseBranch ?? (await checkedOutBranch(repoRoot).catch(wrapInvalid));
          const worktree = freeWorktreePath(agentWorktreePath(options.worktreesDir, repoRoot, `${reviewed}-review`));
          const configFrom = under?.configFrom;
          const made = await addDetachedWorktree(repoRoot, worktree, base ?? reviewed, configFrom === undefined ? undefined : { from: configFrom, folder, privateDir: options.configCheckoutsDir }).catch(wrapInvalid);
          brought = broughtReviews(worktree);
          configRecord = made.configRecord ?? BRANCH_CONFIG;
          if (made.configPutBack.length > 0) configNote = projectConfigNote(configFrom!, { branch: reviewed, head: made.commit }, { paths: made.configPutBack, behindLinks: made.behindLinks, writtenOtherwise: made.writtenOtherwise }, folder);
          return { branch: '', worktree, baseCommit: made.commit, reviews: { branch: reviewed, head: made.commit }, owns: true };
        }
        const branch =
          typedBranch !== undefined
            ? await freeTypedBranch(repoRoot, typedBranch).catch(wrapInvalid)
            : fromIssue
              ? await freeBranchName(repoRoot, fromIssue.branch)
              : agentBranchName(agentName);
        const worktree = agentWorktreePath(options.worktreesDir, repoRoot, branch);
        // A repo with no commits yet, and a git too old to branch a worktree from none: it works in the repo's own
        // checkout instead, as an orchestrator in the main checkout does (ADR-0011). Nothing is committed for it.
        if (!(await addWorktree(repoRoot, worktree, branch, base).catch(wrapInvalid))) {
          // A branch asked for by name can't be had there: said so, rather than dropped.
          if (typedBranch !== undefined) {
            throw invalidParams(`${basename(repoRoot)} has no commits yet, and this git is too old (before 2.42) to start ${typedBranch} with none: update git, or start the agent without a branch`);
          }
          return { ...(await inMainCheckout(repoRoot)), owns: false };
        }
        // What its work is reviewed against: the commit it started from, or, on a branch begun with no commit
        // before it, the empty tree, as all of the branch is its work.
        const head = await runGit(worktree, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
        const start = head.ok ? head : await runGit(worktree, ['hash-object', '-t', 'tree', '/dev/null']);
        return { branch, worktree, baseCommit: start.ok ? start.stdout : null, reviews: null, owns: true };
      })(), 'creating the worktree', async (made) => {
        if (made.owns) await removeWorktree(repoRoot, made.worktree, made.branch);
      }));
      // A folder it was put in is not its own: it stays.
      if (owns) undo.unshift(() => removeWorktree(repoRoot, worktree, branch));
      if (place === undefined && !mainCheckout) progress.step('worktree', 'done', branch || basename(worktree));
      stillWanted();
      // Their values go to the keychain before it launches with them, never to the database: its row gets the names.
      if (launchSettings !== undefined && !isEmptyLaunchSettings(launchSettings)) {
        undo.unshift(() => options.launchSettings.forget(id));
        await options.launchSettings.put(id, launchSettings);
        stillWanted();
      }
      progress.step('launch', 'now');
      // The tile shows the issue already: describe the work by the typed task, else the issue's own description.
      // A queue's job the user didn't write is described by its text: its prompt starts with the board's line.
      const jobText = jobTextIn(params);
      const description =
        (jobText && breakDeviceMark(jobText.trim())) || prompt.trim() || (fromIssue && issueWords(fromIssue.issue)) || task || (reviews === null ? '' : `Reviews ${reviews.branch}`);
      // A role's template comes first, filled in for this agent; then the issue, then what was typed.
      const templateZone = zoneId ?? repoZoneFor(null, repoRoot)?.id ?? null;
      const templateBody = choice === null || params.noTemplate === true ? '' : (params.template ?? options.roleTemplates.body(templateZone, repoRoot, choice));
      const valuesFor = (issue: Pick<LinkedIssue, 'provider' | 'id'> | null) => templateValues({ repoRoot, branch, worktree, reviews, issue });
      const filledWith = (values: TemplateValues): string => {
        const filled = fillTemplate(templateBody, values).trim();
        // A named role's template may be an orchestrator's: checked as its text, filled in, whoever starts the agent.
        if (choice?.name != null) checkNamedTemplate(choice.name, filled);
        return filled;
      };
      const values = templateBody === '' ? undefined : crewValues(valuesFor(fromIssue?.issue ?? null), used?.crewReview);
      const template = values === undefined ? '' : filledWith(values);
      if (used !== undefined) {
        used.template =
          template === ''
            ? null
            : params.template !== undefined
              ? `the crew prefab's ${choice!.name} template`
              : options.roleTemplates.describe(templateZone, repoRoot, choice!);
      }
      const messageOf = (template: string, task: string | undefined) => mark + breakDeviceMark([template, configNote, task].filter(Boolean).join('\n\n'));
      const firstMessage = messageOf(template, task);
      const bypassHookTrust = zoneBypassHookTrust(zoneId, repoRoot);
      const roleName = choice?.name ?? null;

      // A folder zone's folder may be untracked, so missing from the new worktree.
      const cwd = folder === '' ? worktree : join(worktree, folder);
      // Only the folder the app makes for a group is private: a worktree's keep the modes the user's umask gives them.
      mkdirSync(cwd, { recursive: true, mode: inGroupFolder(options.groupsDir, cwd) ? 0o700 : undefined });
      const readOnly = place?.readOnly === true;
      // Where its tile is now, and what it is called.
      const tile = progress.start;
      checkConfigLinks(worktree, cwd, used?.usersStart === true);
      const bypassed = launch({
        id,
        harness,
        model,
        effort,
        bypassHookTrust: bypassHookTrust === 1,
        zoneId: tile.zoneId,
        cwd,
        worktree,
        task: firstMessage === '' ? undefined : firstMessage,
        allowProjectCodexConfig,
        size: { cols, rows },
        readOnly,
        role: launchRole({ role, role_name: roleName }),
        ...(launchSettings === undefined ? {} : { launchSettings }),
      });
      // Should the agent not be made after all, its harness must not run on with no tile.
      undo.unshift(() => sessions.kill(id, 'its start failing').then(() => sessions.forget(id)));
      // The session already runs, but its hooks can't arrive before this synchronous insert. It is idle until its
      // SessionStart hook says it runs.
      insert({
        sessionId: id,
        // The tile may have been moved meanwhile: into a zone, it is on that zone's board.
        boardId: tile.zoneId === null ? boardId : boardFor({ zoneId: tile.zoneId }),
        zoneId: tile.zoneId,
        repoRoot,
        bypassHookTrust,
        model,
        effort,
        role,
        roleName,
        name: tile.name,
        description,
        branch,
        worktree,
        issue: fromIssue?.issue ?? null,
        issueWords: jobText !== undefined ? JOB_WORDS : fromIssue !== undefined && prompt.trim() === '' ? 1 : 0,
        position: tile.position === null ? null : { ...tile.position, z: frontZ(db) },
        baseCommit,
        ownsWorktree: owns,
        spawnedBy,
        reviews,
      });
      reservedNames.delete(id);
      if (firstMessage !== '') {
        const started = getRow(id)!;
        firstMessages.set(id, (row) => {
          // A typed command that was the whole message stays so, as in `storedPrompt`: an issue before it would make it text.
          if (sameIssue(started, row) || (firstMessage === prompt.trim() && startsAsCommand(firstMessage))) return firstMessage;
          const now = values === undefined ? '' : filledWith({ ...values, issue: valuesFor(rowIssue(row)).issue });
          if (row.issue_words !== 0 && row.issue_words !== JOB_WORDS) return messageOf(now, storedPrompt(row));
          // The issue it has now, then what the user typed: whole, as the row's description of it is cut. `typed` is
          // left out: it names the issue the agent was started on.
          return messageOf(now, issueThenTask(row, prompt.trim().slice(mark.length)));
        });
        options.promptQueued(id);
      }
      // What it is for, as `setStatus` keeps it: one line, cut to the cap.
      const purpose = cutPurpose(promptLine(params.purpose ?? ''));
      if (purpose !== '') setPurpose.run(purpose, id);
      const names = launchSettingNamesColumn(launchSettings);
      if (names !== null) setLaunchSettings.run(names, id);
      if (brought !== undefined) setBroughtReviews.run(brought, id);
      if (configRecord !== undefined) setProjectConfig.run(configRecord, id);
      if (readOnly) setReadOnly.run(id);
      if (plain) setPlainFolder.run(id);
      if (place?.master === true) setMaster.run(id);
      if (huddle.huddle !== null || huddle.huddleChat) {
        // A huddle puts its starts where Settings says; an orchestrator's, on the board, since it builds nothing itself.
        const newAgentsOn = !huddle.huddleChat ? null : isOrchestratorRole(params.role ?? null) ? 'board' : (options.newAgentsOn?.() ?? 'huddle');
        setHuddle.run(huddle.huddle, huddle.huddleChat ? 1 : 0, huddle.lead ? 1 : 0, newAgentsOn, huddle.reportsToStarter === true ? 1 : 0, id);
      }
      if (spawnedBy !== undefined) {
        options.records.put(spawnedBy, { kind: 'crew', key: id });
      }
      if (reviews !== null) insertBranchReview.run(repoRoot, reviews.branch, reviews.head, id);
      if (chosen) chosenRepos.add(repoRoot);
      // A repo it was given is offered again, once it has an agent in it.
      if (offered && params.repo !== undefined && 'path' in params.repo) options.rememberFolder(folderPath(repoRoot, folder));
      const agent = get(id)!;
      options.log(`spawned ${harness} agent ${id} on ${branch} in ${worktree}${bypassed ? ` with ${CODEX_BYPASS_FLAG}` : ''}`);
      // Its tile turns into the agent's: the agent first, so the board never shows neither.
      options.broadcast({ type: 'agent.updated', agent });
      if (spawnedBy !== undefined) announce(spawnedBy);
      // A helper the chat didn't start itself shows in its huddle all the same.
      if (huddle.huddle !== null && huddle.huddle !== spawnedBy) announce(huddle.huddle);
      progress.end();
      watch(id, harness, cwd, worktree, bypassed, null);
      return get(id)!;
    } catch (error) {
      for (const step of undo) await step().catch(() => {});
      progress.fail((error as Error).message, error instanceof RpcMethodError && error.code === AGENT_ERROR.projectCodexConfig);
      throw error;
    }
  };

  return {
    launch,

    async spawn(params, spawnedBy, place, used) {
      const under = place === undefined ? await underRepoConfig(params, spawnedBy, used) : undefined;
      return begin({ ...params, ...(under?.baseBranch === undefined ? {} : { baseBranch: under.baseBranch }) }, spawnedBy, place, used).done;
    },

    async start(params, used) {
      const { sessionId, done } = begin(params, undefined, undefined, used);
      // Whatever fails from here on stays on its tile.
      done.catch(() => {});
      return { sessionId };
    },

    starts: starts.list,

    pending: starts,

    firstMessage: (row) => firstMessages.get(row.session_id)?.(row),

    roleTemplate(row, choice, crewReview) {
      const zoneId = row.zone_id ?? repoZoneFor(null, row.repo_root)?.id ?? null;
      const issue = rowIssue(row);
      const reviews = row.reviews_branch === null ? null : { branch: row.reviews_branch };
      const values = templateValues({ repoRoot: row.repo_root, branch: row.branch, worktree: row.worktree, reviews, issue, sessionId: row.session_id });
      return fillTemplate(options.roleTemplates.body(zoneId, row.repo_root, choice), crewValues(values, crewReview)).trim();
    },

    hyperlinked: (sessionId) => hyperlinked.get(sessionId),
    forget: (sessionId) => {
      firstMessages.delete(sessionId);
      hyperlinked.delete(sessionId);
    },

    async spawnReviewer({ of, name, branch: wanted, prompt, cols, rows }) {
      const implementer = getRow(of);
      if (implementer === undefined) throw invalidParams(`no agent ${of}`);
      await requireHarness(implementer.harness);
      const repoRoot = implementer.repo_root;
      const { branch, worktree } = await inRepoQueue(repoRoot, async () => {
        const branch = await freeBranchName(repoRoot, wanted);
        const worktree = agentWorktreePath(options.worktreesDir, repoRoot, branch);
        await addWorktree(repoRoot, worktree, branch, implementer.branch).catch(wrapInvalid);
        return { branch, worktree };
      });
      const loose = implementer.zone_id === null && implementer.x !== null && implementer.y !== null;
      // A reviewer's effort is its role's default, not the implementer's.
      const effort = options.defaultEffort(implementer.harness, implementer.model, 'reviewer');
      const id = randomUUID();
      // Its zone's setting as it starts, as for any start; with no zone of its repo left, the implementer's, as a
      // relaunch keeps its own: never looser than the agent it reviews.
      const bypassHookTrust = zoneBypassHookTrust(implementer.zone_id, repoRoot, implementer.codex_bypass_hook_trust);
      const role = { role: 'reviewer', role_name: null } as const;
      // The folder of its worktree the implementer works in, a folder zone's.
      const cwd = join(worktree, foldersOf(implementer.worktree, implementer.cwd)[0] ?? '');
      try {
        mkdirSync(cwd, { recursive: true });
        // Only the user asks for one (`review.start`): a round the board starts by itself is a crew's or a flow's spawn.
        checkConfigLinks(worktree, cwd, true);
        launch({
          id,
          harness: implementer.harness,
          model: implementer.model,
          effort,
          bypassHookTrust: bypassHookTrust === 1,
          zoneId: implementer.zone_id,
          cwd,
          worktree,
          task: breakDeviceMark(prompt),
          allowProjectCodexConfig: false,
          size: { cols, rows },
          role: launchRole(role),
        });
      } catch (error) {
        await removeWorktree(repoRoot, worktree, branch).catch(() => {});
        throw error;
      }
      insert({
        sessionId: id,
        boardId: implementer.board_id,
        zoneId: implementer.zone_id,
        repoRoot,
        bypassHookTrust,
        model: implementer.model,
        effort,
        role: role.role,
        roleName: role.role_name,
        name,
        description: `Reviews ${implementer.name}'s work on ${implementer.branch}`,
        branch,
        worktree,
        // Loose on the board with its implementer, it is put just below and right of it; in a zone, the zone lays it out.
        position: loose ? { x: implementer.x! + REVIEWER_OFFSET, y: implementer.y! + REVIEWER_OFFSET, z: frontZ(db) } : null,
        reviewOf: of,
        baseCommit: null,
        ownsWorktree: true,
      });
      options.promptQueued(id);
      options.log(`spawned ${implementer.harness} reviewer ${id} of ${of} on ${branch} in ${worktree}`);
      announce(id);
      return get(id)!;
    },

    async adopt({ sessionId, harness, name, description, zoneId, position, transcriptPath, place, size }) {
      if (getRow(sessionId) !== undefined) throw invalidParams(`${name} is already an agent`);
      await requireHarness(harness);
      requireHookShim(harness);
      let undo: (() => Promise<void>) | undefined;
      let at: { cwd: string; worktree: string; repoRoot: string; branch: string; ownsWorktree: boolean };
      if (place.kind === 'in-place') {
        at = { ...place, ownsWorktree: false };
      } else {
        const { repoRoot, base, folder } = place;
        const { branch, worktree } = await inRepoQueue(repoRoot, async () => {
          const branch = await freeBranchName(repoRoot, `${'branch' in base ? base.branch : nameSlug(name)}-resumed`);
          const worktree = agentWorktreePath(options.worktreesDir, repoRoot, branch);
          await addWorktree(repoRoot, worktree, branch, 'branch' in base ? base.branch : base).catch(wrapInvalid);
          return { branch, worktree };
        });
        undo = () => removeWorktree(repoRoot, worktree, branch);
        const cwd = folder === '' ? worktree : join(worktree, folder);
        mkdirSync(cwd, { recursive: true });
        at = { cwd, worktree, repoRoot, branch, ownsWorktree: true };
      }
      const bypassHookTrust = zoneBypassHookTrust(zoneId, at.repoRoot);
      // Its work from here on is what a review looks at: the commit it carries on from.
      const head = at.branch === '' ? undefined : await runGit(at.worktree, ['rev-parse', 'HEAD']).catch(() => undefined);
      const baseCommit = head?.ok ? head.stdout : null;
      // Codex's own id for its conversation is the session id its hooks reported.
      const codexSessionId = harness === 'codex' ? sessionId : null;
      let bypassed: boolean;
      try {
        if (harness === 'claude' && transcriptPath !== null) carryClaudeTranscript(transcriptPath, at.cwd);
        checkConfigLinks(at.worktree, at.cwd, true);
        bypassed = launch({
          id: sessionId,
          harness,
          model: null,
          effort: null,
          bypassHookTrust: bypassHookTrust === 1,
          zoneId,
          cwd: at.cwd,
          worktree: at.worktree,
          resume: { codexSessionId },
          allowProjectCodexConfig: false,
          size,
        });
      } catch (error) {
        await undo?.().catch(() => {});
        throw error;
      }
      insert({
        sessionId,
        boardId: boardFor({ zoneId }),
        zoneId,
        repoRoot: at.repoRoot,
        bypassHookTrust,
        model: null,
        effort: null,
        role: null,
        roleName: null,
        name,
        description,
        branch: at.branch,
        worktree: at.worktree,
        position: position ?? null,
        baseCommit,
        ownsWorktree: at.ownsWorktree,
        harnessSessionId: codexSessionId,
      });
      watch(sessionId, harness, at.cwd, at.worktree, bypassed, codexSessionId);
      options.log(`adopted ${harness} session ${sessionId} as an agent in ${at.cwd}`);
      announce(sessionId);
      return get(sessionId)!;
    },
  };
}

/**
 * The command that posts a `SessionStart` hook to the daemon. Claude runs no `http` hook for `SessionStart`, so that
 * one event is a `command` hook: curl sends its stdin to the session's hook URL with its token, both read from the
 * session's environment by the shell, so neither is on Claude's command line. `-q` (first) skips the user's
 * `~/.curlrc` and `--noproxy '*'` any proxy in their environment, either of which could lose or garble the post. It
 * prints the daemon's answer, and nothing (exiting 0) when the daemon can't be reached, so a start never fails on it.
 */
const CLAUDE_SESSION_START_COMMAND =
  `curl -q -sf --noproxy '*' -m ${HOOK_TIMEOUT_S - 1} -X POST -H 'content-type: application/json' ` +
  `-H "Authorization: Bearer $${HOOK_TOKEN_ENV}" --data-binary @- "$${HOOK_URL_ENV}" || true`;

/**
 * The status line Claude would run for an agent without ours: `project` when its project (the folder it starts in, or
 * its worktree's root, for a folder zone) sets one, which ours never stands in for, as it would run a repo's command
 * from trusted settings, past Claude's workspace trust; else the user's own command, from their settings; else none.
 */
export function configuredStatusLine(
  projects: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { project: true } | { user: string } | undefined {
  const read = (file: string): unknown => {
    try {
      const settings: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return typeof settings === 'object' && settings !== null && 'statusLine' in settings ? (settings as { statusLine: unknown }).statusLine : undefined;
    } catch {
      return undefined;
    }
  };
  const files = [...new Set(projects.filter((project) => project !== ''))].flatMap((project) => [join(project, '.claude', 'settings.local.json'), join(project, '.claude', 'settings.json')]);
  if (files.some((file) => read(file) != null)) return { project: true };
  const own = read(join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), '.claude'), 'settings.json')) as { type?: unknown; command?: unknown } | null | undefined;
  return own?.type === 'command' && typeof own.command === 'string' && own.command.trim() !== '' ? { user: own.command } : undefined;
}

/**
 * The status line command that posts what Claude passes it (its plan usage, `rate_limits`) to the daemon's `/usage`,
 * as `CLAUDE_SESSION_START_COMMAND` posts, beside the hook URL; then, with `own`, runs the status line Claude would
 * have run without ours on the same input, so its line, and whatever else it does, stay as they were. Nothing is
 * shown without one, as Claude shows none without a status line.
 */
export function claudeStatusLineCommand(own: string | undefined): string {
  const post =
    `in=$(cat); printf '%s' "$in" | curl -q -sf --noproxy '*' -m 1 -X POST -H 'content-type: application/json' ` +
    `-H "Authorization: Bearer $${HOOK_TOKEN_ENV}" --data-binary @- "\${${HOOK_URL_ENV}%/hooks}/usage" >/dev/null 2>&1`;
  return own === undefined ? `${post}; true` : `${post}; printf '%s' "$in" | {\n${own}\n}`;
}

/**
 * The `claude --settings` that sends every hook event to the daemon (ADR-0004): as an `http` hook, the token
 * interpolated from the session's environment by Claude so it never appears on the command line, except
 * `SessionStart`, which Claude runs only as a `command` hook (`CLAUDE_SESSION_START_COMMAND`). Claude waits on a
 * PermissionRequest hook a little longer than the daemon holds it at most (`permissionHoldMs`, the longer hold of a
 * request its terminal asks too), so the daemon's no-decision answer, not a timeout, is what ends the hold. Its status line posts the plan usage Claude
 * passes it to the daemon (`claudeStatusLineCommand`), running the user's own `ownStatusLine` after, if they have one;
 * with `ownStatusLine` null (its project sets a status line), it has none of ours, and Claude runs the project's.
 */
export function claudeSettings(hookUrl: string, permissionHoldMs: number, ownStatusLine?: string | null) {
  const handler = (timeout: number) => ({
    type: 'http',
    url: hookUrl,
    headers: { Authorization: `Bearer $${HOOK_TOKEN_ENV}` },
    allowedEnvVars: [HOOK_TOKEN_ENV],
    timeout,
  });
  const permissionTimeout = Math.ceil(permissionHoldMs / 1000) + PERMISSION_HOOK_MARGIN_S;
  return {
    ...(ownStatusLine === null ? {} : { statusLine: { type: 'command', command: claudeStatusLineCommand(ownStatusLine) } }),
    hooks: Object.fromEntries(
      CLAUDE_HOOK_EVENTS.map((event) => [
        event,
        [
          {
            hooks: [
              event === 'SessionStart'
                ? { type: 'command', command: CLAUDE_SESSION_START_COMMAND, timeout: HOOK_TIMEOUT_S }
                : handler(event === 'PermissionRequest' ? permissionTimeout : HOOK_TIMEOUT_S),
            ],
          },
        ],
      ]),
    ),
  };
}

/** What the board MCP server is called in a harness's MCP config. */
const BOARD_MCP_SERVER = 'agent-board';

/** The status line Codex draws under its composer for an agent: its model and reasoning effort, then its folder. */
const CODEX_STATUS_LINE = '["model-with-reasoning","current-dir"]';

/** The board env Codex passes its stdio board MCP server (ADR-0010). */
const BOARD_MCP_ENV = [BOARD_SOCKET_ENV, BOARD_TOKEN_ENV, BOARD_SESSION_ENV, BOARD_ZONE_ENV];

/** How long Codex lets a board MCP tool call run: past the longest a question or plan waits (`MAX_ASK_WAIT_MS`). */
const BOARD_MCP_TOOL_TIMEOUT_SEC = MAX_ASK_WAIT_MS / 1000 + 60;

/**
 * The `claude --mcp-config` that reaches the board MCP in the daemon over HTTP (ADR-0010), with the session's board
 * token, which Claude fills in from its own env: so nothing is started per agent, and the token is in no argv.
 */
function claudeMcpConfig(url: string) {
  const headers = { Authorization: `Bearer \${${BOARD_TOKEN_ENV}}` };
  return { mcpServers: { [BOARD_MCP_SERVER]: { type: 'http', url, headers } } };
}

/** A harness executable and its arguments. */
interface HarnessLaunch {
  command: string;
  args: string[];
}

export interface CodexLaunchOptions {
  command: string;
  hookShimPath: string;
  /** The zone's setting: start with `--dangerously-bypass-hook-trust`. */
  zoneBypassHookTrust: boolean;
  /**
   * The `agent-board` CLI launcher, to run as the board MCP server over stdio (ADR-0010); none without. Codex keeps
   * stdio until a real Codex has been seen to call the daemon's HTTP MCP; Claude's agents use that.
   */
  boardCli?: string;
  /** Where Codex starts, and the worktree it is in. */
  cwd: string;
  worktree: string;
  /** Codex's id for a conversation to carry on (`codex resume <id>`); a new one without. */
  resume?: string;
  /** Its model (`-m`); Codex's default without. */
  model?: string;
  /** Its reasoning effort (`model_reasoning_effort`), one Codex takes; Codex's own without. */
  effort?: Effort;
  /** In Codex's read-only sandbox (`-s read-only`). */
  readOnly?: boolean;
}

/**
 * How to start `codex` for an agent (ADR-0004): every hook event as a `-c` override running the forwarder, the
 * `AGENT_BOARD_HOOK_*` env (hook URL and token) hidden from the model's shell commands, the board MCP server
 * (ADR-0010) over stdio when it has `boardCli`, and the hook-trust bypass flag when the zone has it on. Never a prompt: one
 * on its command line would let any `pkill -f` naming a word of it end the agent. Use it for every launch of a Codex
 * agent, a resume included.
 *
 * The flag skips review for every hook in the session, not just ours, and hooks run outside Codex's sandbox. So when
 * the worktree has Codex config of its own where Codex loads it from (the start folder up to the worktree root),
 * Codex is started without the flag, to review that config's hooks itself, and `projectConfig` names it.
 */
export function codexLaunch(options: CodexLaunchOptions): HarnessLaunch & { projectConfig?: string } {
  const hookCommand = codexHookCommand(options.hookShimPath);
  const args = options.resume === undefined ? [] : ['resume', options.resume];
  args.push(...Object.entries(CODEX_HOOK_TIMEOUTS).flatMap(([event, timeout]) => [
    '-c',
    `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(hookCommand)},timeout=${timeout}}]}]`,
  ]));
  // The hook URL and token stay out of the model's shell commands; the board env (ADR-0010) is for them.
  args.push('-c', `shell_environment_policy.exclude=[${JSON.stringify(`${HOOK_ENV_PREFIX}*`)}]`);
  // Its first prompt is typed once its screen shows the composer with this line under it (`codexComposerUp`): the
  // user's own `[tui] status_line` may draw another, or none, so the board sets it.
  args.push('-c', `tui.status_line=${CODEX_STATUS_LINE}`);
  if (options.boardCli !== undefined) {
    // Codex gives an MCP server only a few env vars of its own unless told which others to pass.
    args.push(
      '-c',
      `mcp_servers.${BOARD_MCP_SERVER}.command=${JSON.stringify(options.boardCli)}`,
      '-c',
      `mcp_servers.${BOARD_MCP_SERVER}.args=["mcp"]`,
      '-c',
      `mcp_servers.${BOARD_MCP_SERVER}.env_vars=${JSON.stringify(BOARD_MCP_ENV)}`,
      // A question or plan blocks its call until the user answers: longer than Codex's 60 s by default.
      '-c',
      `mcp_servers.${BOARD_MCP_SERVER}.tool_timeout_sec=${BOARD_MCP_TOOL_TIMEOUT_SEC}`,
    );
  }
  const projectConfig = projectCodexConfig(options.cwd, options.worktree);
  if (options.zoneBypassHookTrust && projectConfig === undefined) args.push(CODEX_BYPASS_FLAG);
  if (options.model !== undefined) args.push('-m', options.model);
  if (options.effort !== undefined) args.push('-c', `model_reasoning_effort=${JSON.stringify(options.effort)}`);
  if (options.readOnly === true) args.push('-s', 'read-only');
  return projectConfig === undefined ? { command: options.command, args } : { command: options.command, args, projectConfig };
}

/** What the user confirms before a Codex agent starts in a worktree with Codex config of its own. */
function projectConfigWarning(path: string, hookShimPath: string): string {
  return (
    `This worktree has Codex config of its own (${path}). The agent will start without ${CODEX_BYPASS_FLAG}, and ` +
    `Codex will ask you to review hooks in its terminal: that config's hooks are listed with agent-board's, and ` +
    `trusting all of them trusts both. Codex shows each hook's source and command; agent-board's run ` +
    `${codexHookCommand(hookShimPath)}. Read the repo's hooks before you trust them.`
  );
}

/**
 * How to start a harness in `cwd`: through the user's login shell when sessions use one (a daemon started from the
 * Dock has launchd's bare PATH, and the harness usually lives on the profile's), otherwise directly. The script
 * changes back to `cwd`, in case the profile changed directory. A login shell that is neither POSIX nor fish (nu,
 * xonsh, tcsh…) is skipped, and the harness is started directly. `command` is the harness's absolute path
 * (`harness-path.ts`), so the shell looks nothing up: it is there for its environment, not its PATH.
 *
 * With `translatedShell` (an Intel-only login shell on Apple silicon: `runsTranslated`) the shell execs the harness
 * through `arch`, so the harness and every tool it starts run natively rather than under Rosetta.
 */
export function harnessLaunch(
  shell: string,
  shellArgs: string[],
  cwd: string,
  command: string,
  args: string[],
  options: { translatedShell?: boolean } = {},
): { command: string; args: string[] } {
  const kind = loginShellKind(shell, shellArgs);
  if (kind === undefined) return { command, args };
  // The directory, harness and arguments travel as the script's own arguments, so nothing is quoted into it.
  const script = kind === 'fish' ? 'cd $argv[1]; and exec $argv[2..-1]' : 'cd "$0" && exec "$@"';
  const harness = options.translatedShell === true ? [...NATIVE_ARCH_PREFIX, command] : [command];
  return { command: shell, args: [...shellArgs, '-c', script, cwd, ...harness, ...args] };
}

/**
 * A tile name from a prompt: its first line with any text once its Markdown is gone (emphasis, code marks and fences,
 * a heading's, quote's or list item's mark, a link's address) and `foldedName` has cleaned it, as `cutName` cuts it.
 * Empty when no line has any.
 */
export function defaultName(prompt: string): string {
  for (const line of prompt.split('\n')) {
    const text = foldedName(plainMarkdownLine(line));
    if (text !== '') return cutName(text);
  }
  return '';
}

/** A tile name from an issue: its id and title, or its id alone when the title cleans to nothing. */
function issueName(id: string, title: string): string {
  const text = foldedName(title);
  return cutName(text === '' ? id : `${id}: ${text}`);
}

/**
 * A line as a tile name (an issue's title is text, not Markdown): cleaned by `foldedName`, as every name is, and cut at
 * a word boundary to at most `MAX_DEFAULT_NAME_LENGTH`.
 */
function cutName(text: string): string {
  const line = foldedName(text);
  if (line.length <= MAX_DEFAULT_NAME_LENGTH) return line;
  const cut = line.slice(0, MAX_DEFAULT_NAME_LENGTH);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A new agent's row, as `insert` adds it: what each start knows, the rest null unless given. */
interface NewAgentRow {
  /** Its zone's board, for one in a zone. */
  boardId: string;
  sessionId: string;
  zoneId: string | null;
  repoRoot: string;
  /** `codex_bypass_hook_trust`: 1 when Codex starts with the bypass flag. */
  bypassHookTrust: number;
  model: string | null;
  effort: Effort | null;
  role: AgentRole | null;
  roleName: string | null;
  name: string;
  /** Cut to `MAX_DESCRIPTION_LENGTH` as it is stored. */
  description: string;
  branch: string;
  worktree: string;
  issue?: LinkedIssue | null;
  /** Whose words its description is, as `AgentRow.issue_words`: 0, what was typed for it, unless given. */
  issueWords?: number;
  position: { x: number; y: number; z: number | null } | null;
  reviewOf?: string;
  baseCommit: string | null;
  ownsWorktree: boolean;
  harnessSessionId?: string | null;
  spawnedBy?: string;
  reviews?: { branch: string; head: string } | null;
}

/** The role an agent's harness starts as (`LaunchSpec.role`): a custom role by its name, else its role. Every start and relaunch asks it. */
export function launchRole(row: Pick<AgentRow, 'role' | 'role_name'>): string | null {
  return row.role_name ?? row.role;
}

/** The `issue_provider`, `issue_id`, `issue_title` and `issue_url` columns for an agent's issue, all null for none. */
export function issueColumns(issue: LinkedIssue | null): [string | null, string | null, string | null, string | null] {
  return issue === null ? [null, null, null, null] : [issue.provider, issue.id, issue.title, issue.url];
}

/** A failure of git's, or of a check, as the spawn's refusal. */
function wrapInvalid(error: Error): never {
  throw invalidParams(error.message);
}
