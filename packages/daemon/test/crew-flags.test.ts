import { describe, expect, it } from 'vitest';
import { CREW_FLAG_GATHER_MS, createCrewFlags } from '../src/crew-flags.ts';
import type { Agent, AgentFlag, AgentState } from '../src/protocol.ts';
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
  },
): Agent {
  const { state = 'idle', flag = null, spawnedBy = null, huddle = null, name = sessionId, finished = null, summary } = fields;
  const ledBy = fields.ledBy === undefined ? flagLeadOf({ spawnedBy, huddle }) : fields.ledBy;
  return {
    sessionId,
    name,
    state,
    endedAt: null,
    spawnedBy,
    huddle,
    workFinishedAt: finished,
    ledBy,
    status: summary === undefined ? null : { summary },
    flag: flag === null ? null : { ...flag, at: '2026-11-12T00:00:00.000Z', via: null, to: 'orchestrator' },
  } as Agent;
}

/** Crew flags over a board of agents the test changes, with the lead's every `tell` recorded and answered by `answer`. */
function board(leadState: AgentState, driven: ReadonlySet<string> = new Set(), seed: readonly Agent[] = []) {
  const clock = createFakeClock(new Date(2026, 10, 12, 21, 0));
  const agents = new Map<string, Agent>([[LEAD, agentOf(LEAD, { state: leadState, name: 'lead' })]]);
  const told: string[] = [];
  let answer: () => Promise<RunStart> = () => Promise.resolve({ started: true });
  const flags = createCrewFlags({
    agent: (sessionId) => agents.get(sessionId),
    crewOf: (sessionId) => [...agents.values()].filter((agent) => flagLeadOf(agent) === sessionId),
    tell: (_sessionId, text) => {
      told.push(text);
      return answer();
    },
    drivenByCrew: (sessionId) => driven.has(sessionId),
    seed,
    clock,
    log: () => {},
  });
  const set = (agent: Agent) => {
    agents.set(agent.sessionId, agent);
    flags.observe(agent);
  };
  let nextId = 1;
  return {
    clock,
    told,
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
    set,
    close: () => flags.close(),
    /** The lead moving to `state`. */
    lead: (state: AgentState) => set(agentOf(LEAD, { state, name: 'lead' })),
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
});
