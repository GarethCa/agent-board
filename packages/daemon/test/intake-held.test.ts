// What OK, Done and Drop do with a held item, from the user's press to where the item ends: the methods, the store and
// the engine together, over fake deciders and outcomes.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeEngine, IntakeDestinationGone, type IntakeOutcomeInput, type IntakeOutcomeResult } from '../src/intake-engine.ts';
import { createIntakeStore, intakeHandlers, type IntakeStore } from '../src/intake-flows.ts';
import { intakeFlowLive } from '../src/intake-live.ts';
import { migrate } from '../src/migrate.ts';
import type { DaemonEvent, IntakeFlow, IntakeGraph, IntakeItem } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

/** Checks each item first, then sorts it: bugs start huddles through a limit of one at a time, the rest wait for the user. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'check', config: {} }],
  nodes: [
    { id: 'check', kind: 'function', name: 'Looks like instructions?', config: {}, next: { yes: 'ok', no: 'sort' } },
    { id: 'sort', kind: 'rule', name: 'What is it?', config: {}, next: { bug: 'one', junk: 'drop', other: 'ok' } },
    { id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1 }, next: 'huddle' },
    { id: 'huddle', kind: 'outcome', name: 'Start a huddle', outcome: 'huddle', config: {} },
    { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};

const STARTED: IntakeOutcomeResult = { status: 'routed', reason: 'started a huddle' };

describe('a held item the user lets go', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let events: DaemonEvent[];
  let flow: IntakeFlow;
  let engine: ReturnType<typeof createIntakeEngine>;
  let handlers: ReturnType<typeof intakeHandlers<undefined>>;
  /** The deciders asked, in order. */
  let asked: string[];
  let huddle: (input: IntakeOutcomeInput) => IntakeOutcomeResult;
  let usageHolds: boolean;

  const call = async <M extends keyof typeof handlers>(method: M, params: unknown) =>
    (await (handlers[method] as (params: unknown, context: undefined) => unknown)(params, undefined)) as ReturnType<(typeof handlers)[M]>;
  const start = () => {
    const answering = {
      decide: (node: { id: string }, { fields }: IntakeItem) => {
        asked.push(node.id);
        if (fields[node.id] === 'fail') throw new Error('it is down');
        return { answer: String(fields[node.id]), reason: `${node.id} is ${String(fields[node.id])}` };
      },
    };
    engine = createIntakeEngine({
      store,
      clock,
      deciders: { rule: answering, function: answering },
      outcomes: { huddle: (input) => huddle(input) },
      broadcast: (event) => events.push(event),
      heldForUsage: () => usageHolds,
    });
    handlers = intakeHandlers<undefined>({ store, runner: engine, broadcast: (event) => events.push(event) });
    engine.start();
  };
  const put = async (fields: Record<string, unknown>, title = 'Login fails') => {
    const { id } = engine.put(flow.id, 'hook', { title, body: 'It says 500.', from: 'sam@example.com', link: null, fields });
    await engine.idle();
    return store.item(id)!;
  };
  /** The item as the board shows it live: the way its OK would send it, and what its press names. */
  const shown = (itemId: string) => intakeFlowLive(store, store.flow(flow.id)!, clock.now()).items.find((item) => item.itemId === itemId)!;
  const pressOf = (itemId: string) => {
    const { since, way } = shown(itemId);
    return { itemId, heldAt: since, version: way?.version };
  };
  const press = async (method: 'intake.ok' | 'intake.done', itemId: string) => {
    await call(method, pressOf(itemId));
    await engine.idle();
    return store.item(itemId)!;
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
    asked = [];
    huddle = () => STARTED;
    usageHolds = false;
    flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    start();
  });

  afterEach(async () => {
    await engine.stop();
    db.close();
  });

  it('sends one a check held on along the only other way, and never asks the check again', async () => {
    const item = await put({ check: 'yes', sort: 'bug' });
    expect(item).toMatchObject({ status: 'held', outcome: 'hold', reason: 'check is yes' });
    expect(shown(item.id).way).toEqual({ does: 'on', from: 'check', answer: 'no', to: 'sort', version: 1 });
    expect(await press('intake.ok', item.id)).toMatchObject({ status: 'routed', outcome: 'huddle' });
    expect(asked).toEqual(['check', 'sort']);
    expect(trail(item.id).slice(1)).toEqual([
      ['function', 'check', 'yes', 'check is yes'],
      ['outcome', 'ok', 'hold', 'check is yes'],
      ['user', 'check', 'no', 'you let it through, on to What is it?'],
      ['rule', 'sort', 'bug', 'sort is bug'],
      ['limit', 'one', null, 'a slot was free'],
      ['outcome', 'huddle', 'huddle', 'started a huddle'],
    ]);
    // The line it took counts, as for any item that takes it.
    expect(intakeFlowLive(store, flow, clock.now()).lines.find((line) => line.from === 'check' && line.answer === 'no')).toMatchObject({ lastHour: 1 });
  });

  it('holds one it let through again at what comes after, as any item is', async () => {
    const first = await put({ check: 'no', sort: 'bug' }, 'First');
    expect(first.status).toBe('routed');
    const full = structuredClone(GRAPH);
    (full.nodes[2] as { config: Record<string, unknown> }).config = { perHour: 1 };
    flow = store.save(flow.id, 1, 'Inbox', full, { kind: 'user' });
    const item = await put({ check: 'yes', sort: 'bug' });
    expect(await press('intake.ok', item.id)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'one' } });
    clock.advance(60 * 60_000);
    await engine.idle();
    expect(store.item(item.id)!.status).toBe('routed');
  });

  it('starts nothing for one it let through while the usage hold is on', async () => {
    const item = await put({ check: 'yes', sort: 'bug' });
    usageHolds = true;
    expect((await press('intake.ok', item.id)).status).toBe('running');
    expect(asked).toEqual(['check']);
    usageHolds = false;
    engine.wake(flow.id);
    await engine.idle();
    expect(store.item(item.id)!.status).toBe('routed');
  });

  it('goes the way the user let it after the daemon starts again', async () => {
    const item = await put({ check: 'yes', sort: 'bug' });
    usageHolds = true;
    await press('intake.ok', item.id);
    await engine.stop();
    usageHolds = false;
    start();
    await engine.idle();
    expect(store.item(item.id)!.status).toBe('routed');
    expect(asked).toEqual(['check', 'sort']);
  });

  it('runs one whose step failed again from that step, and holds it with the new reason when it fails again', async () => {
    let why = 'the disk is full';
    huddle = () => {
      throw new Error(why);
    };
    const item = await put({ check: 'no', sort: 'bug' });
    expect(item).toMatchObject({ status: 'held', reason: 'it could not be routed: the disk is full' });
    expect(shown(item.id).way).toEqual({ does: 'again', from: 'sort', version: 1 });
    why = 'the repo is gone';
    clock.advance(1000);
    expect(await press('intake.ok', item.id)).toMatchObject({ status: 'held', reason: 'it could not be routed: the repo is gone' });
    huddle = () => STARTED;
    expect((await press('intake.ok', item.id)).status).toBe('routed');
    expect(asked.filter((step) => step === 'check')).toHaveLength(1);
    expect(trail(item.id)).toContainEqual(['user', 'sort', null, 'you let it go on again from What is it?']);
  });

  it('goes on along the way the user let it when a later step fails', async () => {
    const item = await put({ check: 'yes', sort: 'fail' });
    expect(await press('intake.ok', item.id)).toMatchObject({ status: 'held', reason: 'What is it? could not decide: it is down' });
    expect(shown(item.id).way).toEqual({ does: 'again', from: 'check', version: 1 });
    clock.advance(1000);
    await press('intake.ok', item.id);
    expect(asked).toEqual(['check', 'sort', 'sort']);
  });

  it('lets one past the cap that held its huddle, and no other item', async () => {
    const past: unknown[] = [];
    huddle = ({ letPast }) => {
      past.push(letPast);
      return letPast.includes('cap') ? STARTED : { status: 'held', reason: '3 huddles an hour', heldBack: 'cap' };
    };
    const [item, other] = [await put({ check: 'no', sort: 'bug' }), await put({ check: 'no', sort: 'bug' }, 'Other')];
    expect(shown(item.id).way).toMatchObject({ does: 'again' });
    expect((await press('intake.ok', item.id)).status).toBe('routed');
    expect(store.item(other.id)!.status).toBe('held');
    expect(past).toEqual([[], [], ['cap']]);
  });

  it('starts one the usage hold held while it is on, but not one the cap held', async () => {
    let by: 'cap' | 'usage' = 'usage';
    huddle = ({ letPast }) => (letPast.includes(by) ? STARTED : { status: 'held', reason: `held by ${by}`, heldBack: by });
    const byUsage = await put({ check: 'no', sort: 'bug' });
    usageHolds = true;
    expect((await press('intake.ok', byUsage.id)).status).toBe('routed');

    usageHolds = false;
    by = 'cap';
    const byCap = await put({ check: 'no', sort: 'bug' });
    expect(byCap.reason).toBe('held by cap');
    usageHolds = true;
    expect((await press('intake.ok', byCap.id)).status).toBe('running');
    usageHolds = false;
    engine.wake(flow.id);
    await engine.idle();
    expect(store.item(byCap.id)!.status).toBe('routed');
  });

  it('lets one past no hold at another huddle step than the one that held it', async () => {
    const past: unknown[] = [];
    huddle = ({ node, letPast }) => {
      past.push([node!.id, letPast]);
      return { status: 'held', reason: 'the usage hold is on', heldBack: 'usage' };
    };
    const item = await put({ check: 'no', sort: 'bug' });
    const moved = structuredClone(GRAPH);
    moved.nodes.push({ id: 'second', kind: 'outcome', name: 'Start another', outcome: 'huddle', config: {} });
    (moved.nodes[2] as { next: string }).next = 'second';
    flow = store.save(flow.id, 1, 'Inbox', moved, { kind: 'user' });
    clock.advance(1000);
    expect((await press('intake.ok', item.id)).status).toBe('held');
    expect(past).toEqual([['huddle', []], ['second', []]]);
  });

  it('lets one whose huddle failed past no cap', async () => {
    const past: unknown[] = [];
    huddle = ({ letPast }) => {
      past.push(letPast);
      throw new Error('the disk is full');
    };
    const item = await put({ check: 'no', sort: 'bug' });
    clock.advance(1000);
    await press('intake.ok', item.id);
    expect(past).toEqual([[], []]);
  });

  it('is only marked done with no way on, or more than one', async () => {
    const two = structuredClone(GRAPH);
    // Its other lines lead to a huddle, past a limit, and to a second one.
    (two.nodes[1] as { next: Record<string, string> }).next = { bug: 'one', idea: 'huddle', junk: 'drop', other: 'ok' };
    // The check's other line leads to a drop.
    (two.nodes[0] as { next: Record<string, string> }).next = { yes: 'ok', no: 'sort', maybe: 'sort' };
    flow = store.save(flow.id, 1, 'Inbox', two, { kind: 'user' });
    const many = await put({ check: 'no', sort: 'other' });
    expect(shown(many.id).way).toEqual({ does: 'done', version: 2 });
    await expect(call('intake.ok', pressOf(many.id))).rejects.toThrow('has no one way on in Inbox: mark it done, or drop it');
    expect(await press('intake.done', many.id)).toMatchObject({ status: 'routed', outcome: 'hold', reason: 'you marked it done' });
    expect(trail(many.id).at(-1)).toEqual(['outcome', '', 'hold', 'you marked it done']);
    expect(shown((await put({ check: 'yes' })).id).way).toEqual({ does: 'done', version: 2 });

    const none = structuredClone(GRAPH);
    none.nodes = none.nodes.filter(({ id }) => id !== 'sort' && id !== 'one' && id !== 'huddle');
    (none.nodes[0] as { next: Record<string, string> }).next = { yes: 'ok', no: 'drop' };
    flow = store.save(flow.id, 2, 'Inbox', none, { kind: 'user' });
    expect(shown((await put({ check: 'yes' })).id).way).toEqual({ does: 'done', version: 3 });
  });

  it('marks none done that has a way on', async () => {
    const item = await put({ check: 'yes', sort: 'bug' });
    await expect(call('intake.done', pressOf(item.id))).rejects.toThrow('has a way on: give it your approval, or drop it');
    expect(store.item(item.id)!.status).toBe('held');
  });

  it('refuses a second press, one on an item held again since, and one on a flow saved since', async () => {
    const item = await put({ check: 'yes', sort: 'fail' });
    const press1 = pressOf(item.id);
    clock.advance(1000);
    await call('intake.ok', press1);
    await expect(call('intake.ok', press1)).rejects.toThrow('is not waiting for your approval: it has gone on already');
    await engine.idle();
    expect(store.item(item.id)!.status).toBe('held');
    await expect(call('intake.ok', press1)).rejects.toThrow('was held again since');
    await expect(call('intake.done', press1)).rejects.toThrow('was held again since');

    const press2 = pressOf(item.id);
    flow = store.save(flow.id, 1, 'Inbox', { ...GRAPH, sources: [{ ...GRAPH.sources[0]!, name: 'Hook' }] }, { kind: 'user' });
    await expect(call('intake.ok', press2)).rejects.toThrow('Inbox was changed since');
    expect(store.item(item.id)!.status).toBe('held');
    expect(asked).toEqual(['check', 'sort']);
  });

  it('refuses an OK on a paused flow, where it is still dropped', async () => {
    const item = await put({ check: 'yes', sort: 'bug' });
    store.setPaused(flow.id, true, { kind: 'user' });
    await expect(call('intake.ok', pressOf(item.id))).rejects.toThrow('Inbox is paused: resume it to let an item go on');
    expect(await call('intake.drop', { itemId: item.id })).toMatchObject({ status: 'dropped', outcome: 'drop', reason: 'you dropped it' });
    await expect(call('intake.drop', { itemId: item.id })).rejects.toThrow('is not held');
  });

  it('gives one whose destination is gone no way on, only a drop', async () => {
    huddle = () => {
      throw new IntakeDestinationGone('its zone is gone');
    };
    const item = await put({ check: 'no', sort: 'bug' });
    expect(item).toMatchObject({ status: 'stuck', reason: 'its zone is gone' });
    expect(shown(item.id)).toMatchObject({ place: 'waiting', nodeId: 'sort', goneAt: 'huddle', why: 'its zone is gone' });
    expect(shown(item.id).way).toBeUndefined();
    for (const method of ['intake.ok', 'intake.done'] as const) {
      await expect(call(method, { itemId: item.id, heldAt: shown(item.id).since, version: 1 })).rejects.toThrow('is not waiting for your approval');
    }
    expect(await call('intake.drop', { itemId: item.id })).toMatchObject({ status: 'dropped', reason: 'you dropped it' });
    expect(intakeFlowLive(store, flow, clock.now())).toMatchObject({ items: [], stuck: [] });
    // Its slot at the limit is free again.
    huddle = () => STARTED;
    expect((await put({ check: 'no', sort: 'bug' }, 'Next')).status).toBe('routed');
  });
});
