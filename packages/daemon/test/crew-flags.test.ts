import { describe, expect, it } from 'vitest';
import { CREW_FLAG_GATHER_MS, LEAD_UNTOLD_MS, QUIET_CREW_MS, createCrewFlags } from '../src/crew-flags.ts';
import type { Agent, AgentFlag, AgentState, BoardEventKind } from '../src/protocol.ts';
import type { RunStart } from '../src/schedules.ts';
import { flagLeadOf } from '../src/huddles.ts';
import { createFakeClock } from './fake-clock.ts';

const LEAD = 'lead-0000-0000';

/** The little of an agent crew flags read. */
function agentOf(
  sessionId: string,
  fields: {
    state?: AgentState;
    flag?: Pick<AgentFlag, 'id' | 'reason'> | null;
    spawnedBy?: string | null;
    huddle?: string | null;
    name?: string;
    finished?: string | null;
    summary?: string;
    /** Its lead's name, null for none its flags reach (the Captain, or one ended): its lead's id by default. */
    ledBy?: string | null;
    /** Its last turn's final message, and when that turn ended. */
    lastMessage?: string | null;
    turnEndedAt?: string | null;
    /** When its session ended, for an agent closed or gone; a paused one has it set by itself. */
    endedAt?: string | null;
  },
): Agent {
  const { state = 'idle', flag = null, spawnedBy = null, huddle = null, name = sessionId, finished = null, summary, lastMessage = null, turnEndedAt = null } = fields;
  const ledBy = fields.ledBy === undefined ? flagLeadOf({ spawnedBy, huddle }) : fields.ledBy;
  return {
    sessionId,
    name,
    state,
    // A paused agent's session has ended, and it keeps its pause.
    endedAt: state === 'hibernated' ? '2026-11-12T00:00:00.000Z' : (fields.endedAt ?? null),
    hibernated: state === 'hibernated' ? { at: '2026-11-12T00:00:00.000Z', by: null, byId: null } : null,
    spawnedBy,
    huddle,
    workFinishedAt: finished,
    lastMessage,
    finishedAt: turnEndedAt,
    ask: null,
    plan: null,
    ledBy,
    status: summary === undefined ? null : { summary },
    flag: flag === null ? null : { ...flag, at: '2026-11-12T00:00:00.000Z', via: null, to: 'orchestrator' },
  } as Agent;
}

/** The event subscriptions, with the lead subscribed to `kinds`: each event it is given by key, or was `heard`. */
function eventStore(kinds: readonly BoardEventKind[], leads: readonly string[] = [LEAD]) {
  const given: { to: string; kind: BoardEventKind; line: string }[] = [];
  /** What each was given and has not had yet, unless `reached`. */
  const waiting = new Map<string, { to: string; kind: BoardEventKind; key: string; event: (typeof given)[number] }>();
  const keys = new Set<string>();
  const take = (id: string) => {
    const event = waiting.get(id)?.event;
    if (event === undefined || store.reached) return;
    waiting.delete(id);
    given.splice(given.indexOf(event), 1);
  };
  const store = {
    given,
    lines: (to = LEAD) => given.filter((each) => each.to === to).map((each) => each.line),
    /** The agents whose flag is for the user alone. */
    forUser: new Set<string>(),
    /** Whether the lead has had what it was given, and whether it still waits at its prompt. */
    reached: true,
    waits: false,
    events: {
      hears: (sessionId: string, kind: BoardEventKind) => leads.includes(sessionId) && kinds.includes(kind),
      tell: (to: string, kind: BoardEventKind, key: string, line: string) => {
        if (keys.has(`${to} ${key}`)) return;
        keys.add(`${to} ${key}`);
        const event = { to, kind, line };
        given.push(event);
        waiting.set(`${to} ${key}`, { to, kind, key, event });
      },
      heard: (to: string, _kind: BoardEventKind, key: string) => {
        keys.add(`${to} ${key}`);
        take(`${to} ${key}`);
      },
      unheard: (to: string, prefix: string) => (store.reached ? [] : [...waiting.values()].filter((each) => each.to === to && each.key.startsWith(prefix)).map(({ kind, key }) => ({ kind, key }))),
      takeBack: (to: string, key: string) => {
        take(`${to} ${key}`);
        keys.delete(`${to} ${key}`);
      },
      owes: (to: string, kind: BoardEventKind, key: string) => store.events.hears(to, kind) && !keys.has(`${to} ${key}`),
      reached: () => store.reached,
      crewNewsWaits: (sessionId: string) => store.waits && leads.includes(sessionId),
    },
  };
  return store;
}

/** Crew flags over a board of agents the test changes, with the lead's every `tell` recorded and answered by `answer`. */
function board(leadState: AgentState, driven: ReadonlySet<string> = new Set(), seed: readonly Agent[] = [], events?: ReturnType<typeof eventStore>) {
  const raised: [string, string][] = [];
  const clock = createFakeClock(new Date(2026, 10, 12, 21, 0));
  const agents = new Map<string, Agent>([[LEAD, agentOf(LEAD, { state: leadState, name: 'lead' })]]);
  const told: string[] = [];
  let answer: () => Promise<RunStart> = () => Promise.resolve({ started: true });
  /** How each message kept in the outbox stands, by key. */
  const deliveries = new Map<string, 'waiting' | 'delivered'>();
  const flags = createCrewFlags({
    agent: (sessionId) => agents.get(sessionId),
    crewOf: (sessionId) => [...agents.values()].filter((agent) => flagLeadOf(agent) === sessionId),
    tell: (_sessionId, text) => {
      told.push(text);
      return answer();
    },
    drivenByCrew: (sessionId) => driven.has(sessionId),
    deliveryOf: (key) => deliveries.get(key),
    raise: (sessionId, reason) => raised.push([sessionId, reason]),
    ...(events === undefined ? {} : { events: events.events, flagForUser: (sessionId: string) => events.forUser.has(sessionId) }),
    seed,
    clock,
    log: () => {},
  });
  /** Whether the agent's lead is paused: its crew then has no `ledBy`, as the daemon gives one only to a live lead. */
  const leadPaused = (agent: Agent) => agent.ledBy !== null && agents.get(agent.ledBy)?.state === 'hibernated';
  const set = (agent: Agent) => {
    const seen = leadPaused(agent) ? { ...agent, ledBy: null } : agent;
    agents.set(seen.sessionId, seen);
    flags.observe(seen);
  };
  let nextId = 1;
  return {
    clock,
    told,
    raised,
    deliveries,
    /** A crew member of the lead ending a turn at `state` on `message`, which may carry a STATUS marker. */
    endTurn: (sessionId: string, message: string, fields: { state?: AgentState; at?: string; flag?: Pick<AgentFlag, 'id' | 'reason'> | null; finished?: string | null } = {}) =>
      set(
        agentOf(sessionId, {
          spawnedBy: LEAD,
          state: fields.state ?? 'idle',
          name: `crew ${sessionId}`,
          lastMessage: message,
          turnEndedAt: fields.at ?? FINISHED_AT,
          flag: fields.flag ?? null,
          finished: fields.finished ?? null,
        }),
      ),
    answerWith: (next: () => Promise<RunStart>) => (answer = next),
    /** A crew member of the lead raising a flag. */
    flag: (sessionId: string, reason: string) => set(agentOf(sessionId, { spawnedBy: LEAD, flag: { id: nextId++, reason }, name: `crew ${sessionId}` })),
    /** A helper of the lead's huddle, started by `spawnedBy`, raising a flag. */
    helperFlag: (sessionId: string, reason: string, spawnedBy: string | null) =>
      set(agentOf(sessionId, { spawnedBy, huddle: LEAD, flag: { id: nextId++, reason }, name: `helper ${sessionId}` })),
    /** A crew member of the lead saying its work is finished, at `state` (at rest at its prompt by default). */
    finish: (sessionId: string, summary: string, state: AgentState = 'idle', at = FINISHED_AT, ledBy?: string | null) =>
      set(agentOf(sessionId, { spawnedBy: LEAD, state, finished: at, summary, name: `crew ${sessionId}`, ...(ledBy === undefined ? {} : { ledBy }) })),
    /** The crew member sending `to` a message. */
    sent: (sessionId: string, to: string, turn?: number) => flags.sent(sessionId, to, turn),
    /** Which of the crew member's turns is under way, or was last ended. */
    turnOf: (sessionId: string) => flags.turnOf(sessionId),
    /** A crew member of the lead starting its next turn, which clears its finish. */
    prompt: (sessionId: string) => set(agentOf(sessionId, { spawnedBy: LEAD, state: 'running', name: `crew ${sessionId}` })),
    /** `by` heard the crew member's finish in an answer of its own (`wait`). */
    heard: (sessionId: string, by: string) => flags.heardFinished(by, [agents.get(sessionId)!]),
    /** `by` sending the crew member a message: call what it answers as the message reaches it. */
    answering: (sessionId: string, by: string) => flags.answering(by, sessionId),
    set,
    close: () => flags.close(),
    /** The lead moving to `state`: its crew loses its `ledBy` while it is paused, and is announced again as it comes back. */
    lead: (state: AgentState) => {
      const wasPaused = agents.get(LEAD)?.state === 'hibernated';
      set(agentOf(LEAD, { state, name: 'lead' }));
      if (wasPaused === (state === 'hibernated')) return;
      for (const agent of [...agents.values()]) {
        if (agent.sessionId === LEAD || flagLeadOf(agent) !== LEAD) continue;
        set({ ...agent, ledBy: state === 'hibernated' ? null : LEAD });
      }
    },
  };
}

const FINISHED_AT = '2026-11-12T21:00:00.000Z';

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('crew flags', () => {
  it.each<AgentState>(['running', 'thinking', 'needs-permission', 'handing-off', 'starting'])('leave a lead %s alone', async (state) => {
    const b = board(state);
    b.flag('crew-1', 'PR #12 is ready for review');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toEqual([]);
  });

  it('type nothing once closed, a gather under way or not', async () => {
    const b = board('idle');
    b.flag('crew-1', 'PR #12 is ready for review');
    b.close();
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toEqual([]);
    expect(b.clock.pending()).toBe(0);
  });

  it.each<AgentState>(['idle', 'waiting', 'scheduled', 'on-command', 'failed'])('wake a lead %s at its prompt, without waiting for its next update', async (state) => {
    const b = board(state);
    b.flag('crew-1', 'PR #12 is ready for review');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toEqual([expect.stringMatching(/crew crew-1 \(agent:crew-1\) needs you: PR #12 is ready for review/)]);
  });

  it('gather a burst of flags into one message', async () => {
    const b = board('scheduled');
    b.flag('crew-1', 'PR #12 is ready for review');
    b.clock.advance(CREW_FLAG_GATHER_MS / 2);
    b.flag('crew-2', 'asks: Postgres or SQLite?');
    // The lead's own update in the burst doesn't start a message of its own.
    b.lead('scheduled');
    await settle();
    expect(b.told).toEqual([]);

    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toHaveLength(1);
    expect(b.told[0]).toContain('needs you: PR #12 is ready for review');
    expect(b.told[0]).toContain('needs you: asks: Postgres or SQLite?');
  });

  it("gather a huddle's helpers' flags into one message to its chat, whoever started each", async () => {
    const b = board('idle');
    b.helperFlag('builder', 'PR #12 is ready for review', LEAD);
    b.helperFlag('deeper', 'asks: which colour?', 'builder');
    b.helperFlag('outside', 'Blocked on the fixture', null);
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toHaveLength(1);
    for (const reason of ['PR #12 is ready for review', 'asks: which colour?', 'Blocked on the fixture']) expect(b.told[0]).toContain(`needs you: ${reason}`);
  });

  it('wait for a lead mid-turn to end it, then tell every flag raised meanwhile as one message', async () => {
    const b = board('running');
    b.flag('crew-1', 'PR #12 is ready for review');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    b.flag('crew-2', 'Blocked on the fixture');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toEqual([]);

    b.lead('idle');
    await settle();
    expect(b.told).toHaveLength(1);
    expect(b.told[0]).toContain('PR #12 is ready for review');
    expect(b.told[0]).toContain('Blocked on the fixture');
  });

  it('keep a flag the lead was too busy for, and tell it once the lead is back at its prompt', async () => {
    const b = board('idle');
    b.answerWith(() => Promise.resolve({ started: false, reason: 'you were typing in its terminal', busy: true }));
    b.flag('crew-1', 'Which fixture?');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toHaveLength(1);

    b.answerWith(() => Promise.resolve({ started: true }));
    b.lead('scheduled');
    await settle();
    expect(b.told).toHaveLength(2);
    // Told, it isn't told again.
    b.lead('idle');
    await settle();
    expect(b.told).toHaveLength(2);
  });

  it('tell a flag raised while the last message was being typed after the turn that message starts', async () => {
    const b = board('idle');
    let typed!: (start: RunStart) => void;
    b.answerWith(() => new Promise((resolve) => (typed = resolve)));
    b.flag('crew-1', 'First');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    b.flag('crew-2', 'Second');
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
    expect(b.told).toHaveLength(1);

    b.answerWith(() => Promise.resolve({ started: true }));
    typed({ started: true });
    await settle();
    b.lead('running');
    expect(b.told).toHaveLength(1);
    b.lead('idle');
    await settle();
    expect(b.told).toHaveLength(2);
    expect(b.told[1]).toContain('Second');
    expect(b.told[1]).not.toContain('First');
  });

  describe('a crew member finishing', () => {
    it('wakes a lead at its prompt with the line it finished on', async () => {
      const b = board('idle');
      b.finish('crew-1', 'PR #12 opened, ready for review');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([expect.stringMatching(/crew crew-1 \(agent:crew-1\) finished: PR #12 opened, ready for review/)]);
    });

    it('is told once, and again only after a new prompt and a new finish', async () => {
      const b = board('idle');
      b.finish('crew-1', 'Done');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      b.lead('idle');
      b.finish('crew-1', 'Done');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(1);

      b.prompt('crew-1');
      b.finish('crew-1', 'Done again', 'idle', '2026-11-12T22:00:00.000Z');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(2);
      expect(b.told[1]).toContain('finished: Done again');
    });

    it('waits for the crew member to come to rest at its prompt', async () => {
      const b = board('idle');
      b.finish('crew-1', 'Handed off', 'handing-off');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);

      b.finish('crew-1', 'Handed off', 'idle');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(1);
    });

    it('is gathered with flags into one message', async () => {
      const b = board('idle');
      b.finish('crew-1', 'Merged');
      b.flag('crew-2', 'Blocked on the fixture');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(1);
      expect(b.told[0]).toContain('finished: Merged');
      expect(b.told[0]).toContain('needs you: Blocked on the fixture');
    });

    it('waits for a lead mid-turn to end it', async () => {
      const b = board('running');
      b.finish('crew-1', 'Merged');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);
      b.lead('idle');
      await settle();
      expect(b.told).toHaveLength(1);
    });

    it('is not told again once the lead heard it in its own wait', async () => {
      const b = board('running');
      b.finish('crew-1', 'Merged');
      b.heard('crew-1', LEAD);
      b.clock.advance(CREW_FLAG_GATHER_MS);
      b.lead('idle');
      await settle();
      expect(b.told).toEqual([]);
    });

    it("is still told when another agent's wait heard it", async () => {
      const b = board('running');
      b.finish('crew-1', 'Merged');
      b.heard('crew-1', 'someone-else');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      b.lead('idle');
      await settle();
      expect(b.told).toHaveLength(1);
    });

    it('is not told of a member a running crew drives', async () => {
      const b = board('idle', new Set(['crew-1']));
      b.finish('crew-1', 'Handed off');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);
    });

    it('is not told to a lead its flags never reach, as the Captain', async () => {
      const b = board('idle');
      b.finish('crew-1', 'Merged', 'idle', FINISHED_AT, null);
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);
    });

    it('is not told again after a restart, held from before it', async () => {
      const before = agentOf('crew-1', { spawnedBy: LEAD, finished: FINISHED_AT, summary: 'Merged' });
      const b = board('idle', new Set(), [before]);
      b.finish('crew-1', 'Merged');
      b.lead('idle');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);
    });

    it('is not told when the member sent its lead a message in the turn it finished in', async () => {
      const b = board('idle');
      b.prompt('crew-1');
      b.sent('crew-1', LEAD);
      b.finish('crew-1', 'Handed off to you');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);
    });

    it('is told when the message went to someone else, or in an earlier turn', async () => {
      const b = board('idle');
      b.prompt('crew-1');
      b.sent('crew-1', 'someone-else');
      b.finish('crew-1', 'First');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(1);

      b.prompt('crew-1');
      b.sent('crew-1', LEAD);
      // Back at its prompt, then a new turn that finishes without a message.
      b.set(agentOf('crew-1', { spawnedBy: LEAD, name: 'crew crew-1' }));
      b.prompt('crew-1');
      b.finish('crew-1', 'Second', 'idle', '2026-11-12T22:00:00.000Z');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(2);
      expect(b.told[1]).toContain('finished: Second');
    });

    it('counts a message that reached its lead only in the turn it was sent from', async () => {
      const b = board('idle');
      b.prompt('crew-1');
      const handingOff = b.turnOf('crew-1');
      // A checked hand-off that settles while the member is still in that turn tells its finish.
      b.sent('crew-1', LEAD, handingOff);
      b.finish('crew-1', 'First');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toEqual([]);

      // One that settles only once the member is in a later turn tells nothing of that turn's finish.
      b.prompt('crew-1');
      const later = b.turnOf('crew-1');
      expect(later).not.toBe(handingOff);
      b.sent('crew-1', LEAD, handingOff);
      b.finish('crew-1', 'Second', 'idle', '2026-11-12T22:00:00.000Z');
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
      expect(b.told).toHaveLength(1);
      expect(b.told[0]).toContain('finished: Second');
    });

    it('takes a hand-off made from its prompt as part of the turn it ended, not a new one', async () => {
      const b = board('idle');
      b.finish('crew-1', 'Done');
      const before = b.turnOf('crew-1');
      b.finish('crew-1', 'Done', 'handing-off');
      b.finish('crew-1', 'Done');
      expect(b.turnOf('crew-1')).toBe(before);
    });
  });

  describe('caught news', () => {
    const later = '2026-11-12T22:00:00.000Z';
    const tellNow = async (b: ReturnType<typeof board>) => {
      b.clock.advance(CREW_FLAG_GATHER_MS);
      await settle();
    };

    it.each([
      ['done', 'finished: PR #12 is open'],
      ['needs-input', 'needs you: PR #12 is open'],
      ['blocked', 'needs you: PR #12 is open'],
      ['failed', 'needs you: PR #12 is open'],
    ])("take a turn's last STATUS %s line, with no board call, as the call it names", async (state, says) => {
      const b = board('idle');
      b.endTurn('crew-1', `All set.\nSTATUS: ${state} | PR #12 is open`);
      await tellNow(b);
      expect(b.told).toEqual([expect.stringContaining(`crew crew-1 (agent:crew-1) ${says}`)]);
      expect(b.told[0]).toContain("STATUS line");
    });

    it('catch nothing from a message without a marker, or one naming no state it knows', async () => {
      const b = board('idle');
      b.endTurn('crew-1', 'All set, PR #12 is open.');
      b.endTurn('crew-2', 'STATUS: shipped | PR #13 is open');
      await tellNow(b);
      expect(b.told).toEqual([]);
    });

    it('tell a turn once, however often it is seen, and not one the daemon started with', async () => {
      const seeded = agentOf('crew-2', { spawnedBy: LEAD, lastMessage: 'STATUS: done | old news', turnEndedAt: FINISHED_AT });
      const b = board('idle', new Set(), [seeded]);
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open');
      await tellNow(b);
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open');
      b.set(seeded);
      await tellNow(b);
      expect(b.told).toHaveLength(1);
      expect(b.told[0]).not.toContain('old news');

      // Its next turn's marker is news again.
      b.prompt('crew-1');
      b.endTurn('crew-1', 'STATUS: done | PR #12 is merged', { at: later });
      await tellNow(b);
      expect(b.told).toHaveLength(2);
      expect(b.told[1]).toContain('finished: PR #12 is merged');
    });

    it('leave a turn that flagged, finished or sent its orchestrator a message to what it told', async () => {
      const b = board('idle');
      b.endTurn('crew-1', 'STATUS: needs-input | Postgres or SQLite?', { flag: { id: 1, reason: 'Postgres or SQLite?' } });
      b.endTurn('crew-2', 'STATUS: done | PR #12 is open', { finished: FINISHED_AT });
      b.prompt('crew-3');
      b.sent('crew-3', LEAD);
      b.endTurn('crew-3', 'STATUS: done | PR #13 is open');
      await tellNow(b);
      expect(b.told).toHaveLength(1);
      expect(b.told[0]).toContain('crew-1) needs you: Postgres or SQLite?');
      expect(b.told[0]).toContain('crew-2) finished.');
      expect(b.told[0]).not.toContain('crew-3');
      expect(b.told[0]).not.toContain('STATUS line');
    });

    it("leave an agent with no orchestrator, or a running crew's member, alone", async () => {
      const b = board('idle', new Set(['crew-2']));
      b.set(agentOf('crew-1', { spawnedBy: LEAD, ledBy: null, lastMessage: 'STATUS: done | x', turnEndedAt: FINISHED_AT }));
      b.endTurn('crew-2', 'STATUS: done | y');
      await tellNow(b);
      b.clock.advance(QUIET_CREW_MS);
      await tellNow(b);
      expect(b.told).toEqual([]);
    });

    it('keep a marker for a busy orchestrator, and tell it once it is back at its prompt', async () => {
      const b = board('running');
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open', { state: 'hibernated' });
      await tellNow(b);
      expect(b.told).toEqual([]);
      b.lead('idle');
      await tellNow(b);
      expect(b.told).toEqual([expect.stringContaining('finished: PR #12 is open')]);
    });

    it('tell a crew member quiet at rest once a spell, and again in its next', async () => {
      const b = board('idle');
      b.endTurn('crew-1', 'Still waiting on the build.');
      b.clock.advance(QUIET_CREW_MS - 1);
      await tellNow(b);
      expect(b.told).toEqual([]);
      // Pausing it is the same rest.
      b.endTurn('crew-1', 'Still waiting on the build.', { state: 'hibernated' });
      b.clock.advance(1);
      await tellNow(b);
      expect(b.told).toEqual([expect.stringContaining('crew crew-1 (agent:crew-1) idle 20 min, last said: Still waiting on the build.')]);

      b.clock.advance(3 * QUIET_CREW_MS);
      await tellNow(b);
      expect(b.told).toHaveLength(1);

      b.prompt('crew-1');
      b.endTurn('crew-1', 'Build is green.', { at: later });
      b.clock.advance(QUIET_CREW_MS);
      await tellNow(b);
      expect(b.told).toHaveLength(2);
      expect(b.told[1]).toContain('last said: Build is green.');
    });

    it('not tell the quiet of a spell its orchestrator already heard of, or one it started the daemon in', async () => {
      const seeded = agentOf('crew-4', { spawnedBy: LEAD, lastMessage: 'Waiting.', turnEndedAt: FINISHED_AT });
      const b = board('idle', new Set(), [seeded]);
      b.set(seeded);
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open');
      b.finish('crew-2', 'PR #13 is open');
      b.flag('crew-3', 'PR #14 needs a look');
      await tellNow(b);
      expect(b.told).toHaveLength(1);
      b.clock.advance(QUIET_CREW_MS);
      await tellNow(b);
      expect(b.told).toHaveLength(1);
    });

    it('raise an orchestrator left at its prompt with its crew\'s news untyped, once', async () => {
      const b = board('idle');
      b.answerWith(() => Promise.resolve({ started: false, reason: 'you were typing in its terminal', busy: true }));
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open');
      await tellNow(b);
      expect(b.raised).toEqual([]);
      b.clock.advance(LEAD_UNTOLD_MS);
      await settle();
      expect(b.raised).toEqual([[LEAD, expect.stringContaining('crew crew-1')]]);
      b.lead('idle');
      await settle();
      b.clock.advance(LEAD_UNTOLD_MS);
      await settle();
      expect(b.raised).toHaveLength(1);
    });

    it("tell a paused crew member's marker once, however often it is updated while paused", async () => {
      const b = board('idle');
      b.endTurn('crew-1', 'STATUS: blocked | waiting on review');
      await tellNow(b);
      expect(b.told).toEqual([expect.stringContaining('needs you: waiting on review')]);
      for (let update = 0; update < 5; update += 1) {
        b.endTurn('crew-1', 'STATUS: blocked | waiting on review', { state: 'hibernated' });
        await tellNow(b);
      }
      expect(b.told).toHaveLength(1);
    });

    it('not tell the marker of a crew member that messaged its orchestrator in its turn and was then paused', async () => {
      const b = board('idle');
      b.prompt('crew-1');
      b.sent('crew-1', LEAD);
      b.endTurn('crew-1', 'STATUS: blocked | waiting on review');
      for (let update = 0; update < 3; update += 1) {
        b.endTurn('crew-1', 'STATUS: blocked | waiting on review', { state: 'hibernated' });
        await tellNow(b);
      }
      expect(b.told).toEqual([]);
    });

    it('forget a crew member closed for good, and judge its next session afresh', async () => {
      const b = board('idle');
      b.endTurn('crew-1', 'STATUS: blocked | waiting on review');
      await tellNow(b);
      b.set(agentOf('crew-1', { spawnedBy: LEAD, state: 'idle', endedAt: later, lastMessage: 'STATUS: blocked | waiting on review', turnEndedAt: FINISHED_AT }));
      await tellNow(b);
      expect(b.told).toHaveLength(1);
    });

    it("keep a crew member's marker and quiet while its orchestrator is paused, raise nothing, and tell both once it is back", async () => {
      const b = board('idle');
      b.lead('hibernated');
      b.endTurn('crew-1', 'STATUS: blocked | waiting on review');
      b.endTurn('crew-2', 'Still waiting on the build.');
      b.clock.advance(QUIET_CREW_MS + LEAD_UNTOLD_MS);
      await tellNow(b);
      expect(b.told).toEqual([]);
      expect(b.raised).toEqual([]);

      b.lead('idle');
      await tellNow(b);
      expect(b.told).toHaveLength(1);
      expect(b.told[0]).toContain('crew-1) needs you: waiting on review');
      expect(b.told[0]).toContain('crew-2) idle');
      b.clock.advance(2 * QUIET_CREW_MS);
      await tellNow(b);
      expect(b.told).toHaveLength(1);
    });

    it('not raise an orchestrator at work, whose news waits for its turn to end', async () => {
      const b = board('running');
      b.endTurn('crew-1', 'STATUS: done | PR #12 is open');
      b.clock.advance(2 * LEAD_UNTOLD_MS);
      await settle();
      expect(b.raised).toEqual([]);
    });
  });
});

describe('an orchestrator subscribed to its crew', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const tellNow = async (b: ReturnType<typeof board>) => {
    b.clock.advance(CREW_FLAG_GATHER_MS);
    await settle();
  };

  it('has a flag and a finish as events, at once and mid-turn, and never typed as well', async () => {
    const store = eventStore(['crew-stuck', 'crew-done']);
    const b = board('running', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.finish('crew-2', 'PR #7 is open');
    expect(store.given).toEqual([
      { to: LEAD, kind: 'crew-stuck', line: 'crew crew-1 (agent:crew-1) needs you: which port?' },
      { to: LEAD, kind: 'crew-done', line: 'crew crew-2 (agent:crew-2) finished: PR #7 is open' },
    ]);
    b.lead('idle');
    await tellNow(b);
    expect(b.told).toEqual([]);
    expect(store.given).toHaveLength(2);
  });

  it('keeps a flag its crew member moved on from before the lead was ready', () => {
    const store = eventStore(['crew-stuck']);
    const b = board('running', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.prompt('crew-1');
    expect(store.lines()).toHaveLength(1);
  });

  it('is not told what its crew member said before a message of its own reached it, but is what it said since', () => {
    const store = eventStore(['crew-stuck', 'crew-done']);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.flag('crew-2', 'which name?');
    const reached = b.answering('crew-1', LEAD);
    b.flag('crew-1', 'and which host?');
    expect(store.lines()).toHaveLength(3);
    reached();
    expect(store.lines()).toEqual([expect.stringContaining('which name?'), expect.stringContaining('and which host?')]);
  });

  it('is still told what its crew member said when it is another agent that messages it', () => {
    const store = eventStore(['crew-stuck']);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.answering('crew-1', 'crew-2')();
    expect(store.lines()).toEqual([expect.stringContaining('which port?')]);
  });

  it('is not told of a quiet that is over', () => {
    const store = eventStore(['crew-stuck']);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    b.endTurn('crew-1', 'Still waiting on the build.');
    b.endTurn('crew-2', 'Still waiting on the build.');
    b.clock.advance(QUIET_CREW_MS);
    expect(store.lines()).toHaveLength(2);
    b.prompt('crew-1');
    expect(store.lines()).toEqual([expect.stringContaining('crew-2')]);
  });

  it('hears them while it is paused too', () => {
    const store = eventStore(['crew-stuck', 'crew-done']);
    const b = board('idle', undefined, undefined, store);
    b.lead('hibernated');
    b.flag('crew-1', 'which port?');
    b.finish('crew-2', 'PR #7 is open');
    b.endTurn('crew-3', 'STATUS: blocked | waiting on review');
    expect(store.lines()).toEqual([
      expect.stringContaining('needs you: which port?'),
      expect.stringContaining('finished: PR #7 is open'),
      expect.stringContaining('needs you: waiting on review'),
    ]);
  });

  it('has only the kinds it asked for as events, the rest typed as ever', async () => {
    const store = eventStore(['crew-done']);
    const b = board('idle', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.finish('crew-2', 'PR #7 is open');
    await tellNow(b);
    expect(store.lines()).toEqual([expect.stringContaining('finished: PR #7 is open')]);
    expect(b.told).toEqual([expect.stringContaining('needs you: which port?')]);
    expect(b.told[0]).not.toContain('PR #7');
  });

  it('hears of a crew member gone quiet, once, and not after its flag', () => {
    const store = eventStore(['crew-stuck']);
    const b = board('running', undefined, undefined, store);
    b.endTurn('crew-1', 'Still waiting on the build.');
    b.flag('crew-2', 'which port?');
    b.clock.advance(3 * QUIET_CREW_MS);
    expect(store.lines()).toEqual([expect.stringContaining('which port?'), expect.stringContaining('idle 20 min, last said: Still waiting')]);
  });

  it('is not given a flag raised for the user alone', () => {
    const store = eventStore(['crew-stuck']);
    const b = board('running', undefined, undefined, store);
    store.forUser.add('crew-1');
    b.flag('crew-1', 'its answers were dropped');
    expect(store.given).toEqual([]);
  });

  it('is not given a finish it had from a message or its own wait, after a restart either', () => {
    const store = eventStore(['crew-done']);
    const b = board('running', undefined, undefined, store);
    b.prompt('crew-1');
    b.sent('crew-1', LEAD);
    b.finish('crew-1', 'PR #7 is open');
    b.finish('crew-2', 'PR #8 is open', 'running');
    b.heard('crew-2', LEAD);
    b.finish('crew-2', 'PR #8 is open');
    const crew = (id: string) => agentOf(id, { spawnedBy: LEAD, finished: FINISHED_AT, summary: 'done' });
    board('idle', undefined, [crew('crew-1'), crew('crew-2')], store);
    expect(store.given).toEqual([]);
  });

  it('is given, as the daemon starts, a finish the last one never gave it, and no other again', () => {
    const store = eventStore(['crew-done']);
    const crew = (id: string) => agentOf(id, { spawnedBy: LEAD, finished: FINISHED_AT, summary: `${id} is done` });
    board('running', undefined, undefined, store).finish('crew-1', 'crew-1 is done');
    board('idle', undefined, [crew('crew-1'), crew('crew-2')], store);
    expect(store.lines()).toEqual([expect.stringContaining('crew-1 is done'), expect.stringContaining('crew-2 is done')]);
  });

  it('that hands its crew over before it heard a flag leaves it to the new lead', () => {
    const NEXT = 'next-0000-0000';
    const store = eventStore(['crew-stuck'], [LEAD, NEXT]);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    const flagged = agentOf('crew-1', { spawnedBy: LEAD, flag: { id: 1, reason: 'which port?' } });
    b.set(flagged);
    b.set({ ...flagged, spawnedBy: NEXT, ledBy: NEXT });
    expect(store.lines(NEXT)).toEqual([expect.stringContaining('which port?')]);
    expect(store.lines()).toEqual([]);
    // And handed back before the new lead heard it either.
    b.set(flagged);
    expect(store.lines()).toEqual([expect.stringContaining('which port?')]);
    expect(store.lines(NEXT)).toEqual([]);
  });

  it.each([
    ['is not subscribed', []],
    ['is subscribed to finishes only', ['crew-done']],
  ] as const)('that hands its crew over keeps what it was not told while the new lead %s, which has no copy kept', (_, kinds) => {
    const NEXT = 'next-0000-0000';
    const store = eventStore(['crew-stuck']);
    store.reached = false;
    const { hears } = store.events;
    store.events.hears = (sessionId, kind) => (sessionId === NEXT ? (kinds as readonly BoardEventKind[]).includes(kind) : hears(sessionId, kind));
    const b = board('running', undefined, undefined, store);
    const flagged = agentOf('crew-1', { spawnedBy: LEAD, flag: { id: 1, reason: 'which port?' } });
    b.set(flagged);
    b.set({ ...flagged, spawnedBy: NEXT, ledBy: NEXT });
    expect(store.lines()).toEqual([expect.stringContaining('which port?')]);
    expect(store.lines(NEXT)).toEqual([]);
  });

  it('that wakes a crew member with a message has answered it only once a turn starts on that message', () => {
    const store = eventStore(['crew-stuck']);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    for (const id of ['crew-1', 'crew-2']) {
      b.flag(id, `${id} asks`);
      b.deliveries.set(`to-${id}`, 'waiting');
      b.answering(id, LEAD)(`to-${id}`);
    }
    b.prompt('crew-1');
    b.prompt('crew-2');
    expect(store.lines()).toHaveLength(2);
    b.deliveries.set('to-crew-1', 'delivered');
    // The other's wake is refused for good, its message handed back.
    b.deliveries.delete('to-crew-2');
    b.prompt('crew-1');
    b.prompt('crew-2');
    expect(store.lines()).toEqual([expect.stringContaining('crew-2 asks')]);
  });

  it('that hands its crew over is still told a flag no longer up, which the new lead never hears', () => {
    const NEXT = 'next-0000-0000';
    const store = eventStore(['crew-stuck'], [LEAD, NEXT]);
    store.reached = false;
    const b = board('running', undefined, undefined, store);
    b.flag('crew-1', 'which port?');
    b.prompt('crew-1');
    b.set(agentOf('crew-1', { spawnedBy: NEXT, state: 'running' }));
    expect(store.lines()).toEqual([expect.stringContaining('which port?')]);
  });

  it('is raised to the user when its events wait untyped at its prompt', () => {
    const store = eventStore(['crew-stuck']);
    const b = board('idle', undefined, undefined, store);
    store.waits = true;
    b.flag('crew-1', 'which port?');
    b.clock.advance(LEAD_UNTOLD_MS);
    expect(b.raised).toEqual([[LEAD, expect.stringContaining('20 min untyped at its prompt')]]);
  });
});
