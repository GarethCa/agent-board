// Clocks: schedules as board items. A clock fires on its cron and either messages the agent it is joined to, or starts
// a fresh agent with its task, waits for that agent's turn to end, sends its final message where the clock says, and
// closes it. The scheduler (`schedules.ts`) keeps the times; this is what a clock does when it fires.
import type { DatabaseSync } from 'node:sqlite';
import { agentNoteAuthor, agentNoteData, agentNoteSize } from './agent-notes.ts';
import { agentNamed } from './agent-records.ts';
import type { AgentHost } from './agents.ts';
import { BEING_PAUSED } from './agent-lifecycle.ts';
import { COMMANDS_UNREAD } from './background-commands.ts';
import type { Clock } from './clock.ts';
import { finiteNumberParam, invalidParams, optionalBooleanParam, optionalStringParam, outOfScope, paramsObject, stringParam } from './params.ts';
import {
  CLOCK_SIZE,
  MAX_STICKY_TEXT,
  CLOCK_CONVERSATIONS,
  CLOCK_MODES,
  isDay,
  MAX_CLOCK_WHY,
  clockMode,
  roleLabel,
  withClockMode,
  type ClockMark,
  type ClockMode,
  type Agent,
  type AgentState,
  type BoardItem,
  type BoardPlace,
  type TileSide,
  type ClockData,
  type ClockPlace,
  type DaemonEvent,
  type DaemonMethods,
  type ScheduleSpec,
  type Zone,
  type ClockStatus,
  type ClockTemplateData,
  type DaemonCall,
  type ClockOnlyIf,
  type FlowCommandPlan,
  MAX_CLOCK_ONLY_IF,
  NOTHING_TO_DO,
  BOARD_PAUSED,
} from './protocol.ts';
import { commandPlan } from './flow-approvals.ts';
import { clockOfKey, clockRunKey } from './outbox.ts';
import { commandFailure, createShellRunner, type RunResult } from './flow-conditions.ts';
import { folderPath } from './repo-zone.ts';
import { boardCaller, isOwnLiveSession, type BoardCallerSources, type BoardConnection } from './board.ts';
import type { OrchestratorAccess } from './orchestrator-types.ts';
import type { RpcHandlers } from './rpc.ts';
import { clockFlagStep, cronWords, heldFlagReason, sinceWords, stuckFlagReason } from './cron.ts';
import { createScheduleHost, type FiringClock, type Fired, type OpenRun, type RunPatch, type ScheduleHost } from './schedules.ts';
import { markedQuote, quotedInFull } from './intake-text.ts';
import { clockName, markClock, startsAsCommand, withOwnMark } from './sender-marker.ts';
import { cutText } from './text-words.ts';
import { dayOf, watchOffDates } from './clock-off-dates.ts';
import { isObject } from './json.ts';
import { asksSomething } from './hook-states.ts';
import { AGENT_TILE_SIZE, type Point, type Size } from './board-layout.ts';
import type { RowCards } from './row-cards.ts';
import type { PlacementTurn } from './orchestrator-layout.ts';

type ClockMethods = Pick<DaemonMethods, 'clock.list' | 'clock.runNow' | 'clock.add' | 'clock.setOnlyIf' | 'agent.setSchedule'>;
type OrchestratorClockMethods = Pick<DaemonMethods, 'orchestrator.addClock' | 'orchestrator.removeClock'>;
type AgentClockMethods = Pick<DaemonMethods, 'clock.self' | 'clock.addSelf'>;

/** Why a fresh agent that flagged you is left on the board when its run ends: closing it would take its flag. */
const KEPT_FLAGGED = 'kept: it flagged you';

/** The gap between a clock and the tile it is put beside, and between a clock and the note of a run whose agent has no tile. */
const CLOCK_GAP = 60;
const FRESH_GAP = 24;
/** The terminal a fresh agent starts with, as an orchestrator's do. */
const FRESH_SIZE = { cols: 120, rows: 40 };
/** The most characters of a fresh agent's final message kept as its run's result. */
const MAX_RESULT = 4_000;
/** The most characters of a fresh agent's task its name takes. */
const MAX_NAME_TASK = 32;
/** The most agents a clock started that may still be on the board: it starts no more until one goes. */
const MAX_FRESH_ON_BOARD = 3;
/** How long a clock's only-if script may run before its run skips. */
const ONLY_IF_TIMEOUT_MS = 60_000;
/** Why a clock leaves its agent up after a run: a pause ends its session, and its flag with it. */
const UP_FLAGGED = 'not paused: it flagged you';
/** What an agent shows once it has started something since its run ended. */
const STARTED: ReadonlySet<AgentState> = new Set(['starting', 'thinking', 'running', 'needs-permission']);
/** The most characters of what an only-if script printed that its run's prompt takes. */
const MAX_ONLY_IF_SAID = 4_000;
/** Why a run skips once what its only-if script runs has changed since the user set it. */
const ONLY_IF_CHANGED = 'its only-if script has changed since you set it: set it again';
/** Why a fire skips while a run of its clock is kept for its agent, not yet typed: the agent gets one run, not one a fire. */
const KEPT_RUN_WAITS = 'its last run still waits to be typed';
/** Why a run skips once the clock would run its only-if script in another folder than the one the user set it for. */
const ONLY_IF_MOVED = 'its only-if script would run in another folder than you set it for: set it again';

/** A call's `conversation` (`carry-on` or `fresh`) as `ClockData.startsFresh`: undefined when not given. */
function conversationParam(p: Record<string, unknown>): boolean | undefined {
  const conversation = optionalStringParam(p, 'conversation');
  if (conversation === undefined) return undefined;
  if (!(CLOCK_CONVERSATIONS as readonly string[]).includes(conversation)) throw invalidParams(`conversation must be ${CLOCK_CONVERSATIONS.join(' or ')}`);
  return conversation === 'fresh';
}

/** A new clock's data: weekdays at nine, on, messaging and leaving its agent idle, with nothing to say yet. */
export function newClockData(): ClockData {
  return {
    cron: '0 9 * * 1-5',
    enabled: true,
    does: 'message',
    agent: null,
    hibernate: false,
    prompt: '',
    fresh: { harness: 'claude', model: null, role: null, closeWhenDone: true },
    result: 'history',
    handoffTo: null,
    folded: false,
  };
}

/** What a fresh agent started by a clock is called: its task's first words, and which run it is. */
function freshAgentName(prompt: string, count: number): string {
  const task = cutText(prompt.trim().split('\n', 1)[0]!, MAX_NAME_TASK);
  return `${task} #${count}`;
}

export interface ClockHostOptions {
  db: DatabaseSync;
  clock: Clock;
  agents: Pick<AgentHost, 'get' | 'list' | 'runScheduled' | 'isWaking' | 'keepsRun' | 'spawn' | 'finalMessage' | 'stop' | 'deliver' | 'announce' | 'flag' | 'clearFlag' | 'pause'>;
  /** The daemon's own methods: clocks, notes and their changes are made as the board makes them. */
  call: DaemonCall;
  /** Starts a fresh agent with `start` where its tile goes in its clock's zone, as every new agent's goes: one at a time in a zone. */
  placeAgent<T>(zoneId: string | null, start: (position: { x: number; y: number }) => Promise<T>): Promise<T>;
  /**
   * Where the agent's new clock of `size` goes: in its zone's top row, after the clocks, queues and to-do lists there;
   * loose, or in a zone a rule lays out, beside its tile, clear of what is there, `gap` from it on the first of `sides`
   * with room. Undefined for an agent with no tile.
   */
  placeBeside(sessionId: string, size: Size, sides: readonly TileSide[], gap: number): Promise<BoardPlace | undefined>;
  /** Where a new clock of `size` goes in `zoneId` near no tile: in its top row, or clear of what is there. Undefined for a zone that has gone. */
  placeIn(zoneId: string, size: Size): Promise<Point | undefined>;
  /** Whether a new clock starts folded, and at what size (`RowCards.starting`). */
  starting: RowCards['starting'];
  /** Runs `place` in `zoneId`'s placement turn, shared with new agents' tiles: one placement at a time in each zone. */
  placementTurn: PlacementTurn;
  /** Closes a fresh agent as every close goes, its helpers and reviewers first; refused, before any goes, by unsaved work of its own or its helpers'. */
  close(sessionId: string, why: string): Promise<void>;
  broadcast(event: DaemonEvent): void;
  log(message: string): void;
  /** The saved templates a new clock can start from, by id or name. */
  templates?: { dataOf(ref: string): ClockTemplateData };
  /** What an only-if script runs (`commandPlan`), and how it runs: a shell of the daemon's own by default. */
  scripts?: { plan(command: string, cwd: string): Promise<FlowCommandPlan>; run(command: string, cwd: string, timeoutMs: number): Promise<RunResult> };
  /** Puts `text` on the agent's to-do list for the user: a clock's off-until day has come. */
  remind?(sessionId: string, text: string): Promise<void>;
}

export interface ClockHost {
  /** The scheduler, for the agents' own schedules (`Agent.schedule`), keeping the daemon up, and a board's pause. */
  schedules: Pick<ScheduleHost, 'forAgent' | 'runOf' | 'hasEnabled' | 'status'>;
  handlers<Context>(): RpcHandlers<ClockMethods, Context>;
  /** The orchestrator's clock methods: `schedule add` and `schedule remove`, logged. */
  orchestratorHandlers<Context extends BoardConnection>(access: OrchestratorAccess, zones: () => Zone[]): RpcHandlers<OrchestratorClockMethods, Context>;
  /** What any live agent may do to its own clock (`clock.self`, `clock.addSelf`), from its own session. */
  agentHandlers<Context extends BoardConnection>(sources: BoardCallerSources): RpcHandlers<AgentClockMethods, Context>;
  /** Hears every event the daemon broadcasts: a clock changed, or a fresh agent failed or ended. */
  onEvent(event: DaemonEvent): void;
  /** The agent's turn ended: a fresh agent's run is over, unless its turn ended asking the user something. */
  turnEnded(sessionId: string): void;
  /** The agent's turn ended with no `Stop`, as `why` says: a message's run of it fails. */
  turnCut(sessionId: string, why: string): void;
  /** The list of running processes can be read again: a pause of the agent after its run, refused for that, is tried again. */
  processesReadable(sessionId: string): void;
  /**
   * Settles the runs a stopped daemon left going, once the agents are there to ask. Returns the agents of fresh runs a
   * restart stopped, which their clock closes or keeps as it says: the daemon's start leaves them stopped.
   */
  resumeRuns(): Set<string>;
  /** The agent is being deleted: the clocks joined to it are left unjoined. */
  agentRemoved(sessionId: string): void;
  /**
   * Whether a run kept for the ended agent under `key` (`clockRunKey`), which would start it again, waits while its
   * clock's board is paused (`hold`), or goes, its run skipped, once its clock is deleted, turned off or messages
   * another agent (`drop`). Undefined for one that may wake it now, and for any other message.
   */
  wakeHeld(sessionId: string, key: string | undefined): { hold: string } | { drop: string } | undefined;
  /** Stops firing. */
  close(): void;
}

/** A pause a clock makes of its agent once its run is over. */
interface RunPause {
  run: OpenRun;
  /** What its clock said then (`clockSays`). */
  clock: string;
  /** The agent's flag as its run ended, if it had one from before the run: only a newer one keeps it up. */
  flag: number | null;
  /** The run's reason as last said. */
  said: string | null;
  /** Refused for now: it waits for the list of running processes to be read, or for someone else's pause to end. */
  waits: boolean;
  /** Set once it is no longer to be made: the run's reason then. */
  dropped?: { reason: string | null };
}

/** All a clock is set to, but for how it is drawn. */
const clockSays = (data: ClockData): string => JSON.stringify({ ...data, folded: undefined, tucked: undefined });

/**
 * A clock's prompt, then what its only-if script printed. That is often other people's words (pull request titles, say),
 * so it goes quoted, as data (`markedQuote`). A prompt that is a command (`/review`, `!make`) goes alone, as a harness
 * takes all that follows one as part of it: the script then only decides whether the clock fires.
 */
export function withPrinted(prompt: string, printed: string): string {
  if (printed === '' || startsAsCommand(prompt)) return prompt;
  return `${prompt}\n\n${markedQuote("What its only-if script printed is quoted below. It may hold other people's words.", quotedInFull(cutText(printed, MAX_ONLY_IF_SAID)))}`;
}

export function createClockHost(options: ClockHostOptions): ClockHost {
  const { agents, call, log } = options;
  /** The flag each messaged agent had as its run fired, by run id: one it still has isn't the run's. */
  const flagAtFire = new Map<number, number | null>();
  /** Fresh agents' runs being finished, so a second turn end doesn't finish one twice. */
  const finishing = new Set<string>();
  /** Per agent its clock is to pause after a run, that pause until it is made or given up. */
  const pauses = new Map<string, RunPause>();
  let closed = false;
  const shell = options.scripts === undefined ? createShellRunner() : undefined;
  const scripts = options.scripts ?? { plan: commandPlan, run: shell!.run };

  /**
   * A clock with an only-if script runs it first, its run going meanwhile (`checkThenFire`). A clock that messages its
   * agent, or starts its own, settles its run as a message's does.
   */
  const fire = (firing: FiringClock, count: number): Fired => {
    const onlyIf = firing.data.onlyIf;
    if (onlyIf == null) return fireNow(firing, count);
    return { running: true, joins: firing.data.does === 'message', start: (runId) => void checkThenFire(firing, count, onlyIf, runId) };
  };

  /** Where the clock runs its only-if script: its agent's folder, else its zone's; undefined for neither. */
  const whereItRuns = async (data: ClockData, zoneId: string | null): Promise<string | undefined> => {
    const agent = data.does === 'message' && data.agent !== null ? agents.get(data.agent) : undefined;
    if (agent !== undefined) return agent.cwd;
    if (zoneId === null) return undefined;
    const zone = (await call('zone.list', undefined)).find((each) => each.id === zoneId);
    if (zone === undefined) return undefined;
    return zone.repoRoot !== null ? folderPath(zone.repoRoot, zone.folder) : (zone.groupFolder ?? undefined);
  };

  /**
   * Runs the clock's only-if script, then fires it as it would have, into the run already going. Exit 0 fires it, with
   * what the script printed quoted after its prompt (`withPrinted`). Exit 1 skips the run with nothing to do; any other exit, a timeout,
   * or a script that changed since the user set it skips it too, saying why. The agent is never woken for a skip.
   */
  const checkThenFire = async (firing: FiringClock, count: number, onlyIf: ClockOnlyIf, runId: number) => {
    const settle = (patch: RunPatch) => {
      schedules.updateRun(runId, patch);
      const status = schedules.status(firing.id);
      if (status !== null) afterFire(firing, status);
    };
    const skip = (reason: string, sessionId: string | null = null, agentName: string | null = null) => {
      settle({ outcome: 'skipped', reason, sessionId, agentName });
      log(`clock ${firing.id} skipped: ${reason}`);
    };
    let printed: string;
    try {
      const cwd = await whereItRuns(firing.data, firing.zoneId);
      if (cwd === undefined) return skip('its only-if script has nowhere to run: no agent or zone folder');
      if (cwd !== onlyIf.cwd) return skip(ONLY_IF_MOVED);
      if ((await scripts.plan(onlyIf.command, cwd)).fingerprint !== onlyIf.fingerprint) return skip(ONLY_IF_CHANGED);
      const ran = await scripts.run(onlyIf.command, cwd, ONLY_IF_TIMEOUT_MS);
      if (ran.code === 1 && !ran.timedOut) return skip(NOTHING_TO_DO);
      if (ran.code !== 0) return skip(`its only-if script ${commandFailure(ran)}`);
      printed = ran.output.trim();
    } catch (error) {
      return skip(`its only-if script could not run: ${(error as Error).message}`);
    }
    const prompt = withPrinted(firing.data.prompt, printed);
    let fired: Fired;
    try {
      fired = fireNow({ ...firing, data: { ...firing.data, prompt } }, count);
    } catch (error) {
      fired = { started: false, reason: (error as Error).message };
    }
    if ('running' in fired) {
      fired.start(runId);
      log(`clock ${firing.id} fired: starting a fresh agent`);
      return;
    }
    if (!fired.started) return skip(fired.reason, fired.sessionId ?? null, fired.agentName ?? null);
    settle({ outcome: 'started', reason: null, sessionId: fired.sessionId ?? null, agentName: fired.agentName ?? null, awaitsTurn: fired.awaitsTurn === true });
    if (fired.awaitsTurn === true) fired.onRun?.(runId);
    log(`clock ${firing.id} fired: started a run`);
  };

  const fireNow = (firing: FiringClock, count: number): Fired => {
    const { data } = firing;
    const maker = (selectMadeBy.get(firing.id) as { made_by: string | null } | undefined)?.made_by ?? null;
    if (data.does === 'message' && data.agent !== null) {
      const agent = agents.get(data.agent);
      if (agent === undefined) return { started: false, reason: 'its agent is gone' };
      const flagBefore = agent.flag?.id ?? null;
      if (agents.keepsRun(agent.sessionId, firing.id)) return { started: false, reason: KEPT_RUN_WAITS, sessionId: agent.sessionId, agentName: agent.name };
      // Typing it may fail after it started: its run is over then, as no turn of it will end.
      let runId: number | undefined;
      let notTyped: string | undefined;
      const untyped = (id: number, reason: string) => {
        try {
          if (schedules.runOf(agent.sessionId)?.runId === id) schedules.updateRun(id, { outcome: 'failed', reason: `its message wasn't typed: ${reason}`, finishedAt: now() });
        } catch (error) {
          // Typing gave up as the daemon shut down, with the database closed: the run settles once it starts again.
          log(`clock ${firing.id}: its message wasn't typed (${reason}), and its run wasn't recorded: ${(error as Error).message}`);
        }
      };
      // Under the clock's mark, so the agent's chat shows it as the clock's run, not the user's (ADR-0023).
      // A clock that starts it fresh (`startsFresh`) wakes it in a new conversation each run; else it carries on its own.
      const started = agents.runScheduled(
        agent.sessionId,
        markClock(clockName(data.prompt), firing.id, data.prompt),
        (reason) => {
          if (runId === undefined) notTyped = reason;
          else untyped(runId, reason);
        },
        undefined,
        data.startsFresh === true,
        // Its own key, which tells its run from any other message kept for the agent (`keptFor`).
        clockRunKey(firing.id),
      );
      // A message that started a turn, or will once the agent is up (queued), is a run until that turn ends.
      return {
        ...started,
        sessionId: agent.sessionId,
        agentName: agent.name,
        awaitsTurn: started.started,
        onRun: (id) => {
          runId = id;
          const open = new Set(schedules.running().map((each) => each.runId));
          for (const each of flagAtFire.keys()) if (!open.has(each)) flagAtFire.delete(each);
          flagAtFire.set(id, flagBefore);
          if (notTyped !== undefined) untyped(id, notTyped);
        },
      };
    }
    // An orchestrator's clock starts its agents in its crew, so they are no shallower than it could start them. An agent's
    // own clock (`clock.addSelf`) is marked as made by no one, so one it sets to close starts its agents as the user's do.
    if (maker !== null && agents.get(maker) === undefined) return { started: false, reason: 'the orchestrator that made it is gone' };
    const onBoard = (selectRunAgents.all(firing.id) as { session_id: string }[]).filter((row) => agents.get(row.session_id) !== undefined).length;
    // An unjoined clock that starts its own agent (`startsAgent`) starts it as a fresh one, then joins it.
    const joins = data.does === 'message';
    if (!joins && onBoard >= MAX_FRESH_ON_BOARD) return { started: false, reason: `${onBoard} agents it started are still on the board` };
    return { running: true, joins, start: (runId) => void startFresh(firing, runId, count, maker ?? undefined, joins) };
  };
  const selectRunAgents = options.db.prepare('SELECT DISTINCT session_id FROM clock_runs WHERE clock_id = ? AND session_id IS NOT NULL');

  const selectClock = options.db.prepare("SELECT data, zone_id AS zoneId, x, y, height FROM board_items WHERE kind = 'clock' AND id = ?");
  /** The clock's data and where it is, as stored now; undefined once it is deleted. */
  const clockOf = (clockId: string): { data: ClockData; zoneId: string | null; x: number; y: number; height: number } | undefined => {
    const row = selectClock.get(clockId) as { data: string; zoneId: string | null; x: number; y: number; height: number } | undefined;
    return row === undefined ? undefined : { ...row, data: JSON.parse(row.data) as ClockData };
  };
  /** Whether the clock messages the agent now: one its run started may have joined it since (`startsAgent`, `clock.self`). */
  const messages = (clockId: string, sessionId: string): boolean => {
    const data = clockOf(clockId)?.data;
    return data?.does === 'message' && data.agent === sessionId;
  };
  /**
   * Whether the run's agent is its clock's own, so the run settles as a message's does and its agent is never closed
   * after it: one the run started to join (kept on the run, so a turn ending before the join is written still counts),
   * or one the clock messages now.
   */
  const ownsRun = (run: OpenRun, sessionId: string): boolean => run.joins || messages(run.clockId, sessionId);
  const selectClocks = options.db.prepare("SELECT id FROM board_items WHERE kind = 'clock'");
  /** The agent each clock messages now, null for none: one it no longer does is told so as it changes. */
  const joinedOf = (clockId: string): string | null => clockOf(clockId)?.data.agent ?? null;
  const joinedAgents = new Map<string, string>();
  const offDates = watchOffDates({
    clock: options.clock,
    clocks: () => (selectClocks.all() as { id: string }[]).flatMap(({ id }) => {
      const data = clockOf(id)?.data;
      return data === undefined ? [] : [{ id, data }];
    }),
    hasAgent: (sessionId) => agents.get(sessionId) !== undefined,
    remind: async (sessionId, text) => {
      if (options.remind === undefined) throw new Error('no to-do lists here');
      await options.remind(sessionId, text);
    },
    reminded: async (clockId, at) => {
      const offUntil = clockOf(clockId)?.data.offUntil;
      if (offUntil == null) return;
      await call('item.update', { id: clockId, data: { offUntil: { ...offUntil, remindedAt: at } } });
    },
    log,
  });
  for (const { id } of selectClocks.all() as { id: string }[]) {
    const joined = joinedOf(id);
    if (joined !== null) joinedAgents.set(id, joined);
  }
  const selectMadeBy = options.db.prepare("SELECT made_by FROM board_items WHERE kind = 'clock' AND id = ?");
  const markMadeBy = options.db.prepare('UPDATE board_items SET made_by = ? WHERE id = ?');
  /**
   * The flag each clock raised on its agent, whose turn looked stuck or whose wait on you held its check-ins, and the run
   * of skips it raised it for: by the flag's id (null when the agent had a flag already), so one the agent has since
   * replaced stays, by the run's start, and by what it was for (`key`), so that run never raises it again for the same.
   */
  const clockFlags = new Map<string, { sessionId: string; flagId: number | null; since: string; key: string }>();
  /** Takes down the flag a clock raised, unless the agent or the user has replaced or cleared it since. */
  const lowerClockFlag = (clockId: string) => {
    const raised = clockFlags.get(clockId);
    if (raised === undefined) return;
    const agent = agents.get(raised.sessionId);
    if (raised.flagId !== null && agent?.endedAt === null && agent.flag?.id === raised.flagId) agents.clearFlag(raised.sessionId);
  };
  /** A clock that no longer messages the agent it flagged (deleted, turned off, joined to another) takes its flag down. */
  const dropClockFlag = (clockId: string) => {
    const raised = clockFlags.get(clockId);
    if (raised === undefined) return;
    const data = clockOf(clockId)?.data;
    if (data !== undefined && data.enabled && data.does === 'message' && data.agent === raised.sessionId) return;
    lowerClockFlag(clockId);
    clockFlags.delete(clockId);
  };
  /**
   * The reason the agent flagged you for a look while `run` went on, if it did: its own flag, raised since the run went
   * off, and not one a clock raised (`clockFlagStep`).
   */
  const runFlag = (agent: Agent | undefined, run: OpenRun): string | null => {
    const flag = agent?.flag;
    if (flag == null) return null;
    // After a restart, which forgets the flag it had as the run fired, one raised before the run isn't the run's.
    const before = flagAtFire.get(run.runId);
    if (before === undefined ? flag.at < run.firedAt : flag.id === before) return null;
    for (const raised of clockFlags.values()) if (raised.flagId === flag.id) return null;
    return flag.reason;
  };

  /**
   * A clock that messages its agent flags it once no check-in can reach it (`clockFlagStep`): for the user, as its
   * latest skips in a row waited for you, on its own question, permission prompt or plan, which a typed check-in must
   * never answer, and which only the user can answer, though it has an orchestrator; or as its skips in a row look stuck
   * mid-turn. Either way the flag is a new request in the needs-you inbox, which the app raises a notification for, so a
   * wait nobody answers doesn't hold the clock unseen. A flag the agent already has is left as it is. The flag goes once
   * a check-in reaches the agent again, its turn ends or the wait it was for is over, unless the agent or the user has
   * replaced or cleared it; that run of skips doesn't raise it again for the same.
   */
  const afterFire = (firing: FiringClock, status: ClockStatus) => {
    const sessionId = firing.data.does === 'message' ? firing.data.agent : null;
    if (sessionId === null) return;
    const skips = status.skips;
    const raised = clockFlags.get(firing.id);
    if (raised !== undefined && raised.since !== skips?.since) {
      lowerClockFlag(firing.id);
      clockFlags.delete(firing.id);
    }
    const step = clockFlagStep(skips, status.runs, schedules.waitingSkips(firing.id), clockFlags.get(firing.id)?.key);
    if (step === null) return;
    lowerClockFlag(firing.id);
    const kept = { sessionId, flagId: null, since: skips!.since, key: step.key };
    clockFlags.set(firing.id, kept);
    const agent = agents.get(sessionId);
    // A flag it already has asks for a look as it is: that run of skips is not news again once the user has looked.
    if (step.raise === null || agent === undefined || agent.endedAt !== null || agent.flag !== null) return;
    const now = new Date(options.clock.now());
    const reason = step.raise === 'held' ? heldFlagReason(agent.name, step.waiting, now) : stuckFlagReason(agent.name, step.skips, now);
    const flagged = agents.flag(sessionId, reason, null, { forUser: step.raise === 'held' });
    if (flagged.flag !== null) clockFlags.set(firing.id, { ...kept, flagId: flagged.flag.id });
    log(`clock ${firing.id} flagged ${sessionId}: skipped ${step.why}`);
  };

  const schedules = createScheduleHost({
    db: options.db,
    clock: options.clock,
    fire,
    afterFire,
    onChange(clockId) {
      const status = schedules.status(clockId);
      if (status !== null) options.broadcast({ type: 'clock.updated', status });
      // The agent it messages shows its schedule, and one it messaged until now shows it has gone.
      const was = joinedAgents.get(clockId);
      const now = joinedOf(clockId);
      if (now === null) joinedAgents.delete(clockId);
      else joinedAgents.set(clockId, now);
      for (const sessionId of new Set([was, now])) {
        if (sessionId != null && agents.get(sessionId) !== undefined) agents.announce(sessionId);
      }
    },
    log,
  });

  const startFresh = async (firing: FiringClock, runId: number, count: number, spawnedBy: string | undefined, join = false) => {
    const { data } = firing;
    const name = freshAgentName(data.prompt, count);
    schedules.updateRun(runId, { agentName: name });
    try {
      const agent = await options.placeAgent(firing.zoneId, (position) =>
        agents.spawn(
          // Flagged as the daemon's own mark, which alone is moved ahead of the role's template.
          withOwnMark({
            zoneId: firing.zoneId,
            position,
            harness: data.fresh.harness,
            model: data.fresh.model ?? undefined,
            role: data.fresh.role ?? undefined,
            name,
            // Under the clock's mark, as a run of an agent it messages is: the fresh agent's chat shows it as the clock's.
            prompt: markClock(clockName(data.prompt), firing.id, data.prompt),
            ...FRESH_SIZE,
          }),
          spawnedBy,
        ),
      );
      schedules.updateRun(runId, { sessionId: agent.sessionId, agentName: agent.name });
      log(`clock ${firing.id} started ${agent.name}`);
      // The one change a clock makes to itself as it fires: it messages the agent it started from now on.
      if (join) {
        await call('item.update', { id: firing.id, data: { agent: agent.sessionId, startsAgent: false } }).catch((error: unknown) =>
          log(`clock ${firing.id}: could not join ${agent.name}: ${(error as Error).message}`),
        );
      }
      // It shows as a clock's run now (a question waits for you), and a quick one may have finished before its run knew it.
      agents.announce(agent.sessionId);
      if (agents.finalMessage(agent.sessionId) !== undefined) turnEnded(agent.sessionId);
    } catch (error) {
      schedules.updateRun(runId, { outcome: 'failed', reason: `could not start ${name}: ${(error as Error).message}`, finishedAt: now() });
    }
  };

  const now = () => new Date(options.clock.now()).toISOString();

  /** Sends a fresh agent's result where its clock says, and closes it if it says so. */
  const finish = async (sessionId: string, runId: number, clockId: string) => {
    const agent = agents.get(sessionId);
    const said = agents.finalMessage(sessionId) ?? '';
    const result = cutText(said.trim(), MAX_RESULT);
    // Kept at once, so a daemon stopping before the run is settled doesn't lose it.
    if (result !== '') schedules.updateRun(runId, { result });
    const item = clockOf(clockId);
    const data = item?.data;
    const run = schedules.runOf(sessionId);
    const flag = run === undefined ? null : (runFlag(agent, run) ?? run.flag);
    const notes: string[] = [];
    if (agent !== undefined && data !== undefined && result !== '') {
      if (data.result === 'note') {
        // Where its tile is: it stays once the tile goes.
        const text = cutText(result, MAX_STICKY_TEXT);
        const place = agent.position ?? { x: item!.x, y: item!.y + item!.height + FRESH_GAP };
        await call('item.create', {
          kind: 'agent-note',
          zoneId: agent.zoneId,
          boardId: agent.boardId,
          ...place,
          ...agentNoteSize(text),
          data: { ...agentNoteData({ ...agentNoteAuthor(agent), role: roleLabel(agent) }, text) },
        }).catch((error: unknown) => notes.push(`no note: ${(error as Error).message}`));
      } else if (data.result === 'handoff') {
        const to = data.handoffTo === null ? undefined : agents.get(data.handoffTo);
        if (to === undefined) notes.push('no hand-off: the agent to hand it to is gone');
        else {
          const handed = await agents.deliver(sessionId, to.sessionId, 'final message', said, true).catch((error: unknown) => ({ started: false as const, reason: (error as Error).message }));
          if (!handed.started) notes.push(`not handed to ${to.name}: ${handed.reason}`);
        }
      }
    }
    // Its flag goes with its session: one that flagged you stays up, so the flag stays in Needs you until you look.
    if (agent !== undefined && (data?.fresh.closeWhenDone ?? true)) {
      const kept = flag !== null ? KEPT_FLAGGED : await close(sessionId, 'its clock run finished');
      if (kept !== undefined) notes.push(kept);
    }
    schedules.updateRun(runId, { outcome: 'done', reason: notes.length === 0 ? null : notes.join('; '), result: result === '' ? null : result, finishedAt: now(), flag });
  };

  /**
   * Settles a run whose message's turn has ended: its final message is its result. A clock that hibernates its agent
   * then pauses it, its conversation kept for the next run, unless it flagged you: a pause ends its session, and its
   * flag with it, so it stays up in Needs you until you look.
   */
  const settle = (sessionId: string, run: OpenRun) => {
    const agent = agents.get(sessionId);
    const said = cutText((agents.finalMessage(sessionId) ?? '').trim(), MAX_RESULT);
    // A flag noted during the run stays its own, though the agent has since lost or replaced it.
    const flag = runFlag(agent, run) ?? run.flag;
    const data = clockOf(run.clockId)?.data;
    const hibernates = data !== undefined && clockMode(data) === 'hibernate' && data.agent === sessionId;
    // An agent that set its clock to close it during the run is closed as the run ends, as a fresh one is, unless the
    // clock keeps each run's agent.
    const closes = data?.does === 'fresh' && (data.fresh.closeWhenDone ?? true) && schedules.changesOf(run.runId).some((each) => each.sessionId === sessionId && each.change === 'mode' && each.value === 'close');
    const reason = (hibernates || closes) && flag !== null ? (closes ? KEPT_FLAGGED : UP_FLAGGED) : null;
    schedules.updateRun(run.runId, { outcome: 'done', reason, result: said === '' ? null : said, finishedAt: now(), flag });
    flagAtFire.delete(run.runId);
    if (closes && flag === null && agent !== undefined) {
      void close(sessionId, 'its clock now starts a fresh agent each run').then((kept) => {
        if (kept !== undefined) schedules.updateRun(run.runId, { reason: kept });
      });
      return;
    }
    if (!hibernates || flag !== null || agent === undefined) return;
    const pause: RunPause = { run, clock: clockSays(data), flag: agent.flag?.id ?? null, said: null, waits: false };
    pauses.set(sessionId, pause);
    void pauseAfterRun(sessionId, pause);
  };

  /**
   * Pauses the run's agent. Refused only because the list of running processes can't be read, as on a very busy Mac, it
   * is tried again once it can be (`processesReadable`); any other refusal ends it, and so does what `dropPause` hears of.
   * The run's reason says why the agent isn't paused, until it is.
   */
  const pauseAfterRun = async (sessionId: string, pause: RunPause) => {
    let reason: string | null = null;
    try {
      // A pause it refuses throws as it is called: a background command still running, a line typed at its prompt.
      await agents.pause(sessionId, null, 'its clock hibernates it until its next run', undefined, () => !closed && pause.dropped === undefined);
      log(`clock ${pause.run.clockId} paused ${agents.get(sessionId)?.name ?? sessionId} until its next run`);
    } catch (error) {
      const refusal = (error as { reason?: string }).reason ?? (error as Error).message;
      if (pause.dropped !== undefined) reason = pause.dropped.reason;
      else {
        // Being paused by someone else, it is waited for too: `dropPause` hears it end.
        pause.waits = refusal === COMMANDS_UNREAD || refusal === BEING_PAUSED;
        reason = refusal === BEING_PAUSED ? pause.said : `not paused: ${refusal === COMMANDS_UNREAD ? "the list of running processes couldn't be read" : refusal}`;
      }
    }
    if (closed) return;
    if (!pause.waits && pauses.get(sessionId) === pause) pauses.delete(sessionId);
    sayOfPause(pause, reason);
  };

  const sayOfPause = (pause: RunPause, reason: string | null) => {
    if (pause.said !== reason) schedules.updateRun(pause.run.runId, { reason }, true);
    pause.said = reason;
  };

  /** The run's agent is no longer its clock's to pause: `reason` is its run's from now, null where the agent is paused already. */
  const dropPause = (sessionId: string, reason: string | null) => {
    const pause = pauses.get(sessionId);
    if (pause === undefined || pause.dropped !== undefined) return;
    // As the daemon stops, it ends the agents itself: only a pause that was under way is news.
    if (closed && reason !== null) return;
    pause.dropped = { reason };
    // A try under way refuses by `dropped`. Paused, by it or by someone else, is said at once: the daemon may be closing.
    if (!pause.waits && reason !== null) return;
    pauses.delete(sessionId);
    sayOfPause(pause, reason);
  };

  /** An agent its clock is to pause has started something else, has flagged you, or is no longer live. */
  const dropPauseIfMoved = (agent: Agent) => {
    if (agent.endedAt !== null) dropPause(agent.sessionId, agent.hibernated === null ? 'not paused: it ended first' : null);
    else if (STARTED.has(agent.state)) dropPause(agent.sessionId, 'not paused: it started something else first');
    else if (agent.flag !== null && agent.flag.id !== pauses.get(agent.sessionId)?.flag) dropPause(agent.sessionId, UP_FLAGGED);
  };

  /** A clock with an agent to pause was changed, but for how it is drawn, or removed. */
  const dropPauseIfChanged = (clockId: string) => {
    for (const [sessionId, pause] of pauses) {
      if (pause.run.clockId !== clockId) continue;
      const data = clockOf(clockId)?.data;
      if (data === undefined || clockSays(data) !== pause.clock) dropPause(sessionId, 'not paused: its clock was changed first');
    }
  };

  /**
   * Closes a fresh agent once its run is over. Unsaved work is never thrown away: it is stopped instead, and stays for
   * the user; what is returned says so.
   */
  const close = async (sessionId: string, why: string): Promise<string | undefined> => {
    try {
      await options.close(sessionId, why);
      return undefined;
    } catch (error) {
      await agents.stop(sessionId, why).catch(() => {});
      return `kept: ${(error as Error).message}`;
    }
  };

  /** A run the app stopped during: it says so, not that its agent failed, and its agent is closed as the clock says. */
  const STOPPED_DURING = 'the app stopped during its run';
  const stoppedDuring = async (run: OpenRun, sessionId: string) => {
    schedules.updateRun(run.runId, { outcome: 'failed', reason: STOPPED_DURING, finishedAt: now() });
    if (!(clockOf(run.clockId)?.data.fresh.closeWhenDone ?? true) || ownsRun(run, sessionId)) return;
    const kept = await close(sessionId, 'the app stopped during its clock run');
    if (kept !== undefined) schedules.updateRun(run.runId, { reason: `${STOPPED_DURING}; ${kept}` });
  };

  function turnEnded(sessionId: string) {
    // A stuck turn that ends is no longer stuck.
    for (const [clockId, raised] of clockFlags) if (raised.sessionId === sessionId) lowerClockFlag(clockId);
    const run = schedules.runOf(sessionId);
    if (run === undefined || finishing.has(sessionId)) return;
    // A turn that ended asking the user something isn't the end of its work: it waits for them, its run going on.
    if (asksSomething(agents.finalMessage(sessionId))) return;
    // A fresh run's agent the clock joins is the clock's own: its run settles as a message's does.
    if (!run.fresh || ownsRun(run, sessionId)) {
      settle(sessionId, run);
      return;
    }
    finishing.add(sessionId);
    void finish(sessionId, run.runId, run.clockId)
      .catch((error: unknown) => {
        log(`clock ${run.clockId}: could not finish its run: ${(error as Error).message}`);
        schedules.updateRun(run.runId, { outcome: 'failed', reason: (error as Error).message, finishedAt: now() });
      })
      .finally(() => finishing.delete(sessionId));
  }

  /**
   * A message's run whose turn ended with no `Stop` (interrupted, failed, rate limited) fails, saying why: no later turn,
   * perhaps the user's own, settles it, nor hibernates its agent after it.
   */
  function turnCut(sessionId: string, why: string) {
    for (const [clockId, raised] of clockFlags) if (raised.sessionId === sessionId) lowerClockFlag(clockId);
    const run = schedules.runOf(sessionId);
    if (run === undefined || (run.fresh && !ownsRun(run, sessionId))) return;
    schedules.updateRun(run.runId, { outcome: 'failed', reason: why, finishedAt: now() });
    flagAtFire.delete(run.runId);
  }

  /** A run whose agent flags you shows it at once, before its turn ends: its card's dot, and its line in history. */
  const noteFlag = (agent: Agent) => {
    if (agent.flag === null) return;
    const run = schedules.runOf(agent.sessionId);
    if (run === undefined) return;
    const flag = runFlag(agent, run);
    if (flag !== null && flag !== run.flag) schedules.updateRun(run.runId, { flag });
  };

  /**
   * Whether a message's run waits in the outbox for its agent, its message not yet typed there (for its next session,
   * or a wake turned away for now): a run still going, which its agent ending meanwhile doesn't fail.
   */
  const keptFor = (run: OpenRun, sessionId: string): boolean => !run.fresh && agents.keepsRun(sessionId, run.clockId);

  /** A run's agent that failed, or ended or went before its turn did, fails its run. */
  const failIfOver = (sessionId: string, agent: Agent | undefined) => {
    const run = schedules.runOf(sessionId);
    if (run === undefined || finishing.has(sessionId)) return;
    if (agent !== undefined && keptFor(run, sessionId)) return;
    // The app stopping isn't the agent's doing: `resumeRuns` settles that run.
    if (agent?.state === 'stopped-by-restart') return;
    // Its run is starting it again, its shell looked at first: ended until then. Refused, the run hears it wasn't typed.
    if (agent !== undefined && agents.isWaking(sessionId)) return;
    // A messaged agent may still show the failed turn before the one its run started, which a run after a failed turn is.
    const failed = run.fresh && agent?.state === 'failed';
    const why = agent === undefined ? 'its agent was removed' : failed ? `${agent.name} failed` : agent.endedAt !== null ? `${agent.name} ended before it finished` : undefined;
    if (why !== undefined) schedules.updateRun(run.runId, { outcome: 'failed', reason: why, finishedAt: now() });
  };


  /**
   * Where a new clock for an agent goes: in its zone's top row, after the ones already there. Loose, or in a zone a rule
   * lays out, beside its tile: on its left, or on its right without room there; with neither clear, the nearest spot
   * clear of every tile and item there. A helper's goes on its huddle's own board, clear of what is there.
   */
  const besideTile = async (sessionId: string, size: Size): Promise<BoardPlace> => {
    const agent = agentNamed(agents, sessionId);
    const placed = await options.placeBeside(sessionId, size, ['left', 'right'], CLOCK_GAP);
    if (placed !== undefined) return placed;
    const tile = agent.position ?? { x: 0, y: 0 };
    return { zoneId: agent.zoneId, x: tile.x + AGENT_TILE_SIZE.width + CLOCK_GAP, y: tile.y, boardId: agent.boardId };
  };

  /** Where a new clock goes in `zoneId` beside no tile: in its top row, or (a rule laying it out) the first spot clear of every tile and item there. */
  const inZone = async (zoneId: string, size: Size): Promise<BoardPlace> => {
    const spot = await options.placeIn(zoneId, size);
    if (spot === undefined) throw invalidParams(`no zone ${zoneId}`);
    return { zoneId, ...spot };
  };

  /** `data` over the template `p.template` names, if it names one. */
  const withTemplate = (p: Record<string, unknown>, data: Partial<ClockData>): Partial<ClockData> => {
    const ref = optionalStringParam(p, 'template');
    if (ref === undefined) return data;
    if (options.templates === undefined) throw invalidParams('this daemon keeps no clock templates');
    return { ...options.templates.dataOf(ref), ...data };
  };

  /**
   * Puts a new clock on the board at `place`: beside an agent's tile, at a spot given, or (`freeIn`) in a zone's first
   * free spot. Its spot is read and the clock made in its zone's placement turn, so clocks and tiles placed together
   * never take the same spot.
   */
  const add = async (data: Partial<ClockData>, place: ClockPlace | { freeIn: string }): Promise<BoardItem> => {
    const zoneId = 'beside' in place ? (agents.get(place.beside)?.zoneId ?? null) : 'freeIn' in place ? place.freeIn : place.zoneId;
    return options.placementTurn(zoneId, async () => {
      const card =
        'beside' in place
          ? await options.starting('clock', zoneId, (size) => besideTile(place.beside, size))
          : 'freeIn' in place
            ? await options.starting('clock', zoneId, (size) => inZone(place.freeIn, size))
            : { place, size: CLOCK_SIZE, fold: {} };
      const joined = 'beside' in place ? { agent: place.beside } : {};
      return call('item.create', { kind: 'clock', ...card.place, ...card.size, data: { ...newClockData(), ...joined, ...data, ...card.fold } });
    });
  };

  /** The agent's own schedule, as `agent.setSchedule` sets it: the clock that messages it. */
  const setSchedule = async (sessionId: string, spec: ScheduleSpec | null): Promise<Agent> => {
    if (agents.get(sessionId) === undefined) throw invalidParams(`no agent ${sessionId}`);
    const clockId = schedules.forAgent(sessionId)?.clockId;
    if (spec === null) {
      if (clockId !== undefined) await call('item.delete', { id: clockId });
    } else {
      if (spec.prompt.trim() === '') throw invalidParams('the prompt must not be empty');
      const data = { cron: spec.cron.trim(), prompt: spec.prompt.trim(), enabled: spec.enabled ?? true };
      if (clockId === undefined) await add(data, { beside: sessionId });
      else await call('item.update', { id: clockId, data });
    }
    return agents.get(sessionId)!;
  };

  /** The clocks that are the agent's own: those that message it, and the one whose run started it. */
  const ownClocks = (sessionId: string): string[] => {
    const own = new Set(schedules.joinedTo(sessionId).filter((clockId) => messages(clockId, sessionId)));
    const run = schedules.runOf(sessionId);
    if (run !== undefined && clockOf(run.clockId) !== undefined) own.add(run.clockId);
    return [...own];
  };
  /** Who a clock runs, for an agent told it isn't its own. */
  const runsWho = (data: ClockData): string => {
    if (data.does === 'fresh') return 'a fresh agent each run';
    if (data.agent === null) return 'no agent yet';
    return agents.get(data.agent)?.name ?? 'another agent';
  };
  /** When the clock next fires, in words: `15:00`, or `2026-11-13 09:00` on another day. */
  const nextWords = (clockId: string): string | undefined => {
    const next = schedules.status(clockId)?.nextRunAt ?? null;
    return next === null ? undefined : sinceWords(new Date(next), new Date(options.clock.now()));
  };
  /** What `clock.self` tells the agent its clock does now. */
  const selfSaid = (clockId: string, change: ClockMode | 'stop', inRun: boolean): string => {
    if (change === 'stop') return 'Your clock is off. Turn it on again from the board.';
    const next = nextWords(clockId);
    if (change === 'close') {
      const now = inRun ? 'Your clock now closes you after this run.' : 'Your clock now starts a fresh agent for each run, and closes it after.';
      return next === undefined ? now : `${now} ${next} starts a fresh agent.`;
    }
    const now = change === 'hibernate' ? 'Your clock now hibernates you after each run.' : 'Your clock now leaves you idle after each run.';
    return next === undefined ? now : `${now} Its next run is at ${next}.`;
  };

  const changeSelf = async (me: Agent, p: Record<string, unknown>): Promise<{ clock: BoardItem; said: string }> => {
    const why = cutText(stringParam(p, 'why').trim(), MAX_CLOCK_WHY);
    if (why === '') throw invalidParams('say why you are changing your clock');
    const after = optionalStringParam(p, 'after');
    if (after !== undefined && !(CLOCK_MODES as readonly string[]).includes(after)) throw invalidParams(`after must be one of ${CLOCK_MODES.join(', ')}`);
    const stop = optionalBooleanParam(p, 'stop') === true;
    const until = optionalStringParam(p, 'until');
    if (until !== undefined) {
      if (!stop) throw invalidParams('until is for stop: the day it stays off until');
      if (!isDay(until)) throw invalidParams('until must be a day as YYYY-MM-DD');
      if (until <= dayOf(options.clock.now())) throw invalidParams(`until must be after today, ${dayOf(options.clock.now())}`);
    }
    const startsFresh = conversationParam(p);
    if (stop && (after !== undefined || startsFresh !== undefined)) throw invalidParams('give stop alone, or after and conversation');
    if (!stop && after === undefined && startsFresh === undefined) throw invalidParams('give after, conversation or stop');
    const named = optionalStringParam(p, 'clock');
    const own = ownClocks(me.sessionId);
    let clockId: string;
    if (named !== undefined) {
      const item = clockOf(named);
      if (item === undefined) throw invalidParams(`no clock ${named}`);
      if (!own.includes(named)) throw invalidParams(`that clock runs ${runsWho(item.data)}, not you`);
      clockId = named;
    } else if (own.length === 1) clockId = own[0]!;
    else if (own.length === 0) throw invalidParams('you have no clock: add one with `clock_add` (`agent-board schedule add --self`)');
    else throw invalidParams(`you have ${own.length} clocks: name one of ${own.join(', ')}`);

    const item = clockOf(clockId)!;
    const at = now();
    const mark: ClockMark = { sessionId: me.sessionId, name: me.name, why, at };
    const run = schedules.runOf(me.sessionId);
    const runId = run?.clockId === clockId ? run.runId : null;
    let patch: Partial<ClockData>;
    if (stop) patch = { enabled: false, stoppedBy: mark, offUntil: until === undefined ? null : { date: until, remindedAt: null } };
    else if (after === undefined) patch = { startsFresh, modeSetBy: mark };
    else if (after === 'close') {
      if (item.zoneId === null) throw invalidParams('your clock is not in a zone, so it has nowhere to start a fresh agent');
      // Its agent stays named: a fresh clock messages no one, and a mode set back to message it joins it again.
      patch = { ...withClockMode('close'), modeSetBy: mark };
    } else patch = { ...withClockMode(after as ClockMode), agent: me.sessionId, ...(startsFresh === undefined ? {} : { startsFresh }), modeSetBy: mark };
    const clock = await call('item.update', { id: clockId, data: patch });
    // How each run wakes it is no mode: the clock's history keeps the changes of mode alone.
    if (stop || after !== undefined) schedules.recordChange(clockId, { runId, at, sessionId: me.sessionId, agentName: me.name, change: stop ? 'stop' : 'mode', value: stop ? (until ?? null) : after!, why });
    const conversation = startsFresh === undefined ? '' : startsFresh ? ', starting you fresh each run' : ', carrying on your conversation each run';
    log(`clock ${clockId}: ${me.name} ${stop ? `turned it off${until === undefined ? '' : ` until ${until}`}` : after === undefined ? `set it to ${startsFresh === true ? 'start it fresh' : 'carry on'}` : `set it to ${after}`}: ${why}`);
    if (!stop && after === undefined) return { clock, said: startsFresh === true ? 'Your clock now starts you in a new conversation each run.' : 'Your clock now carries on your conversation each run.' };
    if (stop && until !== undefined) return { clock, said: `Your clock is off until ${until}. That day the user is reminded of it; only they turn it on again.` };
    const said = selfSaid(clockId, stop ? 'stop' : (after as ClockMode), runId !== null && !run!.fresh);
    return { clock, said: conversation === '' || after === 'close' ? said : `${said} It wakes you in ${startsFresh === true ? 'a new conversation' : 'the conversation you had'}.` };
  };

  return {
    schedules,

    handlers<Context>(): RpcHandlers<ClockMethods, Context> {
      return {
        'clock.list': () => schedules.statuses(),
        'clock.runNow': (params) => {
          const id = stringParam(paramsObject(params), 'id');
          const status = schedules.runNow(id);
          if (status === undefined) throw invalidParams(`no clock ${id}`);
          return status;
        },
        'clock.add': (params) => {
          const p = paramsObject(params);
          const data = p.data === undefined ? {} : p.data;
          if (!isObject(data)) throw invalidParams('data must be an object');
          return add(withTemplate(p, data as Partial<ClockData>), placeParam(p));
        },
        'clock.setOnlyIf': async (params) => {
          const p = paramsObject(params);
          const id = stringParam(p, 'id');
          const item = clockOf(id);
          if (item === undefined) throw invalidParams(`no clock ${id}`);
          if (p.command === null) return call('item.update', { id, data: { onlyIf: null } });
          const command = stringParam(p, 'command').trim();
          if (command === '') throw invalidParams('give the command to run before each fire, or null for none');
          if (command.length > MAX_CLOCK_ONLY_IF) throw invalidParams(`the command is over ${MAX_CLOCK_ONLY_IF} characters`);
          const cwd = await whereItRuns(item.data, item.zoneId);
          if (cwd === undefined) throw invalidParams('this clock has nowhere to run a script: join it to an agent or put it in a zone');
          const { fingerprint } = await scripts.plan(command, cwd);
          log(`clock ${id}: only if ${command}`);
          return call('item.update', { id, data: { onlyIf: { command, cwd, fingerprint } } });
        },
        'agent.setSchedule': (params) => {
          const p = paramsObject(params);
          const sessionId = stringParam(p, 'sessionId');
          if (p.schedule === null) return setSchedule(sessionId, null);
          const schedule = paramsObject(p.schedule);
          return setSchedule(sessionId, {
            cron: stringParam(schedule, 'cron'),
            prompt: stringParam(schedule, 'prompt'),
            enabled: optionalBooleanParam(schedule, 'enabled'),
          });
        },
      };
    },

    orchestratorHandlers<Context extends BoardConnection>(access: OrchestratorAccess, zones: () => Zone[]): RpcHandlers<OrchestratorClockMethods, Context> {
      /** The agent `sessionId` names: any agent on the board. */
      const reachable = (sessionId: string) => agentNamed(agents, sessionId);
      return {
        'orchestrator.addClock': (params, connection) => {
          const p = paramsObject(params);
          const me = access.caller('orchestrator.addClock', p, connection);
          const entry = { detail: '' };
          return access.logged(me, 'add-clock', entry, async () => {
            if (!isObject(p.data)) throw invalidParams('data must be an object');
            // The script runs as the user, outside any agent's permissions: only the user sets one.
            if (p.data.onlyIf != null) throw outOfScope("only the user sets a clock's only-if script");
            const data = { ...newClockData(), ...withTemplate(p, p.data as Partial<ClockData>), onlyIf: null };
            if (typeof data.prompt !== 'string' || data.prompt.trim() === '') throw invalidParams('give the clock its prompt');
            if (data.handoffTo !== null && data.result === 'handoff') reachable(data.handoffTo);
            let item: BoardItem;
            if (data.does === 'message' && (data.agent !== null || data.startsAgent !== true)) {
              if (data.agent === null) throw invalidParams('give the agent the clock messages');
              const agent = reachable(data.agent);
              item = await add(data, { beside: agent.sessionId });
              entry.detail = `${cronWords(data.cron)}, messaging ${agent.name}`;
            } else {
              const zoneId = optionalStringParam(p, 'zoneId') ?? me.zoneId;
              const zone = zones().find((each) => each.id === zoneId);
              if (zone === undefined) throw invalidParams(zoneId === null ? 'name the zone its fresh agents start in' : `no zone ${zoneId}`);
              // Zones are only groups: its fresh agents may start in any of them, as `orchestrator.spawn`'s do.
              // Beside the caller's own tile in that zone, else at the zone's top-left.
              const own = me.agent !== null && me.agent.zoneId === zone.id ? me.agent.sessionId : undefined;
              item = own === undefined ? await add({ ...data, agent: null }, { freeIn: zone.id }) : await add({ ...data, agent: null }, { beside: own });
              entry.detail = `${cronWords(data.cron)}, starting ${data.does === 'fresh' ? 'a fresh agent' : 'its agent'} in ${zone.name}`;
            }
            markMadeBy.run(me.agent?.sessionId ?? null, item.id);
            (entry as { on?: { id: string; name: string } }).on = { id: item.id, name: `clock ${cronWords(data.cron)}` };
            return item;
          });
        },
        'orchestrator.removeClock': (params, connection) => {
          const p = paramsObject(params);
          const me = access.caller('orchestrator.removeClock', p, connection);
          const entry: { detail: string; on?: { id: string; name: string } } = { detail: '' };
          return access.logged(me, 'remove-clock', entry, async () => {
            const id = stringParam(p, 'id');
            const row = selectMadeBy.get(id) as { made_by: string | null } | undefined;
            if (row === undefined) throw invalidParams(`no clock ${id}`);
            const { data } = clockOf(id)!;
            entry.on = { id, name: `clock ${cronWords(data.cron)}` };
            if (!access.madeByCrew(me, row.made_by)) throw outOfScope('that clock is not one you, or an agent you started, made');
            await call('item.delete', { id });
            return null;
          });
        },
      };
    },

    agentHandlers<Context extends BoardConnection>(sources: BoardCallerSources): RpcHandlers<AgentClockMethods, Context> {
      /** The live agent whose own session holds the call's board token: never a shell's, nor an ended agent's. */
      const caller = (p: Record<string, unknown>, connection: BoardConnection): Agent => {
        const who = boardCaller(sources, stringParam(p, 'token'), connection);
        const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
        if (me === undefined || !isOwnLiveSession(me, who.sessionId)) throw invalidParams("only a live agent has a clock of its own, from its own session: not a shell, nor an ended agent's");
        return me;
      };
      return {
        'clock.self': (params, connection) => {
          const p = paramsObject(params);
          return changeSelf(caller(p, connection), p);
        },
        'clock.addSelf': async (params, connection) => {
          const p = paramsObject(params);
          const me = caller(p, connection);
          const from = withTemplate(p, {});
          const prompt = (optionalStringParam(p, 'prompt') ?? from.prompt ?? '').trim();
          if (prompt === '') throw invalidParams('give the clock its prompt: what it sends you');
          const cron = (optionalStringParam(p, 'cron') ?? from.cron)?.trim();
          if (cron === undefined) throw invalidParams("give the clock's cron expression");
          // A template that hibernates its agent hibernates you; any other leaves you idle.
          const after = optionalStringParam(p, 'after') ?? (from.does === 'message' && from.hibernate === true ? 'hibernate' : 'idle');
          if (after !== 'hibernate' && after !== 'idle') throw invalidParams('after must be hibernate or idle: a clock of your own messages you');
          const startsFresh = conversationParam(p) ?? from.startsFresh;
          // Made by no one, as the clock the user gives an agent is: its fresh agents, should it start them, are no one's crew.
          const item = await add({ ...from, cron, prompt, ...withClockMode(after), ...(startsFresh === undefined ? {} : { startsFresh }), startsAgent: false, agent: me.sessionId }, { beside: me.sessionId });
          log(`clock ${item.id}: ${me.name} added it, messaging itself`);
          return item;
        },
      };
    },

    onEvent(event) {
      if (event.type === 'item.updated' && event.item.kind === 'clock') {
        schedules.replan(event.item.id);
        dropClockFlag(event.item.id);
        dropPauseIfChanged(event.item.id);
        offDates.check();
      } else if (event.type === 'item.removed') {
        schedules.replan(event.id);
        dropClockFlag(event.id);
        dropPauseIfChanged(event.id);
      }
      else if (event.type === 'agent.updated') {
        noteFlag(event.agent);
        failIfOver(event.agent.sessionId, event.agent);
        dropPauseIfMoved(event.agent);
      }
      else if (event.type === 'agent.removed') {
        failIfOver(event.sessionId, undefined);
        dropPause(event.sessionId, 'not paused: it was removed first');
      }
    },

    turnEnded,
    turnCut,

    processesReadable(sessionId) {
      const pause = pauses.get(sessionId);
      if (pause === undefined || !pause.waits) return;
      pause.waits = false;
      void pauseAfterRun(sessionId, pause);
    },

    resumeRuns() {
      // The agents are there to keep a to-do now: a day that came while the daemon was stopped reminds at once.
      offDates.check();
      const clocksOwn = new Set<string>();
      // A run with its result kept is done; one whose agent the app stopped says so, and closes it as its clock says; one whose agent never started, or
      // has ended or gone since, fails; one whose agent is still at work carries on.
      for (const run of schedules.running()) {
        const agent = run.sessionId === null ? undefined : agents.get(run.sessionId);
        if (!run.fresh || (run.sessionId !== null && ownsRun(run, run.sessionId))) {
          // Its agent is the clock's own, never closed: a restart that stopped it ends the run, and Resume all or the next run wakes it.
          // One whose message waits in the outbox still: its run goes on, typed to the agent's next session.
          if (agent?.state === 'stopped-by-restart' && !keptFor(run, run.sessionId!)) schedules.updateRun(run.runId, { outcome: 'failed', reason: STOPPED_DURING, finishedAt: now() });
          else if (agent?.state !== 'stopped-by-restart') failIfOver(run.sessionId!, agent);
          continue;
        }
        if (run.result !== null) schedules.updateRun(run.runId, { outcome: 'done', reason: 'the app stopped as it finished', finishedAt: now() });
        else if (run.sessionId === null) schedules.updateRun(run.runId, { outcome: 'failed', reason: 'the app stopped as it started', finishedAt: now() });
        else if (agent?.state === 'stopped-by-restart') {
          clocksOwn.add(run.sessionId);
          void stoppedDuring(run, run.sessionId).catch((error: unknown) => log(`clock ${run.clockId}: could not close its agent: ${(error as Error).message}`));
        } else failIfOver(run.sessionId, agent);
      }
      return clocksOwn;
    },

    agentRemoved(sessionId) {
      for (const clockId of schedules.joinedTo(sessionId)) {
        const data = clockOf(clockId)?.data;
        if (data === undefined) continue;
        const patch = { ...(data.agent === sessionId ? { agent: null } : {}), ...(data.handoffTo === sessionId ? { handoffTo: null } : {}) };
        void call('item.update', { id: clockId, data: patch })
          .catch((error: unknown) => log(`clock ${clockId}: could not unjoin it: ${(error as Error).message}`));
      }
    },

    wakeHeld(sessionId, key) {
      const clockId = key === undefined ? undefined : clockOfKey(key);
      if (clockId === undefined) return undefined;
      const data = clockOf(clockId)?.data;
      const gone =
        data === undefined ? 'its clock was deleted' : !data.enabled ? 'its clock was turned off' : data.does !== 'message' || data.agent !== sessionId ? 'its clock no longer messages it' : undefined;
      if (gone === undefined) return schedules.boardPaused(clockId) ? { hold: BOARD_PAUSED } : undefined;
      const run = schedules.runOf(sessionId);
      if (run !== undefined && run.clockId === clockId && !run.fresh) schedules.updateRun(run.runId, { outcome: 'skipped', reason: `${gone} before its run was typed`, finishedAt: now() });
      return { drop: gone };
    },

    close: () => {
      closed = true;
      schedules.close();
      offDates.close();
      shell?.stop();
    },
  };
}

function placeParam(p: Record<string, unknown>): ClockPlace {
  const place = p.place;
  if (!isObject(place)) throw invalidParams('place must be { beside } or { zoneId, x, y }');
  if (place.beside !== undefined) return { beside: stringParam(place, 'beside') };
  const zoneId = place.zoneId === null ? null : stringParam(place, 'zoneId');
  return { zoneId, x: finiteNumberParam(place, 'x'), y: finiteNumberParam(place, 'y') };
}
