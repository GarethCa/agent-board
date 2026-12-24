import type { DatabaseSync } from 'node:sqlite';
import { isWaitingOnYou, pauseRefusal, type Agent, type BoardPausePreview } from './protocol.ts';

/** What a board's pause asks of its agents. */
export interface BoardPauseAgents {
  list(): Agent[];
  get(sessionId: string): Agent | undefined;
  /** Why the agent may not rest now, as `rest` checks: a flag up, a command in the background, a message waiting. */
  restRefusal(sessionId: string): string | undefined;
  /** The pause under way of the agent, settled once its session has stopped; undefined if none is. */
  pausing(sessionId: string): Promise<void> | undefined;
  /** Pauses the agent, unless `wanted` says no once what the pause waits for first (a look at what runs) is over. */
  pause(sessionId: string, by: string | null, why: string, wanted: () => boolean): Promise<Agent>;
  resume(sessionId: string, why: string, force: boolean): Promise<Agent>;
}

export interface BoardPauseOptions {
  db: DatabaseSync;
  agents: BoardPauseAgents;
  /** Whether a clock has a next fire time. */
  clockPlanned(clockId: string): boolean;
  log(line: string): void;
}

export interface BoardPause {
  preview(boardId: string): BoardPausePreview;
  /** After the board is marked paused: pauses its agents between turns now, and marks the rest to pause later. */
  paused(boardId: string): void;
  /** After the board is marked running again: wakes the agents its pause paused, and forgets the rest. */
  resumed(boardId: string): void;
  /**
   * What kept an agent awake may be over (its turn ended or was cut short, its flag came down, the running processes can
   * be read again): one its board's pause waits for pauses now, if it may. Called after its turn's own rest.
   */
  mayPause(sessionId: string): void;
  /**
   * What the restart stopped is back: an agent whose pause had yet to stop it as the last daemon stopped is one its
   * board's pause waits for again, and pauses now, if it may. The others the pause waits for still wait for their turn
   * to end: what held one back may have gone with the last daemon, as a needs-you flag does, and it still needs you.
   */
  backAfterRestart(): void;
}

const PAUSED_WHY = 'its board was paused';
const RESUMED_WHY = 'its board was resumed';

/**
 * A board's pause, agent by agent (`agents.board_pause`): each live agent on it is `pending` until it can be paused,
 * which is at once between turns, else as a turn of its ends with nothing to answer, and `rested` once paused. So a
 * resume wakes only the agents the pause paused: never one that was paused or resting already, nor one woken since (the
 * wake clears its mark), which stays awake as a rested agent a message wakes does. A mark is the board's: moved to
 * another board, an agent loses it (`boards.ts`). `rested` is saved before the pause has stopped the agent, so one the
 * daemon stopped before that is `pending` again once the next start has brought it back.
 */
export function createBoardPause(options: BoardPauseOptions): BoardPause {
  const { db, agents, log } = options;
  const selectPaused = db.prepare('SELECT 1 FROM boards WHERE id = ? AND paused_at IS NOT NULL');
  const selectMark = db.prepare('SELECT board_pause AS mark, board_id AS boardId FROM agents WHERE session_id = ?');
  const setMark = db.prepare('UPDATE agents SET board_pause = ? WHERE session_id = ?');
  const clearBoard = db.prepare('UPDATE agents SET board_pause = NULL WHERE board_id = ?');
  const selectRested = db.prepare("SELECT session_id AS sessionId FROM agents WHERE board_id = ? AND board_pause = 'rested'");
  // Marked `rested` before its pause stopped it (`tryPause`), and awake: `hibernated_at` is saved as a pause stops one.
  const selectUnstopped = db.prepare(
    `SELECT a.session_id AS sessionId FROM agents a JOIN sessions s ON s.id = a.session_id
     WHERE a.board_pause = 'rested' AND a.hibernated_at IS NULL AND s.ended_at IS NULL`,
  );
  // A clock in a huddle is on its huddle's board.
  const selectClocks = db.prepare(
    `SELECT i.id FROM board_items i WHERE i.kind = 'clock'
       AND coalesce(i.board_id, (SELECT board_id FROM agents WHERE session_id = i.huddle)) = ?`,
  );

  /**
   * Each agent's newest pause by its board, until it is over: it may wait for a look at what the agent runs before it
   * stops it. Its board's resume calls it off, and a pause after that is another.
   */
  const attempts = new Map<string, symbol>();
  const markOf = (sessionId: string) => (selectMark.get(sessionId) as { mark: string | null } | undefined)?.mark;

  const isPaused = (boardId: string | null) => boardId !== null && selectPaused.get(boardId) !== undefined;
  /** Its live agents a pause reaches: not ended, and not paused already. */
  const reached = (boardId: string) => agents.list().filter((agent) => agent.boardId === boardId && agent.endedAt === null && agent.state !== 'hibernated');
  const waitsOnYou = (agent: Agent) => agent.flag !== null || isWaitingOnYou(agent);

  /** Pauses an agent the pause waits for, if it may pause now; else it waits for the next turn of its to end. */
  const tryPause = (sessionId: string) => {
    const agent = agents.get(sessionId);
    const row = selectMark.get(sessionId) as { mark: string | null; boardId: string | null } | undefined;
    if (agent === undefined || row?.mark !== 'pending') return;
    if (!isPaused(row.boardId)) {
      setMark.run(null, sessionId);
      return;
    }
    const refusal = pauseRefusal(agent) ?? agents.restRefusal(sessionId);
    if (refusal !== undefined) {
      log(`agent ${sessionId} pauses with its board later: ${refusal}`);
      return;
    }
    // Marked before it is paused, so a resume as it stops still finds it, and wakes it once stopped.
    setMark.run('rested', sessionId);
    const attempt = Symbol(sessionId);
    attempts.set(sessionId, attempt);
    const current = () => attempts.get(sessionId) === attempt;
    // Moved to another board, the agent has lost its mark: this board's pause is not for it any more.
    const wanted = () => current() && markOf(sessionId) === 'rested';
    void Promise.resolve()
      .then(() => agents.pause(sessionId, null, PAUSED_WHY, wanted))
      .then(
        () => log(`paused agent ${sessionId}: ${PAUSED_WHY}`),
        (error: unknown) => {
          if (!wanted()) {
            log(`agent ${sessionId} was not paused with its board, which no longer asks it: ${(error as Error).message}`);
            return;
          }
          log(`agent ${sessionId} pauses with its board later: ${(error as Error).message}`);
          setMark.run('pending', sessionId);
        },
      )
      .finally(() => {
        if (current()) attempts.delete(sessionId);
      })
      // The daemon may be shutting down, its database closed.
      .catch((error: unknown) => log(`agent ${sessionId} was paused with its board, and that failed: ${(error as Error).message}`));
  };

  /**
   * `tryPause`, but for one a restart cut off mid-turn: it waits at its prompt for the user's Continue, which a pause
   * would forget, and pauses as that turn ends.
   */
  const tryUnlessCutOff = (sessionId: string) => {
    if (agents.get(sessionId)?.cutOffMidTurn !== true) tryPause(sessionId);
  };

  /**
   * Wakes an agent the pause rested, as its board resumes, once any pause of it under way has stopped it. Paused again
   * by then, the board's new pause holds it: rested by that one. Woken just as the board is paused again, the new pause
   * waits for it as for any other. Moved to another board meanwhile, it is no longer this board's to wake.
   */
  const wake = (sessionId: string, boardId: string) => {
    const agent = agents.get(sessionId);
    if (agent?.state !== 'hibernated' || agent.boardId !== boardId) return;
    if (isPaused(agent.boardId)) {
      // The new pause has nothing left to stop: refused once its own wait is over, it would mark the agent as still to pause.
      attempts.delete(sessionId);
      setMark.run('rested', sessionId);
      return;
    }
    void agents.resume(sessionId, RESUMED_WHY, false).then(
      (woken) => {
        log(`woke agent ${sessionId}: ${RESUMED_WHY}`);
        if (!isPaused(woken.boardId)) return;
        setMark.run('pending', sessionId);
        tryPause(sessionId);
      },
      (error: unknown) => log(`agent ${sessionId} was not woken as its board resumed: ${(error as Error).message}`),
    );
  };

  return {
    preview(boardId) {
      const counts = { pausesNow: 0, midTurn: 0, waitingOnYou: 0 };
      for (const agent of reached(boardId)) {
        if (waitsOnYou(agent)) counts.waitingOnYou++;
        // As `tryPause` checks: a command in the background or a message at its prompt keeps it up past this turn too.
        else if (pauseRefusal(agent) === undefined && agents.restRefusal(agent.sessionId) === undefined) counts.pausesNow++;
        else counts.midTurn++;
      }
      const clocks = (selectClocks.all(boardId) as { id: string }[]).filter((clock) => options.clockPlanned(clock.id)).length;
      return { ...counts, clocks };
    },

    paused(boardId) {
      clearBoard.run(boardId);
      const live = reached(boardId);
      for (const agent of live) setMark.run('pending', agent.sessionId);
      for (const agent of live) tryPause(agent.sessionId);
    },

    resumed(boardId) {
      const rested = (selectRested.all(boardId) as { sessionId: string }[]).map((row) => row.sessionId);
      clearBoard.run(boardId);
      for (const sessionId of rested) {
        // One whose pause has yet to stop it stays awake.
        attempts.delete(sessionId);
        // One still stopping is woken once stopped; a pause of it that failed leaves it awake, as wake sees.
        const stopping = agents.pausing(sessionId) ?? Promise.resolve();
        void stopping
          .then(
            () => wake(sessionId, boardId),
            () => wake(sessionId, boardId),
          )
          // The daemon may be shutting down, its database closed.
          .catch((error: unknown) => log(`agent ${sessionId} was not woken as its board resumed: ${(error as Error).message}`));
      }
    },

    mayPause(sessionId) {
      // After what else its turn's end does, its own rest among it: the checks see the agent as it is then.
      void Promise.resolve().then(() => tryUnlessCutOff(sessionId));
    },

    backAfterRestart() {
      for (const { sessionId } of selectUnstopped.all() as { sessionId: string }[]) {
        // One a pause asked for since the start is stopping now.
        if (attempts.has(sessionId)) continue;
        setMark.run('pending', sessionId);
        tryUnlessCutOff(sessionId);
      }
    },
  };
}
