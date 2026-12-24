import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeEngine, walkIntake, type IntakeDeciders, type IntakeEngineOptions, type IntakeOutcomes } from '../src/intake-engine.ts';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakeLimitEvents } from '../src/intake-limits.ts';
import { migrate } from '../src/migrate.ts';
import type { Agent, DaemonEvent, IntakeFlow, IntakeGraph, IntakeLimitConfig } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

/** Sorts an item by its kind, then asks whether it is urgent: urgent bugs start huddles, the rest wait, junk drops. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
  nodes: [
    { id: 'kind', kind: 'rule', name: 'What is it?', config: {}, next: { bug: 'urgent', junk: 'drop' } },
    { id: 'urgent', kind: 'function', name: 'Urgent?', config: {}, next: { yes: 'huddle', no: 'hold' } },
    { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
    { id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};

/** A decider that answers what the item's fields say for its node, as the item's sender put it. */
const answering = { decide: (node: { id: string }, item: { fields: Record<string, unknown> }) => ({ answer: String(item.fields[node.id]), reason: `${node.id} is ${String(item.fields[node.id])}` }) };

const item = (fields: Record<string, unknown>, title = 'Login fails') => ({ title, body: 'It says 500.', from: 'sam@example.com', link: null, fields });
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

describe('walkIntake', () => {
  it('walks the deciders to an outcome node without running it or touching the store, as a dry run would', async () => {
    const clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    const flow = { id: 'intake:dry', boardId: 'fb', name: 'Inbox', version: 1, paused: false, color: null, places: {}, graph: GRAPH, createdAt: '', updatedAt: '', savedBy: { kind: 'user' as const }, savedAt: '', draft: null };
    const steps: [string, string | null, string | null][] = [];
    const end = await walkIntake({
      flow,
      item: { ...item({ kind: 'bug', urgent: 'yes' }), id: 'intake-item:dry', flowId: flow.id, sourceId: 'hook', status: 'running', version: 1, outcome: null, reason: null, receivedAt: '', endedAt: null, waitingAt: null },
      from: 'kind',
      deciders: { rule: answering, function: answering },
      clock,
      signal: new AbortController().signal,
      onStep: (step, to) => steps.push([step.node.id, step.answer, to]),
    });
    expect(steps).toEqual([
      ['kind', 'bug', 'urgent'],
      ['urgent', 'yes', 'huddle'],
    ]);
    expect(end).toEqual({ kind: 'outcome', node: GRAPH.nodes[2] });
  });
});

describe('the intake engine', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let events: DaemonEvent[];
  let flow: IntakeFlow;
  let engine: ReturnType<typeof createIntakeEngine>;

  const start = (options: Partial<IntakeEngineOptions> = {}) => {
    engine = createIntakeEngine({ store, clock, deciders: { rule: answering, function: answering }, broadcast: (event) => events.push(event), ...options });
    engine.start();
    return engine;
  };
  const trail = (itemId: string) => store.steps(itemId).map((step) => [step.kind, step.nodeId, step.answer, step.reason]);

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    events = [];
    flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
  });

  afterEach(async () => {
    await engine?.stop();
    db.close();
  });

  it('runs an item node to node to its outcome, its trail keeping each step, the answer and the reason', async () => {
    const routed: string[] = [];
    const outcomes: IntakeOutcomes = { huddle: ({ item: { title } }) => (routed.push(title), { status: 'routed', reason: 'started a huddle' }) };
    start({ outcomes });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await engine.idle();
    expect(routed).toEqual(['Login fails']);
    expect(store.item(put.id)).toMatchObject({ status: 'routed', outcome: 'huddle', reason: 'started a huddle', version: 1 });
    expect(trail(put.id)).toEqual([
      ['source', 'hook', null, 'came in from sam@example.com'],
      ['rule', 'kind', 'bug', 'kind is bug'],
      ['function', 'urgent', 'yes', 'urgent is yes'],
      ['outcome', 'huddle', 'huddle', 'started a huddle'],
    ]);
    const told = events.filter((event) => event.type === 'intake.item').map((event) => (event as { item: { status: string } }).item.status);
    expect(told).toEqual(['waiting', 'running', 'routed']);
  });

  it('holds and drops items by the outcomes the flow reaches', async () => {
    start();
    const waits = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'no' }));
    const junk = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    expect(store.item(waits.id)).toMatchObject({ status: 'held', outcome: 'hold', reason: 'urgent is no' });
    expect(store.item(junk.id)).toMatchObject({ status: 'dropped', outcome: 'drop', reason: 'kind is junk' });
    expect(store.counts(flow.id)).toMatchObject({ in: 2, routed: 0, held: 1, dropped: 1, waiting: 0 });
  });

  it('runs one item at a time in a flow, and different flows side by side', async () => {
    const gates: Record<string, ReturnType<typeof deferred<{ answer: string; reason: string }>>> = {};
    const began: string[] = [];
    const gated = {
      decide: (_: unknown, { title }: { title: string }) => {
        began.push(title);
        return (gates[title] = deferred()).promise;
      },
    };
    start({ deciders: { rule: gated, function: answering } });
    const other = store.create('fb', 'Other', GRAPH, { kind: 'user' });
    engine.put(flow.id, 'hook', item({}, 'first'));
    engine.put(flow.id, 'hook', item({}, 'second'));
    engine.put(other.id, 'hook', item({}, 'elsewhere'));
    await flush();
    expect(began).toEqual(['first', 'elsewhere']);
    gates.first!.resolve({ answer: 'junk', reason: 'junk' });
    await flush();
    expect(began).toEqual(['first', 'elsewhere', 'second']);
    gates.second!.resolve({ answer: 'junk', reason: 'junk' });
    gates.elsewhere!.resolve({ answer: 'junk', reason: 'junk' });
    await engine.idle();
    expect(store.counts(flow.id).dropped).toBe(2);
  });

  it.each<[string, IntakeDeciders, RegExp]>([
    ['no decider runs its kind', { rule: answering }, /Urgent\? could not decide: no function step runs here yet/],
    ['its decider throws', { rule: answering, function: { decide: () => Promise.reject(new Error('the script broke')) } }, /Urgent\? could not decide: the script broke/],
    ['its decider gives no answer', { rule: answering, function: { decide: () => ({}) as never } }, /could not decide: it gave no answer/],
    ['its answer has no line out', { rule: answering, function: { decide: () => ({ answer: 'maybe', reason: 'unsure' }) } }, /answered "maybe", which has no line out/],
  ])('holds an item when %s', async (_, deciders, reason) => {
    const routed: string[] = [];
    start({ deciders, outcomes: { huddle: () => (routed.push('x'), { status: 'routed', reason: 'huddle' }) } });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await engine.idle();
    expect(routed).toEqual([]);
    const held = store.item(put.id)!;
    expect(held).toMatchObject({ status: 'held', outcome: 'hold' });
    expect(held.reason).toMatch(reason);
    expect(store.steps(put.id).at(-1)).toMatchObject({ kind: 'outcome', nodeId: '', name: 'Held by the flow', answer: 'hold' });
  });

  it('holds an item whose step runs out of time, telling the decider to let go', async () => {
    let signal: AbortSignal | undefined;
    start({ deciders: { rule: { decide: (_, __, context) => ((signal = context.signal), new Promise(() => {})) } }, stepTimeoutMs: 5000 });
    const put = engine.put(flow.id, 'hook', item({}));
    await flush();
    clock.advance(4999);
    await flush();
    expect(store.item(put.id)!.status).toBe('running');
    clock.advance(1);
    await engine.idle();
    expect(signal!.aborted).toBe(true);
    expect(store.item(put.id)!.reason).toBe('What is it? could not decide: it took longer than 5 s');
    expect(store.steps(put.id)[1]).toMatchObject({ kind: 'rule', answer: null, ms: 5000 });
  });

  it('holds a huddle or queue item while nothing here makes them, and one whose outcome fails', async () => {
    start();
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', outcome: 'hold', reason: 'nothing here does huddle outcomes yet' });
    await engine.stop();

    start({ outcomes: { huddle: () => Promise.reject(new Error('the tracker is down')) } });
    const failed = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await engine.idle();
    expect(store.item(failed.id)).toMatchObject({ status: 'held', outcome: 'huddle', reason: 'it could not be routed: the tracker is down' });
  });

  it('keeps a paused flow’s items waiting, then runs them as it resumes', async () => {
    start();
    store.setPaused(flow.id, true, { kind: 'user' });
    const put = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    expect(store.item(put.id)!.status).toBe('waiting');
    store.setPaused(flow.id, false, { kind: 'user' });
    engine.wake(flow.id);
    await engine.idle();
    expect(store.item(put.id)!.status).toBe('dropped');
  });

  it('starts no item while the flow is held for usage, then runs those waiting as it is woken', async () => {
    let held = true;
    start({ heldForUsage: ({ id }) => id === flow.id && held });
    const put = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    expect(store.item(put.id)?.status).toBe('waiting');
    held = false;
    engine.wake(flow.id);
    await engine.idle();
    expect(store.item(put.id)?.status).toBe('dropped');
  });

  it('keeps at most 500 waiting, dropping the oldest with a line in the log', async () => {
    start();
    store.setPaused(flow.id, true, { kind: 'user' });
    const first = engine.put(flow.id, 'hook', item({}, 'item 0'));
    for (let n = 1; n < 500; n++) engine.put(flow.id, 'hook', item({}, `item ${n}`));
    expect(store.waitingCount(flow.id)).toBe(500);
    engine.put(flow.id, 'hook', item({}, 'item 500'));
    expect(store.waitingCount(flow.id)).toBe(500);
    expect(store.item(first.id)).toMatchObject({ status: 'dropped', reason: '500 items were already waiting, and this was the oldest' });
    expect(store.logLines(flow.id, 1)[0]).toMatchObject({ kind: 'overflow', by: null, detail: 'Dropped item 0: 500 items were already waiting, and this was the oldest' });
    expect(trail(first.id)).toEqual([
      ['source', 'hook', null, 'came in from sam@example.com'],
      ['outcome', '', 'drop', '500 items were already waiting, and this was the oldest'],
    ]);
  });

  it('runs an item on the version current as it starts, though the flow changes under it', async () => {
    const gate = deferred<{ answer: string; reason: string }>();
    start({ deciders: { rule: { decide: () => gate.promise }, function: answering } });
    const put = engine.put(flow.id, 'hook', item({ urgent: 'no' }));
    await flush();
    const graph = JSON.parse(JSON.stringify(GRAPH)) as IntakeGraph;
    (graph.nodes[0] as { next: Record<string, string> }).next = { bug: 'drop' };
    store.save(flow.id, 1, 'Inbox', graph, { kind: 'user' });
    gate.resolve({ answer: 'bug', reason: 'a bug' });
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ version: 1, status: 'held' });
  });

  it('goes on after a restart from the node an item was at, on its version', async () => {
    const asked: string[] = [];
    start({ deciders: { rule: { decide: () => new Promise(() => {}) } } });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'no' }));
    await flush();
    await engine.stop();
    expect(store.item(put.id)!.status).toBe('running');
    expect(store.steps(put.id)).toHaveLength(1);

    store.save(flow.id, 1, 'Inbox', { ...GRAPH, nodes: GRAPH.nodes.map((node) => ({ ...node, name: `${node.name} (new)` })) }, { kind: 'user' });
    start({ deciders: { rule: { decide: (node, it) => (asked.push(node.name), answering.decide(node, it)) }, function: answering } });
    await engine.idle();
    expect(asked).toEqual(['What is it?']);
    expect(store.item(put.id)).toMatchObject({ status: 'held', version: 1, reason: 'urgent is no' });
  });

  it('holds an item the daemon stopped as it was routed, so no second huddle is started', async () => {
    const put = store.addItem(flow.id, 'hook', item({}));
    store.startItem(put.id, 1, 'huddle');
    const routed: string[] = [];
    start({ outcomes: { huddle: () => (routed.push('x'), { status: 'routed', reason: 'huddle' }) } });
    await engine.idle();
    expect(routed).toEqual([]);
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'it may have been routed: check first (the daemon stopped meanwhile)' });
    expect(store.logLines(flow.id, 1)[0]).toMatchObject({ kind: 'interrupted', by: null });
  });

  it('lets go of a deleted flow’s item in the middle of a step', async () => {
    let signal: AbortSignal | undefined;
    const logged: string[] = [];
    start({ deciders: { rule: { decide: (_, __, context) => ((signal = context.signal), new Promise(() => {})) } }, log: (line) => logged.push(line) });
    engine.put(flow.id, 'hook', item({}));
    await flush();
    store.remove(flow.id);
    engine.forget(flow.id);
    await engine.idle();
    await flush();
    expect(signal!.aborted).toBe(true);
    expect(logged).toEqual([]);
  });

  it('says nothing when a flow goes with its flow board in the middle of a step', async () => {
    const gate = deferred<{ answer: string; reason: string }>();
    const logged: string[] = [];
    start({ deciders: { rule: { decide: () => gate.promise } }, log: (line) => logged.push(line) });
    engine.put(flow.id, 'hook', item({}));
    await flush();
    db.exec("DELETE FROM boards WHERE id = 'fb'");
    gate.resolve({ answer: 'junk', reason: 'junk' });
    await engine.idle();
    expect(logged).toEqual([]);
  });

  it('finishes an item the daemon stopped at a hold or a drop, as doing those again changes nothing', async () => {
    const junk = store.addItem(flow.id, 'hook', item({}));
    store.startItem(junk.id, 1, 'drop');
    start();
    await engine.idle();
    expect(store.item(junk.id)).toMatchObject({ status: 'dropped', outcome: 'drop' });
    expect(store.logLines(flow.id, 10).map((line) => line.kind)).not.toContain('interrupted');
  });

  it('holds an item whose outcome runs out of time, telling it to let go', async () => {
    let signal: AbortSignal | undefined;
    start({ outcomes: { huddle: (input) => ((signal = input.signal), new Promise(() => {})) }, stepTimeoutMs: 5000 });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await flush();
    clock.advance(5000);
    await engine.idle();
    expect(signal!.aborted).toBe(true);
    expect(store.item(put.id)).toMatchObject({ status: 'held', outcome: 'huddle', reason: 'it may have been routed: check first (it took longer than 5 s)' });
  });

  it('leaves an item at its outcome as the engine stops, and holds it when the engine starts again', async () => {
    let signal: AbortSignal | undefined;
    start({ outcomes: { huddle: (input) => ((signal = input.signal), new Promise(() => {})) } });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'yes' }));
    await flush();
    await engine.stop();
    expect(signal!.aborted).toBe(true);
    expect(store.item(put.id)!.status).toBe('running');
    start();
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'it may have been routed: check first (the daemon stopped meanwhile)' });
  });

  it('holds an item it could not write a step for, so the next item does not run it again', async () => {
    const logged: string[] = [];
    let fail = true;
    const faulty: IntakeStore = {
      ...store,
      recordStep(...args: Parameters<IntakeStore['recordStep']>) {
        if (fail) {
          fail = false;
          throw new Error('disk I/O error');
        }
        return store.recordStep(...args);
      },
    };
    start({ store: faulty, log: (line) => logged.push(line) });
    const stuck = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    expect(store.item(stuck.id)).toMatchObject({ status: 'held', reason: 'it stopped on a fault: disk I/O error' });
    expect(logged).toEqual([`intake flow ${flow.id} stopped running its items: disk I/O error`]);
    const next = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    expect(store.item(next.id)!.status).toBe('dropped');
    expect(trail(stuck.id).map(([kind]) => kind)).toEqual(['source', 'outcome']);
  });

  /** Lets a held item go on as the user's OK does. */
  const letGo = (itemId: string) => {
    const now = store.flow(flow.id)!;
    const way = store.wayOf(now, store.item(itemId)!);
    if (way.does === 'done') throw new Error('it has no way on');
    const after = store.letOn(itemId, now, way);
    engine.wake(flow.id);
    return after;
  };

  it('runs a held item again from the step that failed, once the user OKs it, and asks no step twice that answered', async () => {
    const asked: string[] = [];
    let broken = true;
    start({
      deciders: {
        rule: answering,
        function: {
          decide: (node, { title }) => {
            asked.push(`${node.id}: ${title}`);
            return { answer: 'yes', reason: 'it says so' };
          },
        },
      },
      outcomes: {
        huddle: () => {
          if (broken) throw new Error('the disk is full');
          return { status: 'routed', reason: 'started a huddle' };
        },
      },
    });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug' }));
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'it could not be routed: the disk is full' });
    broken = false;
    expect(letGo(put.id)).toMatchObject({ status: 'running', outcome: null, reason: null, endedAt: null });
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'routed', outcome: 'huddle', reason: 'started a huddle' });
    expect(asked).toEqual(['urgent: Login fails']);
  });

  it('asks again the step that could not decide, once the user OKs its item', async () => {
    let broken = true;
    start({
      deciders: {
        rule: answering,
        function: {
          decide: () => {
            if (broken) throw new Error('it is down');
            return { answer: 'no', reason: 'it can wait' };
          },
        },
      },
    });
    const put = engine.put(flow.id, 'hook', item({ kind: 'bug' }));
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'Urgent? could not decide: it is down' });
    broken = false;
    letGo(put.id);
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', outcome: 'hold', reason: 'it can wait' });
  });

  it('runs an item the user OKs on the flow as it stands now, and gives one whose step is gone from it no way on', async () => {
    start();
    const put = engine.put(flow.id, 'hook', item({ kind: 'question' }));
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'What is it? answered "question", which has no line out' });
    const graph = structuredClone(GRAPH);
    (graph.nodes[0] as { next: Record<string, string> }).next.question = 'drop';
    flow = store.save(flow.id, 1, 'Inbox', graph, { kind: 'user' });
    letGo(put.id);
    await engine.idle();
    expect(store.item(put.id)).toMatchObject({ status: 'dropped', version: 2 });

    const other = engine.put(flow.id, 'hook', item({ kind: 'bug', urgent: 'maybe' }));
    await engine.idle();
    graph.sources = [{ id: 'other', kind: 'webhook', name: 'Other', next: 'drop', config: {} }];
    graph.nodes = graph.nodes.filter((node) => node.id === 'drop');
    store.save(flow.id, 2, 'Inbox', graph, { kind: 'user' });
    expect(store.wayOf(store.flow(flow.id)!, store.item(other.id)!)).toMatchObject({ does: 'done' });
    expect(store.item(other.id)).toMatchObject({ status: 'held' });
  });

  it('refuses an item from a source the flow has not got', () => {
    start();
    expect(() => engine.put(flow.id, 'mail', item({}))).toThrow('has no source mail');
  });

  it('lets old items go each hour', async () => {
    start();
    const junk = engine.put(flow.id, 'hook', item({ kind: 'junk' }));
    await engine.idle();
    clock.advance(7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000);
    expect(store.item(junk.id)).toBeUndefined();
  });
});

describe('limit steps', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let flow: IntakeFlow;
  let engine: ReturnType<typeof createIntakeEngine>;
  let limits: ReturnType<typeof createIntakeLimitEvents>;
  /** The agents the huddle outcome started, in order. */
  let started: string[];

  /** Bugs go through the limit to a huddle; junk drops, past it. */
  const graphWith = (config: IntakeLimitConfig, outcome: 'huddle' | 'queue' = 'huddle'): IntakeGraph => ({
    sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
    nodes: [
      { id: 'kind', kind: 'rule', name: 'What is it?', config: {}, next: { bug: 'limit', junk: 'drop' } },
      { id: 'limit', kind: 'limit', name: 'All agents', config, next: 'huddle' },
      { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome, config: {} },
      { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    ],
  });
  // A huddle starts an agent, unless the item asks to be held there.
  const outcomes: IntakeOutcomes = {
    huddle: ({ item: { title } }) => {
      if (title.startsWith('hold')) return { status: 'held', reason: 'held at the huddle' };
      started.push(title);
      return { status: 'routed', reason: 'started a huddle', agent: `session-${title}` };
    },
    queue: ({ item: { title } }) => {
      started.push(title);
      return { status: 'routed', reason: 'added to a queue', job: `job-${title}` };
    },
  };
  /** Whether the flow is held for usage. */
  let held: boolean | ((flow: IntakeFlow) => boolean);
  const start = () => {
    engine = createIntakeEngine({ store, clock, deciders: { rule: answering }, outcomes, broadcast: () => {}, heldForUsage: (onVersion) => (typeof held === 'function' ? held(onVersion) : held) });
    limits = createIntakeLimitEvents({ store, wake: (flowId) => engine.wake(flowId) });
    engine.start();
  };
  const setUp = (config: IntakeLimitConfig, outcome: 'huddle' | 'queue' = 'huddle') => {
    flow = store.create('fb', 'Inbox', graphWith(config, outcome), { kind: 'user' });
    start();
  };
  const put = async (title: string, kind = 'bug') => {
    const added = engine.put(flow.id, 'hook', item({ kind }, title));
    await engine.idle();
    return added.id;
  };
  /** Lets the wakes a freed slot queues run, then the flow's items. */
  const settle = async () => {
    await flush();
    await engine.idle();
  };
  const withPullRequest = (sessionId: string) =>
    ({ type: 'agent.updated', agent: { sessionId, pullRequests: [{ number: 1 }], pushedPullRequests: [], recordedPullRequests: [] } as unknown as Agent }) as DaemonEvent;
  const report = () => store.limits(flow.id, flow.graph)[0];

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    started = [];
    held = false;
  });

  afterEach(async () => {
    await engine?.stop();
    db.close();
  });

  it('keeps an item waiting at a full limit while the flow’s next item goes on, and lets it go as a slot frees', async () => {
    setUp({ atATime: 2 });
    await put('one');
    await put('two');
    const third = await put('three');
    const junk = await put('junk', 'junk');
    expect(started).toEqual(['one', 'two']);
    expect(store.item(third)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit', since: '2026-11-29T09:00:00.000Z' } });
    expect(store.item(junk)).toMatchObject({ status: 'dropped' });
    expect(report()).toMatchObject({ slots: [{ title: 'one', agent: 'session-one' }, { title: 'two', agent: 'session-two' }], waiting: [{ title: 'three' }], lastHour: 2 });

    clock.advance(5 * 60_000);
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'two', 'three']);
    expect(store.item(third)).toMatchObject({ status: 'routed', waitingAt: null });
    expect(store.steps(third).find((step) => step.kind === 'limit')).toMatchObject({ nodeId: 'limit', reason: 'waited 5 min for a slot', ms: 5 * 60_000 });
    expect(store.steps(junk).some((step) => step.kind === 'limit')).toBe(false);
    expect(report()).toMatchObject({ slots: [{ title: 'two' }, { title: 'three' }], waiting: [], lastHour: 3 });
  });

  it('lets one waiting item through a full limit when the user sends it on, and only that one', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const second = await put('two');
    const third = await put('three');
    clock.advance(5 * 60_000);
    engine.sendOn(flow.id, third);
    await settle();
    expect(started).toEqual(['one', 'three']);
    expect(store.item(second)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit' } });
    expect(store.steps(third).find((step) => step.kind === 'limit')).toMatchObject({ reason: 'you sent it on after it waited 5 min', ms: 5 * 60_000 });
    // It takes a slot as any item through does: the limit is over its count until slots free.
    expect(report()).toMatchObject({ slots: [{ title: 'one' }, { title: 'three' }], waiting: [{ title: 'two' }] });
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'three']);
  });

  it('lets only the item the user sends on go while the flow is held for usage, the rest once it is not', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const second = await put('two');
    const third = await put('three');
    held = true;
    const fourth = await put('four');
    // Room at the limit, but the flow is held.
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one']);
    engine.sendOn(flow.id, third);
    await settle();
    expect(started).toEqual(['one', 'three']);
    expect(store.item(second)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit' } });
    expect(store.item(fourth)).toMatchObject({ status: 'waiting' });
    held = false;
    limits.event(withPullRequest('session-three'));
    await settle();
    expect(started).toEqual(['one', 'three', 'two']);
  });

  it('holds each item for usage by the version it runs on, so one from before a save waits while newer ones go', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const old = await put('old');
    store.save(flow.id, 1, 'Inbox', graphWith({ atATime: 1 }), { kind: 'user' });
    held = ({ version }) => version === 1;
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one']);
    // It is held, not waiting for a slot: the newer item takes the one that is free.
    await put('new');
    expect(started).toEqual(['one', 'new']);
    expect(store.item(old)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit' } });
    held = false;
    limits.event(withPullRequest('session-new'));
    await settle();
    expect(started).toEqual(['one', 'new', 'old']);
  });

  it('lets an item from before a save go on while only the flow as saved now is held for usage', async () => {
    setUp({ atATime: 1 });
    await put('one');
    await put('old');
    store.save(flow.id, 1, 'Inbox', graphWith({ atATime: 1 }), { kind: 'user' });
    held = ({ version }) => version === 2;
    const fresh = await put('new');
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'old']);
    expect(store.item(fresh)).toMatchObject({ status: 'waiting' });
  });

  it('lets the oldest waiting item go on first', async () => {
    setUp({ atATime: 1 });
    await put('one');
    await put('two');
    clock.advance(60_000);
    await put('three');
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'two']);
    limits.event(withPullRequest('session-two'));
    await settle();
    expect(started).toEqual(['one', 'two', 'three']);
  });

  it('judges an item waiting since before a save by the limit as it stands now, so a newer item never overtakes it', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const second = await put('two');
    expect(started).toEqual(['one']);
    flow = store.save(flow.id, 1, 'Inbox', graphWith({ atATime: 2 }), { kind: 'user' });
    const third = await put('three');
    expect(started).toEqual(['one', 'two']);
    expect(store.item(second)).toMatchObject({ status: 'routed', version: 1 });
    expect(store.item(third)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit' } });
    // Lowered under the slots held, it lets none through until they free below it.
    flow = store.save(flow.id, 2, 'Inbox', graphWith({ atATime: 1 }), { kind: 'user' });
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'two']);
    limits.event(withPullRequest('session-two'));
    await settle();
    expect(started).toEqual(['one', 'two', 'three']);
  });

  it('counts the items waiting at a limit in the 500 a flow keeps, dropping the oldest and freeing nothing it held', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const parked = await put('item 0');
    for (let n = 1; n < 499; n++) engine.put(flow.id, 'hook', item({ kind: 'bug' }, `item ${n}`));
    await engine.idle();
    expect(store.waitingCount(flow.id)).toBe(499);
    expect(store.item(parked)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit' } });
    store.setPaused(flow.id, true, { kind: 'user' });
    engine.put(flow.id, 'hook', item({ kind: 'bug' }, 'item 499'));
    engine.put(flow.id, 'hook', item({ kind: 'bug' }, 'item 500'));
    expect(store.waitingCount(flow.id)).toBe(500);
    expect(store.item(parked)).toMatchObject({ status: 'dropped', reason: '500 items were already waiting, and this was the oldest', waitingAt: null });
    expect(report()).toMatchObject({ slots: [{ title: 'one' }] });
  });

  it('lets only so many through in any hour, and in any day, each item waiting until its window lets one through', async () => {
    setUp({ perHour: 2, perDay: 3 });
    await put('one');
    clock.advance(10 * 60_000);
    await put('two');
    const third = await put('three');
    expect(started).toEqual(['one', 'two']);
    // An hour after the first, the hour has room again, and the waiting item goes on by itself.
    clock.advance(49 * 60_000);
    await settle();
    expect(started).toEqual(['one', 'two']);
    clock.advance(60_000);
    await settle();
    expect(started).toEqual(['one', 'two', 'three']);
    expect(store.steps(third).find((step) => step.kind === 'limit')).toMatchObject({ reason: 'waited 50 min for a slot' });
    // The day is full now: a fourth waits a day from the first, however many hours go by.
    const fourth = await put('four');
    clock.advance(5 * 60 * 60_000);
    await settle();
    expect(store.item(fourth)!.status).toBe('running');
    clock.advanceTo(new Date('2026-11-30T09:00:00Z'));
    await settle();
    expect(started).toEqual(['one', 'two', 'three', 'four']);
    expect(store.steps(fourth).find((step) => step.kind === 'limit')).toMatchObject({ reason: 'waited 23 h for a slot' });
  });

  it('keeps an item waiting through a restart, from when it began to wait', async () => {
    setUp({ atATime: 1 });
    await put('one');
    const second = await put('two');
    await engine.stop();
    clock.advance(10 * 60_000);
    store = createIntakeStore(db, clock);
    start();
    await engine.idle();
    expect(started).toEqual(['one']);
    expect(store.item(second)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'limit', since: '2026-11-29T09:00:00.000Z' } });
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one', 'two']);
    expect(store.steps(second).find((step) => step.kind === 'limit')).toMatchObject({ reason: 'waited 10 min for a slot' });
  });

  it('frees a slot once, however many of its events come', async () => {
    setUp({ atATime: 1 });
    await put('one');
    await put('two');
    await put('three');
    limits.event(withPullRequest('session-one'));
    limits.event(withPullRequest('session-one'));
    limits.event({ type: 'agent.removed', sessionId: 'session-one', boardId: 'b' });
    limits.turnEnded('session-one');
    await settle();
    expect(started).toEqual(['one', 'two']);
    expect(report()).toMatchObject({ slots: [{ title: 'two' }], waiting: [{ title: 'three' }] });
  });

  it('frees the slot of an item that starts nothing at once, and does not count it in the hour', async () => {
    setUp({ atATime: 1, perHour: 2 });
    await put('hold me');
    await put('one');
    expect(started).toEqual(['one']);
    expect(report()).toMatchObject({ slots: [{ title: 'one' }], lastHour: 1 });
  });

  it('frees a slot as its event says: the huddle closing, or the turn ending', async () => {
    setUp({ atATime: 1, freesWhen: 'turnEnded' });
    await put('one');
    await put('two');
    limits.event(withPullRequest('session-one'));
    await settle();
    expect(started).toEqual(['one']);
    limits.turnEnded('session-one');
    await settle();
    expect(started).toEqual(['one', 'two']);

    flow = store.create('fb', 'Closing', graphWith({ atATime: 1, freesWhen: 'huddleClosed' }), { kind: 'user' });
    await put('three');
    await put('four');
    limits.turnEnded('session-three');
    limits.event(withPullRequest('session-three'));
    await settle();
    expect(started).toEqual(['one', 'two', 'three']);
    limits.event({ type: 'agent.removed', sessionId: 'session-three', boardId: 'b' });
    await settle();
    expect(started).toEqual(['one', 'two', 'three', 'four']);
  });

  it('frees a slot whatever it waits for once its agent is removed, as nothing else can free it', async () => {
    setUp({ atATime: 1, freesWhen: 'finished' });
    await put('one');
    await put('two');
    limits.event({ type: 'agent.removed', sessionId: 'session-one', boardId: 'b' });
    await settle();
    expect(started).toEqual(['one', 'two']);
  });

  it('holds a queue job’s slot until the job is done, or as its event says, through the agent that takes it', async () => {
    const taken = (id: string, sessionId: string | null) => ({ id, state: sessionId === null ? ('queued' as const) : ('taken' as const), takenBy: sessionId === null ? null : { kind: 'agent' as const, sessionId, name: 'Taker' } });
    setUp({ atATime: 1 }, 'queue');
    await put('one');
    await put('two');
    expect(report()).toMatchObject({ slots: [{ title: 'one', agent: null, job: 'job-one' }] });
    limits.jobChanged(taken('job-one', 'session-taker'));
    limits.event(withPullRequest('session-taker'));
    limits.turnEnded('session-taker');
    // Its taker closing puts the job back, for another to take: the slot stays held.
    limits.event({ type: 'agent.removed', sessionId: 'session-taker', boardId: 'b' });
    await settle();
    expect(started).toEqual(['one']);
    expect(report()).toMatchObject({ slots: [{ title: 'one', agent: null, job: 'job-one' }] });
    limits.jobChanged({ ...taken('job-one', null), state: 'done' });
    await settle();
    expect(started).toEqual(['one', 'two']);

    flow = store.create('fb', 'Turns', graphWith({ atATime: 1, freesWhen: 'turnEnded' }, 'queue'), { kind: 'user' });
    await put('three');
    await put('four');
    limits.jobChanged(taken('job-three', 'session-taker'));
    limits.turnEnded('session-taker');
    await settle();
    expect(started).toEqual(['one', 'two', 'three', 'four']);

    // A job removed frees its slot, whatever the limit waits for.
    flow = store.create('fb', 'Removed', graphWith({ atATime: 1, freesWhen: 'huddleClosed' }, 'queue'), { kind: 'user' });
    await put('five');
    await put('six');
    limits.jobChanged(taken('job-five', null), true);
    await settle();
    expect(started).toEqual(['one', 'two', 'three', 'four', 'five', 'six']);
  });
});
