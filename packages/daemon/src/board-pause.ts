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
  pause(sessionId: string, by: string | null, why: string): Promise<Agent>;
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
}

const PAUSED_WHY = 'its board was paused';
const RESUMED_WHY = 'its board was resumed';

/**
 * A board's pause, agent by agent (`agents.board_pause`): each live agent on it is `pending` until it can be paused,
 * which is at once between turns, else as a turn of its ends with nothing to answer, and `rested` once paused. So a
 * resume wakes only the agents the pause paused: never one that was paused or resting already, nor one woken since (the
 * wake clears its mark), which stays awake as a rested agent a message wakes does. A mark is the board's: moved to
 * another board, an agent loses it (`boards.ts`).
 */
export function createBoardPause(options: BoardPauseOptions): BoardPause {
  const { db, agents, log } = options;
  const selectPaused = db.prepare('SELECT 1 FROM boards WHERE id = ? AND paused_at IS NOT NULL');
  const selectMark = db.prepare('SELECT board_pause AS mark, board_id AS boardId FROM agents WHERE session_id = ?');
  const setMark = db.prepare('UPDATE agents SET board_pause = ? WHERE session_id = ?');
  const clearBoard = db.prepare('UPDATE agents SET board_pause = NULL WHERE board_id = ?');
  const selectRested = db.prepare("SELECT session_id AS sessionId FROM agents WHERE board_id = ? AND board_pause = 'rested'");
  // A clock in a huddle is on its huddle's board.
  const selectClocks = db.prepare(
    `SELECT i.id FROM board_items i WHERE i.kind = 'clock'
       AND coalesce(i.board_id, (SELECT board_id FROM agents WHERE session_id = i.huddle)) = ?`,
  );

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
    void Promise.resolve()
      .then(() => agents.pause(sessionId, null, PAUSED_WHY))
      .then(
        () => log(`paused agent ${sessionId}: ${PAUSED_WHY}`),
        (error: unknown) => {
          log(`agent ${sessionId} pauses with its board later: ${(error as Error).message}`);
          if ((selectMark.get(sessionId) as { mark: string | null } | undefined)?.mark === 'rested') setMark.run('pending', sessionId);
        },
      )
      // The daemon may be shutting down, its database closed.
      .catch((error: unknown) => log(`agent ${sessionId} was paused with its board, and that failed: ${(error as Error).message}`));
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
      void Promise.resolve().then(() => tryPause(sessionId));
    },
  };
}
