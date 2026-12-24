import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeEngine } from '../src/intake-engine.ts';
import { createIntakeStore, intakeHandlers, parseIntakeGraph, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakeDeciders } from '../src/intake-nodes.ts';
import { createIntakeOutcomes } from '../src/intake-outcomes.ts';
import { migrate } from '../src/migrate.ts';
import type { DaemonCall, IntakeFlow, IntakeGraph, IntakeItemInput } from '../src/protocol.ts';
import { readSender } from '../src/sender-marker.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

/**
 * A router sends each item on by its label: bugs to a huddle in the Desktop zone (on another board), questions to
 * that zone's Triage queue, docs to the Writer agent, spam dropped, and the rest to Your approval.
 */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'gh', kind: 'github', name: 'GitHub issues', next: 'kind', config: {} }],
  nodes: [
    {
      id: 'kind',
      kind: 'router',
      name: 'By kind',
      config: {
        answers: [
          { answer: 'bug', when: { field: 'labels', test: 'is', value: 'bug' } },
          { answer: 'question', when: { field: 'labels', test: 'is', value: 'question' } },
          { answer: 'docs', when: { field: 'labels', test: 'is', value: 'docs' } },
          { answer: 'spam', when: { field: 'from', test: 'endsWith', value: '@spam.test' } },
        ],
        otherwise: 'otherwise',
      },
      next: { bug: 'bugs', question: 'triage', docs: 'writer', spam: 'drop', otherwise: 'ok' },
    },
    { id: 'bugs', kind: 'outcome', name: 'Bug huddle', outcome: 'huddle', config: { zoneId: 'desk', zoneName: 'Desktop' } },
    { id: 'triage', kind: 'outcome', name: 'Triage queue', outcome: 'queue', config: { zoneId: 'desk', queue: 'Triage' } },
    { id: 'writer', kind: 'outcome', name: 'Writer', outcome: 'agent', config: { agentId: 'writer-session' } },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
  ],
};

const input = (labels: string[], over: Partial<IntakeItemInput> = {}): IntakeItemInput => ({
  title: 'Export crashes',
  body: 'It crashes when I export.',
  from: 'sam@example.com',
  link: 'https://example.com/issues/7',
  fields: { labels },
  ...over,
});

const USER = { kind: 'user' } as const;

describe('a router step', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let flow: IntakeFlow;
  let engine: ReturnType<typeof createIntakeEngine>;
  let calls: { method: string; params: Record<string, unknown> }[];
  // A quick agent stand-in: it counts each time it is asked, and waits for `gate` when one is set.
  let asked: number;
  let gate: Promise<void> | null;
  let entered: () => void;

  const call = (async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === 'queue.change') return { item: { id: params.id }, job: { id: 'job-1' } };
    if (method === 'orchestrator.startPrefab') return { prefab: params.name, started: [{ name: params.agentName, sessionId: 'huddle-session', member: 'chat' }], later: [], crew: null };
    if (method === 'orchestrator.send') return { sessionId: params.sessionId, name: 'Writer', delivery: 'queued-after-turn' };
    throw new Error(`no ${method} here`);
  }) as unknown as DaemonCall;

  const put = async (labels: string[], over: Partial<IntakeItemInput> = {}, sourceId = 'gh') => {
    const added = engine.put(flow.id, sourceId, input(labels, over));
    await engine.idle();
    return store.item(added.id)!;
  };
  const made = (method: string) => calls.filter((each) => each.method === method).map((each) => each.params);
  const save = (graph: IntakeGraph) => {
    flow = store.save(flow.id, flow.version, flow.name, graph, USER);
    engine.wake(flow.id);
    return engine.idle();
  };

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    // The Desktop zone is on a board of its own, not the flow's, nor the first.
    db.exec(
      `INSERT INTO boards (id, name, color, position, created_at, owner, kind) VALUES ('apps', 'Apps', '#fff', 5, '2026-12-01T09:00:00.000Z', (SELECT id FROM install), 'board');
       INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('desk', '/repo', 'Desktop', '#fff', 0, 0, 1, 1, 'apps');
       INSERT INTO board_items (id, kind, zone_id, x, y, width, height, z, data, board_id) VALUES ('item:triage', 'queue', 'desk', 0, 0, 1, 1, 0, '{"title":"Triage"}', 'apps');
       INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('writer-session', 'claude', 'x');
       INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES ('writer-session', 'Writer', '', 'main', '/repo', 'idle', '/repo', 0, 'apps');`,
    );
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-12-01T09:00:00Z'));
    store = createIntakeStore(db, clock);
    flow = store.create('fb', 'Issues', GRAPH, USER);
    calls = [];
    asked = 0;
    gate = null;
    entered = () => {};
    engine = createIntakeEngine({
      store,
      clock,
      deciders: {
        ...createIntakeDeciders({ history: store, now: () => clock.now() }),
        quickAgent: {
          async decide() {
            asked += 1;
            entered();
            if (gate !== null) await gate;
            return { answer: 'yes', reason: 'it reads as a bug', cost: 0.01 };
          },
        },
      },
      outcomes: createIntakeOutcomes({ call, store, now: () => clock.now(), usage: () => null }),
      broadcast: () => {},
      stepTimeoutMs: 1_000,
    });
    engine.start();
  });

  afterEach(async () => {
    await engine.stop();
    db.close();
  });

  it('sends an item down its first matching row, and the rest down otherwise', async () => {
    const both = await put(['question', 'bug']);
    expect(both).toMatchObject({ status: 'routed', outcome: 'huddle' });
    expect(store.steps(both.id).find((step) => step.kind === 'router')).toMatchObject({ nodeId: 'kind', answer: 'bug', reason: 'labels is bug' });
    const other = await put(['enhancement']);
    expect(other).toMatchObject({ status: 'held', outcome: 'hold', reason: 'none of its tests held, so otherwise' });
    expect(await put([], { from: 'win@spam.test' })).toMatchObject({ status: 'dropped', outcome: 'drop' });
  });

  it('adds a job to a queue in a zone on another board, and the job records the flow and item that made it', async () => {
    const item = await put(['question']);
    expect(item).toMatchObject({ status: 'routed', outcome: 'queue', reason: 'added to the queue Triage' });
    const [change] = made('queue.change');
    expect(change).toMatchObject({ id: 'item:triage', change: { action: 'add', headline: 'Export crashes' } });
    expect(readSender((change!.change as { body: string }).body).from).toMatchObject({ kind: 'intake', ref: `flow:${flow.id.replace('intake:', '')}` });
    expect(store.made(item.id)).toEqual([{ kind: 'job', ref: 'job-1', flowId: flow.id, itemId: item.id, at: '2026-12-01T09:00:00.000Z' }]);
    expect(store.origin('job-1')).toMatchObject({ flowId: flow.id, itemId: item.id, kind: 'job' });
  });

  it('starts a huddle for each item in the zone it names, its first prompt the item under the flow’s mark', async () => {
    const first = await put(['bug']);
    const second = await put(['bug'], { title: 'Import crashes' });
    expect([first.status, second.status]).toEqual(['routed', 'routed']);
    const starts = made('orchestrator.startPrefab');
    expect(starts.map((each) => [each.zoneId, each.agentName])).toEqual([
      ['desk', 'Export crashes'],
      ['desk', 'Import crashes'],
    ]);
    expect(readSender(starts[0]!.prompt as string).from?.kind).toBe('intake');
    expect(store.origin('huddle-session')).toMatchObject({ kind: 'huddle', flowId: flow.id, itemId: second.id });
  });

  it('sends an item to an agent as a message through the outbox, keyed by the item so it goes once', async () => {
    const item = await put(['docs']);
    expect(item).toMatchObject({ status: 'routed', outcome: 'agent', reason: 'sent to Writer' });
    const [sent] = made('orchestrator.send');
    expect(sent).toMatchObject({ sessionId: 'writer-session', key: `intake-${item.id.slice('intake-item:'.length)}` });
    expect(readSender(sent!.text as string).from?.kind).toBe('intake');
    expect(store.origin('writer-session')).toMatchObject({ kind: 'message', itemId: item.id });
  });

  it('keeps an item whose zone was deleted stuck at the router, saying why, and sends it on once the flow is saved with a new zone', async () => {
    db.exec("DELETE FROM board_items WHERE zone_id = 'desk'; DELETE FROM zones WHERE id = 'desk'");
    const item = await put(['bug']);
    expect(item).toMatchObject({ status: 'stuck', outcome: 'huddle', reason: 'the Desktop zone is gone: pick a zone' });
    expect(made('orchestrator.startPrefab')).toEqual([]);
    expect(store.counts(flow.id)).toMatchObject({ stuck: 1, held: 0, dropped: 0, waiting: 0 });
    expect(store.items(flow.id, { status: 'stuck', limit: 10 }).map((each) => each.id)).toEqual([item.id]);
    // Another item still runs past it.
    expect(await put(['enhancement'])).toMatchObject({ status: 'held' });
    // A save that still names the gone zone is refused, naming the step.
    expect(() => store.save(flow.id, flow.version, flow.name, GRAPH, USER)).toThrow('Bug huddle (step bugs) lands in a zone that is gone: pick another');

    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('web', '/repo', 'Web', '#fff', 0, 0, 1, 1, 'apps')");
    const graph = structuredClone(GRAPH);
    graph.nodes = graph.nodes.filter((node) => node.id !== 'triage');
    (graph.nodes[0] as { next: Record<string, string> }).next.question = 'ok';
    graph.nodes[1] = { id: 'bugs', kind: 'outcome', name: 'Bug huddle', outcome: 'huddle', config: { zoneId: 'web' } };
    await save(graph);
    expect(store.item(item.id)).toMatchObject({ status: 'routed', outcome: 'huddle', version: flow.version });
    expect(made('orchestrator.startPrefab').map((each) => each.zoneId)).toEqual(['web']);
    expect(store.steps(item.id).map((step) => [step.kind, step.answer])).toEqual([
      ['source', null],
      ['router', 'bug'],
      ['outcome', 'huddle'],
      ['router', 'bug'],
      ['outcome', 'huddle'],
    ]);
  });

  it("sends a pull request source's item to the agent its fields name, when the step goes to the item's agent; keeps any other stuck", async () => {
    const graph = structuredClone(GRAPH);
    graph.sources.push({ id: 'cr', kind: 'prChangesRequested', name: 'Changes requested', next: 'kind', config: {} });
    graph.nodes = graph.nodes.map((node) => (node.id === 'writer' ? { ...node, config: { itemAgent: true } } : node));
    await save(graph);
    const writer = { labels: ['docs'], agent: { sessionId: 'writer-session', name: 'Writer' } };
    const sent = await put(['docs'], { fields: writer }, 'cr');
    expect(sent).toMatchObject({ status: 'routed', outcome: 'agent', reason: 'sent to Writer' });
    expect(made('orchestrator.send')).toMatchObject([{ sessionId: 'writer-session', key: `intake-${sent.id.slice('intake-item:'.length)}` }]);
    const none = 'only a pull request source names the agent an item goes to: pick an agent';
    expect(await put(['docs'], {}, 'cr')).toMatchObject({ status: 'stuck', outcome: 'agent', reason: none });
    // Another source's fields came from outside: they never pick who an item goes to.
    expect(await put(['docs'], { fields: writer })).toMatchObject({ status: 'stuck', outcome: 'agent', reason: none });
    expect(made('orchestrator.send')).toHaveLength(1);
    db.exec("DELETE FROM agents WHERE session_id = 'writer-session'");
    const gone = await put(['docs'], { fields: writer }, 'cr');
    expect(gone).toMatchObject({ status: 'stuck', outcome: 'agent', reason: 'the agent it goes to is gone: pick an agent' });
  });

  it('keeps an item stuck when its queue or agent is gone, and never drops it', async () => {
    db.exec("DELETE FROM board_items WHERE id = 'item:triage'; DELETE FROM agents WHERE session_id = 'writer-session'");
    expect(await put(['question'])).toMatchObject({ status: 'stuck', outcome: 'queue', reason: 'the zone has no queue Triage: pick a queue' });
    expect(await put(['docs'])).toMatchObject({ status: 'stuck', outcome: 'agent', reason: 'the agent it goes to is gone: pick an agent' });
    // A daemon started again leaves them stuck: they wait for a save, not a start.
    await engine.stop();
    engine.start();
    await engine.idle();
    expect(store.counts(flow.id).stuck).toBe(2);
  });

  it('refuses a save naming a zone, queue or agent that is not there, naming the step', () => {
    const named = (id: string, config: Record<string, unknown>) => {
      const graph = structuredClone(GRAPH);
      const index = graph.nodes.findIndex((node) => node.id === id);
      graph.nodes[index] = { ...(graph.nodes[index] as IntakeGraph['nodes'][number] & { kind: 'outcome' }), config };
      return graph;
    };
    expect(() => store.save(flow.id, 1, 'Issues', named('bugs', { zoneId: 'nowhere' }), USER)).toThrow('Bug huddle (step bugs) lands in a zone that is gone: pick another');
    expect(() => store.save(flow.id, 1, 'Issues', named('triage', { zoneId: 'desk', queue: 'Later' }), USER)).toThrow('Triage queue (step triage) names the queue Later, which its zone has none of');
    expect(() => store.save(flow.id, 1, 'Issues', named('writer', { agentId: 'gone-session' }), USER)).toThrow('Writer (step writer) sends to an agent that is gone: pick another');
    expect(() => store.create('fb', 'Copy', named('bugs', { zoneId: 'nowhere' }), USER)).toThrow('Bug huddle (step bugs)');
    expect(store.mustFlow(flow.id).version).toBe(1);
  });

  it('refuses a router with no otherwise, or a line out that goes to another step than an outcome', () => {
    const graph = structuredClone(GRAPH);
    const router = graph.nodes[0] as { config: Record<string, unknown>; next: Record<string, string> };
    delete router.config.otherwise;
    expect(() => parseIntakeGraph(graph)).toThrow('step kind is a router: it needs an otherwise row, one of its lines out');
    router.config.otherwise = 'otherwise';
    graph.nodes.push({ id: 'more', kind: 'rule', name: 'More', config: { answers: [], otherwise: 'x' }, next: { x: 'ok' } });
    router.next.otherwise = 'more';
    expect(() => parseIntakeGraph(graph)).toThrow('step kind is a router: its line "otherwise" must go to an outcome');
    router.next.otherwise = 'ok';
    // Every row is a line out, and every line out is a row's or the otherwise row's.
    delete router.next.docs;
    expect(() => parseIntakeGraph(graph)).toThrow('step kind is a router: its row "docs" needs a line out, to the destination it picks');
    router.next.docs = 'writer';
    router.next.feature = 'ok';
    expect(() => parseIntakeGraph(graph)).toThrow('step kind is a router: its line "feature" is no row\'s, so nothing goes down it');
  });

  it('lets a line out go through limits to its outcome, but to no other step', () => {
    const graph = structuredClone(GRAPH);
    const router = graph.nodes[0] as { next: Record<string, string> };
    graph.nodes.push({ id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1 }, next: 'bugs' });
    graph.nodes.push({ id: 'two', kind: 'limit', name: 'Two an hour', config: { perHour: 2 }, next: 'one' });
    router.next.bug = 'two';
    expect(() => parseIntakeGraph(graph)).not.toThrow();
    graph.nodes.push({ id: 'more', kind: 'rule', name: 'More', config: { answers: [], otherwise: 'x' }, next: { x: 'ok' } });
    (graph.nodes.find((node) => node.id === 'one') as { next: string }).next = 'more';
    expect(() => parseIntakeGraph(graph)).toThrow('step kind is a router: its line "bug" must go to an outcome, the destination its row picks, or to limits in front of one');
  });

  it('frees the limit slot of an item stuck behind it, and takes one again as the item goes on', async () => {
    const graph = structuredClone(GRAPH);
    graph.nodes.push({ id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1 }, next: 'bugs' });
    graph.nodes.push({ id: 'gate', kind: 'limit', name: 'Gate', config: { atATime: 1 }, next: 'ok' });
    (graph.nodes[0] as { next: Record<string, string> }).next.bug = 'one';
    (graph.nodes[0] as { next: Record<string, string> }).next.otherwise = 'gate';
    await save(graph);
    // Held at Your approval through a limit, it says why the router sent it, not how long it waited.
    expect(await put(['enhancement'])).toMatchObject({ status: 'held', reason: 'none of its tests held, so otherwise' });
    expect(store.slotsHeld(flow.id, 'gate')).toBe(0);

    db.exec("DELETE FROM board_items WHERE zone_id = 'desk'; DELETE FROM zones WHERE id = 'desk'");
    const item = await put(['bug']);
    expect(item).toMatchObject({ status: 'stuck', outcome: 'huddle' });
    expect(store.slotsHeld(flow.id, 'one')).toBe(0);
    // With its slot free, the next bug goes through the limit too, and is stuck as well.
    expect(await put(['bug'])).toMatchObject({ status: 'stuck' });

    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('web', '/repo', 'Web', '#fff', 0, 0, 1, 1, 'apps')");
    const fixed = structuredClone(graph);
    fixed.nodes = fixed.nodes.filter((node) => node.id !== 'triage');
    (fixed.nodes[0] as { next: Record<string, string> }).next.question = 'ok';
    fixed.nodes[1] = { id: 'bugs', kind: 'outcome', name: 'Bug huddle', outcome: 'huddle', config: { zoneId: 'web' } };
    await save(fixed);
    // The first goes on through the limit and holds its slot through its huddle; the second waits for it.
    expect(store.item(item.id)).toMatchObject({ status: 'routed', outcome: 'huddle' });
    expect(store.steps(item.id).map((step) => step.kind)).toEqual(['source', 'router', 'limit', 'outcome', 'router', 'limit', 'outcome']);
    expect(store.slotsHeld(flow.id, 'one')).toBe(1);
    expect(made('orchestrator.startPrefab')).toHaveLength(1);
  });

  it('wakes the flow as the user saves it, so a stuck item goes on with no other item coming in', async () => {
    db.exec("DELETE FROM agents WHERE session_id = 'writer-session'");
    const item = await put(['docs']);
    expect(item.status).toBe('stuck');
    db.exec("INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES ('writer-session', 'Writer', '', 'main', '/repo', 'idle', '/repo', 0, 'apps')");
    const handlers = intakeHandlers({ store, runner: engine, broadcast: () => {} } as never);
    await handlers['intake.save']({ id: flow.id, baseVersion: 1, name: 'Issues', graph: GRAPH }, undefined as never);
    await engine.idle();
    expect(store.item(item.id)).toMatchObject({ status: 'routed', outcome: 'agent' });
  });

  /** A quick agent asks whether each item is a bug: yes to the bug huddle, the rest to Your approval. */
  const ASKED: IntakeGraph = {
    sources: [{ id: 'gh', kind: 'github', name: 'GitHub issues', next: 'ask', config: {} }],
    nodes: [
      { id: 'ask', kind: 'quickAgent', name: 'Bug?', config: { question: 'Is this a bug report?' }, next: { yes: 'bugs', no: 'ok', unsure: 'ok' } },
      { id: 'bugs', kind: 'outcome', name: 'Bug huddle', outcome: 'huddle', config: { zoneId: 'desk' } },
      { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    ],
  };
  const toWeb = (graph: IntakeGraph): IntakeGraph => {
    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('web', '/repo', 'Web', '#fff', 0, 0, 1, 1, 'apps')");
    const moved = structuredClone(graph);
    moved.nodes = moved.nodes.map((node) => (node.id === 'bugs' ? { ...node, config: { zoneId: 'web' } } : node)) as IntakeGraph['nodes'];
    return moved;
  };
  const deleteDesk = () => db.exec("DELETE FROM board_items WHERE zone_id = 'desk'; DELETE FROM zones WHERE id = 'desk'");

  it('sends a stuck item on by the answer its step gave, so a quick agent is asked about it once', async () => {
    await save(ASKED);
    deleteDesk();
    const item = await put(['bug']);
    expect(item).toMatchObject({ status: 'stuck', outcome: 'huddle' });
    expect(asked).toBe(1);
    await save(toWeb(ASKED));
    expect(store.item(item.id)).toMatchObject({ status: 'routed', outcome: 'huddle', version: flow.version });
    expect(asked).toBe(1);
    expect(made('orchestrator.startPrefab').map((each) => each.zoneId)).toEqual(['web']);
    expect(store.steps(item.id).map((step) => [step.kind, step.answer])).toEqual([
      ['source', null],
      ['quickAgent', 'yes'],
      ['outcome', 'huddle'],
      ['outcome', 'huddle'],
    ]);
  });

  it('holds a stuck item whose step no longer has a line for the answer it gave', async () => {
    await save(ASKED);
    deleteDesk();
    const item = await put(['bug']);
    const graph = structuredClone(ASKED);
    graph.nodes = [{ ...graph.nodes[0]!, next: { no: 'ok', unsure: 'ok' } } as IntakeGraph['nodes'][number], graph.nodes[2]!];
    await save(graph);
    expect(store.item(item.id)).toMatchObject({ status: 'held', reason: 'Bug? answered "yes", which has no line out now' });
    expect(asked).toBe(1);
  });

  it('sends on an item that finds its zone gone after a save that fixed it, while it was still deciding', async () => {
    await save(ASKED);
    deleteDesk();
    gate = new Promise((resolve) => {
      const started = new Promise<void>((begun) => (entered = begun));
      void started.then(() => {
        // The user saves the fix while the quick agent is still thinking about the item.
        flow = store.save(flow.id, flow.version, flow.name, toWeb(ASKED), USER);
        engine.wake(flow.id);
        resolve();
      });
    });
    const item = await put(['bug']);
    expect(item).toMatchObject({ status: 'routed', outcome: 'huddle', version: flow.version });
    expect(made('orchestrator.startPrefab').map((each) => each.zoneId)).toEqual(['web']);
    expect(asked).toBe(1);
  });

  it('gives a huddle’s session as the flow’s huddle, not a message the flow sent it later', async () => {
    db.exec("INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('huddle-session', 'claude', 'y')");
    db.exec("INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES ('huddle-session', 'Export crashes', '', 'main', '/repo', 'idle', '/repo', 0, 'apps')");
    const graph = structuredClone(GRAPH);
    graph.nodes = graph.nodes.map((node) => (node.id === 'writer' ? { ...node, config: { agentId: 'huddle-session' } } : node)) as IntakeGraph['nodes'];
    await save(graph);
    const bug = await put(['bug']);
    clock.advance(1_000);
    await put(['docs']);
    expect(store.origin('huddle-session')).toMatchObject({ kind: 'huddle', itemId: bug.id });
  });

  it('takes an agent by its ref or its name, and keeps its session id', async () => {
    const named = (agentId: string) => {
      const graph = structuredClone(GRAPH);
      graph.nodes = graph.nodes.map((node) => (node.id === 'writer' ? { ...node, config: { agentId } } : node)) as IntakeGraph['nodes'];
      return graph;
    };
    for (const by of ['agent:writer-s', 'writer']) {
      flow = store.save(flow.id, flow.version, flow.name, named(by), USER);
      expect(flow.graph.nodes.find((node) => node.id === 'writer')).toMatchObject({ config: { agentId: 'writer-session' } });
    }
    expect(() => store.save(flow.id, flow.version, flow.name, named('agent:nobody1'), USER)).toThrow('Writer (step writer) sends to an agent that is gone: pick another');
  });

  it('tells the app each stuck item a save sends on', async () => {
    const events: unknown[] = [];
    db.exec("DELETE FROM agents WHERE session_id = 'writer-session'");
    const item = await put(['docs']);
    db.exec("INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES ('writer-session', 'Writer', '', 'main', '/repo', 'idle', '/repo', 0, 'apps')");
    const handlers = intakeHandlers({ store, runner: { wake: () => {} }, broadcast: (event: unknown) => events.push(event) } as never);
    await handlers['intake.save']({ id: flow.id, baseVersion: 1, name: 'Issues', graph: GRAPH }, undefined as never);
    expect(events).toContainEqual({ type: 'intake.item', item: expect.objectContaining({ id: item.id, status: 'running' }) });
  });
});
