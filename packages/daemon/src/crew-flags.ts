// Crew flags: a crew member's "please look" (`board.needsYou`), or the question or plan it would have put to the user,
// goes to the orchestrator that started it, not to the user. It is typed at that orchestrator's prompt as a hand-off
// is, through the same queue and only once the orchestrator is ready for its next message, as one message for every
// flag still to tell. An orchestrator at its prompt, between its check-ins too, is told at once: a new flag waits only
// `CREW_FLAG_GATHER_MS`, so a burst of them starts one turn, not one each.
// A crew member's finish (`done`, or a hand-off) is told the same way, once it rests at its prompt, so an orchestrator
// ends its turn and is woken rather than polling `wait`. A finish is not told when its orchestrator already has it: its
// own wait reported it, or the crew member sent it a message in the turn it finished in (a `send`, or a hand-off that
// reached it: delivered or queued, not held, checking or skipped).
// What a crew member never told is caught too, and only ever told, never answered: a turn that ends with a `STATUS:`
// marker line and none of those calls counts as the call it names (`done` a finish, the rest a flag); a crew member
// quiet at its prompt for `QUIET_CREW_MS` with nothing told since its turn ended is told as one line, once each time it
// comes to rest; and an orchestrator that sits at its prompt for `LEAD_UNTOLD_MS` with its crew's news still untyped is
// raised to the user.
// An orchestrator subscribed to its crew's news (`crew-done`, `crew-stuck`: event-subscriptions.ts) has it as board
// events instead, never both: kept at once, so a restart, a turn that runs long or a pause of its own loses none. An
// event it was not yet told is withdrawn in three cases: a message of its own reached that crew member (`answering`),
// the crew member was only quiet and works again, or the crew member has a new lead, subscribed too, which is given it
// instead.
import { systemClock, type Clock } from './clock.ts';
import { oneLine } from './terminal-input.ts';
import { agentRefOf, restsFinished, type Agent, type AgentState } from './protocol.ts';
import { markerOfMessage } from './turn-status.ts';
import type { RunStart } from './schedules.ts';
import { flagLeadOf } from './huddles.ts';
import type { EventSubscriptions } from './event-subscriptions.ts';

/**
 * States of a live agent at its prompt: only these are worth asking the deliveries about. `scheduled` is an agent with
 * check-ins at its prompt between them; `on-command` one at its prompt with a command left running; `failed` one whose
 * last turn failed, left at its prompt (`whyNotReady` takes it unless a permission prompt is up).
 */
const AT_PROMPT: ReadonlySet<AgentState> = new Set<AgentState>(['idle', 'waiting', 'scheduled', 'on-command', 'failed']);

/** How long a crew member's new flag waits for others before it is told: a burst of them is one message. */
export const CREW_FLAG_GATHER_MS = 1000;

/**
 * States of a live agent at rest between turns, for the quiet crew watch: at its prompt with nothing under way, or
 * paused there (resting). Not `scheduled` (its own clock wakes it) nor `on-command` (a command of its still runs).
 */
const AT_REST: ReadonlySet<AgentState> = new Set<AgentState>(['idle', 'waiting', 'failed', 'hibernated']);

/** States of a live agent between turns: at its prompt, or paused there. */
const AT_PROMPT_OR_PAUSED: ReadonlySet<AgentState> = new Set<AgentState>([...AT_PROMPT, 'hibernated']);

/**
 * Whether the agent is still there between its turns: live, or paused. A paused agent's session has ended
 * (`endedAt`), but it keeps its tile, its turn and its news, and a message wakes it.
 */
const stays = (agent: Agent): boolean => agent.endedAt === null || (agent.hibernated ?? null) !== null;

/** How long a crew member sits at rest, its orchestrator told nothing since its turn ended, before it is told it is quiet. */
export const QUIET_CREW_MS = 20 * 60_000;

/** How long an orchestrator sits at rest with its crew's news untyped before the user is asked to look. */
export const LEAD_UNTOLD_MS = 20 * 60_000;

/** The most characters of a quiet crew member's last message its line quotes. */
const QUIET_QUOTE_LENGTH = 200;

export interface CrewFlagOptions {
  /** The agent as it is now, if it is. */
  agent(sessionId: string): Agent | undefined;
  /** The agents `sessionId` started. */
  crewOf(sessionId: string): Agent[];
  /**
   * Types `text` at the agent's prompt once it is ready for its next message, as a hand-off is (`AgentHost.tell`):
   * not started, and tried again later, while it works, asks something, or the user is typing there.
   */
  tell(sessionId: string, text: string): Promise<RunStart>;
  /** Whether a running crew moves the agent on from its hand-off itself: its finish is that crew's news, not told. */
  drivenByCrew?(sessionId: string): boolean;
  /**
   * The agents as the daemon starts: a finish they already hold is from before, and not told. `Agent.workFinishedAt`
   * outlives a restart, so without this every lead would be told its crew's old finishes again.
   */
  seed?: readonly Agent[];
  /**
   * Puts the orchestrator on the user's Needs you with `reason`: it sat at rest with its crew's news untyped for
   * `LEAD_UNTOLD_MS`. Without it, nothing is raised.
   */
  raise?(sessionId: string, reason: string): void;
  /** The orchestrators' event subscriptions: one subscribed to its crew's news has it there. Without it, none is. */
  events?: Pick<EventSubscriptions, 'hears' | 'tell' | 'heard' | 'owes' | 'reached' | 'crewNewsWaits' | 'unheard' | 'takeBack'>;
  /** How the message to `sessionId` kept in the outbox under `key` stands; undefined once it is handed back. */
  deliveryOf?(key: string, sessionId: string): 'waiting' | 'delivered' | undefined;
  /** Whether the agent's flag was raised for the user alone: its orchestrator is never told of it. */
  flagForUser?(sessionId: string): boolean;
  /** Times the gathering of a burst of flags, and the quiet watches: the system clock by default. */
  clock?: Clock;
  log(message: string): void;
}

export interface CrewFlags {
  /** Hears an agent changed: a crew member's new flag, or its orchestrator back at its prompt. */
  observe(agent: Agent): void;
  /** The agent `by` read these agents in an answer of its own (`wait`): a finish they show is told it already. */
  heardFinished(by: string, agents: readonly Agent[]): void;
  /**
   * The agent `from` sent `to` a message (a `send`, or a hand-off that reached `to`): to its orchestrator, its finish
   * this turn is told. With `turn` (`turnOf` as the message started), one that arrives after `from` began a later turn,
   * as a checked hand-off can, tells nothing of that turn's finish.
   */
  sent(from: string, to: string, turn?: number): void;
  /**
   * The agent `by` is sending `to` a message. The answer is called as it reaches `to`: if `by` is its orchestrator,
   * what `to` had told it by the time it was sent is answered, and not told if it wasn't yet. What came since still is.
   * Called with the message's outbox key, one still to wake `to` or wait until it is up, it is answered once a turn
   * starts on that message, and not at all if it is handed back.
   */
  answering(by: string, to: string): (waitingAs?: string) => void;
  /** Which of `sessionId`'s turns is under way, or was last ended: it changes each time the agent leaves its prompt. */
  turnOf(sessionId: string): number;
  /** Stops every gather under way, as the daemon shuts down: nothing more is typed. */
  close(): void;
}

/** The ref an agent's message names it by: the start of its id, as `BoardRefs` resolves it. */
export const refOf = (agent: Pick<Agent, 'sessionId'>): string => agentRefOf(agent.sessionId);

/** A crew member's news its orchestrator never had from a call: its turn's `STATUS:` marker, or its quiet. */
interface CaughtNews {
  /** The marker's finish (`done`) or flag (the rest), with its summary; or that it sat quiet for `minutes`. */
  kind: 'finished' | 'needs' | 'quiet';
  line: string;
}

/** The kind of board event a crew member's caught news is. */
const eventOf = (news: CaughtNews) => (news.kind === 'finished' ? 'crew-done' : 'crew-stuck');

const flagLine = (agent: Agent) => `${agent.name} (${refOf(agent)}) needs you: ${agent.flag!.reason}`;
const finishLine = (agent: Agent) => `${agent.name} (${refOf(agent)}) finished${agent.status === null ? '.' : `: ${oneLine(agent.status.summary)}`}`;
const caughtLine = (agent: Agent, news: CaughtNews) =>
  `${agent.name} (${refOf(agent)}) ${news.kind === 'finished' ? 'finished: ' : news.kind === 'needs' ? 'needs you: ' : ''}${news.line}`;

/** The keys a crew member's flag and finish are kept under as board events, as all its news, by its id: the same after a restart. */
const flagKey = (agent: Agent) => `${agent.sessionId}:flag:${agent.flag!.id}:${agent.flag!.at}`;
const finishKey = (agent: Agent) => `${agent.sessionId}:finish:${agent.workFinishedAt}`;

/** What the orchestrator reads of its crew's flags and finishes, and the news caught for it. */
function crewFlagMessage(flagged: readonly Agent[], finished: readonly Agent[], caught: readonly (readonly [Agent, CaughtNews])[]): string {
  const lines = [...flagged.map(flagLine), ...finished.map(finishLine), ...caught.map(([agent, news]) => caughtLine(agent, news))].map((line) => `[agent-board] ${line}`);
  const ref = (agents: readonly Agent[]) => (agents.length === 1 ? refOf(agents[0]!) : '<ref>');
  const others = [...finished, ...caught.map(([agent]) => agent)];
  return [
    ...lines,
    ...(caught.some(([, news]) => news.kind !== 'quiet') ? ['(Said in its last message\'s STATUS line, with no board call.)'] : []),
    ...(flagged.length === 0
      ? []
      : [`Reply with \`agent-board send ${ref(flagged)} -- '…'\`, which clears its flag, or pass it on to the user with \`agent-board needs-you --via ${ref(flagged)} -- '…'\`.`]),
    ...(others.length === 0 ? [] : [`Reply with \`agent-board send ${ref(others)} -- '…'\`.`]),
  ].join('\n');
}

/** What a quiet crew member last said, for its line: its STATUS marker's summary, else its message's start. */
function lastSaid(agent: Pick<Agent, 'lastMessage'>): string {
  const said = markerOfMessage(agent.lastMessage)?.summary ?? oneLine(agent.lastMessage ?? '');
  if (said === '') return 'nothing';
  return said.length > QUIET_QUOTE_LENGTH ? `${said.slice(0, QUIET_QUOTE_LENGTH - 1)}…` : said;
}

export function createCrewFlags(options: CrewFlagOptions): CrewFlags {
  const clock = options.clock ?? systemClock;
  const { events } = options;
  /** Who is told the agent's news of this kind: its lead while its flags reach it (`ledBy`), or while subscribed, paused too. */
  const toldTo = (agent: Agent, kind: 'crew-done' | 'crew-stuck'): string | null => {
    const leadId = flagLeadOf(agent);
    return leadId !== null && (agent.ledBy !== null || events?.hears(leadId, kind) === true) ? leadId : null;
  };
  /** Whether the agent holds a finish its subscribed lead was never given: one made as the last daemon stopped. */
  const owed = (agent: Agent): boolean => {
    const leadId = flagLeadOf(agent);
    return leadId !== null && agent.workFinishedAt !== null && events?.owes(leadId, 'crew-done', finishKey(agent), agent.workFinishedAt) === true;
  };
  /** Per crew member, the flag (by id) already typed to its orchestrator. */
  const told = new Map<string, number>();
  /** Per crew member, the finish (its `workFinishedAt`) already typed to its orchestrator, or heard in its wait. */
  const toldFinish = new Map<string, string>(
    (options.seed ?? []).flatMap((agent) => (agent.workFinishedAt === null || owed(agent) ? [] : [[agent.sessionId, agent.workFinishedAt] as const])),
  );
  /** The crew members that sent their orchestrator a message in the turn under way, or the one they last ended. */
  const sentToLead = new Set<string>();
  /** Per crew member, whether it was at its prompt as last heard: leaving it starts a turn. */
  const wasAtPrompt = new Map<string, boolean>();
  /** Each agent's turn count, moved on as it leaves its prompt (`turnOf`): a message from an earlier turn tells no finish. */
  const turns = new Map<string, number>();
  /**
   * Per agent, the end of its turn (`finishedAt`) already looked at for a STATUS marker: one the daemon starts with is
   * from before, and not told again.
   */
  const judged = new Map<string, string>(
    (options.seed ?? []).flatMap((agent) => (agent.finishedAt === null ? [] : [[agent.sessionId, agent.finishedAt] as const])),
  );
  /** Per crew member, the news caught for its orchestrator and not yet typed: its STATUS marker, or its quiet. */
  const caught = new Map<string, CaughtNews>();
  /**
   * Per crew member at rest, its spell there: when it began, the watch that tells its quiet, and whether its
   * orchestrator was told anything of it since (or its quiet was told), so a spell is told at most once. An agent at
   * rest as the daemon starts begins a spell already told: its quiet is from before.
   */
  const spells = new Map<string, { since: number; cancel: () => void; told: boolean; due?: boolean }>(
    (options.seed ?? []).flatMap((agent) => (stays(agent) && AT_REST.has(agent.state) ? [[agent.sessionId, { since: clock.now(), cancel: () => {}, told: true }] as const] : [])),
  );
  /** Per orchestrator at rest with its crew's news untyped, the watch that raises it to the user. */
  const leadWatches = new Map<string, () => void>();
  /** The orchestrators raised to the user, until their crew's news is typed or they leave their rest. */
  const raised = new Set<string>();
  /**
   * Whether the agent rests finished, its finish not yet told, to a lead its flags reach (`ledBy`: live, never the
   * Captain) or one subscribed to it. A finish its lead already has (a message from it this turn) or a running crew's member's counts as told.
   */
  const finishToTell = (agent: Agent): boolean => {
    const leadId = toldTo(agent, 'crew-done');
    if (leadId === null || !restsFinished(agent) || toldFinish.get(agent.sessionId) === agent.workFinishedAt) return false;
    if (!sentToLead.has(agent.sessionId) && options.drivenByCrew?.(agent.sessionId) !== true) return true;
    toldFinish.set(agent.sessionId, agent.workFinishedAt!);
    events?.heard(leadId, 'crew-done', finishKey(agent));
    return false;
  };
  /** Per crew member with a flag or finish not yet typed, its orchestrator: an orchestrator with none is never looked at. */
  const pending = new Map<string, string>();
  /** Per crew member, the lead given its news as board events, and the keys of its last flag and finish there. */
  const given = new Map<string, { leadId: string; flag?: string; finish?: string }>();
  /** Per crew member, its orchestrator's messages it is yet to start a turn on, each with what it answers (`answering`). */
  const answersWaiting = new Map<string, { key: string; answered(): void }[]>();
  /** The orchestrators being typed to now. */
  const typing = new Set<string>();
  /** Per orchestrator gathering a burst of new flags, the timer that tells them. */
  const gathering = new Map<string, () => void>();

  /** Whether the crew member has a flag or a finish its orchestrator is still to be told of. */
  const hasNews = (agent: Agent): boolean =>
    (agent.flag?.to === 'orchestrator' && told.get(agent.sessionId) !== agent.flag.id) || finishToTell(agent) || caught.has(agent.sessionId);

  /**
   * Looks once at the turn the crew member just ended at its prompt: one that told its orchestrator nothing by a call
   * (no flag, no finish, no message to it) but ends on a STATUS marker has that marker told for it.
   */
  const judgeTurnEnd = (agent: Agent) => {
    if (!AT_PROMPT_OR_PAUSED.has(agent.state) || (agent.finishedAt ?? null) === null || judged.get(agent.sessionId) === agent.finishedAt) return;
    const marker = markerOfMessage(agent.lastMessage);
    // No lead to tell now (one paused has none, unless subscribed): the turn is judged once its lead is back.
    if (toldTo(agent, marker?.state === 'done' ? 'crew-done' : 'crew-stuck') === null) return;
    judged.set(agent.sessionId, agent.finishedAt!);
    if (options.drivenByCrew?.(agent.sessionId) === true) return;
    if (agent.flag !== null || agent.workFinishedAt !== null || sentToLead.has(agent.sessionId)) return;
    if (marker === null || marker.state === null) return;
    caught.set(agent.sessionId, { kind: marker.state === 'done' ? 'finished' : 'needs', line: marker.summary });
  };

  /**
   * The crew member's quiet spell is up: told as a line once, unless its orchestrator has heard from it since. With no
   * lead to tell now (one paused has none, unless subscribed), the spell is left due, and told once its lead is back.
   */
  const quietFor = (sessionId: string) => {
    const spell = spells.get(sessionId);
    const agent = options.agent(sessionId);
    if (spell === undefined || spell.told || agent === undefined) return;
    const leadId = toldTo(agent, 'crew-stuck');
    if (leadId === null && stays(agent)) {
      spell.due = true;
      return;
    }
    spell.told = true;
    if (leadId === null || !stays(agent) || options.drivenByCrew?.(sessionId) === true) return;
    if (agent.flag !== null || (agent.ask ?? null) !== null || (agent.plan ?? null) !== null || restsFinished(agent) || sentToLead.has(sessionId) || hasNews(agent)) return;
    const minutes = Math.round((clock.now() - spell.since) / 60_000);
    caught.set(sessionId, { kind: 'quiet', line: `idle ${minutes} min, last said: ${lastSaid(agent)}` });
    route(agent);
    if (!caught.has(sessionId)) return;
    pending.set(sessionId, leadId);
    gather(leadId);
  };

  /**
   * Gives a subscribed lead the crew member's news as board events, each marked told as it is kept there: it is typed
   * from there, not from here. While a message from here is being typed to that lead, the news in it stays here.
   */
  const route = (agent: Agent) => {
    const leadId = flagLeadOf(agent);
    const { sessionId, flag } = agent;
    // A new lead hears what the one before it never got.
    const before = given.get(sessionId);
    const moved = before !== undefined && before.leadId !== leadId;
    if (moved) {
      given.delete(sessionId);
      if (before.flag !== undefined && events?.reached(before.leadId, before.flag) !== true) told.delete(sessionId);
      if (before.finish !== undefined && events?.reached(before.leadId, before.finish) !== true) toldFinish.delete(sessionId);
    }
    if (events === undefined || leadId === null || typing.has(leadId)) return;
    const mine = given.get(sessionId) ?? { leadId };
    const give = (kind: 'crew-done' | 'crew-stuck', key: string, line: string) => {
      events.tell(leadId, kind, key, line);
      given.set(sessionId, mine);
      // Its orchestrator hears from it this spell: its quiet is not told.
      const spell = spells.get(sessionId);
      if (spell !== undefined) spell.told = true;
    };
    if (flag !== null && told.get(sessionId) !== flag.id && events.hears(leadId, 'crew-stuck') && options.flagForUser?.(sessionId) !== true) {
      told.set(sessionId, flag.id);
      mine.flag = flagKey(agent);
      give('crew-stuck', mine.flag, flagLine(agent));
    }
    if (events.hears(leadId, 'crew-done') && finishToTell(agent)) {
      toldFinish.set(sessionId, agent.workFinishedAt!);
      mine.finish = finishKey(agent);
      give('crew-done', mine.finish, finishLine(agent));
    }
    const news = caught.get(sessionId);
    if (news !== undefined && events.hears(leadId, eventOf(news))) {
      caught.delete(sessionId);
      const line = caughtLine(agent, news);
      give(eventOf(news), `${sessionId}:${news.kind}:${agent.finishedAt}`, news.kind === 'quiet' ? line : `${line} (from its last message's STATUS line, with no board call)`);
    }
    // The lead before no longer hears what the new one was given. What the new one has no event of (it isn't subscribed,
    // or is being typed to) stays the old one's: kept nowhere else, a restart would lose it.
    if (moved) {
      if (mine.flag !== undefined && mine.flag === before.flag) events.takeBack(before.leadId, mine.flag);
      if (mine.finish !== undefined && mine.finish === before.finish) events.takeBack(before.leadId, mine.finish);
    }
  };

  /** Sees to the messages the crew member was yet to start a turn on: one it did is answered, one handed back answers nothing. */
  const settleAnswers = (sessionId: string) => {
    const still = (answersWaiting.get(sessionId) ?? []).filter(({ key, answered }) => {
      const state = options.deliveryOf?.(key, sessionId);
      if (state === 'delivered') answered();
      return state === 'waiting';
    });
    if (still.length > 0) answersWaiting.set(sessionId, still);
    else answersWaiting.delete(sessionId);
  };

  /** Starts or ends the crew member's spell at rest, as it comes to rest or leaves it. */
  const watchQuiet = (agent: Agent) => {
    const { sessionId } = agent;
    const atRest = stays(agent) && AT_REST.has(agent.state);
    const spell = spells.get(sessionId);
    if (atRest && spell === undefined && flagLeadOf(agent) !== null) {
      spells.set(sessionId, { since: clock.now(), cancel: clock.setTimer(() => quietFor(sessionId), QUIET_CREW_MS), told: false });
    } else if (atRest && spell?.due === true && toldTo(agent, 'crew-stuck') !== null) {
      spell.due = false;
      quietFor(sessionId);
    } else if (!atRest && spell !== undefined) {
      spell.cancel();
      spells.delete(sessionId);
      // A quiet not yet typed is of a rest that is over.
      if (caught.get(sessionId)?.kind === 'quiet') caught.delete(sessionId);
      const leadId = flagLeadOf(agent);
      if (leadId !== null) for (const { key } of events?.unheard(leadId, `${sessionId}:quiet:`) ?? []) events?.takeBack(leadId, key);
    }
  };

  /**
   * Watches the orchestrator while it sits at rest with its crew's news untyped (a prompt being typed at, say): past
   * `LEAD_UNTOLD_MS` it is raised to the user, once until the news is typed or it leaves its rest.
   */
  const watchLead = (leadId: string) => {
    const lead = options.agent(leadId);
    const untold = lead !== undefined && lead.endedAt === null && AT_PROMPT.has(lead.state) && ([...pending.values()].includes(leadId) || events?.crewNewsWaits(leadId) === true);
    if (!untold) {
      leadWatches.get(leadId)?.();
      leadWatches.delete(leadId);
      raised.delete(leadId);
      return;
    }
    if (leadWatches.has(leadId) || raised.has(leadId) || options.raise === undefined) return;
    leadWatches.set(
      leadId,
      clock.setTimer(() => {
        leadWatches.delete(leadId);
        const now = options.agent(leadId);
        const waiting = [...pending].filter(([, to]) => to === leadId).map(([sessionId]) => options.agent(sessionId)?.name ?? refOf({ sessionId }));
        if (now === undefined || now.endedAt !== null || !AT_PROMPT.has(now.state) || (waiting.length === 0 && events?.crewNewsWaits(leadId) !== true)) return;
        raised.add(leadId);
        options.raise?.(leadId, oneLine(`Its crew's news has waited ${Math.round(LEAD_UNTOLD_MS / 60_000)} min untyped at its prompt${waiting.length === 0 ? '' : `: ${waiting.join(', ')}`}`).slice(0, 300));
      }, LEAD_UNTOLD_MS),
    );
  };

  /** Types the lead's crew's flags it hasn't been told of yet, if it is ready for them; else leaves them pending. */
  const tell = (leadId: string) => {
    if (typing.has(leadId) || gathering.has(leadId) || ![...pending.values()].includes(leadId)) return;
    const lead = options.agent(leadId);
    if (lead === undefined || lead.endedAt !== null || !AT_PROMPT.has(lead.state)) return;
    const crew = options.crewOf(leadId);
    const flagged = crew.filter((each) => each.flag?.to === 'orchestrator' && told.get(each.sessionId) !== each.flag.id);
    const finished = crew.filter(finishToTell);
    const news = crew.flatMap((each) => {
      const caughtNews = caught.get(each.sessionId);
      return caughtNews === undefined ? [] : [[each, caughtNews] as const];
    });
    if (flagged.length === 0 && finished.length === 0 && news.length === 0) return;
    typing.add(leadId);
    options
      .tell(leadId, crewFlagMessage(flagged, finished, news))
      .then(
        (start) => {
          if (!start.started) return;
          for (const each of flagged) told.set(each.sessionId, each.flag!.id);
          for (const each of finished) toldFinish.set(each.sessionId, each.workFinishedAt!);
          for (const [each, typed] of news) if (caught.get(each.sessionId) === typed) caught.delete(each.sessionId);
          const all = [...flagged, ...finished, ...news.map(([each]) => each)];
          // Its orchestrator heard from it this spell: its quiet is not told.
          for (const each of all) {
            const spell = spells.get(each.sessionId);
            if (spell !== undefined) spell.told = true;
          }
          // A newer flag or finish meanwhile is still to tell.
          for (const each of all) {
            const now = options.agent(each.sessionId);
            if (now === undefined || !hasNews(now)) pending.delete(each.sessionId);
          }
        },
        (error: unknown) => options.log(`could not tell ${lead.name} of its crew's flags: ${(error as Error).message}`),
      )
      .finally(() => {
        typing.delete(leadId);
        watchLead(leadId);
      });
  };

  /** Tells the lead of a new flag once the burst it may start is over, rather than at its next update. */
  const gather = (leadId: string) => {
    if (gathering.has(leadId)) return;
    gathering.set(
      leadId,
      clock.setTimer(() => {
        gathering.delete(leadId);
        tell(leadId);
      }, CREW_FLAG_GATHER_MS),
    );
  };

  // A finish the last daemon never gave a subscribed lead.
  for (const agent of options.seed ?? []) if (owed(agent)) route(agent);

  return {
    observe(agent) {
      const { flag } = agent;
      const atPrompt = AT_PROMPT.has(agent.state);
      // Handing off is part of the turn it is made in, from its prompt too, and pausing starts no turn: the turn it
      // ended stays its last until it next works.
      if (agent.state !== 'handing-off' && agent.state !== 'hibernated') {
        if (wasAtPrompt.get(agent.sessionId) === true && !atPrompt) {
          sentToLead.delete(agent.sessionId);
          turns.set(agent.sessionId, (turns.get(agent.sessionId) ?? 0) + 1);
          // A STATUS marker not yet typed is of a turn the next one has moved on from.
          if (caught.get(agent.sessionId)?.kind !== 'quiet') caught.delete(agent.sessionId);
        }
        wasAtPrompt.set(agent.sessionId, atPrompt);
      }
      const gone = !stays(agent);
      if (gone) caught.delete(agent.sessionId);
      settleAnswers(agent.sessionId);
      judgeTurnEnd(agent);
      watchQuiet(agent);
      route(agent);
      // A helper's flag and finish go to its huddle's chat, whoever started it.
      const leadId = flagLeadOf(agent);
      if (leadId !== null && hasNews(agent)) pending.set(agent.sessionId, leadId);
      else pending.delete(agent.sessionId);
      if (flag === null) told.delete(agent.sessionId);
      if (agent.workFinishedAt === null) toldFinish.delete(agent.sessionId);
      if (gone) {
        given.delete(agent.sessionId);
        sentToLead.delete(agent.sessionId);
        wasAtPrompt.delete(agent.sessionId);
        turns.delete(agent.sessionId);
        judged.delete(agent.sessionId);
      }
      if (leadId !== null && pending.has(agent.sessionId)) gather(leadId);
      tell(agent.sessionId);
      watchLead(agent.sessionId);
      if (leadId !== null) watchLead(leadId);
    },
    sent(from, to, turn) {
      if (turn !== undefined && turn !== (turns.get(from) ?? 0)) return;
      const sender = options.agent(from);
      if (sender === undefined || flagLeadOf(sender) !== to) return;
      sentToLead.add(from);
      if (sender.workFinishedAt !== null) events?.heard(to, 'crew-done', finishKey(sender));
    },
    answering(by, to) {
      const agent = options.agent(to);
      if (agent === undefined || flagLeadOf(agent) !== by) return () => {};
      const answered = events?.unheard(by, `${to}:`) ?? [];
      if (answered.length === 0) return () => {};
      const hear = () => {
        for (const { kind, key } of answered) events?.heard(by, kind, key);
      };
      return (waitingAs) => {
        if (waitingAs === undefined) return hear();
        answersWaiting.set(to, [...(answersWaiting.get(to) ?? []), { key: waitingAs, answered: hear }]);
        settleAnswers(to);
      };
    },
    turnOf: (sessionId) => turns.get(sessionId) ?? 0,
    heardFinished(by, agents) {
      for (const agent of agents) {
        if (agent.workFinishedAt === null || flagLeadOf(agent) !== by) continue;
        toldFinish.set(agent.sessionId, agent.workFinishedAt);
        events?.heard(by, 'crew-done', finishKey(agent));
        if (!hasNews(agent)) pending.delete(agent.sessionId);
      }
    },
    close() {
      for (const cancel of [...gathering.values(), ...leadWatches.values(), ...[...spells.values()].map((spell) => spell.cancel)]) cancel();
      gathering.clear();
      leadWatches.clear();
      spells.clear();
    },
  };
}
