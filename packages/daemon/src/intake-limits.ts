// Limit steps of intake flows (ADR 0029): whether a limit has room for one more item, and the events that free the
// slots its items hold. A slot is freed once, by the event its limit names: the agent finished its item (its pull
// request opened, or its queue job done), its huddle closed, or its turn ended. An agent's huddle closing frees every
// slot it holds, as nothing else can free them after. An agent a message outcome messaged mostly has its pull request
// already: its slot frees as the turn that took the message ends, unless it waits for the huddle to close. It frees too
// when no such end can come: its session stopped, the daemon did, or the message was handed back, never typed.
import type { IntakeStore } from './intake-flows.ts';
import type { Agent, DaemonEvent, IntakeGraph, IntakeLimitConfig, IntakeLimitNode, IntakeNode, QueueJob } from './protocol.ts';
import { errorMessage } from './text-words.ts';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

const FREES_TEXT = { finished: 'frees when its agent finishes', huddleClosed: 'frees when its huddle closes', turnEnded: 'frees when its agent’s turn ends' } as const;

/** A limit's config in words: `6 at a time, 3 an hour (frees when its agent finishes)`. */
export function limitText(config: IntakeLimitConfig): string {
  const counts = [
    ...(config.atATime === undefined ? [] : [`${config.atATime} at a time`]),
    ...(config.perHour === undefined ? [] : [`${config.perHour} an hour`]),
    ...(config.perDay === undefined ? [] : [`${config.perDay} a day`]),
  ];
  return `${counts.join(', ')} (${FREES_TEXT[config.freesWhen ?? 'finished']})`;
}

/** The limit a new flow's huddles start behind: 6 at a time and 3 an hour, freed as each agent finishes. */
const ALL_AGENTS: IntakeLimitConfig = { atATime: 6, perHour: 3, freesWhen: 'finished' };

const MAX_ID = 40;

/**
 * `graph`, a new flow's, with All agents in front of each huddle outcome that a source or step goes to straight: they go
 * to it, and it goes on to the outcome. One that only limits go to already is as it was. The user may take it out.
 */
export function withHuddleLimits(graph: IntakeGraph): IntakeGraph {
  const huddles = graph.nodes.filter((node) => node.kind === 'outcome' && node.outcome === 'huddle').map((node) => node.id);
  const straight = new Set([
    ...graph.sources.map((source) => source.next),
    ...graph.nodes.flatMap((node) => (node.kind === 'outcome' || node.kind === 'limit' ? [] : Object.values(node.next))),
  ]);
  const bare = huddles.filter((id) => straight.has(id));
  if (bare.length === 0) return graph;
  const taken = new Set([...graph.sources.map((source) => source.id), ...graph.nodes.map((node) => node.id)]);
  const limitOf = new Map<string, string>();
  for (const id of bare) {
    const whole = `all-agents-${id}`;
    // A number goes on a shortened id, so the id stays within the length a step's id may have.
    let limit = whole.length <= MAX_ID ? whole : whole.slice(0, MAX_ID - 4);
    for (let n = 2; taken.has(limit); n++) limit = `${whole.slice(0, MAX_ID - 1 - String(n).length)}-${n}`;
    taken.add(limit);
    limitOf.set(id, limit);
  }
  const to = (id: string) => limitOf.get(id) ?? id;
  const nodes = graph.nodes.map((node): IntakeNode => {
    if (node.kind === 'outcome' || node.kind === 'limit') return node;
    return { ...node, next: Object.fromEntries(Object.entries(node.next).map(([answer, id]) => [answer, to(id)])) } as IntakeNode;
  });
  const limits = bare.map((id): IntakeNode => ({ id: limitOf.get(id)!, kind: 'limit', name: 'All agents', config: { ...ALL_AGENTS }, next: id }));
  return { sources: graph.sources.map((source) => ({ ...source, next: to(source.next) })), nodes: [...nodes, ...limits] };
}

/** Whether a limit lets one more item through now; if not, why, and when its hour or day lets one through again (null: when a slot frees). */
export type IntakeLimitRoom = { room: true } | { room: false; why: string; opensAt: number | null };

export function limitRoom(store: Pick<IntakeStore, 'slotsHeld' | 'slotsTaken' | 'nthTaken'>, flowId: string, node: IntakeLimitNode, now: number): IntakeLimitRoom {
  const { atATime, perHour, perDay } = node.config;
  const full: string[] = [];
  let opensAt: number | null = null;
  let waitsForSlot = false;
  if (atATime !== undefined && store.slotsHeld(flowId, node.id) >= atATime) {
    full.push(`${atATime} at a time`);
    waitsForSlot = true;
  }
  for (const [count, window, what] of [
    [perHour, HOUR_MS, 'an hour'],
    [perDay, DAY_MS, 'a day'],
  ] as const) {
    if (count === undefined) continue;
    const since = now - window;
    const taken = store.slotsTaken(flowId, node.id, since);
    if (taken < count) continue;
    full.push(`${count} ${what}`);
    // The window lets one more through once all but `count - 1` of those in it have left it.
    const at = store.nthTaken(flowId, node.id, since, taken - count);
    if (at !== undefined) opensAt = Math.max(opensAt ?? 0, at + window);
  }
  if (full.length === 0) return { room: true };
  return { room: false, why: `${node.name} lets ${full.join(' and ')} through`, opensAt: waitsForSlot ? null : opensAt };
}

/** Whether the agent has a pull request: one from its branch, one its work went into, or one it recorded. */
const hasPullRequest = (agent: Agent) => agent.pullRequests.length + agent.pushedPullRequests.length + agent.recordedPullRequests.length > 0;

export interface IntakeLimitEventsOptions {
  store: Pick<IntakeStore, 'freeAgent' | 'freeMessaged' | 'jobChanged'>;
  /** Runs a flow whose slot freed: the oldest item waiting at it goes on. */
  wake(flowId: string): void;
  log?(message: string): void;
}

/** Frees limits' slots as their events come, and wakes the flows they were in. */
export function createIntakeLimitEvents(options: IntakeLimitEventsOptions) {
  const { store } = options;
  /** Wakes each flow once the caller is done: a queue's change frees slots inside its own transaction. */
  const freed = (run: () => string[]) => {
    let flows: string[];
    try {
      flows = run();
    } catch (error) {
      options.log?.(`intake limits could not free a slot: ${errorMessage(error)}`);
      return;
    }
    if (flows.length > 0) queueMicrotask(() => flows.forEach((flowId) => options.wake(flowId)));
  };
  return {
    /** A broadcast event: an agent with a pull request finished its item; an agent removed closed its huddle. */
    event(event: DaemonEvent): void {
      if (event.type === 'agent.updated' && hasPullRequest(event.agent)) freed(() => store.freeAgent(event.agent.sessionId, 'finished'));
      else if (event.type === 'agent.removed') freed(() => store.freeAgent(event.sessionId, 'huddleClosed', true));
    },
    /** Agent `sessionId`'s turn ended. */
    turnEnded(sessionId: string): void {
      freed(() => store.freeAgent(sessionId, 'turnEnded'));
    },
    /**
     * Agent `sessionId`'s session ended, a message typed before a restart was found taken up, or its cut-off turn went: no
     * turn of its is under way. One cut off that it can still carry on keeps its slots.
     */
    turnGone(sessionId: string): void {
      freed(() => store.freeMessaged(sessionId, true));
    },
    /** A message kept for agent `sessionId` was handed back, never typed. */
    messageHandedBack(sessionId: string): void {
      freed(() => store.freeMessaged(sessionId, false));
    },
    /** A queue job was taken, dropped back or done (`job`), or removed (`removed`). */
    jobChanged(job: Pick<QueueJob, 'id' | 'state' | 'takenBy'>, removed = false): void {
      const taker = job.takenBy?.kind === 'agent' ? job.takenBy.sessionId : null;
      freed(() => store.jobChanged(job.id, { taker, done: job.state === 'done', removed }));
    },
  };
}
