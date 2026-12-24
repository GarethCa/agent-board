// A flow board's flows live (`intake.live`): how many items took each line in the last hour, where every item is, and
// which steps are stuck, why and since when. Once a client has read a board's, `intake.updated` tells only what
// changes of it, read again a moment after an item moves and once a minute, as counts roll out of the hour and full
// limits wait past their stuck time.
import type { Clock } from './clock.ts';
import type { BoardConnection } from './orchestrator-types.ts';
import { HOUR_MS } from './intake-limits.ts';
import { refuseZone, trailReason, type IntakeStore } from './intake-flows.ts';
import { RAN_OUT_OF_TIME } from './intake-step-failed.ts';
import { paramsObject, stringParam } from './params.ts';
import {
  INTAKE_LIMIT_STUCK_MINUTES,
  INTAKE_STUCK_AFTER_FAILURES,
  type DaemonEvent,
  type DaemonMethods,
  type IntakeFlow,
  type IntakeFlowLive,
  type IntakeLimitState,
  type IntakeLiveChange,
  type IntakeLiveItem,
  type IntakeLiveLine,
  type IntakeStuckNode,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

/** A polled source whose last reads failed: how many in a row (0 for one it cannot read at all), the last error, and since when. */
export interface FailingSource {
  sourceId: string;
  error: string;
  failures: number;
  since: number;
}

export interface IntakeLiveOptions {
  store: IntakeStore;
  clock: Clock;
  broadcast(event: DaemonEvent): void;
  /** The flow's polled sources whose last `atLeast` reads or more failed. */
  failingSources?(flowId: string, atLeast: number): FailingSource[];
  /** Where a fault reading a flow live is reported. */
  log?(message: string): void;
}

/** How long after an item moves its flow is read again, so a burst of steps is told as one change. */
const SETTLE_MS = 250;
/** How often every flow a client reads is read again, for the counts and stuck times that change with the clock alone. */
const RECHECK_MS = 60_000;

const iso = (ms: number) => new Date(ms).toISOString();

/** Why a full limit is full: the first of its caps it has reached, whom a restart cut off with a slot, and how many wait. */
function fullWhy(limit: IntakeLimitState): string {
  const { atATime, perHour, perDay } = limit.config;
  const cap =
    atATime !== undefined && limit.slots.length >= atATime
      ? [`all ${atATime} at a time are taken`, ...limit.slots.flatMap((slot) => slot.cutOff ?? [])].join('; ')
      : perHour !== undefined && limit.lastHour >= perHour
        ? `it let ${perHour} through in the last hour`
        : perDay !== undefined && limit.lastDay >= perDay
          ? `it let ${perDay} through in the last day`
          : 'it is full';
  return `${limit.waiting.length} waiting: ${cap}`;
}

/** The steps and sources of `flow` that are stuck now, why, and since when. */
function stuckOf(store: IntakeStore, flow: IntakeFlow, now: number, failingSources: IntakeLiveOptions['failingSources']): IntakeStuckNode[] {
  const stuck: IntakeStuckNode[] = [];
  // A paused flow lets no item on, whatever room its limits have.
  for (const limit of flow.paused ? [] : store.limits(flow.id, flow.graph)) {
    const oldest = limit.waiting[0];
    if (oldest === undefined) continue;
    const minutes = limit.config.stuckMinutes ?? INTAKE_LIMIT_STUCK_MINUTES;
    const since = Date.parse(oldest.since);
    if (now - since >= minutes * 60_000) stuck.push({ nodeId: limit.nodeId, kind: 'limitFull', why: `full for over ${minutes} min, ${fullWhy(limit)}`, since: oldest.since });
  }
  for (const gone of store.stuckOutcomes(flow.id)) stuck.push({ nodeId: gone.nodeId, kind: 'destinationGone', why: gone.reason, since: iso(gone.since) });
  for (const failing of failingSources?.(flow.id, INTAKE_STUCK_AFTER_FAILURES) ?? []) {
    const source = flow.graph.sources.find((each) => each.id === failing.sourceId);
    if (source === undefined) continue;
    const why = failing.failures === 0 ? `${source.name} cannot read: ${failing.error}` : `${source.name} failed ${failing.failures} times in a row: ${failing.error}`;
    stuck.push({ nodeId: source.id, kind: 'sourceFailing', why, since: iso(failing.since) });
  }
  for (const node of flow.graph.nodes) {
    if (node.kind === 'outcome' || node.kind === 'limit') continue;
    const last = store.lastSteps(flow.id, node.id, INTAKE_STUCK_AFTER_FAILURES);
    // Only as the engine words a step it timed out, headed by the step's name: never a decider's own reason. Read
    // through the same cleaning and cut, so a long or unusual name still matches.
    const ranOut = (step: { name: string; answer: string | null; reason: string }) =>
      step.answer === null && step.reason.startsWith(trailReason(`${step.name} could not decide: ${RAN_OUT_OF_TIME}`));
    if (last.length < INTAKE_STUCK_AFTER_FAILURES || !last.every(ranOut)) continue;
    stuck.push({ nodeId: node.id, kind: 'timingOut', why: `its last ${last.length} items each ran out of time: ${last[0]!.reason}`, since: iso(last.at(-1)!.at) });
  }
  return stuck;
}

const PAUSED = 'the flow is paused';

/** Where each of `flow`'s items is: running at a step, waiting (its turn, a limit's slot, a gone destination), or held. */
function itemsOf(store: IntakeStore, flow: IntakeFlow): IntakeLiveItem[] {
  const names = new Map(flow.graph.nodes.map((node) => [node.id, node.name]));
  return store.liveItems(flow.id).map(({ item, atNode, stuckAt }): IntakeLiveItem => {
    const at = { itemId: item.id, title: item.title };
    if (item.status === 'held') return { ...at, place: 'held', nodeId: null, why: item.reason, since: item.endedAt, way: store.wayOf(flow, item) };
    if (item.status === 'waiting') return { ...at, place: 'waiting', nodeId: null, why: flow.paused ? PAUSED : 'waiting its turn', since: item.receivedAt };
    if (stuckAt !== null) return { ...at, place: 'waiting', nodeId: atNode, why: item.reason, since: iso(stuckAt), goneAt: store.steps(item.id).at(-1)?.nodeId };
    if (item.waitingAt !== null) {
      const limit = item.waitingAt.nodeId;
      return { ...at, place: 'waiting', nodeId: limit, why: flow.paused ? PAUSED : `waiting for a slot at ${names.get(limit) ?? limit}`, since: item.waitingAt.since };
    }
    return { ...at, place: 'running', nodeId: atNode, why: null, since: null };
  });
}

/** Each line of `flow`'s graph, with how many items took it in the hour to `now`. */
function linesOf(store: IntakeStore, flow: IntakeFlow, now: number): IntakeLiveLine[] {
  const taken = new Map(store.linesTaken(flow.id, now - HOUR_MS).map((row) => [lineKey(row.from, row.answer), row.n]));
  const line = (from: string, answer: string | null, to: string): IntakeLiveLine => ({ from, answer, to, lastHour: taken.get(lineKey(from, answer)) ?? 0 });
  return [
    ...flow.graph.sources.map((source) => line(source.id, null, source.next)),
    ...flow.graph.nodes.flatMap((node) =>
      node.kind === 'outcome' ? [] : node.kind === 'limit' ? [line(node.id, null, node.next)] : Object.entries(node.next).map(([answer, to]) => line(node.id, answer, to)),
    ),
  ];
}

const lineKey = (from: string, answer: string | null) => JSON.stringify([from, answer]);

/** `flow` live as it stands at `now`. */
export function intakeFlowLive(store: IntakeStore, flow: IntakeFlow, now: number, failingSources?: IntakeLiveOptions['failingSources']): IntakeFlowLive {
  return { flowId: flow.id, lines: linesOf(store, flow, now), items: itemsOf(store, flow), heldCount: store.heldCount(flow.id), stuck: stuckOf(store, flow, now, failingSources) };
}

/** What changed from `before` to `after` of keyed `list`s: those new or changed, and the keys gone. */
function changed<T>(before: T[], after: T[], key: (each: T) => string): { put: T[]; gone: string[] } {
  const was = new Map(before.map((each) => [key(each), JSON.stringify(each)]));
  const put = after.filter((each) => was.get(key(each)) !== JSON.stringify(each));
  const now = new Set(after.map(key));
  return { put, gone: [...was.keys()].filter((each) => !now.has(each)) };
}

/** What changed of a flow's live state from `before` to `after`; null for nothing. */
function intakeLiveChange(before: IntakeFlowLive, after: IntakeFlowLive): IntakeLiveChange | null {
  const change: IntakeLiveChange = {};
  // A line gone with a save goes with the flow's graph, which `intake.updated` tells with the flow.
  const lines = changed(before.lines, after.lines, (line) => lineKey(line.from, line.answer)).put;
  if (lines.length > 0) change.lines = lines;
  const items = changed(before.items, after.items, (item) => item.itemId);
  if (items.put.length > 0) change.items = items.put;
  if (items.gone.length > 0) change.itemsGone = items.gone;
  if (after.heldCount !== before.heldCount) change.heldCount = after.heldCount;
  const stuck = changed(before.stuck, after.stuck, (node) => node.nodeId);
  if (stuck.put.length > 0) change.stuck = stuck.put;
  if (stuck.gone.length > 0) change.unstuck = stuck.gone;
  return Object.keys(change).length === 0 ? null : change;
}

/**
 * Serves `intake.live`, and keeps each flow a client reads live: what it last told of each, read again a moment after
 * an item of it moves, and every minute, with only the change broadcast. A board's flows are let go once every
 * connection that read it has closed.
 */
export function createIntakeLive(options: IntakeLiveOptions) {
  const { store, clock, broadcast } = options;
  /** What every client was last told of each flow read live, by flow id, and the board it is on. */
  const told = new Map<string, { boardId: string; live: IntakeFlowLive }>();
  /** The open connections that read each board live, by board id. */
  const readers = new Map<string, Set<AbortSignal>>();
  const due = new Set<string>();
  let cancelSettle: (() => void) | undefined;
  let cancelRecheck: (() => void) | undefined;
  let stopped = false;

  /** Reads `flow` again, tells every client what changed since they were last told, and returns it whole. */
  function refresh(flow: IntakeFlow): IntakeFlowLive {
    const live = intakeFlowLive(store, flow, clock.now(), options.failingSources);
    const before = told.get(flow.id)?.live;
    const change = before === undefined ? null : intakeLiveChange(before, live);
    told.set(flow.id, { boardId: flow.boardId, live });
    if (change !== null) broadcast({ type: 'intake.updated', flowId: flow.id, live: change });
    return live;
  }

  /** Reads each of `flowIds` again; a fault in one is reported, and the rest go on. */
  function refreshDue(flowIds: string[]) {
    for (const flowId of flowIds) {
      if (stopped) return;
      try {
        const flow = store.flow(flowId);
        if (flow === undefined) told.delete(flowId);
        else refresh(flow);
      } catch (error) {
        options.log?.(`intake: could not read flow ${flowId} live: ${(error as Error).message}`);
      }
    }
  }

  /** Reads `flowId` again in a moment, if a client reads it live. */
  function touch(flowId: string) {
    if (stopped || !told.has(flowId)) return;
    due.add(flowId);
    cancelSettle ??= clock.setTimer(() => {
      cancelSettle = undefined;
      const flowIds = [...due];
      due.clear();
      refreshDue(flowIds);
    }, SETTLE_MS);
  }

  function recheck() {
    if (stopped) return;
    cancelRecheck = clock.setTimer(() => {
      try {
        refreshDue([...told.keys()]);
      } finally {
        recheck();
      }
    }, RECHECK_MS);
  }

  /** Notes that connection `closed` reads board `boardId` live, until it closes. */
  function read(boardId: string, closed: AbortSignal | undefined) {
    if (closed === undefined || closed.aborted) return;
    const signals = readers.get(boardId) ?? new Set<AbortSignal>();
    readers.set(boardId, signals);
    if (signals.has(closed)) return;
    signals.add(closed);
    closed.addEventListener(
      'abort',
      () => {
        signals.delete(closed);
        if (signals.size > 0 || readers.get(boardId) !== signals) return;
        readers.delete(boardId);
        for (const [flowId, each] of told) if (each.boardId === boardId) told.delete(flowId);
      },
      { once: true },
    );
  }

  const handlers: RpcHandlers<Pick<DaemonMethods, 'intake.live'>, BoardConnection | undefined> = {
    'intake.live': (params, connection) => {
      const fields = paramsObject(params);
      refuseZone(store, fields);
      const boardId = store.mustFlowBoard(stringParam(fields, 'boardId')).id;
      read(boardId, connection?.closed);
      return { flows: store.list(boardId).map(refresh) };
    },
  };

  return {
    handlers,
    /** A daemon event: an item that came, moved or ended, or a flow saved, paused or deleted, moves its flow's live state. */
    event(event: DaemonEvent) {
      if (event.type === 'intake.item') touch(event.item.flowId);
      else if (event.type === 'intake.updated' && event.live === undefined) {
        if (event.flow === null) told.delete(event.flowId);
        else touch(event.flowId);
      }
    },
    /** An item of `flowId` took a step. */
    moved: touch,
    start() {
      stopped = false;
      recheck();
    },
    /** Reads nothing more: an item that steps after this is told to no one. */
    stop() {
      stopped = true;
      cancelRecheck?.();
      cancelSettle?.();
      cancelRecheck = undefined;
      cancelSettle = undefined;
    },
  };
}
