import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeEngine, walkIntake, type IntakeDeciders, type IntakeEngineOptions, type IntakeOutcomes } from '../src/intake-engine.ts';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { migrate } from '../src/migrate.ts';
import type { DaemonEvent, IntakeFlow, IntakeGraph } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';

/** Sorts an item by its kind, then asks whether it is urgent: urgent bugs start huddles, the rest wait, junk drops. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
  nodes: [
    { id: 'kind', kind: 'rule', name: 'What is it?', config: {}, next: { bug: 'urgent', junk: 'drop' } },
    { id: 'urgent', kind: 'function', name: 'Urgent?', config: {}, next: { yes: 'huddle', no: 'hold' } },
    { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
    { id: 'hold', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} },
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
    const flow = { id: 'intake:dry', zoneId: 'z', name: 'Inbox', version: 1, paused: false, graph: GRAPH, createdAt: '', updatedAt: '', savedBy: { kind: 'user' as const }, savedAt: '', draft: null };
    const steps: [string, string | null, string | null][] = [];
    const end = await walkIntake({
      flow,
      item: { ...item({ kind: 'bug', urgent: 'yes' }), id: 'intake-item:dry', flowId: flow.id, sourceId: 'hook', status: 'running', version: 1, outcome: null, reason: null, receivedAt: '', endedAt: null },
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
    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('z', '/repo', 'repo', '#fff', 0, 0, 1, 1, (SELECT id FROM boards))");
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    events = [];
    flow = store.create('z', 'Inbox', GRAPH, { kind: 'user' });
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
    const other = store.create('z', 'Other', GRAPH, { kind: 'user' });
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
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'the daemon stopped while it was being routed' });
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

  it('says nothing when a flow goes with its zone in the middle of a step', async () => {
    const gate = deferred<{ answer: string; reason: string }>();
    const logged: string[] = [];
    start({ deciders: { rule: { decide: () => gate.promise } }, log: (line) => logged.push(line) });
    engine.put(flow.id, 'hook', item({}));
    await flush();
    db.exec("DELETE FROM zones WHERE id = 'z'");
    gate.resolve({ answer: 'junk', reason: 'junk' });
    await engine.idle();
    expect(logged).toEqual([]);
  });

  it('lets go of a step when its flow goes with its zone', async () => {
    let signal: AbortSignal | undefined;
    const logged: string[] = [];
    start({ deciders: { rule: { decide: (_, __, context) => ((signal = context.signal), new Promise(() => {})) } }, log: (line) => logged.push(line) });
    engine.put(flow.id, 'hook', item({}));
    await flush();
    db.exec("DELETE FROM zones WHERE id = 'z'");
    engine.onEvent({ type: 'zone.removed', id: 'z', boardId: 'brd_test' });
    await engine.idle();
    expect(signal!.aborted).toBe(true);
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
    expect(store.item(put.id)).toMatchObject({ status: 'held', outcome: 'huddle', reason: 'it may have been routed, as it took longer than 5 s: check before you let it go on' });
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
    expect(store.item(put.id)).toMatchObject({ status: 'held', reason: 'the daemon stopped while it was being routed' });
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
