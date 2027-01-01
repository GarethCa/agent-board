// Orchestrators (ADR-0011): agents that start, message, watch and close other agents through the board CLI and
// MCP. Every agent's live session may, on any agent but itself; none outranks another. Removing one it didn't start
// asks the user. Every control call names the orchestrator by its board token, is checked at that call, and is logged, done or refused.
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UnsavedWorkError } from './agent-close.ts';
import { agentNamed } from './agent-records.ts';
import type { AgentHost } from './agents.ts';
import { transaction } from './db-transaction.ts';
import { deliverSend } from './deliver-send.ts';
import { MESSAGE_RULES, planMessage, sendTargetOf, type MessagePlan } from './message-plan.ts';
import { agentTarget, boardCaller, sessionCaller, type ActivityLogger, type BoardCallerSources, type BoardConnection } from './board.ts';
import type { FlowEdgeHost } from './flow-edges.ts';
import { roleChoice } from './role-templates.ts';
import type { SpawnUsed } from './agent-types.ts';
import type { ActivityEntry, Orchestrator, OrchestratorAccess } from './orchestrator-types.ts';
import { chainUp } from './crew-chain.ts';
import { createCrewEventLog, type CrewNewsKind, type LoggedEvent } from './crew-events.ts';
import { refOf } from './crew-flags.ts';
import { hasOwnMark, markSender, sendTrailer, withOwnMark } from './sender-marker.ts';
import { DELIVERY_KEY, newDeliveryKey } from './outbox.ts';
import { sendTrail } from './send-log.ts';
import { createReplyPaths } from './reply-paths.ts';
import { REF_KINDS } from './board-ops.ts';
import {
  invalidParams,
  oneOf,
  optionalBooleanParam,
  optionalCharacterParam,
  optionalWorkCategoryParam,
  optionalCountParam,
  nameParam,
  optionalStringParam,
  startNameParam,
  paramsObject,
  stringParam,
  outOfScope,
} from './params.ts';
import {
  BOARD_ERROR,
  CREW_EVENT_KINDS,
  DEFAULT_ACTIVITY_LIMIT,
  DEFAULT_ASK_WAIT_MS,
  MAX_ASK_WAIT_MS,
  MAX_REMOVE_ASK_TILES,
  DEFAULT_ORCHESTRATOR_WAIT_MS,
  HARNESSES,
  isWaitState,
  MAX_ACTIVITY_LIMIT,
  MAX_ORCHESTRATOR_READ_BYTES,
  MAX_ORCHESTRATOR_WAIT_MS,
  orchestratorTextRefusal,
  REVIEWER_ROLES,
  waitsOnUser,
  SETTLED_STATES,
  WAIT_STATES,
  type Agent,
  type AgentState,
  type ClosedKept,
  type CrewEvent,
  type CrewEventKind,
  type DaemonEvent,
  type DaemonMethod,
  type DaemonMethods,
  type Effort,
  EFFORTS,
  type Harness,
  type LaunchSettings,
  type OrchestratorAction,
  type OrchestratorActivity,
  type GivenRole,
  type OrchestratorSent,
  type PullRequest,
  type RemoveAskResult,
  type RemoveAskTile,
  type SendDelivery,
  type SpawnAgentParams,
  type HuddleWatchChange,
  type WaitState,
  type Zone,
  startedByHand,
  type HuddleChatKind,
  NEW_AGENTS_ON,
  restsFinished,
} from './protocol.ts';
import { watchesSummary, type HuddleWatchHost } from './huddle-watches.ts';
import type { HuddleChatHost } from './huddle-chat.ts';
import { startsAs } from './agent-starts.ts';
import { DEFAULT_NEW_AGENTS_ON, keepsPlace, startAskedError, startPlace, type HuddleOf, type StartPlace } from './start-place.ts';
import type { LayoutMethods } from './orchestrator-layout.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import { keptAll, type RemoveAskEnd, type RemoveAskStore } from './remove-asks.ts';
import { flagLeadOf, helpersOf } from './huddles.ts';
import { isWorking } from './turn-status.ts';
import { NO_PROCESS_LIST, unfinishedWhy } from './remove-unasked.ts';
import type { SecurityReviewHold } from './security-reviews.ts';
import { checkAgentLaunchSettings } from './launch-settings.ts';

/** Launch settings an agent gave, refused if they hold any an agent may not set; their shape is checked as it starts. */
function agentLaunchSettings(value: unknown): LaunchSettings | undefined {
  checkAgentLaunchSettings(value);
  return value as LaunchSettings | undefined;
}

/** The orchestrator methods but the layout commands, which `orchestrator-layout.ts` handles. */
type OrchestratorMethods = Omit<
  Pick<DaemonMethods, Extract<keyof DaemonMethods, `orchestrator.${string}`>>,
  | keyof LayoutMethods
  | 'orchestrator.roles'
  | 'orchestrator.setRole'
  | 'orchestrator.removeRole'
  | 'orchestrator.addClock'
  | 'orchestrator.removeClock'
  | 'orchestrator.deleteItem'
  | 'orchestrator.prefabs'
  | 'orchestrator.savePrefab'
  | 'orchestrator.removePrefab'
  | 'orchestrator.startPrefab'
  | 'orchestrator.crews'
  | 'orchestrator.stopCrew'
  | 'orchestrator.crewRound'
  | 'orchestrator.crewGoOn'
  | 'orchestrator.crewSendBack'
  | 'orchestrator.crewGoOnWithout'
  | 'orchestrator.crewRestore'
  | 'orchestrator.passItem'
>;

/** The terminal an orchestrator's agent starts in, before any client attaches and resizes it. */
const SPAWN_SIZE = { cols: 120, rows: 40 };

/** Most refused lines one tile logs a minute (`mayLogRefusal`). */
const MAX_REFUSALS_PER_WINDOW = 20;
const REFUSAL_WINDOW_MS = 60_000;

/** Most agents one wait watches. */
const MAX_WAIT_AGENTS = 50;

/** How much of a message or prompt the activity log keeps. */
const MAX_DETAIL_LENGTH = 500;

/** How long a keyed send or wake is answered from how the first went (`byKey`): well past a client's 30 s of retries. */
const KEYED_KEPT_MS = 5 * 60_000;

/**
 * States only a turn under way shows: once an agent sent a message shows one (or has ended), that turn has begun.
 * Any other update (a rename, a status, the state it was sent in) is no sign of it.
 */
const TURN_STATES: ReadonlySet<AgentState> = new Set<AgentState>(['running', 'thinking', 'needs-permission', 'handing-off']);

/** The control methods' actions in the log; a wait or a read changes nothing, so neither is logged. */
const LOGGED_METHODS: Partial<Record<DaemonMethod, OrchestratorAction>> = {
  'orchestrator.spawn': 'spawn',
  'orchestrator.send': 'send',
  'orchestrator.setStatus': 'set-status',
  'orchestrator.rename': 'rename',
  'orchestrator.interrupt': 'interrupt',
  'orchestrator.setEffort': 'effort',
  'orchestrator.pinExpanded': 'pin-expanded',
  'orchestrator.setWatches': 'watches',
  'orchestrator.setNewAgentsOn': 'new-agents-on',
  'orchestrator.giveRole': 'role',
  'orchestrator.continueOnCredits': 'continue',
  'orchestrator.restart': 'restart',
  'orchestrator.pause': 'pause',
  'orchestrator.wake': 'wake',
  'orchestrator.close': 'close',
  'orchestrator.askRemove': 'ask-remove',
  'orchestrator.handover': 'handover',
  'orchestrator.addEdge': 'add-edge',
  'orchestrator.removeEdge': 'remove-edge',
  'orchestrator.move': 'move',
  'orchestrator.arrange': 'arrange',
  'orchestrator.arrangeBoard': 'arrange-board',
  'orchestrator.arrangeHuddle': 'arrange-huddle',
  'orchestrator.addZone': 'add-zone',
  'orchestrator.changeZone': 'change-zone',
  'orchestrator.removeZone': 'remove-zone',
  'orchestrator.zoneLayout': 'zone-layout',
  'orchestrator.addNote': 'add-note',
  'orchestrator.editNote': 'edit-note',
  'orchestrator.removeNote': 'remove-note',
  'orchestrator.deleteItem': 'delete-item',
  'orchestrator.passItem': 'pass',
  'orchestrator.addShape': 'add-shape',
  'orchestrator.addDiagram': 'add-diagram',
  'orchestrator.editShape': 'edit-shape',
  'orchestrator.removeShape': 'remove-shape',
  'orchestrator.connect': 'connect',
  'orchestrator.editConnector': 'edit-connector',
  'orchestrator.removeConnector': 'remove-connector',
  'orchestrator.addClock': 'add-clock',
  'orchestrator.removeClock': 'remove-clock',
  'orchestrator.setRole': 'set-role',
  'orchestrator.removeRole': 'remove-role',
  'orchestrator.savePrefab': 'save-prefab',
  'orchestrator.removePrefab': 'remove-prefab',
  'orchestrator.startPrefab': 'spawn',
  'orchestrator.stopCrew': 'stop-crew',
  'orchestrator.crewRound': 'crew-round',
  'orchestrator.crewGoOn': 'crew-go-on',
  'orchestrator.crewSendBack': 'crew-send-back',
  'orchestrator.crewGoOnWithout': 'crew-go-on-without',
  'orchestrator.crewRestore': 'crew-restore',
};

/** A control method's action in the log, as asked: an unpin is no pin, refused or not. */
const loggedAction = (method: DaemonMethod, params: unknown): OrchestratorAction | undefined =>
  method === 'orchestrator.pinExpanded' && (params as { pinned?: unknown } | null)?.pinned === false ? 'unpin-expanded' : LOGGED_METHODS[method];

/**
 * The one agent whose branch `reviewer` reviews: in the same repo (two repos may share a branch name), on that branch,
 * and no reviewer itself. Undefined when none, or several, own it.
 */
export function reviewedAgent(all: readonly Agent[], reviewer: Agent): Agent | undefined {
  if (reviewer.reviews === null) return undefined;
  const { branch } = reviewer.reviews;
  const owners = all.filter(
    (each) => each.sessionId !== reviewer.sessionId && each.repoRoot === reviewer.repoRoot && each.reviews === null && each.reviewOf === null && each.branch === branch,
  );
  return owners.length === 1 ? owners[0] : undefined;
}

/** The user with no token, as the log keeps it. */
const THE_USER: Orchestrator = { sessionId: 'user', name: 'you', zoneId: null, repoRoot: '', agent: null };

/**
 * Who had the daemon act, and how, for its log: the orchestrator agent by name and ref, or the user, from the shell
 * whose token they used if any.
 */
const actedBy = (me: Orchestrator, how: string): string => {
  if (me.agent !== null) return `orchestrator ${me.name}'s ${how} (agent:${me.sessionId})`;
  return me === THE_USER ? `the user's ${how}` : `the user's ${how} from ${me.name} (${me.sessionId})`;
};

export interface OrchestratorHostOptions extends BoardCallerSources {
  db: DatabaseSync;
  agents: Pick<
    AgentHost,
    'get' | 'list' | 'announce' | 'handCrew' | 'removedOrchestrator' | 'fallbackOwner' | 'spawn' | 'answer' | 'interrupt' | 'setEffort' | 'setPinnedExpanded' | 'setRole' | 'roleTemplate' | 'continueOnCredits' | 'resume' | 'restartWith' | 'stop' | 'pause' | 'finalMessage' | 'waitsAtPrompt' | 'lookForCommands' | 'commandsUnknown' | 'setStatus' | 'restedWith' | 'setName' | 'setPurpose' | 'clearFlag' | 'sendUnsent' | 'clearUnsent' | 'queueAfterTurn' | 'deliveryOf' | 'dropNotices' | 'deliverAfterTurn' | 'userTyping'
  >;
  zones: () => Zone[];
  flowEdges: Pick<FlowEdgeHost, 'create' | 'get' | 'link' | 'remove'>;
  /**
   * Deletes the agent with its worktree and branch, as `agent.delete` without `force` does. Its reviewers go first,
   * forced as the user's Delete takes them, unless `forceReviewers` is false: then one with unsaved work refuses it.
   * `recheck` is called with each of them and the agent, fresh, just before it goes, and throws to keep it.
   */
  deleteAgent(sessionId: string, why: string, forceReviewers?: boolean, recheck?: (agent: Agent) => void): Promise<void>;
  /**
   * Takes the agent off the board, its reviewers first, as a close does: its worktree and branch go with it unless
   * they hold unsaved work, the board's own files aside. Resolves with what stayed and why, or null if nothing did.
   */
  closeAgent(sessionId: string, why: string): Promise<ClosedKept | null>;
  /**
   * What removing the agent's worktree and branch would lose, or undefined if nothing: unsaved work by the one rule a
   * close uses (`unsavedWork`, the board's own files aside). A remove that asks no one needs none.
   */
  unsavedWork(agent: Agent): Promise<string | undefined>;
  /** Whether the agent reviews a round that has no review from it yet: removing it loses that review. */
  inReview(sessionId: string): boolean;
  /** Why a security review in the agent's worktree must stay, its pull request open or not to be told, or undefined (`security-reviews.ts`). */
  securityReviewHeld(agent: Agent): Promise<SecurityReviewHold | undefined>;
  /** The remove asks orchestrators wait on the user for. */
  removeAsks: Pick<RemoveAskStore, 'ask'>;
  /** The huddles' watches on their pull requests, which `orchestrator.setWatches` changes. */
  huddleWatches?: Pick<HuddleWatchHost, 'set'>;
  /** The huddles' chats, whose starts `orchestrator.setNewAgentsOn` puts inside them or on the board. */
  huddleChats?: Pick<HuddleChatHost, 'setNewAgentsOn'>;
  /** How long an agent may answer a message from another: an hour by default. */
  replyWindowMs?: number;
  /** The agent `by` read these agents in its wait's answer: a finish they show is not typed at its prompt as well. */
  heardFinished?(by: string, agents: readonly Agent[]): void;
  /**
   * The agent `by` is sending `to` a message: call the answer as it reaches `to`, so what it answers is not told to
   * `by` after; with its outbox key, if `to` is yet to start a turn on it.
   */
  answering?(by: string, to: string): (waitingAs?: string) => void;
  /** A crew's reviewer's round and last review, for its role's template; undefined for no crew's reviewer. */
  crewReview?: (sessionId: string) => { round: number; previous: string | null } | undefined;
  broadcast(event: DaemonEvent): void;
  log(message: string): void;
}

export interface OrchestratorHost {
  /** What the layout commands act through. */
  access: OrchestratorAccess;
  /** Writes a line of the activity log as `actor`, done or refused: a hand-off is any agent's. */
  logActivity: ActivityLogger;
  /** Whether the session may orchestrate: an agent's own live session, or one on the user's side. */
  mayOrchestrate(sessionId: string): boolean;
  /** Whether the session acts for the user (`BoardCaller.side`). */
  actsForUser(sessionId: string): boolean;
  /**
   * Throws `outOfScope` unless the agent `from` may name `to` in a hand-off with no edge: as for `send`, any
   * agent an agent started, but not itself.
   */
  checkHandoffTarget(from: string, to: string): void;
  /** Why the session may not orchestrate: it is an agent's session that has ended. */
  notOrchestrating(sessionId: string): string;
  /** Logs a control method the guard refused the session (`guardBoardCallers`), as the tile it speaks for. */
  refused(sessionId: string, method: DaemonMethod, params: unknown, reason: string): void;
  /** Hears an agent's own pull requests read (`PullRequestWatcherOptions.onRead`): a new open one is a crew event. */
  onPullRequestsRead(sessionId: string, own: readonly PullRequest[], first: boolean): void;
  /** Logs a running crew's news as an event of its builder (`CrewEventLog.crewNews`), which moves waits on. */
  crewNews(sessionId: string, kind: CrewNewsKind, detail: string, gate?: string): void;
  /** Hears every event the daemon broadcasts: agents' updates move waits on. */
  onEvent(event: DaemonEvent): void;
  handlers<Context extends BoardConnection>(): RpcHandlers<OrchestratorMethods, Context>;
  /** Answers every wait as timed out. */
  close(): void;
}

/** An agent a remove takes that the remover did not start: the one named, or a reviewer or helper going with it. */
/** An agent a remove or close takes that its caller did not start, and what it is to the one named. */
interface UnaskedRemove {
  agent: Agent;
  as: 'self' | 'reviewer' | 'helper';
  /** For a reviewer: the agent it reviews, the one named or one of its helpers. */
  of?: Agent;
}

interface ActivityRow {
  id: number;
  at: string;
  orchestrator_id: string;
  orchestrator_name: string;
  action: OrchestratorAction;
  target_id: string | null;
  target_name: string | null;
  detail: string;
  outcome: 'done' | 'refused';
  reason: string | null;
}

/** The key a send or wake is given, if any, which a retry of it gives again. */
function keyParam(params: Record<string, unknown>): string | undefined {
  const key = optionalStringParam(params, 'key');
  if (key !== undefined && !DELIVERY_KEY.test(key)) throw invalidParams('key must be 1 to 64 letters, digits, - or _');
  return key;
}

const toActivity = (row: ActivityRow): OrchestratorActivity => ({
  id: row.id,
  at: row.at,
  orchestratorId: row.orchestrator_id,
  orchestratorName: row.orchestrator_name,
  action: row.action,
  targetId: row.target_id,
  targetName: row.target_name,
  detail: row.detail,
  outcome: row.outcome,
  reason: row.reason,
});

export function createOrchestratorHost(options: OrchestratorHostOptions): OrchestratorHost {
  const { db, agents } = options;
  const insertActivity = db.prepare(
    `INSERT INTO orchestrator_activity (at, orchestrator_id, orchestrator_name, action, target_id, target_name, detail, outcome, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  );
  /** What an orchestrator made on the board, kept by its session id: handed over with its crew. */
  const handMade = ['board_items', 'zones', 'connectors', 'flow_edges'].map((table) => db.prepare(`UPDATE ${table} SET made_by = ? WHERE made_by = ?`));
  const edgesMadeBy = db.prepare('SELECT id FROM flow_edges WHERE made_by = ?');
  /**
   * Hands `from`'s crew and what it made to `to`, in one transaction: the agents moved, how many things on the board
   * changed hands, and the ids of the edges among them (the app shows who made an edge).
   */
  const handOverRows = (from: string, to: string): { crew: string[]; made: number; edges: string[] } =>
    transaction(db, () => {
      const edges = (edgesMadeBy.all(from) as { id: string }[]).map((row) => row.id);
      const crew = agents.handCrew(from, to);
      const made = handMade.reduce((count, update) => count + Number(update.run(to, from).changes), 0);
      return { crew, made, edges };
    });
  const selectActivity = db.prepare('SELECT * FROM orchestrator_activity WHERE id < ? ORDER BY id DESC LIMIT ?');
  const selectActivityOf = db.prepare('SELECT * FROM orchestrator_activity WHERE orchestrator_id = ? AND id < ? ORDER BY id DESC LIMIT ?');

  /**
   * Agents an orchestrator has sent a message, or started with a prompt, whose turn on it hasn't begun yet: a wait
   * doesn't take their state until it has.
   */
  const awaitingTurn = new Set<string>();
  /**
   * Keyed calls (`send`, `wake`) under way, or done in the last `KEYED_KEPT_MS`, by method and key, with the agent each
   * was for and when it settled: a caller that tries one again, its connection dropped, is answered with how the first
   * went, its answer or its refusal, once it has gone; never run a second time. Only a refusal that left nothing behind
   * (`leftNothing`) is forgotten as it settles: what stood in its way may have gone, so the call is made afresh.
   */
  const keyedCalls = new Map<string, { sessionId: string; result: Promise<unknown>; settledAt?: number }>();
  /**
   * Runs `run` for the call `method` under `key`, or, the key known already, answers with what its first run came to
   * (`again` of its answer). A key used for another agent is refused. Without a key it just runs.
   */
  const byKey = <T,>(
    method: string,
    key: string | undefined,
    sessionId: string,
    run: () => Promise<T>,
    again: (first: T) => T,
    leftNothing: (refusal: unknown) => boolean = () => false,
  ): Promise<T> => {
    if (key === undefined) return run();
    const now = Date.now();
    for (const [known, call] of keyedCalls) if (call.settledAt !== undefined && now - call.settledAt >= KEYED_KEPT_MS) keyedCalls.delete(known);
    const name = `${method} ${key}`;
    const first = keyedCalls.get(name);
    if (first !== undefined) {
      if (first.sessionId !== sessionId) throw invalidParams(`key ${key} was already used for another agent`);
      return (first.result as Promise<T>).then(again);
    }
    const call: { sessionId: string; result: Promise<unknown>; settledAt?: number } = { sessionId, result: run() };
    const settle = () => void (call.settledAt = Date.now());
    keyedCalls.set(name, call);
    call.result.then(settle, (error: unknown) => {
      if (leftNothing(error)) keyedCalls.delete(name);
      else settle();
    });
    return call.result as Promise<T>;
  };
  /** What happened to each agent, once each: what a wait with `since` answers with. */
  const crewEvents = createCrewEventLog({
    seed: agents.list(),
    waitsAtPrompt: (sessionId) => agents.waitsAtPrompt(sessionId),
    agent: (sessionId) => agents.get(sessionId),
    leads: (agent) => chainUp(agent.spawnedBy, (id) => agents.get(id)?.spawnedBy),
    restedWith: (sessionId) => agents.restedWith(sessionId),
  });
  /** Each wait's check, run on every agent update. */
  const waiters = new Set<{ check(): void; finish(timedOut: boolean): void }>();
  /**
   * Per agent, the agents that sent it a message: what it sends back to each for a while is marked a reply, not a
   * message of its own. Kept in memory: a daemon restart forgets them.
   */
  const replies = createReplyPaths({
    ...(options.replyWindowMs === undefined ? {} : { windowMs: options.replyWindowMs }),
    onBoard: (sessionId) => agents.get(sessionId) !== undefined,
  });
  const repliesTo = (sessionId: string, to: unknown): boolean => replies.has(sessionId, to);

  const mayOrchestrate = (sessionId: string): boolean => sessionCaller(options, sessionId)?.orchestrates === true;
  const actsForUser = (sessionId: string): boolean => sessionCaller(options, sessionId)?.side === 'user';

  /** Who acted, as the log keeps it: an orchestrator, or a tile that tried to be one. */
  type Actor = Pick<Agent, 'sessionId' | 'name'>;

  /** What a log line says, filled in as it is known. */
  type Entry = ActivityEntry;

  /** Per tile, how many refused lines it has logged in the current window, and when that window began. */
  const refusals = new Map<string, { since: number; count: number }>();

  /**
   * Whether `actor` may log another refused line now: at most `MAX_REFUSALS_PER_WINDOW` a minute, so a tile that loops
   * on refused calls can't grow the log, or flood every client, without bound. Done lines are never held back.
   */
  const mayLogRefusal = (actor: Actor): boolean => {
    const now = Date.now();
    const seen = refusals.get(actor.sessionId);
    if (seen === undefined || now - seen.since >= REFUSAL_WINDOW_MS) {
      refusals.set(actor.sessionId, { since: now, count: 1 });
      return true;
    }
    seen.count++;
    if (seen.count === MAX_REFUSALS_PER_WINDOW + 1) {
      options.log(`${actor.name} keeps making refused orchestrator calls: logging no more of them for a minute`);
    }
    return seen.count <= MAX_REFUSALS_PER_WINDOW;
  };

  const record = (actor: Actor, action: OrchestratorAction, entry: Entry, refused?: string) => {
    if (refused !== undefined && !mayLogRefusal(actor)) return;
    try {
      const row = insertActivity.get(
        new Date().toISOString(),
        actor.sessionId,
        actor.name,
        action,
        entry.on?.id ?? null,
        entry.on?.name ?? null,
        entry.detail.slice(0, MAX_DETAIL_LENGTH),
        refused === undefined ? 'done' : 'refused',
        refused ?? null,
      ) as unknown as ActivityRow;
      options.broadcast({ type: 'orchestrator.activity', entry: toActivity(row) });
    } catch (error) {
      // What was done stays done: a log line that can't be written never turns it into a refusal.
      options.log(`could not log ${actor.name}'s ${action}: ${(error as Error).message}`);
    }
  };

  /** A string param a control call names as what it asks, for its log line. */
  const askedText = (params: unknown): string => {
    const p = (typeof params === 'object' && params !== null ? params : {}) as Record<string, unknown>;
    // A send that presses Enter on, or clears, what sits unsent at the agent's prompt carries no text of its own.
    if (p.submit === true || p.clear === true) return [p.submit === true ? '--submit' : '', p.clear === true ? '--clear' : ''].join(' ').trim();
    const text = p.text ?? p.prompt ?? p.summary;
    return typeof text === 'string' ? text : '';
  };

  /** An end of an edge `me` makes: itself, or an agent it may look at (`from`) or steer (`to`, which its edge sends to). */
  const edgeEnd = (me: Orchestrator, sessionId: string, end: 'from' | 'to'): Agent => {
    const agent = agentNamed(agents, sessionId);
    if (agent.sessionId === me.agent?.sessionId) return agent;
    if (end === 'from') checkTarget(me, agent);
    else checkSteerable(me, agent);
    return agent;
  };

  /**
   * Only when asked (`--edges`), a reviewer started on a branch is joined to the one agent that owns the branch, both
   * ways (never to the orchestrator that started it): the findings back, and the next round. They talk through `send`
   * by default, with no edge for the user to press. No agent, or several, owning the branch,
   * leaves it unlinked, and an edge already there is kept as it is.
   */
  const linkReviewer = (me: Orchestrator, reviewer: Agent, edges: 'auto' | 'manual' | undefined) => {
    if (edges === undefined) return;
    if (reviewer.reviews === null) return;
    const owner = reviewedAgent(agents.list(), reviewer);
    if (owner === undefined || owner.sessionId === me.agent?.sessionId) return;
    try {
      edgeEnd(me, reviewer.sessionId, 'from');
      edgeEnd(me, owner.sessionId, 'to');
    } catch {
      return;
    }
    // The reviewer is running by now: failing to join it must not fail its start.
    try {
      // `auto` hands findings back by itself; the way back stays manual, since two auto edges in a loop re-trigger each other.
      options.flowEdges.link(reviewer.sessionId, owner.sessionId, me.agent?.sessionId, edges);
      options.flowEdges.link(owner.sessionId, reviewer.sessionId, me.agent?.sessionId, 'manual');
    } catch (error) {
      options.log(`could not link reviewer ${reviewer.name} to ${owner.name}: ${(error as Error).message}`);
    }
  };

  /** The chat of the huddle `agent` is the chat or a helper of, by session id; null for an agent in none. */
  const chatOfAgent = (agent: Agent): string | null => (agent.huddleChat ? agent.sessionId : agent.huddle);

  /**
   * Where `orchestrator.spawn` puts a new agent: by `startPlace`, from what the start asks, the huddle `me` is in and
   * where that puts its starts, and, for a reviewer, the huddle of the agent whose branch it reviews. Every start goes
   * by it, whoever calls and whatever their client's age, but one that names its place (`huddleChat`, `huddle`) and the
   * board's own (`keepsPlace`: a prefab's crew, a drafter), which keep theirs: undefined for those.
   */
  const huddleRulePlace = (me: Orchestrator, p: Record<string, unknown>, role: string | undefined): StartPlace | undefined => {
    if (keepsPlace(p) || p.huddleChat !== undefined || p.huddle !== undefined) {
      if (p.solo !== undefined || p.onBoard !== undefined || p.baseAgent !== undefined) throw invalidParams('solo, onBoard and baseAgent ask the huddle rule where it goes: give huddleChat or huddle without them');
      return undefined;
    }
    const asked = {
      solo: optionalBooleanParam(p, 'solo'),
      onBoard: optionalBooleanParam(p, 'onBoard'),
      reviewer: role !== undefined && REVIEWER_ROLES.includes(roleChoice(role).role),
    };
    const refused = startAskedError(asked);
    if (refused !== null) throw invalidParams(refused);
    const huddleOf = (agent: Agent): HuddleOf => {
      const chatId = chatOfAgent(agent);
      return chatId === null ? { huddle: null } : { huddle: chatId, newAgentsOn: agents.get(chatId)?.newAgentsOn ?? DEFAULT_NEW_AGENTS_ON };
    };
    const baseId = optionalStringParam(p, 'baseAgent');
    const base = baseId === undefined ? undefined : agents.get(baseId);
    if (baseId !== undefined && base === undefined) throw invalidParams(`no agent ${baseId}`);
    return startPlace(asked, me.agent === null ? null : huddleOf(me.agent), base === undefined ? undefined : huddleOf(base));
  };

  /**
   * Who acts: the orchestrator agent or user-side session holding the token in `params`, or the user, on a connection
   * that never presented one, with none. Throws `notAllowed` for any other session, logging the attempt as the tile it
   * speaks for.
   */
  const orchestrator = (method: DaemonMethod, params: Record<string, unknown>, connection: BoardConnection): Orchestrator => {
    const token = optionalStringParam(params, 'token');
    if (token === undefined) {
      if (connection.boardSession === undefined) return THE_USER;
      throw new RpcMethodError(BOARD_ERROR.notAllowed, 'this connection presented a board token: give it with each call');
    }
    const caller = boardCaller(options, token, connection);
    if (!caller.orchestrates) {
      const reason = notOrchestrating(caller.sessionId);
      const action = loggedAction(method, params);
      if (action !== undefined) record({ sessionId: caller.tileId, name: caller.name }, action, { detail: askedText(params) }, reason);
      throw new RpcMethodError(BOARD_ERROR.notAllowed, reason);
    }
    if (caller.side === 'user') {
      // Logged as the shell; an agent's ended pane or tab is its tile's shell.
      const name = caller.kind === 'shell' ? caller.name : `${caller.name}'s shell`;
      return { sessionId: caller.tileId, name, zoneId: caller.zoneId, repoRoot: '', agent: null };
    }
    const agent = agents.get(caller.tileId)!;
    return asOrchestrator(agent);
  };

  /** Whether `me` started `agent` (the user's side starts the user's own agents, so none). */
  const startedBy = (me: Orchestrator, agent: Agent): boolean => me.agent !== null && agent.spawnedBy === me.agent.sessionId;

  /**
   * Whether `sessionId` is `lead` or an agent in its crew: one it started, or one of theirs, up the
   * `spawnedBy` chain, any depth (`chainUp`).
   */
  const inCrewOf = (lead: Agent, sessionId: string | null): boolean => chainUp(sessionId, (id) => agents.get(id)?.spawnedBy).includes(lead.sessionId);

  /** `me`'s crew: the agents it started, and theirs; for the user's side, every agent. */
  const crewOf = (me: Orchestrator): Agent[] =>
    agents.list().filter((agent) => agent.sessionId !== me.agent?.sessionId && (me.agent === null || inCrewOf(me.agent, agent.spawnedBy)));


  /**
   * Throws unless `me` may act on `agent`: any agent on the board, the user's own too, but itself. No agent outranks
   * another, so looking and steering are checked alike. Removing one it didn't start asks the user (`askRemove`).
   */
  const checkTarget = (me: Orchestrator, agent: Agent) => {
    if (agent.sessionId === me.agent?.sessionId) throw outOfScope('that is you: an agent acts on other agents, never itself');
  };
  const checkSteerable = checkTarget;
  /** Throws unless `me` may ask the user to remove `agent`: any tile but its own, the user's too, as the user decides. */
  const checkAskable = (me: Orchestrator, agent: Agent) => {
    if (agent.sessionId === me.agent?.sessionId) throw outOfScope('that is you: an agent asks to remove other agents, never itself');
  };

  /**
   * Refuses `name` for `agent` when it would not address it: blank, `me` or shaped as a ref (`agent:…`), which refs read
   * before names, or what another agent, a shell or a zone is called, case aside, which would make that name ambiguous.
   */
  const checkNewName = (agent: Agent, name: string) => {
    if (name === '') throw invalidParams('the name must not be blank');
    if (name.toLowerCase() === 'me') throw invalidParams('`me` is how an agent names its own tile: pick another name');
    const colon = name.indexOf(':');
    if (colon !== -1 && (REF_KINDS as readonly string[]).includes(name.slice(0, colon).toLowerCase())) {
      throw invalidParams(`${name} reads as a ref (${name.slice(0, colon)}:…), not a name: pick a name without "${name.slice(0, colon + 1)}"`);
    }
    const same = (other: string) => other.toLowerCase() === name.toLowerCase();
    const agentClash = agents.list().find((other) => other.sessionId !== agent.sessionId && same(other.name));
    if (agentClash !== undefined) throw invalidParams(`another agent is already called ${agentClash.name} (agent:${agentClash.sessionId}): pick a name no other tile has`);
    const shellClash = options.shells.list().find((shell) => same(shell.name));
    if (shellClash !== undefined) throw invalidParams(`a shell is already called ${shellClash.name} (shell:${shellClash.id}): pick a name no other tile has`);
    const zoneClash = options.zones().find((zone) => same(zone.name));
    if (zoneClash !== undefined) throw invalidParams(`a zone is already called ${zoneClash.name} (zone:${zoneClash.id}): pick a name nothing else on the board has`);
  };

  /** `agent` as the orchestrator it is. */
  const asOrchestrator = (agent: Agent): Orchestrator => ({ sessionId: agent.sessionId, name: agent.name, zoneId: agent.zoneId, repoRoot: agent.repoRoot, agent });

  /** Why `me` may not take over what `from` left; undefined if it may: `from`'s session has ended. */
  const takeOverRefusal = (from: Agent): string | undefined =>
    from.endedAt === null ? `${from.name} is still running: it hands its crew over itself, or the user does` : undefined;

  /** Whether a handover from `from` moves `agent`: one `from` started, on the board or removed since. */
  const inCrewToHand = (agent: Agent, from: string): boolean => agent.spawnedBy === from || agent.orphanedFrom?.sessionId === from;

  /** The agent `sessionId` names, which `me` may look at. */
  const target = (me: Orchestrator, sessionId: string): Agent => {
    const agent = agentNamed(agents, sessionId);
    checkTarget(me, agent);
    return agent;
  };

  /**
   * Why `agent` is still running, or null: its session is live, and it is mid-turn, or at its prompt without having
   * said its work is finished. A finished tile's session has ended, or it said it is done and came to rest.
   */
  const stillRunning = (agent: Agent): string | null => {
    if (agent.endedAt !== null) return null;
    if (isWorking(agent)) return 'still running: it is mid-turn';
    if (!restsFinished(agent)) return 'still running: its session is open and it has not said it is finished';
    return null;
  };

  /**
   * Why `agent` is not finished, for a remove that asks no one (`unfinishedWhy`), or undefined if it is: nor is one with
   * an agent it started not finished, which would lose its lead. `all` is the board's agents.
   */
  const unfinishedRefusal = (agent: Agent, all: readonly Agent[]): string | undefined => {
    const finished = (each: Agent) =>
      unfinishedWhy(each, {
        userTyping: agents.userTyping(each.sessionId),
        waitsAtPrompt: agents.waitsAtPrompt(each.sessionId),
        commandsUnknown: agents.commandsUnknown(each.sessionId),
      });
    const why = finished(agent);
    if (why !== undefined) return why;
    // Its whole crew, any depth: one at work under a finished agent it started would lose its lead all the same.
    for (const each of all) {
      if (each.sessionId === agent.sessionId || !inCrewOf(agent, each.spawnedBy)) continue;
      const crewWhy = finished(each);
      if (crewWhy !== undefined) return `${each.name}, ${each.spawnedBy === agent.sessionId ? 'an agent it started' : 'an agent of its crew'}, is not finished: ${crewWhy}`;
    }
    return undefined;
  };

  /**
   * Every agent removing `agent` takes, with what each is to it: itself, the reviewers of it and of its helpers, and a
   * huddle's chat's helpers. `all` is the board's agents.
   */
  const takenByRemove = (agent: Agent, all: readonly Agent[]): UnaskedRemove[] => {
    const helpers = helpersOf(all, agent.sessionId).filter((each) => each.reviewOf !== agent.sessionId);
    const reviewed = [agent, ...helpers];
    const reviewers = all.flatMap((each): UnaskedRemove[] => {
      const of = reviewed.find((one) => one.sessionId === each.reviewOf);
      return of === undefined ? [] : [{ agent: each, as: 'reviewer', of }];
    });
    const helping = helpers.filter((each) => !reviewers.some((reviewer) => reviewer.agent.sessionId === each.sessionId));
    return [{ agent, as: 'self' }, ...reviewers, ...helping.map((each): UnaskedRemove => ({ agent: each, as: 'helper' }))];
  };

  /** Why a remove that asks no one is refused for `of`, `agent` or one that goes with it, with `why`, and what to do. */
  const unaskedRefusal = (agent: Agent, of: UnaskedRemove, why: string): string => {
    const which =
      of.as === 'self'
        ? `${agent.name} was not started by you, and ${why}`
        : of.as === 'reviewer' && of.of !== undefined && of.of.sessionId !== agent.sessionId
          ? `${agent.name} is a huddle's chat whose helper ${of.of.name} has a reviewer you did not start (${of.agent.name}), and ${why}: removing ${agent.name} would remove that too`
          : of.as === 'reviewer'
            ? `${agent.name} has a reviewer you did not start (${of.agent.name}), and ${why}: removing ${agent.name} would remove that too`
            : `${agent.name} is a huddle's chat with a helper you did not start (${of.agent.name}), and ${why}: removing ${agent.name} would remove that too`;
    // A crew member's reason ends the same way.
    const instead = why.endsWith(NO_PROCESS_LIST) ? "Waiting won't change that: ask" : 'Wait for it, or save its work, or ask';
    return (
      `${which}. An agent removes one it did not start only once it is finished and holds nothing unsaved. ${instead} ` +
      'the user to remove it instead (agent-board close <ref…> --remove --ask, or ask_to_remove): they allow or deny it.'
    );
  };

  /**
   * Refuses an agent's close or remove of `agent` while it, or one that goes with it, whoever started each, holds the
   * security review of a pull request that is open, or can't be told: the merge needs that file, and it goes with its worktree.
   */
  const keepSecurityReviews = async (agent: Agent, doing: 'closing' | 'removing') => {
    for (const { agent: holder, as } of takenByRemove(agent, agents.list())) {
      const held = await options.securityReviewHeld(holder);
      if (held === undefined) continue;
      const along = as === 'self' ? '' : `${doing} it would take ${holder.name} too, and `;
      throw outOfScope(
        `${agent.name} can't go yet: ${along}${held.why}. ${held.isOpen ? 'Wait until that pull request is merged or closed, or ask' : 'Ask'} ` +
          'the user to remove it instead (agent-board close <ref…> --remove --ask, or ask_to_remove): they allow or deny it.',
      );
    }
  };

  /** Why a tile stays, and the other agent the reason names, if it does. */
  type StaysWhy = Pick<RemoveAskResult['kept'][number], 'why' | 'names'>;
  const naming = (before: string, { name }: Pick<Agent, 'name'>, after: string): StaysWhy => ({ why: `${before}${name}${after}`, names: { name, at: before.length } });
  const ledBy = (lead: string, { why, names }: StaysWhy): StaysWhy => ({ why: `${lead}${why}`, ...(names === undefined ? {} : { names: { ...names, at: names.at + lead.length } }) });

  /** Why a Delete of `agent` the user allowed failed: its own unsaved work, say, or that of another that goes with it, named. */
  const failedWhy = (agent: Agent, error: unknown): StaysWhy => {
    if (!(error instanceof UnsavedWorkError) || error.reason === undefined) return { why: (error as Error).message };
    const holder = error.sessionId === agent.sessionId ? undefined : agents.get(error.sessionId);
    return holder === undefined ? { why: error.reason } : naming('', holder, `: ${error.reason}`);
  };

  /**
   * Why a remove ask holds `agent` back for itself, or null: it is still running, or an agent it started that `batch`
   * leaves out is. `all` is the board's agents, listed once per ask or decision.
   */
  const ownHold = (agent: Agent, batch: ReadonlySet<string>, all: readonly Agent[]): StaysWhy | null => {
    const running = stillRunning(agent);
    if (running !== null) return { why: running };
    const child = all.find((each) => each.spawnedBy === agent.sessionId && each.endedAt === null && !batch.has(each.sessionId));
    return child === undefined ? null : naming('', child, ', an agent it started, is still running');
  };

  /**
   * What a Delete of `agent` takes first, with what each is to it: its reviewers, and, for a huddle's chat, the huddle's
   * helpers. `all` is the board's agents.
   */
  const goesWith = (agent: Agent, all: readonly Agent[]): { agent: Agent; as: string }[] => [
    ...all.filter((each) => each.reviewOf === agent.sessionId).map((each) => ({ agent: each, as: 'reviewer' })),
    ...(agent.huddleChat ? helpersOf(all, agent.sessionId).filter((each) => each.reviewOf !== agent.sessionId).map((each) => ({ agent: each, as: 'helper' })) : []),
  ];

  /**
   * Why a remove ask holds `agent` back unless the user ticks it, or null: it is held for itself (`ownHold`),
   * or one that goes with it (a reviewer of it, a helper of its huddle) is. A Delete takes those first, so one `batch`
   * leaves out would go with it, and one in `batch` held back may stay, which keeps `agent` too.
   */
  const heldBack = (agent: Agent, batch: ReadonlySet<string>, all: readonly Agent[]): StaysWhy | null => {
    const own = ownHold(agent, batch, all);
    if (own !== null) return own;
    for (const { agent: other, as } of goesWith(agent, all)) {
      if (!batch.has(other.sessionId)) return naming(`its ${as} `, other, ' would go with it');
      if (ownHold(other, batch, all) !== null) return naming(`its ${as} `, other, ' is held back');
    }
    return null;
  };

  /**
   * What the user allowed of `requesterId`'s remove ask, removed: each tile checked again as it is now (still
   * there, still one the requester reaches, and held back only if the user ticked it), then deleted as the user's own
   * Delete takes it, never forced. Reviewers and a huddle's helpers first, as a Delete of the tile they review, or of
   * their huddle's chat, would take them anyway. A tile whose reviewer or helper in the ask stayed, stays: its Delete
   * would take the one the user kept. One whose reviewer or helper the ask left out takes it along (the user ticked it,
   * told so), unforced: one with unsaved work keeps them both.
   */
  const removeAllowed = async (requesterId: string, tiles: readonly RemoveAskTile[], end: RemoveAskEnd): Promise<RemoveAskResult> => {
    if (end === null) return keptAll(tiles, 'denied', 'the ask ended before the user answered: the board is stopping');
    if (end === 'timed-out') return keptAll(tiles, 'timed-out', 'no answer came');
    if (!end.allow) return keptAll(tiles, 'denied', 'the user denied it');
    // Checked as it is now: its session may have ended while it waited.
    const requester = agents.get(requesterId);
    if (requester === undefined || !mayOrchestrate(requesterId)) return keptAll(tiles, 'allowed', 'the orchestrator may not orchestrate now');
    const me = asOrchestrator(requester);
    const ticked = new Set(end.include);
    const batch = new Set(tiles.map((tile) => tile.sessionId));
    const all = agents.list();
    // Those that go with another's Delete go first: reviewers, and helpers of a huddle whose chat is there.
    const chats = new Set(all.filter((each) => each.huddleChat).map((each) => each.sessionId));
    const goesFirst = new Set(all.filter((each) => each.reviewOf != null || (each.huddle !== null && chats.has(each.huddle))).map((each) => each.sessionId));
    const result: RemoveAskResult = { outcome: 'allowed', removed: [], kept: [] };
    const order = [...tiles].sort((a, b) => Number(goesFirst.has(b.sessionId)) - Number(goesFirst.has(a.sessionId)));
    for (const tile of order) {
      const agent = agents.get(tile.sessionId);
      if (agent === undefined) {
        result.kept.push({ sessionId: tile.sessionId, name: tile.name, why: 'it was gone already' });
        continue;
      }
      const taken = goesWith(agent, all).filter((each) => agents.get(each.agent.sessionId) !== undefined);
      const why = (() => {
        try {
          checkAskable(me, agent);
        } catch (error) {
          return { why: (error as Error).message };
        }
        const held = heldBack(agent, batch, all);
        if (held !== null && !ticked.has(agent.sessionId)) return ledBy('held back: ', held);
        const stays = taken.find((each) => batch.has(each.agent.sessionId));
        return stays === undefined ? undefined : naming(`its ${stays.as} `, stays.agent, ' stays, and its Delete would take it');
      })();
      if (why !== undefined) {
        result.kept.push({ sessionId: agent.sessionId, name: agent.name, ...why });
        continue;
      }
      try {
        // Its reviewers and helpers unforced: one the ask left out goes with it only if it has no unsaved work.
        await options.deleteAgent(agent.sessionId, `the user's remove, as orchestrator ${requester.name} asked (agent:${requester.sessionId})`, false);
        result.removed.push({ sessionId: agent.sessionId, name: agent.name });
        record(me, 'remove', { on: agentTarget(agent), detail: 'the user allowed it' });
      } catch (error) {
        result.kept.push({ sessionId: agent.sessionId, name: agent.name, ...failedWhy(agent, error) });
      }
      // One the ask left out goes first, so it may be gone even if the tile it goes with refused: say so either way.
      for (const { agent: other } of taken) if (agents.get(other.sessionId) === undefined) result.removed.push({ sessionId: other.sessionId, name: other.name });
    }
    // In the order asked, as the prompt listed them; a reviewer or helper the ask left out, at the end.
    const at = new Map(tiles.map((tile, index) => [tile.sessionId, index]));
    const place = (sessionId: string) => at.get(sessionId) ?? tiles.length;
    result.removed.sort((a, b) => place(a.sessionId) - place(b.sessionId));
    result.kept.sort((a, b) => place(a.sessionId) - place(b.sessionId));
    return result;
  };

  /**
   * Runs `act` as `me` doing `action`, and logs it done or refused, with what `entry` holds by then (a spawn's agent
   * is its result).
   */
  const logged = async <T,>(me: Actor, action: OrchestratorAction, entry: Entry, act: () => Promise<T> | T): Promise<T> => {
    let result: T;
    try {
      result = await act();
    } catch (error) {
      record(me, action, entry, (error as Error).message);
      throw error;
    }
    record(me, action, entry);
    return result;
  };

  /**
   * Presses Enter on the message typed at `to`'s prompt and never sent, for an orchestrator that may steer it, as the
   * tile's Send does: a turn that starts is waited for as a send's is. Refused while the user is typing there.
   */
  const submitUnsent = async (me: Orchestrator, to: Agent): Promise<OrchestratorSent> => {
    awaitingTurn.add(to.sessionId);
    const reached = me.agent === null ? undefined : options.answering?.(me.agent.sessionId, to.sessionId);
    let submitted: Awaited<ReturnType<AgentHost['sendUnsent']>>;
    try {
      submitted = await agents.sendUnsent(to.sessionId, false);
    } catch (error) {
      awaitingTurn.delete(to.sessionId);
      throw error;
    }
    const { sent } = submitted;
    if (!sent.started) {
      awaitingTurn.delete(to.sessionId);
      throw invalidParams(`${to.name}'s unsent message was not sent (${sent.why}): it is still at its prompt. Try \`submit: true\` (--submit) again, or \`clear: true\` (--clear)`);
    }
    reached?.();
    return sentTo(to, me.agent, 'started');
  };

  /**
   * What `orchestrator.send` answers: `to` as it is now, and how the send went. Its orchestrator (`sender`) answered it
   * once its turn started, so its flag is seen to; not by a message still queued, which answers nothing yet.
   */
  const sentTo = (to: Agent, sender: Agent | null, delivery: SendDelivery): OrchestratorSent => {
    if (delivery === 'started' && to.flag !== null && sender !== null && flagLeadOf(to) === sender.sessionId) return { ...agents.clearFlag(to.sessionId), delivery };
    return { ...agents.get(to.sessionId)!, delivery };
  };

  /** A spawn's or send's text, refused unless an orchestrator may type it (`orchestratorTextRefusal`). */
  const checkText = (text: string) => {
    const why = orchestratorTextRefusal(text);
    if (why !== undefined) throw invalidParams(`an orchestrator may not send this text: ${why}`);
  };

  /**
   * Sends `text` to `to` for `me` under `key` (`askedKey` if its sender chose it): kept for after its turn, or typed now,
   * or woken with it. A key the outbox knows already (a daemon since restarted) answers how that one stands.
   */
  /** Refusals of a send whose text was typed and stands unsent at the agent's prompt: made again, it would go in twice. */
  const leftAtPrompt = new WeakSet<Error>();
  const sendNow = async (me: Orchestrator, to: Agent, text: string, key: string, askedKey: string | undefined): Promise<OrchestratorSent> => {
    /** Sent before under its key, by a daemon since restarted: that one stands, and nothing is typed again. */
    const standing = (duplicate: 'waiting' | 'delivered'): OrchestratorSent => ({
      ...sentTo(to, me.agent, duplicate === 'delivered' ? 'started' : 'queued-after-turn'),
      duplicate,
    });
    const before = askedKey === undefined ? undefined : agents.deliveryOf(askedKey, to.sessionId);
    if (before === 'elsewhere') throw invalidParams(`key ${askedKey} was already used for a message to another agent`);
    if (before !== undefined) return standing(before);
    const plan = checkSendable(to, text);
    // A message an agent sent lets the receiver answer it (an answer opens nothing back). Not its own crew, which
    // answers in its turn's last message. The Captain hears from leads all over the board: it is told who each
    // message is from, as it can answer any of them.
    const sender = me.agent;
    const opens = sender !== null && !inCrewOf(sender, to.spawnedBy);
    const hint = sender !== null && opens && to.master ? sendTrailer(sender.name, refOf(sender)) : '';
    // Who sent it heads it (ADR-0023), as the receiver's transcript holds it as the user's: a reply when it answers
    // a message from the receiver, or its crew member's flag or question.
    const answers =
      sender !== null && (repliesTo(sender.sessionId, to.sessionId) || (to.flag?.to === 'orchestrator' && flagLeadOf(to) === sender.sessionId));
    const typed =
      sender === null ? `${text}${hint}` : markSender(answers ? 'reply' : 'send', sender.name, refOf(sender), `${text}${hint}`, key);
    // An agent is busy much of the time, and what it is sent is mostly news for it: kept until its turn ends,
    // never typed into that turn, so its end is never taken for the reply's. Sent between turns while
    // others still wait for it, it goes behind them.
    // Each step of its delivery is logged with a time, by a short id and its length: never what it says, which
    // may be secret.
    const logSend = sendTrail(options.log, to.sessionId, text.length);
    // One that never arrives goes back to the agent that sent it, never to the user, who didn't. Sending again
    // says what a lost one said: a notice still waiting that one to the same agent was lost goes. It goes even if
    // this send is then refused (the agent can't be woken, or no turn starts on it): the refusal tells the sender.
    const fromAgent = sender?.sessionId;
    if (fromAgent !== undefined) agents.dropNotices(fromAgent, to.sessionId);
    // Kept until the agent's turn ends, or the user at its prompt has sent or cleared what they typed there and
    // stopped typing: then typed as a message of its own, never run into theirs.
    const reached = fromAgent === undefined ? undefined : options.answering?.(fromAgent, to.sessionId);
    const sent = await deliverSend(
      agents,
      to,
      plan.do === 'after-turn',
      typed,
      logSend,
      {
        ...(fromAgent === undefined ? {} : { from: fromAgent }),
        typing: () => awaitingTurn.add(to.sessionId),
        settled: (started) => {
          if (!started) awaitingTurn.delete(to.sessionId);
          else {
            reached?.();
            if (sender !== null && opens) replies.open(to.sessionId, sender.sessionId);
          }
        },
        answering: () => awaitingTurn.add(to.sessionId),
        unanswered: () => awaitingTurn.delete(to.sessionId),
      },
      key,
    );
    if ('duplicate' in sent) return standing(sent.duplicate);
    if ('unsent' in sent) {
      // Typed, but no turn started on it: never a success, and nothing to wait for.
      const next =
        me === undefined
          ? 'The user is flagged to send or clear it'
          : `Send it with \`send\` and \`submit: true\` (\`agent-board send ${refOf(to)} --submit\`), or clear it with \`clear: true\` (\`--clear\`)`;
      const refusal = invalidParams(`${to.name}: your message was typed at its prompt but not sent (${sent.unsent}). ${next}`);
      leftAtPrompt.add(refusal);
      throw refusal;
    }
    const kept = sent.delivery === 'queued-after-turn' || sent.delivery === 'queued-while-typing';
    if (!kept) reached?.(sent.delivery === 'started' ? undefined : key);
    if (!kept && sender !== null && opens) replies.open(to.sessionId, sender.sessionId);
    return { ...sentTo(to, sender, sent.delivery), typed };
  };

  /**
   * The plan for a send of `text` to `to` (`planMessage`), refusing it unless a send could deliver it: its text, and an
   * agent not ended or waiting on the user (`sendTargetOf`). A busy agent, mid-turn or with messages waiting for its
   * turn to end, keeps it until then.
   */
  const checkSendable = (to: Agent, text: string): MessagePlan => {
    checkText(text);
    const plan = planMessage(sendTargetOf(to), MESSAGE_RULES.send);
    if (plan.do === 'refuse') throw invalidParams(plan.reason);
    return plan;
  };

  const notifyWaiters = () => {
    for (const waiter of waiters) waiter.check();
  };

  /** The file `path` in the agent's worktree, read as text, refusing one outside it once links are followed. */
  const readWorktreeFile = (agent: Agent, path: string): { text: string; path: string } => {
    const root = realpathSync(agent.worktree);
    let real: string;
    try {
      real = realpathSync(isAbsolute(path) ? path : resolve(root, path));
    } catch {
      throw invalidParams(`${agent.name} has no file ${path}`);
    }
    if (real !== root && !real.startsWith(`${root}${sep}`)) throw invalidParams(`${path} is outside ${agent.name}'s worktree`);
    const stats = statSync(real);
    if (!stats.isFile()) throw invalidParams(`${path} is not a file`);
    if (stats.size > MAX_ORCHESTRATOR_READ_BYTES) {
      throw invalidParams(`${path} is ${stats.size} bytes; at most ${MAX_ORCHESTRATOR_READ_BYTES} are read`);
    }
    const buffer = Buffer.alloc(stats.size);
    const fd = openSync(real, 'r');
    try {
      readSync(fd, buffer, 0, stats.size, 0);
    } finally {
      closeSync(fd);
    }
    return { text: buffer.toString('utf8'), path: relative(root, real) };
  };

  const notOrchestrating = (sessionId: string): string => {
    const name = sessionCaller(options, sessionId)?.name ?? 'This session';
    return `${name}'s session has ended: only an agent's own live session acts on other agents`;
  };

  return {
    access: {
      caller: orchestrator,
      logged,
      madeByCrew: (me, madeBy) => me.agent === null || inCrewOf(me.agent, madeBy),
      mayOrchestrate,
      mayTakeOver(me, madeBy) {
        if (me.agent === null || madeBy === null) return false;
        const maker = agents.get(madeBy);
        return maker === undefined || takeOverRefusal(maker) === undefined;
      },
    },
    logActivity: record,
    mayOrchestrate,
    actsForUser,

    checkHandoffTarget(from, to) {
      checkSteerable(asOrchestrator(agentNamed(agents, from)), agentNamed(agents, to));
    },
    notOrchestrating,

    refused(sessionId, method, params, reason) {
      const action = loggedAction(method, params);
      const caller = sessionCaller(options, sessionId);
      if (action === undefined || caller === undefined) return;
      record({ sessionId: caller.tileId, name: caller.name }, action, { detail: askedText(params) }, reason);
    },

    crewNews(sessionId, kind, detail, gate) {
      crewEvents.crewNews(sessionId, kind, detail, gate);
      notifyWaiters();
    },

    onPullRequestsRead(sessionId, own, first) {
      crewEvents.pullRequestsRead(sessionId, own, first);
      notifyWaiters();
    },

    onEvent(event) {
      if (event.type === 'agent.updated') {
        if (awaitingTurn.has(event.agent.sessionId) && (event.agent.endedAt !== null || TURN_STATES.has(event.agent.state))) {
          awaitingTurn.delete(event.agent.sessionId);
        }
        if (event.agent.messagesWaiting > 0) agents.deliverAfterTurn(event.agent.sessionId);
        crewEvents.observe(event.agent);
        notifyWaiters();
      } else if (event.type === 'agent.removed') {
        awaitingTurn.delete(event.sessionId);
        replies.forget(event.sessionId);
        crewEvents.forget(event.sessionId);
        notifyWaiters();
      }
    },

    close() {
      for (const waiter of waiters) waiter.finish(true);
    },

    handlers<Context extends BoardConnection>(): RpcHandlers<OrchestratorMethods, Context> {
      const own: RpcHandlers<OrchestratorMethods, Context> = {
        'orchestrator.spawn': async (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.spawn', p, connection);
          const entry: Entry = { detail: askedText(p) };
          return logged(me, 'spawn', entry, async () => {
            const prompt = optionalStringParam(p, 'prompt') ?? '';
            const harness = optionalStringParam(p, 'harness') ?? 'claude';
            if (!HARNESSES.includes(harness as Harness)) throw invalidParams(`harness must be ${HARNESSES.join(' or ')}`);
            const role = optionalStringParam(p, 'role');
            const ruled = huddleRulePlace(me, p, role);
            // A helper the rule puts in a huddle sits with its chat, whatever zone is asked: it is on the huddle's board.
            const asksZone = optionalStringParam(p, 'zoneId');
            const zoneId = ruled?.kind === 'helper' ? (agents.get(ruled.huddle)?.zoneId ?? asksZone ?? me.zoneId) : (asksZone ?? me.zoneId);
            if (zoneId === null) throw invalidParams(`${me.agent === null ? 'you have' : 'your tile is in'} no zone: name the zone to start the agent in`);
            const zone = options.zones().find((each) => each.id === zoneId);
            if (zone === undefined) throw invalidParams(`no zone ${zoneId}`);
            entry.detail = `${harness} in ${zone.name}${prompt.trim() === '' ? '' : `: ${prompt.trim()}`}`;
            // Zones are logical groups: an agent starts agents in any of them.
            checkText(prompt);
            // The agent works in the repo it is given, whatever zone it sits in; else in the zone's own.
            const repo = optionalStringParam(p, 'repo');
            if (repo !== undefined && !isAbsolute(repo)) throw invalidParams(`repo path must be absolute, got ${repo}`);
            const askedBase = optionalStringParam(p, 'baseBranch');
            const edgesParam = p.edges === undefined ? undefined : oneOf(p, 'edges', ['auto', 'manual'] as const);
            if (edgesParam !== undefined && askedBase === undefined) throw invalidParams('--edges joins a reviewer to the agent whose branch it reviews: give --base');
            if (askedBase !== undefined && (repo ?? zone.repoRoot ?? zone.defaultRepo) === null) throw invalidParams(`${zone.name} has no repo to cut a branch from`);
            // A base named here is checked whoever names it, the user's own command too. So is a repo the daemon names in a
            // start of its own (a flow's, a review round's): it is the one an agent works in.
            // With a base agent, `new` may have filled in the repo that agent works in: not one the user named.
            const usersStart = me.agent === null && connection.daemonItself !== true;
            const byUser = usersStart && p.baseAgent === undefined;
            const agentsRepo = connection.daemonItself === true && repo !== undefined;
            const used: SpawnUsed = { template: null, sessionId: startsAs(p), byUser, usersStart, agentsRepo, ...(askedBase === undefined && !agentsRepo ? {} : { repoConfig: true }) };
            const asked: SpawnAgentParams = {
              zoneId,
              harness: harness as Harness,
              model: optionalStringParam(p, 'model'),
              effort: optionalStringParam(p, 'effort') as Effort | undefined,
              role,
              noTemplate: optionalBooleanParam(p, 'noTemplate'),
              template: optionalStringParam(p, 'template'),
              name: startNameParam(p, 'name'),
              ...(repo === undefined ? {} : { repo: { path: repo } }),
              branch: optionalStringParam(p, 'branch'),
              baseBranch: askedBase,
              issueId: optionalStringParam(p, 'issueId'),
              issueAsTyped: optionalBooleanParam(p, 'issueAsTyped'),
              purpose: optionalStringParam(p, 'description'),
              huddleChat: ruled === undefined ? optionalBooleanParam(p, 'huddleChat') : ruled.kind === 'huddle' ? true : undefined,
              // Checked as the agent starts: implementer or lead, with huddleChat.
              chatKind: p.chatKind as HuddleChatKind | undefined,
              huddle: ruled === undefined ? optionalStringParam(p, 'huddle') : ruled.kind === 'helper' ? ruled.huddle : undefined,
              ...(ruled?.kind === 'solo' ? { solo: true } : {}),
              // A reviewer the rule put in another huddle than its starter's still answers to its starter: the agent, or the user.
              ...(ruled?.kind === 'helper' && (me.agent === null || chatOfAgent(me.agent) !== ruled.huddle) ? { reportsToStarter: true } : {}),
              // Checked for its harness as the agent starts.
              launchSettings: agentLaunchSettings(p.launchSettings),
              prompt,
              ...SPAWN_SIZE,
            };
            // Only the daemon's own call (an intake flow's huddle) carries its mark's flag on: no caller's params can.
            const agent = await agents.spawn(hasOwnMark(p) ? withOwnMark(asked) : asked, me.agent?.sessionId, undefined, used);
            if (agent.description !== '') awaitingTurn.add(agent.sessionId);
            entry.on = agentTarget(agent);
            linkReviewer(me, agent, edgesParam);
            return { ...agent, template: used.template };
          });
        },

        'orchestrator.send': async (params, connection) => {
          const p = paramsObject(params);
          const submit = optionalBooleanParam(p, 'submit') === true;
          const clear = optionalBooleanParam(p, 'clear') === true;
          const me = orchestrator('orchestrator.send', p, connection);
          const entry: Entry = { detail: askedText(p) };
          return logged(me, 'send', entry, async (): Promise<OrchestratorSent> => {
            if ((submit && clear) || ((submit || clear) && p.text !== undefined)) throw invalidParams('give one of text, submit and clear');
            const text = submit || clear ? '' : stringParam(p, 'text');
            const to = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(to);
            checkSteerable(me, to);
            if (clear) return { ...agents.clearUnsent(to.sessionId, false), delivery: 'cleared' };
            if (submit) return submitUnsent(me, to);
            // Its sender's own key, for a retry through a dropped connection, or one of its own: carried in the mark, so
            // the next daemon reads whether a message typed as the last stopped was taken up before it types it again.
            const askedKey = keyParam(p);
            const key = askedKey ?? newDeliveryKey();
            // Sent again under the same key while the first is under way, or soon after: answered with how it went, its
            // refusal too, once it has gone, so a first left unsent, refused or dropped is never told "queued". One that
            // went is answered as the outbox now has it, delivered since perhaps; one it has no row for (woken with it,
            // or kept until the agent is up) as the first went.
            return byKey('send', askedKey, to.sessionId, () => sendNow(me, to, text, key, askedKey), (first) => {
              const now = agents.deliveryOf(key, to.sessionId);
              const duplicate = now === 'waiting' || now === 'delivered' ? now : first.delivery === 'started' ? 'delivered' : 'waiting';
              const delivery = now === 'delivered' ? 'started' : first.delivery;
              return { ...sentTo(to, me.agent, delivery), ...(first.typed === undefined ? {} : { typed: first.typed }), duplicate };
            }, (error) => error instanceof RpcMethodError && !leftAtPrompt.has(error));
          });
        },

        'orchestrator.wait': async (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.wait', p, connection);
          const ids = p.sessionIds ?? [];
          if (!Array.isArray(ids) || ids.length > MAX_WAIT_AGENTS || !ids.every((id) => typeof id === 'string')) {
            throw invalidParams(`sessionIds must be up to ${MAX_WAIT_AGENTS} agent ids`);
          }
          const crew = optionalBooleanParam(p, 'crew') ?? false;
          if (ids.length === 0 && !crew) throw invalidParams('name the agents to wait on, or wait on your crew');
          for (const id of ids) target(me, id);
          const states = p.states === undefined ? SETTLED_STATES : p.states;
          if (!Array.isArray(states) || states.length === 0 || !states.every(isWaitState)) {
            throw invalidParams(`states must be some of ${WAIT_STATES.join(', ')}`);
          }
          const asked = optionalStringParam(p, 'since');
          const kinds = p.kinds ?? CREW_EVENT_KINDS;
          if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every((kind) => CREW_EVENT_KINDS.includes(kind as CrewEventKind))) {
            throw invalidParams(`kinds must be some of ${CREW_EVENT_KINDS.join(', ')}`);
          }
          if (asked === undefined && crew && ids.length === 0 && crewOf(me).length === 0) throw invalidParams('you have no crew to wait on yet');
          // `now` is as the wait began: what comes while it waits is news.
          const since = asked === 'now' ? crewEvents.cursor() : asked;
          /** The events it hears: its named agents', and its crew's as it was when each happened. */
          const keep = (event: LoggedEvent) =>
            kinds.includes(event.kind) &&
            (ids.includes(event.sessionId) || (crew && (me.agent === null || event.leads.includes(me.agent.sessionId))));
          if (since !== undefined) {
            try {
              crewEvents.after(since, keep);
            } catch (error) {
              throw invalidParams((error as Error).message);
            }
          }
          const any = optionalBooleanParam(p, 'any') ?? false;
          const timeoutMs = Math.min(optionalCountParam(p, 'timeoutMs') ?? DEFAULT_ORCHESTRATOR_WAIT_MS, MAX_ORCHESTRATOR_WAIT_MS);
          return new Promise((resolveWait, rejectWait) => {
            const current = (): Agent[] => {
              const named = (ids as string[]).flatMap((id) => {
                const agent = agents.get(id);
                // Listening for events, a deleted agent's end is the news: it is no failure.
                if (agent === undefined && since !== undefined) return [];
                if (agent === undefined) throw invalidParams(`agent ${id} was deleted`);
                return [agent];
              });
              return crew ? [...named, ...crewOf(me).filter((agent) => !ids.includes(agent.sessionId))] : named;
            };
            const there = (agent: Agent) => {
              // Its turn on a message still waiting for it hasn't begun either; but one waiting on the user (a permission
              // prompt, a question) is there, as what waits for it goes only once the user has answered.
              const onUser = agent.permissions.length > 0 || agent.state === 'needs-permission' || waitsOnUser(agent);
              if (!onUser && (awaitingTurn.has(agent.sessionId) || agent.messagesWaiting > 0)) return false;
              const wanted = states as WaitState[];
              return wanted.includes(crewEvents.waitState(agent)) || (wanted.includes('finished') && agent.workFinishedAt !== null);
            };
            /** The events after `since` it hears. */
            const news = () => {
              const read = crewEvents.after(since!, keep);
              // As clients see them: without the crew each was heard in.
              const events = read.events.map(({ cursor, at, sessionId, name, kind, detail }): CrewEvent => ({ cursor, at, sessionId, name, kind, detail }));
              return { events, cursor: read.cursor, missed: read.missed };
            };
            const answer = (timedOut: boolean) => {
              const heard = since === undefined ? { events: [], cursor: crewEvents.cursor(), missed: false } : news();
              const listed = current();
              if (me.agent !== null) options.heardFinished?.(me.agent.sessionId, listed);
              return { agents: listed, timedOut, ...heard };
            };
            const waiter = {
              check() {
                try {
                  // A message for the caller waits for its turn to end: a long wait would hold it, so the wait ends instead.
                  if (me.agent !== null && (agents.get(me.agent.sessionId)?.messagesWaiting ?? 0) > 0) return waiter.finish(false);
                  if (since !== undefined) {
                    if (news().events.length > 0) waiter.finish(false);
                    return;
                  }
                  const list = current();
                  if (any ? list.some(there) : list.every(there)) waiter.finish(false);
                } catch (error) {
                  waiters.delete(waiter);
                  clearTimeout(timer);
                  rejectWait(error);
                }
              },
              finish(timedOut: boolean) {
                if (!waiters.delete(waiter)) return;
                clearTimeout(timer);
                try {
                  resolveWait(answer(timedOut));
                } catch (error) {
                  rejectWait(error);
                }
              },
            };
            const timer = setTimeout(() => waiter.finish(true), timeoutMs);
            waiters.add(waiter);
            // No one hears a wait whose connection has gone (a CLI its harness stopped): it ends with it.
            connection.closed?.addEventListener('abort', () => waiter.finish(true), { once: true });
            waiter.check();
          });
        },

        'orchestrator.read': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.read', p, connection);
          const agent = target(me, stringParam(p, 'sessionId'));
          const path = optionalStringParam(p, 'path');
          if (path !== undefined) return readWorktreeFile(agent, path);
          const text = agents.finalMessage(agent.sessionId) ?? agent.lastMessage;
          if (text === undefined || text === null) throw invalidParams(`${agent.name} has not finished a turn yet`);
          return { text, path: null };
        },

        'orchestrator.setStatus': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.setStatus', p, connection);
          const entry: Entry = { detail: askedText(p) };
          return logged(me, 'set-status', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            const description = optionalStringParam(p, 'description');
            const descriptionAlone = description !== undefined && ['summary', 'progress', 'character', 'category', 'label', 'waitingOn'].every((key) => p[key] === undefined);
            // Any agent's description, as a rename sets it, with who set it kept for its hover card.
            if (descriptionAlone) return agents.setPurpose(agent.sessionId, description, me.name);
            // Only its own crew's line (the agents it started, and theirs): every other agent's status is its own.
            if (me.agent !== null && !inCrewOf(me.agent, agent.spawnedBy)) {
              throw outOfScope(
                `${agent.name} is not in your crew, and you did not start it: only its own agent, or the orchestrator that started it, sets its status. Its description alone any agent may set (\`agent-board rename ${refOf(agent)} --description …\`)`,
              );
            }
            // Its description with the rest, in one write once every check has passed: a refused line sets none of it.
            return agents.setStatus(
              agent.sessionId,
              {
                summary: optionalStringParam(p, 'summary') ?? null,
                progress: p.progress === undefined ? null : (p.progress as number),
                character: optionalCharacterParam(p),
                category: optionalWorkCategoryParam(p),
                ...(description === undefined ? {} : { purpose: description, purposeBy: me.name }),
              },
              me.agent === null ? null : me.name,
            );
          });
        },

        // Any agent's tile, its own too: names are for the user to read, and the last rename wins.
        'orchestrator.rename': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.rename', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'rename', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            const given = p.name === undefined ? undefined : nameParam(p, 'name');
            const description = optionalStringParam(p, 'description');
            if (given === undefined && description === undefined) throw invalidParams('give a new name, a description, or both');
            // Its own name again changes nothing, and logs nothing as done; another case of it is a rename.
            if (given === agent.name && description === undefined) throw invalidParams(`${agent.name} is already called that`);
            const name = given === agent.name ? undefined : given;
            // The agent itself: kept as by itself, so its hover card says so.
            const by = agent.sessionId === me.agent?.sessionId ? null : me.name;
            if (name !== undefined) {
              checkNewName(agent, name);
              entry.detail = `${agent.name} → ${name}`;
            }
            if (description !== undefined) {
              entry.detail = [entry.detail, `description: ${description === '' ? '(cleared)' : description}`].filter((part) => part !== '').join('; ');
              agents.setPurpose(agent.sessionId, description, by);
            }
            return name === undefined ? agents.get(agent.sessionId)! : agents.setName(agent.sessionId, name, by);
          });
        },

        'orchestrator.interrupt': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.interrupt', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'interrupt', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            return agents.interrupt(agent.sessionId, actedBy(me, 'interrupt'));
          });
        },

        'orchestrator.setEffort': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.setEffort', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'effort', entry, async () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            const effort = oneOf(p, 'effort', EFFORTS);
            entry.detail = effort;
            return agents.setEffort(agent.sessionId, effort);
          });
        },

        // Its own tile too: pinning changes only how the board shows it, as the user's Keep open does.
        'orchestrator.pinExpanded': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.pinExpanded', p, connection);
          if (typeof p.pinned !== 'boolean') throw invalidParams('pinned must be a boolean');
          const pinned = p.pinned;
          const entry: Entry = { detail: '' };
          return logged(me, pinned ? 'pin-expanded' : 'unpin-expanded', entry, async () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            return agents.setPinnedExpanded(agent.sessionId, pinned);
          });
        },

        'orchestrator.setWatches': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.setWatches', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'watches', entry, async () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            if (options.huddleWatches === undefined) throw invalidParams('this board has no huddle watches');
            // A huddle's chat sets its own huddle's watches too, as the user would on its tile.
            const chatId = options.huddleWatches.set(agent.sessionId, { watches: p.watches as HuddleWatchChange['watches'], everyMinutes: p.everyMinutes as HuddleWatchChange['everyMinutes'], nextRound: p.nextRound as boolean | undefined });
            const chat = agentNamed(agents, chatId);
            entry.detail = chat.watch === undefined ? '' : watchesSummary(chat.watch.settings);
            return { agent: chat };
          });
        },

        'orchestrator.setNewAgentsOn': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.setNewAgentsOn', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'new-agents-on', entry, async () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            if (options.huddleChats === undefined) throw invalidParams('this board has no huddles');
            const on = oneOf(p, 'on', NEW_AGENTS_ON);
            entry.detail = on;
            // Any agent sets any huddle's, as the user would in its ⋯ menu; a huddle's chat or helper its own.
            return { agent: options.huddleChats.setNewAgentsOn(agent.sessionId, on) };
          });
        },

        'orchestrator.giveRole': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.giveRole', p, connection);
          const sendTemplate = optionalBooleanParam(p, 'sendTemplate') === true;
          const entry: Entry = { detail: '' };
          return logged(me, 'role', entry, async (): Promise<GivenRole> => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            const role = p.role === null ? null : stringParam(p, 'role');
            entry.detail = `${role ?? 'no role'}${sendTemplate ? ', with its template' : ''}`;
            const itself = agent.sessionId === me.agent?.sessionId;
            // Its own tile's role is its own to say, as its status is; any other agent's is steering that agent.
            if (!itself) checkSteerable(me, agent);
            // A message to itself would be typed into its own turn: it reads its role's template with `roles` instead.
            if (itself && sendTemplate) throw invalidParams('a role template is sent to another agent, never to yourself: read yours with `agent-board roles`');
            // Only when asked: a role can always change without a word to the agent.
            if (!sendTemplate) return agents.setRole(agent.sessionId, role);
            if (role === null) throw invalidParams('taking the role away sends no template: give a role to send its template');
            const template = agents.roleTemplate(agent.sessionId, role, options.crewReview?.(agent.sessionId));
            // Refused before the role changes: a template that can't be sent leaves the agent as it was.
            if (template !== '') checkSendable(agent, template);
            const given = agents.setRole(agent.sessionId, role);
            if (template === '') return { ...given, template: 'none' };
            // Sent as any message from this caller is, with its checks, its sender's heading and its own log line.
            const send = { ...(typeof p.token === 'string' ? { token: p.token } : {}), sessionId: agent.sessionId, text: template };
            try {
              const { delivery } = await own['orchestrator.send'](send, connection);
              // A message's text is never a clear.
              return { ...agents.get(agent.sessionId)!, template: delivery as Exclude<SendDelivery, 'cleared'> };
            } catch (error) {
              if (!(error instanceof RpcMethodError)) throw error;
              throw new RpcMethodError(error.code, `${given.name} has the role now, but its template wasn't sent: ${error.message}`);
            }
          });
        },

        'orchestrator.continueOnCredits': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.continueOnCredits', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'continue', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            return agents.continueOnCredits(agent.sessionId, actedBy(me, 'continue'));
          });
        },

        'orchestrator.restart': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.restart', p, connection);
          const entry: Entry = { detail: '' };
          // A plain restart of a paused agent wakes it: logged as what it did.
          const paused = typeof p.sessionId === 'string' && agents.get(p.sessionId)?.state === 'hibernated' && p.fresh !== true;
          return logged(me, paused ? 'wake' : 'restart', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            const fresh = optionalBooleanParam(p, 'fresh') === true;
            const prompt = optionalStringParam(p, 'prompt');
            if (prompt !== undefined && !fresh) throw invalidParams('a prompt needs fresh: a restart that carries on its conversation takes none');
            if (fresh) {
              entry.detail = `fresh${prompt === undefined || prompt.trim() === '' ? '' : `: ${prompt.trim()}`}`;
              if (prompt !== undefined) checkText(prompt);
            }
            const anew = fresh ? { prompt: prompt === undefined || prompt.trim() === '' ? undefined : prompt } : undefined;
            // Never forced: a busy shell is the user's to end. New launch settings restart a live agent too.
            if (p.launchSettings !== undefined) {
              entry.detail = [entry.detail, 'with new launch settings'].filter(Boolean).join(', ');
              return agents.restartWith(agent.sessionId, agentLaunchSettings(p.launchSettings), actedBy(me, 'restart'), false, anew);
            }
            return agents.resume(agent.sessionId, actedBy(me, 'restart'), false, anew);
          });
        },

        'orchestrator.pause': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.pause', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'pause', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            return agents.pause(agent.sessionId, me.agent === null ? null : me.sessionId, actedBy(me, 'pause'));
          });
        },

        'orchestrator.wake': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.wake', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'wake', entry, () => {
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            const key = keyParam(p);
            // Tried again under its key, its connection dropped: answered with how the first went, never woken twice.
            return byKey(
              'wake',
              key,
              agent.sessionId,
              async () => {
                if (agent.state !== 'hibernated' && agent.state !== 'stopped-by-restart') {
                  throw invalidParams(`${agent.name} is not paused or stopped by a restart`);
                }
                // Never forced: the pane of an agent paused, or stopped by a restart, drops into no shell.
                return agents.resume(agent.sessionId, actedBy(me, 'wake'), false);
              },
              (first) => agents.get(first.sessionId) ?? first,
            );
          });
        },

        'orchestrator.handover': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.handover', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'handover', entry, () => {
            // `from` may be an orchestrator since removed, whose crew is still on the board (`Agent.orphanedFrom`).
            const fromId = stringParam(p, 'from');
            const live = agents.get(fromId);
            const removed = live === undefined ? agents.removedOrchestrator(fromId) : undefined;
            const from = live ?? removed;
            if (from === undefined) throw invalidParams(`no agent ${fromId}, and no removed orchestrator whose crew is still on the board`);
            const to = agentNamed(agents, stringParam(p, 'to'));
            entry.on = agentTarget(from);
            entry.detail = `to ${to.name} (agent:${to.sessionId})`;
            if (from.sessionId === to.sessionId) throw invalidParams('give two different orchestrators');
            if (!mayOrchestrate(to.sessionId)) throw invalidParams(notOrchestrating(to.sessionId));
            // Never to one below an agent it would get: that agent would then lead the agent that leads it, and the
            // crew's chain would come back on itself.
            const handed = new Set(agents.list().filter((agent) => inCrewToHand(agent, from.sessionId) && agent.sessionId !== to.sessionId).map((agent) => agent.sessionId));
            if (chainUp(to.spawnedBy, (id) => agents.get(id)?.spawnedBy).some((id) => handed.has(id))) {
              throw invalidParams(`${to.name} is in ${from.name}'s crew, below an agent it would get: hand ${from.name}'s crew to an orchestrator outside it, or to one ${from.name} started`);
            }
            // What moves is the crew alone, agents an agent started: `from` and the taker may be the user's own, as the
            // Captain is. Handed to one the user started by hand, each crew member's needs-you comes to that agent, typed
            // at its prompt once it is ready for it (`crew-flags.ts`), never while the user types there.
            if (me.agent !== null) {
              const mine = me.agent.sessionId;
              if (mine === to.sessionId) {
                const refusal = live === undefined ? undefined : takeOverRefusal(live);
                if (refusal !== undefined) throw outOfScope(refusal);
              } else if (mine !== from.sessionId) throw outOfScope('an agent hands over only its own crew, or takes over one whose session has ended');
            }
            const moved = handOverRows(from.sessionId, to.sessionId);
            for (const id of moved.crew) agents.announce(id);
            for (const id of moved.edges) {
              const edge = options.flowEdges.get(id);
              if (edge !== undefined) options.broadcast({ type: 'flowEdge.updated', edge });
            }
            const crew = moved.crew.map((id) => agents.get(id)).filter((agent) => agent !== undefined);
            const { made } = moved;
            entry.detail = `${entry.detail}: ${crew.length} agent${crew.length === 1 ? '' : 's'} and ${made} thing${made === 1 ? '' : 's'} on the board`;
            return { crew, made };
          });
        },

        'orchestrator.close': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.close', p, connection);
          const entry: Entry = { detail: '' };
          const remove = p.remove === true;
          return logged(me, remove ? 'remove' : 'close', entry, async () => {
            optionalBooleanParam(p, 'remove');
            const agent = agentNamed(agents, stringParam(p, 'sessionId'));
            entry.on = agentTarget(agent);
            checkSteerable(me, agent);
            // First, as it may wait on GitHub: who goes along, and whether each may, is looked at after.
            if (me.agent !== null) await keepSecurityReviews(agent, remove ? 'removing' : 'closing');
            if (!remove) {
              // Closing takes the tile off the board: one the user started by hand goes only if they say so.
              if (me.agent !== null && startedByHand(agent)) {
                throw outOfScope(
                  `${agent.name} was started by the user: closing it would take it off the board. Ask the user to remove ` +
                    'it instead (agent-board close <ref…> --remove --ask, or ask_to_remove): they allow or deny it.',
                );
              }
              // Its reviewers go with it: never one the user started by hand.
              for (const reviewer of agents.list().filter((each) => each.reviewOf === agent.sessionId)) {
                if (me.agent !== null && startedByHand(reviewer)) {
                  throw outOfScope(
                    `${agent.name} has a reviewer the user started (${reviewer.name}): closing it would take that off the ` +
                      'board too. Ask the user to remove it instead (agent-board close <ref…> --remove --ask, or ask_to_remove).',
                  );
                }
              }
              // A huddle's chat closes its helpers with it (but its reviewers, above): only ones you started yourself.
              const helpers = helpersOf(agents.list(), agent.sessionId).filter((each) => each.reviewOf !== agent.sessionId && !startedBy(me, each));
              if (me.agent !== null && helpers.length > 0) {
                throw outOfScope(
                  `${agent.name} is a huddle's chat with a helper you did not start (${helpers.map((each) => each.name).join(', ')}): ` +
                    'closing it would take that off the board too. Ask the user to remove it instead (agent-board close <ref…> ' +
                    '--remove --ask, or ask_to_remove): they allow or deny it, and its helpers with it.',
                );
              }
              const kept = await options.closeAgent(agent.sessionId, actedBy(me, 'close'));
              if (kept !== null) entry.detail = `kept its worktree and branch: ${kept.why}`;
              return kept;
            }
            // The user's side removes any agent, as the user does in the app; never forced, so unsaved work stands.
            if (me.agent === null) {
              await options.deleteAgent(agent.sessionId, actedBy(me, 'remove'));
              return null;
            }
            // Removing an agent removes its reviewers first, and a huddle's chat its helpers. Each of these, and the agent,
            // that `me` did not start goes unasked only when nothing would be lost (`unaskedRefusal`); else the user decides.
            const unasked = (all: readonly Agent[]) => takenByRemove(agent, all).filter((each) => !startedBy(me, each.agent));
            // A command one of them, or of their crews, left running may not show: the process table is read first.
            const before = agents.list();
            const looked = unasked(before);
            const mayRun = before.filter((each) => each.endedAt === null && looked.some((one) => one.agent.sessionId === each.sessionId || inCrewOf(one.agent, each.spawnedBy)));
            await agents.lookForCommands(mayRun.map((each) => each.sessionId));
            const all = agents.list();
            const checked = unasked(all);
            for (const each of checked) {
              const why =
                unfinishedRefusal(each.agent, all) ??
                (options.inReview(each.agent.sessionId) ? 'its review is not in yet' : await options.unsavedWork(each.agent));
              if (why !== undefined) throw outOfScope(unaskedRefusal(agent, each, why));
            }
            // Each is looked at once more just before it goes, after git was asked and the ones before it went: a message
            // may have started a turn meanwhile.
            const recheck = (now: Agent) => {
              const each = checked.find((one) => one.agent.sessionId === now.sessionId);
              const why = each === undefined ? undefined : (unfinishedRefusal(now, agents.list()) ?? (options.inReview(now.sessionId) ? 'its review is not in yet' : undefined));
              if (why !== undefined) throw outOfScope(unaskedRefusal(agent, { ...each!, agent: now }, why));
            };
            // A reviewer it didn't start is checked again for unsaved work as it goes; its own go forced, as before.
            await options.deleteAgent(agent.sessionId, actedBy(me, 'remove'), !checked.some((each) => each.as === 'reviewer'), recheck);
            return null;
          });
        },

        'orchestrator.askRemove': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.askRemove', p, connection);
          const entry: Entry = { detail: '' };
          let asked: Agent[] = [];
          return logged(me, 'ask-remove', entry, async () => {
            const timeoutMs = optionalCountParam(p, 'timeoutMs');
            const ids = p.sessionIds;
            if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw invalidParams('sessionIds must be a list of agent session ids');
            entry.detail = `${ids.length} tile${ids.length === 1 ? '' : 's'}`;
            // The user's side removes them itself, as the user does: there is no one else to ask.
            if (me.agent === null) throw invalidParams('you act for the user: remove them with close --remove, which asks no one');
            if (ids.length === 0) throw invalidParams('name at least one agent to remove');
            if (ids.length > MAX_REMOVE_ASK_TILES) throw invalidParams(`ask to remove at most ${MAX_REMOVE_ASK_TILES} tiles at once; this names ${ids.length}`);
            if (new Set(ids).size !== ids.length) throw invalidParams('name each agent once');
            // Any tile but its own, the user's too: the user decides, so no agent removes one of theirs by itself.
            asked = (ids as string[]).map((id) => agentNamed(agents, id));
            for (const agent of asked) checkAskable(me, agent);
            if (asked.length === 1) entry.on = agentTarget(asked[0]!);
            entry.detail = `${asked.map((agent) => agent.name).join(', ')}`;
            const batch = new Set(asked.map((agent) => agent.sessionId));
            const all = agents.list();
            const tiles = asked.map((agent) => ({ sessionId: agent.sessionId, name: agent.name, held: heldBack(agent, batch, all)?.why ?? null }));
            const requester = me.agent;
            const ms = Math.min(timeoutMs ?? DEFAULT_ASK_WAIT_MS, MAX_ASK_WAIT_MS);
            // Without waiting, or once the call stops waiting, the ask stays up and its answer is told as a message.
            const signal = optionalBooleanParam(p, 'detached') === true ? undefined : (connection.closed ?? new AbortController().signal);
            return options.removeAsks.ask(requester.sessionId, tiles, ms, (end) => removeAllowed(requester.sessionId, tiles, end), signal);
          });
        },

        'orchestrator.addEdge': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.addEdge', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'add-edge', entry, () => {
            const from = edgeEnd(me, stringParam(p, 'from'), 'from');
            const to = agentNamed(agents, stringParam(p, 'to'));
            entry.on = agentTarget(to);
            entry.detail = `from ${from.name}, carrying ${typeof p.payload === 'string' ? p.payload : 'final-message'}`;
            edgeEnd(me, to.sessionId, 'to');
            // Made as the user makes one, but never paused, and never approved: a gate or script waits for the user.
            const { payload, path, trigger, conditions, deliverAs } = p;
            const edge = options.flowEdges.create(
              { from: from.sessionId, to: to.sessionId, payload, path, trigger, conditions, deliverAs, paused: false },
              me.agent?.sessionId,
            );
            entry.detail = `${entry.detail} (edge ${edge.id})`;
            return edge;
          });
        },

        'orchestrator.removeEdge': (params, connection) => {
          const p = paramsObject(params);
          const me = orchestrator('orchestrator.removeEdge', p, connection);
          const entry: Entry = { detail: '' };
          return logged(me, 'remove-edge', entry, () => {
            const id = stringParam(p, 'id');
            const edge = options.flowEdges.get(id);
            if (edge === undefined) throw invalidParams(`no flow edge ${id}`);
            const to = agents.get(edge.to);
            entry.on = agentTarget(to);
            entry.detail = `from ${agents.get(edge.from)?.name ?? 'an agent'} (edge ${edge.id})`;
            if (me.agent !== null && !inCrewOf(me.agent, edge.madeBy)) {
              throw outOfScope('neither you nor an agent you started made that edge: an agent removes only edges its crew made');
            }
            options.flowEdges.remove(id);
            return null;
          });
        },

        'orchestrator.activity': (params) => {
          const p = params === undefined ? {} : paramsObject(params);
          const limit = Math.min(optionalCountParam(p, 'limit') ?? DEFAULT_ACTIVITY_LIMIT, MAX_ACTIVITY_LIMIT);
          const of = optionalStringParam(p, 'orchestratorId');
          const before = optionalCountParam(p, 'before') ?? Number.MAX_SAFE_INTEGER;
          const rows = (of === undefined ? selectActivity.all(before, limit) : selectActivityOf.all(of, before, limit)) as unknown as ActivityRow[];
          return rows.map(toActivity);
        },
      };
      return own;
    },
  };
}
