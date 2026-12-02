// Crew flags: a crew member's "please look" (`board.needsYou`), or the question or plan it would have put to the user,
// goes to the orchestrator that started it, not to the user. It is typed at that orchestrator's prompt as a hand-off
// is, through the same queue and only once the orchestrator is ready for its next message, as one message for every
// flag still to tell. An orchestrator at its prompt, between its check-ins too, is told at once: a new flag waits only
// `CREW_FLAG_GATHER_MS`, so a burst of them starts one turn, not one each.
// A crew member's finish (`done`, or a hand-off) is told the same way, once it rests at its prompt, so an orchestrator
// ends its turn and is woken rather than polling `wait`. A finish is not told when its orchestrator already has it: its
// own wait reported it, or the crew member sent it a message in the turn it finished in (a `send`, or a hand-off that
// reached it: delivered or queued, not held, checking or skipped).
import { systemClock, type Clock } from './clock.ts';
import { oneLine } from './terminal-input.ts';
import { agentRefOf, restsFinished, type Agent, type AgentState } from './protocol.ts';
import type { RunStart } from './schedules.ts';
import { flagLeadOf } from './huddles.ts';

/**
 * States of a live agent at its prompt: only these are worth asking the deliveries about. `scheduled` is an agent with
 * check-ins at its prompt between them; `on-command` one at its prompt with a command left running; `failed` one whose
 * last turn failed, left at its prompt (`whyNotReady` takes it unless a permission prompt is up).
 */
const AT_PROMPT: ReadonlySet<AgentState> = new Set<AgentState>(['idle', 'waiting', 'scheduled', 'on-command', 'failed']);

/** How long a crew member's new flag waits for others before it is told: a burst of them is one message. */
export const CREW_FLAG_GATHER_MS = 1000;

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
  /** Times the gathering of a burst of flags: the system clock by default. */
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
  /** Which of `sessionId`'s turns is under way, or was last ended: it changes each time the agent leaves its prompt. */
  turnOf(sessionId: string): number;
  /** Stops every gather under way, as the daemon shuts down: nothing more is typed. */
  close(): void;
}

/** The ref an agent's message names it by: the start of its id, as `BoardRefs` resolves it. */
export const refOf = (agent: Pick<Agent, 'sessionId'>): string => agentRefOf(agent.sessionId);

/** What the orchestrator reads of its crew's flags and finishes. */
function crewFlagMessage(flagged: readonly Agent[], finished: readonly Agent[]): string {
  const lines = [
    ...flagged.map((agent) => `[agent-board] ${agent.name} (${refOf(agent)}) needs you: ${agent.flag!.reason}`),
    ...finished.map((agent) => `[agent-board] ${agent.name} (${refOf(agent)}) finished${agent.status === null ? '.' : `: ${oneLine(agent.status.summary)}`}`),
  ];
  const ref = (agents: readonly Agent[]) => (agents.length === 1 ? refOf(agents[0]!) : '<ref>');
  return [
    ...lines,
    ...(flagged.length === 0
      ? []
      : [`Reply with \`agent-board send ${ref(flagged)} -- '…'\`, which clears its flag, or pass it on to the user with \`agent-board needs-you --via ${ref(flagged)} -- '…'\`.`]),
    ...(finished.length === 0 ? [] : [`Reply with \`agent-board send ${ref(finished)} -- '…'\`.`]),
  ].join('\n');
}

export function createCrewFlags(options: CrewFlagOptions): CrewFlags {
  const clock = options.clock ?? systemClock;
  /** Per crew member, the flag (by id) already typed to its orchestrator. */
  const told = new Map<string, number>();
  /** Per crew member, the finish (its `workFinishedAt`) already typed to its orchestrator, or heard in its wait. */
  const toldFinish = new Map<string, string>(
    (options.seed ?? []).flatMap((agent) => (agent.workFinishedAt === null ? [] : [[agent.sessionId, agent.workFinishedAt] as const])),
  );
  /** The crew members that sent their orchestrator a message in the turn under way, or the one they last ended. */
  const sentToLead = new Set<string>();
  /** Per crew member, whether it was at its prompt as last heard: leaving it starts a turn. */
  const wasAtPrompt = new Map<string, boolean>();
  /** Each agent's turn count, moved on as it leaves its prompt (`turnOf`): a message from an earlier turn tells no finish. */
  const turns = new Map<string, number>();
  /**
   * Whether the agent rests finished, its finish not yet told, to a lead its flags reach (`ledBy`: live, never the
   * Captain). A finish its lead already has (a message from it this turn) or a running crew's member's counts as told.
   */
  const finishToTell = (agent: Agent): boolean => {
    if (agent.ledBy === null || !restsFinished(agent) || toldFinish.get(agent.sessionId) === agent.workFinishedAt) return false;
    if (!sentToLead.has(agent.sessionId) && options.drivenByCrew?.(agent.sessionId) !== true) return true;
    toldFinish.set(agent.sessionId, agent.workFinishedAt!);
    return false;
  };
  /** Per crew member with a flag or finish not yet typed, its orchestrator: an orchestrator with none is never looked at. */
  const pending = new Map<string, string>();
  /** The orchestrators being typed to now. */
  const typing = new Set<string>();
  /** Per orchestrator gathering a burst of new flags, the timer that tells them. */
  const gathering = new Map<string, () => void>();

  /** Whether the crew member has a flag or a finish its orchestrator is still to be told of. */
  const hasNews = (agent: Agent): boolean => (agent.flag?.to === 'orchestrator' && told.get(agent.sessionId) !== agent.flag.id) || finishToTell(agent);

  /** Types the lead's crew's flags it hasn't been told of yet, if it is ready for them; else leaves them pending. */
  const tell = (leadId: string) => {
    if (typing.has(leadId) || gathering.has(leadId) || ![...pending.values()].includes(leadId)) return;
    const lead = options.agent(leadId);
    if (lead === undefined || lead.endedAt !== null || !AT_PROMPT.has(lead.state)) return;
    const crew = options.crewOf(leadId);
    const flagged = crew.filter((each) => each.flag?.to === 'orchestrator' && told.get(each.sessionId) !== each.flag.id);
    const finished = crew.filter(finishToTell);
    if (flagged.length === 0 && finished.length === 0) return;
    typing.add(leadId);
    options
      .tell(leadId, crewFlagMessage(flagged, finished))
      .then(
        (start) => {
          if (!start.started) return;
          for (const each of flagged) told.set(each.sessionId, each.flag!.id);
          for (const each of finished) toldFinish.set(each.sessionId, each.workFinishedAt!);
          // A newer flag or finish meanwhile is still to tell.
          for (const each of [...flagged, ...finished]) {
            const now = options.agent(each.sessionId);
            if (now === undefined || !hasNews(now)) pending.delete(each.sessionId);
          }
        },
        (error: unknown) => options.log(`could not tell ${lead.name} of its crew's flags: ${(error as Error).message}`),
      )
      .finally(() => typing.delete(leadId));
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

  return {
    observe(agent) {
      const { flag } = agent;
      const atPrompt = AT_PROMPT.has(agent.state);
      // Handing off is part of the turn it is made in, from its prompt too: no new turn starts.
      if (agent.state !== 'handing-off') {
        if (wasAtPrompt.get(agent.sessionId) === true && !atPrompt) {
          sentToLead.delete(agent.sessionId);
          turns.set(agent.sessionId, (turns.get(agent.sessionId) ?? 0) + 1);
        }
        wasAtPrompt.set(agent.sessionId, atPrompt);
      }
      // A helper's flag and finish go to its huddle's chat, whoever started it.
      const leadId = flagLeadOf(agent);
      if (leadId !== null && hasNews(agent)) pending.set(agent.sessionId, leadId);
      else pending.delete(agent.sessionId);
      if (flag === null) told.delete(agent.sessionId);
      if (agent.workFinishedAt === null) toldFinish.delete(agent.sessionId);
      if (agent.endedAt !== null) {
        sentToLead.delete(agent.sessionId);
        wasAtPrompt.delete(agent.sessionId);
        turns.delete(agent.sessionId);
      }
      if (leadId !== null && pending.has(agent.sessionId)) gather(leadId);
      tell(agent.sessionId);
    },
    sent(from, to, turn) {
      if (turn !== undefined && turn !== (turns.get(from) ?? 0)) return;
      const sender = options.agent(from);
      if (sender !== undefined && flagLeadOf(sender) === to) sentToLead.add(from);
    },
    turnOf: (sessionId) => turns.get(sessionId) ?? 0,
    heardFinished(by, agents) {
      for (const agent of agents) {
        if (agent.workFinishedAt === null || flagLeadOf(agent) !== by) continue;
        toldFinish.set(agent.sessionId, agent.workFinishedAt);
        if (!hasNews(agent)) pending.delete(agent.sessionId);
      }
    },
    close() {
      for (const cancel of gathering.values()) cancel();
      gathering.clear();
    },
  };
}
