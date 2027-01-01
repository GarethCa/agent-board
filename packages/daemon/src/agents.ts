import { isAbsolute, join, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { accountId } from './accounts.ts';
import { createAgentPageStore } from './agent-page.ts';
import { createReviewPageStore } from './review-page.ts';
import { cleanedUpOf, keptCopyOf } from './worktree-cleanup.ts';
import { createAgentRecordStore, guessedDocOf, recordHandlers } from './agent-records.ts';
import { runGit } from './git.ts';
import { stateAfterExit } from './claude-state.ts';
import { BEING_PAUSED, CONTINUE_LINE, createAgentLifecycle, NO_CONVERSATION_NOTICE, onlyUserClears } from './agent-lifecycle.ts';
import { CLOSE_WAIT_MS } from './agent-close.ts';
import { isClosed } from './board-layout.ts';
import { isSkillName } from './claude-skills.ts';
import { systemClock } from './clock.ts';
import { codexAsksAnything, codexAsksEdit, codexSessionKey, createComposerWatch } from './codex-screen.ts';
import { reviewsItself } from './codex-reviewer.ts';
import { createCodexUsageWatch } from './codex-usage.ts';
import { createAgentSpawns, issueColumns, issueWords } from './agent-spawns.ts';
import { createDeliveries, type UnsentSent } from './deliveries.ts';
import { clockOfKey, createOutbox } from './outbox.ts';
import { breakDeviceMark, readSender, startsAsCommand } from './sender-marker.ts';
import { refOf } from './crew-flags.ts';
import { undeliveredNotice } from './undelivered-notice.ts';
import { draftLine, sendTrail } from './send-log.ts';
import { createHookStates } from './hook-states.ts';
import { launchSettingKeys, launchSettingNames, launchSettingsParam, MAX_LAUNCH_SETTINGS_BYTES, removeLaunchSettingsFile, tooLong } from './launch-settings.ts';
import { readResumeScreen } from './resume-screen.ts';
import { createResumedClaude, type Resuming } from './resumed-claude.ts';
import { answerTrustScreen, readStartupScreen, screenTail, type StartupScreen } from './startup-screen.ts';
import {
  dimensionParam,
  finiteNumberParam,
  invalidParams,
  oneOf,
  optionalBooleanParam,
  optionalCountParam,
  startNameParam,
  optionalStringParam,
  paramsObject,
  plainLine,
  requiredNameParam,
  stringParam,
} from './params.ts';
import { answerProblem, ASKING_PERMISSION_HOLD_MS, createPermissionHolds, stateWithPrompts } from './permissions.ts';
import {
  AGENT_ERROR,
  DEFAULT_REVIEW_CAP,
  DEFAULT_STUCK_WATCH,
  EFFORTS,
  effortRefusal,
  INTERRUPT_KEY,
  isMidTurn,
  pauseRefusal,
  planPending,
  MAX_REST_LENGTH,
  RESTING_PREFIX,
  waitsOnUser,
  isStatusProgress,
  MAX_FLAG_LENGTH,
  MAX_ALERT_LENGTH,
  ALERT_INTERVAL_MS,
  type AgentAlert,
  parseRole,
  MAX_DESCRIPTION_LENGTH,
  MAX_PURPOSE_LENGTH,
  MAX_STATUS_LENGTH,
  statusLine,
  type Agent,
  type StuckKind,
  type AgentCharacter,
  type AgentWorkCategory,
  type WorkCategory,
  type WorkCategorySet,
  type AgentRepo,
  type Effort,
  type Harness,
  type LaunchSettings,
  type HuddleBoardPlace,
  type HuddleChatKind,
  type TileChange,
  type AgentFlag,
  type UndeliveredMessage,
  SEND_TRAILER,
  type CommandTyped,
  type DaemonMethods,
  type PromptAnswer,
  type PromptQuestion,
  type SessionState,
  type SpawnAgentParams,
  type Subagent,
  agentRefOf,
  FIRST_PROMPT,
  isOrchestratorRole,
  waitsForYou,
} from './protocol.ts';
import { folderPath, repoZoneOf } from './repo-zone.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import type { SessionHost } from './sessions.ts';
import { COMMANDS_UNREAD, createBackgroundCommands } from './background-commands.ts';
import { createStuckWatch, type Stall } from './stuck-watch.ts';
import { promptsIn } from './transcript-adapters.ts';
import {
  createQuietTurns,
  QUIET_TURN_MS,
  readTranscriptFromSync,
  readTranscriptTail,
  showsIdlePrompt,
  transcriptSizeSync,
  turnEndedInTranscript,
  turnInterruptedInTranscript,
} from './quiet-turns.ts';
import { createSubagentRecords } from './subagent-records.ts';
import { createSubagentStore, isWorkflows, subagentsAfterEnd, subagentsAfterExit } from './subagents.ts';
import { pasted, promptLine, submitsDraft } from './terminal-input.ts';
import { flagLeadOf, isHuddleChatKind } from './huddles.ts';
import { huddleWatchOf } from './huddle-watches.ts';
import { KEPT_WORDS, storedPrompt, typedTask } from './issue-prompt.ts';
import { createReviewRoundsReader } from './kept-reviews.ts';
import { limitedQueue } from './keyed-queue.ts';
import { isWorking, statusAfterTurn } from './turn-status.ts';
import { AGENT_POSES, CHARACTER_EXPIRY_MS, characterLive, isRestingPose, type AgentFace, type AgentPose, type AgentProp, type CharacterSet } from './character.ts';
import { stateClock } from './state-since.ts';
import { createTranscriptReader } from './transcripts.ts';
import { sameBoardCheck } from './boards.ts';
import { moveParams, optionalPlaceParam, saveMove, tilePosition, zoneIdParam } from './tile-position.ts';
import type { RunStart } from './schedules.ts';
import { createWorkflows } from './workflows.ts';
import type { ConversationRow, AgentHostOptions, AdoptSpec, StatusUpdate, AgentHost, RemovedOrchestrator, AgentRow, BranchReviewRow, ZoneRow } from './agent-types.ts';
export type { AgentHostOptions, AdoptSpec, StatusUpdate, AgentHost, RemovedOrchestrator, AgentRow, BranchReviewRow, ZoneRow };
import { inGroupFolder } from './zones.ts';

/**
 * How long a relaunched agent's session gets to say it is up (its `SessionStart`) before its tile offers its first prompt
 * to send by hand: as long as a starting one gets (`STARTING_MAX_MS`).
 */
const FIRST_PROMPT_STALL_MS = 60_000;
/**
 * The flag an agent's first prompt raises once its session is given up on saying it is up, its screen neither Claude's
 * trust screen nor its prompt: what the terminal shows follows it.
 */
const STALLED_FIRST_PROMPT =
  "its session never said it was up, so its first prompt isn't typed and messages to it wait: answer its terminal, or press Send on its tile. Its terminal shows: ";
/** The flag an agent with no first prompt raises once its session is given up on saying it is up (`STALLED_FIRST_PROMPT`). */
const STALLED_START =
  "its session never said it was up, so messages to it wait: answer what its terminal shows, or type at its prompt. Its terminal shows: ";

/**
 * The flag raised for the user when Claude ran its question call without the answers the board sent (it took the
 * allow, not its `updatedInput`): it carries on as if the user had answered nothing (ADR-0004).
 */
export const ANSWERS_DROPPED_FLAG =
  'Claude ran its questions without the answers sent from the board, so it carries on as if you answered nothing: tell it your answers in its terminal';

/** How long after output a starting agent's screen is read for Claude's trust screen or its prompt, at most. */
const PROBE_MS = 250;

/** How long a trust screen answered by its zone's setting may take to leave the screen before the user is asked. */
const TRUST_GONE_WAIT_MS = 3_000;

/** The tile's notice for an agent whose Claude carried on from a summary of its conversation as it woke; cleared as its first turn ends. */
export const WOKE_FROM_SUMMARY_NOTICE = 'Woke from a summary of its conversation';

/** How often a Codex agent's screen is read for whether it asks about an edit it was told not to ask about again. */
const PASSED_ON_READ_MS = 1_000;

/** The agent's hooks after which its branch is read: not the ones before a tool runs or that only notify. */
const BRANCH_HOOKS = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']);

/** How long after typing `/effort` at an agent its `UserPromptSubmit` for it is still known as that, not a prompt. */
const EFFORT_ECHO_MS = 60_000;

/** How long after Claude's question dialog closed, each look after the last, its transcript is read for a decline. */
const DECLINE_LOOKS_MS = [200, 800, 2000];

/** The states of an agent in a turn of its own, which a rest it asks for waits for the end of. */
const MID_TURN: ReadonlySet<string> = new Set(['running', 'thinking', 'handing-off']);

/** The agent's own hooks that begin a turn, or end one with no `Stop` after them (`onTurnBoundary`). */
const TURN_BOUNDARIES: ReadonlySet<unknown> = new Set(['UserPromptSubmit', 'StopFailure', 'Interrupt', 'SessionEnd']);

/**
 * Hooks of an agent's own turn, which only fire once a prompt was taken: one after something was typed at its prompt
 * says that it was, even when its `UserPromptSubmit` was lost.
 */
const TURN_HOOKS: ReadonlySet<unknown> = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'Interrupt']);

/** The hooks that end the agent's own turn: by its `Stop`, failed (a rate limit too), or interrupted (Codex's). */
const TURN_ENDS: ReadonlySet<unknown> = new Set(['Stop', 'StopFailure', 'Interrupt']);

/** The resting poses, as an SQL list: they outlive their turn's end. */
const RESTING_SQL = AGENT_POSES.filter(isRestingPose)
  .map((pose) => `'${pose}'`)
  .join(', ');

/** The work category it set, from its row: null while it has none. */
function workCategoryOf(
  row: Pick<AgentRow, 'work_category' | 'work_category_label' | 'waiting_on_who' | 'waiting_on_ref' | 'work_category_set_at' | 'work_category_set_by'>,
): AgentWorkCategory | null {
  if (row.work_category === null || row.work_category_set_at === null) return null;
  return {
    category: row.work_category as WorkCategory,
    label: row.work_category_label,
    waitingOn: row.waiting_on_who === null ? null : { who: row.waiting_on_who, ref: row.waiting_on_ref },
    setAt: row.work_category_set_at,
    setBy: row.work_category_set_by,
  };
}

/** The agent's pose from its row, while it lasts at `now`: a working pose lapses with no new set (`characterLive`). */
function characterOf(
  row: Pick<AgentRow, 'character_pose' | 'character_face' | 'character_prop' | 'character_set_at' | 'character_set_by'>,
  now: number,
): AgentCharacter | null {
  if (row.character_pose === null || row.character_set_at === null) return null;
  const character: AgentCharacter = {
    pose: row.character_pose as AgentPose,
    face: row.character_face as AgentFace | null,
    prop: row.character_prop as AgentProp | null,
    setAt: row.character_set_at,
    setBy: row.character_set_by,
  };
  return characterLive(character, now) ? character : null;
}

/**
 * A flag's command (`AgentFlag.run`) as kept: trimmed, one shell line of at most `MAX_FLAG_LENGTH`, and no control
 * characters, which would act unseen once the user pastes it into a terminal.
 */
function flagCommand(run: string): string {
  const command = run.trim();
  if (command === '') throw invalidParams('the command to run must not be blank');
  if (/[\r\n]/.test(command)) throw invalidParams('the command to run is one shell line: give one command, joined with && if need be');
  // Control and format characters (C0, C1, bidi and zero-width ones), and the Unicode line breaks: once pasted into a
  // terminal they act, or hide what the command says, unseen.
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(command)) throw invalidParams('the command to run must hold no control or invisible characters');
  if (command.length > MAX_FLAG_LENGTH) throw invalidParams(`the command to run is ${command.length} characters; at most ${MAX_FLAG_LENGTH}`);
  return command;
}

/** The states of an agent at work in a turn, which only a hook (or an interrupt) ends. */
const AT_WORK: ReadonlySet<SessionState> = new Set(['running', 'thinking']);

/** The states an agent's turn leaves it in once over, however it ended: no `waiting`, which a question in its turn is too. */
const TURN_OVER: ReadonlySet<SessionState> = new Set(['idle', 'failed', 'rate-limited', 'done']);

/** Whether `link` may go with an alert: an https URL, the only kind the app opens in the browser. */
function isAlertLink(link: string): boolean {
  try {
    return new URL(link).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Owns agents: a worktree and branch per agent, its harness session, and the state its hooks put it in. Agent rows
 * outlive their sessions, so ended agents keep their tiles until deleted. An agent whose session ended because its
 * daemon went away is `stopped-by-restart` (see `reconcileLostSessions`), whatever state it was in, until it is
 * resumed. Subagents, last messages and permission prompts live only in memory: they can't outlive the daemon, as
 * their agent's session can't.
 */

export function createAgentHost(options: AgentHostOptions): AgentHost {
  const { db, sessions } = options;
  const select = `SELECT a.*, s.harness, s.cwd, s.created_at, s.ended_at, s.exit_code, s.stopped_by_restart
    FROM agents a JOIN sessions s ON s.id = a.session_id`;
  // In the order they were spawned: a relaunch restarts the session's `created_at`.
  const selectAll = db.prepare(`${select} ORDER BY a.rowid`);
  const selectOne = db.prepare(`${select} WHERE a.session_id = ?`);
  const zoneColumns =
    'id, name, repo_root, folder, default_repo, group_folder, codex_bypass_hook_trust, trusts_folder, board_mcp, tracker_provider, tracker_scope, tracker_project, clone_repo, created_at';
  const selectZone = db.prepare(`SELECT ${zoneColumns} FROM zones WHERE id = ?`);
  const selectZones = db.prepare(`SELECT ${zoneColumns} FROM zones`);
  const updatePlace = db.prepare('UPDATE agents SET zone_id = ?, x = ?, y = ?, z = ? WHERE session_id = ?');
  const sameBoard = sameBoardCheck(db);
  const updateHuddlePlace = db.prepare('UPDATE agents SET huddle_x = ?, huddle_y = ? WHERE session_id = ?');
  const update = db.prepare('UPDATE agents SET state = ? WHERE session_id = ?');
  const updateNotice = db.prepare('UPDATE agents SET notice = ? WHERE session_id = ?');
  const updateHadTurn = db.prepare('UPDATE agents SET had_turn = 1 WHERE session_id = ? AND had_turn = 0');
  const updateHooksSilent = db.prepare('UPDATE agents SET hooks_silent = ? WHERE session_id = ?');
  const selectHooksSilent = db.prepare('SELECT session_id FROM agents WHERE hooks_silent = 1');
  const updateCutOff = db.prepare('UPDATE agents SET turn_cut_off = 0, turn_cut_off_asking = 0 WHERE session_id = ?');
  const updateTrustedByZone = db.prepare('UPDATE agents SET trusted_by_zone = 1 WHERE session_id = ?');
  const updateMuted = db.prepare('UPDATE agents SET muted = ? WHERE session_id = ?');
  const updatePinnedExpanded = db.prepare('UPDATE agents SET pinned_expanded = ? WHERE session_id = ?');
  const updateEffort = db.prepare('UPDATE agents SET effort = ? WHERE session_id = ?');
  const markCutOff = db.prepare('UPDATE agents SET turn_cut_off = 1, turn_cut_off_asking = ? WHERE session_id = ?');
  /** Per live Claude agent, the reasoning effort to type at its prompt (`/effort`) once it is between turns. */
  const effortAfterTurn = new Map<string, Effort>();
  /** Per agent that rested (`rest`), the line it waits on: it is paused as its turn ends. */
  const restingAfterTurn = new Map<string, string>();
  /** Per agent paused by its rest, the line it rested with, until it wakes: what its lead hears it waits for. */
  const restedWith = new Map<string, string>();
  /** When each agent's shown state began, for `Agent.stateSince`. */
  const stateTimes = stateClock();
  /** Agents whose `effortAfterTurn` is being typed now. */
  const typingEffort = new Set<string>();
  /**
   * Per Claude agent, the `/effort` command last typed at its prompt, and when. Should Claude fire `UserPromptSubmit`
   * for it, that starts no turn (none will end with a `Stop`), so the hook is passed over (`isEffortEcho`).
   */
  const effortTyped = new Map<string, { command: string; at: number }>();
  /** Whether `payload` is the `UserPromptSubmit` of the `/effort` just typed at the agent: once, within a minute. */
  const isEffortEcho = (sessionId: string, payload: Record<string, unknown>): boolean => {
    const typed = effortTyped.get(sessionId);
    if (payload.hook_event_name !== 'UserPromptSubmit' || payload.agent_id !== undefined || typed === undefined) return false;
    if (typeof payload.prompt !== 'string' || payload.prompt.trim() !== typed.command || Date.now() - typed.at > EFFORT_ECHO_MS) return false;
    effortTyped.delete(sessionId);
    return true;
  };
  /** Live Codex agents set to a reasoning effort their session doesn't have: they take it when next started. */
  const effortAtRestart = new Set<string>();
  /** The live agents this daemon's start brought back after a restart (`Agent.backAfterRestart`), until they end. */
  const backAfterRestart = new Set<string>();
  /** The agents the daemon's start is bringing back after a restart (`Agent.comingBackAfterRestart`), as it runs. */
  const comingBackAfterRestart = new Set<string>();

  /**
   * Types the reasoning effort the live Claude agent waits for at its prompt, if it is ready for it now; resolves
   * whether it was typed. One not ready is tried again on its next change (`applyEffort`).
   */
  const typeEffort = async (sessionId: string): Promise<boolean> => {
    const effort = effortAfterTurn.get(sessionId);
    if (effort === undefined || typingEffort.has(sessionId)) return false;
    typingEffort.add(sessionId);
    const command = `/effort ${effort}`;
    effortTyped.set(sessionId, { command, at: Date.now() });
    try {
      const why = await deliveries.typeCommand(sessionId, command);
      if (why !== undefined) return false;
      // Set again meanwhile, to another: that one is typed next.
      if (effortAfterTurn.get(sessionId) === effort) effortAfterTurn.delete(sessionId);
      return true;
    } finally {
      typingEffort.delete(sessionId);
    }
  };
  const updateSeen = db.prepare('UPDATE agents SET seen = ? WHERE session_id = ?');
  const updateBranch = db.prepare('UPDATE agents SET branch = ?, current_branch = ?, detached = ? WHERE session_id = ?');
  const updateName = db.prepare('UPDATE agents SET name = ?, renamed = ? WHERE session_id = ?');
  const updateRole = db.prepare('UPDATE agents SET role = ?, role_name = ? WHERE session_id = ?');
  const updateNewAgentsOn = db.prepare('UPDATE agents SET new_agents_on = ? WHERE session_id = ? AND huddle_chat = 1');
  // The Captain was named "Board master" before it was called the Captain: an unchanged name follows (a name the user chose stays).
  db.prepare("UPDATE agents SET name = 'Captain' WHERE master = 1 AND name = 'Board master'").run();
  const updateStatus = db.prepare(
    'UPDATE agents SET status_summary = ?, status_progress = ?, status_updated_at = ?, status_set_by = ? WHERE session_id = ?',
  );
  const updatePurpose = db.prepare('UPDATE agents SET purpose = ?, described = ? WHERE session_id = ?');
  const updateFinished = db.prepare('UPDATE agents SET work_finished_at = ? WHERE session_id = ?');
  const updateWorkCategory = db.prepare(
    'UPDATE agents SET work_category = ?, work_category_label = ?, waiting_on_who = ?, waiting_on_ref = ?, work_category_set_at = ?, work_category_set_by = ? WHERE session_id = ?',
  );
  /** A Done it set goes with its next prompt, as its work's finish does: new work is not done. */
  const clearDoneCategory = db.prepare(
    "UPDATE agents SET work_category = NULL, work_category_label = NULL, waiting_on_who = NULL, waiting_on_ref = NULL, work_category_set_at = NULL, work_category_set_by = NULL WHERE session_id = ? AND work_category = 'done'",
  );
  const updateCharacter = db.prepare(
    'UPDATE agents SET character_pose = ?, character_face = ?, character_prop = ?, character_set_at = ?, character_set_by = ? WHERE session_id = ?',
  );
  const NO_CHARACTER = 'character_pose = NULL, character_face = NULL, character_prop = NULL, character_set_at = NULL, character_set_by = NULL';
  /** Takes the agent's pose off: every pose, or with `resting` only a resting one, or only a working one. */
  const clearCharacter = db.prepare(`UPDATE agents SET ${NO_CHARACTER} WHERE session_id = ?`);
  const clearRestingCharacter = db.prepare(`UPDATE agents SET ${NO_CHARACTER} WHERE session_id = ? AND character_pose IN (${RESTING_SQL})`);
  const clearWorkingCharacter = db.prepare(`UPDATE agents SET ${NO_CHARACTER} WHERE session_id = ? AND character_pose NOT IN (${RESTING_SQL})`);
  /** A working pose that lapsed, unless a new set came since. */
  const clearLapsedCharacter = db.prepare(`UPDATE agents SET ${NO_CHARACTER} WHERE session_id = ? AND character_set_at = ?`);
  // The daemon went away, and every turn with it: a working pose went at its turn's end.
  db.prepare(`UPDATE agents SET ${NO_CHARACTER} WHERE character_pose NOT IN (${RESTING_SQL})`).run();
  /** Cancels the timer that redraws a working pose's tile as it lapses (`CHARACTER_EXPIRY_MS`), one per agent. */
  const characterLapses = new Map<string, () => void>();
  const updateHarnessSession = db.prepare('UPDATE agents SET harness_session_id = ? WHERE session_id = ?');
  const selectCleanedUp = db.prepare('SELECT session_id, cleaned_up FROM agents WHERE cleaned_up IS NOT NULL');
  const selectConversations = db.prepare(
    'SELECT harness_session_id, transcript_path, ended_at FROM agent_conversations WHERE session_id = ? ORDER BY id',
  );
  const updateTranscript = db.prepare('UPDATE agents SET transcript_path = ? WHERE session_id = ?');
  const transcripts = createTranscriptReader(
    (sessionId) => options.broadcast({ type: 'agent.transcriptChanged', sessionId }),
    (message) => options.log(message),
  );
  const updateIssue = db.prepare(
    'UPDATE agents SET issue_provider = ?, issue_id = ?, issue_title = ?, issue_url = ?, issue_words = ?, description = ? WHERE session_id = ?',
  );

  const subagents = createSubagentStore();
  const records = createAgentRecordStore(db);
  const pages = createAgentPageStore(db);
  const reviews = createReviewPageStore(db, options.broadcast);
  /**
   * The final message of each agent's last finished turn (its Stop's `last_assistant_message`), which a manual edge
   * sends. Unlike its last message (`hookStates`) a new prompt keeps it: it is still the last finished turn's. Kept in
   * its row, so it outlives the daemon.
   */
  const updateFinalMessage = db.prepare("UPDATE agents SET final_message = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE session_id = ?");
  const selectFinalMessage = db.prepare('SELECT final_message FROM agents WHERE session_id = ?');
  const permissions = createPermissionHolds({
    holdMs: options.permissionHoldMs,
    askingHoldMs: Math.max(options.permissionHoldMs, ASKING_PERMISSION_HOLD_MS),
    dialogTakeMs: options.dialogTakeMs,
    onChange(sessionId) {
      announce(sessionId);
    },
    // Claude took the board's Send but not its answers, and carries on as if the user had answered nothing: only the
    // user can tell it what they picked, so flag them, in place of whatever flag it had.
    onAnswersDropped(sessionId) {
      const row = getRow(sessionId);
      if (row === undefined || row.ended_at !== null) return;
      const earlier = underFoldings(sessionId);
      if (earlier !== undefined) unfold(sessionId, earlier.id, undefined);
      flags.set(sessionId, { id: ++lastFlagId, reason: ANSWERS_DROPPED_FLAG, at: new Date().toISOString(), via: null, forUser: true });
      announce(sessionId);
    },
    onDialogClosed: (sessionId, requestId) => lookForDecline(sessionId, requestId),
  });
  /** What times the agent host's own waits: the system clock by default. */
  const clock = options.clock ?? systemClock;
  /** A flag as kept (`flags`): `Agent.flag` without who it reaches, which `forUser` decides. */
  type StoredFlag = Omit<AgentFlag, 'to'> & { forUser?: boolean; keepsEnded?: boolean };
  /**
   * Each live agent's flag (`Agent.flag`), without who it reaches (`forUser` when only the user can answer it, never its
   * orchestrator): in memory, as its session ending clears it, but for one that outlives it (`keepsEnded`: what was
   * never delivered to it, which only the user resends).
   */
  const flags = new Map<string, StoredFlag>();
  /**
   * A flag that stands in place of the one the agent had (`replaced`), its reason going on in this one's
   * (`base`, then `. Also: <its reason>`), to stand again once this one's condition is over: what was never delivered,
   * and what sits unsent at its prompt. Each may stand in place of the other, so each forgets the other's once it ends.
   */
  interface Folding {
    id: number;
    base: string;
    at: string;
    keepsEnded: boolean;
    replaced?: StoredFlag;
    /** Whether it reaches the agent's live orchestrator, as its own flag would, rather than only the user. */
    toLead?: boolean;
  }
  /** The flag `folding` shows: its own reason, then the one it stands in place of. */
  const foldedFlag = (folding: Folding): StoredFlag => {
    const also = folding.replaced === undefined ? '' : `. Also: ${folding.replaced.reason}`;
    const reason = `${folding.base}${also}`.slice(0, MAX_FLAG_LENGTH);
    // One that carries a flag only the user may answer goes to the user with it.
    const forUser = folding.toLead !== true || folding.replaced?.forUser === true;
    // The command the flag it stands in place of asks the user to run still waits on them.
    const run = folding.replaced?.run;
    return { id: folding.id, reason, at: folding.at, via: null, forUser, ...(folding.keepsEnded ? { keepsEnded: true } : {}), ...(run === undefined ? {} : { run }) };
  };
  /** The agent's foldings now: what was never delivered to it, and what sits unsent at its prompt. */
  const foldingsOf = (sessionId: string): Folding[] =>
    [undelivered.get(sessionId), notSentFlags.get(sessionId), stuckFlags.get(sessionId)].filter((folding): folding is Folding => folding !== undefined);
  /**
   * Shows `folding` as it is now, if it stands, and in every other folding that stands in place of it, so none keeps
   * an old copy of it.
   */
  const refreshFolding = (sessionId: string, folding: Folding, seen = new Set<number>()) => {
    if (seen.has(folding.id)) return;
    seen.add(folding.id);
    const shown = foldedFlag(folding);
    if (flags.get(sessionId)?.id === folding.id) flags.set(sessionId, shown);
    for (const other of foldingsOf(sessionId)) {
      if (other !== folding && other.replaced?.id === folding.id) {
        other.replaced = shown;
        refreshFolding(sessionId, other, seen);
      }
    }
  };
  /**
   * The flag `goneId` is over: a folding that stood in place of it stands in place of `instead` now (what that one stood
   * in place of), or of nothing.
   */
  const unfold = (sessionId: string, goneId: number, instead: StoredFlag | undefined) => {
    for (const folding of foldingsOf(sessionId)) {
      if (folding.replaced?.id !== goneId) continue;
      if (instead === undefined) delete folding.replaced;
      else folding.replaced = instead;
      refreshFolding(sessionId, folding);
    }
  };
  /**
   * Raises `base` as a folding's flag, in place of `before` (the folding it was, if any): a flag the agent already had
   * goes on in its reason (`Folding`). One whose `before` the other folding stands in place of stays under it, where
   * that one shows it (the caller's `unfold`): on top, each would stand in place of the other.
   */
  const raiseFolding = (
    sessionId: string,
    before: Folding | undefined,
    base: string,
    keepsEnded: boolean,
    { at = new Date().toISOString(), toLead = false }: { at?: string; toLead?: boolean } = {},
  ): Folding => {
    const standing = flags.get(sessionId);
    const buried = before !== undefined && foldingsOf(sessionId).some((other) => other !== before && other.replaced?.id === before.id);
    const replaced = standing !== undefined && standing.id !== before?.id && !buried ? standing : before?.replaced;
    const folding: Folding = { id: ++lastFlagId, base, at, keepsEnded, ...(replaced === undefined ? {} : { replaced }), ...(toLead ? { toLead } : {}) };
    if (!buried) flags.set(sessionId, foldedFlag(folding));
    return folding;
  };
  /**
   * Takes down `folding`, whose condition is over: the flag it stood in place of stands again while the agent is live,
   * if it still stood, and a folding standing in place of it stands in place of that one now (`unfold`).
   */
  const lowerFolding = (sessionId: string, folding: Folding) => {
    if (flags.get(sessionId)?.id === folding.id) {
      if (folding.replaced !== undefined && getRow(sessionId)?.ended_at === null) flags.set(sessionId, folding.replaced);
      else flags.delete(sessionId);
    }
    unfold(sessionId, folding.id, folding.replaced);
    resurface(sessionId);
  };
  /** The flag the agent's foldings stand in place of that is none of them: its own, or why its start stalled. */
  const underFoldings = (sessionId: string): StoredFlag | undefined => {
    const foldings = foldingsOf(sessionId);
    return foldings.map((folding) => folding.replaced).find((flag) => flag !== undefined && !foldings.some((folding) => folding.id === flag.id));
  };
  /**
   * Shows again the foldings whose condition still holds but that no flag shows, once the flag that stood in place of
   * them (the agent's own) has gone: the newest on top, standing in place of the other. Only what was never delivered
   * once the agent has ended (`ended`). While a flag that is no folding stands, they wait for it to go.
   */
  const resurface = (sessionId: string, ended = getRow(sessionId)?.ended_at !== null) => {
    const shown = flags.get(sessionId);
    const foldings = foldingsOf(sessionId).filter((folding) => !ended || folding.keepsEnded);
    const top = foldings.find((folding) => folding.id === shown?.id);
    if (shown !== undefined && top === undefined) return;
    const hidden = foldings.filter((folding) => folding !== top && !foldings.some((other) => other.replaced?.id === folding.id)).sort((a, b) => b.id - a.id);
    const head = top ?? hidden.shift();
    if (head === undefined) return;
    const other = hidden[0];
    if (other !== undefined && head.replaced === undefined) {
      head.replaced = foldedFlag(other);
      refreshFolding(sessionId, head);
    }
    if (top === undefined) flags.set(sessionId, foldedFlag(head));
  };
  /**
   * Per agent, what was sent to it and never typed (`Agent.undelivered`): before its session was up, or mid-turn, oldest first, and
   * the flag that says so (`Folding`): kept, in the database too, until the user resends or clears it, so the daemon
   * shows it again once it restarts.
   */
  const undelivered = new Map<string, Folding & { items: UndeliveredMessage[] }>();
  /** One as its tile shows it: a message from a paired device without its mark, as `what` names the device. Resend sends it with it. */
  const asShown = (item: UndeliveredMessage): UndeliveredMessage => {
    const { text, device } = readSender(item.text);
    return device === undefined ? item : { ...item, text };
  };
  const insertUndelivered = db.prepare('INSERT INTO undelivered_messages (session_id, what, text, reason, at) VALUES (?, ?, ?, ?, ?)');
  const deleteUndelivered = db.prepare('DELETE FROM undelivered_messages WHERE session_id = ?');
  const selectUndelivered = db.prepare('SELECT session_id, what, text, reason, at FROM undelivered_messages ORDER BY id');
  /**
   * Raises the flag that says `items` were never delivered to the agent, the last at `at`, in place of the one before
   * (`keepUndelivered`).
   */
  const flagUndelivered = (sessionId: string, items: UndeliveredMessage[], at: string) => {
    const before = undelivered.get(sessionId);
    const lost = items.length === 1 ? items[0]!.what : `${items.length} messages`;
    const base = `${lost} ${items.length === 1 ? 'was' : 'were'} not delivered (${items.at(-1)!.reason}): Resend on its tile`;
    const folding = raiseFolding(sessionId, before, base, true, { at });
    undelivered.set(sessionId, { ...folding, items });
    if (before !== undefined) unfold(sessionId, before.id, foldedFlag(undelivered.get(sessionId)!));
  };
  /**
   * Hands back what was queued for the agent and never typed: kept for Resend, and flagged to the user. A flag the agent
   * already had (its own words, or why its start stalled) is kept: its reason goes on in this flag's, and it stands
   * again once what was not delivered is resent or cleared, unless it has gone meanwhile. One another agent sent
   * (`from`) goes back to that agent instead (`tellSender`): the user never sent it, and the agent it was for has
   * nothing to answer for.
   */
  const keepUndelivered = (sessionId: string, what: string, text: string, reason: string, from?: string) => {
    if (getRow(sessionId) === undefined) return;
    if (from !== undefined) return tellSender(from, sessionId, text, reason);
    options.log(`${what} sent to ${sessionId} before it was up was not delivered: ${reason}`);
    const at = new Date().toISOString();
    insertUndelivered.run(sessionId, what, text, reason, at);
    flagUndelivered(sessionId, [...(undelivered.get(sessionId)?.items ?? []), { what, text, reason }], at);
    announce(sessionId);
  };
  /**
   * Tells the agent `from` that its message `text` to the agent `to` was not delivered, and why: typed at its prompt,
   * as its crew's flags are, once its turn ends. An older notice of the same still waiting goes, this one counting
   * what it told of. One whose sender has gone is only logged: nobody is left to tell. A send to an ended agent is
   * refused, so the notice says to restart it first.
   */
  const tellSender = (from: string, to: string, text: string, reason: string) => {
    const receiver = getRow(to)!;
    options.log(`a message from ${from} to ${to} was not delivered (${reason}): ${from} is told`);
    if (getRow(from) === undefined) return options.log(`${from} has been deleted: the message to ${to} is dropped`);
    const lost = deliveries.dropNotices(from, to) + 1;
    const notice = undeliveredNotice({
      to: { name: receiver.name, ref: refOf({ sessionId: to }), ended: receiver.ended_at !== null },
      lost,
      reason,
      said: promptLine(readSender(text).text.replace(SEND_TRAILER, '')),
    });
    const told = (why: string) => options.log(`the notice to ${from} that its message to ${to} was not delivered: ${why}`);
    deliveries.queueAfterTurn(from, {
      text: notice,
      about: to,
      lost,
      typing: () => told('being typed'),
      settled: (started, why) => told(started ? 'typed' : (why ?? 'not typed')),
    });
  };
  /**
   * Forgets what was never delivered to the agent, and the flag that said so if it still stands, putting back the flag
   * it held before (`keepUndelivered`) while the agent is live.
   */
  const dropUndelivered = (sessionId: string) => {
    const kept = undelivered.get(sessionId);
    if (kept === undefined) return [];
    undelivered.delete(sessionId);
    deleteUndelivered.run(sessionId);
    lowerFolding(sessionId, kept);
    return kept.items;
  };
  /**
   * Takes down the flag `flagId` a waiting first prompt raised, if it still stands, and forgets it as the flag a
   * folding holds to put back (`unfold`): what it said is over.
   */
  const takeDownFirstPromptFlag = (sessionId: string, flagId: number | null) => {
    if (flagId === null) return;
    if (flags.get(sessionId)?.id === flagId) flags.delete(sessionId);
    unfold(sessionId, flagId, undefined);
    resurface(sessionId);
  };
  /** The last flag's id: each new one is the next. */
  let lastFlagId = 0;
  /** Each agent's alert to the user (`Agent.alert`), in memory, until the user opens its session or it is deleted. */
  const alerts = new Map<string, AgentAlert>();
  /** When each agent's last alert raised a banner, for `ALERT_INTERVAL_MS`. */
  const lastBanners = new Map<string, number>();
  /** The last alert's id: each new one is the next. */
  let lastAlertId = 0;
  /** Per agent, the flag that says what was typed at its prompt was never sent (`flagNotSent`, a `Folding`). */
  const notSentFlags = new Map<string, Folding>();
  /**
   * Per agent, the stuck watch's flag (a `Folding`): a stall of its, until it moves again. It reaches whoever its own
   * flag would.
   */
  const stuckFlags = new Map<string, Folding & { kind: StuckKind }>();
  /** Flags a stall of the agent's, in place of the stuck flag it had: a flag of its own goes on in its reason. */
  const raiseStuck = (sessionId: string, kind: StuckKind, reason: string) => {
    const before = stuckFlags.get(sessionId);
    const folding = Object.assign(raiseFolding(sessionId, before, reason, false, { toLead: true }), { kind });
    stuckFlags.set(sessionId, folding);
    if (before !== undefined) unfold(sessionId, before.id, foldedFlag(folding));
    announce(sessionId);
  };
  /** Takes down the agent's stuck flag: it moved again. */
  const lowerStuck = (sessionId: string) => {
    const before = stuckFlags.get(sessionId);
    if (before === undefined) return;
    stuckFlags.delete(sessionId);
    lowerFolding(sessionId, before);
    announce(sessionId);
  };
  // What was never delivered before the daemon last closed is flagged again, as it was: once every folding's state is
  // declared, as raising one reads them all (`foldingsOf`).
  const keptUndelivered = Map.groupBy(
    selectUndelivered.all() as unknown as (UndeliveredMessage & { session_id: string; at: string })[],
    (row) => row.session_id,
  );
  for (const [sessionId, rows] of keptUndelivered) {
    flagUndelivered(sessionId, rows.map(({ what, text, reason }) => ({ what, text, reason })), rows.at(-1)!.at);
  }
  /**
   * Tells the user that `what` was typed at the agent's prompt and given up on, and `why`: only their Send or Clear
   * (in its terminal, `inTerminal`, when they typed there) moves it on. A flag the agent already had is kept: its
   * reason goes on in this flag's, and it stands again once the message is sent or cleared, unless it has gone
   * meanwhile. With no `what`, takes this flag down: the prompt holds nothing unsent now. A first prompt left unsent
   * goes to the agent's live orchestrator, as its own flag would: nobody else heard of it, and that orchestrator may
   * submit it (`send --submit`). Not when the user typed there: that prompt holds their words too.
   */
  const flagNotSent = (sessionId: string, what?: string, why?: string, inTerminal = false) => {
    const before = notSentFlags.get(sessionId);
    if (what === undefined) {
      if (before === undefined) return;
      notSentFlags.delete(sessionId);
      lowerFolding(sessionId, before);
      return;
    }
    const row = getRow(sessionId);
    const toLead = what === FIRST_PROMPT && !inTerminal && row !== undefined && led(row) !== null;
    const where = inTerminal
      ? 'send or clear it in its terminal'
      : toLead
        ? `Send or Clear it on its tile, or \`agent-board send ${agentRefOf(sessionId)} --submit\``
        : 'Send or Clear it on its tile';
    const folding = raiseFolding(sessionId, before, `${what} was typed at its prompt but not sent (${why}): ${where}`, false, { toLead });
    notSentFlags.set(sessionId, folding);
    if (before !== undefined) unfold(sessionId, before.id, foldedFlag(folding));
  };
  /**
   * Per agent launched whose session isn't up yet: its first prompt not yet typed, if it has one, its harness, what settles whether to type it
   * (true once its session is up: Claude's `SessionStart`, or its prompt seen on its screen once it stalled or its
   * trust screen was answered; Codex's composer drawn up (`codexComposerUp`); or on the user's Send; false once that
   * session ends or the agent is deleted), whether its session has been given up on saying it is up (`stalled`): its
   * tile then offers the prompt to send, whether a Claude agent's screen shows Claude's trust screen (`trust`), or did
   * (`trusted`), whether its zone's setting has tried to answer that screen (`zoneTried`: once, then the user's flag), whether a Codex agent's screen is watched for its composer (`watchScreen`), and the flag it raised
   * (`flagId`), which asks for a look.
   */
  const firstPrompts = new Map<
    string,
    {
      prompt: string | undefined;
      harness: Harness;
      settle: (ready: boolean) => void;
      stalled: boolean;
      trust: boolean;
      trusted: boolean;
      zoneTried: boolean;
      flagId: number | null;
      cancel: () => void;
      watchScreen: boolean;
    } & Resuming
  >();
  type FirstPrompt = typeof firstPrompts extends Map<string, infer Entry> ? Entry : never;
  /**
   * Whether the agent's flag stays until what it says is answered, whatever the user looks at or dismisses: Claude's
   * trust screen until it is answered, what was never delivered until it is resent or cleared, and what sits unsent at
   * its prompt until it is sent or cleared.
   */
  const flagStays = (sessionId: string): boolean => {
    const kept = flags.get(sessionId);
    if (kept === undefined) return false;
    const entry = firstPrompts.get(sessionId);
    return ((entry?.trust === true || entry?.waitsOn !== undefined) && kept.id === entry.flagId) || kept.keepsEnded === true || kept.id === notSentFlags.get(sessionId)?.id;
  };
  const settleFirstPrompt = (sessionId: string, ready: boolean) => {
    const entry = firstPrompts.get(sessionId);
    if (entry === undefined) return;
    firstPrompts.delete(sessionId);
    entry.cancel();
    composerWatch.forget(sessionId);
    entry.settle(ready);
    // Its flag goes with it, unless the agent has flagged something of its own since.
    takeDownFirstPromptFlag(sessionId, entry.flagId);
    if (entry.stalled) announce(sessionId);
  };
  /**
   * Raises `reason` as the flag of the agent whose first prompt waits (`entry`), in place of the one it raised before,
   * unless the agent has flagged something of its own, which stays, as its own words. `forUser` sends it to the user
   * even when the agent has an orchestrator.
   */
  const flagFirstPrompt = (sessionId: string, entry: FirstPrompt, reason: string, forUser = false) => {
    if (flags.has(sessionId) && flags.get(sessionId)!.id !== entry.flagId) return;
    entry.flagId = ++lastFlagId;
    flags.set(sessionId, { id: entry.flagId, reason: reason.slice(0, MAX_FLAG_LENGTH), at: new Date().toISOString(), via: null, forUser });
  };
  /**
   * The flag the agent whose session never said it was up raises, with what its terminal shows (`lines`). Not for its
   * orchestrator, at whose prompt it is typed as the board's own words: what is on a screen may be anyone's.
   */
  const stalledFlag = (sessionId: string, entry: FirstPrompt, lines: readonly string[]) => {
    const row = getRow(sessionId);
    const shows = row !== undefined && led(row) !== null ? 'look at it there' : screenTail(lines) || 'nothing';
    return `${entry.prompt === undefined ? STALLED_START : STALLED_FIRST_PROMPT}${shows}`;
  };
  /** Takes down the flag the agent's waiting first prompt raised, if it is still up. */
  const unflagFirstPrompt = (sessionId: string, entry: FirstPrompt) => {
    takeDownFirstPromptFlag(sessionId, entry.flagId);
    entry.flagId = null;
  };
  /**
   * Reads the screen of the agent whose first prompt waits, and acts on it (`readStartupScreen`). Claude's trust
   * screen flags the user: it asks whether to trust the folder, which only the user decides (Trust folder, or their
   * own keys in its terminal), never its orchestrator, and nothing is typed there, as Enter would pick `No, exit`. Its
   * prompt, once the agent has stalled or its trust screen was answered, gets the first prompt typed: its session is
   * up though no `SessionStart` said so. `SessionStart` stays what types it otherwise, so a prompt drawn as Claude
   * starts is never typed at ahead of its hooks (`stalling`: it is being given up on now). Resolves with what the
   * screen showed, or undefined if the prompt went meanwhile.
   */
  const probeFirstPrompt = async (sessionId: string, stalling = false) => {
    const entry = firstPrompts.get(sessionId);
    if (entry === undefined) return undefined;
    const lines = await sessions.screenLines(sessionId);
    if (lines === null || firstPrompts.get(sessionId) !== entry) return undefined;
    // Codex's screens are its composer watch's to read (`createComposerWatch`): only what it shows is of use here.
    if (entry.harness !== 'claude') return { screen: { kind: 'other' } as StartupScreen, lines };
    const screen = readStartupScreen(lines);
    if (entry.resuming === true) return { screen, lines };
    if (screen.kind === 'trust') {
      // Its zone's setting is answering it, or the user's flag is up already.
      if (entry.trust || trusting.has(sessionId)) return { screen, lines };
      if (!entry.zoneTried && zoneTrusts(sessionId)) {
        entry.zoneTried = true;
        if (await trustByZone(sessionId, entry)) return { screen, lines };
        if (firstPrompts.get(sessionId) !== entry) return undefined;
      }
      entry.trust = true;
      const row = getRow(sessionId);
      options.log(`${sessionId} shows Claude's trust screen: its first prompt waits for the user to answer it`);
      flagFirstPrompt(sessionId, entry, `Claude is asking whether to trust this folder: ${row?.cwd ?? 'its folder'}`, true);
      announce(sessionId);
      return { screen, lines };
    }
    if (entry.trust) {
      entry.trust = false;
      entry.trusted = true;
      options.log(`${sessionId}'s trust screen was answered`);
      unflagFirstPrompt(sessionId, entry);
      announce(sessionId);
      // Claude may be mid-redraw now: a screen that is neither is only flagged if a later read still finds it so.
      if (screen.kind === 'other') return { screen, lines };
    }
    // Given up on already, its trust screen answered, and still neither its prompt nor that screen: it asks for a look.
    if (entry.stalled && entry.trusted && entry.flagId === null && screen.kind === 'other') {
      flagFirstPrompt(sessionId, entry, stalledFlag(sessionId, entry, lines));
      announce(sessionId);
    }
    if (screen.kind === 'prompt' && (entry.stalled || stalling || entry.trusted)) {
      options.log(`${sessionId} shows its prompt though its session never said it was up: typing its first prompt`);
      settleFirstPrompt(sessionId, true);
    }
    return { screen, lines };
  };
  /** Agents whose trust screen Trust folder, or their zone's setting, is answering: a second click waits for none. */
  const trusting = new Set<string>();
  /** Whether `path` is `dir` or in it. */
  const inside = (path: string, dir: string) => {
    const from = relative(dir, path);
    return from === '' || (!from.startsWith('..') && !isAbsolute(from));
  };
  /**
   * Whether the agent's zone trusts its folder for new agents (`Zone.trustsFolder`) and the agent runs in it: in the
   * zone's own folder or a worktree the app made (ADR-0007), never any other path.
   */
  const zoneTrusts = (sessionId: string): boolean => {
    const row = getRow(sessionId);
    const zone = row === undefined ? undefined : repoZone(row);
    if (row === undefined || zone === undefined || zone.trusts_folder !== 1 || zone.repo_root === null || zone.repo_root !== row.repo_root) return false;
    // The zone's own folder, or that folder in a worktree the app made for this agent (ADR-0007): no other path.
    return (
      inside(row.cwd, folderPath(zone.repo_root, zone.folder)) ||
      (inside(row.worktree, options.worktreesDir) && inside(row.cwd, join(row.worktree, zone.folder)))
    );
  };
  /**
   * Answers the trust screen of the agent whose zone trusts its folder, as Trust folder would (`answerTrustScreen`),
   * and records that its zone's setting did, for its tile. Resolves whether it did; false leaves it to the user's flag.
   */
  const trustByZone = async (sessionId: string, entry: FirstPrompt): Promise<boolean> => {
    trusting.add(sessionId);
    try {
      const refused = await answerTrustScreen({
        screen: () => sessions.screenLines(sessionId),
        write: (data) => sessions.write(sessionId, data),
        wait: (ms) => new Promise<void>((resolve) => void clock.setTimer(resolve, ms)),
      });
      if (refused === 'not-trust') return false;
      if (refused === 'pointer') {
        options.log(`${sessionId}'s zone trusts its folder, but its trust screen did not move to "Yes, I trust this folder": left to the user`);
        return false;
      }
      // Answered: a read of its prompt from now on types the task, though no `SessionStart` has come.
      if (firstPrompts.get(sessionId) === entry) entry.trusted = true;
      // Claude may redraw a moment after Enter: held as answered until its screen leaves the trust screen, so a read
      // meanwhile never flags the user for a screen the setting is answering. If it never leaves, the user's flag.
      // Its first prompt settling meanwhile (its `SessionStart` came) is the screen gone.
      let gone = false;
      for (let waited = 0; ; waited += PROBE_MS) {
        gone = firstPrompts.get(sessionId) !== entry || readStartupScreen((await sessions.screenLines(sessionId)) ?? []).kind !== 'trust';
        if (gone || waited >= TRUST_GONE_WAIT_MS) break;
        await new Promise<void>((resolve) => void clock.setTimer(resolve, PROBE_MS));
      }
      if (!gone) {
        options.log(`${sessionId}'s trust screen is still up after its zone's setting answered it: left to the user`);
        if (firstPrompts.get(sessionId) === entry) entry.trusted = false;
        return false;
      }
      updateTrustedByZone.run(sessionId);
      options.log(`trusted ${sessionId}'s folder by its zone's setting`);
      announce(sessionId);
      // Its prompt may have been drawn while held, its `SessionStart` not yet come: read it again, so it is typed.
      probeSoon(sessionId);
      return true;
    } finally {
      trusting.delete(sessionId);
    }
  };
  /** What a resumed Claude shows before its prompt, waited out before anything is typed at it. */
  const resumedClaude = createResumedClaude<FirstPrompt>({
    waits: firstPrompts,
    awaitsUp: (sessionId): boolean => deliveries.awaitsUp(sessionId),
    screenLines: (sessionId) => sessions.screenLines(sessionId),
    write: (sessionId, data) => sessions.write(sessionId, data),
    promptNow(sessionId) {
      const row = getRow(sessionId);
      return row === undefined || row.ended_at !== null ? undefined : hookStates.promptNow(row);
    },
    waitsOn(sessionId, entry, reason) {
      if (reason === undefined) unflagFirstPrompt(sessionId, entry);
      else flagFirstPrompt(sessionId, entry, reason, true);
      announce(sessionId);
    },
    wokeFromSummary(sessionId) {
      options.log(`${sessionId} carried on from a summary of its conversation`);
      updateNotice.run(WOKE_FROM_SUMMARY_NOTICE, sessionId);
      announce(sessionId);
    },
    up: (sessionId) => settleFirstPrompt(sessionId, true),
    notUp: (sessionId) => awaitUp(sessionId, undefined, 'claude'),
    typingFirst: (sessionId): boolean => deliveries.isTypingFirst(sessionId),
    log: options.log,
    compactMs: options.resumeCompactMs,
  });
  /** Per agent, a read of its screen due soon (`probeFirstPrompt`), once for all the output that comes meanwhile. */
  const probesDue = new Set<string>();
  const probeSoon = (sessionId: string) => {
    if (probesDue.has(sessionId) || firstPrompts.get(sessionId)?.harness !== 'claude') return;
    probesDue.add(sessionId);
    clock.setTimer(() => {
      probesDue.delete(sessionId);
      probeFirstPrompt(sessionId).catch((error: unknown) => options.log(`reading ${sessionId}'s screen failed: ${(error as Error).message}`));
    }, PROBE_MS);
  };
  /**
   * The agent's session never said it was up: its screen is read (`probeFirstPrompt`). Unless that types its first
   * prompt or finds Claude's trust screen, the prompt waits, untyped, for its `SessionStart`, its prompt on its screen
   * or the user's Send, and a flag says so, with what its terminal shows, to its orchestrator, else the user (unless
   * the agent has flagged something of its own).
   */
  const stallFirstPrompt = async (sessionId: string) => {
    const entry = firstPrompts.get(sessionId);
    if (entry === undefined || entry.stalled || entry.resuming === true) return;
    // Its trust screen is being answered: look again once that is done, so a hang after it still raises its flag.
    if (trusting.has(sessionId)) return void clock.setTimer(() => stallSoon(sessionId), PROBE_MS);
    const shown = await probeFirstPrompt(sessionId, true);
    // Typed, or given up on by another read meanwhile.
    if (firstPrompts.get(sessionId) !== entry || entry.stalled) return;
    // No task and its composer seen up (holding a draft of the user's): its session is up, nothing is stalled.
    if (entry.prompt === undefined && entry.watchScreen && composerWatch.seenUp(sessionId)) return;
    entry.stalled = true;
    if (entry.trust) return announce(sessionId);
    options.log(
      entry.prompt === undefined
        ? `${sessionId}'s session never said it was up: nothing is typed at it until it does`
        : `${sessionId}'s session never said it was up: its first prompt is not typed until it does, or the user sends it`,
    );
    flagFirstPrompt(sessionId, entry, stalledFlag(sessionId, entry, shown?.lines ?? []));
    announce(sessionId);
  };
  const stallSoon = (sessionId: string) =>
    void stallFirstPrompt(sessionId).catch((error: unknown) => options.log(`reading ${sessionId}'s screen failed: ${(error as Error).message}`));
  /** Codex fires no hook before its first prompt: its screen says when its session is up, its composer drawn. */
  const composerWatch = createComposerWatch(
    (sessionId) => sessions.screenLines(sessionId),
    (sessionId) => {
      // A draft of the user's at its composer is theirs: the task waits until it is sent (a turn) or cleared.
      if (!firstPrompts.has(sessionId) || hookStates.isDrafting(sessionId)) return;
      hookStates.composerUp(sessionId);
      settleFirstPrompt(sessionId, true);
    },
  );
  /** The Codex agent began a turn before its first prompt was typed: that prompt waits for Send, offered now. */
  const stopWatchingScreen = (sessionId: string) => {
    const entry = firstPrompts.get(sessionId);
    if (entry === undefined || !entry.watchScreen) return;
    // No task to wait for Send: the user submitting at a composer seen up says its session is up.
    if (entry.prompt === undefined) {
      hookStates.composerUp(sessionId);
      return settleFirstPrompt(sessionId, true);
    }
    entry.watchScreen = false;
    composerWatch.forget(sessionId);
    options.log(`${sessionId} began a turn by hand before its first prompt was typed: that prompt waits for Send`);
    stallSoon(sessionId);
  };
  /**
   * Codex was left to apply its own grant to an edit (`PermissionHolds.passOn`). It may still ask, as when its sandbox
   * refused the edit: once its screen shows it does, the agent needs permission, answered in its terminal. Read until
   * the edit runs or its turn ends.
   */
  const watchPassedOn = (sessionId: string, requestId: string) => {
    const read = async () => {
      const lines = (await sessions.screenLines(sessionId)) ?? [];
      const row = getRow(sessionId);
      if (!permissions.passedOn(sessionId, requestId) || row === undefined) return;
      if (!codexAsksEdit(lines)) return again();
      permissions.list(sessionId, requestId);
      updateSeen.run(0, sessionId);
      save(row, stateWithPrompts(row.state, { ...hookStates.promptsUp(sessionId), settled: false }), subagents.of(sessionId), true);
    };
    const again = () => void setTimeout(() => void read().catch(() => {}), PASSED_ON_READ_MS).unref();
    again();
  };

  // These are made before anything below: what they are given of it is only reached once the host is built.
  const hookStates = createHookStates<AgentRow>({
    permissions,
    subagents,
    // Due until typed: a `SessionStart` landing as it is typed (its prompt, seen, typed it first) is still its start.
    firstPromptDue: (sessionId): boolean => firstPrompts.get(sessionId)?.prompt !== undefined || deliveries.isTypingFirst(sessionId),
    upByScreen: (sessionId) => firstPrompts.get(sessionId)?.watchScreen === true,
    save: (row, state, next, always) => save(row, state, next, always),
    unsee: (sessionId) => updateSeen.run(0, sessionId),
    log: (message) => options.log(message),
    // A subagent's request may name a rollout of its own; one that doesn't say who reviews runs under the agent's.
    reviewsItself(sessionId, payload) {
      const named = typeof payload.transcript_path === 'string' ? payload.transcript_path : null;
      const own = named === null ? undefined : reviewsItself(named);
      const path = getRow(sessionId)?.transcript_path ?? null;
      return own ?? (path === null || path === named ? undefined : reviewsItself(path));
    },
    passedOn: watchPassedOn,
    clock: options.clock ?? systemClock,
    startingMaxMs: options.startLimitMs,
    onCommand: (sessionId) => runsInBackground(sessionId),
    startingEnded(sessionId) {
      announce(sessionId);
      stallSoon(sessionId);
    },
    silent: (selectHooksSilent.all() as { session_id: string }[]).map((silent) => silent.session_id),
    silentChanged(sessionId, silent) {
      updateHooksSilent.run(silent ? 1 : 0, sessionId);
      announce(sessionId);
    },
    // What waits for the user's line to be taken up is tried again.
    userQueueLapsed: (sessionId) => announce(sessionId),
    recordFinal: (sessionId, finalMessage) => void updateFinalMessage.run(finalMessage, sessionId),
    finished(sessionId) {
      options.onHandoff(sessionId);
      restAfterTurn(sessionId);
      options.onTurnEnded?.(sessionId);
    },
  });
  /** Whether something the agent left in the background still runs, which a pause or a removal would end. */
  const runsInBackground = (sessionId: string) => backgroundCommands.of(sessionId).length > 0 || workflows.of(sessionId).length > 0;
  /**
   * The last thing it left running ended, and no turn follows that would have its board's pause try again: Codex takes
   * none up, and nor does a turn that failed. Claude at its prompt, even after a question, takes it up in a turn a pause
   * would cut off.
   */
  const backgroundEnded = (sessionId: string) => {
    const row = getRow(sessionId);
    if (row === undefined || runsInBackground(sessionId)) return;
    if (row.harness === 'codex' || hookStates.isFailedAtPrompt(row)) options.onCommandsEnded?.(sessionId);
  };
  const workflows = createWorkflows({
    transcriptOf: (sessionId) => getRow(sessionId)?.transcript_path ?? null,
    changed(sessionId) {
      if (getRow(sessionId) === undefined) return;
      // With its last workflow over, a subagent of one still live was cut off with it.
      if (!workflows.runs(sessionId)) {
        subagents.set(sessionId, subagentsAfterEnd(subagents.of(sessionId), (each) => isWorkflows(each) && each.endedAt === null, 'stopped', new Date()));
      }
      announce(sessionId);
      backgroundEnded(sessionId);
    },
    pollMs: options.workflowPollMs,
    log: options.log,
  });
  const subagentRecords = createSubagentRecords({
    transcriptOf: (sessionId) => getRow(sessionId)?.transcript_path ?? null,
    of: subagents.of,
    inWorkflow: workflows.runs,
    changed(sessionId, next) {
      if (getRow(sessionId) === undefined) return;
      subagents.set(sessionId, next);
      announce(sessionId);
    },
    pollMs: options.workflowPollMs,
    log: options.log,
  });
  const backgroundCommands = createBackgroundCommands({
    ...(options.processes === undefined ? {} : { list: options.processes }),
    turnOver: () =>
      (selectAll.all() as unknown as AgentRow[])
        .filter((row) => hookStates.isTurnOver(row) && !hookStates.isStarting(row.session_id))
        .map((row) => ({ sessionId: row.session_id, harness: row.harness })),
    pidOf: (sessionId) => sessions.list().find((session) => session.id === sessionId && session.endedAt === null)?.pid,
    changed(sessionId) {
      announce(sessionId);
      backgroundEnded(sessionId);
    },
    // Only shown: what waits on an agent's commands (its board's pause, its removal) goes by `changed`.
    shellsChanged: (sessionId) => announce(sessionId),
    // One whose turn failed shows that already: what it hasn't picked up is no news.
    ended(sessionId, run) {
      const row = getRow(sessionId);
      if (row !== undefined && hookStates.isAtPrompt(row)) stuckWatch.runEnded(sessionId, run);
    },
    readable: (sessionId) => options.onProcessesReadable?.(sessionId),
    pollMs: options.backgroundPollMs,
    log: options.log,
    hookShimPath: options.hookShimPath,
  });
  /**
   * The stuck watch: an agent that stalled mid-turn, a prompt left waiting, or a run that ended unseen, flagged to whoever
   * its own flag would reach. It only ever tells: it never nudges, answers or restarts the agent.
   */
  const stuckWatch = createStuckWatch({
    clock,
    settings: () => options.stuckWatch?.() ?? DEFAULT_STUCK_WATCH,
    agents: () =>
      (selectAll.all() as unknown as AgentRow[])
        .filter((row) => row.ended_at === null)
        .map((row) => ({
          sessionId: row.session_id,
          harness: row.harness,
          state: row.state,
          transcriptPath: row.transcript_path,
          permissions: permissions.prompts(row.session_id),
          approvalSince: hookStates.approvalSince(row),
          led: led(row) !== null,
        })),
    showsIdlePrompt: async (sessionId) => {
      const lines = await sessions.screenLines(sessionId).catch(() => null);
      return lines !== null && showsIdlePrompt(lines);
    },
    transcriptSize: transcriptSizeSync,
    raise: (sessionId, stall: Stall) => raiseStuck(sessionId, stall.kind, stall.reason),
    lower: lowerStuck,
  });
  /** Where every message the board delivers to an agent is kept until delivered, so a restart neither loses nor repeats it. */
  const outbox = createOutbox(db);
  /**
   * Agents a fresh start is ending and starting again (`wakeFresh`): ended meanwhile, they are being woken. Nothing else
   * wakes them, types at them or restarts them until it is done, so it never ends up a wake in their old conversation.
   */
  const wakingFresh = new Set<string>();
  /** Agents a restart is stopping mid-turn, to carry that turn on, each with 1 if it was asking for a permission, else 0. */
  const cuttingOff = new Map<string, number>();
  /** Refuses what would start or restart the agent while a fresh start of it is under way. */
  const refuseWhileFresh = (sessionId: string, name: string) => {
    if (wakingFresh.has(sessionId)) throw invalidParams(`${name} is being started fresh`, 'it is being started fresh');
  };
  /** What a run, a hand-off or a message hears of an agent deleted but still held for its Undo: as if it had gone. */
  const refusedAsDeleted = (sessionId: string): RunStart | undefined =>
    options.deleteHeld?.(sessionId) === true ? { started: false, reason: 'the agent has been deleted' } : undefined;
  const deliveries = createDeliveries({
    pressing: options.onPressing,
    firstPromptOver: (sessionId, text) => options.startedOn?.(sessionId, text.slice(0, MAX_DESCRIPTION_LENGTH)) === null,
    firstPromptDropped: options.onFirstPromptDropped,
    jobGone: options.jobGone,
    write: (sessionId, data) => sessions.write(sessionId, data),
    getRow: (sessionId) => getRow(sessionId),
    requireAgent: (sessionId) => requireAgent(sessionId),
    whyNotReady: hookStates.whyNotReady,
    wake: (row, prompt, why, codexSessionId) => refusedAsDeleted(row.session_id) ?? lifecycle.wake(row, prompt, why, codexSessionId),
    wakeFresh: (sessionId, prompt, why) =>
      host.wakeFresh(sessionId, why, prompt, true).then(
        (): RunStart => ({ started: true }),
        (error: unknown): RunStart => ({
          started: false,
          reason: error instanceof RpcMethodError && error.reason !== undefined ? error.reason : (error as Error).message,
          ...(onlyUserClears(error) ? { askUser: true } : {}),
        }),
      ),
    startingFresh: (sessionId) => wakingFresh.has(sessionId),
    wakeHeld: (sessionId, key) => options.wakeHeld?.(sessionId, key),
    pausing: (sessionId) => lifecycle.pausing(sessionId),
    promptNow(sessionId) {
      const row = getRow(sessionId);
      return row === undefined || row.ended_at !== null ? 'moved-on' : hookStates.promptNow(row);
    },
    codexScreen: (sessionId) => (getRow(sessionId)?.harness === 'codex' ? sessions.screenLines(sessionId) : undefined),
    lookedAtKeys: hookStates.lookedAtKeys,
    draftHeldFor: hookStates.draftHeldFor,
    userQueued: hookStates.isUserQueued,
    announce: (sessionId) => announce(sessionId),
    undelivered: (sessionId, what, text, reason, from) => {
      keepUndelivered(sessionId, what, text, reason, from);
      options.onMessageHandedBack?.(sessionId);
    },
    takenBefore: (sessionId) => options.onTurnGone?.(sessionId),
    promptsFromNow(sessionId) {
      const row = getRow(sessionId);
      const path = row?.transcript_path ?? null;
      const start = path === null ? undefined : transcriptSizeSync(path);
      if (row === undefined || path === null || start === undefined) return undefined;
      return () => readTranscriptFromSync(path, start).flatMap((line) => promptsIn(row.harness, line));
    },
    compactions: resumedClaude.compactions,
    stillUp: resumedClaude.stillUp,
    emptyAfterCompaction: resumedClaude.emptyAfterCompaction,
    transcriptMark(sessionId) {
      const path = getRow(sessionId)?.transcript_path ?? null;
      const at = path === null ? undefined : transcriptSizeSync(path);
      return path === null || at === undefined ? undefined : { path, at };
    },
    promptsSince(sessionId, mark) {
      const row = getRow(sessionId);
      if (row === undefined || transcriptSizeSync(mark.path) === undefined) return undefined;
      return readTranscriptFromSync(mark.path, mark.at).flatMap((line) => promptsIn(row.harness, line));
    },
    waiting: outbox,
    notSent: (sessionId, what, why, inTerminal) => flagNotSent(sessionId, what, why, inTerminal),
    log: options.log,
    // Its waits are the terminal's, in real time: never the schedules' clock, which tests drive by hand.
    submitConfirmMs: options.submitConfirmMs,
    userIdleMs: options.userIdleMs,
  });
  /** Agents the net left waiting on a question since their last saved state: it says so once. */
  const leftWaiting = new Set<string>();
  /**
   * The safety net under a lost `Stop`: a Claude agent at work with no hook and no output for `QUIET_TURN_MS` ended its
   * turn unheard when its transcript says the turn ended (`turnEndedInTranscript`) and its screen shows Claude's prompt
   * between turns (`showsIdlePrompt`). It moves to idle, as that `Stop` would have moved it, and the log says why; else
   * the log says why not, and it is looked at again a spell later. Its final message is not handed on: no hook carried
   * it. The quiet is timed from every state `save` gives it. One stopped on an ask of its own (`stoppedOnAsk`) is
   * timed too: a notification that came with its `Stop` lost, or a dialog of Claude's closed with no hook, leaves it
   * there with its turn over.
   */
  const quietTurns = createQuietTurns({ clock, check: (sessionId) => void endQuietTurn(sessionId) });
  const endQuietTurn = async (sessionId: string) => {
    const generation = quietTurns.generation(sessionId);
    const row = getRow(sessionId);
    // Moved off work some other way than `save` (its lifecycle's own state): nothing to time.
    if (row === undefined || row.ended_at !== null || !(AT_WORK.has(row.state) || stoppedOnAsk(row))) return quietTurns.stopped(sessionId);
    if (permissions.prompts(sessionId).length > 0) return;
    if (await endDismissedAsk(sessionId)) return;
    const quiet = `agent ${sessionId} was ${row.state} with no hook or output for ${QUIET_TURN_MS / 60_000} min`;
    const [lines, ended] = await Promise.all([
      sessions.screenLines(sessionId),
      row.transcript_path === null ? undefined : readTranscriptTail(row.transcript_path).then(turnEndedInTranscript),
    ]);
    // A hook or output while they were read: it is at work after all.
    const now = getRow(sessionId);
    if (lines === null || quietTurns.generation(sessionId) !== generation || now?.state !== row.state) return;
    const why =
      ended === undefined ? 'its transcript says nothing of its turn' : !ended ? 'its transcript shows its turn under way' : !showsIdlePrompt(lines) ? "its screen shows no prompt of Claude's between turns" : undefined;
    if (why !== undefined) {
      // A question really up may stay so for hours: said once a hook, though it is looked at again, as a dialog closed in
      // its terminal brings no hook to say so.
      if (AT_WORK.has(row.state) || !leftWaiting.has(sessionId)) options.log(`${quiet}, but ${why}: left ${AT_WORK.has(row.state) ? 'at work' : 'waiting'}`);
      if (!AT_WORK.has(row.state)) leftWaiting.add(sessionId);
      return;
    }
    const as = AT_WORK.has(row.state) ? 'as the Stop it never sent would have' : 'nothing of its own up';
    options.log(`${quiet}, its transcript says its turn ended and its screen shows Claude's prompt: moved to idle, ${as}`);
    hookStates.turnEndedQuietly(sessionId);
    deliveries.turnEnded(sessionId, true);
    options.onTurnCut?.(sessionId, 'its turn ended with no word from its harness');
    save(now, 'idle', subagentsAfterExit(subagents.of(sessionId), 'idle', new Date(), { goesOn: subagentRecords.outliveTurn(sessionId) }), true);
  };
  /**
   * The agent's turn was interrupted, by the board or in its terminal: it is over now. Claude fires no hook for an
   * interrupted turn, and the prompts and the subagents the turn waited for went with it, and the call it waited on the
   * user in, whether or not its harness cancels it. Claude has a key of its own for stopping those in the background, so
   * they are taken to go on, those of a workflow still running and of a launch yet to return too, until its transcript or
   * a hook says otherwise.
   */
  const endInterruptedTurn = (sessionId: string) => {
    permissions.drop(sessionId);
    options.asks?.drop(sessionId);
    hookStates.interrupted(sessionId);
    deliveries.turnEnded(sessionId, false);
    restingAfterTurn.delete(sessionId);
    backgroundCommands.turnEnded(sessionId);
    options.onTurnCut?.(sessionId, 'its turn was interrupted');
    const row = getRow(sessionId)!;
    const cut = { stopped: row.harness === 'claude', goesOn: subagentRecords.outliveTurn(sessionId) };
    save(row, 'idle', subagentsAfterExit(subagents.of(sessionId), 'idle', new Date(), cut), true);
  };
  /**
   * What a Codex agent's rollout says as it works: its plan's usage, and a limit it reached, which Codex fires no hook for.
   * Once the rollout says the turn is over with no `Stop` come, the limit ended it, as Claude's `StopFailure` would. One
   * its last reply only just reached leaves the turn to its `Stop`, and shows then, unless credits pay for the next. Its
   * next prompt lifts it, or the limit's reset.
   */
  const codexUsage = createCodexUsageWatch({
    clock,
    rollout(sessionId) {
      const row = getRow(sessionId);
      return row?.harness === 'codex' && row.ended_at === null ? (row.transcript_path ?? undefined) : undefined;
    },
    read(sessionId, { usage, limit }) {
      if (usage !== undefined) options.onCodexUsage?.(usage);
      const row = getRow(sessionId);
      if (limit === undefined || row === undefined || permissions.prompts(sessionId).length > 0) return;
      if (limit === 'none') {
        if (row.state !== 'rate-limited') return;
        options.log(`agent ${sessionId}'s rollout says its plan's limit is over: moved to idle`);
        save(row, 'idle', subagents.of(sessionId), true);
        return;
      }
      const cut = limit.turnOver && AT_WORK.has(row.state);
      if (!cut && (row.state !== 'idle' || limit.onCredits)) return;
      options.log(`agent ${sessionId}'s rollout says its plan's limit was reached${cut ? ', which ended its turn' : ''}: moved to rate-limited`);
      if (cut) {
        options.asks?.drop(sessionId);
        hookStates.turnEndedQuietly(sessionId);
        deliveries.turnEnded(sessionId, false, 'rate-limited');
        restingAfterTurn.delete(sessionId);
        options.onTurnCut?.(sessionId, 'its turn was rate-limited');
      }
      save(row, 'rate-limited', subagentsAfterExit(subagents.of(sessionId), 'idle', new Date()), true);
    },
  });
  /**
   * Claude's question dialog closed with the prompt still up (`onDialogClosed`): unless its call's `PostToolUse` comes,
   * the user declined the questions there (Esc), which ends Claude's turn with no hook. Its transcript then says the
   * user interrupted it for tool use: looked for each of `DECLINE_LOOKS_MS` after, as Claude writes it, and on it the
   * turn ends as an interrupt from the board would end it.
   */
  const lookForDecline = (sessionId: string, requestId: string, look = 0) => {
    const asking = () => permissions.prompts(sessionId).some((prompt) => prompt.id === requestId);
    clock.setTimer(() => {
      const row = getRow(sessionId);
      if (row === undefined || row.ended_at !== null || row.transcript_path === null || !asking()) return;
      void readTranscriptTail(row.transcript_path).then((lines) => {
        const now = getRow(sessionId);
        if (now === undefined || now.ended_at !== null || !asking()) return;
        if (!turnInterruptedInTranscript(lines)) {
          if (look + 1 < DECLINE_LOOKS_MS.length) lookForDecline(sessionId, requestId, look + 1);
          return;
        }
        options.log(`agent ${sessionId}'s questions were declined in its terminal, which ended its turn: moved to idle`);
        endInterruptedTurn(sessionId);
      });
    }, DECLINE_LOOKS_MS[look]!);
  };
  /**
   * Ends the turn of an agent stopped in it by a question, or an approval no permission request told of, once its
   * transcript says the user dismissed that (Esc), which no hook tells of. Looked for at its idle prompt, which comes with
   * the ask still up as well, and by the quiet net. Whether it ended it.
   */
  const endDismissedAsk = async (sessionId: string): Promise<boolean> => {
    const stopped = () => {
      const row = getRow(sessionId);
      return row !== undefined && (hookStates.askingMidTurn(row) || hookStates.approvalSince(row) !== null) ? row : undefined;
    };
    const path = stopped()?.transcript_path ?? null;
    if (path === null) return false;
    if (!turnInterruptedInTranscript(await readTranscriptTail(path)) || stopped() === undefined) return false;
    options.log(`agent ${sessionId}'s question or approval was dismissed in its terminal, which ended its turn: moved to idle`);
    endInterruptedTurn(sessionId);
    return true;
  };
  const startupLines = createStartupLines(options.sessions, (sessionId) => hookStates.isStarting(sessionId), (sessionId) => announce(sessionId));
  /** The agents being launched with a message as their first prompt (`AgentLifecycleOptions.wakesWithMessage`). */
  const wakesWithMessage = new Set<string>();
  /** Nothing is typed at the agent until its session is up: then `prompt`, if it has one, before anything else. */
  function awaitUp(sessionId: string, prompt: string | undefined, harness: Harness): void {
    // A launch before this one's session came up (a quick retry) types nothing: this one's prompt is typed instead.
    settleFirstPrompt(sessionId, false);
    const { promise: ready, resolve: settle } = Promise.withResolvers<boolean>();
    // One relaunched (woken, restarted) shows no `starting` to give up: it is given up on after as long.
    const cancel = (options.clock ?? systemClock).setTimer(() => stallSoon(sessionId), options.startLimitMs ?? FIRST_PROMPT_STALL_MS);
    firstPrompts.set(sessionId, { prompt, harness, settle, stalled: false, trust: false, trusted: false, zoneTried: false, flagId: null, cancel, watchScreen: harness === 'codex' });
    deliveries.firstPrompt(sessionId, prompt, ready, !wakesWithMessage.has(sessionId));
  }
  const spawns = createAgentSpawns({
    ...options,
    records,
    getRow: (sessionId) => getRow(sessionId),
    get: (sessionId) => get(sessionId),
    rows: () => selectAll.all() as unknown as AgentRow[],
    getZone: (zoneId) => selectZone.get(zoneId) as ZoneRow | undefined,
    repoZoneFor: (zoneId, repoRoot) => repoZoneFor(zoneId, repoRoot),
    announce: (sessionId) => announce(sessionId),
    promptQueued: (sessionId) => hookStates.promptQueued(sessionId),
    typeFirstPrompt: awaitUp,
    watch: (...launched) => lifecycle.watchLaunched(...launched),
  });
  const lifecycle = createAgentLifecycle({
    ...options,
    wakesWithMessage,
    getRow: (sessionId) => getRow(sessionId),
    get: (sessionId) => get(sessionId),
    requireAgent: (sessionId) => requireAgent(sessionId),
    repoZone: (row) => repoZone(row),
    announce: (sessionId) => announce(sessionId),
    settled: (sessionId) => {
      // Its settings file is read as it starts: once it has ended, the file goes until its next launch writes it again.
      if (getRow(sessionId)?.ended_at !== null) removeLaunchSettingsFile(options.launchSettingsDir, sessionId);
      dropPinIfClosed(sessionId);
    },
    setState: (sessionId, state) => update.run(state, sessionId),
    unsee: (sessionId) => updateSeen.run(0, sessionId),
    launch: spawns.launch,
    subagents,
    permissions,
    transcripts,
    // What is kept of an agent's start goes with its run, and with it.
    hookStates: {
      relaunched(sessionId, prompted) {
        startupLines.forget(sessionId);
        resumedClaude.forget(sessionId);
        hookStates.relaunched(sessionId);
        // A clock's agent sent a prompt as it is started again shows starting, not scheduled, until its turn.
        if (prompted && options.schedules.forAgent(sessionId)?.enabled === true) hookStates.relaunchPromptQueued(sessionId);
      },
      deleted(sessionId) {
        quietTurns.stopped(sessionId);
        leftWaiting.delete(sessionId);
        startupLines.forget(sessionId);
        spawns.forget(sessionId);
        settleFirstPrompt(sessionId, false);
        resumedClaude.forget(sessionId);
        notSentFlags.delete(sessionId);
        undelivered.delete(sessionId);
        stuckFlags.delete(sessionId);
        stuckWatch.forget(sessionId);
        flags.delete(sessionId);
        alerts.delete(sessionId);
        lastBanners.delete(sessionId);
        stateTimes.forget(sessionId);
        hookStates.deleted(sessionId);
      },
    },
    deliveries,
  });

  /**
   * One delete of an agent at a time: one of its own, and one that its implementer's or its huddle chat's close asks for.
   * Two at once each remove what the other is about to, and one fails.
   */
  const deletes = limitedQueue(CLOSE_WAIT_MS, (sessionId, seconds) =>
    options.log(`deleting ${sessionId} though its delete before this one was not over after ${seconds} s`),
  );

  /**
   * Whether its daemon went away under the agent, and it has not been resumed since: so with a schedule too, whose
   * clock may not fire for days, if ever again.
   */
  const isStoppedByRestart = (row: AgentRow) => row.ended_at !== null && row.stopped_by_restart === 1;

  /** Whether the agent is paused: ended by a pause, not woken since. */
  const isHibernated = (row: AgentRow) => row.ended_at !== null && row.hibernated_at !== null;

  /** Who paused an agent, by name as it is now: the user (null), or the orchestrator `id`, removed or not. */
  const pausedBy = (id: string | null): { by: string | null; byId: string | null } =>
    id === null ? { by: null, byId: null } : { by: getRow(id)?.name ?? 'a removed orchestrator', byId: id };

  const selectLiveSession = db.prepare('SELECT 1 FROM sessions WHERE id = ? AND ended_at IS NULL');
  // A huddle's chat leads its helpers too, those it didn't start among them.
  const selectCrew = db.prepare('SELECT session_id FROM agents WHERE spawned_by = ? OR huddle = ?');
  const selectOneOfCrew = db.prepare('SELECT 1 FROM agents WHERE spawned_by = ? LIMIT 1');
  const updateLead = db.prepare('UPDATE agents SET spawned_by = ?, orphaned_from = NULL WHERE session_id = ?');
  const selectHandedCrew = db.prepare('SELECT session_id FROM agents WHERE spawned_by = ? OR orphaned_from = ?');
  // Only while a crew agent still names it: a removed orchestrator with none left has nothing to hand over.
  const selectRemovedLead = db.prepare(
    'SELECT session_id, name FROM removed_orchestrators r WHERE session_id = ? AND EXISTS (SELECT 1 FROM agents WHERE orphaned_from = r.session_id)',
  );
  const reviewRoundsOf = createReviewRoundsReader(db);
  const selectRemovedLeadName = db.prepare('SELECT name FROM removed_orchestrators WHERE session_id = ?');
  const deleteRemovedLead = db.prepare('DELETE FROM removed_orchestrators WHERE session_id = ?');

  /** The removed orchestrator `id` whose crew is still on the board, as a handover needs it; undefined for none. */
  const removedLead = (id: string): RemovedOrchestrator | undefined => {
    const row = selectRemovedLead.get(id) as { session_id: string; name: string } | undefined;
    return row === undefined ? undefined : { sessionId: row.session_id, name: row.name };
  };

  /**
   * The huddle the agent is a helper of, while its chat is on the board: a start that raced the chat's delete, or an
   * older daemon's delete, leaves the column naming a gone chat, and the agent is then a helper of none.
   */
  const huddleOf = (row: AgentRow): string | null => (row.huddle !== null && getRow(row.huddle)?.huddle_chat === 1 ? row.huddle : null);
  /** Its place on its huddle's own board, while it has one and is in a huddle (`Agent.huddlePlace`). */
  const huddlePlaceOf = (row: AgentRow): { huddlePlace?: HuddleBoardPlace } =>
    row.huddle_x === null || row.huddle_y === null || (row.huddle_chat !== 1 && huddleOf(row) === null) ? {} : { huddlePlace: { x: row.huddle_x, y: row.huddle_y } };

  /**
   * The name of the agent's orchestrator while that one is live: its huddle's chat for a helper, else the agent that
   * started it. Null for a loose agent, the Captain's, or one whose orchestrator ended.
   */
  const led = (row: AgentRow): string | null => {
    const leadId = flagLeadOf({ huddle: huddleOf(row), spawnedBy: row.spawned_by, ...(row.reports_to_starter === 1 ? { reportsToStarter: true as const } : {}) });
    if (leadId === null) return null;
    const lead = getRow(leadId);
    // Never the Captain (ADR-0019): what its leads ask or plan waits for the user, never for it to settle.
    return lead === undefined || lead.master === 1 || selectLiveSession.get(leadId) === undefined ? null : lead.name;
  };

  /** Tells every client about the agents `leadId` started, whose `ledBy` changed with it: its start, end or new name. */
  const announceCrew = (leadId: string) => {
    for (const { session_id: crewId } of selectCrew.all(leadId, leadId) as { session_id: string }[]) announce(crewId);
  };

  /** The agent's flag, reaching its orchestrator while that one is live, else the user. */
  const flagOf = (row: AgentRow): AgentFlag | null => {
    const kept = flags.get(row.session_id);
    if (kept === undefined || (row.ended_at !== null && kept.keepsEnded !== true)) return null;
    const { id, reason, at, via, forUser, run } = kept;
    return { id, reason, at, via, to: forUser !== true && led(row) !== null ? 'orchestrator' : 'user', ...(run === undefined ? {} : { run }) };
  };

  /** Since when the agent's oldest kept message has waited, and why: nothing while none waits. */
  const messageWaitOf = (sessionId: string): Pick<Agent, 'messageWait'> => {
    const since = deliveries.waitingSince(sessionId);
    return since === undefined ? {} : { messageWait: { since: new Date(since).toISOString(), why: deliveries.waitingWhy(sessionId) ?? null } };
  };

  const toAgent = (row: AgentRow): Agent => {
    const schedule = options.schedules.forAgent(row.session_id);
    const live = row.ended_at === null;
    const ask = live ? (options.asks?.pendingAsk(row.session_id) ?? null) : null;
    const removeAsk = live ? (options.removeAsk?.(row.session_id) ?? null) : null;
    const plan = options.asks?.latestPlan(row.session_id) ?? null;
    // A clock's fresh agent whose turn ended on a question waits for you, as a scheduled one does: its run goes on.
    const clockRunAsking = options.schedules.runOf(row.session_id) !== undefined && hookStates.askingAtPrompt(row);
    const hooked = isHibernated(row)
      ? 'hibernated'
      : isStoppedByRestart(row)
        ? 'stopped-by-restart'
        : schedule?.enabled
          ? hookStates.scheduledState(row)
          : clockRunAsking
            ? 'waiting'
            : row.state;
    // Its call waits on the user mid-turn, whatever its hooks say, but for a permission prompt of a subagent's.
    const state = live && waitsOnUser({ ask, removeAsk, plan }) && hooked !== 'needs-permission' ? 'waiting' : hooked;
    // A clock's agent being ended to start in a new conversation: its old session no longer says what it is doing.
    // Never a reviewer, whose wake reads its state.
    const startingFresh = wakingFresh.has(row.session_id) && schedule?.enabled === true && row.review_of === null;
    // Its first prompt is queued and its session has sent no hook: the turn hasn't begun, which is not idle.
    const starting = startingFresh || (live && (state === 'idle' || state === 'scheduled') && hookStates.isStarting(row.session_id));
    const turnOver = live && !starting && state === hooked && hookStates.isTurnOver(row);
    const commands = turnOver ? backgroundCommands.of(row.session_id) : [];
    const running = live && row.harness === 'claude' ? workflows.of(row.session_id) : [];
    // At its prompt, asking nothing, with a command or a workflow it left running: its work goes on, and it doesn't wait
    // for you. One that asks, or whose turn failed or hit its limit, still shows that, what it left running beside it.
    const onCommand = turnOver && (commands.length > 0 || running.length > 0) && hookStates.isAtPrompt(row);
    const started = starting ? 'starting' : onCommand ? 'on-command' : state;
    // One the board stopped as it started (its notice says why) didn't fail to start.
    const startup =
      started === 'starting' || (!live && hookStates.startFailed(row.session_id) && row.notice === null)
        ? { output: startingFresh ? null : startupLines.get(row.session_id), failed: !live && !startingFresh }
        : null;
    const shownState =
      deliveries.isHandingOff(row.session_id) && state !== 'waiting' && state !== 'needs-permission' && permissions.prompts(row.session_id).length === 0
        ? 'handing-off'
        : started;
    const cleanedUp = cleanedUpOf(row.cleaned_up);
    return {
      sessionId: row.session_id,
      boardId: row.board_id,
      zoneId: row.zone_id,
      position: tilePosition(row),
      repoRoot: row.repo_root,
      harness: row.harness,
      account: accountId(row.harness, row.account),
      model: row.model,
      effort: row.effort,
      launchSettings: launchSettingNames(row.launch_settings),
      effortPending: !live ? null : effortAfterTurn.has(row.session_id) ? 'after-turn' : effortAtRestart.has(row.session_id) ? 'restart' : null,
      role: row.role,
      roleName: row.role_name,
      reviews: row.reviews_branch === null || row.reviews_head === null ? null : { branch: row.reviews_branch, head: row.reviews_head },
      name: row.name,
      description: row.description,
      branch: row.current_branch ?? row.branch,
      ownedBranch: row.branch,
      detached: row.detached === 1,
      worktree: row.worktree,
      cwd: row.cwd,
      // Handing off shows over what it was doing, but never over its needing you: that would take it out of the inbox,
      // and tell you again that it waits when it came back.
      state: shownState,
      notice: row.notice,
      cutOffMidTurn: row.turn_cut_off === 1,
      cutOffAsking: row.turn_cut_off === 1 && row.turn_cut_off_asking === 1,
      backAfterRestart: backAfterRestart.has(row.session_id),
      comingBackAfterRestart: comingBackAfterRestart.has(row.session_id),
      hibernated: isHibernated(row)
        ? { at: row.hibernated_at!, ...pausedBy(row.hibernated_by) }
        : null,
      earlierConversations: (selectConversations.all(row.session_id) as unknown as ConversationRow[]).map((each) => ({
        conversationId: each.harness_session_id,
        transcriptPath: each.transcript_path,
        endedAt: each.ended_at,
      })),
      // An ended session strikes no pose of its own: the board draws how it ended.
      character: row.ended_at === null ? characterOf(row, clock.now()) : null,
      workCategory: workCategoryOf(row),
      purpose: row.purpose,
      renamed: tileChangeOf(row.renamed),
      described: tileChangeOf(row.described),
      status: statusAfterTurn(
        row.status_summary === null || row.status_updated_at === null
          ? null
          : { summary: row.status_summary, progress: row.status_progress, updatedAt: row.status_updated_at, setBy: row.status_set_by },
        isWorking({ state: shownState, ask, removeAsk, plan, endedAt: row.ended_at }),
        // Kept for hand-offs, but of a turn before an interrupted one: no tile shows it as that turn's.
        hookStates.endedOnNoMessage(row.session_id)
          ? undefined
          : (selectFinalMessage.get(row.session_id) as { final_message: string | null } | undefined)?.final_message,
        row.finished_at,
      ),
      workFinishedAt: row.work_finished_at,
      muted: row.muted === 1,
      pinnedExpanded: row.pinned_expanded === 1,
      // An ended agent asks nothing: what it was last seen at doesn't carry over.
      seen: row.seen === 1 && row.ended_at === null,
      issue:
        row.issue_provider === null || row.issue_id === null
          ? null
          : { provider: row.issue_provider, id: row.issue_id, title: row.issue_title ?? '', url: row.issue_url ?? '' },
      createdAt: row.created_at,
      endedAt: row.ended_at,
      exitCode: row.exit_code,
      shellSessionId: lifecycle.fallbackShell(row.session_id) ?? null,
      shellHarness: lifecycle.shellHarnessOf(row),
      clickableLinks: spawns.hyperlinked(row.session_id) ?? null,
      subagents: [...subagents.of(row.session_id)],
      commands: [...commands],
      shells: live && row.harness === 'claude' ? backgroundCommands.shells(row.session_id) : [],
      workflows: running,
      ...(cleanedUp === undefined ? {} : { cleanedUp: { at: cleanedUp.at } }),
      pullRequests: [...(cleanedUp ?? { pullRequests: options.pullRequests(row.session_id) }).pullRequests],
      pushedPullRequests: [...(cleanedUp ?? { pushedPullRequests: options.pushedPullRequests(row.session_id) }).pushedPullRequests],
      recordedPullRequests: [...(cleanedUp?.recordedPullRequests ?? options.recordedPullRequests?.(row.session_id) ?? [])],
      lastMessage: hookStates.lastMessage(row.session_id) ?? null,
      compactingSince: hookStates.compactingSince(row.session_id) ?? null,
      stateSince: stateTimes.since(
        row.session_id,
        shownState,
        new Date(clock.now()).toISOString(),
        shownState === 'hibernated' ? row.hibernated_at : live ? null : row.ended_at,
      ),
      finishedAt: row.finished_at,
      ...(hookStates.askingMidTurn(row) ? { askingMidTurn: true as const } : {}),
      permissions: permissions.prompts(row.session_id),
      ask,
      removeAsk,
      stepsWait: live ? (options.stepsWait?.(row.session_id) ?? null) : null,
      plan,
      docs: options.documents?.list(row.session_id) ?? [],
      schedule,
      reviewOf: row.review_of,
      reviewCap: row.review_cap ?? DEFAULT_REVIEW_CAP,
      // Not once it is cleaned up: whatever is at that path now, or on that branch, is not the agent's to remove.
      ownsWorktree: row.owns_worktree === 1 && cleanedUp === undefined,
      master: row.master === 1,
      // Agents in the app's own group folders from before the column are still known by where they run.
      plainFolder: row.plain_folder === 1 || inGroupFolder(options.groupsDir, row.worktree),
      spawnedBy: row.spawned_by,
      orphanedFrom: row.orphaned_from === null ? null : { sessionId: row.orphaned_from, name: (selectRemovedLeadName.get(row.orphaned_from) as { name: string } | undefined)?.name ?? 'a removed orchestrator' },
      huddle: huddleOf(row),
      huddleChat: row.huddle_chat === 1,
      ...(row.huddle_chat === 1 ? { chatKind: row.huddle_lead === 1 ? ('lead' as const) : ('implementer' as const) } : {}),
      ...(row.huddle_chat === 1 && isHuddleChatKind(row.chat_switch) ? { chatSwitch: row.chat_switch } : {}),
      ...(row.huddle_chat === 1 ? { newAgentsOn: row.new_agents_on === 'board' ? ('board' as const) : ('huddle' as const) } : {}),
      ...(row.reports_to_starter === 1 && huddleOf(row) !== null ? { reportsToStarter: true as const } : {}),
      ...(row.huddle_chat === 1 ? { watch: huddleWatchOf(row.watches, row.watch_state) } : {}),
      ...(row.reviews_branch === null ? reviewRoundsOf(row.repo_root, row.current_branch ?? row.branch) : {}),
      ...huddlePlaceOf(row),
      ledBy: led(row),
      records: records.of(row.session_id),
      page: pages.of(row.session_id) ?? null,
      guessedDoc: guessedDocOf(cleanedUp?.keptIn ?? row.worktree),
      startup,
      hooksSilent: live && hookStates.hooksSilent(row.session_id),
      flag: flagOf(row),
      ...(alerts.has(row.session_id) ? { alert: alerts.get(row.session_id)! } : {}),
      unsent: live ? (deliveries.unsent(row.session_id) ?? null) : null,
      untypedPrompt: untypedPromptOf(row.session_id),
      trustFolder: live && firstPrompts.get(row.session_id)?.trust === true ? row.cwd : null,
      trustedByZone: row.trusted_by_zone === 1,
      queuedUntilUp: live ? deliveries.queuedUntilUp(row.session_id) : 0,
      // Kept for its next session too, while it is ended or paused: shown, never hidden.
      messagesWaiting: deliveries.waitingAfterTurn(row.session_id),
      ...messageWaitOf(row.session_id),
      undelivered: (undelivered.get(row.session_id)?.items ?? []).map(asShown),
    };
  };

  /** The first prompt the agent's tile offers to send: one whose session never said it was up, but not on the trust screen. */
  const untypedPromptOf = (sessionId: string): string | null => {
    const entry = firstPrompts.get(sessionId);
    return entry?.stalled === true && !entry.trust ? (entry.prompt ?? null) : null;
  };

  const getRow = (sessionId: string) => selectOne.get(sessionId) as AgentRow | undefined;

  /** The zone of the agent's own repo that speaks for it, wherever its tile sits (`repoZoneOf`). */
  const repoZone = (row: AgentRow): ZoneRow | undefined => repoZoneFor(row.zone_id, row.repo_root);

  /** The zone of `repoRoot` that speaks for an agent of it whose tile is in `zoneId` (`repoZoneOf`). */
  const repoZoneFor = (zoneId: string | null, repoRoot: string): ZoneRow | undefined =>
    repoZoneOf(
      { zoneId, repoRoot },
      (selectZones.all() as unknown as ZoneRow[]).map((zone) => ({
        ...zone,
        repoRoot: zone.repo_root,
        hasTracker: zone.tracker_provider !== null,
        createdAt: zone.created_at,
      })),
    );

  const get = (sessionId: string): Agent | undefined => {
    const row = getRow(sessionId);
    return row && toAgent(row);
  };

  const requireRow = (sessionId: string): AgentRow => {
    const row = getRow(sessionId);
    if (row === undefined) throw invalidParams(`no agent ${sessionId}`);
    return row;
  };

  /**
   * Why an answer to the agent's question prompt can't land: its answers were sent from the board already (`sent`), or
   * it is gone, answered in its terminal or changed.
   */
  const questionsGone = (agent: Agent, sent = false) =>
    new RpcMethodError(
      AGENT_ERROR.permissionGone,
      sent
        ? `${agent.name}'s answers were already sent from the board: nothing more was sent`
        : `${agent.name}'s questions were answered in its terminal, or changed: nothing was sent from here`,
    );
  /** The questions of the agent's question prompt `requestId` while the board can still answer it, or it refuses. */
  const openQuestions = (agent: Agent, requestId: string): PromptQuestion[] => {
    const prompt = permissions.prompts(agent.sessionId).find((each) => each.id === requestId);
    if (prompt === undefined || prompt.questions === null || prompt.dialog === null || prompt.heldUntil === null) {
      throw questionsGone(agent, (prompt?.dialog?.sentAt ?? null) !== null);
    }
    return prompt.questions;
  };

  const requireAgent = (sessionId: string): Agent => toAgent(requireRow(sessionId));

  /** Sets what it is for ('' clears it), keeping who did it, when and what it said before, if that changes it. */
  const writePurpose = (sessionId: string, about: string, by: string | null): void => {
    const before = requireRow(sessionId).purpose;
    const after = about === '' ? null : about;
    if (before === after) return;
    updatePurpose.run(after, tileChange(by, before, clock.now()), sessionId);
  };

  /** Sets its work category whole (a label or who left out goes), or clears it with a null category. */
  const setWorkCategory = (sessionId: string, set: WorkCategorySet, at: string, setBy: string | null): void => {
    const cleared = set.category === null;
    updateWorkCategory.run(set.category, set.label ?? null, set.waitingOn?.who ?? null, set.waitingOn?.ref ?? null, cleared ? null : at, cleared ? null : setBy, sessionId);
  };

  /**
   * Its work is finished, whether it said `done` or handed off: Done, unless it gave a category with it, and when it
   * finished, kept from the first time. Its next prompt clears both.
   */
  const finishWork = (sessionId: string, at: string, setBy: string | null, category: WorkCategorySet = { category: 'done' }): void => {
    setWorkCategory(sessionId, category, at, setBy);
    if (requireRow(sessionId).work_finished_at === null) updateFinished.run(at, sessionId);
  };

  /**
   * Sets the agent's pose (`none` takes it off), its face and prop with it. A working pose lapses with no new set, and
   * its tile is redrawn then; the board draws whichever pose was set last, however soon after the one before.
   */
  const setCharacter = (sessionId: string, character: CharacterSet, at: string, setBy: string | null): void => {
    characterLapses.get(sessionId)?.();
    characterLapses.delete(sessionId);
    if (character.pose === 'none') {
      clearCharacter.run(sessionId);
      return;
    }
    updateCharacter.run(character.pose, character.face ?? null, character.prop ?? null, at, setBy, sessionId);
    if (isRestingPose(character.pose)) return;
    const cancel = clock.setTimer(() => {
      characterLapses.delete(sessionId);
      if (Number(clearLapsedCharacter.run(sessionId, at).changes) === 0) return;
      announce(sessionId);
    }, CHARACTER_EXPIRY_MS);
    characterLapses.set(sessionId, cancel);
  };

  /** Takes the agent's pose off, as much of it as `clear` does, and the timer of its lapse with it. Its state saved after says so to every client. */
  const takeOffPose = (sessionId: string, clear: typeof clearCharacter): void => {
    if (Number(clear.run(sessionId).changes) === 0) return;
    characterLapses.get(sessionId)?.();
    characterLapses.delete(sessionId);
  };

  /** Whether the live agent waits on a question or dialog of its own, in its turn: not at its prompt. */
  const questionUp = (row: AgentRow) => row.state === 'waiting' && hookStates.promptNow(row) === 'moved-on';
  /** Whether it waits on one, or on an approval no permission request told of: neither says by a hook that it was dismissed. */
  const stoppedOnAsk = (row: AgentRow) => questionUp(row) || hookStates.approvalSince(row) !== null;

  /**
   * Takes off the pose a move from `row`'s state to `state` ends. A turn over takes a working pose with it, however it
   * ended: its `Stop`, an interrupt (Claude sends no hook for one), or the idle a `Stop` that never came is moved to
   * (its idle prompt, which moves it to `waiting`, is `onHook`'s to read).
   * A turn begun from its prompt takes a resting one, which rested until then, whether a prompt began it or a wake with
   * none. A permission or a question in a turn under way is neither.
   */
  const poseAfterMove = (row: AgentRow, state: SessionState): void => {
    if (state === row.state) return;
    const wasAtPrompt = TURN_OVER.has(row.state) || (row.state === 'waiting' && !questionUp(row));
    if (TURN_OVER.has(state)) takeOffPose(row.session_id, clearWorkingCharacter);
    else if (wasAtPrompt && (AT_WORK.has(state) || state === 'needs-permission')) takeOffPose(row.session_id, clearRestingCharacter);
  };

  /**
   * Records the agent's new state and subagents and tells every client; unless `always`, only if either changed.
   * Subagent lists are compared by reference: the subagent functions return the same list when nothing changed.
   */
  const save = (row: AgentRow, state: SessionState, next: readonly Subagent[], always = false) => {
    leftWaiting.delete(row.session_id);
    // Every state given it, however it came (a hook, a decision on the board): at work, or on a question, its quiet starts now.
    if (row.harness === 'claude' && (AT_WORK.has(state) || stoppedOnAsk({ ...row, state }))) quietTurns.working(row.session_id);
    else quietTurns.stopped(row.session_id);
    if (!always && state === row.state && next === subagents.of(row.session_id)) return;
    subagents.set(row.session_id, next);
    // A new state is a new ask, or work: either way what was seen is over.
    if (state !== row.state) updateSeen.run(0, row.session_id);
    // Its next turn has begun: a cut-off turn is over, carried on or not (the continue line, or any other message, began it).
    // A turn has begun: its new conversation has started, so "no earlier conversation" is over.
    if (AT_WORK.has(state) && row.notice === NO_CONVERSATION_NOTICE) updateNotice.run(null, row.session_id);
    if (AT_WORK.has(row.state) && !AT_WORK.has(state) && row.notice === WOKE_FROM_SUMMARY_NOTICE) updateNotice.run(null, row.session_id);
    if (AT_WORK.has(state) && row.turn_cut_off === 1) updateCutOff.run(row.session_id);
    poseAfterMove(row, state);
    update.run(state, row.session_id);
    announce(row.session_id);
  };

  /** Each agent's branch reads: the last one queued, and whether it has yet to start. */
  const branchReads = new Map<string, { tail: Promise<void>; waiting: boolean }>();

  /** Longest a git read of an agent's branch may take. */
  const BRANCH_READ_MS = 5000;

  /** Whether `branch` was made by renaming `from`: its reflog, which `git branch -m` moves with it, says so. */
  const renamedFrom = async (worktree: string, from: string, branch: string): Promise<boolean> => {
    const log = await runGit(worktree, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`], BRANCH_READ_MS);
    return log.ok && log.stdout.split('\n').some((line) => line.startsWith(`Branch: renamed refs/heads/${from} to `));
  };

  const readBranch = async (sessionId: string): Promise<void> => {
    const row = getRow(sessionId);
    if (row === undefined || row.branch === '' || row.reviews_branch !== null || !existsSync(row.worktree)) return;
    const head = await runGit(row.worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD'], BRANCH_READ_MS);
    const detached = !head.ok;
    // Not a failure to read git, but a HEAD on no branch; any other failure leaves it as it was.
    if (detached && head.stderr !== '') return;
    let owned = row.branch;
    let current: string | null = row.current_branch;
    if (!detached) {
      const name = head.stdout;
      if (name === '') return;
      if (name === owned) current = null;
      // Its own ref gone: it is renamed only if git says this branch was renamed from it (`git branch -m` carries the
      // reflog over). Any other branch it is on is not its own: it stays unowned, so closing deletes none but its own.
      else if (
        !(await runGit(row.worktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${owned}`], BRANCH_READ_MS)).ok &&
        (await renamedFrom(row.worktree, owned, name))
      ) {
        owned = name;
        current = null;
      } else current = name;
    }
    const now = getRow(sessionId);
    if (now === undefined || (owned === now.branch && current === now.current_branch && detached === (now.detached === 1))) return;
    updateBranch.run(owned, current, detached ? 1 : 0, sessionId);
    announce(sessionId);
    if ((current ?? owned) !== (now.current_branch ?? now.branch)) options.onBranchChanged?.(sessionId);
  };

  /**
   * Follows the branch the agent's worktree is on now: it may have renamed it, checked out another or
   * detached. Reads of one agent run one at a time; one asked for while another runs waits for it, and every asker
   * before it starts shares it, so the answer is never older than the asking.
   */
  const refreshBranch = (sessionId: string): Promise<void> => {
    let reads = branchReads.get(sessionId);
    if (reads === undefined) {
      reads = { tail: Promise.resolve(), waiting: false };
      branchReads.set(sessionId, reads);
    }
    const entry = reads;
    if (entry.waiting) return entry.tail;
    entry.waiting = true;
    const mine: Promise<void> = entry.tail
      .then(() => {
        entry.waiting = false;
        return readBranch(sessionId);
      })
      .catch((error: Error) => options.log(`could not read the branch of ${sessionId}: ${error.message}`))
      .finally(() => {
        if (!entry.waiting && entry.tail === mine) branchReads.delete(sessionId);
      });
    entry.tail = mine;
    return mine;
  };

  const announce = (sessionId: string) => {
    const agent = get(sessionId);
    if (agent !== undefined) options.broadcast({ type: 'agent.updated', agent });
  };

  /** Drops the agent's pin once it is closed (`isClosed`): nothing of it is left to show expanded. */
  const dropPinIfClosed = (sessionId: string) => {
    const agent = get(sessionId);
    if (agent === undefined || !agent.pinnedExpanded || !isClosed(agent)) return;
    updatePinnedExpanded.run(0, sessionId);
    announce(sessionId);
  };

  /** Tells every client the agent changed, and returns it. */
  const announced = (sessionId: string): Agent => {
    const agent = get(sessionId)!;
    options.broadcast({ type: 'agent.updated', agent });
    return agent;
  };

  /** Why the agent may not be stopped and started over (`start`, in words), if it may not: a reviewer's round, or its shell. */
  const startOverRefusal = (agent: Agent, start: string): string | undefined => {
    if (agent.reviewOf !== null) {
      if (agent.endedAt === null) return `it is a reviewer in its round, which ${start} would end`;
      if (agent.state !== 'stopped-by-restart' && agent.state !== 'hibernated') return 'it is a reviewer whose round is over';
    }
    return agent.shellHarness === null ? undefined : `${agent.shellHarness} is running in its shell: exit it first`;
  };

  /**
   * Why the agent may not rest now, if it may not: the user's answer is pending, a background command or workflow of its runs, or a
   * message waits for it. Checked as it asks, and again as its turn ends, for what that turn did after it asked.
   */
  const restRefusal = (agent: Agent): string | undefined => {
    if (agent.endedAt !== null) return 'you have ended';
    if (agent.state === 'needs-permission' || agent.permissions.length > 0 || waitsOnUser(agent) || planPending(agent)) {
      return "the user's answer to your permission prompt, question or plan is pending";
    }
    if (agent.flag !== null) return 'your needs_you flag is up: the user may answer it (clear it if you no longer need a look)';
    if (backgroundCommands.of(agent.sessionId).length > 0) return 'a command you started in the background still runs';
    if (workflows.of(agent.sessionId).length > 0) return 'a workflow you launched still runs';
    if (deliveries.unsent(agent.sessionId) !== undefined || deliveries.waitingAfterTurn(agent.sessionId) > 0) return 'a message waits at your prompt: read it first';
    return undefined;
  };

  /** Its tile line without "Resting · ", while it still says it rests: it is no longer resting. */
  const stopResting = (sessionId: string) => {
    const summary = get(sessionId)?.status?.summary;
    if (summary?.startsWith(RESTING_PREFIX)) host.setStatus(sessionId, { summary: summary.slice(RESTING_PREFIX.length) });
  };

  /**
   * An agent that rested is paused as its turn ends (or at once, asked at its prompt), as `pause` pauses it, by itself.
   * One that may not rest by then (it flagged you, a message came), or that `pause` refuses, is left running, its line
   * without "Resting".
   */
  const restAfterTurn = (sessionId: string) => {
    const line = restingAfterTurn.get(sessionId);
    if (line === undefined) return;
    restingAfterTurn.delete(sessionId);
    const notPaused = (why: string) => {
      options.log(`agent ${sessionId} rested but was not paused: ${why}`);
      restedWith.delete(sessionId);
      if (getRow(sessionId) !== undefined) stopResting(sessionId);
    };
    // After what else its turn's end does (its hand-offs, a clock's run): the checks see the agent as it is then.
    void Promise.resolve()
      .then(() => {
        const agent = get(sessionId);
        if (agent === undefined) return;
        const refusal = restRefusal(agent);
        if (refusal !== undefined) return notPaused(refusal);
        restedWith.set(sessionId, line);
        return host.pause(sessionId, sessionId, `it rested: ${line}`).then(
          () => options.log(`agent ${sessionId} rested: ${line}`),
          (error: unknown) => notPaused((error as Error).message),
        );
      })
      .catch((error: unknown) => options.log(`agent ${sessionId} rested, and its pause failed: ${(error as Error).message}`));
  };

  /** Starts the ended agent again (`lifecycle.resume`): woken, it rests no more; a resume refused leaves it resting. */
  const resumeNow = async (sessionId: string, why: string, force: boolean, fresh?: { prompt?: string }, quiet?: boolean): Promise<Agent> => {
    const woken = await lifecycle.resume(sessionId, why, force, fresh, quiet);
    if (!restedWith.delete(sessionId)) return woken;
    stopResting(sessionId);
    return get(sessionId) ?? woken;
  };
  /** Whether a command the agent left may run that only a read of the process table tells of: its hooks named one, or it is Codex, whose hooks name none. */
  const mayHaveCommands = (sessionId: string) => backgroundCommands.hasRecorded(sessionId) || getRow(sessionId)?.harness === 'codex';
  /**
   * Pauses the agent now, or refuses as `pause` says (`AgentHost.pause`). `looked` is false when the process table
   * couldn't be read for it: a command on its record, or any of a Codex agent's, may still run, and a pause would end it.
   */
  const pauseNow = (sessionId: string, by: string | null, why: string, fold: string | undefined, wanted: () => boolean, looked = true): Promise<Agent> => {
    const agent = requireAgent(sessionId);
    const row = getRow(sessionId)!;
    // One not up yet with no first prompt and nothing queued loses nothing: its wait for its session is all it holds.
    const notUp = deliveries.whyNotUp(sessionId);
    const holdsNothing = notUp !== undefined && firstPrompts.get(sessionId)?.prompt === undefined && deliveries.queuedUntilUp(sessionId) === 0;
    const refusal =
      (wanted() ? undefined : 'it is no longer asked to pause') ??
      pauseRefusal(agent) ??
      (looked || !mayHaveCommands(sessionId) ? undefined : COMMANDS_UNREAD) ??
      (lifecycle.pausing(sessionId) === undefined ? undefined : BEING_PAUSED) ??
      (deliveries.unsent(sessionId) === undefined ? undefined : 'a message typed at its prompt was never sent') ??
      (holdsNothing ? undefined : (notUp ?? (deliveries.busy(sessionId) ? 'a message is being sent to it: wait for its turn' : undefined))) ??
      hookStates.whyNotReady(row, true);
    if (refusal !== undefined) throw invalidParams(`${agent.name} can't be paused: ${refusal}`, refusal);
    return lifecycle.hibernate(sessionId, by, why, fold ?? null);
  };

  const host: AgentHost = {

    spawn: spawns.spawn,

    start: spawns.start,

    starts: spawns.starts,

    async retryStart(sessionId, allowProjectCodexConfig) {
      if (spawns.pending.has(sessionId)) return spawns.pending.retry(sessionId, allowProjectCodexConfig);
      const row = getRow(sessionId);
      if (row === undefined) throw invalidParams(`no agent being started as ${sessionId}`);
      if (row.ended_at === null || !hookStates.startFailed(sessionId)) throw invalidParams(`${row.name} did not fail to start`);
      refuseWhileFresh(sessionId, row.name);
      // Its first message with its role's template and issue too, not only its task; the issue it has now, if that changed.
      const job = options.startedOn?.(sessionId, row.description);
      const first = job === null ? undefined : (spawns.firstMessage(row) ?? storedPrompt(row, job));
      // Woken as Wake wakes it, never over a shell its pane dropped into that runs something; a reviewer too.
      const started = await lifecycle.wake(row, first, 'to retry its start', null, true);
      if (!started.started) throw invalidParams(`${row.name} can't be started again: ${started.reason}`);
      startupLines.forget(sessionId);
      // Starting again, so a second exit before its first hook is a failed start as well.
      if (first !== undefined) hookStates.promptQueued(sessionId);
      announce(sessionId);
    },

    updateStart(sessionId, change) {
      const zoneId = change.move?.zoneId;
      if (zoneId != null && selectZone.get(zoneId) === undefined) throw invalidParams(`no zone ${zoneId}`);
      if (spawns.pending.has(sessionId)) return void spawns.pending.update(sessionId, change);
      // Its session runs by now: the change is the agent's.
      if (change.move !== undefined) host.move(sessionId, change.move);
      if (change.name !== undefined) host.setName(sessionId, change.name.trim());
    },

    dismissStart: (sessionId) => spawns.pending.dismiss(sessionId),

    dismissStartsIn: (zoneId) => spawns.pending.dismissIn(zoneId),

    spawnReviewer: spawns.spawnReviewer,

    adopt: spawns.adopt,

    list: () => (selectAll.all() as unknown as AgentRow[]).map(toAgent),
    hasCrew: (sessionId) => selectOneOfCrew.get(sessionId) !== undefined,

    async refreshBranches() {
      const live = (selectAll.all() as unknown as AgentRow[]).filter((row) => row.ended_at === null);
      await Promise.all(live.map((row) => refreshBranch(row.session_id)));
    },

    refreshBranch,

    get,

    transcript(sessionId, since, generation) {
      const row = requireRow(sessionId);
      return transcripts.read(sessionId, row.harness, row.transcript_path, since, generation);
    },

    conversationFiles(sessionId) {
      const row = getRow(sessionId);
      if (row === undefined) return undefined;
      const earlier = (selectConversations.all(sessionId) as unknown as ConversationRow[]).flatMap((each) => each.transcript_path ?? []);
      return { harness: row.harness, paths: row.transcript_path === null ? earlier : [...earlier, row.transcript_path] };
    },

    subagentTranscript(sessionId, { toolUseId, agentId }, since, generation) {
      const row = requireRow(sessionId);
      const id = agentId ?? subagents.of(sessionId).find((subagent) => subagent.toolUseId === toolUseId)?.id;
      return transcripts.readSubagent(sessionId, row.harness, row.transcript_path, { toolUseId, agentId: id }, since, generation);
    },

    shellOutput(sessionId, toolUseId) {
      const row = requireRow(sessionId);
      return transcripts.shellOutput(sessionId, row.harness, row.transcript_path, toolUseId);
    },

    workflow(sessionId, toolUseId) {
      const row = requireRow(sessionId);
      // One the hook gave no id for may be any of them.
      const goesOn = workflows.of(sessionId).some((each) => each.toolUseId === toolUseId || each.toolUseId === null);
      return transcripts.workflow(sessionId, row.harness, row.transcript_path, toolUseId, goesOn);
    },

    isDeleting: lifecycle.isDeleting,
    deleteOver: deletes.over,
    cleanUp: lifecycle.cleanUp,
    cleanedWorktrees: lifecycle.cleanedWorktrees,
    leftOf: lifecycle.leftOf,

    keptCopy(path, sessionId) {
      const records = (selectCleanedUp.all() as { session_id: string; cleaned_up: string }[])
        .map((row) => ({ own: row.session_id === sessionId, ...cleanedUpOf(row.cleaned_up)! }))
        .sort((a, b) => Number(b.own) - Number(a.own) || b.at.localeCompare(a.at));
      for (const record of records) {
        const kept = keptCopyOf(path, record);
        if (kept !== undefined) return kept;
      }
      return undefined;
    },

    delete: (sessionId, why, force, keepWorktree, keepBranch, lookNow) => {
      const wasThere = getRow(sessionId) !== undefined;
      /** Another delete of it did this one's work. */
      const isDone = () => wasThere && getRow(sessionId) === undefined;
      return deletes.run(sessionId, async () => {
        if (isDone()) return;
        // Read first: a rename with no hook after it must not hide the branch it owns from the unsaved-work check.
        await refreshBranch(sessionId);
        const keep = (await lookNow?.()) ?? { worktree: keepWorktree, branch: keepBranch };
        if (isDone()) return;
        await lifecycle.delete(sessionId, why, force, keep.worktree, keep.branch);
      });
    },

    answer: deliveries.answer,
    sendTrail: (sessionId, chars) => sendTrail(options.log, sessionId, chars),
    queueAfterTurn: deliveries.queueAfterTurn,
    deliveryOf: (key, sessionId) => outbox.state(key, sessionId),
    dropNotices: deliveries.dropNotices,
    deliverAfterTurn: deliveries.deliverAfterTurn,
    deliverNow: deliveries.deliverNow,
    withdraw: deliveries.withdraw,
    retryHeld: deliveries.retryHeld,
    keepsRun: (sessionId, clockId) => outbox.all().some((kept) => kept.sessionId === sessionId && clockOfKey(kept.key) === clockId),
    userTyping: deliveries.userTyping,

    runScheduled: (sessionId, prompt, ...run) => refusedAsDeleted(sessionId) ?? deliveries.runScheduled(sessionId, breakDeviceMark(prompt), ...run),

    isWaking: (sessionId) => lifecycle.isWaking(sessionId) || wakingFresh.has(sessionId),

    deliver: deliveries.deliver,
    tell: deliveries.tell,

    refusedForConfig: (sessionId) => lifecycle.refusedForConfig(sessionId),

    finalMessage: (sessionId) =>
      (selectFinalMessage.get(sessionId) as { final_message: string | null } | undefined)?.final_message ?? undefined,

    onInput(sessionId, data) {
      // Enter on the user's draft at a Codex agent's composer starts a turn of theirs, before its hooks say so. Until
      // its composer has been seen up, what they type (a row's number and Enter) answers a startup screen instead.
      const watching = firstPrompts.get(sessionId)?.watchScreen === true && composerWatch.seenUp(sessionId);
      if (watching && submitsDraft(hookStates.isDrafting(sessionId), data)) stopWatchingScreen(sessionId);
      const cols = sessions.list().find((session) => session.id === sessionId)?.cols;
      // Keys that answer a menu of a resumed Claude's leave no draft at its prompt.
      if (firstPrompts.get(sessionId)?.shows !== true) hookStates.typed(sessionId, data, getRow(sessionId), cols);
      deliveries.typed(sessionId, data);
    },

    async sendUnsent(sessionId, byUser) {
      let sent: UnsentSent;
      try {
        sent = await deliveries.send(sessionId, byUser);
      } catch (error) {
        options.log(draftLine(sessionId, `not sent: ${(error as Error).message}`));
        throw error;
      }
      options.log(draftLine(sessionId, sent.started ? 'sent, turn started on it' : `not sent, still at its prompt: ${sent.why}`));
      return { agent: get(sessionId)!, sent };
    },

    async resendUndelivered(sessionId) {
      const agent = requireAgent(sessionId);
      refuseWhileFresh(sessionId, agent.name);
      const items = dropUndelivered(sessionId);
      if (items.length === 0) throw invalidParams(`${agent.name} has nothing undelivered to resend`);
      announce(sessionId);
      let sent = 0;
      try {
        const row = getRow(sessionId)!;
        // Ended (not paused): started again, carrying on its conversation, with the first as its first message; the
        // rest wait until it is up. A paused one is woken by the first, as any message wakes it.
        if (row.ended_at !== null && row.hibernated_at === null) {
          const started = await lifecycle.wake(row, items[0]!.text, 'to resend what was not delivered', row.harness_session_id);
          if (!started.started) throw invalidParams(`${agent.name} can't be started again: ${started.reason}`);
          sent = 1;
        }
        for (; sent < items.length; sent += 1) await deliveries.answer(sessionId, items[sent]!.text);
      } catch (error) {
        // What wasn't sent stays, to resend once what stopped it is seen to.
        for (const item of items.slice(sent)) keepUndelivered(sessionId, item.what, item.text, item.reason);
        throw error;
      }
      options.log(`resent what was not delivered to ${sessionId}, as the user asked`);
      return get(sessionId)!;
    },

    clearUndelivered(sessionId) {
      requireAgent(sessionId);
      if (dropUndelivered(sessionId).length > 0) announce(sessionId);
      return get(sessionId)!;
    },

    clearUnsent(sessionId, byUser) {
      // Typed at its terminal as much as the user's keys are: a draft of theirs there goes with it.
      hookStates.typed(sessionId, deliveries.clear(sessionId, byUser));
      options.log(draftLine(sessionId, 'cleared'));
      return get(sessionId)!;
    },

    async typeCommand(sessionId, command) {
      requireAgent(sessionId);
      const whyNot = (): string | undefined => {
        const row = getRow(sessionId);
        if (row === undefined || row.ended_at !== null) return 'its session has ended';
        if (deliveries.unsent(sessionId) !== undefined) return 'a message typed at its prompt was never sent';
        // Its startup screens take one key too. Claude's session may never say it is up, and its user may type there.
        if (row.harness === 'codex' && deliveries.whyNotUp(sessionId) !== undefined) return "its session isn't up yet. Try again in a moment";
        if (firstPrompts.get(sessionId)?.shows === true) return 'Claude is showing a menu in its terminal: answer it there first';
        const now = hookStates.promptNow(row);
        if (now === 'typing') return 'something is already typed at its prompt, in its terminal';
        if (now === 'moved-on') return 'it is not at its prompt';
        return permissions.anyPassedOn(sessionId) ? 'it is making an edit it may ask you about. Try again in a moment' : undefined;
      };
      const typed = deliveries.ifFree(sessionId, async (): Promise<CommandTyped> => {
        let reason = whyNot();
        if (reason === undefined && getRow(sessionId)?.harness === 'codex') {
          // Codex's own prompts take one key, with no Enter, and one may be up that no hook told of: `/status` has an `a`.
          const lines = await sessions.screenLines(sessionId);
          reason = lines === null ? 'its session has ended' : codexAsksAnything(lines) ? 'it is asking you something in its terminal' : whyNot();
        }
        if (reason !== undefined) return { typed: false, reason };
        // Nothing is awaited between the last look and here.
        sessions.write(sessionId, getRow(sessionId)?.harness === 'codex' ? pasted(command) : command);
        // The user's to send or clear from here, as if they had typed it.
        hookStates.typed(sessionId, command, getRow(sessionId));
        deliveries.typed(sessionId, command);
        return { typed: true };
      });
      return typed ?? { typed: false, reason: 'a message is being typed at its prompt. Try again in a moment' };
    },

    async typeFirstPrompt(sessionId) {
      const agent = requireAgent(sessionId);
      if (agent.untypedPrompt === null) throw invalidParams(`${agent.name} has no first prompt waiting to be typed`);
      // Never typed into Claude's trust screen: its Enter would pick `No, exit`.
      const shown = await probeFirstPrompt(sessionId);
      if (shown?.screen.kind === 'trust') throw invalidParams(`${agent.name} is on Claude's trust screen: answer it (Trust folder) before its first prompt is typed`);
      // Typed meanwhile, its prompt seen on its screen.
      if (!firstPrompts.has(sessionId)) return get(sessionId)!;
      const shows = agent.harness === 'claude' ? readResumeScreen(shown?.lines ?? []).kind : 'other';
      if (shows === 'resume' || shows === 'menu') throw invalidParams(`${agent.name} is showing a menu of Claude's: answer it in its terminal before its first prompt is typed`);
      // The user says its session is up: it is typed now, as on its first hook.
      options.log(`typing ${sessionId}'s first prompt as the user asked: its session never said it was up`);
      settleFirstPrompt(sessionId, true);
      return get(sessionId)!;
    },

    async trustFolder(sessionId) {
      const agent = requireAgent(sessionId);
      const entry = firstPrompts.get(sessionId);
      if (agent.endedAt !== null || entry?.trust !== true) throw invalidParams(`${agent.name} is not asking whether to trust its folder`);
      if (trusting.has(sessionId)) throw invalidParams(`${agent.name}'s folder is being trusted`);
      trusting.add(sessionId);
      try {
        const refused = await answerTrustScreen({
          screen: () => sessions.screenLines(sessionId),
          write: (data) => sessions.write(sessionId, data),
          wait: (ms) => new Promise<void>((resolve) => void clock.setTimer(resolve, ms)),
        });
        if (refused === 'not-trust') throw invalidParams(`${agent.name} no longer shows Claude's trust screen`);
        if (refused === 'pointer') {
          throw invalidParams(`${agent.name}'s trust screen did not move to "Yes, I trust this folder": answer it in its terminal`);
        }
        options.log(`trusted ${sessionId}'s folder as the user asked`);
      } finally {
        trusting.delete(sessionId);
      }
      return get(sessionId)!;
    },

    interrupt(sessionId, why) {
      const agent = requireAgent(sessionId);
      if (agent.endedAt !== null) throw invalidParams(`${agent.name} has ended`);
      if (!isMidTurn(agent)) throw invalidParams(`${agent.name} has no turn under way to interrupt`);
      options.log(`interrupting agent ${sessionId} for ${why}`);
      sessions.write(sessionId, INTERRUPT_KEY);
      endInterruptedTurn(sessionId);
      return get(sessionId)!;
    },

    async continueOnCredits(sessionId, why) {
      const agent = requireAgent(sessionId);
      if (agent.harness !== 'claude') throw invalidParams(`${agent.name} runs ${agent.harness}, which has no usage credits to continue on`);
      options.log(`continuing agent ${sessionId} on credits for ${why}`);
      await deliveries.continueOnCredits(sessionId, () => sessions.screenLines(sessionId));
      return get(sessionId)!;
    },

    stop: lifecycle.stop,

    pause(sessionId, by, why, fold, wanted = () => true) {
      requireAgent(sessionId);
      // Just after its turn ends, an agent shows none of the commands its hooks named until the process table is read
      // again, and a pause would end them with its session: one with any is read first. So is a Codex agent, whose hooks
      // name none. Any other waits only for the read its turn's end started, if still under way, else is paused at once,
      // so a message sent in the same moment is held for its wake, not typed.
      const read = mayHaveCommands(sessionId) ? backgroundCommands.refresh() : backgroundCommands.underWay();
      if (read === undefined) return pauseNow(sessionId, by, why, fold, wanted);
      // A read may fail for a moment: one that would have the pause refused is made once more.
      return read
        .then((looked) => looked || (mayHaveCommands(sessionId) ? backgroundCommands.refresh() : false))
        .then((looked) => pauseNow(sessionId, by, why, fold, wanted, looked));
    },

    rest(sessionId, line) {
      const agent = requireAgent(sessionId);
      const text = promptLine(line);
      if (text === '') throw invalidParams("say what you wait for, in a line: \"waiting for the review of PR #12\"");
      if (text.length > MAX_REST_LENGTH) throw invalidParams(`Not resting: your line is ${text.length} characters, and a resting tile shows ${MAX_REST_LENGTH}. Shorten it.`);
      const refusal = restRefusal(agent);
      if (refusal !== undefined) throw invalidParams(`Not resting: ${refusal}.`, refusal);
      const pauses = options.agentsRest?.() ?? true;
      restingAfterTurn.delete(sessionId);
      const rested = host.setStatus(sessionId, { summary: pauses ? `${RESTING_PREFIX}${text}` : text });
      if (pauses) {
        restingAfterTurn.set(sessionId, text);
        // Asked at its prompt, not in a turn: no turn of its is there to end, so it pauses now.
        if (!MID_TURN.has(rested.state)) restAfterTurn(sessionId);
      }
      return { agent: rested, pauses };
    },

    restedWith: (sessionId) => restedWith.get(sessionId),

    restRefusal: (sessionId) => restRefusal(requireAgent(sessionId)),

    pausing: (sessionId) => lifecycle.pausing(sessionId),

    async resume(sessionId, why, force, fresh, quiet) {
      refuseWhileFresh(sessionId, requireAgent(sessionId).name);
      return resumeNow(sessionId, why, force, fresh, quiet);
    },

    async wakeFresh(sessionId, why, prompt, live = false) {
      const agent = requireAgent(sessionId);
      // One another wake has just launched is starting, not yet back at its prompt.
      if (agent.endedAt === null && !live && agent.state === 'starting') throw invalidParams(`${agent.name} is being started`, 'it is being started');
      if (agent.endedAt === null && !live && agent.state !== 'scheduled') throw invalidParams(`${agent.name} is still running`, 'it is still running');
      refuseWhileFresh(sessionId, agent.name);
      if (lifecycle.isWaking(sessionId)) throw invalidParams(`${agent.name} is being started`, 'it is being started');
      // Refused before anything is stopped, as a restart with new launch settings is: a stop the new start then refused
      // would only end it. What resume refuses of an ended one (its shell) stops nothing, so it is left to resume.
      const wasLive = agent.endedAt === null;
      const refusal = startOverRefusal(agent, 'a fresh start') ?? lifecycle.launchRefusal(sessionId);
      if (refusal !== undefined) throw invalidParams(`${agent.name} can't be started fresh: ${refusal}`, refusal);
      // Ended between its stop and its new start: what watches it ending (its clock's run) hears it is being woken.
      wakingFresh.add(sessionId);
      announce(sessionId);
      try {
        if (wasLive) await lifecycle.stop(sessionId, `a fresh start, for ${why}`);
        // An orchestrator keeps its crew, its clocks and its edges: its new conversation is pointed at its handover.
        const handover = host.hasCrew(sessionId) ? guessedDocOf(agent.worktree) : null;
        const row = requireRow(sessionId);
        const first = prompt ?? storedPrompt(row, options.startedOn?.(sessionId, row.description));
        const withHandover = handover === null ? first : [first, `Your handover from your last conversation: ${handover}`].filter(Boolean).join('\n\n');
        return await resumeNow(sessionId, why, false, { prompt: withHandover });
      } finally {
        wakingFresh.delete(sessionId);
        // Started or not, it no longer shows starting on the strength of the ask.
        if (getRow(sessionId) !== undefined) announce(sessionId);
      }
    },

    async restartWith(sessionId, launchSettings, why, force, fresh, { midTurn = false, keepEnv = [] as string[] } = {}) {
      const row = requireRow(sessionId);
      const agent = requireAgent(sessionId);
      refuseWhileFresh(sessionId, agent.name);
      // Refused before anything is stored or stopped: a stop the restart then refused would only end it.
      const live = agent.endedAt === null;
      const working = live && isWorking(agent);
      const refusal =
        startOverRefusal(agent, 'a restart') ??
        (working && !midTurn ? 'it is mid-turn: restart it once its turn ends' : live ? lifecycle.launchRefusal(sessionId) : undefined);
      if (refusal !== undefined) throw invalidParams(`${agent.name} can't be restarted with new launch settings: ${refusal}`, refusal);
      const given = launchSettingsParam(launchSettings, row.harness) ?? {};
      // Each part given replaces that part; one left out is kept. `keepEnv` names kept env vars to keep under new ones.
      // Read only when something of it stays: new settings for both parts, or none, need none of the keychain.
      const replacesBoth =
        launchSettings !== null && typeof launchSettings === 'object' && 'env' in launchSettings && 'settings' in launchSettings && keepEnv.length === 0;
      let kept: LaunchSettings;
      try {
        kept = replacesBoth ? {} : (options.launchSettings.get(sessionId) ?? {});
      } catch (error) {
        throw invalidParams(`${agent.name} can't be restarted with new launch settings: ${(error as Error).message}`, (error as Error).message);
      }
      const next = { ...kept, ...given };
      if (launchSettings !== null && typeof launchSettings === 'object') {
        if ('env' in launchSettings && given.env === undefined) delete next.env;
        if ('settings' in launchSettings && given.settings === undefined) delete next.settings;
      }
      const carried = Object.fromEntries(Object.entries(kept.env ?? {}).filter(([name]) => keepEnv.includes(name) && given.env?.[name] === undefined));
      if (Object.keys(carried).length > 0) next.env = { ...carried, ...given.env };
      if (tooLong(next)) throw invalidParams(`launch settings must be at most ${MAX_LAUNCH_SETTINGS_BYTES} bytes of JSON, with the ones it keeps`);
      await options.launchSettings.put(sessionId, next);
      // Only the names: the values may be secrets.
      const keys = launchSettingKeys(next);
      options.log(`${sessionId} launch settings now ${keys === null ? 'none' : JSON.stringify(keys)}, for ${why}`);
      if (live) {
        // Stopped mid-turn, as a daemon restart cuts a turn off: marked so as it exits, and its resume tells it to carry on.
        if (working) cuttingOff.set(sessionId, agent.state === 'needs-permission' ? 1 : 0);
        try {
          await lifecycle.stop(sessionId, `its restart with new launch settings, for ${why}`);
        } finally {
          cuttingOff.delete(sessionId);
        }
      }
      return lifecycle.resume(sessionId, why, force, fresh);
    },

    async carryOn(sessionId) {
      const agent = requireAgent(sessionId);
      if (agent.endedAt !== null) throw invalidParams(`${agent.name} has ended: resume it first`, 'it has ended');
      if (agent.cutOffMidTurn !== true) throw invalidParams(`${agent.name} was not cut off mid-turn`, 'it was not cut off mid-turn');
      // One the start brought back may still be loading its conversation: told once it is up, never typed blind.
      if (!(await deliveries.untilUp(sessionId))) throw invalidParams(`${agent.name} can't be told to carry on: it didn't come up`, "it didn't come up");
      const told = await deliveries.tell(sessionId, CONTINUE_LINE, 'The line to carry on');
      if (!told.started) throw invalidParams(`${agent.name} can't be told to carry on: ${told.reason}`, told.reason);
      return get(sessionId)!;
    },

    broughtBack(sessionId) {
      if (getRow(sessionId)?.ended_at !== null) return;
      backAfterRestart.add(sessionId);
      announce(sessionId);
    },

    comingBack(sessionIds) {
      for (const sessionId of sessionIds) {
        comingBackAfterRestart.add(sessionId);
        announce(sessionId);
      }
    },

    restartPassDone() {
      const marked = [...comingBackAfterRestart];
      comingBackAfterRestart.clear();
      for (const sessionId of marked) announce(sessionId);
    },

    async decidePermission(sessionId, requestId, decision) {
      const agent = requireAgent(sessionId);
      const prompt = permissions.prompts(sessionId).find((each) => each.id === requestId);
      if (prompt?.questions != null) throw invalidParams(`${agent.name} asked questions: answer them (agent.answerQuestion, then agent.sendAnswers)`);
      if (decision.behavior === 'allow' && decision.scope === 'session' && prompt?.heldUntil != null && prompt.sessionGrant === null) {
        throw invalidParams('the harness suggested nothing to allow for the session with that prompt');
      }
      const gone = () => new RpcMethodError(AGENT_ERROR.permissionGone, `${agent.name} is no longer waiting on that permission here`);
      const edit = decision.behavior === 'allow' && decision.scope === 'session' ? permissions.editAsked(sessionId, requestId) : undefined;
      if (edit !== undefined) {
        // Codex's hook reply can't say "for the session": it is let ask in its terminal, and that choice picked there.
        const picked = await deliveries.answerOnScreen(
          sessionId,
          () => permissions.release(sessionId, requestId),
          async () => codexSessionKey((await sessions.screenLines(sessionId)) ?? [], edit.files),
          () => permissions.editAsked(sessionId, requestId) !== undefined,
        );
        if (picked === 'gone') {
          if (!permissions.subagentAtWork(sessionId)) throw gone();
          // One started meanwhile, whose own prompt could look the same.
          announce(sessionId);
          throw invalidParams(`${agent.name} has a subagent at work, so nothing was picked for you: answer it in the terminal`);
        }
        if (picked === 'taken') {
          announce(sessionId);
          throw invalidParams(`you typed in ${agent.name}'s terminal just now, so nothing was picked for you: answer it there`);
        }
        if (picked === 'unseen') {
          options.log(`agent ${sessionId}: Codex's prompt for its edit wasn't seen on its screen, so nothing was typed at it`);
          announce(sessionId);
          throw invalidParams(`${agent.name}'s terminal did not show that choice in time: answer it there`);
        }
        permissions.granted(sessionId, requestId);
      } else if (!permissions.decide(sessionId, requestId, decision)) throw gone();
      // The harness has its answer and carries on (its next hook says how), unless more prompts are pending.
      const counts = hookStates.promptsUp(sessionId);
      const row = getRow(sessionId)!;
      hookStates.permissionDecided(sessionId);
      save(row, stateWithPrompts(row.state, { ...counts, settled: true }), subagents.of(sessionId), true);
    },

    releasePermission(sessionId, requestId) {
      const agent = requireAgent(sessionId);
      if (!permissions.release(sessionId, requestId)) {
        throw new RpcMethodError(AGENT_ERROR.permissionGone, `${agent.name} is no longer waiting on that permission here`);
      }
      // Its prompt stays, now asking in the terminal.
      announce(sessionId);
    },

    answerQuestion(sessionId, requestId, index, answer) {
      const agent = requireAgent(sessionId);
      const question = openQuestions(agent, requestId)[index];
      if (question === undefined) throw invalidParams(`${agent.name}'s dialog has no question ${index}`);
      const problem = answer === null ? undefined : answerProblem(question, answer);
      if (problem !== undefined) throw invalidParams(problem);
      if (!permissions.answerQuestion(sessionId, requestId, index, answer)) throw questionsGone(agent);
      announce(sessionId);
    },

    sendAnswers(sessionId, requestId) {
      const agent = requireAgent(sessionId);
      openQuestions(agent, requestId);
      const prompt = permissions.prompts(sessionId).find((each) => each.id === requestId);
      if (prompt?.dialog?.answers.some((each) => each === null)) throw invalidParams(`answer each of ${agent.name}'s questions before sending`);
      if (!permissions.sendAnswers(sessionId, requestId)) throw questionsGone(agent);
      // Still waiting on its dialog until the call runs (its PostToolUse settles the prompt).
      announce(sessionId);
    },

    typedTask: (sessionId) => typedTask(requireRow(sessionId)),

    async link(sessionId, issueId) {
      const agent = requireAgent(sessionId);
      const zoneOf = () => {
        const zone = repoZone(getRow(sessionId)!);
        if (zone === undefined) throw invalidParams(`no zone on the board is bound to ${agent.repoRoot}, to take issues from`);
        return zone.id;
      };
      const issue = issueId === null ? null : (await options.trackers.issue(zoneOf(), issueId)).issue;
      const row = requireRow(sessionId);
      const same = issue !== null && issue.provider === row.issue_provider && issue.id === row.issue_id;
      // Only words known to be its issue's are replaced: any others may be a task typed for it.
      const description = issue !== null && row.issue_words === 1 ? issueWords(issue).slice(0, MAX_DESCRIPTION_LENGTH) : row.description;
      // With no issue, one that starts as a command may still be an old issue's words, as `storedPrompt` takes it: never said to be typed.
      const unsure = row.issue_words === null && row.description !== '' && (row.issue_provider !== null || startsAsCommand(row.description));
      const words = unsure ? (same ? null : KEPT_WORDS) : (row.issue_words ?? 0);
      updateIssue.run(...issueColumns(issue), words, description, sessionId);
      return announced(sessionId);
    },

    move(sessionId, move) {
      const agent = requireAgent(sessionId);
      if (move.zoneId !== null && selectZone.get(move.zoneId) === undefined) throw invalidParams(`no zone ${move.zoneId}`);
      sameBoard(`agent ${sessionId}`, agent.boardId, move.zoneId);
      saveMove(db, updatePlace, sessionId, agent.position, move);
      return announced(sessionId);
    },

    placeOnHuddle(sessionId, place) {
      const agent = requireAgent(sessionId);
      if (agent.huddle === null && !agent.huddleChat) throw invalidParams(`agent ${sessionId} is not in a huddle`);
      updateHuddlePlace.run(place.x, place.y, sessionId);
      return announced(sessionId);
    },

    markSeen(sessionId, opened = false) {
      const row = requireRow(sessionId);
      // Looking answers no stall either: the stuck watch's flag goes once the agent moves, or is cleared or dismissed.
      const stuck = stuckFlags.get(sessionId);
      const stays = flagStays(sessionId) || (stuck !== undefined && flags.get(sessionId)?.id === stuck.id);
      // Opened, what it said is done is read. A touch or a focus is not: the alert shows in the inbox, not in its session.
      const unalerted = opened && alerts.delete(sessionId);
      const unflagged = stays ? false : flags.delete(sessionId);
      // What still waits on the user under the flag read away stands again.
      if (unflagged) resurface(sessionId);
      // Seen is the user having looked, whatever Needs you lists: a finished turn too, so listing those later shows it read.
      const seeing = row.seen === 0 && waitsForYou({ ...toAgent(row), ledBy: null }, 'turns');
      if (seeing) updateSeen.run(1, sessionId);
      if (seeing || unflagged || unalerted) announce(sessionId);
      return get(sessionId)!;
    },

    alert(sessionId, line, link) {
      requireRow(sessionId);
      const text = promptLine(line);
      if (text === '') throw invalidParams('say what is done: the line must not be blank');
      if (text.length > MAX_ALERT_LENGTH) throw invalidParams(`the line is ${text.length} characters; at most ${MAX_ALERT_LENGTH}`);
      if (link !== null && !isAlertLink(link)) throw invalidParams(`the link must be an https URL: ${link}`);
      const now = clock.now();
      const last = lastBanners.get(sessionId);
      const banner = last === undefined || now - last >= ALERT_INTERVAL_MS;
      if (banner) lastBanners.set(sessionId, now);
      // It stands in place of the alert before it in its Done row, counting every one still unread, banner or none.
      const before = alerts.get(sessionId);
      const folded = before === undefined ? 0 : before.folded + 1;
      alerts.set(sessionId, { id: ++lastAlertId, line: text, link, at: new Date(now).toISOString(), banner, folded });
      return announced(sessionId);
    },

    flag(sessionId, reason, via, { forUser, run } = {}) {
      const row = requireRow(sessionId);
      if (row.ended_at !== null) throw invalidParams(`${row.name} has ended`);
      const text = promptLine(reason);
      if (text === '') throw invalidParams('say why you need a look: the reason must not be blank');
      if (text.length > MAX_FLAG_LENGTH) throw invalidParams(`the reason is ${text.length} characters; at most ${MAX_FLAG_LENGTH}`);
      const command = run === undefined ? undefined : flagCommand(run);
      // Its new flag stands in place of its last, which a folding may still carry: none puts that one back.
      const earlier = underFoldings(sessionId);
      if (earlier !== undefined) unfold(sessionId, earlier.id, undefined);
      flags.set(sessionId, {
        id: ++lastFlagId,
        reason: text,
        at: new Date().toISOString(),
        via,
        ...(forUser === true ? { forUser } : {}),
        ...(command === undefined ? {} : { run: command }),
      });
      return announced(sessionId);
    },

    stall(sessionId) {
      const folding = stuckFlags.get(sessionId);
      return folding && { id: folding.id, kind: folding.kind, at: folding.at };
    },

    flagForUser: (sessionId) => flags.get(sessionId)?.forUser === true,

    clearFlag(sessionId) {
      requireRow(sessionId);
      const shown = flags.get(sessionId);
      if (shown === undefined) return get(sessionId)!;
      // A stuck flag is told once: cleared, it goes, and the same stall is not flagged again.
      if (shown.id === stuckFlags.get(sessionId)?.id) {
        lowerStuck(sessionId);
        options.onFlagCleared?.(sessionId);
        return get(sessionId)!;
      }
      // A folding stays while its condition holds: what goes is the flag it stands in place of, if any. Otherwise the
      // flag goes, and the foldings it stood in place of stand again.
      if (foldingsOf(sessionId).some((folding) => folding.id === shown.id)) {
        const own = underFoldings(sessionId);
        if (own === undefined) return get(sessionId)!;
        unfold(sessionId, own.id, undefined);
      } else flags.delete(sessionId);
      resurface(sessionId);
      const cleared = announced(sessionId);
      options.onFlagCleared?.(sessionId);
      return cleared;
    },

    dismissFlag(sessionId, flagId) {
      const row = requireRow(sessionId);
      const shown = get(sessionId)!.flag;
      // A flag gone or replaced since the user saw it is not the one they dismissed.
      if (shown === null || shown.id !== flagId) return get(sessionId)!;
      if (flagStays(sessionId)) throw invalidParams(`${row.name}'s flag goes once answered: ${shown.reason}`);
      // What stays is ruled out above, so the flag shown is the agent's own, and it goes.
      const dismissed = host.clearFlag(sessionId);
      options.log(`${row.name} (${sessionId}): its flag "${shown.reason}" was dismissed by you; the agent is not told`);
      return dismissed;
    },

    async setEffort(sessionId, effort) {
      const row = requireRow(sessionId);
      const notTaken = effort === null ? undefined : effortRefusal(options.harnessModels(), row.harness, row.model, effort);
      if (notTaken !== undefined) throw invalidParams(notTaken);
      // Already its harness's own: nothing changes, and nothing waits for a restart that a level set before didn't.
      if (effort === null && row.effort === null) return { agent: requireAgent(sessionId), applies: effortAtRestart.has(sessionId) ? 'restart' : 'now' };
      updateEffort.run(effort, sessionId);
      effortAfterTurn.delete(sessionId);
      if (row.ended_at !== null) return { agent: announced(sessionId), applies: 'restart' };
      // Neither harness has a command for its own default: its next start, passing none, gives it.
      if (row.harness === 'codex' || effort === null) {
        effortAtRestart.add(sessionId);
        options.log(`${sessionId} takes reasoning effort ${effort ?? "of its harness's own"} when it is next started`);
        return { agent: announced(sessionId), applies: 'restart' };
      }
      // Typed live, it is what the session runs at from then on: nothing waits for a restart any more.
      effortAtRestart.delete(sessionId);
      effortAfterTurn.set(sessionId, effort);
      const typed = await typeEffort(sessionId).catch((error: Error) => {
        options.log(`could not type /effort at ${sessionId}: ${error.message}`);
        return false;
      });
      return { agent: announced(sessionId), applies: typed ? 'now' : 'after-turn' };
    },

    applyEffort(sessionId) {
      if (!effortAfterTurn.has(sessionId)) return;
      void typeEffort(sessionId).then(
        (typed) => typed && announce(sessionId),
        (error: Error) => options.log(`could not type /effort at ${sessionId}: ${error.message}`),
      );
    },

    setPinnedExpanded(sessionId, pinned) {
      const before = requireAgent(sessionId);
      if (pinned && isClosed(before)) throw invalidParams(`${before.name} is closed: it has nothing left to show expanded`);
      updatePinnedExpanded.run(pinned ? 1 : 0, sessionId);
      return announced(sessionId);
    },

    setMuted(sessionId, muted) {
      requireAgent(sessionId);
      updateMuted.run(muted ? 1 : 0, sessionId);
      return announced(sessionId);
    },

    setName(sessionId, name, by = 'you') {
      const before = requireAgent(sessionId);
      if (before.name === name) return get(sessionId)!;
      updateName.run(name, tileChange(by, before.name, clock.now()), sessionId);
      const agent = announced(sessionId);
      // Its crew read "With" its name.
      announceCrew(sessionId);
      return agent;
    },

    setRole(sessionId, role) {
      const before = requireAgent(sessionId);
      const parsed = role === null ? { role: null, name: null } : parseRole(role);
      if ('error' in parsed) throw invalidParams(parsed.error);
      updateRole.run(parsed.role, parsed.name, sessionId);
      // An orchestrator is a huddle set to the board: a chat given the role puts its starts there, and one that loses it
      // goes back to Settings' default. A chat that keeps or never had the role keeps its own setting.
      const was = isOrchestratorRole(before.roleName);
      const is = isOrchestratorRole(parsed.name);
      if (was !== is) updateNewAgentsOn.run(is ? 'board' : (options.newAgentsOn?.() ?? 'huddle'), sessionId);
      return announced(sessionId);
    },

    roleTemplate(sessionId, role, crewReview) {
      const parsed = parseRole(role);
      if ('error' in parsed) throw invalidParams(parsed.error);
      return spawns.roleTemplate(requireRow(sessionId), parsed, crewReview);
    },

    setStatus(sessionId, { summary = null, progress = null, done = false, character, category, purpose, purposeBy }, setBy = null) {
      requireAgent(sessionId);
      if (summary === null && character === undefined && category === undefined && purpose === undefined) {
        throw invalidParams('give a status summary, a character pose, a category, a description, or more');
      }
      const about = purpose === undefined ? undefined : checkedPurpose(purpose);
      const text = summary === null ? null : promptLine(summary);
      if (text === '') throw invalidParams('the status summary must not be blank');
      if (text !== null && text.length > MAX_STATUS_LENGTH) {
        const now = get(sessionId)!.status;
        // An orchestrator setting a crew member's line hears of that agent's tile, not its own.
        const [line, tile] = setBy === null ? ['your line', 'Your tile'] : ['the line', 'Its tile'];
        const still = now === null ? `${tile} has no line yet.` : `${tile} still says: "${statusLine(now)}"`;
        throw invalidParams(`Not set: ${line} is ${text.length} characters, and a tile shows ${MAX_STATUS_LENGTH}. Shorten it and set it again. ${still}`);
      }
      if (progress !== null && !isStatusProgress(progress)) {
        throw invalidParams('progress must be a whole number from 0 to 100');
      }
      if (progress !== null && text === null) throw invalidParams('progress goes with a status summary');
      const at = new Date().toISOString();
      if (text !== null) updateStatus.run(text, progress, at, setBy, sessionId);
      // By the clock its lapse is timed and read by.
      if (character !== undefined) setCharacter(sessionId, character, new Date(clock.now()).toISOString(), setBy);
      if (done) finishWork(sessionId, at, setBy, category);
      else if (category !== undefined) setWorkCategory(sessionId, category, at, setBy);
      if (about !== undefined) writePurpose(sessionId, about, purposeBy === undefined ? setBy : purposeBy);
      return announced(sessionId);
    },

    setPurpose(sessionId, purpose, by) {
      requireAgent(sessionId);
      writePurpose(sessionId, checkedPurpose(purpose), by);
      return announced(sessionId);
    },

    waitsAtPrompt: (sessionId) => hookStates.waitsAtPrompt(sessionId),

    async lookForCommands(sessionIds) {
      if (!sessionIds.some(mayHaveCommands)) return;
      // A read may fail for a moment: it is made once more, as for a pause.
      if (!(await backgroundCommands.refresh())) await backgroundCommands.refresh();
    },

    commandsUnknown: (sessionId) =>
      mayHaveCommands(sessionId) && backgroundCommands.isUnlooked(sessionId) && (backgroundCommands.hasProcessList() ? 'unread' : 'no-list'),

    markFinished(sessionId) {
      finishWork(sessionId, new Date().toISOString(), null);
      return announced(sessionId);
    },

    handCrew(from, to) {
      const crew = (selectHandedCrew.all(from, from) as { session_id: string }[]).map((row) => row.session_id).filter((id) => id !== to);
      for (const id of crew) updateLead.run(to, id);
      deleteRemovedLead.run(from);
      return crew;
    },

    removedOrchestrator: removedLead,


    onHook(sessionId, payload, signal) {
      const row = getRow(sessionId);
      // A hook still in flight when the process exited must not revive the ended agent's state.
      if (row === undefined || row.ended_at !== null) return undefined;
      // The `/effort` the board typed, should Claude report it as a prompt: it starts no turn.
      if (isEffortEcho(sessionId, payload)) {
        options.log(`${sessionId} reported the ${String(payload.prompt)} typed at its prompt as a prompt: no turn starts on it`);
        return undefined;
      }
      // Hooks follow the agent's tool calls, so look for config it may have just written, in case a watch missed it.
      lifecycle.checkGuard(sessionId);
      if (payload.hook_event_name === 'SessionStart') lifecycle.started(sessionId);
      // Codex names its conversation itself: `codex resume` needs that name.
      const conversation = payload.session_id;
      if (payload.hook_event_name === 'SessionStart' && typeof conversation === 'string' && conversation !== row.harness_session_id) {
        updateHarnessSession.run(conversation, sessionId);
        // Codex keeps its grants for a conversation: another, begun in the same process (`/new`), has none.
        permissions.forgetGranted(sessionId);
      }
      // A subagent's hooks (with its `agent_id`) may name its own transcript: Codex's SubagentStart does.
      const transcript = payload.transcript_path;
      if (payload.agent_id === undefined && typeof transcript === 'string' && transcript !== row.transcript_path) {
        updateTranscript.run(transcript, sessionId);
      }
      // The agent may have just run `git branch -m` or checked out another branch.
      if (payload.agent_id === undefined && BRANCH_HOOKS.has(payload.hook_event_name as string)) void refreshBranch(sessionId);
      if (payload.agent_id === undefined && TURN_BOUNDARIES.has(payload.hook_event_name)) options.onTurnBoundary?.(sessionId);
      // Its own turn started or ran, so what was typed at its prompt has been taken; never a stale hook of a turn interrupted.
      if (payload.agent_id === undefined && TURN_HOOKS.has(payload.hook_event_name) && !hookStates.isStale(sessionId, payload)) {
        updateHadTurn.run(sessionId);
        if (payload.hook_event_name === 'UserPromptSubmit') {
          deliveries.promptSubmitted(sessionId, payload.prompt);
          // A prompt taken: a rest asked before it was for a turn that has ended, and one woken by it rests no more.
          restingAfterTurn.delete(sessionId);
          if (restedWith.delete(sessionId)) stopResting(sessionId);
        }
        deliveries.turnSeen(sessionId, TURN_ENDS.has(payload.hook_event_name));
      }
      // Its own turn ended: what was queued in it is due to start a turn of its own.
      if (payload.agent_id === undefined && TURN_ENDS.has(payload.hook_event_name) && !hookStates.isStale(sessionId, payload)) {
        const limited = payload.hook_event_name === 'StopFailure' && payload.error === 'rate_limit';
        deliveries.turnEnded(sessionId, payload.hook_event_name !== 'Interrupt' && !limited, limited ? 'rate-limited' : 'interrupted');
        if (payload.hook_event_name !== 'Stop') {
          restingAfterTurn.delete(sessionId);
          options.onTurnCut?.(sessionId, payload.hook_event_name === 'Interrupt' ? 'its turn was interrupted' : limited ? 'its turn was rate-limited' : 'its turn failed');
        }
      }
      // A new prompt is new work: it is no longer finished.
      if (payload.agent_id === undefined && payload.hook_event_name === 'UserPromptSubmit' && (row.work_finished_at !== null || row.work_category === 'done')) {
        updateFinished.run(null, sessionId);
        clearDoneCategory.run(sessionId);
        announce(sessionId);
      }
      // Its own turn ended, so no call of it still waits on the user: one its harness gave up on (timed out) goes too.
      if (payload.agent_id === undefined && payload.hook_event_name === 'Stop') options.asks?.drop(sessionId);
      // What its hooks alone say of its pose (`poseAfterMove` has the rest): its session's end takes any off, and a prompt
      // taken a resting one, in a turn under way too. Its idle prompt says its turn is over where no `Stop` did (lost, or
      // a turn interrupted in its terminal): it moves to `waiting`, as a question in a turn does, so only the hook tells
      // them apart. Before its state is saved, so the tile drawn for it is without the pose.
      if (payload.agent_id === undefined && !hookStates.isStale(sessionId, payload)) {
        if (payload.hook_event_name === 'SessionEnd') takeOffPose(sessionId, clearCharacter);
        if (payload.hook_event_name === 'UserPromptSubmit') takeOffPose(sessionId, clearRestingCharacter);
        if (payload.hook_event_name === 'Notification' && payload.notification_type === 'idle_prompt') takeOffPose(sessionId, clearWorkingCharacter);
      }
      // Before its state is saved, so the turn's end already shows what it left running.
      const stale = hookStates.isStale(sessionId, payload);
      backgroundCommands.onHook(sessionId, payload, stale);
      if (row.harness === 'claude') workflows.onHook(sessionId, payload);
      stuckWatch.onHook(sessionId, payload, stale);
      permissions.noteSubagent(sessionId, payload);
      const reply = hookStates.onHook(row, payload, signal);
      // Once the subagent a hook starts is on the list.
      if (row.harness === 'claude') subagentRecords.onHook(sessionId, payload);
      if (payload.hook_event_name === 'Notification' && payload.notification_type === 'idle_prompt') void endDismissedAsk(sessionId);
      // Its session is up, its state saved as at its prompt: its first prompt is typed there now. Only on its start:
      // another hook, or a `SessionStart` after a compaction (which can come mid-turn), is of a turn the user began by
      // hand, which the prompt would be pasted into, left unsent.
      const started = row.harness === 'claude' && payload.hook_event_name === 'SessionStart' && payload.source !== 'compact';
      // With no first prompt to paste into a turn begun by hand, any hook of its own says its session is up: but its
      // `SessionEnd`, which says it is going.
      const waiting = firstPrompts.get(sessionId);
      // Nor its compaction, or a notice, while its resume menu is up or being answered: only a turn begun there says so then.
      const says = waiting?.resuming === true ? payload.hook_event_name === 'UserPromptSubmit' : payload.hook_event_name !== 'SessionEnd';
      const upWithout = waiting !== undefined && waiting.prompt === undefined && says;
      if (row.harness === 'claude') resumedClaude.onHook(sessionId, payload);
      if (payload.agent_id === undefined && (started || upWithout)) {
        if (started && payload.source === 'resume' && waiting !== undefined) {
          resumedClaude.open(sessionId).catch((error: unknown) => {
            options.log(`reading ${sessionId}'s screen failed: ${(error as Error).message}`);
            // Not left waiting unsaid: read once more as a stalled start's is, then flagged.
            waiting.resuming = false;
            stallSoon(sessionId);
          });
        } else settleFirstPrompt(sessionId, true);
      }
      // Codex fires `SessionStart` only with a prompt: one while its first is due is of a turn the user began by hand,
      // under which its composer stays drawn. Its screen is no longer watched: the task waits on its tile for Send.
      const handTyped = payload.hook_event_name === 'SessionStart' || payload.hook_event_name === 'UserPromptSubmit';
      if (row.harness === 'codex' && payload.agent_id === undefined && handTyped) stopWatchingScreen(sessionId);
      if (payload.agent_id === undefined) codexUsage.onHook(sessionId, payload.hook_event_name);
      return reply;
    },

    onOutput(sessionId) {
      hookStates.outputSeen(sessionId);
      quietTurns.activity(sessionId);
      codexUsage.outputSeen(sessionId);
      if (firstPrompts.get(sessionId)?.watchScreen === true) composerWatch.outputSeen(sessionId);
      probeSoon(sessionId);
      resumedClaude.onOutput(sessionId);
      // Its startup's lines, not its prompt as its first prompt is typed there.
      if (hookStates.isStarting(sessionId) && !hookStates.isUp(sessionId)) startupLines.soon(sessionId);
      deliveries.outputSeen(sessionId);
    },

    onStart(sessionId) {
      announceCrew(sessionId);
    },

    onExit(session) {
      if (lifecycle.shellExited(session.id)) return;
      permissions.ended(session.id);
      hookStates.ended(session.id);
      quietTurns.stopped(session.id);
      codexUsage.forget(session.id);
      settleFirstPrompt(session.id, false);
      backgroundCommands.forget(session.id);
      workflows.forget(session.id);
      subagentRecords.forget(session.id);
      stuckWatch.forget(session.id);
      // A stall ends with its session.
      stuckFlags.delete(session.id);
      // What it printed last, as it ended, is why its start failed.
      if (hookStates.startFailed(session.id)) startupLines.now(session.id);
      deliveries.ended(session.id, session.stoppedByRestart);
      // Its next start takes the effort it was last set to.
      effortAfterTurn.delete(session.id);
      // A rest is for the turn it was asked in: an agent stopped or exited before that turn ended rests no later turn.
      restingAfterTurn.delete(session.id);
      effortAtRestart.delete(session.id);
      backAfterRestart.delete(session.id);
      lifecycle.stopGuard(session.id);
      // What was never delivered to it is flagged on, for Resend.
      if (flags.get(session.id)?.keepsEnded !== true) flags.delete(session.id);
      // Only what outlives its session stands now: its own reason, which it can no longer answer, goes from what was
      // never delivered. What ran above (its first prompt settled, its unsent message gone) resurfaced as if it were
      // live, as its row isn't saved ended yet: this puts that right.
      const own = underFoldings(session.id);
      if (own !== undefined) unfold(session.id, own.id, undefined);
      resurface(session.id, true);
      const row = getRow(session.id);
      if (row === undefined) return;
      // Its crew's flags, turns, questions and changes reach the user now.
      announceCrew(session.id);
      // Always tell clients: the agent has ended even if its state already said so. Stopped by the user is not a failure.
      const state = lifecycle.isStopping(session.id) ? 'done' : stateAfterExit(row.state, session.exitCode);
      save(row, state, subagentsAfterExit(subagents.of(session.id), state, new Date(), { stopped: row.harness === 'claude' }), true);
      lifecycle.exited(session.id, session.stoppedByRestart, row.state);
      const asking = cuttingOff.get(session.id);
      if (asking !== undefined) markCutOff.run(asking, session.id);
    },

    repoZoneId(sessionId) {
      const row = getRow(sessionId);
      return row && repoZone(row)?.id;
    },

    announce,
    records,
    pages,
    reviews,

    waitChanged(sessionId, began) {
      if (began) updateSeen.run(0, sessionId);
      announce(sessionId);
    },

    fallbackShellCount: lifecycle.fallbackShellCount,

    fallbackOwner: lifecycle.fallbackOwner,

    onShellChanged: lifecycle.onShellChanged,

    close: () => {
      deliveries.close();
      codexUsage.close();
      transcripts.close();
      backgroundCommands.close();
      workflows.close();
      subagentRecords.close();
      stuckWatch.stop();
      lifecycle.close();
      permissions.close();
      for (const cancel of characterLapses.values()) cancel();
      characterLapses.clear();
    },
  };
  // An agent that closed as the daemon last stopped (its exit landed as it closed) never settled: its pin goes now.
  for (const row of selectAll.all() as unknown as AgentRow[]) {
    if (row.pinned_expanded === 1 && isClosed(toAgent(row))) updatePinnedExpanded.run(0, row.session_id);
  }
  return host;
}

/** `agent.spawn`'s and `agent.start`'s params, checked. */
function spawnParams(params: unknown): SpawnAgentParams {
  const p = paramsObject(params);
  return {
    zoneId: zoneIdParam(p),
    boardId: optionalStringParam(p, 'boardId'),
    repo: agentRepoParam(p),
    baseBranch: optionalStringParam(p, 'baseBranch'),
    branch: optionalStringParam(p, 'branch'),
    harness: optionalStringParam(p, 'harness') as Harness | undefined,
    model: optionalStringParam(p, 'model'),
    effort: optionalStringParam(p, 'effort') as Effort | undefined,
    role: optionalStringParam(p, 'role'),
    noTemplate: optionalBooleanParam(p, 'noTemplate'),
    checkout: optionalStringParam(p, 'checkout') as 'main' | 'worktree' | undefined,
    issueZoneId: optionalStringParam(p, 'issueZoneId'),
    huddleChat: optionalBooleanParam(p, 'huddleChat'),
    chatKind: optionalStringParam(p, 'chatKind') as HuddleChatKind | undefined,
    huddle: optionalStringParam(p, 'huddle'),
    baseAgent: optionalStringParam(p, 'baseAgent'),
    allowProjectCodexConfig: optionalBooleanParam(p, 'allowProjectCodexConfig'),
    // Checked for its harness as the agent starts.
    launchSettings: p.launchSettings as SpawnAgentParams['launchSettings'],
    prompt: optionalStringParam(p, 'prompt'),
    name: startNameParam(p, 'name'),
    issueId: optionalStringParam(p, 'issueId'),
    purpose: optionalStringParam(p, 'purpose'),
    position: optionalPlaceParam(p),
    cols: dimensionParam(p, 'cols'),
    rows: dimensionParam(p, 'rows'),
  };
}

/** The `agent.*` RPC handlers; `agent.delete` is served by the daemon's closer, with the agent's helpers and reviewers, and `agent.skills` and `agent.skillsAt` are in `agent-skills.ts`, and the counts of their use in `skill-uses.ts`. */
export function agentHandlers<Context>(
  agents: AgentHost,
): RpcHandlers<Pick<DaemonMethods, Exclude<Extract<keyof DaemonMethods, `agent.${string}`>, 'agent.setSchedule' | 'agent.delete' | 'agent.skills' | 'agent.skillsAt' | 'agent.skillUses' | 'agent.skillUsed'>>, Context> {
  return {
    ...recordHandlers<Context>({ records: agents.records, agents }),
    'agent.spawn': (params) => agents.spawn(spawnParams(params), undefined, undefined, { template: null, byUser: true, usersStart: true }),
    'agent.start': (params) => agents.start(spawnParams(params), { template: null, byUser: true, usersStart: true }),
    'agent.starts': () => agents.starts(),
    'agent.retryStart': async (params) => {
      const p = paramsObject(params);
      await agents.retryStart(stringParam(p, 'sessionId'), optionalBooleanParam(p, 'allowProjectCodexConfig') ?? false);
      return null;
    },
    'agent.updateStart': (params) => {
      const p = paramsObject(params);
      const move = p.move === undefined ? undefined : moveParams(paramsObject(p.move));
      agents.updateStart(stringParam(p, 'sessionId'), { name: p.name === undefined ? undefined : requiredNameParam(p, 'name'), move });
      return null;
    },
    'agent.dismissStart': (params) => {
      agents.dismissStart(stringParam(paramsObject(params), 'sessionId'));
      return null;
    },
    'agent.list': () => agents.list(),
    'agent.refreshBranches': async () => {
      await agents.refreshBranches();
      return null;
    },
    'agent.transcript': (params) => {
      const p = paramsObject(params);
      return agents.transcript(stringParam(p, 'sessionId'), optionalCountParam(p, 'since') ?? 0, optionalCountParam(p, 'generation'));
    },
    'agent.subagentTranscript': (params) => {
      const p = paramsObject(params);
      return agents.subagentTranscript(
        stringParam(p, 'sessionId'),
        { toolUseId: stringParam(p, 'toolUseId'), agentId: optionalStringParam(p, 'agentId') },
        optionalCountParam(p, 'since') ?? 0,
        optionalCountParam(p, 'generation'),
      );
    },
    'agent.shellOutput': (params) => {
      const p = paramsObject(params);
      return agents.shellOutput(stringParam(p, 'sessionId'), stringParam(p, 'toolUseId'));
    },
    'agent.workflow': (params) => {
      const p = paramsObject(params);
      return agents.workflow(stringParam(p, 'sessionId'), stringParam(p, 'toolUseId'));
    },
    'agent.answer': async (params) => {
      const p = paramsObject(params);
      const sessionId = stringParam(p, 'sessionId');
      const text = stringParam(p, 'text');
      // The user's own message: never held for their typing, which only another agent's is.
      const answered = await agents.answer(sessionId, text, optionalBooleanParam(p, 'paste'), agents.sendTrail(sessionId, text.length));
      return { queued: !('userTyping' in answered) && answered.queued };
    },
    'agent.interrupt': (params) => agents.interrupt(stringParam(paramsObject(params), 'sessionId'), "the app's agent.interrupt"),
    'agent.continueOnCredits': (params) => agents.continueOnCredits(stringParam(paramsObject(params), 'sessionId'), "the app's agent.continueOnCredits"),
    'agent.sendUnsent': async (params) => (await agents.sendUnsent(stringParam(paramsObject(params), 'sessionId'))).agent,
    'agent.typeFirstPrompt': (params) => agents.typeFirstPrompt(stringParam(paramsObject(params), 'sessionId')),
    'agent.trustFolder': (params) => agents.trustFolder(stringParam(paramsObject(params), 'sessionId')),
    'agent.clearUnsent': (params) => agents.clearUnsent(stringParam(paramsObject(params), 'sessionId')),
    'agent.typeCommand': (params) => {
      const fields = paramsObject(params);
      const command = stringParam(fields, 'command');
      if (!command.startsWith('/') || !isSkillName(command.slice(1))) throw invalidParams('command must be a / and the name of a command');
      return agents.typeCommand(stringParam(fields, 'sessionId'), command);
    },
    'agent.resendUndelivered': (params) => agents.resendUndelivered(stringParam(paramsObject(params), 'sessionId')),
    'agent.clearUndelivered': (params) => agents.clearUndelivered(stringParam(paramsObject(params), 'sessionId')),
    'agent.stop': (params) => agents.stop(stringParam(paramsObject(params), 'sessionId'), "the app's agent.stop"),
    'agent.pause': (params) => agents.pause(stringParam(paramsObject(params), 'sessionId'), null, "the app's agent.pause"),
    'agent.resume': (params) => {
      const p = paramsObject(params);
      const force = optionalBooleanParam(p, 'force') === true;
      if (optionalBooleanParam(p, 'fresh') === true) return agents.wakeFresh(stringParam(p, 'sessionId'), "the app's Wake in a new conversation");
      return agents.resume(stringParam(p, 'sessionId'), "the app's agent.resume", force);
    },
    'agent.restartWith': (params) => {
      const p = paramsObject(params);
      const force = optionalBooleanParam(p, 'force') === true;
      if (p.keepEnv !== undefined && !(Array.isArray(p.keepEnv) && p.keepEnv.every((name) => typeof name === 'string'))) throw invalidParams('keepEnv must be an array of names');
      // The user's own choice, after the dialog says a mid-turn agent is stopped now and carries on after.
      return agents.restartWith(stringParam(p, 'sessionId'), p.launchSettings, "the app's agent.restartWith", force, undefined, { midTurn: true, keepEnv: p.keepEnv as string[] | undefined });
    },
    'agent.carryOn': (params) => agents.carryOn(stringParam(paramsObject(params), 'sessionId')),
    'agent.decidePermission': async (params) => {
      const p = paramsObject(params);
      const behavior = p.behavior;
      if (behavior !== 'allow' && behavior !== 'deny') throw invalidParams('behavior must be allow or deny');
      const message = optionalStringParam(p, 'message');
      if (p.scope !== undefined && p.scope !== 'session') throw invalidParams('scope must be session');
      await agents.decidePermission(stringParam(p, 'sessionId'), stringParam(p, 'requestId'), { behavior, message, ...(p.scope === 'session' ? { scope: 'session' as const } : {}) });
      return null;
    },
    'agent.releasePermission': (params) => {
      const p = paramsObject(params);
      agents.releasePermission(stringParam(p, 'sessionId'), stringParam(p, 'requestId'));
      return null;
    },
    'agent.answerQuestion': (params) => {
      const p = paramsObject(params);
      const index = p.index;
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) throw invalidParams('index must be a whole number, from 0');
      agents.answerQuestion(stringParam(p, 'sessionId'), stringParam(p, 'requestId'), index, promptAnswerParam(p.answer));
      return null;
    },
    'agent.sendAnswers': (params) => {
      const p = paramsObject(params);
      agents.sendAnswers(stringParam(p, 'sessionId'), stringParam(p, 'requestId'));
      return null;
    },
    'agent.typedTask': (params) => agents.typedTask(stringParam(paramsObject(params), 'sessionId')) ?? null,
    'agent.link': (params) => {
      const p = paramsObject(params);
      return agents.link(stringParam(p, 'sessionId'), p.issueId === null ? null : stringParam(p, 'issueId'));
    },
    'agent.move': (params) => {
      const p = paramsObject(params);
      return agents.move(stringParam(p, 'sessionId'), moveParams(p));
    },
    'agent.placeOnHuddle': (params) => {
      const p = paramsObject(params);
      return agents.placeOnHuddle(stringParam(p, 'sessionId'), { x: finiteNumberParam(p, 'x'), y: finiteNumberParam(p, 'y') });
    },
    'agent.setName': (params) => {
      const p = paramsObject(params);
      return agents.setName(stringParam(p, 'sessionId'), requiredNameParam(p, 'name'));
    },
    'agent.setRole': (params) => {
      const p = paramsObject(params);
      return agents.setRole(stringParam(p, 'sessionId'), p.role === null ? null : stringParam(p, 'role'));
    },
    'agent.markSeen': (params) => {
      const object = paramsObject(params);
      return agents.markSeen(stringParam(object, 'sessionId'), optionalBooleanParam(object, 'opened') === true);
    },
    'agent.dismissFlag': (params) => {
      const p = paramsObject(params);
      if (typeof p.flagId !== 'number' || !Number.isInteger(p.flagId)) throw invalidParams('flagId must be an integer');
      return agents.dismissFlag(stringParam(p, 'sessionId'), p.flagId);
    },
    'agent.setEffort': (params) => {
      const p = paramsObject(params);
      return agents.setEffort(stringParam(p, 'sessionId'), p.effort === null ? null : oneOf(p, 'effort', EFFORTS));
    },
    'agent.setMuted': (params) => {
      const p = paramsObject(params);
      if (typeof p.muted !== 'boolean') throw invalidParams('muted must be a boolean');
      return agents.setMuted(stringParam(p, 'sessionId'), p.muted);
    },
    'agent.setPinnedExpanded': (params) => {
      const p = paramsObject(params);
      if (typeof p.pinned !== 'boolean') throw invalidParams('pinned must be a boolean');
      return agents.setPinnedExpanded(stringParam(p, 'sessionId'), p.pinned);
    },
  };
}

/** A spawn's optional `repo`: `{ path }` or `{ scratch: true }`. */
function agentRepoParam(fields: Record<string, unknown>): AgentRepo | undefined {
  if (fields.repo === undefined) return undefined;
  const repo = paramsObject(fields.repo);
  if (repo.scratch === true) return { scratch: true };
  return { path: stringParam(repo, 'path') };
}

/** How often a starting agent's tile is told the last line its terminal shows, at most. */
const STARTUP_LINE_MS = 250;

/**
 * The last line each starting agent's terminal showed, for its tile (`AgentStartup.output`): read from its screen a
 * moment after output comes, at most every `STARTUP_LINE_MS`, and told to clients when it changes.
 */
function createStartupLines(
  sessions: Pick<SessionHost, 'screenLine'>,
  isStarting: (sessionId: string) => boolean,
  changed: (sessionId: string) => void,
) {
  const lines = new Map<string, string>();
  const due = new Set<string>();
  const read = (sessionId: string) =>
    void sessions
      .screenLine(sessionId)
      .then((line) => {
        if (line === null || line === lines.get(sessionId)) return;
        lines.set(sessionId, line);
        changed(sessionId);
      })
      .catch(() => {});
  return {
    get: (sessionId: string): string | null => lines.get(sessionId) ?? null,
    /** Forgets the agent's line: it is relaunched, or deleted. */
    forget: (sessionId: string) => void lines.delete(sessionId),
    /** Reads the line soon, once for all the output that comes meanwhile. */
    soon(sessionId: string) {
      if (due.has(sessionId)) return;
      due.add(sessionId);
      setTimeout(() => {
        due.delete(sessionId);
        // One that ended meanwhile had its line read as it ended.
        if (isStarting(sessionId)) read(sessionId);
      }, STARTUP_LINE_MS).unref();
    },
    /** Reads the line now: the session is ending. */
    now: read,
  };
}

/** An answer to one of Claude's questions, as the app sends it: an option, several, the user's own words, or null to clear it. */
function promptAnswerParam(answer: unknown): PromptAnswer | null {
  if (answer === null) return null;
  const shape = 'answer must be null, { option }, { options } or { text }';
  if (typeof answer !== 'object' || Array.isArray(answer)) throw invalidParams(shape);
  const keys = Object.keys(answer);
  const value = answer as Record<string, unknown>;
  if (keys.length !== 1) throw invalidParams(shape);
  if (typeof value.option === 'number') return { option: value.option };
  if (Array.isArray(value.options) && value.options.every((each) => typeof each === 'number')) return { options: value.options as number[] };
  if (typeof value.text === 'string') return { text: value.text };
  throw invalidParams(shape);
}

/** A description as set: one line, at most `MAX_PURPOSE_LENGTH`; refused with `invalidParams` when longer. */
function checkedPurpose(purpose: string): string {
  const about = plainLine(purpose);
  if (about.length > MAX_PURPOSE_LENGTH) throw invalidParams(`the description is ${about.length} characters; at most ${MAX_PURPOSE_LENGTH}`);
  return about;
}

/** A change to keep (`TileChange`), as its column holds it. */
function tileChange(by: string | null, from: string | null, now: number): string {
  const change: TileChange = { by, at: new Date(now).toISOString(), from };
  return JSON.stringify(change);
}

/** A kept change as its column holds it, read back; null for none, or for one that can't be read. */
function tileChangeOf(column: string | null): TileChange | null {
  if (column === null) return null;
  try {
    const parsed = JSON.parse(column) as Partial<TileChange>;
    if (typeof parsed.at !== 'string') return null;
    return { by: typeof parsed.by === 'string' ? parsed.by : null, at: parsed.at, from: typeof parsed.from === 'string' ? parsed.from : null };
  } catch {
    return null;
  }
}
