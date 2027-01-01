import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from './clock.ts';
import { nextRun, parseCron, type Cron, type WaitingSkips } from './cron.ts';
import { BOARD_PAUSED, CLOCK_RUNS_KEPT, WAITING_FOR_YOU, type AgentSchedule, type ClockChange, type ClockData, type ClockRun, type ClockRunOutcome, type ClockSkips, type ClockStatus } from './protocol.ts';

/**
 * The longest the scheduler sleeps before it looks at the clock again. Timers don't count time the machine spends
 * asleep, so a fire time it slept through goes off within a minute of waking.
 */
const MAX_TIMER_MS = 60_000;

/**
 * How a run or a delivery went: started, or not and why. Started: `unsent` when it was typed at a live agent's prompt
 * but no turn started (it is still there, unsent); `queued` when the agent's session wasn't up yet (it is typed once it
 * is, after its first prompt). Not started: `busy` when only because the agent can't take it now, and it may go once
 * the agent is free; `askUser` when only the user could start it now (its shell runs something), so a sender that
 * can't ask them keeps it as undelivered.
 */
export type RunStart = { started: true; unsent?: boolean; queued?: boolean } | { started: false; reason: string; busy?: boolean; askUser?: boolean };

/** A clock as the scheduler fires it: its item id, its zone and its data. */
export interface FiringClock {
  id: string;
  zoneId: string | null;
  x: number;
  y: number;
  height: number;
  data: ClockData;
}

/**
 * What firing a clock did: a run that started or skipped at once, or one still `running` (a fresh agent's), which
 * `start` begins once its run has its row.
 */
export type Fired =
  | (RunStart & { sessionId?: string; agentName?: string; awaitsTurn?: boolean; onRun?(runId: number): void })
  | { running: true; start(runId: number): void; joins?: boolean };

/** What a run's row may be changed to, once it has fired. */
export interface RunPatch {
  outcome?: ClockRunOutcome;
  reason?: string | null;
  sessionId?: string | null;
  agentName?: string | null;
  finishedAt?: string | null;
  result?: string | null;
  flag?: string | null;
  /**
   * Whether it waits for the turn its message started to end: set on a run that fired as `running` (its only-if script
   * ran first) once its message is typed. The clock's earlier runs still waiting for a turn are settled then.
   */
  awaitsTurn?: boolean;
}

export interface ScheduleHostOptions {
  db: DatabaseSync;
  clock: Clock;
  /**
   * Does what the clock does: messages its agent, or starts a fresh agent (`running`, until `ScheduleHost.updateRun`
   * settles its run). `count` is which run of the clock it is, from 1.
   */
  fire(clock: FiringClock, count: number): Fired;
  /** Called once a firing's run is recorded, with the clock's status then: what it fired, or the skips in a row. */
  afterFire?(clock: FiringClock, status: ClockStatus): void;
  /** Called after a clock is planned again or fires, or a run of it changes, so clients hear of it. */
  onChange(clockId: string): void;
  log(message: string): void;
}

export interface ScheduleHost {
  /** Plans the clock again from its item as stored now: after it is made, changed or deleted. */
  replan(clockId: string): void;
  /** The clock's status, or null if there is no such clock. */
  status(clockId: string): ClockStatus | null;
  /**
   * The clock's latest skips in a row as its agent waited for you, however many: its status lists only the last
   * `CLOCK_RUNS_KEPT` runs. Null if its latest run is no such skip.
   */
  waitingSkips(clockId: string): WaitingSkips | null;
  statuses(): ClockStatus[];
  /** Fires the clock now, as its fire time would, keeping its next fire time; undefined for no such clock. */
  runNow(clockId: string): ClockStatus | undefined;
  /** The agent's schedule: the clock that messages it, the soonest of them; null if none does. */
  forAgent(sessionId: string): AgentSchedule | null;
  /** The ids of the clocks that message the agent, or hand fresh agents' results to it. */
  joinedTo(sessionId: string): string[];
  /**
   * The run the agent is doing, if it is doing one: a fresh agent's (`fresh`), or the turn a clock's message started in
   * it, which the run waits to end. `firedAt` is when it went off.
   */
  runOf(sessionId: string): OpenRun | undefined;
  /** Every run still going: a fresh agent's `running`, or one waiting for its turn to end, as left by a daemon that stopped during it too. */
  running(): (OpenRun & { sessionId: string | null; result: string | null })[];
  /** Changes a run, and tells clients. */
  updateRun(runId: number, patch: RunPatch, closing?: boolean): void;
  /** Keeps a change an agent made to its own clock, and tells clients. */
  recordChange(clockId: string, change: Omit<ClockChange, 'id'>): void;
  /** The changes kept for the run. */
  changesOf(runId: number): ClockChange[];
  /** Whether any clock is planned: the daemon stays up for them. */
  hasEnabled(): boolean;
  /** Whether the clock's board is paused: one in a huddle is on its huddle's board. */
  boardPaused(clockId: string): boolean;
  /** Stops firing. */
  close(): void;
}

/** A run still going: a fresh agent's, or one waiting for the turn its message started to end. */
export interface OpenRun {
  runId: number;
  clockId: string;
  fresh: boolean;
  firedAt: string;
  /** Why its agent flagged you during it, as recorded so far. */
  flag: string | null;
  /** Whether it starts its clock's own agent and joins it (`startsAgent`): it settles as a message's run does. */
  joins: boolean;
}

interface ItemRow {
  id: string;
  zone_id: string | null;
  x: number;
  y: number;
  height: number;
  data: string;
}

interface RunRow {
  id: number;
  clock_id: string;
  due_at: string;
  fired_at: string;
  outcome: ClockRunOutcome;
  reason: string | null;
  session_id: string | null;
  agent_name: string | null;
  finished_at: string | null;
  result: string | null;
  awaits_turn: number;
  flag_reason: string | null;
  joins: number;
}

/**
 * Whether the clock has what it needs to fire: on, a prompt, and an agent to message or a zone to start one in. An
 * unjoined clock that starts its own agent (`startsAgent`) needs the zone too.
 */
function clockIsSet(data: ClockData, zoneId: string | null): boolean {
  if (!data.enabled || data.prompt.trim() === '') return false;
  if (data.does === 'message' && data.agent !== null) return true;
  return (data.does === 'fresh' || data.startsAgent === true) && zoneId !== null;
}

/**
 * Fires the clocks on the board (board items of kind `clock`). Their schedules live in the items' data, so they survive
 * restarts; their next fire times are worked out from the time whenever the scheduler starts or a clock changes, so a
 * fire time that passed while the daemon was down is not caught up on. Each time a clock fires, the run it started,
 * or why it skipped, is recorded in `clock_runs`; one whose last run is still going skips.
 *
 * Every time it wakes (at least once a minute) it works out again each fire time not yet due, so a clock set back, or
 * a change of time zone (`process.env.TZ`), moves the fire times with it.
 */
export function createScheduleHost(options: ScheduleHostOptions): ScheduleHost {
  const { db, clock } = options;
  const select = "SELECT id, zone_id, x, y, height, data FROM board_items WHERE kind = 'clock'";
  const selectOne = db.prepare(`${select} AND id = ?`);
  const selectAll = db.prepare(`${select} ORDER BY z, rowid`);
  const selectMessaging = db.prepare(
    `${select} AND json_extract(data, '$.does') = 'message' AND json_extract(data, '$.agent') = ? ORDER BY z, rowid`,
  );
  const selectJoined = db.prepare(
    `SELECT id FROM board_items WHERE kind = 'clock' AND (json_extract(data, '$.agent') = ? OR json_extract(data, '$.handoffTo') = ?)`,
  );
  const insertRun = db.prepare(
    'INSERT INTO clock_runs (clock_id, due_at, fired_at, outcome, reason, session_id, agent_name, awaits_turn, joins) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
  );
  const selectRun = db.prepare('SELECT * FROM clock_runs WHERE id = ?');
  const selectRuns = db.prepare('SELECT * FROM clock_runs WHERE clock_id = ? ORDER BY id DESC LIMIT ?');
  const changeColumns = 'id, run_id AS runId, at, session_id AS sessionId, agent_name AS agentName, change, value, why';
  const selectChanges = db.prepare(`SELECT ${changeColumns} FROM clock_changes WHERE clock_id = ? ORDER BY id DESC LIMIT ?`);
  const selectRunChanges = db.prepare(`SELECT ${changeColumns} FROM clock_changes WHERE run_id = ? ORDER BY id`);
  const insertChange = db.prepare(
    'INSERT INTO clock_changes (clock_id, run_id, at, session_id, agent_name, change, value, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const countRuns = db.prepare('SELECT count(*) AS count FROM clock_runs WHERE clock_id = ?');
  // The skips in a row are the runs after its last that is not a skip: each reason once, the latest first.
  const selectSkips = db.prepare(
    `SELECT reason, count(*) AS count, min(fired_at) AS since FROM clock_runs WHERE clock_id = ?1 AND id > coalesce(
       (SELECT max(id) FROM clock_runs WHERE clock_id = ?1 AND outcome != 'skipped'), 0) GROUP BY reason ORDER BY max(id) DESC`,
  );
  // The skips in a row as its agent waited for you: the runs after its last that is not one.
  const selectWaitingSkips = db.prepare(
    `SELECT count(*) AS count, min(fired_at) AS since FROM clock_runs WHERE clock_id = ?1 AND id > coalesce(
       (SELECT max(id) FROM clock_runs WHERE clock_id = ?1 AND (outcome != 'skipped' OR reason IS NOT ?2)), 0)`,
  );
  // A run is going on while a fresh agent works at it (`running`), or while the turn its message started hasn't ended.
  const going = "(outcome = 'running' OR (awaits_turn = 1 AND finished_at IS NULL))";
  const selectRunning = db.prepare(`SELECT * FROM clock_runs WHERE ${going} ORDER BY id`);
  const selectRunningOf = db.prepare("SELECT id FROM clock_runs WHERE clock_id = ? AND outcome = 'running' LIMIT 1");
  const selectRunOf = db.prepare(`SELECT * FROM clock_runs WHERE session_id = ? AND ${going} ORDER BY id DESC LIMIT 1`);
  const settleEarlier = db.prepare(
    `UPDATE clock_runs SET outcome = 'failed', reason = 'its turn never ended before the next run', finished_at = ?
     WHERE clock_id = ? AND awaits_turn = 1 AND finished_at IS NULL AND id < ?`,
  );
  // A clock on a huddle's own board has no board of its own: it is on its huddle's.
  const selectBoardPaused = db.prepare(
    `SELECT 1 FROM board_items i JOIN boards b ON b.id = coalesce(i.board_id, (SELECT board_id FROM agents WHERE session_id = i.huddle))
     WHERE i.id = ? AND b.paused_at IS NOT NULL`,
  );
  const updateRunRow = db.prepare(
    `UPDATE clock_runs SET outcome = coalesce(?, outcome), reason = ?, session_id = ?, agent_name = ?, finished_at = ?, result = ?, flag_reason = ?, awaits_turn = coalesce(?, awaits_turn) WHERE id = ?`,
  );

  /** Each planned clock's cron, parsed, and next fire time. */
  const due = new Map<string, { text: string; cron: Cron; at: number }>();
  let cancelTimer: (() => void) | undefined;
  let closed = false;

  const parsedRow = (row: ItemRow): FiringClock => ({
    id: row.id,
    zoneId: row.zone_id,
    x: row.x,
    y: row.y,
    height: row.height,
    data: JSON.parse(row.data) as ClockData,
  });

  /**
   * Plans the clock's next fire time from now, or forgets it if it can't fire. One already planned on the same cron
   * keeps its time: a drag or a fold as it falls due, or after a sleep, doesn't lose that fire.
   */
  const plan = (row: ItemRow | undefined, id: string) => {
    const firing = row === undefined ? undefined : parsedRow(row);
    if (firing === undefined || !clockIsSet(firing.data, firing.zoneId)) {
      due.delete(id);
      return;
    }
    if (due.get(id)?.text === firing.data.cron) return;
    try {
      const cron = parseCron(firing.data.cron);
      due.set(id, { text: firing.data.cron, cron, at: nextRun(cron, new Date(clock.now())).getTime() });
    } catch (error) {
      due.delete(id);
      options.log(`ignoring clock ${id}: ${(error as Error).message}`);
    }
  };

  /** Sets the timer for the earliest fire time, or at most `MAX_TIMER_MS` from now. */
  const arm = () => {
    cancelTimer?.();
    cancelTimer = undefined;
    if (closed || due.size === 0) return;
    const earliest = Math.min(...[...due.values()].map((entry) => entry.at));
    cancelTimer = clock.setTimer(tick, Math.min(Math.max(0, earliest - clock.now()), MAX_TIMER_MS));
  };

  /**
   * Fires the clock, or records why it skipped. A fire time that comes due on a paused board (`held`) skips, recorded
   * and nothing more: a held clock never wakes or flags its agent, and its runs are never caught up on.
   */
  const fire = (firing: FiringClock, dueAt: number, now: number, held: boolean) => {
    const times = [new Date(dueAt).toISOString(), new Date(now).toISOString()] as const;
    const insert = (outcome: ClockRunOutcome, reason: string | null, sessionId: string | null = null, agentName: string | null = null, awaitsTurn = false, joins = false) =>
      (insertRun.get(firing.id, ...times, outcome, reason, sessionId, agentName, awaitsTurn ? 1 : 0, joins ? 1 : 0) as { id: number }).id;
    const recorded = () => {
      options.onChange(firing.id);
      const now = status(firing.id);
      if (now === null) return;
      // What its caller does with a run never stops the clocks: they are planned again after this.
      try {
        options.afterFire?.(firing, now);
      } catch (error) {
        options.log(`clock ${firing.id}: after its run: ${(error as Error).message}`);
      }
    };
    if (held && selectBoardPaused.get(firing.id) !== undefined) {
      insert('skipped', BOARD_PAUSED);
      options.log(`clock ${firing.id} skipped: its board is paused`);
      options.onChange(firing.id);
      return;
    }
    if (selectRunningOf.get(firing.id) !== undefined) {
      insert('skipped', 'its last run is still going');
      options.log(`clock ${firing.id} skipped: its last run is still going`);
      recorded();
      return;
    }
    const { count } = countRuns.get(firing.id) as { count: number };
    let fired: Fired;
    try {
      fired = options.fire(firing, count + 1);
    } catch (error) {
      fired = { started: false, reason: (error as Error).message };
    }
    if ('running' in fired) {
      fired.start(insert('running', null, null, null, false, fired.joins === true));
      options.log(`clock ${firing.id} fired: starting a fresh agent`);
    } else {
      const reason = fired.started ? null : fired.reason;
      const awaitsTurn = fired.started && fired.awaitsTurn === true;
      const runId = insert(fired.started ? 'started' : 'skipped', reason, fired.sessionId ?? null, fired.agentName ?? null, awaitsTurn);
      // A turn that never said it ended at all, not even as cut short, leaves its run going: the next one to start ends it.
      if (awaitsTurn) {
        settleEarlier.run(new Date(now).toISOString(), firing.id, runId);
        fired.onRun?.(runId);
      }
      options.log(`clock ${firing.id} fired: ${reason === null ? 'started a run' : `skipped, ${reason}`}`);
    }
    recorded();
  };

  function tick() {
    cancelTimer = undefined;
    const now = clock.now();
    for (const [id, entry] of due) {
      if (entry.at <= now) {
        const row = selectOne.get(id) as ItemRow | undefined;
        // Deleted since it was planned.
        if (row === undefined) {
          due.delete(id);
          continue;
        }
        fire(parsedRow(row), entry.at, now, true);
      }
      // Once for however many fire times were missed, then on from now. One not yet due is worked out again too: the
      // same time unless the clock went back or the time zone changed.
      if (due.has(id)) entry.at = nextRun(entry.cron, new Date(now)).getTime();
    }
    arm();
  }

  const toRun = (row: RunRow): ClockRun => ({
    id: row.id,
    dueAt: row.due_at,
    firedAt: row.fired_at,
    outcome: row.outcome,
    reason: row.reason,
    sessionId: row.session_id,
    agentName: row.agent_name,
    finishedAt: row.finished_at,
    result: row.result,
    awaitsTurn: row.awaits_turn === 1,
    flag: row.flag_reason,
  });

  const openRun = (row: RunRow): OpenRun => ({ runId: row.id, clockId: row.clock_id, fresh: row.outcome === 'running', firedAt: row.fired_at, flag: row.flag_reason, joins: row.joins === 1 });

  const nextRunAt = (id: string): string | null => {
    const next = due.get(id);
    return next === undefined ? null : new Date(next.at).toISOString();
  };

  const skipsOf = (id: string, latest: ClockRun | undefined): ClockSkips | null => {
    if (latest?.outcome !== 'skipped') return null;
    const rows = selectSkips.all(id) as { reason: string | null; count: number; since: string }[];
    const reasons = rows.flatMap((row) => (row.reason === null ? [] : [row.reason]));
    return { count: rows.reduce((sum, row) => sum + row.count, 0), since: rows.map((row) => row.since).sort()[0]!, reasons };
  };

  function status(id: string): ClockStatus | null {
    if (selectOne.get(id) === undefined) return null;
    const runs = (selectRuns.all(id, CLOCK_RUNS_KEPT) as unknown as RunRow[]).map(toRun);
    const changes = selectChanges.all(id, CLOCK_RUNS_KEPT) as unknown as ClockChange[];
    return { id, nextRunAt: nextRunAt(id), runs, skips: skipsOf(id, runs[0]), changes };
  }

  function recordChange(clockId: string, change: Omit<ClockChange, 'id'>) {
    insertChange.run(clockId, change.runId, change.at, change.sessionId, change.agentName, change.change, change.value, change.why);
    options.onChange(clockId);
  }

  function updateRun(runId: number, patch: RunPatch) {
    const row = selectRun.get(runId) as RunRow | undefined;
    if (row === undefined) return;
    const pick = <K extends keyof RunPatch>(key: K, was: RunPatch[K]) => (key in patch ? patch[key] : was) ?? null;
    updateRunRow.run(
      patch.outcome ?? null,
      pick('reason', row.reason),
      pick('sessionId', row.session_id),
      pick('agentName', row.agent_name),
      pick('finishedAt', row.finished_at),
      pick('result', row.result),
      pick('flag', row.flag_reason),
      patch.awaitsTurn === undefined ? null : patch.awaitsTurn ? 1 : 0,
      runId,
    );
    if (patch.awaitsTurn === true) settleEarlier.run(new Date(clock.now()).toISOString(), row.clock_id, runId);
  }

  for (const row of selectAll.all() as unknown as ItemRow[]) plan(row, row.id);
  arm();

  const waitingSkips = (clockId: string): WaitingSkips | null => {
    const { count, since } = selectWaitingSkips.get(clockId, WAITING_FOR_YOU) as { count: number; since: string | null };
    return count === 0 || since === null ? null : { count, since };
  };

  return {
    replan(clockId) {
      plan(selectOne.get(clockId) as ItemRow | undefined, clockId);
      arm();
      options.onChange(clockId);
    },

    status,
    waitingSkips,
    statuses: () => (selectAll.all() as unknown as ItemRow[]).map((row) => status(row.id)!),

    runNow(clockId) {
      const row = selectOne.get(clockId) as ItemRow | undefined;
      if (row === undefined) return undefined;
      const now = clock.now();
      // Asked for by the user, so it fires on a paused board too.
      fire(parsedRow(row), now, now, false);
      return status(clockId) ?? undefined;
    },

    forAgent(sessionId) {
      const rows = selectMessaging.all(sessionId) as unknown as ItemRow[];
      if (rows.length === 0) return null;
      // The soonest it fires, else the first made.
      const planned = rows.filter((row) => due.has(row.id)).sort((a, b) => due.get(a.id)!.at - due.get(b.id)!.at);
      const row = planned[0] ?? rows[0]!;
      const data = parsedRow(row).data;
      const last = (selectRuns.all(row.id, 1) as unknown as RunRow[])[0];
      return {
        clockId: row.id,
        cron: data.cron,
        prompt: data.prompt,
        enabled: data.enabled,
        nextRunAt: nextRunAt(row.id),
        lastRun: last === undefined ? null : { dueAt: last.due_at, firedAt: last.fired_at, outcome: last.outcome, reason: last.reason },
        hibernates: data.hibernate === true,
        startsFresh: data.startsFresh === true,
      };
    },

    joinedTo: (sessionId) => (selectJoined.all(sessionId, sessionId) as { id: string }[]).map((row) => row.id),

    runOf(sessionId) {
      const row = selectRunOf.get(sessionId) as RunRow | undefined;
      return row === undefined ? undefined : openRun(row);
    },

    running: () => (selectRunning.all() as unknown as RunRow[]).map((row) => ({ ...openRun(row), sessionId: row.session_id, result: row.result })),

    updateRun(runId, patch, closing = false) {
      // A run settling as the daemon shuts down is settled once it starts again. `closing` is for one already settled.
      if (closed && !closing) return;
      updateRun(runId, patch);
      const row = selectRun.get(runId) as RunRow | undefined;
      if (row !== undefined) options.onChange(row.clock_id);
    },

    recordChange,

    changesOf: (runId) => selectRunChanges.all(runId) as unknown as ClockChange[],

    hasEnabled: () => due.size > 0,

    boardPaused: (clockId) => selectBoardPaused.get(clockId) !== undefined,

    close() {
      closed = true;
      arm();
    },
  };
}
