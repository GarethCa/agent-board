// Event subscriptions (ADR-0039): an agent asks to be woken for kinds of board event (`board.subscribe`), and the daemon
// sends it a short message naming each that fires. An event is written down as it fires, once per subscriber, and told
// from there: gathered for `EVENT_GATHER_MS`, kept while the subscriber works, and then put in its outbox as one
// message, which types it at its prompt or wakes it if it is paused. So neither a restart nor a turn that runs long loses
// one, and a restart as it is posted never tells it twice (the message has a key of its own, which the outbox takes once).
// Held, not yet in the outbox: while its board is paused; while the usage hold is on, for a subscriber that would have
// to be woken; and while its last message still waits, so what fires meanwhile is one more message, not several.
// One not yet in the outbox is withdrawn once the subscriber has it another way (`heard`), or it is no longer its news
// (`takeBack`): crew-flags.ts says when.
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from './clock.ts';
import { isOpenPullRequest } from './gate-rules.ts';
import { flagLeadOf } from './huddles.ts';
import { newDeliveryKey } from './outbox.ts';
import { agentRefOf, BOARD_EVENT_KINDS, type Agent, type AgentState, type BoardEventKind, type GateRun, type PullRequest } from './protocol.ts';
import { invalidParams } from './params.ts';
import { typedName } from './typed-name.ts';

/** How long an event waits for others before it is told: what fires together is one message. */
export const EVENT_GATHER_MS = 1000;

/** How long after a message that could not be put in the outbox it is tried again, if the agent hasn't changed before. */
export const EVENT_RETRY_MS = 30_000;

/** The most events one message lists: what its crew needs first, then the newest. After a long hold the rest are only counted. */
const EVENTS_LISTED = 20;

/** How long an event told is remembered, so it is not told again; one from longer ago is never taken for new. */
const EVENTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * States of a live agent at its prompt: only these are ready for a message, and in any other its events wait for its
 * turn to end. `scheduled` is an agent with check-ins at its prompt between them; `on-command` one at its prompt with a
 * command or a workflow left running; `failed` one whose last turn failed, left at its prompt (`whyNotReady` takes it
 * unless a permission prompt is up).
 */
export const AT_PROMPT: ReadonlySet<AgentState> = new Set<AgentState>(['idle', 'waiting', 'scheduled', 'on-command', 'failed']);

/** The kinds a crew member's own news is. */
const CREW_KINDS: ReadonlySet<BoardEventKind> = new Set<BoardEventKind>(['crew-done', 'crew-stuck']);

/** The kinds read from a pull request, and whether it is so of one now. */
const PULL_REQUEST_KINDS = {
  'pr-approved': (pr: PullRequest) => pr.reviewDecision === 'APPROVED',
  'pr-green': (pr: PullRequest) => pr.checks === 'passing',
} as const satisfies Partial<Record<BoardEventKind, (pr: PullRequest) => boolean>>;
type PullRequestKind = keyof typeof PULL_REQUEST_KINDS;
const pullRequestKinds = Object.keys(PULL_REQUEST_KINDS) as PullRequestKind[];

/** The fact kept of the test slot, `busy` or `free`. */
const SLOT = 'test-slot';

/** A review as it is kept: again each time its reviewer edits it, under the same `id`. */
export interface LandedReview {
  id: string;
  /** The reviewer, and its name: it may be leaving the board as its review is kept. */
  sessionId: string;
  reviewer: string;
  /** The agent whose branch it reviewed, if one on the board has it. */
  implementer: string | undefined;
  branch: string;
  round: number;
  /** Null for a review that gives none. */
  verdict: string | null;
}

export interface EventSubscriptionsOptions {
  db: DatabaseSync;
  agent(sessionId: string): Agent | undefined;
  agents(): readonly Agent[];
  /** Puts `text` in the agent's outbox under `key`, once, to be typed at its prompt, waking it if it is paused; throws if it is full. */
  post(sessionId: string, text: string, key: string): void;
  /** Where the agent's message kept under `key` is; undefined for none (or one delivered over a day ago). */
  deliveryOf(key: string, sessionId: string): 'waiting' | 'delivered' | undefined;
  /** Whether the board is paused: nothing is told on it until it resumes (`retry`). */
  boardPaused(boardId: string): boolean;
  /** Whether the plan's usage is past the hold: no paused agent is woken until it falls (`retry`). */
  usageHeld(): boolean;
  /** Whether the agent's pull requests have been read since the daemon started: before, its lists are empty. */
  pullRequestsRead(sessionId: string): boolean;
  clock: Clock;
  log(message: string): void;
}

export interface EventSubscriptions {
  /** The kinds the agent is subscribed to, in the order of `BOARD_EVENT_KINDS`. */
  kinds(sessionId: string): BoardEventKind[];
  /** Subscribes the agent to `kinds` as well, from now on: what is already so is no news. Its kinds now. */
  subscribe(sessionId: string, kinds: readonly BoardEventKind[]): BoardEventKind[];
  /** Ends its subscription to `kinds`, or to all. What fired before is still told. Its kinds now. */
  unsubscribe(sessionId: string, kinds?: readonly BoardEventKind[]): BoardEventKind[];
  hears(sessionId: string, kind: BoardEventKind): boolean;
  /** Keeps an event for the subscriber, told once however often it comes under `key`. */
  tell(sessionId: string, kind: BoardEventKind, key: string, line: string): void;
  /** The subscriber has the event under `key` already: it is not told, unless it is in its outbox by now. */
  heard(sessionId: string, kind: BoardEventKind, key: string): void;
  /** The agent's events whose key starts with `prefix` that are not yet in its outbox. */
  unheard(sessionId: string, prefix: string): { kind: BoardEventKind; key: string }[];
  /** Forgets the event under `key`, unless it is in the agent's outbox by now: it may be told again. */
  takeBack(sessionId: string, key: string): void;
  /** Whether what happened at `at` is an event the subscriber was never given, as after a restart. */
  owes(sessionId: string, kind: BoardEventKind, key: string, at: string): boolean;
  /** Whether the message that tells the event under `key` was delivered. */
  reached(sessionId: string, key: string): boolean;
  /** Whether news of its crew waits to be told, other than for its board to resume. */
  crewNewsWaits(sessionId: string): boolean;
  /** An agent changed: its pull requests may be news, and as a subscriber it may be ready for its events. */
  agentUpdated(agent: Agent): void;
  agentRemoved(sessionId: string): void;
  gateUpdated(run: GateRun): void;
  reviewLanded(review: LandedReview): void;
  /** Tries every subscriber's waiting events again: a board resumed, or the usage was read. */
  retry(): void;
  close(): void;
}

interface EventRow {
  id: number;
  kind: BoardEventKind;
  key: string;
  line: string;
  batch: string | null;
}

/** The outbox key of the message a batch of events goes in. No sender may choose one with a colon. */
const batchKey = (batch: string) => `events:${batch}`;

const named = (agent: Pick<Agent, 'name' | 'sessionId'>) => `${typedName(agent.name)} (${agentRefOf(agent.sessionId)})`;

/** The message that tells `all`: a line each up to `EVENTS_LISTED`, in the order they fired, how to answer its crew if one is theirs, and how to stop them. */
function eventMessage(all: readonly EventRow[]): string {
  const stuck = all.filter(({ kind }) => kind === 'crew-stuck');
  const others = all.filter(({ kind }) => kind !== 'crew-stuck');
  const listed = new Set([...others, ...stuck].slice(-EVENTS_LISTED));
  const rows = all.filter((row) => listed.has(row));
  const left = all.length - rows.length;
  return [
    ...(left === 0 ? [] : [`[agent-board] ${left} earlier event${left === 1 ? ' is' : 's are'} not listed here: \`agent-board list\` shows your crew as it is now.`]),
    ...rows.map(({ line }) => `[agent-board] ${line}`),
    ...(rows.some(({ kind }) => kind === 'crew-stuck')
      ? ["Reply to one of your crew with `agent-board send <ref> -- '…'`, which clears its flag, or pass its flag on to the user with `agent-board needs-you --via <ref> -- '…'`."]
      : rows.some(({ kind }) => kind === 'crew-done')
        ? ["Reply to one of your crew with `agent-board send <ref> -- '…'`."]
        : []),
    '(You subscribed to these events: `agent-board unsubscribe` stops them.)',
  ].join('\n');
}

/** An agent's open pull requests, each once: its own, those it pushed to and those it recorded. */
function openPullRequests(agent: Agent): PullRequest[] {
  const all = [...agent.pullRequests, ...agent.pushedPullRequests, ...agent.recordedPullRequests];
  return [...new Map(all.map((pr) => [pr.url, pr])).values()].filter(isOpenPullRequest);
}

export function createEventSubscriptions(options: EventSubscriptionsOptions): EventSubscriptions {
  const { db, clock } = options;
  const iso = () => new Date(clock.now()).toISOString();
  const startedAt = iso();

  const addKind = db.prepare('INSERT INTO event_subscriptions (session_id, kind, at) VALUES (?, ?, ?)');
  const dropKind = db.prepare('DELETE FROM event_subscriptions WHERE session_id = ? AND kind = ?');
  const addEvent = db.prepare('INSERT INTO board_events (session_id, key, kind, line, at, posted) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const dropEvent = db.prepare('DELETE FROM board_events WHERE id = ?');
  const dropUntold = db.prepare('DELETE FROM board_events WHERE session_id = ? AND key = ? AND posted = 0 AND batch IS NULL');
  const eventByKey = db.prepare('SELECT batch, posted FROM board_events WHERE session_id = ? AND key = ?');
  const markHeard = db.prepare('UPDATE board_events SET posted = 1 WHERE session_id = ? AND key = ? AND batch IS NULL');
  const unposted = db.prepare('SELECT id, kind, key, line, batch FROM board_events WHERE session_id = ? AND posted = 0 ORDER BY id');
  const setBatch = db.prepare('UPDATE board_events SET batch = ? WHERE id = ?');
  const dropBatch = db.prepare('UPDATE board_events SET batch = NULL WHERE session_id = ? AND batch = ? AND posted = 0');
  const markPosted = db.prepare('UPDATE board_events SET posted = 1 WHERE session_id = ? AND batch = ?');
  const kindsInBatch = db.prepare('SELECT kind FROM board_events WHERE session_id = ? AND batch = ?');
  const factOf = db.prepare('SELECT value FROM event_facts WHERE session_id = ? AND subject = ?');
  const setFact = db.prepare('INSERT INTO event_facts (session_id, subject, value) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value');
  const dropFact = db.prepare('DELETE FROM event_facts WHERE session_id = ? AND subject = ?');
  const dropFactsOf = db.prepare("DELETE FROM event_facts WHERE session_id = ? AND substr(subject, 1, length(?2)) = ?2");
  db.prepare('DELETE FROM board_events WHERE posted = 1 AND at < ?').run(new Date(clock.now() - EVENTS_KEPT_MS).toISOString());

  /** Per subscriber, its kinds and when it asked for each. */
  const subscriptions = new Map<string, Map<BoardEventKind, string>>();
  for (const { session_id: sessionId, kind, at } of db.prepare('SELECT session_id, kind, at FROM event_subscriptions').all() as { session_id: string; kind: BoardEventKind; at: string }[]) {
    subscriptions.set(sessionId, (subscriptions.get(sessionId) ?? new Map<BoardEventKind, string>()).set(kind, at));
  }
  /** The agents with events not yet in their outbox. */
  const due = new Set((db.prepare('SELECT DISTINCT session_id FROM board_events WHERE posted = 0').all() as { session_id: string }[]).map((row) => row.session_id));
  /** Per agent, the last batch posted to it, until it is found delivered: while it waits, no other is posted. */
  const lastPosted = new Map(
    (
      db.prepare('SELECT session_id, batch FROM board_events WHERE id IN (SELECT MAX(id) FROM board_events WHERE posted = 1 AND batch IS NOT NULL GROUP BY session_id)').all() as {
        session_id: string;
        batch: string;
      }[]
    ).map((row) => [row.session_id, row.batch]),
  );
  /** The batch posted to the agent that still waits in its outbox, if one does. */
  const waitingBatch = (sessionId: string): string | undefined => {
    const last = lastPosted.get(sessionId);
    if (last === undefined || options.deliveryOf(batchKey(last), sessionId) === 'waiting') return last;
    lastPosted.delete(sessionId);
    return undefined;
  };
  const posted = (sessionId: string, batch: string) => {
    markPosted.run(sessionId, batch);
    lastPosted.set(sessionId, batch);
  };
  /** Per agent gathering what fires together, the timer that tells it. */
  const gathering = new Map<string, () => void>();
  /** The timer that tries again what could not be posted, while something couldn't. */
  let tryAgain: (() => void) | undefined;
  /** The agents whose events are being posted now: posting announces the agent, which comes back here. */
  const posting = new Set<string>();
  /** The agents with a gate run under way, one each. None outlives the daemon that ran it. */
  const running = new Set<string>();
  /** Per agent, what its pull requests were as last read this run: the kinds each open one was, by its URL. */
  const readings = new Map<string, { signature: string; agent: Agent; was: Map<string, ReadonlySet<PullRequestKind>> }>();
  /** Per subscriber, the zone whose pull requests it knows of. */
  const zones = new Map<string, string | null>([...subscriptions.keys()].flatMap((sessionId) => {
    const agent = options.agent(sessionId);
    return agent === undefined ? [] : [[sessionId, agent.zoneId] as const];
  }));

  /** Runs `change` whole or not at all, inside a transaction under way too. */
  const whole = (change: () => void) => {
    db.exec('SAVEPOINT board_events');
    try {
      change();
    } catch (error) {
      db.exec('ROLLBACK TO board_events');
      throw error;
    } finally {
      db.exec('RELEASE board_events');
    }
  };

  const hears = (sessionId: string, kind: BoardEventKind): boolean =>
    subscriptions.get(sessionId)?.has(kind) === true && !(kind === 'crew-stuck' && options.agent(sessionId)?.master === true);
  const kindsOf = (sessionId: string) => BOARD_EVENT_KINDS.filter((kind) => subscriptions.get(sessionId)?.has(kind) === true);
  const subscribersTo = (kind: BoardEventKind): Agent[] =>
    [...subscriptions.keys()].flatMap((sessionId) => (hears(sessionId, kind) ? (options.agent(sessionId) ?? []) : []));

  /** Whether an event kept for the agent can go to its outbox now. */
  const readyFor = (agent: Agent): boolean => {
    if (options.boardPaused(agent.boardId)) return false;
    if (agent.hibernated !== null) return !options.usageHeld();
    return agent.endedAt === null && AT_PROMPT.has(agent.state);
  };

  const unpostedOf = (sessionId: string) => unposted.all(sessionId) as unknown as EventRow[];

  /**
   * Sees to what was batched before the daemon stopped, or as the outbox was full: posted if the outbox has it, else
   * back among the events still to tell. Not while a batch is being posted, whose outcome isn't known yet.
   */
  const settleBatches = (sessionId: string) => {
    if (posting.has(sessionId)) return;
    for (const batch of new Set(unpostedOf(sessionId).flatMap((row) => row.batch ?? []))) {
      if (options.deliveryOf(batchKey(batch), sessionId) !== undefined) posted(sessionId, batch);
      else dropBatch.run(sessionId, batch);
    }
  };

  /** Posts the agent's events as one message, if it is ready for them; else leaves them for its next update. */
  const flush = (sessionId: string) => {
    if (!due.has(sessionId) || gathering.has(sessionId) || posting.has(sessionId)) return;
    const agent = options.agent(sessionId);
    if (agent === undefined || !readyFor(agent)) return;
    settleBatches(sessionId);
    if (waitingBatch(sessionId) !== undefined) return;
    let rows = unpostedOf(sessionId);
    // The test slot is news only as it stands now: free once, and not while it is taken again (its next end tells).
    const slots = rows.filter(({ kind }) => kind === 'test-slot-free');
    const stale = new Set(running.size > 0 ? slots : slots.slice(0, -1));
    for (const { id } of stale) dropEvent.run(id);
    rows = rows.filter((row) => !stale.has(row));
    if (rows.length === 0) return void due.delete(sessionId);
    const batch = newDeliveryKey();
    whole(() => rows.forEach(({ id }) => setBatch.run(batch, id)));
    posting.add(sessionId);
    try {
      options.post(sessionId, eventMessage(rows), batchKey(batch));
      posted(sessionId, batch);
      due.delete(sessionId);
    } catch (error) {
      options.log(`could not tell ${agent.name} of ${rows.length} board event(s), kept to try again: ${(error as Error).message}`);
      tryAgain ??= clock.setTimer(() => {
        tryAgain = undefined;
        for (const each of [...due]) flush(each);
      }, EVENT_RETRY_MS);
    } finally {
      posting.delete(sessionId);
    }
    // One that fired as it was posted.
    if (unpostedOf(sessionId).length > 0) due.add(sessionId);
  };

  const gather = (sessionId: string) => {
    due.add(sessionId);
    if (gathering.has(sessionId)) return;
    gathering.set(
      sessionId,
      clock.setTimer(() => {
        gathering.delete(sessionId);
        flush(sessionId);
      }, EVENT_GATHER_MS),
    );
  };

  const tell = (sessionId: string, kind: BoardEventKind, key: string, line: string) => {
    if (Number(addEvent.run(sessionId, key, kind, line, iso(), 0).changes) > 0) gather(sessionId);
  };

  /** Whether `agent` is one whose pull requests and reviews the subscriber hears of: itself, its crew, or in its zone. */
  const inScope = (subscriber: Agent, agent: Agent): boolean =>
    agent.sessionId === subscriber.sessionId || flagLeadOf(agent) === subscriber.sessionId || (agent.zoneId !== null && agent.zoneId === subscriber.zoneId);

  const factSubject = (kind: PullRequestKind, url: string) => `${kind}:${url}`;

  const pullRequestLine = (kind: PullRequestKind, pr: PullRequest, agent: Agent) =>
    `PR #${pr.number} of ${named(agent)} ${kind === 'pr-approved' ? 'is approved' : 'has all its checks green'}: ${pr.url}`;

  /** The addresses of the agents' open pull requests. */
  const heldBy = (agents: readonly Agent[]) => new Set(agents.flatMap((agent) => openPullRequests(agent).map((pr) => pr.url)));

  /** Reads what the agent's pull requests are now: what each subscriber didn't know to be so of one is news to it. */
  const readPullRequests = (agent: Agent) => {
    const listeners = pullRequestKinds.flatMap((kind) => subscribersTo(kind).map((subscriber) => ({ kind, subscriber })));
    if (listeners.length === 0) return readings.clear();
    if (!options.pullRequestsRead(agent.sessionId)) return;
    const open = openPullRequests(agent);
    const kindsNow = (pr: PullRequest) => new Set(pullRequestKinds.filter((kind) => PULL_REQUEST_KINDS[kind](pr)));
    const was = new Map(open.map((pr) => [pr.url, kindsNow(pr)]));
    const signature = JSON.stringify([agent.zoneId, flagLeadOf(agent), ...[...was].map(([url, kinds]) => [url, ...kinds])]);
    const before = readings.get(agent.sessionId);
    // Its own reading is what changed, or whom it is near, not another of its fields: an old reading says nothing of what another agent's newer one told.
    if (before?.signature === signature) return;
    readings.set(agent.sessionId, { signature, agent, was });
    // Its first reading since the daemon started shows what was so before: news only to one subscribed by then.
    const old = before === undefined && agent.createdAt < startedAt;
    for (const { kind, subscriber } of listeners) {
      if (!inScope(subscriber, agent)) continue;
      const cameNear = before !== undefined && !inScope(subscriber, before.agent);
      const others = cameNear ? heldBy(options.agents().filter((each) => each.sessionId !== agent.sessionId && inScope(subscriber, each))) : new Set();
      for (const pr of open) {
        const subject = factSubject(kind, pr.url);
        const known = (factOf.get(subscriber.sessionId, subject) as { value: string } | undefined)?.value;
        const now = was.get(pr.url)!.has(kind) ? 'yes' : 'no';
        if (known === now) continue;
        // So before the subscriber heard of this agent, or before either was here to be heard: noted, and no news.
        const seenBefore =
          ((known === undefined || (cameNear && !others.has(pr.url))) && before?.was.get(pr.url)?.has(kind) === true) ||
          (known === undefined && old && subscriptions.get(subscriber.sessionId)!.get(kind)! >= startedAt);
        whole(() => {
          setFact.run(subscriber.sessionId, subject, now);
          if (now === 'yes' && !seenBefore) tell(subscriber.sessionId, kind, `${subject}:${newDeliveryKey()}`, pullRequestLine(kind, pr, agent));
        });
      }
    }
  };

  /**
   * Notes what is so already of `agents` as the agent subscribes to `kind`, or comes near them: only what changes from
   * here is news. Not of the pull requests `known`, which it hears of from another agent, whose reading may be older.
   */
  const noteNow = (subscriber: Agent, kind: BoardEventKind, agents = options.agents(), known: ReadonlySet<string> = new Set()) => {
    if (kind === 'test-slot-free') return void setFact.run(subscriber.sessionId, SLOT, running.size > 0 ? 'busy' : 'free');
    if (kind !== 'pr-approved' && kind !== 'pr-green') return;
    for (const agent of agents) {
      if (!inScope(subscriber, agent) || !options.pullRequestsRead(agent.sessionId)) continue;
      for (const pr of openPullRequests(agent)) if (!known.has(pr.url)) setFact.run(subscriber.sessionId, factSubject(kind, pr.url), PULL_REQUEST_KINDS[kind](pr) ? 'yes' : 'no');
    }
  };

  /** A subscriber moved to another zone: what is so already of the agents it now hears of is no news. */
  const noteMove = (agent: Agent) => {
    const zoneId = zones.get(agent.sessionId);
    if (zoneId === undefined || zoneId === agent.zoneId) return;
    zones.set(agent.sessionId, agent.zoneId);
    const heardOf = (each: Agent) => inScope({ ...agent, zoneId }, each);
    const near = options.agents().filter((each) => !heardOf(each));
    const known = heldBy(options.agents().filter((each) => heardOf(each) && inScope(agent, each)));
    whole(() => {
      for (const kind of pullRequestKinds) if (hears(agent.sessionId, kind)) noteNow(agent, kind, near, known);
    });
  };

  /** The last gate run under way ended: news to each subscriber that knew the slot taken. */
  const slotFreed = () => {
    for (const { sessionId } of subscribersTo('test-slot-free')) {
      if ((factOf.get(sessionId, SLOT) as { value: string } | undefined)?.value !== 'busy') continue;
      whole(() => {
        setFact.run(sessionId, SLOT, 'free');
        tell(sessionId, 'test-slot-free', `${SLOT}:${newDeliveryKey()}`, 'The test slot is free: no gate run is under way.');
      });
    }
  };

  const runEnded = (sessionId: string) => {
    if (running.delete(sessionId) && running.size === 0) slotFreed();
  };

  for (const sessionId of due) gather(sessionId);
  // A run the last daemon left under way stopped with it.
  slotFreed();

  return {
    kinds: kindsOf,
    subscribe(sessionId, kinds) {
      const agent = options.agent(sessionId);
      if (agent === undefined) throw invalidParams('only an agent on the board can subscribe');
      if (agent.master && kinds.includes('crew-stuck')) {
        throw invalidParams("the Captain can't subscribe to crew-stuck: what its leads need goes to the user");
      }
      const at = iso();
      whole(() => {
        for (const kind of new Set(kinds)) {
          if (subscriptions.get(sessionId)?.has(kind) === true) continue;
          addKind.run(sessionId, kind, at);
          noteNow(agent, kind);
        }
      });
      const mine = subscriptions.get(sessionId) ?? new Map<BoardEventKind, string>();
      for (const kind of kinds) if (!mine.has(kind)) mine.set(kind, at);
      if (mine.size > 0) {
        subscriptions.set(sessionId, mine);
        zones.set(sessionId, agent.zoneId);
      }
      // What is read already is an agent's first reading: one it opens from here is news, though it comes green.
      for (const each of options.agents()) if (!readings.has(each.sessionId)) readPullRequests(each);
      return kindsOf(sessionId);
    },
    unsubscribe(sessionId, kinds = BOARD_EVENT_KINDS) {
      whole(() => {
        for (const kind of kinds) {
          dropKind.run(sessionId, kind);
          if (kind === 'test-slot-free') dropFact.run(sessionId, SLOT);
          else dropFactsOf.run(sessionId, `${kind}:`);
        }
      });
      const mine = subscriptions.get(sessionId);
      for (const kind of kinds) mine?.delete(kind);
      if (mine?.size === 0) {
        subscriptions.delete(sessionId);
        zones.delete(sessionId);
      }
      return kindsOf(sessionId);
    },
    hears,
    tell,
    heard(sessionId, kind, key) {
      settleBatches(sessionId);
      // One kept before it unsubscribed is not told either.
      if (Number(markHeard.run(sessionId, key).changes) === 0 && hears(sessionId, kind)) addEvent.run(sessionId, key, kind, '', iso(), 1);
    },
    unheard(sessionId, prefix) {
      if (!due.has(sessionId)) return [];
      settleBatches(sessionId);
      return unpostedOf(sessionId).flatMap(({ kind, key, batch }) => (batch === null && key.startsWith(prefix) ? [{ kind, key }] : []));
    },
    takeBack(sessionId, key) {
      settleBatches(sessionId);
      dropUntold.run(sessionId, key);
    },
    owes(sessionId, kind, key, at) {
      const since = subscriptions.get(sessionId)?.get(kind);
      if (since === undefined || !hears(sessionId, kind) || at <= since || Date.parse(at) < clock.now() - EVENTS_KEPT_MS) return false;
      return eventByKey.get(sessionId, key) === undefined;
    },
    reached(sessionId, key) {
      const row = eventByKey.get(sessionId, key) as { batch: string | null; posted: number } | undefined;
      return row?.posted === 1 && (row.batch === null || options.deliveryOf(batchKey(row.batch), sessionId) !== 'waiting');
    },
    crewNewsWaits(sessionId) {
      // Asked at every change of any agent: most have nothing here.
      if (!due.has(sessionId) && !lastPosted.has(sessionId)) return false;
      const agent = options.agent(sessionId);
      if (agent === undefined || options.boardPaused(agent.boardId)) return false;
      const waiting = waitingBatch(sessionId);
      const rows = [...(due.has(sessionId) ? unposted.all(sessionId) : []), ...(waiting === undefined ? [] : kindsInBatch.all(sessionId, waiting))];
      return (rows as { kind: BoardEventKind }[]).some(({ kind }) => CREW_KINDS.has(kind));
    },
    agentUpdated(agent) {
      noteMove(agent);
      readPullRequests(agent);
      flush(agent.sessionId);
    },
    agentRemoved(sessionId) {
      // Its rows go with its own.
      subscriptions.delete(sessionId);
      zones.delete(sessionId);
      due.delete(sessionId);
      lastPosted.delete(sessionId);
      readings.delete(sessionId);
      gathering.get(sessionId)?.();
      gathering.delete(sessionId);
      // Its gate run goes with it, and its end is never said.
      runEnded(sessionId);
    },
    gateUpdated(run) {
      if (run.status === 'running') {
        if (running.has(run.sessionId)) return;
        running.add(run.sessionId);
        for (const { sessionId } of subscribersTo('test-slot-free')) setFact.run(sessionId, SLOT, 'busy');
      } else runEnded(run.sessionId);
    },
    reviewLanded({ id, sessionId, reviewer, implementer, branch, round, verdict }) {
      const agents = [sessionId, implementer].flatMap((each) => (each === undefined ? [] : (options.agent(each) ?? [])));
      const subject = `review-landed:${id}`;
      const now = verdict ?? 'none';
      for (const subscriber of subscribersTo('review-landed')) {
        if (subscriber.sessionId === sessionId || !agents.some((agent) => inScope(subscriber, agent))) continue;
        // Told once, and again only as its verdict changes, back to an earlier one too.
        if ((factOf.get(subscriber.sessionId, subject) as { value: string } | undefined)?.value === now) continue;
        const line = `${named({ name: reviewer, sessionId })} finished review round ${round} of ${branch}${verdict === null ? ', with no verdict' : `: ${verdict}`}`;
        try {
          whole(() => {
            setFact.run(subscriber.sessionId, subject, now);
            tell(subscriber.sessionId, 'review-landed', `${subject}:${newDeliveryKey()}`, line);
          });
        } catch (error) {
          // The review is being kept, or its reviewer removed: neither may fail for this.
          options.log(`could not keep a finished review for ${subscriber.name}: ${(error as Error).message}`);
        }
      }
    },
    retry() {
      for (const sessionId of [...due]) flush(sessionId);
    },
    close() {
      for (const cancel of gathering.values()) cancel();
      gathering.clear();
      tryAgain?.();
      tryAgain = undefined;
    },
  };
}
