import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeStore, intakeHandlers, intakeItemInput, parseIntakeGraph, type IntakeRunner, type IntakeStore } from '../src/intake-flows.ts';
import { withInstructionCheck } from '../src/intake-nodes.ts';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import type { DaemonEvent, IntakeGraph, IntakeLimitConfig } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard, flowDb } from './helpers.ts';
import { pinTimeZone } from './pin-time-zone.ts';

pinTimeZone('Europe/London');

/** A flow that asks one rule whether an item is spam, and drops it or holds it. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'spam', config: {} }],
  nodes: [
    { id: 'spam', kind: 'rule', name: 'Is it spam?', config: {}, next: { yes: 'drop', no: 'hold' } },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    { id: 'hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
  ],
};

const clone = (graph: IntakeGraph): IntakeGraph => JSON.parse(JSON.stringify(graph)) as IntakeGraph;

/** GRAPH with a limit, `config`, between its rule and Your approval. */
const limited = (config: unknown, name = 'Two at a time'): IntakeGraph & Record<string, unknown> => {
  const graph = clone(GRAPH);
  (graph.nodes[0] as { next: Record<string, string> }).next.no = 'slots';
  graph.nodes.push({ id: 'slots', kind: 'limit', name, config: config as IntakeLimitConfig, next: 'hold' });
  return graph as IntakeGraph & Record<string, unknown>;
};
/** A made-up token, put together here so that no file holds one whole. */
const TOKEN = ['gh', 'p_', 'aB3dE5gH7j'.repeat(4).slice(0, 36)].join('');
/** What `graph` is refused with. */
const refusal = (graph: IntakeGraph): string => {
  try {
    parseIntakeGraph(graph);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the graph was not refused');
};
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

  it.each<[string, (graph: IntakeGraph) => void, string]>([
    ['a source’s setting named as one', (graph) => (graph.sources[0]!.config = { apiKey: 'hunter2' }), 'source hook\'s apiKey is named as a secret is: a flow keeps every version'],
    ['a token in a step’s text', (graph) => (graph.nodes[0]!.config = { script: `post("${TOKEN}")` }), "step spam's script looks like it holds a GitHub token: "],
    ['a token in an outcome', (graph) => (graph.nodes[2]!.config = { tag: TOKEN }), "step hold's tag looks like it holds a GitHub token: "],
  ])('refuses %s, and never says it', (_, change, error) => {
    const graph = clone(GRAPH);
    change(graph);
    const said = refusal(graph);
    expect(said).toContain(error);
    expect(said).not.toMatch(/hunter2|gh[p]_/);
  });

  it.each<[string, (graph: IntakeGraph) => void, string]>([
    ['a step’s name', (graph) => (graph.nodes[1]!.name = `Drop ${TOKEN}`), "step drop's name"],
    ['a source’s name', (graph) => (graph.sources[0]!.name = TOKEN), "source hook's name"],
    ['an id two steps share', (graph) => (graph.nodes[0]!.id = graph.nodes[1]!.id = TOKEN), "step 1's id"],
    ['an answer that goes nowhere', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next[TOKEN] = 'nowhere'), "step spam's answer"],
    ['a line to no step', (graph) => ((graph.nodes[0] as { next: Record<string, string> }).next.yes = TOKEN), "step spam's line"],
    ['a source’s line to no step', (graph) => (graph.sources[0]!.next = TOKEN), "source hook's line"],
  ])('refuses a token in %s before anything that would repeat it', (_, change, where) => {
    const graph = clone(GRAPH);
    change(graph);
    const said = refusal(graph);
    expect(said).toMatch(new RegExp(`^${where} looks like it holds a GitHub token: `));
    expect(said).not.toContain(TOKEN);
  });

  it('leaves names and answers that only speak of secrets', () => {
    const graph = clone(GRAPH);
    graph.nodes[0]!.name = 'Does it ask for a password or API key?';
    (graph.nodes[0] as { next: Record<string, string> }).next = { 'has a token': 'drop', secret: 'hold' };
    expect(parseIntakeGraph(graph)).toEqual(graph);
  });

  it('drops a script step’s kept script that holds a secret, as it is not the caller’s to set, and no other’s', () => {
    const graph = clone(GRAPH);
    const step = graph.nodes[0] as { kind: string; config: Record<string, unknown> };
    step.kind = 'function';
    step.config = { script: 'return "no"', keptScript: `return "${TOKEN}"` };
    expect(parseIntakeGraph(graph).nodes[0]!.config).toEqual({ script: 'return "no"' });
    step.config = { builtin: 'x', keptScript: TOKEN };
    expect(refusal(graph)).toContain("step spam's keptScript looks like it holds a GitHub token");
  });

  it('refuses a secret in a limit before it says which setting a limit doesn’t take', () => {
    expect(refusal(limited({ atATime: 1, [TOKEN]: 1 }))).toMatch(/^step slots's … looks like it holds a GitHub token: /);
    expect(refusal(limited({ atATime: 1, every: 1 }))).toContain('config has "every"');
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

  it('keeps a limit, freeing its slots as the agent finishes unless it says otherwise', () => {
    expect(parseIntakeGraph(limited({ atATime: 2 })).nodes[3]).toEqual({ id: 'slots', kind: 'limit', name: 'Two at a time', config: { atATime: 2, freesWhen: 'finished' }, next: 'hold' });
    expect(parseIntakeGraph(limited({ perHour: 3, perDay: 1000, freesWhen: 'turnEnded' })).nodes[3]!.config).toEqual({ perHour: 3, perDay: 1000, freesWhen: 'turnEnded' });
    expect(parseIntakeGraph(limited({ atATime: 1, stuckMinutes: 90 })).nodes[3]!.config).toMatchObject({ atATime: 1, stuckMinutes: 90 });
  });

  it.each<[string, unknown, RegExp]>([
    ['no count', { freesWhen: 'finished' }, /needs atATime, perHour or perDay/],
    ['no config', null, /needs atATime, perHour or perDay/],
    ['a key it does not take', { atATime: 1, every: 2 }, /config has "every": a limit takes/],
    ['a count of none', { atATime: 0 }, /atATime must be a whole number from 1 to 1000/],
    ['a count past its most', { perDay: 1001 }, /perDay must be a whole number from 1 to 1000/],
    ['a part count', { perHour: 1.5 }, /perHour must be a whole number/],
    ['an unknown event', { atATime: 1, freesWhen: 'merged' }, /freesWhen must be one of/],
    ['a stuck time of none', { atATime: 1, stuckMinutes: 0 }, /stuckMinutes must be a whole number from 1 to 1440/],
    ['a stuck time past a day', { atATime: 1, stuckMinutes: 1441 }, /stuckMinutes must be a whole number from 1 to 1440/],
  ])('refuses a limit with %s', (_, config, error) => {
    expect(() => parseIntakeGraph(limited(config))).toThrow(error);
  });

  it('refuses a limit going to no step, or with lines of answers', () => {
    const nowhere = limited({ atATime: 1 });
    (nowhere.nodes[3] as { next: string }).next = 'nowhere';
    expect(() => parseIntakeGraph(nowhere)).toThrow(/no step of the flow/);
    const answers = limited({ atATime: 1 });
    (answers.nodes[3] as unknown as { next: object }).next = { yes: 'hold' };
    expect(() => parseIntakeGraph(answers)).toThrow(/step slots/);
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
  let sent: [string, string][];
  let handlers: ReturnType<typeof intakeHandlers<undefined>>;
  const call = async <M extends keyof typeof handlers>(method: M, params: unknown) =>
    (await (handlers[method] as (params: unknown, context: undefined) => unknown)(params, undefined)) as ReturnType<(typeof handlers)[M]>;

  beforeEach(() => {
    db = flowDb((db) => {
      db.exec("INSERT INTO zones (id, repo_root, name, color, x, y, width, height, board_id) VALUES ('z', '/repo', 'repo', '#fff', 0, 0, 1, 1, (SELECT id FROM boards))");
    });
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
    events = [];
    woken = [];
    forgotten = [];
    sent = [];
    const runner: IntakeRunner = {
      wake: (id) => woken.push(id),
      forget: (id) => forgotten.push(id),
      sendOn: (flowId, itemId) => sent.push([flowId, itemId]),
    };
    handlers = intakeHandlers<undefined>({ store, runner, broadcast: (event) => events.push(event) });
  });

  afterEach(() => db.close());

  it('puts All agents in front of each huddle a new flow goes to straight, and keeps it out once the user takes it out', async () => {
    const bare = 'b'.repeat(40);
    const graph: IntakeGraph = {
      sources: [
        { id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} },
        { id: 'urgent', kind: 'webhook', name: 'Urgent', next: 'fix', config: {} },
      ],
      nodes: [
        { id: 'kind', kind: 'rule', name: 'Which?', config: {}, next: { bug: 'fix', big: bare, small: 'mine' } },
        { id: 'fix', kind: 'outcome', name: 'Fix it', outcome: 'huddle', config: {} },
        { id: bare, kind: 'outcome', name: 'Big', outcome: 'huddle', config: {} },
        { id: 'mine', kind: 'limit', name: 'Mine', config: { atATime: 1, freesWhen: 'finished' }, next: 'small' },
        { id: 'small', kind: 'outcome', name: 'Small', outcome: 'huddle', config: {} },
        { id: 'all-agents-fix', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const made = await call('intake.save', { boardId: 'fb', name: 'Bugs', graph });
    const all = { kind: 'limit', name: 'All agents', config: { atATime: 6, perHour: 3, freesWhen: 'finished' } };
    // Each source meets the instruction check first, whose no goes on to where the source went: to the limit now.
    const check = made.graph.sources.find((source) => source.id === 'urgent')!.next;
    expect(made.graph.nodes.find((node) => node.id === check)).toMatchObject({ next: { no: 'all-agents-fix-2' } });
    expect(made.graph.nodes.find((node) => node.id === 'kind')).toMatchObject({ next: { bug: 'all-agents-fix-2', big: `all-agents-${'b'.repeat(25)}`, small: 'mine' } });
    expect(made.graph.nodes.filter((node) => node.kind === 'limit')).toEqual([
      graph.nodes[3],
      { id: 'all-agents-fix-2', ...all, next: 'fix' },
      { id: `all-agents-${'b'.repeat(25)}`, ...all, next: bare },
    ]);
    // The user may take it out: a save keeps the flow as they made it.
    const saved = await call('intake.save', { id: made.id, baseVersion: 1, name: 'Bugs', graph: withInstructionCheck(graph) });
    expect(saved.graph.nodes.filter((node) => node.kind === 'limit')).toEqual([graph.nodes[3]]);
  });

  it('keeps a numbered All agents id within 40 characters where the whole one is taken', async () => {
    const huddle = 'c'.repeat(29);
    const graph: IntakeGraph = {
      sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: huddle, config: {} }],
      nodes: [
        { id: huddle, kind: 'outcome', name: 'Fix it', outcome: 'huddle', config: {} },
        { id: `all-agents-${huddle}`, kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const made = await call('intake.save', { boardId: 'fb', name: 'Bugs', graph });
    expect(made.graph.nodes.filter((node) => node.kind === 'limit').map((node) => node.id)).toEqual([`all-agents-${'c'.repeat(27)}-2`]);
  });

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
    expect(await call('intake.get', { id: made.id })).toEqual({ ...made, limits: [] });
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
    await expect(call('intake.save', { id: made.id, baseVersion: 1, name: 'Mine', graph: GRAPH })).rejects.toThrow(/is at version 2, not 1/);
    await expect(call('intake.save', { id: made.id, name: 'Mine', graph: GRAPH })).rejects.toThrow('baseVersion');
    expect(store.mustFlow(made.id).name).toBe('Inbox');
  });

  it('loads and runs a flow saved with a secret before, and refuses its next save until it is out', async () => {
    const graph = clone(GRAPH);
    graph.nodes[0]!.config = { script: TOKEN };
    // Straight to the store, as a version saved before settings were looked at.
    const flow = store.create('fb', 'Triage', graph, { kind: 'user' });
    expect((await call('intake.get', { id: flow.id })).graph).toEqual(graph);
    await call('intake.pause', { id: flow.id, paused: true });
    expect((await call('intake.pause', { id: flow.id, paused: false })).paused).toBe(false);
    expect(woken).toEqual([flow.id]);

    const renamed = { id: flow.id, baseVersion: flow.version, name: 'Bugs', graph };
    await expect(call('intake.save', renamed)).rejects.toThrow(/^step spam's script looks like it holds a GitHub token: /);
    expect(store.mustFlow(flow.id)).toMatchObject({ name: 'Triage', version: flow.version });
    expect(await call('intake.save', { ...renamed, graph: GRAPH })).toMatchObject({ name: 'Bugs', version: flow.version + 1 });
  });

  it('refuses a token in the flow’s own name, new or renamed, saving and logging nothing of it', async () => {
    const refused = /^the flow's name looks like it holds a GitHub token: (?!.*gh[p]_)/;
    await expect(call('intake.save', { boardId: 'fb', name: `Inbox ${TOKEN}`, graph: GRAPH })).rejects.toThrow(refused);
    expect(await call('intake.list', { boardId: 'fb' })).toEqual({ flows: [] });
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    await expect(call('intake.save', { id: made.id, baseVersion: 1, name: TOKEN, graph: GRAPH })).rejects.toThrow(refused);
    expect(store.mustFlow(made.id)).toMatchObject({ name: 'Inbox', version: 1 });
    expect(JSON.stringify(await call('intake.log', { flowId: made.id }))).not.toContain(TOKEN);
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
    await expect(call('intake.list', { zoneId: 'z' })).rejects.toThrow('there is no flow board yet, so name no board or zone');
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
    for (const node of graph.nodes) if (node.kind !== 'outcome' && node.kind !== 'limit') for (const [answer, to] of Object.entries(node.next)) if (to === 'drop') node.next[answer] = 'hold';
    const saved = await call('intake.save', { id: made.id, baseVersion: 1, name: 'Inbox', graph });
    expect(saved.places).toEqual({ hook: { x: 1, y: 1 } });
    expect(await call('intake.arrange', { id: made.id, places: saved.places })).toMatchObject({ places: { hook: { x: 1, y: 1 } } });
  });

  /** A loose source, rule, limit and end, each joined to nothing. */
  const LOOSE: IntakeGraph = {
    sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: '', config: {} }],
    nodes: [
      { id: 'rule', kind: 'rule', name: 'Rule', config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: '' } },
      { id: 'limit', kind: 'limit', name: 'Limit', config: { atATime: 1 }, next: '' },
      { id: 'queue', kind: 'outcome', name: 'Queue', outcome: 'queue', config: {} },
    ],
  };

  it("keeps a flow board's loose steps and their places, in no flow, and tells every client", async () => {
    expect(await call('intake.loose', { boardId: 'fb' })).toEqual({ boardId: 'fb', graph: { sources: [], nodes: [] }, places: {} });
    const set = await call('intake.setLoose', { boardId: 'fb', graph: LOOSE, places: { hook: { x: 5, y: 6 }, gone: { x: 0, y: 0 } } });
    expect(set).toEqual({ boardId: 'fb', graph: { ...LOOSE, nodes: [{ ...LOOSE.nodes[0], next: { otherwise: '' } }, { ...LOOSE.nodes[1], config: { atATime: 1, freesWhen: 'finished' } }, LOOSE.nodes[2]] }, places: { hook: { x: 5, y: 6 } } });
    expect(events.at(-1)).toEqual({ type: 'intake.loose', loose: set });
    expect(await call('intake.loose', { boardId: 'fb' })).toEqual(set);
    // They are no flow: nothing lists, runs or takes items for them.
    expect(await call('intake.list', { boardId: 'fb' })).toEqual({ flows: [] });
    expect(woken).toEqual([]);
  });

  it('refuses a loose step with a line to a step, or a bad one, saving nothing', async () => {
    const wired = clone(LOOSE);
    wired.sources[0]!.next = 'rule';
    await expect(call('intake.setLoose', { boardId: 'fb', graph: wired, places: {} })).rejects.toThrow("source hook is loose: its lines out go nowhere ('')");
    const unnamed = clone(LOOSE);
    unnamed.nodes[0]!.name = ' ';
    await expect(call('intake.setLoose', { boardId: 'fb', graph: unnamed, places: {} })).rejects.toThrow('needs a name');
    const secret = clone(LOOSE);
    secret.nodes[2]!.config = { tag: TOKEN };
    await expect(call('intake.setLoose', { boardId: 'fb', graph: secret, places: {} })).rejects.toThrow("step queue's tag looks like it holds a GitHub token");
    // A loose step joined to another is refused by its id, so a token there is looked for first.
    const joined = clone(LOOSE);
    Object.assign(joined.sources[0]!, { id: TOKEN, next: 'rule' });
    await expect(call('intake.setLoose', { boardId: 'fb', graph: joined, places: {} })).rejects.toThrow(/^source 1's id looks like it holds a GitHub token: /);
    await expect(call('intake.setLoose', { boardId: 'nowhere', graph: LOOSE, places: {} })).rejects.toThrow('no board nowhere');
    expect(await call('intake.loose', { boardId: 'fb' })).toMatchObject({ graph: { sources: [], nodes: [] } });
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

  it("reports each limit's slots, the items waiting at it and what it let through in the last hour and day", async () => {
    const graph = limited({ atATime: 1, perHour: 5 }, 'One at a time');
    const flow = store.create('fb', 'Inbox', graph, { kind: 'user' });
    const node = flow.graph.nodes.find((each) => each.id === 'slots')!;
    if (node.kind !== 'limit') throw new Error('no limit');
    const step = { nodeId: 'slots', name: 'One at a time', kind: 'limit' as const, answer: null, reason: 'a slot was free', at: clock.now(), ms: 0, cost: null };
    const end = { nodeId: 'hold', name: 'Your approval', kind: 'outcome' as const, answer: 'hold', reason: 'it waits for you', at: clock.now(), ms: 0, cost: null };
    const yesterday = store.addItem(flow.id, 'hook', { ...ITEM, title: 'Yesterday' });
    store.startItem(yesterday.id, 1, 'slots');
    store.passLimit(yesterday.id, flow.id, node, step);
    store.endWithStep(yesterday.id, end, 'routed', 'huddle', 'started a huddle', { agent: 'session-a' });
    store.freeAgent('session-a', 'finished');
    clock.advance(20 * 60 * 60 * 1000);
    const going = store.addItem(flow.id, 'hook', { ...ITEM, title: 'Going' });
    store.startItem(going.id, 1, 'slots');
    store.passLimit(going.id, flow.id, node, step);
    store.endWithStep(going.id, end, 'routed', 'huddle', 'started a huddle', { agent: 'session-b' });
    clock.advance(1000);
    const waits = store.addItem(flow.id, 'hook', { ...ITEM, title: 'Waits' });
    store.startItem(waits.id, 1, 'slots');
    store.waitAtLimit(waits.id);
    expect(store.item(waits.id)).toMatchObject({ status: 'running', waitingAt: { nodeId: 'slots', since: '2026-11-30T05:00:01.000Z' } });
    expect((await call('intake.get', { id: flow.id })).limits).toEqual([
      {
        nodeId: 'slots',
        name: 'One at a time',
        config: { atATime: 1, perHour: 5 },
        slots: [{ itemId: going.id, title: 'Going', agent: 'session-b', job: null, since: '2026-11-30T05:00:00.000Z', cutOff: null }],
        waiting: [{ itemId: waits.id, title: 'Waits', since: '2026-11-30T05:00:01.000Z' }],
        lastHour: 1,
        lastDay: 2,
      },
    ]);
  });

  it('sends an item waiting at a limit on, and refuses one that is not, or on a paused flow', async () => {
    const graph = limited({ atATime: 1 }, 'One at a time');
    const flow = store.create('fb', 'Inbox', graph, { kind: 'user' });
    const waits = store.addItem(flow.id, 'hook', { ...ITEM, title: 'Waits' });
    store.startItem(waits.id, 1, 'slots');
    store.waitAtLimit(waits.id);
    const later = store.addItem(flow.id, 'hook', { ...ITEM, title: 'Later' });

    expect(await call('intake.sendNow', { itemId: waits.id })).toBeNull();
    expect(sent).toEqual([[flow.id, waits.id]]);
    await expect(call('intake.sendNow', { itemId: later.id })).rejects.toThrow('Later is not waiting at a limit');
    await expect(call('intake.sendNow', { itemId: 'gone' })).rejects.toThrow('there is no intake item gone');
    store.setPaused(flow.id, true, { kind: 'user' });
    await expect(call('intake.sendNow', { itemId: waits.id })).rejects.toThrow('Inbox is paused: resume it to send an item on');
    expect(sent).toHaveLength(1);
  });

  it("lists a step's last answers, newest first, with each item's title", async () => {
    const made = await call('intake.save', { boardId: 'fb', name: 'Inbox', graph: GRAPH });
    const answer = (title: string, said: string, cost: number | null) => {
      const item = store.addItem(made.id, 'hook', { ...ITEM, title });
      store.addStep(item.id, { nodeId: 'spam', name: 'Is it spam?', kind: 'rule', answer: said, reason: `it is ${said}`, at: clock.now(), ms: 3000, cost });
      clock.advance(1000);
      return item.id;
    };
    const first = answer('First', 'no', null);
    const second = answer('Second', 'yes', 0.004);
    expect((await call('intake.answers', { flowId: made.id, nodeId: 'spam' })).answers).toEqual([
      { itemId: second, title: 'Second', seq: 1, nodeId: 'spam', name: 'Is it spam?', kind: 'rule', answer: 'yes', reason: 'it is yes', at: '2026-11-29T09:00:01.000Z', ms: 3000, cost: 0.004 },
      { itemId: first, title: 'First', seq: 1, nodeId: 'spam', name: 'Is it spam?', kind: 'rule', answer: 'no', reason: 'it is no', at: '2026-11-29T09:00:00.000Z', ms: 3000, cost: null },
    ]);
    expect((await call('intake.answers', { flowId: made.id, nodeId: 'spam', limit: 1 })).answers.map((each) => each.title)).toEqual(['Second']);
    expect((await call('intake.answers', { flowId: made.id, nodeId: 'hold' })).answers).toEqual([]);
  });

  it('frees the slots of queue jobs and agents that are gone, and no other', () => {
    db.exec(
      `INSERT INTO sessions (id, harness, hook_token_sha256) VALUES ('session-a', 'claude', 'x');
       INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, board_id) VALUES ('session-a', 'A', '', 'main', '/repo', 'idle', '/repo', 0, 'fb');`,
    );
    const graph = limited({ atATime: 5 }, 'Slots');
    const flow = store.create('fb', 'Inbox', graph, { kind: 'user' });
    const node = flow.graph.nodes.find((each) => each.id === 'slots')!;
    if (node.kind !== 'limit') throw new Error('no limit');
    const through = (title: string, by: { agent?: string; job?: string }) => {
      const item = store.addItem(flow.id, 'hook', { ...ITEM, title });
      store.startItem(item.id, 1, 'slots');
      store.passLimit(item.id, flow.id, node, { nodeId: 'slots', name: 'Slots', kind: 'limit', answer: null, reason: 'a slot was free', at: clock.now(), ms: 0, cost: null });
      store.endWithStep(item.id, { nodeId: 'hold', name: 'Your approval', kind: 'outcome', answer: 'queue', reason: 'added', at: clock.now(), ms: 0, cost: null }, 'routed', 'queue', 'added', by);
    };
    through('Job gone', { job: 'job-gone' });
    through('Agent', { agent: 'session-a' });
    through('Agent gone', { agent: 'session-gone' });
    store.freeLost();
    expect(store.limits(flow.id, flow.graph)[0]!.slots.map((slot) => slot.title)).toEqual(['Agent']);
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
    expect(store.counts(flow.id)).toEqual({ since: '2026-11-29T00:00:00.000Z', in: 5, routed: 2, held: 1, dropped: 1, waiting: 1, stuck: 0 });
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
    expect(store.counts(flow.id)).toEqual({ since: '2026-11-29T00:00:00.000Z', in: 1, routed: 1, held: 1, dropped: 1, waiting: 3, stuck: 0 });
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

  it('keeps a routed item past 30 days while its agent still holds a slot of a limit, and lets it go once that frees', () => {
    const graph = limited({ atATime: 5, freesWhen: 'huddleClosed' }, 'Slots');
    const flow = store.create('fb', 'Inbox', graph, { kind: 'user' });
    const node = flow.graph.nodes.find((each) => each.id === 'slots')!;
    if (node.kind !== 'limit') throw new Error('no limit');
    const item = store.addItem(flow.id, 'hook', ITEM);
    store.startItem(item.id, 1, 'slots');
    store.passLimit(item.id, flow.id, node, { nodeId: 'slots', name: 'Slots', kind: 'limit', answer: null, reason: 'a slot was free', at: clock.now(), ms: 0, cost: null });
    store.endWithStep(item.id, { nodeId: 'hold', name: 'Your approval', kind: 'outcome', answer: null, reason: 'started', at: clock.now(), ms: 0, cost: null }, 'routed', 'huddle', 'started', { agent: 'session-long' });
    clock.advance(31 * 24 * 60 * 60 * 1000);
    store.sweep();
    expect(store.item(item.id)).toBeDefined();
    expect(store.limits(flow.id, flow.graph)[0]!.slots).toHaveLength(1);
    store.freeAgent('session-long', 'huddleClosed');
    store.sweep();
    expect(store.item(item.id)).toBeUndefined();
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

describe('the limit steps migration', () => {
  const LIMITS = MIGRATIONS.findIndex((migration) => migration.name === 'intake_limits');

  /** A flow that starts a huddle from its source and from a rule, and drops the rest. */
  const HUDDLES = {
    sources: [
      { id: 'hook', kind: 'webhook', name: 'Webhook', next: 'triage', config: {} },
      { id: 'urgent', kind: 'webhook', name: 'Urgent', next: 'fix', config: {} },
    ],
    nodes: [
      { id: 'triage', kind: 'rule', name: 'Bug?', config: {}, next: { yes: 'fix', no: 'drop' } },
      { id: 'fix', kind: 'outcome', name: 'Fix it', outcome: 'huddle', config: { prefab: 'Huddle' } },
      { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    ],
  };

  it('puts All agents, 6 at a time and 3 an hour, in front of every huddle outcome of each version and proposal, and leaves other flows be', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, MIGRATIONS.slice(0, LIMITS));
    insertFlowBoard(db);
    db.exec("INSERT INTO intake_flows (id, board_id, name, version, created_at, updated_at) VALUES ('flow', 'fb', 'Bugs', 2, 1, 1), ('plain', 'fb', 'Spam', 1, 1, 1)");
    const version = db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES (?, ?, ?, 1, '{\"kind\":\"user\"}')");
    version.run('flow', 1, JSON.stringify(HUDDLES));
    version.run('flow', 2, JSON.stringify(HUDDLES));
    version.run('plain', 1, JSON.stringify(GRAPH));
    db.prepare("INSERT INTO intake_proposals (id, flow_id, base_version, name, graph, why, by, replay, created_at) VALUES ('change', 'flow', 2, 'Bugs', ?, 'tidy', '{\"kind\":\"user\"}', '{}', 1)").run(JSON.stringify(HUDDLES));
    migrate(db);
    const graphs = (db.prepare("SELECT graph FROM intake_flow_versions WHERE flow_id = 'flow' UNION ALL SELECT graph FROM intake_proposals").all() as { graph: string }[]).map((row) => parseIntakeGraph(JSON.parse(row.graph)));
    expect(graphs).toHaveLength(3);
    for (const graph of graphs) {
      expect(graph.sources.map((source) => source.next)).toEqual(['triage', 'all-agents-fix']);
      expect(graph.nodes).toEqual([
        { id: 'triage', kind: 'rule', name: 'Bug?', config: {}, next: { yes: 'all-agents-fix', no: 'drop' } },
        HUDDLES.nodes[1],
        HUDDLES.nodes[2],
        { id: 'all-agents-fix', kind: 'limit', name: 'All agents', config: { atATime: 6, perHour: 3, freesWhen: 'finished' }, next: 'fix' },
      ]);
    }
    expect(JSON.parse((db.prepare("SELECT graph FROM intake_flow_versions WHERE flow_id = 'plain'").get() as { graph: string }).graph)).toEqual(GRAPH);
    db.close();
  });

  it('gives each limit its own id where the outcome ids are too long to lead with all-agents- whole', () => {
    const long = 'fix-the-bug-in-the-intake-flow-';
    const graph: IntakeGraph = {
      sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'triage', config: {} }],
      nodes: [
        { id: 'triage', kind: 'rule', name: 'Which?', config: {}, next: { a: `${long}a`, b: `${long}b` } },
        { id: `${long}a`, kind: 'outcome', name: 'A', outcome: 'huddle', config: {} },
        { id: `${long}b`, kind: 'outcome', name: 'B', outcome: 'huddle', config: {} },
      ],
    };
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, MIGRATIONS.slice(0, LIMITS));
    insertFlowBoard(db);
    db.exec("INSERT INTO intake_flows (id, board_id, name, version, created_at, updated_at) VALUES ('flow', 'fb', 'Bugs', 1, 1, 1)");
    db.prepare("INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES ('flow', 1, ?, 1, '{\"kind\":\"user\"}')").run(JSON.stringify(graph));
    migrate(db);
    const after = parseIntakeGraph(JSON.parse((db.prepare('SELECT graph FROM intake_flow_versions').get() as { graph: string }).graph));
    expect(after.nodes[0]).toMatchObject({ next: { a: 'all-agents-fix-the-bug-in-the-intake-1', b: 'all-agents-fix-the-bug-in-the-intake-2' } });
    expect(after.nodes.slice(3).map((node) => [node.id, node.kind === 'limit' && node.next])).toEqual([
      ['all-agents-fix-the-bug-in-the-intake-1', `${long}a`],
      ['all-agents-fix-the-bug-in-the-intake-2', `${long}b`],
    ]);
    db.close();
  });
});
