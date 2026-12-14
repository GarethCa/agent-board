import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeStore, intakeHandlers, intakeItemInput, parseIntakeGraph, type IntakeRunner, type IntakeStore } from '../src/intake-flows.ts';
import { withInstructionCheck } from '../src/intake-nodes.ts';
import { migrate } from '../src/migrate.ts';
import type { DaemonEvent, IntakeGraph } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';
import { pinTimeZone } from './pin-time-zone.ts';

pinTimeZone('Europe/London');

/** A flow that asks one rule whether an item is spam, and drops it or holds it. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'spam', config: {} }],
  nodes: [
    { id: 'spam', kind: 'rule', name: 'Is it spam?', config: {}, next: { yes: 'drop', no: 'hold' } },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    { id: 'hold', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} },
  ],
};

const clone = (graph: IntakeGraph): IntakeGraph => JSON.parse(JSON.stringify(graph)) as IntakeGraph;
const ITEM = { title: 'Login fails', body: 'It says 500.', from: 'sam@example.com', link: null, fields: {} };

describe('parseIntakeGraph', () => {
  it('keeps a whole graph as it was given', () => {
    expect(parseIntakeGraph(clone(GRAPH))).toEqual(GRAPH);
  });

  it.each<[string, (graph: IntakeGraph & Record<string, unknown>) => void, RegExp]>([
    ['a line to no step', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next.yes = 'nowhere'), /no step of the flow/],
    ['a source to no step', (graph) => (graph.sources[0]!.next = 'nowhere'), /no step of the flow/],
    ['a shared id', (graph) => (graph.nodes[1]!.id = 'spam'), /share the id spam/],
    ['an id with spaces', (graph) => (graph.nodes[1]!.id = 'a b'), /needs an id/],
    ['a decider with no line out', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next = {}), /at least one line out/],
    ['an outcome with a line out', (graph) => ((graph.nodes[1] as unknown as { next: object }).next = { x: 'hold' }), /no lines out/],
    ['an unknown kind', (graph) => ((graph.nodes[0] as { kind: string }).kind = 'oracle'), /kind must be one of/],
    ['an unknown outcome', (graph) => ((graph.nodes[1] as { outcome: string }).outcome = 'email'), /outcome must be one of/],
    ['an unknown source kind', (graph) => ((graph.sources[0] as { kind: string }).kind = 'fax'), /kind must be one of/],
    ['an empty name', (graph) => (graph.nodes[0]!.name = '  '), /needs a name/],
    ['a config too big', (graph) => (graph.nodes[0]!.config = { text: 'x'.repeat(17 * 1024) }), /at most 16 KB/],
    ['an answer named __proto__', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next = JSON.parse('{"__proto__": "drop"}') as Record<string, string>), /__proto__/],
    ['an answer of two lines', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next = { 'a\nb': 'drop' }), /one line each/],
  ])('refuses %s', (_, change, error) => {
    const graph = clone(GRAPH) as IntakeGraph & Record<string, unknown>;
    change(graph);
    expect(() => parseIntakeGraph(graph)).toThrow(error);
  });

  it('folds a name of two lines to one', () => {
    const graph = clone(GRAPH);
    graph.nodes[0]!.name = 'Is it\nspam?';
    expect(parseIntakeGraph(graph).nodes[0]!.name).toBe('Is it spam?');
  });

  it('refuses a loop, naming it', () => {
    const graph = clone(GRAPH);
    graph.nodes.push({ id: 'again', kind: 'rule', name: 'Again?', config: {}, next: { yes: 'spam' } });
    (graph.nodes[0] as { next: Record<string, string> }).next.maybe = 'again';
    expect(() => parseIntakeGraph(graph)).toThrow('the flow loops: spam → again → spam');
  });

  it('refuses more nodes than a flow holds', () => {
    const graph = clone(GRAPH);
    for (let n = 0; n < 98; n++) graph.nodes.push({ id: `end${n}`, kind: 'outcome', name: 'End', outcome: 'drop', config: {} });
    expect(() => parseIntakeGraph(graph)).toThrow('at most 100 steps');
  });
});

describe('intakeItemInput', () => {
  it('cuts the title, sender and link to one line that fits and strips control characters from the body', () => {
    const input = intakeItemInput({ title: `a\nb${'t'.repeat(300)}`, body: 'one\r\ntwo\u0007\tthree', from: 'x\u0000y', link: 'https://e.com/\n', fields: { n: 1 } });
    expect(input.title).toHaveLength(200);
    expect(input.title.startsWith('a b')).toBe(true);
    expect(input.body).toBe('one\ntwo\tthree');
    expect(input.from).toBe('xy');
    expect(input.link).toBe('https://e.com/');
    expect(input.fields).toEqual({ n: 1 });
  });

  it('refuses a body or fields over 64 KB', () => {
    expect(() => intakeItemInput({ ...ITEM, body: 'x'.repeat(65 * 1024) })).toThrow('at most 64 KB');
    expect(() => intakeItemInput({ ...ITEM, fields: { x: 'x'.repeat(65 * 1024) } })).toThrow('at most 64 KB');
  });
});

describe('the intake store and its methods', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;
  let events: DaemonEvent[];
  let woken: string[];
  let forgotten: string[];
  let handlers: ReturnType<typeof intakeHandlers<undefined>>;
  const call = async <M extends keyof typeof handlers>(method: M, params: unknown) =>
    (await (handlers[method] as (params: unknown, context: undefined) => unknown)(params, undefined)) as ReturnType<(typeof handlers)[M]>;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('z', '/repo', 'repo', '#fff', 0, 0, 1, 1, (SELECT id FROM boards))");
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    events = [];
    woken = [];
    forgotten = [];
    const runner: IntakeRunner = { wake: (id) => woken.push(id), forget: (id) => forgotten.push(id) };
    handlers = intakeHandlers<undefined>({ store, runner, broadcast: (event) => events.push(event) });
  });

  afterEach(() => db.close());

  it('saves a flow on a flow board, reads it back, changes it and deletes it, each change logged with who made it', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Support inbox', graph: GRAPH });
    // A new flow checks for instruction-like text first.
    expect(made).toMatchObject({
      boardId: 'fb',
      name: 'Support inbox',
      version: 1,
      paused: false,
      color: null,
      places: {},
      graph: withInstructionCheck(GRAPH),
      savedBy: { kind: 'user' },
    });
    expect(made.id).toMatch(/^intake:/);
    expect(await call('intake.get', { id: made.id })).toEqual(made);
    expect((await call('intake.list', { boardId: 'fb' })).flows).toEqual([made]);
    await expect(call('intake.list', { boardId: 'other' })).rejects.toThrow('there is no board other');
    const plain = (db.prepare("SELECT id FROM boards WHERE kind = 'board'").get() as { id: string }).id;
    await expect(call('intake.list', { boardId: plain })).rejects.toThrow('is a board of zones, which holds no flows');
    expect((await call('intake.list', {})).flows).toEqual([made]);

    clock.advance(1000);
    const graph = clone(GRAPH);
    graph.nodes[2]!.name = 'Ask me';
    const changed = await call('intake.save', { id: made.id, baseVersion: 1, name: 'Support', graph });
    expect(changed).toMatchObject({ version: 2, name: 'Support', updatedAt: '2026-11-29T09:00:01.000Z' });
    expect((await call('intake.get', { id: made.id, version: 1 })).graph).toEqual(withInstructionCheck(GRAPH));
    expect((await call('intake.get', { id: made.id })).graph).toEqual(graph);

    const log = (await call('intake.log', { flowId: made.id })).lines;
    expect(log.map((line) => [line.kind, line.by, line.detail])).toEqual([
      ['saved', { kind: 'user' }, 'you saved version 2'],
      ['created', { kind: 'user' }, 'you made the flow Support inbox'],
    ]);
    expect(events.map((event) => event.type)).toEqual(['intake.updated', 'intake.updated']);

    await call('intake.delete', { id: made.id });
    expect(forgotten).toEqual([made.id]);
    expect(events.at(-1)).toEqual({ type: 'intake.updated', flowId: made.id, flow: null });
    await expect(call('intake.get', { id: made.id })).rejects.toThrow('it was deleted');
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_log').get()).toEqual({ n: 0 });
  });

  it('refuses a change made to a version that is no longer the latest', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    await call('intake.save', { id: made.id, baseVersion: 1, name: 'Inbox', graph: GRAPH });
    await expect(call('intake.save', { id: made.id, baseVersion: 1, name: 'Mine', graph: GRAPH })).rejects.toThrow('read it again');
    await expect(call('intake.save', { id: made.id, name: 'Mine', graph: GRAPH })).rejects.toThrow('baseVersion');
    expect(store.mustFlow(made.id).name).toBe('Inbox');
  });

  it('refuses a flow for no board, a board of zones, past fifty on a flow board, or with a bad graph, saving nothing', async () => {
    await expect(call('intake.save', { boardId: 'gone', name: 'Inbox', graph: GRAPH })).rejects.toThrow('no board gone');
    const plain = (db.prepare("SELECT id FROM boards WHERE kind = 'board'").get() as { id: string }).id;
    await expect(call('intake.save', { boardId: plain, name: 'Inbox', graph: GRAPH })).rejects.toThrow('holds no flows');
    await expect(call('intake.save', { name: 'Inbox', graph: GRAPH })).rejects.toThrow('boardId');
    await expect(call('intake.save', { boardId: 'fb', name: 'Inbox', graph: { sources: [], nodes: 'x' } })).rejects.toThrow('list of nodes');
    for (let n = 0; n < 50; n++) store.create('fb', `Flow ${n}`, GRAPH, { kind: 'user' });
    await expect(call('intake.save', { boardId: 'fb', name: 'One more', graph: GRAPH })).rejects.toThrow('at most 50');
    expect(store.list('fb')).toHaveLength(50);
  });

  it('refuses a zone where a board goes, naming the flow board its flows moved to', async () => {
    const graph = clone(GRAPH);
    graph.nodes[2] = { id: 'hold', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: { prefab: 'Huddle', zoneId: 'z' } };
    insertFlowBoard(db, 'fb2', 'Ops intake');
    store.create('fb2', 'Ops', graph, { kind: 'user' });
    // The board whose flow lands in that zone; for any other zone, the flow boards there are.
    await expect(call('intake.list', { zoneId: 'z' })).rejects.toThrow("flows are on flow boards now, not zones: name the board (boardId), as zone z's are on Ops intake (fb2)");
    await expect(call('intake.save', { zoneId: 'y', name: 'Inbox', graph: GRAPH })).rejects.toThrow(
      'intake flows are on flow boards now, not zones: name the board (boardId), one of Intake (fb), Ops intake (fb2)',
    );
    db.exec("DELETE FROM boards WHERE kind = 'flow'");
    await expect(call('intake.list', { zoneId: 'z' })).rejects.toThrow('there is no flow board yet: make one');
  });

  it('sets a flow\'s colour and places with no new version, and refuses bad ones', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    clock.advance(1000);
    const arranged = await call('intake.arrange', { id: made.id, color: '#ff8800', places: { hook: { x: 10, y: -20.5 }, spam: { x: 300, y: 0 } } });
    expect(arranged).toMatchObject({ version: 1, color: '#ff8800', places: { hook: { x: 10, y: -20.5 }, spam: { x: 300, y: 0 } }, updatedAt: made.updatedAt });
    expect(events.at(-1)).toEqual({ type: 'intake.updated', flowId: made.id, flow: arranged });
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_flow_versions').get()).toEqual({ n: 1 });
    // Only what is given changes; places replace the old ones whole.
    expect(await call('intake.arrange', { id: made.id, places: { drop: { x: 1, y: 2 } } })).toMatchObject({ color: '#ff8800', places: { drop: { x: 1, y: 2 } } });
    expect(await call('intake.arrange', { id: made.id, color: null })).toMatchObject({ color: null, places: { drop: { x: 1, y: 2 } } });
    await expect(call('intake.arrange', { id: made.id, color: 'red' })).rejects.toThrow('#rrggbb');
    await expect(call('intake.arrange', { id: made.id, places: { hook: { x: 'a', y: 0 } } })).rejects.toThrow('places');
    // A place for a step the flow no longer has is dropped: the app may still hold it from before a save.
    expect(await call('intake.arrange', { id: made.id, places: { nowhere: { x: 0, y: 0 }, drop: { x: 3, y: 4 } } })).toMatchObject({ places: { drop: { x: 3, y: 4 } } });
    await expect(call('intake.arrange', { id: 'intake:gone', color: null })).rejects.toThrow('it was deleted');
  });

  it('drops the places of the steps a save takes out, keeping the rest', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    await call('intake.arrange', { id: made.id, places: { hook: { x: 1, y: 1 }, drop: { x: 2, y: 2 } } });
    const graph = clone(made.graph);
    graph.nodes = graph.nodes.filter((node) => node.id !== 'drop');
    for (const node of graph.nodes) if (node.kind !== 'outcome') for (const [answer, to] of Object.entries(node.next)) if (to === 'drop') node.next[answer] = 'hold';
    const saved = await call('intake.save', { id: made.id, baseVersion: 1, name: 'Inbox', graph });
    expect(saved.places).toEqual({ hook: { x: 1, y: 1 } });
    expect(await call('intake.arrange', { id: made.id, places: saved.places })).toMatchObject({ places: { hook: { x: 1, y: 1 } } });
  });

  it('keeps the last 100 versions, and an older one an item still runs on', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    const item = store.addItem(made.id, 'hook', ITEM);
    store.startItem(item.id, 1, 'spam');
    for (let version = 1; version <= 120; version++) await call('intake.save', { id: made.id, baseVersion: version, name: 'Inbox', graph: GRAPH });
    const kept = db.prepare('SELECT version FROM intake_flow_versions ORDER BY version').all() as { version: number }[];
    expect(kept[0]).toEqual({ version: 1 });
    expect(kept.slice(1).map((row) => row.version)).toEqual(Array.from({ length: 100 }, (_, n) => n + 22));
  });

  it('pauses and resumes a flow, waking it to run as it resumes', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    expect((await call('intake.pause', { id: made.id, paused: true })).paused).toBe(true);
    expect(woken).toEqual([]);
    expect((await call('intake.pause', { id: made.id, paused: false })).paused).toBe(false);
    expect(woken).toEqual([made.id]);
    expect((await call('intake.log', { flowId: made.id, limit: 2 })).lines.map((line) => line.detail)).toEqual(['you resumed the flow', 'you paused the flow']);
  });

  it('lists items newest first, by status and before a time, and shows one with its trail', async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    const first = store.addItem(made.id, 'hook', ITEM);
    clock.advance(1000);
    const second = store.addItem(made.id, 'hook', { ...ITEM, title: 'Second' });
    store.addStep(second.id, { nodeId: 'hook', name: 'Webhook', kind: 'source', answer: null, reason: 'came in', at: clock.now(), ms: 0, cost: null });
    store.endItem(second.id, 'held', 'hold', 'it waits for you');

    expect((await call('intake.items', { flowId: made.id })).items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect((await call('intake.items', { flowId: made.id, status: 'waiting' })).items.map((item) => item.id)).toEqual([first.id]);
    expect((await call('intake.items', { flowId: made.id, before: second.receivedAt })).items.map((item) => item.id)).toEqual([first.id]);
    expect((await call('intake.items', { flowId: made.id, limit: 1 })).items).toHaveLength(1);
    await expect(call('intake.items', { flowId: made.id, status: 'lost' })).rejects.toThrow('status must be one of');

    const trail = await call('intake.trail', { itemId: second.id });
    expect(trail.item).toMatchObject({ title: 'Second', body: 'It says 500.', status: 'held', outcome: 'hold', reason: 'it waits for you' });
    expect(trail.steps).toEqual([{ seq: 1, nodeId: 'hook', name: 'Webhook', kind: 'source', answer: null, reason: 'came in', at: '2026-11-29T09:00:01.000Z', ms: 0, cost: null }]);
  });

  it("counts today's items from local midnight, by where they are now", async () => {
    // 23:30 in London on the 28th is before the day the counts start.
    clock = createFakeClock(new Date('2026-11-28T23:30:00Z'));
    store = createIntakeStore(db, clock);
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    store.endItem(store.addItem(flow.id, 'hook', ITEM).id, 'routed', 'huddle', 'started a huddle');
    clock.advance(60 * 60 * 1000);
    const ends = ['routed', 'routed', 'held', 'dropped'] as const;
    for (const status of ends) store.endItem(store.addItem(flow.id, 'hook', ITEM).id, status, 'drop', 'why');
    store.addItem(flow.id, 'hook', ITEM);
    expect(store.counts(flow.id)).toEqual({ since: '2026-11-29T00:00:00.000Z', in: 5, routed: 2, held: 1, dropped: 1, waiting: 1 });
  });

  it('counts what came in today, what ended today wherever it came in, and all that still waits', () => {
    // 22:00 in London on the 28th: the day before the counts start.
    clock = createFakeClock(new Date('2026-11-28T22:00:00Z'));
    store = createIntakeStore(db, clock);
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    store.endItem(store.addItem(flow.id, 'hook', ITEM).id, 'routed', 'drop', 'ended yesterday');
    const late = (['routed', 'held', 'dropped'] as const).map((status) => [store.addItem(flow.id, 'hook', ITEM).id, status] as const);
    store.addItem(flow.id, 'hook', ITEM);
    store.startItem(store.addItem(flow.id, 'hook', ITEM).id, 1, 'spam');
    clock.advance(3 * 60 * 60 * 1000);
    for (const [id, status] of late) store.endItem(id, status, 'drop', 'ended today');
    store.addItem(flow.id, 'hook', ITEM);
    expect(store.counts(flow.id)).toEqual({ since: '2026-11-29T00:00:00.000Z', in: 1, routed: 1, held: 1, dropped: 1, waiting: 3 });
  });

  it('writes a step with its move, and an ending with its step, or neither', () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    const put = store.addItem(flow.id, 'hook', ITEM);
    store.startItem(put.id, 1, 'spam');
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON intake_items BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const step = { nodeId: 'spam', name: 'Is it spam?', kind: 'rule' as const, answer: 'no', reason: 'it is not', at: clock.now(), ms: 0, cost: null };
    expect(() => store.recordStep(put.id, step, 'hold')).toThrow('disk full');
    expect(() => store.endWithStep(put.id, step, 'held', 'hold', 'it is not')).toThrow('disk full');
    expect(store.steps(put.id)).toEqual([]);
    expect(store.item(put.id)!.status).toBe('running');

    db.exec("CREATE TRIGGER no_trail BEFORE INSERT ON intake_trail BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const source = { nodeId: 'hook', name: 'Webhook', kind: 'source' as const, answer: null, reason: 'came in', at: clock.now(), ms: 0, cost: null };
    expect(() => store.addItem(flow.id, 'hook', ITEM, source)).toThrow('disk full');
    expect(store.items(flow.id, { limit: 10 })).toHaveLength(1);
  });

  it('lets dropped items go after 7 days, routed items and log lines after 30, and keeps held ones', () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    const dropped = store.addItem(flow.id, 'hook', ITEM).id;
    const routed = store.addItem(flow.id, 'hook', ITEM).id;
    const held = store.addItem(flow.id, 'hook', ITEM).id;
    store.endItem(dropped, 'dropped', 'drop', 'spam');
    store.endItem(routed, 'routed', 'huddle', 'huddle');
    store.endItem(held, 'held', 'hold', 'yours');
    const day = 24 * 60 * 60 * 1000;
    clock.advance(7 * day - 1);
    store.sweep();
    expect(store.item(dropped)).toBeDefined();
    clock.advance(2);
    store.sweep();
    expect(store.item(dropped)).toBeUndefined();
    expect(store.logLines(flow.id, 10)).toHaveLength(1);
    clock.advance(23 * day);
    store.sweep();
    expect(store.item(routed)).toBeUndefined();
    expect(store.item(held)).toBeDefined();
    expect(store.logLines(flow.id, 10)).toHaveLength(0);
  });

  it('stays as a zone goes, and goes with its flow board, items, trail and log too', () => {
    const flow = store.create('fb', 'Inbox', GRAPH, { kind: 'user' });
    const item = store.addItem(flow.id, 'hook', ITEM);
    store.addStep(item.id, { nodeId: 'hook', name: 'Webhook', kind: 'source', answer: null, reason: 'came in', at: clock.now(), ms: 0, cost: null });
    db.exec("DELETE FROM zones WHERE id = 'z'");
    expect(store.flow(flow.id)).toBeDefined();
    db.exec("DELETE FROM boards WHERE id = 'fb'");
    for (const table of ['intake_flows', 'intake_flow_versions', 'intake_items', 'intake_trail', 'intake_log']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
});
