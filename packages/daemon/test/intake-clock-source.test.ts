import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { createIntakeClockSources } from '../src/intake-clock-source.ts';
import { createIntakeEngine } from '../src/intake-engine.ts';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakePolls } from '../src/intake-poll.ts';
import { migrate } from '../src/migrate.ts';
import { MAX_INTAKE_WAITING, type IntakeGraph, type IntakeItemInput, type IntakeSource } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';
import { pinTimeZone } from './pin-time-zone.ts';

pinTimeZone('America/New_York');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEKDAYS = { cron: '0 9 * * 1-5', tz: 'Europe/London', title: 'Triage the inbox' };

const source = (config: Record<string, unknown>): IntakeSource => ({ id: 'clk', kind: 'clock', name: 'Weekdays 09:00', next: 'drop', config });
const graphOf = (...sources: IntakeSource[]): IntakeGraph => ({
  sources,
  nodes: [{ id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }],
});

let db: DatabaseSync;
let clock: FakeClock;
let store: IntakeStore;
/** Runs as the daemon puts an item, before it is kept. */
let onPut: () => void;
let put: { flowId: string; at: string; input: IntakeItemInput }[];

const startAt = (iso: string) => {
  clock = createFakeClock(new Date(iso));
  store = createIntakeStore(db, clock);
};
const make = (config: Record<string, unknown>) => store.create('fb', 'Mornings', graphOf(source(config)), { kind: 'user' });
const firedAt = () => put.map((each) => each.at);
const logged = (flowId: string) =>
  (db.prepare("SELECT detail FROM intake_log WHERE flow_id = ? AND kind = 'source' ORDER BY rowid").all(flowId) as { detail: string }[]).map((each) => each.detail);

/** The clock sources as one run of the daemon has them, started. */
function run() {
  const sources = createIntakeClockSources({
    db,
    store,
    clock,
    put: (flowId, _sourceId, input) => {
      onPut();
      put.push({ flowId, at: new Date(clock.now()).toISOString().slice(0, 16), input });
      return {} as never;
    },
  });
  sources.start();
  return sources;
}

/** The daemon's row for the source: when it fires next, and what is wrong with it. */
const row = () => db.prepare('SELECT next_at, error FROM intake_poll_cursors').get() as { next_at: number; error: string | null } | undefined;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  insertFlowBoard(db);
  put = [];
  onPut = () => {};
  // A Wednesday.
  startAt('2026-12-02T08:00:00Z');
});

describe('a clock source', () => {
  it('makes one item each time it fires, titled as the user set', () => {
    const flow = make(WEEKDAYS);
    run();
    expect(put).toEqual([]);
    clock.advanceTo(new Date('2026-12-07T12:00:00Z'));
    expect(firedAt()).toEqual(['2026-12-02T09:00', '2026-12-03T09:00', '2026-12-04T09:00', '2026-12-07T09:00']);
    expect(put[0]).toEqual({
      flowId: flow.id,
      at: '2026-12-02T09:00',
      input: {
        title: 'Triage the inbox',
        body: '',
        from: 'Weekdays 09:00',
        link: null,
        fields: { cron: '0 9 * * 1-5', tz: 'Europe/London', dueAt: '2026-12-02T09:00:00.000Z', firedAt: '2026-12-02T09:00:00.000Z' },
      },
    });
    expect(logged(flow.id)).toEqual([]);
  });

  it("titles its items with its own name, and keeps the machine's time zone, when its config has neither", () => {
    make({ cron: '0 9 * * *' });
    run();
    clock.advance(DAY);
    expect(firedAt()).toEqual(['2026-12-02T14:00']);
    expect(put[0]!.input).toMatchObject({ title: 'Weekdays 09:00', fields: { tz: 'America/New_York' } });
  });

  it('keeps to 09:00 in London over both changes of the clocks', () => {
    startAt('2026-03-27T12:00:00Z');
    make({ ...WEEKDAYS, cron: '0 9 * * *' });
    const spring = run();
    clock.advanceTo(new Date('2026-03-30T12:00:00Z'));
    expect(firedAt()).toEqual(['2026-03-28T09:00', '2026-03-29T08:00', '2026-03-30T08:00']);
    spring.stop();

    put = [];
    db.exec('DELETE FROM intake_flows');
    startAt('2026-10-24T12:00:00Z');
    make({ ...WEEKDAYS, cron: '30 1 * * *' });
    run();
    clock.advanceTo(new Date('2026-10-26T12:00:00Z'));
    // 01:30 comes twice on the 25th, and fires the first time.
    expect(firedAt()).toEqual(['2026-10-25T00:30', '2026-10-26T01:30']);
  });

  it('fires once at the next start for all the times missed while the app was closed', () => {
    const flow = make(WEEKDAYS);
    run().stop();
    clock.advanceTo(new Date('2026-12-04T15:30:00Z'));
    expect(put).toEqual([]);

    const second = run();
    expect(firedAt()).toEqual(['2026-12-04T15:30']);
    expect(put[0]!.input.fields).toMatchObject({ dueAt: '2026-12-02T09:00:00.000Z', firedAt: '2026-12-04T15:30:00.000Z' });
    expect(logged(flow.id)).toEqual(['Weekdays 09:00 fired late, once: it was due 2026-12-02 09:00 UTC']);

    // Another restart fires nothing more, and the next time is the next weekday's.
    second.stop();
    run();
    clock.advanceTo(new Date('2026-12-07T09:00:00Z'));
    expect(firedAt()).toEqual(['2026-12-04T15:30', '2026-12-07T09:00']);
  });

  it('has moved on to its next time before an item is put, so a stop in between fires nothing twice', () => {
    make(WEEKDAYS);
    const nextAtPut: string[] = [];
    onPut = () => nextAtPut.push(new Date(row()!.next_at).toISOString().slice(0, 16));
    run();
    clock.advanceTo(new Date('2026-12-02T09:00:00Z'));
    expect(nextAtPut).toEqual(['2026-12-03T09:00']);
  });

  it("says in the flow's log that an item could not be put, late or not, and fires at its next time", () => {
    const flow = make(WEEKDAYS);
    run().stop();
    clock.advanceTo(new Date('2026-12-02T10:00:00Z'));
    onPut = () => {
      throw new Error('database is locked');
    };
    run().stop();
    onPut = () => {};
    run();
    expect(put).toEqual([]);
    expect(logged(flow.id)).toEqual(['Weekdays 09:00 made no item for 2026-12-02 09:00 UTC: database is locked']);
    clock.advanceTo(new Date('2026-12-03T09:00:00Z'));
    expect(firedAt()).toEqual(['2026-12-03T09:00']);
  });

  it('fires each of two flows due the same minute', () => {
    const flows = [make(WEEKDAYS), make(WEEKDAYS)];
    run();
    clock.advanceTo(new Date('2026-12-02T09:00:00Z'));
    expect(put.map((each) => each.flowId).sort()).toEqual(flows.map((flow) => flow.id).sort());
    expect(firedAt()).toEqual(['2026-12-02T09:00', '2026-12-02T09:00']);
  });

  it('fires nothing for a flow deleted moments before its time, and still fires for one paused then', () => {
    const [deleted, paused] = [make(WEEKDAYS), make(WEEKDAYS)];
    run();
    clock.advanceTo(new Date('2026-12-02T08:59:58Z'));
    store.remove(deleted.id);
    store.setPaused(paused.id, true, { kind: 'user' });
    clock.advanceTo(new Date('2026-12-02T09:00:00Z'));
    expect(put.map((each) => each.flowId)).toEqual([paused.id]);
  });

  it('has a time planned while any flow has one, paused or not, and not for a clock that cannot fire', () => {
    const broken = make({ cron: 'at nine' });
    const sources = run();
    expect(sources.hasPlanned()).toBe(false);
    const flow = make(WEEKDAYS);
    sources.onEvent({ type: 'intake.updated', flowId: flow.id, flow });
    expect(sources.hasPlanned()).toBe(true);
    store.setPaused(flow.id, true, { kind: 'user' });
    sources.onEvent({ type: 'intake.updated', flowId: flow.id, flow });
    expect(sources.hasPlanned()).toBe(true);
    store.remove(flow.id);
    sources.onEvent({ type: 'intake.updated', flowId: flow.id, flow: null });
    expect(sources.hasPlanned()).toBe(false);
    expect(store.list().map((each) => each.id)).toEqual([broken.id]);
  });

  it('has no time planned for a draft, nor for a flow with a setting left blank until it is filled', () => {
    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('z', '/repo', 'Desktop', '#fff', 0, 0, 1, 1, (SELECT id FROM boards WHERE id <> 'fb'))");
    store.create('fb', 'Drafted', graphOf(source(WEEKDAYS)), { kind: 'user' }, { assumptions: [], drafter: { tileId: 'tile', name: 'Drafter' }, closesDrafter: false });
    const huddle = (config: Record<string, unknown>): IntakeGraph => ({
      sources: [{ ...source(WEEKDAYS), next: 'huddle' }],
      nodes: [{ id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config }],
    });
    const flow = store.create('fb', 'Mornings', huddle({}), { kind: 'user' });
    const sources = run();
    expect(sources.hasPlanned()).toBe(false);
    store.save(flow.id, 1, 'Mornings', huddle({ zoneId: 'z' }), { kind: 'user' });
    sources.onEvent({ type: 'intake.updated', flowId: flow.id, flow });
    expect(sources.hasPlanned()).toBe(true);
  });

  it('fires nothing at a start when no time was missed', () => {
    make(WEEKDAYS);
    run().stop();
    clock.advance(30 * MINUTE);
    run();
    expect(put).toEqual([]);
  });

  it('fires once after the machine slept through its times', () => {
    make(WEEKDAYS);
    run();
    clock.sleep(2 * DAY);
    expect(firedAt()).toEqual(['2026-12-04T08:00']);
  });

  it('plans from now when its schedule changes, and fires nothing for the old one', () => {
    const flow = make(WEEKDAYS);
    run().stop();
    clock.advanceTo(new Date('2026-12-02T10:00:00Z'));
    store.save(flow.id, 1, 'Mornings', graphOf(source({ ...WEEKDAYS, cron: '0 11 * * *' })), { kind: 'user' });
    run();
    expect(put).toEqual([]);
    clock.advanceTo(new Date('2026-12-02T11:00:00Z'));
    expect(firedAt()).toEqual(['2026-12-02T11:00']);
  });

  it('keeps its time when only its title changes', () => {
    const flow = make(WEEKDAYS);
    run().stop();
    clock.advanceTo(new Date('2026-12-02T10:00:00Z'));
    store.save(flow.id, 1, 'Mornings', graphOf(source({ ...WEEKDAYS, title: 'Read the post' })), { kind: 'user' });
    run();
    expect(put.map((each) => each.input.title)).toEqual(['Read the post']);
  });

  it("follows the machine's time zone when it has none of its own", () => {
    make({ cron: '0 9 * * *' });
    run();
    process.env.TZ = 'Europe/London';
    try {
      clock.advanceTo(new Date('2026-12-02T09:00:00Z'));
      expect(firedAt()).toEqual(['2026-12-02T09:00']);
    } finally {
      process.env.TZ = 'America/New_York';
    }
  });

  it('is planned as soon as its flow is saved, for a time seconds away', () => {
    clock.advanceTo(new Date('2026-12-02T08:59:50Z'));
    const sources = run();
    clock.advance(4_000);
    const flow = make(WEEKDAYS);
    sources.onEvent({ type: 'intake.updated', flowId: flow.id, flow });
    clock.advance(6_000);
    expect(firedAt()).toEqual(['2026-12-02T09:00']);
  });

  it('makes nothing for a draft', () => {
    store.create('fb', 'Drafted', graphOf(source(WEEKDAYS)), { kind: 'user' }, { assumptions: [], drafter: { tileId: 'tile', name: 'Drafter' }, closesDrafter: false });
    run();
    clock.advance(DAY);
    expect(put).toEqual([]);
  });

  it.each([
    [{}, 'it has no cron expression to fire by'],
    [{ cron: 'at nine' }, 'a cron expression has five fields'],
    [{ cron: '0 0 30 2 *' }, '0 0 30 2 *'],
    [{ cron: '@daily', tz: 'Europe/Londres' }, '"Europe/Londres" is not a time zone'],
    [{ cron: '@daily', tz: 1 }, 'its tz is not the name of a time zone'],
  ])('says once why %j cannot fire, and fires once it is put right', (config, why) => {
    const flow = make(config);
    run();
    clock.advance(10 * MINUTE);
    expect(row()!.error).toContain(why);
    expect(logged(flow.id)).toEqual([`Weekdays 09:00 cannot fire: ${row()!.error}`]);
    store.save(flow.id, 1, 'Mornings', graphOf(source(WEEKDAYS)), { kind: 'user' });
    clock.advanceTo(new Date('2026-12-02T09:00:00Z'));
    expect(row()!.error).toBeNull();
    expect(firedAt()).toEqual(['2026-12-02T09:00']);
  });

  it('keeps its next time when the polled sources forget those no flow has, until it is gone too', async () => {
    const flow = make(WEEKDAYS);
    run();
    const polls = createIntakePolls({ db, store, clock, credentials: {} as never, put: () => ({}) as never });
    await polls.tick();
    expect(row()).toEqual({ next_at: Date.parse('2026-12-02T09:00:00Z'), error: null });
    store.save(flow.id, 1, 'Mornings', graphOf({ ...source({}), id: 'hook', kind: 'webhook' }), { kind: 'user' });
    await polls.tick();
    expect(row()).toBeUndefined();
  });
});

describe("a paused flow's clock source", () => {
  it('keeps its items waiting, up to the most a flow keeps', async () => {
    const engine = createIntakeEngine({ store, clock, deciders: {} as never, outcomes: {} as never, broadcast: () => {} });
    const flow = store.create('fb', 'Mornings', graphOf(source({ cron: '* * * * *', title: 'Tick' })), { kind: 'user' });
    store.setPaused(flow.id, true, { kind: 'user' });
    createIntakeClockSources({ db, store, clock, put: engine.put }).start();

    clock.advance(3 * MINUTE);
    await engine.idle();
    expect(store.waitingCount(flow.id)).toBe(3);
    clock.advance(MAX_INTAKE_WAITING * MINUTE);
    await engine.idle();
    expect(store.waitingCount(flow.id)).toBe(MAX_INTAKE_WAITING);
  });
});
