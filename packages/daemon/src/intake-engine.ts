// The intake engine (ADR-0029): runs each item a source put into a flow from node to node, one item at a time in each
// flow, until it ends at an outcome; every step goes in the item's trail with its answer and why. What a decider or an
// outcome does is not the engine's to know: each kind registers a handler, and a kind with none holds the item.
import type { Clock } from './clock.ts';
import { intakeItemInput, trailReason, type IntakeStore } from './intake-flows.ts';
import { goesOnFrom, type IntakeHoldBack } from './intake-held.ts';
import { limitRoom, type IntakeLimitRoom } from './intake-limits.ts';
import { IntakeStepFailed, QUICK_AGENT_WHY, ranOutOfTime } from './intake-step-failed.ts';
import {
  MAX_INTAKE_NODES,
  MAX_INTAKE_WAITING,
  type DaemonEvent,
  type IntakeDeciderKind,
  type IntakeDeciderNode,
  type IntakeFlow,
  type IntakeGraph,
  type IntakeItem,
  type IntakeItemInput,
  type IntakeItemSummary,
  type IntakeLimitNode,
  type IntakeOutcomeKind,
  type IntakeOutcomeNode,
} from './protocol.ts';
import { ago } from './text-words.ts';

/** A decider's answer for one item: the line it goes out on, why, and what the step cost in dollars if it called a model. */
export interface IntakeDecision {
  answer: string;
  reason: string;
  cost?: number;
}

export interface IntakeDecideContext {
  /** The flow at the version the item runs on. */
  flow: IntakeFlow;
  /** Aborted when the step runs out of time, or the flow stops running: let go of the work then. */
  signal: AbortSignal;
}

/**
 * What runs one kind of decider node. The item is a stranger's text: a decider reads it as data and never puts it into
 * a command, or into a prompt but as quoted material.
 */
export interface IntakeDecider {
  decide(node: IntakeDeciderNode, item: IntakeItem, context: IntakeDecideContext): IntakeDecision | Promise<IntakeDecision>;
  /** How long a step at `node` may take, when that is not the walk's own limit: a model's step sets its own. */
  timeoutMs?(node: IntakeDeciderNode): number;
}

/** The outcomes that start or send something, which can't be called back once asked for. */
const STARTS_WORK: ReadonlySet<IntakeOutcomeKind> = new Set<IntakeOutcomeKind>(['huddle', 'queue', 'agent', 'message']);

export interface IntakeOutcomeInput {
  flow: IntakeFlow;
  item: IntakeItem;
  /** The outcome node the item reached; null when the flow holds it itself, as a step could not go on. */
  node: IntakeOutcomeNode | null;
  /** Why the item came here: the last step's reason, or why the flow holds it. */
  reason: string;
  /** What held the item back at this step and the user let it past since: that lets it by, and nothing else does. */
  letPast: readonly IntakeHoldBack[];
  /** Aborted when the outcome runs out of time, or the flow stops running: let go of the work then. */
  signal: AbortSignal;
}

/**
 * Where an outcome left the item, and why; for one routed, the agent it started (`agent`, a session id) or the queue
 * job it became (`job`): the slots the item holds at limits are held through them until their events free them. `heldBack`
 * says which cap or hold held it, for the user to let it past that one; a step that failed has none.
 */
export interface IntakeOutcomeResult {
  status: 'routed' | 'held' | 'dropped';
  reason: string;
  agent?: string;
  job?: string;
  heldBack?: IntakeHoldBack;
}

/**
 * Thrown by an outcome whose destination is gone, or was never picked: a zone, a queue, an agent. The item is not held
 * or dropped but stuck: it waits at the step that sent it there, saying why, until the flow is saved again.
 */
export class IntakeDestinationGone extends Error {}

/** The steps a stuck item runs again as it goes on: pure ones, whose rows the save may have changed. */
const ASKS_AGAIN: ReadonlySet<IntakeDeciderKind> = new Set(['rule', 'router']);

/** What one kind of outcome does with an item that reached it: a huddle's starts one, a queue's adds a job. */
export type IntakeOutcomeHandler = (input: IntakeOutcomeInput) => IntakeOutcomeResult | Promise<IntakeOutcomeResult>;

export type IntakeDeciders = Partial<Record<IntakeDeciderKind, IntakeDecider>>;
export type IntakeOutcomes = Partial<Record<IntakeOutcomeKind, IntakeOutcomeHandler>>;

/** How long one decider or outcome step may take before the item is held. */
const INTAKE_STEP_TIMEOUT_MS = 60_000;
const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** A step as the walk took it, for its trail. */
export interface IntakeWalkStep {
  node: IntakeDeciderNode;
  /** The answer, or null for a step that failed. */
  answer: string | null;
  reason: string;
  at: number;
  ms: number;
  cost: number | null;
}

/** Where a walk ended: at an outcome node, at a full limit it waits at, or held by the flow, saying why. */
export type IntakeWalkEnd = { kind: 'outcome'; node: IntakeOutcomeNode } | { kind: 'wait'; node: IntakeLimitNode } | { kind: 'hold'; reason: string };

export interface IntakeWalkOptions {
  /** The flow at the version the item runs on. */
  flow: IntakeFlow;
  item: IntakeItem;
  /** The node the walk starts at. */
  from: string;
  deciders: IntakeDeciders;
  clock: Clock;
  stepTimeoutMs?: number;
  /** Aborted when the flow stops running: the walk ends with no end then, leaving the item where it was. */
  signal: AbortSignal;
  /** Called after each decider step, with the node it goes to next (null when the step failed). */
  onStep(step: IntakeWalkStep, to: string | null): void;
  /**
   * At a limit: true when it let the item through (a slot taken, the item moved on), false when the item waits there.
   * A dry run has none, and passes every limit.
   */
  limit?(node: IntakeLimitNode): boolean;
}

/** Why an item that may have a huddle or a job already is held. What to do comes first: a board cuts a long reason short. */
const checkFirst = (why: string) => `it may have been routed: check first (${why})`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Runs a step's work with a signal of its own, aborted when the work overruns `limit` or `outer` aborts. The promise
 * rejects then too, so work that pays no heed to its signal holds up neither the item past its time nor the engine as
 * it stops.
 */
/** A step that ran past its time: its work may still finish, and do what it does, after the item has moved on. */
class Overrun extends Error {}

async function guarded<T>(work: (signal: AbortSignal) => T | Promise<T>, clock: Clock, limit: number, outer: AbortSignal): Promise<T> {
  const step = new AbortController();
  let stop = () => {};
  let cancel = () => {};
  const overrun = new Promise<never>((_, reject) => {
    cancel = clock.setTimer(() => {
      step.abort();
      reject(new Overrun(ranOutOfTime(`${Math.round(limit / 1000)} s`)));
    }, limit);
    stop = () => {
      step.abort();
      reject(new Error('the flow stopped running'));
    };
  });
  outer.addEventListener('abort', stop, { once: true });
  if (outer.aborted) stop();
  try {
    return await Promise.race([Promise.resolve().then(() => work(step.signal)), overrun]);
  } finally {
    cancel();
    outer.removeEventListener('abort', stop);
  }
}

/** Runs one decider step under its time limit; a decider that throws, answers nothing or overruns fails the step. */
async function decideStep(
  node: IntakeDeciderNode,
  options: IntakeWalkOptions,
): Promise<{ ok: true; decision: IntakeDecision } | { ok: false; reason: string; cost?: number }> {
  const decider = options.deciders[node.kind];
  if (decider === undefined) return { ok: false, reason: `no ${node.kind} step runs here yet` };
  const limit = decider.timeoutMs?.(node) ?? options.stepTimeoutMs ?? INTAKE_STEP_TIMEOUT_MS;
  try {
    const decision = await guarded((signal) => decider.decide(node, options.item, { flow: options.flow, signal }), options.clock, limit, options.signal);
    if (decision === null || typeof decision !== 'object' || typeof decision.answer !== 'string' || typeof decision.reason !== 'string') {
      return { ok: false, reason: 'it gave no answer' };
    }
    const cost = decision.cost;
    if (cost !== undefined && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0)) return { ok: false, reason: 'it gave a cost that is no amount' };
    return { ok: true, decision };
  } catch (error) {
    const spent = error instanceof IntakeStepFailed && typeof error.cost === 'number' && Number.isFinite(error.cost) && error.cost >= 0 ? error.cost : undefined;
    return { ok: false, reason: message(error), ...(spent === undefined ? {} : { cost: spent }) };
  }
}

/**
 * Walks an item through a flow's deciders from `from` until it reaches an outcome node, which it does not run: the
 * caller does, or (for a dry run) only shows it. Each step is told to `onStep` as it ends. Returns undefined when
 * `signal` was aborted, with the item left at the last node it reached.
 */
export async function walkIntake(options: IntakeWalkOptions): Promise<IntakeWalkEnd | undefined> {
  const { flow, clock, signal } = options;
  const byId = new Map(flow.graph.nodes.map((node) => [node.id, node]));
  let at = options.from;
  // The graph has no loop, so a walk takes at most one step per node; the cap guards against a graph that slipped by.
  for (let steps = 0; steps <= MAX_INTAKE_NODES; steps++) {
    const node = byId.get(at);
    if (node === undefined) return { kind: 'hold', reason: `the flow has no step ${at}` };
    if (node.kind === 'outcome') return { kind: 'outcome', node };
    if (node.kind === 'limit') {
      if (options.limit !== undefined && !options.limit(node)) return { kind: 'wait', node };
      at = node.next;
      continue;
    }
    const started = clock.now();
    const result = await decideStep(node, options);
    if (signal.aborted) return undefined;
    const ms = clock.now() - started;
    if (!result.ok) {
      const reason = trailReason(`${node.name} could not decide: ${result.reason}`);
      options.onStep({ node, answer: null, reason, at: started, ms, cost: result.cost ?? null }, null);
      return { kind: 'hold', reason };
    }
    const { answer } = result.decision;
    const to = Object.hasOwn(node.next, answer) ? node.next[answer] : undefined;
    const reason = trailReason(result.decision.reason);
    if (to === undefined) {
      options.onStep({ node, answer: null, reason, at: started, ms, cost: result.decision.cost ?? null }, null);
      return { kind: 'hold', reason: trailReason(`${node.name} answered "${answer}", which has no line out`) };
    }
    options.onStep({ node, answer, reason, at: started, ms, cost: result.decision.cost ?? null }, to);
    at = to;
  }
  return { kind: 'hold', reason: 'it took more steps than the flow has' };
}

export interface IntakeEngineOptions {
  store: IntakeStore;
  clock: Clock;
  deciders?: IntakeDeciders;
  outcomes?: IntakeOutcomes;
  broadcast(event: DaemonEvent): void;
  /** Told each time an item of `flowId` takes a step, which tells no client by itself: the flow's live state moved. */
  moved?(flowId: string): void;
  /** Where the engine reports a fault of its own, as distinct from an item it held. */
  log?(message: string): void;
  stepTimeoutMs?: number;
  /**
   * Whether usage pacing holds now the items that run on `flow`, which is at the version they run on: they wait, and it
   * wakes the flow by itself (`UsagePacing.holds`).
   */
  heldForUsage?(flow: IntakeFlow): boolean;
}

/** A reason headed by the hold node's tag (`config.tag`), when it has one: what the user sees first at Your approval. */
const tagged = (node: IntakeOutcomeNode | null, reason: string) => {
  const tag = typeof node?.config.tag === 'string' ? node.config.tag.trim() : '';
  return tag === '' || reason.startsWith(`⚠ ${tag}`) ? reason : `⚠ ${tag}: ${reason}`;
};
const held: IntakeOutcomeHandler = ({ node, reason }) => ({ status: 'held', reason: tagged(node, reason) });
const dropped: IntakeOutcomeHandler = ({ reason }) => ({ status: 'dropped', reason });

/** The trail's last step for an item the flow ends by itself, at no node of its graph. */
const flowStep = (outcome: 'hold' | 'drop', reason: string, at: number, ms: number) => ({
  nodeId: '',
  name: outcome === 'hold' ? 'Held by the flow' : 'Dropped by the flow',
  kind: 'outcome' as const,
  answer: outcome,
  reason,
  at,
  ms,
  cost: null,
});

export function createIntakeEngine(options: IntakeEngineOptions) {
  const { store, clock, broadcast } = options;
  const deciders = options.deciders ?? {};
  const outcomes: IntakeOutcomes = { hold: held, drop: dropped, ...options.outcomes };
  const stepTimeoutMs = options.stepTimeoutMs ?? INTAKE_STEP_TIMEOUT_MS;
  const runs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** The item each flow runs now: one going on from a limit is still at it until it passes. */
  const runningItem = new Map<string, string>();
  /** Each flow's wake for when an hour or a day of one of its full limits lets an item through again. */
  const reopens = new Map<string, () => void>();
  /**
   * Items the user sent on from a limit: each goes through it once, full or not. An item leaves it at the limit, or
   * when it ends before reaching one (the limit was taken out of its flow). Held in memory: a restart forgets it.
   */
  const sentOn = new Set<string>();
  let running = false;
  let cancelSweep = () => {};

  const told = (item: IntakeItemSummary | undefined) => {
    if (item === undefined) return;
    if (item.status !== 'waiting' && item.status !== 'running') sentOn.delete(item.id);
    broadcast({ type: 'intake.item', item });
  };

  /**
   * Ends the item at `node` (or, with none, held by the flow) as the outcome's handler decides. Its limits' slots are
   * held through the agent or job it was routed to; else freed, counting in their hours and days only if it may have
   * started something (`mayHaveRouted`, or its step overran).
   */
  async function finish(flow: IntakeFlow, item: IntakeItem, node: IntakeOutcomeNode | null, reason: string, signal: AbortSignal, mayHaveRouted = false) {
    let handler = node === null ? outcomes.hold! : outcomes[node.outcome];
    let target = node;
    if (handler === undefined) {
      reason = `nothing here does ${node!.outcome} outcomes yet`;
      [handler, target] = [outcomes.hold!, null];
    }
    const started = clock.now();
    let result: IntakeOutcomeResult;
    let mayHave = mayHaveRouted;
    try {
      result = await guarded((given) => handler({ flow, item, node: target, reason, letPast: target === null ? [] : store.letPast(item.id, target.id), signal: given }), clock, stepTimeoutMs, signal);
      if (!['routed', 'held', 'dropped'].includes(result?.status) || typeof result.reason !== 'string') throw new Error('it gave no result');
    } catch (error) {
      // The engine stopped or the flow went: the item stays where it was, and the next start holds it for the user's OK.
      if (signal.aborted) return;
      if (error instanceof IntakeDestinationGone) return stuck(item, target!, error.message, started);
      // A huddle, message or job can't be called back once asked for, so one that overran may still come: the user checks first.
      mayHave = error instanceof Overrun && target !== null && STARTS_WORK.has(target.outcome);
      result = { status: 'held', reason: mayHave ? checkFirst(message(error)) : `it could not be routed: ${message(error)}` };
    }
    const routed = result.status === 'routed';
    const through = {
      agent: routed && typeof result.agent === 'string' ? result.agent : null,
      job: routed && typeof result.job === 'string' ? result.job : null,
      counts: routed || mayHave,
      heldBack: result.status === 'held' && target !== null ? result.heldBack : undefined,
    };
    if (signal.aborted && store.item(item.id) === undefined) return;
    const outcome: IntakeOutcomeKind = target?.outcome ?? 'hold';
    const why = trailReason(result.reason) || reason;
    const ms = clock.now() - started;
    const step =
      target === null ? flowStep('hold', why, started, ms) : { nodeId: target.id, name: target.name, kind: 'outcome' as const, answer: outcome, reason: why, at: started, ms, cost: null };
    told(store.endWithStep(item.id, step, result.status, outcome, why, through));
  }

  /**
   * Lets the item through limit `node` if it has room: it takes a slot, and its trail says how long it waited. Else it
   * waits there, its turn kept, and the flow goes on to its next item.
   */
  function atLimit(flow: IntakeFlow, item: IntakeItem, onVersion: IntakeLimitNode): boolean {
    const now = clock.now();
    const node = ruling(flow, onVersion);
    const sent = sentOn.delete(item.id);
    if (!sent && !limitRoom(store, flow.id, node, now).room) {
      told(store.waitAtLimit(item.id));
      return false;
    }
    const since = item.waitingAt?.nodeId === node.id ? Date.parse(item.waitingAt.since) : now;
    const waited = ago(item.waitingAt?.since ?? '', now, 'short');
    const reason = sent
      ? `you sent it on after it waited ${waited === 'now' ? 'under a minute' : waited}`
      : since === now
        ? 'a slot was free'
        : waited === 'now'
          ? 'waited under a minute for a slot'
          : `waited ${waited} for a slot`;
    store.passLimit(item.id, flow.id, node, { nodeId: node.id, name: node.name, kind: 'limit', answer: null, reason, at: since, ms: now - since, cost: null });
    return true;
  }

  /**
   * Limit `node` of an item's version, with the counts of the flow's current version where it has the same limit: so
   * items waiting since before a save are judged as the newer ones are, against the slots they share. It still goes
   * on along the line of its own version.
   */
  function ruling(flow: IntakeFlow, node: IntakeLimitNode): IntakeLimitNode {
    const now = flow.graph.nodes.find((each) => each.id === node.id);
    return now?.kind === 'limit' ? { ...node, config: now.config } : node;
  }

  /**
   * Whether items waiting at limits may go on now, asked once for each limit: every item waiting at one has the same
   * answer, so the longest waiting of them goes first.
   */
  function roomAt(flow: IntakeFlow, graphOf: (version: number) => IntakeGraph | undefined) {
    const rooms = new Map<string, IntakeLimitRoom>();
    return (place: { item: IntakeItem; atNode: string | null }): IntakeLimitRoom => {
      // The user sent it on: it goes through, full or not.
      if (sentOn.has(place.item.id)) return { room: true };
      const version = place.item.version;
      const onVersion = version === null ? undefined : graphOf(version)?.nodes.find((each) => each.id === place.atNode);
      // Its limit is gone from the flow: it goes on, and its walk holds it.
      if (onVersion?.kind !== 'limit') return { room: true };
      const node = ruling(flow, onVersion);
      const key = node === onVersion && version !== flow.version ? `${node.id} ${version}` : node.id;
      let room = rooms.get(key);
      if (room === undefined) rooms.set(key, (room = limitRoom(store, flow.id, node, clock.now())));
      return room;
    };
  }

  /** The flow's graph at each version its items run on, read once for each. */
  function graphsOf(flow: IntakeFlow) {
    const graphs = new Map<number, IntakeGraph | undefined>([[flow.version, flow.graph]]);
    return (version: number): IntakeGraph | undefined => {
      if (!graphs.has(version)) graphs.set(version, store.graphAt(flow.id, version));
      return graphs.get(version);
    };
  }

  /**
   * Whether an item may start or go on, or is held for usage: asked once for each version, as an item uses the harnesses
   * of the one it runs on. One waiting its turn runs on the flow's current version.
   */
  function startsNow(flow: IntakeFlow, graphOf: (version: number) => IntakeGraph | undefined) {
    const holds = new Map<number, boolean>();
    return ({ item, pastUsage }: { item: IntakeItem; pastUsage: boolean }): boolean => {
      // The user sent it on, or let it past the usage hold at its huddle: it goes, as what they start by hand starts.
      if (sentOn.has(item.id) || pastUsage) return true;
      const version = item.version ?? flow.version;
      let holding = holds.get(version);
      if (holding === undefined) {
        const graph = graphOf(version);
        // With its version gone it goes on, and its run holds it for the user.
        holds.set(version, (holding = graph !== undefined && (options.heldForUsage?.({ ...flow, version, graph }) ?? false)));
      }
      return !holding;
    };
  }

  /** Wakes the flow at `at`, when an hour or a day of a full limit lets an item through again; null: no wake. */
  function reopenAt(flowId: string, at: number | null) {
    reopens.get(flowId)?.();
    reopens.delete(flowId);
    if (at === null || !running) return;
    reopens.set(
      flowId,
      clock.setTimer(() => {
        reopens.delete(flowId);
        wake(flowId);
      }, Math.max(0, at - clock.now())),
    );
  }

  /** Leaves `item` stuck at the step that sent it to `node`, whose destination is gone, saying why. */
  function stuck(item: IntakeItem, node: IntakeOutcomeNode, reason: string, started: number) {
    const why = trailReason(reason);
    const from = goesOnFrom(store.steps(item.id), item.sourceId);
    const step = { nodeId: node.id, name: node.name, kind: 'outcome' as const, answer: node.outcome, reason: why, at: started, ms: clock.now() - started, cost: null };
    told(store.stickWithStep(item.id, step, from, node.outcome, why));
  }

  /** Runs one item of `flow` to its end: a waiting one from its source on the flow's current version, a running one from where it was. */
  async function runItem(flow: IntakeFlow, item: IntakeItem, atNode: string | null, signal: AbortSignal) {
    let at: string;
    let onFlow: IntakeFlow;
    if (item.status === 'waiting') {
      const source = flow.graph.sources.find((each) => each.id === item.sourceId);
      onFlow = flow;
      if (source === undefined) return finish(flow, item, null, 'its source was taken out of the flow', signal);
      at = source.next;
      told(store.startItem(item.id, flow.version, at));
    } else {
      const graph = item.version === null ? undefined : store.graphAt(flow.id, item.version);
      if (graph === undefined || atNode === null) return finish(flow, item, null, 'the version of the flow it ran on is gone', signal);
      onFlow = { ...flow, version: item.version!, graph };
      // One stuck at its source goes on to the source's first step: its outcome was never begun.
      const fromSource = graph.sources.find((source) => source.id === atNode);
      at = fromSource?.next ?? atNode;
      // Moved on first, so a daemon that stops as it routes it finds it at the outcome, as for any other.
      if (fromSource !== undefined) told(store.startItem(item.id, item.version!, at));
      const node = fromSource === undefined ? graph.nodes.find((each) => each.id === at) : undefined;
      // One that was stuck, or held, goes on from the step it waited at. A router or rule asks again, as it is pure and the
      // save may have changed its rows; any other step keeps the answer it gave, so a quick agent is never asked twice.
      // A step the user let it past is never asked again: it goes the way they let it.
      const steps = store.steps(item.id);
      const last = steps.at(-1)?.kind;
      if (node !== undefined && node.kind !== 'outcome' && node.kind !== 'limit' && (last === 'outcome' || last === 'user')) {
        const answered = steps.findLast((step) => step.nodeId === node.id && step.answer !== null);
        const answer = answered?.kind === 'user' || !ASKS_AGAIN.has(node.kind) ? answered?.answer : undefined;
        if (answer != null) {
          const to = Object.hasOwn(node.next, answer) ? node.next[answer]! : undefined;
          if (to === undefined) return finish(onFlow, item, null, trailReason(`${node.name} answered "${answer}", which has no line out now`), signal);
          store.startItem(item.id, item.version!, to);
          at = to;
        }
      }
      if (node?.kind === 'outcome') {
        // Holding or dropping again changes nothing, so the item ends there as it would have.
        const handler = outcomes[node.outcome];
        if (handler === held || handler === dropped) return finish(onFlow, item, node, lastReason(item.id) || 'it went on after the daemon stopped', signal);
        // The daemon stopped as it routed the item: it may have made its huddle already, so it waits for the user's OK.
        store.log(flow.id, 'interrupted', null, `${item.title} was being routed when the daemon stopped: it waits for your approval`);
        return finish(onFlow, item, null, checkFirst('the daemon stopped meanwhile'), signal, true);
      }
    }
    const end = await walkIntake({
      flow: onFlow,
      item,
      from: at,
      deciders,
      clock,
      stepTimeoutMs: options.stepTimeoutMs,
      signal,
      onStep(step, to) {
        store.recordStep(item.id, { nodeId: step.node.id, name: step.node.name, kind: step.node.kind, answer: step.answer, reason: step.reason, at: step.at, ms: step.ms, cost: step.cost }, to);
        options.moved?.(flow.id);
      },
      limit: (node) => atLimit(flow, item, node),
    });
    if (end === undefined || end.kind === 'wait') return;
    await finish(onFlow, item, end.kind === 'outcome' ? end.node : null, end.kind === 'outcome' ? lastReason(item.id) : end.reason, signal);
  }

  /**
   * Why an item ends where its last step sent it: that step's why, but a quick agent's only as its answer. Its why is
   * the model's words on the item, which the item could steer, so it stays in the trail, quoted where it is shown.
   */
  const lastReason = (itemId: string) => {
    // A step that found its destination gone says why it waited, not why it went there; a limit only how long it waited;
    // the user's, letting it go on again, nothing of why it goes where it does.
    const last = store.steps(itemId).findLast((step) => step.kind !== 'outcome' && step.kind !== 'limit' && (step.kind !== 'user' || step.answer !== null));
    if (last?.kind === 'quickAgent' && last.answer !== null) return `${last.name} answered ${last.answer} (${QUICK_AGENT_WHY})`;
    return last?.reason ?? '';
  };

  /** Runs the flow's items one after another until none waits, the flow pauses or goes, or the engine stops. */
  async function drain(flowId: string, controller: AbortController) {
    let current: string | undefined;
    try {
      for (;;) {
        if (controller.signal.aborted) return;
        const flow = store.flow(flowId);
        // A draft runs nothing until the user keeps it.
        if (flow === undefined || flow.paused || flow.draft !== null) return;
        // Items waiting at limits go on, the longest waiting first, as their limits have room.
        let opensAt: number | null = null;
        const graphOf = graphsOf(flow);
        const roomFor = roomAt(flow, graphOf);
        const hasRoom = (place: { item: IntakeItem; atNode: string | null }) => {
          const room = roomFor(place);
          if (!room.room && room.opensAt !== null) opensAt = Math.min(opensAt ?? room.opensAt, room.opensAt);
          return room.room;
        };
        const next = store.next(flowId, hasRoom, startsNow(flow, graphOf));
        if (next === undefined) return reopenAt(flowId, opensAt);
        current = next.item.id;
        runningItem.set(flowId, current);
        await runItem(flow, next.item, next.atNode, controller.signal);
        // It may have stopped at a limit: from here it is one more item waiting, the 500 may drop it.
        runningItem.delete(flowId);
      }
    } catch (error) {
      faulted(flowId, current, error);
    } finally {
      if (runs.get(flowId)?.controller === controller) {
        runs.delete(flowId);
        runningItem.delete(flowId);
      }
    }
  }

  /**
   * A fault stops the flow. Its item is held, not left running: the next item would wake the flow, which runs a running
   * item first, so it would hit the fault again, or pay for its steps again.
   */
  function faulted(flowId: string, itemId: string | undefined, error: unknown) {
    try {
      // A flow deleted with its flow board takes its items as a step ends, which is no fault.
      if (store.flow(flowId) === undefined) return;
      options.log?.(`intake flow ${flowId} stopped running its items: ${message(error)}`);
      const status = itemId === undefined ? undefined : store.item(itemId)?.status;
      if (status !== 'waiting' && status !== 'running') return;
      const reason = trailReason(`it stopped on a fault: ${message(error)}`);
      told(store.endWithStep(itemId!, flowStep('hold', reason, clock.now(), 0), 'held', 'hold', reason));
    } catch {
      // The database failed too, or has closed as the daemon shut down: nothing more can be written.
    }
  }

  function wake(flowId: string) {
    if (!running || runs.has(flowId)) return;
    const controller = new AbortController();
    const run = { controller, done: Promise.resolve() };
    runs.set(flowId, run);
    run.done = drain(flowId, controller);
  }

  function sweep() {
    try {
      store.sweep();
    } catch (error) {
      options.log?.(`intake sweep failed: ${message(error)}`);
    }
    cancelSweep = clock.setTimer(sweep, SWEEP_EVERY_MS);
  }

  return {
    /**
     * Puts what a source made of something that came in into flow `flowId`, to wait its turn. A flow keeps at most 500
     * still to run, waiting their turn or at a limit, paused or not: past that, the oldest is dropped, with a line in the log.
     */
    put(flowId: string, sourceId: string, raw: IntakeItemInput): IntakeItemSummary {
      const flow = store.mustFlow(flowId);
      if (flow.draft !== null) throw new Error(`intake flow ${flowId} is a draft: it takes no items until it is kept`);
      const source = flow.graph.sources.find((each) => each.id === sourceId);
      if (source === undefined) throw new Error(`intake flow ${flowId} has no source ${sourceId}`);
      const input = intakeItemInput(raw);
      while (store.waitingCount(flowId) >= MAX_INTAKE_WAITING) {
        // Those waiting at a limit count too, as each is still to run: one dropped there frees the slots it took before.
        // The one the flow runs now is left to it.
        const oldest = store.oldestToRun(flowId, runningItem.get(flowId) ?? null)!;
        const reason = `${MAX_INTAKE_WAITING} items were already waiting, and this was the oldest`;
        told(store.endWithStep(oldest.id, flowStep('drop', reason, clock.now(), 0), 'dropped', 'drop', reason));
        store.log(flowId, 'overflow', null, `Dropped ${oldest.title}: ${reason}`);
      }
      const item = store.addItem(flowId, sourceId, input, {
        nodeId: source.id,
        name: source.name,
        kind: 'source',
        answer: null,
        reason: `came in from ${input.from || source.name}`,
        at: clock.now(),
        ms: 0,
        cost: null,
      });
      told(item);
      wake(flowId);
      return item;
    },
    wake,
    /** Lets item `itemId`, waiting at a limit of flow `flowId`, through that limit once, full or not: the user sent it on. */
    sendOn(flowId: string, itemId: string) {
      sentOn.add(itemId);
      wake(flowId);
    },
    /** Stops running a deleted flow's items. Its run leaves the engine as it settles, so `stop` and `idle` still wait for it. */
    forget(flowId: string) {
      runs.get(flowId)?.controller.abort();
      reopenAt(flowId, null);
    },
    /** Runs every flow with items waiting, those the daemon stopped in the middle of first, and lets old items go each hour. */
    start() {
      if (running) return;
      running = true;
      for (const flowId of store.flowsWithWork()) wake(flowId);
      sweep();
    },
    /** Stops running items: one in the middle of a step stays where it was, and goes on at the next start. */
    async stop() {
      running = false;
      cancelSweep();
      for (const flowId of [...reopens.keys()]) reopenAt(flowId, null);
      const done = [...runs.values()];
      for (const run of done) run.controller.abort();
      await Promise.all(done.map((run) => run.done));
    },
    /** Resolves once no flow is running an item: for tests. */
    async idle() {
      while (runs.size > 0) await Promise.all([...runs.values()].map((run) => run.done));
    },
  };
}
