// A script step (ADR-0029): a function node whose config holds a small script instead of a built-in. The script is the
// body of a function of the item and the node's answers, and returns one of the answers. It runs shut away: in a
// process of its own, with a hard heap limit, and inside that in a `vm` context that holds only plain JavaScript (no
// require, process, fetch, timers or console, no buffers or typed arrays, and no code made from strings). Anything it
// gives back but one of the answers, its error or its run past the time limit answers "not sure". What the daemon
// couldn't do (start the process, say) fails the step instead, and the item is held.
//
// `vm` alone is no boundary: it shares the process's heap and event loop, and one object of the process's own reached
// from inside (a host function's `constructor`, say) is a way out to everything the process can do. So the context is
// given no object of the process's: only strings, parsed inside it, and functions compiled in it. The process is the
// boundary for time and memory: its heap is capped, and it is killed when the script overruns, whatever the script
// does. A worker thread is no such boundary: its heap limit is soft, so one huge allocation (an array that turns sparse
// as it fills, say) goes past it, and when V8 then gives up it aborts the whole process, which would be the daemon.
// Neither guards against a flaw in V8 or Node that lets code out of a context; the process has the daemon's rights
// then (its files and network), though not its environment variables.
import { spawn } from 'node:child_process';
import vm from 'node:vm';
import type { IntakeDecision } from './intake-engine.ts';
import { isObject } from './json.ts';
import { invalidParams } from './params.ts';
import type {
  IntakeDeciderNode,
  IntakeFlow,
  IntakeGraph,
  IntakeItem,
  IntakeScriptAuthor,
  IntakeScriptChange,
  IntakeScriptTry,
  Who,
} from './protocol.ts';
import { findSecret, secretShape } from './secret-shapes.ts';
import { errorMessage } from './text-words.ts';

/** How long a script may run on one item. */
export const SCRIPT_TIME_LIMIT_MS = 50;
/** The script's heap, in MB. */
const SCRIPT_MEMORY_MB = 32;
/** A script's longest source, in characters. */
const MAX_SCRIPT_LENGTH = 8000;
/** What a script step answers when its script gave none of its answers, failed or ran out of time. */
export const NOT_SURE = 'not sure';
/** How long its process may take to start and stop around the script's own time, before it is killed. */
const PROCESS_GRACE_MS = 2000;
/** The most of what its process says that the daemon keeps: its answer, or why there is none, and its last words. */
const MAX_OUTPUT = 4096;
/**
 * How far past its memory cap a run may grow its process's peak resident memory before it counts as out of memory: the
 * heap's young generation, code and the collector's own working room are outside the cap. V8's own heap figures catch
 * what stays on the heap; this catches the rest.
 */
const PEAK_SLACK = 1.5;

/** The item as a script reads it: plain data, a copy. */
export interface ScriptItem {
  title: string;
  body: string;
  from: string;
  link: string | null;
  /** The kind of source it came in by. */
  source: string | null;
  receivedAt: string;
  fields: Record<string, unknown>;
}

/**
 * One run: the script's answer, or why there is none. `fault` marks what the script didn't cause (its process didn't
 * start, or its source can't be run): no answer of the script's, so its step fails rather than answering "not sure".
 */
export type ScriptRun = { ok: true; answer: string } | { ok: false; reason: string; fault?: true };

export interface ScriptRunOptions {
  timeoutMs?: number;
  memoryMb?: number;
  /** Aborted when the step is let go of: the process is killed then. */
  signal?: AbortSignal;
}

// The process's own code, run by `node -e` (the daemon's executable, as Node), with the run's input as JSON on its
// stdin. It builds a context on an object with no prototype, so nothing in it leads back to the process's realm; it
// hands in only strings; it compiles the script as a function in the context and calls it from a harness compiled
// there too, under the vm's time limit, with the microtasks the script queues run inside that limit. What it writes to
// its stdout, clipped, is a string the harness made: "A" and the answer, "T" and the type of a non-string, "E" and an
// error's message, or "O" for a run past the limit; or its own, "P" and why the script does not parse, "M" for a run
// whose memory went past the cap, or "F" and what failed around it.
//
// V8 lets one large allocation through past the heap limit (up to a few times the cap), so after the run the process
// reads two measures, and a run over either ran out of memory, whatever it answered: V8's heap past its limit (a block
// it let through and still holds), or the process's peak resident memory grown by more than one and a half times the
// cap (memory outside the heap, or a block let through and already collected). One that V8 stops aborts the process,
// and the daemon reads that from its last words.
//
// Only a primitive string leaves the harness: it takes the String it needs before the script runs, and catches
// whatever the script throws, even from a getter or a toString of its own. Anything else that comes out of the context
// is never read, not even a property: a Proxy's trap would be the script running outside the time limit. Only an
// error of Node's own is, by a property set on it as data.
const PROCESS_SOURCE = `
const { types } = require('node:util');
const v8 = require('node:v8');
const vm = require('node:vm');
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const { source, input, answers, timeoutMs, memoryMb } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const out = run(source, input, answers, timeoutMs, memoryMb);
  process.stdout.write(out.length > ${MAX_OUTPUT} ? out.slice(0, ${MAX_OUTPUT}) : out);
});
const OFF_HEAP = \`for (const name of ['ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Atomics', 'WebAssembly', 'console',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']) delete globalThis[name];\`;
const HARNESS = \`(function () {
  'use strict';
  const text = String, fn = globalThis.__fn, item = JSON.parse(globalThis.__input), answers = JSON.parse(globalThis.__answers);
  delete globalThis.__fn; delete globalThis.__input; delete globalThis.__answers;
  try {
    let result;
    try {
      result = fn(item, answers);
    } catch (error) {
      let message = 'it threw';
      try {
        const said = error !== null && (typeof error === 'object' || typeof error === 'function') ? error.message : error;
        if (typeof said === 'string') message = said;
        else if (said !== undefined && said !== null && typeof said !== 'object' && typeof said !== 'function') message = text(said);
      } catch {}
      return 'E' + message;
    }
    return typeof result === 'string' ? 'A' + result : 'T' + (result === null ? 'null' : typeof result);
  } catch {
    return 'Eit threw';
  }
})()\`;
// An error of Node's own, by a property it set as data: never a getter, never a Proxy, which isNativeError refuses.
const own = (error, key) => {
  if (!types.isNativeError(error)) return undefined;
  const value = Object.getOwnPropertyDescriptor(error, key)?.value;
  return typeof value === 'string' ? value : undefined;
};
function run(source, input, answers, timeoutMs, memoryMb) {
let out;
const peakBefore = process.resourceUsage().maxRSS;
try {
  const sandbox = Object.create(null);
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  vm.runInContext(OFF_HEAP, context);
  sandbox.__input = input;
  sandbox.__answers = answers;
  try {
    sandbox.__fn = vm.compileFunction(source, ['item', 'answers'], { parsingContext: context, filename: 'step.js' });
  } catch (error) {
    out = 'P' + (own(error, 'message') ?? 'a syntax error');
  }
  if (out === undefined) {
    const result = new vm.Script(HARNESS, { filename: 'harness.js' }).runInContext(context, { timeout: timeoutMs, breakOnSigint: false });
    // The harness always returns a string, so no result means the run was cut short without a throw. A worker's soft
    // heap limit did that inside one native call; under a process's hard limit V8 aborts instead, so this is a guard.
    out = typeof result === 'string' ? result : 'M';
  }
} catch (error) {
  out = own(error, 'code') === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'O' : 'F' + (own(error, 'message') ?? 'it stopped short');
}
// Read before anything could collect what the run left: a heap past its limit is one V8 let through.
const heap = v8.getHeapStatistics();
// maxRSS is in kB.
const grew = (process.resourceUsage().maxRSS - peakBefore) / 1024;
const over = heap.total_heap_size > heap.heap_size_limit || grew > memoryMb * ${PEAK_SLACK};
return out[0] !== 'P' && out[0] !== 'F' && over ? 'M' : out;
}
`;

const clip = (text: string, length = 160) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/** What the daemon could not do, which no answer of the script's covers. */
const fault = (reason: string): ScriptRun => ({ ok: false, reason, fault: true });
const couldNotRun = (why: string) => fault(`the daemon could not run its script: ${clip(why)}`);

/** A type the script gave back, as a reason says it. */
const typeText = (type: string) =>
  type === 'undefined' ? 'nothing' : type === 'null' ? 'null' : type === 'object' ? 'an object' : `a ${type}`;

const outOfMemory = (memoryMb: number): ScriptRun => ({ ok: false, reason: `it ran out of memory (${memoryMb} MB)` });

/**
 * What V8 writes as it aborts a process that ran out of heap: past its limit, or an array or string grown past the
 * most it can hold.
 */
const HEAP_ABORT = /heap out of memory|Reached heap limit|invalid size error|process out of memory/i;

/** What the process said, as a run: an answer, or why there is none. */
export function readOut(
  out: unknown,
  answers: readonly string[],
  timeoutMs: number,
  memoryMb: number = SCRIPT_MEMORY_MB,
): ScriptRun {
  if (typeof out !== 'string' || out === '') return couldNotRun('its process said nothing it could read');
  const rest = out.slice(1);
  switch (out[0]) {
    case 'A':
      return answers.includes(rest)
        ? { ok: true, answer: rest }
        : {
            ok: false,
            reason: `it gave back "${clip(rest, 60)}", none of ${answers.join(', ')}`,
          };
    case 'T':
      return {
        ok: false,
        reason: `it gave back ${typeText(rest)}, not one of its answers`,
      };
    case 'O':
      return { ok: false, reason: `it ran past ${timeoutMs} ms` };
    case 'M':
      return outOfMemory(memoryMb);
    case 'E':
      return { ok: false, reason: `it failed: ${clip(rest)}` };
    case 'P':
      return fault(`its script does not parse: ${clip(rest)}`);
    case 'F':
      return couldNotRun(rest);
    default:
      return couldNotRun('its process said nothing it could read');
  }
}

/** Why `source` can't be a script step's, if it can't: too long, or not a function body that parses. It is not run. */
function scriptProblem(source: string): string | undefined {
  if (source.length > MAX_SCRIPT_LENGTH) return `is over ${MAX_SCRIPT_LENGTH} characters`;
  try {
    vm.compileFunction(source, ['item', 'answers']);
    return undefined;
  } catch (error) {
    return `does not parse: ${clip(errorMessage(error))}`;
  }
}

/**
 * Runs `source` on `item` in a process of its own, as the body of a function of `item` and `answers`: its answer, or
 * why it gave none. A process that runs past the time limit (and the grace to start and stop) or is aborted is killed;
 * one whose script runs out of memory ends itself. A process that takes the whole grace is the daemon's fault, not the
 * script's: the script's own time is cut by the vm, whatever it does.
 */
export function runIntakeScript(
  source: string,
  item: ScriptItem,
  answers: readonly string[],
  options: ScriptRunOptions = {},
): Promise<ScriptRun> {
  const timeoutMs = options.timeoutMs ?? SCRIPT_TIME_LIMIT_MS;
  const memoryMb = options.memoryMb ?? SCRIPT_MEMORY_MB;
  if (source.length > MAX_SCRIPT_LENGTH)
    return Promise.resolve(fault(`its script is over ${MAX_SCRIPT_LENGTH} characters`));
  if (options.signal?.aborted) return Promise.resolve(fault('it was stopped'));
  return new Promise((resolve) => {
    // The daemon's own executable, as Node (it is Electron in the app), with nothing of the daemon's: none of its flags
    // or environment, and its output kept from the daemon's. The young generation is kept small, as it is outside the
    // cap.
    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${memoryMb}`, '--max-semi-space-size=1', '-e', PROCESS_SOURCE],
      { env: { ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    let out = '';
    let lastWords = '';
    let done = false;
    const finish = (run: ScriptRun) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resolve(run);
    };
    const timer = setTimeout(
      () => finish(couldNotRun(`its process took over ${timeoutMs + PROCESS_GRACE_MS} ms to start and stop`)),
      timeoutMs + PROCESS_GRACE_MS,
    );
    const abort = () => finish(fault('it was stopped'));
    options.signal?.addEventListener('abort', abort, { once: true });
    // Kept to their first few kB, whatever comes: the daemon's heap holds no more of a run than that.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (out.length < MAX_OUTPUT) out += chunk.slice(0, MAX_OUTPUT - out.length);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (lastWords.length < MAX_OUTPUT) lastWords += chunk.slice(0, MAX_OUTPUT - lastWords.length);
    });
    // A pipe that breaks as the process dies is no error of the daemon's: the process's close says what happened.
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', () => {});
    child.on('error', (error) => finish(couldNotRun(error.message)));
    child.on('close', () =>
      finish(
        out !== ''
          ? readOut(out, answers, timeoutMs, memoryMb)
          : HEAP_ABORT.test(lastWords)
            ? outOfMemory(memoryMb)
            : couldNotRun('its process stopped without an answer'),
      ),
    );
    child.stdin.end(JSON.stringify({ source, input: JSON.stringify(item), answers: JSON.stringify(answers), timeoutMs, memoryMb }));
  });
}

/** A node's script, if it is a script step: a function node whose config's `script` is a string. */
export const scriptOf = (node: { kind: string; config: Record<string, unknown> }): string | undefined =>
  node.kind === 'function' && typeof node.config.script === 'string' ? node.config.script : undefined;

/** The item as its script reads it. */
function scriptItem(item: IntakeItem, flow: IntakeFlow): ScriptItem {
  const source = flow.graph.sources.find((each) => each.id === item.sourceId)?.kind ?? null;
  return {
    title: item.title,
    body: item.body,
    from: item.from,
    link: item.link,
    source,
    receivedAt: item.receivedAt,
    fields: item.fields,
  };
}

/** The answers a script may give: the node's lines out, less "not sure", which is its own when it gives none. */
const scriptAnswers = (node: Pick<IntakeDeciderNode, 'next'>): string[] =>
  Object.keys(node.next).filter((answer) => answer !== NOT_SURE);

/**
 * A script step's answer for one item: the script's, or "not sure" and why. What the daemon couldn't do throws: the
 * step fails, and the item is held rather than sent down "not sure" for a fault of the script's it never made.
 */
export async function decideScript(
  node: IntakeDeciderNode,
  item: IntakeItem,
  flow: IntakeFlow,
  options: ScriptRunOptions = {},
): Promise<IntakeDecision> {
  const source = scriptOf(node);
  if (source === undefined) throw new Error('it has no script');
  const run = await runIntakeScript(source, scriptItem(item, flow), scriptAnswers(node), options);
  if (!run.ok && run.fault === true) throw new Error(run.reason);
  return run.ok
    ? { answer: run.answer, reason: `its script answered ${run.answer}` }
    : { answer: NOT_SURE, reason: `not sure: ${run.reason}` };
}

/** Who wrote a script, as the node keeps it. */
const authorOf = (who: Who): IntakeScriptAuthor => (who.kind === 'user' ? 'you' : 'claude');

/**
 * A step's config as it came in, without its `keptScript` when that looks like it holds a secret. That setting is never
 * the caller's (`stampScripts`), so a step sent back with only its script cleaned isn't refused for it, nor kept with it.
 */
export function withoutKeptSecret(kind: string, config: unknown): unknown {
  if (!isObject(config) || scriptOf({ kind, config }) === undefined || findSecret(config.keptScript) === undefined) return config;
  const rest = { ...config };
  delete rest.keptScript;
  return rest;
}

/**
 * `graph` with each script step's authorship as `who` changes it from `before`: a script changed (or new) is the
 * changer's, one left as it was keeps its author. `keptScript` is the script as the user last kept it: the one saved,
 * when `keep` (the user saves it, or applies a change), else what it was, unless that looks like it holds a secret: it
 * would be in the new version too, and refused as the user applies it. Neither is the caller's to set. A script
 * that is too long or doesn't parse is refused, saying why, rather than saved to answer "not sure" for every item.
 */
export function stampScripts(
  graph: IntakeGraph,
  before: IntakeGraph | null,
  who: Who,
  keep: boolean,
): IntakeGraph {
  const prior = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
  return {
    sources: graph.sources,
    nodes: graph.nodes.map((node) => {
      const script = scriptOf(node);
      if (script === undefined) return node;
      const problem = scriptProblem(script);
      if (problem !== undefined) throw invalidParams(`step ${node.id}'s script ${problem}`);
      const config = { ...node.config };
      delete config.authoredBy;
      delete config.keptScript;
      const was = prior.get(node.id);
      const wasScript = was === undefined ? undefined : scriptOf(was);
      const authoredBy =
        wasScript === script && typeof was?.config.authoredBy === 'string' ? was.config.authoredBy : authorOf(who);
      const wasKept = typeof was?.config.keptScript === 'string' ? was.config.keptScript : undefined;
      const keptScript = keep ? script : wasKept === undefined || secretShape(wasKept) !== undefined ? undefined : wasKept;
      return {
        ...node,
        config: {
          ...config,
          authoredBy,
          ...(keptScript === undefined ? {} : { keptScript }),
        },
      };
    }),
  };
}

/** A decider's answers, in a form two can be compared by. */
const answersOf = (node: IntakeGraph['nodes'][number]) =>
  node.kind === 'outcome' || node.kind === 'limit' ? '' : Object.keys(node.next).sort().join('\n');

/**
 * The ids of `before`'s script steps that the user wrote and `graph` overwrites: changes the script of, takes out
 * (or puts back under a new id, or as another kind), or gives other answers, which the script's no longer match.
 */
export function overwritesYours(graph: IntakeGraph, before: IntakeGraph): string[] {
  const next = new Map(graph.nodes.map((node) => [node.id, node]));
  return before.nodes
    .filter((node) => scriptOf(node) !== undefined && node.config.authoredBy === 'you')
    .filter((node) => {
      const after = next.get(node.id);
      return after === undefined || scriptOf(after) !== scriptOf(node) || answersOf(after) !== answersOf(node);
    })
    .map((node) => node.id);
}

/** The script a change to a step is shown against: as the user last kept it, else as it is. */
const diffBase = (node: { kind: string; config: Record<string, unknown> } | undefined): string =>
  node === undefined
    ? ''
    : typeof node.config.keptScript === 'string'
      ? node.config.keptScript
      : (scriptOf(node) ?? '');

/**
 * The diff a change to a step's script is shown with. It is kept with the change and read by agents, so an old script
 * that looks like it holds a secret is not in it: one line says so, and the new script is shown whole.
 */
function changeDiff(before: string, after: string): string[] {
  const shape = secretShape(before);
  if (shape === undefined) return scriptDiff(before, after);
  return [`- (the old script isn't shown: it looks like it holds ${shape})`, ...scriptDiff('', after)];
}

/** The most lines a diff compares; past that, the rest is shown as all taken out and all put in. */
const MAX_DIFF_LINES = 400;

/**
 * A line diff from `before` to `after`: each line of either, marked "  " when both have it, "- " when only `before`
 * does and "+ " when only `after` does, in order.
 */
export function scriptDiff(before: string, after: string): string[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES)
    return [...a.map((line) => `- ${line}`), ...b.map((line) => `+ ${line}`)];
  // The longest common run of lines, from the end, then a walk from the start.
  const common: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`);
      i++;
      j++;
    } else if (common[i + 1]![j]! >= common[i]![j + 1]!) {
      lines.push(`- ${a[i]}`);
      i++;
    } else {
      lines.push(`+ ${b[j]}`);
      j++;
    }
  }
  for (; i < a.length; i++) lines.push(`- ${a[i]}`);
  for (; j < b.length; j++) lines.push(`+ ${b[j]}`);
  return lines;
}

/** What one replay may spend on running scripts, each run a process of its own: this many runs, or this long. */
const REPLAY_SCRIPT_RUNS = 200;
const REPLAY_SCRIPT_MS = 10_000;

/** The script runs one replay has left, shared by all it runs a script for. */
export interface ScriptBudget {
  /** Takes one run: false when the runs or the time are used up, and the script must not be run. */
  take(): boolean;
  /** Whether a run was refused. */
  readonly refused: boolean;
}

export function createScriptBudget(runs = REPLAY_SCRIPT_RUNS, ms = REPLAY_SCRIPT_MS, now: () => number = () => performance.now()): ScriptBudget {
  const until = now() + ms;
  let left = runs;
  let refused = false;
  return {
    take() {
      if (left <= 0 || now() >= until) {
        refused = true;
        return false;
      }
      left--;
      return true;
    },
    get refused() {
      return refused;
    },
  };
}

/**
 * Tries the script steps `graph` writes or rewrites against `flow` as it is, an item at a time (`tryOn`), each run
 * taken from `budget`. `changes` gives each step with its diff from the script as the user last kept it, what it
 * answered, run on `graph`, and how many items it was not tried on once the budget was used up. An item the daemon
 * couldn't run it on has no answer, and the reason the step would fail with.
 */
export function createScriptTrial(flow: IntakeFlow, graph: IntakeGraph, budget: ScriptBudget) {
  const now = new Map(flow.graph.nodes.map((node) => [node.id, node]));
  const proposed: IntakeFlow = { ...flow, graph };
  const steps = graph.nodes.flatMap((node) => {
    if (node.kind === 'outcome' || node.kind === 'limit') return [];
    const script = scriptOf(node);
    const was = now.get(node.id);
    if (script === undefined || (was !== undefined && scriptOf(was) === script)) return [];
    return [{ node, diff: changeDiff(diffBase(was), script), tried: [] as IntakeScriptTry[], untried: 0 }];
  });
  return {
    async tryOn(item: IntakeItem): Promise<void> {
      for (const step of steps) {
        if (!budget.take()) {
          step.untried++;
          continue;
        }
        const { answer, reason } = await decideScript(step.node, item, proposed).catch((error: unknown) => ({
          answer: null,
          reason: errorMessage(error),
        }));
        step.tried.push({ itemId: item.id, title: item.title, answer, reason });
      }
    },
    changes: (): IntakeScriptChange[] =>
      steps.map(({ node, diff, tried, untried }) => ({ nodeId: node.id, name: node.name, diff, tried, ...(untried === 0 ? {} : { untried }) })),
  };
}
