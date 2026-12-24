import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createBoardPause, type BoardPauseAgents } from '../src/board-pause.ts';
import { migrate } from '../src/migrate.ts';
import type { Agent } from '../src/protocol.ts';
import { agent as agentFixture } from './shelf-fixtures.ts';

/**
 * A migrated database with two boards, `b` and `other`, and a board pause over fake agents: each pause and resume the
 * pause asks of them is recorded, and moves the agent to `hibernated` or back to `idle`. An agent in `held` takes its
 * time: its pause or wake is under way until `release` lets it finish, as a session's stop can take seconds. The pause of
 * one in `looking` waits, before it starts to stop the agent, until `looked` ends its look for background commands.
 */
function setUp() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  migrate(db);
  db.prepare(
    "INSERT INTO boards (id, name, color, position, created_at, owner) VALUES ('b', 'Triage', '#4c6ef5', 1, '2026-12-01', 'me'), ('other', 'Other', '#4c6ef5', 2, '2026-12-01', 'me')",
  ).run();
  const agents = new Map<string, Agent>();
  const paused: { sessionId: string; by: string | null; why: string }[] = [];
  const resumed: string[] = [];
  const refusals = new Map<string, string>();
  const failing = new Set<string>();
  const planned = new Set<string>();
  const held = new Set<string>();
  const releases = new Map<string, () => void>();
  const pausings = new Map<string, Promise<void>>();
  const looking = new Set<string>();
  const looks = new Map<string, (() => void)[]>();
  const looked = async (sessionId: string) => {
    looking.delete(sessionId);
    for (const done of looks.get(sessionId) ?? []) done();
    looks.delete(sessionId);
    await settle();
  };
  /** Runs `done` at once, or once released if the agent is held. */
  const inTime = (sessionId: string, done: () => void): Promise<void> => {
    if (!held.has(sessionId)) return Promise.resolve().then(done);
    return new Promise<void>((resolve) => releases.set(sessionId, resolve)).then(done);
  };
  const release = async (sessionId: string) => {
    releases.get(sessionId)!();
    releases.delete(sessionId);
    await settle();
  };
  const host: BoardPauseAgents = {
    list: () => [...agents.values()],
    get: (sessionId) => agents.get(sessionId),
    restRefusal: (sessionId) => refusals.get(sessionId),
    pausing: (sessionId) => pausings.get(sessionId),
    pause: async (sessionId, by, why, wanted) => {
      if (looking.has(sessionId)) await new Promise<void>((resolve) => looks.set(sessionId, [...(looks.get(sessionId) ?? []), resolve]));
      if (!wanted()) throw new Error('it is no longer asked to pause');
      if (failing.has(sessionId)) throw new Error('its session would not stop');
      if (pausings.has(sessionId)) throw new Error('it is already being paused');
      if (agents.get(sessionId)?.state === 'hibernated') throw new Error('it is already paused');
      paused.push({ sessionId, by, why });
      // Saved before its session stops, as the lifecycle does.
      db.prepare("UPDATE agents SET hibernated_at = '2026-12-03T19:00:00.000Z' WHERE session_id = ?").run(sessionId);
      const stopped = inTime(sessionId, () => void set(sessionId, { state: 'hibernated' }));
      pausings.set(sessionId, stopped);
      await stopped;
      pausings.delete(sessionId);
      return agents.get(sessionId)!;
    },
    resume: async (sessionId) => {
      resumed.push(sessionId);
      // Woken, it is no longer one its board's pause paused, as the lifecycle clears it.
      await inTime(sessionId, () => {
        db.prepare('UPDATE agents SET board_pause = NULL, hibernated_at = NULL WHERE session_id = ?').run(sessionId);
        set(sessionId, { state: 'idle' });
      });
      return agents.get(sessionId)!;
    },
  };
  const log: string[] = [];
  let pause = createBoardPause({ db, agents: host, clockPlanned: (id) => planned.has(id), log: (line) => log.push(line) });

  function set(sessionId: string, fields: Partial<Agent>): Agent {
    const next = { ...agents.get(sessionId)!, ...fields };
    agents.set(sessionId, next);
    return next;
  }
  function add(sessionId: string, fields: Partial<Agent> = {}, boardId = 'b') {
    db.prepare("INSERT INTO sessions (id, harness, hook_token_sha256) VALUES (?, 'claude', ?)").run(sessionId, sessionId);
    db.prepare(
      "INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES (?, ?, '', 'main', '/repo', 'idle', '/repo', 0, ?)",
    ).run(sessionId, sessionId, boardId);
    agents.set(sessionId, agentFixture(sessionId, { boardId, ...fields }));
  }
  function addClock(id: string, boardId: string, on = true) {
    db.prepare("INSERT INTO board_items (id, kind, x, y, width, height, z, data, board_id) VALUES (?, 'clock', 0, 0, 256, 76, 1, '{}', ?)").run(id, boardId);
    if (on) planned.add(id);
  }
  /** Pauses board `b` as `boards.setPaused` does: its flag first, then its agents. */
  function pauseBoard() {
    db.prepare("UPDATE boards SET paused_at = '2026-12-03T19:00:00.000Z' WHERE id = 'b'").run();
    pause.paused('b');
  }
  function resumeBoard() {
    db.prepare("UPDATE boards SET paused_at = NULL WHERE id = 'b'").run();
    pause.resumed('b');
  }
  /** A message wakes a paused agent: the lifecycle clears its board's mark as it relaunches it. */
  function wokenByMessage(sessionId: string) {
    db.prepare('UPDATE agents SET board_pause = NULL WHERE session_id = ?').run(sessionId);
    set(sessionId, { state: 'running' });
  }
  /** Moves an agent to another board as `boards.moveItems` does: the board's mark stays behind. */
  function moveTo(sessionId: string, boardId: string) {
    db.prepare('UPDATE agents SET board_id = ?, board_pause = NULL WHERE session_id = ?').run(boardId, sessionId);
    set(sessionId, { boardId });
  }
  /** Ends an agent's turn as the daemon hears it, and lets what the turn's end does settle. */
  async function turnEnds(sessionId: string, fields: Partial<Agent> = { state: 'idle' }) {
    set(sessionId, fields);
    pause.mayPause(sessionId);
    await settle();
  }
  /**
   * The daemon stops, which ends every agent awake, and starts again: a new pause over the same database, with the agents
   * it stopped back at their prompts, or as `back` has them.
   */
  async function restart(back: Record<string, Partial<Agent>> = {}) {
    db.exec("UPDATE sessions SET stopped_by_restart = 1, ended_at = '2026-12-03T20:00:00.000Z' WHERE ended_at IS NULL");
    pause = createBoardPause({ db, agents: host, clockPlanned: (id) => planned.has(id), log: (line) => log.push(line) });
    for (const [sessionId, agent] of agents) {
      if (agent.endedAt !== null || agent.state === 'hibernated') continue;
      db.prepare('UPDATE sessions SET stopped_by_restart = 0, ended_at = NULL WHERE id = ?').run(sessionId);
      set(sessionId, { state: 'idle', ...back[sessionId] });
    }
    pause.backAfterRestart();
    await settle();
  }
  const marker = (sessionId: string) => (db.prepare('SELECT board_pause FROM agents WHERE session_id = ?').get(sessionId) as { board_pause: string | null }).board_pause;
  return { db, pause, add, addClock, set, pauseBoard, resumeBoard, turnEnds, wokenByMessage, moveTo, restart, paused, resumed, refusals, failing, held, release, looking, looked, marker, log };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const pausedIds = (paused: { sessionId: string }[]) => paused.map((call) => call.sessionId);

describe('board pause', () => {
  it("counts what a pause would do: the agents it pauses now, at their turn's end, or once you answer, and the clocks it holds", () => {
    const { pause, add, addClock, refusals } = setUp();
    add('idle-1');
    add('idle-2', { state: 'waiting' });
    // Between turns, but a command it started in the background still runs: it pauses later.
    add('background');
    refusals.set('background', 'a command you started in the background still runs');
    add('mid-turn', { state: 'running' });
    add('asks', { state: 'needs-permission' });
    add('flagged', { flag: { reason: 'Sam asked about the release', at: '2026-12-03T18:00:00.000Z' } as Agent['flag'] });
    add('resting', { state: 'hibernated' });
    add('ended', { endedAt: '2026-12-03T18:00:00.000Z', state: 'ended' as Agent['state'] });
    add('elsewhere', {}, 'other');
    addClock('c1', 'b');
    addClock('c2', 'b');
    addClock('off', 'b', false);
    addClock('c3', 'other');

    expect(pause.preview('b')).toEqual({ pausesNow: 2, midTurn: 2, waitingOnYou: 2, clocks: 2 });
  });

  it("pauses an idle board's agents at once, as the user, and none on another board", async () => {
    const { add, pauseBoard, paused, marker } = setUp();
    add('a');
    add('b2', { state: 'waiting' });
    add('elsewhere', {}, 'other');

    pauseBoard();
    await settle();

    expect(paused).toEqual([
      { sessionId: 'a', by: null, why: 'its board was paused' },
      { sessionId: 'b2', by: null, why: 'its board was paused' },
    ]);
    expect([marker('a'), marker('b2'), marker('elsewhere')]).toEqual(['rested', 'rested', null]);
  });

  it('pauses an agent mid-turn as its turn ends, and never forces it before then', async () => {
    const { add, pauseBoard, turnEnds, paused, marker } = setUp();
    add('working', { state: 'running' });

    pauseBoard();
    await settle();
    expect(paused).toEqual([]);
    expect(marker('working')).toBe('pending');

    await turnEnds('working');
    expect(pausedIds(paused)).toEqual(['working']);
    expect(marker('working')).toBe('rested');
  });

  it('leaves an agent waiting on you until you answer, then pauses it as the turn your answer starts ends', async () => {
    const { add, set, pauseBoard, turnEnds, paused, refusals } = setUp();
    add('asks', { state: 'needs-permission' });

    pauseBoard();
    await settle();
    expect(paused).toEqual([]);

    // Its turn ends with its needs_you flag up: still waiting on you.
    refusals.set('asks', 'your needs_you flag is up');
    await turnEnds('asks', { state: 'idle', flag: { reason: 'Which branch?', at: '2026-12-03T19:05:00.000Z' } as Agent['flag'] });
    expect(paused).toEqual([]);

    refusals.delete('asks');
    set('asks', { flag: null, state: 'running' });
    await turnEnds('asks');
    expect(pausedIds(paused)).toEqual(['asks']);
  });

  it('tries again at the next turn end when the pause fails or is refused', async () => {
    const { add, pauseBoard, turnEnds, paused, failing, refusals, marker, log } = setUp();
    add('a');
    add('b2');
    failing.add('a');
    refusals.set('b2', 'a command you started in the background still runs');

    pauseBoard();
    await settle();
    expect(paused).toEqual([]);
    expect([marker('a'), marker('b2')]).toEqual(['pending', 'pending']);
    expect(log.join('\n')).toContain('a command you started in the background still runs');

    failing.delete('a');
    refusals.delete('b2');
    await turnEnds('a');
    await turnEnds('b2');
    expect(pausedIds(paused)).toEqual(['a', 'b2']);
  });

  it('pauses no agent the pause never reached: one started on the paused board, or one after the board resumed', async () => {
    const { add, pauseBoard, resumeBoard, turnEnds, paused } = setUp();
    add('working', { state: 'running' });
    pauseBoard();
    add('newcomer', { state: 'running' });

    await turnEnds('newcomer');
    expect(paused).toEqual([]);

    resumeBoard();
    await turnEnds('working');
    expect(paused).toEqual([]);
  });

  it('resumes only the agents the pause rested: never one already resting, or one you paused yourself', async () => {
    const { add, set, pauseBoard, resumeBoard, resumed, marker } = setUp();
    add('rested-by-pause');
    add('was-resting', { state: 'hibernated' });
    add('working', { state: 'running' });

    pauseBoard();
    await settle();
    // You pause the working one yourself before its turn ends.
    set('working', { state: 'hibernated' });

    resumeBoard();
    await settle();

    expect(resumed).toEqual(['rested-by-pause']);
    expect([marker('rested-by-pause'), marker('was-resting'), marker('working')]).toEqual([null, null, null]);
  });

  it('leaves an agent a message woke as it is: awake, or paused again by hand, never woken by the resume', async () => {
    const { add, set, pauseBoard, resumeBoard, turnEnds, wokenByMessage, paused, resumed, marker } = setUp();
    add('a');
    add('b2');
    pauseBoard();
    await settle();

    // A message wakes each, and its turn ends: the board's pause doesn't take either again.
    wokenByMessage('a');
    wokenByMessage('b2');
    await turnEnds('a');
    await turnEnds('b2');
    expect(pausedIds(paused)).toEqual(['a', 'b2']);
    // You pause one yourself.
    set('b2', { state: 'hibernated' });
    expect([marker('a'), marker('b2')]).toEqual([null, null]);

    resumeBoard();
    await settle();
    expect(resumed).toEqual([]);
  });

  it('wakes an agent the resume finds still stopping, once it has stopped', async () => {
    const { add, held, release, pauseBoard, resumeBoard, paused, resumed } = setUp();
    add('slow');
    held.add('slow');
    pauseBoard();
    await settle();
    expect(pausedIds(paused)).toEqual(['slow']);

    resumeBoard();
    await settle();
    expect(resumed).toEqual([]);

    held.delete('slow');
    await release('slow');
    await settle();
    expect(resumed).toEqual(['slow']);
  });

  it('never pauses an agent whose pause still looks for background commands as the board resumes', async () => {
    const { add, looking, looked, pauseBoard, resumeBoard, paused, resumed, marker } = setUp();
    add('slow');
    looking.add('slow');
    pauseBoard();
    await settle();

    resumeBoard();
    await looked('slow');
    expect(paused).toEqual([]);
    expect(resumed).toEqual([]);
    expect(marker('slow')).toBeNull();
  });

  it('pauses that agent once when the board is paused again meanwhile, and the next resume wakes it', async () => {
    const { add, looking, looked, pauseBoard, resumeBoard, paused, resumed, marker } = setUp();
    add('slow');
    looking.add('slow');
    pauseBoard();
    await settle();
    resumeBoard();
    pauseBoard();
    await settle();

    await looked('slow');
    expect(pausedIds(paused)).toEqual(['slow']);
    expect(marker('slow')).toBe('rested');

    resumeBoard();
    await settle();
    expect(resumed).toEqual(['slow']);
  });

  it('wakes an agent whose first pause stopped it while the next one still looked for background commands', async () => {
    const { add, held, release, looking, looked, pauseBoard, resumeBoard, resumed, marker } = setUp();
    add('slow');
    held.add('slow');
    pauseBoard();
    await settle();
    looking.add('slow');
    resumeBoard();
    pauseBoard();
    await settle();

    await release('slow');
    await looked('slow');
    expect(marker('slow')).toBe('rested');

    held.delete('slow');
    resumeBoard();
    await settle();
    expect(resumed).toEqual(['slow']);
  });

  it('never pauses an agent moved to another board while its pause still looks for background commands', async () => {
    const { add, looking, looked, moveTo, pauseBoard, paused, marker } = setUp();
    add('slow');
    looking.add('slow');
    pauseBoard();
    await settle();
    moveTo('slow', 'other');

    await looked('slow');
    expect(paused).toEqual([]);
    expect(marker('slow')).toBeNull();
  });

  it('keeps an agent still stopping as the board is paused again: the new pause rested it, and its resume wakes it', async () => {
    const { add, held, release, pauseBoard, resumeBoard, resumed, marker } = setUp();
    add('slow');
    held.add('slow');
    pauseBoard();
    await settle();
    resumeBoard();
    pauseBoard();
    await settle();

    held.delete('slow');
    await release('slow');
    await settle();
    expect(resumed).toEqual([]);
    expect(marker('slow')).toBe('rested');

    resumeBoard();
    await settle();
    expect(resumed).toEqual(['slow']);
  });

  it('pauses an agent woken as the board is paused again, once it is up', async () => {
    const { add, held, release, pauseBoard, resumeBoard, paused, resumed, marker } = setUp();
    add('slow');
    pauseBoard();
    await settle();
    held.add('slow');
    resumeBoard();
    await settle();
    expect(resumed).toEqual(['slow']);

    // Still waking: paused again, the board can't reach it yet.
    pauseBoard();
    await settle();
    held.delete('slow');
    await release('slow');
    await settle();
    expect(pausedIds(paused)).toEqual(['slow', 'slow']);
    expect(marker('slow')).toBe('rested');
  });

  it('leaves an agent still stopping as its board resumes, then moved to another board, paused', async () => {
    const { add, held, release, moveTo, pauseBoard, resumeBoard, resumed } = setUp();
    add('slow');
    held.add('slow');
    pauseBoard();
    await settle();
    resumeBoard();
    moveTo('slow', 'other');

    held.delete('slow');
    await release('slow');
    await settle();
    expect(resumed).toEqual([]);
  });

  it("forgets an agent moved to another board: neither board's resume wakes it, nor does the other's pause take it later", async () => {
    const { db, add, moveTo, pauseBoard, resumeBoard, pause, turnEnds, paused, resumed } = setUp();
    add('rested');
    add('working', { state: 'running' });
    pauseBoard();
    await settle();
    moveTo('rested', 'other');
    moveTo('working', 'other');

    db.prepare("UPDATE boards SET paused_at = '2026-12-03T19:30:00.000Z' WHERE id = 'other'").run();
    await turnEnds('working');
    expect(pausedIds(paused)).toEqual(['rested']);

    resumeBoard();
    db.prepare("UPDATE boards SET paused_at = NULL WHERE id = 'other'").run();
    pause.resumed('other');
    await settle();
    expect(resumed).toEqual([]);
  });

  it('pauses an agent the daemon stopped with its pause still to stop it, once it is back after the restart', async () => {
    const { add, pauseBoard, resumeBoard, restart, looking, paused, resumed, marker } = setUp();
    add('a');
    looking.add('a');
    pauseBoard();
    await settle();
    expect(marker('a')).toBe('rested');

    looking.delete('a');
    await restart();
    expect(pausedIds(paused)).toEqual(['a']);
    expect(marker('a')).toBe('rested');

    resumeBoard();
    await settle();
    expect(resumed).toEqual(['a']);
  });

  it('leaves an agent asleep from the pause as it is through a restart, and the resume wakes it', async () => {
    const { add, pauseBoard, resumeBoard, restart, paused, resumed } = setUp();
    add('a');
    pauseBoard();
    await settle();

    await restart();
    expect(pausedIds(paused)).toEqual(['a']);
    resumeBoard();
    await settle();
    expect(resumed).toEqual(['a']);
  });

  it('pauses no agent after a restart whose board was resumed before it', async () => {
    const { add, pauseBoard, resumeBoard, restart, looking, paused, marker } = setUp();
    add('a');
    looking.add('a');
    pauseBoard();
    await settle();
    resumeBoard();

    looking.delete('a');
    await restart();
    expect(paused).toEqual([]);
    expect(marker('a')).toBeNull();
  });

  it('leaves one the restart cut off mid-turn at its prompt for your Continue, and pauses it as that turn ends', async () => {
    const { add, pauseBoard, restart, turnEnds, paused, marker } = setUp();
    add('working', { state: 'running' });
    pauseBoard();
    await settle();

    await restart({ working: { cutOffMidTurn: true } });
    // The process list can be read again, or a flag of its clears.
    await turnEnds('working', {});
    expect(paused).toEqual([]);
    expect(marker('working')).toBe('pending');

    await turnEnds('working', { state: 'idle', cutOffMidTurn: false });
    expect(pausedIds(paused)).toEqual(['working']);
  });

  it('leaves one that had its needs-you flag up awake through a restart, which drops the flag, until a turn of its ends', async () => {
    const { add, refusals, pauseBoard, restart, turnEnds, paused, marker } = setUp();
    add('asking');
    refusals.set('asking', 'your needs_you flag is up');
    pauseBoard();
    await settle();

    refusals.delete('asking');
    await restart();
    expect(paused).toEqual([]);
    expect(marker('asking')).toBe('pending');
    await turnEnds('asking');
    expect(pausedIds(paused)).toEqual(['asking']);
  });

  it('leaves alone an agent you closed as it slept, whatever a restart finds of its mark', async () => {
    const { db, add, set, pauseBoard, restart, marker } = setUp();
    add('a');
    pauseBoard();
    await settle();
    // Closed: ended for good, no longer asleep, its mark still there.
    db.exec("UPDATE sessions SET ended_at = '2026-12-03T19:30:00.000Z'; UPDATE agents SET hibernated_at = NULL");
    set('a', { state: 'done', endedAt: '2026-12-03T19:30:00.000Z' });

    await restart();
    expect(marker('a')).toBe('rested');
  });
});
