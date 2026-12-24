import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeStore, trailReason, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakeLive, intakeFlowLive, type FailingSource } from '../src/intake-live.ts';
import { migrate } from '../src/migrate.ts';
import type { DaemonEvent, IntakeFlow, IntakeGraph, IntakeLimitNode, IntakeTrailStep } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

/** Every item waits for the one slot of All agents, then Claude sorts it: bugs start a huddle, the rest wait for the user. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'gate', config: {} }],
  nodes: [
    { id: 'gate', kind: 'limit', name: 'All agents', config: { atATime: 1, freesWhen: 'finished' }, next: 'sort' },
    { id: 'sort', kind: 'quickAgent', name: 'Bug?', config: {}, next: { bug: 'huddle', other: 'hold' } },
    { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
    { id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
  ],
};
const MINUTE = 60_000;

describe('a flow live', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let flow: IntakeFlow;
  let failing: FailingSource[];
  const gate = GRAPH.nodes[0] as IntakeLimitNode;

  const step = (nodeId: string, kind: IntakeTrailStep['kind'], answer: string | null, reason = 'because'): Omit<IntakeTrailStep, 'seq' | 'at'> & { at: number } => ({
    nodeId,
    name: [...GRAPH.sources, ...GRAPH.nodes].find((node) => node.id === nodeId)!.name,
    kind,
    answer,
    reason,
    at: clock.now(),
    ms: 0,
    cost: null,
  });
  /** An item that came in from the webhook and went to the limit. */
  const comeIn = (title: string) => {
    const item = store.addItem(flow.id, 'hook', { title, body: '', from: 'sam@example.com', link: null, fields: {} }, step('hook', 'source', null));
    store.startItem(item.id, flow.version, 'gate');
    return item.id;
  };
  /** An item through the limit, answered by the quick agent. */
  const sorted = (title: string, answer: string) => {
    const id = comeIn(title);
    store.passLimit(id, flow.id, gate, step('gate', 'limit', null));
    store.recordStep(id, step('sort', 'quickAgent', answer), answer === 'bug' ? 'huddle' : 'hold');
    return id;
  };
  const live = () => intakeFlowLive(store, store.mustFlow(flow.id), clock.now(), () => failing);
  const count = (from: string, answer: string | null) => live().lines.find((line) => line.from === from && line.answer === answer)?.lastHour;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    failing = [];
  });

  afterEach(() => db.close());

  it('counts the items that took each line in the last hour, each rolling out an hour after it took it', () => {
    sorted('Login fails', 'bug');
    clock.advance(30 * MINUTE);
    sorted('Typo', 'other');
    expect(live().lines).toEqual([
      { from: 'hook', answer: null, to: 'gate', lastHour: 2 },
      { from: 'gate', answer: null, to: 'sort', lastHour: 2 },
      { from: 'sort', answer: 'bug', to: 'huddle', lastHour: 1 },
      { from: 'sort', answer: 'other', to: 'hold', lastHour: 1 },
    ]);
    clock.advance(30 * MINUTE + 1);
    expect(count('sort', 'bug')).toBe(0);
    expect(count('sort', 'other')).toBe(1);
    expect(count('hook', null)).toBe(1);
  });

  it('counts an item that took a line twice, as one stuck is asked again once its flow is saved, once', () => {
    const id = sorted('Login fails', 'bug');
    clock.advance(MINUTE);
    store.recordStep(id, step('sort', 'quickAgent', 'bug'), 'huddle');
    expect(count('sort', 'bug')).toBe(1);
  });

  it('says where every item is: running at its step, waiting with why, and held with why', () => {
    const running = sorted('Login fails', 'bug');
    const atLimit = comeIn('Crash');
    store.waitAtLimit(atLimit);
    const turn = store.addItem(flow.id, 'hook', { title: 'Later', body: '', from: 'x', link: null, fields: {} }).id;
    const held = sorted('Typo', 'other');
    store.endWithStep(held, step('hold', 'outcome', 'hold'), 'held', 'hold', 'not a bug');
    expect(live().items).toEqual([
      { itemId: running, title: 'Login fails', place: 'running', nodeId: 'huddle', why: null, since: null },
      { itemId: atLimit, title: 'Crash', place: 'waiting', nodeId: 'gate', why: 'waiting for a slot at All agents', since: '2026-11-29T09:00:00.000Z' },
      { itemId: turn, title: 'Later', place: 'waiting', nodeId: null, why: 'waiting its turn', since: '2026-11-29T09:00:00.000Z' },
      { itemId: held, title: 'Typo', place: 'held', nodeId: null, why: 'not a bug', since: '2026-11-29T09:00:00.000Z', way: { does: 'on', from: 'sort', answer: 'bug', to: 'huddle', version: 1 } },
    ]);
    expect(live().heldCount).toBe(1);
  });

  it('shows a full limit stuck once items have waited at it longer than its stuck time, 30 minutes unless it says', () => {
    sorted('Login fails', 'bug');
    const waits = comeIn('Crash');
    store.waitAtLimit(waits);
    clock.advance(29 * MINUTE);
    expect(live().stuck).toEqual([]);
    clock.advance(MINUTE);
    expect(live().stuck).toEqual([
      { nodeId: 'gate', kind: 'limitFull', why: 'full for over 30 min, 1 waiting: all 1 at a time are taken', since: '2026-11-29T09:00:00.000Z' },
    ]);
    store.save(flow.id, flow.version, flow.name, { ...GRAPH, nodes: [{ ...gate, config: { ...gate.config, stuckMinutes: 45 } }, ...GRAPH.nodes.slice(1)] }, { kind: 'user' });
    expect(live().stuck).toEqual([]);
  });

  it('shows no limit of a paused flow stuck, and says its items wait for the flow, not a slot', () => {
    sorted('Login fails', 'bug');
    const waits = comeIn('Crash');
    store.waitAtLimit(waits);
    store.setPaused(flow.id, true, { kind: 'user' });
    clock.advance(45 * MINUTE);
    expect(live().stuck).toEqual([]);
    expect(live().items.find((item) => item.itemId === waits)).toMatchObject({ place: 'waiting', nodeId: 'gate', why: 'the flow is paused' });
  });

  it('shows the step whose destination is gone stuck, with why, since its longest stuck item', () => {
    const first = sorted('Login fails', 'bug');
    store.stickWithStep(first, step('huddle', 'outcome', 'huddle'), 'sort', 'huddle', 'its zone Bugs is gone');
    clock.advance(5 * MINUTE);
    const second = sorted('Crash', 'bug');
    store.stickWithStep(second, step('huddle', 'outcome', 'huddle'), 'sort', 'huddle', 'its zone Bugs is gone');
    expect(live().stuck).toEqual([{ nodeId: 'huddle', kind: 'destinationGone', why: 'its zone Bugs is gone', since: '2026-11-29T09:00:00.000Z' }]);
    expect(live().items.find((item) => item.itemId === first)).toMatchObject({ place: 'waiting', nodeId: 'sort', why: 'its zone Bugs is gone' });
  });

  it('shows a source whose reads keep failing stuck, saying how', () => {
    failing = [
      { sourceId: 'hook', error: 'GitHub answered 401', failures: 3, since: Date.parse('2026-11-29T08:57:00Z') },
      { sourceId: 'taken-out', error: 'gone', failures: 5, since: 0 },
    ];
    expect(live().stuck).toEqual([
      { nodeId: 'hook', kind: 'sourceFailing', why: 'Webhook failed 3 times in a row: GitHub answered 401', since: '2026-11-29T08:57:00.000Z' },
    ]);
    failing = [{ sourceId: 'hook', error: 'there is no Linear API key in the keychain', failures: 0, since: Date.parse('2026-11-29T08:59:00Z') }];
    expect(live().stuck).toEqual([
      { nodeId: 'hook', kind: 'sourceFailing', why: 'Webhook cannot read: there is no Linear API key in the keychain', since: '2026-11-29T08:59:00.000Z' },
    ]);
  });

  it('shows a quick agent step stuck once it ran out of time on 3 items in a row, and not once one goes through', () => {
    const timeOut = (title: string) => {
      const id = comeIn(title);
      store.passLimit(id, flow.id, gate, step('gate', 'limit', null));
      store.recordStep(id, step('sort', 'quickAgent', null, 'Bug? could not decide: it took longer than 60 s'), null);
      clock.advance(MINUTE);
    };
    timeOut('one');
    timeOut('two');
    expect(live().stuck).toEqual([]);
    timeOut('three');
    expect(live().stuck).toEqual([
      { nodeId: 'sort', kind: 'timingOut', why: 'its last 3 items each ran out of time: Bug? could not decide: it took longer than 60 s', since: '2026-11-29T09:00:00.000Z' },
    ]);
    sorted('four', 'bug');
    expect(live().stuck).toEqual([]);
  });

  it('shows a step stuck timing out whose spaced-out name the engine folded in its reason', () => {
    const name = 'Sort   it\tout';
    const reason = trailReason(`${name} could not decide: it took longer than 60 s`);
    for (const title of ['one', 'two', 'three']) {
      const id = comeIn(title);
      store.passLimit(id, flow.id, gate, step('gate', 'limit', null));
      store.recordStep(id, { ...step('sort', 'quickAgent', null, reason), name }, null);
    }
    expect(live().stuck).toMatchObject([{ nodeId: 'sort', kind: 'timingOut' }]);
  });

  it('takes no answer of a decider’s own that only reads like running out of time for a timeout', () => {
    for (const title of ['one', 'two', 'three']) {
      const id = comeIn(title);
      store.passLimit(id, flow.id, gate, step('gate', 'limit', null));
      store.recordStep(id, step('sort', 'quickAgent', null, 'Unsure: it took longer than 60 s to read the log'), null);
    }
    expect(live().stuck).toEqual([]);
  });
});

describe('intake.live', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let events: DaemonEvent[];
  let live: ReturnType<typeof createIntakeLive>;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    events = [];
    live = createIntakeLive({ store, clock, broadcast: (event) => events.push(event) });
    live.start();
  });

  afterEach(() => {
    live.stop();
    db.close();
  });

  const comeIn = (flowId: string, title: string) => {
    const item = store.addItem(flowId, 'hook', { title, body: '', from: 'sam@example.com', link: null, fields: {} });
    live.event({ type: 'intake.item', item });
    return item.id;
  };

  it('gives each flow of the board, then tells only what changes of a flow read, a moment after it changes', async () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    const first = comeIn(flow.id, 'Login fails');
    const read = await live.handlers['intake.live']({ boardId: 'fb' }, undefined);
    expect(read.flows.map((each) => [each.flowId, each.items.map((item) => item.itemId)])).toEqual([[flow.id, [first]]]);
    expect(events).toEqual([]);

    clock.advance(MINUTE);
    const second = comeIn(flow.id, 'Crash');
    expect(events).toEqual([]);
    clock.advance(250);
    expect(events).toEqual([
      {
        type: 'intake.updated',
        flowId: flow.id,
        live: { items: [{ itemId: second, title: 'Crash', place: 'waiting', nodeId: null, why: 'waiting its turn', since: '2026-11-29T09:01:00.000Z' }] },
      },
    ]);

    events.length = 0;
    store.endItem(first, 'dropped', 'drop', 'junk');
    live.moved(flow.id);
    clock.advance(250);
    expect(events).toEqual([{ type: 'intake.updated', flowId: flow.id, live: { itemsGone: [first] } }]);
  });

  it('reads every flow read live again each minute, so a count rolling out of the hour is told', async () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    store.addItem(flow.id, 'hook', { title: 'Login fails', body: '', from: 'x', link: null, fields: {} }, {
      nodeId: 'hook',
      name: 'Webhook',
      kind: 'source',
      answer: null,
      reason: 'came in',
      at: clock.now(),
      ms: 0,
      cost: null,
    });
    await live.handlers['intake.live']({ boardId: 'fb' }, undefined);
    clock.advance(60 * MINUTE);
    expect(events).toEqual([]);
    clock.advance(MINUTE);
    expect(events).toEqual([{ type: 'intake.updated', flowId: flow.id, live: { lines: [{ from: 'hook', answer: null, to: 'gate', lastHour: 0 }] } }]);
  });

  it('tells nothing once stopped, though an item steps as the flows stop', async () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    await live.handlers['intake.live']({ boardId: 'fb' }, undefined);
    live.stop();
    comeIn(flow.id, 'Login fails');
    live.moved(flow.id);
    clock.advance(2 * MINUTE);
    expect(events).toEqual([]);
    expect(clock.pending()).toBe(0);
  });

  it('reports a flow it cannot read, and goes on reading every minute', async () => {
    const logged: string[] = [];
    let broken = true;
    live.stop();
    live = createIntakeLive({
      store,
      clock,
      broadcast: (event) => events.push(event),
      failingSources: () => {
        if (broken) throw new Error('the database is busy');
        return [];
      },
      log: (message) => logged.push(message),
    });
    live.start();
    broken = false;
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    await live.handlers['intake.live']({ boardId: 'fb' }, undefined);
    broken = true;
    clock.advance(MINUTE);
    expect(logged).toEqual([`intake: could not read flow ${flow.id} live: the database is busy`]);
    broken = false;
    comeIn(flow.id, 'Login fails');
    clock.advance(MINUTE);
    expect(events).toHaveLength(1);
  });

  it('lets a board go once every connection that read it has closed', async () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    const app = new AbortController();
    const phone = new AbortController();
    await live.handlers['intake.live']({ boardId: 'fb' }, { closed: app.signal });
    await live.handlers['intake.live']({ boardId: 'fb' }, { closed: phone.signal });
    app.abort();
    comeIn(flow.id, 'Login fails');
    clock.advance(250);
    expect(events).toHaveLength(1);
    phone.abort();
    comeIn(flow.id, 'Crash');
    clock.advance(2 * MINUTE);
    expect(events).toHaveLength(1);
  });

  it('tells nothing of a flow no client has read live', () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    comeIn(flow.id, 'Login fails');
    clock.advance(2 * MINUTE);
    expect(events).toEqual([]);
  });
});
