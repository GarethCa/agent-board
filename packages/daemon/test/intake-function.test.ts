// A script step: a function node's script, run shut away on one item, answering one of its lines or "not sure"; who
// wrote it; and a change to it shown as a diff with what it answers for the flow's last items.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIntakeDryRunner, replayChange } from '../src/intake-drafts.ts';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import {
  createScriptBudget,
  createScriptTrial,
  decideScript,
  NOT_SURE,
  overwritesYours,
  readOut,
  runIntakeScript,
  SCRIPT_TIME_LIMIT_MS,
  scriptDiff,
  stampScripts,
  type ScriptItem,
} from '../src/intake-function.ts';
import { createIntakeDeciders } from '../src/intake-nodes.ts';
import { migrate } from '../src/migrate.ts';
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph, IntakeItem } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

const ITEM: ScriptItem = {
  title: 'TypeError in checkout',
  body: 'at render (node_modules/@acme/ui/dist/index.js:10:4)',
  from: 'sam@example.com',
  link: null,
  source: 'webhook',
  receivedAt: '2026-11-29T09:00:00.000Z',
  fields: { labels: ['bug'], customer: { tier: 'gold' } },
};
const ANSWERS = ['yes', 'no'];
const run = (source: string, options = {}) => runIntakeScript(source, ITEM, ANSWERS, options);

describe('a script, run shut away', () => {
  it('answers from the item as data', async () => {
    expect(await run(`return item.body.includes('@acme/') ? 'yes' : 'no'`)).toEqual({ ok: true, answer: 'yes' });
    expect(
      await run(`return item.fields.customer.tier === 'gold' && item.source === 'webhook' ? 'yes' : 'no'`),
    ).toEqual({ ok: true, answer: 'yes' });
    expect(await run(`return answers[1]`)).toEqual({ ok: true, answer: 'no' });
  });

  it('gives no answer past its time limit, however it loops', async () => {
    const loop = await run('for (;;) {}');
    expect(loop).toEqual({
      ok: false,
      reason: `it ran past ${SCRIPT_TIME_LIMIT_MS} ms`,
    });
    // Promise jobs it queues run inside the limit too.
    const jobs = await run(`const spin = () => Promise.resolve().then(spin); spin(); return 'yes'`);
    expect(jobs).toEqual({
      ok: false,
      reason: `it ran past ${SCRIPT_TIME_LIMIT_MS} ms`,
    });
  });

  it('reaches no network', async () => {
    for (const source of [
      `fetch('http://127.0.0.1:9/'); return 'yes'`,
      `require('node:net'); return 'yes'`,
      `new XMLHttpRequest(); return 'yes'`,
      `new WebSocket('ws://127.0.0.1:9/'); return 'yes'`,
    ]) {
      const result = await run(source);
      expect(result.ok, source).toBe(false);
      expect(result.ok ? '' : result.reason, source).toMatch(/is not defined/);
    }
  });

  it('reaches no file, no process and no module loader, by the way out of a vm too', async () => {
    for (const source of [
      `require('node:fs').readFileSync('/etc/hosts'); return 'yes'`,
      `process.env.HOME; return 'yes'`,
      `globalThis.process.binding('fs'); return 'yes'`,
      `module.require('fs'); return 'yes'`,
    ]) {
      const result = await run(source);
      expect(result.ok, source).toBe(false);
    }
    // The classic way out (a constructor's constructor) gives only the context's own Function, which makes no code.
    const escape = await run(`return this.constructor.constructor('return process')().pid ? 'yes' : 'no'`);
    expect(escape.ok).toBe(false);
    expect(escape.ok ? '' : escape.reason).toMatch(/Code generation from strings disallowed/);
    const viaItem = await run(`return item.constructor.constructor('return process')() ? 'yes' : 'no'`);
    expect(viaItem.ok).toBe(false);
    // A dynamic import has no loader to call (Node refuses it), and a promise is no answer anyway.
    expect(await run(`return import('node:fs')`)).toMatchObject({ ok: false });
    expect(await run(`eval('1'); return 'yes'`)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Code generation/),
    });
  });

  it('has no answer for a bad return value', async () => {
    expect(await run(`return 'maybe'`)).toEqual({
      ok: false,
      reason: 'it gave back "maybe", none of yes, no',
    });
    expect(await run('return 1')).toEqual({
      ok: false,
      reason: 'it gave back a number, not one of its answers',
    });
    expect(await run('return null')).toEqual({
      ok: false,
      reason: 'it gave back null, not one of its answers',
    });
    expect(await run('')).toEqual({
      ok: false,
      reason: 'it gave back nothing, not one of its answers',
    });
    expect(await run(`return Promise.resolve('yes')`)).toEqual({
      ok: false,
      reason: 'it gave back an object, not one of its answers',
    });
  });

  it('has no answer for a script that throws or does not parse', async () => {
    expect(await run(`throw new Error('no tier')`)).toEqual({
      ok: false,
      reason: 'it failed: no tier',
    });
    expect(await run(`return item.missing.deep`)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^it failed: .*undefined/),
    });
    // Even a thrown object with a getter that throws, or a message that isn't a string.
    expect(await run(`throw { get message() { throw 1 } }`)).toEqual({ ok: false, reason: 'it failed: it threw' });
    expect(await run(`throw { message: { toString() { for (;;) {} } } }`)).toEqual({
      ok: false,
      reason: 'it failed: it threw',
    });
    expect(await run(`throw 42`)).toEqual({ ok: false, reason: 'it failed: 42' });
    // A script that does not parse is no answer of its own: it can't be run at all, which is the step's to fail.
    expect(await run(`return (`)).toMatchObject({
      ok: false,
      fault: true,
      reason: expect.stringMatching(/^its script does not parse: /),
    });
  });

  it('runs none of its own code outside the time limit, whatever it throws', async () => {
    // Its own String, called on the way out, throws a Proxy whose every trap loops: nothing of it may be read.
    const started = Date.now();
    const thrown = await run(
      `globalThis.String = function () { return { [Symbol.toPrimitive]() { throw new Proxy({}, { get() { for (;;) {} } }) } } }; throw 1`,
    );
    expect(Date.now() - started).toBeLessThan(500);
    expect(thrown).toEqual({ ok: false, reason: 'it failed: 1' });
    // A Proxy thrown straight out, its traps looping, and an error dressed as the time limit's.
    const proxy = `throw new Proxy({}, { get() { for (;;) {} }, has() { for (;;) {} }, getOwnPropertyDescriptor() { for (;;) {} } })`;
    expect(await run(proxy)).toEqual({ ok: false, reason: `it ran past ${SCRIPT_TIME_LIMIT_MS} ms` });
    const forged = await run(`const error = new Error('x'); error.code = 'ERR_SCRIPT_EXECUTION_TIMEOUT'; throw error`);
    expect(forged).toEqual({ ok: false, reason: 'it failed: x' });
  });

  it('reaches nothing outside its context through a stack trace or another kind of function', async () => {
    // A stack trace's frames give no function or receiver from outside the script.
    const frames = await runIntakeScript(
      `Error.prepareStackTrace = (_, calls) => calls.map((call) => typeof call.getThis() + ':' + typeof call.getFunction());
       const outside = new Error().stack.slice(1);
       return outside.every((frame) => frame === 'undefined:undefined') ? 'none' : outside.join(' ')`,
      ITEM,
      ['none'],
    );
    expect(frames).toEqual({ ok: true, answer: 'none' });
    for (const kind of ['function* () {}', 'async function () {}', 'async function* () {}']) {
      const made = await run(`return Object.getPrototypeOf(${kind}).constructor('return process')()`);
      expect(made, kind).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/Code generation from strings disallowed/),
      });
    }
    expect(await run(`return arguments.callee.caller === null ? 'yes' : 'no'`)).toEqual({ ok: true, answer: 'yes' });
  });

  it('runs out of memory under its cap, whatever its time limit', async () => {
    const result = await run(`const all = []; for (;;) all.push(new Array(1e5).fill(all.length)); return 'yes'`, {
      timeoutMs: 5_000,
    });
    expect(result).toEqual({
      ok: false,
      reason: 'it ran out of memory (32 MB)',
    });
  });

  // One native call that outgrows the heap can't be stopped part way, and some (an array that turns sparse, one big
  // block) went past a thread's soft cap or aborted the process that ran it. Each is sized to fail early at the cap.
  it('runs out of memory under its cap in one huge allocation, and the daemon carries on', async () => {
    for (const source of [
      `new Array(5e7).fill(0.5); return 'yes'`,
      `'a'.repeat(2e7).split(''); return 'yes'`,
      `Array.from({ length: 2e7 }); return 'yes'`,
      `Object.fromEntries(Array.from({ length: 5e6 }, (_, i) => [i, i])); return 'yes'`,
      `new Array(2e7).fill('x').join(','); return 'yes'`,
      `JSON.stringify(new Array(2e7).fill('x')); return 'yes'`,
      `[...new Array(2e7).keys()]; return 'yes'`,
      // One block a little past the cap, which V8 lets through.
      `new Array(6.2e6).fill(0); return 'yes'`,
      `new Array(4.2e6).fill(0); return 'yes'`,
    ]) {
      expect(await run(source, { timeoutMs: 5_000 }), source).toEqual({
        ok: false,
        reason: 'it ran out of memory (32 MB)',
      });
    }
    expect(await run(`return 'yes'`)).toEqual({ ok: true, answer: 'yes' });
  });

  // About 24 MB of small objects: near the cap, and well within it.
  it('keeps most of its cap for what it needs, and answers', async () => {
    const source = `const kept = []; for (let i = 0; i < 2.5e5; i++) kept.push({ i, name: 'n' + i }); return kept.length === 2.5e5 ? 'yes' : 'no'`;
    expect(await run(source, { timeoutMs: 5_000 })).toEqual({ ok: true, answer: 'yes' });
  });

  it('gives back no more than a few kB of its answer, so a longer one is none of its answers', async () => {
    const long = 'y'.repeat(5000);
    const result = await runIntakeScript(`return answers[0]`, ITEM, [long]);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/^it gave back "y{59}…", none of y{5000}$/);
  });

  // A run cut short inside one native call has no result to give back.
  it('says it ran out of memory when a run stopped mid-call and gave no result', () => {
    expect(readOut('M', ANSWERS, 50, 32)).toEqual({ ok: false, reason: 'it ran out of memory (32 MB)' });
  });

  // Their memory is outside the capped heap, and one call to fill one can't be stopped mid-way.
  it('has no buffers, typed arrays or console, which would reach past its memory cap and time limit', async () => {
    const off = [
      'ArrayBuffer',
      'SharedArrayBuffer',
      'DataView',
      'Atomics',
      'WebAssembly',
      'console',
      'Int8Array',
      'Uint8Array',
      'Uint8ClampedArray',
      'Int16Array',
      'Uint16Array',
      'Int32Array',
      'Uint32Array',
      'Float16Array',
      'Float32Array',
      'Float64Array',
      'BigInt64Array',
      'BigUint64Array',
    ];
    const left = `return ${JSON.stringify(off)}.filter((name) => name in globalThis).join(' ') || 'none'`;
    expect(await runIntakeScript(left, ITEM, ['none'])).toEqual({
      ok: true,
      answer: 'none',
    });
    expect(await run(`new Uint8Array(8); return 'yes'`)).toEqual({
      ok: false,
      reason: 'it failed: Uint8Array is not defined',
    });
  });

  it('keeps nothing from one item to the next', async () => {
    expect(await run(`globalThis.seen = true; return 'yes'`)).toEqual({
      ok: true,
      answer: 'yes',
    });
    expect(await run(`return globalThis.seen ? 'yes' : 'no'`)).toEqual({
      ok: true,
      answer: 'no',
    });
  });

  it('stops when its step is let go of', async () => {
    const controller = new AbortController();
    const pending = run('for (;;) {}', {
      timeoutMs: 60_000,
      signal: controller.signal,
    });
    controller.abort();
    expect(await pending).toEqual({ ok: false, reason: 'it was stopped', fault: true });
  });
});

const FLOW_GRAPH: IntakeGraph = {
  sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'ours' }],
  nodes: [
    {
      id: 'ours',
      kind: 'function',
      name: 'Our package?',
      config: { script: `return item.body.includes('@acme/') ? 'yes' : 'no'` },
      next: { yes: 'ticket', no: 'drop', [NOT_SURE]: 'hold' },
    },
    {
      id: 'ticket',
      kind: 'outcome',
      name: 'Ticket',
      outcome: 'hold',
      config: {},
    },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    {
      id: 'hold',
      kind: 'outcome',
      name: 'Your approval',
      outcome: 'hold',
      config: {},
    },
  ],
} as IntakeGraph;

const node = (graph: IntakeGraph, id = 'ours') => graph.nodes.find((each) => each.id === id) as IntakeDeciderNode;
const withScript = (graph: IntakeGraph, script: string, extra: Record<string, unknown> = {}): IntakeGraph => ({
  sources: graph.sources,
  nodes: graph.nodes.map((each) =>
    each.id === 'ours' ? { ...each, config: { ...each.config, script, ...extra } } : each,
  ),
});

describe('a script step', () => {
  const flow = { id: 'f', graph: FLOW_GRAPH } as IntakeFlow;
  const item = { id: 'i', sourceId: 'hook', ...ITEM } as unknown as IntakeItem;

  it('answers one of its lines, the script given them less "not sure"', async () => {
    expect(await decideScript(node(FLOW_GRAPH), item, flow)).toEqual({
      answer: 'yes',
      reason: 'its script answered yes',
    });
    const listed = withScript(FLOW_GRAPH, 'return answers.join()');
    expect(await decideScript(node(listed), item, flow)).toMatchObject({
      answer: NOT_SURE,
      reason: 'not sure: it gave back "yes,no", none of yes, no',
    });
  });

  it('answers "not sure", saying why, for a timeout, an error or a bad value', async () => {
    const timeout = await decideScript(node(withScript(FLOW_GRAPH, 'while (true) {}')), item, flow);
    expect(timeout).toEqual({
      answer: NOT_SURE,
      reason: `not sure: it ran past ${SCRIPT_TIME_LIMIT_MS} ms`,
    });
    const thrown = await decideScript(node(withScript(FLOW_GRAPH, `throw new Error('x')`)), item, flow);
    expect(thrown).toEqual({
      answer: NOT_SURE,
      reason: 'not sure: it failed: x',
    });
  });

  it('fails, holding the item, for what the script did not do', async () => {
    // A script that can't be run (saved before it was checked, say) is no "not sure" of its own.
    await expect(decideScript(node(withScript(FLOW_GRAPH, 'return (')), item, flow)).rejects.toThrow(
      /^its script does not parse/,
    );
    const stopped = new AbortController();
    stopped.abort();
    await expect(decideScript(node(FLOW_GRAPH), item, flow, { signal: stopped.signal })).rejects.toThrow(
      'it was stopped',
    );
  });

  it('runs as a function step, beside the built-ins', async () => {
    const deciders = createIntakeDeciders({
      history: {} as never,
      now: () => 0,
    });
    const decided = await deciders.function!.decide(node(FLOW_GRAPH), item, {
      flow,
      signal: new AbortController().signal,
    });
    expect(decided).toEqual({
      answer: 'yes',
      reason: 'its script answered yes',
    });
  });
});

describe('who wrote a script', () => {
  const you = { kind: 'user' } as const;
  const claude = {
    kind: 'agent',
    sessionId: 's',
    name: 'Flow drafter',
  } as const;
  const config = (graph: IntakeGraph) => node(graph).config;

  it('is whoever changed it last, and the caller cannot say otherwise', () => {
    const drafted = stampScripts(
      withScript(FLOW_GRAPH, 'return "yes"', {
        authoredBy: 'you',
        keptScript: 'forged',
      }),
      null,
      claude,
      false,
    );
    expect(config(drafted)).toEqual({
      script: 'return "yes"',
      authoredBy: 'claude',
    });
    // The user saves it unchanged: still Claude's, and now kept as it is.
    const kept = stampScripts(drafted, drafted, you, true);
    expect(config(kept)).toEqual({
      script: 'return "yes"',
      authoredBy: 'claude',
      keptScript: 'return "yes"',
    });
    // The user edits it: theirs.
    const edited = stampScripts(withScript(kept, 'return "no"'), kept, you, true);
    expect(config(edited)).toEqual({
      script: 'return "no"',
      authoredBy: 'you',
      keptScript: 'return "no"',
    });
    // Claude changes it: Claude's, and the kept script stays the user's.
    const changed = stampScripts(withScript(edited, 'return "yes"'), edited, claude, false);
    expect(config(changed)).toEqual({
      script: 'return "yes"',
      authoredBy: 'claude',
      keptScript: 'return "no"',
    });
    expect(overwritesYours(changed, edited)).toEqual(['ours']);
    expect(overwritesYours(edited, edited)).toEqual([]);
    // Taking the user's step out, or giving it a new id, overwrites it too.
    const without = {
      ...edited,
      nodes: edited.nodes.filter((node) => node.id !== 'ours'),
    };
    expect(overwritesYours(without, edited)).toEqual(['ours']);
    const renamed = {
      ...edited,
      nodes: edited.nodes.map((node) => (node.id === 'ours' ? { ...node, id: 'theirs' } : node)),
    };
    expect(overwritesYours(renamed, edited)).toEqual(['ours']);
    // So does giving it other answers, which its script no longer matches; moving where one goes does not.
    const rewired = {
      ...edited,
      nodes: edited.nodes.map((node) =>
        node.id === 'ours' && node.kind !== 'limit' ? { ...node, next: { maybe: 'ticket', [NOT_SURE]: 'hold' } } : node,
      ),
    };
    expect(overwritesYours(rewired, edited)).toEqual(['ours']);
    const moved = {
      ...edited,
      nodes: edited.nodes.map((node) =>
        node.id === 'ours' && node.kind !== 'limit' ? { ...node, next: { yes: 'hold', no: 'drop', [NOT_SURE]: 'hold' } } : node,
      ),
    };
    expect(overwritesYours(moved, edited)).toEqual([]);
  });

  it('is refused, saying why, when it is too long or does not parse: it would answer "not sure" for every item', () => {
    expect(() => stampScripts(withScript(FLOW_GRAPH, 'return ('), null, you, true)).toThrow(
      /step ours's script does not parse: /,
    );
    expect(() =>
      stampScripts(withScript(FLOW_GRAPH, `return 'yes' // ${'x'.repeat(8000)}`), null, claude, false),
    ).toThrow("step ours's script is over 8000 characters");
    // Checking it runs none of it.
    expect(config(stampScripts(withScript(FLOW_GRAPH, 'for (;;) {}'), null, you, true))).toMatchObject({
      script: 'for (;;) {}',
    });
  });

  it('leaves the built-ins and rules alone', () => {
    const graph: IntakeGraph = {
      sources: [],
      nodes: [
        {
          id: 'b',
          kind: 'function',
          name: 'Dedupe',
          config: { builtin: 'dedupe' },
          next: {},
        },
      ],
    };
    expect(stampScripts(graph, null, you, true)).toEqual(graph);
  });
});

describe('a script diff', () => {
  it('marks the lines taken out and put in, in order', () => {
    expect(scriptDiff('const a = 1;\nreturn "yes";', 'const a = 1;\nconst b = 2;\nreturn "no";')).toEqual([
      '  const a = 1;',
      '- return "yes";',
      '+ const b = 2;',
      '+ return "no";',
    ]);
    expect(scriptDiff('', 'return "yes"')).toEqual(['+ return "yes"']);
    expect(scriptDiff('same', 'same')).toEqual(['  same']);
  });
});

describe('a change to a script, replayed', () => {
  let db: DatabaseSync;
  let clock: FakeClock;
  let store: IntakeStore;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    insertFlowBoard(db);
    clock = createFakeClock(new Date('2026-11-29T09:00:00Z'));
    store = createIntakeStore(db, clock);
  });

  afterEach(() => db.close());

  it('shows its diff from the script you kept, and what it answers for the last items', async () => {
    const kept = stampScripts(FLOW_GRAPH, null, { kind: 'user' }, true);
    const flow = store.create('fb', 'Errors', kept, { kind: 'user' });
    for (const body of ['from @acme/ui', 'from left-pad']) {
      clock.advance(1);
      const added = store.addItem(flow.id, 'hook', {
        title: body,
        body,
        from: 'x',
        link: null,
        fields: {},
      });
      store.endItem(added.id, 'held', 'hold', 'ended');
    }
    const proposed = stampScripts(
      withScript(kept, `return item.body.includes('left-pad') ? 'yes' : 'no'`),
      kept,
      { kind: 'agent', sessionId: 's', name: 'Claude' },
      false,
    );
    const dry = createIntakeDryRunner(createIntakeDeciders({ history: store, now: () => clock.now() }), clock);
    const replay = await replayChange(store, dry, flow, proposed);
    expect(replay.scripts).toEqual([
      {
        nodeId: 'ours',
        name: 'Our package?',
        diff: [
          `- return item.body.includes('@acme/') ? 'yes' : 'no'`,
          `+ return item.body.includes('left-pad') ? 'yes' : 'no'`,
        ],
        tried: [
          {
            itemId: expect.any(String),
            title: 'from left-pad',
            answer: 'yes',
            reason: 'its script answered yes',
          },
          {
            itemId: expect.any(String),
            title: 'from @acme/ui',
            answer: 'no',
            reason: 'its script answered no',
          },
        ],
      },
    ]);
    expect(replay.changed).toHaveLength(2);
    // A change that leaves every script as it is carries none.
    expect((await replayChange(store, dry, flow, kept)).scripts).toBeUndefined();
    // An item the daemon couldn't run it on has no answer: the step would fail, and hold it.
    const trial = createScriptTrial(flow, withScript(kept, 'return ('), createScriptBudget());
    await trial.tryOn(store.item(store.items(flow.id, { status: 'held', limit: 1 })[0]!.id)!);
    const [unrun] = trial.changes();
    expect(unrun!.tried).toEqual([
      {
        itemId: expect.any(String),
        title: 'from left-pad',
        answer: null,
        reason: expect.stringMatching(/^its script does not parse/),
      },
    ]);
  });

  it('stops running scripts once its runs are used up, and counts what it did not try', async () => {
    const kept = stampScripts(FLOW_GRAPH, null, { kind: 'user' }, true);
    const flow = store.create('fb', 'Errors', kept, { kind: 'user' });
    for (const title of ['oldest', 'middle', 'newest']) {
      clock.advance(1);
      const added = store.addItem(flow.id, 'hook', { title, body: 'from left-pad', from: 'x', link: null, fields: {} });
      store.endItem(added.id, 'held', 'hold', 'ended');
    }
    const proposed = withScript(kept, `return item.body.includes('left-pad') ? 'yes' : 'no'`);
    const dry = createIntakeDryRunner(createIntakeDeciders({ history: store, now: () => clock.now() }), clock);
    // An item takes three runs: through the flow as it is, through the change, and the script's own try.
    const replay = await replayChange(store, dry, flow, proposed, undefined, createScriptBudget(4));
    expect(replay).toMatchObject({ items: 3, unreplayed: 2, scriptsCutShort: true });
    expect(replay.changed.map((each) => each.title)).toEqual(['newest']);
    expect(replay.scripts![0]).toMatchObject({ tried: [{ title: 'newest', answer: 'yes' }], untried: 2 });

    // Asked only for a step's answers, an item takes one run: through the change.
    const tallied = await replayChange(store, dry, flow, proposed, proposed.nodes.find((node) => node.kind === 'function')!.id, createScriptBudget(3));
    expect(tallied).toMatchObject({ items: 3, changed: [], answers: { yes: 3 } });
    expect(tallied).not.toHaveProperty('scriptsCutShort');
    expect(tallied).not.toHaveProperty('scripts');

    const whole = await replayChange(store, dry, flow, proposed, undefined, createScriptBudget(9));
    expect(whole.changed).toHaveLength(3);
    expect(whole).not.toHaveProperty('unreplayed');
    expect(whole).not.toHaveProperty('scriptsCutShort');
    expect(whole.scripts![0]).not.toHaveProperty('untried');
  });

  it('gives a replay no more runs once its time is up', () => {
    let now = 0;
    const budget = createScriptBudget(10, 100, () => now);
    expect([budget.take(), budget.refused]).toEqual([true, false]);
    now = 100;
    expect([budget.take(), budget.refused]).toEqual([false, true]);
  });
});
