import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { BoardConnection } from '../src/board.ts';
import { migrate } from '../src/migrate.ts';
import { createOrchestratorHost } from '../src/orchestrators.ts';
import type { Agent, AgentState, DaemonEvent } from '../src/protocol.ts';

type HostOptions = Parameters<typeof createOrchestratorHost>[0];
type HostAgents = HostOptions['agents'];

/** What the orchestrator host asks of its daemon and these tests never give it. */
const notHere = () => {
  throw new Error('not here');
};
const rejects = () => Promise.reject(new Error('not here'));

/**
 * An orchestrator host over agents kept in a map, so a test says exactly which updates arrive and when: what a wait
 * makes of them can't depend on how fast a fake harness runs. `stubs` stand in for the agents' own calls, and `deleteAgent`
 * and `securityReviewHeld` for the daemon's.
 */
function host(agents = new Map<string, Agent>(), stubs: Partial<HostAgents> = {}, deleteAgent: HostOptions['deleteAgent'] = async () => {}, securityReviewHeld: HostOptions['securityReviewHeld'] = async () => undefined) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  /** Agents that went waiting from idle, their turn ended: at their prompt. */
  const waitsAtPrompt = new Set<string>();
  const add = (sessionId: string, fields: Partial<Agent>) =>
    agents.set(sessionId, {
      sessionId,
      name: sessionId,
      zoneId: 'z',
      repoRoot: '/repo',
      state: 'idle',
      endedAt: null,
      permissions: [],
      commands: [],
      shells: [],
      workflows: [],
      ask: null,
      removeAsk: null,
      plan: null,
      spawnedBy: null,
      orphanedFrom: null,
      huddle: null,
      huddleChat: false,
      flag: null,
      unsent: null,
      untypedPrompt: null,
      lastMessage: null,
      compactingSince: null,
      workFinishedAt: null,
      pullRequests: [],
      exitCode: null,
      status: null,
      hibernated: null,
      ...fields,
    } as Agent);
  if (agents.size === 0) {
    add('me', {});
    add('worker', { state: 'rate-limited', spawnedBy: 'me' });
    add('outsider', { zoneId: 'elsewhere' });
  }
  const orchestrators = createOrchestratorHost({
    db,
    sessions: { sessionForBoardToken: (token) => (token === 'me-token' ? 'me' : undefined) },
    shells: { list: () => [] },
    agents: {
      get: (id) => agents.get(id),
      list: () => [...agents.values()],
      fallbackOwner: () => undefined,
      announce: () => {},
      roleTemplate: () => '',
      handCrew: () => [],
      removedOrchestrator: () => undefined,
      answer: async () => ({ queued: false }),
      spawn: rejects,
      interrupt: notHere,
      setEffort: rejects,
      setRole: notHere,
      setPinnedExpanded: notHere,
      continueOnCredits: rejects,
      sendUnsent: rejects,
      clearUnsent: notHere,
      queueAfterTurn: notHere,
      deliveryOf: () => undefined,
      dropNotices: () => 0,
      deliverAfterTurn: () => {},
      restedWith: () => undefined,
      userTyping: () => false,
      resume: rejects,
      restartWith: rejects,
      stop: rejects,
      pause: rejects,
      finalMessage: () => undefined,
      waitsAtPrompt: (id) => waitsAtPrompt.has(id),
      lookForCommands: async () => {},
      commandsUnknown: () => false,
      clearFlag: (id) => agents.get(id)!,
      setStatus: notHere,
      setName: notHere,
      setPurpose: notHere,
      ...stubs,
    },
    zones: () => [],
    flowEdges: {
      create: notHere,
      link: () => undefined,
      get: () => undefined,
      remove: () => {},
    },
    deleteAgent,
    closeAgent: async () => null,
    unsavedWork: async () => undefined,
    inReview: () => false,
    securityReviewHeld,
    removeAsks: { ask: rejects },
    broadcast: () => {},
    log: () => {},
  });
  const handlers = orchestrators.handlers<BoardConnection>();
  /** The worker shows `state`, as the daemon would tell every client. */
  const update = (state: AgentState, fields: Partial<Agent> = {}, sessionId = 'worker', atPrompt = false) => {
    if (atPrompt) waitsAtPrompt.add(sessionId);
    else waitsAtPrompt.delete(sessionId);
    add(sessionId, { ...agents.get(sessionId), state, ...fields });
    orchestrators.onEvent({ type: 'agent.updated', agent: agents.get(sessionId)! } as DaemonEvent);
  };
  /** The crew events the orchestrator hears after `since`, as `kind detail` lines, or none once `timeoutMs` passes. */
  const heard = async (since: string, params: Record<string, unknown> = { crew: true }, timeoutMs = 30) => {
    const result = await handlers['orchestrator.wait']({ token: 'me-token', since, timeoutMs, ...params }, {});
    return { ...result, lines: result.events.map((event) => `${event.name} ${event.kind}${event.detail === null ? '' : ` ${event.detail}`}`) };
  };
  /** The agent is deleted, as the daemon would tell every client. */
  const remove = (sessionId: string) => {
    agents.delete(sessionId);
    orchestrators.onEvent({ type: 'agent.removed', sessionId, boardId: 'brd_test' });
  };
  /** The agent's own pull requests are read, as the daemon's watcher would tell the orchestrators. */
  const read = (pullRequests: { number: number; state: string }[], first = false, sessionId = 'worker') =>
    orchestrators.onPullRequestsRead(
      sessionId,
      pullRequests.map(({ number, state }) => ({ number, state, url: `https://github.com/o/r/pull/${number}` }) as Agent['pullRequests'][number]),
      first,
    );
  return { orchestrators, handlers, update, remove, read, agents, heard };
}

describe('a close that waits on GitHub for a security review', () => {
  it.each([
    ['close', false],
    ['remove', true],
  ])('%s: looks after that at who goes along, so an agent that joined meanwhile is not taken unasked', async (_, remove) => {
    const agents = new Map<string, Agent>();
    const deleted: string[] = [];
    const { handlers, update } = host(
      agents,
      {},
      async (sessionId) => void deleted.push(sessionId),
      async () => {
        update('running', { huddle: 'worker', spawnedBy: null }, 'late');
        return undefined;
      },
    );
    update('idle', { huddleChat: true });
    await expect(handlers['orchestrator.close']({ token: 'me-token', sessionId: 'worker', remove }, {})).rejects.toThrow(/helper you did not start \(late\)/);
    expect(deleted).toEqual([]);
  });
});

describe('refused calls in the log', () => {
  it('keeps at most 20 a minute from one tile, so a looping agent can not grow the log without bound', async () => {
    const { orchestrators, handlers } = host();
    for (let i = 0; i < 25; i++) orchestrators.refused('worker', 'orchestrator.send', { text: `try ${i}` }, 'only for an orchestrator');
    const log = await handlers['orchestrator.activity']({ limit: 100 }, {});
    expect(log).toHaveLength(20);
    expect(log.every((line) => line.outcome === 'refused' && line.orchestratorId === 'worker')).toBe(true);
  });
});

describe('removing a finished agent the caller did not start, while the process table can not be read', () => {
  /** A host whose agents in `unknown` may run a command unseen; `beforeRecheck` runs once the first check has passed. */
  const removing = (unknown: Set<string>, beforeRecheck = () => {}) => {
    const looked: string[] = [];
    const deleted: string[] = [];
    const agents = new Map<string, Agent>();
    const made = host(
      agents,
      {
        lookForCommands: async (ids) => {
          looked.push(...ids);
        },
        commandsUnknown: (id) => (unknown.has(id) ? 'unread' : false),
      },
      async (sessionId, _why, _forceReviewers, recheck) => {
        beforeRecheck();
        recheck?.(agents.get(sessionId)!);
        deleted.push(sessionId);
      },
    );
    const close = () => made.handlers['orchestrator.close']({ token: 'me-token', sessionId: 'outsider', remove: true }, {});
    return { ...made, looked, deleted, close };
  };

  it("reads for its crew too, and refuses while a crew member's command may run, saying so", async () => {
    const unknown = new Set(['helper']);
    const { update, looked, deleted, close } = removing(unknown);
    update('idle', { sessionId: 'helper', name: 'helper', zoneId: 'z', spawnedBy: 'outsider' }, 'helper');
    await expect(close()).rejects.toThrow(/helper, an agent it started, is not finished: a command it left running may still run \(.*try again\)/);
    expect(looked.sort()).toEqual(['helper', 'outsider']);
    expect(deleted).toEqual([]);

    unknown.clear();
    await close();
    expect(deleted).toEqual(['outsider']);
  });

  it('refuses when its commands become unknown between the first check and the last, and deletes nothing', async () => {
    const unknown = new Set<string>();
    let reached = false;
    const { deleted, close } = removing(unknown, () => {
      reached = true;
      unknown.add('outsider');
    });
    await expect(close()).rejects.toThrow(/a command it left running may still run/);
    expect(reached).toBe(true);
    expect(deleted).toEqual([]);
  });
});

describe('waiting for the turn an orchestrator caused', () => {
  it('takes no update but a turn under way as its start: a rename after a send to a rate-limited agent is not one', async () => {
    const { handlers, update } = host();
    const connection: BoardConnection = {};
    await handlers['orchestrator.send']({ token: 'me-token', sessionId: 'worker', text: 'continue' }, connection);

    // Renamed, still rate-limited: the turn hasn't begun.
    update('rate-limited', { name: 'renamed' });
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], timeoutMs: 30 }, connection)).toMatchObject({
      timedOut: true,
    });

    const waited = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], timeoutMs: 5_000 }, connection);
    update('running');
    update('idle');
    expect(await waited).toMatchObject({ timedOut: false, agents: [{ state: 'idle' }] });
  });

  it('keeps a send the user began typing over as it waited its turn to be typed: queued while they type, never sent', async () => {
    const kept: string[] = [];
    const { handlers } = host(undefined, {
      answer: () => Promise.resolve({ userTyping: true }),
      queueAfterTurn: (sessionId, item) => {
        kept.push(`${sessionId}: ${item.text}`);
        return {};
      },
    });
    const sent = await handlers['orchestrator.send']({ token: 'me-token', sessionId: 'worker', text: 'continue' }, {});
    expect(sent).toMatchObject({ delivery: 'queued-while-typing' });
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^worker: .*continue/s);
  });

  it('ends a wait once its connection has closed', async () => {
    const { handlers } = host();
    const closing = new AbortController();
    const connection: BoardConnection = { closed: closing.signal };
    const started = Date.now();
    const waited = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['done'], timeoutMs: 60_000 }, connection);
    closing.abort();
    expect(await waited).toMatchObject({ timedOut: true });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('answers every wait as timed out when the daemon closes', async () => {
    const { handlers, orchestrators } = host();
    const waited = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['done'], timeoutMs: 60_000 }, {});
    orchestrators.close();
    expect(await waited).toMatchObject({ timedOut: true });
  });

  it('fails a wait on an agent deleted meanwhile', async () => {
    const { handlers, remove } = host();
    const waited = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['done'], timeoutMs: 60_000 }, {});
    remove('worker');
    await expect(waited).rejects.toThrow(/was deleted/);
  });
});

describe("a wait and its caller's own messages", () => {
  it('ends once a message waits for the caller, which its turn would not otherwise receive until the wait ended', async () => {
    const { handlers, update } = host();
    update('running');
    const waited = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['idle'], timeoutMs: 600_000 }, {});
    update('running', { messagesWaiting: 1 }, 'me');
    expect(await waited).toMatchObject({ timedOut: false, agents: [{ state: 'running' }] });
  });

  it('ends a wait for events too, and at once when one already waits', async () => {
    const { handlers, update } = host();
    update('running', { messagesWaiting: 2 }, 'me');
    expect(await handlers['orchestrator.wait']({ token: 'me-token', crew: true, since: 'now', timeoutMs: 600_000 }, {})).toMatchObject({ timedOut: false });
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['finished'], timeoutMs: 600_000 }, {})).toMatchObject({
      timedOut: false,
    });
  });

  it('keeps waiting while none waits', async () => {
    const { handlers } = host();
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['finished'], timeoutMs: 30 }, {})).toMatchObject({
      timedOut: true,
    });
  });
});

describe('crew events', () => {
  it("hears an agent finish once, not each turn it ends while its background work runs, nor its idle prompt", async () => {
    const { update, heard, handlers } = host();
    const { cursor: start } = await heard('now');
    const finished = handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['finished'], timeoutMs: 5_000 }, {});
    let answered = false;
    void Promise.resolve(finished).then(() => (answered = true));

    update('running');
    update('idle');
    // Claude's idle_prompt, a minute later: the same ended turn.
    update('waiting', {}, 'worker', true);
    update('running');
    update('idle');
    await Promise.resolve();
    expect(answered).toBe(false);

    update('running');
    update('running', { workFinishedAt: '2026-10-16T10:00:00.000Z', status: { summary: 'PR open', progress: null, updatedAt: '', setBy: null } });
    update('idle');
    update('waiting', {}, 'worker', true);
    expect((await heard(start)).lines).toEqual(['worker turn-ended', 'worker turn-ended', 'worker finished PR open']);
    expect(await finished).toMatchObject({ timedOut: false, agents: [{ workFinishedAt: '2026-10-16T10:00:00.000Z' }] });
  });

  it('hears what needs the user, a failed or rate-limited turn, a pull request and the session ending, each once', async () => {
    const { update, heard, read } = host();
    read([], true);
    const { cursor: start } = await heard('now');
    update('running');
    update('needs-permission', { permissions: [{ toolName: 'Bash' }] as Agent['permissions'] });
    update('needs-permission', { permissions: [{ toolName: 'Bash' }, { toolName: 'Edit' }] as Agent['permissions'] });
    update('running', { permissions: [] });
    update('waiting', { ask: { question: 'Which branch?' } as Agent['ask'] });
    update('running', { ask: null });
    update('failed');
    update('rate-limited');
    read([{ number: 7, state: 'open' }]);
    read([{ number: 7, state: 'open' }]);
    update('idle', { endedAt: '2026-10-16T10:00:00.000Z', exitCode: 0 });
    update('done');
    expect((await heard(start)).lines).toEqual([
      'worker needs-you permission for Bash',
      'worker needs-you Which branch?',
      'worker failed',
      'worker rate-limited',
      'worker pr-opened #7 https://github.com/o/r/pull/7',
      'worker ended exited 0',
    ]);
  });

  it('hears a message typed at its prompt that started no turn, once, until it is sent and lost again', async () => {
    const { update, heard } = host();
    const { cursor: start } = await heard('now');
    update('idle', { unsent: 'Hand-off from impl' });
    update('idle', { unsent: 'Hand-off from impl', name: 'worker' });
    update('idle', { unsent: null });
    update('idle', { unsent: 'A scheduled run' });
    expect((await heard(start)).lines).toEqual(['worker not-sent Hand-off from impl', 'worker not-sent A scheduled run']);
  });

  it('answers as soon as one comes, with a cursor to hear only what came next', async () => {
    const { update, heard } = host();
    const { cursor: start, events } = await heard('now');
    expect(events).toEqual([]);
    const waiting = heard(start, { crew: true }, 5_000);
    update('running');
    update('failed');
    const first = await waiting;
    expect(first).toMatchObject({ timedOut: false, lines: ['worker failed'] });
    expect(await heard(first.cursor)).toMatchObject({ timedOut: true, lines: [] });
  });

  it('keeps to the kinds asked for', async () => {
    const { update, heard } = host();
    const { cursor: start } = await heard('now');
    update('running');
    update('idle');
    update('running', { workFinishedAt: '2026-10-16T10:00:00.000Z' });
    expect((await heard(start, { crew: true, kinds: ['finished'] })).lines).toEqual(['worker finished']);
  });

  it("hears its crew's agents alone, and waits on an agent the user started by hand when named", async () => {
    const { update, heard, handlers } = host();
    const { cursor: start } = await heard('now');
    update('failed', {}, 'outsider');
    update('failed');
    expect((await heard(start)).lines).toEqual(['worker failed']);
    await expect(handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['outsider'], since: 'now', timeoutMs: 30 }, {})).resolves.toMatchObject({
      agents: [{ sessionId: 'outsider' }],
    });
  });

  it('waits on its whole crew without naming them', async () => {
    const { update, handlers } = host();
    const waited = handlers['orchestrator.wait']({ token: 'me-token', crew: true, states: ['finished'], timeoutMs: 5_000 }, {});
    update('running', { workFinishedAt: '2026-10-16T10:00:00.000Z' });
    expect(await waited).toMatchObject({ timedOut: false, agents: [{ sessionId: 'worker' }] });
  });

  it("does not take an agent its idle prompt left waiting as waiting on the user", async () => {
    const { update, handlers } = host();
    update('running');
    update('idle');
    update('waiting', {}, 'worker', true);
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['waiting'], timeoutMs: 30 }, {})).toMatchObject({
      timedOut: true,
    });
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['idle'], timeoutMs: 30 }, {})).toMatchObject({
      timedOut: false,
    });
  });
});

describe('crew events across a restart, a question, pull requests and a removal', () => {
  it('replays the whole new run, marked missed, to a cursor from before the daemon restarted', async () => {
    const first = host();
    const { cursor: old } = await first.heard('now');
    first.update('running');
    first.update('failed');
    const { cursor: before } = await first.heard(old);
    // The daemon restarts: a new host over the same agents, whose run's events outnumber the old cursor's.
    const second = host(first.agents);
    for (let turn = 0; turn < 3; turn++) {
      second.update('running');
      second.update('idle');
    }
    second.update('running');
    second.update('failed');
    const replayed = await second.heard(before);
    expect(replayed).toMatchObject({ missed: true, timedOut: false });
    expect(replayed.lines).toEqual(['worker turn-ended', 'worker turn-ended', 'worker turn-ended', 'worker failed']);
    expect(await second.heard(replayed.cursor)).toMatchObject({ missed: false, lines: [] });
    await expect(second.handlers['orchestrator.wait']({ token: 'me-token', crew: true, since: 'nonsense', timeoutMs: 30 }, {})).rejects.toThrow(
      /not a cursor/,
    );
  });

  it("hears Claude's own question mid-turn as needing the user, and a wait takes it as waiting", async () => {
    const { update, heard, handlers } = host();
    const { cursor: start } = await heard('now');
    update('running');
    // agent_needs_input during its turn: waiting, with no ask of the board's, and not at its prompt.
    update('waiting', { lastMessage: 'Which branch should I use?' });
    expect((await heard(start)).lines).toEqual(['worker needs-you Which branch should I use?']);
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['waiting'], timeoutMs: 30 }, {})).toMatchObject({
      timedOut: false,
    });

    // After its turn ended, Claude's word of another session asks nothing of this one: it waits at its prompt.
    const { cursor: next } = await heard('now');
    update('idle');
    update('waiting', { lastMessage: 'All done.' }, 'worker', true);
    expect((await heard(next)).lines).toEqual([]);
    expect(await handlers['orchestrator.wait']({ token: 'me-token', sessionIds: ['worker'], states: ['idle'], timeoutMs: 30 }, {})).toMatchObject({
      timedOut: false,
    });

    // A dialog of Claude's own over that prompt: it waits for you now, though its state stays the same.
    const { cursor: dialog } = await heard('now');
    update('waiting', { lastMessage: 'Auto mode has a classifier billing notice to acknowledge' });
    expect((await heard(dialog)).lines).toEqual(['worker needs-you Auto mode has a classifier billing notice to acknowledge']);
  });

  it('takes what its first read finds as known, and hears an open pull request new since, never a merged one', async () => {
    const { heard, read } = host();
    const { cursor: start } = await heard('now');
    // The first read after a restart finds what was there.
    read([{ number: 7, state: 'open' }], true);
    read([{ number: 7, state: 'open' }, { number: 8, state: 'merged' }, { number: 9, state: 'draft' }]);
    expect((await heard(start)).lines).toEqual(['worker pr-opened #9 https://github.com/o/r/pull/9']);
  });

  it('hears a pull request opened after a first read that found none and told no one', async () => {
    const { heard, read } = host();
    const { cursor: start } = await heard('now');
    // No pull requests at the first read: nothing changed, so no agent update came.
    read([], true);
    read([{ number: 9, state: 'open' }]);
    expect((await heard(start)).lines).toEqual(['worker pr-opened #9 https://github.com/o/r/pull/9']);
  });

  it('hears the pull request of an agent started after the daemon, read first as it started', async () => {
    const { update, heard, read } = host();
    const { cursor: start } = await heard('now');
    update('running', { name: 'late', spawnedBy: 'me' }, 'late');
    read([], true, 'late');
    update('idle', {}, 'late');
    read([{ number: 11, state: 'open' }], false, 'late');
    expect((await heard(start)).lines).toEqual(['late turn-ended', 'late pr-opened #11 https://github.com/o/r/pull/11']);
  });

  it('keeps each event to one line: a question over many lines is folded and cut short', async () => {
    const { update, heard } = host();
    const { cursor: start } = await heard('now');
    update('running');
    update('waiting', { lastMessage: `I changed X.\n\nShould I also do Y?\n${'and more '.repeat(40)}` });
    const [line] = (await heard(start)).lines;
    expect(line).toMatch(/^worker needs-you I changed X\. Should I also do Y\? and more/);
    expect(line).not.toContain('\n');
    expect(line!.length).toBeLessThanOrEqual('worker needs-you '.length + 200);
    expect(line!.endsWith('…')).toBe(true);
  });

  it("still hears a removed agent's last events between waits, and its end once", async () => {
    const { update, remove, heard } = host();
    const { cursor: start } = await heard('now');
    update('running', { workFinishedAt: '2026-10-16T10:00:00.000Z' });
    remove('worker');
    expect((await heard(start)).lines).toEqual(['worker finished', 'worker ended removed']);
  });

  it('says a deliberate close closed it, not a signal', async () => {
    const { update, heard } = host();
    const { cursor: start } = await heard('now');
    update('done', { endedAt: '2026-10-16T10:00:00.000Z', exitCode: null });
    expect((await heard(start)).lines).toEqual(['worker ended closed']);
  });

  it('answers at most 100 events at once, the rest from its cursor', async () => {
    const { update, heard } = host();
    const { cursor: start } = await heard('now');
    for (let turn = 0; turn < 120; turn++) {
      update('running');
      update('idle');
    }
    const first = await heard(start);
    expect(first.lines).toHaveLength(100);
    expect((await heard(first.cursor)).lines).toHaveLength(20);
  });
});
