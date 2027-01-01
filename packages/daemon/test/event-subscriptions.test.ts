import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate.ts';
import { createEventSubscriptions, EVENT_GATHER_MS, EVENT_RETRY_MS, type LandedReview } from '../src/event-subscriptions.ts';
import type { Agent, AgentState, GateRun, PullRequest } from '../src/protocol.ts';
import { createFakeClock } from './fake-clock.ts';

const LEAD = 'lead0000-0000';
const START = new Date('2026-12-22T09:00:00Z');

type Fields = Partial<Pick<Agent, 'name' | 'zoneId' | 'spawnedBy' | 'huddle' | 'master' | 'endedAt' | 'createdAt' | 'pullRequests'>> & { state?: AgentState };

/** The little of an agent the subscriptions read. A paused one's session has ended, and it keeps its pause. */
function agentOf(sessionId: string, { state = 'idle', ...fields }: Fields = {}): Agent {
  return {
    sessionId,
    name: sessionId,
    boardId: 'brd',
    zoneId: 'z',
    spawnedBy: null,
    huddle: null,
    master: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    state,
    endedAt: state === 'hibernated' ? '2026-12-22T08:00:00.000Z' : null,
    hibernated: state === 'hibernated' ? { at: '2026-12-22T08:00:00.000Z', by: null, byId: null } : null,
    pullRequests: [],
    pushedPullRequests: [],
    recordedPullRequests: [],
    ...fields,
  } as unknown as Agent;
}

const pr = (number: number, fields: Partial<PullRequest> = {}): PullRequest =>
  ({ number, title: `PR ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: 'open', checks: 'pending', ...fields }) as PullRequest;

/** A board of agents over one database, whose daemon can be started again; each message put in the outbox is recorded. */
function board(ids: string[] = [LEAD, 'worker', 'other']) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  db.exec(`INSERT INTO boards (id, name, color, position, created_at, owner) VALUES ('brd', 'Main', '#4c6ef5', 0, '2026-12-01', 'me');
    INSERT INTO zones (id, board_id, repo_root, folder, name, color, x, y, width, height) VALUES ('z', 'brd', '/code/app', '', 'app', '#4c6ef5', 0, 0, 300, 200)`);
  const agents = new Map<string, Agent>();
  for (const id of ids) {
    db.exec(`INSERT INTO sessions (id, harness, hook_token_sha256, cwd) VALUES ('${id}', 'claude', 'h-${id}', '/w');
      INSERT INTO agents (session_id, board_id, zone_id, repo_root, codex_bypass_hook_trust, name, description, branch, worktree, state)
        VALUES ('${id}', 'brd', 'z', '/code/app', 0, '${id}', 'Do it', '${id}', '/w', 'idle');`);
    agents.set(id, agentOf(id));
  }
  const clock = createFakeClock(START);
  /** The outbox: each message by key, waiting until the test delivers it. */
  const outbox = new Map<string, { to: string; text: string; state: 'waiting' | 'delivered' }>();
  const held = { board: false, usage: false, full: false, crash: false };
  const start = () =>
    createEventSubscriptions({
      db,
      agent: (sessionId) => agents.get(sessionId),
      agents: () => [...agents.values()],
      post: (sessionId, text, key) => {
        if (held.full) throw new Error('200 messages waiting');
        if (!outbox.has(key)) outbox.set(key, { to: sessionId, text, state: 'waiting' });
        if (held.crash) throw new Error('the daemon stopped');
      },
      deliveryOf: (key) => outbox.get(key)?.state,
      boardPaused: () => held.board,
      usageHeld: () => held.usage,
      pullRequestsRead: () => true,
      clock,
      log: () => {},
    });
  let events = start();
  const set = (sessionId: string, fields: Fields) => {
    const agent = { ...agents.get(sessionId)!, ...agentOf(sessionId, { ...pick(agents.get(sessionId)!), ...fields }) };
    agents.set(sessionId, agent);
    events.agentUpdated(agent);
  };
  return {
    get events() {
      return events;
    },
    clock,
    held,
    set,
    /** What each message in the outbox says, for `to`. */
    messages: (to = LEAD) => [...outbox.values()].filter((each) => each.to === to).map((each) => each.text),
    deliver: () => {
      for (const each of outbox.values()) each.state = 'delivered';
    },
    settle: () => clock.advance(EVENT_GATHER_MS),
    remove: (sessionId: string) => {
      db.exec(`DELETE FROM agents WHERE session_id = '${sessionId}'`);
      agents.delete(sessionId);
      events.agentRemoved(sessionId);
    },
    restart: () => {
      events.close();
      events = start();
    },
  };
}

const pick = ({ name, zoneId, spawnedBy, huddle, master, createdAt, pullRequests, state }: Agent): Fields => ({ name, zoneId, spawnedBy, huddle, master, createdAt, pullRequests, state });

const run = (sessionId: string, status: GateRun['status']): GateRun => ({
  sessionId, command: 'pnpm check', commit: 'c0', dirty: false, startedAt: START.toISOString(), endedAt: status === 'running' ? null : START.toISOString(), status, exitCode: null, steps: [],
});

describe('subscribing', () => {
  it('subscribes nobody until they ask, and lists what each asked for, across a restart', () => {
    const b = board();
    expect(b.events.kinds(LEAD)).toEqual([]);
    expect(b.events.subscribe(LEAD, ['crew-stuck', 'pr-green'])).toEqual(['pr-green', 'crew-stuck']);
    expect(b.events.subscribe(LEAD, ['pr-green', 'crew-done'])).toEqual(['pr-green', 'crew-done', 'crew-stuck']);
    b.restart();
    expect(b.events.kinds(LEAD)).toEqual(['pr-green', 'crew-done', 'crew-stuck']);
    expect(b.events.unsubscribe(LEAD, ['pr-green'])).toEqual(['crew-done', 'crew-stuck']);
    expect(b.events.kinds('worker')).toEqual([]);
  });

  it('refuses the Captain its crew being stuck: its leads ask the user', () => {
    const b = board();
    b.set(LEAD, { master: true });
    expect(() => b.events.subscribe(LEAD, ['crew-stuck'])).toThrow(/Captain/);
    expect(b.events.subscribe(LEAD, ['crew-done'])).toEqual(['crew-done']);
  });
});

describe('waking a subscriber', () => {
  it('puts one message in its outbox for the events that fire together', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done', 'crew-stuck']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'worker (agent:work) finished: Shipped');
    b.events.tell(LEAD, 'crew-stuck', 'flag:1', 'other (agent:othe) needs you: Which port?');
    expect(b.messages()).toEqual([]);
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]).toContain('worker (agent:work) finished: Shipped');
    expect(b.messages()[0]).toContain('other (agent:othe) needs you: Which port?');
  });

  it('tells an event once, however often it is heard, and across a restart', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    b.deliver();
    b.restart();
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    expect(b.messages()).toHaveLength(1);
  });

  it('waits for a turn under way to end, then tells everything that fired in it at once', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.set(LEAD, { state: 'running' });
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'First done');
    b.settle();
    b.events.tell(LEAD, 'crew-done', 'finish:2', 'Second done');
    b.settle();
    expect(b.messages()).toEqual([]);
    b.set(LEAD, { state: 'idle' });
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]).toMatch(/First done[^]*Second done/);
  });

  it('gathers what fires while its last message still waits into one more', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'First done');
    b.settle();
    b.events.tell(LEAD, 'crew-done', 'finish:2', 'Second done');
    b.settle();
    b.events.tell(LEAD, 'crew-done', 'finish:3', 'Third done');
    b.settle();
    expect(b.messages()).toHaveLength(1);
    b.deliver();
    b.set(LEAD, { state: 'running' });
    b.set(LEAD, { state: 'idle' });
    expect(b.messages()).toHaveLength(2);
    expect(b.messages()[1]).toMatch(/Second done[^]*Third done/);
  });

  it('wakes a paused subscriber, and keeps the events of an ended one for its next session', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.subscribe('other', ['crew-done']);
    b.set(LEAD, { state: 'hibernated' });
    b.set('other', { state: 'ended' as AgentState, endedAt: '2026-12-22T08:30:00.000Z' });
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.events.tell('other', 'crew-done', 'finish:1', 'Done');
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages('other')).toEqual([]);
    b.set('other', { state: 'idle', endedAt: null });
    expect(b.messages('other')).toHaveLength(1);
  });

  it('holds while its board is paused, at its prompt or paused, and tells once it resumes', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.held.board = true;
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    b.set(LEAD, { state: 'hibernated' });
    expect(b.messages()).toEqual([]);
    b.held.board = false;
    b.events.retry();
    expect(b.messages()).toHaveLength(1);
  });

  it('wakes nobody while the usage hold is on, but still tells one at its prompt', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.subscribe('other', ['crew-done']);
    b.set(LEAD, { state: 'hibernated' });
    b.held.usage = true;
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.events.tell('other', 'crew-done', 'finish:1', 'Done');
    b.settle();
    expect(b.messages()).toEqual([]);
    expect(b.messages('other')).toHaveLength(1);
    b.held.usage = false;
    b.events.retry();
    expect(b.messages()).toHaveLength(1);
  });

  it('keeps an event the outbox had no room for, and tells it once there is', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.held.full = true;
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    expect(b.messages()).toEqual([]);
    b.held.full = false;
    b.set(LEAD, { state: 'idle' });
    expect(b.messages()).toHaveLength(1);
  });

  it('tries again by itself after a message it could not post, though the agent stays as it is', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.held.full = true;
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    b.clock.advance(EVENT_RETRY_MS);
    expect(b.messages()).toEqual([]);
    b.held.full = false;
    b.clock.advance(EVENT_RETRY_MS);
    expect(b.messages()).toHaveLength(1);
    b.deliver();
    b.clock.advance(EVENT_RETRY_MS * 3);
    expect(b.messages()).toHaveLength(1);
  });

  it('names the newest of a great many, and counts the rest', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-stuck']);
    b.set(LEAD, { state: 'running' });
    for (let n = 1; n <= 150; n += 1) b.events.tell(LEAD, 'crew-stuck', `flag-${n}`, `event ${n}.`);
    b.set(LEAD, { state: 'idle' });
    b.settle();
    expect(b.messages()).toHaveLength(1);
    const [message] = b.messages();
    expect(message!.match(/event \d+\./g)).toEqual(Array.from({ length: 20 }, (_, index) => `event ${131 + index}.`));
    expect(message).toContain('130 earlier');
    b.deliver();
    b.set(LEAD, { state: 'idle' });
    b.settle();
    expect(b.messages()).toHaveLength(1);
  });

  it('lists what its crew needs before other news, however old, when there is too much for one message', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-stuck', 'crew-done']);
    b.set(LEAD, { state: 'running' });
    b.events.tell(LEAD, 'crew-stuck', 'flag', 'One needs you: which port?');
    for (let n = 1; n <= 30; n += 1) b.events.tell(LEAD, 'crew-done', `finish-${n}`, `event ${n}.`);
    b.set(LEAD, { state: 'idle' });
    b.settle();
    const [message] = b.messages();
    expect(message).toContain('which port?');
    expect(message!.match(/event \d+\./g)).toEqual(Array.from({ length: 19 }, (_, index) => `event ${12 + index}.`));
    expect(message).toContain('11 earlier');
  });

  it('does not tell what it heard after a message of it could not be posted', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-stuck']);
    b.held.full = true;
    b.events.tell(LEAD, 'crew-stuck', 'a', 'One needs you');
    b.events.tell(LEAD, 'crew-stuck', 'b', 'Two needs you');
    b.settle();
    expect(b.events.unheard(LEAD, 'a')).toEqual([{ kind: 'crew-stuck', key: 'a' }]);
    b.events.heard(LEAD, 'crew-stuck', 'a');
    expect(b.events.unheard(LEAD, 'a')).toEqual([]);
    b.held.full = false;
    b.clock.advance(EVENT_RETRY_MS);
    expect(b.messages()).toEqual([expect.stringContaining('Two needs you')]);
    expect(b.messages()[0]).not.toContain('One needs you');
  });

  it('does not tell what it heard though it unsubscribed meanwhile', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-stuck']);
    b.events.tell(LEAD, 'crew-stuck', 'a', 'One needs you');
    b.events.unsubscribe(LEAD);
    b.events.heard(LEAD, 'crew-stuck', 'a');
    b.settle();
    expect(b.messages()).toEqual([]);
  });

  it('posts once what it could not be sure it posted', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.held.crash = true;
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.settle();
    b.held.crash = false;
    b.clock.advance(EVENT_RETRY_MS);
    b.deliver();
    b.clock.advance(EVENT_RETRY_MS);
    expect(b.messages()).toHaveLength(1);
  });

  it('loses nothing to a daemon stopped as an event fires, and doubles nothing stopped as it is posted', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'First done');
    b.restart();
    b.settle();
    expect(b.messages()).toHaveLength(1);
    b.deliver();
    b.held.crash = true;
    b.events.tell(LEAD, 'crew-done', 'finish:2', 'Second done');
    b.settle();
    b.held.crash = false;
    b.restart();
    b.deliver();
    b.events.tell(LEAD, 'crew-done', 'finish:3', 'Third done');
    b.settle();
    expect(b.messages()).toHaveLength(3);
    expect(b.messages().filter((text) => text.includes('Second done'))).toHaveLength(1);
  });

  it('still tells what fired before it unsubscribed, and nothing after', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'First done');
    expect(b.events.unsubscribe(LEAD)).toEqual([]);
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.events.hears(LEAD, 'crew-done')).toBe(false);
  });

  it('forgets an agent that is deleted', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'Done');
    b.remove(LEAD);
    b.settle();
    expect(b.messages()).toEqual([]);
    expect(b.events.kinds(LEAD)).toEqual([]);
  });

  it('does not tell what the subscriber already heard, unless it is in the outbox', () => {
    const b = board();
    b.events.subscribe(LEAD, ['crew-done']);
    b.events.tell(LEAD, 'crew-done', 'finish:1', 'First done');
    b.events.heard(LEAD, 'crew-done', 'finish:1');
    b.events.heard(LEAD, 'crew-done', 'finish:2');
    b.events.tell(LEAD, 'crew-done', 'finish:2', 'Second done');
    b.settle();
    expect(b.messages()).toEqual([]);
  });
});

describe('pull requests', () => {
  it('tells a pull request in its zone, its crew or its own as it is approved and as it goes green, once each', () => {
    const b = board();
    b.events.subscribe(LEAD, ['pr-approved', 'pr-green']);
    b.set('worker', { pullRequests: [pr(1)] });
    b.settle();
    expect(b.messages()).toEqual([]);
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' })] });
    b.settle();
    expect(b.messages()[0]).toMatch(/PR #1 .*green/);
    b.deliver();
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing', reviewDecision: 'APPROVED' })] });
    b.set('worker', { state: 'running' });
    b.settle();
    expect(b.messages()).toHaveLength(2);
    expect(b.messages()[1]).toMatch(/PR #1 .*approved/);
    expect(b.messages()[1]).not.toContain('green');
  });

  it('leaves out other zones, unless the agent is of its crew, and closed pull requests', () => {
    const b = board();
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('other', { zoneId: 'elsewhere', pullRequests: [pr(1, { checks: 'passing' })] });
    b.set('worker', { pullRequests: [pr(2, { checks: 'passing', state: 'merged' })] });
    b.settle();
    expect(b.messages()).toEqual([]);
    b.set('worker', { zoneId: 'elsewhere', spawnedBy: LEAD, pullRequests: [pr(3, { checks: 'passing' })] });
    b.settle();
    expect(b.messages()).toHaveLength(1);
  });

  it('is green again after a new push', () => {
    const b = board();
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' })] });
    b.settle();
    b.deliver();
    b.set('worker', { pullRequests: [pr(1, { checks: 'pending' })] });
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' })] });
    b.settle();
    expect(b.messages()).toHaveLength(2);
  });

  it('says nothing of what was so as it subscribed, but hears a change made while the daemon was down', () => {
    const b = board();
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' }), pr(2)] });
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing', title: 'Renamed' }), pr(2)] });
    b.settle();
    expect(b.messages()).toEqual([]);
    b.restart();
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' }), pr(2, { checks: 'passing' })] });
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]).toContain('PR #2');
    expect(b.messages()[0]).not.toContain('PR #1');
  });
});

describe('a pull request that comes near the subscriber', () => {
  const green = { pullRequests: [pr(1, { checks: 'passing' })] };

  it('says nothing of one that was green before its agent moved in, after a restart either', () => {
    const b = board();
    b.set('worker', { zoneId: 'elsewhere', ...green });
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('worker', { zoneId: 'z' });
    b.clock.advance(1000);
    b.restart();
    b.set('worker', green);
    b.settle();
    expect(b.messages()).toEqual([]);
  });

  it('says nothing of those already green in a zone the subscriber moves to, after a restart either', () => {
    const b = board();
    b.set('worker', { zoneId: 'elsewhere', ...green });
    b.events.subscribe(LEAD, ['pr-green']);
    b.set(LEAD, { zoneId: 'elsewhere' });
    b.clock.advance(1000);
    b.restart();
    b.set('worker', green);
    b.settle();
    expect(b.messages()).toEqual([]);
    // What changes from there is news.
    b.set('worker', { pullRequests: [pr(1, { checks: 'passing' }), pr(2, { checks: 'passing' })] });
    b.settle();
    expect(b.messages()).toEqual([expect.stringContaining('PR #2')]);
  });

  it('says nothing of what went green while its agent was away', () => {
    const b = board();
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('worker', { pullRequests: [pr(1)] });
    b.set('worker', { zoneId: 'elsewhere' });
    b.set('worker', green);
    b.set('worker', { zoneId: 'z' });
    b.settle();
    expect(b.messages()).toEqual([]);
  });

  it.each(['its agent', 'the subscriber'])('still tells one that another agent near the subscriber holds and has not read green yet, as %s moves', (moves) => {
    const b = board();
    b.set('worker', { spawnedBy: LEAD, pullRequests: [pr(1)] });
    b.set('other', { zoneId: 'elsewhere', pullRequests: [pr(1)] });
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('other', green);
    if (moves === 'its agent') b.set('other', { zoneId: 'z' });
    else b.set(LEAD, { zoneId: 'elsewhere' });
    b.set('worker', green);
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]!.match(/PR #1/g)).toHaveLength(1);
  });

  it('still tells what goes green as its agent moves in', () => {
    const b = board();
    b.events.subscribe(LEAD, ['pr-green']);
    b.set('worker', { zoneId: 'elsewhere', pullRequests: [pr(1)] });
    b.set('worker', { zoneId: 'z', ...green });
    b.settle();
    expect(b.messages()).toEqual([expect.stringContaining('PR #1')]);
  });
});

describe('the test slot', () => {
  it('is free as the last gate run under way ends', () => {
    const b = board();
    b.events.subscribe(LEAD, ['test-slot-free']);
    b.events.gateUpdated(run('worker', 'running'));
    b.events.gateUpdated(run('other', 'running'));
    b.events.gateUpdated(run('worker', 'passed'));
    b.settle();
    expect(b.messages()).toEqual([]);
    b.events.gateUpdated(run('other', 'failed'));
    b.events.gateUpdated(run('other', 'failed'));
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]).toMatch(/test slot is free/);
  });

  it('is told once however often it freed in a turn, and not while it is taken again', () => {
    const b = board();
    b.events.subscribe(LEAD, ['test-slot-free']);
    b.set(LEAD, { state: 'running' });
    for (const id of ['worker', 'other']) {
      b.events.gateUpdated(run(id, 'running'));
      b.events.gateUpdated(run(id, 'passed'));
    }
    b.events.gateUpdated(run('worker', 'running'));
    b.settle();
    b.set(LEAD, { state: 'idle' });
    expect(b.messages()).toEqual([]);
    b.events.gateUpdated(run('worker', 'passed'));
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]!.match(/test slot is free/g)).toHaveLength(1);
  });

  it('is free once the agent whose run was in it is removed, whose end is never said', () => {
    const b = board();
    b.events.subscribe(LEAD, ['test-slot-free']);
    b.events.gateUpdated(run('worker', 'running'));
    b.remove('worker');
    b.settle();
    expect(b.messages()).toHaveLength(1);
  });

  it('is free after a restart that stopped the run in it', () => {
    const b = board();
    b.events.gateUpdated(run('worker', 'running'));
    b.events.subscribe(LEAD, ['test-slot-free']);
    b.restart();
    b.settle();
    expect(b.messages()).toHaveLength(1);
  });
});

describe('reviews', () => {
  const REVIEW: LandedReview = { id: 'review-1', sessionId: 'other', reviewer: 'other', implementer: 'worker', branch: 'fix-login', verdict: 'approve', round: 2 };

  it('tells a finished review to its zone and the lead of either agent, never to the reviewer', () => {
    const b = board();
    b.set('worker', { spawnedBy: LEAD, zoneId: 'elsewhere' });
    b.events.subscribe(LEAD, ['review-landed']);
    b.events.subscribe('other', ['review-landed']);
    b.events.reviewLanded(REVIEW);
    b.settle();
    expect(b.messages()).toHaveLength(1);
    expect(b.messages()[0]).toMatch(/“other” .*round 2.*fix-login.*approve/);
    expect(b.messages('other')).toEqual([]);
  });

  it('tells a review its reviewer goes on editing once, and again each time its verdict changes', () => {
    const b = board();
    b.events.subscribe(LEAD, ['review-landed']);
    const lands = (change: Partial<typeof REVIEW>) => {
      b.events.reviewLanded({ ...REVIEW, ...change });
      b.settle();
      b.deliver();
      return b.messages().length;
    };
    expect(lands({})).toBe(1);
    expect(lands({})).toBe(1);
    b.restart();
    expect(lands({})).toBe(1);
    expect(lands({ verdict: 'changes requested' })).toBe(2);
    expect(lands({ verdict: 'approve' })).toBe(3);
    expect(lands({ id: 'review-2', round: 3 })).toBe(4);
  });

  it('tells a review with no verdict as one', () => {
    const b = board();
    b.events.subscribe(LEAD, ['review-landed']);
    b.events.reviewLanded({ ...REVIEW, verdict: null });
    b.settle();
    expect(b.messages()[0]).toMatch(/round 2 of fix-login, with no verdict/);
  });

  it('names the reviewer as it was, though it has left the board', () => {
    const b = board();
    b.set('worker', { spawnedBy: LEAD });
    b.events.subscribe(LEAD, ['review-landed']);
    b.events.reviewLanded({ ...REVIEW, sessionId: 'gone', reviewer: 'Login reviewer' });
    b.settle();
    expect(b.messages()[0]).toContain('“Login reviewer” (agent:gone) finished review round 2');
  });
});
